import { expect } from '@playwright/test';
import { choosePlugin, choosePluginWithInput, connectButton, connectDevice, deviceData, fixturePluginSource, installExample, pluginSettings, settingsButton, settingsSheet, test, writePluginFile, pluginAction, pluginActions } from '../support/plugin-fixtures';
import { listenOnLoopback } from '../support/plugin-loopback';
import { expectLoopingWorkerTermination, expectSandboxIsolation } from '../support/plugin-sandbox-checks';
import { answerAppDialog, appDialog } from './workspace-helpers';

test.beforeEach(async ({ page }) => {
  await page.goto('/app.html');
});

test('installs the example, restores it after reload, reads, streams, captures and removes it', async ({ page, vna }) => {
  await installExample(page, vna.port);
  await page.reload();
  await expect(connectButton(page)).toBeVisible();
  expect(vna.upgrades).toEqual([]);

  const panel = await connectDevice(page);
  await expect(panel).toContainText('Fixture VNA');
  expect(vna.upgrades).toEqual(['/']);
  const read = panel.getByRole('button', { name: 'Read', exact: true });
  await read.click();
  const files = page.locator('.lp-file');
  await expect(files).toHaveCount(1);
  await expect(deviceData(page, 'Bench VNA.s2p')).toBeVisible();
  await expect(files.first().locator('.live-mark--paused')).toHaveText('Paused');
  expect(vna.requests.slice(0, 2)).toEqual([
    { id: 1, op: 'identify' },
    { id: 2, op: 'read', startHz: 800e6, stopHz: 1200e6, points: 101, measure: 'S11 + S21' },
  ]);

  await panel.getByRole('button', { name: 'Continuous', exact: true }).click();
  await expect(files.first().locator('.live-mark--live')).toHaveText('Live');
  await expect.poll(() => vna.requests.filter(request => request.op === 'read').length).toBeGreaterThanOrEqual(3);
  await expect(files).toHaveCount(1);
  await panel.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(files.first().locator('.live-mark--paused')).toHaveText('Paused');
  await panel.getByRole('button', { name: 'Capture', exact: true }).click();
  const capture = files.filter({ hasText: 'Bench VNA captured' });
  await expect(files).toHaveCount(2);
  await expect(capture).toBeVisible();

  await settingsButton(page).click();
  const remove = pluginActions(pluginSettings(page), 'Bench VNA Bridge');
  await pluginAction(pluginSettings(page), 'Bench VNA Bridge', 'Remove');
  await answerAppDialog(page, 'Remove');
  await expect(remove).toHaveCount(0);
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(connectButton(page)).toBeVisible();
  await expect.poll(vna.connectionCount).toBe(0);
  await expect(files).toHaveCount(2);
  await expect(files.filter({ hasText: 'Bench VNA.s2p' })).toBeVisible();
  await expect(capture).toBeVisible();
  await expect(files.locator('.live-mark--live, .live-mark--paused')).toHaveCount(0);
});

