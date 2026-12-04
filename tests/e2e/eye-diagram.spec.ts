import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analysisCard, openAnalysisPanel } from './analysis-helpers';
import { acceptImport } from './import-helpers';

test('Eye diagram owns a locked pane through drops, close, undo and workspace reload', async ({ page }) => {
  await page.goto('/app.html');
  const sourcePane = page.getByTestId('chart-pane-pane-1');
  await expect(sourcePane.locator('.ptp-tile')).toHaveCount(6);
  await expect(sourcePane.getByRole('button', { name: 'Eye', exact: true })).toHaveCount(0);
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz.csv'));
  await acceptImport(page);
  await expect(page.getByTestId('chart-plot-pane-1')).toBeVisible();
  await sourcePane.getByTestId('chart-pane-header-pane-1')
    .getByRole('button', { name: 'Chart type: Chart. Change chart type', exact: true }).click();
  const typeMenu = page.locator('.ui-popover[aria-label="Chart type"]');
  await expect(typeMenu).toBeVisible();
  await expect(typeMenu.getByRole('radio', { name: 'Eye', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await openAnalysisPanel(page);
  await page.locator('.an-panel__head').getByRole('button', { name: '+ Add analysis', exact: true }).click();
  const addMenu = page.getByRole('dialog', { name: 'Add analysis', exact: true });
  await addMenu.getByRole('textbox', { name: 'Search analyses', exact: true }).fill('bathtub');
  await addMenu.getByRole('option').filter({ has: page.getByText('Eye diagram', { exact: true }) }).click();
  const card = analysisCard(page, /^Eye diagram$/);
  const eye = page.getByTestId('eye-pane');
  const pane = page.locator('[data-testid^="chart-pane-pane-"]').filter({ has: eye });
  const locked = pane.getByTestId(/^chart-pane-header-/)
    .getByRole('button', { name: /^Eye · .+\. Locked chart type$/ });
  const goToCard = typeMenu.getByRole('button', { name: 'Go to the card', exact: true });
  const closeEye = typeMenu.getByRole('button', { name: 'Close eye', exact: true });
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await expect(card).toContainText('Shown in Pane 2');
  await expect(pane.getByTestId('samples-toggle')).toHaveCount(0);
  await expect(locked).toBeVisible();

  const row = page.locator('[data-testid^="trace-row-"]').first();
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await row.dispatchEvent('dragstart', { dataTransfer: transfer });
  await pane.dispatchEvent('dragover', { dataTransfer: transfer });
  await expect(pane.getByRole('status')).toHaveText("Pane 2 is an Eye pane. Traces can't be dropped on it.");
  await pane.dispatchEvent('drop', { dataTransfer: transfer });
  await row.dispatchEvent('dragend', { dataTransfer: transfer });
  await expect(page.getByTestId('chart-plot-pane-1')).toBeVisible();

  await locked.click();
  await expect(typeMenu).toContainText("so it can't become another type");
  await expect(typeMenu.getByRole('radio')).toHaveCount(0);
  await expect(closeEye).toBeEnabled();
  await goToCard.click();
  await expect(card).toBeFocused();
  await locked.click();
  await closeEye.click();
  await expect(eye).toHaveCount(0);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Show in a pane', exact: true }).click();
  await expect(eye).toBeVisible();

  await card.getByRole('button', { name: 'Remove Eye diagram', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(eye).toHaveCount(0);
  const removalToast = page.locator('.ui-toast').filter({ has: page.getByText('Removed Eye diagram', { exact: true }) });
  await removalToast.getByTestId('toast-undo').click();
  await expect(eye).toBeVisible();
  await locked.click();
  await goToCard.click();
  await expect(card).toBeFocused();

  const saved = page.waitForEvent('download');
  await page.getByTitle('Save Workspace JSON', { exact: true }).click();
  const path = await (await saved).path();
  if (!path) throw new Error('Workspace download unavailable');
  const workspace = readFileSync(path);
  await page.reload();
  await expect(eye).toHaveCount(0);
  await page.getByTestId('topbar-workspace-input').setInputFiles({ name: 'eye-workspace.json', mimeType: 'application/json', buffer: workspace });
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await locked.click();
  await goToCard.click();
  await expect(card).toBeFocused();
});
