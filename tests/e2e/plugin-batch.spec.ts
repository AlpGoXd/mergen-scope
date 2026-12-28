import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { fixturePluginSource } from '../support/plugin-fixtures';

const source = (id: string, name: string, version: string) => fixturePluginSource(`
  return { kind: 'network', network: { name: 'x', ports: 1, z0: 50, freqHz: [1e6, 2e6], s: { S11: { re: [0, 0], im: [0, 0] } } } };
`).replaceAll('Sandbox fixture', name).replace(/(id:\s*)(['"])[^'"]+\2/, `$1$2${id}$2`).replace(/(version:\s*)(['"])[^'"]+\2/, `$1$2${version}$2`);
const file = (id: string, name: string, version = '1.0.0') =>
  ({ name: `${id}.plugin.js`, mimeType: 'text/javascript', buffer: Buffer.from(source(id, name, version)) });

test('installs and updates several plugin files with one question', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'showOpenFilePicker', { value: undefined }));
  await page.goto('/app.html');
  await page.getByRole('button', { name: 'Plugins', exact: true }).click();
  const plugins = page.getByRole('dialog', { name: 'Plugins', exact: true });
  const choose = async (...files: ReturnType<typeof file>[]) => {
    const chooser = page.waitForEvent('filechooser');
    await plugins.getByRole('button', { name: 'Install from file…' }).click();
    await (await chooser).setFiles(files);
  };
  const question = page.getByTestId('app-dialog-body');

  await choose(file('batch-one', 'First one'), file('batch-two', 'Second one'));
  await expect(page.getByRole('dialog', { name: 'Install 2 plugins?' })).toBeVisible();
  await expect(question).toContainText('2 not reviewed by Mergen Scope. Install only what you trust.');
  await page.getByRole('button', { name: 'Install all', exact: true }).click();
  await expect(plugins.getByRole('status')).toHaveText('Installed 2.');

  await choose(file('batch-one', 'First one'), file('batch-two', 'Second one', '1.1.0'), file('batch-three', 'Third one'));
  await expect(page.getByRole('dialog', { name: 'Install 1 and update 1 plugins?' })).toBeVisible();
  await expect(question).toContainText('1.0.0 → 1.1.0');
  await expect(question).not.toContainText('First one');
  await page.getByRole('button', { name: 'Install and update', exact: true }).click();
  await expect(plugins.getByRole('status')).toHaveText('Installed 1. Updated 1. 1 already up to date.');
});

test('a reviewed plugin installs at once from the picker, and after one short question when dropped', async ({ page }) => {
  const name = 'vcd-import.plugin.js';
  const signed = await readFile(`tests/fixtures/signed/${name}`, 'utf8');
  await page.addInitScript(() => Object.defineProperty(window, 'showOpenFilePicker', { value: undefined }));
  await page.goto('/app.html');
  const plugins = page.getByRole('dialog', { name: 'Plugins', exact: true });
  const data = await page.evaluateHandle(([fileName, text]) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text!], fileName!));
    return transfer;
  }, [name, signed] as const);
  await page.getByTestId('app-root').dispatchEvent('drop', { dataTransfer: data });
  const question = page.getByRole('dialog', { name: 'Install VCD import?' });
  await expect(question).toContainText('Reviewed by Mergen Scope');
  await expect(question).not.toContainText('Permissions');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(plugins).not.toContainText('VCD import');

  const chooser = page.waitForEvent('filechooser');
  await plugins.getByRole('button', { name: 'Install from file…' }).click();
  await (await chooser).setFiles({ name, mimeType: 'text/javascript', buffer: Buffer.from(signed) });
  await expect(plugins.getByRole('status')).toHaveText('Installed VCD import.');
  await expect(plugins).toContainText('Reviewed by Mergen Scope');
});
