// Captures the landing page and README images from the real app, so they cannot go stale:
//   landing-assets/img/demo-<id>-<theme>.webp                       (the panes of app.html?demo=<id>&embed=1 at 1216×700 @2x)
//   landing-assets/img/demo-<id>-<theme>-phone.webp                 (one focused pane of the same demo, for screens under 1024 px)
//   landing-assets/img/live-device-<theme>.webp                     (the built-in Simulated VNA, measuring)
//   landing-assets/img/live-device-<theme>-moving.webp              (the same as a loop; needs ffmpeg on the PATH)
//   landing-assets/img/export-pane1.svg                            (Pane 1 settings › Download SVG)
//   landing-assets/img/export-pane1.tex                            (Pane 1 settings › Copy as LaTeX)
//   docs/images/mergen-scope-workspace.png                         (app.html?demo=vna, 1440×900)
//   docs/images/demo-{eye,s-matrix,spectrum,scope,antenna}.png     (all other demos, 1440×900)
// Run with `npm run capture:landing`. It starts its own dev server unless CAPTURE_BASE points at one.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const outDir = resolve(root, 'landing-assets/img');
const docsImgDir = resolve(root, 'docs/images');
const readmeImg = resolve(docsImgDir, 'mergen-scope-workspace.png');
const port = Number(process.env.CAPTURE_PORT ?? 5199);
const base = process.env.CAPTURE_BASE ?? `http://127.0.0.1:${port}`;

async function waitFor(url, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ }
    await new Promise(done => setTimeout(done, 300));
  }
  throw new Error(`Dev server did not answer at ${url}`);
}

let server = null;
let browser = null;
if (!process.env.CAPTURE_BASE) {
  const vite = fileURLToPath(new URL('bin/vite.js', import.meta.resolve('vite/package.json')));
  server = spawn(process.execPath, [vite, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: root, stdio: 'ignore' });
}

/** Open the VNA demo and wait until every pane has drawn and the fonts are in. */
async function openDemo(page, query) {
  await page.goto(`${base}/app.html?${query}`);
  const panes = page.locator('[data-testid^="chart-pane-pane-"]');
  await panes.nth(0).locator('.recharts-line').first().waitFor();
  await panes.nth(1).getByTestId('smith-pane').waitFor();
  await panes.nth(2).locator('.recharts-line').first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(800);
}

/** Playwright writes PNG or JPEG only; Chromium's canvas encoder makes the WebP, so no image library is needed. */
async function toWebp(page, png, quality) {
  const dataUrl = await page.evaluate(async ({ src, q }) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/webp', q);
  }, { src: `data:image/png;base64,${png.toString('base64')}`, q: quality });
  if (!dataUrl.startsWith('data:image/webp')) throw new Error('This browser did not encode WebP');
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
}

/** The six landing demos: when each has drawn, and which pane (0-based) the phone picture shows. No pane = the whole grid. */
const DEMOS = [
  { id: 'vna', ready: '.recharts-line', count: 2, phonePane: 0 },
  { id: 'eye', ready: '[data-testid="eye-pane"][data-eye-ready="true"]', count: 1, phonePane: 2 },
  { id: 's-matrix', ready: '.recharts-line', count: 16 },
  { id: 'spectrum', ready: '.recharts-line', count: 1, phonePane: 0 },
  { id: 'scope', ready: '.recharts-line', count: 2, phonePane: 1 },
  { id: 'antenna', ready: '.polar-pane svg', count: 1, phonePane: 0 },
];
// Slow enough to watch: the app draws such a sweep from left to right over the previous one.
const SWEEP_SECONDS = 4;
const LOOP_SWEEPS = 2;
const PANES = '[data-testid^="chart-pane-pane-"], [data-testid^="results-pane-"]';
// Embed mode hides toasts already; this makes sure none is caught mid-fade. The version would date the picture.
const CAPTURE_CSS = '.ui-toast-host, .footer-version { display: none !important; }';

