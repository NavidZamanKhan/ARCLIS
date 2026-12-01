import { expect, test } from '@playwright/test';

test('[ISS-014] clears output and reruns in the same xterm instance', async ({ page }) => {
  await page.goto('/');
  await page.bringToFront();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText(
    '#include <stdio.h>\nint main(void) { puts("keep-xterm"); return 0; }\n',
  ));
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');

  const run = page.getByRole('button', { name: 'Run', exact: true });
  const status = page.getByRole('status', { name: 'Execution status' });
  const debug = page.getByRole('region', { name: 'Debug' });
  const terminal = debug.locator('.xterm');
  const output = terminal.locator('.xterm-rows');
  const clear = debug.getByRole('button', { name: 'Clear console', exact: true });
  await expect(terminal).toHaveCount(0);

  await run.click();
  await expect(status).toHaveText('Completed');
  await expect(output).toContainText('keep-xterm');
  const instance = await terminal.elementHandle();

  await clear.click();
  await expect(clear).toBeDisabled();
  await expect(debug.getByText('No program output.', { exact: true })).toBeVisible();
  await expect(output).not.toContainText('keep-xterm');
  expect(await terminal.evaluate((node, original) => node === original, instance)).toBe(true);

  await run.click();
  await expect(status).toHaveText('Completed');
  await expect(output).toContainText('keep-xterm');
  expect(await terminal.evaluate((node, original) => node === original, instance)).toBe(true);
});
