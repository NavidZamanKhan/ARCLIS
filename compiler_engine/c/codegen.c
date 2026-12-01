#include "codegen.h"
#include "cli_io.h"

#include <ctype.h>
#include <math.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    char *data;
    size_t length;
    size_t capacity;
} AsmBuf;

static void buf_append_n(AsmBuf *b, const char *s, size_t n)
{
    if (n == 0) return;
    if (b->length + n + 1 > b->capacity) {
        size_t next = b->capacity == 0 ? 4096 : b->capacity * 2;
        while (next < b->length + n + 1) {
            next *= 2;
        }
        char *grown = realloc(b->data, next);
        if (grown == NULL) return;
        b->data = grown;
        b->capacity = next;
    }
    memcpy(b->data + b->length, s, n);
    b->length += n;
    b->data[b->length] = '\0';
}

static void buf_printf(AsmBuf *b, const char *fmt, ...)
{
    char stack_buf[512];
    va_list args;
    va_start(args, fmt);
    int needed = vsnprintf(stack_buf, sizeof(stack_buf), fmt, args);
    va_end(args);
    if (needed < 0) return;
    if ((size_t)needed < sizeof(stack_buf)) {
        buf_append_n(b, stack_buf, (size_t)needed);
        return;
    }
    char *heap = malloc((size_t)needed + 1);
    if (heap == NULL) return;
    va_start(args, fmt);
    vsnprintf(heap, (size_t)needed + 1, fmt, args);
    va_end(args);
    buf_append_n(b, heap, (size_t)needed);
    free(heap);
}

typedef struct {
    uint32_t bits;
} F32Lit;

typedef struct {
    uint64_t bits;
} F64Lit;

typedef struct {
    const AstNode *node;
} StrLit;

typedef struct {
    F32Lit *f32;
    size_t f32_count;
    size_t f32_cap;
    F64Lit *f64;
    size_t f64_count;
    size_t f64_cap;
    StrLit *strs;
    size_t str_count;
    size_t str_cap;
    bool need_neg_f32;
    bool need_neg_f64;
    bool has_global_init;
    size_t internal_label_seq;
} RodataPool;

static size_t intern_f32(RodataPool *p, float v)
{
    uint32_t bits = 0;
    memcpy(&bits, &v, sizeof(bits));
    for (size_t i = 0; i < p->f32_count; ++i) {
        if (p->f32[i].bits == bits) return i;
    }
    if (p->f32_count == p->f32_cap) {
        size_t next = p->f32_cap == 0 ? 16 : p->f32_cap * 2;
        F32Lit *g = realloc(p->f32, next * sizeof(*g));
        if (g == NULL) return 0;
        p->f32 = g;
        p->f32_cap = next;
    }
    p->f32[p->f32_count] = (F32Lit){.bits = bits};
    return p->f32_count++;
}

static size_t intern_f64(RodataPool *p, double v)
{
    uint64_t bits = 0;
    memcpy(&bits, &v, sizeof(bits));
    for (size_t i = 0; i < p->f64_count; ++i) {
        if (p->f64[i].bits == bits) return i;
    }
    if (p->f64_count == p->f64_cap) {
        size_t next = p->f64_cap == 0 ? 16 : p->f64_cap * 2;
        F64Lit *g = realloc(p->f64, next * sizeof(*g));
        if (g == NULL) return 0;
        p->f64 = g;
        p->f64_cap = next;
    }
    p->f64[p->f64_count] = (F64Lit){.bits = bits};
    return p->f64_count++;
}

static size_t intern_str(RodataPool *p, const AstNode *node)
{
    for (size_t i = 0; i < p->str_count; ++i) {
        if (p->strs[i].node == node) return i;
    }
    if (p->str_count == p->str_cap) {
        size_t next = p->str_cap == 0 ? 16 : p->str_cap * 2;
        StrLit *g = realloc(p->strs, next * sizeof(*g));
        if (g == NULL) return 0;
        p->strs = g;
        p->str_cap = next;
    }
    p->strs[p->str_count] = (StrLit){.node = node};
    return p->str_count++;
}

typedef struct {
    const IrProgram *program;
    const SymbolTable *symbols;
    RodataPool *rodata;
    AsmBuf *text;
    int *temp_offsets;
    int *sym_offsets;
    size_t temp_cap;
    size_t sym_cap;
    int frame_size;
    size_t current_fn_id;
    AstType current_ret_type;
    bool current_is_main;
    size_t in_int_idx;
    size_t in_fp_idx;
    size_t in_stack_idx;
} FnCtx;

static bool is_global_storage_sym(const SymbolTable *symbols, size_t sym_id)
{
    if (symbols == NULL || sym_id == 0 || sym_id > symbols->symbol_count) {
        return false;
    }
    const Symbol *sym = &symbols->symbols[sym_id - 1];
    return sym->kind != SYMBOL_FUNCTION && (sym->scope == 1 || sym->is_static);
}

static void format_global_label(const SymbolTable *symbols, size_t sym_id, char *buf, size_t cap)
{
    const Symbol *sym = &symbols->symbols[sym_id - 1];
    if (!sym->is_static && sym->scope == 1) {
        snprintf(buf, cap, "%.*s", (int)sym->name.length, sym->name.data);
    } else {
        snprintf(buf, cap, ".L_arclis_static_%zu", sym_id);
    }
}

static int slot_offset(const FnCtx *ctx, Operand op)
{
    if (op.kind == OPERAND_TEMPORARY && op.number < ctx->temp_cap) {
        return ctx->temp_offsets[op.number];
    }
    if (op.kind == OPERAND_SYMBOL && op.number < ctx->sym_cap) {
        return ctx->sym_offsets[op.number];
    }
    return 0;
}

