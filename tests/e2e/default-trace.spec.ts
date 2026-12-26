import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { addAnalysis } from './analysis-helpers';

// Markers follow the click instead: see marker-placement.spec.ts.
test('analysis defaults to the first visible trace', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  const first = page.locator('[data-testid^="trace-row-"]').first();
  await expect(first.locator('.lp-trace')).toHaveAttribute('title', 'cascade_ip3_-12dBm.DAT');
  const name = 'cascade_ip3_-12dBm Tr1';
  const card = await addAnalysis(page, 'Range Statistics');
  await expect(card.locator('.an-select').first()).toContainText(name);
});
