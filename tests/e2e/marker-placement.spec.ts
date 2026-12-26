import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { plotView } from './chart-helpers';

// S11 is flat at -5 dB and S21 is flat at -30 dB.
const s2p = ['# Hz S DB R 50', ...Array.from({ length: 201 }, (_, i) => `${8e8 + i * 2e6} -5 0 -30 0 -30 0 -5 0`)].join('\n');

/** Screen point of an axis value. */
async function at(page: Page, freq: number, amp: number) {
  const { box, x, y } = await plotView(page);
  return { x: box.x + (freq - x[0]) / (x[1] - x[0]) * box.width, y: box.y + (y[1] - amp) / (y[1] - y[0]) * box.height };
}

async function place(page: Page, freq: number, amp: number) {
  await page.keyboard.press('n');
  const point = await at(page, freq, amp);
  await page.mouse.click(point.x, point.y);
}

const rows = (page: Page) => page.locator('.lp-marker');

test.beforeEach(async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles({ name: 'two.s2p', mimeType: 'text/plain', buffer: Buffer.from(s2p) });
  await expect(page.locator('.lp-trace')).toHaveCount(2);
  await expect(page.getByTestId('chart-plot-pane-1').getByTestId('lines-layer')).toBeAttached();
});

test('a new marker goes on the curve nearest to the click, whatever is selected', async ({ page }) => {
  await place(page, 9e8, -29);
  await expect(rows(page).nth(0)).toContainText('S21');
  await expect(rows(page).nth(0)).toContainText('-30.000 dB');
  await place(page, 1e9, -8);
  await expect(rows(page).nth(1)).toContainText('S11');
  await expect(rows(page).nth(1)).toContainText('-5.000 dB');
  await page.locator('.lp-trace', { hasText: 'S11' }).click();
  await place(page, 1.1e9, -28);
  await expect(rows(page).nth(2)).toContainText('S21');
});

test('without an armed tool a click on the chart adds no marker', async ({ page }) => {
  const point = await at(page, 1e9, -30);
  await page.mouse.click(point.x, point.y);
  await expect(rows(page)).toHaveCount(0);
});

test('a press takes the marker under the pointer, not one at the same frequency', async ({ page }) => {
  await place(page, 1e9, -5);
  await place(page, 1e9, -30);
  const selected = page.locator('.lp-marker.is-selected');

  const upper = await at(page, 1e9, -5);
  await page.mouse.click(upper.x, upper.y);
  await expect(selected).toContainText('S11');
  const lower = await at(page, 1e9, -30);
  await page.mouse.click(lower.x, lower.y);
  await expect(selected).toContainText('S21');

  const between = await at(page, 1e9, -18);
  await page.mouse.click(between.x, between.y);
  await expect(selected).toHaveCount(0);

  // The end of the tag, well away from the glyph.
  await page.mouse.click(lower.x + 25, lower.y - 22);
  await expect(selected).toContainText('S21');
});

test('dragging a marker keeps it on its own trace', async ({ page }) => {
  await place(page, 1e9, -30);
  const from = await at(page, 1e9, -30);
  const to = await at(page, 1.1e9, -5);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('S21');
  await expect(rows(page).first()).toContainText('-30.000 dB');
  // A pixel is about 0.5 MHz here, so allow a couple of them.
  const ghz = parseFloat(await rows(page).first().getByRole("button", { name: "M1 position" }).innerText());
  expect(Math.abs(ghz - 1.1)).toBeLessThan(0.001);
});
