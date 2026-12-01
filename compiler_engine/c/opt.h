#ifndef ARCLIS_OPT_H
#define ARCLIS_OPT_H

#include "ir.h"

typedef struct {
    const char *pass;
    const char *section;
    char *before;
    char *after;
    char *reason;
    LexerRange range;
} OptTransform;

typedef struct {
    IrProgram *optimized;
    const char **applied_passes;
    size_t applied_count;
    size_t applied_capacity;
    OptTransform *transforms;
    size_t transform_count;
    size_t transform_capacity;
    size_t original_initializers;
    size_t optimized_initializers;
    size_t original_instructions;
    size_t optimized_instructions;
} OptResult;

OptResult *opt_optimize(const IrProgram *original, const SymbolTable *symbols);
void opt_result_free(OptResult *result);
void opt_write_json(FILE *output, const OptResult *result);

#endif
