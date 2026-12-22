import { expect, test } from '@playwright/test';
import { deviceData } from '../support/plugin-fixtures';
import { addAnalysis } from './analysis-helpers';

for (const { id, name, scope } of [
  { id: 'simulated-spectrum-analyzer', name: 'Simulated Spectrum Analyzer', scope: false },
  { id: 'simulated-oscilloscope', name: 'Simulated Oscilloscope', scope: true },
]) {
  test(`${name} reads, streams, captures, pauses and disconnects`, async ({ page }) => {
    await page.addInitScript(pluginId => {
      localStorage.setItem('mergen-plugins', JSON.stringify({ [`builtin-${pluginId}`]: true }));
    }, id);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app.html');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'Connect' });
    await expect(menu).toContainText('Synthetic data, no hardware');
    await menu.getByRole('menuitem', { name: new RegExp(name) }).click();
    const device = page.getByRole('region', { name: 'Device' });
    const capture = device.getByRole('button', { name: 'Capture', exact: true });
    const files = page.locator('.lp-file');
    const pane = page.getByTestId('chart-pane-header-pane-1').locator('.live-mark');
    await expect(capture).toBeDisabled();
    await device.getByRole('button', { name: 'Read', exact: true }).click();
    await expect(files).toHaveCount(1);
    await expect(deviceData(page, name)).toBeVisible();
    await expect(files.first().locator('.live-mark--paused')).toHaveText('Paused');

    await device.getByRole('button', { name: 'Continuous', exact: true }).click();
    await expect(files.first().locator('.live-mark--live')).toHaveText('Live');
    await expect(pane).toHaveText('Live');
    await capture.click();
    await expect(files).toHaveCount(2);
    await expect(files.nth(1)).toContainText(`${name} captured`);
    await expect(files.nth(1).locator('.live-mark--live, .live-mark--paused')).toHaveCount(0);

    await device.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(files.first().locator('.live-mark--paused')).toHaveText('Paused');
    await expect(pane).toHaveText('Paused');
    if (scope) {
      const channelOne = page.getByTestId(/^trace-row-device-live-\d+:plugin:ch1$/);
      await channelOne.click({ position: { x: 60, y: 8 } });
      const fft = await addAnalysis(page, 'FFT');
      await expect(fft.getByRole('button', { name: 'Create trace' })).toBeEnabled();
    }

    await device.getByRole('button', { name: 'Device actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
    await expect(device).toHaveCount(0);
    await expect(files).toHaveCount(2);
    await expect(page.locator('.live-mark--live, .live-mark--paused')).toHaveCount(0);
  });
}
