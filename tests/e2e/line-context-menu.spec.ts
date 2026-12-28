import { addPane } from './pane-grid-helpers';
import { plotView } from './chart-helpers';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'path';

async function loaded(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
}

/** Resolves true when the page's `contextmenu` event ended up default-prevented (the browser menu is suppressed). */
function nextContextMenuPrevented(page: Page): Promise<boolean> {
  return page.evaluate(() => new Promise<boolean>(resolve => {
    document.addEventListener('contextmenu', event => setTimeout(() => resolve(event.defaultPrevented), 0), { once: true });
  }));
}

test('the browser menu never appears on a chart, its header or an empty pane', async ({ page }) => {
  await loaded(page);
  await addPane(page);
  const targets = [
    page.getByTestId('chart-plot-pane-1'),
    page.getByTestId('chart-pane-header-pane-1'),
    page.getByTestId('chart-pane-pane-2'),
  ];
  for (const target of targets) {
    const prevented = nextContextMenuPrevented(page);
    await target.click({ button: 'right', position: { x: 60, y: 14 } });
    expect(await prevented).toBe(true);
  }
});

test('right-click opens the plot menu, and only cancels an armed tool', async ({ page }) => {
  await loaded(page);
  const plot = page.getByTestId('chart-plot-pane-1');
  await plot.click({ button: 'right', position: { x: 300, y: 150 } });
  const menu = page.getByRole('menu', { name: 'Plot menu' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Add marker here', 'V line here', 'H line here', 'FitSpace', 'Previous zoomBackspace', 'Copy imageCtrl+Shift+C', 'Export…', 'Pane settings…']);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('[data-testid^="ref-line-row-"]')).toHaveCount(0);
  // Armed line tool: right-click cancels it, like Esc, and places nothing.
  const vLine = page.getByRole('button', { name: 'V-Line' });
  await vLine.click();
  await expect(vLine).toHaveAttribute('aria-pressed', 'true');
  await plot.click({ button: 'right', position: { x: 300, y: 150 } });
  await expect(vLine).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-testid^="ref-line-row-"]')).toHaveCount(0);
  // Armed marker tool: same.
  const newMarker = page.getByRole('button', { name: 'New Marker', exact: true });
  await newMarker.click();
  await expect(newMarker).toHaveAttribute('aria-pressed', 'true');
  await plot.click({ button: 'right', position: { x: 300, y: 150 } });
  await expect(newMarker).toHaveAttribute('aria-pressed', 'false');
});

test('a V line menu lists Show in, Edit value, List crossings, Remove from Pane N and a danger Remove V1', async ({ page }) => {
  await loaded(page);
  await page.getByRole('button', { name: 'V-Line' }).click();
  await page.getByTestId('chart-plot-pane-1').click({ position: { x: 260, y: 60 } });
  await page.getByTestId('chart-plot-pane-1').locator('.ln-label').click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'V1 line' });
  await expect(menu.getByRole('menuitem')).toHaveText([/^Show in/, /^Edit value/, /^List crossings/, /^Remove from Pane 1/, /^Remove V1/]);
  await expect(menu.getByRole('separator')).toHaveCount(1);
  await expect(menu.getByRole('menuitem', { name: /^Remove V1/ })).toHaveClass(/lp-menu__item--danger/);
  await expect(menu.getByRole('menuitem', { name: /^Remove V1/ })).toContainText('Del');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('an H line menu has only Edit value, List crossings and Delete', async ({ page }) => {
  await loaded(page);
  await page.getByRole('button', { name: 'H-Line' }).click();
  await page.getByTestId('chart-plot-pane-1').click({ position: { x: 260, y: 120 } });
  await page.getByTestId('chart-plot-pane-1').locator('.ln-label').click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'H1 line' });
  await expect(menu.getByRole('menuitem')).toHaveText([/^Edit value/, /^List crossings/, /^Remove H1/]);
  await expect(menu.getByRole('menuitem', { name: /^Remove H1/ })).toHaveClass(/lp-menu__item--danger/);
  await menu.getByRole('menuitem', { name: /^Remove H1/ }).click();
  await expect(page.locator('[data-testid^="ref-line-row-"]')).toHaveCount(0);
});

