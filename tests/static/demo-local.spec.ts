import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

test('Try a demo opens a bundled demo workspace from a directly opened file:// build', async ({ page }) => {
  await page.goto(pathToFileURL(resolve('dist/app.html')).href);
  await page.getByRole('button', { name: 'Try a demo' }).click();
  await expect(page.getByTestId('demo-chooser')).toBeVisible();

  await page.getByTestId('demo-card-vna').click();
  await expect(page.getByTestId('demo-chooser')).toHaveCount(0);
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  await expect(page.getByTestId('import-error')).toHaveCount(0);
});
