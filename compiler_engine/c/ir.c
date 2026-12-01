#include "ir.h"
#include "cli_io.h"

#include <ctype.h>
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    IrProgram *program;
    const SymbolTable *symbols;
    size_t temporaries;
    size_t labels;
    size_t calls;
    AstType current_return_type;
    bool initializer;
    bool failed;
} Lowering;

static Operand lower_expression(Lowering *lowering, const AstNode *node);
static void lower_statement(Lowering *lowering, const AstNode *node);

static bool is_comparison_operator(AstText op)
{
    if (op.length == 2 && op.data[1] == '=') {
        return op.data[0] == '=' || op.data[0] == '!' || op.data[0] == '<' || op.data[0] == '>';
    }
    return op.length == 1 && (op.data[0] == '<' || op.data[0] == '>');
}

AstType ir_usual_arithmetic_type(AstType left, AstType right)
{
    if (left == AST_TYPE_DOUBLE || right == AST_TYPE_DOUBLE) {
        return AST_TYPE_DOUBLE;
    }
    if (left == AST_TYPE_FLOAT || right == AST_TYPE_FLOAT) {
        return AST_TYPE_FLOAT;
    }
    return AST_TYPE_INT;
}

static bool floating_literal_is_f32(AstText text)
{
    if (text.length == 0 || text.data == NULL) {
        return false;
    }
    const char last = text.data[text.length - 1];
    return last == 'f' || last == 'F';
}

AstType ir_operand_type(const IrProgram *program, const SymbolTable *symbols, Operand operand)
{
    switch (operand.kind) {
    case OPERAND_TEMPORARY:
        if (program != NULL && operand.number > 0 && operand.number <= program->temp_count) {
            return program->temp_types[operand.number];
        }
        return AST_TYPE_INT;
    case OPERAND_SYMBOL:
        if (symbols != NULL && operand.number > 0 && operand.number <= symbols->symbol_count) {
            return symbols->symbols[operand.number - 1].type;
        }
        return AST_TYPE_INT;
    case OPERAND_LITERAL:
        if (operand.literal == NULL || operand.literal->kind == AST_STRING_LITERAL) {
            return AST_TYPE_VOID;
        }
        if (operand.literal->as.literal.kind == AST_FLOATING) {
            return floating_literal_is_f32(operand.literal->as.literal.text) ? AST_TYPE_FLOAT : AST_TYPE_DOUBLE;
        }
        return AST_TYPE_INT;
    case OPERAND_BOOLEAN:
        return AST_TYPE_INT;
    case OPERAND_INT_CONST:
    case OPERAND_FLOAT_CONST:
        return operand.const_type;
    case OPERAND_NONE:
    default:
        return AST_TYPE_VOID;
    }
}

static void emit(Lowering *lowering, const AstNode *source, Instruction instruction)
{
    IrProgram *program = lowering->program;
    if (program->count == program->capacity) {
        lowering->failed = true;
        return;
    }
    instruction.source = source;
    instruction.range = source != NULL ? source->range : (LexerRange){0};
    instruction.initializer = lowering->initializer;
    program->instructions[program->count++] = instruction;
}

static Operand temporary(Lowering *lowering, AstType type)
{
    IrProgram *program = lowering->program;
    const size_t id = ++lowering->temporaries;
    if (id >= program->temp_capacity) {
        const size_t next_capacity = program->temp_capacity == 0 ? 64 : program->temp_capacity * 2;
        AstType *grown = realloc(program->temp_types, next_capacity * sizeof(*grown));
        if (grown == NULL) {
            lowering->failed = true;
            return (Operand){.kind = OPERAND_TEMPORARY, .number = id};
        }
        program->temp_types = grown;
        program->temp_capacity = next_capacity;
    }
    if (id > program->temp_count) {
        program->temp_count = id;
    }
    program->temp_types[id] = type;
    return (Operand){.kind = OPERAND_TEMPORARY, .number = id};
}

static Operand boolean(bool value)
{
    return (Operand){.kind = OPERAND_BOOLEAN, .number = value};
}

static Operand bound_operand(const Lowering *lowering, const AstNode *node)
{
    const Symbol *symbol = lowering->symbols->bindings[node->index];
    return (Operand){.kind = OPERAND_SYMBOL, .number = (size_t)(symbol - lowering->symbols->symbols) + 1};
}

static Operand assignment_target(const Lowering *lowering, const AstNode *node)
{
    while (node->kind == AST_PARENTHESIZED) {
        node = node->as.expression;
    }
    /* Semantic analysis accepts only identifiers as modifiable objects. */
    return bound_operand(lowering, node);
}

static Operand load_object(Lowering *lowering, const AstNode *node, Operand object)
{
    const AstType type = ir_operand_type(lowering->program, lowering->symbols, object);
    const Operand result = temporary(lowering, type);
    emit(lowering, node, (Instruction){.op = IR_LOAD, .value_type = type, .result = result, .left = object});
    return result;
}

