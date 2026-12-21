import { expect } from '@playwright/test';
import { choosePlugin, connectDevice, pluginSettings, settingsSheet, test } from '../support/plugin-fixtures';
import { startLoopbackWebSocket } from '../support/plugin-loopback';
import { answerAppDialog } from './workspace-helpers';

function pluginSource(port: number): string {
  return `
    const scale = { kind: 'choice', title: 'Scale', options: ['1 V', '2 V'], defaultValue: '1 V' };
    definePlugin({
      id: 'binary-scope', name: 'Binary scope bridge', version: '1.0.0', apiVersion: 1,
      author: 'Browser tests', description: 'Reads waveform samples from the loopback bridge.',
      contributes: { devices: [{
        id: 'scope', name: 'Binary scope', transport: { kind: 'websocket', defaultPort: ${port}, binary: true },
        panel: { scale, state: { kind: 'readout', title: 'Input status' } },
        async connect(ctx) {
          return {
            async identify() {
              ctx.setReadouts({ state: 'Armed' });
              return { model: 'Loopback scope' };
            },
            check(settings) {
              return settings.scale === '1 V' || settings.scale === '2 V' ? null : 'Invalid scale.';
            },
            async read(settings) {
              await ctx.link.send({ op: 'read', scale: settings.scale });
              const header = await ctx.link.receive();
              if (header?.samples !== 4) throw new Error('Expected four samples.');
              ctx.setProgress(null, 'Receiving samples');
              if (settings.scale === '1 V') {
                ctx.setSettings({ scale: '2 V' });
                ctx.setPanel({
                  scale,
                  triggered: { kind: 'boolean', title: 'Trigger', defaultValue: true },
                });
              }
              const bytes = await ctx.link.receive();
              if (!(bytes instanceof Uint8Array) || bytes.byteLength !== header.samples * 4) {
                throw new Error('Invalid sample bytes.');
              }
              const samples = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
              const y = Float32Array.from({ length: header.samples }, (_, i) => samples.getFloat32(i * 4, true));
              return { kind: 'traces', name: 'Binary capture', traces: [{
                id: 'ch1', name: 'Channel 1', domain: 'time', x: { start: 0, step: 0.001 }, y, yUnit: 'V',
              }] };
            },
            async close() {},
          };
        },
      }] },
    });
  `;
}

test('an installed loopback scope streams a binary trace and updates its controls', async ({ page }) => {
  const requests: unknown[] = [];
  const pendingSamples: (() => void)[] = [];
  const bytes = Buffer.alloc(16);
  [0, 0.75, -0.75, 0].forEach((sample, index) => bytes.writeFloatLE(sample, index * 4));
  const bridge = await startLoopbackWebSocket({
    onText(text, peer) {
      requests.push(JSON.parse(text) as unknown);
      peer.reply({ samples: 4 });
      pendingSamples.push(() => peer.replyBinary(bytes));
    },
  });
  try {
    await page.goto('/app.html');
    await choosePlugin(page, pluginSource(bridge.port), 'binary-scope.plugin.js');
    await answerAppDialog(page, 'Install');
    await expect(pluginSettings(page).getByRole('button', { name: 'Remove Binary scope bridge', exact: true })).toBeEnabled();
    await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

    const panel = await connectDevice(page, 'Binary scope');
    const read = panel.getByRole('button', { name: 'Read', exact: true });
    const scale = panel.getByRole('combobox', { name: 'Scale' });
    const trigger = panel.getByRole('button', { name: 'Trigger', exact: true });
    const progress = panel.getByRole('progressbar', { name: 'Reading progress' });
    await expect(scale).toHaveValue('1 V');
    await expect(panel.locator('[data-readout="state"]')).toHaveText('Armed');
    await read.click();
    await expect(progress).toHaveAccessibleDescription('Receiving samples');
    await expect(progress).not.toHaveAttribute('value', /.+/);
    await expect(scale).toHaveValue('2 V');
    await expect(trigger).toHaveCount(0);
    pendingSamples.shift()?.();

    const capture = page.locator('.lp-file').filter({ hasText: 'Binary capture' });
    await expect(capture).toBeVisible();
    await expect(page.getByTestId(/^trace-row-device-live-\d+:plugin:ch1$/)).toBeVisible();
    await expect(progress).toHaveCount(0);
    await expect(trigger).toHaveText('On');
    await expect(panel.locator('[data-readout="state"]')).toHaveCount(0);
    await expect(scale).toHaveValue('2 V');

    await read.click();
    await expect(progress).toBeVisible();
    pendingSamples.shift()?.();
    await expect(read).toBeEnabled();
    expect(requests).toEqual([{ op: 'read', scale: '1 V' }, { op: 'read', scale: '2 V' }]);

    await panel.getByRole('button', { name: 'Device actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
    await expect.poll(bridge.connectionCount).toBe(0);
  } finally {
    await bridge.close();
    expect(bridge.errors).toEqual([]);
  }
});
