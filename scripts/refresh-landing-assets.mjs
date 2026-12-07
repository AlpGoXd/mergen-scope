// Captures the landing page and README images from the real app, so they cannot go stale:
//   landing-assets/img/app-embed-light.webp, app-embed-dark.webp  (app.html?demo=vna&embed=1, 1440×900 @2x)
//   landing-assets/img/export-pane1.svg                            (Pane 1 settings › Download SVG)
//   landing-assets/img/export-pane1.tex                            (Pane 1 settings › Copy as LaTeX)
//   docs/images/mergen-scope-workspace.png                         (app.html?demo=vna, 1440×900)
//   docs/images/demo-{eye,s-matrix,spectrum,scope,antenna}.png     (all other demos, 1440×900)
// Run with `npm run capture:landing`. It starts its own dev server unless CAPTURE_BASE points at one.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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

async function openPaneSettings(page) {
  await page.getByTestId('chart-pane-header-pane-1').getByTitle('Pane settings').click();
  return page.locator('.ui-popover').filter({ has: page.getByRole('button', { name: 'Download SVG', exact: true }) });
}

try {
  await waitFor(`${base}/app.html`, 60_000);
  mkdirSync(outDir, { recursive: true });
  browser = await chromium.launch();

  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: theme });
    await context.addInitScript(value => { try { localStorage.setItem('mergen-theme-preference', value); } catch { /* ignore */ } }, theme);
    const page = await context.newPage();
    await openDemo(page, 'demo=vna&embed=1');
    // Embed mode hides toasts already; this makes sure none is caught mid-fade.
    await page.addStyleTag({ content: '.ui-toast-host { display: none !important; }' });
    const png = await page.screenshot({ type: 'png' });
    const file = resolve(outDir, `app-embed-${theme}.webp`);
    writeFileSync(file, await toWebp(page, png, 0.85));
    console.log(`wrote ${file}`);
    await context.close();
  }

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
  const toastHide = await page.addStyleTag({ content: '.ui-toast-host { display: none !important; }' });
  const workspacePng = await page.screenshot({ type: 'png' });
  await toastHide.evaluate(el => el.remove());
  mkdirSync(docsImgDir, { recursive: true });
  writeFileSync(readmeImg, workspacePng);
  console.log(`wrote ${readmeImg}`);

  // Focus Pane 1 so the exported IEEE-column SVG has a clean publication aspect ratio instead of a 2x1 banner strip.
  await page.getByRole('button', { name: 'Focus', exact: true }).click();
  await page.waitForTimeout(300);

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
    await demoPage.addStyleTag({ content: '.ui-toast-host { display: none !important; }' });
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