static void store_object(Lowering *lowering, const AstNode *node, Operand object, Operand value)
{
    const AstType type = ir_operand_type(lowering->program, lowering->symbols, object);
    emit(lowering, node, (Instruction){.op = IR_STORE, .value_type = type, .result = object, .left = value});
}

static Operand binary(Lowering *lowering, const AstNode *node, AstText operator, Operand left, Operand right)
{
    const AstType left_type = ir_operand_type(lowering->program, lowering->symbols, left);
    const AstType right_type = ir_operand_type(lowering->program, lowering->symbols, right);
    const AstType type = is_comparison_operator(operator) ? AST_TYPE_INT : ir_usual_arithmetic_type(left_type, right_type);
    const Operand result = temporary(lowering, type);
    emit(lowering, node, (Instruction){
        .op = IR_BINARY, .value_type = type, .operator = operator, .result = result, .left = left, .right = right,
    });
    return result;
}

static Operand lower_logical(Lowering *lowering, const AstNode *node, bool is_or)
{
    const AstNode *left = node->as.binary.left;
    const Operand first = lower_expression(lowering, left);
    const size_t shortcut = ++lowering->labels;
    const size_t end = ++lowering->labels;
    emit(lowering, left, (Instruction){
        .op = is_or ? IR_BRANCH_NONZERO : IR_BRANCH_ZERO, .value_type = AST_TYPE_INT, .left = first, .label = shortcut,
    });

    const AstNode *right = node->as.binary.right;
    const Operand second = lower_expression(lowering, right);
    const Operand result = temporary(lowering, AST_TYPE_INT);
    emit(lowering, right, (Instruction){.op = IR_TRUTH, .value_type = AST_TYPE_INT, .result = result, .left = second});
    emit(lowering, node, (Instruction){.op = IR_JUMP, .value_type = AST_TYPE_VOID, .label = end});
    emit(lowering, node, (Instruction){.op = IR_LABEL, .value_type = AST_TYPE_VOID, .label = shortcut});
    emit(lowering, node, (Instruction){.op = IR_MOVE, .value_type = AST_TYPE_INT, .result = result, .left = boolean(is_or)});
    emit(lowering, node, (Instruction){.op = IR_LABEL, .value_type = AST_TYPE_VOID, .label = end});
    return result;
}

static Operand lower_binary(Lowering *lowering, const AstNode *node)
{
    const char *operator = node->as.binary.operator;
    if (operator[0] == '&' || operator[0] == '|') {
        return lower_logical(lowering, node, operator[0] == '|');
    }
    const Operand left = lower_expression(lowering, node->as.binary.left);
    const Operand right = lower_expression(lowering, node->as.binary.right);
    if (operator[0] == ',') {
        return right;
    }
    return binary(lowering, node, (AstText){operator, strlen(operator)}, left, right);
}

static Operand lower_assignment(Lowering *lowering, const AstNode *node)
{
    const AstNode *left = node->as.binary.left;
    const Operand object = assignment_target(lowering, left);
    const char *operator = node->as.binary.operator;
    Operand value;
    if (operator[0] == '=') {
        value = lower_expression(lowering, node->as.binary.right);
    } else {
        const Operand old = load_object(lowering, left, object);
        const Operand right = lower_expression(lowering, node->as.binary.right);
        value = binary(lowering, node, (AstText){operator, 1}, old, right);
    }
    store_object(lowering, node, object, value);
    /* The value of assignment is the value after conversion to the target type. */
    return load_object(lowering, node, object);
}

static Operand lower_unary(Lowering *lowering, const AstNode *node)
{
    const char *operator = node->as.unary.operator;
    const AstNode *operand = node->as.unary.operand;
    if (operator[1] != '\0') {
        const Operand object = assignment_target(lowering, operand);
        const Operand old = load_object(lowering, operand, object);
        const Operand value = binary(lowering, node, (AstText){operator, 1}, old, boolean(true));
        store_object(lowering, node, object, value);
        return node->as.unary.postfix ? old : load_object(lowering, node, object);
    }
    const Operand input = lower_expression(lowering, operand);
    const AstType input_type = ir_operand_type(lowering->program, lowering->symbols, input);
    const AstType result_type = operator[0] == '!'
        ? AST_TYPE_INT
        : (input_type == AST_TYPE_CHAR ? AST_TYPE_INT : input_type);
    const Operand result = temporary(lowering, result_type);
    emit(lowering, node, (Instruction){
        .op = IR_UNARY, .value_type = result_type, .operator = {operator, 1}, .result = result, .left = input,
    });
    return result;
}

