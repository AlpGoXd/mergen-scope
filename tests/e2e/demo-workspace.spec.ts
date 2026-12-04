import { expect, test } from '@playwright/test';

test('Try a demo button opens the chooser and loads a recipe workspace', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByRole('button', { name: 'Try a demo' }).click();
  await expect(page.getByTestId('demo-chooser')).toBeVisible();

  await page.getByTestId('demo-card-vna').click();
  await expect(page.getByTestId('demo-chooser')).toHaveCount(0);
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  await expect(page.getByTestId('import-error')).toHaveCount(0);
});

test('?demo=<id> loads the demo directly and removes only the demo query parameter', async ({ page }) => {
  await page.goto('/app.html?demo=spectrum&keep=yes');
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  await expect(page.getByTestId('chart-plot-pane-1')).toBeVisible();
  await expect(page).toHaveURL(/app\.html\?keep=yes$/);
});

test('demo fetch failure from the chooser shows inline error on the card and keeps the chooser open', async ({ page }) => {
  await page.route('**/demo-assets/spectrum/**', route => route.request().url().includes('?') ? route.continue() : route.fulfill({ status: 404 }));
  await page.goto('/app.html?demo=1');
  await expect(page.getByTestId('demo-chooser')).toBeVisible();

  const card = page.getByTestId('demo-card-spectrum');
  await card.click();
  await expect(card).toContainText('The demo could not be loaded.');
  await expect(page.getByTestId('demo-chooser')).toBeVisible();
  await expect(page.getByTestId('app-root')).toBeVisible();
});
