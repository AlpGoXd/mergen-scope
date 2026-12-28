import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { addAnalysis } from './analysis-helpers';
import { acceptImport } from './import-helpers';
import { resolve } from 'node:path';

const rows = (page: Page) => page.locator('[data-testid^="trace-row-"]');

/** Opens a row's settings popup and returns its Interpolation list. */
async function interpolationOf(page: Page, row: Locator) {
  await page.keyboard.press('Escape');
  await row.getByRole('button', { name: /^Settings of / }).click();
  return page.getByRole('dialog', { name: / settings$/ }).getByRole('combobox', { name: 'Interpolation' });
}

test('apply interpolation to a file is one undoable change', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await (await interpolationOf(page, rows(page).first())).selectOption('Previous');
  await page.getByRole('button', { name: 'Apply to all traces from this file' }).click();
  await expect(await interpolationOf(page, rows(page).nth(1))).toHaveValue('previous');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect(await interpolationOf(page, rows(page).nth(1))).toHaveValue('linear');
  await expect(await interpolationOf(page, rows(page).first())).toHaveValue('previous');
});

test('apply interpolation includes hidden file projections', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles({ name: 'channels.csv', mimeType: 'text/csv', buffer: Buffer.from('Time (s),CH1 (V),CH2 (V)\n0,1,2\n1,3,4\n2,5,6\n') });
  await acceptImport(page);
  await page.getByRole('button', { name: 'Signals', exact: true }).click();
  await rows(page).nth(1).getByRole('button', { name: /^Remove trace/ }).click();
  await (await interpolationOf(page, rows(page).first())).selectOption('Previous');
  await page.getByRole('button', { name: 'Apply to all traces from this file' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('group', { name: 'Signals' }).getByRole('button').nth(1).click();
  await expect(await interpolationOf(page, rows(page).nth(1))).toHaveValue('previous');
});

test('the interpolation list offers Snap to samples and omits Auto', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  const list = await interpolationOf(page, rows(page).first());
  await expect(list.getByRole('option')).toHaveText(['Snap to samples', 'Linear', 'Cubic spline', 'Sinc', 'Nearest', 'Previous', 'Next']);
  await list.selectOption('Snap to samples');
  await expect(list).toHaveValue('exact');
});

