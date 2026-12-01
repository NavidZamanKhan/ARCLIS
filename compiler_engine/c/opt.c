#include "opt.h"
#include "cli_io.h"

#include <limits.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define OPT_MAX_TRANSFORMS 128u
#define OPT_MAX_ITERATIONS 6u
#define OPT_TEXT_BUF 256u

static char *dup_str(const char *src)
{
    if (src == NULL) {
        return NULL;
    }
    const size_t len = strlen(src);
    char *copy = malloc(len + 1);
    if (copy != NULL) {
        memcpy(copy, src, len + 1);
    }
    return copy;
}

static size_t count_section(const IrProgram *program, bool initializer)
{
    size_t n = 0;
    for (size_t i = 0; i < program->count; ++i) {
        if (program->instructions[i].initializer == initializer) {
            ++n;
        }
    }
    return n;
}

static void record_pass(OptResult *result, const char *pass)
{
    for (size_t i = 0; i < result->applied_count; ++i) {
        if (strcmp(result->applied_passes[i], pass) == 0) {
            return;
        }
    }
    if (result->applied_count == result->applied_capacity) {
        const size_t next = result->applied_capacity == 0 ? 16 : result->applied_capacity * 2;
        const char **grown = realloc((void *)result->applied_passes, next * sizeof(*grown));
        if (grown == NULL) {
            return;
        }
        result->applied_passes = grown;
        result->applied_capacity = next;
    }
    result->applied_passes[result->applied_count++] = pass;
}

static void record_transform(OptResult *result, const char *pass, bool initializer,
                             const char *before, const char *after, const char *reason, LexerRange range)
{
    record_pass(result, pass);
    if (result->transform_count >= OPT_MAX_TRANSFORMS) {
        return;
    }
    if (result->transform_count == result->transform_capacity) {
        const size_t next = result->transform_capacity == 0 ? 32 : result->transform_capacity * 2;
        OptTransform *grown = realloc(result->transforms, next * sizeof(*grown));
        if (grown == NULL) {
            return;
        }
        result->transforms = grown;
        result->transform_capacity = next;
    }
    result->transforms[result->transform_count++] = (OptTransform){
        .pass = pass,
        .section = initializer ? "initializers" : "instructions",
        .before = dup_str(before),
        .after = dup_str(after),
        .reason = dup_str(reason),
        .range = range,
    };
}

static Operand make_int_const(int64_t val, AstType type)
{
    return (Operand){
        .kind = OPERAND_INT_CONST,
        .const_type = (type == AST_TYPE_CHAR) ? AST_TYPE_CHAR : AST_TYPE_INT,
        .int_value = (type == AST_TYPE_CHAR) ? (int64_t)(int8_t)val : (int64_t)(int32_t)val,
    };
}

static Operand make_float_const(double val, AstType type)
{
    return (Operand){
        .kind = OPERAND_FLOAT_CONST,
        .const_type = (type == AST_TYPE_FLOAT) ? AST_TYPE_FLOAT : AST_TYPE_DOUBLE,
        .float_value = (type == AST_TYPE_FLOAT) ? (double)(float)val : val,
    };
}

static bool convert_const_for_type(Operand src, AstType target, Operand *out)
{
    AstType src_type = AST_TYPE_VOID;
    int64_t iv = 0;
    double dv = 0.0;
    if (!ir_operand_as_const(&src, &src_type, &iv, &dv)) {
        return false;
    }
    const bool src_is_fp = (src_type == AST_TYPE_FLOAT || src_type == AST_TYPE_DOUBLE);
    if (target == AST_TYPE_CHAR) {
        if (src_is_fp) {
            if (!isfinite(dv) || dv < -128.0 || dv > 127.0) {
                return false;
            }
            *out = make_int_const((int64_t)(int8_t)dv, AST_TYPE_CHAR);
            return true;
        }
        *out = make_int_const((int64_t)(int8_t)iv, AST_TYPE_CHAR);
        return true;
    }
    if (target == AST_TYPE_INT) {
        if (src_is_fp) {
            if (!isfinite(dv) || dv < (double)INT32_MIN || dv > (double)INT32_MAX) {
                return false;
            }
            *out = make_int_const((int64_t)(int32_t)dv, AST_TYPE_INT);
            return true;
        }
        *out = make_int_const((int64_t)(int32_t)iv, AST_TYPE_INT);
        return true;
    }
    if (target == AST_TYPE_FLOAT) {
        const float f = src_is_fp ? (float)dv : (float)iv;
        if (!isfinite(f)) {
            return false;
        }
        *out = make_float_const((double)f, AST_TYPE_FLOAT);
        return true;
    }
    if (target == AST_TYPE_DOUBLE) {
        const double d = src_is_fp ? dv : (double)iv;
        if (!isfinite(d)) {
            return false;
        }
        *out = make_float_const(d, AST_TYPE_DOUBLE);
        return true;
    }
    return false;
}

static bool const_is_zero(Operand op)
{
    AstType t = AST_TYPE_VOID;
    int64_t iv = 0;
    double dv = 0.0;
    if (!ir_operand_as_const(&op, &t, &iv, &dv)) {
        return false;
    }
    if (t == AST_TYPE_FLOAT || t == AST_TYPE_DOUBLE) {
        return dv == 0.0;
    }
    return iv == 0;
}

static bool const_is_nonzero(Operand op)
{
    AstType t = AST_TYPE_VOID;
    int64_t iv = 0;
    double dv = 0.0;
    if (!ir_operand_as_const(&op, &t, &iv, &dv)) {
        return false;
    }
    if (t == AST_TYPE_FLOAT || t == AST_TYPE_DOUBLE) {
        return dv != 0.0;
    }
    return iv != 0;
}