// Linux and macOS fire contextmenu while the right button is still down, after the chart has started its right-drag
// zoom. The zoom indicators must not cover the line label, or the line menu never opens (CI on Linux caught this).
test('a line menu opens when contextmenu fires before mouseup, as on Linux and macOS', async ({ page }) => {
  await loaded(page);
  await page.getByRole('button', { name: 'V-Line' }).click();
  const plot = page.getByTestId('chart-plot-pane-1');
  await plot.click({ position: { x: 260, y: 60 } });
  const label = plot.locator('.ln-label');
  const box = await label.boundingBox();
  if (!box) throw new Error('The line label has no box');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const indicators = plot.getByTestId('chart-zoom-line');
  await expect(indicators).toHaveCount(0);
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await expect(indicators).toHaveCount(2);
  const hitLabel = await page.evaluate(({ px, py }) => {
    const target = document.elementFromPoint(px, py);
    target?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: px, clientY: py }));
    return target?.closest('.ln-label') !== null && target?.closest('.ln-label') !== undefined;
  }, { px: x, py: y });
  expect(hitLabel).toBe(true);
  await expect(page.getByRole('menu', { name: 'V1 line' })).toBeVisible();
  await page.mouse.up({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'V1 line' })).toBeVisible();
});

test('the plot, marker and header menus do what they say, and a right-drag still zooms without a menu', async ({ page }) => {
  await loaded(page);
  await addPane(page);
  const plot = page.getByTestId('chart-plot-pane-1');
  const plotMenu = page.getByRole('menu', { name: 'Plot menu' });
  await plot.click({ button: 'right', position: { x: 300, y: 150 } });
  await plotMenu.getByRole('menuitem', { name: 'V line here' }).click();
  await expect(page.locator('[data-testid^="ref-line-row-"]')).toHaveCount(1);
  await plot.click({ button: 'right', position: { x: 420, y: 150 } });
  await plotMenu.getByRole('menuitem', { name: 'Add marker here' }).click();
  const row = page.getByTestId('marker-row-1');
  await expect(row).toBeVisible();
  const before = await row.locator('.lp-value').innerText();

  const ring = await plot.locator('circle[r="9"]').boundingBox();
  if (!ring) throw new Error('no marker');
  await page.mouse.click(ring.x + ring.width / 2, ring.y + ring.height / 2, { button: 'right' });
  const markerMenu = page.getByRole('menu', { name: 'M1 menu' });
  await markerMenu.getByRole('menuitem', { name: 'Move to peak' }).click();
  await expect(row.locator('.lp-value')).not.toHaveText(before);
  await row.click({ button: 'right' });
  await markerMenu.getByRole('menuitem', { name: /^Add Δ from here/ }).click();
  await expect(page.getByTestId('footer-sentence')).toContainText('Δ from M1');
  await page.keyboard.press('Escape');
  await row.click({ button: 'right' });
  await markerMenu.getByRole('menuitem', { name: /^Remove M1/ }).click();
  await expect(row).toHaveCount(0);

  const box = await plot.boundingBox();
  if (!box) throw new Error('no plot');
  const view = async () => JSON.stringify((await plotView(page)).x);
  const full = await view();
  await page.mouse.move(box.x + 250, box.y + 80);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + 420, box.y + 200, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect.poll(view).not.toBe(full);
  await plot.click({ button: 'right', position: { x: 300, y: 150 } });
  await plotMenu.getByRole('menuitem', { name: 'Fit' }).click();
  await expect.poll(view).toBe(full);

  // Shift+drag is the same box zoom without the right button.
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + 250, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + 420, box.y + 200, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect.poll(view).not.toBe(full);

  const header = page.getByTestId('chart-pane-header-pane-2');
  await header.locator('.ph-title').click({ button: 'right' });
  const headerMenu = page.getByRole('menu', { name: 'Pane 2 menu' });
  await expect(headerMenu.getByRole('menuitem')).toHaveText(['Chart type…', 'Focus', 'Link X…', 'Pane settings…', 'Close pane']);
  await headerMenu.getByRole('menuitem', { name: 'Close pane' }).click();
  await expect(page.getByTestId('chart-pane-pane-2')).toHaveCount(0);
});

