#!/usr/bin/env node
/*
 * ARCLIS Reproducible Visual & Performance Baseline Harness (N01-A)
 *
 * Captures multi-viewport Graphite/Silver screenshots and 5-sample CDP performance
 * baselines against a running ARCLIS production preview + loopback backend.
 *
 * Usage:
 *   node e2e/capture-baselines.mjs --out /tmp/arclis-baselines [--samples 5] [--url http://127.0.0.1:5173]
 *
 * Safeguard:
 *   Outputs default to the OS temp directory (outside the Git repository).
 *   Visual baselines are never overwritten inside Git automatically.
 */

import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO = path.resolve(__dirname, '..', '..');

function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const OUT_ROOT = path.resolve(argValue('--out', path.join(os.tmpdir(), 'arclis-n01a-baselines')));
const SAMPLES = Number(argValue('--samples', '5'));
const URL_MAIN = argValue('--url', 'http://127.0.0.1:5173');
const SHOT_DIR = path.join(OUT_ROOT, 'screenshots');

fs.mkdirSync(SHOT_DIR, { recursive: true });

function loadPlaywright() {
  const candidates = [
    path.join(process.cwd(), 'node_modules/playwright-core'),
    path.join(process.cwd(), 'node_modules/@playwright/test'),
    path.join(__dirname, '..', 'node_modules/playwright-core'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const req = createRequire(path.join(candidate, 'package.json'));
      try {
        const mod = req(candidate);
        if (mod.chromium) return mod;
      } catch {
        // try next candidate
      }
    }
  }
  throw new Error('Playwright not found. Run from the frontend directory after npm ci.');
}

function stats(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return {
    samples: values.map((v) => Math.round(v * 100) / 100),
    min: Math.round(sorted[0] * 100) / 100,
    median: Math.round(median * 100) / 100,
    p95: Math.round(sorted[p95Idx] * 100) / 100,
    max: Math.round(sorted.at(-1) * 100) / 100,
  };
}

async function pasteEditor(page, source) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((text) => navigator.clipboard.writeText(text), source);
  await page.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
}

async function setTheme(page, theme) {
  const label = theme === 'silver' ? 'Silver' : 'Graphite';
  await page.getByText(label, { exact: true }).click();
  await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme);
  await page.waitForTimeout(150);
}

async function getCdpMetrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  const map = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
  return {
    layoutCount: map.LayoutCount ?? 0,
    recalcStyleCount: map.RecalcStyleCount ?? 0,
    scriptDurationMs: Math.round((map.ScriptDuration ?? 0) * 1000 * 100) / 100,
    taskDurationMs: Math.round((map.TaskDuration ?? 0) * 1000 * 100) / 100,
    jsHeapUsedMB: Math.round(((map.JSHeapUsedSize ?? 0) / (1024 * 1024)) * 100) / 100,
  };
}

function diffCdp(before, after) {
  return {
    layoutCount: after.layoutCount - before.layoutCount,
    recalcStyleCount: after.recalcStyleCount - before.recalcStyleCount,
    scriptDurationMs: Math.round((after.scriptDurationMs - before.scriptDurationMs) * 100) / 100,
    taskDurationMs: Math.round((after.taskDurationMs - before.taskDurationMs) * 100) / 100,
    jsHeapUsedMB: after.jsHeapUsedMB,
  };
}

const pw = loadPlaywright();
const browser = await pw.chromium.launch({ headless: true });

const gitRev = (() => {
  try { return execSync(`git -C "${REPO}" rev-parse HEAD`, { encoding: 'utf8' }).trim(); }
  catch { return 'unknown'; }
})();

const meta = {
  capturedAt: new Date().toISOString(),
  gitRevision: gitRev,
  browserVersion: browser.version(),
  platform: `${os.platform()} ${os.release()} (${os.arch()})`,
  nodeVersion: process.version,
  devicePixelRatio: 1,
  samplesPerBenchmark: SAMPLES,
  fonts: (() => {
    try { return execSync('fc-list : family | sort -u | head -n 30', { encoding: 'utf8' }).trim().split('\n'); }
    catch { return []; }
  })(),
};

const result = {
  meta,
  screenshots: [],
  layoutChecks: {},
  performance: {},
};

const saveShot = async (page, filename, info) => {
  const full = path.join(SHOT_DIR, filename);
  await page.screenshot({ path: full });
  result.screenshots.push({ file: filename, fullPath: full, ...info });
};

