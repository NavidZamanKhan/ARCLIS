export const views = [
  { name: 'Tokens', phaseNumber: '01', phaseName: 'Lexical Analysis', label: 'Tokens', description: 'Lexemes in source order with their token kinds.' },
  { name: 'AST', phaseNumber: '02', phaseName: 'Syntax Analysis', label: 'Syntax tree', description: 'Expand branches to inspect how the analyzer groups source into syntax nodes.' },
  { name: 'Symbols', phaseNumber: '03', phaseName: 'Semantic Analysis', label: 'Symbols and scopes', description: 'Declarations and binding information organized by scope.' },
  { name: 'Diagnostics', phaseNumber: null, phaseName: 'Diagnostics', label: 'Diagnostics', description: 'Messages from the analyzer and the phase that reported them.' },
  { name: 'IR', phaseNumber: '04', phaseName: 'Intermediate Code', label: 'Intermediate code', description: 'Original three-address code with explicit temporaries, branches, and calls.' },
  { name: 'Optimization', phaseNumber: '05', phaseName: 'Code Optimization', label: 'Code optimization', description: 'Semantics-preserving IR passes comparing original and optimized three-address code.' },
  { name: 'Target Code', phaseNumber: '06', phaseName: 'Target Code Generation', label: 'Target code (x86-64)', description: 'Linux x86-64 GNU AT&T assembly generated directly from optimized intermediate code.' },
];

const PASS_LABELS = {
  'constant-folding': 'Constant folding',
  'constant-propagation': 'Constant propagation',
  'copy-propagation': 'Copy propagation',
  'algebraic-simplification': 'Algebraic simplification',
  'branch-simplification': 'Branch simplification',
  'unreachable-code-elimination': 'Unreachable code elimination',
  'redundant-temp-elimination': 'Redundant temporary elimination',
  'dead-code-elimination': 'Dead code elimination',
};

export function formatPassName(pass) {
  return PASS_LABELS[pass] ?? pass.replaceAll('-', ' ');
}

export function quantity(count, label) {
  return count + ' ' + label + (count === 1 ? '' : 's');
}

export function astChildren(node) {
  return Object.entries(node.fields ?? node).flatMap(([field, value]) => (
    (Array.isArray(value) ? value : [value]).filter((item) => typeof item?.kind === 'string')
      .map((item) => ({ node: item, field }))
  ));
}

export function astLabel(node) {
  const fields = node.fields ?? node;
  const detail = fields.name ?? fields.operator ?? fields.text ?? fields.type ?? fields.id ?? fields.arg ?? fields.attr ?? fields.value;
  return ['string', 'number', 'boolean'].includes(typeof detail) ? String(detail) : null;
}

export function searchAst(root, matches) {
  const rows = [];
  function visit(node, field, parent) {
    const detail = astLabel(node);
    if (matches(node.kind, detail, field, node.range?.start?.line)) rows.push({ node, field, parent });
    for (const child of astChildren(node)) visit(child.node, child.field, node.kind);
  }
  visit(root);
  return rows;
}

function formatOperand(operand, symbols) {
  if (operand == null) return '';
  if (operand.kind === 'temp') return 't' + operand.id;
  if (operand.kind === 'symbol') return (symbols[operand.id - 1]?.name ?? 'symbol') + '#' + operand.id;
  return operand.segments?.join(' ') ?? operand.text;
}

export function formatInstruction(row, symbols) {
  const operand = (key) => formatOperand(row[key], symbols);
  switch (row.op) {
    case 'global': case 'local': case 'function': case 'end-function': case 'parameter':
      return row.op + ' ' + operand('symbol');
    case 'load': return operand('result') + ' = load ' + operand('source');
    case 'store': return operand('target') + ' = ' + operand('value');
    case 'binary': return operand('result') + ' = ' + operand('left') + ' ' + row.operator + ' ' + operand('right');
    case 'unary': return operand('result') + ' = ' + row.operator + operand('operand');
    case 'move': return operand('result') + ' = ' + operand('value');
    case 'truth': return operand('result') + ' = truth ' + operand('value');
    case 'label': return 'L' + row.label + ':';
    case 'jump': return 'goto L' + row.target;
    case 'branch-zero': case 'branch-nonzero':
      return 'if ' + operand('value') + (row.op === 'branch-zero' ? ' == 0 goto L' : ' != 0 goto L') + row.target;
    case 'argument': return 'arg ' + row.callSite + '.' + row.index + ' = ' + operand('value');
    case 'call': return (row.result ? operand('result') + ' = ' : '')
      + 'call ' + operand('callee') + ' (' + row.argumentCount + ' args, site ' + row.callSite + ')';
    case 'return': return ('return ' + operand('value')).trimEnd();
    default: return row.op;
  }
}

