import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';

const RC_FILTER_BIN_DIR = resolve('tests/fixtures/spectre/rc-filter/binary');
const MYAC_BIN = resolve('tests/fixtures/spectre/rc-filter/binary/myac.ac');
const TRAN1_BIN = resolve('tests/fixtures/spectre/rc-filter/binary/tran1.tran.tran');
const EMPTY_SPECTRE_DIR = resolve('tests/fixtures/siglent-sds');

test('opens rc-filter/binary Spectre folder, picks myac, and plots a trace without Import settings', async ({ page }) => {
  await page.goto('/app.html');

  // Open results folder via the hidden webkitdirectory input.
  await page.getByTestId('app-open-folder-input').setInputFiles(RC_FILTER_BIN_DIR);

  const dialog = page.getByTestId('spectre-import-dialog');
  await expect(dialog).toBeVisible();

  // Disabled analyses (mydc, myop, info) are shown with their reason.
  await expect(dialog.getByText('Only time and frequency results can be opened').first()).toBeVisible();

  // Pick myac on the left, search and select "out" on the right, and open.
  await dialog.getByTestId('spectre-analysis-myac-ac').click();
  await dialog.getByTestId('spectre-signal-search').fill('out');
  await dialog.getByTestId('spectre-signal-row-out').click();
  await dialog.getByTestId('spectre-open-confirm').click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('chart-plot-pane-1').locator('.trace-source .recharts-line-curve')).toHaveCount(1);
  await expect(page.getByTestId('chart-plot-pane-1')).toContainText('Frequency (Hz)');

  // Verify the file card appears and does NOT offer "Import settings…".
  const fileName = 'binary/myac';
  await expect(page.locator('.lp-file--header .lp-name').filter({ hasText: fileName })).toBeVisible();
  await page.getByRole('button', { name: `Actions for ${fileName}` }).click();
  await expect(page.getByRole('menuitem', { name: 'Info', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Import settings…' })).toHaveCount(0);
});

test('opens a single Spectre binary transient file through the simulation results dialog', async ({ page }) => {
  await page.goto('/app.html');

  await page.getByTestId('app-open-input').setInputFiles(TRAN1_BIN);

  const dialog = page.getByTestId('spectre-import-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('spectre-select-all-shown').click();
  await dialog.getByTestId('spectre-open-confirm').click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('chart-plot-pane-1').locator('.trace-source .recharts-line-curve')).toHaveCount(2);
  await expect(page.getByTestId('chart-plot-pane-1')).toContainText('Time (s)');
});

test('opens two Spectre result files at once into one simulation results dialog', async ({ page }) => {
  await page.goto('/app.html');

  await page.getByTestId('app-open-input').setInputFiles([MYAC_BIN, TRAN1_BIN]);

  const dialog = page.getByTestId('spectre-import-dialog');
  await expect(dialog).toBeVisible();

  const analyses = dialog.getByTestId('spectre-analysis-list');
  await expect(analyses).toContainText('myac.ac');
  await expect(analyses).toContainText('tran1.tran.tran');

  // Switch to the second file's transient analysis and open its signals.
  await analyses.getByRole('option', { name: /tran1\.tran\.tran/ }).click();
  await dialog.getByTestId('spectre-select-all-shown').click();
  await dialog.getByTestId('spectre-open-confirm').click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('chart-plot-pane-1').locator('.trace-source .recharts-line-curve')).toHaveCount(2);
  await expect(page.getByTestId('chart-plot-pane-1')).toContainText('Time (s)');
});

test('reports an error and opens nothing for a folder without Spectre results', async ({ page }) => {
  await page.goto('/app.html');

  await page.getByTestId('app-open-folder-input').setInputFiles(EMPTY_SPECTRE_DIR);

  await expect(page.getByTestId('spectre-import-dialog')).toHaveCount(0);
  await expect(page.getByText(/No Spectre or Nutmeg simulation results were found/i)).toBeVisible();
  await expect(page.locator('.lp-file--header')).toHaveCount(0);
});
