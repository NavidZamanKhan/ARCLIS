import { expect, test } from '@playwright/test';

const navigatorPane = (page) => page.getByRole('complementary', { name: 'Navigator' });
const inspectorPane = (page) => page.getByRole('complementary', { name: 'Inspector' });
const debugPane = (page) => page.getByRole('region', { name: 'Debug' });
const status = (page) => page.getByRole('status', { name: 'Execution status' });

async function replaceSource(page, source) {
  await page.bringToFront();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((text) => navigator.clipboard.writeText(text), source);
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
}

async function openProjectsWithSamples(page) {
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await navigatorPane(page).getByRole('button', { name: 'Project actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Reset Workspace', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Reset Workspace' });
  await dialog.getByRole('radio', { name: 'Restore sample files' }).check();
  await dialog.getByRole('button', { name: 'Reset Workspace', exact: true }).click();
  await expect(navigatorPane(page).getByRole('button', { name: 'main.c, C', exact: true })).toBeVisible();
}

test('[ISS-015] preserves Monaco instance, undo/redo, cursor, selection, and scroll across Quick Run and Projects switches', async ({ page }) => {
  await page.goto('/');
  await page.locator('.source-editor-host .monaco-editor').waitFor({ state: 'visible' });

  // Populate Projects with sample files first so both modes have active buffers
  await openProjectsWithSamples(page);
  await page.getByRole('button', { name: 'Quick Run', exact: true }).click();
  await page.locator('.source-editor-host .monaco-editor').waitFor({ state: 'visible' });

  // Capture Monaco host & editor instance identity across mode switches
  await page.evaluate(() => {
    window.__hostBeforeSwitch = document.querySelector('.source-editor-host');
    window.__instanceBeforeSwitch = window.__hostBeforeSwitch?.dataset.editorInstance;
  });
  expect(await page.evaluate(() => window.__instanceBeforeSwitch)).toBeTruthy();

  // Populate a 90-line Quick Run main.c, scroll down, type an undoable edit, and create a selection
  const quickLines = Array.from({ length: 90 }, (_, i) => `int q_line_${i + 1} = ${i + 1};`).join('\n') + '\n';
  await replaceSource(page, quickLines);
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.type('/*quick_undo_mark*/');
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('/*quick_undo_mark*/');
  const quickUri = await page.locator('.source-editor-host .monaco-editor').getAttribute('data-uri');
  expect(quickUri).toMatch(/\/quick\/-1$/);

  const quickScrollBefore = await page.evaluate(
    () => document.querySelector('.source-editor-host .monaco-scrollable-element')?.scrollTop ?? 0,
  );
  // Select the last 4 chars of the typed edit via Shift+ArrowLeft
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
  const hadSelectionBefore = await page.evaluate(
    () => document.querySelectorAll('.source-editor-host .selected-text').length > 0,
  );
  expect(hadSelectionBefore).toBe(true);

  // Switch to Projects (same filename main.c in Projects!) and verify exact same Monaco instance & distinct URI
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const host = document.querySelector('.source-editor-host');
    return {
      sameHost: host === window.__hostBeforeSwitch,
      sameInstance: host?.dataset.editorInstance === window.__instanceBeforeSwitch,
    };
  })).toEqual({ sameHost: true, sameInstance: true });
  const projUri = await page.locator('.source-editor-host .monaco-editor').getAttribute('data-uri');
  expect(projUri).toMatch(/\/projects\/\d+$/);
  expect(projUri).not.toBe(quickUri);

  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.type('/*proj_undo_mark*/');
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('/*proj_undo_mark*/');

  // Switch back to Quick Run: exact same Monaco instance, scroll preserved, selection preserved, undo & redo work!
  await page.getByRole('button', { name: 'Quick Run', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const host = document.querySelector('.source-editor-host');
    return {
      sameHost: host === window.__hostBeforeSwitch,
      sameInstance: host?.dataset.editorInstance === window.__instanceBeforeSwitch,
    };
  })).toEqual({ sameHost: true, sameInstance: true });
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('/*quick_undo_mark*/');
  await expect(page.locator('.source-editor-host .view-lines')).not.toContainText('/*proj_undo_mark*/');

  const quickScrollAfter = await page.evaluate(
    () => document.querySelector('.source-editor-host .monaco-scrollable-element')?.scrollTop ?? 0,
  );
  expect(Math.abs(quickScrollAfter - quickScrollBefore)).toBeLessThanOrEqual(24);
  expect(await page.evaluate(() => document.querySelectorAll('.source-editor-host .selected-text').length > 0)).toBe(true);

  // Undo and Redo in Quick Run main.c
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.source-editor-host .view-lines')).not.toContainText('/*quick_undo_mark*/');
  await page.keyboard.press('Control+Shift+Z');
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('/*quick_undo_mark*/');

  // Switch back to Projects: its own main.c undo history is also intact!
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('/*proj_undo_mark*/');
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.source-editor-host .view-lines')).not.toContainText('/*proj_undo_mark*/');
});

