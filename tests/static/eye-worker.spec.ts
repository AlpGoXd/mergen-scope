import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { addAnalysis } from '../e2e/analysis-helpers';
import { acceptImport } from '../e2e/import-helpers';
import { eyeSignal } from '../unit/eye-signal';

test('the standalone app builds and bins a long eye in its embedded classic worker', async ({ page }) => {
  const { time, value } = eyeSignal({ symbols: 10_100, samplesPerUI: 20, jitterUI: 0.03, noiseV: 0.025 });
  const rows = Array.from(time, (seconds, i) => `${seconds.toExponential(9)},${value[i]?.toFixed(7)}`);
  await page.goto(pathToFileURL(resolve('dist/app.html')).href);
  await page.getByTestId('app-open-input').setInputFiles({
    name: 'long-eye.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Time (s),CH1 (V)\n${rows.join('\n')}\n`),
  });
  await acceptImport(page);
  const workerStarted = page.waitForEvent('worker');
  await addAnalysis(page, 'Eye diagram');
  const worker = await workerStarted;
  expect(worker.url()).toMatch(/^blob:/);
  const pane = page.getByTestId('eye-pane');
  await expect(pane).toHaveAttribute('data-eye-ready', 'true');
  await expect.poll(() => pane.getByTestId('eye-density').evaluate((canvas: HTMLCanvasElement) => {
    if (!canvas.width || !canvas.height) return false;
    const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels?.some((value, index) => index % 4 === 3 && value > 0);
  })).toBe(true);
  expect(await worker.evaluate(() => typeof self.onmessage)).toBe('function');
});
