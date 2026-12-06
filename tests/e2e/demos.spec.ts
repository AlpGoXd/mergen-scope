import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { eyeTab } from './analysis-helpers';
import { plotView } from './chart-helpers';
import { answerAppDialog } from './workspace-helpers';

const EXPECTED_PANES: readonly { id: string; panes: number }[] = [
  { id: 'vna', panes: 3 },
  { id: 's-matrix', panes: 16 },
  { id: 'spectrum', panes: 3 },
  { id: 'scope', panes: 3 },
  { id: 'antenna', panes: 3 },
  { id: 'eye', panes: 3 },
];

test('drop-area button opens the chooser and Escape closes it', async ({ page }) => {
  await page.goto('/app.html');
  await expect(page.getByTestId('demo-chooser')).toHaveCount(0);

  await page.getByRole('button', { name: 'Try a demo' }).click();
  await expect(page.getByTestId('demo-chooser')).toBeVisible();
  for (const { id } of EXPECTED_PANES) {
    await expect(page.getByTestId(`demo-card-${id}`)).toBeVisible();
  }

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('demo-chooser')).toHaveCount(0);
});

for (const { id, panes } of EXPECTED_PANES) {
  test(`chooser card '${id}' opens its workspace with ${panes} panes and no console errors`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', err => errors.push(err.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app.html');
    await page.getByRole('button', { name: 'Try a demo' }).click();
    await expect(page.getByTestId('demo-chooser')).toBeVisible();

    await page.getByTestId(`demo-card-${id}`).click();
    await expect(page.getByTestId('demo-chooser')).toHaveCount(0);
    await expect(page.locator('[data-testid^="chart-pane-pane-"]')).toHaveCount(panes);
    await expect(page.getByTestId('import-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('?demo=1 opens the chooser and removes the query parameter', async ({ page }) => {
  await page.goto('/app.html?demo=1');
  await expect(page.getByTestId('demo-chooser')).toBeVisible();
  await expect(page).toHaveURL(/\/app\.html$/);
});

test('?demo=scope opens the scope demo directly', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html?demo=scope');
  await expect(page).toHaveURL(/\/app\.html$/);
  await expect(page.getByTestId('demo-chooser')).toHaveCount(0);
  await expect(page.locator('[data-testid^="chart-pane-pane-"]')).toHaveCount(3);
  await expect(page.locator('[data-testid^="chart-pane-pane-"]').nth(0).locator('.recharts-line').first()).toBeVisible();
  await expect(page.locator('[data-testid^="chart-pane-pane-"]').nth(1).locator('.recharts-line').first()).toBeVisible();
  await expect(page.locator('[data-testid^="chart-pane-pane-"]').nth(2)).toContainText('Harmonics');
});

test('?demo=eye opens the Inferno PCIe eye below the zoomed capture and level histogram', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html?demo=eye');
  await expect(page).toHaveURL(/\/app\.html$/);
  const panes = page.locator('[data-testid^="chart-pane-pane-"]');
  await expect(panes).toHaveCount(3);
  const [timePane, histogramPane, eyePane] = [panes.nth(0), panes.nth(1), panes.nth(2)];
  await expect(timePane.locator('.recharts-line').first()).toBeVisible();
  await expect.poll(async () => (await plotView(page)).x).toEqual([0, 4e-9]);
  await expect(histogramPane.locator('.recharts-line').first()).toBeVisible();
  await expect(histogramPane.getByText('Voltage (V)', { exact: true })).toBeVisible();
  await expect(eyePane).toHaveAttribute('data-pane-target', '');
  const eye = eyePane.getByTestId('eye-pane');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await expect(eye).toHaveAttribute('data-eye-shading', 'inferno');
  await expect(eye.getByTestId('eye-mask').locator('polygon').first()).toBeVisible();
  const card = page.getByRole('article', { name: 'Eye diagram' });
  await eyeTab(card, 'Traces');
  await expect(card.getByTestId('eye-output-level-histogram')).toBeVisible();
  await expect(card.getByTestId('eye-output-bathtub')).toHaveCount(0);
  await eyeTab(card, 'Results');
  const mask = card.getByRole('button', { name: /^Mask PCIe 1\.x.*0 hits/ });
  await expect(mask).toBeVisible();
  if ((await mask.getAttribute('aria-expanded')) === 'false') await mask.click();
  const testPoint = card.getByRole('group', { name: 'Test point' });
  await expect(testPoint.getByRole('button', { name: 'TX', pressed: true })).toBeVisible();

  const [timeBox, histogramBox, eyeBox] = await Promise.all([
    timePane.boundingBox(), histogramPane.boundingBox(), eyePane.boundingBox(),
  ]);
  if (!timeBox || !histogramBox || !eyeBox) throw new Error('Missing demo pane bounds');
  expect(timeBox.y).toBeCloseTo(histogramBox.y, 0);
  expect(timeBox.x).toBeLessThan(histogramBox.x);
  expect(eyeBox.y).toBeGreaterThan(timeBox.y);
  expect(eyeBox.height).toBeGreaterThan(timeBox.height);
  expect(eyeBox.x).toBeCloseTo(timeBox.x, 0);
  expect(eyeBox.x + eyeBox.width).toBeCloseTo(histogramBox.x + histogramBox.width, 0);
});

test('opening a demo over a loaded file asks replace-or-cancel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();

  await page.getByRole('button', { name: 'Files actions' }).click();
  await page.getByRole('menuitem', { name: 'Try a demo…' }).click();
  await expect(page.getByTestId('demo-chooser')).toBeVisible();

  await page.getByTestId('demo-card-spectrum').click();
  const dialogText = await answerAppDialog(page, 'Cancel');
  expect(dialogText).toContain('spectrum-demo.json');
  await expect(page.locator('[data-testid^="chart-pane-pane-"]')).toHaveCount(1);

  await page.getByTestId('demo-card-spectrum').click();
  await answerAppDialog(page, 'Replace');
  await expect(page.getByTestId('demo-chooser')).toHaveCount(0);
  await expect(page.locator('[data-testid^="chart-pane-pane-"]')).toHaveCount(3);
});
