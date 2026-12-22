import { expect, test } from '@playwright/test';
import path from 'node:path';
import { addAnalysis, openAnalysisPanel } from './analysis-helpers';
import { setGrid } from './pane-grid-helpers';
import { answerAppDialogIfShown } from './workspace-helpers';

const SAMPLE_FILE = path.resolve('test files/cascade_ip3_-15dBm.DAT');
const SECOND_FILE = path.resolve('test files/scope_1khz_sine_100ksps.csv');

async function openSample(page: import('@playwright/test').Page, filePath = SAMPLE_FILE) {
  await page.locator('[data-testid="app-open-input"]').setInputFiles(filePath);
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible({ timeout: 10000 });
}

test.describe('Results pane', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/app.html');
    await openSample(page);
  });

  test('Show in pane from the card menu, replace, removed state + Undo, save and reopen, and file open isolation', async ({ page }) => {
    // A long walk through the whole pane life cycle: a busy computer needs more than the usual 30 s.
    test.setTimeout(60_000);
    await setGrid(page, 2, 1);

    // Add two Measure cards: Peak Table and Bandwidth.
    const peakCard = await addAnalysis(page, 'Peak Table');
    const bwCard = await addAnalysis(page, 'Bandwidth');

    // 1. Show Peak Table in Pane 2 via the card ⋯ menu.
    await peakCard.getByRole('button', { name: 'Peak Table actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Show in pane…' }).click();
    await expect(page.getByRole('menuitem', { name: /Pane 1/ })).toHaveAttribute('aria-disabled', 'true');
    await page.getByRole('menuitem', { name: 'Pane 2 · empty' }).click();

    await expect(page.getByTestId('results-pane-pane-2')).toBeVisible();
    await expect(page.getByTestId('results-source-chip-pane-2')).toContainText('Peak Table');
    await expect(peakCard.getByRole('button', { name: 'In Pane 2', exact: true })).toBeVisible();

    // 2. Replace Pane 2 with Bandwidth via the card ⋯ menu.
    await bwCard.getByRole('button', { name: 'Bandwidth actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Show in pane…' }).click();
    await page.getByRole('menuitem', { name: /Pane 2 · replaces Peak Table/ }).click();

    await expect(page.getByTestId('results-source-chip-pane-2')).toContainText('Bandwidth');
    await expect(page.getByTestId('results-row-pane-2-0')).toBeVisible();

    // 3. Remove Bandwidth card -> removed state appears, clicking Undo brings it back.
    await bwCard.getByRole('button', { name: 'Remove Bandwidth', exact: true }).click();
    const removed = page.getByTestId('results-removed-pane-2');
    await expect(removed).toBeVisible();
    await expect(removed).toContainText('Bandwidth was removed');
    await removed.getByRole('button', { name: 'Undo', exact: true }).click();

    await expect(page.getByTestId('results-removed-pane-2')).toHaveCount(0);
    await expect(page.getByTestId('results-source-chip-pane-2')).toContainText('Bandwidth');
    await expect(page.getByTestId('results-row-pane-2-0')).toBeVisible();

    // 4. Save workspace JSON and reopen -> Results pane is preserved.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save', exact: true }).click(),
    ]);
    const savedPath = await download.path();
    expect(savedPath).toBeTruthy();

    await page.goto('/app.html');
    await page.locator('[data-testid="app-open-input"]').setInputFiles(savedPath!);
    await answerAppDialogIfShown(page, 'Replace workspace', 1500);
    await expect(page.getByTestId('results-pane-pane-2')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('results-source-chip-pane-2')).toContainText('Bandwidth');

    // 5. Opening another file must not land traces in the Results pane.
    await page.getByTestId('chart-pane-pane-2').click();
    await page.locator('[data-testid="app-open-input"]').setInputFiles(SECOND_FILE);
    await answerAppDialogIfShown(page, 'Import', 3000);
    await expect(page.getByTestId('results-pane-pane-2')).toBeVisible();
    await expect(page.getByTestId('results-source-chip-pane-2')).toContainText('Bandwidth');
  });

  test('drag a Measure card onto an empty pane', async ({ page }) => {
    await setGrid(page, 2, 1);
    const peakCard = await addAnalysis(page, 'Peak Table');
    await openAnalysisPanel(page);

    const cardTestId = await peakCard.getAttribute('data-testid');
    const instanceId = cardTestId?.replace('analysis-card-', '') ?? '';
    expect(instanceId).toBeTruthy();

    const handle = page.getByTestId(`analysis-drag-handle-${instanceId}`);
    const targetPane = page.getByTestId('chart-pane-pane-2');

    // Drag with HTML5 DataTransfer carrying application/x-mergen-analysis.
    const dataTransfer = await page.evaluateHandle((id) => {
      const dt = new DataTransfer();
      dt.setData('application/x-mergen-analysis', id);
      return dt;
    }, instanceId);

    await handle.dispatchEvent('dragstart', { dataTransfer });
    await expect(page.getByTestId('results-drop-overlay-pane-2')).toBeVisible();
    await expect(page.getByTestId('results-new-pane-drop-strip')).toBeVisible();
    await targetPane.dispatchEvent('dragover', { dataTransfer });
    await targetPane.dispatchEvent('drop', { dataTransfer });
    await handle.dispatchEvent('dragend', { dataTransfer });

    await expect(page.getByTestId('results-pane-pane-2')).toBeVisible();
    await expect(page.getByTestId('results-source-chip-pane-2')).toContainText('Peak Table');
  });
});
