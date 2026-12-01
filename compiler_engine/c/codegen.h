#ifndef ARCLIS_CODEGEN_H
#define ARCLIS_CODEGEN_H

#include "ir.h"

typedef struct {
    bool supported;
    char *assembly;
    size_t line_count;
    const char *const *limitations;
    size_t limitation_count;
} CodegenResult;

CodegenResult *codegen_generate(const IrProgram *program, const SymbolTable *symbols);
void codegen_result_free(CodegenResult *result);
void codegen_write_json(FILE *output, const CodegenResult *result);

#endif