static bool operands_same_temp(Operand a, Operand b)
{
    return a.kind == OPERAND_TEMPORARY && b.kind == OPERAND_TEMPORARY && a.number == b.number;
}

static bool op_is(AstText op, const char *lit)
{
    const size_t len = strlen(lit);
    return op.length == len && memcmp(op.data, lit, len) == 0;
}

static bool is_local_nonstatic_symbol(const SymbolTable *symbols, Operand op)
{
    if (op.kind != OPERAND_SYMBOL || symbols == NULL || op.number == 0 || op.number > symbols->symbol_count) {
        return false;
    }
    const Symbol *sym = &symbols->symbols[op.number - 1];
    return !sym->is_static && sym->scope > 1 && sym->kind != SYMBOL_FUNCTION;
}

typedef struct {
    bool has_const;
    Operand const_val;
    size_t copy_temp;
} TempKnowledge;

typedef struct {
    bool has_const;
    Operand const_val;
    size_t copy_temp;
} SymKnowledge;

typedef struct {
    TempKnowledge *temps;
    size_t temp_cap;
    SymKnowledge *syms;
    size_t sym_cap;
} BlockKnowledge;

static void block_knowledge_clear_temps(BlockKnowledge *bk)
{
    if (bk->temps != NULL && bk->temp_cap > 0) {
        memset(bk->temps, 0, bk->temp_cap * sizeof(*bk->temps));
    }
}

static void block_knowledge_clear_syms(BlockKnowledge *bk)
{
    if (bk->syms != NULL && bk->sym_cap > 0) {
        memset(bk->syms, 0, bk->sym_cap * sizeof(*bk->syms));
    }
}

static void block_knowledge_clear_all(BlockKnowledge *bk)
{
    block_knowledge_clear_temps(bk);
    block_knowledge_clear_syms(bk);
}

static void block_knowledge_invalidate_temp(BlockKnowledge *bk, size_t temp_id)
{
    if (temp_id < bk->temp_cap) {
        bk->temps[temp_id] = (TempKnowledge){0};
    }
    for (size_t i = 0; i < bk->temp_cap; ++i) {
        if (bk->temps[i].copy_temp == temp_id) {
            bk->temps[i].copy_temp = 0;
        }
    }
    for (size_t i = 0; i < bk->sym_cap; ++i) {
        if (bk->syms[i].copy_temp == temp_id) {
            bk->syms[i].copy_temp = 0;
        }
    }
}

static Operand resolve_operand(const BlockKnowledge *bk, const IrProgram *prog, Operand op, const char **pass_used)
{
    if (op.kind != OPERAND_TEMPORARY || op.number >= bk->temp_cap) {
        return op;
    }
    size_t cur = op.number;
    for (size_t depth = 0; depth < 16; ++depth) {
        const TempKnowledge *tk = &bk->temps[cur];
        if (tk->has_const) {
            *pass_used = "constant-propagation";
            return tk->const_val;
        }
        if (tk->copy_temp != 0 && tk->copy_temp < bk->temp_cap && tk->copy_temp != cur) {
            if (prog->temp_types != NULL && cur <= prog->temp_count && tk->copy_temp <= prog->temp_count
                && prog->temp_types[cur] == prog->temp_types[tk->copy_temp]) {
                cur = tk->copy_temp;
                *pass_used = "copy-propagation";
                continue;
            }
        }
        break;
    }
    if (cur != op.number) {
        return (Operand){.kind = OPERAND_TEMPORARY, .number = cur};
    }
    return op;
}

