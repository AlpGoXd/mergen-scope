import { expect, test } from '@playwright/test';
import { setGrid } from './pane-grid-helpers';
import { acceptImport } from './import-helpers';
import { answerAppDialog } from './workspace-helpers';

const overlay = (page: import('@playwright/test').Page, id: number) => page.getByTestId(`layout-pane-pane-${id}`);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/app.html');
});

test('layout session finishes, undo restores it, and Escape cancels changes', async ({ page }) => {
  await setGrid(page, 2, 2);
  await page.getByTestId('layout-mode-button').click();
  await overlay(page, 1).click();
  await overlay(page, 4).click();
  await expect(page.getByTestId('layout-pane-hint-pane-2')).toHaveText('Joins the merge');
  await expect(page.getByTestId('layout-merge')).toHaveText('Merge 4 panes');
  await page.getByTestId('layout-merge').click();
  await expect(overlay(page, 1)).toHaveAccessibleName(/merged 2 by 2/);
  await page.getByTestId('layout-mode-button').click();
  await page.getByTestId('toast-undo').click();
  await expect(page.locator('[data-testid^="chart-pane-header-"]')).toHaveCount(4);
  await page.getByTestId('layout-mode-button').click();
  await overlay(page, 1).click();
  await overlay(page, 2).click();
  await page.getByTestId('layout-merge').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid^="chart-pane-header-"]')).toHaveCount(4);
});

test('split and swap preserve the grid and move the pane content', async ({ page }) => {
  await setGrid(page, 2, 2);
  await page.getByTestId('layout-mode-button').click();
  await overlay(page, 1).click();
  await overlay(page, 2).click();
  await page.getByTestId('layout-merge').click();
  await overlay(page, 1).click();
  await page.getByTestId('layout-split').click();
  await expect(page.locator('[data-testid^="layout-pane-pane-"]')).toHaveCount(4);
  await overlay(page, 1).click();
  await overlay(page, 3).click();
  const before = await overlay(page, 1).boundingBox();
  await page.getByTestId('layout-swap').click();
  const after = await overlay(page, 1).boundingBox();
  expect(after?.y).not.toBe(before?.y);
});

test('inserts from a gap and dashed edge, and grid size in chart view can be undone', async ({ page }) => {
  await setGrid(page, 2, 1);
  await page.getByTestId('layout-mode-button').click();
  await page.getByTestId('layout-gap-column-0-0').click();
  await expect(page.getByTestId('layout-gap-percentages')).toContainText('%');
  await page.getByTestId('layout-gap-insert').click();
  await expect(page.getByTestId('grid-size-button')).toContainText('3 × 1');
  await page.getByTestId('layout-add-row').click();
  await expect(page.getByTestId('grid-size-button')).toContainText('3 × 2');
  await page.getByTestId('layout-mode-button').click();
  await setGrid(page, 2, 2);
  await page.getByTestId('toast-undo').click();
  await expect(page.getByTestId('grid-size-button')).toContainText('3 × 2');
});

test('deleting a row asks before leaving an incompatible trace unplaced', async ({ page }) => {
  await page.getByTestId('app-open-input').setInputFiles({ name: 'frequency.csv', mimeType: 'text/csv', buffer: Buffer.from('Frequency (Hz),A (dBm)\n100,1\n200,2\n300,3\n') });
  await acceptImport(page);
  await setGrid(page, 1, 2);
  await page.getByTestId('chart-pane-pane-2').evaluate(target => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['Time (s),A (V)\n0,1\n1,2\n2,3\n'], 'time.csv', { type: 'text/csv' }));
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await acceptImport(page);
  await page.getByTestId('layout-mode-button').click();
  await overlay(page, 2).click();
  await page.getByTestId('layout-rows-columns').click();
  await page.getByTestId('layout-delete-rows').click();
  expect(await answerAppDialog(page, 'Delete rows')).toContain('not in a pane');
  await expect(page.getByTestId('grid-size-button')).toContainText('1 × 1');
});

test('arming either tool leaves the Pane zone and Analysis chip in place', async ({ page }) => {
  const pane = page.getByTestId('pane-tool-group');
  const analysis = page.getByRole('button', { name: 'Analysis', exact: true });
  await page.evaluate(async () => { await document.fonts.ready; await Promise.allSettled(document.getAnimations().map(animation => animation.finished)); });
  const before = [await pane.boundingBox(), await analysis.boundingBox()];
  for (const id of ['layout-mode-button', 'link-x-mode-button']) {
    await page.getByTestId(id).click();
    expect([await pane.boundingBox(), await analysis.boundingBox()]).toEqual(before);
    await page.getByTestId(id).click();
  }
});
