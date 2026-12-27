import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { deviceData } from '../support/plugin-fixtures';
import { enableSimulatedVnaPlugin } from './device-helpers';
import { answerAppDialog } from './workspace-helpers';

async function connectSimulatedVna(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Connect' });
  await expect(menu).toBeVisible();
  await expect(menu).toContainText('Synthetic data, no hardware');
  await menu.getByRole('menuitem', { name: /Simulated VNA/ }).click();

  const deviceSection = page.getByRole('region', { name: 'Device' });
  await expect(deviceSection).toBeVisible();
  await expect(deviceSection).toContainText('Simulated VNA');
  await expect(page.getByRole('button', { name: 'Connect, Simulated VNA', exact: true })).toBeVisible();
  return deviceSection;
}

test.describe('Device panel and Connect menu (Simulated VNA)', () => {
  test.beforeEach(async ({ page }) => {
    page.on('dialog', (dialog) => {
      throw new Error(`Unexpected browser dialog: ${dialog.message()}`);
    });
    await enableSimulatedVnaPlugin(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app.html');
  });

  test('connects to Simulated VNA, takes a single read, toggles Continuous/Pause, captures and undoes, validates settings, and disconnects keeping the file', async ({ page }) => {
    // 1) Connect to Simulated VNA, click Read, and its data appears in the device card
    const deviceSection = await connectSimulatedVna(page);
    await expect(deviceSection.getByRole('button', { name: 'Capture', exact: true })).toBeDisabled();

    await deviceSection.getByRole('button', { name: 'Read', exact: true }).click();
    const files = page.locator('.lp-file');
    await expect(files).toHaveCount(1);
    await expect(deviceData(page, 'Simulated VNA.s2p')).toContainText('2 ports');
    await expect(deviceSection.locator('.lp-file')).toHaveCount(1);
    await expect(files.first().locator('.live-mark--paused')).toHaveText('Paused');
    await expect(deviceSection.getByRole('button', { name: 'Capture', exact: true })).toBeEnabled();

    // 2) Continuous shows Live, Pause shows Paused
    await deviceSection.getByRole('button', { name: 'Continuous', exact: true }).click();
    const pauseButton = deviceSection.getByRole('button', { name: 'Pause', exact: true });
    await expect(pauseButton).toBeVisible();
    await expect(pauseButton).toHaveAttribute('aria-pressed', 'true');
    await expect(files.first().locator('.live-mark--live')).toHaveText('Live');
    await expect(page.getByTestId('chart-pane-header-pane-1').locator('.live-mark')).toHaveText('Live');

    await pauseButton.click();
    await expect(deviceSection.getByRole('button', { name: 'Continuous', exact: true })).toBeVisible();
    await expect(files.first().locator('.live-mark--paused')).toHaveText('Paused');
    await expect(page.getByTestId('chart-pane-header-pane-1').locator('.live-mark')).toHaveText('Paused');

    // 3) Capture adds a file and one undo removes it
    await deviceSection.getByRole('button', { name: 'Capture', exact: true }).click();
    await expect(files).toHaveCount(2);
    await expect(files.nth(1)).toContainText('Simulated VNA captured');

    await page.keyboard.press('Control+KeyZ');
    await expect(files).toHaveCount(1);
    await expect(deviceData(page, 'Simulated VNA.s2p')).toBeVisible();

    // 4) Setting Stop below Start shows the reason while device stays connected; fixing it makes Read work again
    await deviceSection.getByRole('button', { name: 'Stop', exact: true }).click();
    const stopInput = deviceSection.getByRole('textbox', { name: 'Stop', exact: true });
    await stopInput.fill('500 MHz');
    await stopInput.press('Enter');

    await expect(deviceSection.getByRole('alert')).toContainText('Stop frequency must be greater than start frequency.');
    await expect(deviceSection.getByRole('button', { name: 'Read', exact: true })).toBeDisabled();
    await expect(deviceSection.getByRole('button', { name: 'Continuous', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Connect, Simulated VNA', exact: true })).toBeVisible();

    await deviceSection.getByRole('button', { name: 'Stop', exact: true }).click();
    const fixedStopInput = deviceSection.getByRole('textbox', { name: 'Stop', exact: true });
    await fixedStopInput.fill('1.2 GHz');
    await fixedStopInput.press('Enter');

    await expect(deviceSection.getByRole('alert')).toHaveCount(0);
    const readButton = deviceSection.getByRole('button', { name: 'Read', exact: true });
    await expect(readButton).toBeEnabled();
    await readButton.click();
    await expect(files).toHaveCount(1);
    await expect(deviceSection.getByRole('button', { name: 'Capture', exact: true })).toBeEnabled();

    // 6) Disconnect removes the Device section and keeps the file
    await deviceSection.getByRole('button', { name: 'Device actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();

    await expect(deviceSection).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
    await expect(files).toHaveCount(1);
    await expect(files.first()).toContainText('Simulated VNA.s2p');
    await expect(files.first().locator('.live-mark--live, .live-mark--paused')).toHaveCount(0);
  });

  test('removing the live data pauses measurement with a status message', async ({ page }) => {
    const deviceSection = await connectSimulatedVna(page);

    await deviceSection.getByRole('button', { name: 'Continuous', exact: true }).click();
    const liveFileCard = page.locator('.lp-file').first();
    await expect(liveFileCard).toBeVisible();
    await expect(liveFileCard.locator('.live-mark--live')).toHaveText('Live');

    await liveFileCard.getByRole('button', { name: 'Data actions' }).click();
    await page.getByRole('menuitem', { name: 'Remove data…' }).click();
    await answerAppDialog(page, 'Remove file');

    await expect(page.locator('.lp-file')).toHaveCount(0);
    await expect(deviceSection.getByRole('button', { name: 'Continuous', exact: true })).toBeVisible();
    await expect(deviceSection.getByRole('status')).toContainText(/removed/i);
  });

  test('shows Simulated VNA readouts, disables its action with a reason while settings are refused, and clears readouts on reconnect', async ({ page }) => {
    const deviceSection = await connectSimulatedVna(page);
    const temperature = deviceSection.locator('[data-readout="temperature"]');
    const sweeps = deviceSection.locator('[data-readout="sweeps"]');
    await expect(temperature).toHaveText('23 \u00b0C');
    await expect(sweeps).toHaveText('0');

    await deviceSection.getByRole('button', { name: 'Read', exact: true }).click();
    await expect(sweeps).toHaveText('1');
    await deviceSection.getByRole('button', { name: 'Read', exact: true }).click();
    await expect(sweeps).toHaveText('2');
    await expect(temperature).toHaveText('23.2 \u00b0C');

    // The action runs with valid settings and resets the simulated temperature.
    const restart = deviceSection.getByRole('button', { name: 'Restart drift', exact: true });
    await restart.click();
    await expect(temperature).toHaveText('23 \u00b0C');

    // Refused settings disable the action and explain why.
    await deviceSection.getByRole('button', { name: 'Stop', exact: true }).click();
    const stopInput = deviceSection.getByRole('textbox', { name: 'Stop', exact: true });
    await stopInput.fill('500 MHz');
    await stopInput.press('Enter');
    await expect(restart).toBeDisabled();
    await expect(restart.locator('..')).toHaveAccessibleDescription('Stop frequency must be greater than start frequency.');

    await deviceSection.getByRole('button', { name: 'Device actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
    const again = await connectSimulatedVna(page);
    await expect(again.locator('[data-readout="sweeps"]')).toHaveText('0');
  });

  test('below 1280 px the Connect button keeps its icon and its word', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    const connectButton = page.getByRole('button', { name: 'Connect', exact: true });
    await expect(connectButton).toBeVisible();
    await expect(connectButton).toHaveAccessibleName('Connect');
    await expect(connectButton.locator('svg')).toHaveCount(1);
    await expect(connectButton).toHaveText('Connect');
  });
});

test('turning Simulated VNA on in Settings → Plugins shows Connect across reload, reads a file, and turning it off disconnects keeping the file', async ({ page }) => {
  page.on('dialog', (dialog) => {
    throw new Error(`Unexpected browser dialog: ${dialog.message()}`);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');

  // Off by default: Connect is there and leads to a plugin
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'Connect' })).toContainText('No devices yet');
  await page.keyboard.press('Escape');

  // Open App settings -> Plugins -> On
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'App settings' });
  await expect(sheet).toBeVisible();
  const simGroup = sheet.getByRole('group', { name: 'Simulated VNA', exact: true });
  await simGroup.getByRole('button', { name: 'On', exact: true }).click();
  await sheet.getByRole('button', { name: 'Close settings', exact: true }).click();

  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();

  // Reload: choice persists in browser storage
  await page.reload();
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();

  // Connect and Read
  const deviceSection = await connectSimulatedVna(page);
  await deviceSection.getByRole('button', { name: 'Read', exact: true }).click();
  const files = page.locator('.lp-file');
  await expect(files).toHaveCount(1);
  await expect(deviceData(page, 'Simulated VNA.s2p')).toBeVisible();

  // Turn plugin off -> the Device section is gone, Connect stays, file stays
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const sheet2 = page.getByRole('dialog', { name: 'App settings' });
  await sheet2.getByRole('group', { name: 'Simulated VNA', exact: true }).getByRole('button', { name: 'Off', exact: true }).click();
  await sheet2.getByRole('button', { name: 'Close settings', exact: true }).click();

  await expect(deviceSection).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  await expect(files).toHaveCount(1);
  await expect(files.first()).toContainText('Simulated VNA.s2p');
  await expect(files.first().locator('.live-mark--live, .live-mark--paused')).toHaveCount(0);
});
