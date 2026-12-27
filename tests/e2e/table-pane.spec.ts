import { addPane } from './pane-grid-helpers';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';
import { acceptImport } from './import-helpers';
import { linkX } from './x-link-helpers';

const DAT = resolve('test files/cascade_ip3_-12dBm.DAT');

/** Add Pane 2, make it a Table and show every trace in it. */
async function tableInPane2(page: Page): Promise<void> {
  await addPane(page);
  await page.getByTestId('chart-pane-pane-2').locator('.ptp-tile').filter({ hasText: 'Table' }).click();
  await expect(page.getByTestId('table-empty-pane-2')).toBeVisible();
  const rows = page.locator('[data-testid^="trace-row-"]');
  for (let i = 0; i < await rows.count(); i++) {
    await rows.nth(i).getByTitle('Show in panes').click();
    await page.getByRole('menu', { name: 'Show in' }).getByRole('menuitemcheckbox', { name: /Pane 2/ }).click();
    await page.keyboard.press('Escape');
  }
}

async function openCsv(page: Page, name: string, body: string): Promise<void> {
  await page.getByTestId('app-open-input').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(body) });
  await acceptImport(page);
}

test('the Table tile is available and an empty table says what to do', async ({ page }) => {
  await page.goto('/app.html');
  const pane = page.getByTestId('chart-pane-pane-1');
  const tile = pane.locator('.ptp-tile').filter({ hasText: 'Table' });
  await expect(tile).not.toHaveAttribute('aria-disabled', 'true');
  await tile.click();
  const empty = page.getByTestId('table-empty-pane-1');
  await expect(empty).toContainText('Empty table');
  await expect(empty).toContainText('Show traces here from the Traces list (Show in › this pane), or drop a file.');
  await expect(empty.getByRole('button', { name: /Follow/ })).toHaveCount(0);
  await expect(empty.getByRole('button', { name: 'Add traces…' })).toBeVisible();
  const header = page.getByTestId('chart-pane-header-pane-1');
  await header.getByRole('button', { name: 'Chart type: Table. Change chart type' }).click();
  await expect(page.getByRole('radio', { name: /Table/ })).toHaveAttribute('aria-checked', 'true');
});

test('two traces on the same points line up; different points show "–" and nothing invented', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await openCsv(page, 'a.csv', 'Frequency (Hz),A (dB)\n1000000000,-1\n2000000000,-2\n3000000000,-3\n');
  await openCsv(page, 'b.csv', 'Frequency (Hz),B (dB)\n1000000000,-10\n2000000000,-20\n3000000000,-30\n');
  await tableInPane2(page);
  const table = page.getByTestId('table-pane-pane-2');
  await expect(table.getByRole('columnheader')).toHaveCount(3);
  await expect(table.getByRole('columnheader').first()).toHaveText('Frequency (GHz)');
  const body = table.locator('[role="row"]:not(.tbp-head)');
  await expect(body).toHaveCount(3);
  await expect(body.nth(1).getByRole('rowheader')).toHaveText('2');
  await expect(body.nth(1).getByRole('cell')).toHaveText(['−2.00', '−20.00']);
  await expect(table.locator('.tbp-c.is-empty')).toHaveCount(0);
  await expect(table.locator('.tbp-foot')).toContainText('3 rows · 1 → 3 GHz');

  // Open C into Pane 1 (the target pane), then show it in the table too.
  await page.getByTestId('chart-pane-header-pane-1').click();
  await openCsv(page, 'c.csv', 'Frequency (Hz),C (dB)\n1500000000,-5\n3000000000,-6\n');
  const rowC = page.locator('[data-testid^="trace-row-"]').filter({ hasText: 'C' }).last();
  await rowC.getByTitle('Show in panes').click();
  await page.getByRole('menu', { name: 'Show in' }).getByRole('menuitemcheckbox', { name: /Pane 2/ }).click();
  await page.keyboard.press('Escape');
  await expect(table.getByRole('columnheader')).toHaveCount(4);
  await expect(body).toHaveCount(4);
  await expect(body.getByRole('rowheader')).toHaveText(['1.0', '1.5', '2.0', '3.0']);
  // 1.5 GHz exists only in C: A and B show "–", never an interpolated −1.5 / −15.
  await expect(body.nth(1).getByRole('cell')).toHaveText(['–', '–', '−5.00']);
  await expect(body.nth(2).getByRole('cell')).toHaveText(['−2.00', '−20.00', '–']);
  await expect(table.locator('.tbp-c.is-empty')).toHaveCount(4);
  await expect(table).not.toContainText('−1.50');
});

