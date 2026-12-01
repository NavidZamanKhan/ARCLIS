import { beforeEach, describe, expect, it, vi } from 'vitest';

const createdModels = [];
let mockInstance;
let contentListeners = [];

vi.mock('monaco-editor/editor.js', () => {
  const editor = {
    create: vi.fn((host, options) => {
      let currentModel = options.model ?? null;
      const callOrder = [];
      mockInstance = {
        callOrder,
        getModel: vi.fn(() => currentModel),
        setModel: vi.fn((model) => {
          callOrder.push('setModel:' + (model ? model.uri.path : 'null'));
          currentModel = model;
        }),
        saveViewState: vi.fn(() => ({ scrollTop: currentModel ? 420 : 0, modelPath: currentModel?.uri.path })),
        restoreViewState: vi.fn((state) => { callOrder.push('restoreViewState:' + state?.modelPath); }),
        layout: vi.fn(() => { callOrder.push('layout'); }),
        updateOptions: vi.fn(),
        onDidChangeModelContent: vi.fn((listener) => {
          contentListeners.push(listener);
          return { dispose: vi.fn() };
        }),
        focus: vi.fn(),
        getAction: vi.fn(),
        setSelection: vi.fn(),
        revealRangeInCenter: vi.fn(),
        pushUndoStop: vi.fn(),
        executeEdits: vi.fn(),
        dispose: vi.fn(),
      };
      return mockInstance;
    }),
    createModel: vi.fn((value, language, uri) => {
      let text = value;
      let lang = language;
      let altVersion = 1;
      const model = {
        uri,
        disposed: false,
        getValue: vi.fn(() => text),
        getLineCount: vi.fn(() => text.split('\n').length),
        getAlternativeVersionId: vi.fn(() => altVersion),
        getLanguageId: vi.fn(() => lang),
        updateOptions: vi.fn(),
        validateRange: vi.fn((range) => range),
        getFullModelRange: vi.fn(() => ({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 })),
        dispose: vi.fn(() => { model.disposed = true; }),
        __setTestText(next, nextVersion) {
          text = next;
          altVersion = nextVersion;
        },
        __setLanguage(next) { lang = next; },
      };
      createdModels.push(model);
      return model;
    }),
    setModelLanguage: vi.fn((model, lang) => model.__setLanguage(lang)),
    setModelMarkers: vi.fn(),
    defineTheme: vi.fn(),
    setTheme: vi.fn(),
  };
  return {
    editor,
    Uri: { from: ({ scheme, authority, path }) => ({ scheme, authority, path }) },
  };
});

vi.mock('monaco-editor/editor/editor.worker.js?worker', () => ({ default: function WorkerStub() {} }));
vi.mock('monaco-editor/editor/contrib/suggest/browser/suggestController.js', () => ({}));
vi.mock('monaco-editor/features/codicon/register.js', () => ({}));
vi.mock('monaco-editor/features/bracketMatching/register.js', () => ({}));
vi.mock('monaco-editor/features/clipboard/register.js', () => ({}));
vi.mock('monaco-editor/features/contextmenu/register.js', () => ({}));
vi.mock('monaco-editor/features/find/register.js', () => ({}));
vi.mock('monaco-editor/features/gotoError/register.js', () => ({}));
vi.mock('monaco-editor/features/gotoLine/register.js', () => ({}));
vi.mock('monaco-editor/features/hover/register.js', () => ({}));
vi.mock('monaco-editor/features/snippet/register.js', () => ({}));
vi.mock('monaco-editor/features/toggleTabFocusMode/register.js', () => ({}));
vi.mock('monaco-editor/languages/definitions/cpp/register.js', () => ({}));
vi.mock('monaco-editor/languages/definitions/java/register.js', () => ({}));
vi.mock('monaco-editor/languages/definitions/python/register.js', () => ({}));
vi.mock('./sourceCompletions.js', () => ({}));

import { editor as monacoEditor } from 'monaco-editor/editor.js';
import { createSourceEditor } from './monaco.js';

beforeEach(() => {
  createdModels.length = 0;
  contentListeners = [];
  vi.clearAllMocks();
});

