import { expect, test } from '@playwright/test';
import { deviceData } from '../support/plugin-fixtures';
import { setGrid } from './pane-grid-helpers';

test('streams two devices side by side and moves each one\'s data to Files when it disconnects', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-vna': true, 'builtin-simulated-oscilloscope': true }));
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');

  const connectMenu = page.getByRole('menu', { name: 'Connect' });
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await connectMenu.getByRole('menuitem', { name: /Simulated VNA/ }).click();
  await page.getByRole('button', { name: 'Connect, Simulated VNA', exact: true }).click();
  await connectMenu.getByRole('menuitem', { name: /Simulated Oscilloscope/ }).click();
  await expect(page.getByRole('button', { name: 'Connect, 2 devices', exact: true })).toBeVisible();

  const devices = page.getByRole('region', { name: 'Devices', exact: true });
  const vna = devices.getByRole('group', { name: 'Simulated VNA', exact: true });
  const scope = devices.getByRole('group', { name: 'Simulated Oscilloscope', exact: true });
  await vna.getByRole('button', { name: 'Continuous', exact: true }).click();
  await scope.getByRole('button', { name: 'Continuous', exact: true }).click();
  await expect(vna.locator('.live-mark--live')).toHaveText('Live');
  await expect(scope.locator('.live-mark--live')).toHaveText('Live');
  await expect(vna.getByRole('button', { name: 'Matrix' })).toBeVisible();
  await expect(page.locator('.lp-file')).toHaveCount(2);
  await expect(devices.locator('.lp-file')).toHaveCount(2);

  // Pausing one leaves the other running, in its card and in its pane.
  await vna.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(vna.locator('.live-mark--paused')).toHaveText('Paused');
  const sweeps = vna.locator('[data-readout="sweeps"]');
  const stoppedAt = await sweeps.textContent();
  await expect(scope.locator('.live-mark--live')).toHaveText('Live');
  await expect(scope.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();

  await vna.getByRole('button', { name: 'Hide Simulated VNA settings' }).click();
  await expect(vna.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
  await expect(vna.getByRole('button', { name: 'Read', exact: true })).toBeVisible();
  await expect(sweeps).toHaveText(stoppedAt ?? '');

  await page.getByRole('button', { name: 'Connect, 2 devices, measuring', exact: true }).click();
  await connectMenu.getByRole('menuitem', { name: 'Disconnect Simulated VNA' }).click();
  await expect(vna).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove Simulated VNA.s2p' })).toBeVisible();
  await expect(deviceData(page, 'Simulated VNA.s2p')).toHaveCount(0);
  await expect(page.locator('[data-device-data] .live-mark--live')).toHaveText('Live');
});

test('keeps the live mark in the pane header down to a 4 × 4 grid', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-vna': true })));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('menuitem', { name: /Simulated VNA/ }).click();
  const device = page.getByRole('group', { name: 'Simulated VNA', exact: true });
  await device.getByRole('button', { name: 'Continuous', exact: true }).click();

  const header = page.getByTestId('chart-pane-header-pane-1');
  await expect(header.locator('.live-mark')).toHaveText('Live');
  await setGrid(page, 4, 4);
  const mark = header.getByRole('img', { name: 'Live', exact: true });
  await expect(mark).toHaveText('');
  const [tile, box] = [await mark.boundingBox(), await header.boundingBox()];
  expect(tile && box && tile.width >= 16 && tile.x + tile.width < box.x + box.width).toBe(true);
  await expect(page.getByTestId('chart-pane-header-pane-2').locator('.live-mark')).toHaveCount(0);

  await device.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(header.getByRole('img', { name: 'Paused', exact: true })).toBeVisible();
});
