import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { choosePlugin, pluginSettings, settingsButton, settingsSheet, test } from '../support/plugin-fixtures';
import { addAnalysis, analysisCard, openAnalysisPanel } from './analysis-helpers';
import { answerAppDialog } from './workspace-helpers';

const pluginName = 'Analysis fixture';
const title = 'Bench limit';
const source = `
  definePlugin({
    id: 'analysis-fixture', name: 'Analysis fixture', version: '1.0.0', apiVersion: 1,
    author: 'Browser tests', description: 'A network analysis with several result kinds.',
    contributes: { analyses: [{
      id: 'bench-limit', title: 'Bench limit', description: 'Checks a network sweep.', accepts: ['network'],
      params: { mode: { kind: 'choice', title: 'Limit', options: ['Normal', 'Tight', 'Endless'], defaultValue: 'Normal' } },
      compute(input, params) {
        if (params.mode === 'Endless') return new Promise(() => {});
        if (input.parameter !== 'S11' || !input.network || !input.network.s.S11) throw new Error('Missing network input');
        const tight = params.mode === 'Tight';
        return {
          values: [{ label: 'Selected limit', value: tight ? 'Tight limit' : 'Normal limit' }],
          checks: [{ label: 'Within range', status: tight ? 'fail' : 'pass' }],
          table: { columns: ['Parameter'], rows: [[input.parameter]] },
          marks: [{ x: 150000000, label: 'Midpoint' }],
          bands: [{ from: 125000000, to: 175000000, label: 'Bench band' }],
          traces: [{ id: 'limit', name: 'Stored limit curve', domain: 'frequency', yUnit: 'dBm',
            x: [100000000, 200000000], y: [-40, -40] }],
          note: 'Bench result',
        };
      },
    }] },
  });
`;

async function installAndOpenSweep(page: Page) {
  await page.goto('/app.html');
  await choosePlugin(page, source, 'analysis-fixture.plugin.js');
  await answerAppDialog(page, 'Install');
  await expect(pluginSettings(page).getByRole('button', { name: `Remove ${pluginName}` })).toBeEnabled();
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  await page.getByTestId('app-open-input').setInputFiles({
    name: 'bench.s1p', mimeType: 'text/plain',
    buffer: Buffer.from('# MHz S RI R 50\n100 0.2 0\n125 0.3 0\n150 0.4 0\n175 0.3 0\n200 0.2 0\n'),
  });
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  const header = page.getByTestId('chart-pane-header-pane-1');
  const smith = header.getByRole('button', { name: 'Chart type: Smith. Change chart type' });
  if (await smith.isVisible()) {
    await smith.click();
    await page.locator('.ui-popover[aria-label="Chart type"]').getByRole('radio', { name: 'Chart', exact: true }).click();
  }
  await expect(header.getByRole('button', { name: 'Chart type: Chart. Change chart type' })).toBeVisible();
}

test('renders plugin results and overlays, captures curves and reopens with or without the plugin', async ({ page }) => {
  await installAndOpenSweep(page);
  const card = await addAnalysis(page, title);
  await expect(card.getByText('Normal limit')).toBeVisible();
  await expect(card.getByText('✓ Pass')).toBeVisible();
  await card.getByLabel('Limit', { exact: true }).selectOption('Tight');
  await expect(card.getByText('Tight limit')).toBeVisible();
  await expect(card.getByText('× Fail')).toBeVisible();
  await expect(card.getByRole('cell', { name: 'S11' })).toBeVisible();
  await expect(page.getByTestId('analysis-shape-dot')).toBeVisible();
  await expect(page.getByTestId('analysis-shape-band')).toBeVisible();
  await card.getByRole('button', { name: 'Add traces' }).click();
  await expect(page.getByTestId(/^trace-row-.*:plugin:limit$/)).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  const path = await download.path();
  if (!path) throw new Error('The saved workspace is missing.');
  const reopen = async () => {
    await page.goto('/app.html');
    await page.getByTestId('app-open-input').setInputFiles(path);
    await expect(page.getByTestId(/^trace-row-.*:plugin:limit$/)).toBeVisible();
    await openAnalysisPanel(page);
    return analysisCard(page, title);
  };

  const enabledCard = await reopen();
  await expect(enabledCard.getByLabel('Limit', { exact: true })).toHaveValue('Tight');
  await expect(enabledCard.getByText('Tight limit')).toBeVisible();
  await settingsButton(page).click();
  await pluginSettings(page).getByRole('button', { name: `Remove ${pluginName}` }).click();
  await answerAppDialog(page, 'Remove');
  await expect(pluginSettings(page).getByRole('button', { name: `Remove ${pluginName}` })).toHaveCount(0);
  const disabledCard = await reopen();
  await expect(disabledCard.getByText(`Needs ${pluginName}`)).toBeVisible();
  await expect(disabledCard.getByText('Tight limit')).toBeVisible();
  await expect(disabledCard.getByRole('textbox', { name: 'mode' })).toBeDisabled();
});

test('times out an endless computation, keeps its last result, and recovers on a change', async ({ page }) => {
  // It waits out the 10 s compute limit, so a busy computer needs more than the usual 30 s.
  test.setTimeout(60_000);
  await installAndOpenSweep(page);
  const card = await addAnalysis(page, title);
  await expect(card.getByText('Normal limit')).toBeVisible();
  const params = card.getByLabel('Limit', { exact: true });
  await params.selectOption('Endless');
  await expect(card.getByText('Computing…')).toBeVisible();
  await expect(card.getByText('Normal limit')).toBeVisible();
  await expect(card.getByRole('alert')).toHaveText(/Plugin compute timed out after 10000 ms/, { timeout: 15_000 });
  await expect(page.locator('iframe[sandbox]')).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Retry' })).toBeVisible();
  await params.selectOption('Tight');
  await expect(card.getByText('Tight limit')).toBeVisible();
});
