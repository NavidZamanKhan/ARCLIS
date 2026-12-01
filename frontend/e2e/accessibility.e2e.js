import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

async function expectNoSeriousViolations(page, contextLabel) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .exclude('.monaco-editor')
    .exclude('.xterm')
    .analyze();

  const serious = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  expect(serious, `${contextLabel} axe violations: ${JSON.stringify(serious, null, 2)}`).toEqual([]);
}

async function replaceSource(page, source) {
  await page.bringToFront();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((text) => navigator.clipboard.writeText(text), source);
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
}

test('passes WCAG 2.1 AA accessibility checks across Graphite, Silver, Compiler Lab, dialogs, and ARCLIS Kit', async ({ page }) => {
  await page.goto('/');
  await page.locator('.source-editor-host .monaco-editor').waitFor({ state: 'visible' });
  await expectNoSeriousViolations(page, 'Quick Run Graphite');

  await page.getByText('Silver', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'silver');
  await expectNoSeriousViolations(page, 'Quick Run Silver');

  await page.getByText('Graphite', { exact: true }).click();
  await replaceSource(page, 'int twice(int n) { return n * 2; }\nint main(void) { return twice(5); }\n');
  await page.getByRole('button', { name: 'Analyze', exact: true }).click();
  const lab = page.getByRole('region', { name: 'C analysis' });
  await expect(lab.getByText('Analysis complete')).toBeVisible();
  await lab.getByRole('button', { name: 'Expand Compiler Lab', exact: true }).click();
  await expectNoSeriousViolations(page, 'Expanded Compiler Lab Graphite');
  await lab.getByRole('button', { name: 'Close Compiler Lab', exact: true }).click();

  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('button', { name: 'Project actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Reset Workspace', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Reset Workspace' });
  await dlg.getByRole('radio', { name: 'Restore sample files' }).check();
  await dlg.getByRole('button', { name: 'Reset Workspace', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Navigator' }).getByRole('button', { name: 'main.c, C', exact: true })).toBeVisible();
  await expectNoSeriousViolations(page, 'Projects Graphite');

  await page.getByText('Silver', { exact: true }).click();
  await expectNoSeriousViolations(page, 'Projects Silver');
  await page.getByText('Graphite', { exact: true }).click();

  await page.getByRole('button', { name: 'Command palette', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await expectNoSeriousViolations(page, 'Command Palette');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Editor preferences', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Editor preferences' })).toBeVisible();
  await expectNoSeriousViolations(page, 'Settings Dialog');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Design system', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ARCLIS Kit' })).toBeVisible();
  await expectNoSeriousViolations(page, 'ARCLIS Kit Graphite');
  await page.getByText('Silver', { exact: true }).click();
  await expectNoSeriousViolations(page, 'ARCLIS Kit Silver');
});

test('disables overlay and status animations under prefers-reduced-motion: reduce', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.locator('.source-editor-host .monaco-editor').waitFor({ state: 'visible' });

  await page.getByRole('button', { name: 'View', exact: true }).click();
  const menuAnimation = await page.locator('#layout-options').evaluate(
    (el) => getComputedStyle(el).animationName,
  );
  expect(menuAnimation).toBe('none');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'View', exact: true })).toBeFocused();
});
