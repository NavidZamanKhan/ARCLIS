/*
 * ARCLIS Known-Defect Unit Tests (Separated from mandatory green *.test.jsx)
 *
 * Excluded from default `npm test` (Vitest only auto-discovers *.test.* and *.spec.*).
 * Run explicitly via: npx vitest run --config vitest.known-defects.config.js
 *
 * Promotion rule:
 *   Move each test into src/**\/*.test.jsx as soon as its assigned checkpoint resolves the defect.
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { AnalysisInspector } from '../src/analysis/AnalysisInspector.jsx';
import App from '../src/App.jsx';

vi.mock('../src/workspace/SourceEditor.jsx', () => ({
  SourceEditor: ({ ref }) => {
    if (ref && typeof ref === 'object') {
      ref.current = { readSource: () => 'int main(void) { return 1; }\n', replaceSource: vi.fn() };
    }
    return null;
  },
}));

const point = (line, column) => ({ line, column, offset: 0 });
const range = (line, column, width) => ({ start: point(line, column), end: point(line, column + width) });

function makeTokenReport(tokenCount, diagnostics = []) {
  return {
    syntax_valid: true,
    semantic_valid: diagnostics.length === 0,
    ast: { kind: 'Program', range: range(1, 1, 5), items: [] },
    symbols: [],
    scopes: [{ id: 1, kind: 'file' }],
    tokens: Array.from({ length: tokenCount }, (_, idx) => ({
      kind: 'identifier',
      lexeme: `tok_${idx}`,
      range: range(1, idx + 1, 3),
    })),
    diagnostics,
    ir: null,
  };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it('[ISS-005][N01-E] resets AnalysisInspector pagination to page 1 when a shorter report arrives', async () => {
  const user = userEvent.setup();
  const snapshotA = { id: -1, path: 'main.c', language: 'c', content: 'long' };
  const snapshotB = { id: -1, path: 'main.c', language: 'c', content: 'short' };

  const { rerender } = render(
    <AnalysisInspector
      state={{ status: 'complete', snapshot: snapshotA, report: makeTokenReport(65) }}
      stale={false}
      navigate={vi.fn()}
    />,
  );

  const panel = screen.getByRole('region', { name: 'C analysis' });
  await user.click(within(panel).getByRole('button', { name: 'Next', exact: true }));
  expect(within(panel).getByText('2 / 3')).toBeDefined();

  rerender(
    <AnalysisInspector
      state={{ status: 'complete', snapshot: snapshotB, report: makeTokenReport(4) }}
      stale={false}
      navigate={vi.fn()}
    />,
  );

  expect(within(panel).getAllByRole('listitem').length).toBe(4);
});

it('[ISS-012][N01-E] displays singular "1 diagnostic" for a single analysis diagnostic', () => {
  const diagnostic = {
    phase: 'semantic',
    code: 'undeclared-identifier',
    message: 'Identifier has no visible declaration',
    range: range(1, 1, 3),
  };

  render(
    <AnalysisInspector
      state={{
        status: 'complete',
        snapshot: { id: -1, path: 'main.c', language: 'c', content: 'x' },
        report: makeTokenReport(1, [diagnostic]),
      }}
      stale={false}
      navigate={vi.fn()}
    />,
  );

  const panel = screen.getByRole('region', { name: 'C analysis' });
  expect(within(panel).getByRole('status').textContent).toBe('1 diagnostic');
});

it('[ISS-008][N03] LayoutMenu exposes ARIA menu/menuitem roles and ArrowDown keyboard navigation', async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.click(screen.getByRole('button', { name: 'View', exact: true }));
  const menu = screen.getByRole('menu');
  expect(within(menu).getAllByRole('menuitem').length).toBeGreaterThan(0);

  await user.keyboard('{ArrowDown}');
  expect(menu.contains(document.activeElement)).toBe(true);
});

it('[ISS-002][N03] ExampleDialog uses styled ui-button controls and restores focus to Examples on Escape', async () => {
  const user = userEvent.setup();
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function close() { this.open = false; };
  }

  render(<App />);
  const examplesBtn = screen.getByRole('button', { name: 'Examples', exact: true });
  await user.click(examplesBtn);

  const dialog = screen.getByRole('dialog', { name: 'Replace this draft with an example?' });
  const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel', exact: true });
  expect(cancelBtn.classList.contains('ui-button')).toBe(true);

  await user.keyboard('{Escape}');
  expect(document.activeElement).toBe(examplesBtn);
});
