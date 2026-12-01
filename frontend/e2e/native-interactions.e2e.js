import { expect, test } from '@playwright/test';

const navigatorPane = (page) => page.getByRole('complementary', { name: 'Navigator' });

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
    const items = [...document.querySelectorAll([
      'header .workspace-switch',
      'header .source-buttons > *',
      'header .execution-status',
      'header .toolbar-entry',
      'header .activity-duration',
      'header .workspace-toolbar-actions > *',
    ].join(', '))]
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

test('opens editor preferences from the command palette and restores focus on Escape', async ({ page }) => {
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Command palette' });
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await trigger.click();
  const search = palette.getByRole('combobox', { name: 'Find a command or file' });
  await expect(search).toBeFocused();
  await search.fill('editor pref');
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await expect(trigger).toBeFocused();

  await page.keyboard.press('Control+k');
  await search.fill('settings');
  await expect(palette.getByRole('option', { name: 'Editor preferences' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  const settings = page.getByRole('dialog', { name: 'Editor preferences' });
  await expect(settings).toBeVisible();
  await settings.getByLabel('Font size').selectOption('18');
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.locator('.source-editor-host .view-lines')).toHaveCSS('font-size', '18px');
});

test('System appearance follows the browser and preserves its selection after reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.getByText('System', { exact: true }).click();
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'silver');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-theme', 'graphite');
  await page.reload();
  await expect(page.getByRole('radio', { name: 'System' })).toBeChecked();
  await expect(root).toHaveAttribute('data-theme', 'graphite');
});
