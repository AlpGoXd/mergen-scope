import { expect, test } from '@playwright/test';
import { deviceData } from '../support/plugin-fixtures';

test('streams two devices side by side and moves each one\'s data to Files when it disconnects', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-vna': true, 'builtin-simulated-oscilloscope': true }));
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');

  const connectMenu = page.getByRole('menu', { name: 'Connect' });
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await connectMenu.getByRole('menuitem', { name: /Simulated VNA/ }).click();
  await page.getByRole('button', { name: 'Simulated VNA', exact: true }).click();
  await connectMenu.getByRole('menuitem', { name: /Simulated Oscilloscope/ }).click();
  await expect(page.getByRole('button', { name: '2 devices', exact: true })).toBeVisible();

  const devices = page.getByRole('region', { name: 'Devices', exact: true });
  const vna = devices.getByRole('group', { name: 'Simulated VNA', exact: true });
  const scope = devices.getByRole('group', { name: 'Simulated Oscilloscope', exact: true });
  await vna.getByRole('button', { name: 'Continuous', exact: true }).click();
  await scope.getByRole('button', { name: 'Continuous', exact: true }).click();
  await expect(vna.locator('.lp-badge--live')).toHaveText('Live');
  await expect(scope.locator('.lp-badge--live')).toHaveText('Live');
  await expect(vna.getByRole('button', { name: 'Matrix' })).toBeVisible();
  await expect(page.locator('.lp-file')).toHaveCount(2);
  await expect(devices.locator('.lp-file')).toHaveCount(2);

  // Pausing one leaves the other running, in its card and in its pane.
  await vna.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(vna.locator('.lp-badge--paused')).toHaveText('Paused');
  const sweeps = vna.locator('[data-readout="sweeps"]');
  const stoppedAt = await sweeps.textContent();
  await expect(scope.locator('.lp-badge--live')).toHaveText('Live');
  await expect(scope.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();

  await vna.getByRole('button', { name: 'Hide Simulated VNA settings' }).click();
  await expect(vna.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
  await expect(vna.getByRole('button', { name: 'Read', exact: true })).toBeVisible();
  await expect(sweeps).toHaveText(stoppedAt ?? '');

  await page.getByRole('button', { name: '2 devices', exact: true }).click();
  await connectMenu.getByRole('menuitem', { name: 'Disconnect Simulated VNA' }).click();
  await expect(vna).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove Simulated VNA.s2p' })).toBeVisible();
  await expect(deviceData(page, 'Simulated VNA.s2p')).toHaveCount(0);
  await expect(page.locator('[data-device-data] .lp-badge--live')).toHaveText('Live');
});
