import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';
import { acceptImport } from './import-helpers';
import { setGrid } from './pane-grid-helpers';
import { linkX } from './x-link-helpers';

const pane = (page: Page, id: number) => page.getByTestId(`chart-pane-pane-${id}`);
const paneTitle = (page: Page, title: string) => page.getByText(title, { exact: true }).and(page.locator('.ph-title'));
const paneFrame = (page: Page, title: string) => page.locator('.pane-layout-cell').filter({ has: paneTitle(page, title) });
const frequencyFixture = resolve('test files/cascade_ip3_-12dBm.DAT');

test.use({ contextOptions: { reducedMotion: 'reduce' } });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
});

test('grid size uses keyboard and focus returns to the button', async ({ page }) => {
  const button = page.getByTestId('grid-size-button');
  await button.click();
  await expect(page.getByTestId('grid-size-cell-1-1')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('grid-size-cell-2-2')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button).toContainText('2 × 2');
  await expect(button).toBeFocused();
  await expect(page.locator('[data-testid^="chart-pane-header-"]')).toHaveCount(4);
  const boxes = await Promise.all([1, 2, 3, 4].map(n => pane(page, n).boundingBox()));
  const [a, b, c, d] = boxes;
  if (!a || !b || !c || !d) throw new Error('Missing grid panes');
  expect(b.x).toBeGreaterThan(a.x);
  expect(c.y).toBeGreaterThan(a.y);
  expect(d.x).toBeGreaterThan(c.x);
});

test('chart-view gap drag and keyboard resizing survive save and reopen', async ({ page }) => {
  const plot = page.getByTestId('chart-plot-pane-1');
  const gridSize = page.getByTestId('grid-size-button');
  await page.getByTestId('app-open-input').setInputFiles(frequencyFixture);
  await expect(plot).toBeVisible();
  await setGrid(page, 2, 2);
  const gap = page.getByTestId('layout-gap-column-0-0');
  const before = await gap.getAttribute('aria-valuenow');
  // The divider's midpoint crosses the horizontal gap. Start inside the top row.
  const position = { x: 4, y: 32 };
  await gap.hover({ position });
  const bounds = await gap.boundingBox();
  if (!bounds) throw new Error('Missing gap');
  await page.mouse.down();
  await page.mouse.move(bounds.x + position.x + 80, bounds.y + position.y, { steps: 5 });
  await expect(gap.getByTestId('layout-gap-drag-percentages')).toBeVisible();
  await page.mouse.up();
  await expect(gap).not.toHaveAttribute('aria-valuenow', before ?? '');
  await gap.focus();
  const dragged = await gap.getAttribute('aria-valuenow');
  await page.keyboard.press('ArrowRight');
  await expect(gap).not.toHaveAttribute('aria-valuenow', dragged ?? '');
  const saved = await gap.getAttribute('aria-valuenow');
  const download = page.waitForEvent('download');
  await page.getByTitle('Save Workspace JSON').click();
  const path = await (await download).path();
  if (!path) throw new Error('Missing workspace download');
  await page.reload();
  await expect(gridSize).toHaveText('Grid: 1 × 1');
  await page.getByTestId('topbar-workspace-input').setInputFiles(path);
  await expect(gridSize).toHaveText('Grid: 2 × 2');
  await expect(plot).toBeVisible();
  await expect(gap).toHaveAttribute('aria-valuenow', saved ?? '');
});

test('closing a corner pane is absorbed by its neighbour', async ({ page }) => {
  await setGrid(page, 2, 2);
  await paneFrame(page, 'Pane 4').getByRole('button', { name: 'Close Pane 4', exact: true }).click();
  await expect(page.locator('.pane-layout-cell')).toHaveCount(3);
  await page.getByTestId('layout-mode-button').click();
  await expect(page.getByRole('button', { name: 'Pane 3, merged 2 by 1', exact: true })).toBeVisible();
});