static void emit_load_as_int(FnCtx *ctx, Operand op, const char *reg32)
{
    AstType ct = AST_TYPE_VOID;
    int64_t iv = 0;
    double dv = 0.0;
    if (ir_operand_as_const(&op, &ct, &iv, &dv)) {
        const int32_t v = (ct == AST_TYPE_FLOAT || ct == AST_TYPE_DOUBLE) ? (int32_t)dv : (int32_t)iv;
        if (v == 0) {
            buf_printf(ctx->text, "    xorl %s, %s\n", reg32, reg32);
        } else {
            buf_printf(ctx->text, "    movl $%d, %s\n", v, reg32);
        }
        return;
    }
    if (op.kind == OPERAND_LITERAL && op.literal != NULL && op.literal->kind == AST_STRING_LITERAL) {
        buf_printf(ctx->text, "    movl $1, %s\n", reg32);
        return;
    }
    const AstType op_type = ir_operand_type(ctx->program, ctx->symbols, op);
    if (op.kind == OPERAND_SYMBOL && is_global_storage_sym(ctx->symbols, op.number)) {
        char lbl[128];
        format_global_label(ctx->symbols, op.number, lbl, sizeof(lbl));
        if (op_type == AST_TYPE_CHAR) {
            buf_printf(ctx->text, "    movsbl %s(%%rip), %s\n", lbl, reg32);
        } else if (op_type == AST_TYPE_FLOAT) {
            buf_printf(ctx->text, "    cvttss2sil %s(%%rip), %s\n", lbl, reg32);
        } else if (op_type == AST_TYPE_DOUBLE) {
            buf_printf(ctx->text, "    cvttsd2sil %s(%%rip), %s\n", lbl, reg32);
        } else {
            buf_printf(ctx->text, "    movl %s(%%rip), %s\n", lbl, reg32);
        }
        return;
    }
    const int off = slot_offset(ctx, op);
    if (op_type == AST_TYPE_CHAR) {
        buf_printf(ctx->text, "    movsbl %d(%%rbp), %s\n", off, reg32);
    } else if (op_type == AST_TYPE_FLOAT) {
        buf_printf(ctx->text, "    cvttss2sil %d(%%rbp), %s\n", off, reg32);
    } else if (op_type == AST_TYPE_DOUBLE) {
        buf_printf(ctx->text, "    cvttsd2sil %d(%%rbp), %s\n", off, reg32);
    } else {
        buf_printf(ctx->text, "    movl %d(%%rbp), %s\n", off, reg32);
    }
}

static void emit_load_as_float(FnCtx *ctx, Operand op, const char *xmm)
{
    AstType ct = AST_TYPE_VOID;
    int64_t iv = 0;
    double dv = 0.0;
    if (ir_operand_as_const(&op, &ct, &iv, &dv)) {
        const float f = (ct == AST_TYPE_FLOAT || ct == AST_TYPE_DOUBLE) ? (float)dv : (float)iv;
        if (f == 0.0f && !signbit(f)) {
            buf_printf(ctx->text, "    xorps %s, %s\n", xmm, xmm);
        } else {
            const size_t id = intern_f32(ctx->rodata, f);
            buf_printf(ctx->text, "    movss .L_arclis_f32_%zu(%%rip), %s\n", id, xmm);
        }
        return;
    }
    const AstType op_type = ir_operand_type(ctx->program, ctx->symbols, op);
    if (op.kind == OPERAND_SYMBOL && is_global_storage_sym(ctx->symbols, op.number)) {
        char lbl[128];
        format_global_label(ctx->symbols, op.number, lbl, sizeof(lbl));
        if (op_type == AST_TYPE_FLOAT) {
            buf_printf(ctx->text, "    movss %s(%%rip), %s\n", lbl, xmm);
        } else if (op_type == AST_TYPE_DOUBLE) {
            buf_printf(ctx->text, "    cvtsd2ss %s(%%rip), %s\n", lbl, xmm);
        } else if (op_type == AST_TYPE_CHAR) {
            buf_printf(ctx->text, "    movsbl %s(%%rip), %%r10d\n", lbl);
            buf_printf(ctx->text, "    cvtsi2ssl %%r10d, %s\n", xmm);
        } else {
            buf_printf(ctx->text, "    cvtsi2ssl %s(%%rip), %s\n", lbl, xmm);
        }
        return;
    }
    const int off = slot_offset(ctx, op);
    if (op_type == AST_TYPE_FLOAT) {
        buf_printf(ctx->text, "    movss %d(%%rbp), %s\n", off, xmm);
    } else if (op_type == AST_TYPE_DOUBLE) {
        buf_printf(ctx->text, "    cvtsd2ss %d(%%rbp), %s\n", off, xmm);
    } else if (op_type == AST_TYPE_CHAR) {
        buf_printf(ctx->text, "    movsbl %d(%%rbp), %%r10d\n", off);
        buf_printf(ctx->text, "    cvtsi2ssl %%r10d, %s\n", xmm);
    } else {
        buf_printf(ctx->text, "    cvtsi2ssl %d(%%rbp), %s\n", off, xmm);
    }
}

