import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { resolve } from 'node:path';

const popover = (page: Page) => page.locator('.ui-popover');

/** Right-clicks and says whether the browser's own menu was stopped. */
async function rightClick(page: Page, target: Locator, position?: { x: number; y: number }): Promise<boolean> {
  await page.evaluate(() => {
    delete document.documentElement.dataset['prevented'];
    window.addEventListener('contextmenu', event => setTimeout(() => { document.documentElement.dataset['prevented'] = String(event.defaultPrevented); }, 0), { once: true, capture: true });
  });
  await target.click({ button: 'right', ...(position ? { position } : {}) });
  await expect(page.locator('html')).toHaveAttribute('data-prevented', /true|false/);
  return await page.locator('html').getAttribute('data-prevented') === 'true';
}

async function closeMenu(page: Page) {
  await page.keyboard.press('Escape');
  await expect(popover(page)).toHaveCount(0);
}

test('empty space in a section opens its menu, and below the sections a menu of its own', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await expect(page.locator('.lp-trace').first()).toBeVisible();
  for (const [text, item] of [['No markers.', 'Remove all'], ['No lines.', 'Remove all']] as const) {
    expect(await rightClick(page, page.locator('.lp').getByText(text, { exact: false }))).toBe(true);
    await expect(popover(page)).toHaveCount(1);
    await expect(popover(page).getByRole('menuitem')).toHaveText([item]);
    await closeMenu(page);
  }
  // A row inside a section opens its own menu only.
  await rightClick(page, page.locator('.lp-trace').first());
  await expect(popover(page)).toHaveCount(1);
  await expect(popover(page).getByRole('menuitem', { name: 'Analyse…' })).toBeVisible();
  await closeMenu(page);
  await rightClick(page, page.locator('.lp-file').first());
  await expect(popover(page)).toHaveCount(1);
  await expect(popover(page).getByRole('menuitem', { name: 'Info', exact: true })).toBeVisible();
  await closeMenu(page);

  const box = (await page.locator('.lp').boundingBox())!;
  const below = { x: box.width / 2, y: box.height - 8 };
  expect(await rightClick(page, page.locator('.lp'), below)).toBe(true);
  await expect(popover(page).getByRole('menuitem')).toHaveCount(3);
  await popover(page).getByRole('menuitem', { name: 'Connect…' }).click();
  await expect(page.getByRole('button', { name: /^Connect/ }).first()).toHaveAttribute('aria-expanded', 'true');
  await closeMenu(page);
  await rightClick(page, page.locator('.lp'), below);
  await popover(page).getByRole('menuitem', { name: 'Clear workspace…' }).click();
  await expect(page.locator('.lp-trace')).toHaveCount(0);
});

test('the analysis panel opens the Add analysis list where you right-click', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await page.getByRole('button', { name: 'Analysis', exact: true }).click();
  const list = page.getByRole('menu', { name: 'Add analysis' }).or(popover(page)).first();
  for (const target of [page.locator('.an-panel__title'), page.locator('.an-panel__body')]) {
    expect(await rightClick(page, target)).toBe(true);
    await expect(list).toBeVisible();
    await expect(popover(page).getByText('Bandwidth').first()).toBeVisible();
    await closeMenu(page);
  }
});

test('the browser menu never appears on the toolbar, bottom bar and windows, but does in fields', async ({ page }) => {
  await page.goto('/app.html');
  for (const target of [page.locator('.topbar'), page.getByRole('button', { name: 'Open', exact: true }), page.locator('.topbar').getByRole('button', { name: 'Export' }), page.locator('footer').first()]) {
    // A disabled button takes the press too.
    const box = (await target.boundingBox())!;
    expect(await rightClick(page, page.locator('body'), { x: box.x + box.width / 2, y: box.y + box.height / 2 })).toBe(true);
    await expect(popover(page)).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Plugins', exact: true }).click();
  const dialog = page.getByRole('dialog').first();
  expect(await rightClick(page, dialog.getByRole('heading').first())).toBe(true);
  await expect(popover(page)).toHaveCount(0);
  const link = dialog.locator('a[href]').first();
  if (await link.count()) expect(await rightClick(page, link)).toBe(false);
  await page.keyboard.press('Escape');

  // Ctrl+A must not bring the browser's menu back over the whole app.
  await page.locator('.topbar').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('ControlOrMeta+a');
  expect(await rightClick(page, page.locator('.topbar'), { x: 2, y: 2 })).toBe(true);
});
