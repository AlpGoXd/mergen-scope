import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';

export const LEGACY_DEMO_PATH = resolve('tests/fixtures/legacy-demo.json');

/**
 * Open the legacy 2x2 workspace fixture through the normal workspace open input,
 * for specs that test export, FFT placement, or TikZ preview rather than the demos themselves.
 */
export async function openLegacyDemo(page: Page, url = '/app.html'): Promise<void> {
  await page.goto(url);
  await page.getByTestId('topbar-workspace-input').setInputFiles(LEGACY_DEMO_PATH);
  await expect(page.getByTestId('chart-pane-pane-3').locator('.recharts-line').first()).toBeVisible();
}
