/*
 * ARCLIS Known-Defect Regression Suite (Separated from mandatory green *.e2e.js)
 *
 * Every test below encodes an UNWEAKENED assertion for a confirmed pre-existing defect
 * documented during the N01-A baseline. These tests are intentionally expected to FAIL
 * against the pre-N01-B application until their assigned checkpoint resolves the root cause.
 *
 * Promotion rule:
 *   When a checkpoint fixes a defect, move its test out of this file into the mandatory
 *   green suite (*.e2e.js) so future regressions break CI immediately.
 *
 * Assigned checkpoints:
 *   ISS-001 -> N03 (Toolbar control overlap in Quick Run & Projects at 1024x768)
 *   ISS-002 -> N03 (ExampleDialog unstyled buttons & Escape focus loss)
 *   ISS-004 -> N01-C (Splitter drag localStorage writes on every pointermove)
 *   ISS-007 -> N04 (Navigator 3-mode selector wrapping Issues onto row 2)
 *   ISS-008 -> N03 (LayoutMenu missing ARIA menu semantics & ArrowDown navigation)
 *   ISS-012 -> N01-E (AnalysisInspector "1 diagnostics" pluralization grammar)
 *   ISS-014 -> N01-D (Clear console unmounting/disposing xterm TerminalSurface)
 *   ISS-015 -> N01-B (Quick Run <-> Projects switch losing Monaco undo history)
 *
 * Note: ISS-005 (PagedList stale page state when `items` shrinks while mounted) is
 * reproduced in tests/known-defects.known.jsx because full E2E Analyze currently
 * unmounts AnalysisResults during status==='running'.
 */

import { expect, test } from '@playwright/test';

const navigatorPane = (page) => page.getByRole('complementary', { name: 'Navigator' });
const debugPane = (page) => page.getByRole('region', { name: 'Debug' });
const status = (page) => page.getByRole('status', { name: 'Execution status' });

async function openProjectsWithSamples(page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await navigatorPane(page).getByRole('button', { name: 'Project actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Reset Workspace', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Reset Workspace' });
  await dialog.getByRole('radio', { name: 'Restore sample files' }).check();
  await dialog.getByRole('button', { name: 'Reset Workspace', exact: true }).click();
  await expect(navigatorPane(page).getByRole('button', { name: 'main.c, C', exact: true })).toBeVisible();
}

async function replaceSource(page, source) {
  await page.bringToFront();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((text) => navigator.clipboard.writeText(text), source);
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
}

test('[ISS-001][N03] Quick Run and Projects toolbar controls do not overlap at 1024x768', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const collectOverlaps = () => page.evaluate(() => {
    const items = [...document.querySelectorAll(
      'header .source-buttons > *, header .execution-status, header .toolbar-entry, header .workspace-toolbar-actions > *',
    )]
      .map((el) => ({ label: el.getAttribute('aria-label') || el.textContent.trim(), rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0);
    const hits = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i].rect;
        const b = items[j].rect;
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (xOverlap > 1 && yOverlap > 1) {
          hits.push({ a: items[i].label, b: items[j].label, overlapPx: Math.round(xOverlap) });
        }
      }
    }
    return hits;
  });

  await page.goto('/');
  await page.locator('.source-editor-host .monaco-editor').waitFor({ state: 'visible' });
  const quickRunOverlaps = await collectOverlaps();

  await openProjectsWithSamples(page);
  const projectsOverlaps = await collectOverlaps();

  expect({ quickRunOverlaps, projectsOverlaps }).toEqual({ quickRunOverlaps: [], projectsOverlaps: [] });
});

test('[ISS-002][N03] ExampleDialog uses styled dialog buttons and restores focus to Examples on Escape', async ({ page }) => {
  await page.goto('/');
  await replaceSource(page, 'int main(void) { return 1; }\n');

  const examplesBtn = page.getByRole('button', { name: 'Examples', exact: true });
  await examplesBtn.click();
  const dialog = page.getByRole('dialog', { name: 'Replace this draft with an example?' });
  await expect(dialog).toBeVisible();

  const cancelStyle = await dialog.getByRole('button', { name: 'Cancel', exact: true }).evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      hasUiButtonClass: el.classList.contains('ui-button'),
      paddingLeftPx: parseFloat(cs.paddingLeft),
      borderWidthPx: parseFloat(cs.borderTopWidth),
    };
  });
  expect(cancelStyle.hasUiButtonClass).toBe(true);
  expect(cancelStyle.paddingLeftPx).toBeGreaterThanOrEqual(8);
  expect(cancelStyle.borderWidthPx).toBeGreaterThan(0);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(examplesBtn).toBeFocused();
});