test('shows a useful error when the bridge is not running', async ({ page }) => {
  const portReservation = await listenOnLoopback();
  try {
    await installExample(page, portReservation.port);
  } finally {
    await portReservation.close();
  }
  const panel = await connectDevice(page);
  await expect(panel.getByRole('alert')).toHaveText(
    `Nothing answered on 127.0.0.1:${portReservation.port}. Start the program this plugin talks to, then connect again.`,
  );
  await expect(panel.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  await expect(page.locator('.lp-file')).toHaveCount(0);
});

test('shows a lost connection when the bridge stops during a pending read', async ({ page, vna }) => {
  await installExample(page, vna.port);
  const panel = await connectDevice(page);
  await expect(panel).toContainText('Fixture VNA');
  vna.holdRead();
  await panel.getByRole('button', { name: 'Read', exact: true }).click();
  await expect.poll(() => vna.requests.at(-1)?.op).toBe('read');
  await expect(panel.getByRole('status')).toHaveText('Reading…');
  await vna.close();
  await expect(panel.getByRole('alert')).toHaveText(`The connection to 127.0.0.1:${vna.port} was lost.`);
  await expect(panel.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  await expect(page.locator('iframe[sandbox]')).toHaveCount(0);
  await expect(page.locator('.lp-file')).toHaveCount(0);
});

const reloadFile = 'reload.plugin.js';
const reloadSource = (name: string, magnitude: number) => fixturePluginSource(`
  return {
    kind: 'network',
    network: {
      name: ${JSON.stringify(name)}, ports: 1, z0: 50, freqHz: [100e6, 200e6],
      s: { S11: { re: [${magnitude}, ${magnitude}], im: [0, 0] } },
    },
  };
`);

test('reloads edited data from the remembered file before and after a page reload', async ({ page }) => {
  await choosePlugin(page, reloadSource('First sweep', 0.1), reloadFile);
  await answerAppDialog(page, 'Install');
  const reload = pluginActions(pluginSettings(page), 'Sandbox fixture');
  await expect(reload).toBeEnabled();
  const closeSettings = settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true });
  await closeSettings.click();

  const rejectPicker = () => {
    Object.defineProperty(window, 'showOpenFilePicker', {
      configurable: true,
      value: () => { throw new Error('The remembered file should avoid opening the picker.'); },
    });
  };
  await page.evaluate(rejectPicker);
  await page.addInitScript(rejectPicker);

  const readSweep = async (name: string) => {
    const panel = await connectDevice(page, 'Fixture device');
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await expect(deviceData(page, `${name}.s1p`)).toBeVisible();
  };
  const reloadSweep = async (name: string, magnitude: number) => {
    await writePluginFile(page, reloadSource(name, magnitude), reloadFile);
    await settingsButton(page).click();
    await pluginAction(pluginSettings(page), 'Sandbox fixture', 'Reload');
    await expect(pluginSettings(page).getByRole('status')).toHaveText('Reloaded Sandbox fixture version 1.0.0.');
    await expect(appDialog(page)).toHaveCount(0);
    await closeSettings.click();
    await expect(page.getByRole('region', { name: 'Device', exact: true })).toHaveCount(0);
    await readSweep(name);
  };

  await readSweep('First sweep');
  await reloadSweep('Second sweep', 0.2);
  await page.reload();
  await expect(connectButton(page)).toBeVisible();
  await reloadSweep('Third sweep', 0.3);
});

test('installs and reloads through the file input when the picker API is unavailable', async ({ page }) => {
  await choosePluginWithInput(page, reloadSource('First input sweep', 0.1), reloadFile);
  await answerAppDialog(page, 'Install');
  const reload = pluginActions(pluginSettings(page), 'Sandbox fixture');
  await expect(reload).toBeEnabled();
  const chooser = page.waitForEvent('filechooser');
  await pluginAction(pluginSettings(page), 'Sandbox fixture', 'Reload');
  await (await chooser).setFiles({
    name: reloadFile,
    mimeType: 'text/javascript',
    buffer: Buffer.from(reloadSource('Second input sweep', 0.2)),
  });
  await expect(pluginSettings(page).getByRole('status')).toHaveText('Reloaded Sandbox fixture version 1.0.0.');
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  const panel = await connectDevice(page, 'Fixture device');
  await panel.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(deviceData(page, 'Second input sweep.s1p')).toBeVisible();
});

for (const fixture of [
  { name: 'a syntax error', source: 'const broken = ;', error: /Unexpected token|SyntaxError|Plugin script failed\./ },
  { name: 'no definePlugin call', source: 'const harmless = 1;', error: /Plugin must call definePlugin exactly once, synchronously\./ },
]) {
  test(`refuses a plugin with ${fixture.name}`, async ({ page }) => {
    await choosePlugin(page, fixture.source);
    await expect(pluginSettings(page).getByRole('alert')).toHaveText(fixture.error);
    await expect(appDialog(page)).toHaveCount(0);
    await expect(pluginSettings(page).getByRole('button', { name: /^Actions for/ })).toHaveCount(0);
    await expect(connectButton(page)).toBeVisible();
    await expect(page.locator('iframe[sandbox]')).toHaveCount(0);
  });
}