static void emit_load_as_double(FnCtx *ctx, Operand op, const char *xmm)
{
    AstType ct = AST_TYPE_VOID;
    int64_t iv = 0;
    double dv = 0.0;
    if (ir_operand_as_const(&op, &ct, &iv, &dv)) {
        const double d = (ct == AST_TYPE_FLOAT || ct == AST_TYPE_DOUBLE) ? dv : (double)iv;
        if (d == 0.0 && !signbit(d)) {
            buf_printf(ctx->text, "    xorpd %s, %s\n", xmm, xmm);
        } else {
            const size_t id = intern_f64(ctx->rodata, d);
            buf_printf(ctx->text, "    movsd .L_arclis_f64_%zu(%%rip), %s\n", id, xmm);
        }
        return;
    }
    const AstType op_type = ir_operand_type(ctx->program, ctx->symbols, op);
    if (op.kind == OPERAND_SYMBOL && is_global_storage_sym(ctx->symbols, op.number)) {
        char lbl[128];
        format_global_label(ctx->symbols, op.number, lbl, sizeof(lbl));
        if (op_type == AST_TYPE_DOUBLE) {
            buf_printf(ctx->text, "    movsd %s(%%rip), %s\n", lbl, xmm);
        } else if (op_type == AST_TYPE_FLOAT) {
            buf_printf(ctx->text, "    cvtss2sd %s(%%rip), %s\n", lbl, xmm);
        } else if (op_type == AST_TYPE_CHAR) {
            buf_printf(ctx->text, "    movsbl %s(%%rip), %%r10d\n", lbl);
            buf_printf(ctx->text, "    cvtsi2sdl %%r10d, %s\n", xmm);
        } else {
            buf_printf(ctx->text, "    cvtsi2sdl %s(%%rip), %s\n", lbl, xmm);
        }
        return;
    }
    const int off = slot_offset(ctx, op);
    if (op_type == AST_TYPE_DOUBLE) {
        buf_printf(ctx->text, "    movsd %d(%%rbp), %s\n", off, xmm);
    } else if (op_type == AST_TYPE_FLOAT) {
        buf_printf(ctx->text, "    cvtss2sd %d(%%rbp), %s\n", off, xmm);
    } else if (op_type == AST_TYPE_CHAR) {
        buf_printf(ctx->text, "    movsbl %d(%%rbp), %%r10d\n", off);
        buf_printf(ctx->text, "    cvtsi2sdl %%r10d, %s\n", xmm);
    } else {
        buf_printf(ctx->text, "    cvtsi2sdl %d(%%rbp), %s\n", off, xmm);
    }
}

static void emit_store_from_reg(FnCtx *ctx, Operand target, AstType type)
{
    if (target.kind == OPERAND_NONE) return;
    if (target.kind == OPERAND_SYMBOL && is_global_storage_sym(ctx->symbols, target.number)) {
        char lbl[128];
        format_global_label(ctx->symbols, target.number, lbl, sizeof(lbl));
        if (type == AST_TYPE_CHAR) {
            buf_printf(ctx->text, "    movb %%al, %s(%%rip)\n", lbl);
        } else if (type == AST_TYPE_FLOAT) {
            buf_printf(ctx->text, "    movss %%xmm8, %s(%%rip)\n", lbl);
        } else if (type == AST_TYPE_DOUBLE) {
            buf_printf(ctx->text, "    movsd %%xmm8, %s(%%rip)\n", lbl);
        } else {
            buf_printf(ctx->text, "    movl %%eax, %s(%%rip)\n", lbl);
        }
        return;
    }
    const int off = slot_offset(ctx, target);
    if (type == AST_TYPE_CHAR) {
        buf_printf(ctx->text, "    movb %%al, %d(%%rbp)\n", off);
    } else if (type == AST_TYPE_FLOAT) {
        buf_printf(ctx->text, "    movss %%xmm8, %d(%%rbp)\n", off);
    } else if (type == AST_TYPE_DOUBLE) {
        buf_printf(ctx->text, "    movsd %%xmm8, %d(%%rbp)\n", off);
    } else {
        buf_printf(ctx->text, "    movl %%eax, %d(%%rbp)\n", off);
    }
}

static void emit_load_typed_to_scratch(FnCtx *ctx, Operand src, AstType target_type)
{
    if (target_type == AST_TYPE_FLOAT) {
        emit_load_as_float(ctx, src, "%xmm8");
    } else if (target_type == AST_TYPE_DOUBLE) {
        emit_load_as_double(ctx, src, "%xmm8");
    } else {
        emit_load_as_int(ctx, src, "%eax");
    }
}

static bool text_eq(AstText t, const char *lit)
{
    const size_t len = strlen(lit);
    return t.length == len && memcmp(t.data, lit, len) == 0;
}

typedef struct {
    size_t call_site;
    Operand *args;
    AstType *types;
    size_t count;
    size_t cap;
} PendingCall;

typedef struct {
    PendingCall *calls;
    size_t count;
    size_t cap;
} CallTable;

static PendingCall *find_or_add_call(CallTable *ct, size_t call_site)
{
    for (size_t i = 0; i < ct->count; ++i) {
        if (ct->calls[i].call_site == call_site) {
            return &ct->calls[i];
        }
    }
    if (ct->count == ct->cap) {
        size_t next = ct->cap == 0 ? 16 : ct->cap * 2;
        PendingCall *g = realloc(ct->calls, next * sizeof(*g));
        if (g == NULL) return NULL;
        ct->calls = g;
        ct->cap = next;
    }
    ct->calls[ct->count] = (PendingCall){.call_site = call_site};
    return &ct->calls[ct->count++];
}

static void call_table_add_arg(CallTable *ct, size_t call_site, Operand arg, AstType type)
{
    PendingCall *pc = find_or_add_call(ct, call_site);
    if (pc == NULL) return;
    if (pc->count == pc->cap) {
        size_t next = pc->cap == 0 ? 8 : pc->cap * 2;
        Operand *ga = realloc(pc->args, next * sizeof(*ga));
        AstType *gt = realloc(pc->types, next * sizeof(*gt));
        if (ga == NULL || gt == NULL) {
            free(ga);
            free(gt);
            return;
        }
        pc->args = ga;
        pc->types = gt;
        pc->cap = next;
    }
    pc->args[pc->count] = arg;
    pc->types[pc->count] = type;
    ++pc->count;
}

static void call_table_free(CallTable *ct)
{
    for (size_t i = 0; i < ct->count; ++i) {
        free(ct->calls[i].args);
        free(ct->calls[i].types);
    }
    free(ct->calls);
}

