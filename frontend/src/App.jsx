import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ComponentPreview } from './preview/ComponentPreview.jsx';
import { readTheme, saveTheme } from './theme/preferences.js';
import { Workspace } from './workspace/Workspace.jsx';
import { defaultLayout, readLayout, saveLayout } from './workspace/panelLayout.js';

export default function App() {
  const [theme, setTheme] = useState(readTheme);
  const [systemLight, setSystemLight] = useState(() => window.matchMedia?.('(prefers-color-scheme: light)').matches ?? false);
  const appearance = theme === 'system' ? (systemLight ? 'silver' : 'graphite') : theme;
  const [showPreview, setShowPreview] = useState(false);
  const [layout, setLayout] = useState(readLayout);
  const lastSavedLayout = useRef(layout);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = appearance;
    saveTheme(theme);
  }, [appearance, theme]);

  useEffect(() => {
    const preference = window.matchMedia?.('(prefers-color-scheme: light)');
    if (!preference) return undefined;
    const update = () => setSystemLight(preference.matches);
    update();
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (lastSavedLayout.current === layout) return;
    lastSavedLayout.current = layout;
    saveLayout(layout);
  }, [layout]);

  const togglePanel = useCallback((panel) => {
    setLayout((previous) => ({
      ...previous, [panel]: { ...previous[panel], visible: !previous[panel].visible },
    }));
  }, []);

  const resizePanel = useCallback((panel, size) => {
    setLayout((previous) => (
      previous[panel].size === size
        ? previous
        : { ...previous, [panel]: { ...previous[panel], size } }
    ));
  }, []);

  const showPanel = useCallback((panel) => {
    setLayout((previous) => previous[panel].visible ? previous : ({
      ...previous, [panel]: { ...previous[panel], visible: true },
    }));
  }, []);

  const toggleView = useCallback(() => setShowPreview((previous) => !previous), []);
  const resetLayout = useCallback(() => setLayout(defaultLayout()), []);

  const toolbar = useMemo(() => ({
    changeTheme: setTheme,
    togglePanel,
    toggleView,
    resetLayout,
  }), [togglePanel, toggleView, resetLayout]);

  return (
    <div className="app-frame min-h-svh bg-workspace">
      <Workspace
        hidden={showPreview} layout={layout} onResize={resizePanel} theme={theme}
        appearance={appearance} showPanel={showPanel}
        toolbar={toolbar}
      />
      {showPreview && (
        <main className="preview">
          <h1>ARCLIS Kit</h1>
          <p className="preview-description">Preview editor syntax, controls, and execution states in the current appearance.</p>
          <ComponentPreview />
        </main>
      )}
    </div>
  );
}