static AstType callee_param_type(const Symbol *function, size_t index, AstType fallback)
{
    const AstNode *fn_node = function->definition != NULL ? function->definition : function->declaration;
    if (fn_node == NULL || fn_node->kind != AST_FUNCTION) {
        return fallback;
    }
    size_t i = 0;
    for (const AstNode *p = fn_node->as.function.parameters.first; p != NULL; p = p->next, ++i) {
        if (i == index) {
            return p->as.parameter.type;
        }
    }
    return fallback;
}

static Operand lower_call(Lowering *lowering, const AstNode *node)
{
    const Operand callee = lower_expression(lowering, node->as.call.callee);
    const Symbol *function = &lowering->symbols->symbols[callee.number - 1];
    const size_t call_site = ++lowering->calls;
    size_t count = 0;
    for (const AstNode *argument = node->as.call.arguments.first; argument != NULL; argument = argument->next) {
        const Operand value = lower_expression(lowering, argument);
        const AstType fallback = ir_operand_type(lowering->program, lowering->symbols, value);
        const AstType arg_type = callee_param_type(function, count, fallback);
        emit(lowering, argument, (Instruction){
            .op = IR_ARGUMENT, .value_type = arg_type, .left = value, .call_site = call_site, .argument = count++,
        });
    }
    const Operand result = function->type == AST_TYPE_VOID ? (Operand){0} : temporary(lowering, function->type);
    emit(lowering, node, (Instruction){
        .op = IR_CALL, .value_type = function->type, .result = result, .left = callee, .call_site = call_site, .argument = count,
    });
    return result;
}

static Operand lower_expression(Lowering *lowering, const AstNode *node)
{
    switch (node->kind) {
    case AST_IDENTIFIER: {
        const Operand binding = bound_operand(lowering, node);
        const Symbol *symbol = lowering->symbols->bindings[node->index];
        return symbol->kind == SYMBOL_FUNCTION ? binding : load_object(lowering, node, binding);
    }
    case AST_LITERAL:
    case AST_STRING_LITERAL:
        return (Operand){.kind = OPERAND_LITERAL, .literal = node};
    case AST_PARENTHESIZED:
        return lower_expression(lowering, node->as.expression);
    case AST_BINARY:
        return lower_binary(lowering, node);
    case AST_ASSIGNMENT:
        return lower_assignment(lowering, node);
    case AST_UNARY:
        return lower_unary(lowering, node);
    case AST_CALL:
        return lower_call(lowering, node);
    default:
        lowering->failed = true;
        return (Operand){0};
    }
}

static void lower_declaration(Lowering *lowering, const AstNode *node)
{
    const bool outer_section = lowering->initializer;
    for (const AstNode *item = node->as.declaration.declarators.first; item != NULL; item = item->next) {
        const Symbol *symbol = lowering->symbols->bindings[item->index];
        const Operand object = bound_operand(lowering, item);
        lowering->initializer = outer_section || symbol->is_static;
        if (symbol->declaration == item) {
            emit(lowering, item, (Instruction){
                .op = lowering->initializer ? IR_GLOBAL : IR_LOCAL, .value_type = symbol->type, .result = object,
            });
        }
        if (item->as.declarator.initializer != NULL) {
            const Operand value = lower_expression(lowering, item->as.declarator.initializer);
            store_object(lowering, item, object, value);
        }
    }
    lowering->initializer = outer_section;
}

static void branch_if_zero(Lowering *lowering, const AstNode *condition, size_t label)
{
    const Operand value = lower_expression(lowering, condition);
    emit(lowering, condition, (Instruction){
        .op = IR_BRANCH_ZERO, .value_type = AST_TYPE_INT, .left = value, .label = label,
    });
}

static void lower_if(Lowering *lowering, const AstNode *node)
{
    size_t end = ++lowering->labels;
    branch_if_zero(lowering, node->as.conditional.condition, end);
    lower_statement(lowering, node->as.conditional.then_branch);
    if (node->as.conditional.else_branch != NULL) {
        const size_t otherwise = end;
        end = ++lowering->labels;
        emit(lowering, node, (Instruction){.op = IR_JUMP, .value_type = AST_TYPE_VOID, .label = end});
        emit(lowering, node, (Instruction){.op = IR_LABEL, .value_type = AST_TYPE_VOID, .label = otherwise});
        lower_statement(lowering, node->as.conditional.else_branch);
    }
    emit(lowering, node, (Instruction){.op = IR_LABEL, .value_type = AST_TYPE_VOID, .label = end});
}

static void lower_loop(Lowering *lowering, const AstNode *node, const AstNode *condition, const AstNode *body,
                       const AstNode *step)
{
    const size_t head = ++lowering->labels;
    const size_t end = condition == NULL ? 0 : ++lowering->labels;
    emit(lowering, node, (Instruction){.op = IR_LABEL, .value_type = AST_TYPE_VOID, .label = head});
    if (condition != NULL) {
        branch_if_zero(lowering, condition, end);
    }
    lower_statement(lowering, body);
    if (step != NULL) {
        lower_expression(lowering, step);
    }
    emit(lowering, node, (Instruction){.op = IR_JUMP, .value_type = AST_TYPE_VOID, .label = head});
    if (condition != NULL) {
        emit(lowering, node, (Instruction){.op = IR_LABEL, .value_type = AST_TYPE_VOID, .label = end});
    }
}