static void emit_truth_to_eax(FnCtx *ctx, Operand op)
{
    if (op.kind == OPERAND_LITERAL && op.literal != NULL && op.literal->kind == AST_STRING_LITERAL) {
        (void)intern_str(ctx->rodata, op.literal);
        buf_printf(ctx->text, "    movl $1, %%eax\n");
        return;
    }
    const AstType t = ir_operand_type(ctx->program, ctx->symbols, op);
    if (t == AST_TYPE_FLOAT) {
        emit_load_as_float(ctx, op, "%xmm8");
        buf_printf(ctx->text, "    xorps %%xmm9, %%xmm9\n");
        buf_printf(ctx->text, "    ucomiss %%xmm9, %%xmm8\n");
        buf_printf(ctx->text, "    setne %%al\n");
        buf_printf(ctx->text, "    setp %%cl\n");
        buf_printf(ctx->text, "    orb %%cl, %%al\n");
        buf_printf(ctx->text, "    movzbl %%al, %%eax\n");
    } else if (t == AST_TYPE_DOUBLE) {
        emit_load_as_double(ctx, op, "%xmm8");
        buf_printf(ctx->text, "    xorpd %%xmm9, %%xmm9\n");
        buf_printf(ctx->text, "    ucomisd %%xmm9, %%xmm8\n");
        buf_printf(ctx->text, "    setne %%al\n");
        buf_printf(ctx->text, "    setp %%cl\n");
        buf_printf(ctx->text, "    orb %%cl, %%al\n");
        buf_printf(ctx->text, "    movzbl %%al, %%eax\n");
    } else {
        emit_load_as_int(ctx, op, "%eax");
        buf_printf(ctx->text, "    testl %%eax, %%eax\n");
        buf_printf(ctx->text, "    setne %%al\n");
        buf_printf(ctx->text, "    movzbl %%al, %%eax\n");
    }
}