test('hovering the pane boxes colours them and shows nothing behind them', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  const cell = rows(page).first().locator('.lp-pane-trigger');
  const colour = () => cell.locator('.lp-pane').evaluate(box => getComputedStyle(box).backgroundColor);
  const resting = await colour();
  await cell.hover();
  await expect.poll(colour).not.toBe(resting);
  await expect(cell.getByRole('button')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('a long list keeps one line per trace, sorts by a column name, filters and hides the rest', async ({ page }) => {
  const count = 40;
  const header = `Time (s),${Array.from({ length: count }, (_, i) => `CH${i + 1} (V)`).join(',')}`;
  const body = Array.from({ length: 8 }, (_, row) => `${row},${Array.from({ length: count }, (_, i) => i + row).join(',')}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles({ name: 'many.csv', mimeType: 'text/csv', buffer: Buffer.from([header, ...body].join('\n')) });
  await acceptImport(page);
  await expect(rows(page)).toHaveCount(count);
  const heights = await rows(page).evaluateAll(items => [...new Set(items.map(item => item.getBoundingClientRect().height))]);
  expect(heights).toHaveLength(1);
  expect(heights[0]).toBeLessThanOrEqual(26);

  await page.getByRole('button', { name: 'Sort by name', exact: true }).click();
  await expect(rows(page).nth(1)).toContainText(/ch2 /i);
  await page.getByRole('button', { name: 'Sort by name, sorted up' }).click();
  await expect(rows(page).first()).toContainText(/ch40 /i);

  const filter = page.getByRole('searchbox', { name: 'Filter traces' });
  await filter.fill('ch1');
  await expect(page.getByText('11 of 40')).toBeVisible();
  await page.getByRole('button', { name: 'Hide the other 29' }).click();
  await filter.press('Escape');
  await expect(rows(page)).toHaveCount(count);
  await expect(rows(page).getByRole('checkbox', { checked: true })).toHaveCount(11);
});

test('⋯ and a right-click open the same trace menu', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  const row = rows(page).nth(1);
  const popup = page.getByRole('dialog', { name: / settings$/ });
  const menu = popup.getByRole('menu');
  await row.getByRole('button', { name: /^Settings of / }).click();
  await expect(page.locator('.ui-popover').filter({ has: popup })).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const fromButton = await popup.innerText();
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  await row.click({ button: 'right' });
  expect(await popup.innerText()).toBe(fromButton);
  await expect(popup.getByRole('group', { name: 'Show in' })).toBeVisible();
  await expect(popup.getByRole('combobox', { name: 'Interpolation' })).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText(['Analyse…', 'RenameF2', 'Hide', 'Remove']);
  await menu.getByRole('menuitem', { name: 'Hide' }).click();
  await expect(menu).toHaveCount(0);
  await expect(row.getByRole('checkbox')).not.toBeChecked();
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Rename' }).click();
  await expect(row.getByTestId('trace-name-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Analyse…' }).click();
  await expect(page.getByRole('dialog', { name: 'Add analysis' })).toBeVisible();
});

test('a right-click opens the same menu as ⋯ on files, section headers and analysis cards', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await rows(page).first().locator('.lp-name').click();
  const card = await addAnalysis(page, 'Bandwidth');
  const popover = page.locator('.ui-popover');
  for (const [button, target] of [
    [page.getByRole('button', { name: 'Actions for cascaded chain.s2p' }), page.locator('.lp-file').first()],
    [page.getByRole('button', { name: 'Files actions' }), page.locator('.lp-head').filter({ hasText: 'Files' })],
    [page.getByRole('button', { name: 'Traces actions' }), page.locator('.lp-head').filter({ hasText: 'Traces' })],
    [card.getByRole('button', { name: / actions$/ }), card.locator('.an-card__head')],
  ] as const) {
    await button.click();
    const items = await popover.getByRole('menuitem').allInnerTexts();
    expect(items.length).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await target.click({ button: 'right' });
    await expect(popover).toHaveCount(1);
    expect(await popover.getByRole('menuitem').allInnerTexts()).toEqual(items);
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
  }
  await page.locator('.lp-file').first().click({ button: 'right' });
  await popover.getByRole('menuitem', { name: 'Info', exact: true }).click();
  await expect(popover).toHaveCount(0);
  await expect(page.locator('.lp-info')).toBeVisible();
});

test('right-click works on the whole analysis card and on Info; fields and selected text keep the browser menu', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await rows(page).first().locator('.lp-name').click();
  const card = await addAnalysis(page, 'Bandwidth');
  const popover = page.locator('.ui-popover');
  const unselect = () => page.evaluate(() => window.getSelection()?.removeAllRanges());
  const keepsBrowserMenu = async (target: Locator) => {
    const prevented = page.evaluate(() => new Promise<boolean>(done => {
      document.addEventListener('contextmenu', event => setTimeout(() => done(event.defaultPrevented), 0), { once: true });
    }));
    await target.click({ button: 'right' });
    expect(await prevented).toBe(false);
    await expect(popover).toHaveCount(0);
  };

  const body = card.locator('.an-card__body');
  await body.click({ button: 'right', position: { x: 4, y: 4 } });
  await expect(popover.getByRole('menuitem', { name: 'Remove', exact: false }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await keepsBrowserMenu(body.locator('input').first());
  const label = body.locator('.an-params__label').first();
  // selectText() would go to the label's field, so select the words themselves.
  await label.evaluate(element => window.getSelection()?.selectAllChildren(element));
  await keepsBrowserMenu(label);
  await unselect();

  await page.getByRole('button', { name: 'Actions for cascaded chain.s2p' }).click();
  await popover.getByRole('menuitem', { name: 'Info', exact: true }).click();
  const value = page.locator('.lp-info__table dd').first();
  await value.click({ button: 'right' });
  await expect(popover.getByRole('menuitem', { name: 'Info', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await value.selectText();
  await keepsBrowserMenu(value);
  // A selection elsewhere does not take the card's menu away.
  await page.locator('.lp-file .lp-row').click({ button: 'right', position: { x: 4, y: 4 } });
  await expect(popover.getByRole('menuitem', { name: 'Info', exact: true })).toBeVisible();
});
