import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';
import { addAnalysis, analysisCard, eyeGroup, eyeSection, eyeTab, openAnalysisPanel } from './analysis-helpers';
import { acceptImport } from './import-helpers';
import { addPane } from './pane-grid-helpers';

test.describe.configure({ timeout: 19_000 });

async function openEyeCard(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz-noisy.csv'));
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  await expect(page.getByTestId('eye-pane')).toHaveAttribute('data-eye-ready', 'true');
  return card;
}

test('the Bathtub search shortcut creates the Eye card and both panes in one Undo step', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz-noisy.csv'));
  await acceptImport(page);
  await openAnalysisPanel(page);
  await page.locator('.an-panel__head').getByRole('button', { name: '+ Add analysis' }).click();
  const menu = page.getByRole('dialog', { name: 'Add analysis', exact: true });
  const search = menu.getByRole('textbox', { name: 'Search analyses' });
  await search.fill('bathtub');
  await search.press('ArrowDown');
  await expect(menu.getByRole('option', { name: /^Eye diagram › Bathtub/ })).toHaveAttribute('aria-selected', 'true');
  await search.press('Enter');

  const card = analysisCard(page, /^Eye diagram$/);
  const eye = page.getByTestId('eye-pane');
  const trace = page.locator('.lp-trace--inset[title="Bathtub · CH1"]');
  const outputPane = page.getByTestId('chart-pane-pane-3');
  await eyeTab(card, 'Traces');
  await expect(card.getByTestId('eye-output-bathtub')).toBeVisible();
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await expect(trace).toBeVisible();
  await expect(outputPane.getByTestId('bathtub-reference')).toBeVisible();

  await page.locator('.ui-toast').filter({ hasText: 'Bathtub · CH1 added to new Pane 3' }).getByTestId('toast-undo').click();
  await expect(card).toHaveCount(0);
  await expect(eye).toHaveCount(0);
  await expect(trace).toHaveCount(0);
  await expect(outputPane).toHaveCount(0);
  await expect(page.getByTestId('chart-plot-pane-1')).toBeVisible();
});

