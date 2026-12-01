import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import App from '../App.jsx';

vi.mock('./SourceEditor.jsx', () => ({
  SourceEditor: ({ ref }) => {
    if (ref && typeof ref === 'object') {
      ref.current = { readSource: () => 'int main(void) { return 1; }\n', replaceSource: vi.fn() };
    }
    return null;
  },
}));

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true, json: async () => ({ execution: { available: true }, analysis: { available: true } }),
  })));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('[ISS-008][N03] LayoutMenu exposes ARIA menu/menuitem roles and ArrowDown keyboard navigation', async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.click(screen.getByRole('button', { name: 'View', exact: true }));
  const menu = screen.getByRole('menu');
  expect(within(menu).getAllByRole('menuitem').length).toBeGreaterThan(0);

  await user.keyboard('{ArrowDown}');
  expect(menu.contains(document.activeElement)).toBe(true);
});

it('[ISS-002][N03] ExampleDialog uses styled ui-button controls and restores focus to Examples on Escape', async () => {
  const user = userEvent.setup();
  const proto = HTMLDialogElement.prototype;
  Object.defineProperties(proto, {
    showModal: { configurable: true, value() { this.open = true; } },
    close: { configurable: true, value() { this.open = false; } },
  });
  try {
    render(<App />);
    const examplesBtn = screen.getByRole('button', { name: 'Examples', exact: true });
    await user.click(examplesBtn);

    const dialog = screen.getByRole('dialog', { name: 'Replace this draft with an example?' });
    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel', exact: true });
    expect(cancelBtn.classList.contains('ui-button')).toBe(true);

    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(document.activeElement).toBe(examplesBtn);
  } finally {
    delete proto.showModal;
    delete proto.close;
  }
});

it('switches appearance via the Command Palette and renders Switch roles in Settings', async () => {
  const user = userEvent.setup();
  const proto = HTMLDialogElement.prototype;
  Object.defineProperties(proto, {
    showModal: { configurable: true, value() { this.open = true; } },
    close: { configurable: true, value() { this.open = false; } },
  });
  try {
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Command palette' }));
    const palette = screen.getByRole('dialog', { name: 'Command palette' });
    await user.type(within(palette).getByRole('combobox', { name: 'Find a command or file' }), 'Silver Light');
    await user.keyboard('{Enter}');
    expect(document.documentElement.dataset.theme).toBe('silver');

    await user.click(screen.getByRole('button', { name: 'View', exact: true }));
    await user.click(screen.getByRole('menuitem', { name: 'Editor preferences', exact: true }));
    const settings = screen.getByRole('dialog', { name: 'Editor preferences' });
    expect(within(settings).getByRole('switch', { name: 'Line numbers' }).checked).toBe(true);
  } finally {
    delete proto.showModal;
    delete proto.close;
  }
});