test('the crosshair of a same-unit chart moves the highlighted row, and the row stays when the pointer leaves', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(DAT);
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  await tableInPane2(page);
  const table = page.getByTestId('table-pane-pane-2');
  await expect(table.locator('.tbp-foot')).toContainText('1001 rows');
  await expect(table.locator('.tbp-row.is-cursor')).toHaveCount(0);

  const plot = page.getByTestId('chart-plot-pane-1');
  const box = await plot.boundingBox();
  if (!box) throw new Error('no plot box');
  const y = box.y + box.height * 0.4;
  await page.mouse.move(box.x + box.width * 0.3, y);
  const cursor = table.locator('.tbp-row.is-cursor');
  await expect(cursor).toHaveCount(1);
  await expect(cursor).toHaveAttribute('aria-selected', 'true');
  const first = await cursor.getByRole('rowheader').textContent();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 4 });
  await expect(cursor.getByRole('rowheader')).not.toHaveText(first ?? '');
  const second = await cursor.getByRole('rowheader').textContent();
  // Leave the chart: the row stays.
  await page.mouse.move(box.x + box.width * 0.6, box.y - 60);
  await page.mouse.move(10, 10);
  await expect(cursor.getByRole('rowheader')).toHaveText(second ?? '');
});

test('every point is in a scroll box: a small DOM, wheel scrolling and the cursor row scrolled into view', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(DAT);
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  await tableInPane2(page);
  const table = page.getByTestId('table-pane-pane-2');
  const scroll = table.locator('.tbp-scroll');
  const domRows = await table.locator('[role="row"]').count();
  expect(domRows).toBeGreaterThan(5);
  expect(domRows).toBeLessThan(80);

  // The mouse wheel scrolls the rows.
  await scroll.hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(500);
  await expect(table.getByRole('rowheader').first()).not.toHaveText('1.41990550');
  expect(await table.locator('[role="row"]').count()).toBeLessThan(80);

  // A crosshair on the far right of Pane 1 scrolls its row into view.
  const plot = page.getByTestId('chart-plot-pane-1');
  const box = await plot.boundingBox();
  if (!box) throw new Error('no plot box');
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.4);
  const cursor = table.locator('.tbp-row.is-cursor');
  await expect(cursor).toHaveCount(1);
  await expect(table.locator('.tbp-foot')).toContainText(/Row \d+ of 1001/);
  const area = await scroll.boundingBox();
  const row = await cursor.boundingBox();
  if (!area || !row) throw new Error('no boxes');
  expect(row.y).toBeGreaterThanOrEqual(area.y);
  expect(row.y + row.height).toBeLessThanOrEqual(area.y + area.height + 1);
});