static void lower_statement(Lowering *lowering, const AstNode *node)
{
    if (node == NULL) {
        return;
    }
    switch (node->kind) {
    case AST_DECLARATION:
        lower_declaration(lowering, node);
        break;
    case AST_BLOCK:
        for (const AstNode *item = node->as.list.first; item != NULL; item = item->next) {
            lower_statement(lowering, item);
        }
        break;
    case AST_IF:
        lower_if(lowering, node);
        break;
    case AST_WHILE:
        lower_loop(lowering, node, node->as.while_loop.condition, node->as.while_loop.body, NULL);
        break;
    case AST_FOR:
        lower_statement(lowering, node->as.for_loop.initializer);
        lower_loop(lowering, node, node->as.for_loop.condition, node->as.for_loop.body, node->as.for_loop.step);
        break;
    case AST_RETURN: {
        const AstNode *value = node->as.expression;
        const Operand returned = value == NULL ? (Operand){0} : lower_expression(lowering, value);
        emit(lowering, node, (Instruction){
            .op = IR_RETURN, .value_type = lowering->current_return_type, .left = returned,
        });
        break;
    }
    case AST_EXPRESSION_STATEMENT:
        lower_expression(lowering, node->as.expression);
        break;
    case AST_EMPTY_STATEMENT:
        break;
    default:
        lower_expression(lowering, node);
        break;
    }
}

static void lower_function(Lowering *lowering, const AstNode *node)
{
    const Operand function = bound_operand(lowering, node);
    const Symbol *symbol = &lowering->symbols->symbols[function.number - 1];
    lowering->current_return_type = symbol->type;
    emit(lowering, node, (Instruction){.op = IR_FUNCTION, .value_type = symbol->type, .result = function});
    size_t index = 0;
    for (const AstNode *parameter = node->as.function.parameters.first; parameter != NULL; parameter = parameter->next) {
        const Operand param_op = bound_operand(lowering, parameter);
        const AstType param_type = ir_operand_type(lowering->program, lowering->symbols, param_op);
        emit(lowering, parameter, (Instruction){
            .op = IR_PARAMETER, .value_type = param_type, .result = param_op, .argument = index++,
        });
    }
    lower_statement(lowering, node->as.function.body);
    emit(lowering, node, (Instruction){.op = IR_END_FUNCTION, .value_type = symbol->type, .result = function});
}

IrProgram *ir_generate(const AstTree *tree, const SymbolTable *symbols)
{
    IrProgram *program = malloc(sizeof(*program));
    if (program == NULL) {
        return NULL;
    }
    /* Short-circuit operators emit the most instructions per node (six). */
    *program = (IrProgram){.capacity = 6 * ast_node_count(tree)};
    program->instructions = malloc(program->capacity * sizeof(*program->instructions));
    program->temp_capacity = 64;
    program->temp_types = calloc(program->temp_capacity, sizeof(*program->temp_types));
    if (program->instructions == NULL || program->temp_types == NULL) {
        ir_destroy(program);
        return NULL;
    }
    Lowering lowering = {.program = program, .symbols = symbols};
    for (const AstNode *item = ast_root(tree)->as.list.first; item != NULL; item = item->next) {
        if (item->kind == AST_DECLARATION) {
            lowering.initializer = true;
            lower_declaration(&lowering, item);
            lowering.initializer = false;
        } else if (item->kind == AST_FUNCTION && item->as.function.body != NULL) {
            lower_function(&lowering, item);
        }
    }
    program->label_count = lowering.labels;
    program->call_site_count = lowering.calls;
    if (lowering.failed) {
        ir_destroy(program);
        return NULL;
    }
    return program;
}

IrProgram *ir_clone(const IrProgram *program)
{
    if (program == NULL) {
        return NULL;
    }
    IrProgram *copy = malloc(sizeof(*copy));
    if (copy == NULL) {
        return NULL;
    }
    *copy = *program;
    copy->capacity = program->count > 0 ? program->count : 1;
    copy->instructions = malloc(copy->capacity * sizeof(*copy->instructions));
    copy->temp_capacity = program->temp_count + 1;
    copy->temp_types = malloc(copy->temp_capacity * sizeof(*copy->temp_types));
    if (copy->instructions == NULL || copy->temp_types == NULL) {
        ir_destroy(copy);
        return NULL;
    }
    if (program->count > 0) {
        memcpy(copy->instructions, program->instructions, program->count * sizeof(*copy->instructions));
    }
    if (program->temp_types != NULL && program->temp_count + 1 > 0) {
        memcpy(copy->temp_types, program->temp_types, (program->temp_count + 1) * sizeof(*copy->temp_types));
    }
    return copy;
}

