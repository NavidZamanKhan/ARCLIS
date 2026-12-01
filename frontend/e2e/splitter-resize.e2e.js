import { expect, test } from '@playwright/test';

const navigatorPane = (page) => page.getByRole('complementary', { name: 'Navigator' });
const inspectorPane = (page) => page.getByRole('complementary', { name: 'Inspector' });
const debugPane = (page) => page.getByRole('region', { name: 'Debug' });
const status = (page) => page.getByRole('status', { name: 'Execution status' });

async function openProjectsWithSamples(page) {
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

test('[ISS-004] drags Navigator, Inspector, and Debug splitters with zero mid-drag localStorage writes, single commit on release, cursor lock, and reload persistence', async ({ page }) => {
  await page.addInitScript(() => {
    window.__layoutWrites = 0;
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.localStorage && key === 'arclis.layout') {
        window.__layoutWrites += 1;
      }
      return orig.call(this, key, value);
    };
  });

  await page.goto('/');
  await openProjectsWithSamples(page);

  // Helper: drag a splitter 20 steps, verify 0 mid-drag writes, cursor/selection lock, and 1 commit write on release
  async function dragAndVerify(selector, dx, dy, expectedAxis) {
    await page.evaluate(() => { window.__layoutWrites = 0; });
    const box = await page.locator(selector).boundingBox();
    const sx = box.x + box.width / 2;
    const sy = box.y + box.height / 2;

    await page.mouse.move(sx, sy);
    await page.mouse.down();
    for (let step = 1; step <= 20; step++) {
      await page.mouse.move(sx + (dx * step) / 20, sy + (dy * step) / 20);
    }

    const during = await page.evaluate(() => ({
      writes: window.__layoutWrites,
      resizing: document.documentElement.dataset.resizing,
      userSelect: getComputedStyle(document.documentElement).userSelect,
    }));
    expect(during.writes).toBe(0);
    expect(during.resizing).toBe(expectedAxis);
    expect(during.userSelect).toBe('none');

    await page.mouse.up();
    await page.waitForTimeout(50);

    const after = await page.evaluate(() => ({
      writes: window.__layoutWrites,
      resizing: document.documentElement.dataset.resizing,
    }));
    expect(after.writes).toBe(1);
    expect(after.resizing).toBeUndefined();
  }

  await dragAndVerify('.splitter-navigator', 60, 0, 'col');
  await dragAndVerify('.splitter-inspector', -50, 0, 'col');
  await dragAndVerify('.splitter-debug', 0, -60, 'row');

  // Zero-change drag (press and release without moving) must write 0 times
  await page.evaluate(() => { window.__layoutWrites = 0; });
  const navBox = await page.locator('.splitter-navigator').boundingBox();
  await page.mouse.move(navBox.x + navBox.width / 2, navBox.y + navBox.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(50);
  expect(await page.evaluate(() => window.__layoutWrites)).toBe(0);

  // Record final committed sizes and verify full reload restores all three panels
  const beforeReload = {
    nav: Number(await page.locator('.splitter-navigator').getAttribute('aria-valuenow')),
    insp: Number(await page.locator('.splitter-inspector').getAttribute('aria-valuenow')),
    dbg: Number(await page.locator('.splitter-debug').getAttribute('aria-valuenow')),
  };
  expect(beforeReload.nav).toBeGreaterThan(224);
  expect(beforeReload.insp).toBeGreaterThan(256);
  expect(beforeReload.dbg).toBeGreaterThan(192);

  await page.reload();
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(navigatorPane(page)).toBeVisible();
  expect(Number(await page.locator('.splitter-navigator').getAttribute('aria-valuenow'))).toBe(beforeReload.nav);
  expect(Number(await page.locator('.splitter-inspector').getAttribute('aria-valuenow'))).toBe(beforeReload.insp);
  expect(Number(await page.locator('.splitter-debug').getAttribute('aria-valuenow'))).toBe(beforeReload.dbg);

  // Hiding and reopening Navigator preserves its custom dragged width
  await page.getByRole('button', { name: 'Navigator panel', exact: true }).click();
  await expect(navigatorPane(page)).toBeHidden();
  await page.getByRole('button', { name: 'Navigator panel', exact: true }).click();
  await expect(navigatorPane(page)).toBeVisible();
  expect(Number(await page.locator('.splitter-navigator').getAttribute('aria-valuenow'))).toBe(beforeReload.nav);
});

