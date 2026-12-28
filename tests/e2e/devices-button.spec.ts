import { expect } from '@playwright/test';
import { choosePlugin, settingsSheet, test } from '../support/plugin-fixtures';
import { answerAppDialog } from './workspace-helpers';

const failingSource = `
  definePlugin({
    id: 'failing-plugin', name: 'Failing fixture', version: '1.0.0', apiVersion: 1,
    author: 'Browser tests', description: 'A device whose first read fails.',
    contributes: { devices: [{
      id: 'failing-device', name: 'Bench meter', transport: { kind: 'none' },
      async connect() {
        return { async identify() { return { model: 'Bench meter' }; }, async read() { throw new Error('No reply from the meter.'); }, async close() {} };
      },
    }] },
  });
`;

test('the devices button keeps its size and place, and shows a failed device next to a working one', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-oscilloscope': true, 'failing-plugin': true })));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await choosePlugin(page, failingSource, 'failing.plugin.js');
  await answerAppDialog(page, 'Install');
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  const button = page.locator('.devices-btn');
  const mark = page.locator('.devices-btn__mark');
  const menu = page.getByRole('menu', { name: 'Connect' });
  const box = async () => JSON.stringify([await button.boundingBox(), await page.getByRole('button', { name: 'Mark', exact: true }).boundingBox(),
    await page.getByRole('button', { name: 'Pane', exact: true }).boundingBox()]);
  const before = await box();
  await expect(button).toHaveAccessibleName('Connect');
  await expect(mark).toHaveCount(0);

  await button.click();
  await menu.getByRole('menuitem', { name: /Simulated oscilloscope/ }).click();
  await expect(button).toHaveAccessibleName('Connect, Simulated oscilloscope');
  await expect(button).not.toHaveClass(/is-active/); // looks pressed only while its menu is open
  expect(await box()).toBe(before);
  await button.click();
  await menu.getByRole('menuitem', { name: /Bench meter/ }).click();
  await expect(button).toHaveAccessibleName('Connect, 2 devices');
  await expect(mark).toHaveText('2');

  const scope = page.getByRole('group', { name: 'Simulated oscilloscope', exact: true });
  const meter = page.getByRole('group', { name: 'Bench meter', exact: true });
  await scope.getByRole('button', { name: 'Continuous', exact: true }).click();
  await meter.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(button).toHaveAccessibleName('Connect, 2 devices, 1 failed, measuring');
  await expect(mark).toHaveText('!');
  await expect(button).toHaveClass(/is-measuring/);
  expect(await box()).toBe(before);

  await button.click();
  await expect(menu.getByText('Read failed')).toBeVisible();
  await expect(menu.getByRole('img', { name: 'Live' })).toHaveCount(1);
  await expect(menu.getByRole('menuitem', { name: 'Reconnect Simulated oscilloscope' })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Reconnect Bench meter' }).click();
  await expect(button).toHaveAccessibleName('Connect, 2 devices, measuring');
  await expect(mark).toHaveText('2');
  await button.click();
  await menu.getByRole('menuitem', { name: 'Disconnect Bench meter' }).click();
  await expect(mark).toHaveCount(0);
  await expect(button).toHaveAccessibleName('Connect, Simulated oscilloscope, measuring');
  expect(await box()).toBe(before);
});