test('a sandboxed plugin can answer but cannot access network or IndexedDB', async ({ page }) => {
  await expectSandboxIsolation(page);
});

test('disconnect kills an endless read while the app stays responsive', async ({ page }) => {
  await expectLoopingWorkerTermination(page);
});

const slowSweepSource = `
  definePlugin({
    id: 'slow-plugin', name: 'Slow fixture', version: '1.0.0', apiVersion: 1,
    author: 'Browser tests', description: 'A slow sweep that shows its points as they come in.',
    contributes: { devices: [{
      id: 'slow-device', name: 'Slow device', transport: { kind: 'none' },
      async connect(ctx) {
        const sweep = (count) => ({ kind: 'network', network: {
          name: 'Slow sweep', ports: 1, z0: 50, freqHz: Array.from({ length: count }, (_, i) => 1e9 + i * 1e7),
          s: { S11: { re: new Array(count).fill(0.1), im: new Array(count).fill(0) } },
        } });
        return {
          async identify() { return { model: 'Slow worker', firmware: String(ctx.has('partial-readings')) }; },
          async read() {
            for (let count = 5; count < 100; count += 5) {
              await new Promise((resolve) => setTimeout(resolve, 100));
              ctx.setPartialReading?.(sweep(count), 1e9 + 99e7);
            }
            return sweep(100);
          },
          async close() {},
        };
      },
    }] },
  });
`;

test('draws the points an installed plugin sends during a slow sweep', async ({ page }) => {
  await choosePlugin(page, slowSweepSource, 'slow.plugin.js');
  await answerAppDialog(page, 'Install');
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  const device = await connectDevice(page, 'Slow device');
  await expect(device.getByText('true', { exact: true })).toBeVisible();
  const cursor = page.getByTestId('chart-capture-cursor');
  const capture = device.getByRole('button', { name: 'Capture', exact: true });
  const cursorX = async () => Number(await cursor.getAttribute('x1'));
  const read = device.getByRole('button', { name: 'Read', exact: true });
  await read.click();
  await expect(cursor).toHaveCount(1);
  await expect(capture).toBeDisabled();
  const first = await cursorX();
  await expect.poll(cursorX).toBeGreaterThan(first + 50);
  await expect(capture).toBeEnabled();
  await expect(cursor).toHaveCount(0);
  await read.click();
  await expect(page.getByTestId('chart-capture-previous')).toHaveCount(1);
  await expect(capture).toBeEnabled();
  await expect(cursor).toHaveCount(0);
});

const readoutSource = `
  definePlugin({
    id: 'readout-plugin', name: 'Readout fixture', version: '1.2.3', apiVersion: 1,
    author: 'Browser tests', description: 'Readouts, async checks and a dangerous action.',
    contributes: { devices: [{
      id: 'readout-device', name: 'Readout device', transport: { kind: 'none' },
      panel: {
        slot: { kind: 'choice', title: 'Slot', options: ['1', '2', '3'], defaultValue: '1' },
        save: { kind: 'action', title: 'Save calibration', danger: true },
        temp: { kind: 'readout', title: 'Temperature', unit: '\\u00b0C' },
        mode: { kind: 'readout', title: 'Mode' },
      },
      async connect(ctx) {
        return {
          async identify() {
            ctx.setReadouts?.({ temp: 21.5, mode: 'Idle' });
            return { model: 'Readout worker' };
          },
          check(settings) {
            if (settings.slot !== '2') return null;
            return new Promise((resolve) => setTimeout(() => resolve('Slot 2 is write-protected.'), 300));
          },
          async read() {
            ctx.setReadouts?.({ mode: 'Measured' });
            return { kind: 'network', network: {
              name: 'Readout sweep', ports: 1, z0: 50, freqHz: [100e6, 200e6],
              s: { S11: { re: [0.1, 0.1], im: [0, 0] } },
            } };
          },
          async action(id, settings) {
            ctx.setReadouts?.({ mode: 'Saved slot ' + settings.slot });
          },
          async close() {},
        };
      },
    }] },
  });
`;

