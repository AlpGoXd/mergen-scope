import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import {
  choosePlugin, pluginSettings, settingsButton, settingsSheet, test,
} from '../support/plugin-fixtures';
import { answerAppDialog, clearWorkspace } from './workspace-helpers';

const MYAC_BIN = resolve('tests/fixtures/spectre/rc-filter/binary/myac.ac');
const TRAN1_BIN = resolve('tests/fixtures/spectre/rc-filter/binary/tran1.tran.tran');

const parserPluginSource = `
  definePlugin({
    id: 'e2e-benchlog-parser',
    name: 'Bench Log Pack',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Browser tests',
    description: 'Parses .benchlog trace, network, failing, and endless fixtures.',
    contributes: {
      parsers: [{
        id: 'benchlog',
        name: 'Bench log',
        extensions: ['.benchlog'],
        detect(input) {
          return input.fileName.toLowerCase().endsWith('.benchlog');
        },
        parse(input, ctx) {
          const text = new TextDecoder().decode(input.bytes);
          if (text.startsWith('ENDLESS')) {
            ctx.setProgress(0.3, 'Scanning blocks…');
            while (true) {}
          }
          if (input.fileName.startsWith('broken')) {
            throw new Error('Bad benchlog header');
          }
          if (text.startsWith('NET')) {
            return {
              kind: 'network',
              network: {
                name: 'Bench Filter',
                ports: 2,
                z0: 50,
                freqHz: [1e6, 2e6, 3e6],
                s: {
                  S11: { re: [0.1, 0.2, 0.15], im: [0, 0.05, -0.05] },
                  S21: { re: [0.8, 0.7, 0.6], im: [0.1, 0, -0.1] },
                },
              },
            };
          }
          return {
            kind: 'traces',
            name: 'Bench Sweep',
            traces: [{
              id: 'ch1',
              name: 'Channel 1',
              domain: 'time',
              x: { start: 0, step: 0.001 },
              y: new Float64Array([0.5, 1.5, 1.0, 2.0]),
              yUnit: 'V',
            }],
            meta: { Logger: 'Bench-42' },
          };
        },
      }],
    },
  });
`;

test.beforeEach(async ({ page }) => {
  await page.goto('/app.html');
});

test('installs a .benchlog parser, opens traces, saves, removes the plugin, and reopens with the same data', async ({ page }) => {
  await choosePlugin(page, parserPluginSource, 'e2e-benchlog-parser.plugin.js');
  await answerAppDialog(page, 'Install');
  await expect(pluginSettings(page).getByRole('button', { name: 'Remove Bench Log Pack', exact: true })).toBeEnabled();
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  // Open dialog accept list includes the enabled parser's extension.
  await expect(page.getByTestId('app-open-input')).toHaveAttribute('accept', /\.benchlog/);

  await page.getByTestId('app-open-input').setInputFiles({
    name: 'sweep.benchlog',
    mimeType: 'text/plain',
    buffer: Buffer.from('TRACES\n'),
  });

  await expect(page.locator('.lp-file--header .lp-name').filter({ hasText: 'sweep.benchlog' })).toBeVisible();
  await expect(page.getByTestId('chart-plot-pane-1').locator('.trace-source .recharts-line-curve')).toHaveCount(1);
  await expect(page.getByTestId('chart-plot-pane-1')).toContainText('Time (s)');

  // File Info shows which plugin read the file.
  await page.getByRole('button', { name: 'Actions for sweep.benchlog' }).click();
  await page.getByRole('menuitem', { name: 'Info', exact: true }).click();
  await expect(page.locator('.lp-info__table')).toContainText('Plugin');
  await expect(page.locator('.lp-info__table')).toContainText('Bench Log Pack');

  // Save workspace as ordinary data.
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const download = await downloadPromise;
  const savedJson = await readFile(await download.path(), 'utf8');

  // Clear workspace and remove the parser plugin.
  await clearWorkspace(page);
  await expect(page.locator('.lp-file--header')).toHaveCount(0);

  await settingsButton(page).click();
  await pluginSettings(page).getByRole('button', { name: 'Remove Bench Log Pack', exact: true }).click();
  await answerAppDialog(page, 'Remove');
  await expect(pluginSettings(page).getByRole('button', { name: 'Remove Bench Log Pack', exact: true })).toHaveCount(0);
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(page.getByTestId('app-open-input')).not.toHaveAttribute('accept', /\.benchlog/);

  // Reopen the saved workspace without the plugin installed.
  await page.getByTestId('topbar-workspace-input').setInputFiles({
    name: 'mergen-workspace.json',
    mimeType: 'application/json',
    buffer: Buffer.from(savedJson),
  });

  await expect(page.locator('.lp-file--header .lp-name').filter({ hasText: 'sweep.benchlog' })).toBeVisible();
  await expect(page.getByTestId('chart-plot-pane-1').locator('.trace-source .recharts-line-curve')).toHaveCount(1);
});

