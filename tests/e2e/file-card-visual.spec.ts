import { test, expect } from '@playwright/test';

import { acceptImport } from './import-helpers';
import { resolve } from 'node:path';

test('network matrix and info remain open together', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await page.getByRole('button', { name: 'Actions for cascaded chain.s2p' }).click();
  await page.getByRole('menuitem', { name: 'Info', exact: true }).click();
  await expect(page.getByTestId('touchstone-cell-S11')).toBeVisible();
  await expect(page.getByText('Port Count', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Matrix', exact: true }).click();
  await expect(page.getByTestId('touchstone-cell-S11')).toBeHidden();
  await expect(page.getByText('Port Count', { exact: true })).toBeVisible();
});

test('a table offers each column as a chip that shows and hides it', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles({ name: 'channels.csv', mimeType: 'text/csv', buffer: Buffer.from('Time (s),CH1 (V),CH2 (V)\n0,1,2\n1,3,4\n2,5,6\n') });
  await acceptImport(page);
  const open = page.getByRole('button', { name: 'Signals', exact: true });
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await open.click();
  const chips = page.getByRole('group', { name: 'Signals' }).getByRole('button');
  await expect(chips).toHaveCount(2);
  await expect(chips.first()).toHaveAttribute('aria-pressed', 'true');
  const rows = page.locator('[data-testid^="trace-row-"]');
  await rows.first().getByRole('button', { name: /^Remove trace/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(chips.first()).toHaveAttribute('aria-pressed', 'false');
  await chips.first().click();
  await expect(rows).toHaveCount(2);
  await expect(chips.first()).toHaveAttribute('aria-pressed', 'true');
  // A second click hides it again, and Undo brings it back.
  await chips.first().click();
  await expect(rows).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(rows).toHaveCount(2);
});

