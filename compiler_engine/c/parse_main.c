#include "cli_io.h"
#include "codegen.h"
#include "ir.h"
#include "opt.h"
#include "semantic.h"
#include "syntax.h"

#include <string.h>

static void write_diagnostic(const char *phase, const char *code, const char *message, LexerRange range, size_t *count)
{
    ++*count;
    printf("{\"kind\":\"diagnostic\",\"phase\":\"%s\",\"severity\":\"error\",\"code\":", phase);
    cli_write_string(stdout, code, strlen(code));
    fputs(",\"message\":", stdout);
    cli_write_string(stdout, message, strlen(message));
    fputs(",\"range\":", stdout);
    cli_write_range(stdout, range);
    puts("}");
}

static void write_syntax_diagnostic(const SyntaxDiagnostic *diagnostic, void *user)
{
    const char *phase = diagnostic->phase == SYNTAX_PHASE_LEXICAL ? "lexical" : "syntax";
    write_diagnostic(phase, diagnostic->code, diagnostic->message, diagnostic->range, user);
}

static void write_semantic_diagnostic(const SemanticDiagnostic *diagnostic, void *user)
{
    write_diagnostic("semantic", diagnostic->code, diagnostic->message, diagnostic->range, user);
}

static int write_semantic_analysis(SyntaxStatus syntax_status, const AstTree *tree,
                                   bool with_ir, bool with_opt, bool with_asm, bool asm_unoptimized)
{
    size_t count = 0;
    const char *valid = "null";
    int exit_code = syntax_status;
    IrProgram *ir = NULL;
    SymbolTable table = {0};
    bool has_table = false;
    if (syntax_status == SYNTAX_VALID) {
        const SemanticStatus status = semantic_analyze(tree, &table, write_semantic_diagnostic, &count);
        if (status == SEMANTIC_FAILURE) {
            fputs("arclis-parse: could not allocate the symbol table\n", stderr);
        } else {
            has_table = true;
            valid = status == SEMANTIC_VALID ? "true" : "false";
            symbol_table_write_json(stdout, &table);
            putchar('\n');
        }
        exit_code = status;
        if (with_ir && status == SEMANTIC_VALID) {
            ir = ir_generate(tree, &table);
            if (ir == NULL) {
                fputs("arclis-parse: could not generate intermediate code\n", stderr);
                exit_code = SYNTAX_FAILURE;
            }
        }
    }
    printf("{\"kind\":\"semantic-result\",\"valid\":%s,\"diagnostics\":%zu}\n", valid, count);
    OptResult *opt = NULL;
    CodegenResult *cg = NULL;
    if (with_ir) {
        if (ir != NULL) {
            ir_write_json(stdout, ir);
            putchar('\n');
        }
        printf("{\"kind\":\"ir-result\",\"generated\":%s}\n", (ir != NULL && exit_code == SYNTAX_VALID) ? "true" : "false");
    }
    if (with_opt) {
        if (ir != NULL && exit_code == SYNTAX_VALID) {
            opt = opt_optimize(ir, &table);
            if (opt == NULL) {
                fputs("arclis-parse: could not optimize intermediate code\n", stderr);
                exit_code = SYNTAX_FAILURE;
            } else {
                opt_write_json(stdout, opt);
                putchar('\n');
            }
        }
        printf("{\"kind\":\"optimization-result\",\"generated\":%s}\n", (opt != NULL && exit_code == SYNTAX_VALID) ? "true" : "false");
    }
    if (with_asm) {
        const IrProgram *target_ir = asm_unoptimized ? ir : (opt != NULL ? opt->optimized : NULL);
        if (target_ir != NULL && exit_code == SYNTAX_VALID) {
            cg = codegen_generate(target_ir, &table);
            if (cg == NULL) {
                fputs("arclis-parse: could not generate target assembly\n", stderr);
                exit_code = SYNTAX_FAILURE;
            } else {
                codegen_write_json(stdout, cg);
                putchar('\n');
            }
        }
        printf("{\"kind\":\"codegen-result\",\"generated\":%s}\n", (cg != NULL && exit_code == SYNTAX_VALID) ? "true" : "false");
    }
    codegen_result_free(cg);
    opt_result_free(opt);
    ir_destroy(ir);
    if (has_table) {
        symbol_table_destroy(&table);
    }
    return exit_code;
}

int main(int argc, char **argv)
{
    const char *tool = "arclis-parse";
    const bool full_analysis = argc > 1 && strcmp(argv[1], "--analysis") == 0;
    const bool asm_unopt = argc > 1 && strcmp(argv[1], "--asm-unopt") == 0;
    const bool with_asm = full_analysis || asm_unopt || (argc > 1 && strcmp(argv[1], "--asm") == 0);
    const bool with_opt = full_analysis || (argc > 1 && (strcmp(argv[1], "--opt") == 0 || strcmp(argv[1], "--asm") == 0));
    const bool with_ast = full_analysis || (argc > 1 && strcmp(argv[1], "--ast") == 0);
    const bool with_ir = with_opt || asm_unopt || (argc > 1 && strcmp(argv[1], "--ir") == 0);
    const bool with_semantics = with_ir || (argc > 1 && strcmp(argv[1], "--semantic") == 0);
    const bool has_mode = with_ast || with_semantics;
    if (argc > 2 + has_mode) {
        fputs("Usage: arclis-parse [--ast | --semantic | --ir | --opt | --asm | --asm-unopt | --analysis] [source-file|-]\n", stderr);
        return SYNTAX_FAILURE;
    }
    FILE *source = cli_open_source(argc - has_mode, argv + has_mode, tool);
    if (source == NULL) {
        return SYNTAX_FAILURE;
    }

    size_t count = 0;
    AstTree *tree = NULL;
    const SyntaxStatus status = has_mode
        ? syntax_analyze_ast(source, &tree, write_syntax_diagnostic, &count)
        : syntax_analyze(source, write_syntax_diagnostic, &count);
    if (with_ast && tree != NULL) {
        fputs("{\"kind\":\"ast\",\"root\":", stdout);
        ast_write_json(stdout, tree);
        puts("}");
    }
    if (status == SYNTAX_FAILURE && count == 0) {
        fputs("arclis-parse: could not initialize the parser\n", stderr);
    }
    printf("{\"kind\":\"syntax-result\",\"valid\":%s,\"diagnostics\":%zu}\n",
           status == SYNTAX_VALID ? "true" : "false", count);
    const int exit_code = with_semantics
        ? write_semantic_analysis(status, tree, with_ir, with_opt, with_asm, asm_unopt)
        : (int)status;
    ast_destroy(tree);
    return cli_finish(source, exit_code, tool);
}