try {
  const viewports = [
    { name: '1920x1080', width: 1920, height: 1080 },
    { name: '1440x900', width: 1440, height: 900 },
    { name: '1366x768', width: 1366, height: 768 },
    { name: '1024x768', width: 1024, height: 768 },
    { name: '500x900', width: 500, height: 900 },
  ];

  const checkToolbarOverlap = async (page) => page.evaluate(() => {
    const items = [...document.querySelectorAll(
      'header .source-buttons > *, header .execution-status, header .toolbar-entry, header .workspace-toolbar-actions > *',
    )]
      .map((el) => ({ label: el.getAttribute('aria-label') || el.textContent.trim().slice(0, 24), rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0);
    const overlaps = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i].rect;
        const b = items[j].rect;
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (xOverlap > 1 && yOverlap > 1) {
          overlaps.push({ a: items[i].label, b: items[j].label, overlapPx: Math.round(xOverlap) });
        }
      }
    }
    return {
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
      toolbarHeight: Math.round(document.querySelector('.workspace-toolbar')?.getBoundingClientRect().height || 0),
      overlaps,
    };
  });

  // 1. Visual baselines across 5 viewports x Graphite/Silver + functional states
  const visualCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const vPage = await visualCtx.newPage();
  await vPage.goto(URL_MAIN, { waitUntil: 'networkidle' });
  await vPage.locator('.source-editor-host .monaco-editor').waitFor({ state: 'visible' });

  for (const theme of ['graphite', 'silver']) {
    await setTheme(vPage, theme);
    for (const vp of viewports) {
      await vPage.setViewportSize({ width: vp.width, height: vp.height });
      await vPage.waitForTimeout(200);
      await saveShot(vPage, `quickrun-blank-${theme}-${vp.name}.png`, { state: 'blank-quickrun', theme, viewport: vp.name });
      result.layoutChecks[`quickrun-${theme}-${vp.name}`] = await checkToolbarOverlap(vPage);
    }
  }

  await vPage.setViewportSize({ width: 1440, height: 900 });
  await setTheme(vPage, 'graphite');

  await vPage.getByRole('button', { name: 'Examples', exact: true }).click();
  await vPage.waitForTimeout(250);
  await saveShot(vPage, 'quickrun-populated-graphite-1440x900.png', { state: 'populated-quickrun', theme: 'graphite', viewport: '1440x900' });

  await vPage.getByRole('button', { name: 'Examples', exact: true }).click();
  await vPage.waitForTimeout(150);
  await saveShot(vPage, 'dialog-example-graphite-1440x900.png', { state: 'dialog-example', theme: 'graphite', viewport: '1440x900' });
  await vPage.keyboard.press('Escape');
  await vPage.waitForTimeout(100);

  await vPage.getByRole('button', { name: 'Run', exact: true }).click();
  await vPage.getByRole('status', { name: 'Execution status' }).filter({ hasText: 'Completed' }).waitFor({ timeout: 15000 });
  await vPage.waitForTimeout(250);
  await saveShot(vPage, 'execution-success-graphite-1440x900.png', { state: 'execution-success', theme: 'graphite', viewport: '1440x900' });
  await setTheme(vPage, 'silver');
  await saveShot(vPage, 'execution-success-silver-1440x900.png', { state: 'execution-success', theme: 'silver', viewport: '1440x900' });
  await setTheme(vPage, 'graphite');

  await vPage.getByLabel('Programming language').selectOption('python');
  await pasteEditor(vPage, 'name = input("Enter your name: ")\nprint(f"Hello, {name}")\n');
  await vPage.getByRole('button', { name: 'Run', exact: true }).click();
  await vPage.locator('.xterm-rows').filter({ hasText: 'Enter your name:' }).waitFor({ timeout: 15000 });
  await vPage.waitForTimeout(200);
  await saveShot(vPage, 'execution-interactive-running-graphite-1440x900.png', { state: 'running-interactive', theme: 'graphite', viewport: '1440x900' });
  await vPage.getByRole('button', { name: 'Stop', exact: true }).click();
  await vPage.getByRole('status', { name: 'Execution status' }).filter({ hasText: 'Stopped' }).waitFor({ timeout: 10000 });

  await vPage.getByLabel('Programming language').selectOption('c');
  await pasteEditor(vPage, 'int main(void) { return undeclared_var; }\n');
  await vPage.getByRole('button', { name: 'Run', exact: true }).click();
  await vPage.getByRole('status', { name: 'Execution status' }).filter({ hasText: 'Build failed' }).waitFor({ timeout: 15000 });
  await vPage.getByRole('button', { name: 'Build log', exact: true }).click();
  await vPage.waitForTimeout(200);
  await saveShot(vPage, 'compilation-failure-graphite-1440x900.png', { state: 'compilation-failure', theme: 'graphite', viewport: '1440x900' });
  await setTheme(vPage, 'silver');
  await saveShot(vPage, 'compilation-failure-silver-1440x900.png', { state: 'compilation-failure', theme: 'silver', viewport: '1440x900' });
  await setTheme(vPage, 'graphite');

  const cPhaseSource = fs.readFileSync(path.join(REPO, 'examples/compiler_phases.c'), 'utf8');
  await pasteEditor(vPage, cPhaseSource);
  await vPage.getByRole('button', { name: 'Analyze', exact: true }).click();
  await vPage.getByRole('region', { name: 'C analysis' }).getByText('Analysis complete').waitFor({ timeout: 15000 });
  await vPage.getByRole('region', { name: 'C analysis' }).getByRole('button', { name: 'IR', exact: true }).click();
  await vPage.waitForTimeout(200);
  await saveShot(vPage, 'analysis-c-ir-graphite-1440x900.png', { state: 'compiler-analysis-c', theme: 'graphite', viewport: '1440x900' });
  await setTheme(vPage, 'silver');
  await saveShot(vPage, 'analysis-c-ir-silver-1440x900.png', { state: 'compiler-analysis-c', theme: 'silver', viewport: '1440x900' });
  await setTheme(vPage, 'graphite');

  await vPage.getByRole('button', { name: 'Projects', exact: true }).click();
  await vPage.getByRole('button', { name: 'Project actions', exact: true }).click();
  await vPage.getByRole('menuitem', { name: 'Reset Workspace', exact: true }).click();
  const resetDlg = vPage.getByRole('dialog', { name: 'Reset Workspace' });
  await resetDlg.getByRole('radio', { name: 'Restore sample files' }).check();
  await resetDlg.getByRole('button', { name: 'Reset Workspace', exact: true }).click();
  await vPage.waitForTimeout(300);

  for (const theme of ['graphite', 'silver']) {
    await setTheme(vPage, theme);
    for (const vp of viewports) {
      await vPage.setViewportSize({ width: vp.width, height: vp.height });
      await vPage.waitForTimeout(200);
      await saveShot(vPage, `projects-${theme}-${vp.name}.png`, { state: 'projects-workspace', theme, viewport: vp.name });
      result.layoutChecks[`projects-${theme}-${vp.name}`] = await checkToolbarOverlap(vPage);
    }
  }

  await vPage.setViewportSize({ width: 1440, height: 900 });
  await setTheme(vPage, 'graphite');
  await vPage.getByRole('button', { name: 'View', exact: true }).click();
  await vPage.waitForTimeout(150);
  await saveShot(vPage, 'menu-view-graphite-1440x900.png', { state: 'menu-view', theme: 'graphite', viewport: '1440x900' });
  await vPage.keyboard.press('Escape');

  await vPage.getByRole('button', { name: 'Actions for main.c', exact: true }).click();
  await vPage.waitForTimeout(150);
  await saveShot(vPage, 'menu-file-graphite-1440x900.png', { state: 'menu-file', theme: 'graphite', viewport: '1440x900' });
  await vPage.keyboard.press('Escape');

  await vPage.getByRole('button', { name: 'Project actions', exact: true }).click();
  await vPage.getByRole('menuitem', { name: 'New File', exact: true }).click();
  await vPage.waitForTimeout(150);
  await saveShot(vPage, 'dialog-newfile-graphite-1440x900.png', { state: 'dialog-newfile', theme: 'graphite', viewport: '1440x900' });
  await vPage.keyboard.press('Escape');

  await vPage.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
  await vPage.keyboard.press('Control+p');
  await vPage.waitForTimeout(150);
  await saveShot(vPage, 'dialog-quickopen-graphite-1440x900.png', { state: 'dialog-quickopen', theme: 'graphite', viewport: '1440x900' });
  await vPage.keyboard.press('Escape');

  await saveShot(vPage, 'editor-preferences-graphite-1440x900.png', { state: 'editor-preferences', theme: 'graphite', viewport: '1440x900' });

  await vPage.getByRole('button', { name: 'View', exact: true }).click();
  await vPage.getByRole('button', { name: 'Design system', exact: true }).click();
  await vPage.waitForTimeout(200);
  await saveShot(vPage, 'component-preview-graphite-1440x900.png', { state: 'component-preview', theme: 'graphite', viewport: '1440x900' });
  await setTheme(vPage, 'silver');
  await saveShot(vPage, 'component-preview-silver-1440x900.png', { state: 'component-preview', theme: 'silver', viewport: '1440x900' });
  await visualCtx.close();

  // 2A. Startup (Cold & Warm)
  const coldSamples = { fcp: [], dcl: [], editorReady: [], cls: [], jsTransfer: [], jsDecoded: [] };
  for (let i = 0; i < SAMPLES; i++) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    await p.addInitScript(() => {
      window.__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput) window.__cls += entry.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const tNav = performance.now();
    await p.goto(URL_MAIN, { waitUntil: 'load' });
    await p.locator('.source-editor-host .view-line').first().waitFor({ state: 'visible' });
    await p.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
    await p.keyboard.type('x');
    await p.locator('.source-editor-host .view-lines').filter({ hasText: 'x' }).waitFor({ timeout: 5000 });
    const editorReadyMs = performance.now() - tNav;
    const metrics = await p.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const fcp = performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint');
      const jsResources = performance.getEntriesByType('resource').filter((r) => r.name.endsWith('.js'));
      return {
        dcl: nav?.domContentLoadedEventEnd ?? 0,
        fcp: fcp?.startTime ?? 0,
        cls: window.__cls ?? 0,
        jsTransfer: jsResources.reduce((s, r) => s + r.transferSize, 0),
        jsDecoded: jsResources.reduce((s, r) => s + r.decodedBodySize, 0),
      };
    });
    coldSamples.fcp.push(metrics.fcp);
    coldSamples.dcl.push(metrics.dcl);
    coldSamples.editorReady.push(editorReadyMs);
    coldSamples.cls.push(metrics.cls);
    coldSamples.jsTransfer.push(metrics.jsTransfer);
    coldSamples.jsDecoded.push(metrics.jsDecoded);
    await ctx.close();
  }

  const warmSamples = { fcp: [], dcl: [], editorReady: [], cls: [] };
  const warmCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const warmPage = await warmCtx.newPage();
  await warmPage.goto(URL_MAIN, { waitUntil: 'networkidle' });
  await warmPage.locator('.source-editor-host .view-line').first().waitFor({ state: 'visible' });
  for (let i = 0; i < SAMPLES; i++) {
    await warmPage.addInitScript(() => {
      window.__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput) window.__cls += entry.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const marker = `w${i}z`;
    const tNav = performance.now();
    await warmPage.reload({ waitUntil: 'load' });
    await warmPage.locator('.source-editor-host .view-line').first().waitFor({ state: 'visible' });
    await warmPage.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
    await warmPage.keyboard.type(marker);
    await warmPage.locator('.source-editor-host .view-lines').filter({ hasText: marker }).waitFor({ timeout: 5000 });
    const editorReadyMs = performance.now() - tNav;
    const metrics = await warmPage.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const fcp = performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint');
      return { dcl: nav?.domContentLoadedEventEnd ?? 0, fcp: fcp?.startTime ?? 0, cls: window.__cls ?? 0 };
    });
    warmSamples.fcp.push(metrics.fcp);
    warmSamples.dcl.push(metrics.dcl);
    warmSamples.editorReady.push(editorReadyMs);
    warmSamples.cls.push(metrics.cls);
  }
  await warmCtx.close();

  result.performance.startup = {
    cold: {
      fcpMs: stats(coldSamples.fcp),
      dclMs: stats(coldSamples.dcl),
      editorReadyMs: stats(coldSamples.editorReady),
      cls: stats(coldSamples.cls),
      initialJsTransferBytes: stats(coldSamples.jsTransfer),
      initialJsDecodedBytes: stats(coldSamples.jsDecoded),
    },
    warm: {
      fcpMs: stats(warmSamples.fcp),
      dclMs: stats(warmSamples.dcl),
      editorReadyMs: stats(warmSamples.editorReady),
      cls: stats(warmSamples.cls),
    },
  };

  // 2B. Editor typing (12-line vs 500-line, inspector hidden vs visible)
  async function measureTyping(mode, fileLines) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Performance.enable');
    await p.goto(URL_MAIN, { waitUntil: 'networkidle' });
    await p.locator('.source-editor-host .view-line').first().waitFor({ state: 'visible' });
    if (mode === 'projects') {
      await p.getByRole('button', { name: 'Projects', exact: true }).click();
      await p.getByRole('button', { name: 'Project actions', exact: true }).click();
      await p.getByRole('menuitem', { name: 'Reset Workspace', exact: true }).click();
      const dlg = p.getByRole('dialog', { name: 'Reset Workspace' });
      await dlg.getByRole('radio', { name: 'Restore sample files' }).check();
      await dlg.getByRole('button', { name: 'Reset Workspace', exact: true }).click();
      await p.waitForTimeout(250);
    }
    const baseSource = Array.from({ length: fileLines }, (_, i) => `int v_${i} = ${i};`).join('\n') + '\nint main(void) { return 0; }\n';
    await pasteEditor(p, baseSource);
    await p.waitForTimeout(250);

    const outMuts = [];
    const inspMuts = [];
    const scriptMs = [];
    const layoutCounts = [];
    const recalcCounts = [];
    const charLatencyMs = [];
    const longTaskCounts = [];
    const maxLongTaskMs = [];
    let breakdown = null;

    for (let s = 0; s < SAMPLES; s++) {
      await p.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
      await p.evaluate(() => {
        window.__mutBreakdown = {};
        window.__outMut = 0;
        window.__inspMut = 0;
        window.__longTasks = [];
        try {
          window.__lto = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) window.__longTasks.push(entry.duration);
          });
          window.__lto.observe({ type: 'longtask', buffered: false });
        } catch {}
        const insp = document.querySelector('#workspace-inspector');
        window.__mo = new MutationObserver((list) => {
          for (const m of list) {
            const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
            if (el?.closest?.('.monaco-editor')) continue;
            window.__outMut++;
            if (insp?.contains(m.target)) window.__inspMut++;
            const region = el?.closest?.('[id], header, aside, section, nav');
            const regionLabel = region
              ? (region.id ? `#${region.id}` : `${region.tagName}.${(typeof region.className === 'string' ? region.className.split(' ')[0] : '')}`)
              : 'root';
            const cls = el?.className && typeof el.className === 'string' ? el.className.split(' ')[0] : '';
            const key = `${regionLabel} > ${el?.tagName || 'TEXT'}${cls ? '.' + cls : ''}[${m.type}${m.attributeName ? ':' + m.attributeName : ''}]`;
            window.__mutBreakdown[key] = (window.__mutBreakdown[key] || 0) + 1;
          }
        });
        window.__mo.observe(document.querySelector('#root'), { childList: true, subtree: true, characterData: true, attributes: true });
      });

      const before = await getCdpMetrics(cdp);
      const t0 = performance.now();
      await p.keyboard.type('/*01234567890123456789012345*/', { delay: 12 });
      const elapsed = performance.now() - t0;
      const after = await getCdpMetrics(cdp);
      const d = diffCdp(before, after);
      const m = await p.evaluate(() => {
        window.__mo.disconnect();
        window.__lto?.disconnect?.();
        return {
          out: window.__outMut,
          insp: window.__inspMut,
          breakdown: window.__mutBreakdown,
          longTasks: window.__longTasks,
        };
      });
      outMuts.push(m.out);
      inspMuts.push(m.insp);
      scriptMs.push(d.scriptDurationMs);
      layoutCounts.push(d.layoutCount);
      recalcCounts.push(d.recalcStyleCount);
      charLatencyMs.push(elapsed / 30);
      longTaskCounts.push(m.longTasks.length);
      maxLongTaskMs.push(m.longTasks.length ? Math.max(...m.longTasks) : 0);
      if (s === 0) breakdown = m.breakdown;
    }
    await ctx.close();
    return {
      outsideMonacoMutations: stats(outMuts),
      inspectorMutations: stats(inspMuts),
      cdpScriptDurationMs: stats(scriptMs),
      cdpLayoutCount: stats(layoutCounts),
      cdpRecalcStyleCount: stats(recalcCounts),
      longTaskCount: stats(longTaskCounts),
      maxLongTaskMs: stats(maxLongTaskMs),
      avgMsPerTypedCharWith12msDelay: stats(charLatencyMs),
      sample0MutationBreakdown: breakdown,
    };
  }

  result.performance.editor = {
    quickRun12LinesInspectorHidden: await measureTyping('quick', 12),
    quickRun500LinesInspectorHidden: await measureTyping('quick', 500),
    projects12LinesInspectorVisible: await measureTyping('projects', 12),
    projects500LinesInspectorVisible: await measureTyping('projects', 500),
  };

  // 2C. Splitter drag (5 repeated 25-step drags)
  const splitCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const sPage = await splitCtx.newPage();
  const sCdp = await splitCtx.newCDPSession(sPage);
  await sCdp.send('Performance.enable');
  await sPage.addInitScript(() => {
    window.__lsWrites = [];
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (this === window.localStorage) window.__lsWrites.push(k);
      return orig.call(this, k, v);
    };
  });
  await sPage.goto(URL_MAIN, { waitUntil: 'networkidle' });
  await sPage.getByRole('button', { name: 'Projects', exact: true }).click();
  await sPage.getByRole('button', { name: 'Project actions', exact: true }).click();
  await sPage.getByRole('menuitem', { name: 'Reset Workspace', exact: true }).click();
  const sReset = sPage.getByRole('dialog', { name: 'Reset Workspace' });
  await sReset.getByRole('radio', { name: 'Restore sample files' }).check();
  await sReset.getByRole('button', { name: 'Reset Workspace', exact: true }).click();
  await sPage.waitForTimeout(250);

  const splitWrites = [];
  const splitFrameP95 = [];
  const splitFrameMax = [];
  const splitScriptMs = [];
  const splitLayouts = [];
  const splitEditorTracked = [];
  for (let i = 0; i < SAMPLES; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const box = await sPage.locator('.splitter-navigator').boundingBox();
    const editorBefore = (await sPage.locator('.source-editor-host').boundingBox()).width;
    await sPage.evaluate(() => {
      window.__lsWrites = [];
      window.__deltas = [];
      window.__runRaf = true;
      let prev = performance.now();
      const tick = (now) => {
        if (!window.__runRaf) return;
        window.__deltas.push(now - prev);
        prev = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const before = await getCdpMetrics(sCdp);
    const sx = box.x + box.width / 2;
    const sy = box.y + box.height / 2;
    await sPage.mouse.move(sx, sy);
    await sPage.mouse.down();
    for (let step = 1; step <= 25; step++) {
      await sPage.mouse.move(sx + dir * step * 3, sy);
      await sPage.waitForTimeout(16);
    }
    await sPage.mouse.up();
    await sPage.waitForTimeout(50);
    const after = await getCdpMetrics(sCdp);
    const d = diffCdp(before, after);
    const editorAfter = (await sPage.locator('.source-editor-host').boundingBox()).width;
    const dragInfo = await sPage.evaluate(() => {
      window.__runRaf = false;
      const deltas = window.__deltas.slice(1).sort((a, b) => a - b);
      const p95 = deltas.length ? deltas[Math.min(deltas.length - 1, Math.ceil(deltas.length * 0.95) - 1)] : 0;
      return {
        writes: window.__lsWrites.filter((k) => k === 'arclis.layout').length,
        p95,
        max: deltas.at(-1) || 0,
      };
    });
    splitWrites.push(dragInfo.writes);
    splitFrameP95.push(dragInfo.p95);
    splitFrameMax.push(dragInfo.max);
    splitScriptMs.push(d.scriptDurationMs);
    splitLayouts.push(d.layoutCount);
    splitEditorTracked.push(Math.round(Math.abs(editorAfter - editorBefore)));
  }
  await splitCtx.close();

  result.performance.splitter = {
    pointerMoveStepsPerSample: 25,
    localStorageLayoutWrites: stats(splitWrites),
    frameDeltaP95Ms: stats(splitFrameP95),
    frameDeltaMaxMs: stats(splitFrameMax),
    cdpScriptDurationMs: stats(splitScriptMs),
    cdpLayoutCount: stats(splitLayouts),
    editorWidthDeltaPx: stats(splitEditorTracked),
  };

  // 2D. Terminal streaming (5 synthetic 500-chunk bursts + bounded real Docker run)
  const termSynthScriptMs = [];
  const termSynthOutsideMuts = [];
  const termSynthTotalMs = [];
  const termSynthOrderOk = [];
  let clearPreservesXterm = null;

  for (let i = 0; i < SAMPLES; i++) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Performance.enable');
    const id = 'a'.repeat(24);
    const token = 'b'.repeat(43);
    await p.route('**/api/v1/executions/', (route) => route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id, owner_token: token, websocket_path: `/ws/executions/${id}/`, expires_in: 30 }),
    }));
    await p.addInitScript((targetId) => {
      const NativeWS = window.WebSocket;
      class SyntheticBurstSocket extends EventTarget {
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
            const emit = (obj) => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(obj) }));
            emit({ type: 'status', state: 'RUNNING' });
            for (let n = 1; n <= 500; n++) {
              emit({ type: 'stdout', data: `stream-line-${String(n).padStart(4, '0')}\n` });
            }
            emit({ type: 'result', state: 'COMPLETED', exit_code: 0, execution_time_ms: 42, message: '' });
            this.readyState = 3;
          }, 30);
        }
        send() {}
        close() { this.readyState = 3; }
      }
      SyntheticBurstSocket.CONNECTING = 0;
      SyntheticBurstSocket.OPEN = 1;
      SyntheticBurstSocket.CLOSING = 2;
      SyntheticBurstSocket.CLOSED = 3;
      window.WebSocket = SyntheticBurstSocket;
    }, id);

    await p.goto(URL_MAIN, { waitUntil: 'networkidle' });
    await p.locator('.source-editor-host .view-line').first().waitFor({ state: 'visible' });
    await pasteEditor(p, 'int main(void) { return 0; }\n');

    await p.evaluate(() => {
      window.__outsideDebugMut = 0;
      const dbg = document.querySelector('#workspace-debug');
      window.__tmo = new MutationObserver((list) => {
        for (const m of list) {
          if (dbg && dbg.contains(m.target)) continue;
          window.__outsideDebugMut++;
        }
      });
      window.__tmo.observe(document.querySelector('#root'), { childList: true, subtree: true, characterData: true, attributes: true });
    });

    const before = await getCdpMetrics(cdp);
    const t0 = performance.now();
    await p.getByRole('button', { name: 'Run', exact: true }).click();
    await p.getByRole('status', { name: 'Execution status' }).filter({ hasText: 'Completed' }).waitFor({ timeout: 15000 });
    await p.locator('.xterm-rows').filter({ hasText: 'stream-line-0500' }).waitFor({ timeout: 15000 });
    const elapsed = performance.now() - t0;
    const after = await getCdpMetrics(cdp);
    const d = diffCdp(before, after);

    const info = await p.evaluate(() => {
      window.__tmo.disconnect();
      const rows = document.querySelector('.xterm-rows')?.textContent || '';
      return {
        outsideDebugMut: window.__outsideDebugMut,
        hasEnd: rows.includes('stream-line-0500'),
        xtermExists: Boolean(document.querySelector('.xterm')),
      };
    });
    if (i === 0) {
      await p.evaluate(() => { window.__xtermBeforeClear = document.querySelector('.xterm'); });
      await p.getByRole('button', { name: 'Clear console', exact: true }).click();
      await p.waitForTimeout(100);
      clearPreservesXterm = await p.evaluate(
        () => Boolean(document.querySelector('.xterm')) && document.querySelector('.xterm') === window.__xtermBeforeClear,
      );
    }
    termSynthScriptMs.push(d.scriptDurationMs);
    termSynthOutsideMuts.push(info.outsideDebugMut);
    termSynthTotalMs.push(elapsed);
    termSynthOrderOk.push(info.hasEnd);
    await ctx.close();
  }

  const realTermCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const rtPage = await realTermCtx.newPage();
  await rtPage.goto(URL_MAIN, { waitUntil: 'networkidle' });
  await rtPage.getByLabel('Programming language').selectOption('python');
  await pasteEditor(rtPage, 'for i in range(1, 201):\n    print(f"real-line-{i}")\nval = input("ack? ")\nprint("got:", val)\n');
  const rtStart = performance.now();
  await rtPage.getByRole('button', { name: 'Run', exact: true }).click();
  await rtPage.locator('.xterm-rows').filter({ hasText: 'ack?' }).waitFor({ timeout: 15000 });
  const rtPromptMs = performance.now() - rtStart;
  await rtPage.locator('.xterm-screen').click({ position: { x: 6, y: 8 } });
  await rtPage.keyboard.type('ok');
  await rtPage.keyboard.press('Enter');
  await rtPage.locator('.xterm-rows').filter({ hasText: 'got: ok' }).waitFor({ timeout: 10000 });
  await rtPage.getByRole('status', { name: 'Execution status' }).filter({ hasText: 'Completed' }).waitFor({ timeout: 10000 });
  const rtTotalMs = performance.now() - rtStart;
  await realTermCtx.close();

  result.performance.terminal = {
    synthetic500Chunks: {
      totalMs: stats(termSynthTotalMs),
      cdpScriptDurationMs: stats(termSynthScriptMs),
      outsideDebugMutations: stats(termSynthOutsideMuts),
      allOrdered: termSynthOrderOk.every(Boolean),
    },
    clearConsolePreservesXtermInstance: clearPreservesXterm,
    realDocker200LinesPlusInteractive: {
      timeToPromptMs: Math.round(rtPromptMs),
      totalRunMs: Math.round(rtTotalMs),
    },
  };

  // 2E. Analysis (5 repeated runs on bounded larger C file + stale invalidation)
  const bigC = [
    'int helper(int a, int b) {',
    '    int acc = 0;',
    ...Array.from({ length: 40 }, (_, i) => `    if (a > ${i}) { acc = acc + b + ${i}; } else { acc = acc - 1; }`),
    '    return acc;',
    '}',
    'int main(void) {',
    '    int total = 0;',
    '    int i = 0;',
    '    while (i < 10) { total = total + helper(i, i + 1); i = i + 1; }',
    '    return total;',
    '}',
  ].join('\n') + '\n';

  const anCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const anPage = await anCtx.newPage();
  const anCdp = await anCtx.newCDPSession(anPage);
  await anCdp.send('Performance.enable');
  await anPage.goto(URL_MAIN, { waitUntil: 'networkidle' });
  await anPage.locator('.source-editor-host .view-line').first().waitFor({ state: 'visible' });
  await pasteEditor(anPage, bigC);

  const anRoundTrip = [];
  const anSwitchAllTabs = [];
  const anStaleMs = [];
  let anSummary = null;
  for (let i = 0; i < SAMPLES; i++) {
    const t0 = performance.now();
    await anPage.getByRole('button', { name: 'Analyze', exact: true }).click();
    const panel = anPage.getByRole('region', { name: 'C analysis' });
    await panel.getByText('Analysis complete').waitFor({ timeout: 15000 });
    anRoundTrip.push(performance.now() - t0);

    const tTabs = performance.now();
    await panel.getByRole('button', { name: 'AST', exact: true }).click();
    await panel.getByRole('button', { name: 'Expand FunctionDeclaration' }).first().click();
    await panel.getByRole('button', { name: 'Symbols', exact: true }).click();
    await panel.getByRole('button', { name: 'IR', exact: true }).click();
    await panel.getByRole('button', { name: 'Tokens', exact: true }).click();
    anSwitchAllTabs.push(performance.now() - tTabs);

    if (i === 0) {
      anSummary = await panel.locator('.analysis-pages').textContent().catch(() => '1 page');
    }

    const tEdit = performance.now();
    await anPage.locator('.source-editor-host .monaco-editor').click({ position: { x: 80, y: 40 } });
    await anPage.keyboard.type(' ');
    await panel.getByText(/Results are stale/).waitFor({ timeout: 5000 });
    anStaleMs.push(performance.now() - tEdit);
    await anPage.keyboard.press('Backspace');
  }
  await anCtx.close();

  result.performance.analysis = {
    sourceLines: bigC.split('\n').length,
    tokenPagesLabel: anSummary,
    analyzeRoundTripMs: stats(anRoundTrip),
    switchAll5ViewsAndExpandAstMs: stats(anSwitchAllTabs),
    staleInvalidationMs: stats(anStaleMs),
  };
} finally {
  await browser.close();
}

const reportPath = path.join(OUT_ROOT, 'n01a_baseline_report.json');
fs.writeFileSync(reportPath, JSON.stringify(result, null, 2));
console.log('BASELINE_COMPLETE:', reportPath);
console.log('SCREENSHOT_COUNT:', result.screenshots.length);