static void emit_instruction(FnCtx *ctx, const Instruction *inst, CallTable *calls)
{
    static const char *const int_arg_regs[] = {"%edi", "%esi", "%edx", "%ecx", "%r8d", "%r9d"};
    static const char *const int_arg_regs8[] = {"%dil", "%sil", "%dl", "%cl", "%r8b", "%r9b"};

    switch (inst->op) {
    case IR_GLOBAL:
    case IR_LOCAL:
    case IR_FUNCTION:
    case IR_END_FUNCTION:
        break;
    case IR_PARAMETER: {
        const AstType pt = inst->value_type;
        const int off = slot_offset(ctx, inst->result);
        if (pt == AST_TYPE_FLOAT || pt == AST_TYPE_DOUBLE) {
            if (ctx->in_fp_idx < 8) {
                const char *insn = (pt == AST_TYPE_FLOAT) ? "movss" : "movsd";
                buf_printf(ctx->text, "    %s %%xmm%zu, %d(%%rbp)\n", insn, ctx->in_fp_idx, off);
                ++ctx->in_fp_idx;
            } else {
                const size_t stk = 16u + 8u * ctx->in_stack_idx++;
                if (pt == AST_TYPE_FLOAT) {
                    buf_printf(ctx->text, "    movss %zu(%%rbp), %%xmm8\n", stk);
                    buf_printf(ctx->text, "    movss %%xmm8, %d(%%rbp)\n", off);
                } else {
                    buf_printf(ctx->text, "    movsd %zu(%%rbp), %%xmm8\n", stk);
                    buf_printf(ctx->text, "    movsd %%xmm8, %d(%%rbp)\n", off);
                }
            }
        } else {
            if (ctx->in_int_idx < 6) {
                if (pt == AST_TYPE_CHAR) {
                    buf_printf(ctx->text, "    movb %s, %d(%%rbp)\n", int_arg_regs8[ctx->in_int_idx], off);
                } else {
                    buf_printf(ctx->text, "    movl %s, %d(%%rbp)\n", int_arg_regs[ctx->in_int_idx], off);
                }
                ++ctx->in_int_idx;
            } else {
                const size_t stk = 16u + 8u * ctx->in_stack_idx++;
                if (pt == AST_TYPE_CHAR) {
                    buf_printf(ctx->text, "    movb %zu(%%rbp), %%al\n", stk);
                    buf_printf(ctx->text, "    movb %%al, %d(%%rbp)\n", off);
                } else {
                    buf_printf(ctx->text, "    movl %zu(%%rbp), %%eax\n", stk);
                    buf_printf(ctx->text, "    movl %%eax, %d(%%rbp)\n", off);
                }
            }
        }
        break;
    }
    case IR_LOAD:
        emit_load_typed_to_scratch(ctx, inst->left, inst->value_type);
        emit_store_from_reg(ctx, inst->result, inst->value_type);
        break;
    case IR_STORE:
        emit_load_typed_to_scratch(ctx, inst->left, inst->value_type);
        emit_store_from_reg(ctx, inst->result, inst->value_type);
        break;
    case IR_MOVE:
        emit_load_typed_to_scratch(ctx, inst->left, inst->value_type);
        emit_store_from_reg(ctx, inst->result, inst->value_type);
        break;
    case IR_TRUTH:
        emit_truth_to_eax(ctx, inst->left);
        emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
        break;
    case IR_UNARY:
        if (text_eq(inst->operator, "!")) {
            emit_truth_to_eax(ctx, inst->left);
            buf_printf(ctx->text, "    xorl $1, %%eax\n");
            emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
        } else if (text_eq(inst->operator, "+")) {
            emit_load_typed_to_scratch(ctx, inst->left, inst->value_type);
            emit_store_from_reg(ctx, inst->result, inst->value_type);
        } else if (text_eq(inst->operator, "-")) {
            if (inst->value_type == AST_TYPE_FLOAT) {
                ctx->rodata->need_neg_f32 = true;
                emit_load_as_float(ctx, inst->left, "%xmm8");
                buf_printf(ctx->text, "    xorps .L_arclis_neg_f32(%%rip), %%xmm8\n");
                emit_store_from_reg(ctx, inst->result, AST_TYPE_FLOAT);
            } else if (inst->value_type == AST_TYPE_DOUBLE) {
                ctx->rodata->need_neg_f64 = true;
                emit_load_as_double(ctx, inst->left, "%xmm8");
                buf_printf(ctx->text, "    xorpd .L_arclis_neg_f64(%%rip), %%xmm8\n");
                emit_store_from_reg(ctx, inst->result, AST_TYPE_DOUBLE);
            } else {
                emit_load_as_int(ctx, inst->left, "%eax");
                buf_printf(ctx->text, "    negl %%eax\n");
                emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
            }
        }
        break;
    case IR_BINARY: {
        const AstType lt = ir_operand_type(ctx->program, ctx->symbols, inst->left);
        const AstType rt = ir_operand_type(ctx->program, ctx->symbols, inst->right);
        const AstType op_t = ir_usual_arithmetic_type(lt, rt);
        if (op_t == AST_TYPE_FLOAT || op_t == AST_TYPE_DOUBLE) {
            const bool is_f64 = (op_t == AST_TYPE_DOUBLE);
            const char *sfx = is_f64 ? "sd" : "ss";
            if (is_f64) {
                emit_load_as_double(ctx, inst->left, "%xmm8");
                emit_load_as_double(ctx, inst->right, "%xmm9");
            } else {
                emit_load_as_float(ctx, inst->left, "%xmm8");
                emit_load_as_float(ctx, inst->right, "%xmm9");
            }
            if (text_eq(inst->operator, "+")) {
                buf_printf(ctx->text, "    add%s %%xmm9, %%xmm8\n", sfx);
                emit_store_from_reg(ctx, inst->result, op_t);
            } else if (text_eq(inst->operator, "-")) {
                buf_printf(ctx->text, "    sub%s %%xmm9, %%xmm8\n", sfx);
                emit_store_from_reg(ctx, inst->result, op_t);
            } else if (text_eq(inst->operator, "*")) {
                buf_printf(ctx->text, "    mul%s %%xmm9, %%xmm8\n", sfx);
                emit_store_from_reg(ctx, inst->result, op_t);
            } else if (text_eq(inst->operator, "/")) {
                buf_printf(ctx->text, "    div%s %%xmm9, %%xmm8\n", sfx);
                emit_store_from_reg(ctx, inst->result, op_t);
            } else if (text_eq(inst->operator, "==")) {
                buf_printf(ctx->text, "    ucomi%s %%xmm9, %%xmm8\n", sfx);
                buf_printf(ctx->text, "    sete %%al\n    setnp %%cl\n    andb %%cl, %%al\n    movzbl %%al, %%eax\n");
                emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
            } else if (text_eq(inst->operator, "!=")) {
                buf_printf(ctx->text, "    ucomi%s %%xmm9, %%xmm8\n", sfx);
                buf_printf(ctx->text, "    setne %%al\n    setp %%cl\n    orb %%cl, %%al\n    movzbl %%al, %%eax\n");
                emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
            } else if (text_eq(inst->operator, "<")) {
                buf_printf(ctx->text, "    ucomi%s %%xmm8, %%xmm9\n    seta %%al\n    movzbl %%al, %%eax\n", sfx);
                emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
            } else if (text_eq(inst->operator, "<=")) {
                buf_printf(ctx->text, "    ucomi%s %%xmm8, %%xmm9\n    setae %%al\n    movzbl %%al, %%eax\n", sfx);
                emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
            } else if (text_eq(inst->operator, ">")) {
                buf_printf(ctx->text, "    ucomi%s %%xmm9, %%xmm8\n    seta %%al\n    movzbl %%al, %%eax\n", sfx);
                emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
            } else if (text_eq(inst->operator, ">=")) {
                buf_printf(ctx->text, "    ucomi%s %%xmm9, %%xmm8\n    setae %%al\n    movzbl %%al, %%eax\n", sfx);
                emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
            }
        } else {
            emit_load_as_int(ctx, inst->left, "%eax");
            emit_load_as_int(ctx, inst->right, "%ecx");
            if (text_eq(inst->operator, "+")) {
                buf_printf(ctx->text, "    addl %%ecx, %%eax\n");
            } else if (text_eq(inst->operator, "-")) {
                buf_printf(ctx->text, "    subl %%ecx, %%eax\n");
            } else if (text_eq(inst->operator, "*")) {
                buf_printf(ctx->text, "    imull %%ecx, %%eax\n");
            } else if (text_eq(inst->operator, "/")) {
                buf_printf(ctx->text, "    cltd\n    idivl %%ecx\n");
            } else if (text_eq(inst->operator, "%")) {
                buf_printf(ctx->text, "    cltd\n    idivl %%ecx\n    movl %%edx, %%eax\n");
            } else {
                const char *setcc = "sete";
                if (text_eq(inst->operator, "!=")) setcc = "setne";
                else if (text_eq(inst->operator, "<")) setcc = "setl";
                else if (text_eq(inst->operator, "<=")) setcc = "setle";
                else if (text_eq(inst->operator, ">")) setcc = "setg";
                else if (text_eq(inst->operator, ">=")) setcc = "setge";
                buf_printf(ctx->text, "    cmpl %%ecx, %%eax\n    %s %%al\n    movzbl %%al, %%eax\n", setcc);
            }
            emit_store_from_reg(ctx, inst->result, AST_TYPE_INT);
        }
        break;
    }
    case IR_LABEL:
        buf_printf(ctx->text, ".L_arclis_bb_%zu_%zu:\n", ctx->current_fn_id, inst->label);
        break;
    case IR_JUMP:
        buf_printf(ctx->text, "    jmp .L_arclis_bb_%zu_%zu\n", ctx->current_fn_id, inst->label);
        break;
    case IR_BRANCH_ZERO:
        emit_truth_to_eax(ctx, inst->left);
        buf_printf(ctx->text, "    testl %%eax, %%eax\n");
        buf_printf(ctx->text, "    je .L_arclis_bb_%zu_%zu\n", ctx->current_fn_id, inst->label);
        break;
    case IR_BRANCH_NONZERO:
        emit_truth_to_eax(ctx, inst->left);
        buf_printf(ctx->text, "    testl %%eax, %%eax\n");
        buf_printf(ctx->text, "    jne .L_arclis_bb_%zu_%zu\n", ctx->current_fn_id, inst->label);
        break;
    case IR_ARGUMENT:
        call_table_add_arg(calls, inst->call_site, inst->left, inst->value_type);
        break;
    case IR_CALL: {
        PendingCall *pc = find_or_add_call(calls, inst->call_site);
        size_t int_idx = 0;
        size_t fp_idx = 0;
        size_t stack_count = 0;
        bool *is_stack = pc != NULL && pc->count > 0 ? calloc(pc->count, sizeof(*is_stack)) : NULL;
        size_t *reg_slot = pc != NULL && pc->count > 0 ? calloc(pc->count, sizeof(*reg_slot)) : NULL;
        if (pc != NULL && is_stack != NULL && reg_slot != NULL) {
            for (size_t a = 0; a < pc->count; ++a) {
                const AstType at = pc->types[a];
                if (at == AST_TYPE_FLOAT || at == AST_TYPE_DOUBLE) {
                    if (fp_idx < 8) {
                        reg_slot[a] = fp_idx++;
                    } else {
                        is_stack[a] = true;
                        ++stack_count;
                    }
                } else {
                    if (int_idx < 6) {
                        reg_slot[a] = int_idx++;
                    } else {
                        is_stack[a] = true;
                        ++stack_count;
                    }
                }
            }
        }
        const bool need_pad = (stack_count % 2u) == 1u;
        const size_t total_stack_bytes = (stack_count + (need_pad ? 1u : 0u)) * 8u;
        if (need_pad) {
            buf_printf(ctx->text, "    subq $8, %%rsp\n");
        }
        if (pc != NULL && is_stack != NULL) {
            for (size_t a = pc->count; a > 0; --a) {
                const size_t idx = a - 1;
                if (!is_stack[idx]) continue;
                const AstType at = pc->types[idx];
                if (at == AST_TYPE_FLOAT) {
                    emit_load_as_float(ctx, pc->args[idx], "%xmm8");
                    buf_printf(ctx->text, "    subq $8, %%rsp\n");
                    buf_printf(ctx->text, "    movss %%xmm8, (%%rsp)\n");
                } else if (at == AST_TYPE_DOUBLE) {
                    emit_load_as_double(ctx, pc->args[idx], "%xmm8");
                    buf_printf(ctx->text, "    subq $8, %%rsp\n");
                    buf_printf(ctx->text, "    movsd %%xmm8, (%%rsp)\n");
                } else {
                    emit_load_as_int(ctx, pc->args[idx], "%eax");
                    buf_printf(ctx->text, "    movslq %%eax, %%rax\n");
                    buf_printf(ctx->text, "    pushq %%rax\n");
                }
            }
            for (size_t a = 0; a < pc->count; ++a) {
                if (is_stack[a]) continue;
                const AstType at = pc->types[a];
                if (at == AST_TYPE_FLOAT) {
                    emit_load_as_float(ctx, pc->args[a], "%xmm8");
                    buf_printf(ctx->text, "    movss %%xmm8, %%xmm%zu\n", reg_slot[a]);
                } else if (at == AST_TYPE_DOUBLE) {
                    emit_load_as_double(ctx, pc->args[a], "%xmm8");
                    buf_printf(ctx->text, "    movsd %%xmm8, %%xmm%zu\n", reg_slot[a]);
                } else {
                    emit_load_as_int(ctx, pc->args[a], "%eax");
                    buf_printf(ctx->text, "    movl %%eax, %s\n", int_arg_regs[reg_slot[a]]);
                }
            }
        }
        free(is_stack);
        free(reg_slot);
        if (fp_idx == 0) {
            buf_printf(ctx->text, "    xorl %%eax, %%eax\n");
        } else {
            buf_printf(ctx->text, "    movl $%zu, %%eax\n", fp_idx);
        }
        const Symbol *callee = &ctx->symbols->symbols[inst->left.number - 1];
        buf_printf(ctx->text, "    call %.*s\n", (int)callee->name.length, callee->name.data);
        if (total_stack_bytes > 0) {
            buf_printf(ctx->text, "    addq $%zu, %%rsp\n", total_stack_bytes);
        }
        if (inst->result.kind != OPERAND_NONE) {
            if (inst->value_type == AST_TYPE_FLOAT) {
                buf_printf(ctx->text, "    movss %%xmm0, %%xmm8\n");
                emit_store_from_reg(ctx, inst->result, AST_TYPE_FLOAT);
            } else if (inst->value_type == AST_TYPE_DOUBLE) {
                buf_printf(ctx->text, "    movsd %%xmm0, %%xmm8\n");
                emit_store_from_reg(ctx, inst->result, AST_TYPE_DOUBLE);
            } else {
                emit_store_from_reg(ctx, inst->result, inst->value_type);
            }
        }
        break;
    }
    case IR_RETURN:
        if (inst->left.kind != OPERAND_NONE && ctx->current_ret_type != AST_TYPE_VOID) {
            if (ctx->current_ret_type == AST_TYPE_FLOAT) {
                emit_load_as_float(ctx, inst->left, "%xmm0");
            } else if (ctx->current_ret_type == AST_TYPE_DOUBLE) {
                emit_load_as_double(ctx, inst->left, "%xmm0");
            } else {
                emit_load_as_int(ctx, inst->left, "%eax");
                if (ctx->current_ret_type == AST_TYPE_CHAR) {
                    buf_printf(ctx->text, "    movsbl %%al, %%eax\n");
                }
            }
        }
        buf_printf(ctx->text, "    jmp .L_arclis_ret_%zu\n", ctx->current_fn_id);
        break;
    }
}

