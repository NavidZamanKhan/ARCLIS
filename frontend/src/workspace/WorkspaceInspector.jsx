import { memo, useEffect, useState } from 'react';
import { X } from 'lucide-react';

import { CompactSelect, SettingsGroup, SettingsRow, Switch } from '../components/controls.jsx';
import { fontSizes, tabSizes } from './editorPreferences.js';
import { basename, executionTarget, extension, fileMode, languages } from './projectFiles.js';

const encoder = new TextEncoder();
const headers = new Set(['h', 'hh', 'hpp', 'hxx']);
const toolchains = {
  c: { compiler: 'GCC', standard: 'C17', memory: 256 },
  cpp: { compiler: 'G++', standard: 'C++17', memory: 256 },
  java: { compiler: 'javac (OpenJDK 21)', memory: 384 },
  python: { compiler: 'Python 3.12 syntax check', memory: 256 },
};

function countLines(text) {
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) count++;
    else if (code === 13) {
      count++;
      if (text.charCodeAt(i + 1) === 10) i++;
    }
  }
  return count;
}

function measureFile(file, readContent) {
  if (!file) return { lines: 0, bytes: 0, bom: false };
  const content = readContent(file);
  return {
    lines: countLines(content),
    bytes: encoder.encode(content).length,
    bom: content.startsWith('\uFEFF'),
  };
}

