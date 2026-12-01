import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ComponentPreview } from './preview/ComponentPreview.jsx';
import { readTheme, saveTheme } from './theme/preferences.js';
import { Workspace } from './workspace/Workspace.jsx';
import { defaultLayout, readLayout, saveLayout } from './workspace/panelLayout.js';

export default function App() {
  const [theme, setTheme] = useState(readTheme);
  const [showPreview, setShowPreview] = useState(false);
  const [layout, setLayout] = useState(readLayout);
  const lastSavedLayout = useRef(layout);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    saveTheme(theme);
  }, [theme]);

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
        showPanel={showPanel}
        toolbar={toolbar}
      />
      {showPreview && (
        <main className="preview">
          <h1>Cupertino Graphite</h1>
          <p className="preview-description">Preview source, controls, and status in both workspace themes.</p>
          <ComponentPreview />
        </main>
      )}
    </div>
  );
}
