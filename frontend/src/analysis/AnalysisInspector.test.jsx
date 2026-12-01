import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { AnalysisInspector } from './AnalysisInspector.jsx';

const point = (line, column) => ({ line, column, offset: 0 });
const range = (line, column, width) => ({ start: point(line, column), end: point(line, column + width) });

function makeReport(tokenCount, diagnostics = []) {
  return {
    syntax_valid: true,
    semantic_valid: diagnostics.length === 0,
    ast: {
      kind: 'Program', range: range(1, 1, 5), items: [{
        kind: 'FunctionDeclaration', name: 'main', range: range(1, 1, 5),
        body: { kind: 'Block', range: range(2, 1, 5), items: [] },
      }],
    },
    symbols: [{ name: 'main', kind: 'function', type: 'int', scope: 1, range: range(1, 1, 5), parameterTypes: [] }],
    scopes: [{ id: 1, kind: 'file', range: range(1, 1, 5) }, { id: 2, kind: 'function', parent: 1, range: range(2, 1, 5) }],
    tokens: Array.from({ length: tokenCount }, (_, index) => ({
      kind: index % 2 === 0 ? 'identifier' : 'keyword',
      lexeme: 'tok_' + index,
      range: range(1, index + 1, 3),
    })),
    diagnostics,
    ir: null,
    optimization: null,
    codegen: null,
  };
}

function makeSixPhaseReport() {
  const base = makeReport(4);
  return {
    ...base,
    ir: {
      initializers: [],
      instructions: [
        { op: 'function', symbol: { kind: 'symbol', id: 1 }, range: range(1, 1, 5) },
        { op: 'binary', operator: '+', result: { kind: 'temp', id: 1 }, left: { kind: 'literal', text: '2' }, right: { kind: 'literal', text: '3' }, range: range(1, 10, 5) },
        { op: 'return', value: { kind: 'temp', id: 1 }, range: range(1, 1, 5) },
        { op: 'end-function', symbol: { kind: 'symbol', id: 1 }, range: range(1, 1, 5) },
      ],
    },
    optimization: {
      ir: {
        initializers: [],
        instructions: [
          { op: 'function', symbol: { kind: 'symbol', id: 1 }, range: range(1, 1, 5) },
          { op: 'return', value: { kind: 'literal', text: '5' }, range: range(1, 1, 5) },
          { op: 'end-function', symbol: { kind: 'symbol', id: 1 }, range: range(1, 1, 5) },
        ],
      },
      applied: ['constant-folding', 'dead-code-elimination'],
      transformations: [
        {
          pass: 'constant-folding',
          section: 'instructions',
          before: 't1 = 2 + 3',
          after: 't1 = 5',
          reason: 'Evaluated compile-time constant binary expression.',
          range: range(1, 10, 5),
        },
      ],
      stats: {
        originalInitializers: 0,
        optimizedInitializers: 0,
        originalInstructions: 4,
        optimizedInstructions: 3,
        removed: 1,
      },
    },
    codegen: {
      architecture: 'x86_64-linux-gnu',
      syntax: 'att',
      callingConvention: 'System V AMD64',
      supported: true,
      limitations: ['Targets Linux x86-64 (System V AMD64 ABI) using GNU Assembler AT&T syntax.'],
      assembly: '    .text\n    .globl main\nmain:\n    movl $5, %eax\n    ret\n',
      lineCount: 5,
    },
  };
}

function lab(report, properties = {}, content = 'source') {
  return (
    <AnalysisInspector
      state={{ status: 'complete', snapshot: { id: -1, path: 'main.c', language: 'c', content }, report }}
      {...properties}
    />
  );
}

afterEach(cleanup);

it('[ISS-005] resets the token page when a shorter report arrives', async () => {
  const user = userEvent.setup();
  const { rerender } = render(lab(makeReport(65), {}, 'long'));
  const panel = within(screen.getByRole('region', { name: 'C analysis' }));
  const table = within(panel.getByRole('table', { name: /Tokens/ }));

  await user.click(panel.getByRole('button', { name: 'Next', exact: true }));
  expect(panel.getByText('2 / 3')).toBeDefined();

  rerender(lab(makeReport(4), {}, 'short'));
  expect(table.getAllByRole('row')).toHaveLength(5);
  expect(table.getByText('tok_0')).toBeDefined();
  expect(panel.queryByRole('group', { name: 'Result pages' })).toBeNull();
});

it('[ISS-012] displays singular grammar and source navigation for a single diagnostic', async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  const diagnostic = {
    phase: 'semantic', code: 'undeclared-identifier', message: 'Identifier has no visible declaration',
    range: range(1, 1, 3),
  };
  const { rerender } = render(lab(makeReport(1, [diagnostic]), { navigate }));
  const panel = within(screen.getByRole('region', { name: 'C analysis' }));
  expect(panel.getByRole('status').textContent).toBe('1 diagnostic');
  const location = panel.getByRole('button', { name: /Identifier has no visible declaration/ });
  await user.click(location);
  expect(navigate).toHaveBeenCalledWith(diagnostic.range);

  rerender(lab(makeReport(1, [diagnostic]), { stale: true, navigate }));
  expect(location.disabled).toBe(true);
});

