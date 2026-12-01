#ifndef ARCLIS_IR_H
#define ARCLIS_IR_H

#include "symbol_table.h"

#include <stdint.h>

typedef enum {
    OPERAND_NONE,
    OPERAND_TEMPORARY,
    OPERAND_SYMBOL,
    OPERAND_LITERAL,
    OPERAND_BOOLEAN,
    OPERAND_INT_CONST,
    OPERAND_FLOAT_CONST,
} OperandKind;

typedef struct {
    OperandKind kind;
    size_t number;
    const AstNode *literal;
    AstType const_type;
    int64_t int_value;
    double float_value;
} Operand;

typedef enum {
    IR_GLOBAL,
    IR_LOCAL,
    IR_FUNCTION,
    IR_PARAMETER,
    IR_END_FUNCTION,
    IR_LOAD,
    IR_STORE,
    IR_BINARY,
    IR_UNARY,
    IR_MOVE,
    IR_TRUTH,
    IR_LABEL,
    IR_JUMP,
    IR_BRANCH_ZERO,
    IR_BRANCH_NONZERO,
    IR_ARGUMENT,
    IR_CALL,
    IR_RETURN,
} IrOp;

typedef struct {
    IrOp op;
    const AstNode *source;
    LexerRange range;
    bool initializer;
    AstType value_type;
    Operand result;
    Operand left;
    Operand right;
    AstText operator;
    size_t label;
    size_t call_site;
    size_t argument;
} Instruction;

typedef struct IrProgram {
    Instruction *instructions;
    size_t count;
    size_t capacity;
    AstType *temp_types;
    size_t temp_count;
    size_t temp_capacity;
    size_t label_count;
    size_t call_site_count;
} IrProgram;

/* Generate from the AST and symbol table of a successful semantic analysis.
 * The program borrows AST source text and ranges until it is destroyed. */
IrProgram *ir_generate(const AstTree *tree, const SymbolTable *symbols);
IrProgram *ir_clone(const IrProgram *program);
void ir_write_body_json(FILE *output, const IrProgram *program);
void ir_write_json(FILE *output, const IrProgram *program);
void ir_destroy(IrProgram *program);

bool ir_write_instruction_text(const Instruction *instruction, const SymbolTable *symbols, char *buffer, size_t capacity);
bool ir_parse_int_literal(AstText text, int64_t *value_out);
bool ir_parse_char_literal(AstText text, int32_t *value_out);
bool ir_parse_float_literal(AstText text, double *value_out, bool *is_float32_out);
bool ir_operand_as_const(const Operand *operand, AstType *type_out, int64_t *int_out, double *float_out);
AstType ir_operand_type(const IrProgram *program, const SymbolTable *symbols, Operand operand);
AstType ir_usual_arithmetic_type(AstType left, AstType right);

#endif