test('linked stacked panes suppress upper X ticks', async ({ page }) => {
  await page.getByTestId('app-open-input').setInputFiles(frequencyFixture);
  await expect(page.getByTestId('chart-plot-pane-1')).toBeVisible();
  await setGrid(page, 1, 2);
  await page.locator('[data-testid^="trace-row-"]').first().getByTitle('Show in panes').click();
  await page.getByRole('menu', { name: 'Show in' }).getByRole('menuitemcheckbox', { name: /Pane 2/ }).click();
  await page.keyboard.press('Escape');
  await linkX(page, 1, 2);
  await expect(page.getByTestId('chart-plot-pane-1').locator('.recharts-xAxis .recharts-cartesian-axis-tick')).toHaveCount(0);
  await expect(page.getByTestId('chart-plot-pane-2').locator('.recharts-xAxis .recharts-cartesian-axis-tick').first()).toBeVisible();
});

test('closing a pane surrounded by protruding neighbours clears it in place', async ({ page }) => {
  await setGrid(page, 3, 3);
  await page.getByTestId('layout-mode-button').click();
  // Pane titles renumber after each merge. Work around the centre from the left.
  for (const [first, second] of [[1, 4], [2, 3], [4, 7], [5, 6]] as const) {
    await page.getByRole('button', { name: `Pane ${first}`, exact: true }).click();
    await page.getByRole('button', { name: `Pane ${second}`, exact: true }).click();
    await page.getByTestId('layout-merge').click();
  }
  await page.getByTestId('layout-mode-button').click();
  const centre = paneFrame(page, 'Pane 3');
  await paneTitle(page, 'Pane 3').click();
  await page.getByTestId('app-open-input').setInputFiles(frequencyFixture);
  const plot = centre.getByTestId(/^chart-plot-/);
  await expect(plot).toBeVisible();
  await centre.getByTitle('Pane settings').click();
  await page.getByRole('button', { name: 'Close pane', exact: true }).click();
  await expect(centre).toBeVisible();
  await expect(page.locator('.pane-layout-cell')).toHaveCount(5);
  await expect(plot).toHaveCount(0);
  await expect(page.getByText(/Pane 3 was cleared, not closed/)).toBeVisible();
});

test('opening a file into a full grid appends one full-width bottom pane', async ({ page }) => {
  const open = page.getByTestId('app-open-input');
  await open.setInputFiles(frequencyFixture);
  await expect(page.getByTestId('chart-plot-pane-1')).toBeVisible();
  await setGrid(page, 2, 2);

  // All four panes already show frequency data, so a time trace needs its own pane.
  await page.locator('[data-testid^="trace-row-"]').first().getByTitle('Show in panes').click();
  const menu = page.getByRole('menu', { name: 'Show in' });
  for (const number of [2, 3, 4]) {
    await menu.getByRole('menuitemcheckbox', { name: new RegExp(`^Pane ${number} ·`) }).click();
  }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(/^chart-plot-pane-/)).toHaveCount(4);

  await open.setInputFiles({
    name: 'time.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Time (s),A (V)\n0,1\n1,2\n2,3\n'),
  });
  await acceptImport(page);
  await expect(page.getByTestId('grid-size-button')).toHaveText('Grid: 2 × 3');
  await expect(page.locator('.pane-layout-cell')).toHaveCount(5);
  await expect(paneFrame(page, 'Pane 5').getByTestId(/^chart-plot-/)).toBeVisible();

  await page.getByTestId('layout-mode-button').click();
  await expect(page.getByRole('button', { name: 'Pane 5, merged 2 by 1', exact: true })).toBeVisible();
  const [left, right, bottom] = await Promise.all(['Pane 3', 'Pane 4', 'Pane 5'].map(title => paneFrame(page, title).boundingBox()));
  if (!left || !right || !bottom) throw new Error('Missing bottom grid rows');
  expect(bottom.x).toBeCloseTo(left.x, 0);
  expect(bottom.x + bottom.width).toBeCloseTo(right.x + right.width, 0);
  expect(bottom.y).toBeGreaterThan(Math.max(left.y + left.height, right.y + right.height));
});