test('a table has no Samples button, and its settings are Chart type then Table › Range', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(DAT);
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  await tableInPane2(page);
  const header = page.getByTestId('chart-pane-header-pane-2');
  await expect(header.getByTestId('samples-toggle')).toHaveCount(0);
  await expect(page.getByTestId('chart-pane-header-pane-1').getByTestId('samples-toggle')).toHaveCount(1);
  await header.getByRole('button', { name: 'Pane settings' }).click();
  const settings = page.locator('.pset');
  const headings = await settings.getByRole('heading').allTextContents();
  expect(headings).toEqual(['Chart type', 'Table']);
  for (const gone of ['Near cursor', 'Every point', 'Own traces']) await expect(settings.getByRole('button', { name: gone })).toHaveCount(0);
  await expect(settings.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // Panes start unlinked (11 Nov): Visible needs the table X-linked to a chart.
  await expect(settings.getByRole('button', { name: 'Visible' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await linkX(page, 2, 1);
  await header.getByRole('button', { name: 'Pane settings' }).click();
  await expect(page.locator('.pset').getByRole('button', { name: 'Visible' })).toBeEnabled();
});

test('cells, rows, columns and blocks can be selected and copied as tab-separated text', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await openCsv(page, 'a.csv', 'Frequency (Hz),A (dB)\n1000000000,-1\n2000000000,-2\n3000000000,-3\n');
  await openCsv(page, 'b.csv', 'Frequency (Hz),B (dB)\n1000000000,-10\n3000000000,-30\n');
  await tableInPane2(page);
  const table = page.getByTestId('table-pane-pane-2');
  const body = table.locator('[role="row"]:not(.tbp-head)');
  // The Windows clipboard stores line breaks as CRLF; compare with LF.
  const clipboard = async () => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');

  // One cell.
  await body.nth(1).getByRole('cell').first().click();
  await expect(body.nth(1).getByRole('cell').first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+c');
  await expect(table.locator('.tbp-foot')).toContainText('Copied 1 cell');
  await expect.poll(clipboard).toBe('-2.00');

  // A block: Shift-click extends from the first cell.
  await body.nth(0).getByRole('cell').first().click();
  await body.nth(1).getByRole('cell').nth(1).click({ modifiers: ['Shift'] });
  await expect(table.locator('.tbp-foot')).toContainText('4 cells selected');
  await page.keyboard.press('Control+c');
  await expect.poll(clipboard).toBe('-1.00\t-10.00\n-2.00\t');

  // A row: click its X value.
  await body.nth(2).getByRole('rowheader').click();
  await page.keyboard.press('Control+c');
  await expect.poll(clipboard).toBe('3\t-3.00\t-30.00');

  // A column: click its heading (headings come with whole columns).
  await table.getByRole('columnheader').nth(2).click();
  await page.keyboard.press('Control+c');
  await expect.poll(clipboard).toMatch(/^[^\n]+\(dB\)\n-10\.00\n\n-30\.00$/);

  // Keyboard: Shift+Arrow extends, Ctrl+A selects everything, Esc clears.
  await body.nth(0).getByRole('cell').first().click();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(table.locator('.tbp-foot')).toContainText('2 cells selected');
  await page.keyboard.press('Control+a');
  await expect(table.locator('.tbp-foot')).toContainText('9 cells selected');
  await page.keyboard.press('Escape');
  await expect(table.locator('[aria-selected="true"][role="cell"]')).toHaveCount(0);
});

test('markers show on their row in the table, can be selected there, and can be placed from a cell', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(DAT);
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  await tableInPane2(page);
  const table = page.getByTestId('table-pane-pane-2');

  // A peak marker placed from the toolbar appears in the table, on its row, and the table scrolls to it.
  await page.getByTestId('chart-pane-header-pane-1').click();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('button', { name: 'Peak', exact: true }).click();
  await expect(page.locator('[data-testid^="marker-row-"]')).toHaveCount(1);
  const chip = table.locator('.tbp-mark[data-marker="M1"]');
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  const cell = table.locator('.tbp-c.has-mark');
  await expect(cell).toHaveCount(1);
  await expect(cell.locator('.tbp-v')).not.toHaveText('–');
  const area = await table.locator('.tbp-scroll').boundingBox();
  const box = await chip.boundingBox();
  if (!area || !box) throw new Error('no boxes');
  expect(box.y).toBeGreaterThanOrEqual(area.y);
  expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height);

  // With the marker tool armed, clicking a value cell places a marker on that trace at that row.
  await page.getByRole('button', { name: 'New Marker' }).click();
  const target = table.locator('[role="row"]:not(.tbp-head)').nth(3).getByRole('cell').first();
  await expect(target).toHaveClass(/is-placing/);
  await target.click();
  await expect(page.locator('[data-testid^="marker-row-"]')).toHaveCount(2);
  await expect(table.locator('.tbp-mark[data-marker="M2"]')).toBeVisible();
  await expect(table.locator('.tbp-mark[data-marker="M2"]')).not.toContainText('≈');

  // Clicking a chip selects that marker.
  await chip.scrollIntoViewIfNeeded();
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(table.locator('.tbp-mark[data-marker="M2"]')).toHaveAttribute('aria-pressed', 'false');
});
