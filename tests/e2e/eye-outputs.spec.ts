import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';
import { addAnalysis } from './analysis-helpers';
import { acceptImport } from './import-helpers';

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

for (const [key, name, axis] of [
  ['level-histogram', 'Level histogram', 'Voltage (V)'],
  ['jitter-histogram', 'Jitter histogram', 'Time (ps)'],
  ['pulse-response', 'Pulse response', 'Unit interval (UI)'],
] as const) {
  test(`${name} creates one child trace and pane, selects it again, and undoes creation`, async ({ page }) => {
    const card = await openEyeCard(page);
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
  const create = card.getByRole('button', { name: 'Pulse response', exact: true });
  await create.click();
  const pane = page.getByTestId('chart-pane-pane-3');
  const curve = pane.locator('.recharts-line-curve');
  await expect(curve).toBeVisible();
  const originalPath = await curve.getAttribute('d');
  await card.getByRole('button', { name: 'Constant', exact: true }).click();
  await expect(curve).not.toHaveAttribute('d', originalPath ?? '');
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