static bool pass_propagate(IrProgram *program, const SymbolTable *symbols, OptResult *result)
{
    bool changed = false;
    BlockKnowledge bk = {
        .temp_cap = program->temp_count + 1,
        .sym_cap = symbols != NULL ? symbols->symbol_count + 1 : 1,
    };
    bk.temps = calloc(bk.temp_cap, sizeof(*bk.temps));
    bk.syms = calloc(bk.sym_cap, sizeof(*bk.syms));
    if (bk.temps == NULL || bk.syms == NULL) {
        free(bk.temps);
        free(bk.syms);
        return false;
    }

    bool prev_init = false;
    for (size_t i = 0; i < program->count; ++i) {
        Instruction *inst = &program->instructions[i];
        if (i == 0 || inst->initializer != prev_init) {
            block_knowledge_clear_all(&bk);
            prev_init = inst->initializer;
        }

        if (inst->op == IR_FUNCTION || inst->op == IR_END_FUNCTION || inst->op == IR_LABEL) {
            block_knowledge_clear_all(&bk);
            continue;
        }

        char before_buf[OPT_TEXT_BUF];
        ir_write_instruction_text(inst, symbols, before_buf, sizeof(before_buf));
        const char *pass_used = NULL;

        if (inst->op == IR_LOAD) {
            if (is_local_nonstatic_symbol(symbols, inst->left) && inst->left.number < bk.sym_cap
                && inst->result.kind == OPERAND_TEMPORARY && inst->result.number < bk.temp_cap) {
                const SymKnowledge *sk = &bk.syms[inst->left.number];
                if (sk->has_const) {
                    inst->op = IR_MOVE;
                    inst->left = sk->const_val;
                    char after_buf[OPT_TEXT_BUF];
                    ir_write_instruction_text(inst, symbols, after_buf, sizeof(after_buf));
                    record_transform(result, "constant-propagation", inst->initializer, before_buf, after_buf,
                                     "Propagated known local variable constant into load.", inst->range);
                    bk.temps[inst->result.number] = (TempKnowledge){.has_const = true, .const_val = sk->const_val};
                    changed = true;
                    continue;
                }
                if (sk->copy_temp != 0 && sk->copy_temp < bk.temp_cap) {
                    const AstType sym_t = ir_operand_type(program, symbols, inst->left);
                    const AstType tmp_t = ir_operand_type(program, symbols, (Operand){.kind = OPERAND_TEMPORARY, .number = sk->copy_temp});
                    if (sym_t == tmp_t) {
                        inst->op = IR_MOVE;
                        inst->left = (Operand){.kind = OPERAND_TEMPORARY, .number = sk->copy_temp};
                        char after_buf[OPT_TEXT_BUF];
                        ir_write_instruction_text(inst, symbols, after_buf, sizeof(after_buf));
                        record_transform(result, "copy-propagation", inst->initializer, before_buf, after_buf,
                                         "Replaced redundant local load with previously stored temporary.", inst->range);
                        bk.temps[inst->result.number] = (TempKnowledge){.copy_temp = sk->copy_temp};
                        changed = true;
                        continue;
                    }
                }
            }
            if (inst->result.kind == OPERAND_TEMPORARY) {
                block_knowledge_invalidate_temp(&bk, inst->result.number);
            }
            continue;
        }

        if (inst->op == IR_BINARY || inst->op == IR_UNARY || inst->op == IR_MOVE || inst->op == IR_TRUTH
            || inst->op == IR_STORE || inst->op == IR_ARGUMENT || inst->op == IR_RETURN
            || inst->op == IR_BRANCH_ZERO || inst->op == IR_BRANCH_NONZERO) {
            if (inst->left.kind == OPERAND_TEMPORARY) {
                const char *p = NULL;
                const Operand rep = resolve_operand(&bk, program, inst->left, &p);
                if (rep.kind != inst->left.kind || rep.number != inst->left.number) {
                    inst->left = rep;
                    pass_used = p;
                }
            }
            if (inst->op == IR_BINARY && inst->right.kind == OPERAND_TEMPORARY) {
                const char *p = NULL;
                const Operand rep = resolve_operand(&bk, program, inst->right, &p);
                if (rep.kind != inst->right.kind || rep.number != inst->right.number) {
                    inst->right = rep;
                    if (pass_used == NULL) {
                        pass_used = p;
                    }
                }
            }
            if (pass_used != NULL) {
                char after_buf[OPT_TEXT_BUF];
                ir_write_instruction_text(inst, symbols, after_buf, sizeof(after_buf));
                record_transform(result, pass_used, inst->initializer, before_buf, after_buf,
                                 strcmp(pass_used, "constant-propagation") == 0
                                     ? "Substituted known compile-time constant into operand."
                                     : "Substituted copied temporary into operand.",
                                 inst->range);
                changed = true;
            }
        }

        if (inst->result.kind == OPERAND_TEMPORARY) {
            block_knowledge_invalidate_temp(&bk, inst->result.number);
            if (inst->op == IR_MOVE && inst->result.number < bk.temp_cap) {
                Operand converted = {0};
                if (convert_const_for_type(inst->left, inst->value_type, &converted)) {
                    bk.temps[inst->result.number] = (TempKnowledge){.has_const = true, .const_val = converted};
                } else if (inst->left.kind == OPERAND_TEMPORARY && inst->left.number < bk.temp_cap) {
                    bk.temps[inst->result.number] = (TempKnowledge){.copy_temp = inst->left.number};
                }
            }
        }

        if (inst->op == IR_STORE && inst->result.kind == OPERAND_SYMBOL && inst->result.number < bk.sym_cap) {
            bk.syms[inst->result.number] = (SymKnowledge){0};
            if (is_local_nonstatic_symbol(symbols, inst->result)) {
                const AstType sym_t = ir_operand_type(program, symbols, inst->result);
                Operand converted = {0};
                if (convert_const_for_type(inst->left, sym_t, &converted)) {
                    bk.syms[inst->result.number] = (SymKnowledge){.has_const = true, .const_val = converted};
                } else if (inst->left.kind == OPERAND_TEMPORARY
                           && ir_operand_type(program, symbols, inst->left) == sym_t) {
                    bk.syms[inst->result.number] = (SymKnowledge){.copy_temp = inst->left.number};
                }
            }
        }

        if (inst->op == IR_CALL) {
            for (size_t s = 1; s < bk.sym_cap; ++s) {
                if (!is_local_nonstatic_symbol(symbols, (Operand){.kind = OPERAND_SYMBOL, .number = s})) {
                    bk.syms[s] = (SymKnowledge){0};
                }
            }
        }

        if (inst->op == IR_JUMP || inst->op == IR_BRANCH_ZERO || inst->op == IR_BRANCH_NONZERO || inst->op == IR_RETURN) {
            block_knowledge_clear_all(&bk);
        }
    }

    free(bk.temps);
    free(bk.syms);
    return changed;
}

