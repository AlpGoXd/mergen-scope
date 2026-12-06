import { expect, test } from '@playwright/test';

// The shipped VNA demo, opened through ?demo=vna with no mocking.
for (const theme of ['light', 'dark'] as const) {
  test(`app.html?demo=vna opens the real VNA demo workspace in ${theme}`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(value => localStorage.setItem('mergen-theme-preference', value), theme);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app.html?demo=vna');
    await expect(page).toHaveURL(/\/app\.html$/);

    await expect(page.locator('[data-testid^="chart-pane-pane-"]')).toHaveCount(3);
    await expect(page.locator('[data-testid^="chart-pane-pane-"]').nth(0).locator('.recharts-line').first()).toBeVisible();
    const smithPane = page.locator('[data-testid^="chart-pane-pane-"]').nth(1).getByTestId('smith-pane');
    await expect(smithPane).toBeVisible();
    await expect(smithPane.getByTestId('smith-active-area')).toHaveCount(0);
    await expect(smithPane.getByTestId('smith-active-badge')).toHaveCount(0);
    await expect(page.locator('[data-testid^="chart-pane-pane-"]').nth(2).locator('.recharts-line').first()).toBeVisible();
    await expect(page.getByTestId('chart-pane-header-pane-1')).toHaveClass(/is-target/);
    await expect(page.locator('[data-testid^="marker-row-"]')).toHaveCount(2);

    // Analysis panel opens automatically with the Bandwidth card.
    await expect(page.locator('.an-card').filter({ hasText: 'Bandwidth' }).locator('.an-result')).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath(`demo-vna-${theme}.png`) });
    expect(errors).toEqual([]);
  });
}
