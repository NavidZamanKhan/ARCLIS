import { Profiler } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import App from '../App.jsx';
import { createSourceEditor } from './monaco.js';
import { useWorkspaceProject } from './useWorkspaceProject.js';

vi.mock('./monaco.js', () => ({ createSourceEditor: vi.fn() }));

let liveText = new Map();

function setupMockEditor() {
  liveText = new Map();
  createSourceEditor.mockImplementation((host, scope, onLineCount, onFileEdited) => {
    let activeWorkspace = 'quick';
    return {
      syncFiles(files, activeFile, markersByFile, workspaceKey = 'quick') {
        activeWorkspace = workspaceKey;
        for (const file of files) {
          const key = workspaceKey + ':' + file.id;
          if (!liveText.has(key)) liveText.set(key, file.content);
        }
        onLineCount(activeFile ? (liveText.get(workspaceKey + ':' + activeFile.id) ?? activeFile.content).split('\n').length : 0);
      },
      readSource(id, workspaceKey = activeWorkspace) {
        return liveText.get(workspaceKey + ':' + id);
      },
      snapshotWorkspace(workspaceKey) {
        const result = new Map();
        for (const [key, value] of liveText) {
          if (key.startsWith(workspaceKey + ':')) result.set(Number(key.split(':')[1]), value);
        }
        return result;
      },
      setTheme: vi.fn(),
      setPreferences: vi.fn(),
      focus: vi.fn(),
      goToLocation: vi.fn(),
      runAction: vi.fn(),
      layout: vi.fn(),
      dispose: vi.fn(),
      __emitEdit(id, dirty, nextText, workspaceKey = activeWorkspace) {
        liveText.set(workspaceKey + ':' + id, nextText);
        onFileEdited(id, dirty);
      },
    };
  });
}

function json(data, status = 200) {
  return { ok: status === 200, status, json: async () => data };
}

beforeEach(() => {
  setupMockEditor();
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (String(url).endsWith('/api/v1/capabilities/')) {
      return json({ execution: { available: true }, analysis: { available: true } });
    }
    return json({
      syntax_valid: true,
      semantic_valid: true,
      ast: { kind: 'Program', range: { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 5, offset: 4 } }, items: [] },
      symbols: [],
      scopes: [{ id: 1, kind: 'file' }],
      tokens: [{ kind: 'keyword', lexeme: 'int', range: { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 4, offset: 3 } } }],
      diagnostics: [],
      ir: null,
    });
  }));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  createSourceEditor.mockClear();
});

it('isolates steady-state typing from App/Workspace React commits while keeping Monaco mounted across mode switches', async () => {
  const user = userEvent.setup();
  const commits = [];
  render(
    <Profiler id="app-root" onRender={(_, phase) => commits.push(phase)}>
      <App />
    </Profiler>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(false));
  expect(createSourceEditor).toHaveBeenCalledTimes(1);

  const editor = createSourceEditor.mock.results[0].value;
  // First keystroke flips clean -> dirty (1 allowed state transition)
  act(() => editor.__emitEdit(-1, true, 'a', 'quick'));
  commits.length = 0;

  // Next 29 steady-state keystrokes must trigger ZERO Workspace/App React commits
  for (let i = 0; i < 29; i++) {
    act(() => editor.__emitEdit(-1, true, 'a'.repeat(i + 2), 'quick'));
  }
  expect(commits).toHaveLength(0);

  // Switching Quick Run -> Projects -> Quick Run must NOT recreate Monaco
  await user.click(screen.getByRole('button', { name: 'Projects', exact: true }));
  await user.click(screen.getByRole('button', { name: 'Quick Run', exact: true }));
  expect(createSourceEditor).toHaveBeenCalledTimes(1);
  expect(editor.dispose).not.toHaveBeenCalled();
});