static bool fold_int_binary(AstText op, int64_t l, int64_t r, Operand *out)
{
    const int32_t a = (int32_t)l;
    const int32_t b = (int32_t)r;
    if (op_is(op, "+")) {
        const int64_t res = (int64_t)a + (int64_t)b;
        if (res < INT32_MIN || res > INT32_MAX) return false;
        *out = make_int_const(res, AST_TYPE_INT);
        return true;
    }
    if (op_is(op, "-")) {
        const int64_t res = (int64_t)a - (int64_t)b;
        if (res < INT32_MIN || res > INT32_MAX) return false;
        *out = make_int_const(res, AST_TYPE_INT);
        return true;
    }
    if (op_is(op, "*")) {
        const int64_t res = (int64_t)a * (int64_t)b;
        if (res < INT32_MIN || res > INT32_MAX) return false;
        *out = make_int_const(res, AST_TYPE_INT);
        return true;
    }
    if (op_is(op, "/")) {
        if (b == 0 || (a == INT32_MIN && b == -1)) return false;
        *out = make_int_const((int64_t)(a / b), AST_TYPE_INT);
        return true;
    }
    if (op_is(op, "%")) {
        if (b == 0 || (a == INT32_MIN && b == -1)) return false;
        *out = make_int_const((int64_t)(a % b), AST_TYPE_INT);
        return true;
    }
    if (op_is(op, "==")) { *out = make_int_const(a == b ? 1 : 0, AST_TYPE_INT); return true; }
    if (op_is(op, "!=")) { *out = make_int_const(a != b ? 1 : 0, AST_TYPE_INT); return true; }
    if (op_is(op, "<"))  { *out = make_int_const(a <  b ? 1 : 0, AST_TYPE_INT); return true; }
    if (op_is(op, "<=")) { *out = make_int_const(a <= b ? 1 : 0, AST_TYPE_INT); return true; }
    if (op_is(op, ">"))  { *out = make_int_const(a >  b ? 1 : 0, AST_TYPE_INT); return true; }
    if (op_is(op, ">=")) { *out = make_int_const(a >= b ? 1 : 0, AST_TYPE_INT); return true; }
    return false;
}

static bool fold_fp_binary(AstText op, AstType arith_type, double l, double r, Operand *out)
{
    if (!isfinite(l) || !isfinite(r)) {
        return false;
    }
    if (arith_type == AST_TYPE_FLOAT) {
        const float a = (float)l;
        const float b = (float)r;
        float res = 0.0f;
        if (op_is(op, "+")) res = a + b;
        else if (op_is(op, "-")) res = a - b;
        else if (op_is(op, "*")) res = a * b;
        else if (op_is(op, "/")) { if (b == 0.0f) return false; res = a / b; }
        else {
            if (op_is(op, "==")) { *out = make_int_const(a == b ? 1 : 0, AST_TYPE_INT); return true; }
            if (op_is(op, "!=")) { *out = make_int_const(a != b ? 1 : 0, AST_TYPE_INT); return true; }
            if (op_is(op, "<"))  { *out = make_int_const(a <  b ? 1 : 0, AST_TYPE_INT); return true; }
            if (op_is(op, "<=")) { *out = make_int_const(a <= b ? 1 : 0, AST_TYPE_INT); return true; }
            if (op_is(op, ">"))  { *out = make_int_const(a >  b ? 1 : 0, AST_TYPE_INT); return true; }
            if (op_is(op, ">=")) { *out = make_int_const(a >= b ? 1 : 0, AST_TYPE_INT); return true; }
            return false;
        }
        if (!isfinite(res)) return false;
        *out = make_float_const((double)res, AST_TYPE_FLOAT);
        return true;
    }
    double res = 0.0;
    if (op_is(op, "+")) res = l + r;
    else if (op_is(op, "-")) res = l - r;
    else if (op_is(op, "*")) res = l * r;
    else if (op_is(op, "/")) { if (r == 0.0) return false; res = l / r; }
    else {
        if (op_is(op, "==")) { *out = make_int_const(l == r ? 1 : 0, AST_TYPE_INT); return true; }
        if (op_is(op, "!=")) { *out = make_int_const(l != r ? 1 : 0, AST_TYPE_INT); return true; }
        if (op_is(op, "<"))  { *out = make_int_const(l <  r ? 1 : 0, AST_TYPE_INT); return true; }
        if (op_is(op, "<=")) { *out = make_int_const(l <= r ? 1 : 0, AST_TYPE_INT); return true; }
        if (op_is(op, ">"))  { *out = make_int_const(l >  r ? 1 : 0, AST_TYPE_INT); return true; }
        if (op_is(op, ">=")) { *out = make_int_const(l >= r ? 1 : 0, AST_TYPE_INT); return true; }
        return false;
    }
    if (!isfinite(res)) return false;
    *out = make_float_const(res, AST_TYPE_DOUBLE);
    return true;
}