test('opens a plugin parser network result as a normal S-parameter file with matrix', async ({ page }) => {
  await choosePlugin(page, parserPluginSource, 'e2e-benchlog-parser.plugin.js');
  await answerAppDialog(page, 'Install');
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  await page.getByTestId('app-open-input').setInputFiles({
    name: 'filter.benchlog',
    mimeType: 'text/plain',
    buffer: Buffer.from('NET\n'),
  });

  await expect(page.locator('.lp-file--header .lp-name').filter({ hasText: 'filter.benchlog' })).toBeVisible();
  await expect(page.getByTestId('matrix-controls')).toBeVisible();
  await expect(page.getByTestId('touchstone-cell-S21')).toBeVisible();
  await expect(page.getByTestId('chart-plot-pane-1').locator('.trace-source .recharts-line-curve')).toHaveCount(2);
});

test('names the failing parser plugin and still offers the import wizard', async ({ page }) => {
  await choosePlugin(page, parserPluginSource, 'e2e-benchlog-parser.plugin.js');
  await answerAppDialog(page, 'Install');
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  await page.getByTestId('app-open-input').setInputFiles({
    name: 'broken.benchlog',
    mimeType: 'text/plain',
    buffer: Buffer.from('Time,CH1\n0,1\n1,2\n2,3\n'),
  });

  const errorBanner = page.getByTestId('import-error');
  await expect(errorBanner).toBeVisible();
  await expect(errorBanner).toContainText('broken.benchlog');
  await expect(errorBanner).toContainText('Bench Log Pack: Bad benchlog header');

  await errorBanner.getByRole('button', { name: 'Import wizard…', exact: true }).click();
  const wizard = page.getByTestId('import-wizard');
  await expect(wizard).toBeVisible();
  await wizard.getByTestId('import-wizard-confirm').click();

  await expect(wizard).toHaveCount(0);
  await expect(page.locator('.lp-file--header .lp-name').filter({ hasText: 'broken.benchlog' })).toBeVisible();
  await expect(page.getByTestId('chart-plot-pane-1').locator('.trace-source .recharts-line-curve')).toHaveCount(1);
});

test('shows progress for an endless parser, terminates the sandbox on Cancel, and still opens the next file', async ({ page }) => {
  await choosePlugin(page, parserPluginSource, 'e2e-benchlog-parser.plugin.js');
  await answerAppDialog(page, 'Install');
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  await page.getByTestId('app-open-input').setInputFiles([
    {
      name: 'hang.benchlog',
      mimeType: 'text/plain',
      buffer: Buffer.from('ENDLESS\n'),
    },
    {
      name: 'after-cancel.benchlog',
      mimeType: 'text/plain',
      buffer: Buffer.from('TRACES\n'),
    },
  ]);

  const progress = page.getByTestId('plugin-parse-progress');
  await expect(progress).toBeVisible();
  await expect(progress).toContainText('hang.benchlog');
  await expect(progress).toContainText('Bench Log Pack');
  await expect(progress).toContainText('30%');
  await expect(progress).toContainText('Scanning blocks…');

  await progress.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(progress).toHaveCount(0);
  await expect(page.locator('iframe[sandbox]')).toHaveCount(0);
  await expect(page.locator('.lp-file--header .lp-name').filter({ hasText: 'hang.benchlog' })).toHaveCount(0);
  await expect(page.locator('.lp-file--header .lp-name').filter({ hasText: 'after-cancel.benchlog' })).toBeVisible();
  await expect(page.getByTestId('chart-plot-pane-1').locator('.trace-source .recharts-line-curve')).toHaveCount(1);
});

test('combines a loose Spectre file and a results folder dropped together into one signal picker session', async ({ page }) => {
  const acBytes = Array.from(await readFile(MYAC_BIN));
  const tranBytes = Array.from(await readFile(TRAN1_BIN));

  await page.evaluate(({ acBytes, tranBytes }) => {
    const looseFile = new File([new Uint8Array(acBytes)], 'myac.ac', { type: 'application/octet-stream' });
    const folderFile = new File([new Uint8Array(tranBytes)], 'tran1.tran.tran', { type: 'application/octet-stream' });

    const looseItem = {
      kind: 'file',
      getAsFile: () => looseFile,
      webkitGetAsEntry: () => ({ isFile: true, isDirectory: false, name: 'myac.ac' }),
    };
    const dirItem = {
      kind: 'file',
      getAsFile: () => null,
      webkitGetAsEntry: () => ({
        isFile: false,
        isDirectory: true,
        name: 'run-folder',
        createReader: () => {
          let read = false;
          return {
            readEntries: (cb: (entries: unknown[]) => void) => {
              if (read) { cb([]); return; }
              read = true;
              cb([{
                isFile: true,
                isDirectory: false,
                name: 'tran1.tran.tran',
                file: (ok: (f: File) => void) => ok(folderFile),
              }]);
            },
          };
        },
      }),
    };

    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [looseFile],
        items: [looseItem, dirItem],
      },
    });
    document.querySelector('[data-testid="app-root"]')?.dispatchEvent(event);
  }, { acBytes, tranBytes });

  const dialog = page.getByTestId('spectre-import-dialog');
  await expect(dialog).toBeVisible();

  const analyses = dialog.getByTestId('spectre-analysis-list');
  await expect(analyses).toContainText('myac.ac');
  await expect(analyses).toContainText('run-folder/');

  await analyses.getByRole('option', { name: /run-folder\// }).click();
  await dialog.getByTestId('spectre-select-all-shown').click();
  await dialog.getByTestId('spectre-open-confirm').click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('import-error')).toHaveCount(0);
  await expect(page.getByTestId('chart-plot-pane-1').locator('.trace-source .recharts-line-curve')).toHaveCount(2);
});