export function formatIrLines(ir, symbols) {
  if (!ir) return '';
  const sections = [];
  if (ir.initializers?.length) {
    sections.push('# initializers', ...ir.initializers.map((row) => formatInstruction(row, symbols)));
  }
  if (ir.instructions?.length) {
    sections.push('# instructions', ...ir.instructions.map((row) => formatInstruction(row, symbols)));
  }
  return sections.join('\n');
}

export function tokenizeAssemblyLine(line) {
  if (!line) return [];
  const trimmed = line.trim();
  if (trimmed.startsWith('#')) {
    return [{ kind: 'comment', text: line }];
  }
  if (/^[^\s:#]+:\s*(#.*)?$/.test(trimmed)) {
    const colon = line.indexOf(':');
    const tokens = [{ kind: 'label', text: line.slice(0, colon + 1) }];
    if (colon + 1 < line.length) {
      tokens.push({ kind: 'comment', text: line.slice(colon + 1) });
    }
    return tokens;
  }
  const tokens = [];
  const pattern = /(#.*$)|(\.[a-zA-Z_][a-zA-Z0-9_.-]*)|(%[a-zA-Z0-9]+)|(\$-?(?:0x[0-9a-fA-F]+|\d+))|("(?:\\.|[^"\\])*")|(\b[a-zA-Z_][a-zA-Z0-9_]*\b)|(\s+|[,():+-]+)/g;
  let last = 0;
  let seenMnemonic = false;
  for (const match of line.matchAll(pattern)) {
    if (match.index > last) {
      tokens.push({ kind: 'plain', text: line.slice(last, match.index) });
    }
    const [full, comment, directive, register, immediate, str, ident, ws] = match;
    if (comment) {
      tokens.push({ kind: 'comment', text: full });
    } else if (directive) {
      const isDirective = tokens.every((t) => t.kind === 'plain');
      tokens.push({ kind: isDirective ? 'directive' : 'symbol', text: full });
      if (isDirective) seenMnemonic = true;
    } else if (register) {
      tokens.push({ kind: 'register', text: full });
    } else if (immediate) {
      tokens.push({ kind: 'immediate', text: full });
    } else if (str) {
      tokens.push({ kind: 'immediate', text: full });
    } else if (ident) {
      if (!seenMnemonic) {
        tokens.push({ kind: 'mnemonic', text: full });
        seenMnemonic = true;
      } else {
        tokens.push({ kind: 'symbol', text: full });
      }
    } else if (ws) {
      tokens.push({ kind: 'plain', text: full });
    }
    last = match.index + full.length;
  }
  if (last < line.length) {
    tokens.push({ kind: 'plain', text: line.slice(last) });
  }
  return tokens;
}

function scopeLabel(scope) {
  return scope.kind + ' #' + scope.id;
}

function entry(label, detail, range, category = detail) {
  return { label, detail, range, category };
}

export function readPhase(report, view, python) {
  switch (view) {
    case 'Tokens':
      return {
        groupLabel: 'Tokens',
        columns: ['Lexeme', 'Kind', 'Source'],
        filterLabel: 'Token kind',
        rows: report.tokens.map(({ kind, exact_kind, lexeme, range }) => {
          const label = lexeme ? lexeme.replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t')
            : ['eof', 'endmarker'].includes(kind) ? 'EOF' : '∅';
          return entry(label, exact_kind ?? kind, range);
        }),
        empty: 'No tokens.',
      };
    case 'Symbols': {
      if (!report.syntax_valid) return { empty: 'Fix the syntax diagnostics to view symbols.' };
      const scopes = new Map(report.scopes.map((scope) => [scope.id, scope]));
      return {
        groupLabel: 'Symbols',
        columns: ['Name', python ? 'Flags and scope' : 'Type, kind and scope', 'Source'],
        filterLabel: 'Symbol scope',
        rows: report.symbols.map((item) => {
          const scope = scopes.get(item.scope);
          const category = scope ? scopeLabel(scope) : '#' + item.scope;
          const name = item.name + (Array.isArray(item.parameterTypes) ? '(' + item.parameterTypes.join(', ') + ')' : '');
          const details = python ? item.flags?.join(', ') : [item.static ? 'static ' + item.type : item.type, item.kind].join(' · ');
          return entry(name, [details, category].filter(Boolean).join(' · '), item.range, category);
        }),
        scopes: report.scopes.map((scope) => {
          const parent = scopes.get(scope.parent);
          const branch = parent ? 'Parent ' + scopeLabel(parent) : 'Root scope';
          return entry(scopeLabel(scope), [scope.name, branch].filter(Boolean).join(' · '), scope.range, scopeLabel(scope));
        }),
        empty: 'No symbols.',
      };
    }
    case 'Diagnostics':
      return {
        filterLabel: 'Diagnostic phase',
        rows: report.diagnostics.map((item) => ({ ...item, category: item.phase })),
        empty: 'No diagnostics.',
      };
    case 'IR':
      if (python) return { empty: 'Intermediate code is unavailable for Python analysis.' };
      if (!report.ir) return { empty: 'Fix the diagnostics to generate intermediate code.' };
      return {
        groupLabel: 'Instructions',
        columns: ['Three-address code', 'Operation', 'Source'],
        filterLabel: 'Operation',
        rows: report.ir.instructions.map((row) => entry(formatInstruction(row, report.symbols), row.op, row.range)),
        initializers: report.ir.initializers.map((row) => entry(formatInstruction(row, report.symbols), row.op, row.range)),
        empty: 'This source produces no instructions.',
      };
    case 'Optimization': {
      if (python) return { empty: 'Code optimization is unavailable for Python analysis.' };
      if (!report.optimization || !report.ir) return { empty: 'Fix the diagnostics to run code optimization.' };
      const opt = report.optimization;
      const originalRows = report.ir.instructions.map((row) => entry(formatInstruction(row, report.symbols), row.op, row.range));
      const originalInitializers = report.ir.initializers.map((row) => entry(formatInstruction(row, report.symbols), row.op, row.range));
      const optimizedRows = opt.ir.instructions.map((row) => entry(formatInstruction(row, report.symbols), row.op, row.range));
      const optimizedInitializers = opt.ir.initializers.map((row) => entry(formatInstruction(row, report.symbols), row.op, row.range));
      const transformations = opt.transformations.map((item) => ({
        ...item,
        label: item.before + ' -> ' + item.after,
        detail: item.reason,
        category: item.pass,
      }));
      return {
        filterLabel: 'Optimization pass',
        stats: opt.stats,
        applied: opt.applied,
        transformations,
        rows: transformations,
        originalRows,
        originalInitializers,
        optimizedRows,
        optimizedInitializers,
        optimizedText: formatIrLines(opt.ir, report.symbols),
        isNoOp: opt.applied.length === 0 && opt.transformations.length === 0 && opt.stats.removed === 0,
        empty: null,
      };
    }
    case 'Target Code': {
      if (python) return { empty: 'Target code generation is unavailable for Python analysis.' };
      if (!report.codegen) return { empty: 'Fix the diagnostics to generate x86-64 target assembly.' };
      const cg = report.codegen;
      const lines = cg.assembly.replace(/\n$/, '').split('\n').map((text, index) => ({
        line: index + 1,
        text,
        tokens: tokenizeAssemblyLine(text),
      }));
      return {
        architecture: cg.architecture,
        syntax: cg.syntax,
        callingConvention: cg.callingConvention,
        supported: cg.supported,
        limitations: cg.limitations,
        assembly: cg.assembly,
        lineCount: cg.lineCount,
        lines,
        empty: cg.assembly ? null : 'No assembly generated.',
      };
    }
    default:
      return { empty: report.ast ? null : 'Fix the syntax diagnostics to view the AST.' };
  }
}
