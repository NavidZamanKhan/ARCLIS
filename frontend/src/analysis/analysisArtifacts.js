export const views = [
  { name: 'Tokens', label: 'Tokens', description: 'Lexemes in source order with their token kinds.' },
  { name: 'AST', label: 'Syntax tree', description: 'Expand branches to inspect how the analyzer groups source into syntax nodes.' },
  { name: 'Symbols', label: 'Symbols and scopes', description: 'Declarations and binding information organized by scope.' },
  { name: 'Diagnostics', label: 'Diagnostics', description: 'Messages from the analyzer and the phase that reported them.' },
  { name: 'IR', label: 'Intermediate code', description: 'Three-address code with explicit temporaries, branches, and calls.' },
];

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

function instructionText(row, symbols) {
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
        rows: report.ir.instructions.map((row) => entry(instructionText(row, report.symbols), row.op, row.range)),
        initializers: report.ir.initializers.map((row) => entry(instructionText(row, report.symbols), row.op, row.range)),
        empty: 'This source produces no instructions.',
      };
    default:
      return { empty: report.ast ? null : 'Fix the syntax diagnostics to view the AST.' };
  }
}
