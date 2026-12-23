import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';

test('renaming a file updates its automatic trace labels in one undo step', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  // The row shortens a name that does not fit, and that depends on the fonts of the computer. The button names it in full.
  const trace = (file: string) => page.locator('[data-testid^="trace-row-"]').first().getByRole('button', { name: `Remove trace ${file}` });
  await expect(trace('cascaded chain.s2p')).toBeVisible();
  await page.getByRole('button', { name: 'Actions for cascaded chain.s2p' }).click();
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'File name' });
  await name.fill('renamed.s2p');
  await name.press('Enter');
  await expect(trace('renamed.s2p')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(trace('cascaded chain.s2p')).toBeVisible();
});
