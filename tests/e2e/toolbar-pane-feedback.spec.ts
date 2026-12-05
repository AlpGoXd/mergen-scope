import { expect, test } from '@playwright/test';
import { setGrid } from './pane-grid-helpers';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

test('grid limit follows the Larger grids setting and survives reload', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('grid-size-button').click();
  await expect(page.getByTestId('grid-size-cell-4-4')).toBeVisible();
  await expect(page.getByTestId('grid-size-cell-6-6')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'App settings' });
  const grids = settings.getByRole('group', { name: 'Larger grids' });
  await expect(settings.getByText('Not tested for speed above 4 × 4.')).toBeVisible();
  await grids.getByRole('button', { name: '6 × 6', exact: true }).click();
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await setGrid(page, 1, 5);
  await expect(page.locator('[data-testid^="chart-pane-header-"]')).toHaveCount(5);
  await page.reload();
  await page.getByTestId('grid-size-button').click();
  await expect(page.getByTestId('grid-size-cell-6-6')).toBeVisible();
  await expect(page.getByTestId('grid-size-cell-8-8')).toHaveCount(0);
});

test('legacy experimental preference migrates to the grid limit', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mergen-experimental-eight-panes', 'true'));
  await page.goto('/app.html');
  await page.getByTestId('grid-size-button').click();
  await expect(page.getByTestId('grid-size-cell-8-8')).toBeVisible();
  expect(await page.evaluate(() => [localStorage.getItem('mergen-experimental-grid-max'), localStorage.getItem('mergen-experimental-eight-panes')])).toEqual(['8', null]);
});