/** The box around every visible match. */
function clipOf(page, selector) {
  return page.locator(selector).evaluateAll(nodes => {
    const boxes = nodes.map(node => node.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0);
    const x = Math.min(...boxes.map(box => box.left)), y = Math.min(...boxes.map(box => box.top));
    return { x, y, width: Math.max(...boxes.map(box => box.right)) - x, height: Math.max(...boxes.map(box => box.bottom)) - y };
  });
}

/** The left panel with the device card, beside its live traces. The simulated device exists in the dev server only. */
async function captureDevice(theme) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: 1.5, colorScheme: theme });
  await context.addInitScript(value => {
    localStorage.setItem('mergen-theme-preference', value);
    localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-vna': true }));
  }, theme);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${base}/app.html`);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('menuitem', { name: /Simulated VNA/ }).click();
  const device = page.getByRole('region', { name: 'Device' });
  await device.getByRole('button', { name: 'Read', exact: true }).click();
  await page.locator('.recharts-line').nth(1).waitFor({ state: 'attached' });
  await device.getByRole('button', { name: 'Sweep time', exact: true }).click();
  const sweepTime = device.getByRole('textbox', { name: 'Sweep time', exact: true });
  await sweepTime.fill(String(SWEEP_SECONDS));
  await sweepTime.press('Enter');
  await device.getByRole('button', { name: 'Continuous', exact: true }).click();
  await device.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await page.addStyleTag({ content: CAPTURE_CSS });
  await page.mouse.move(0, 0);
  const clip = await clipOf(page, `aside.lp, ${PANES}`);
  const sweeps = async () => Number(/Sweeps\s+(\d+)/.exec(await device.innerText())?.[1] ?? 0);
  const photograph = () => page.screenshot({ type: 'png', clip });
  const first = await sweeps() + 1;
  while (await sweeps() < first) await page.waitForTimeout(20);

  // Real time: every picture is shown for as long as it took until the next one.
  const frames = mkdtempSync(join(tmpdir(), 'mergen-landing-'));
  try {
    const taken = [];
    while (await sweeps() < first + LOOP_SWEEPS) {
      const at = Date.now();
      const name = `${String(taken.length).padStart(3, '0')}.png`;
      const png = await photograph();
      writeFileSync(join(frames, name), png);
      taken.push({ at, name, png });
      await page.waitForTimeout(Math.max(0, 70 - (Date.now() - at)));
    }
    const end = Date.now();
    writeFileSync(join(frames, 'list.txt'), taken.map(({ at, name }, index) => `file '${name}'\nduration ${((taken[index + 1]?.at ?? end) - at) / 1000}\n`).join(''));
    // The still picture is one of these, late in a sweep.
    const still = resolve(outDir, `live-device-${theme}.webp`);
    writeFileSync(still, await toWebp(page, taken[Math.floor(taken.length * 0.36)].png, 0.82));
    console.log(`wrote ${still}`);
    const moving = resolve(outDir, `live-device-${theme}-moving.webp`);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-i', join(frames, 'list.txt'), '-fps_mode', 'vfr',
      '-c:v', 'libwebp_anim', '-quality', '75', '-compression_level', '6', '-loop', '0', moving]);
    console.log(`wrote ${moving} (${taken.length} pictures in ${(end - taken[0].at) / 1000} s)`);
  } finally { rmSync(frames, { recursive: true, force: true }); }
  await context.close();
}

// The live examples hide the same controls (PLOTS_ONLY_CSS in landing-assets/landing.js), so picture and plots match.
const READ_ONLY_CSS = '.ph .ptc, .ph-link, .ph-samples, .ph-settings, .ph-close, .ph-source-group, .smith-range, .smith-step { display: none !important; }';

async function captureDemo(demo, theme) {
  const shoot = async (viewport, name, pane) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme });
    await context.addInitScript(value => { try { localStorage.setItem('mergen-theme-preference', value); } catch { /* ignore */ } }, theme);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(`${base}/app.html?demo=${demo.id}&embed=1`);
    await page.locator(demo.ready).nth(demo.count - 1).waitFor({ state: 'attached' });
    await page.addStyleTag({ content: CAPTURE_CSS });
    await page.evaluate(() => document.fonts.ready);
    if (pane !== undefined) {
      const target = page.locator('[data-testid^="chart-pane-pane-"]').nth(pane);
      await target.locator('[data-testid^="chart-pane-header-"]').click({ position: { x: 12, y: 12 } });
      await page.getByRole('button', { name: 'Focus', exact: true }).click();
    }
    await page.addStyleTag({ content: READ_ONLY_CSS });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(1200);
    // Only the panes: with its toolbar, the picture was mistaken for the app itself.
    const clip = await clipOf(page, PANES);
    const file = resolve(outDir, `${name}.webp`);
    writeFileSync(file, await toWebp(page, await page.screenshot({ type: 'png', clip }), 0.82));
    console.log(`wrote ${file}`);
    await context.close();
  };
  await shoot({ width: 1216, height: 700 }, `demo-${demo.id}-${theme}`);
  await shoot(demo.phonePane === undefined ? { width: 860, height: 700 } : { width: 500, height: 520 }, `demo-${demo.id}-${theme}-phone`, demo.phonePane);
}

async function openPaneSettings(page) {
  await page.getByTestId('chart-pane-header-pane-1').getByTitle('Pane settings').click();
  return page.locator('.ui-popover').filter({ has: page.getByRole('button', { name: 'Download SVG', exact: true }) });
}

/** The export figure: S11 and S21 of the demo filter around its passband, without markers, so it stays readable in one column. */
async function captureExport(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${base}/app.html`);
  await page.getByTestId('app-open-input').setInputFiles(resolve(root, 'demo-assets/vna/ZX75BP-1450.s2p'));
  await page.locator('.recharts-line').nth(1).waitFor({ state: 'attached' });
  for (const name of ['S11', 'S21']) {
    await page.getByRole('button', { name: `Settings of ZX75BP-1450.s2p ${name} magnitude-db` }).click();
    await page.locator('.ui-popover').getByText('Rename', { exact: true }).click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
  }
  await page.locator('.ph-scale').first().click();
  for (const [name, value] of [['X min', '1 GHz'], ['X max', '2 GHz'], ['Y min', '-60'], ['Y max', '10']]) {
    await page.getByRole('button', { name, exact: true }).click();
    const field = page.getByRole('textbox', { name, exact: true });
    await field.fill(value);
    await field.press('Enter');
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);

  const settings = await openPaneSettings(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    settings.getByRole('button', { name: 'Download SVG', exact: true }).click(),
  ]);
  const svg = await readFile(await download.path(), 'utf8');
  if (!svg.includes('<svg')) throw new Error('Download SVG did not produce an SVG file');
  writeFileSync(resolve(outDir, 'export-pane1.svg'), svg, 'utf8');
  console.log('wrote export-pane1.svg');

  if (!(await settings.isVisible())) await openPaneSettings(page);
  await settings.getByRole('button', { name: 'Copy as LaTeX', exact: true }).click();
  await page.locator('.ui-toast').filter({ hasText: 'copied as LaTeX' }).waitFor();
  const tex = await page.evaluate(() => navigator.clipboard.readText());
  if (!tex.includes('\\begin{tikzpicture}')) throw new Error('Copy as LaTeX did not produce a TikZ figure');
  writeFileSync(resolve(outDir, 'export-pane1.tex'), tex.replace(/\r\n/g, '\n'), 'utf8');
  console.log('wrote export-pane1.tex');
  await page.close();
}

