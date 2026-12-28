import { mkdir, readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { answerAppDialog } from './workspace-helpers';
import { setGrid } from './pane-grid-helpers';

const sweep = '# MHz S RI R 50\n26 0.55 0\n27 0.35 0\n28 0.1 0\n29 0.3 0\n30 0.5 0\n';
const picker = (page: Page) => page.getByTestId('app-open-input');
const switcher = (page: Page) => page.getByRole('button', { name: 'Presets & modes' });

async function installPreset(page: Page) {
  await expect(switcher(page)).toHaveCount(0);
  await picker(page).setInputFiles('tests/fixtures/plugins/antenna-check.plugin.js');
  await answerAppDialog(page, 'Install');
  await page.getByRole('button', { name: 'Close plugins', exact: true }).click();
  await expect(switcher(page)).toBeVisible();
}

async function openSweep(page: Page, name: string, source = sweep) {
  await picker(page).setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(source) });
}

async function capture(page: Page, name: string) {
  if (!process.env.PW_MODE_SCREENSHOTS) return;
  const directory = '.scratch/mode-screens';
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, animations: 'disabled' });
}

for (const width of [1280, 1440]) {
  test(`uses the antenna guide and restores full workspace at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/app.html');
    await installPreset(page);
    const panes = page.locator('.pane-layout-cell');
    await setGrid(page, 2, 2);
    await expect(panes).toHaveCount(4);
    const originalIds = await panes.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-pane-id')));
    const mark = page.getByRole('button', { name: 'Mark', exact: true });
    await mark.click();
    await expect(mark).toHaveAttribute('aria-expanded', 'false');
    await switcher(page).click();
    await page.getByRole('menuitem', { name: 'Enter Antenna (simple)' }).click();
    const guide = page.getByTestId('plugin-mode-guide');
    await expect(panes).toHaveCount(3);
    await expect(panes.nth(2)).toHaveCSS('grid-column-end', '4');
    await expect(guide).toContainText('Missing traces');
    await expect(page.getByRole('button', { name: 'Open', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
    await expect(page.locator('.lp')).toHaveCount(0);
    await expect(page.locator('.footer-bar')).toHaveCount(0);
    await expect(mark).toHaveAttribute('aria-expanded', 'true');

    await openSweep(page, 'antenna.s1p');
    await expect(guide).toContainText('1.222');
    await expect(guide).toContainText('28 MHz');
    await expect(page.getByTestId('smith-plot')).toBeVisible();
    const dataTransfer = await page.evaluateHandle(source => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([source], 'second.s1p', { type: 'text/plain' }));
      return transfer;
    }, sweep.replace('28 0.1', '28 0.2'));
    await page.getByTestId('app-root').dispatchEvent('drop', { dataTransfer });
    await expect(guide).toContainText('1.5');
    const source = guide.getByRole('combobox', { name: 'S11' });
    await expect(source).toContainText('Newest · second.s1p');
    await source.selectOption({ label: 'antenna.s1p' });
    await expect(guide).toContainText('1.222');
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
    await expect(panes).toHaveCount(4);
    expect(await panes.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-pane-id')))).toEqual(originalIds);
    await expect(page.locator('.footer-bar')).toBeVisible();
    await expect(page.locator('.lp-file')).toHaveCount(2);
    await expect(page.locator('.lp-file').first()).toContainText('antenna.s1p');
    await expect(mark).toHaveAttribute('aria-expanded', 'false');
    await capture(page, `mode-off-${width}`);
    await switcher(page).click();
    await page.getByRole('menuitem', { name: 'Enter Antenna (simple)' }).click();
    await expect(panes).toHaveCount(3);
    await expect(guide).toContainText('1.5');
    await page.getByRole('button', { name: 'Full workspace', exact: true }).click();
    await expect(panes).toHaveCount(4);
    expect(await panes.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-pane-id')))).toEqual(originalIds);
    await expect(page.locator('.lp-file')).toHaveCount(2);
  });
}

test('a mode can remove the markers and lines the user added', async ({ page }) => {
  await page.goto('/app.html');
  await installPreset(page);
  await openSweep(page, 'antenna.s1p');
  await switcher(page).click();
  await page.getByRole('menuitem', { name: 'Enter Antenna (simple)' }).click();
  const clear = page.getByRole('button', { name: 'Clear marks' });
  await expect(clear).toBeDisabled();
  await page.getByRole('button', { name: 'New Marker' }).click();
  const chart = page.locator('.recharts-wrapper').first();
  const box = (await chart.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.5);
  await expect(page.getByText(/^M3 /).first()).toBeVisible();
  await clear.click();
  await expect(page.getByText(/^M3 /)).toHaveCount(0);
  await expect(page.getByTestId('plugin-mode-guide')).toContainText('1.222');
  await expect(clear).toBeDisabled();
});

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

test('saves the full layout and loads a workspace without leaving the mode', async ({ page }) => {
  await page.goto('/app.html');
  await installPreset(page);
  await setGrid(page, 2, 2);
  await switcher(page).click();
  await page.getByRole('menuitem', { name: 'Enter Antenna (simple)' }).click();
  const guide = page.getByTestId('plugin-mode-guide');
  const panes = page.locator('.pane-layout-cell');
  await openSweep(page, 'first.s1p');
  await expect(guide).toContainText('1.222');
  const saving = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const path = await (await saving).path();
  const buffer = await readFile(path);
  expect(JSON.parse(buffer.toString('utf8'))).toMatchObject({ snapshot: {
    layout: { paneOrder: ['pane-1', 'pane-2', 'pane-3', 'pane-4'] },
    files: [{ fileName: 'first.s1p' }],
    markers: [],
  } });
  await openSweep(page, 'second.s1p', sweep.replace('28 0.1', '28 0.2'));
  await expect(guide).toContainText('1.5');
  await picker(page).setInputFiles({ name: 'saved.json', mimeType: 'application/json', buffer });
  await answerAppDialog(page, 'Replace');
  await expect(guide).toContainText('1.222');
  await expect(panes).toHaveCount(3);
  await page.getByRole('button', { name: 'Full workspace', exact: true }).click();
  await expect(panes).toHaveCount(4);
  await expect(page.locator('.lp-file')).toHaveCount(1);
  await expect(page.locator('.lp-file')).toContainText('first.s1p');
  await page.keyboard.press('Control+z');
  await expect(panes).toHaveCount(4);
  await expect(page.locator('.lp-file')).toHaveCount(2);
});

test('Connect opens a usable device card from a hidden sidebar at 1920px', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/app.html');
  await installPreset(page);
  await picker(page).setInputFiles('tests/fixtures/plugins/simulated-spectrum.plugin.js');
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
