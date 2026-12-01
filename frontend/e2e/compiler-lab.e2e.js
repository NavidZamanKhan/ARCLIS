import { expect, test } from '@playwright/test';

async function replaceSource(page, source) {
  await page.bringToFront();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((text) => navigator.clipboard.writeText(text), source);
  await page.locator('.source-editor-host .view-line').first().click({ position: { x: 3, y: 8 } });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
}

test('opens the Compiler Lab only on demand and filters real C results across all six phases', async ({ page }) => {
  await page.goto('/');
  const analyze = page.getByRole('button', { name: 'Analyze', exact: true });
  const lab = page.getByRole('region', { name: 'C analysis' });
  await expect(lab).toHaveCount(0);
  await replaceSource(page, 'int twice(int n) { return n * 2; }\nint main(void) { int k = 2 + 3; if (0) { return 99; } return twice(k); }\n');
  await analyze.click();
  await expect(lab.getByRole('status')).toHaveText('Analysis complete');

  const tokens = lab.getByRole('table', { name: /Tokens/ });
  await lab.getByRole('combobox', { name: 'Token kind' }).selectOption('identifier');
  await lab.getByRole('searchbox', { name: 'Search tokens' }).fill('twice');
  await expect(tokens.getByRole('row')).toHaveCount(3);
  await tokens.getByRole('button', { name: /twice identifier/ }).first().click();
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.monaco-editor')))).toBe(true);

  await lab.getByRole('button', { name: 'AST', exact: true }).click();
  await lab.getByRole('searchbox', { name: 'Search syntax tree' }).fill('ReturnStatement');
  await expect(lab.getByRole('button', { name: /ReturnStatement/ })).toHaveCount(3);

  await lab.getByRole('button', { name: 'Symbols', exact: true }).click();
  await expect(lab.getByRole('table', { name: /^Symbols/ }).getByText('twice(int)', { exact: true })).toBeVisible();
  await expect(lab.getByRole('table', { name: /^Scopes/ }).getByText('Parent file #1', { exact: true }).first()).toBeVisible();

  await lab.getByRole('button', { name: 'IR', exact: true }).click();
  await lab.getByRole('combobox', { name: 'Operation' }).selectOption('call');
  await expect(lab.getByRole('table', { name: /^Instructions/ }).getByRole('row')).toHaveCount(2);
  await expect(lab.getByText(/call twice#/)).toBeVisible();

  await lab.getByRole('button', { name: 'Optimization', exact: true }).click();
  await expect(lab.getByText('Original IR (Phase 04)')).toBeVisible();
  await expect(lab.getByText('Optimized IR (Phase 05)')).toBeVisible();
  await expect(lab.getByLabel('Applied optimization passes').getByText('Constant folding')).toBeVisible();

  await lab.getByRole('button', { name: 'Target Code', exact: true }).click();
  await expect(lab.getByText('x86_64-linux-gnu', { exact: true })).toBeVisible();
  await expect(lab.getByText('System V AMD64', { exact: true })).toBeVisible();
  await expect(lab.getByLabel('Generated x86-64 assembly')).toContainText('call twice');

  await lab.getByRole('button', { name: 'Close Compiler Lab' }).click();
  await expect(lab).toHaveCount(0);
  await expect(analyze).toBeFocused();
});

test('[ISS-012] reports one semantic diagnostic with singular grammar', async ({ page }) => {
  await page.goto('/');
  await replaceSource(page, 'int main(void) { return undeclared_single_var; }\n');
  await page.getByRole('button', { name: 'Analyze', exact: true }).click();

  const lab = page.getByRole('region', { name: 'C analysis' });
  await expect(lab.getByRole('status')).toHaveText('1 diagnostic');
  await expect(lab.getByRole('button', { name: /semantic.*undeclared-identifier/ })).toBeVisible();
});