try {
  await waitFor(`${base}/app.html`, 60_000);
  mkdirSync(outDir, { recursive: true });
  browser = await chromium.launch();

  // Landing pictures: every demo in both themes, three pages at a time.
  const jobs = DEMOS.flatMap(demo => ['light', 'dark'].map(theme => ({ demo, theme })));
  // One at a time, so the pictures come at an even pace.
  for (const theme of ['light', 'dark']) await captureDevice(theme);
  await Promise.all([0, 1, 2].map(async lane => {
    for (const { demo, theme } of jobs.filter((_, index) => index % 3 === lane)) await captureDemo(demo, theme);
  }));

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await context.addInitScript(() => {
    localStorage.setItem('mergen-theme-preference', 'light');
    localStorage.setItem('mergen-export-image-options', JSON.stringify({ size: 'ieee-1', dpi: 600, theme: 'print' }));
  });
  const page = await context.newPage();
  await openDemo(page, 'demo=vna');

  // Capture fresh workspace screenshot for README.md with the Analysis panel closed and no toasts.
  const closeAnalysisPanel = async (p) => {
    const btn = p.getByRole('button', { name: 'Analysis', exact: true });
    if (await btn.getAttribute('aria-pressed') === 'true' || (await p.locator('.right-panel, aside.analysis-panel').count()) > 0) {
      await btn.click();
      await p.waitForTimeout(350);
    }
  };
  await closeAnalysisPanel(page);
  const toastHide = await page.addStyleTag({ content: CAPTURE_CSS });
  const workspacePng = await page.screenshot({ type: 'png' });
  await toastHide.evaluate(el => el.remove());
  mkdirSync(docsImgDir, { recursive: true });
  writeFileSync(readmeImg, workspacePng);
  console.log(`wrote ${readmeImg}`);

  await captureExport(context);

  // Capture screenshots of the remaining 5 demos for README.md (same 1440×900 light theme, Analysis panel closed).
  const extraDemos = [
    {
      id: 'eye',
      wait: async (p) => {
        const panes = p.locator('[data-testid^="chart-pane-pane-"]');
        await panes.nth(0).locator('.recharts-line').first().waitFor();
        await panes.nth(1).locator('.recharts-line').first().waitFor();
        await p.locator('[data-testid="eye-pane"][data-eye-ready="true"]').waitFor({ timeout: 30_000 });
      },
    },
    {
      id: 's-matrix',
      wait: async (p) => {
        await p.locator('[data-testid^="chart-pane-pane-"]').nth(15).locator('.recharts-line').first().waitFor();
      },
    },
    {
      id: 'spectrum',
      wait: async (p) => {
        await p.locator('[data-testid^="chart-pane-pane-"]').nth(0).locator('.recharts-line').first().waitFor();
        await p.locator('[data-testid^="results-pane-"]').nth(1).waitFor();
      },
    },
    {
      id: 'scope',
      wait: async (p) => {
        const panes = p.locator('[data-testid^="chart-pane-pane-"]');
        await panes.nth(0).locator('.recharts-line').first().waitFor();
        await panes.nth(1).locator('.recharts-line').first().waitFor();
        await p.locator('[data-testid^="results-pane-"]').first().waitFor();
      },
    },
    {
      id: 'antenna',
      wait: async (p) => {
        await p.locator('.polar-pane svg').first().waitFor();
        await p.locator('[data-testid^="chart-pane-pane-"]').nth(1).locator('.recharts-line').first().waitFor();
        await p.getByTestId('smith-pane').waitFor();
      },
    },
  ];

  for (const demo of extraDemos) {
    const demoPage = await context.newPage();
    await demoPage.goto(`${base}/app.html?demo=${demo.id}`);
    await demo.wait(demoPage);
    await demoPage.evaluate(() => document.fonts.ready);
    await closeAnalysisPanel(demoPage);
    await demoPage.addStyleTag({ content: CAPTURE_CSS });
    await demoPage.mouse.move(0, 0);
    await demoPage.waitForTimeout(700);
    const outFile = resolve(docsImgDir, `demo-${demo.id}.png`);
    writeFileSync(outFile, await demoPage.screenshot({ type: 'png' }));
    console.log(`wrote ${outFile}`);
    await demoPage.close();
  }

} finally {
  server?.kill();
  await browser?.close();
}