describe('createSourceEditor lifecycle and model ownership', () => {
  it('namespaces identical filenames across workspace modes and preserves models and view state across switches', () => {
    const host = document.createElement('div');
    const onLineCount = vi.fn();
    const onFileEdited = vi.fn();
    const session = createSourceEditor(host, 'scope1', onLineCount, onFileEdited);

    const quickMain = { id: -1, path: 'main.c', content: 'int quick_fn(void) { return 1; }\n' };
    const projectMain = { id: 1, path: 'main.c', content: 'int proj_fn(void) { return 2; }\n' };

    session.syncFiles([quickMain], quickMain, {}, 'quick');
    expect(session.modelKeys()).toEqual(['quick:-1']);
    expect(createdModels[0].uri.path).toBe('/scope1/quick/-1');

    // Switch to Projects with an identical filename main.c
    session.syncFiles([projectMain], projectMain, {}, 'projects');
    expect(session.modelKeys()).toEqual(['quick:-1', 'projects:1']);
    expect(createdModels[0].disposed).toBe(false);
    expect(createdModels[1].uri.path).toBe('/scope1/projects/1');
    expect(mockInstance.saveViewState).toHaveBeenCalledTimes(1);

    // Switch back to Quick Run: direct setModel (no null detach), layout before restoreViewState
    mockInstance.callOrder.length = 0;
    session.syncFiles([quickMain], quickMain, {}, 'quick');
    expect(createdModels[0].disposed).toBe(false);
    expect(createdModels[1].disposed).toBe(false);
    expect(mockInstance.callOrder).toEqual([
      'setModel:/scope1/quick/-1',
      'layout',
      'restoreViewState:/scope1/quick/-1',
    ]);
    expect(session.readSource(-1, 'quick')).toContain('quick_fn');
    expect(session.readSource(1, 'projects')).toContain('proj_fn');

    session.dispose();
    expect(createdModels.every((m) => m.disposed)).toBe(true);
    expect(session.modelKeys()).toEqual([]);
  });

  it('explicitly disposes deleted and reset models within the active workspace without leaking or touching the other mode', () => {
    const host = document.createElement('div');
    const session = createSourceEditor(host, 'scope2', vi.fn(), vi.fn());

    const quickFile = { id: -1, path: 'main.c', content: '/* quick */' };
    const projA = { id: 1, path: 'main.c', content: '/* a */' };
    const projB = { id: 2, path: 'helper.c', content: '/* b */' };

    session.syncFiles([quickFile], quickFile, {}, 'quick');
    session.syncFiles([projA, projB], projA, {}, 'projects');
    expect(session.modelKeys()).toEqual(['quick:-1', 'projects:1', 'projects:2']);

    // Delete helper.c in Projects -> only projects:2 disposed
    session.syncFiles([projA], projA, {}, 'projects');
    expect(session.modelKeys()).toEqual(['quick:-1', 'projects:1']);
    expect(createdModels[0].disposed).toBe(false);
    expect(createdModels[1].disposed).toBe(false);
    expect(createdModels[2].disposed).toBe(true);

    // Reset Projects to empty -> projects:1 disposed, quick:-1 preserved
    session.syncFiles([], undefined, {}, 'projects');
    expect(session.modelKeys()).toEqual(['quick:-1']);
    expect(createdModels[0].disposed).toBe(false);
    expect(createdModels[1].disposed).toBe(true);

    // Reset Projects to fresh sample with monotonic new ID -> bounded model count
    const projFresh = { id: 3, path: 'main.c', content: '/* fresh */' };
    session.syncFiles([projFresh], projFresh, {}, 'projects');
    expect(session.modelKeys()).toEqual(['quick:-1', 'projects:3']);
    expect(session.readSource(3, 'projects')).toBe('/* fresh */');

    session.dispose();
  });

  it('avoids copying model text on keystrokes and skips redundant marker and option updates', () => {
    const host = document.createElement('div');
    const onLineCount = vi.fn();
    const onFileEdited = vi.fn();
    const session = createSourceEditor(host, 'scope3', onLineCount, onFileEdited);

    const file = { id: -1, path: 'main.c', content: 'int main(void) { return 0; }' };
    session.syncFiles([file], file, {}, 'quick');
    const model = createdModels[0];

    expect(monacoEditor.setModelMarkers).toHaveBeenCalledTimes(1);
    expect(mockInstance.updateOptions).toHaveBeenCalledTimes(1);

    // Re-sync with unchanged empty markers -> zero redundant marker or option churn
    session.syncFiles([file], file, {}, 'quick');
    expect(monacoEditor.setModelMarkers).toHaveBeenCalledTimes(1);
    expect(mockInstance.updateOptions).toHaveBeenCalledTimes(1);

    // Simulate 10 keystrokes on the same line
    model.getValue.mockClear();
    onLineCount.mockClear();
    for (let i = 2; i <= 11; i++) {
      model.__setTestText(`int main(void) { return ${i}; }`, i);
      contentListeners[0]();
    }
    expect(model.getValue).not.toHaveBeenCalled();
    expect(onLineCount).not.toHaveBeenCalled();
    expect(onFileEdited).toHaveBeenCalledTimes(10);
    expect(onFileEdited).toHaveBeenLastCalledWith(-1, true);

    // Authoritative live read still returns latest text on demand
    expect(session.readSource(-1, 'quick')).toBe('int main(void) { return 11; }');
    session.dispose();
  });
});