test('resizes smoothly with large Monaco source, compiler analysis, Graphite/Silver themes, and an actively running interactive Docker console', async ({ page }) => {
  await page.goto('/');
  await openProjectsWithSamples(page);

  // 1. Large 300-line C source + Educational C analysis displayed in Projects (Graphite & Silver)
  const bigC = [
    'int helper(int a) {',
    '    int acc = a;',
    ...Array.from({ length: 280 }, (_, i) => `    acc = acc + ${i % 7};`),
    '    return acc;',
    '}',
    'int main(void) { return helper(1); }',
  ].join('\n') + '\n';
  await replaceSource(page, bigC);
  await page.getByRole('button', { name: 'Analyze', exact: true }).click();
  await expect(page.getByRole('region', { name: 'C analysis' }).getByText('Analysis complete')).toBeVisible();

  const editorBefore = (await page.locator('.source-editor-host').boundingBox()).width;
  const inspBox = await page.locator('.splitter-inspector').boundingBox();
  await page.mouse.move(inspBox.x + inspBox.width / 2, inspBox.y + inspBox.height / 2);
  await page.mouse.down();
  for (let step = 1; step <= 10; step++) {
    await page.mouse.move(inspBox.x + inspBox.width / 2 - step * 5, inspBox.y + inspBox.height / 2);
  }
  await page.mouse.up();
  const editorAfter = (await page.locator('.source-editor-host').boundingBox()).width;
  expect(Math.round(editorBefore - editorAfter)).toBeGreaterThanOrEqual(40);
  await expect(page.getByRole('region', { name: 'C analysis' }).getByText('Analysis complete')).toBeVisible();

  // Switch to Silver and verify keyboard resize on Debug separator
  await page.getByText('Silver', { exact: true }).click();
  const dbgSep = page.getByRole('separator', { name: 'Resize debug' });
  const dbgBefore = Number(await dbgSep.getAttribute('aria-valuenow'));
  await dbgSep.focus();
  await page.keyboard.press('ArrowUp');
  expect(Number(await dbgSep.getAttribute('aria-valuenow'))).toBe(dbgBefore + 16);

  // 2. Quick Run active running Python program with substantial output + interactive input during Debug drag
  await page.getByRole('button', { name: 'Quick Run', exact: true }).click();
  await page.getByLabel('Programming language').selectOption('python');
  await replaceSource(
    page,
    'for i in range(1, 121):\n    print(f"resize-out-{i}")\nval = input("resize-prompt> ")\nprint("echo:", val)\n',
  );
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(debugPane(page).locator('.xterm-rows')).toContainText('resize-prompt>');
  await expect(status(page)).toHaveText('Running');

  // Drag Debug splitter WHILE the program is actively running & waiting for stdin
  const dbgHeightBefore = (await debugPane(page).boundingBox()).height;
  const dbgBox = await page.locator('.splitter-debug').boundingBox();
  await page.mouse.move(dbgBox.x + dbgBox.width / 2, dbgBox.y + dbgBox.height / 2);
  await page.mouse.down();
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(dbgBox.x + dbgBox.width / 2, dbgBox.y + dbgBox.height / 2 - step * 6);
  }
  await page.mouse.up();
  const dbgHeightAfter = (await debugPane(page).boundingBox()).height;
  expect(dbgHeightAfter).toBeGreaterThan(dbgHeightBefore + 40);

  // Interactive terminal input still works cleanly after live resize
  await debugPane(page).locator('.xterm-screen').click({ position: { x: 8, y: 8 } });
  await page.keyboard.type('live-resized');
  await page.keyboard.press('Enter');
  await expect(debugPane(page).locator('.xterm-rows')).toContainText('echo: live-resized');
  await expect(status(page)).toHaveText('Completed');
});
