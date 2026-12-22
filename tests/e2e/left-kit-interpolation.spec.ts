import { test, expect } from '@playwright/test';

import { acceptImport } from './import-helpers';
import { resolve } from 'node:path';

test('apply interpolation to a file is one undoable change', async ({ page }) => {
 await page.goto('/app.html');
 await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
 const rows = page.locator('[data-testid^="trace-row-"]');
 await rows.first().getByRole('button', { name: 'Lin', exact: true }).click();
 await page.getByRole('menuitemcheckbox', { name: /Previous/ }).click();
 await page.getByRole('button', { name: 'Apply to all traces from this file' }).click();
 await expect(rows.nth(1).getByRole('button', { name: 'Prev', exact: true })).toBeVisible();
 await page.keyboard.press('Control+z');
 await expect(rows.nth(1).getByRole('button', { name: 'Lin', exact: true })).toBeVisible();
 await expect(rows.first().getByRole('button', { name: 'Prev', exact: true })).toBeVisible();
});


test('apply interpolation includes hidden file projections', async ({ page }) => {
 await page.goto('/app.html');
 await page.getByTestId('app-open-input').setInputFiles({ name: 'channels.csv', mimeType: 'text/csv', buffer: Buffer.from('Time (s),CH1 (V),CH2 (V)\n0,1,2\n1,3,4\n2,5,6\n') });
 await acceptImport(page);
 await page.getByRole('button', { name: 'Columns', exact: true }).click();
 const checks = page.locator('label').filter({ has: page.locator('input[type=checkbox]') }).filter({ hasText: /ch/i });
 await checks.nth(1).locator('input').uncheck();
 const row = page.locator('[data-testid^="trace-row-"]').first();
 await row.getByRole('button', { name: /^(Sinc|Lin|Snap)$/ }).click();
 await page.getByRole('menuitemcheckbox', { name: /Previous/ }).click();
 await page.getByRole('button', { name: 'Apply to all traces from this file' }).click();
 await checks.nth(1).locator('input').check();
 await expect(page.locator('[data-testid^="trace-row-"]').nth(1).getByRole('button', { name: 'Prev', exact: true })).toBeVisible();
});

test('the interpolation menu offers Snap to samples and omits Auto', async ({ page }) => {
 await page.goto('/app.html');
 await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
 const row = page.locator('[data-testid^="trace-row-"]').first();
 await row.getByRole('button', { name: 'Lin', exact: true }).click();
 const menu = page.getByRole('menu', { name: 'Interpolation' });
 await expect(menu.getByRole('menuitemcheckbox')).toHaveText([
  'Snap to samples', 'Linear', 'Cubic spline', 'Sinc', 'Nearest', 'Previous', 'Next',
 ]);
 const snap = menu.getByRole('menuitemcheckbox', { name: 'Snap to samples', exact: true });
 await snap.click();
 await expect(row.getByRole('button', { name: 'Snap', exact: true })).toBeVisible();
 await expect(snap).toBeChecked();
});

test('the interpolation and pane badges share one button look', async ({ page }) => {
 await page.goto('/app.html');
 await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
 const row = page.locator('[data-testid^="trace-row-"]').first();
 const look = (selector: string) => row.locator(selector).first().evaluate(element => {
  const style = getComputedStyle(element);
  const box = element.getBoundingClientRect();
  return { font: style.fontFamily, size: style.fontSize, weight: style.fontWeight, radius: style.borderTopLeftRadius,
   border: style.borderTopColor, fill: style.backgroundColor, height: box.height, middle: box.y + box.height / 2 };
 });
 await expect(row.locator('.lp-pane').first()).toHaveText('P1');
 await page.mouse.move(700, 5);
 await expect.poll(async () => JSON.stringify(await look('.lp-trace__interp button')) === JSON.stringify(await look('.lp-pane'))).toBe(true);
});
