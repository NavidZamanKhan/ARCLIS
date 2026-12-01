import { editor, Uri } from 'monaco-editor/editor.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js';
import 'monaco-editor/features/codicon/register.js';
import 'monaco-editor/features/bracketMatching/register.js';
import 'monaco-editor/features/clipboard/register.js';
import 'monaco-editor/features/contextmenu/register.js';
import 'monaco-editor/features/find/register.js';
import 'monaco-editor/features/gotoError/register.js';
import 'monaco-editor/features/gotoLine/register.js';
import 'monaco-editor/features/hover/register.js';
import 'monaco-editor/features/snippet/register.js';
import 'monaco-editor/features/toggleTabFocusMode/register.js';
import 'monaco-editor/languages/definitions/cpp/register.js';
import 'monaco-editor/languages/definitions/java/register.js';
import 'monaco-editor/languages/definitions/python/register.js';

import { applyEditorTheme } from './editorTheme.js';
import { fileMode, languages } from './projectFiles.js';
import './sourceCompletions.js';

globalThis.MonacoEnvironment = { getWorker: () => new EditorWorker() };

let editorInstanceSequence = 0;

function modelKey(workspaceKey, id) {
  return workspaceKey + ':' + id;
}

function sameMarkers(left, right) {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const a = left[i];
    const b = right[i];
    if (a.message !== b.message || a.severity !== b.severity
      || a.startLineNumber !== b.startLineNumber || a.endLineNumber !== b.endLineNumber
      || a.startColumn !== b.startColumn || a.endColumn !== b.endColumn) {
      return false;
    }
  }
  return true;
}

