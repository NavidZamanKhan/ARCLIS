import { useEffect, useId, useRef, useState } from 'react';
import { Command, FileCode, Search } from 'lucide-react';

import { Button, Kbd } from '../components/controls.jsx';

export function QuickOpen({ files, commands = [], commandMode, close, openFile }) {
  const dialog = useRef(null);
  const input = useRef(null);
  const previousFocus = useRef(null);
  const results = useId();
  const title = useId();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const term = query.trim().toLowerCase();
  const matches = [
    ...commands.filter(({ title, keywords = '' }) => (title + ' ' + keywords).toLowerCase().includes(term)),
    ...files.filter(({ path }) => path.toLowerCase().includes(term)),
  ];
  const active = matches[selected];
  const activeId = active && `${results}-${active.id}`;

  useEffect(() => {
    previousFocus.current = document.activeElement;
    const modal = dialog.current;
    if (!modal.open) modal.showModal();
    input.current.focus();
    return () => { if (modal.open) modal.close(); };
  }, []);

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  function dismiss(item) {
    dialog.current.close();
    close();
    if (item?.action) item.action();
    else if (item) openFile(item.id);
    else if (previousFocus.current instanceof HTMLElement && previousFocus.current.isConnected && !previousFocus.current.disabled) {
      previousFocus.current.focus();
    }
  }

  function handleKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
      return;
    }
    if (!matches.length || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const offset = event.key === 'ArrowDown' ? 1 : -1;
    setSelected((selected + offset + matches.length) % matches.length);
  }

  return (
    <dialog ref={dialog} className="layout-dialog quick-open" aria-labelledby={title}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      <form onSubmit={(event) => { event.preventDefault(); if (active) dismiss(active); }}>
        <h2 id={title}>{commandMode ? 'Command palette' : 'Quick Open'}</h2>
        <div className="palette-search">
          <Search size={17} aria-hidden="true" />
          <input ref={input} type="search" role="combobox"
            aria-label={commandMode ? 'Find a command or file' : 'Find a file'}
            placeholder={commandMode ? 'Search commands or files' : 'Filename or path'}
            aria-expanded="true" aria-controls={results} aria-autocomplete="list" aria-activedescendant={activeId}
            value={query} onChange={(event) => { setQuery(event.target.value); setSelected(0); }} onKeyDown={handleKey} />
        </div>
        <ul id={results} role="listbox" aria-label={commandMode ? 'Matching commands and files' : 'Matching files'}>
          {matches.map((item, index) => {
            const Icon = item.action ? Command : FileCode;
            return (
              <li key={item.id} id={`${results}-${item.id}`} role="option" aria-selected={index === selected}
                onMouseDown={(event) => event.preventDefault()} onClick={() => dismiss(item)}>
                <Icon size={15} aria-hidden="true" />
                <span className="quick-open-label" title={item.path}>{item.title ?? item.path}</span>
                {item.shortcut && <Kbd>{item.shortcut}</Kbd>}
              </li>
            );
          })}
        </ul>
        {!matches.length && <p role="status">{commandMode ? 'No matching commands or files.'
          : files.length ? 'No matching files.' : 'No source files in this workspace.'}</p>}
        <div className="layout-dialog-actions quick-open-footer">
          <div className="quick-open-hints" aria-hidden="true">
            <span><Kbd>↑↓</Kbd> Navigate</span>
            <span><Kbd>↵</Kbd> Select</span>
            <span><Kbd>Esc</Kbd> Close</span>
          </div>
          <div className="quick-open-buttons">
            <Button onClick={() => dismiss()}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!active}>{active?.action ? 'Execute' : 'Open'}</Button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