test('isolates steady-state typing from outside-Monaco DOM mutations in Quick Run and updates visible Inspector without input churn in Projects', async ({ page }) => {
  await page.goto('/');
  await page.locator('.source-editor-host .monaco-editor').waitFor({ state: 'visible' });
  await replaceSource(page, 'int main(void) { return 0; }\n');
  await page.waitForTimeout(100);

  // Steady-state Quick Run typing (Inspector hidden): 0 outside-Monaco DOM mutations
  await page.evaluate(() => {
    window.__outMut = 0;
    window.__mo = new MutationObserver((list) => {
      for (const m of list) {
        const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        if (el?.closest?.('.monaco-editor')) continue;
        window.__outMut++;
      }
    });
    window.__mo.observe(document.querySelector('#root'), { childList: true, subtree: true, characterData: true, attributes: true });
  });
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.type('/*01234567890123456789012345*/', { delay: 10 });
  const quickRunMutations = await page.evaluate(() => {
    window.__mo.disconnect();
    return window.__outMut;
  });
  expect(quickRunMutations).toBe(0);

  // Projects typing (Inspector visible): zero toolbar/inspector <input> churn, and Size bytes updates
  await openProjectsWithSamples(page);
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.type(' '); // trigger initial dirty-dot flip once
  await page.waitForTimeout(250);

  const sizeBefore = await inspectorPane(page).locator('dd').last().textContent();
  await page.evaluate(() => {
    window.__inputMut = 0;
    window.__mo2 = new MutationObserver((list) => {
      for (const m of list) {
        const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        if (el?.closest?.('.monaco-editor')) continue;
        if (el?.tagName === 'INPUT') window.__inputMut++;
      }
    });
    window.__mo2.observe(document.querySelector('#root'), { childList: true, subtree: true, characterData: true, attributes: true });
  });
  await page.keyboard.type('/*projects_steady_state_typing*/', { delay: 10 });
  await page.waitForTimeout(250);
  const inputMutations = await page.evaluate(() => {
    window.__mo2.disconnect();
    return window.__inputMut;
  });
  const sizeAfter = await inspectorPane(page).locator('dd').last().textContent();

  expect(inputMutations).toBe(0);
  expect(sizeAfter).not.toBe(sizeBefore);
});

test('submits immediate active and inactive multi-file edits without waiting for persistence and refreshes live workspace search', async ({ page }) => {
  await page.goto('/');
  await openProjectsWithSamples(page);

  // Create helper.c in Projects
  await navigatorPane(page).getByRole('button', { name: 'Project actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New File', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('helper.c');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await replaceSource(page, 'int helper_val(void) { return 37; }\n');

  // Switch to main.c, edit it to call helper_val(), and IMMEDIATELY press Ctrl+Enter (zero wait!)
  await navigatorPane(page).getByRole('button', { name: 'main.c, C', exact: true }).click();
  await replaceSource(page, '#include <stdio.h>\nint helper_val(void);\nint main(void) { printf("COMBINED=%d\\n", helper_val() + 5); return 0; }\n');
  const reqPromise = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/api/v1/executions/'));
  await page.keyboard.press('Control+Enter');
  const payload = (await reqPromise).postDataJSON();
  expect(payload.files.find((f) => f.path === 'helper.c')?.content).toContain('return 37');
  expect(payload.files.find((f) => f.path === 'main.c')?.content).toContain('COMBINED=');
  await expect(status(page)).toHaveText('Completed');
  await expect(debugPane(page).locator('.xterm-rows')).toContainText('COMBINED=42');

  // Live Workspace Search finds freshly edited text across files
  await page.keyboard.press('Control+Shift+F');
  await page.getByRole('searchbox', { name: 'Search workspace' }).fill('helper_val');
  await expect(navigatorPane(page).getByRole('button', { name: /helper\.c:1:/ })).toBeVisible();
  await expect(navigatorPane(page).getByRole('button', { name: /main\.c:2:/ })).toBeVisible();

  // Rapid mode switches + reload preserve both Projects and Quick Run latest edits
  await page.getByRole('button', { name: 'Quick Run', exact: true }).click();
  await replaceSource(page, '#include <stdio.h>\nint main(void) { puts("QUICK_IMMEDIATE"); return 0; }\n');
  await page.keyboard.press('Control+Enter');
  await expect(status(page)).toHaveText('Completed');
  await expect(debugPane(page).locator('.xterm-rows')).toContainText('QUICK_IMMEDIATE');

  await page.reload();
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('QUICK_IMMEDIATE');
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('COMBINED=');
});

test('disposes models cleanly on file deletion and reset without leaking old content into recreated filenames', async ({ page }) => {
  await page.goto('/');
  await openProjectsWithSamples(page);

  await navigatorPane(page).getByRole('button', { name: 'Project actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New File', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('ephemeral.c');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await replaceSource(page, 'int secret_stale_token = 999;\n');

  // Delete ephemeral.c
  await navigatorPane(page).getByRole('button', { name: 'Actions for ephemeral.c', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete' }).getByRole('button', { name: 'Delete', exact: true }).click();

  // Recreate ephemeral.c with the exact same name -> must be empty, no leaked buffer or undo history
  await navigatorPane(page).getByRole('button', { name: 'Project actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New File', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('ephemeral.c');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('.source-editor-host .view-lines')).toHaveText(/^[\s\u00a0]*$/);
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.source-editor-host .view-lines')).not.toContainText('secret_stale_token');
});