static bool pass_fold_and_simplify(IrProgram *program, const SymbolTable *symbols, OptResult *result)
{
    bool changed = false;
    for (size_t i = 0; i < program->count; ++i) {
        Instruction *inst = &program->instructions[i];
        char before_buf[OPT_TEXT_BUF];
        ir_write_instruction_text(inst, symbols, before_buf, sizeof(before_buf));

        if (inst->op == IR_BINARY) {
            AstType lt = AST_TYPE_VOID, rt = AST_TYPE_VOID;
            int64_t li = 0, ri = 0;
            double ld = 0.0, rd = 0.0;
            const bool lc = ir_operand_as_const(&inst->left, &lt, &li, &ld);
            const bool rc = ir_operand_as_const(&inst->right, &rt, &ri, &rd);
            if (lc && rc) {
                const AstType arith = ir_usual_arithmetic_type(lt, rt);
                Operand folded = {0};
                const bool ok = (arith == AST_TYPE_FLOAT || arith == AST_TYPE_DOUBLE)
                    ? fold_fp_binary(inst->operator, arith, ld, rd, &folded)
                    : fold_int_binary(inst->operator, li, ri, &folded);
                if (ok) {
                    inst->op = IR_MOVE;
                    inst->left = folded;
                    inst->right = (Operand){0};
                    inst->operator = (AstText){0};
                    char after_buf[OPT_TEXT_BUF];
                    ir_write_instruction_text(inst, symbols, after_buf, sizeof(after_buf));
                    record_transform(result, "constant-folding", inst->initializer, before_buf, after_buf,
                                     "Evaluated compile-time constant binary expression.", inst->range);
                    changed = true;
                    continue;
                }
            }

            /* Algebraic simplification (strictly for integral operands). */
            const AstType op_lt = ir_operand_type(program, symbols, inst->left);
            const AstType op_rt = ir_operand_type(program, symbols, inst->right);
            const bool both_integral = (op_lt == AST_TYPE_INT || op_lt == AST_TYPE_CHAR)
                                    && (op_rt == AST_TYPE_INT || op_rt == AST_TYPE_CHAR);
            if (both_integral) {
                Operand simplified = {0};
                const char *reason = NULL;
                if (op_is(inst->operator, "+") && rc && ri == 0) {
                    simplified = inst->left;
                    reason = "Simplified x + 0 to x (additive identity).";
                } else if (op_is(inst->operator, "+") && lc && li == 0) {
                    simplified = inst->right;
                    reason = "Simplified 0 + x to x (additive identity).";
                } else if (op_is(inst->operator, "-") && rc && ri == 0) {
                    simplified = inst->left;
                    reason = "Simplified x - 0 to x (subtractive identity).";
                } else if (op_is(inst->operator, "-") && operands_same_temp(inst->left, inst->right)) {
                    simplified = make_int_const(0, AST_TYPE_INT);
                    reason = "Simplified x - x to 0 (self-subtraction).";
                } else if (op_is(inst->operator, "*") && rc && ri == 1) {
                    simplified = inst->left;
                    reason = "Simplified x * 1 to x (multiplicative identity).";
                } else if (op_is(inst->operator, "*") && lc && li == 1) {
                    simplified = inst->right;
                    reason = "Simplified 1 * x to x (multiplicative identity).";
                } else if (op_is(inst->operator, "*") && ((rc && ri == 0) || (lc && li == 0))) {
                    simplified = make_int_const(0, AST_TYPE_INT);
                    reason = "Simplified multiplication by 0 to 0.";
                } else if (op_is(inst->operator, "/") && rc && ri == 1) {
                    simplified = inst->left;
                    reason = "Simplified x / 1 to x (division by 1 identity).";
                }
                if (reason != NULL) {
                    inst->op = IR_MOVE;
                    inst->left = simplified;
                    inst->right = (Operand){0};
                    inst->operator = (AstText){0};
                    char after_buf[OPT_TEXT_BUF];
                    ir_write_instruction_text(inst, symbols, after_buf, sizeof(after_buf));
                    record_transform(result, "algebraic-simplification", inst->initializer, before_buf, after_buf,
                                     reason, inst->range);
                    changed = true;
                    continue;
                }
            }
        } else if (inst->op == IR_UNARY) {
            AstType lt = AST_TYPE_VOID;
            int64_t li = 0;
            double ld = 0.0;
            if (ir_operand_as_const(&inst->left, &lt, &li, &ld)) {
                Operand folded = {0};
                bool ok = false;
                if (op_is(inst->operator, "+")) {
                    ok = true;
                    folded = (lt == AST_TYPE_FLOAT || lt == AST_TYPE_DOUBLE)
                        ? make_float_const(ld, lt)
                        : make_int_const(li, AST_TYPE_INT);
                } else if (op_is(inst->operator, "-")) {
                    if (lt == AST_TYPE_FLOAT || lt == AST_TYPE_DOUBLE) {
                        if (isfinite(-ld)) {
                            folded = make_float_const(-ld, lt);
                            ok = true;
                        }
                    } else if ((int32_t)li != INT32_MIN) {
                        folded = make_int_const(-(int64_t)(int32_t)li, AST_TYPE_INT);
                        ok = true;
                    }
                } else if (op_is(inst->operator, "!")) {
                    const bool is_zero = (lt == AST_TYPE_FLOAT || lt == AST_TYPE_DOUBLE) ? (ld == 0.0) : (li == 0);
                    folded = make_int_const(is_zero ? 1 : 0, AST_TYPE_INT);
                    ok = true;
                }
                if (ok) {
                    inst->op = IR_MOVE;
                    inst->left = folded;
                    inst->operator = (AstText){0};
                    char after_buf[OPT_TEXT_BUF];
                    ir_write_instruction_text(inst, symbols, after_buf, sizeof(after_buf));
                    record_transform(result, "constant-folding", inst->initializer, before_buf, after_buf,
                                     "Evaluated compile-time constant unary expression.", inst->range);
                    changed = true;
                    continue;
                }
            } else if (op_is(inst->operator, "+")) {
                const AstType op_t = ir_operand_type(program, symbols, inst->left);
                if (op_t == AST_TYPE_INT || op_t == AST_TYPE_CHAR) {
                    inst->op = IR_MOVE;
                    inst->operator = (AstText){0};
                    char after_buf[OPT_TEXT_BUF];
                    ir_write_instruction_text(inst, symbols, after_buf, sizeof(after_buf));
                    record_transform(result, "algebraic-simplification", inst->initializer, before_buf, after_buf,
                                     "Simplified unary +x to x.", inst->range);
                    changed = true;
                    continue;
                }
            }
        } else if (inst->op == IR_TRUTH) {
            AstType lt = AST_TYPE_VOID;
            int64_t li = 0;
            double ld = 0.0;
            if (ir_operand_as_const(&inst->left, &lt, &li, &ld)) {
                const bool nz = (lt == AST_TYPE_FLOAT || lt == AST_TYPE_DOUBLE) ? (ld != 0.0) : (li != 0);
                inst->op = IR_MOVE;
                inst->left = make_int_const(nz ? 1 : 0, AST_TYPE_INT);
                char after_buf[OPT_TEXT_BUF];
                ir_write_instruction_text(inst, symbols, after_buf, sizeof(after_buf));
                record_transform(result, "constant-folding", inst->initializer, before_buf, after_buf,
                                 "Folded compile-time truthiness check.", inst->range);
                changed = true;
            }
        }
    }
    return changed;
}

