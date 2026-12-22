import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  choosePlugin, connectDevice, deviceData, pluginSettings, settingsSheet, test,
} from '../support/plugin-fixtures';
import { answerAppDialog } from './workspace-helpers';

const exportDialog = (page: Page) => page.getByRole('dialog', { name: /^Export/ });

async function openSampleS21(page: Page) {
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await page.getByTestId('touchstone-cell-S21').click();
  await expect(page.getByTestId('chart-plot-pane-1').locator('.recharts-line').first()).toBeVisible();
}

const exporterPluginSource = `
  definePlugin({
    id: 'e2e-exporter',
    name: 'E2E Report Pack',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Browser tests',
    description: 'Exports pane traces with options, endless progress, or an error.',
    contributes: {
      exporters: [
        {
          id: 'report',
          title: 'Lab report (.txt)',
          fileExtension: '.txt',
          options: {
            mode: { kind: 'choice', title: 'Mode', options: ['Summary', 'Detailed'], defaultValue: 'Summary' },
            scale: { kind: 'number', title: 'Scale', defaultValue: 0.1, min: 0, max: 1, step: 0.2 },
            details: { kind: 'section', title: 'Details' },
            header: {
              kind: 'text',
              title: 'Header',
              defaultValue: 'Bench run',
              maxLength: 60,
              shownWhen: { field: 'mode', values: ['Detailed'] },
            },
          },
          export(input, options) {
            const lines = [
              'pane=' + input.name,
              'mode=' + options.mode,
              'header=' + options.header,
              'scale=' + options.scale,
              'traces=' + input.traces.length,
              'networks=' + input.networks.length,
            ];
            return { data: lines.join('\\n'), fileName: '../../' + options.header + '.exe' };
          },
        },
        {
          id: 'endless',
          title: 'Endless export (.txt)',
          fileExtension: '.txt',
          export(_input, _options, ctx) {
            ctx.setProgress(0.25, 'Working forever…');
            while (true) {}
          },
        },
        {
          id: 'failing',
          title: 'Failing export (.txt)',
          fileExtension: '.txt',
          export() {
            throw new Error('Could not encode trace units.');
          },
        },
      ],
    },
  });
`;

const deviceFormPluginSource = `
  definePlugin({
    id: 'e2e-form-device',
    name: 'Form Fields Device',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Browser tests',
    description: 'Exercises text, section, shownWhen, and step in a device panel.',
    contributes: {
      devices: [{
        id: 'form-device',
        name: 'Form device',
        transport: { kind: 'none' },
        panel: {
          mode: { kind: 'choice', title: 'Mode', options: ['CW', 'Pulse'], defaultValue: 'CW' },
          stepVal: { kind: 'number', title: 'Gain step', defaultValue: 0.1, min: 0, max: 1, step: 0.2 },
          pulseSec: { kind: 'section', title: 'Pulse settings' },
          tag: {
            kind: 'text',
            title: 'Pulse tag',
            defaultValue: 'run-1',
            maxLength: 20,
            shownWhen: { field: 'mode', values: ['Pulse'] },
          },
          pulseWidth: {
            kind: 'number',
            title: 'Pulse width',
            defaultValue: 10,
            min: 1,
            max: 100,
            shownWhen: { field: 'mode', values: ['Pulse'] },
          },
        },
        async connect() {
          return {
            async identify() { return { model: 'Form VNA' }; },
            check(settings) {
              return settings.tag === 'bad' ? 'Pulse tag cannot be "bad".' : null;
            },
            async read(settings) {
              return {
                kind: 'network',
                network: {
                  name: 'Sweep ' + settings.tag,
                  ports: 1,
                  z0: 50,
                  freqHz: [100e6, 200e6],
                  s: { S11: { re: [0.1, 0.2], im: [0, 0] } },
                },
              };
            },
            async close() {},
          };
        },
      }],
    },
  });
`;

test.beforeEach(async ({ page }) => {
  await page.goto('/app.html');
});

