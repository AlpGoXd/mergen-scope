import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { addAnalysis, analysisCard, openAnalysisPanel } from './analysis-helpers';
import { armTool, centerOf, dragZoomX, plotView, pointAt, span } from './chart-helpers';
import { acceptImport } from './import-helpers';
import { eyeSignal } from '../unit/eye-signal';

test('Source pane bit grips update timing with one Undo and leave marker placement and zoom working', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz.csv'));
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  const source = page.getByTestId('chart-plot-pane-1');
  const left = source.getByTestId('eye-bit-line-left');
  const right = source.getByTestId('eye-bit-line-right');
  const length = card.getByRole('textbox', { name: 'Bit length', exact: true });
  const offset = card.getByRole('textbox', { name: 'Offset', exact: true });
  await expect(left).toHaveAttribute('stroke-width', '1');
  await expect(right).toHaveAttribute('stroke-width', '1');
  await expect(right).toHaveAttribute('stroke-opacity', '0.7');
  await expect(length).toBeDisabled();
  const initialLength = await length.inputValue();
  const initialOffset = await offset.inputValue();
  await expect(source.getByText(`Bit 1 · ${initialLength} ps`, { exact: true })).toBeVisible();

  const grip = await centerOf(source.getByTestId('eye-bit-grip-right'));
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x + 24, grip.y + 16, { steps: 4 });
  await expect(length).toBeEnabled();
  await expect(length).not.toHaveValue(initialLength);
  await expect(offset).toHaveValue(initialOffset);
  await expect(right).toHaveAttribute('stroke-width', '1.5');
  await page.mouse.up();

  await page.keyboard.press('Control+z');
  await expect(length).toBeDisabled();
  await expect(length).toHaveValue(initialLength);
  await expect(right).toHaveAttribute('stroke-width', '1');
  await expect(source.locator('.recharts-reference-dot')).toHaveCount(0);

  await armTool(page, 'Markers', 'New Marker');
  const view = await plotView(page);
  const restoredGrip = await centerOf(source.getByTestId('eye-bit-grip-right'));
  await page.mouse.click(restoredGrip.x, pointAt(view.box, 0.5, 0.5).y);
  await expect(page.getByTestId('marker-row-1')).toBeVisible();
  await dragZoomX(page, view.box, 0.25, 0.75);
  await expect.poll(async () => span((await plotView(page)).x)).toBeLessThan(span(view.x) * 0.75);
});