it('triggers immediate stale-analysis invalidation on the first edit and zero extra Workspace commits on subsequent edits', async () => {
  const user = userEvent.setup();
  const commits = [];
  render(
    <Profiler id="app-stale" onRender={(_, phase) => commits.push(phase)}>
      <App />
    </Profiler>,
  );

  const editor = createSourceEditor.mock.results[0].value;
  act(() => editor.__emitEdit(-1, true, 'int main(void) { return 0; }', 'quick'));
  const analyze = screen.getByRole('button', { name: 'Analyze', exact: true });
  await waitFor(() => expect(analyze.disabled).toBe(false));
  await user.click(analyze);
  const panel = await screen.findByRole('region', { name: 'C analysis' });
  await within(panel).findByText('Analysis complete');

  commits.length = 0;
  // First edit after analysis -> immediately stale (1 render)
  act(() => editor.__emitEdit(-1, true, 'int main(void) { return 1; }', 'quick'));
  expect(within(panel).getByText(/Results are stale/)).toBeDefined();
  const staleRenderCount = commits.length;
  expect(staleRenderCount).toBeGreaterThan(0);

  // Subsequent edits while already stale -> ZERO additional root commits
  commits.length = 0;
  for (let i = 2; i <= 15; i++) {
    act(() => editor.__emitEdit(-1, true, `int main(void) { return ${i}; }`, 'quick'));
  }
  expect(commits).toHaveLength(0);

  // Reverting to exact analyzed text restores fresh status immediately
  act(() => editor.__emitEdit(-1, true, 'int main(void) { return 0; }', 'quick'));
  expect(within(panel).getByText('Analysis complete')).toBeDefined();
});

it('updates visible Inspector file metadata on debounce without re-rendering Workspace on keystrokes', async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByRole('button', { name: 'Inspector panel', exact: true }));

  const inspector = screen.getByRole('complementary', { name: 'Inspector' });
  expect(within(inspector).getByText('0 bytes')).toBeDefined();

  const editor = createSourceEditor.mock.results[0].value;
  act(() => editor.__emitEdit(-1, true, 'hello\nworld', 'quick'));

  // Wait for 150ms debounced FileDetails refresh
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 210));
  });
  expect(within(inspector).getByText('11 bytes')).toBeDefined();
  expect(within(inspector).getByText('2')).toBeDefined();
});

it('does not let a late IndexedDB restore overwrite newer in-memory source edits', async () => {
  let resolveRead;
  const written = [];
  const fakeDb = {
    transaction() {
      const tx = {
        oncomplete: null,
        onabort: null,
        objectStore() {
          return {
            get() {
              const req = {};
              resolveRead = (value) => {
                req.result = value;
                req.onsuccess?.();
                tx.oncomplete?.();
              };
              return req;
            },
            put(record) {
              written.push(record);
            },
          };
        },
      };
      return tx;
    },
    close: vi.fn(),
  };

  vi.stubGlobal('indexedDB', {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = fakeDb;
        req.onsuccess?.();
      });
      return req;
    },
  });

  let latestHook;
  function Harness() {
    latestHook = useWorkspaceProject(
      { recordKey: 'test-race', draftKey: 'test-race-draft', restore: (v) => v },
      () => ({ entries: [{ kind: 'file', id: 1, path: 'main.c', content: 'initial' }], activeId: 1, tabs: [1], nextId: 2 }),
    );
    return null;
  }

  render(<Harness />);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  // User edits in memory BEFORE IndexedDB read finishes
  act(() => {
    latestHook.markFile(1, true, 'newer-in-memory-edit');
  });

  // Now older persisted record resolves from IndexedDB
  await act(async () => {
    resolveRead({
      version: 1,
      revision: 'rev-old',
      project: { entries: [{ kind: 'file', id: 1, path: 'main.c', content: 'stale-persisted-content' }], activeId: 1, tabs: [1], nextId: 2 },
    });
    await Promise.resolve();
  });

  expect(latestHook.readContent(latestHook.project.entries[0])).toBe('newer-in-memory-edit');
});