static bool pass_branches_and_unreachable(IrProgram *program, const SymbolTable *symbols, OptResult *result)
{
    bool changed = false;
    bool *keep = malloc((program->count > 0 ? program->count : 1) * sizeof(*keep));
    if (keep == NULL) {
        return false;
    }
    for (size_t i = 0; i < program->count; ++i) {
        keep[i] = true;
    }

    /* 1. Constant branch simplification & redundant jump-to-next-label removal. */
    for (size_t i = 0; i < program->count; ++i) {
        Instruction *inst = &program->instructions[i];
        char before_buf[OPT_TEXT_BUF];
        if (inst->op == IR_BRANCH_ZERO || inst->op == IR_BRANCH_NONZERO) {
            const bool is_zero = const_is_zero(inst->left);
            const bool is_nz = const_is_nonzero(inst->left);
            if (is_zero || is_nz) {
                ir_write_instruction_text(inst, symbols, before_buf, sizeof(before_buf));
                const bool take = (inst->op == IR_BRANCH_ZERO) ? is_zero : is_nz;
                if (take) {
                    inst->op = IR_JUMP;
                    inst->left = (Operand){0};
                    inst->value_type = AST_TYPE_VOID;
                    char after_buf[OPT_TEXT_BUF];
                    ir_write_instruction_text(inst, symbols, after_buf, sizeof(after_buf));
                    record_transform(result, "branch-simplification", inst->initializer, before_buf, after_buf,
                                     "Replaced always-taken constant conditional branch with unconditional jump.", inst->range);
                } else {
                    keep[i] = false;
                    record_transform(result, "branch-simplification", inst->initializer, before_buf, "(removed)",
                                     "Removed never-taken constant conditional branch.", inst->range);
                }
                changed = true;
            }
        }
        if (keep[i] && inst->op == IR_JUMP && i + 1 < program->count
            && program->instructions[i + 1].op == IR_LABEL
            && program->instructions[i + 1].label == inst->label
            && program->instructions[i + 1].initializer == inst->initializer) {
            ir_write_instruction_text(inst, symbols, before_buf, sizeof(before_buf));
            keep[i] = false;
            record_transform(result, "unreachable-code-elimination", inst->initializer, before_buf, "(removed)",
                             "Removed redundant jump to immediately following label.", inst->range);
            changed = true;
        }
    }

    /* 2. Per-function reachability + dead code after jump/return. */
    const size_t lbl_cap = program->label_count + 1;
    size_t *label_index = malloc(lbl_cap * sizeof(*label_index));
    bool *reachable = malloc((program->count > 0 ? program->count : 1) * sizeof(*reachable));
    size_t *queue = malloc((program->count > 0 ? program->count : 1) * sizeof(*queue));
    bool *label_referenced = calloc(lbl_cap, sizeof(*label_referenced));
    if (label_index != NULL && reachable != NULL && queue != NULL && label_referenced != NULL) {
        for (size_t i = 0; i < program->count; ++i) {
            if (!keep[i] || program->instructions[i].initializer || program->instructions[i].op != IR_FUNCTION) {
                continue;
            }
            size_t fn_start = i;
            size_t fn_end = fn_start;
            while (fn_end < program->count
                   && (program->instructions[fn_end].initializer || program->instructions[fn_end].op != IR_END_FUNCTION)) {
                ++fn_end;
            }
            if (fn_end >= program->count) {
                continue;
            }
            for (size_t l = 0; l < lbl_cap; ++l) {
                label_index[l] = SIZE_MAX;
            }
            for (size_t k = fn_start; k <= fn_end; ++k) {
                reachable[k] = false;
                if (keep[k] && program->instructions[k].op == IR_LABEL && program->instructions[k].label < lbl_cap) {
                    label_index[program->instructions[k].label] = k;
                }
            }
            size_t q_head = 0, q_tail = 0;
            reachable[fn_start] = true;
            queue[q_tail++] = fn_start;
            while (q_head < q_tail) {
                const size_t cur = queue[q_head++];
                const Instruction *ci = &program->instructions[cur];
                if (ci->op == IR_END_FUNCTION) {
                    continue;
                }
                if (ci->op == IR_JUMP || ci->op == IR_BRANCH_ZERO || ci->op == IR_BRANCH_NONZERO) {
                    if (ci->label < lbl_cap && label_index[ci->label] != SIZE_MAX) {
                        const size_t target_idx = label_index[ci->label];
                        if (!reachable[target_idx]) {
                            reachable[target_idx] = true;
                            queue[q_tail++] = target_idx;
                        }
                    }
                }
                if (ci->op != IR_JUMP && ci->op != IR_RETURN) {
                    size_t next = cur + 1;
                    while (next <= fn_end && (!keep[next] || program->instructions[next].initializer)) {
                        ++next;
                    }
                    if (next <= fn_end && !reachable[next]) {
                        reachable[next] = true;
                        queue[q_tail++] = next;
                    }
                }
            }
            for (size_t k = fn_start + 1; k < fn_end; ++k) {
                if (!keep[k] || reachable[k] || program->instructions[k].initializer || program->instructions[k].op == IR_LOCAL) {
                    continue;
                }
                char before_buf[OPT_TEXT_BUF];
                ir_write_instruction_text(&program->instructions[k], symbols, before_buf, sizeof(before_buf));
                keep[k] = false;
                record_transform(result, "unreachable-code-elimination", false, before_buf, "(removed)",
                                 "Eliminated unreachable instruction after unconditional control transfer or dead branch.",
                                 program->instructions[k].range);
                changed = true;
            }
            i = fn_end;
        }

        /* Remove unreferenced labels. */
        for (size_t i = 0; i < program->count; ++i) {
            if (!keep[i]) continue;
            const Instruction *inst = &program->instructions[i];
            if ((inst->op == IR_JUMP || inst->op == IR_BRANCH_ZERO || inst->op == IR_BRANCH_NONZERO)
                && inst->label < lbl_cap) {
                label_referenced[inst->label] = true;
            }
        }
        for (size_t i = 0; i < program->count; ++i) {
            if (!keep[i]) continue;
            const Instruction *inst = &program->instructions[i];
            if (inst->op == IR_LABEL && inst->label < lbl_cap && !label_referenced[inst->label]) {
                char before_buf[OPT_TEXT_BUF];
                ir_write_instruction_text(inst, symbols, before_buf, sizeof(before_buf));
                keep[i] = false;
                record_transform(result, "unreachable-code-elimination", inst->initializer, before_buf, "(removed)",
                                 "Removed unreferenced control-flow label.", inst->range);
                changed = true;
            }
        }
    }

    free(label_index);
    free(reachable);
    free(queue);
    free(label_referenced);

    if (changed) {
        size_t out = 0;
        for (size_t i = 0; i < program->count; ++i) {
            if (keep[i]) {
                program->instructions[out++] = program->instructions[i];
            }
        }
        program->count = out;
    }
    free(keep);
    return changed;
}

