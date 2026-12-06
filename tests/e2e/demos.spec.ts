import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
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

test('?demo=eye opens three panes and renders the eye diagram', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html?demo=eye');
  await expect(page).toHaveURL(/\/app\.html$/);
  const eye = page.getByTestId('eye-pane');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  const panes = page.locator('[data-testid^="chart-pane-pane-"]');
  await expect(panes).toHaveCount(3);
  for (const pane of await panes.all()) {
    await expect(pane).toBeVisible();
  }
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