export function createSourceEditor(host, scope, onLineCount, onFileEdited) {
  host.dataset.editorInstance = String(++editorInstanceSequence);
  const models = new Map();
  const viewStates = new Map();
  const appliedMarkers = new Map();
  const instance = editor.create(host, {
    model: null,
    automaticLayout: true,
    fontFamily: getComputedStyle(host).getPropertyValue('--code-font').trim(),
    fontSize: 13,
    lineHeight: 22,
    padding: { top: 12, bottom: 12 },
    minimap: { enabled: false },
    folding: false,
    scrollBeyondLastLine: false,
    renderLineHighlight: 'gutter',
    renderValidationDecorations: 'on',
    detectIndentation: false,
    quickSuggestions: { other: 'on', comments: 'off', strings: 'off' },
    wordBasedSuggestions: 'currentDocument',
    tabCompletion: 'on',
  });
  let activeKey = null;
  let activeWorkspace = 'default';
  let activeAriaLabel = null;
  let lastLineCount = null;
  let tabSize = 4;

  function reportLineCount(count) {
    if (count === lastLineCount) return;
    lastLineCount = count;
    onLineCount(count);
  }

  function syncFiles(files, activeFile, markersByFile, workspaceKey = 'default') {
    activeWorkspace = workspaceKey;
    const nextKey = activeFile ? modelKey(workspaceKey, activeFile.id) : null;
    const switched = activeKey !== nextKey;
    if (switched && activeKey !== null && models.has(activeKey)) {
      viewStates.set(activeKey, instance.saveViewState());
    }

    for (const file of files) {
      const key = modelKey(workspaceKey, file.id);
      const language = fileMode(file.path);
      if (!models.has(key)) {
        const uri = Uri.from({
          scheme: 'inmemory',
          authority: 'arclis',
          path: '/' + scope + '/' + workspaceKey + '/' + file.id,
        });
        const model = editor.createModel(file.content, language, uri);
        model.updateOptions({ tabSize, indentSize: tabSize, insertSpaces: true });
        models.set(key, { id: file.id, workspaceKey, model, initialVersion: model.getAlternativeVersionId() });
      }
      const { model } = models.get(key);
      if (model.getLanguageId() !== language) editor.setModelLanguage(model, language);
      const rawMarkers = markersByFile[file.path] ?? [];
      const markers = rawMarkers.length
        ? rawMarkers.filter((marker) => marker.startLineNumber <= model.getLineCount())
          .map((marker) => ({ ...marker, ...model.validateRange(marker) }))
        : rawMarkers;
      if (!sameMarkers(appliedMarkers.get(key), markers)) {
        editor.setModelMarkers(model, 'arclis', markers);
        appliedMarkers.set(key, markers);
      }
    }

    activeKey = nextKey;
    if (switched) {
      if (activeFile && activeKey !== null) {
        instance.setModel(models.get(activeKey).model);
        instance.layout();
        const viewState = viewStates.get(activeKey);
        if (viewState) instance.restoreViewState(viewState);
      } else {
        instance.setModel(null);
      }
    }

    // Prune obsolete models only within the active workspace scope after switching
    // away so the inactive workspace retains its models, undo stacks, and view states.
    const prefix = workspaceKey + ':';
    const currentKeys = new Set(files.map((file) => modelKey(workspaceKey, file.id)));
    for (const [key, { model }] of models) {
      if (!key.startsWith(prefix) || currentKeys.has(key)) continue;
      model.dispose();
      models.delete(key);
      viewStates.delete(key);
      appliedMarkers.delete(key);
    }

    if (activeFile) {
      const nextLabel = languages[fileMode(activeFile.path)] + ' source editor';
      if (nextLabel !== activeAriaLabel) {
        activeAriaLabel = nextLabel;
        instance.updateOptions({ ariaLabel: nextLabel });
      }
    }
    reportLineCount(instance.getModel()?.getLineCount() ?? 0);
  }

  const contentListener = instance.onDidChangeModelContent(() => {
    const entry = activeKey !== null ? models.get(activeKey) : null;
    if (!entry) return;
    const { id, model, initialVersion } = entry;
    reportLineCount(model.getLineCount());
    onFileEdited(id, model.getAlternativeVersionId() !== initialVersion);
  });

  return {
    syncFiles,
    readSource(id, workspaceKey = activeWorkspace) {
      return models.get(modelKey(workspaceKey, id))?.model.getValue(undefined, true);
    },
    snapshotWorkspace(workspaceKey) {
      const prefix = workspaceKey + ':';
      const result = new Map();
      for (const [key, { id, model }] of models) {
        if (key.startsWith(prefix)) result.set(id, model.getValue(undefined, true));
      }
      return result;
    },
    modelKeys() {
      return [...models.keys()];
    },
    replaceSource(content) {
      const model = instance.getModel();
      if (!model) return;
      instance.pushUndoStop();
      instance.executeEdits('example', [{ range: model.getFullModelRange(), text: content }]);
      instance.pushUndoStop();
      instance.focus();
    },
    setPreferences(preferences) {
      const { lineNumbers, fontSize, wordWrap, minimap } = preferences;
      tabSize = preferences.tabSize;
      instance.updateOptions({
        lineNumbers: lineNumbers ? 'on' : 'off', fontSize, lineHeight: Math.round(fontSize * 22 / 13),
        wordWrap: wordWrap ? 'on' : 'off', minimap: { enabled: minimap },
      });
      for (const { model } of models.values()) model.updateOptions({ tabSize, indentSize: tabSize, insertSpaces: true });
    },
    setTheme(theme) {
      applyEditorTheme(editor, theme);
    },
    focus() {
      instance.focus();
    },
    runAction(id) {
      instance.focus();
      return instance.getAction(id)?.run();
    },
    goToLocation({ id, line, column, length = 1, endLine = line, endColumn = column + length }, workspaceKey = activeWorkspace) {
      if (modelKey(workspaceKey, id) !== activeKey) return;
      const range = instance.getModel().validateRange({
        startLineNumber: line, endLineNumber: endLine, startColumn: column, endColumn,
      });
      instance.setSelection(range);
      instance.revealRangeInCenter(range);
      instance.focus();
    },
    layout() {
      instance.layout();
    },
    dispose() {
      contentListener.dispose();
      instance.dispose();
      for (const { model } of models.values()) model.dispose();
      models.clear();
      viewStates.clear();
      appliedMarkers.clear();
    },
  };
}