static bool inst_is_pure_temp_producer(const Instruction *inst)
{
    if (inst->result.kind != OPERAND_TEMPORARY) {
        return false;
    }
    switch (inst->op) {
    case IR_LOAD:
    case IR_MOVE:
    case IR_TRUTH:
    case IR_UNARY:
        return true;
    case IR_BINARY:
        if (op_is(inst->operator, "/") || op_is(inst->operator, "%")) {
            return const_is_nonzero(inst->right);
        }
        return true;
    default:
        return false;
    }
}

static bool pass_dead_code(IrProgram *program, const SymbolTable *symbols, OptResult *result)
{
    bool changed = false;
    const size_t n = program->count;
    if (n == 0) {
        return false;
    }
    bool *keep = malloc(n * sizeof(*keep));
    size_t *temp_uses = calloc(program->temp_count + 1, sizeof(*temp_uses));
    size_t *sym_loads = calloc(symbols != NULL ? symbols->symbol_count + 1 : 1, sizeof(*sym_loads));
    if (keep == NULL || temp_uses == NULL || sym_loads == NULL) {
        free(keep);
        free(temp_uses);
        free(sym_loads);
        return false;
    }
    for (size_t i = 0; i < n; ++i) {
        keep[i] = true;
        const Instruction *inst = &program->instructions[i];
        if (inst->left.kind == OPERAND_TEMPORARY && inst->left.number <= program->temp_count) {
            ++temp_uses[inst->left.number];
        }
        if (inst->right.kind == OPERAND_TEMPORARY && inst->right.number <= program->temp_count) {
            ++temp_uses[inst->right.number];
        }
        if (inst->op == IR_LOAD && inst->left.kind == OPERAND_SYMBOL && symbols != NULL
            && inst->left.number <= symbols->symbol_count) {
            ++sym_loads[inst->left.number];
        }
    }

    /* 1. Unused temporary producers. */
    for (size_t i = 0; i < n; ++i) {
        const Instruction *inst = &program->instructions[i];
        if (inst_is_pure_temp_producer(inst) && inst->result.number <= program->temp_count
            && temp_uses[inst->result.number] == 0) {
            char before_buf[OPT_TEXT_BUF];
            ir_write_instruction_text(inst, symbols, before_buf, sizeof(before_buf));
            keep[i] = false;
            const char *pass_name = (inst->op == IR_MOVE || inst->op == IR_LOAD)
                ? "redundant-temp-elimination"
                : "dead-code-elimination";
            record_transform(result, pass_name, inst->initializer, before_buf, "(removed)",
                             "Removed side-effect-free instruction whose temporary result is never used.", inst->range);
            changed = true;
        }
    }

    /* 2. Dead stores to local non-static variables that are never loaded anywhere. */
    for (size_t i = 0; i < n; ++i) {
        if (!keep[i]) continue;
        const Instruction *inst = &program->instructions[i];
        if (inst->op == IR_STORE && !inst->initializer && is_local_nonstatic_symbol(symbols, inst->result)
            && inst->result.number <= symbols->symbol_count && sym_loads[inst->result.number] == 0) {
            char before_buf[OPT_TEXT_BUF];
            ir_write_instruction_text(inst, symbols, before_buf, sizeof(before_buf));
            keep[i] = false;
            record_transform(result, "dead-code-elimination", false, before_buf, "(removed)",
                             "Removed dead store to local variable that is never read.", inst->range);
            changed = true;
        }
    }

    /* 3. Overwritten stores to local non-static variables within the same basic block. */
    size_t sym_cap = symbols != NULL ? symbols->symbol_count + 1 : 1;
    size_t *pending_store = malloc(sym_cap * sizeof(*pending_store));
    if (pending_store != NULL) {
        for (size_t s = 0; s < sym_cap; ++s) {
            pending_store[s] = SIZE_MAX;
        }
        for (size_t i = 0; i < n; ++i) {
            if (!keep[i]) continue;
            const Instruction *inst = &program->instructions[i];
            if (inst->initializer || inst->op == IR_FUNCTION || inst->op == IR_END_FUNCTION
                || inst->op == IR_LABEL || inst->op == IR_JUMP || inst->op == IR_BRANCH_ZERO
                || inst->op == IR_BRANCH_NONZERO || inst->op == IR_RETURN) {
                for (size_t s = 0; s < sym_cap; ++s) {
                    pending_store[s] = SIZE_MAX;
                }
                continue;
            }
            if (inst->op == IR_LOAD && inst->left.kind == OPERAND_SYMBOL && inst->left.number < sym_cap) {
                pending_store[inst->left.number] = SIZE_MAX;
            } else if (inst->op == IR_STORE && is_local_nonstatic_symbol(symbols, inst->result)
                       && inst->result.number < sym_cap) {
                const size_t prev_idx = pending_store[inst->result.number];
                if (prev_idx != SIZE_MAX && keep[prev_idx]) {
                    char before_buf[OPT_TEXT_BUF];
                    ir_write_instruction_text(&program->instructions[prev_idx], symbols, before_buf, sizeof(before_buf));
                    keep[prev_idx] = false;
                    record_transform(result, "dead-code-elimination", false, before_buf, "(removed)",
                                     "Removed dead local store overwritten before any read in the same basic block.",
                                     program->instructions[prev_idx].range);
                    changed = true;
                }
                pending_store[inst->result.number] = i;
            }
        }
        free(pending_store);
    }

    if (changed) {
        size_t out = 0;
        for (size_t i = 0; i < n; ++i) {
            if (keep[i]) {
                program->instructions[out++] = program->instructions[i];
            }
        }
        program->count = out;
    }

    free(keep);
    free(temp_uses);
    free(sym_loads);
    return changed;
}