void ir_destroy(IrProgram *program)
{
    if (program != NULL) {
        free(program->instructions);
        free(program->temp_types);
        free(program);
    }
}

bool ir_parse_int_literal(AstText text, int64_t *value_out)
{
    if (text.data == NULL || text.length == 0 || value_out == NULL) {
        return false;
    }
    char stack_buf[128];
    if (text.length >= sizeof(stack_buf)) {
        return false;
    }
    size_t len = text.length;
    while (len > 0 && (text.data[len - 1] == 'u' || text.data[len - 1] == 'U'
                       || text.data[len - 1] == 'l' || text.data[len - 1] == 'L')) {
        --len;
    }
    if (len == 0) {
        return false;
    }
    memcpy(stack_buf, text.data, len);
    stack_buf[len] = '\0';
    errno = 0;
    char *end = NULL;
    const unsigned long long parsed = strtoull(stack_buf, &end, 0);
    if (errno != 0 || end != stack_buf + len) {
        return false;
    }
    *value_out = (int64_t)(int32_t)(uint32_t)parsed;
    return true;
}

bool ir_parse_char_literal(AstText text, int32_t *value_out)
{
    if (text.data == NULL || text.length < 3 || text.data[0] != '\'' || text.data[text.length - 1] != '\'' || value_out == NULL) {
        return false;
    }
    const char *p = text.data + 1;
    const char *end = text.data + text.length - 1;
    int value = 0;
    if (*p != '\\') {
        value = (unsigned char)*p;
    } else {
        ++p;
        if (p >= end) {
            return false;
        }
        switch (*p) {
        case 'a': value = '\a'; break;
        case 'b': value = '\b'; break;
        case 'f': value = '\f'; break;
        case 'n': value = '\n'; break;
        case 'r': value = '\r'; break;
        case 't': value = '\t'; break;
        case 'v': value = '\v'; break;
        case '\\': value = '\\'; break;
        case '\'': value = '\''; break;
        case '"': value = '"'; break;
        case '?': value = '?'; break;
        case 'x': {
            ++p;
            unsigned int hex = 0;
            while (p < end && isxdigit((unsigned char)*p)) {
                hex = hex * 16u + (unsigned int)(isdigit((unsigned char)*p)
                    ? *p - '0'
                    : tolower((unsigned char)*p) - 'a' + 10);
                ++p;
            }
            value = (int)(hex & 0xFFu);
            break;
        }
        default:
            if (*p >= '0' && *p <= '7') {
                unsigned int oct = 0;
                for (int count = 0; count < 3 && p < end && *p >= '0' && *p <= '7'; ++count, ++p) {
                    oct = oct * 8u + (unsigned int)(*p - '0');
                }
                value = (int)(oct & 0xFFu);
            } else {
                value = (unsigned char)*p;
            }
            break;
        }
    }
    *value_out = (int32_t)(int8_t)(unsigned char)value;
    return true;
}

bool ir_parse_float_literal(AstText text, double *value_out, bool *is_float32_out)
{
    if (text.data == NULL || text.length == 0 || value_out == NULL) {
        return false;
    }
    char stack_buf[128];
    if (text.length >= sizeof(stack_buf)) {
        return false;
    }
    size_t len = text.length;
    bool is_f32 = false;
    if (text.data[len - 1] == 'f' || text.data[len - 1] == 'F') {
        is_f32 = true;
        --len;
    } else if (text.data[len - 1] == 'l' || text.data[len - 1] == 'L') {
        --len;
    }
    if (len == 0) {
        return false;
    }
    memcpy(stack_buf, text.data, len);
    stack_buf[len] = '\0';
    errno = 0;
    char *end = NULL;
    const double parsed = strtod(stack_buf, &end);
    if (end != stack_buf + len || !isfinite(parsed)) {
        return false;
    }
    *value_out = is_f32 ? (double)(float)parsed : parsed;
    if (is_float32_out != NULL) {
        *is_float32_out = is_f32;
    }
    return true;
}

