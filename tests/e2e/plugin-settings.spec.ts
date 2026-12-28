import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  choosePlugin,
  connectDevice,
  fixturePluginSource,
  pluginAction,
  pluginActions,
  pluginSettings,
  settingsButton,
  settingsSheet,
  test,
} from '../support/plugin-fixtures';
import { answerAppDialog } from './workspace-helpers';

const exportDialog = (page: Page) => page.getByRole('dialog', { name: /^Export/ });
const pluginsWindow = (page: Page) => page.getByRole('dialog', { name: 'Plugins', exact: true });
const pluginSettingsWindow = (page: Page, name: string) =>
  page.getByRole('dialog', { name: `${name} settings`, exact: true });

async function openSampleS21(page: Page) {
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await page.getByTestId('touchstone-cell-S21').click();
  await expect(page.getByTestId('chart-plot-pane-1').locator('.recharts-line').first()).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/app.html');
});

test('plugin settings survive reload, reach the plugin, remembered export options survive reload, and removal forgets both', async ({ page }) => {
  const source = await readFile(resolve('tests/fixtures/plugins/settings-demo.plugin.js'), 'utf8');

  // Install the fixture plugin.
  await choosePlugin(page, source, 'settings-demo.plugin.js');
  await answerAppDialog(page, 'Install');
  await expect(pluginActions(pluginSettings(page), 'Settings Demo')).toBeEnabled();
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  // Open Plugins window from the top bar and open Settings… from the ⋯ menu (must be first).
  await page.getByRole('button', { name: 'Plugins', exact: true }).click();
  const win = pluginsWindow(page);
  await expect(win).toBeVisible();
  await pluginActions(win, 'Settings Demo').click();
  await expect(page.getByRole('menuitem').first()).toHaveText('Settings…');
  await page.getByRole('menuitem', { name: 'Settings…', exact: true }).click();

  const dialog = pluginSettingsWindow(page, 'Settings Demo');
  await expect(dialog).toBeVisible();

  // Invalid value disables Save with a visible reason; Reset to defaults restores validity.
  await dialog.getByRole('button', { name: 'Limit', exact: true }).click();
  const badLimit = dialog.getByRole('textbox', { name: 'Limit', exact: true });
  await badLimit.fill('999');
  await badLimit.press('Enter');
  await expect(dialog.getByTestId('plugin-settings-save')).toBeDisabled();
  await expect(dialog.getByTestId('plugin-settings-blocker')).toContainText('Limit must be at most 100.');

  await dialog.getByRole('button', { name: 'Reset to defaults', exact: true }).click();
  await expect(dialog.getByTestId('plugin-settings-save')).toBeEnabled();

  // Escape closes only the settings window, keeps Plugins open, and returns focus.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(win).toBeVisible();
  await expect(pluginActions(win, 'Settings Demo')).toBeFocused();

  // Right-click opens the same menu; edit and save settings.
  await win.locator('.pl-row', { hasText: 'Settings Demo' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Settings…', exact: true }).click();
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Operator').fill('Bench 42');
  await dialog.getByRole('button', { name: 'Limit', exact: true }).click();
  const limitInput = dialog.getByRole('textbox', { name: 'Limit', exact: true });
  await limitInput.fill('25');
  await limitInput.press('Enter');
  await dialog.getByLabel('Linked note').fill('from-setting');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await win.getByRole('button', { name: 'Done', exact: true }).click();

  // Reload the page and verify settings survived and reach the plugin.
  await page.reload();
  await page.getByRole('button', { name: 'Plugins', exact: true }).click();
  await expect(pluginActions(pluginsWindow(page), 'Settings Demo')).toBeEnabled();
  await pluginAction(pluginsWindow(page), 'Settings Demo', 'Settings');
  await expect(dialog.getByLabel('Operator')).toHaveValue('Bench 42');
  await expect(dialog.getByRole('button', { name: 'Limit', exact: true })).toHaveText('25');
  await expect(dialog.getByLabel('Linked note')).toHaveValue('from-setting');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await pluginsWindow(page).getByRole('button', { name: 'Done', exact: true }).click();

  // Settings reach device connect (ctx.settings) and linked device panel fields start from the setting.
  const device = await connectDevice(page, 'Settings probe');
  await expect(device).toContainText('Probe Bench 42');
  await expect(device.getByLabel('Linked note')).toHaveValue('from-setting');
  await device.getByRole('button', { name: 'Device actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();

  // Export with the plugin: verify ctx.settings and linked option, and customize remembered export options.
  await openSampleS21(page);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const exp = exportDialog(page);
  await exp.getByRole('group', { name: 'Plugin formats' }).getByRole('button', { name: /Settings summary/ }).click();
  await expect(exp.getByLabel('Linked note')).toHaveValue('from-setting');
  await exp.getByLabel('Run tag').fill('remembered-run');
  await exp.getByRole('button', { name: 'Include header', exact: true }).click();
  await expect(exp.getByRole('button', { name: 'Include header', exact: true })).toHaveText('Off');

  const downloadPromise = page.waitForEvent('download');
  await exp.getByRole('button', { name: 'Save .txt', exact: true }).click();
  const download = await downloadPromise;
  const exportedText = await readFile(await download.path(), 'utf8');
  expect(exportedText).toContain('operator=Bench 42');
  expect(exportedText).toContain('limit=25');
  expect(exportedText).toContain('linkedNote=from-setting');
  expect(exportedText).toContain('tag=remembered-run');
  expect(exportedText).toContain('includeHeader=false');
  await expect(exp).toHaveCount(0);

  // Reload again and verify the remembered export options survived.
  await page.reload();
  await openSampleS21(page);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const expAfterReload = exportDialog(page);
  await expAfterReload.getByRole('group', { name: 'Plugin formats' }).getByRole('button', { name: /Settings summary/ }).click();
  await expect(expAfterReload.getByLabel('Run tag')).toHaveValue('remembered-run');
  await expect(expAfterReload.getByRole('button', { name: 'Include header', exact: true })).toHaveText('Off');
  await expect(expAfterReload.getByLabel('Linked note')).toHaveValue('from-setting');
  await expAfterReload.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Remove the plugin, reinstall it, and verify both settings and remembered export options were forgotten.
  await settingsButton(page).click();
  await pluginAction(pluginSettings(page), 'Settings Demo', 'Remove');
  await answerAppDialog(page, 'Remove');
  await expect(pluginActions(pluginSettings(page), 'Settings Demo')).toHaveCount(0);
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  await choosePlugin(page, source, 'settings-demo.plugin.js');
  await answerAppDialog(page, 'Install');
  await expect(pluginActions(pluginSettings(page), 'Settings Demo')).toBeEnabled();
  await pluginAction(pluginSettings(page), 'Settings Demo', 'Settings');
  await expect(dialog.getByLabel('Operator')).toHaveValue('Default lab');
  await expect(dialog.getByRole('button', { name: 'Limit', exact: true })).toHaveText('10');
  await expect(dialog.getByLabel('Linked note')).toHaveValue('initial-note');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const expReinstalled = exportDialog(page);
  await expReinstalled.getByRole('group', { name: 'Plugin formats' }).getByRole('button', { name: /Settings summary/ }).click();
  await expect(expReinstalled.getByLabel('Run tag')).toHaveValue('run-a');
  await expect(expReinstalled.getByRole('button', { name: 'Include header', exact: true })).toHaveText('On');
  await expect(expReinstalled.getByLabel('Linked note')).toHaveValue('initial-note');
});

test('a plugin with settings shows a cog button that opens its settings window, and one without has none', async ({ page }) => {
  const source = await readFile(resolve('tests/fixtures/plugins/settings-demo.plugin.js'), 'utf8');

  await choosePlugin(page, source, 'settings-demo.plugin.js');
  await answerAppDialog(page, 'Install');
  await expect(pluginActions(pluginSettings(page), 'Settings Demo')).toBeEnabled();
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  await choosePlugin(page, fixturePluginSource('return null;'), 'no-settings.plugin.js');
  await answerAppDialog(page, 'Install');
  await expect(pluginActions(pluginSettings(page), 'Sandbox fixture')).toBeEnabled();

  // App settings → Plugins: cog opens the window and returns focus; plugin without settings has no cog.
  const sheetCog = pluginSettings(page).getByRole('button', { name: 'Settings for Settings Demo', exact: true });
  await expect(sheetCog).toBeVisible();
  await expect(pluginSettings(page).getByRole('button', { name: 'Settings for Sandbox fixture', exact: true })).toHaveCount(0);

  await sheetCog.click();
  const dialog = pluginSettingsWindow(page, 'Settings Demo');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(sheetCog).toBeFocused();
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();

  // Top bar Plugins window: cog opens the window and Escape closes only the settings window, returning focus to the cog.
  await page.getByRole('button', { name: 'Plugins', exact: true }).click();
  const win = pluginsWindow(page);
  await expect(win).toBeVisible();
  const winCog = win.getByRole('button', { name: 'Settings for Settings Demo', exact: true });
  await expect(winCog).toBeVisible();
  await expect(win.getByRole('button', { name: 'Settings for Sandbox fixture', exact: true })).toHaveCount(0);

  await winCog.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(win).toBeVisible();
  await expect(winCog).toBeFocused();
});
