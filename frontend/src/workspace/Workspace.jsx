import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { AnalysisInspector } from '../analysis/AnalysisInspector.jsx';
import { analysisMarkers, sourceRanges } from '../analysis/sourceRanges.js';
import { useAnalysis } from '../analysis/useAnalysis.js';
import { backendUrl, restrictedDeployment } from '../backend.js';
import { Button } from '../components/controls.jsx';
import { DebugPanel } from '../execution/DebugPanel.jsx';
import { makeExecutionPayload } from '../execution/payload.js';
import { useExecution } from '../execution/useExecution.js';
import { ProjectDialog } from './ProjectDialog.jsx';
import { ProjectNavigator } from './ProjectNavigator.jsx';
import { QuickOpen } from './QuickOpen.jsx';
import { SourceEditor } from './SourceEditor.jsx';
import { Splitter } from './Splitter.jsx';
import { createQuickRun, quickRunStorage } from './quickRun.js';
import { EditorPreferences, WorkspaceInspector } from './WorkspaceInspector.jsx';
import { WorkspaceToolbar } from './WorkspaceToolbar.jsx';
import { editorDefaults, readEditorPreferences, saveEditorPreferences } from './editorPreferences.js';
import { clampSize, panelOptions } from './panelLayout.js';
import { currentIssues, issueMarkers, readBuildIssues } from './sourceLocations.js';
import { useWorkspaceProject } from './useWorkspaceProject.js';
import {
  addEntries, basename, closeTab, createProject, deleteEntry, executionTarget, fileMode,
  joinPath, openFile, parentPath, projectEntry, ProjectFileError, readUploads, renameEntry, templateContent,
} from './projectFiles.js';

const emptyMarkers = {};

const UploadInput = memo(function UploadInput({ inputRef, onChange }) {
  return (
    <input
      ref={inputRef} type="file" multiple hidden aria-label="Upload source files"
      accept=".c,.cc,.cpp,.cxx,.h,.hh,.hpp,.hxx,.java,.py" onChange={onChange}
    />
  );
});