bool ir_operand_as_const(const Operand *operand, AstType *type_out, int64_t *int_out, double *float_out)
{
    if (operand == NULL) {
        return false;
    }
    switch (operand->kind) {
    case OPERAND_INT_CONST:
        if (type_out != NULL) *type_out = operand->const_type;
        if (int_out != NULL) *int_out = operand->int_value;
        if (float_out != NULL) *float_out = (double)operand->int_value;
        return true;
    case OPERAND_FLOAT_CONST:
        if (type_out != NULL) *type_out = operand->const_type;
        if (float_out != NULL) *float_out = operand->float_value;
        if (int_out != NULL) *int_out = (int64_t)operand->float_value;
        return true;
    case OPERAND_BOOLEAN:
        if (type_out != NULL) *type_out = AST_TYPE_INT;
        if (int_out != NULL) *int_out = operand->number ? 1 : 0;
        if (float_out != NULL) *float_out = operand->number ? 1.0 : 0.0;
        return true;
    case OPERAND_LITERAL: {
        const AstNode *lit = operand->literal;
        if (lit == NULL || lit->kind != AST_LITERAL) {
            return false;
        }
        if (lit->as.literal.kind == AST_INTEGER) {
            int64_t v = 0;
            if (!ir_parse_int_literal(lit->as.literal.text, &v)) {
                return false;
            }
            if (type_out != NULL) *type_out = AST_TYPE_INT;
            if (int_out != NULL) *int_out = v;
            if (float_out != NULL) *float_out = (double)v;
            return true;
        }
        if (lit->as.literal.kind == AST_CHARACTER) {
            int32_t v = 0;
            if (!ir_parse_char_literal(lit->as.literal.text, &v)) {
                return false;
            }
            if (type_out != NULL) *type_out = AST_TYPE_INT;
            if (int_out != NULL) *int_out = v;
            if (float_out != NULL) *float_out = (double)v;
            return true;
        }
        if (lit->as.literal.kind == AST_FLOATING) {
            double d = 0.0;
            bool is_f32 = false;
            if (!ir_parse_float_literal(lit->as.literal.text, &d, &is_f32)) {
                return false;
            }
            if (type_out != NULL) *type_out = is_f32 ? AST_TYPE_FLOAT : AST_TYPE_DOUBLE;
            if (float_out != NULL) *float_out = d;
            if (int_out != NULL) *int_out = (int64_t)d;
            return true;
        }
        return false;
    }
    default:
        return false;
    }
}

typedef struct {
    char *buffer;
    size_t capacity;
    size_t length;
} TextWriter;

static void text_appendf(TextWriter *writer, const char *fmt, ...)
{
    if (writer->length >= writer->capacity) {
        return;
    }
    va_list args;
    va_start(args, fmt);
    const int n = vsnprintf(writer->buffer + writer->length, writer->capacity - writer->length, fmt, args);
    va_end(args);
    if (n > 0) {
        const size_t added = (size_t)n;
        if (writer->length + added >= writer->capacity) {
            writer->length = writer->capacity - 1;
        } else {
            writer->length += added;
        }
    }
}

static void text_append_operand(TextWriter *writer, Operand operand, const SymbolTable *symbols)
{
    switch (operand.kind) {
    case OPERAND_NONE:
        break;
    case OPERAND_TEMPORARY:
        text_appendf(writer, "t%zu", operand.number);
        break;
    case OPERAND_SYMBOL:
        if (symbols != NULL && operand.number > 0 && operand.number <= symbols->symbol_count) {
            const Symbol *sym = &symbols->symbols[operand.number - 1];
            text_appendf(writer, "%.*s#%zu", (int)sym->name.length, sym->name.data, operand.number);
        } else {
            text_appendf(writer, "symbol#%zu", operand.number);
        }
        break;
    case OPERAND_BOOLEAN:
        text_appendf(writer, "%zu", operand.number ? 1u : 0u);
        break;
    case OPERAND_INT_CONST:
        text_appendf(writer, "%lld", (long long)operand.int_value);
        break;
    case OPERAND_FLOAT_CONST:
        text_appendf(writer, operand.const_type == AST_TYPE_FLOAT ? "%.9g" : "%.17g", operand.float_value);
        break;
    case OPERAND_LITERAL:
        if (operand.literal != NULL && operand.literal->kind == AST_STRING_LITERAL) {
            for (const AstNode *seg = operand.literal->as.list.first; seg != NULL; seg = seg->next) {
                text_appendf(writer, "%.*s", (int)seg->as.literal.text.length, seg->as.literal.text.data);
                if (seg->next != NULL) {
                    text_appendf(writer, " ");
                }
            }
        } else if (operand.literal != NULL) {
            const AstText t = operand.literal->as.literal.text;
            text_appendf(writer, "%.*s", (int)t.length, t.data);
        }
        break;
    }
}