it('filters token rows and can search syntax nodes inside collapsed branches', async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  render(lab(makeReport(65), { navigate }));
  const panel = within(screen.getByRole('region', { name: 'C analysis' }));

  await user.click(panel.getByRole('button', { name: 'Next', exact: true }));
  await user.selectOptions(panel.getByRole('combobox', { name: 'Token kind' }), 'identifier');
  expect(panel.getByText('1 / 2')).toBeDefined();
  await user.type(panel.getByRole('searchbox', { name: 'Search tokens' }), 'tok_62');
  expect(panel.getByText('1 result')).toBeDefined();
  expect(panel.getByRole('button', { name: /tok_62 identifier L1:63/ })).toBeDefined();

  await user.click(panel.getByRole('button', { name: 'AST' }));
  await user.type(panel.getByRole('searchbox', { name: 'Search syntax tree' }), 'Block');
  const node = panel.getByRole('button', { name: /Block.*FunctionDeclaration.*body/ });
  await user.click(node);
  expect(navigate).toHaveBeenCalledWith(range(2, 1, 5));
});

it('shows distinct symbol and scope tables and navigates to actual scope ranges', async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  render(lab(makeReport(1), { navigate }));
  const panel = within(screen.getByRole('region', { name: 'C analysis' }));
  await user.click(panel.getByRole('button', { name: 'Symbols', exact: true }));

  expect(within(panel.getByRole('table', { name: /^Symbols/ })).getByText('main()')).toBeDefined();
  const scopes = within(panel.getByRole('table', { name: /^Scopes/ }));
  await user.click(scopes.getByRole('button', { name: /function #2 Parent file #1/ }));
  expect(navigate).toHaveBeenCalledWith(range(2, 1, 5));
});

it('toggles Expand/Split, expands or collapses AST branches, and exposes Re-analyze when stale', async () => {
  const user = userEvent.setup();
  const onToggleExpand = vi.fn();
  const onAnalyze = vi.fn();
  render(lab(makeReport(4), { stale: true, expanded: false, onToggleExpand, onAnalyze }));
  const panel = within(screen.getByRole('region', { name: 'C analysis' }));

  await user.click(panel.getByRole('button', { name: 'Expand Compiler Lab', exact: true }));
  expect(onToggleExpand).toHaveBeenCalledOnce();

  await user.click(panel.getByRole('button', { name: 'Re-analyze', exact: true }));
  expect(onAnalyze).toHaveBeenCalledOnce();

  await user.click(panel.getByRole('button', { name: 'AST', exact: true }));
  await user.click(panel.getByRole('button', { name: 'Expand all', exact: true }));
  expect(panel.getByRole('button', { name: /Block/ })).toBeDefined();
  await user.click(panel.getByRole('button', { name: 'Collapse all', exact: true }));
  expect(panel.queryByRole('button', { name: /Block/ })).toBeNull();
});

it('displays Phase 05 Optimization comparison and Phase 06 x86-64 Target Code with copy actions', async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

  render(lab(makeSixPhaseReport()));
  const panel = within(screen.getByRole('region', { name: 'C analysis' }));

  await user.click(panel.getByRole('button', { name: 'Optimization', exact: true }));
  expect(panel.getAllByText('Constant folding').length).toBeGreaterThanOrEqual(1);
  expect(panel.getByText('-1 (25%)')).toBeDefined();
  expect(panel.getByText('Evaluated compile-time constant binary expression.')).toBeDefined();
  await user.click(panel.getByRole('button', { name: 'Copy optimized IR', exact: true }));
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('return 5'));

  await user.click(panel.getByRole('button', { name: 'Target Code', exact: true }));
  expect(panel.getByText('x86_64-linux-gnu')).toBeDefined();
  expect(panel.getByText('System V AMD64')).toBeDefined();
  expect(panel.getByText('movl')).toBeDefined();
  await user.click(panel.getByRole('button', { name: 'Copy assembly', exact: true }));
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('movl $5, %eax'));
});

it('shows no-op notice when no safe optimization applies and unavailable notice for Python', async () => {
  const user = userEvent.setup();
  const noopReport = makeSixPhaseReport();
  noopReport.optimization = {
    ir: noopReport.ir,
    applied: [],
    transformations: [],
    stats: {
      originalInitializers: 0,
      optimizedInitializers: 0,
      originalInstructions: 4,
      optimizedInstructions: 4,
      removed: 0,
    },
  };
  render(lab(noopReport));
  const panel = within(screen.getByRole('region', { name: 'C analysis' }));
  await user.click(panel.getByRole('button', { name: 'Optimization', exact: true }));
  expect(panel.getByText(/No safe optimizations applied/)).toBeDefined();

  cleanup();
  render(
    <AnalysisInspector
      state={{ status: 'complete', snapshot: { id: -2, path: 'main.py', language: 'python', content: 'x = 1' }, report: makeReport(1) }}
    />,
  );
  const pyPanel = within(screen.getByRole('region', { name: 'Python analysis' }));
  await user.click(pyPanel.getByRole('button', { name: 'Optimization', exact: true }));
  expect(pyPanel.getByText('Code optimization is unavailable for Python analysis.')).toBeDefined();
  await user.click(pyPanel.getByRole('button', { name: 'Target Code', exact: true }));
  expect(pyPanel.getByText('Target code generation is unavailable for Python analysis.')).toBeDefined();
});