static int assign_slots(FnCtx *ctx, size_t start, size_t end, bool initializer_section)
{
    int next_off = 8;
    for (size_t i = 0; i < ctx->temp_cap; ++i) ctx->temp_offsets[i] = 0;
    for (size_t i = 0; i < ctx->sym_cap; ++i) ctx->sym_offsets[i] = 0;

    for (size_t i = start; i <= end && i < ctx->program->count; ++i) {
        const Instruction *inst = &ctx->program->instructions[i];
        if (inst->initializer != initializer_section) continue;
        const Operand ops[3] = {inst->result, inst->left, inst->right};
        for (size_t k = 0; k < 3; ++k) {
            const Operand op = ops[k];
            if (op.kind == OPERAND_TEMPORARY && op.number < ctx->temp_cap && ctx->temp_offsets[op.number] == 0) {
                ctx->temp_offsets[op.number] = -next_off;
                next_off += 8;
            } else if (op.kind == OPERAND_SYMBOL && op.number < ctx->sym_cap
                       && !is_global_storage_sym(ctx->symbols, op.number)
                       && ctx->symbols->symbols[op.number - 1].kind != SYMBOL_FUNCTION
                       && ctx->sym_offsets[op.number] == 0) {
                ctx->sym_offsets[op.number] = -next_off;
                next_off += 8;
            }
        }
    }
    const int used_bytes = next_off - 8;
    return ((used_bytes + 15) / 16) * 16;
}