test('[ISS-004][N01-C] Splitter drag commits arclis.layout once on pointerup instead of every pointermove', async ({ page }) => {
  await page.addInitScript(() => {
    window.__arclisLayoutWrites = 0;
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.localStorage && key === 'arclis.layout') {
        window.__arclisLayoutWrites += 1;
      }
      return original.call(this, key, value);
    };
  });

  await openProjectsWithSamples(page);
  await page.evaluate(() => { window.__arclisLayoutWrites = 0; });

  const box = await page.locator('.splitter-navigator').boundingBox();
  const sx = box.x + box.width / 2;
  const sy = box.y + box.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let step = 1; step <= 20; step++) {
    await page.mouse.move(sx + step * 3, sy);
  }
  await page.mouse.up();

  const writes = await page.evaluate(() => window.__arclisLayoutWrites);
  expect(writes).toBeLessThanOrEqual(2);
});

test('[ISS-007][N04] Navigator mode selector places Files, Search, and Issues on one horizontal row', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openProjectsWithSamples(page);

  const tops = await navigatorPane(page).locator('.navigator-selector > button').evaluateAll(
    (buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
  );
  expect(tops).toHaveLength(3);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(2);
});

test('[ISS-008][N03] LayoutMenu exposes ARIA menu semantics and supports ArrowDown navigation', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'View', exact: true }).click();

  const menu = page.locator('#layout-options');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('role', 'menu');
  expect(await menu.getByRole('menuitem').count()).toBeGreaterThan(0);

  await page.keyboard.press('ArrowDown');
  const focusInsideMenu = await page.evaluate(
    () => Boolean(document.activeElement?.closest('#layout-options')),
  );
  expect(focusInsideMenu).toBe(true);
});

test('[ISS-012][N01-E] AnalysisInspector uses singular grammar for a single diagnostic', async ({ page }) => {
  await page.goto('/');
  await replaceSource(page, 'int main(void) { return undeclared_single_var; }\n');
  await page.getByRole('button', { name: 'Analyze', exact: true }).click();

  const panel = page.getByRole('region', { name: 'C analysis' });
  const statusNote = panel.getByRole('status');
  await expect(statusNote).toBeVisible();
  await expect(statusNote).toHaveText('1 diagnostic');
});

test('[ISS-014][N01-D] Clear console clears output without unmounting the xterm instance', async ({ page }) => {
  await page.goto('/');
  await replaceSource(page, '#include <stdio.h>\nint main(void) { puts("keep-xterm"); return 0; }\n');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(status(page)).toHaveText('Completed');
  await expect(debugPane(page).locator('.xterm-rows')).toContainText('keep-xterm');

  await page.evaluate(() => {
    window.__xtermInstance = document.querySelector('#workspace-debug .xterm');
  });
  await debugPane(page).getByRole('button', { name: 'Clear console', exact: true }).click();

  const preserved = await page.evaluate(() => {
    const current = document.querySelector('#workspace-debug .xterm');
    return Boolean(current) && current === window.__xtermInstance;
  });
  expect(preserved).toBe(true);
});

test('[ISS-015][N01-B] Switching Quick Run to Projects and back preserves Monaco undo history', async ({ page }) => {
  await page.goto('/');
  await replaceSource(page, 'int main(void) { return 0; }\n');
  await page.locator('.source-editor-host .view-line').first().click({ position: { x: 4, y: 8 } });
  await page.keyboard.type('/*keep_undo*/');
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('/*keep_undo*/');

  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(navigatorPane(page)).toBeVisible();
  await page.getByRole('button', { name: 'Quick Run', exact: true }).click();
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('/*keep_undo*/');

  await page.locator('.source-editor-host .view-line').first().click({ position: { x: 4, y: 8 } });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.source-editor-host .view-lines')).not.toContainText('/*keep_undo*/');
});
