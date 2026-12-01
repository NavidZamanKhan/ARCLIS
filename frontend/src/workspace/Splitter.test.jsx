import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import App from '../App.jsx';
import { Splitter } from './Splitter.jsx';

vi.mock('./monaco.js', () => ({
  createSourceEditor: vi.fn(() => ({
    syncFiles: vi.fn(),
    setTheme: vi.fn(),
    setPreferences: vi.fn(),
    focus: vi.fn(),
    goToLocation: vi.fn(),
    readSource: vi.fn(),
    snapshotWorkspace: vi.fn(),
    runAction: vi.fn(),
    layout: vi.fn(),
    dispose: vi.fn(),
  })),
}));

function pointerEvent(target, type, { x = 0, y = 0, pointerId = 1, button = 0 } = {}) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  fireEvent(target, event);
}

let rafQueue = [];
let rafSeq = 0;

function flushRaf() {
  const batch = rafQueue.splice(0);
  for (const [, cb] of batch) cb(performance.now());
}

beforeEach(() => {
  rafQueue = [];
  rafSeq = 0;
  vi.stubGlobal('requestAnimationFrame', vi.fn((cb) => {
    const id = ++rafSeq;
    rafQueue.push([id, cb]);
    return id;
  }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id) => {
    rafQueue = rafQueue.filter(([entryId]) => entryId !== id);
  }));
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ execution: { available: true }, analysis: { available: true } }),
  })));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.resizing;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Splitter rAF drag, React isolation, and idempotent persistence', () => {
  it('coalesces mid-drag moves with zero App/Workspace React commits and persists exactly once on pointerup even when lostpointercapture follows', async () => {
    const user = userEvent.setup();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const commits = [];

    render(
      <Profiler id="app-splitter" onRender={(_, phase) => commits.push(phase)}>
        <App />
      </Profiler>,
    );
    await user.click(screen.getByRole('button', { name: 'Projects', exact: true }));
    const navSplitter = screen.getByRole('separator', { name: 'Resize navigator' });

    setItemSpy.mockClear();
    commits.length = 0;

    pointerEvent(navSplitter, 'pointerdown', { x: 224 });
    expect(document.documentElement.dataset.resizing).toBe('col');
    expect(navSplitter.dataset.dragging).toBe('true');

    // 25 pointer moves across multiple frames
    for (let step = 1; step <= 25; step++) {
      pointerEvent(navSplitter, 'pointermove', { x: 224 + step * 3 });
      if (step % 5 === 0) act(() => flushRaf());
    }

    // Zero React commits and zero localStorage writes during active drag!
    expect(commits).toHaveLength(0);
    expect(setItemSpy.mock.calls.filter(([k]) => k === 'arclis.layout')).toHaveLength(0);
    expect(navSplitter.getAttribute('aria-valuenow')).toBe('299');

    // Release + overlapping lostpointercapture must commit and persist EXACTLY ONCE
    pointerEvent(navSplitter, 'pointerup', { x: 299 });
    pointerEvent(navSplitter, 'lostpointercapture', { x: 299 });

    expect(document.documentElement.dataset.resizing).toBeUndefined();
    expect(navSplitter.dataset.dragging).toBeUndefined();
    expect(commits).toHaveLength(1);
    const layoutWrites = setItemSpy.mock.calls.filter(([k]) => k === 'arclis.layout');
    expect(layoutWrites).toHaveLength(1);
    expect(JSON.parse(layoutWrites[0][1]).navigator.size).toBe(299);
  });

  it('performs zero React commits and zero localStorage writes when drag ends at the starting dimension', async () => {
    const user = userEvent.setup();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const commits = [];

    render(
      <Profiler id="app-noop" onRender={(_, phase) => commits.push(phase)}>
        <App />
      </Profiler>,
    );
    await user.click(screen.getByRole('button', { name: 'Projects', exact: true }));
    const navSplitter = screen.getByRole('separator', { name: 'Resize navigator' });

    setItemSpy.mockClear();
    commits.length = 0;

    // Move away and return to exact starting coordinate before releasing
    pointerEvent(navSplitter, 'pointerdown', { x: 224 });
    pointerEvent(navSplitter, 'pointermove', { x: 260 });
    act(() => flushRaf());
    pointerEvent(navSplitter, 'pointermove', { x: 224 });
    pointerEvent(navSplitter, 'pointerup', { x: 224 });

    expect(commits).toHaveLength(0);
    expect(setItemSpy.mock.calls.filter(([k]) => k === 'arclis.layout')).toHaveLength(0);
    expect(document.documentElement.dataset.resizing).toBeUndefined();
  });

  it('flushes the final valid pointer coordinate before cancelling pending rAF and handles blur, cancel, rapid drags, and unmount cleanly', () => {
    const onDragStart = vi.fn();
    const onDragMove = vi.fn();
    const onDragEnd = vi.fn();
    const onResize = vi.fn();

    const { rerender, unmount } = render(
      <Splitter
        panel="navigator"
        label="Navigator"
        size={224}
        min={168}
        max={360}
        direction={1}
        onResize={onResize}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
      />,
    );

    const sep = screen.getByRole('separator', { name: 'Resize navigator' });

    // 5 moves within a single frame before rAF runs -> coalesced, then pointerup flushes final value before cancelling rAF
    pointerEvent(sep, 'pointerdown', { x: 200 });
    for (let i = 1; i <= 5; i++) pointerEvent(sep, 'pointermove', { x: 200 + i * 10 });
    expect(onDragMove).not.toHaveBeenCalled();
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);

    pointerEvent(sep, 'pointerup', { x: 250 });
    expect(cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(onDragEnd).toHaveBeenLastCalledWith('navigator', 274, true);

    // Rapid consecutive drag starts seamlessly from 274 even before React prop updates, and settles cleanly on window blur
    pointerEvent(sep, 'pointerdown', { x: 250 });
    pointerEvent(sep, 'pointermove', { x: 270 });
    fireEvent(window, new Event('blur'));
    expect(onDragEnd).toHaveBeenLastCalledWith('navigator', 294, true);
    expect(document.documentElement.dataset.resizing).toBeUndefined();
    // Subsequent move after blur is ignored
    pointerEvent(sep, 'pointermove', { x: 350 });
    expect(onDragEnd).toHaveBeenCalledTimes(2);

    // Sync prop to 294, test pointercancel + unrelated re-render preservation during drag
    rerender(
      <Splitter
        panel="navigator"
        label="Navigator"
        size={294}
        min={168}
        max={360}
        direction={1}
        onResize={onResize}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
      />,
    );
    pointerEvent(sep, 'pointerdown', { x: 294 });
    pointerEvent(sep, 'pointermove', { x: 314 });
    // Unrelated prop update during active drag does not clobber drag state
    rerender(
      <Splitter
        panel="navigator"
        label="Navigator"
        size={314}
        min={168}
        max={340}
        direction={1}
        onResize={onResize}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
      />,
    );
    pointerEvent(sep, 'pointercancel', { x: 314 });
    expect(onDragEnd).toHaveBeenLastCalledWith('navigator', 314, true);
    expect(document.documentElement.dataset.resizing).toBeUndefined();

    // Unmount mid-drag cancels pending rAF and clears resizing lock without committing
    pointerEvent(sep, 'pointerdown', { x: 314 });
    pointerEvent(sep, 'pointermove', { x: 330 });
    expect(document.documentElement.dataset.resizing).toBe('col');
    unmount();
    expect(document.documentElement.dataset.resizing).toBeUndefined();
    expect(onDragEnd).toHaveBeenLastCalledWith('navigator', 314, false);
  });

  it('preserves immediate keyboard resizing and skips redundant writes at panel bounds', async () => {
    const user = userEvent.setup();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Projects', exact: true }));
    const debugSep = screen.getByRole('separator', { name: 'Resize debug' });
    debugSep.focus();

    setItemSpy.mockClear();
    await user.keyboard('{Home}');
    const minVal = debugSep.getAttribute('aria-valuemin');
    expect(debugSep.getAttribute('aria-valuenow')).toBe(minVal);
    expect(setItemSpy.mock.calls.filter(([k]) => k === 'arclis.layout')).toHaveLength(1);

    // Pressing ArrowDown or Home again while already at min triggers 0 extra writes
    setItemSpy.mockClear();
    await user.keyboard('{ArrowDown}{Home}');
    expect(setItemSpy.mock.calls.filter(([k]) => k === 'arclis.layout')).toHaveLength(0);
  });
});
