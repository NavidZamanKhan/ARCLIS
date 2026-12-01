import { expect, test } from '@playwright/test';

const status = (page) => page.getByRole('status', { name: 'Execution status' });
const debug = (page) => page.getByRole('region', { name: 'Debug' });
const language = (page) => page.getByLabel('Programming language');

async function replaceSource(page, source) {
  await page.bringToFront();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((text) => navigator.clipboard.writeText(text), source);
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
}

test('reports a timed-out execution state cleanly in toolbar and details', async ({ page }) => {
  const id = 't'.repeat(24);
  const token = 'u'.repeat(43);

  await page.route('**/api/v1/executions/', (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ id, owner_token: token, websocket_path: `/ws/executions/${id}/`, expires_in: 30 }),
  }));

  await page.addInitScript((targetId) => {
    const NativeWS = window.WebSocket;
    class TimeoutSocket extends EventTarget {
      constructor(url, protocols) {
        super();
        this.url = String(url);
        if (!this.url.includes(`/ws/executions/${targetId}/`)) {
          return new NativeWS(url, protocols);
        }
        this.readyState = 0;
        this.bufferedAmount = 0;
        this.protocol = Array.isArray(protocols) ? protocols[0] : (protocols || 'arclis.v1');
        setTimeout(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          const emit = (payload) => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) }));
          emit({ type: 'status', state: 'RUNNING' });
          emit({ type: 'stdout', data: 'looping...\n' });
          emit({
            type: 'result',
            state: 'TIMEOUT',
            exit_code: null,
            execution_time_ms: 120000,
            message: 'Execution timed out after 120 seconds.',
          });
          this.readyState = 3;
        }, 30);
      }
      send() {}
      close() { this.readyState = 3; }
    }
    TimeoutSocket.CONNECTING = 0;
    TimeoutSocket.OPEN = 1;
    TimeoutSocket.CLOSING = 2;
    TimeoutSocket.CLOSED = 3;
    window.WebSocket = TimeoutSocket;
  }, id);

  await page.goto('/');
  await replaceSource(page, 'int main(void) { while (1) {} return 0; }\n');
  await page.getByRole('button', { name: 'Run', exact: true }).click();

  await expect(status(page)).toHaveText('Timed out');
  await expect(debug(page).locator('.xterm-rows')).toContainText('looping...');
  await expect(debug(page).getByRole('alert')).toContainText('timed out');
  await debug(page).getByRole('button', { name: 'Execution details', exact: true }).click();
  await expect(debug(page)).toContainText('Timed out');
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled();
});

test('preserves the Monaco editor instance across Graphite and Silver theme switches', async ({ page }) => {
  await page.goto('/');
  await page.locator('.source-editor-host .view-line').first().waitFor({ state: 'visible' });
  await replaceSource(page, 'int main(void) { return 42; }\n');
  await page.evaluate(() => {
    window.__monacoRoot = document.querySelector('.source-editor-host .monaco-editor');
  });

  await page.getByText('Silver', { exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('silver');
  await expect.poll(() => page.evaluate(
    () => document.querySelector('.source-editor-host .monaco-editor') === window.__monacoRoot,
  )).toBe(true);

  await page.getByText('Graphite', { exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('graphite');
  await expect.poll(() => page.evaluate(
    () => document.querySelector('.source-editor-host .monaco-editor') === window.__monacoRoot,
  )).toBe(true);
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('return 42');
});

test('re-runs Quick Run cleanly across sequential C and Python executions without stale output', async ({ page }) => {
  await page.goto('/');
  await replaceSource(page, '#include <stdio.h>\nint main(void) { puts("baseline-c-run"); return 0; }\n');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(status(page)).toHaveText('Completed');
  await expect(debug(page).locator('.xterm-rows')).toContainText('baseline-c-run');

  await language(page).selectOption('python');
  await replaceSource(page, 'print("baseline-py-run")\n');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(status(page)).toHaveText('Completed');
  await expect(debug(page).locator('.xterm-rows')).toContainText('baseline-py-run');
  await expect(debug(page).locator('.xterm-rows')).not.toContainText('baseline-c-run');
});

test('inserts an example into an empty Quick Run draft and supports Ctrl+Z undo', async ({ page }) => {
  await page.goto('/');
  await page.locator('.source-editor-host .view-line').first().waitFor({ state: 'visible' });
  await expect(page.locator('.source-editor-host .view-lines')).toHaveText(/^[\s\u00a0]*$/);

  await page.getByRole('button', { name: 'Examples', exact: true }).click();
  await expect(page.locator('.source-editor-host .view-lines')).toContainText('int main');

  await page.keyboard.press('Control+z');
  await expect(page.locator('.source-editor-host .view-lines')).toHaveText(/^[\s\u00a0]*$/);
});

test('re-analyzing a shorter C file after paging still renders page 1 tokens', async ({ page }) => {
  await page.goto('/');
  const longC = [
    'int main(void) {',
    ...Array.from({ length: 16 }, (_, i) => `    int v${i} = ${i} + 1;`),
    '    return v0;',
    '}',
  ].join('\n') + '\n';

  await replaceSource(page, longC);
  await page.getByRole('button', { name: 'Analyze', exact: true }).click();
  const panel = page.getByRole('region', { name: 'C analysis' });
  await expect(panel.getByText('Analysis complete', { exact: true })).toBeVisible();

  await panel.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(panel.locator('.analysis-pages span')).toHaveText(/^2 \//);

  await replaceSource(page, 'int main(void) { return 0; }\n');
  await page.getByRole('button', { name: 'Analyze', exact: true }).click();
  await expect(panel.getByText('Analysis complete', { exact: true })).toBeVisible();
  const tokens = panel.getByRole('table', { name: /^Tokens/ });
  expect(await tokens.locator('tbody tr').count()).toBeGreaterThan(0);
  await expect(tokens.getByRole('button', { name: 'main identifier L1:5', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0);
});
