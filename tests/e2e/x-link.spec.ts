import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'path';
import { acceptImport } from './import-helpers';
import { setGrid } from './pane-grid-helpers';
import { linkX } from './x-link-helpers';

// Opt-in X linking (decided 11 Nov): panes start unlinked; the header's link chip links them.
const fixture = resolve(process.cwd(), 'test files/cascade_ip3_-12dBm.DAT');
const pane = (page: Page, id: number) => page.getByTestId(`chart-pane-pane-${id}`);
const plot = (page: Page, id: number) => page.getByTestId(`chart-plot-pane-${id}`);
const chip = (page: Page, id: number) => page.getByTestId(`x-link-chip-pane-${id}`);
const ticks = async (page: Page, id: number) => (await plot(page, id).locator('.recharts-xAxis .recharts-cartesian-axis-tick-value').allTextContents()).join(' | ');

test.use({ contextOptions: { reducedMotion: 'reduce' } });


async function setup(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(fixture);
  await expect(plot(page, 1)).toBeVisible();
  await setGrid(page, 2, 2);
  const trace = page.locator('[data-testid^="trace-row-"]').first();
  await trace.getByTitle('Show in panes').click();
  for (const n of [2, 4]) await page.getByRole('menu', { name: 'Show in' }).getByRole('menuitemcheckbox', { name: new RegExp(`Pane ${n}\\b`) }).click();
  await page.keyboard.press('Escape');
  await expect(chip(page, 4)).toContainText('Hz');
}

async function zoom(page: Page, id: number) {
  const box = await plot(page, id).boundingBox();
  if (!box) throw new Error('Missing plot');
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up({ button: 'right' });
}

test('diagonal selection links, adds to and unlinks a group; zoom follows', async ({ page }) => {
  await setup(page);
  await page.getByTestId('link-x-mode-button').click();
  for (const n of [1, 4]) await page.getByTestId(`link-x-pane-pane-${n}`).click();
  await expect(page.getByTestId('link-x-apply')).toHaveText('Link 2 panes as A · Hz');
  await page.getByTestId('link-x-apply').click();
  for (const n of [1, 2]) await page.getByTestId(`link-x-pane-pane-${n}`).click();
  await expect(page.getByTestId('link-x-apply')).toHaveText('Add 1 pane to A · Hz');
  await page.getByTestId('link-x-apply').click();
  await page.getByTestId('link-x-mode-button').click();
  for (const n of [1, 2, 4]) await expect(chip(page, n)).toContainText('A Hz');
  const before = await ticks(page, 4);
  await zoom(page, 1);
  await expect.poll(() => ticks(page, 4)).not.toBe(before);
  await chip(page, 1).click();
  await expect(page.getByTestId('x-link-chip-edit')).toBeVisible();
  await page.getByTestId('x-link-chip-edit').click();
  await expect(page.getByTestId('link-x-apply')).toHaveText('Unlink group A');
  await page.getByTestId('link-x-apply').click();
  await page.getByTestId('link-x-mode-button').click();
  await expect(chip(page, 1)).not.toContainText('A Hz');
});

test('time and frequency units cannot be selected together', async ({ page }) => {
  await setup(page);
  await pane(page, 3).evaluate(target => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['Time (s),A (V)\n0,1\n1,2\n2,3\n'], 'time.csv', { type: 'text/csv' }));
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await acceptImport(page);
  await page.getByTestId('link-x-mode-button').click();
  await page.getByTestId('link-x-pane-pane-1').click();
  await expect(page.getByTestId('link-x-pane-pane-3')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('link-x-pane-hint-pane-3')).toContainText('time');
});

test('fitted linked panes show the X range of the whole group', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(fixture);
  await expect(plot(page, 1)).toBeVisible();
  await setGrid(page, 1, 2);
  await pane(page, 2).evaluate(target => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['Frequency (Hz),A (dBm)\n1000000000,0\n1500000000,1\n2000000000,0\n'], 'wide.csv', { type: 'text/csv' }));
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await acceptImport(page);
  await expect(chip(page, 2)).toContainText('Hz');
  const xScale = async (id: number) => ((await page.getByTestId(`chart-pane-header-pane-${id}`).locator('.ph-scale').textContent()) ?? '').split(' · ')[0];
  expect(await xScale(1)).not.toBe(await xScale(2));
  await linkX(page, 2, 1);
  await expect.poll(() => xScale(1)).toBe(await xScale(2));
});

test('the footer links the selected panes, and Done only closes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles('test files/cascaded chain.s2p');
  await expect(page.locator('[data-testid^="trace-row-"]')).toHaveCount(2);
  await setGrid(page, 2, 1);
  await page.locator('[data-testid^="trace-row-"]').nth(1).locator('.lp-trace__handle').dragTo(page.getByTestId('chart-pane-pane-2').locator('.ph-title'));
  await page.getByTestId('link-x-mode-button').click();
  await page.getByTestId('link-x-pane-pane-1').click();
  await expect(page.getByTestId('footer-link-apply')).toHaveCount(0);
  await page.getByTestId('link-x-pane-pane-2').click();
  const apply = page.getByTestId('footer-link-apply');
  await expect(apply).toHaveText('Link 2 panes as A · Hz');
  await apply.click();
  await expect(apply).toHaveCount(0);
  await page.getByTestId('footer-session-done').click();
  await expect(page.getByTestId('footer-session-actions')).toHaveCount(0);
  for (const id of ['pane-1', 'pane-2']) await expect(page.getByTestId(`chart-pane-header-${id}`).getByRole('button', { name: /linked|group A|X link/i }).first()).toBeVisible();
});
