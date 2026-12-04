import { expect, test } from '@playwright/test';
import { setGrid } from './pane-grid-helpers';
import { acceptImport } from './import-helpers';
import { answerAppDialog } from './workspace-helpers';

const overlay = (page: import('@playwright/test').Page, id: number) => page.getByTestId(`layout-pane-pane-${id}`);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/app.html');
});

test.describe('layout checks', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });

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
  await expect.poll(async () => (await overlay(page, 1).boundingBox())?.y).not.toBe(before?.y);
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

test('Equal sizes from a gap resets every column and row', async ({ page }) => {
  await setGrid(page, 3, 3);
  await page.getByRole('button', { name: 'Edit layout', exact: true }).click();
  const firstColumn = page.getByTestId('layout-gap-column-0-0');
  const secondColumn = page.getByTestId('layout-gap-column-1-0');
  const firstRow = page.getByTestId('layout-gap-row-0-0');
  const secondRow = page.getByTestId('layout-gap-row-1-0');
  await firstColumn.press('Shift+ArrowRight');
  await firstRow.press('Shift+ArrowDown');
  for (const gap of [firstColumn, secondColumn, firstRow, secondRow]) {
    await expect(gap).not.toHaveAttribute('aria-valuetext', '50% · 50%');
  }

  await firstColumn.press('Space');
  const menu = page.getByTestId('layout-gap-menu');
  await expect(menu.getByRole('menuitem', { name: 'Even out' })).toBeVisible();
  await menu.getByTestId('layout-gap-equal-all').click();
  await expect(menu).toBeHidden();
  await expect(firstColumn).toBeFocused();
  for (const gap of [firstColumn, secondColumn, firstRow, secondRow]) {
    await expect(gap).toHaveAttribute('aria-valuetext', '50% · 50%');
  }
});

test('the corner slot grows 3 × 3 to 4 × 4 and one Undo restores 3 × 3', async ({ page }) => {
  await setGrid(page, 3, 3);
  const editLayout = page.getByRole('button', { name: 'Edit layout', exact: true });
  const size = page.getByTestId('grid-size-button');
  await editLayout.click();
  const corner = page.getByTestId('layout-add-both');
  await expect(corner).toHaveAttribute('title', 'Add a column and a row');
  await corner.click();
  await expect(size).toHaveText('Grid: 4 × 4');
  await expect(page.locator('.pane-layout-cell')).toHaveCount(16);
  await expect(corner).toBeDisabled();
  await expect(corner).toHaveAttribute('title', 'The grid is at its 4 × 4 maximum');

  await editLayout.click();
  await page.getByTestId('toast-undo').click();
  await expect(size).toHaveText('Grid: 3 × 3');
  await expect(page.locator('.pane-layout-cell')).toHaveCount(9);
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

test('merging keeps the selected Smith pane, not the empty Chart pane to its left', async ({ page }) => {
  await setGrid(page, 2, 1);
  await page.getByTestId('chart-pane-pane-2').locator('.ptp-tile').filter({ hasText: 'Smith' }).click();
  await expect(page.getByTestId('chart-pane-header-pane-2').getByRole('button', { name: /^Chart type: Smith/ })).toBeVisible();
  await page.getByTestId('layout-mode-button').click();
  await overlay(page, 2).click();
  await overlay(page, 1).click();
  await expect(page.getByTestId('layout-merge')).toHaveAttribute('title', 'Keeps Pane 2 (Smith)');
  await page.getByTestId('layout-merge').click();
  await page.getByTestId('layout-mode-button').click();
  await expect(page.locator('[data-testid^="chart-pane-header-"]')).toHaveCount(1);
  await expect(page.getByTestId('chart-pane-header-pane-2').getByRole('button', { name: /^Chart type: Smith/ })).toBeVisible();
});
});

test('layout motion runs normally and stops entirely under reduced motion', async ({ page }) => {
  const durations = () => page.evaluate(() => {
    const read = (selector: string, pseudo?: string) => Array.from(document.querySelectorAll(selector))
      .map(element => getComputedStyle(element, pseudo ?? null).transitionDuration + '|' + getComputedStyle(element, pseudo ?? null).animationName);
    return {
      cells: read('.pane-layout-cell'),
      controls: read('.layout-pane-control'),
      bar: read('.layout-selection-bar'),
      grips: read('.layout-divider', '::after'),
      animations: document.querySelectorAll('.pane-layout-grid').length
        ? Array.from(document.querySelectorAll('.pane-layout-grid')).flatMap(grid => grid.getAnimations({ subtree: true })).length : 0,
    };
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await setGrid(page, 2, 2);
  await page.getByTestId('layout-mode-button').click();
  await overlay(page, 1).click();
  const normal = await durations();
  expect(normal.controls.every(item => item.startsWith('0.12s'))).toBe(true);
  expect(normal.grips.every(item => item.startsWith('0.12s'))).toBe(true);
  await page.getByTestId('layout-mode-button').click();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByTestId('layout-mode-button').click();
  await overlay(page, 1).click();
  await overlay(page, 2).click();
  await page.getByTestId('layout-merge').click();
  const reduced = await durations();
  expect(reduced.cells.length).toBeGreaterThan(0);
  for (const group of [reduced.cells, reduced.controls, reduced.bar, reduced.grips]) {
    for (const item of group) expect(item).toMatch(/^0s\|none$/);
  }
  expect(reduced.animations).toBe(0);
});