test('shows sandboxed readouts and runs a confirmed action only with checked settings', async ({ page }) => {
  await choosePlugin(page, readoutSource, 'readout.plugin.js');
  await answerAppDialog(page, 'Install');
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  const panel = await connectDevice(page, 'Readout device');
  const temp = panel.locator('[data-readout="temp"]');
  const mode = panel.locator('[data-readout="mode"]');
  await expect(temp).toHaveText('21.5 \u00b0C');
  await expect(mode).toHaveText('Idle');

  await panel.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(deviceData(page, 'Readout sweep.s1p')).toBeVisible();
  await expect(mode).toHaveText('Measured');

  const save = panel.getByRole('button', { name: 'Save calibration', exact: true });
  await panel.getByLabel('Slot').selectOption('2');
  await expect(save).toBeDisabled();
  await expect(panel.getByRole('alert')).toHaveText('Slot 2 is write-protected.');
  await expect(save).toBeDisabled();

  await panel.getByLabel('Slot').selectOption('3');
  await expect(save).toBeEnabled();
  await save.click();
  await answerAppDialog(page, 'Save calibration');
  await expect(mode).toHaveText('Saved slot 3');
});

test('a plugin file opened or dropped in the app is offered for installation, not read as data', async ({ page }) => {
  const plugins = page.getByRole('dialog', { name: 'Plugins', exact: true });
  await page.getByTestId('app-open-input').setInputFiles({ name: 'opened.plugin.js', mimeType: 'text/javascript', buffer: Buffer.from(fixturePluginSource('return null;')) });
  await expect(plugins).toBeVisible();
  await expect(appDialog(page)).toContainText('Install Sandbox fixture?');
  await answerAppDialog(page, 'Install');
  await expect(plugins.getByRole('status')).toHaveText('Installed Sandbox fixture. Its device is in the Connect menu.');
  await pluginAction(plugins, 'Sandbox fixture', 'Remove');
  await answerAppDialog(page, 'Remove');
  await expect(pluginActions(plugins, 'Sandbox fixture')).toHaveCount(0);

  // Dropped while the window is open; a broken file says which one failed.
  const drop = async (name: string, source: string) => {
    const data = await page.evaluateHandle(([fileName, text]) => { const transfer = new DataTransfer(); transfer.items.add(new File([text!], fileName!)); return transfer; }, [name, source] as const);
    await page.getByTestId('app-root').dispatchEvent('drop', { dataTransfer: data });
  };
  await drop('broken.plugin.js', 'const broken = ;');
  await expect(plugins.getByRole('alert')).toContainText('broken.plugin.js: ');
  await drop('good.plugin.js', fixturePluginSource('return null;'));
  await answerAppDialog(page, 'Install');
  await expect(pluginActions(plugins, 'Sandbox fixture')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(plugins).toHaveCount(0);
  await expect(page.locator('.lp-file')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Connect without a device leads to the Plugins window and the plugin guide', async ({ page }) => {
  await connectButton(page).click();
  const menu = page.getByRole('menu', { name: 'Connect' });
  await expect(menu).toContainText('No devices yet');
  await expect(menu.getByRole('menuitem', { name: /Vibecode one yourself/ })).toHaveAttribute('href', /plugin-reference-for-ai\.md$/);
  await menu.getByRole('menuitem', { name: 'Install a plugin…' }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Plugins', exact: true }).getByRole('button', { name: 'Install from file…' })).toBeVisible();
});
