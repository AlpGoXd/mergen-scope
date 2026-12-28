import { readFile } from 'node:fs/promises';
import { expect, test as base } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { appDialog } from '../e2e/workspace-helpers';
import { startLoopbackWebSocket } from './plugin-loopback';

export const pluginsButton = (page: Page) => page.getByRole('button', { name: 'Plugins', exact: true });
export const pluginsWindow = (page: Page) => page.getByRole('dialog', { name: 'Plugins', exact: true });
export const closePlugins = (page: Page) => pluginsWindow(page).getByRole('button', { name: 'Close plugins', exact: true }).click();
export const pluginActions = (scope: Locator, name: string) => scope.getByRole('button', { name: `Actions for ${name}`, exact: true });

/** Opens a plugin's ⋯ menu and picks Settings, Reload or Remove. */
export async function pluginAction(scope: Locator, name: string, action: 'Settings' | 'Reload' | 'Remove') {
  await pluginActions(scope, name).click();
  await scope.page().getByRole('menuitem', { name: new RegExp(`^${action}`) }).click();
}

export const pluginSettings = (page: Page) => pluginsWindow(page).getByRole('region', { name: 'Plugins' });
export const connectButton = (page: Page) => page.getByRole('button', { name: 'Connect', exact: true });
export const devicePanel = (page: Page) => page.getByRole('region', { name: 'Device', exact: true });

export async function writePluginFile(page: Page, source: string, name: string) {
  await page.evaluate(async ({ name, source }) => {
    const directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle(name, { create: true });
    const writer = await handle.createWritable();
    await writer.write(source);
    await writer.close();
  }, { name, source });
}

export async function choosePlugin(page: Page, source: string, name = 'fixture.plugin.js') {
  const localFile = new URL(page.url()).protocol === 'file:';
  if (!localFile) await writePluginFile(page, source, name);
  await page.evaluate(({ localFile, name, source }) => {
    Object.defineProperty(window, 'showOpenFilePicker', {
      configurable: true,
      value: async () => {
        // Chromium does not provide OPFS on file URLs. These tests only install from this picker.
        if (localFile) return [{ kind: 'file', getFile: () => new File([source], name) }];
        const directory = await navigator.storage.getDirectory();
        return [await directory.getFileHandle(name)];
      },
    });
  }, { localFile, name, source });
  await pluginsButton(page).click();
  await pluginSettings(page).getByRole('button', { name: 'Install from file…' }).click();
}

export async function choosePluginWithInput(page: Page, source: string, name = 'fixture.plugin.js') {
  await page.evaluate(() => {
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: undefined });
  });
  await pluginsButton(page).click();
  const chooser = page.waitForEvent('filechooser');
  await pluginSettings(page).getByRole('button', { name: 'Install from file…' }).click();
  await (await chooser).setFiles({ name, mimeType: 'text/javascript', buffer: Buffer.from(source) });
}

async function installChosenPlugin(page: Page, name: string, reach: string) {
  const dialog = appDialog(page);
  await expect(dialog).toContainText(`Install ${name}?`);
  await expect(dialog).toContainText(reach);
  await expect(dialog).toContainText('Not reviewed by Mergen Scope');
  await dialog.getByRole('button', { name: 'Install', exact: true }).click();
  await expect(pluginActions(pluginSettings(page), name)).toBeEnabled();
  await closePlugins(page);
}

export async function examplePluginSource(port: number) {
  const example = await readFile('tests/fixtures/plugins/bridge-vna.plugin.js', 'utf8');
  expect(example).toContain('defaultPort: 8765');
  return example.replace('defaultPort: 8765', `defaultPort: ${port}`);
}

export async function installExample(page: Page, port: number) {
  await choosePlugin(page, await examplePluginSource(port), 'bridge-vna.plugin.js');
  await installChosenPlugin(page, 'Bench VNA Bridge', `Connects to a program on this computer, port ${port}`);
}

export function fixturePluginSource(readBody: string) {
  return `
    definePlugin({
      id: 'test-plugin',
      name: 'Sandbox fixture',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Browser tests',
      description: 'Exercises the sandbox with synthetic data.',
      contributes: { devices: [{
        id: 'test-device',
        name: 'Fixture device',
        transport: { kind: 'none' },
        async connect({ log }) {
          return {
            async identify() { return { model: 'Fixture worker ' + self.origin }; },
            async read() {
              ${readBody}
            },
            async close() {},
          };
        },
      }] },
    });
  `;
}

export async function installFixturePlugin(page: Page, readBody: string) {
  await choosePlugin(page, fixturePluginSource(readBody));
  await installChosenPlugin(page, 'Sandbox fixture', 'No connections');
}

/** The data shown in a connected device's card. Its title names the file it becomes on disconnect. */
export function deviceData(page: Page, fileName: string) {
  return page.locator('[data-device-data] .lp-name').and(page.getByTitle(`Moves to Files as ${fileName}`));
}

export async function connectDevice(page: Page, name = 'Bench VNA') {
  await connectButton(page).click();
  await page.getByRole('menu', { name: 'Connect' }).getByRole('menuitem', { name }).click();
  return devicePanel(page);
}

interface BridgeRead {
  id: number;
  op: 'read';
  startHz: number;
  stopHz: number;
  points: number;
  measure: 'S11' | 'S11 + S21';
}

type BridgeRequest = BridgeRead | { id: number; op: 'identify' | 'close' };

async function startVna() {
  const requests: BridgeRequest[] = [];
  const upgrades: (string | undefined)[] = [];
  let holdRead = false;
  const server = await startLoopbackWebSocket({
    onUpgrade: path => upgrades.push(path),
    onText(text, peer) {
      const message = JSON.parse(text) as BridgeRequest;
      requests.push(message);
      const { id, op } = message;
      if (op === 'identify') peer.reply({ id, result: { model: 'Fixture VNA', firmware: '1.0' } });
      else if (op === 'close') peer.reply({ id, result: null });
      else if (op === 'read' && !holdRead) {
        const { startHz, stopHz, points, measure } = message;
        const freqHz = Array.from({ length: points }, (_, i) => startHz + i * (stopHz - startHz) / (points - 1));
        const s11 = { re: freqHz.map(() => 0.1), im: freqHz.map(() => 0) };
        const s21 = { re: freqHz.map(() => 0.8), im: freqHz.map(() => 0) };
        const s = measure === 'S11' ? { S11: s11 } : { S11: s11, S21: s21 };
        peer.reply({ id, result: { z0: 50, freqHz, s } });
      }
    },
  });
  let closing: Promise<void> | undefined;
  return {
    ...server,
    requests,
    upgrades,
    holdRead: () => { holdRead = true; },
    close: () => closing ??= server.close(),
  };
}

export const test = base.extend<{ vna: Awaited<ReturnType<typeof startVna>> }>({
  vna: async ({}, use) => {
    const vna = await startVna();
    try {
      await use(vna);
    } finally {
      await vna.close();
      expect(vna.errors).toEqual([]);
    }
  },
});
