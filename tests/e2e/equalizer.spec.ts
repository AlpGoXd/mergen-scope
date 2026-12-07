import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { addAnalysis, analysisCard, eyeGroup, eyeTab } from './analysis-helpers';
import { acceptImport } from './import-helpers';

const lossyCapture = resolve('tests/fixtures/eye-prbs7-lossy.csv');

function parseVoltsFromSummary(text: string): number {
  const match = /H\s+([0-9.]+)\s*(mV|V)\b/.exec(text);
  if (!match?.[1] || !match[2]) return NaN;
  const val = Number(match[1]);
  return match[2] === 'mV' ? val * 1e-3 : val;
}

test('equalizes a lossy PRBS7 capture with 6 dB CTLE peaking and opens the eye on Compare eyes', async ({ page }) => {
  test.setTimeout(20_000);
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(lossyCapture);
  await acceptImport(page);

  const eqCard = await addAnalysis(page, 'Equalizer');
  const ctleHead = eqCard.getByTestId('equalizer-ctle-section').getByRole('button', { name: /^CTLE/ });
  await expect(ctleHead).toHaveAttribute('aria-expanded', 'false');
  await expect(ctleHead).toContainText(/Peaking 6\.0 dB/);
  await expect(eqCard.getByTestId('equalizer-nyquist-readout')).toBeVisible();

  await eqCard.getByRole('button', { name: 'Compare eyes', exact: true }).click();

  const eyePanes = page.getByTestId('eye-pane');
  await expect(eyePanes).toHaveCount(2);
  await expect(eyePanes.nth(0)).toHaveAttribute('data-eye-ready', 'true');
  await expect(eyePanes.nth(1)).toHaveAttribute('data-eye-ready', 'true');

  const eyeCards = analysisCard(page, /^Eye diagram/);
  await expect(eyeCards).toHaveCount(2);

  await eyeTab(eyeCards.nth(0), 'Results');
  await eyeTab(eyeCards.nth(1), 'Results');
  const sourceAmp = await eyeCards.nth(0).getByRole('button', { name: /^Amplitude / }).textContent();
  const eqAmp = await eyeCards.nth(1).getByRole('button', { name: /^Amplitude / }).textContent();

  const sourceHeightV = parseVoltsFromSummary(sourceAmp ?? '');
  const eqHeightV = parseVoltsFromSummary(eqAmp ?? '');

  expect(Number.isFinite(sourceHeightV)).toBe(true);
  expect(Number.isFinite(eqHeightV)).toBe(true);
  expect(sourceHeightV).toBeGreaterThan(0.15);
  expect(eqHeightV).toBeGreaterThan(sourceHeightV);
});

test('the Eye card ISI group opens an Equalizer on its source and then shows it', async ({ page }) => {
  test.setTimeout(20_000);
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(lossyCapture);
  await acceptImport(page);

  const eyeCard = await addAnalysis(page, 'Eye diagram');
  await eyeGroup(eyeCard, 'ISI and equalization');
  await expect(eyeCard.getByText('Try a CTLE / FFE on this signal.')).toBeVisible();
  const equalizers = analysisCard(page, /^Equalizer/);
  await expect(equalizers).toHaveCount(0);
  await eyeCard.getByRole('button', { name: 'Equalize…', exact: true }).click();
  await expect(equalizers).toHaveCount(1);
  await expect(equalizers.first()).toBeVisible();
  await expect(eyeCard.getByRole('button', { name: 'Equalize…', exact: true })).toHaveCount(0);
  await eyeCard.getByRole('button', { name: 'Show Equalizer', exact: true }).click();
  await expect(equalizers).toHaveCount(1);
  await expect(equalizers.first()).toBeFocused();
});

test('supports DFE USB 3.2 Gen 2 / Auto mode and Auto-optimise on the Equalizer card', async ({ page }) => {
  test.setTimeout(25_000);
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(lossyCapture);
  await acceptImport(page);

  const eqCard = await addAnalysis(page, 'Equalizer');

  // Enable and expand DFE, verify USB 3.2 Gen 2 source citation and Auto tap fitting.
  const dfeSection = eqCard.getByTestId('equalizer-dfe-section');
  await dfeSection.getByRole('button', { name: 'Enable DFE' }).click();
  await dfeSection.getByRole('button', { name: /^DFE/ }).click();
  await dfeSection.getByRole('button', { name: 'DFE mode' }).click();
  await page.getByRole('menuitemcheckbox', { name: /USB 3\.2 Gen 2/i }).click();
  await expect(dfeSection.getByTestId('equalizer-dfe-source')).toContainText('Equation 15');

  await dfeSection.getByRole('button', { name: 'DFE mode' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Auto (pulse)' }).click();
  await expect(dfeSection.getByTestId('equalizer-dfe-auto-taps')).toContainText(/Fitted:\s*d1/);

  // Turn DFE back off and run Auto-optimise (CTLE peaking scope) to verify sweep completes.
  await dfeSection.getByRole('button', { name: 'Enable DFE' }).click();
  const optSection = eqCard.getByTestId('equalizer-optimize-section');
  await optSection.getByRole('button', { name: 'Auto-optimise scope' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'CTLE peaking' }).click();
  await optSection.getByRole('button', { name: 'Auto-optimise', exact: true }).click();
  await expect(optSection.getByTestId('equalizer-optimize-status')).toContainText('→', { timeout: 15_000 });
});