export function Workspace({ hidden, layout, onResize, showPanel, theme, appearance, toolbar, markersByFile = emptyMarkers }) {
  const viewport = useRef(null);
  const centerPane = useRef(null);
  const activeDrag = useRef(null);
  const editor = useRef(null);
  const uploadInput = useRef(null);
  const uploadFolder = useRef(null);
  const uploadGeneration = useRef(0);
  const lab = useRef(null);
  const labTrigger = useRef(null);
  const [quick, setQuick] = useState(true);
  const [quickDebug, setQuickDebug] = useState(true);
  const [quickInspector, setQuickInspector] = useState(false);
  const [labOpen, setLabOpen] = useState(false);
  const [labExpanded, setLabExpanded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exampleOpen, setExampleOpen] = useState(false);
  const workspaceKey = quick ? 'quick' : 'projects';
  const readProjectsLive = useCallback((id) => editor.current?.readSource(id, 'projects'), []);
  const readQuickLive = useCallback((id) => editor.current?.readSource(id, 'quick'), []);
  const projects = useWorkspaceProject(undefined, undefined, readProjectsLive);
  const quickRun = useWorkspaceProject(quickRunStorage, createQuickRun, readQuickLive);
  const {
    project, currentProject, modified, markFile, readContent, updateProject, saveNow, storageIssue, subscribeEdits,
  } = quick ? quickRun : projects;
  const loading = quickRun.loading || projects.loading;
  const [modeRequest, setModeRequest] = useState(null);
  const [location, setLocation] = useState(null);
  const [inspectorMode, setInspectorMode] = useState('file');
  const [buildSources, setBuildSources] = useState(new Map());
  const [reveal, setReveal] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [editorFocusRequest, setEditorFocusRequest] = useState(0);
  const [feedback, setFeedback] = useState(null);
  const [freshnessTick, setFreshnessTick] = useState(0);
  const lineCount = useRef(0);
  const [services, setServices] = useState(null);
  const [serviceAttempt, setServiceAttempt] = useState(0);
  const [preferences, setPreferences] = useState(readEditorPreferences);
  const [extent, setExtent] = useState({ width: 1200, height: 800 });
  const files = useMemo(() => project.entries.filter(({ kind }) => kind === 'file')
    .map((file) => ({ ...file, content: readContent(file) })), [project.entries, readContent]);
  const activeFile = files.find((file) => file.id === project.activeId);
  const entry = quick ? activeFile : projectEntry(project);
  const target = executionTarget(entry);
  const execution = useExecution();
  const analysis = useAnalysis();
  const snapshot = analysis.state?.snapshot;
  const analyzedFile = snapshot && files.find(({ id }) => id === snapshot.id);
  const staleAnalysis = useMemo(
    () => Boolean(snapshot && (!analyzedFile || analyzedFile.path !== snapshot.path || readContent(analyzedFile) !== snapshot.content)),
    [snapshot, analyzedFile, readContent, freshnessTick],
  );
  const locateAnalysisRange = useMemo(() => snapshot && sourceRanges(snapshot.content), [snapshot]);
  const report = analysis.state?.report;
  const analysisLanguage = activeFile && fileMode(activeFile.path);
  const supportsAnalysis = ['c', 'python'].includes(analysisLanguage);
  const canRun = !restrictedDeployment && services?.execution === true;
  const canAnalyze = !restrictedDeployment && services?.analysis === true && !loading && supportsAnalysis
    && analysis.state?.status !== 'running';
  const rawIssues = useMemo(() => readBuildIssues(execution.run.log, buildSources), [execution.run.log, buildSources]);
  const issues = useMemo(
    () => currentIssues(rawIssues, buildSources, files, readContent),
    [rawIssues, buildSources, files, readContent, freshnessTick],
  );
  const markers = useMemo(() => {
    const build = issueMarkers(issues);
    const hasBuild = Object.keys(build).length > 0;
    const hasAnalysis = Boolean(report && !staleAnalysis);
    if (!hasBuild && !hasAnalysis && markersByFile === emptyMarkers) return emptyMarkers;
    const merged = { ...markersByFile };
    for (const [path, annotations] of Object.entries(build)) {
      merged[path] = [...(markersByFile[path] ?? []), ...annotations];
    }
    if (hasAnalysis) {
      const path = snapshot.path;
      merged[path] = [...(merged[path] ?? []), ...analysisMarkers(report, locateAnalysisRange)];
    }
    return merged;
  }, [issues, markersByFile, report, staleAnalysis, snapshot, locateAnalysisRange]);

  const freshnessContext = useRef(null);
  freshnessContext.current = {
    markFile, readContent, snapshot, staleAnalysis, rawIssues, buildSources, files, issues,
  };

  const handleLineCount = useCallback((count) => {
    lineCount.current = count;
  }, []);

  const handleFileEdited = useCallback((id, dirty, content) => {
    const ctx = freshnessContext.current;
    ctx.markFile(id, dirty, content);

    let freshnessChanged = false;
    if (ctx.snapshot && ctx.snapshot.id === id) {
      const file = ctx.files.find((item) => item.id === id);
      const nextStale = !file || file.path !== ctx.snapshot.path || ctx.readContent(file) !== ctx.snapshot.content;
      if (nextStale !== ctx.staleAnalysis) freshnessChanged = true;
    }
    if (!freshnessChanged && ctx.rawIssues.length > 0) {
      const file = ctx.files.find((item) => item.id === id);
      for (const issue of ctx.issues) {
        if (issue.id !== id) continue;
        const fresh = Boolean(file && file.path === issue.path
          && ctx.readContent(file) === ctx.buildSources.get(issue.path)?.content);
        if (!fresh !== issue.stale) {
          freshnessChanged = true;
          break;
        }
      }
    }
    if (freshnessChanged) setFreshnessTick((tick) => tick + 1);
  }, []);

  const handleBeforeEditorDispose = useCallback((sourceEditor) => {
    projects.cacheBuffers(sourceEditor.snapshotWorkspace?.('projects'));
    quickRun.cacheBuffers(sourceEditor.snapshotWorkspace?.('quick'));
  }, [projects.cacheBuffers, quickRun.cacheBuffers]);

  const selectFile = useCallback((id) => {
    updateProject((state) => quick ? (state.activeId === id ? state : { ...state, activeId: id }) : openFile(state, id));
  }, [quick, updateProject]);

  function switchWorkspace() {
    if (execution.active) return;
    saveNow();
    uploadGeneration.current++;
    setLocation(null);
    setModeRequest(null);
    setDialog(null);
    setQuickOpen(false);
    setReveal(null);
    setFeedback(null);
    setBuildSources(new Map());
    setInspectorMode('file');
    setQuickInspector(false);
    setLabOpen(false);
    setLabExpanded(false);
    execution.reset();
    analysis.reset();
    setQuick(!quick);
  }

  function switchLanguage(language) {
    if (execution.active) return;
    const file = files.find(({ path }) => fileMode(path) === language);
    if (!file || file.id === project.activeId) return;
    analysis.reset();
    setLocation(null);
    setLabOpen(false);
    selectFile(file.id);
  }

  function openLab() {
    if (!labOpen) labTrigger.current = document.activeElement;
    setLabOpen(true);
  }

  function closeLab() {
    setLabOpen(false);
    setLabExpanded(false);
    if (labTrigger.current instanceof HTMLElement && labTrigger.current.isConnected && !labTrigger.current.disabled) {
      labTrigger.current.focus();
    } else {
      setEditorFocusRequest((request) => request + 1);
    }
  }

  function currentSource(file) {
    return editor.current?.readSource(file.id, workspaceKey) ?? readContent(file);
  }

  function insertExample() {
    editor.current?.replaceSource(templateContent(activeFile.path, analysisLanguage));
    setExampleOpen(false);
  }

  function revealFolder(path) {
    showPanel('navigator');
    setReveal({ path });
  }

  function showNavigatorMode(mode) {
    showPanel('navigator');
    setModeRequest({ mode });
  }

  function goToLocation(request) {
    selectFile(request.id);
    setLocation({ ...request });
  }

  function goToAnalysisRange(range) {
    if (!snapshot || staleAnalysis) return;
    const position = locateAnalysisRange(range);
    if (position) {
      if (window.matchMedia?.('(max-width: 67rem)').matches) setLabOpen(false);
      goToLocation({ id: snapshot.id, ...position });
    }
  }

  function analyzeActiveFile() {
    if (!canAnalyze) return;
    openLab();
    void analysis.start(activeFile, currentSource(activeFile), analysisLanguage);
  }

  function runTarget(testCase = null) {
    if (!canRun || loading || !target || execution.active) return;
    if (quick) setQuickDebug(true);
    else showPanel('debug');
    const state = currentProject.current;
    const entry = quick ? state.entries.find(({ id }) => id === state.activeId) : projectEntry(state);
    const entries = quick ? [entry] : state.entries;
    let payload;
    try {
      payload = makeExecutionPayload(entries, entry.id, currentSource);
    } catch (error) {
      setBuildSources(new Map());
      execution.reject(target, error.message);
      return;
    }
    const ids = new Map(entries.filter(({ kind }) => kind === 'file').map(({ path, id }) => [path, id]));
    setBuildSources(new Map(payload.files.map((file) => [file.path, { ...file, id: ids.get(file.path) }])));
    if (testCase) payload.stdin = testCase.stdin;
    void execution.start(payload, testCase);
  }

  const handleShortcut = useEffectEvent((event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || event.repeat
      || document.querySelector('dialog[open]')) return;
    const key = event.key.toLowerCase();
    if (!quick && key === 'f' && event.shiftKey) {
      event.preventDefault();
      showNavigatorMode('search');
    } else if (key === 's' && !event.shiftKey) {
      event.preventDefault();
      saveNow();
    } else if (!quick && key === 'p' && !event.shiftKey) {
      event.preventDefault();
      setQuickOpen('files');
    } else if (key === 'k' && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      setQuickOpen('commands');
    } else if (key === 'enter') {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) execution.stop();
      else runTarget();
    }
  });

  async function choose(type, item) {
    setFeedback(null);
    if (type === 'upload') {
      uploadFolder.current = item?.id ?? null;
      uploadInput.current.click();
    } else if (type === 'download') {
      const content = currentSource(item);
      const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
      const download = document.createElement('a');
      download.href = url;
      download.download = basename(item.path);
      document.body.append(download);
      download.click();
      download.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } else if (type === 'set-target') {
      selectFile(item.id);
      setFeedback({ message: 'Ready to run ' + item.path + '.' });
    } else if (type === 'copy-path') {
      try {
        await navigator.clipboard.writeText(item.path);
        setFeedback({ message: 'Relative path copied.' });
      } catch {
        setFeedback({ message: 'Clipboard unavailable.', error: true });
      }
    } else {
      setDialog({ type, item });
    }
  }

  async function handleUpload(event) {
    const input = event.currentTarget;
    const selected = [...input.files];
    const folderId = uploadFolder.current;
    const generation = uploadGeneration.current;
    input.value = '';
    if (!selected.length) return;
    try {
      const uploads = await readUploads(selected, '');
      if (generation !== uploadGeneration.current) return;
      updateProject((state) => {
        const folder = state.entries.find((entry) => entry.id === folderId);
        if (folderId !== null && !folder) throw new ProjectFileError('The destination folder no longer exists.');
        return addEntries(state, uploads.map((file) => ({ ...file, path: joinPath(folder?.path ?? '', file.path) })));
      });
      if (folderId !== null) setReveal({ path: currentProject.current.entries.find((entry) => entry.id === folderId).path });
      setFeedback({ message: selected.length === 1 ? 'File uploaded.' : selected.length + ' files uploaded.' });
    } catch (error) {
      if (!(error instanceof ProjectFileError)) throw error;
      if (generation !== uploadGeneration.current) return;
      setFeedback({ message: error.message, error: true });
    }
  }

  function applyFileAction({ type, item }, name, template, { ownFolder, resetMode }) {
    if (type === 'rename') {
      updateProject((state) => renameEntry(state, item.id, name));
    } else if (type === 'delete') {
      updateProject((state) => deleteEntry(state, item.id));
      setReveal({ path: parentPath(item.path) });
    } else if (type === 'reset') {
      uploadGeneration.current++;
      execution.reset();
      analysis.reset();
      setLabOpen(false);
      setBuildSources(new Map());
      setLocation(null);
      setInspectorMode('file');
      updateProject((state) => createProject(state.nextId, { empty: resetMode === 'empty' }));
      setReveal({ path: '' });
      setFeedback({ message: resetMode === 'empty' ? 'Empty workspace ready.' : 'Sample files restored.' });
    } else {
      const parent = item?.path ?? '';
      const folder = ownFolder ? joinPath(parent, name.slice(0, name.lastIndexOf('.'))) : parent;
      const path = joinPath(folder, name);
      const additions = ownFolder ? [{ kind: 'folder', path: folder }] : [];
      const sumTemplate = template.endsWith('-sum');
      additions.push(type === 'new-file'
        ? { kind: 'file', path, content: templateContent(path, template), ...(sumTemplate && { sumTemplate }) }
        : { kind: 'folder', path });
      updateProject((state) => addEntries(state, additions));
      if (folder) setReveal({ path: folder });
    }
  }

  useEffect(() => { saveEditorPreferences(preferences); }, [preferences]);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    fetch(backendUrl('/api/v1/capabilities/'), { signal, cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error('Capabilities unavailable');
        return response.json();
      })
      .then(({ execution, analysis }) => {
        if (typeof execution?.available !== 'boolean' || typeof analysis?.available !== 'boolean'
          || (restrictedDeployment && (execution.available || analysis.available))) {
          throw new Error('Unexpected deployment capabilities');
        }
        if (!controller.signal.aborted) setServices({ execution: execution.available, analysis: analysis.available });
      })
      .catch(() => { if (!controller.signal.aborted) setServices({ offline: true }); });
    return () => controller.abort();
  }, [serviceAttempt]);
  useLayoutEffect(() => {
    if (hidden || loading) return undefined;
    const listener = (event) => handleShortcut(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, [hidden, loading]);

  useEffect(() => {
    if (hidden || loading || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (width > 0 && height > 0) setExtent({ width, height });
    });
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [hidden, loading]);

  const visibleLayout = useMemo(() => (quick ? {
    ...layout,
    navigator: { ...layout.navigator, visible: false },
    inspector: { ...layout.inspector, visible: quickInspector },
    debug: { ...layout.debug, visible: quickDebug },
  } : layout), [quick, layout, quickInspector, quickDebug]);

  const setPreference = useCallback((key, value) => {
    setPreferences((previous) => ({ ...previous, [key]: value }));
  }, []);
  const resetPreferences = useCallback(() => setPreferences(editorDefaults), []);
  const handleCloseTab = useCallback((id) => updateProject((state) => closeTab(state, id)), [updateProject]);
  const openQuickOpen = useCallback(() => setQuickOpen('files'), []);
  const openCommands = useCallback(() => setQuickOpen('commands'), []);

  useEffect(() => {
    if (labOpen) lab.current?.focus();
  }, [labOpen]);
  const createNewFile = useCallback(() => {
    setFeedback(null);
    setDialog({ type: 'new-file', item: undefined });
  }, []);
  const handleUploadStable = useEffectEvent((event) => handleUpload(event));
  const onUploadChange = useCallback((event) => handleUploadStable(event), []);
  const openIssues = useCallback(() => {
    showPanel('navigator');
    setModeRequest({ mode: 'issues' });
  }, [showPanel]);
  const inspectorFiles = useMemo(() => (quick ? [] : files), [quick, files]);
  const applyPanelTrack = useCallback((panel, size) => {
    if (panel === 'debug') {
      centerPane.current?.style.setProperty('--debug-size', size + 'px');
    } else {
      viewport.current?.style.setProperty('--' + panel + '-size', size + 'px');
    }
  }, []);

  const handleDragStart = useCallback((panel, size) => {
    activeDrag.current = { panel, size };
  }, []);

  const handleDragMove = useCallback((panel, size) => {
    if (activeDrag.current?.panel === panel) activeDrag.current.size = size;
    applyPanelTrack(panel, size);
  }, [applyPanelTrack]);

  const handleDragEnd = useCallback((panel, finalSize, changed) => {
    applyPanelTrack(panel, finalSize);
    if (activeDrag.current?.panel === panel) activeDrag.current = null;
    if (changed) onResize(panel, finalSize);
  }, [applyPanelTrack, onResize]);

  const handleResizeNavigator = useCallback((size) => onResize('navigator', size), [onResize]);
  const handleResizeInspector = useCallback((size) => onResize('inspector', size), [onResize]);
  const handleResizeDebug = useCallback((size) => onResize('debug', size), [onResize]);
  const resizeHandlers = useMemo(() => ({
    navigator: handleResizeNavigator,
    inspector: handleResizeInspector,
    debug: handleResizeDebug,
  }), [handleResizeNavigator, handleResizeInspector, handleResizeDebug]);

  const dimensions = Object.fromEntries(Object.entries(panelOptions).map(([panel, options]) => {
    const available = panel === 'debug' ? extent.height * 0.55 : extent.width * 0.31;
    const bounds = { ...options, max: Math.max(options.min, Math.min(options.max, Math.floor(available))) };
    const isDraggingPanel = activeDrag.current?.panel === panel;
    const rawSize = isDraggingPanel ? activeDrag.current.size : layout[panel].size;
    const clamped = clampSize(rawSize, bounds);
    if (isDraggingPanel) activeDrag.current.size = clamped;
    return [panel, { ...bounds, size: clamped }];
  }));
  const layoutTracks = {
    '--navigator-size': visibleLayout.navigator.visible ? dimensions.navigator.size + 'px' : '0px',
    '--navigator-handle': visibleLayout.navigator.visible ? '0.5rem' : '0px',
    '--inspector-size': visibleLayout.inspector.visible ? dimensions.inspector.size + 'px' : '0px',
    '--inspector-handle': visibleLayout.inspector.visible ? '0.5rem' : '0px',
  };
  const centerTracks = {
    '--debug-size': visibleLayout.debug.visible ? dimensions.debug.size + 'px' : '0px',
    '--debug-handle': visibleLayout.debug.visible ? '0.5rem' : '0px',
  };

  function splitter(panel) {
    return visibleLayout[panel].visible && (
      <Splitter
        panel={panel}
        {...dimensions[panel]}
        onResize={resizeHandlers[panel]}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragEnd={handleDragEnd}
      />
    );
  }

  return (
    <>
      <WorkspaceToolbar
        {...toolbar} theme={theme} layout={visibleLayout} showPreview={hidden} quick={quick}
        togglePanel={(panel) => {
          if (!quick) toolbar.togglePanel(panel);
          else if (panel === 'debug') setQuickDebug(!quickDebug);
          else if (panel === 'inspector') setQuickInspector(!quickInspector);
        }}
        resetLayout={() => {
          if (quick) {
            setQuickDebug(true);
            setQuickInspector(false);
          }
          setLabOpen(false);
          setLabExpanded(false);
          toolbar.resetLayout();
        }}
        switchWorkspace={switchWorkspace} language={analysisLanguage} switchLanguage={switchLanguage}
        showExample={(event) => currentSource(activeFile).length ? setExampleOpen(event.currentTarget) : insertExample()}
        openPreferences={() => setSettingsOpen(true)} openCommands={openCommands}
        supportsAnalysis={supportsAnalysis} loading={loading}
        target={loading ? null : target} execution={execution} runTarget={() => runTarget()}
        canAnalyze={Boolean(canAnalyze)} analyzeActiveFile={analyzeActiveFile} analysisStatus={analysis.state?.status}
        canRun={canRun} restricted={restrictedDeployment}
        serviceStatus={!services ? 'Checking services…' : services.offline ? 'Service unavailable'
          : restrictedDeployment ? 'Restricted demo' : !services.execution ? 'Execution disabled' : null}
        retryServices={services && !restrictedDeployment && (!services.execution || !services.analysis)
          ? () => { setServices(null); setServiceAttempt(serviceAttempt + 1); } : null}
      />
      {services?.offline && !hidden && !restrictedDeployment &&
        <p className="workspace-save-alert" role="alert">Start the local ARCLIS backend, then use View → Retry services.</p>}
      {services && !services.offline && !services.execution && !hidden && !restrictedDeployment &&
        <p className="workspace-save-alert" role="alert">Enable local execution on the loopback backend, then use View → Retry services.</p>}
      {storageIssue && !hidden && <p className="workspace-save-alert" role="alert">{storageIssue}</p>}
      {loading ? (
        <main className="workspace-loading" aria-label="Workspace" aria-busy="true" hidden={hidden}>
          <p role="status">Opening workspace…</p>
        </main>
      ) : (
        <main className="workspace-layout" data-mode={workspaceKey} aria-label="Workspace" ref={viewport} hidden={hidden} style={layoutTracks}>
          {!quick && <ProjectNavigator
            project={project} activeFile={activeFile} openFile={selectFile} visible={layout.navigator.visible}
            choose={choose} reveal={reveal} feedback={feedback}
            files={files} readContent={readContent} subscribeEdits={subscribeEdits} issues={issues}
            goToLocation={goToLocation} modeRequest={modeRequest}
          />}
          {splitter('navigator')}
          <div className="workspace-center" ref={centerPane} style={centerTracks}>
            <div className="workspace-editing" data-lab-open={labOpen} data-lab-expanded={labOpen && labExpanded}>
            <SourceEditor
              ref={editor} files={files} activeFile={activeFile} tabs={project.tabs} modified={modified} quick={quick}
              openFile={selectFile} closeTab={handleCloseTab}
              revealFolder={revealFolder} theme={appearance} hidden={hidden} preferences={preferences}
              markersByFile={markers} onLineCount={handleLineCount} onFileEdited={handleFileEdited}
              onBeforeDispose={handleBeforeEditorDispose} location={location}
              showQuickOpen={openQuickOpen} createFile={createNewFile}
              focusRequest={editorFocusRequest}
            />
            {labOpen && (
              <div className="workspace-lab" role="region" aria-label="Compiler Lab" tabIndex={-1} ref={lab}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !event.defaultPrevented) {
                    event.preventDefault();
                    closeLab();
                  }
                }}>
                <AnalysisInspector state={analysis.state} stale={staleAnalysis}
                  navigate={goToAnalysisRange} onClose={closeLab}
                  expanded={labExpanded} onToggleExpand={() => setLabExpanded((value) => !value)}
                  onAnalyze={canAnalyze ? analyzeActiveFile : null} />
              </div>
            )}
            </div>
            {splitter('debug')}
            <DebugPanel visible={visibleLayout.debug.visible} execution={execution} theme={appearance} workspaceHidden={hidden}
              target={target} runCase={quick || !canRun || !entry?.sumTemplate ? null : runTarget}
              issues={quick ? issues : []} goToLocation={goToLocation} />
          </div>
          {splitter('inspector')}
          <WorkspaceInspector
            file={activeFile} readContent={readContent} subscribeEdits={subscribeEdits}
            files={inspectorFiles} targetId={entry?.id}
            selectTarget={selectFile}
            preferences={preferences} visible={visibleLayout.inspector.visible}
            setPreference={setPreference}
            resetPreferences={resetPreferences}
            target={target} execution={execution} issueCount={quick ? 0 : issues.length}
            showIssues={openIssues}
            mode={inspectorMode} setMode={setInspectorMode} openLab={openLab}
          />
          <UploadInput inputRef={uploadInput} onChange={onUploadChange} />
          {dialog && (
            <ProjectDialog
              action={dialog} submit={applyFileAction} close={() => setDialog(null)}
              occupied={new Set(project.entries.filter(({ path }) => parentPath(path) === (dialog.item?.path ?? ''))
                .map(({ path }) => basename(path)))}
            />
          )}
          {quickOpen && (
            <QuickOpen files={quick ? [] : files} commandMode={quickOpen === 'commands'}
              commands={quickOpen === 'commands' ? [
                { id: 'run', title: 'Run code', shortcut: 'Ctrl+Enter', action: () => runTarget(), enabled: canRun && target && !execution.active },
                { id: 'stop', title: 'Stop execution', shortcut: 'Ctrl+Shift+Enter', action: execution.stop, enabled: execution.active },
                { id: 'analyze', title: 'Analyze current file', keywords: 'Compiler Lab tokens AST', action: analyzeActiveFile, enabled: canAnalyze },
                { id: 'lab', title: 'Open Compiler Lab', action: openLab, enabled: true },
                { id: 'prefs', title: 'Editor preferences', keywords: 'settings font indentation', action: () => setSettingsOpen(true), enabled: true },
                { id: 'console', title: visibleLayout.debug.visible ? 'Hide console' : 'Show console', action: () => quick
                  ? setQuickDebug(!quickDebug) : toolbar.togglePanel('debug'), enabled: true },
                { id: 'inspector', title: visibleLayout.inspector.visible ? 'Hide Inspector' : 'Show Inspector', action: () => quick
                  ? setQuickInspector(!quickInspector) : toolbar.togglePanel('inspector'), enabled: true },
                { id: 'navigator', title: visibleLayout.navigator.visible ? 'Hide Navigator' : 'Show Navigator', action: () => toolbar.togglePanel('navigator'), enabled: !quick },
                { id: 'mode', title: quick ? 'Switch to Projects' : 'Switch to Quick Run', action: switchWorkspace, enabled: !execution.active },
                { id: 'theme-graphite', title: 'Theme: Graphite Dark', keywords: 'appearance dark', action: () => toolbar.changeTheme('graphite'), enabled: true },
                { id: 'theme-silver', title: 'Theme: Silver Light', keywords: 'appearance light', action: () => toolbar.changeTheme('silver'), enabled: true },
                { id: 'theme-system', title: 'Theme: System', keywords: 'appearance auto', action: () => toolbar.changeTheme('system'), enabled: true },
                { id: 'kit', title: 'Open ARCLIS Kit', keywords: 'design system preview', action: toolbar.toggleView, enabled: true },
                { id: 'new', title: 'New source file', action: createNewFile, enabled: !quick },
                { id: 'find', title: 'Find in project', shortcut: 'Ctrl+Shift+F', action: () => showNavigatorMode('search'), enabled: !quick },
              ].filter(({ enabled }) => enabled) : []} close={() => setQuickOpen(false)} openFile={(id) => {
              selectFile(id);
              setEditorFocusRequest((request) => request + 1);
            }} />
          )}
          {settingsOpen && <SettingsDialog close={() => setSettingsOpen(false)} preferences={preferences}
            setPreference={setPreference} resetPreferences={resetPreferences} />}
          {exampleOpen && <ExampleDialog trigger={exampleOpen} close={() => setExampleOpen(false)} insert={insertExample} />}
        </main>
      )}
    </>
  );
}

