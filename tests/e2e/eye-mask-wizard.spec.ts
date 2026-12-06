import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { addAnalysis, analysisCard, openAnalysisPanel } from './analysis-helpers';
import { acceptImport } from './import-helpers';

test('creates, renames, deletes and restores a mask while its Eye card keeps measuring', async ({ page }) => {
  test.setTimeout(19_000);
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz-noisy.csv'));
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  const eye = page.getByTestId('eye-pane');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  const mask = card.getByRole('button', { name: 'Mask', exact: true });
  await mask.click();
  await page.getByRole('menuitem', { name: 'New mask…' }).click();
  const wizard = page.getByRole('dialog', { name: 'New mask' });
  await wizard.getByRole('button', { name: 'Hexagon', exact: true }).click();
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByRole('textbox', { name: 'Name' }).fill('My hex');
  await wizard.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('Hit ratio', { exact: true })).toBeVisible();
  await expect(card.getByText('Made with New mask', { exact: true })).toBeVisible();
  await expect(eye.getByTestId('eye-mask').locator('polygon').first()).toBeVisible();
  const measured = await card.getByRole('button', { name: /^Mask My hex/ }).innerText();

  await mask.click();
  await page.getByRole('menuitem', { name: 'Manage my masks…' }).click();
  const manager = page.getByRole('dialog', { name: 'Manage my masks' });
  await manager.getByRole('button', { name: 'Rename My hex' }).click();
  const name = manager.getByRole('textbox', { name: 'Rename My hex' });
  await name.fill('Hex 2');
  await name.press('Enter');
  await expect(mask).toHaveText('Hex 2');
  const result = card.getByRole('button', { name: /^Mask Hex 2/ });
  const renamedMeasurement = measured.replace('My hex', 'Hex 2');
  await expect(result).toHaveText(renamedMeasurement, { useInnerText: true });

  await openAnalysisPanel(page);
  await page.locator('.an-panel__head').getByRole('button', { name: '+ Add analysis', exact: true }).click();
  const addMenu = page.getByRole('dialog', { name: 'Add analysis', exact: true });
  // Recent appears above the catalog and both rows add the same tool.
  await addMenu.getByRole('option').filter({ has: page.getByText('Eye diagram', { exact: true }) }).first().click();
  const secondMask = analysisCard(page, 'Eye diagram').nth(1).getByRole('button', { name: 'Mask', exact: true });
  await secondMask.click();
  const saved = page.getByRole('menuitemcheckbox', { name: /^Hex 2\s*Hexagon$/ });
  await expect(saved).toBeVisible();
  await page.getByRole('menuitem', { name: 'Manage my masks…' }).click();
  await manager.getByRole('button', { name: 'Delete Hex 2' }).click();
  await expect(result).toHaveText(renamedMeasurement, { useInnerText: true });
  await mask.click();
  await expect(page.getByRole('menuitemcheckbox', { name: /Hex 2 \(not in My masks\)/ })).toBeChecked();
  await page.getByTestId('toast-undo').click();
  await mask.click();
  await expect(saved).toBeChecked();
  await expect(result).toHaveText(renamedMeasurement, { useInnerText: true });
});
