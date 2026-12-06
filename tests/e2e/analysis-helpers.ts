import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

/** Opens the right panel through the top-bar Analysis chip (it holds only Analysis). */
export async function openAnalysisPanel(page: Page): Promise<void> {
  if (!(await page.locator('.an-panel').isVisible().catch(() => false))) await page.getByRole('button', { name: 'Analysis', exact: true }).click();
  await expect(page.locator('.an-panel')).toBeVisible();
}

/** The card whose title starts with `title`. */
export function analysisCard(page: Page, title: string | RegExp): Locator {
  return page.locator('.an-card').filter({ has: page.locator('.an-card__title', { hasText: title }) });
}

/** "+ Add analysis", pick the tool by title, and return its card. */
export async function addAnalysis(page: Page, title: string): Promise<Locator> {
  await openAnalysisPanel(page);
  await page.locator('.an-panel__head').getByRole('button', { name: '+ Add analysis' }).click();
  await page.getByRole('option', { name: new RegExp(`^${title}`) }).click();
  const card = analysisCard(page, title);
  await expect(card.first()).toBeVisible();
  return card.first();
}

/** Switches an Eye card to its Results, Setup or Traces tab (a no-op when it is already selected). */
export async function eyeTab(card: Locator, name: 'Results' | 'Setup' | 'Traces'): Promise<void> {
  const tab = card.getByRole('tab', { name: new RegExp(`^${name}\\b`) });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

async function openHead(head: Locator): Promise<void> {
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
}

/** Opens the Signal, Clock or View section of an Eye card's Setup tab. */
export async function eyeSection(card: Locator, name: 'Signal' | 'Clock' | 'View'): Promise<void> {
  await eyeTab(card, 'Setup');
  await openHead(card.getByRole('button', { name: new RegExp(`^${name}\\b`) }));
}

/** Opens a result group (Amplitude, Timing, Eyes, PAM4, Statistics …) on an Eye card's Results tab. */
export async function eyeGroup(card: Locator, name: string): Promise<void> {
  await eyeTab(card, 'Results');
  await openHead(card.getByRole('button', { name: new RegExp(`^${name}\\b`) }));
}
