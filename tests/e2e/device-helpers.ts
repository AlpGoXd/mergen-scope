import type { Page } from '@playwright/test';

/** Pre-enable the built-in Simulated VNA plugin before page scripts run. */
export async function enableSimulatedVnaPlugin(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-vna': true }));
  });
}