OptResult *opt_optimize(const IrProgram *original, const SymbolTable *symbols)
{
    if (original == NULL) {
        return NULL;
    }
    OptResult *result = calloc(1, sizeof(*result));
    if (result == NULL) {
        return NULL;
    }
    result->optimized = ir_clone(original);
    if (result->optimized == NULL) {
        free(result);
        return NULL;
    }
    result->original_initializers = count_section(original, true);
    result->original_instructions = count_section(original, false);

    for (size_t iter = 0; iter < OPT_MAX_ITERATIONS; ++iter) {
        bool progress = false;
        progress |= pass_propagate(result->optimized, symbols, result);
        progress |= pass_fold_and_simplify(result->optimized, symbols, result);
        progress |= pass_branches_and_unreachable(result->optimized, symbols, result);
        progress |= pass_dead_code(result->optimized, symbols, result);
        if (!progress) {
            break;
        }
    }

    result->optimized_initializers = count_section(result->optimized, true);
    result->optimized_instructions = count_section(result->optimized, false);
    return result;
}

void opt_result_free(OptResult *result)
{
    if (result == NULL) {
        return;
    }
    ir_destroy(result->optimized);
    free((void *)result->applied_passes);
    for (size_t i = 0; i < result->transform_count; ++i) {
        free(result->transforms[i].before);
        free(result->transforms[i].after);
        free(result->transforms[i].reason);
    }
    free(result->transforms);
    free(result);
}

void opt_write_json(FILE *output, const OptResult *result)
{
    const size_t total_before = result->original_initializers + result->original_instructions;
    const size_t total_after = result->optimized_initializers + result->optimized_instructions;
    const size_t removed = total_before > total_after ? total_before - total_after : 0;

    fputs("{\"kind\":\"optimization\",\"ir\":", output);
    ir_write_body_json(output, result->optimized);
    fputs(",\"applied\":[", output);
    for (size_t i = 0; i < result->applied_count; ++i) {
        if (i > 0) fputc(',', output);
        cli_write_string(output, result->applied_passes[i], strlen(result->applied_passes[i]));
    }
    fputs("],\"transformations\":[", output);
    for (size_t i = 0; i < result->transform_count; ++i) {
        const OptTransform *t = &result->transforms[i];
        if (i > 0) fputc(',', output);
        fputs("{\"pass\":", output);
        cli_write_string(output, t->pass, strlen(t->pass));
        fputs(",\"section\":", output);
        cli_write_string(output, t->section, strlen(t->section));
        fputs(",\"before\":", output);
        cli_write_string(output, t->before != NULL ? t->before : "", t->before != NULL ? strlen(t->before) : 0);
        fputs(",\"after\":", output);
        cli_write_string(output, t->after != NULL ? t->after : "", t->after != NULL ? strlen(t->after) : 0);
        fputs(",\"reason\":", output);
        cli_write_string(output, t->reason != NULL ? t->reason : "", t->reason != NULL ? strlen(t->reason) : 0);
        fputs(",\"range\":", output);
        cli_write_range(output, t->range);
        fputc('}', output);
    }
    fprintf(output,
            "],\"stats\":{\"originalInitializers\":%zu,\"optimizedInitializers\":%zu,"
            "\"originalInstructions\":%zu,\"optimizedInstructions\":%zu,\"removed\":%zu}}",
            result->original_initializers, result->optimized_initializers,
            result->original_instructions, result->optimized_instructions, removed);
}
