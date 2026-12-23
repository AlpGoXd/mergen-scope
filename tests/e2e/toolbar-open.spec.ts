import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { answerAppDialogIfShown } from './workspace-helpers';

test('Open in the toolbar opens data files and workspaces', async ({ page }) => {
  await page.goto('/app.html');
  const openFile = async (path: string) => {
    const chooser = page.waitForEvent('filechooser');
    await page.locator('.topbar-left').getByRole('button', { name: 'Open', exact: true }).click();
    await (await chooser).setFiles(path);
  };
  const rows = page.locator('[data-testid^="trace-row-"]');
  await expect(page.getByTestId('app-open-input')).toHaveAttribute('accept', /\.s2p.*\.json/);
  await openFile(resolve('test files/cascaded chain.s2p'));
  await expect(rows).toHaveCount(2);

  const download = page.waitForEvent('download');
  await page.locator('.topbar-left').getByRole('button', { name: 'Save', exact: true }).click();
  const saved = await (await download).path();
  const workspace = test.info().outputPath('saved.json');
  await writeFile(workspace, await readFile(saved));
  await page.reload();
  await expect(rows).toHaveCount(0);
  await openFile(workspace);
  await answerAppDialogIfShown(page, 'Replace', 500);
  await expect(rows).toHaveCount(2);
});

test('a line on a short capture shows its real time, and Capture stays put while measuring', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-oscilloscope': true })));
  await page.goto('/app.html');
  await page.locator('.devices-btn').click();
  await page.getByRole('menuitem', { name: /Simulated Oscilloscope/ }).click();
  const device = page.getByRole('group', { name: 'Simulated Oscilloscope', exact: true });
  await device.getByRole('button', { name: 'Read', exact: true }).click();
  const capture = device.getByRole('button', { name: 'Capture', exact: true });
  await expect(capture).toBeEnabled();
  const x = (await capture.boundingBox())?.x;
  await device.getByRole('button', { name: 'Continuous', exact: true }).click();
  await expect(device.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  expect((await capture.boundingBox())?.x).toBe(x);
  await device.getByRole('button', { name: 'Pause', exact: true }).click();

  const plot = await page.getByTestId('chart-plot-pane-1').boundingBox();
  if (!plot) throw new Error('Expected a chart.');
  await page.locator('button').filter({ hasText: /^V line$/ }).first().click();
  await page.mouse.click(plot.x + plot.width * 0.35, plot.y + plot.height / 2);
  await expect(page.getByTestId('ref-line-row-V1')).toContainText(/-\d+(\.\d+)? (us|µs|ms)/);
});
