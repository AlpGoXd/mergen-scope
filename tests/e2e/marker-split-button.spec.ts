import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';
import { shortcutText } from '../../src/domain/shortcuts';

// "+ Marker ▾" split button and its menu; Clear workspace… in the Files ⋯ menu.
const markerMenu = (page: Page) => page.getByRole('menu', { name: 'Marker type' });
// The visible label only: the face also holds hidden copies of the longer labels that reserve its width.
const face = (page: Page) => page.getByRole('button', { name: 'New Marker', exact: true });
const faceLabel = (page: Page) => face(page).locator('.marker-tool-face > span').first();
const more = (page: Page) => page.getByRole('button', { name: 'Choose marker type', exact: true });
const colourOf = (page: Page, property: 'color' | 'background-color' | 'border-top-color' | 'border-left-color', value: string) => page.evaluate(([prop, css]) => {
  const span = document.createElement('span');
  span.style.setProperty(prop, css);
  document.body.appendChild(span);
  const colour = getComputedStyle(span).getPropertyValue(prop);
  span.remove();
  return colour;
}, [property, value] as const);

async function openApp(page: Page, width = 2048) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
}

async function placeAt(page: Page, x: number) {
  const plot = page.getByTestId('chart-plot-pane-1');
  const box = await plot.boundingBox();
  await plot.click({ position: { x: (box?.width ?? 600) * x, y: (box?.height ?? 300) * 0.5 } });
}

test('"+ Marker ▾" is two adjacent flat cells of the strip: main part, 1 px divider, ▾ part', async ({ page }) => {
  await openApp(page);
  const split = page.locator('.split-btn');
  await expect(split).toHaveCount(1);
  await expect(faceLabel(page)).toHaveText('+ Marker');
  await expect(face(page)).toHaveAttribute('title', `Place a marker (${shortcutText('new-marker')})`);
  await expect(more(page).locator('svg')).toBeVisible();
  await expect(more(page)).toHaveAttribute('aria-haspopup', 'menu');
  await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
  // No outer box of its own: the wrapper is as tall as a cell (the strip's control height inside its 1 px border) and
  // its two parts are square cells, each with the normal 1 px --border divider on its left edge.
  const divider = await colourOf(page, 'border-left-color', 'var(--border)');
  expect(await split.evaluate(el => {
    const style = getComputedStyle(el);
    const parts = Array.from(el.children).map(part => { const partStyle = getComputedStyle(part); return { radius: partStyle.borderTopLeftRadius, left: partStyle.borderLeftWidth, colour: partStyle.borderLeftColor }; });
    return { height: el.getBoundingClientRect().height, radius: style.borderTopLeftRadius, border: style.borderTopWidth, parts };
  })).toEqual({ height: 26, radius: '0px', border: '0px', parts: [{ radius: '0px', left: '1px', colour: divider }, { radius: '0px', left: '1px', colour: divider }] });
  // The old separate controls are gone.
  await expect(page.getByRole('button', { name: 'Choose a delta marker reference' })).toHaveCount(0);
  // Hover tints the cell under the pointer. Opening the menu gives the ▾ part the theme selection fill and ink.
  const hover = await colourOf(page, 'background-color', 'color-mix(in oklch, var(--on-fill) 55%, var(--raised))');
  await face(page).hover();
  await expect.poll(() => face(page).evaluate(el => getComputedStyle(el).backgroundColor)).toBe(hover);
  await more(page).hover();
  await expect.poll(() => more(page).evaluate(el => getComputedStyle(el).backgroundColor)).toBe(hover);
  await more(page).click();
  await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(more(page)).toHaveCSS('background-color', await colourOf(page, 'background-color', 'var(--on-fill)'));
  await expect(more(page)).toHaveCSS('color', await colourOf(page, 'color', 'var(--on-ink)'));
});

test('the ▾ menu with no markers: Marker, a "Delta from…" heading and a disabled Selected row that says why', async ({ page }) => {
  await openApp(page);
  await more(page).click();
  const menu = markerMenu(page);
  await expect(menu).toBeVisible();
  // Key hints come from the shortcut registry, so Help and the menu cannot disagree.
  await expect(menu.getByRole('menuitem', { name: /^Marker/ })).toContainText(shortcutText('new-marker'));
  await expect(menu.getByText('Delta from…')).toBeVisible();
  const selected = menu.getByRole('menuitem', { name: /^Selected/ });
  await expect(selected).toHaveAttribute('aria-disabled', 'true');
  await expect(selected).toContainText('Place a marker first');
  await expect(selected).toContainText(shortcutText('delta-marker'));
  await expect(menu.getByRole('menuitem')).toHaveCount(2);
  // A click on the disabled row does nothing.
  await selected.click({ force: true });
  await expect(menu).toBeVisible();
  await expect(face(page)).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(more(page)).toBeFocused();
});