test('installs an exporter with options, exports with cleaned filename, cancels an endless export, and shows a failure reason', async ({ page }) => {
  await choosePlugin(page, exporterPluginSource, 'e2e-exporter.plugin.js');
  await answerAppDialog(page, 'Install');
  await expect(pluginSettings(page).getByRole('button', { name: 'Remove E2E Report Pack', exact: true })).toBeEnabled();
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  await openSampleS21(page);

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = exportDialog(page);
  const pluginFormats = dialog.getByRole('group', { name: 'Plugin formats' });
  await expect(pluginFormats).toBeVisible();

  // Select the report exporter and verify What is fixed to This pane and no preview runs.
  await pluginFormats.getByRole('button', { name: /Lab report \(\.txt\)/ }).click();
  await expect(dialog.getByText('No preview for plugin formats')).toBeVisible();
  await expect(dialog.getByRole('group', { name: 'What' }).getByRole('button', { name: 'This pane' }))
    .toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('group', { name: 'What' }).getByRole('button', { name: 'All panes' }))
    .toHaveAttribute('aria-disabled', 'true');

  // Section and text field appear only when Mode switches to Detailed.
  await expect(dialog.getByRole('heading', { name: 'Details' })).toHaveCount(0);
  await dialog.getByLabel('Mode').selectOption('Detailed');
  await expect(dialog.getByRole('heading', { name: 'Details' })).toBeVisible();
  await dialog.getByLabel('Header').fill('Antenna check');

  // Step number field by 0.2 without floating-point leftovers (0.1 -> 0.3).
  await dialog.getByRole('button', { name: 'Scale', exact: true }).click();
  const scaleInput = dialog.getByRole('textbox', { name: 'Scale', exact: true });
  await scaleInput.press('ArrowUp');
  await expect(scaleInput).toHaveValue('0.3');
  await scaleInput.press('Enter');

  // Save and verify the downloaded cleaned filename and content.
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Save .txt', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('Antenna check.exe.txt');
  const content = await readFile(await download.path(), 'utf8');
  expect(content).toContain('pane=Pane 1');
  expect(content).toContain('mode=Detailed');
  expect(content).toContain('header=Antenna check');
  expect(content).toContain('scale=0.3');
  expect(content).toContain('traces=2');
  expect(content).toContain('networks=1');
  await expect(dialog).toHaveCount(0);

  // Reopen dialog: options are remembered for the session.
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const reopened = exportDialog(page);
  await reopened.getByRole('group', { name: 'Plugin formats' }).getByRole('button', { name: /Lab report \(\.txt\)/ }).click();
  await expect(reopened.getByLabel('Mode')).toHaveValue('Detailed');
  await expect(reopened.getByLabel('Header')).toHaveValue('Antenna check');

  // Cancel an endless export and confirm the worker sandbox terminates.
  await reopened.getByRole('group', { name: 'Plugin formats' }).getByRole('button', { name: /Endless export/ }).click();
  await reopened.getByRole('button', { name: 'Save .txt', exact: true }).click();
  await expect(reopened.getByTestId('plugin-export-progress')).toContainText('Working forever…');
  await expect(reopened.getByTestId('plugin-export-progress')).toContainText('25%');
  await reopened.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(reopened.getByTestId('plugin-export-progress')).toHaveCount(0);
  await expect(page.locator('iframe[sandbox]')).toHaveCount(0);

  // Failing exporter shows plugin name and reason.
  await reopened.getByRole('group', { name: 'Plugin formats' }).getByRole('button', { name: /Failing export/ }).click();
  await reopened.getByRole('button', { name: 'Save .txt', exact: true }).click();
  await expect(reopened.getByRole('alert')).toHaveText('E2E Report Pack: Could not encode trace units.');
  await expect(page.locator('iframe[sandbox]')).toHaveCount(0);
});

test('supports text, section, shownWhen, and step in a device panel', async ({ page }) => {
  await choosePlugin(page, deviceFormPluginSource, 'e2e-form-device.plugin.js');
  await answerAppDialog(page, 'Install');
  await expect(pluginSettings(page).getByRole('button', { name: 'Remove Form Fields Device', exact: true })).toBeEnabled();
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  const panel = await connectDevice(page, 'Form device');

  // Pulse settings section and Pulse tag field are hidden while Mode is CW.
  await expect(panel.getByRole('heading', { name: 'Pulse settings' })).toHaveCount(0);
  await expect(panel.getByLabel('Pulse tag')).toHaveCount(0);

  // Switching Mode to Pulse reveals the section and text input.
  await panel.getByLabel('Mode').selectOption('Pulse');
  await expect(panel.getByRole('heading', { name: 'Pulse settings' })).toBeVisible();
  const tagInput = panel.getByLabel('Pulse tag');
  await expect(tagInput).toHaveValue('run-1');
  await tagInput.fill('antenna-a');

  // Switching back to CW hides the section and input, but keeps the edited value and sends it to read().
  await panel.getByLabel('Mode').selectOption('CW');
  await expect(panel.getByRole('heading', { name: 'Pulse settings' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(deviceData(page, 'Sweep antenna-a.s1p')).toBeVisible();

  // Step number field by 0.2 without floating-point leftovers.
  await panel.getByRole('button', { name: 'Gain step', exact: true }).click();
  const stepInput = panel.getByRole('textbox', { name: 'Gain step', exact: true });
  await stepInput.press('ArrowUp');
  await expect(stepInput).toHaveValue('0.3');
  await stepInput.press('Enter');
  await expect(panel.getByRole('button', { name: 'Gain step', exact: true })).toHaveText('0.3');

  // A hidden field with a validation error stays visible (with its section) so the user can fix it.
  await panel.getByLabel('Mode').selectOption('Pulse');
  await panel.getByRole('button', { name: 'Pulse width', exact: true }).click();
  const widthInput = panel.getByRole('textbox', { name: 'Pulse width', exact: true });
  await widthInput.fill('999');
  await widthInput.press('Enter');
  await panel.getByLabel('Mode').selectOption('CW');
  await expect(panel.getByRole('heading', { name: 'Pulse settings' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Pulse width', exact: true })).toBeVisible();
  await expect(panel.getByRole('alert')).toHaveText('Pulse width must be at most 100.');

  // Fixing the field hides it and its section again while Mode is CW.
  await panel.getByRole('button', { name: 'Pulse width', exact: true }).click();
  const fixWidthInput = panel.getByRole('textbox', { name: 'Pulse width', exact: true });
  await fixWidthInput.fill('20');
  await fixWidthInput.press('Enter');
  await expect(panel.getByRole('heading', { name: 'Pulse settings' })).toHaveCount(0);

  // Hidden field value is still checked by session.check().
  await panel.getByLabel('Mode').selectOption('Pulse');
  await panel.getByLabel('Pulse tag').fill('bad');
  await panel.getByLabel('Mode').selectOption('CW');
  await expect(panel.getByRole('alert')).toHaveText('Pulse tag cannot be "bad".');
});
