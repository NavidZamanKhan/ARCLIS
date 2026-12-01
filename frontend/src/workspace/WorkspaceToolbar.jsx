import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, CircleAlert, Command, PanelBottom, PanelLeft, PanelRight, Play, ScanLine, Settings2, Square } from 'lucide-react';

import { Brand } from '../components/Brand.jsx';
import { Button } from '../components/controls.jsx';
import { ThemeSelector } from '../components/ThemeSelector.jsx';
import { panelOptions } from './panelLayout.js';
import { languages } from './projectFiles.js';

const panelIcons = { navigator: PanelLeft, inspector: PanelRight, debug: PanelBottom };
const statusIcons = { success: Check, failed: CircleAlert };

function ExecutionStatus({ execution, serviceStatus, target }) {
  const current = execution.active ? execution.run.target : target;
  const matching = execution.run.target?.entry_file === current?.entry_file
    && execution.run.target?.language === current?.language;
  let tone = 'idle';
  if (!serviceStatus && matching) {
    if (execution.failed) tone = 'failed';
    else if (execution.active) tone = 'active';
    else if (execution.run.state === 'COMPLETED') tone = 'success';
  }
  const Icon = statusIcons[tone];

  const label = serviceStatus ?? (matching || !execution.run.target ? execution.label : 'Ready');
  const duration = !serviceStatus && matching && execution.run.result?.execution_time_ms;
  return (
    <div className="activity-capsule">
      {current?.entry_file && <span className="toolbar-entry" title={current.entry_file}>{current.entry_file}</span>}
      <span className="execution-status" role="status" aria-label="Execution status" data-state={tone}>
        <span className="execution-status-content" key={label}>
          {Icon ? <Icon size={13} aria-hidden="true" /> : <span className="execution-status-dot" aria-hidden="true" />}
          {label}
        </span>
      </span>
      {typeof duration === 'number' && <span className="activity-duration">{duration} ms</span>}
    </div>
  );
}

function LayoutMenu({ showPreview, toggleView, resetLayout, openPreferences, retryServices }) {
  const [open, setOpen] = useState(false);
  const menu = useRef(null);
  const trigger = useRef(null);
  const dialog = useRef(null);
  const openingItem = useRef(0);

  function closeMenu() {
    trigger.current.focus();
    setOpen(false);
  }

  function openMenu(index = 0) {
    openingItem.current = index;
    setOpen(true);
  }

  useLayoutEffect(() => {
    if (open) menu.current.querySelectorAll('[role="menuitem"]').item(openingItem.current)?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    function outsidePointer(event) {
      if (!menu.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', outsidePointer);
    return () => document.removeEventListener('pointerdown', outsidePointer);
  }, [open]);

  return (
    <>
      <div
        className="layout-menu"
        ref={menu}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            closeMenu();
          }
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const items = [...menu.current.querySelectorAll('[role="menuitem"]')];
            const current = items.indexOf(document.activeElement);
            const last = items.length - 1;
            const next = {
              ArrowDown: current >= last ? 0 : current + 1,
              ArrowUp: current <= 0 ? last : current - 1,
              Home: 0,
              End: last,
            }[event.key];
            if (!open) openMenu(next);
            else items[next]?.focus();
          }
        }}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
            setOpen(false);
          }
        }}
      >
        <Button ref={trigger} icon={Settings2} aria-label="View" title="View and settings" aria-haspopup="menu" aria-expanded={open}
          aria-controls="layout-options" onClick={() => open ? closeMenu() : openMenu()}>
          View
        </Button>
        <div className="layout-options" id="layout-options" role="menu" aria-label="View" hidden={!open}>
          {!showPreview && openPreferences && (
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => { closeMenu(); openPreferences(); }}>Editor preferences</button>
          )}
          {!showPreview && retryServices && (
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => { closeMenu(); retryServices(); }}>Retry services</button>
          )}
          {!showPreview && (
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => { closeMenu(); dialog.current.showModal(); }}>
              Reset layout…
            </button>
          )}
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => { closeMenu(); toggleView(); }}>
            {showPreview ? 'Workspace' : 'Design system'}
          </button>
        </div>
      </div>

      <dialog className="layout-dialog" ref={dialog} aria-labelledby="reset-layout-title"
        aria-describedby="reset-layout-description" onClose={() => trigger.current.focus()}>
        <h2 id="reset-layout-title">Reset workspace layout?</h2>
        <p id="reset-layout-description">Restore each panel’s default size and visibility.</p>
        <div className="layout-dialog-actions">
          <Button onClick={() => dialog.current.close()}>Cancel</Button>
          <Button variant="primary" onClick={() => { resetLayout(); dialog.current.close(); }}>
            Reset layout
          </Button>
        </div>
      </dialog>
    </>
  );
}