test('Eye diagram owns a locked pane through drops, close, undo and workspace reload', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/app.html');
  const sourcePane = page.getByTestId('chart-pane-pane-1');
  await expect(sourcePane.locator('.ptp-tile')).toHaveCount(6);
  await expect(sourcePane.getByRole('button', { name: 'Eye', exact: true })).toHaveCount(0);
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz.csv'));
  await acceptImport(page);
  await expect(page.getByTestId('chart-plot-pane-1')).toBeVisible();
  await sourcePane.getByTestId('chart-pane-header-pane-1')
    .getByRole('button', { name: 'Chart type: Chart. Change chart type', exact: true }).click();
  const typeMenu = page.locator('.ui-popover[aria-label="Chart type"]');
  await expect(typeMenu).toBeVisible();
  await expect(typeMenu.getByRole('radio', { name: 'Eye', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await openAnalysisPanel(page);
  await page.locator('.an-panel__head').getByRole('button', { name: '+ Add analysis', exact: true }).click();
  const addMenu = page.getByRole('dialog', { name: 'Add analysis', exact: true });
  await addMenu.getByRole('textbox', { name: 'Search analyses', exact: true }).fill('bathtub');
  await addMenu.getByRole('option').filter({ has: page.getByText('Eye diagram', { exact: true }) }).click();
  const card = analysisCard(page, /^Eye diagram$/);
  const eye = page.getByTestId('eye-pane');
  const pane = page.locator('[data-testid^="chart-pane-pane-"]').filter({ has: eye });
  const locked = pane.getByTestId(/^chart-pane-header-/)
    .getByRole('button', { name: /^Eye · .+\. Locked chart type$/ });
  const goToCard = typeMenu.getByRole('button', { name: 'Go to the card', exact: true });
  const closeEye = typeMenu.getByRole('button', { name: 'Close eye', exact: true });
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await expect(card.locator('.an-eye-output')).toHaveText(/Shown in\s*P2\s*Eye pane · 2 UI/);
  await expect(pane.getByTestId('samples-toggle')).toHaveCount(0);
  await expect(locked).toBeVisible();

  const row = page.locator('[data-testid^="trace-row-"]').first();
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await row.dispatchEvent('dragstart', { dataTransfer: transfer });
  await pane.dispatchEvent('dragover', { dataTransfer: transfer });
  await expect(pane.getByRole('status')).toHaveText("Pane 2 is an Eye pane. Traces can't be dropped on it.");
  await pane.dispatchEvent('drop', { dataTransfer: transfer });
  await row.dispatchEvent('dragend', { dataTransfer: transfer });
  await expect(page.getByTestId('chart-plot-pane-1')).toBeVisible();

  await locked.click();
  await expect(typeMenu).toContainText("so it can't become another type");
  await expect(typeMenu.getByRole('radio')).toHaveCount(0);
  await expect(closeEye).toBeEnabled();
  await goToCard.click();
  await expect(card).toBeFocused();
  await locked.click();
  await closeEye.click();
  await expect(eye).toHaveCount(0);
  await expect(card).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(eye).toBeVisible();

  await card.getByRole('button', { name: 'Remove Eye diagram', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(eye).toHaveCount(0);
  const removalToast = page.locator('.ui-toast').filter({ has: page.getByText('Removed Eye diagram', { exact: true }) });
  await removalToast.getByTestId('toast-undo').click();
  await expect(eye).toBeVisible();
  await locked.click();
  await goToCard.click();
  await expect(card).toBeFocused();

  const amplitude = card.getByRole('button', { name: /^Amplitude/ });
  await amplitude.click();
  await expect(amplitude).toHaveAttribute('aria-expanded', 'false');
  await expect(card.getByText('Eye height', { exact: true })).toHaveCount(0);
  await card.getByRole('button', { name: 'Copy results', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Amplitude\tEye height\t');

  const saved = page.waitForEvent('download');
  await page.getByTitle('Save Workspace JSON', { exact: true }).click();
  const path = await (await saved).path();
  if (!path) throw new Error('Workspace download unavailable');
  const workspace = readFileSync(path);
  await page.reload();
  await expect(eye).toHaveCount(0);
  await page.getByTestId('topbar-workspace-input').setInputFiles({ name: 'eye-workspace.json', mimeType: 'application/json', buffer: workspace });
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await locked.click();
  await goToCard.click();
  await expect(card).toBeFocused();
  await expect(amplitude).toHaveAttribute('aria-expanded', 'false');
  await card.getByRole('button', { name: 'Eye diagram actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Expand all groups', exact: true }).click();
  await expect(amplitude).toHaveAttribute('aria-expanded', 'true');
});

test('Eye view row in the Traces list supports navigation, folding, highlight and reopening', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz.csv'));
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  const eye = page.getByTestId('eye-pane');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');

  const row = page.locator('[data-testid^="trace-row-"]').first();
  const viewRow = row.locator('xpath=following-sibling::*[1]').and(page.getByTestId(/^view-output-/));
  await expect(viewRow).toContainText('Eye pane · 2 UI · PLL');
  const badge = viewRow.getByTitle('Pane 2 is the Eye pane of this card. Close it from the card.', { exact: true });
  await expect(badge).toHaveText('P2');
  await expect(viewRow.locator('.lp-trace__view-icon svg')).toBeVisible();
  await expect(viewRow.locator('.lp-trace--inset')).toHaveCSS('margin-left', '14px');
  await expect(row.locator('.lp-pane--eye')).toHaveCount(0);
  await expect(row.locator('.lp-sub')).toHaveCount(0);
  const fold = row.locator('.lp-trace__title').getByRole('button', { name: 'Fold 1 output' });
  const sourceCard = await row.locator('.lp-trace').boundingBox();
  const viewCard = await viewRow.locator('.lp-trace').boundingBox();
  const sourceBadge = await row.locator('.lp-pane-trigger').boundingBox();
  const viewBadge = await badge.boundingBox();
  if (!sourceCard || !viewCard || !sourceBadge || !viewBadge) throw new Error('Missing trace or view geometry');
  expect(viewCard.x - sourceCard.x).toBeCloseTo(14);
  expect(viewBadge.x + viewBadge.width / 2).toBeCloseTo(sourceBadge.x + sourceBadge.width / 2, 1);
  const paneFrame = page.locator('.pane-layout-cell').filter({ has: eye });
  await viewRow.locator('.lp-trace__name').click();
  await expect(paneFrame).toHaveClass(/is-pane-highlighted/);
  await viewRow.getByRole('button', { name: 'Go to the Eye diagram card' }).click();
  await expect(card).toBeFocused();
  await expect(paneFrame).not.toHaveClass(/is-pane-highlighted/);
  await fold.click();
  await expect(viewRow).toHaveCount(0);
  await expect(eye).toBeVisible();
  await row.getByRole('button', { name: 'Unfold 1 output' }).click();
  await expect(viewRow).toBeVisible();
  const traceActions = page.getByRole('button', { name: 'Traces actions' });
  await traceActions.click();
  await page.getByRole('menuitem', { name: 'Fold all outputs', exact: true }).click();
  await expect(viewRow).toHaveCount(0);
  await expect(eye).toBeVisible();
  await traceActions.click();
  await page.getByRole('menuitem', { name: 'Unfold all outputs', exact: true }).click();
  await expect(viewRow).toBeVisible();

  const pane = page.locator('[data-testid^="chart-pane-pane-"]').filter({ has: eye });
  await pane.getByRole('button', { name: /^Eye · .+\. Locked chart type$/ }).click();
  const typeMenu = page.locator('.ui-popover[aria-label="Chart type"]');
  await typeMenu.getByRole('button', { name: 'Close eye', exact: true }).click();
  await expect(eye).toHaveCount(0);
  await expect(badge).toHaveCount(0);
  await expect(viewRow).toContainText('Not shown · closed');
  await expect(card).toBeVisible();
  const showView = viewRow.getByRole('button', { name: 'Show in a pane', exact: true });
  await expect(showView).toHaveText('—');
  await showView.click();
  await page.getByRole('menu', { name: 'Show in a pane' }).getByRole('menuitemcheckbox', { name: 'New Eye pane' }).click();
  await expect(eye).toBeVisible();

  await card.getByRole('button', { name: 'Remove Eye diagram', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(eye).toHaveCount(0);
  await expect(viewRow).toHaveCount(0);
  const removalToast = page.locator('.ui-toast').filter({ has: page.getByText('Removed Eye diagram', { exact: true }) });
  await removalToast.getByTestId('toast-undo').click();
  await expect(eye).toBeVisible();
  await expect(viewRow).toBeVisible();
});

test('Eye pane paints density, shares shading with the card, fits and exports', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz.csv'));
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  const eye = page.getByTestId('eye-pane');
  const pane = page.getByTestId('chart-pane-pane-2');
  const canvas = eye.getByTestId('eye-density');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await expect.poll(() => canvas.evaluate(element => {
    if (!(element instanceof HTMLCanvasElement)) return false;
    const data = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data;
    return data?.some((value, index) => index % 4 === 3 && value > 0) ?? false;
  })).toBe(true);

  const settingsButton = pane.getByRole('button', { name: 'Pane settings', exact: true });
  const settings = page.locator('.ui-popover[aria-label="Pane 2 settings"]');
  await settingsButton.click();
  await expect(settings.getByText('Pane 2 · Eye', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Grey', exact: true }).click();
  await page.keyboard.press('Escape');
  const shading = card.getByRole('button', { name: 'Shading', exact: true });
  await expect(shading).toHaveText('Grey');
  await shading.click();
  const shadingMenu = page.getByRole('menu', { name: 'Shading', exact: true });
  await expect(shadingMenu.getByRole('menuitemcheckbox', { name: /^Grey/ })).toHaveAttribute('aria-checked', 'true');
  await shadingMenu.getByRole('menuitemcheckbox', { name: /^Trace hue/ }).click();
  await settingsButton.click();
  await expect(settings.getByRole('button', { name: 'Trace hue', exact: true })).toHaveAttribute('aria-pressed', 'true');

  const pixels = () => canvas.evaluate(element => element instanceof HTMLCanvasElement ? element.toDataURL() : '');
  await expect(eye).toHaveAttribute('data-eye-density', 'log');
  const logPixels = await pixels();
  await settings.getByRole('button', { name: 'Linear', exact: true }).click();
  await expect(eye).toHaveAttribute('data-eye-density', 'linear');
  await expect.poll(pixels).not.toBe(logPixels);
  await expect(eye.getByTestId('eye-opening').first()).toBeVisible();
  await settings.getByRole('button', { name: 'Opening', exact: true }).click();
  await expect(eye.getByTestId('eye-opening')).toHaveCount(0);
  await expect(eye.getByTestId('eye-crossing').first()).toBeVisible();
  await settings.getByRole('button', { name: 'Time', exact: true }).click();
  await expect(eye.getByTestId('eye-x-unit')).toHaveText('ps');
  await page.keyboard.press('Escape');

  await eye.hover();
  await expect(eye.getByTestId('eye-cursor-card')).toContainText(/\d+ passes here/);
  await expect(eye).toHaveAttribute('data-eye-x-range', '-0.5,1.5');
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await expect(eye).not.toHaveAttribute('data-eye-x-range', '-0.5,1.5');
  await eye.dblclick();
  await expect(eye).toHaveAttribute('data-eye-x-range', '-0.5,1.5');

  await settingsButton.click();
  await settings.getByRole('button', { name: 'Export…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export · Pane 2' });
  const preview = dialog.getByRole('img', { name: 'Export preview of Pane 2' });
  await expect(preview).toBeVisible();
  expect(await preview.evaluate(async element => {
    if (!(element instanceof HTMLImageElement)) return false;
    const markup = await (await fetch(element.src)).text();
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml');
    return svg.querySelector('image')?.getAttribute('href')?.startsWith('data:image/png;') ?? false;
  })).toBe(true);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settingsButton.click();
  const downloaded = page.waitForEvent('download');
  await settings.getByRole('button', { name: 'Download image', exact: true }).click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toMatch(/\.png$/);
  const path = await download.path();
  if (!path) throw new Error('Eye image download unavailable');
  expect(readFileSync(path).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
});

test('Eye card updates measurements and display when Clock, Levels and UI shown change', async ({ page }) => {
  const signal = eyeSignal({ symbols: 1536, samplesPerUI: 12, wanderUI: 0.12, wanderPeriodUI: 1024 });
  const csv = ['Time (s),CH1 (V)', ...Array.from(signal.time, (time, index) => `${time},${signal.value[index]}`)].join('\n');
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles({ name: 'eye-wander.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  const eye = page.getByTestId('eye-pane');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await expect(card.getByText('Found 2 levels → NRZ')).toBeVisible();

  const jitter = card.getByText('RMS jitter', { exact: true }).locator('xpath=following-sibling::dd[1]');
  await expect(jitter).toContainText('ps');
  const pllJitter = await jitter.innerText();
  await card.getByRole('button', { name: 'Constant', exact: true }).click();
  await expect(card.getByRole('textbox', { name: 'Loop bandwidth' })).toHaveCount(0);
  await expect(jitter).not.toHaveText(pllJitter);
  await expect(jitter).toContainText('ps');

  const uiShown = card.getByRole('textbox', { name: 'UI shown', exact: true });
  await uiShown.fill('4');
  await uiShown.press('Enter');
  await expect(card.locator('.an-eye-output')).toContainText('Eye pane · 4 UI');
  await expect(eye).toHaveAttribute('data-eye-x-range', '-0.5,3.5');

  await card.getByRole('button', { name: 'Levels', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /^PAM4/ }).click();
  await expect(card.getByRole('button', { name: /^Eyes/ })).toBeVisible();
  await expect(card.getByText('Eye 3', { exact: true })).toBeVisible();
  await expect(card.getByText('RLM', { exact: true })).toBeVisible();
  await expect(card.getByText('Eye width', { exact: true })).toHaveCount(0);
});