test('on a Mac: ⌘ in Help and titles, ⌘+drag pans, Ctrl+click is a right-click and ⌫ removes the selection', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  await loaded(page);
  await expect(page.getByRole('button', { name: 'Open', exact: true })).toHaveAttribute('title', /\(⌘O\)/);
  const plot = page.getByTestId('chart-plot-pane-1');
  const box = await plot.boundingBox();
  if (!box) throw new Error('no plot');
  const view = async () => JSON.stringify((await plotView(page)).x);
  await page.mouse.move(box.x + 400, box.y + 200);
  await page.keyboard.down('Meta');
  const full = await view();
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -200);
  await expect.poll(view).not.toBe(full);
  await page.keyboard.up('Meta');
  const zoomed = await view();
  await page.keyboard.down('Meta');
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + 200, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Meta');
  await expect.poll(view).not.toBe(zoomed);

  // macOS sends contextmenu for Ctrl+click when the button goes down.
  await plot.evaluate((target, at) => target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0, ctrlKey: true, clientX: at.x, clientY: at.y })), { x: box.x + 300, y: box.y + 150 });
  await page.getByRole('menu', { name: 'Plot menu' }).getByRole('menuitem', { name: 'Add marker here' }).click();
  await expect(page.getByTestId('marker-row-1')).toBeVisible();
  await page.keyboard.press('Backspace');
  await expect(page.getByTestId('marker-row-1')).toHaveCount(0);
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await expect(page.getByTestId('help-sheet')).toContainText('⌘');
  await expect(page.getByTestId('help-sheet')).toContainText('⌥');
  await expect(page.getByTestId('help-sheet')).not.toContainText('Ctrl');
  await page.getByTestId('help-sheet').getByRole('radio', { name: 'Keyboard' }).click();
  await expect(page.getByTestId('help-keyboard')).toContainText('⌘');
  await expect(page.getByTestId('help-sheet')).not.toContainText('Ctrl');
});

test('a right-click on a line row opens the line menu, without a pane to remove it from', async ({ page }) => {
  await loaded(page);
  const plot = page.getByTestId('chart-plot-pane-1');
  await page.getByRole('button', { name: 'V-Line' }).click();
  await plot.click({ position: { x: 260, y: 60 } });
  await page.getByRole('button', { name: 'H-Line' }).click();
  await plot.click({ position: { x: 320, y: 120 } });
  const row = page.getByTestId('ref-line-row-V1');
  const menu = page.getByRole('menu', { name: 'V1 line' });
  await row.locator('.lp-tag').click({ button: 'right' });
  await expect(menu.getByRole('menuitem')).toHaveText([/^Show in/, /^Edit value/, /^List crossings/, /^Remove V1/]);
  await menu.getByRole('menuitem', { name: /^Edit value/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(row.locator('input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row.locator('input')).toHaveCount(0);
  // The chart's line menu opens the same field.
  await plot.locator('.ln-label').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Edit value/ }).click();
  await expect(page.locator('[data-testid^="ref-line-row-"] input')).toBeFocused();
  await page.keyboard.press('Escape');

  await row.locator('.lp-tag').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: /^Show in/ }).click();
  const showIn = page.getByRole('menu', { name: 'Show in' });
  await showIn.getByRole('menuitemcheckbox', { name: /Pane 1/ }).click();
  await page.keyboard.press('Escape');
  await expect(showIn).toHaveCount(0);
  await expect(row).toContainText('Not in a pane');
  await row.locator('.lp-tag').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: /^List crossings/ })).toHaveAttribute('aria-disabled', 'true');
  await menu.getByRole('menuitem', { name: /^Remove V1/ }).click();
  await expect(row).toHaveCount(0);

  await page.getByTestId('ref-line-row-H1').locator('.lp-tag').click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'H1 line' }).getByRole('menuitem')).toHaveText([/^Edit value/, /^List crossings/, /^Remove H1/]);
});
