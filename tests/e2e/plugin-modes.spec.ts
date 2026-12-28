import { mkdir } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { answerAppDialog } from './workspace-helpers';

const sweep = '# MHz S RI R 50\n26 0.55 0\n27 0.35 0\n28 0.1 0\n29 0.3 0\n30 0.5 0\n';
const picker = (page: Page) => page.getByTestId('app-open-input');
const switcher = (page: Page) => page.getByRole('button', { name: 'Presets & modes' });

async function installPreset(page: Page) {
  await expect(switcher(page)).toHaveCount(0);
  await picker(page).setInputFiles('examples/plugins/antenna-check.plugin.js');
  await answerAppDialog(page, 'Install');
  await page.getByRole('button', { name: 'Close plugins', exact: true }).click();
  await expect(switcher(page)).toBeVisible();
}

async function openSweep(page: Page, name: string) {
  await picker(page).setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(sweep) });
}

async function capture(page: Page, name: string) {
  if (!process.env.PW_MODE_SCREENSHOTS) return;
  const directory = '.scratch/plugin-modes';
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, animations: 'disabled' });
}

for (const width of [1280, 1440]) {
  test(`uses the antenna guide and restores full workspace at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/app.html');
    await installPreset(page);
    const mark = page.getByRole('button', { name: 'Mark', exact: true });
    await mark.click();
    await expect(mark).toHaveAttribute('aria-expanded', 'false');
    await switcher(page).click();
    await page.getByRole('menuitem', { name: 'Enter Antenna (simple)' }).click();
    const guide = page.getByTestId('plugin-mode-guide');
    await expect(guide).toContainText('Missing traces');
    await expect(page.getByRole('button', { name: 'Open', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
    await expect(page.locator('.lp')).toHaveCount(0);
    await expect(page.locator('.footer-bar')).toHaveCount(0);
    await expect(mark).toHaveAttribute('aria-expanded', 'true');

    await openSweep(page, 'antenna.s1p');
    await guide.getByRole('button', { name: 'Apply preset' }).click();
    await expect(guide).toContainText('1.222');
    await expect(guide).toContainText('28 MHz');
    await expect(page.getByTestId('smith-plot')).toBeVisible();
    const planned = guide.getByText('Planned', { exact: true }).locator('..');
    await guide.getByRole('button', { name: 'Planned frequency' }).click();
    const input = guide.getByRole('textbox', { name: 'Planned frequency' });
    await input.fill('28.8 MHz');
    await input.press('Enter');
    await expect(planned).toContainText('29 MHz');
    await expect(planned).not.toContainText('Outside the data');
    await guide.getByRole('button', { name: 'Planned frequency' }).click();
    await input.fill('100 MHz');
    await input.press('Enter');
    await expect(planned).toContainText('Outside the data');
    await page.locator('.ui-toast').waitFor({ state: 'hidden' });
    await capture(page, `mode-on-${width}`);

    await page.getByRole('button', { name: 'Full workspace', exact: true }).click();
    await expect(guide).toHaveCount(0);
    await expect(page.locator('.footer-bar')).toBeVisible();
    await expect(page.locator('.lp-file')).toContainText('antenna.s1p');
    await expect(mark).toHaveAttribute('aria-expanded', 'false');
    await capture(page, `mode-off-${width}`);
  });
}

test('asks which matching trace to use and undoes a preset in one step', async ({ page }) => {
  await page.goto('/app.html');
  await installPreset(page);
  await page.reload();
  await openSweep(page, 'first.s1p');
  await openSweep(page, 'second.s1p');
  await expect(page.locator('.lp-file')).toHaveCount(2);
  await switcher(page).click();
  await page.getByRole('menuitem', { name: 'Apply Antenna check' }).click();
  const dialog = page.getByRole('dialog', { name: 'Antenna check' });
  await expect(dialog.getByRole('button', { name: 'Apply preset' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'S11' }).selectOption({ label: 'second.s1p' });
  await dialog.getByRole('button', { name: 'Apply preset' }).click();
  await expect(page.getByTestId('smith-plot')).toBeVisible();
  // Applying again reuses the preset's panes instead of adding two more.
  await switcher(page).click();
  await page.getByRole('menuitem', { name: 'Apply Antenna check' }).click();
  await dialog.getByRole('combobox', { name: 'S11' }).selectOption({ label: 'second.s1p' });
  await dialog.getByRole('button', { name: 'Apply preset' }).click();
  await expect(page.getByTestId('smith-plot')).toHaveCount(1);
  await page.getByTestId('toast-undo').click();
  await expect(page.getByTestId('smith-plot')).toHaveCount(0);
  await expect(page.locator('.lp-file')).toHaveCount(2);
});

test('Connect opens a usable device card from a hidden sidebar at 1920px', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/app.html');
  await installPreset(page);
  await picker(page).setInputFiles('examples/plugins/simulated-spectrum.plugin.js');
  await answerAppDialog(page, 'Install');
  await page.getByRole('button', { name: 'Close plugins', exact: true }).click();
  await page.getByRole('button', { name: 'Left', exact: true }).click();
  await switcher(page).click();
  await page.getByRole('menuitem', { name: 'Enter Antenna (simple)' }).click();
  await expect(page.locator('.lp')).toHaveCount(0);

  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Simulated Spectrum Analyzer' }).click();
  const device = page.getByRole('group', { name: 'Simulated Spectrum Analyzer' });
  await expect(device.getByRole('button', { name: 'Read', exact: true })).toBeEnabled();
  const exit = page.getByRole('button', { name: 'Full workspace' });
  await expect(exit).toBeInViewport();
  await exit.click();
  await expect(page.locator('.lp')).toHaveCount(0);
});
