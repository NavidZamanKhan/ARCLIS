import { memo, useEffect, useRef } from 'react';

import { clampSize } from './panelLayout.js';

const STEP = 16;

export const Splitter = memo(function Splitter({
  panel, label, size, min, max, direction, onResize, onDragStart, onDragMove, onDragEnd,
}) {
  const elementRef = useRef(null);
  const dragRef = useRef(null);
  const prevSizeProp = useRef(size);
  const committedSizeRef = useRef(size);
  if (!dragRef.current && size !== prevSizeProp.current) {
    prevSizeProp.current = size;
    committedSizeRef.current = size;
  }

  const vertical = panel !== 'debug';
  const liveRef = useRef(null);
  liveRef.current = { panel, size, min, max, direction, onResize, onDragStart, onDragMove, onDragEnd };

  const coordinate = (event) => (vertical ? event.clientX : event.clientY);

  function syncAria(value) {
    const el = elementRef.current;
    if (!el) return;
    el.setAttribute('aria-valuenow', String(value));
    el.setAttribute('aria-valuetext', value + ' pixels');
  }

  const handleWindowBlur = useRef(() => {
    finishDrag(true);
  });

  function finishDrag(commit = true) {
    const active = dragRef.current;
    if (!active) return;
    dragRef.current = null;

    window.removeEventListener('blur', handleWindowBlur.current);
    const el = elementRef.current;
    if (el) {
      delete el.dataset.dragging;
      if (el.hasPointerCapture?.(active.id)) {
        try {
          el.releasePointerCapture(active.id);
        } catch {
          // Pointer capture was already released.
        }
      }
    }
    if (document.documentElement.dataset.resizing) {
      delete document.documentElement.dataset.resizing;
    }

    const latest = liveRef.current;
    const finalSize = commit
      ? clampSize(active.pendingSize ?? active.currentSize, latest)
      : active.startSize;
    if (active.rafId) {
      cancelAnimationFrame(active.rafId);
    }

    syncAria(finalSize);
    const changed = commit && finalSize !== active.startSize;
    committedSizeRef.current = finalSize;

    if (latest.onDragEnd) {
      latest.onDragEnd(latest.panel, finalSize, changed);
    } else if (changed) {
      latest.onResize(finalSize);
    }
  }

  handleWindowBlur.current = () => finishDrag(true);

  useEffect(() => () => finishDrag(false), []);

  function onKeyDown(event) {
    if (dragRef.current) return;
    const latest = liveRef.current;
    const current = clampSize(committedSizeRef.current, latest);
    const increase = vertical ? 'ArrowRight' : 'ArrowDown';
    const decrease = vertical ? 'ArrowLeft' : 'ArrowUp';
    const values = {
      [increase]: current + latest.direction * STEP,
      [decrease]: current - latest.direction * STEP,
      Home: latest.min,
      End: latest.max,
    };
    if (!Object.hasOwn(values, event.key)) return;
    event.preventDefault();
    const next = clampSize(values[event.key], latest);
    if (next === current) return;
    committedSizeRef.current = next;
    latest.onResize(next);
  }

  return (
    <div
      ref={elementRef}
      className={'workspace-splitter splitter-' + panel}
      role="separator"
      aria-label={'Resize ' + label.toLowerCase()}
      aria-controls={'workspace-' + panel}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      aria-valuetext={size + ' pixels'}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0 || dragRef.current) return;
        const latest = liveRef.current;
        const startSize = clampSize(committedSizeRef.current, latest);
        dragRef.current = {
          id: event.pointerId,
          startCoord: coordinate(event),
          startSize,
          currentSize: startSize,
          pendingSize: null,
          rafId: 0,
        };
        event.currentTarget.dataset.dragging = 'true';
        document.documentElement.dataset.resizing = vertical ? 'col' : 'row';
        window.addEventListener('blur', handleWindowBlur.current);
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        latest.onDragStart?.(latest.panel, startSize);
      }}
      onPointerMove={(event) => {
        const active = dragRef.current;
        if (!active || active.id !== event.pointerId) return;
        const latest = liveRef.current;
        const next = clampSize(
          active.startSize + (coordinate(event) - active.startCoord) * latest.direction,
          latest,
        );
        if (next === active.currentSize) return;
        active.currentSize = next;
        active.pendingSize = next;
        syncAria(next);

        if (!active.rafId) {
          active.rafId = requestAnimationFrame(() => {
            const current = dragRef.current;
            if (!current) return;
            current.rafId = 0;
            if (current.pendingSize !== null) {
              const value = current.pendingSize;
              current.pendingSize = null;
              liveRef.current.onDragMove?.(liveRef.current.panel, value);
            }
          });
        }
      }}
      onPointerUp={(event) => {
        if (dragRef.current?.id === event.pointerId) finishDrag(true);
      }}
      onPointerCancel={(event) => {
        if (dragRef.current?.id === event.pointerId) finishDrag(true);
      }}
      onLostPointerCapture={(event) => {
        if (dragRef.current?.id === event.pointerId) finishDrag(true);
      }}
    />
  );
});