export const WorkspaceToolbar = memo(function WorkspaceToolbar({
  theme, changeTheme, layout, togglePanel, showPreview, toggleView, resetLayout,
  target, execution, runTarget,
  canAnalyze, analyzeActiveFile, analysisStatus, serviceStatus, canRun, restricted, retryServices,
  quick, switchWorkspace, language, switchLanguage, showExample, openPreferences, supportsAnalysis, loading, openCommands,
}) {
  const ViewTitle = showPreview ? 'span' : 'h1';

  return (
    <header className="workspace-toolbar" aria-label="Workspace toolbar">
      <div className="workspace-identity">
        <Brand />
        <ViewTitle className="sr-only">{showPreview ? 'Design system' : quick ? 'Quick Run' : 'Projects'}</ViewTitle>
        {!showPreview && (
          <div className="workspace-switch" role="group" aria-label="Workspace mode">
            <button type="button" aria-pressed={quick} disabled={!quick && execution.active}
              onClick={quick ? undefined : switchWorkspace}>Quick Run</button>
            <button type="button" aria-pressed={!quick} disabled={quick && execution.active}
              onClick={quick ? switchWorkspace : undefined}>Projects</button>
          </div>
        )}
      </div>
      {(!showPreview || execution.active) && (
        <div className="execution-toolbar" role="group" aria-label="Source actions">
          <div className="source-buttons">
            {quick && <div className="language-picker">
              <select className="language-select" aria-label="Programming language" value={language ?? 'c'}
                disabled={loading || execution.active} onChange={(event) => switchLanguage(event.target.value)}>
                {Object.entries(languages).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
              <ChevronDown size={13} aria-hidden="true" />
            </div>}
            <Button variant="primary" icon={Play} aria-label="Run" title={restricted ? 'Execution is disabled in this demo'
              : !canRun ? 'Local execution is unavailable' : target ? `Run ${target.entry_file} (Ctrl+Enter)` : 'Add or choose a project entry file'}
              aria-keyshortcuts="Control+Enter Meta+Enter"
              disabled={!canRun || showPreview || !target || execution.active} onClick={runTarget}>Run</Button>
            <Button icon={Square} aria-label="Stop" title="Stop execution"
              aria-keyshortcuts="Control+Shift+Enter Meta+Shift+Enter"
              disabled={!execution.active || execution.run.state === 'CANCELLING'} onClick={execution.stop} />
            {!showPreview && (!quick || supportsAnalysis) && (
              <Button icon={ScanLine} aria-label="Analyze" title={restricted ? 'Analysis is disabled in this demo'
                : analysisStatus === 'running' ? 'Analyzing source'
                : canAnalyze ? 'Analyze the active file'
                : supportsAnalysis ? 'Local analysis is unavailable' : 'Analysis is available for C and Python files'}
                disabled={!canAnalyze} onClick={analyzeActiveFile}>Analyze</Button>
            )}
          </div>
          <ExecutionStatus execution={execution} serviceStatus={serviceStatus} target={target} />
        </div>
      )}
      <div className="workspace-toolbar-actions">
        {!showPreview && quick && <Button disabled={loading || execution.active} onClick={showExample}>Examples</Button>}
        {!showPreview && <Button icon={Command} aria-label="Command palette" title="Command palette (Ctrl+K)"
          aria-keyshortcuts="Control+K Meta+K" onClick={openCommands}><span className="command-key">K</span></Button>}
        <ThemeSelector value={theme} onChange={changeTheme} />
        {!showPreview && (
          <div className="toolbar-panels" role="group" aria-label="Panel visibility">
            {Object.entries(panelOptions).filter(([panel]) => !quick || panel !== 'navigator').map(([panel, { label }]) => (
              <Button
                key={panel}
                icon={panelIcons[panel]}
                aria-label={label + ' panel'}
                aria-controls={'workspace-' + panel}
                aria-pressed={layout[panel].visible}
                title={(layout[panel].visible ? 'Hide ' : 'Show ') + label.toLowerCase()}
                onClick={(event) => {
                  event.currentTarget.focus();
                  togglePanel(panel);
                }}
              />
            ))}
          </div>
        )}
        <LayoutMenu showPreview={showPreview} toggleView={toggleView} resetLayout={resetLayout}
          openPreferences={openPreferences} retryServices={retryServices} />
      </div>
    </header>
  );
});
