import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';
import { addAnalysis, analysisCard, openAnalysisPanel } from './analysis-helpers';
import { acceptImport } from './import-helpers';
import { setGrid } from './pane-grid-helpers';

const headers = (page: Page) => page.getByTestId(/^chart-pane-header-/);
const header = (page: Page, number: number) =>
  headers(page).filter({ has: page.locator('.ph-title').and(page.getByText(`Pane ${number}`, { exact: true })) });
const closeButton = (page: Page, number: number) =>
  header(page, number).getByRole('button', { name: `Close Pane ${number}`, exact: true });
const settingsButton = (page: Page, number: number) =>
  header(page, number).getByRole('button', { name: 'Pane settings', exact: true });
const traceCount = (page: Page, number: number) => header(page, number).locator('.ph-count');

async function openFirstTrace(page: Page) {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-15dBm.DAT'));
  await expect(traceCount(page, 1)).toHaveText('1 trace');
}

async function openTwoTraces(page: Page) {
  await openFirstTrace(page);
  await setGrid(page, 1, 2);
  await header(page, 2).locator('.ph-title').click();
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await expect(traceCount(page, 1)).toHaveText('1 trace');
  await expect(traceCount(page, 2)).toHaveText('1 trace');
  await expect(headers(page)).toHaveCount(2);
}

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

test('a single typed pane has no header close button', async ({ page }) => {
  await openFirstTrace(page);
  await expect(headers(page)).toHaveCount(1);
  await expect(settingsButton(page, 1)).toBeVisible();
  await expect(closeButton(page, 1)).toHaveCount(0);
});

test('header Close moves a trace and one undo restores both placements', async ({ page }) => {
  await openTwoTraces(page);
  const paneTwoBadge = page.getByTitle('Shown in Pane 2', { exact: true });
  const paneTwoTrace = page.getByTestId(/^trace-row-/).filter({ has: paneTwoBadge });
  const movedTraceId = await paneTwoTrace.getAttribute('data-testid');
  if (!movedTraceId) throw new Error('Missing trace in Pane 2');
  const movedTrace = page.getByTestId(movedTraceId);
  for (const number of [1, 2]) {
    const close = closeButton(page, number);
    await expect(close).toBeVisible();
    await expect(close).toHaveAttribute('title', `Close Pane ${number}`);
    await expect(header(page, number).locator('.ph-settings + .ph-close')).toHaveCount(1);
  }
  await closeButton(page, 2).click();
  await expect(headers(page)).toHaveCount(1);
  await expect(traceCount(page, 1)).toHaveText('2 traces');
  await expect(movedTrace.getByTitle('Shown in Pane 1', { exact: true })).toBeVisible();
  await expect(page.locator('.ui-toast').getByText('1 trace moved to Pane 1', { exact: true })).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(headers(page)).toHaveCount(2);
  await expect(traceCount(page, 1)).toHaveText('1 trace');
  await expect(traceCount(page, 2)).toHaveText('1 trace');
  await expect(movedTrace.getByTitle('Shown in Pane 2', { exact: true })).toBeVisible();
});

test('closing an inactive pane preserves the active pane through one undo', async ({ page }) => {
  await openTwoTraces(page);
  await header(page, 1).locator('.ph-title').click();
  await expect(header(page, 1)).toHaveClass(/is-target/);
  await expect(header(page, 2)).not.toHaveClass(/is-target/);
  await closeButton(page, 2).click();
  await expect(headers(page)).toHaveCount(1);
  await expect(settingsButton(page, 1)).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(headers(page)).toHaveCount(2);
  await expect(header(page, 1)).toHaveClass(/is-target/);
  await expect(header(page, 2)).not.toHaveClass(/is-target/);
  await expect(traceCount(page, 2)).toHaveText('1 trace');
});

test('Tab from Pane settings reaches Close and Enter returns focus to the surviving settings button', async ({ page }) => {
  await openTwoTraces(page);
  await settingsButton(page, 2).focus();
  await page.keyboard.press('Tab');
  await expect(closeButton(page, 2)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(headers(page)).toHaveCount(1);
  await expect(settingsButton(page, 1)).toBeFocused();
});

test('closing an Eye pane keeps its Eye diagram card', async ({ page }) => {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz-noisy.csv'));
  await acceptImport(page);
  const card = await addAnalysis(page, 'Eye diagram');
  const eye = page.getByTestId('eye-pane');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  await closeButton(page, 2).click();
  await expect(eye).toHaveCount(0);
  await expect(headers(page)).toHaveCount(1);
  await expect(card).toBeVisible();
});

test('closing a Results pane keeps its Measure card', async ({ page }) => {
  await page.goto('/app.html?demo=spectrum');
  await expect(headers(page)).toHaveCount(3);
  await openAnalysisPanel(page);
  const card = analysisCard(page, /^Peak Table/);
  const peakResults = page.getByTestId(/^results-source-chip-/).filter({ hasText: 'Peak Table' });
  await expect(peakResults).toBeVisible();
  await closeButton(page, 2).click();
  await expect(headers(page)).toHaveCount(2);
  await expect(peakResults).toHaveCount(0);
  await expect(card).toBeVisible();
});
