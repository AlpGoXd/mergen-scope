import { expect } from '@playwright/test';
import { choosePlugin, connectDevice, deviceData, settingsSheet, test } from '../support/plugin-fixtures';
import { answerAppDialog } from './workspace-helpers';

/** Every reading takes 20 s unless it is stopped. "Obeys" decides whether the plugin listens to the signal. */
const SLOW_SCOPE = `
  definePlugin({
    id: 'slow-scope', name: 'Slow scope', version: '1.0.0', apiVersion: 1, minAppVersion: '0.7.0',
    author: 'Browser tests', description: 'Captures slowly and waits for a trigger.',
    contributes: { devices: [{
      id: 'scope', name: 'Slow scope', transport: { kind: 'none' }, readTimeoutMs: 60000,
      panel: {
        mode: { kind: 'choice', title: 'Mode', options: ['Fast', 'Slow', 'Deaf', 'No trigger'], defaultValue: 'Fast' },
      },
      async connect(ctx) {
        let count = 0;
        const reading = (points) => ({ kind: 'traces', name: 'Slow scope', traces: [{
          id: 'ch1', name: 'Capture ' + count, domain: 'time', x: { start: 0, step: 0.001 },
          y: new Float32Array(points).fill(count), yUnit: 'V',
        }] });
        return {
          async identify() { return { model: 'Slow scope' }; },
          async read(settings, { signal }) {
            if (settings.mode === 'No trigger') return { kind: 'skipped', reason: 'No trigger' };
            count += 1;
            if (settings.mode === 'Fast') return reading(100);
            ctx.setPartialReading(reading(40), 0.099);
            await new Promise((resolve, reject) => {
              setTimeout(resolve, settings.mode === 'Deaf' ? 2500 : 20000);
              if (settings.mode === 'Slow') signal.addEventListener('abort', () => reject(new Error('Capture stopped.')), { once: true });
            });
            return reading(100);
          },
          async close() {},
        };
      },
    }] },
  });
`;

test('a slow device can be stopped and paused, a missing trigger is no error, and undo keeps the last data', async ({ page }) => {
  await page.goto('/app.html');
  await choosePlugin(page, SLOW_SCOPE, 'slow-scope.plugin.js');
  await answerAppDialog(page, 'Install');
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  const panel = await connectDevice(page, 'Slow scope');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const mode = panel.getByRole('combobox', { name: 'Mode' });
  const cursor = page.getByTestId('chart-capture-cursor');
  const trace = page.locator('.lp-signal');

  await button('Read').click();
  await expect(deviceData(page, 'Slow scope')).toBeVisible();
  await expect(trace).toContainText('Capture 1');

  // Stop ends the reading at once and the last complete data stays.
  await mode.selectOption('Slow');
  await button('Read').click();
  await expect(cursor).toHaveCount(1);
  await expect(button('Continuous')).toBeDisabled();
  const width = (await button('Stop').boundingBox())?.width;
  await button('Stop').click();
  await expect(button('Read')).toBeEnabled({ timeout: 2_000 });
  expect((await button('Read').boundingBox())?.width).toBe(width);
  await expect(cursor).toHaveCount(0);
  await expect(trace).toContainText('Capture 1');
  await expect(panel.getByRole('alert')).toHaveCount(0);

  // So does Pause.
  await button('Continuous').click();
  await expect(cursor).toHaveCount(1);
  await button('Pause').click();
  await expect(button('Continuous')).toBeEnabled({ timeout: 2_000 });
  await expect(cursor).toHaveCount(0);

  // A plugin that does not listen finishes its reading, and the card says why it waits.
  await mode.selectOption('Deaf');
  await button('Continuous').click();
  await expect(cursor).toHaveCount(1);
  await button('Pause').click();
  await expect(button('Stopping…')).toBeDisabled();
  await expect(button('Continuous')).toBeEnabled();
  await expect(trace).toContainText('Capture 4');

  // Without a trigger the device stays connected and the data stays.
  await mode.selectOption('No trigger');
  await button('Continuous').click();
  await expect(panel.getByText('No trigger', { exact: true }).last()).toBeVisible();
  await expect(button('Pause')).toBeEnabled();
  await button('Pause').click();
  await expect(trace).toContainText('Capture 4');
  await mode.selectOption('Fast');
  await button('Read').click();
  await expect(trace).toContainText('Capture 5');
  await expect(panel.getByRole('status')).toHaveCount(0);

  // Undo after a disconnect takes back the user's change, not the data, and the settings return.
  await trace.click();
  await button('Read').click();
  await mode.selectOption('Slow');
  await button('Device actions').click();
  await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(trace).toContainText('Capture 6');
  await connectDevice(page, 'Slow scope');
  await expect(mode).toHaveValue('Slow');
});
