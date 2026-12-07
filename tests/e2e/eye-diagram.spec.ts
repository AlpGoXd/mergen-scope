import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { addAnalysis, analysisCard, eyeGroup, eyeSection, eyeTab, openAnalysisPanel } from './analysis-helpers';
import { armTool, centerOf, dragZoomX, plotView, pointAt, span } from './chart-helpers';
import { acceptImport } from './import-helpers';
import { setGrid } from './pane-grid-helpers';
import { eyeSignal } from '../unit/eye-signal';

const noisyCapture = resolve('tests/fixtures/eye-prbs7-nrz-noisy.csv');

async function openNoisyEye(page: Page) {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(noisyCapture);
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  const eye = page.getByTestId('eye-pane');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  return { card, eye, pane: page.getByTestId('chart-pane-pane-2') };
}

async function dragEyeOntoPane(page: Page, source: Locator, target: Locator) {
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent('dragstart', { dataTransfer });
  await target.dispatchEvent('dragover', { dataTransfer });
  await expect(target.getByText('Show Eye diagram here', { exact: true })).toBeVisible();
  await target.dispatchEvent('drop', { dataTransfer });
  await source.dispatchEvent('dragend', { dataTransfer });
  await dataTransfer.dispose();
}

test('a closed Eye can be shown in an empty pane by dragging its card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { card, eye, pane } = await openNoisyEye(page);
  await pane.getByRole('button', { name: /^Eye · .+\. Locked chart type$/ }).click();
  await page.locator('.ui-popover[aria-label="Chart type"]').getByRole('button', { name: 'Close eye', exact: true }).click();
  await expect(eye).toHaveCount(0);
  const toast = page.locator('.ui-toast').filter({ hasText: 'Eye pane closed. Show it again from the Eye card or drag the card onto a pane.' });
  await expect(toast.getByTestId('toast-undo')).toBeVisible();

  await setGrid(page, 2, 1);
  const target = page.getByTestId('chart-pane-pane-3');
  const picker = target.getByRole('button', { name: 'Show Eye diagram · Eye diagram', exact: true });
  await expect(picker).toBeVisible();
  const handle = card.getByTestId(/^analysis-drag-handle-/);
  await dragEyeOntoPane(page, handle, target);
  await expect(target.getByTestId('eye-pane')).toHaveAttribute('data-eye-ready', 'true');
  await expect(card.locator('.an-eye-output')).toHaveText(/Shown in\s*P2\s*Eye pane/);

  await page.keyboard.press('Control+z');
  await expect(picker).toBeVisible();
  await picker.click();
  await expect(target.getByTestId('eye-pane')).toHaveAttribute('data-eye-ready', 'true');
});

test('dragging the Eye row from the Traces list shows and moves its pane', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { eye, pane } = await openNoisyEye(page);
  const viewRow = page.getByTestId(/^view-output-/);
  const badge = viewRow.getByRole('img', { name: /^Pane \d+ is the Eye pane/ });
  await pane.getByRole('button', { name: /^Eye · .+\. Locked chart type$/ }).click();
  await page.locator('.ui-popover[aria-label="Chart type"]').getByRole('button', { name: 'Close eye', exact: true }).click();
  await expect(eye).toHaveCount(0);
  await expect(viewRow).toHaveAttribute('draggable', 'true');
  await expect(viewRow.locator('.lp-trace--view')).toHaveCSS('cursor', 'grab');

  await setGrid(page, 2, 2);
  const first = page.getByTestId('chart-pane-pane-3');
  const second = page.getByTestId('chart-pane-pane-4');
  await expect(first.getByRole('button', { name: 'Show Eye diagram · Eye diagram', exact: true })).toBeVisible();
  await dragEyeOntoPane(page, viewRow, first);
  await expect(first.getByTestId('eye-pane')).toHaveAttribute('data-eye-ready', 'true');
  await expect(badge).toHaveText('P2');

  await expect(second.getByTestId('empty-trace-pane-dropzone')).toBeVisible();
  await dragEyeOntoPane(page, viewRow, second);
  await expect(second.getByTestId('eye-pane')).toHaveAttribute('data-eye-ready', 'true');
  await expect(first.getByTestId('empty-trace-pane-dropzone')).toBeVisible();
  await expect(badge).toHaveText('P3');
  await expect(eye).toHaveCount(1);

  await page.keyboard.press('Control+z');
  await expect(first.getByTestId('eye-pane')).toHaveAttribute('data-eye-ready', 'true');
  await expect(second.getByTestId('empty-trace-pane-dropzone')).toBeVisible();
  await expect(badge).toHaveText('P2');
});

test('dragging the Eye header swaps it with the chart and updates the card pane badge', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { card, eye, pane } = await openNoisyEye(page);
  const header = pane.getByTestId('chart-pane-header-pane-2');
  const chart = page.getByTestId('chart-pane-pane-1');
  await expect(header).toHaveAttribute('title', 'Drag to swap with another pane');
  await expect(header).toHaveCSS('cursor', 'grab');
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await header.dispatchEvent('dragstart', { dataTransfer });
  await chart.dispatchEvent('dragover', { dataTransfer });
  await expect(chart.getByText('⇄ Swap with Pane 1', { exact: true })).toBeVisible();
  await chart.dispatchEvent('drop', { dataTransfer });
  await header.dispatchEvent('dragend', { dataTransfer });

  await expect(header.locator('.ph-title')).toHaveText('Pane 1');
  await expect(chart.locator('.ph-title')).toHaveText('Pane 2');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await expect(chart.getByTestId('chart-plot-pane-1')).toBeVisible();
  await expect(card.locator('.an-eye-output')).toHaveText(/Shown in\s*P1\s*Eye pane/);
});