bool ir_write_instruction_text(const Instruction *instruction, const SymbolTable *symbols, char *buffer, size_t capacity)
{
    if (instruction == NULL || buffer == NULL || capacity == 0) {
        return false;
    }
    buffer[0] = '\0';
    TextWriter w = {.buffer = buffer, .capacity = capacity, .length = 0};
    switch (instruction->op) {
    case IR_GLOBAL:
        text_appendf(&w, "global ");
        text_append_operand(&w, instruction->result, symbols);
        break;
    case IR_LOCAL:
        text_appendf(&w, "local ");
        text_append_operand(&w, instruction->result, symbols);
        break;
    case IR_FUNCTION:
        text_appendf(&w, "function ");
        text_append_operand(&w, instruction->result, symbols);
        break;
    case IR_PARAMETER:
        text_appendf(&w, "parameter ");
        text_append_operand(&w, instruction->result, symbols);
        break;
    case IR_END_FUNCTION:
        text_appendf(&w, "end-function ");
        text_append_operand(&w, instruction->result, symbols);
        break;
    case IR_LOAD:
        text_append_operand(&w, instruction->result, symbols);
        text_appendf(&w, " = load ");
        text_append_operand(&w, instruction->left, symbols);
        break;
    case IR_STORE:
        text_append_operand(&w, instruction->result, symbols);
        text_appendf(&w, " = ");
        text_append_operand(&w, instruction->left, symbols);
        break;
    case IR_BINARY:
        text_append_operand(&w, instruction->result, symbols);
        text_appendf(&w, " = ");
        text_append_operand(&w, instruction->left, symbols);
        text_appendf(&w, " %.*s ", (int)instruction->operator.length, instruction->operator.data);
        text_append_operand(&w, instruction->right, symbols);
        break;
    case IR_UNARY:
        text_append_operand(&w, instruction->result, symbols);
        text_appendf(&w, " = %.*s", (int)instruction->operator.length, instruction->operator.data);
        text_append_operand(&w, instruction->left, symbols);
        break;
    case IR_MOVE:
        text_append_operand(&w, instruction->result, symbols);
        text_appendf(&w, " = ");
        text_append_operand(&w, instruction->left, symbols);
        break;
    case IR_TRUTH:
        text_append_operand(&w, instruction->result, symbols);
        text_appendf(&w, " = truth ");
        text_append_operand(&w, instruction->left, symbols);
        break;
    case IR_LABEL:
        text_appendf(&w, "L%zu:", instruction->label);
        break;
    case IR_JUMP:
        text_appendf(&w, "goto L%zu", instruction->label);
        break;
    case IR_BRANCH_ZERO:
        text_appendf(&w, "if ");
        text_append_operand(&w, instruction->left, symbols);
        text_appendf(&w, " == 0 goto L%zu", instruction->label);
        break;
    case IR_BRANCH_NONZERO:
        text_appendf(&w, "if ");
        text_append_operand(&w, instruction->left, symbols);
        text_appendf(&w, " != 0 goto L%zu", instruction->label);
        break;
    case IR_ARGUMENT:
        text_appendf(&w, "arg %zu.%zu = ", instruction->call_site, instruction->argument);
        text_append_operand(&w, instruction->left, symbols);
        break;
    case IR_CALL:
        if (instruction->result.kind != OPERAND_NONE) {
            text_append_operand(&w, instruction->result, symbols);
            text_appendf(&w, " = ");
        }
        text_appendf(&w, "call ");
        text_append_operand(&w, instruction->left, symbols);
        text_appendf(&w, " (%zu args, site %zu)", instruction->argument, instruction->call_site);
        break;
    case IR_RETURN:
        text_appendf(&w, "return");
        if (instruction->left.kind != OPERAND_NONE) {
            text_appendf(&w, " ");
            text_append_operand(&w, instruction->left, symbols);
        }
        break;
    }
    return true;
}

static void write_literal(FILE *output, const AstNode *node)
{
    static const char *const names[] = {
        [AST_INTEGER] = "integer", [AST_FLOATING] = "floating", [AST_CHARACTER] = "character", [AST_STRING] = "string",
    };
    if (node->kind == AST_STRING_LITERAL) {
        fputs("{\"kind\":\"literal\",\"literalKind\":\"string\",\"segments\":[", output);
        for (const AstNode *segment = node->as.list.first; segment != NULL; segment = segment->next) {
            const AstText text = segment->as.literal.text;
            cli_write_string(output, text.data, text.length);
            if (segment->next != NULL) {
                fputc(',', output);
            }
        }
        fputs("]}", output);
        return;
    }
    fprintf(output, "{\"kind\":\"literal\",\"literalKind\":\"%s\",\"text\":", names[node->as.literal.kind]);
    const AstText text = node->as.literal.text;
    cli_write_string(output, text.data, text.length);
    fputc('}', output);
}