test('Bathtub opens in log Y and moves its target reference when BER changes', async ({ page }) => {
  const card = await openEyeCard(page);
  await eyeTab(card, 'Traces');
  await card.getByRole('button', { name: 'Bathtub', exact: true }).click();
  const pane = page.getByTestId('chart-pane-pane-3');
  await expect(pane.getByText('Unit interval (UI)', { exact: true })).toBeVisible();
  await expect(pane.getByText('BER', { exact: true })).toBeVisible();
  const plot = pane.getByTestId('lines-layer');
  await expect(plot).toHaveAttribute('data-y-domain', /^1e-18,/);
  await expect(pane.getByText('1e-18', { exact: true })).toBeVisible();
  await expect(pane.getByText('1e-1', { exact: true })).toBeVisible();
  const [, top = NaN, , height = NaN] = (await plot.getAttribute('data-plot') ?? '').split(',').map(Number);
  const bottom = await pane.locator('path.recharts-line-curve').evaluate(path => {
    if (!(path instanceof SVGGraphicsElement)) throw new Error('Missing Bathtub curve');
    const { y, height } = path.getBBox();
    return y + height;
  });
  expect(bottom).toBeCloseTo(top + height, 2);
  await pane.getByRole('button', { name: 'Pane settings', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Y scale', exact: true }).getByRole('button', { name: 'Log' }))
    .toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  const reference = pane.getByTestId('bathtub-reference');
  await expect(reference).toHaveText(/W @ 1e-12 \d+\.\d{2} UI/);
  await expect(reference.locator('.ln-line')).toHaveCSS('stroke-dasharray', '6px, 4px');
  await expect(reference.locator('.ln-dot')).toHaveCount(2);
  await eyeGroup(card, 'Statistics');
  await card.getByRole('button', { name: 'Target BER', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '1e-9', exact: true }).click();
  await expect(reference).toHaveText(/W @ 1e-9 \d+\.\d{2} UI/);
  await expect(reference.locator('.ln-dot')).toHaveCount(2);
});

test('Bathtub uses the selected empty chart and turns on log Y', async ({ page }) => {
  const card = await openEyeCard(page);
  await addPane(page);
  const pane = page.getByTestId('chart-pane-pane-3');
  const header = pane.getByTestId('chart-pane-header-pane-3');
  await header.locator('.ph-title').click();
  await expect(header).toHaveClass(/is-target/);
  await eyeTab(card, 'Traces');
  await card.getByRole('button', { name: 'Bathtub', exact: true }).click();
  await expect(page.locator('[data-testid^="chart-pane-header-"]')).toHaveCount(3);
  await expect(pane.getByTestId('bathtub-reference')).toBeVisible();
  await pane.getByRole('button', { name: 'Pane settings', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Y scale', exact: true }).getByRole('button', { name: 'Log' }))
    .toHaveAttribute('aria-pressed', 'true');
});

test('Eye pane settings toggle the BER contour', async ({ page }) => {
  await openEyeCard(page);
  const pane = page.getByTestId('chart-pane-pane-2');
  const contour = pane.getByTestId('eye-ber-contour');
  await expect(contour).toHaveCount(0);
  await pane.getByRole('button', { name: 'Pane settings', exact: true }).click();
  const toggle = page.getByRole('button', { name: 'BER contour', exact: true });
  await toggle.click();
  await expect(contour).toHaveText('1e-12');
  await expect(contour.locator('text')).toBeVisible();
  await expect(contour.locator('polygon').last()).toHaveCSS('stroke-dasharray', 'none');
  await toggle.click();
  await expect(contour).toHaveCount(0);
});

for (const [key, name, axis] of [
  ['level-histogram', 'Level histogram', 'Voltage (V)'],
  ['jitter-histogram', 'Jitter histogram', 'Time (ps)'],
  ['pulse-response', 'Pulse response', 'Unit interval (UI)'],
] as const) {
  test(`${name} creates one child trace and pane, selects it again, and undoes creation`, async ({ page }) => {
    const card = await openEyeCard(page);
    await page.getByTestId('chart-pane-header-pane-2').locator('.ph-title').click();
    await eyeTab(card, 'Traces');
    const create = card.getByRole('button', { name, exact: true });
    await expect(create).toHaveAttribute('aria-pressed', 'false');
    if (key === 'jitter-histogram') {
      await card.getByRole('button', { name: 'Eye diagram actions', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Create trace' }).click();
      await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
    } else {
      await create.click();
    }

    const output = card.getByTestId(`eye-output-${key}`);
    await expect(output).toContainText(`${name} · CH1`);
    await expect(output.getByText('P3', { exact: true })).toBeVisible();
    const child = page.locator(`.lp-trace--inset[title="${name} · CH1"]`);
    await expect(child.locator('.lp-trace__fx')).toHaveText('ƒ');
    await expect(child).not.toContainText('└');
    await expect(child).toHaveAttribute('title', `${name} · CH1`);
    await expect(child.getByRole('button', { name: `${name} · CH1 actions`, exact: true })).toHaveCount(0);
    const pane = page.getByTestId('chart-pane-pane-3');
    await expect(pane.getByText(axis, { exact: true })).toBeVisible();
    await expect(pane.locator('.recharts-line-curve')).toBeVisible();
    await expect(create).toHaveAttribute('aria-pressed', 'true');

    const toast = page.locator('.ui-toast').filter({ hasText: `${name} · CH1 added to new Pane 3` });
    await expect(toast).toHaveCount(1);
    await create.click();
    await expect(child).toHaveClass(/is-selected/);
    await expect(pane.getByTestId('chart-pane-header-pane-3')).toHaveClass(/is-target/);
    await expect(child).toHaveCount(1);
    await expect(toast).toHaveCount(1);

    await toast.getByTestId('toast-undo').click();
    await expect(output).toHaveCount(0);
    await expect(child).toHaveCount(0);
    await expect(pane).toHaveCount(0);
    await expect(create).toHaveAttribute('aria-pressed', 'false');
  });
}

test('Pulse response follows the Eye card and can display ps or freeze a copy', async ({ page }) => {
  const card = await openEyeCard(page);
  await eyeTab(card, 'Traces');
  const create = card.getByRole('button', { name: 'Pulse response', exact: true });
  await create.click();
  const pane = page.getByTestId('chart-pane-pane-3');
  const curve = pane.locator('.recharts-line-curve');
  await expect(curve).toBeVisible();
  const originalPath = await curve.getAttribute('d');
  await eyeSection(card, 'Clock');
  await card.getByRole('button', { name: 'Constant', exact: true }).click();
  await expect(curve).not.toHaveAttribute('d', originalPath ?? '');
  await eyeTab(card, 'Traces');
  await expect(create).toHaveAttribute('aria-pressed', 'true');
  await expect(pane.getByTestId('pulse-cursor')).toHaveCount(4);
  await expect(pane.getByTestId('pulse-cursor').filter({ hasText: 'h+1' })).toContainText('%');

  await pane.getByRole('button', { name: 'Pane settings', exact: true }).click();
  await page.getByRole('group', { name: 'X axis', exact: true }).getByRole('button', { name: 'ps', exact: true }).click();
  await expect(pane.getByText('Time (ps)', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  const output = card.getByTestId('eye-output-pulse-response');
  await output.getByRole('button', { name: 'Pulse response · CH1 actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Freeze as a copy', exact: true }).click();
  await expect(page.locator('.lp-trace[title="Pulse response · CH1 (copy) · Frozen copy"]')).toBeVisible();
  await expect(create).toHaveAttribute('aria-pressed', 'true');
});

test('TIE opens an X-linked time pane and follows the source zoom', async ({ page }) => {
  const card = await openEyeCard(page);
  await page.getByTestId('chart-pane-header-pane-2').locator('.ph-title').click();
  await eyeTab(card, 'Traces');
  const create = card.getByRole('button', { name: 'TIE', exact: true });
  await create.click();
  await expect(create).toHaveAttribute('aria-pressed', 'true');
  await expect(card.getByTestId('eye-output-tie').getByText('P3', { exact: true })).toBeVisible();
  const child = page.locator('.lp-trace--inset[title="TIE · CH1"]');
  await expect(child.locator('.lp-trace__fx')).toHaveText('ƒ');
  await expect(child).not.toContainText('└');
  await expect(page.getByTestId('x-link-chip-pane-1')).toHaveAccessibleName(/Group A · X linked in s · With Pane 3/);
  await expect(page.getByTestId('x-link-chip-pane-3')).toHaveAccessibleName(/Group A · X linked in s · With Pane 1/);

  const sourcePlot = page.getByTestId('chart-plot-pane-1');
  const tiePane = page.getByTestId('chart-pane-pane-3');
  const sourceLayer = sourcePlot.getByTestId('lines-layer');
  const tieLayer = tiePane.getByTestId('lines-layer');
  await expect(tiePane.getByText('TIE (ps)', { exact: true })).toBeVisible();
  await expect(tiePane.locator('.recharts-line-curve')).toBeVisible();
  const before = await sourceLayer.getAttribute('data-x-domain');
  if (!before) throw new Error('Missing source X domain');
  await expect(tieLayer).toHaveAttribute('data-x-domain', before);
  const box = await sourcePlot.boundingBox();
  if (!box) throw new Error('Missing source plot');
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await expect(sourceLayer).not.toHaveAttribute('data-x-domain', before);
  const zoomed = await sourceLayer.getAttribute('data-x-domain');
  if (!zoomed) throw new Error('Missing zoomed source X domain');
  await expect(tieLayer).toHaveAttribute('data-x-domain', zoomed);
});

test('Jitter spectrum opens a frequency pane with RMS jitter in ps', async ({ page }) => {
  const card = await openEyeCard(page);
  await eyeTab(card, 'Traces');
  const create = card.getByRole('button', { name: 'Jitter spectrum', exact: true });
  await create.click();
  await expect(create).toHaveAttribute('aria-pressed', 'true');
  await expect(card.getByTestId('eye-output-jitter-spectrum').getByText('P3', { exact: true })).toBeVisible();
  const child = page.locator('.lp-trace--inset[title="Jitter spectrum · CH1"]');
  await expect(child.locator('.lp-trace__fx')).toHaveText('ƒ');
  await expect(child).not.toContainText('└');
  const pane = page.getByTestId('chart-pane-pane-3');
  await expect(pane.getByTestId('x-link-chip-pane-3')).toContainText('Hz');
  await expect(pane.getByText('RMS jitter (ps)', { exact: true })).toBeVisible();
  await expect(pane.locator('.recharts-line-curve')).toBeVisible();
});