function ExampleDialog({ close, insert, trigger }) {
  const dialog = useRef(null);
  useEffect(() => { if (!dialog.current.open) dialog.current.showModal(); }, []);
  function dismiss(action = close) {
    dialog.current.close();
    trigger.focus();
    action();
  }
  return (
    <dialog ref={dialog} className="layout-dialog" aria-labelledby="replace-draft-heading"
      onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      <h2 id="replace-draft-heading">Replace this draft with an example?</h2>
      <p>You can undo the replacement in the editor.</p>
      <div className="layout-dialog-actions">
        <Button onClick={() => dismiss()} autoFocus>Cancel</Button>
        <Button variant="primary" onClick={() => dismiss(insert)}>Replace draft</Button>
      </div>
    </dialog>
  );
}

function SettingsDialog({ close, ...editorPreferences }) {
  const dialog = useRef(null);
  const previousFocus = useRef(null);
  useEffect(() => {
    previousFocus.current = document.activeElement;
    if (!dialog.current.open) dialog.current.showModal();
  }, []);
  function dismiss() {
    dialog.current.close();
    close();
    if (previousFocus.current instanceof HTMLElement && previousFocus.current.isConnected && !previousFocus.current.disabled) {
      previousFocus.current.focus();
    }
  }
  return (
    <dialog ref={dialog} className="layout-dialog settings-dialog" aria-labelledby="editor-settings-title"
      onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      <header className="settings-dialog-header">
        <h2 id="editor-settings-title">Editor preferences</h2>
        <p className="settings-dialog-subtitle">Saved locally in your browser for both Quick Run and Projects.</p>
      </header>
      <EditorPreferences grouped {...editorPreferences} />
      <div className="layout-dialog-actions settings-dialog-actions">
        <Button variant="ghost" onClick={editorPreferences.resetPreferences}>Reset editor preferences</Button>
        <Button variant="primary" onClick={dismiss}>Done</Button>
      </div>
    </dialog>
  );
}