static void write_operand(FILE *output, const char *field, Operand operand)
{
    fprintf(output, ",\"%s\":", field);
    switch (operand.kind) {
    case OPERAND_NONE:
        fputs("null", output);
        break;
    case OPERAND_TEMPORARY:
    case OPERAND_SYMBOL:
        fprintf(output, "{\"kind\":\"%s\",\"id\":%zu}", operand.kind == OPERAND_SYMBOL ? "symbol" : "temp", operand.number);
        break;
    case OPERAND_LITERAL:
        write_literal(output, operand.literal);
        break;
    case OPERAND_BOOLEAN:
        fprintf(output, "{\"kind\":\"literal\",\"literalKind\":\"integer\",\"text\":\"%zu\"}", operand.number);
        break;
    case OPERAND_INT_CONST:
        fprintf(output, "{\"kind\":\"literal\",\"literalKind\":\"integer\",\"text\":\"%lld\"}", (long long)operand.int_value);
        break;
    case OPERAND_FLOAT_CONST: {
        char buf[64];
        snprintf(buf, sizeof(buf), operand.const_type == AST_TYPE_FLOAT ? "%.9g" : "%.17g", operand.float_value);
        fputs("{\"kind\":\"literal\",\"literalKind\":\"floating\",\"text\":", output);
        cli_write_string(output, buf, strlen(buf));
        fputc('}', output);
        break;
    }
    }
}

static void write_instruction(FILE *output, const Instruction *instruction)
{
    static const char *const operations[] = {
        [IR_GLOBAL] = "global", [IR_LOCAL] = "local", [IR_FUNCTION] = "function", [IR_PARAMETER] = "parameter",
        [IR_END_FUNCTION] = "end-function", [IR_LOAD] = "load", [IR_STORE] = "store", [IR_BINARY] = "binary",
        [IR_UNARY] = "unary", [IR_MOVE] = "move", [IR_TRUTH] = "truth", [IR_LABEL] = "label", [IR_JUMP] = "jump",
        [IR_BRANCH_ZERO] = "branch-zero", [IR_BRANCH_NONZERO] = "branch-nonzero", [IR_ARGUMENT] = "argument",
        [IR_CALL] = "call", [IR_RETURN] = "return",
    };
    fprintf(output, "{\"op\":\"%s\",\"range\":", operations[instruction->op]);
    cli_write_range(output, instruction->range);
    switch (instruction->op) {
    case IR_PARAMETER:
        fprintf(output, ",\"index\":%zu", instruction->argument);
        /* fall through */
    case IR_GLOBAL:
    case IR_LOCAL:
    case IR_FUNCTION:
    case IR_END_FUNCTION:
        write_operand(output, "symbol", instruction->result);
        break;
    case IR_LOAD:
        write_operand(output, "result", instruction->result);
        write_operand(output, "source", instruction->left);
        break;
    case IR_STORE:
        write_operand(output, "target", instruction->result);
        write_operand(output, "value", instruction->left);
        break;
    case IR_BINARY:
    case IR_UNARY:
        write_operand(output, "result", instruction->result);
        fputs(",\"operator\":", output);
        cli_write_string(output, instruction->operator.data, instruction->operator.length);
        if (instruction->op == IR_BINARY) {
            write_operand(output, "left", instruction->left);
            write_operand(output, "right", instruction->right);
        } else {
            write_operand(output, "operand", instruction->left);
        }
        break;
    case IR_MOVE:
    case IR_TRUTH:
        write_operand(output, "result", instruction->result);
        write_operand(output, "value", instruction->left);
        break;
    case IR_LABEL:
        fprintf(output, ",\"label\":%zu", instruction->label);
        break;
    case IR_BRANCH_ZERO:
    case IR_BRANCH_NONZERO:
        write_operand(output, "value", instruction->left);
        /* fall through */
    case IR_JUMP:
        fprintf(output, ",\"target\":%zu", instruction->label);
        break;
    case IR_ARGUMENT:
        fprintf(output, ",\"callSite\":%zu,\"index\":%zu", instruction->call_site, instruction->argument);
        write_operand(output, "value", instruction->left);
        break;
    case IR_CALL:
        fprintf(output, ",\"callSite\":%zu,\"argumentCount\":%zu", instruction->call_site, instruction->argument);
        write_operand(output, "result", instruction->result);
        write_operand(output, "callee", instruction->left);
        break;
    case IR_RETURN:
        write_operand(output, "value", instruction->left);
        break;
    }
    fputc('}', output);
}

static void write_section(FILE *output, const IrProgram *program, bool initializer)
{
    bool first = true;
    for (size_t index = 0; index < program->count; ++index) {
        const Instruction *instruction = &program->instructions[index];
        if (instruction->initializer == initializer) {
            if (!first) {
                fputc(',', output);
            }
            write_instruction(output, instruction);
            first = false;
        }
    }
}

void ir_write_body_json(FILE *output, const IrProgram *program)
{
    fputs("{\"initializers\":[", output);
    write_section(output, program, true);
    fputs("],\"instructions\":[", output);
    write_section(output, program, false);
    fputs("]}", output);
}

void ir_write_json(FILE *output, const IrProgram *program)
{
    fputs("{\"kind\":\"ir\",\"initializers\":[", output);
    write_section(output, program, true);
    fputs("],\"instructions\":[", output);
    write_section(output, program, false);
    fputs("]}", output);
}
