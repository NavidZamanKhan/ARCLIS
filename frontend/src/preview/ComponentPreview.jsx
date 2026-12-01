import { useState } from 'react';
import { Check, CircleX, Copy, FileCode, Info, Play, RotateCcw, ScanLine, Square, TriangleAlert } from 'lucide-react';

import {
  Badge, Button, Kbd, SegmentedControl, Select, SettingsGroup, SettingsRow, Status, Switch,
} from '../components/controls.jsx';
import { SourceCode } from '../components/SourceCode.jsx';
import { samples, sourceText } from './samples.js';

const languageOptions = Object.entries(samples).map(([value, sample]) => ({ value, label: sample.label }));
const statuses = [
  { tone: 'success', icon: Check, label: 'Success' },
  { tone: 'warning', icon: TriangleAlert, label: 'Warning' },
  { tone: 'error', icon: CircleX, label: 'Error' },
  { tone: 'information', icon: Info, label: 'Information' },
];
const palette = [
  { label: 'Workspace', token: '--surface-workspace' },
  { label: 'Navigator', token: '--surface-navigator' },
  { label: 'Toolbar', token: '--surface-toolbar' },
  { label: 'Raised surface', token: '--surface-raised' },
  { label: 'Console', token: '--surface-console' },
  { label: 'Accent', token: '--accent' },
  { label: 'Selection', token: '--surface-selected' },
  { label: 'Analysis', token: '--signal-analysis' },
];

const shortcuts = [
  ['Run', 'Ctrl+Enter'],
  ['Stop', 'Ctrl+Shift+Enter'],
  ['Command palette', 'Ctrl+K'],
  ['Quick Open in Projects', 'Ctrl+P'],
  ['Search project', 'Ctrl+Shift+F'],
];

const previewModes = [
  { id: 'tokens', label: 'Tokens' },
  { id: 'ast', label: 'AST' },
  { id: 'ir', label: 'IR' },
];

export function ComponentPreview() {
  const [language, setLanguage] = useState('c');
  const [feedback, setFeedback] = useState('');
  const [demoMode, setDemoMode] = useState('tokens');
  const [demoLines, setDemoLines] = useState(true);
  const [demoWrap, setDemoWrap] = useState(false);
  const sample = samples[language];

  function selectLanguage(value) {
    setLanguage(value);
    setFeedback('');
  }

  async function copySource() {
    try {
      await navigator.clipboard.writeText(sourceText(sample.lines));
      setFeedback('Sample copied.');
    } catch {
      setFeedback('Clipboard unavailable. Select the source to copy it.');
    }
  }

  return (
    <>
      <div className="preview-surface">
        <section className="source-panel" aria-label="Source preview">
          <div className="panel-bar source-title">
            <span className="source-file"><FileCode size={16} aria-hidden="true" />{sample.filename}</span>
            <span className="source-mode">Read-only</span>
          </div>
          <SourceCode sample={sample} />
        </section>

        <section className="controls-panel" aria-labelledby="controls-heading">
          <div className="panel-bar">
            <h2 id="controls-heading">Controls</h2>
          </div>
          <div className="controls-content">
            <Select label="Sample language" options={languageOptions} value={language} onChange={selectLanguage} />
            <div className="preview-actions">
              <Button variant="primary" icon={Copy} onClick={copySource}>Copy source</Button>
              <Button
                icon={RotateCcw}
                disabled={language === 'c' && !feedback}
                onClick={() => selectLanguage('c')}
              >
                Reset
              </Button>
            </div>
            <p className="preview-feedback" role="status">{feedback}</p>
            <section className="status-preview" aria-labelledby="status-heading">
              <h3 id="status-heading">Status indicators</h3>
              <ul className="status-grid">
                {statuses.map(({ tone, icon, label }) => (
                  <li key={tone}><Status tone={tone} icon={icon}>{label}</Status></li>
                ))}
              </ul>
            </section>
          </div>
        </section>
      </div>

      <div className="kit-lab-grid" aria-label="ARCLIS Kit primitives">
        <section className="kit-card" aria-labelledby="kit-actions-heading">
          <h2 id="kit-actions-heading">Actions &amp; Capsules</h2>
          <div className="kit-demo-row">
            <Button variant="primary" icon={Play}>Run</Button>
            <Button variant="secondary" icon={ScanLine}>Analyze</Button>
            <Button variant="ghost" icon={Square}>Stop</Button>
            <Button variant="danger">Delete</Button>
          </div>
          <div className="kit-demo-row">
            <Badge tone="neutral">Ready</Badge>
            <Badge tone="accent">Analyzing</Badge>
            <Badge tone="success">Completed · 42 ms</Badge>
            <Badge tone="warning">Stale</Badge>
            <Badge tone="error">Build failed</Badge>
          </div>
        </section>

        <section className="kit-card" aria-labelledby="kit-settings-heading">
          <h2 id="kit-settings-heading">Segmented &amp; Settings</h2>
          <div className="kit-demo-row">
            <SegmentedControl label="Preview phase" options={previewModes} value={demoMode} onChange={setDemoMode} />
          </div>
          <SettingsGroup>
            <SettingsRow inline>
              <Switch label="Preview line numbers" checked={demoLines} onChange={setDemoLines} />
            </SettingsRow>
            <SettingsRow inline>
              <Switch label="Preview word wrap" checked={demoWrap} onChange={setDemoWrap} />
            </SettingsRow>
          </SettingsGroup>
        </section>
      </div>

      <section className="palette" aria-labelledby="palette-heading">
        <h2 id="palette-heading">Palette</h2>
        <ul className="palette-list">
          {palette.map(({ label, token }) => (
            <li key={token}>
              <span className="palette-swatch" style={{ '--swatch': 'var(' + token + ')' }} aria-hidden="true" />
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="palette" aria-labelledby="kit-keyboard-heading">
        <h2 id="kit-keyboard-heading">Keyboard shortcuts</h2>
        <ul className="palette-list">
          {shortcuts.map(([label, keys]) => <li key={label}>{label}<Kbd>{keys}</Kbd></li>)}
        </ul>
      </section>
    </>
  );
}