test('the ▾ menu with markers: Selected (M2) and one row per marker; keys move, Enter arms a delta, the face says which', async ({ page }) => {
  await openApp(page);
  await face(page).click();
  await placeAt(page, 0.3);
  await face(page).click();
  await placeAt(page, 0.6);
  await expect(page.locator('[data-testid^="marker-row-"]')).toHaveCount(2);
  await more(page).click();
  const menu = markerMenu(page);
  const rows = menu.getByRole('menuitem');
  await expect.poll(() => rows.evaluateAll(items => items.map(item => item.textContent))).toEqual([`Marker${shortcutText('new-marker')}`, `Selected (M2)${shortcutText('delta-marker')}`, 'M1', 'M2']);
  await expect(menu.getByRole('menuitem', { name: /^Marker/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: /^Selected/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'M1', exact: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: 'M2', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: /^Marker/ })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'M2', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  // The armed face names the reference, both parts use the theme accent, and the footer names the action.
  await expect(faceLabel(page)).toHaveText('+ Δ M1');
  await expect(face(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(face(page)).toHaveClass(/ui-btn--armed/);
  await expect(page.getByTestId('footer-sentence')).toHaveText('Placing DM3 (Δ from M1) · click a trace · Esc cancels');
  const accent = await colourOf(page, 'background-color', 'var(--accent)');
  const ink = await colourOf(page, 'color', 'var(--bg)');
  await expect(face(page)).toHaveCSS('background-color', accent);
  await expect(more(page)).toHaveCSS('background-color', accent);
  await expect(face(page)).toHaveCSS('color', ink);
  await expect(more(page)).toHaveCSS('color', ink);
  await expect(more(page)).toHaveCSS('border-left-color', await colourOf(page, 'border-left-color', 'color-mix(in oklch, var(--bg) 40%, transparent)'));
  await more(page).hover();
  await expect(more(page)).toHaveCSS('background-color', accent);
  // Placing the delta returns the face to "+ Marker".
  await placeAt(page, 0.8);
  await expect(page.locator('[data-testid^="marker-row-"]')).toHaveCount(3);
  await expect(faceLabel(page)).toHaveText('+ Marker');
  // "Selected (Mx)" arms a delta from the selected normal marker (as Shift+N does).
  await page.getByTestId('marker-row-1').click();
  await more(page).click();
  await markerMenu(page).getByRole('menuitem', { name: /^Selected \(M1\)/ }).click();
  await expect(faceLabel(page)).toHaveText('+ Δ M1');
  // Esc cancels and clears the selection, so Selected is disabled with its reason while the M rows stay.
  await page.keyboard.press('Escape');
  await expect(faceLabel(page)).toHaveText('+ Marker');
  await more(page).click();
  const selected = markerMenu(page).getByRole('menuitem', { name: /^Selected/ });
  await expect(selected).toHaveAttribute('aria-disabled', 'true');
  await expect(selected).toContainText('Select a normal marker first');
  await expect(markerMenu(page).getByRole('menuitem', { name: 'M1', exact: true })).toBeVisible();
  // "Marker" arms a normal marker.
  await markerMenu(page).getByRole('menuitem', { name: /^Marker/ }).click();
  await expect(faceLabel(page)).toHaveText('+ Marker');
  await expect(face(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('footer-sentence')).toContainText('Placing M4');
});

test('high contrast fills both parts of the armed marker split button with the accent', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page);
  await page.evaluate(() => { document.documentElement.dataset['contrast'] = 'high'; });
  await face(page).click();
  await expect(face(page)).toHaveAttribute('aria-pressed', 'true');
  const fill = await colourOf(page, 'background-color', 'var(--accent)');
  const ink = await colourOf(page, 'color', 'var(--bg)');
  await expect(face(page)).toHaveCSS('background-color', fill);
  await expect(face(page)).toHaveCSS('color', ink);
  await expect(more(page)).toHaveCSS('background-color', fill);
  await expect(more(page)).toHaveCSS('color', ink);
});

test('Clear workspace… is in the Files ⋯ menu after a separator, in the danger colour, and is undoable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  // Nothing to clear yet: the item is disabled and says so.
  await page.getByRole('button', { name: 'Files actions' }).click();
  const empty = page.getByRole('menuitem', { name: 'Clear workspace…' });
  await expect(empty).toHaveAttribute('aria-disabled', 'true');
  await expect(empty).toHaveAttribute('title', 'Nothing to clear');
  await page.keyboard.press('Escape');

  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  await page.getByRole('button', { name: 'Files actions' }).click();
  const entries = await page.locator('.lp-menu > *').evaluateAll(items => items.map(item => ({ role: item.getAttribute('role'), text: item.textContent, danger: item.classList.contains('lp-menu__item--danger'), colour: getComputedStyle(item).color })));
  expect(entries.map(entry => entry.role)).toEqual(['menuitem', 'separator', 'menuitem', 'menuitem', 'separator', 'menuitem']);
  expect(entries[2]).toMatchObject({ text: 'Open results folder…', danger: false });
  expect(entries[3]).toMatchObject({ text: 'Try a demo…', danger: false });
  expect(entries[5]).toMatchObject({ text: 'Clear workspace…', danger: true });
  expect(entries[5]?.colour).toBe(await colourOf(page, 'color', 'var(--danger-ink)'));
  await page.getByRole('menuitem', { name: 'Clear workspace…' }).click();
  await expect(page.getByTestId('empty-chart-dropzone')).toBeVisible();
  await expect(page.getByText('Cleared workspace')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
});

test('the arrow next to Save clears the workspace and Undo brings it back', async ({ page }) => {
  await page.goto('/app.html');
  const more = page.getByRole('button', { name: 'Workspace actions', exact: true });
  const clear = page.getByRole('menuitem', { name: 'Clear workspace…' });
  await more.click();
  await expect(page.getByRole('menuitem', { name: 'Open workspace…' })).toBeVisible();
  await expect(clear).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  await more.click();
  await clear.click();
  await expect(page.getByTestId('empty-chart-dropzone')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
});
