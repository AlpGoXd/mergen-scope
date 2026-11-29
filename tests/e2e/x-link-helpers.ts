import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/** Select two compatible panes and apply the Link X tool. */
export async function linkX(page: Page, from: number, to: number): Promise<void> {
  await page.getByTestId('link-x-mode-button').click();
  await page.getByTestId(`link-x-pane-pane-${from}`).click();
  await page.getByTestId(`link-x-pane-pane-${to}`).click();
  await page.getByTestId('link-x-apply').click();
  await page.getByTestId('link-x-mode-button').click();
  await expect(page.getByTestId(`x-link-chip-pane-${from}`)).toContainText('A');
}