function FileDetails({ file, readContent, subscribeEdits, visible }) {
  const [metrics, setMetrics] = useState(() => (
    visible && file ? { id: file.id, ...measureFile(file, readContent) } : null
  ));

  useEffect(() => {
    if (!visible || !file) return undefined;
    setMetrics({ id: file.id, ...measureFile(file, readContent) });
    if (!subscribeEdits) return undefined;
    let timer;
    const unsubscribe = subscribeEdits((editedId) => {
      if (editedId !== null && editedId !== file.id) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        setMetrics({ id: file.id, ...measureFile(file, readContent) });
      }, 150);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [visible, file, readContent, subscribeEdits]);

  if (!file) return <p className="navigator-empty">No file open.</p>;
  if (!visible) return null;
  const shown = metrics?.id === file.id ? metrics : measureFile(file, readContent);
  return (
    <dl>
      <dt>Name</dt><dd>{basename(file.path)}</dd>
      <dt>Path</dt><dd>{file.path}</dd>
      <dt>Type</dt><dd>{headers.has(extension(file.path).toLowerCase()) ? 'Header' : 'Source'}</dd>
      <dt>Language</dt><dd>{languages[fileMode(file.path)]}</dd>
      <dt>Encoding</dt><dd>UTF-8{shown.bom ? ' with BOM' : ''}</dd>
      <dt>Lines</dt><dd>{shown.lines}</dd>
      <dt>Size</dt><dd>{shown.bytes.toLocaleString()} bytes</dd>
    </dl>
  );
}

function BuildDetails({ target, execution, issueCount, showIssues }) {
  const toolchain = toolchains[target?.language];
  const { run, label } = execution;
  return (
    <>
      {toolchain ? (
        <dl>
          <dt>Target</dt><dd>{target.entry_file}</dd>
          <dt>Compiler</dt><dd>{toolchain.compiler}</dd>
          {toolchain.standard && <><dt>Standard</dt><dd>{toolchain.standard}</dd></>}
          <dt>Environment</dt><dd>Local Docker sandbox</dd>
          <dt>Memory</dt><dd>{toolchain.memory} MiB</dd>
          <dt>Processes</dt><dd>64</dd>
          <dt>Time limit</dt><dd>120 s total, 30 s idle</dd>
          <dt>Output limit</dt><dd>256 KiB</dd>
        </dl>
      ) : <p className="navigator-empty">Select an execution target.</p>}
      {run.target && (
        <>
          <h3 className="inspector-heading">Latest execution</h3>
          <dl>
            <dt>Target</dt><dd>{run.target.entry_file}</dd>
            <dt>Status</dt><dd>{label}</dd>
            {run.build && <><dt>Build</dt><dd>{run.build}</dd></>}
            {run.result && <><dt>Duration</dt><dd>{run.result.execution_time_ms} ms</dd></>}
          </dl>
          {issueCount > 0 && (
            <button type="button" className="inspector-issues-link" onClick={showIssues}>
              Show {issueCount} {issueCount === 1 ? 'issue' : 'issues'}
            </button>
          )}
        </>
      )}
    </>
  );
}

export const WorkspaceInspector = memo(function WorkspaceInspector({
  file, readContent, subscribeEdits, files, targetId, target, selectTarget, preferences, setPreference,
  visible, execution, issueCount, showIssues, resetPreferences,
  mode, setMode, openLab, closeInspector,
}) {
  return (
    <aside className="workspace-inspector" id="workspace-inspector" aria-label="Inspector" hidden={!visible}>
      <div className="workspace-bar navigator-bar">
        <h2>Inspector</h2>
        {closeInspector && <button type="button" className="navigator-more" aria-label="Close inspector" onClick={closeInspector}>
          <X size={15} aria-hidden="true" />
        </button>}
      </div>
      <div className="inspector-modes" role="group" aria-label="Inspector view">
        <button type="button" aria-pressed={mode === 'file'} onClick={() => setMode('file')}>File</button>
        <button type="button" aria-pressed={mode === 'build'} onClick={() => setMode('build')}>Build</button>
        <button type="button" onClick={openLab}>Analysis</button>
      </div>
      <div className="inspector-body">
          <>
            {mode === 'file' ? (
              <>
                <h3 className="inspector-heading">File details</h3>
                <FileDetails file={file} readContent={readContent} subscribeEdits={subscribeEdits} visible={visible} />
              </>
            ) : <BuildDetails target={target} execution={execution} issueCount={issueCount} showIssues={showIssues} />}
            {files.filter(executionTarget).length > 1 && <div className="editor-preferences target-control">
              <label className="kit-field-stack">
                <span>Execution target</span>
                <CompactSelect value={targetId ?? ''} onChange={(event) => selectTarget(Number(event.target.value) || null)}>
                  <option value="" disabled>Choose entry file</option>
                  {files.filter(executionTarget).map((target) => <option key={target.id} value={target.id}>{target.path}</option>)}
                </CompactSelect>
              </label>
            </div>}
          </>
        {mode === 'file' && (
          <>
            <h3 className="inspector-heading">Editor preferences</h3>
            <EditorPreferences preferences={preferences} setPreference={setPreference} resetPreferences={resetPreferences} />
          </>
        )}
      </div>
    </aside>
  );
});

export function EditorPreferences({ preferences, setPreference, resetPreferences, grouped = false }) {
  return (
    <div className={grouped ? 'kit-settings-groups' : 'editor-preferences'}>
      <SettingsGroup title={grouped ? 'Display' : undefined}>
        <SettingsRow inline={!grouped}>
          <Switch
            label="Line numbers"
            description={grouped ? 'Show line numbers in the source gutter.' : undefined}
            checked={preferences.lineNumbers}
            onChange={(checked) => setPreference('lineNumbers', checked)}
          />
        </SettingsRow>
        <SettingsRow inline={!grouped}>
          <Switch
            label="Word wrap"
            description={grouped ? 'Wrap long lines to fit the editor viewport.' : undefined}
            checked={preferences.wordWrap}
            onChange={(checked) => setPreference('wordWrap', checked)}
          />
        </SettingsRow>
        <SettingsRow inline={!grouped}>
          <Switch
            label="Minimap"
            description={grouped ? 'Display a condensed source overview on the right.' : undefined}
            checked={preferences.minimap}
            onChange={(checked) => setPreference('minimap', checked)}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={grouped ? 'Typography & Formatting' : undefined}>
        <SettingsRow inline={!grouped}>
          <label>
            <span>Indentation</span>
            <CompactSelect value={preferences.tabSize} onChange={(event) => setPreference('tabSize', Number(event.target.value))}>
              {tabSizes.map((size) => <option key={size} value={size}>{size} spaces</option>)}
            </CompactSelect>
          </label>
        </SettingsRow>
        <SettingsRow inline={!grouped}>
          <label>
            <span>Font size</span>
            <CompactSelect value={preferences.fontSize} onChange={(event) => setPreference('fontSize', Number(event.target.value))}>
              {fontSizes.map((size) => <option key={size} value={size}>{size} px</option>)}
            </CompactSelect>
          </label>
        </SettingsRow>
      </SettingsGroup>
      {!grouped && (
        <button type="button" className="inspector-issues-link" onClick={resetPreferences}>Reset editor preferences</button>
      )}
    </div>
  );
}