test('searches for STM-16 and hides its overlay independently of the results', async ({ page }) => {
  test.setTimeout(20_000);
  const { card, eye, pane } = await openNoisyEye(page);
  await card.getByRole('button', { name: 'Mask no mask', exact: true }).click();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search masks' }).fill('OC-48');
  const preset = page.getByRole('menuitemcheckbox', { name: /STM-16/ });
  await expect(preset).toHaveAttribute('title', /Figure 2\/G\.957/);
  await preset.click();
  await expect(eye.getByTestId('eye-mask').locator('polygon').first()).toBeVisible();
  await expect(card.getByRole('button', { name: /^Mask STM-16.*hits?.*%/ })).toBeVisible();
  await expect(card.getByText('Hit ratio', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'RX', exact: true })).toHaveCount(0);
  await pane.getByRole('button', { name: 'Pane settings', exact: true }).click();
  const toggle = page.locator('.ui-popover[aria-label="Pane 2 settings"]').getByRole('button', { name: 'Mask', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(eye.getByTestId('eye-mask')).toHaveCount(0);
  await expect(card.getByText('Margin', { exact: true })).toBeVisible();
  await toggle.click();
  await expect(eye.getByTestId('eye-mask')).toBeVisible();
});

test('redraws the PCIe 1.x mask when switching from TX to RX', async ({ page }) => {
  test.setTimeout(19_000);
  const { card, eye } = await openNoisyEye(page);
  await card.getByRole('button', { name: 'Mask no mask', exact: true }).click();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search masks' }).fill('PCI Express 1.1');
  await page.getByRole('menuitemcheckbox', { name: /^PCIe 1\.x/ }).click();
  const point = card.getByRole('group', { name: 'Test point' });
  await expect(point.getByRole('button', { name: 'TX', pressed: true })).toBeVisible();
  const polygon = eye.getByTestId('eye-mask').locator('polygon').first();
  await expect(polygon).toBeVisible();
  const tx = await polygon.getAttribute('points');
  if (!tx) throw new Error('Missing PCIe TX mask points');
  await point.getByRole('button', { name: 'RX' }).click();
  await expect(point.getByRole('button', { name: 'RX', pressed: true })).toBeVisible();
  await expect(polygon).toBeVisible();
  await expect(polygon).not.toHaveAttribute('points', tx);
  await expect(card.getByText(/^PCI Express Base Specification 1\.1 values/)).toBeVisible();
});

test('applies the HDMI 1.4 TMDS transmitter mask', async ({ page }) => {
  test.setTimeout(19_000);
  const { card, eye } = await openNoisyEye(page);
  await card.getByRole('button', { name: 'Mask no mask', exact: true }).click();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  const preset = page.getByRole('menuitemcheckbox', { name: /^HDMI 1\.4 TMDS \(TP1\)/ });
  await expect(preset).toHaveAttribute('title', /ST AN5121 Rev 3, Figure 4/);
  await preset.click();
  await expect(eye.getByTestId('eye-mask').locator('polygon').first()).toBeVisible();
  await expect(card.getByText(/^ST AN5121 Rev 3, Figure 4/)).toBeVisible();
  await expect(card.getByRole('group', { name: 'Test point' })).toHaveCount(0);
});

test('finds all six USB 2.0 HS masks and measures Template 1', async ({ page }) => {
  test.setTimeout(19_000);
  const { card } = await openNoisyEye(page);
  await card.getByRole('button', { name: 'Mask no mask', exact: true }).click();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search masks' }).fill('USB 2');
  const menu = page.getByRole('menu', { name: 'Mask', exact: true });
  await expect(menu.getByText('USB', { exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitemcheckbox')).toHaveText(
    [1, 2, 3, 4, 5, 6].map(template => new RegExp(`^USB 2\\.0 HS Template ${template}\\s*480 Mb/s$`)),
  );
  await menu.getByRole('menuitemcheckbox', { name: /^USB 2\.0 HS Template 1/ }).click();
  await expect(card.getByRole('button', { name: /^Mask USB 2\.0 HS Template 1.*\d+ hits?/ })).toBeVisible();
  await expect(card.getByText('Hits', { exact: true })).toBeVisible();
  await expect(card.getByText(/^Universal Serial Bus Specification Revision 2\.0, §7\.1\.2\.2, Figure 7-13/)).toBeVisible();
});

test('applies the HDMI 2.1 FRL limits to a 10 Gb/s eye', async ({ page }) => {
  test.setTimeout(19_000);
  const { card, eye } = await openNoisyEye(page);
  await card.getByRole('button', { name: 'Mask no mask', exact: true }).click();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  const preset = page.getByRole('menuitemcheckbox', { name: /^HDMI 2\.1 FRL .*after equalizer/ });
  await expect(preset).toHaveAttribute('title', /ST AN5121 Rev 3, Figure 6.*Checks an already-equalized signal/);
  await preset.click();
  const diamond = eye.getByTestId('eye-mask').locator('polygon').first();
  await expect(diamond).toBeVisible();
  await expect(diamond).toHaveAttribute('points', /^\S+( \S+){3}$/);
  await expect(card.getByText('At 10.00 Gb/s: ≥ 120 mV, ≥ 0.37 UI', { exact: true })).toBeVisible();
  await expect(card.getByText(/^ST AN5121 Rev 3, Figure 6/)).toBeVisible();
});

test('shows why HDMI 2.0 TP2_EQ cannot be applied to a 10 Gb/s eye', async ({ page }) => {
  test.setTimeout(19_000);
  const { card, eye } = await openNoisyEye(page);
  await card.getByRole('button', { name: 'Mask no mask', exact: true }).click();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /^HDMI 2\.1 FRL/ }).click();
  await expect(eye.getByTestId('eye-mask')).toBeVisible();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  const preset = page.getByRole('menuitemcheckbox', { name: /^HDMI 2\.0 TMDS .*after equalizer/ });
  await expect(preset).toHaveAttribute('title', /ST AN5121 Rev 3, Figure 5.*Checks an already-equalized signal/);
  await preset.click();
  await expect(card.getByText('HDMI 2.0 TP2_EQ applies to 3.4–6.0 Gb/s; this eye is 10.0 Gb/s.')).toBeVisible();
  await expect(eye.getByTestId('eye-mask')).toHaveCount(0);
  await expect(card.locator('dt').filter({ hasText: /^Hits$/ }).locator('+ dd')).toHaveText('—');
  await expect(card.locator('dt').filter({ hasText: /^Margin$/ }).locator('+ dd')).toHaveText('—');
});

test('imports a polygon from the Mask menu and shows its hits', async ({ page }) => {
  test.setTimeout(20_000);
  const { card, eye } = await openNoisyEye(page);
  await card.getByRole('button', { name: 'Mask no mask', exact: true }).click();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import mask…', exact: true }).click();
  await (await chooser).element().setInputFiles({
    name: 'polygon.csv', mimeType: 'text/csv',
    buffer: Buffer.from('# amplitude: normalized\npolygon,time_ui,amplitude\n1,0.15,-0.1\n1,0.85,-0.1\n1,0.85,1.1\n1,0.15,1.1'),
  });
  await expect(eye.getByTestId('eye-mask').locator('polygon').first()).toBeVisible();
  await expect(eye.getByTestId('eye-mask-hits')).toBeVisible();
  await expect(card.getByText('Imported CSV', { exact: true })).toBeVisible();
});

test('imports a mask CSV from the New mask wizard', async ({ page }) => {
  test.setTimeout(20_000);
  const { card, eye } = await openNoisyEye(page);
  await card.getByRole('button', { name: 'Mask no mask', exact: true }).click();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New mask…', exact: true }).click();
  const wizard = page.getByRole('dialog', { name: 'New mask', exact: true });
  const chooser = page.waitForEvent('filechooser');
  await wizard.getByRole('button', { name: 'Import CSV…', exact: true }).click();
  await (await chooser).setFiles({
    name: 'lab-mask.csv', mimeType: 'text/csv',
    buffer: Buffer.from('# amplitude: volts\npolygon,time_ui,amplitude\na,0.3,-0.1\na,0.7,-0.1\na,0.5,0.15'),
  });
  await expect(wizard).toHaveCount(0);
  await expect(eye.getByTestId('eye-mask')).toBeVisible();
  await expect(card.getByText('Imported CSV', { exact: true })).toBeVisible();
});

function headerFits(header: Locator) {
  return header.evaluate(element => {
    const outer = element.getBoundingClientRect();
    const children = Array.from(element.children, child => child.getBoundingClientRect()).filter(rect => rect.width > 0);
    return element.scrollWidth <= element.clientWidth && children.every((rect, i) =>
      rect.top >= outer.top && rect.bottom <= outer.bottom && rect.right <= outer.right
      && rect.left >= (children[i - 1]?.right ?? outer.left));
  });
}

test('Source pane bit grips update timing with one Undo and leave marker placement and zoom working', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz.csv'));
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  await eyeTab(card, 'Setup');
  const source = page.getByTestId('chart-plot-pane-1');
  const left = source.getByTestId('eye-bit-line-left');
  const right = source.getByTestId('eye-bit-line-right');
  const length = card.getByRole('textbox', { name: 'Bit length', exact: true });
  const offset = card.getByRole('textbox', { name: 'Offset', exact: true });
  await expect(left).toHaveAttribute('stroke-width', '1');
  await expect(page.getByTestId('eye-bit-fold-span')).toHaveCount(0);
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
  await page.getByTestId('app-open-input').setInputFiles(noisyCapture);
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
  await expect(amplitude).toHaveAttribute('aria-expanded', 'false');
  await amplitude.click();
  await expect(amplitude).toHaveAttribute('aria-expanded', 'true');
  await expect(card.getByText('Eye height', { exact: true })).toBeVisible();
  await expect(card.getByText('Eye height (3σ)', { exact: true })).toHaveAttribute(
    'title', 'Assumes Gaussian noise. Smaller than the opening when ISI dominates.',
  );
  await amplitude.click();
  await expect(amplitude).toHaveAttribute('aria-expanded', 'false');
  await expect(card.getByText('Eye height', { exact: true })).toHaveCount(0);
  await card.getByRole('button', { name: 'Copy results', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Amplitude\tEye height\t');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Amplitude\tEye height (3σ)\t');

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
  await page.getByTestId('app-open-input').setInputFiles(noisyCapture);
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  const eye = page.getByTestId('eye-pane');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');

  const row = page.locator('[data-testid^="trace-row-"]').first();
  const viewRow = row.locator('xpath=following-sibling::*[1]').and(page.getByTestId(/^view-output-/));
  await expect(viewRow).toContainText('Eye pane · 2 UI · Receiver');
  await expect(viewRow.getByTitle('Eye diagram · Drag onto a pane to show or move the eye. Click to select its pane.', { exact: true })).toBeVisible();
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
  await expect(viewRow.getByTitle('Eye diagram · Not shown. Drag onto a pane, or use — to pick one.', { exact: true })).toBeVisible();
  await expect(card).toBeVisible();
  const showView = viewRow.getByRole('button', { name: 'Show in a pane', exact: true });
  await expect(showView).toHaveText('—');
  await showView.press('Enter');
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

test('Shading closes when its control is clicked again in the card and pane settings', async ({ page }) => {
  const { card, pane } = await openNoisyEye(page);
  await eyeTab(card, 'Setup');
  await expect(card.getByRole('button', { name: /^View\b/ })).toHaveAttribute('aria-expanded', 'false');
  const cardShading = card.getByRole('button', { name: 'Shading: Trace hue' });
  const cardMaps = page.getByRole('menu', { name: 'Shading', exact: true });
  await cardShading.click();
  await expect(cardMaps).toBeVisible();
  await cardShading.click();
  await expect(cardMaps).toHaveCount(0);
  await expect(cardShading).toBeFocused();

  await pane.getByRole('button', { name: 'Pane settings', exact: true }).click();
  const settings = page.locator('.ui-popover[aria-label="Pane 2 settings"]');
  const paneShading = settings.getByRole('button', { name: 'Shading: Trace hue' });
  const paneMaps = settings.getByRole('menu', { name: 'Shading', exact: true });
  await paneShading.click();
  await expect(paneMaps).toBeVisible();
  await paneShading.click();
  await expect(paneMaps).toHaveCount(0);
  await expect(paneShading).toBeFocused();
  await expect(settings).toBeVisible();
});

test('Eye pane paints density and shares one shading change with the card', async ({ page }) => {
  test.setTimeout(20_000);
  const { eye, pane, card } = await openNoisyEye(page);
  await eyeTab(card, 'Setup');
  const canvas = eye.getByTestId('eye-density');
  await expect.poll(() => canvas.evaluate(element => {
    if (!(element instanceof HTMLCanvasElement) || !element.width || !element.height) return 0;
    const data = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data;
    return data ? data.filter((value, index) => index % 4 === 3 && value > 0).length : 0;
  })).toBeGreaterThan(1000);

  const settingsButton = pane.getByRole('button', { name: 'Pane settings', exact: true });
  const settings = page.locator('.ui-popover[aria-label="Pane 2 settings"]');
  await settingsButton.click();
  await expect(settings.getByText('Pane 2 · Eye', { exact: true })).toBeVisible();
  const paneShading = settings.getByRole('button', { name: /^Shading: / });
  const paneMaps = settings.getByRole('menu', { name: 'Shading' });
  await expect(paneShading).toHaveAccessibleName('Shading: Trace hue');
  await expect(paneShading).toHaveAttribute('title', 'Trace hue');
  await expect(paneShading).toHaveText('');
  await paneShading.click();
  await expect(paneMaps.getByRole('menuitemcheckbox')).toHaveCount(6);
  const viridis = paneMaps.getByRole('menuitemcheckbox', { name: 'Viridis', exact: true });
  await expect(viridis.getByText('Viridis', { exact: true })).toBeVisible();
  await expect(viridis.locator('.lp-menu__note')).toHaveText('Even steps, colour-blind safe.');
  await expect(viridis.locator('.ramp-swatch > span')).toHaveCSS('width', '48px');
  await expect(viridis.locator('.ramp-swatch > span')).toHaveCSS('height', '10px');
  await expect(viridis).toHaveAttribute('title', 'Viridis');
  await expect(viridis).toHaveAccessibleDescription('Even steps, colour-blind safe.');
  await viridis.click();
  await expect(paneShading).toHaveAccessibleName('Shading: Viridis');
  const rasterBackground = await eye.locator('.eye-raster').evaluate(element => getComputedStyle(element).backgroundColor);
  await expect(paneShading.locator('.ramp-swatch')).toHaveCSS('background-color', rasterBackground);
  const gradient = await paneShading.locator('.ramp-swatch > span').evaluate(element => getComputedStyle(element).backgroundImage);
  await page.keyboard.press('Escape');
  const shading = card.getByRole('button', { name: /^Shading: / });
  await expect(shading).toHaveAccessibleName('Shading: Viridis');
  await expect(shading).toHaveAttribute('title', 'Viridis');
  await expect(shading).toHaveText('');
  await expect(shading.locator('.ramp-swatch > span')).toHaveCSS('background-image', gradient);
  await page.keyboard.press('Control+z');
  await expect(shading).toHaveAccessibleName('Shading: Trace hue');
  await expect(eye).toHaveAttribute('data-eye-shading', 'trace-hue');

  await shading.click();
  const shadingMenu = page.getByRole('menu', { name: 'Shading', exact: true });
  const scope = shadingMenu.getByRole('menuitemcheckbox', { name: 'Scope', exact: true });
  await expect(scope.getByText('Scope', { exact: true })).toBeVisible();
  await expect(scope.locator('.lp-menu__note')).toHaveText('Classic rainbow. Not colour-blind safe.');
  await expect(scope.locator('.ramp-swatch')).toHaveClass(/eye-dark-plot/);
  await expect(shadingMenu).toHaveCSS('width', '260px');
  await shadingMenu.getByRole('menuitemcheckbox', { name: 'Grey', exact: true }).click();
  await settingsButton.click();
  await paneShading.click();
  await expect(paneMaps.getByRole('menuitemcheckbox', { name: 'Grey', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(paneShading).toBeFocused();

  const pixels = () => canvas.evaluate(element => element instanceof HTMLCanvasElement ? element.toDataURL() : '');
  await expect(eye).toHaveAttribute('data-eye-density', 'log');
  const logPixels = await pixels();
  await settings.getByRole('button', { name: 'Linear', exact: true }).click();
  await expect(eye).toHaveAttribute('data-eye-density', 'linear');
  await expect.poll(pixels).not.toBe(logPixels);
});

test('Eye pane header toggles follow the overlay settings', async ({ page }) => {
  test.setTimeout(20_000);
  await page.setViewportSize({ width: 1420, height: 900 });
  const { eye, pane } = await openNoisyEye(page);
  const header = pane.getByTestId('chart-pane-header-pane-2');
  const opening = header.getByRole('button', { name: 'Opening', exact: true });
  const crossings = header.getByRole('button', { name: 'Crossings', exact: true });
  await expect(header.locator('.eye-legend')).toHaveText('rare often');
  await expect(header.locator('.eye-legend')).toBeVisible();
  await expect(opening).toBeVisible();
  await expect(crossings).toBeVisible();
  await expect.poll(() => headerFits(header)).toBe(true);
  await expect(eye.locator('.eye-legend')).toHaveCount(0);
  await expect(eye.getByRole('button', { name: /^(Opening|Crossings)$/ })).toHaveCount(0);
  await expect(eye.getByTestId('eye-opening').first()).toBeVisible();
  await expect(eye.getByTestId('eye-crossing').first()).toBeVisible();
  await opening.click();
  await expect(opening).toHaveAttribute('aria-pressed', 'false');
  await expect(eye.getByTestId('eye-opening')).toHaveCount(0);
  await pane.getByRole('button', { name: 'Pane settings', exact: true }).click();
  const settings = page.locator('.ui-popover[aria-label="Pane 2 settings"]');
  const openingSetting = settings.getByRole('button', { name: 'Opening', exact: true });
  await expect(openingSetting).toHaveAttribute('aria-pressed', 'false');
  await openingSetting.click();
  await expect(opening).toHaveAttribute('aria-pressed', 'true');
  await settings.getByRole('button', { name: 'Crossings', exact: true }).click();
  await expect(crossings).toHaveAttribute('aria-pressed', 'false');
  await expect(eye.getByTestId('eye-crossing')).toHaveCount(0);
  await settings.getByRole('button', { name: 'Time', exact: true }).click();
  await expect(eye.getByTestId('eye-x-unit')).toHaveText('ps');
});

test('Eye view keeps the opening centred at 1 and 3 UI', async ({ page }) => {
  test.setTimeout(20_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz.csv'));
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  await eyeSection(card, 'Clock');
  await card.getByRole('button', { name: 'Steady', exact: true }).click();
  await eyeSection(card, 'View');
  const uiShown = card.getByRole('textbox', { name: 'UI shown', exact: true });
  const eye = page.getByTestId('eye-pane');
  const bars = eye.getByTestId('eye-opening').locator('path').first();
  for (const ui of [1, 3]) {
    await uiShown.fill(String(ui));
    await uiShown.press('Enter');
    await expect(eye).toHaveAttribute('data-eye-x-range', `0,${ui}`);
    await expect(eye.getByTestId('eye-opening')).toHaveCount(1);
    const geometry = await bars.evaluate((element, uiShown) => {
      if (!(element instanceof SVGPathElement)) throw new Error('Missing opening bars');
      const plot = element.ownerSVGElement?.querySelector('clipPath rect');
      if (!(plot instanceof SVGRectElement)) throw new Error('Missing plot bounds');
      const { x, y, width, height } = plot.getBBox();
      const bounds = element.getBBox();
      const halo = Number(element.getAttribute('stroke-width')) / 2;
      const heightX = Number(element.getAttribute('d')?.match(/^M([^ ]+)/)?.[1]);
      return {
        centre: (heightX - x) / width * uiShown,
        barsFit: bounds.x - halo >= x - 0.01 && bounds.x + bounds.width + halo <= x + width + 0.01
          && bounds.y - halo >= y && bounds.y + bounds.height + halo <= y + height,
        crossings: Array.from(element.ownerSVGElement?.querySelectorAll('[data-testid="eye-crossing"]') ?? [],
          dot => (Number(dot.getAttribute('cx')) - x) / width * uiShown),
      };
    }, ui);
    // The height bar follows the measured eye centre, which can sit slightly off the view centre.
    expect(geometry.centre).toBeCloseTo(ui / 2, 2);
    expect(geometry.barsFit).toBe(true);
    if (ui === 3) expect(geometry.crossings).toEqual([expect.closeTo(1, 1), expect.closeTo(2, 1)]);
  }
});

test('Eye header fits a 2 × 2 grid and gives up the source name, legend and toggles in order', async ({ page }) => {
  test.setTimeout(20_000);
  await page.setViewportSize({ width: 2200, height: 900 });
  const { pane } = await openNoisyEye(page);
  await setGrid(page, 2, 2);
  const header = pane.getByTestId('chart-pane-header-pane-2');
  const legend = header.locator('.eye-legend');
  const opening = header.getByRole('button', { name: 'Opening', exact: true });
  const crossings = header.getByRole('button', { name: 'Crossings', exact: true });
  const chip = header.getByRole('button', { name: /^Eye · .+\. Locked chart type$/ });
  const label = chip.locator('.ptc-label');
  const scale = header.locator('.ph-scale');
  const settings = header.getByRole('button', { name: 'Pane settings', exact: true });
  await expect(legend).toBeVisible();
  await expect(opening).toBeVisible();

  const gap = page.getByTestId('layout-gap-column-0-0');
  const dragGap = async (dx: number) => {
    const box = await gap.boundingBox();
    if (!box) throw new Error('Missing column divider');
    const x = box.x + box.width / 2;
    const y = box.y + 32;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 4 });
    await page.mouse.up();
  };
  const shrinkPast = async (savedWidth: number) => {
    const spareWidth = await header.evaluate(element => {
      const style = getComputedStyle(element);
      const children = Array.from(element.children);
      const used = children.reduce((sum, child) => sum
        + (child.classList.contains('ph-spacer') ? 0 : child.getBoundingClientRect().width), 0)
        + parseFloat(style.columnGap) * (children.length - 1)
        + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      return element.clientWidth - used;
    });
    await dragGap(-Math.round(spareWidth + savedWidth / 2));
  };

  await dragGap(200);
  await expect(label).toHaveText(/^Eye · /);
  const sourceWidth = await label.evaluate(element => {
    const text = element.firstChild;
    if (!text) throw new Error('Missing Eye type label');
    const typeText = document.createRange();
    typeText.setStart(text, 0);
    typeText.setEnd(text, 'Eye'.length);
    return element.getBoundingClientRect().width - typeText.getBoundingClientRect().width;
  });
  await shrinkPast(sourceWidth);
  await expect(label).toHaveText('Eye');
  await expect(chip).toHaveAttribute('title', /^Eye · eye-prbs7-nrz-noisy/);
  await expect(legend).toBeVisible();
  await expect(opening).toBeVisible();
  await expect(crossings).toBeVisible();
  await expect.poll(() => headerFits(header)).toBe(true);

  await shrinkPast((await legend.boundingBox())?.width ?? 0);
  await expect(legend).toHaveCount(0);
  await expect(opening).toBeVisible();
  await expect(crossings).toBeVisible();
  await expect.poll(() => headerFits(header)).toBe(true);

  await shrinkPast((await header.locator('.eye-header-toggles').boundingBox())?.width ?? 0);
  await expect(opening).toHaveCount(0);
  await expect(crossings).toHaveCount(0);
  await expect(scale).toBeVisible();
  await expect.poll(() => headerFits(header)).toBe(true);

  const paneWidth = () => pane.evaluate(element => element.getBoundingClientRect().width);
  const widthBeforeHome = await paneWidth();
  await gap.press('Home');
  await expect.poll(paneWidth).toBeLessThan(widthBeforeHome);
  await expect(opening).toHaveCount(0);
  await expect(scale).toHaveCount(0);
  await expect(settings).toBeVisible();
  await expect.poll(() => headerFits(header)).toBe(true);
  await settings.click();
  const popover = page.locator('.ui-popover').filter({ has: page.getByText(/^Pane \d+ · Eye$/) });
  await expect(popover.getByRole('button', { name: 'Opening', exact: true })).toBeVisible();
  await expect(popover.getByRole('button', { name: 'Crossings', exact: true })).toBeVisible();
});

for (const [theme, contrast, size, neutral, tintedDarkBackground] of [
  ['light', 'normal', 'large', 'moss', 'oklch(0.15 0.008 150)'],
  ['light', 'high', 'comfortable', 'moss', 'oklch(0.1 0.021 150)'],
  ['dark', 'normal', 'compact', 'slate', null],
  ['dark', 'normal', 'comfortable', 'moss', null],
  ['dark', 'high', 'comfortable', 'moss', null],
] as const) {
  test(`Eye plot and overlays follow ${theme}, ${contrast} contrast, ${neutral} tint`, async ({ page }) => {
    test.setTimeout(20_000);
    await page.addInitScript(prefs => {
      localStorage.setItem('mergen-theme-preference', prefs.theme);
      localStorage.setItem('mergen-app-preferences', JSON.stringify({ contrast: prefs.contrast, size: prefs.size, neutral: prefs.neutral }));
    }, { theme, contrast, size, neutral });
    // This width keeps the Eye legend in the header at the large size now that it also has a Close button.
    await page.setViewportSize({ width: 1680, height: 900 });
    const { eye, pane, card } = await openNoisyEye(page);
    await eyeTab(card, 'Setup');
    const raster = eye.locator('.eye-raster');
    const cartesian = page.getByTestId('chart-plot-pane-1');
    const paneBackground = await cartesian.evaluate(element => getComputedStyle(element).backgroundColor);
    const darkBackground = tintedDarkBackground ?? paneBackground;
    if (theme === 'dark') {
      expect(paneBackground).toMatch(contrast === 'high' ? /^oklch\(0\.1 / : /^oklch\(0\.15 /);
    }
    const paneGrid = await cartesian.locator('.recharts-cartesian-grid line').first()
      .evaluate(element => getComputedStyle(element).stroke);
    await expect(raster).toHaveCSS('background-color', paneBackground);
    const caption = await eye.evaluate(element => getComputedStyle(element).getPropertyValue('--font-caption').trim());
    const header = pane.getByTestId('chart-pane-header-pane-2');
    const legend = header.locator('.eye-legend');
    await expect(legend).toHaveCSS('font-size', caption);
    const tag = eye.locator('.eye-opening-tags text').first();
    await expect(tag).toHaveCSS('font-size', caption);
    await expect(tag).toHaveCSS('font-family', /JetBrains Mono/);
    const paths = eye.getByTestId('eye-opening').first().locator('path');
    const halo = paths.nth(0);
    const bars = paths.nth(1);
    for (const [shading, background] of [
      [null, paneBackground], // Trace hue is selected on open.
      ['Grey', paneBackground],
      ['Viridis', darkBackground],
      ['Inferno', darkBackground],
      ['Cividis', darkBackground],
      ['Scope', darkBackground],
    ] as const) {
      if (shading) {
        await card.getByRole('button', { name: /^Shading: / }).click();
        await page.getByRole('menu', { name: 'Shading', exact: true }).getByRole('menuitemcheckbox', { name: shading, exact: true }).click();
      }
      await expect(eye).toHaveCSS('background-color', paneBackground);
      await expect(raster).toHaveCSS('background-color', background);
      await expect(legend).toHaveCSS('background-color', background);
      const foreground = await tag.evaluate(element => getComputedStyle(element).fill);
      if (background === darkBackground) {
        expect(foreground).toMatch(contrast === 'high' ? /^oklch\(0\.98 / : /^oklch\(0\.93 /);
        await expect(legend).toHaveCSS('color', contrast === 'high' ? /^oklch\(0\.86 / : /^oklch\(0\.72 /);
      }
      if (background === paneBackground) await expect(eye.locator('.eye-grid')).toHaveCSS('stroke', paneGrid);
      const outline = await bars.evaluate(element => getComputedStyle(element).stroke);
      expect(outline).toBe(foreground);
      await expect(eye.getByTestId('eye-crossing').first()).toHaveCSS('stroke', foreground);
      await expect(tag).toHaveCSS('stroke', background);
      await expect(halo).toHaveCSS('stroke', background);
      await expect(header.getByRole('button', { name: 'Opening', exact: true })).toBeVisible();
    }
  });
}

test('Eye pane zooms Y and UI at the cursor, pans and fits', async ({ page }) => {
  const { eye } = await openNoisyEye(page);
  const point = await centerOf(eye.locator('.eye-raster'));
  const fittedY = await eye.getAttribute('data-eye-y-range');
  if (!fittedY) throw new Error('Missing fitted Y range');
  await page.mouse.move(point.x, point.y);
  await expect(eye.getByTestId('eye-cursor-card')).toContainText(/\d+ passes here/);
  await page.mouse.wheel(0, -120);
  await expect(eye).not.toHaveAttribute('data-eye-y-range', fittedY);
  await expect(eye).toHaveAttribute('data-eye-x-range', '-0.5,1.5');
  await expect(page.getByTestId('footer-hints')).toHaveAttribute('data-context', 'eye');
  await expect(page.getByTestId('footer-hints').locator('.footer-hint'))
    .toHaveText(['Scroll Y scale', 'Ctrl+scroll UI zoom', 'Ctrl+drag pan', 'Double-click fit']);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await expect(eye).not.toHaveAttribute('data-eye-x-range', '-0.5,1.5');
  const zoomedX = await eye.getAttribute('data-eye-x-range');
  if (!zoomedX) throw new Error('Missing zoomed UI range');
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(point.x + 12, point.y + 8, { steps: 2 });
  await page.mouse.up({ button: 'middle' });
  await expect(eye).not.toHaveAttribute('data-eye-x-range', zoomedX);
  await page.mouse.dblclick(point.x, point.y);
  await expect(eye).toHaveAttribute('data-eye-x-range', '-0.5,1.5');
  await expect(eye).toHaveAttribute('data-eye-y-range', fittedY);
  await page.mouse.wheel(0, -120);
  await expect(eye).not.toHaveAttribute('data-eye-y-range', fittedY);
  await page.keyboard.press('Space');
  await expect(eye).toHaveAttribute('data-eye-y-range', fittedY);
});

test('Eye pane exports shaded density without interactive chips', async ({ page }) => {
  test.setTimeout(20_000);
  await page.addInitScript(() => {
    localStorage.setItem('mergen-theme-preference', 'dark');
    localStorage.setItem('mergen-app-preferences', JSON.stringify({ contrast: 'high', neutral: 'moss' }));
  });
  const { pane, card } = await openNoisyEye(page);
  await eyeTab(card, 'Setup');
  await card.getByRole('button', { name: 'Shading: Trace hue', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Inferno', exact: true }).click();
  await eyeTab(card, 'Results');
  await card.getByRole('button', { name: 'Mask no mask', exact: true }).click();
  await card.getByRole('button', { name: 'Mask', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /STM-16/ }).click();
  const settingsButton = pane.getByRole('button', { name: 'Pane settings', exact: true });
  const settings = page.locator('.ui-popover[aria-label="Pane 2 settings"]');
  await settingsButton.click();
  await settings.getByRole('button', { name: 'Export…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export · Pane 2' });
  const preview = dialog.getByRole('img', { name: 'Export preview of Pane 2' });
  await expect(preview).toBeVisible();
  expect(await preview.evaluate(async element => {
    if (!(element instanceof HTMLImageElement)) return false;
    const markup = await (await fetch(element.src)).text();
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml');
    return (svg.querySelector('image')?.getAttribute('href')?.startsWith('data:image/png;') ?? false)
      && svg.querySelector('g.eye-dark-plot[clip-path] > rect')?.getAttribute('style')?.includes('fill: oklch(0.17 0.016 255)')
      && Array.from(svg.querySelectorAll('text')).some(text => text.textContent === 'rare')
      && Array.from(svg.querySelectorAll('text')).some(text => text.textContent === 'often')
      && Array.from(svg.querySelectorAll('text')).some(text => text.textContent?.startsWith('STM-16 / OC-48 · '))
      && svg.querySelectorAll('polygon').length > 0
      && svg.querySelectorAll('button').length === 0;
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

test('Eye card measures with USB Gen 1 and Custom receiver tracking', async ({ page }) => {
  test.setTimeout(19_000);
  const { card, eye } = await openNoisyEye(page);
  await eyeSection(card, 'Clock');
  const clock = card.getByRole('group', { name: 'Clock', exact: true });
  const preset = card.getByRole('button', { name: 'Receiver', exact: true });
  await clock.getByRole('button', { name: 'Steady', exact: true }).click();
  await expect(clock).toHaveAccessibleDescription('One fixed clock for the whole capture. Slow drift counts as jitter.');
  await expect(preset).toHaveCount(0);
  await clock.getByRole('button', { name: 'Like a receiver', exact: true }).click();
  await preset.click();
  await page.getByRole('menuitemcheckbox', { name: /^USB 3\.2 Gen 1/ }).click();
  const bandwidth = card.getByRole('textbox', { name: 'Follows drift up to', exact: true });
  const damping = card.getByRole('textbox', { name: 'Damping', exact: true });
  const tracking = card.getByRole('group', { name: 'Tracking', exact: true });
  await expect(preset).toHaveAccessibleDescription('Follows drift slower than 10 MHz.');
  await expect(bandwidth).toHaveCount(0);
  await expect(damping).toHaveCount(0);
  await expect(tracking).toHaveCount(0);

  await preset.click();
  await page.getByRole('menuitemcheckbox', { name: /^Custom…/ }).click();
  await expect(bandwidth).toBeEditable();
  await expect(damping).toBeEditable();
  await tracking.getByRole('button', { name: 'Simple', exact: true }).click();
  await expect(damping).toHaveCount(0);
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await eyeGroup(card, 'Timing');
  await expect(card.getByText('RMS jitter', { exact: true }).locator('xpath=following-sibling::dd[1]')).toContainText('ps');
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
  await eyeSection(card, 'Signal');
  await expect(card.getByText('Found 2 levels → NRZ')).toBeVisible();

  await eyeGroup(card, 'Timing');
  const jitter = card.getByText('RMS jitter', { exact: true }).locator('xpath=following-sibling::dd[1]');
  await expect(jitter).toContainText('ps');
  const pllJitter = await jitter.innerText();
  await eyeSection(card, 'Clock');
  await card.getByRole('button', { name: 'Steady', exact: true }).click();
  await expect(card.getByRole('textbox', { name: 'Follows drift up to', exact: true })).toHaveCount(0);
  await eyeTab(card, 'Results');
  await expect(jitter).not.toHaveText(pllJitter);
  await expect(jitter).toContainText('ps');

  await eyeSection(card, 'View');
  const uiShown = card.getByRole('textbox', { name: 'UI shown', exact: true });
  await uiShown.fill('4');
  await uiShown.press('Enter');
  await expect(card.locator('.an-eye-output')).toContainText('Eye pane · 4 UI');
  await expect(eye).toHaveAttribute('data-eye-x-range', '-0.5,3.5');

  await eyeSection(card, 'Signal');
  await card.getByRole('button', { name: 'Levels', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /^PAM4/ }).click();
  await eyeTab(card, 'Results');
  await expect(card.getByRole('button', { name: /^Eyes/ })).toBeVisible();
  await eyeGroup(card, 'Eyes');
  await eyeGroup(card, 'PAM4');
  await expect(card.getByText('Eye 3', { exact: true })).toBeVisible();
  await expect(card.getByText('Level spacing (min / mean)', { exact: true })).toBeVisible();
  await expect(card.getByText('Eye width', { exact: true })).toHaveCount(0);
});

test('PAM4 draws three eyes and accepts custom voltages', async ({ page }) => {
  test.setTimeout(19_000);
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-pam4.csv'));
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  const eye = page.getByTestId('eye-pane');
  await eyeSection(card, 'Signal');
  await expect(card.getByText('Found 4 levels → PAM4')).toBeVisible();
  await expect(eye.getByTestId('eye-opening')).toHaveCount(3);
  await expect(eye.getByTestId('eye-crossing')).toHaveCount(6);
  await eyeTab(card, 'Results');
  const eyes = card.getByRole('button', { name: /^Eyes/ });
  await expect(eyes).toContainText('Worst: eye');
  await expect(card.getByRole('button', { name: /^PAM4/ })).toBeVisible();

  await eyeSection(card, 'Signal');
  await card.getByRole('button', { name: 'Levels', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Custom…/ }).click();
  const voltages = card.getByRole('textbox', { name: 'Custom levels', exact: true });
  await voltages.fill('0.5, -0.5, 0.167, -0.167');
  await voltages.press('Enter');
  await expect(voltages).toHaveValue('-0.5, -0.167, 0.167, 0.5');
  await expect(card.getByText('Found 4 levels → PAM4')).toHaveCount(0);
  await expect(eye.getByTestId('eye-opening')).toHaveCount(3);
});