static size_t count_lines(const char *s)
{
    if (s == NULL || *s == '\0') return 0;
    size_t lines = 0;
    for (const char *p = s; *p != '\0'; ++p) {
        if (*p == '\n') ++lines;
    }
    return lines;
}

CodegenResult *codegen_generate(const IrProgram *program, const SymbolTable *symbols)
{
    static const char *const k_limitations[] = {
        "Targets Linux x86-64 (System V AMD64 ABI) using GNU Assembler AT&T syntax.",
        "Uses deterministic 8-byte stack-slot allocation for locals and temporaries rather than graph-coloring register allocation.",
        "Covers the educational C scalar subset (int, char, float, double, void, control flow, functions); external prototypes without definitions require linking.",
    };
    if (program == NULL || symbols == NULL) {
        return NULL;
    }

    CodegenResult *res = calloc(1, sizeof(*res));
    if (res == NULL) return NULL;
    res->supported = true;
    res->limitations = k_limitations;
    res->limitation_count = sizeof(k_limitations) / sizeof(k_limitations[0]);

    AsmBuf bss = {0};
    AsmBuf text = {0};
    AsmBuf rodata = {0};
    AsmBuf out = {0};
    RodataPool pool = {0};
    CallTable calls = {0};

    FnCtx ctx = {
        .program = program,
        .symbols = symbols,
        .rodata = &pool,
        .text = &text,
        .temp_cap = program->temp_count + 1,
        .sym_cap = symbols->symbol_count + 1,
    };
    ctx.temp_offsets = calloc(ctx.temp_cap, sizeof(*ctx.temp_offsets));
    ctx.sym_offsets = calloc(ctx.sym_cap, sizeof(*ctx.sym_offsets));
    bool *emitted_globals = calloc(ctx.sym_cap, sizeof(*emitted_globals));
    if (ctx.temp_offsets == NULL || ctx.sym_offsets == NULL || emitted_globals == NULL) {
        free(ctx.temp_offsets);
        free(ctx.sym_offsets);
        free(emitted_globals);
        free(res);
        return NULL;
    }

    /* 1. Emit .bss declarations for all global and static storage symbols. */
    for (size_t i = 0; i < program->count; ++i) {
        const Instruction *inst = &program->instructions[i];
        if (inst->initializer && inst->op != IR_GLOBAL) {
            pool.has_global_init = true;
        }
        if (inst->op == IR_GLOBAL && inst->result.kind == OPERAND_SYMBOL && inst->result.number < ctx.sym_cap) {
            const size_t sid = inst->result.number;
            if (emitted_globals[sid]) continue;
            emitted_globals[sid] = true;
            const Symbol *sym = &symbols->symbols[sid - 1];
            char lbl[128];
            format_global_label(symbols, sid, lbl, sizeof(lbl));
            if (!sym->is_static && sym->scope == 1) {
                buf_printf(&bss, "    .globl %s\n", lbl);
            }
            const size_t align = (sym->type == AST_TYPE_DOUBLE) ? 8 : (sym->type == AST_TYPE_CHAR ? 1 : 4);
            const size_t size = align;
            buf_printf(&bss, "    .align %zu\n%s:\n    .zero %zu\n", align, lbl, size);
        }
    }
    if (pool.has_global_init) {
        buf_printf(&bss, "    .align 1\n.L_arclis_globals_inited:\n    .zero 1\n");
    }

    /* 2. Emit _arclis_init_globals if needed. */
    if (pool.has_global_init) {
        ctx.current_fn_id = 0;
        ctx.current_ret_type = AST_TYPE_VOID;
        ctx.current_is_main = false;
        ctx.frame_size = assign_slots(&ctx, 0, program->count > 0 ? program->count - 1 : 0, true);
        buf_printf(&text, "_arclis_init_globals:\n");
        buf_printf(&text, "    cmpb $0, .L_arclis_globals_inited(%%rip)\n");
        buf_printf(&text, "    jne .L_arclis_init_done\n");
        buf_printf(&text, "    movb $1, .L_arclis_globals_inited(%%rip)\n");
        buf_printf(&text, "    pushq %%rbp\n    movq %%rsp, %%rbp\n");
        if (ctx.frame_size > 0) {
            buf_printf(&text, "    subq $%d, %%rsp\n", ctx.frame_size);
        }
        for (size_t i = 0; i < program->count; ++i) {
            if (program->instructions[i].initializer) {
                emit_instruction(&ctx, &program->instructions[i], &calls);
            }
        }
        buf_printf(&text, ".L_arclis_ret_0:\n    movq %%rbp, %%rsp\n    popq %%rbp\n.L_arclis_init_done:\n    ret\n\n");
    }

    /* 3. Emit each function body. */
    for (size_t i = 0; i < program->count; ++i) {
        const Instruction *inst = &program->instructions[i];
        if (inst->initializer || inst->op != IR_FUNCTION) continue;
        size_t fn_end = i;
        while (fn_end < program->count
               && (program->instructions[fn_end].initializer || program->instructions[fn_end].op != IR_END_FUNCTION)) {
            ++fn_end;
        }
        const Symbol *fn_sym = &symbols->symbols[inst->result.number - 1];
        ctx.current_fn_id = inst->result.number;
        ctx.current_ret_type = fn_sym->type;
        ctx.current_is_main = text_eq(fn_sym->name, "main");
        ctx.in_int_idx = 0;
        ctx.in_fp_idx = 0;
        ctx.in_stack_idx = 0;
        ctx.frame_size = assign_slots(&ctx, i, fn_end, false);

        if (!fn_sym->is_static) {
            buf_printf(&text, "    .globl %.*s\n", (int)fn_sym->name.length, fn_sym->name.data);
        }
        buf_printf(&text, "%.*s:\n", (int)fn_sym->name.length, fn_sym->name.data);
        buf_printf(&text, "    pushq %%rbp\n    movq %%rsp, %%rbp\n");
        if (ctx.frame_size > 0) {
            buf_printf(&text, "    subq $%d, %%rsp\n", ctx.frame_size);
        }
        if (ctx.current_is_main && pool.has_global_init) {
            buf_printf(&text, "    call _arclis_init_globals\n");
        }
        for (size_t k = i + 1; k < fn_end && k < program->count; ++k) {
            if (program->instructions[k].initializer) continue;
            emit_instruction(&ctx, &program->instructions[k], &calls);
        }
        if (ctx.current_is_main) {
            buf_printf(&text, "    xorl %%eax, %%eax\n");
        }
        buf_printf(&text, ".L_arclis_ret_%zu:\n    movq %%rbp, %%rsp\n    popq %%rbp\n    ret\n\n", ctx.current_fn_id);
        i = fn_end;
    }

    /* 4. Emit .rodata if any constants/strings were interned. */
    if (pool.need_neg_f32 || pool.need_neg_f64 || pool.f32_count > 0 || pool.f64_count > 0 || pool.str_count > 0) {
        buf_printf(&rodata, "    .section .rodata\n");
        if (pool.need_neg_f32) {
            buf_printf(&rodata, "    .align 16\n.L_arclis_neg_f32:\n    .long 0x80000000, 0, 0, 0\n");
        }
        if (pool.need_neg_f64) {
            buf_printf(&rodata, "    .align 16\n.L_arclis_neg_f64:\n    .quad 0x8000000000000000, 0\n");
        }
        for (size_t i = 0; i < pool.f32_count; ++i) {
            buf_printf(&rodata, "    .align 4\n.L_arclis_f32_%zu:\n    .long 0x%08x\n", i, pool.f32[i].bits);
        }
        for (size_t i = 0; i < pool.f64_count; ++i) {
            buf_printf(&rodata, "    .align 8\n.L_arclis_f64_%zu:\n    .quad 0x%016llx\n", i, (unsigned long long)pool.f64[i].bits);
        }
        for (size_t i = 0; i < pool.str_count; ++i) {
            buf_printf(&rodata, ".L_arclis_str_%zu:\n    .asciz \"", i);
            for (const AstNode *seg = pool.strs[i].node->as.list.first; seg != NULL; seg = seg->next) {
                const AstText t = seg->as.literal.text;
                if (t.length >= 2) {
                    buf_append_n(&rodata, t.data + 1, t.length - 2);
                }
            }
            buf_printf(&rodata, "\"\n");
        }
    }

    /* 5. Assemble final output. */
    buf_printf(&out, "# ARCLIS Phase 6: Linux x86-64 Target Assembly (AT&T, System V AMD64 ABI)\n");
    if (rodata.length > 0) {
        buf_append_n(&out, rodata.data, rodata.length);
        buf_printf(&out, "\n");
    }
    if (bss.length > 0) {
        buf_printf(&out, "    .bss\n");
        buf_append_n(&out, bss.data, bss.length);
        buf_printf(&out, "\n");
    }
    buf_printf(&out, "    .text\n");
    if (text.length > 0) {
        buf_append_n(&out, text.data, text.length);
    }
    buf_printf(&out, "    .section .note.GNU-stack,\"\",@progbits\n");

    res->assembly = out.data;
    res->line_count = count_lines(out.data);

    free(bss.data);
    free(text.data);
    free(rodata.data);
    free(pool.f32);
    free(pool.f64);
    free(pool.strs);
    call_table_free(&calls);
    free(ctx.temp_offsets);
    free(ctx.sym_offsets);
    free(emitted_globals);
    return res;
}

void codegen_result_free(CodegenResult *result)
{
    if (result == NULL) return;
    free(result->assembly);
    free(result);
}

void codegen_write_json(FILE *output, const CodegenResult *result)
{
    fputs("{\"kind\":\"codegen\",\"architecture\":\"x86_64-linux-gnu\",\"syntax\":\"att\","
          "\"callingConvention\":\"System V AMD64\",\"supported\":",
          output);
    fputs(result->supported ? "true" : "false", output);
    fputs(",\"limitations\":[", output);
    for (size_t i = 0; i < result->limitation_count; ++i) {
        if (i > 0) fputc(',', output);
        cli_write_string(output, result->limitations[i], strlen(result->limitations[i]));
    }
    fputs("],\"assembly\":", output);
    cli_write_string(output, result->assembly != NULL ? result->assembly : "",
                     result->assembly != NULL ? strlen(result->assembly) : 0);
    fprintf(output, ",\"lineCount\":%zu}", result->line_count);
}
