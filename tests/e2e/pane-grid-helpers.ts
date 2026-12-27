import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { answerAppDialogIfShown } from './workspace-helpers';

/** Opens the Pane tools: a narrow window folds them. */
async function showPaneTools(page: Page): Promise<void> {
  // The bar folds what does not fit only once its fonts are in.
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
  const group = page.getByTestId('pane-tool-group').locator('.tool-zone__chip');
  if (await group.getAttribute('aria-expanded') !== 'true') await group.click();
}

/** Set an explicit grid, accepting the app's confirmation when shrinking removes data. */
export async function setGrid(page: Page, cols: number, rows: number): Promise<void> {
  await showPaneTools(page);
  await page.getByTestId('grid-size-button').click();
  await chooseGridSize(page, cols, rows);
}

async function chooseGridSize(page: Page, cols: number, rows: number): Promise<void> {
  await page.getByTestId(`grid-size-cell-${cols}-${rows}`).click();
  await answerAppDialogIfShown(page, 'Resize grid', 500);
  await expect(page.getByTestId('grid-size-button')).toContainText(`${cols} × ${rows}`);
}

/** Append one empty pane using the same track and span as the app's automatic placement. */
export async function addPane(page: Page): Promise<void> {
  await showPaneTools(page);
  const size = page.getByTestId('grid-size-button');
  const [, cols, rows] = ((await size.innerText()).match(/(\d+)\s*×\s*(\d+)/) ?? []).map(Number);
  if (!cols || !rows) throw new Error('Could not read the current grid size');
  const headers = page.locator('[data-testid^="chart-pane-header-"]');
  const count = await headers.count();

  await size.click();
  const menu = page.getByTestId('grid-size-menu');
  await expect(menu).toBeVisible();
  const max = await menu.locator('[data-size-cell$="-1"]').count();
  if (cols > max || rows > max || (cols === max && rows === max)) {
    await page.keyboard.press('Escape');
    throw new Error(`Cannot append a pane to the ${cols} × ${rows} grid with a ${max} × ${max} limit`);
  }

  // A one-row grid grows sideways first. Otherwise prefer a bottom row, then a right column.
  const addRow = rows < max && (cols === 1 || rows > 1 || cols === max);
  const trackPanes = addRow ? cols : rows;
  if (trackPanes === 1) {
    await chooseGridSize(page, addRow ? cols : cols + 1, addRow ? rows + 1 : rows);
  } else {
    await page.keyboard.press('Escape');
    const layout = page.getByTestId('layout-mode-button');
    const wasEditing = await layout.getAttribute('aria-pressed') === 'true';
    if (!wasEditing) await layout.click();

    const overlays = page.locator('[data-testid^="layout-pane-pane-"]');
    const ids = () => overlays.evaluateAll(buttons => buttons.map(button => button.getAttribute('data-testid') ?? ''));
    await expect(overlays).toHaveCount(count);
    const existing = new Set(await ids());
    await page.getByTestId(addRow ? 'layout-add-row' : 'layout-add-column').press('Space');
    await expect(overlays).toHaveCount(count + trackPanes);
    const added = (await ids()).filter(id => !existing.has(id));
    const first = added[0], last = added.at(-1);
    if (added.length !== trackPanes || !first || !last) throw new Error('Could not identify the new track');
    // The two endpoints select the whole new track without depending on pane IDs or titles.
    await page.getByTestId(first).press('Space');
    await page.getByTestId(last).press('Space');
    await page.getByTestId('layout-merge').click();
    await expect(overlays).toHaveCount(count + 1);
    if (!wasEditing) await layout.click();
  }
  await expect(headers).toHaveCount(count + 1);
}
