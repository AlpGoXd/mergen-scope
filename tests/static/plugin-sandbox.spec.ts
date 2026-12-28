import { expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  connectDevice, deviceData, examplePluginSource, fixturePluginSource, installExample,
  pluginSettings, settingsButton, settingsSheet, test as pluginTest,
} from '../support/plugin-fixtures';
import { listenOnLoopback } from '../support/plugin-loopback';
import { expectLoopingWorkerTermination, expectSandboxIsolation } from '../support/plugin-sandbox-checks';

const appFile = resolve('dist/app.html');
const mib = 1024 * 1024;
const run = promisify(execFile);

async function serveBuiltApp() {
  let app = await readFile(appFile);
  const headerSource = await readFile('dist/_headers', 'utf8');
  // The app uses the root wildcard rule. Vite preview does not apply Pages headers.
  const rootRule = headerSource.replace(/^\uFEFF/, '').match(/^\/\*[^\S\r\n]*\r?\n((?:[ \t]+[^\r\n]+(?:\r?\n|$))+)/m)?.[1];
  const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' };
  for (const line of rootRule?.trim().split(/\r?\n/) ?? []) {
    const colon = line.indexOf(':');
    if (colon < 0) throw new Error(`Malformed dist/_headers line: ${line}`);
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  const policy = headers['content-security-policy'];
  if (!policy) throw new Error('dist/_headers has no CSP in the /* rule.');
  const server = await listenOnLoopback((request, response) => {
    if (request.url?.split('?')[0] === '/app.html') response.writeHead(200, headers).end(app);
    else response.writeHead(404).end();
  });
  return { ...server, policy, setApp: async (file: string) => { app = await readFile(file); } };
}

async function bundle(input: string, output: string, plugins: string[], env: NodeJS.ProcessEnv = process.env) {
  return run(process.execPath, ['scripts/bundle-plugins.mjs', input, output, ...plugins], { env });
}

const test = pluginTest.extend<{
  delivery: 'Pages CSP' | 'file URL';
  openApp: (file: string) => Promise<void>;
  scratch: string;
}>({
  delivery: ['Pages CSP', { option: true }],
  scratch: async ({}, use) => {
    const parent = resolve('.scratch/device-plugins');
    await mkdir(parent, { recursive: true });
    const directory = await mkdtemp(join(parent, 'job-5-static-'));
    try {
      await use(directory);
    } finally {
      for (const name of await readdir(directory)) await unlink(join(directory, name));
      await rmdir(directory);
    }
  },
  openApp: async ({ page, delivery }, use) => {
    const violations: string[] = [];
    page.on('console', message => {
      if (message.text().startsWith('App CSP violation: ')) violations.push(message.text());
    });
    await page.addInitScript(() => {
      if (window === window.top) {
        document.addEventListener('securitypolicyviolation', event => {
          console.error(`App CSP violation: ${event.effectiveDirective} blocked ${event.blockedURI}`);
        });
      }
    });
    const server = delivery === 'Pages CSP' ? await serveBuiltApp() : undefined;
    try {
      await use(async file => {
        if (server) {
          if (file !== appFile) await server.setApp(file);
          const response = await page.goto(`${server.origin}/app.html`);
          expect(response?.status()).toBe(200);
          expect(response?.headers()['content-security-policy']).toBe(server.policy);
        } else {
          await page.goto(pathToFileURL(file).href);
        }
        await expect(page.getByTestId('app-root')).toBeVisible();
      });
      expect(violations).toEqual([]);
    } finally {
      await server?.close();
    }
  },
});

for (const delivery of ['Pages CSP', 'file URL'] as const) {
  test.describe(`built app via ${delivery}`, () => {
    test.use({ delivery, bypassCSP: false });
    test.beforeEach(async ({ openApp }) => { await openApp(appFile); });

    test('installs, connects to the real loopback bridge and reads', async ({ page, vna }) => {
      await installExample(page, vna.port);
      const panel = await connectDevice(page);
      await expect(panel).toContainText('Fixture VNA');
      await panel.getByRole('button', { name: 'Read', exact: true }).click();
      await expect(deviceData(page, 'Bench VNA.s2p')).toBeVisible();
      expect(vna.upgrades).toEqual(['/']);
      expect(vna.requests.map(request => request.op)).toEqual(['identify', 'read']);
    });

    test('blocks network and IndexedDB from a worker that answers', async ({ page }) => {
      await expectSandboxIsolation(page);
    });

    test('kills an endless read on disconnect while the app stays responsive', async ({ page }) => {
      await expectLoopingWorkerTermination(page);
    });

    test('includes the bridge and a plugin over 1 MiB, reads from both and isolates the bundled worker', async ({
      page, vna, scratch, openApp,
    }) => {
      test.setTimeout(60_000);
      const bridge = join(scratch, 'bridge-vna.plugin.js');
      const large = join(scratch, 'large.plugin.js');
      const output = join(scratch, 'included.html');
      const original = await readFile(appFile);
      await writeFile(bridge, await examplePluginSource(vna.port));
      await expectSandboxIsolation(page, async readBody => {
        await writeFile(large, `${fixturePluginSource(readBody)}\n/*${'x'.repeat(mib)}*/`);
        expect((await stat(large)).size).toBeGreaterThan(mib);
        const { stdout } = await bundle(appFile, output, [bridge, large]);
        expect(stdout).toContain('Bench VNA Bridge v1.0.0');
        expect(stdout).toContain('Sandbox fixture v1.0.0');
        expect((await readFile(appFile)).equals(original)).toBe(true);
        await openApp(output);
        expect(vna.upgrades).toEqual([]);
        await settingsButton(page).click();
        const settings = pluginSettings(page);
        await expect(settings.getByText(/· v1\.0\.0 · Included( · Uses port \d+)?$/)).toHaveCount(2);
        for (const name of ['Bench VNA Bridge', 'Sandbox fixture']) {
          const row = settings.getByRole('group', { name, exact: true });
          await expect(row.getByRole('button', { name: 'On', exact: true })).toHaveAttribute('aria-pressed', 'true');
        }
        await expect(settings.getByRole('button', { name: /^(Reload|Remove) / })).toHaveCount(0);
        await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
      });

      await page.getByRole('button', { name: 'Device actions' }).click();
      await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
      const panel = await connectDevice(page);
      await expect(panel).toContainText('Fixture VNA');
      await panel.getByRole('button', { name: 'Read', exact: true }).click();
      await expect(deviceData(page, 'Bench VNA.s2p')).toBeVisible();
      expect(vna.upgrades).toEqual(['/']);
      expect(vna.requests.map(request => request.op)).toEqual(['identify', 'read']);
    });

    test('kills a bundled worker running an endless read on disconnect', async ({ page, scratch, openApp }) => {
      test.setTimeout(60_000);
      await expectLoopingWorkerTermination(page, async readBody => {
        const plugin = join(scratch, 'loop.plugin.js');
        const output = join(scratch, 'included.html');
        await writeFile(plugin, fixturePluginSource(readBody));
        await bundle(appFile, output, [plugin]);
        await openApp(output);
      });
    });

    for (const fullWorkspace of [false, true]) {
      test(`starts a bundled mode ${fullWorkspace ? 'with' : 'without'} a Full workspace button`, async ({ page, scratch, openApp }) => {
        test.setTimeout(60_000);
        const example = resolve('tests/fixtures/plugins/antenna-check.plugin.js');
        const output = join(scratch, 'antenna.html');
        // Store another version under the same ID before opening the built tool.
        await page.getByTestId('app-open-input').setInputFiles({
          name: 'old-antenna.plugin.js', mimeType: 'text/javascript',
          buffer: Buffer.from((await readFile(example, 'utf8')).replace('Antenna (simple)', 'Installed antenna')),
        });
        await page.getByRole('button', { name: 'Install', exact: true }).click();
        await page.getByRole('button', { name: 'Close plugins', exact: true }).click();
        await page.addInitScript(() => localStorage.setItem('mergen-plugins', JSON.stringify({
          'included:antenna-check': false, 'antenna-check': true,
        })));
        await bundle(appFile, output, [example, '--mode', 'antenna-simple', ...(fullWorkspace ? ['--full-workspace'] : [])]);
        await openApp(output);
        await expect(page).toHaveTitle('Antenna (simple)');
        await expect(page.getByTestId('plugin-mode-guide')).toBeVisible();
        await expect(page.locator('.pane-layout-cell')).toHaveCount(3);
        const exit = page.getByRole('button', { name: 'Full workspace', exact: true });
        if (fullWorkspace) {
          await exit.click();
          await expect(page.locator('.pane-layout-cell')).toHaveCount(1);
          await expect(page.getByRole('button', { name: 'Presets & modes', exact: true })).toBeVisible();
        } else {
          await expect(exit).toHaveCount(0);
          await expect(page.getByRole('button', { name: 'Plugins', exact: true })).toHaveCount(0);
          await expect(page.getByRole('button', { name: 'Presets & modes', exact: true })).toHaveCount(0);
          await page.keyboard.press('Control+,');
          await page.keyboard.press('Control+z');
          await expect(page.getByRole('dialog', { name: 'App settings' })).toHaveCount(0);
          await page.getByRole('button', { name: 'Connect', exact: true }).click();
          await expect(page.getByRole('menuitem', { name: 'Install a plugin…' })).toHaveCount(0);
          await page.keyboard.press('Escape');
          await page.getByTestId('app-open-input').setInputFiles({
            name: 'antenna.s1p', mimeType: 'text/plain', buffer: Buffer.from('# MHz S RI R 50\n27 0.4 0\n28 0.1 0\n29 0.3 0\n'),
          });
          await expect(page.getByTestId('plugin-mode-guide')).toContainText('1.222');
        }
      });
    }

    test('shows the normal app with a warning for a damaged mode bundle', async ({ page, scratch, openApp }) => {
      const output = join(scratch, 'damaged.html');
      await bundle(appFile, output, [resolve('tests/fixtures/plugins/antenna-check.plugin.js'), '--mode', 'antenna-simple']);
      const html = await readFile(output, 'utf8');
      await writeFile(output, html.replace('"modeId":"antenna-simple"', '"modeId":"missing"'));
      await openApp(output);
      await expect(page.getByText('The bundled mode could not start. Full workspace is open.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Plugins', exact: true })).toBeVisible();
      await expect(page.locator('.pane-layout-cell')).toHaveCount(1);
    });
  });
}

test('the published app has no simulated devices', async ({ openApp, page }) => {
  expect(await readFile(appFile, 'utf8')).not.toMatch(/Simulated (VNA|Oscilloscope|Spectrum Analyzer)|Synthetic data, no hardware/);
  // A choice saved by an earlier version changes nothing.
  await page.addInitScript(() => localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-vna': true })));
  await openApp(appFile);
  await settingsButton(page).click();
  await expect(pluginSettings(page)).toContainText('None installed.');
  await expect(pluginSettings(page).getByRole('group')).toHaveCount(0);
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'Connect' })).toContainText('No devices yet');
});

test('bundle command refuses invalid inputs without changing the original or writing partial output', async ({ scratch }) => {
  test.setTimeout(60_000);
  const example = resolve('tests/fixtures/plugins/bridge-vna.plugin.js');
  const antenna = resolve('tests/fixtures/plugins/antenna-check.plugin.js');
  const original = await readFile(appFile);
  const output = join(scratch, 'included.html');
  const invalid = join(scratch, 'invalid.plugin.js');
  const builtIn = join(scratch, 'built-in.plugin.js');
  const foreign = join(scratch, 'foreign.html');
  const alreadyBundled = join(scratch, 'already-bundled.html');
  const duplicateMode = join(scratch, 'duplicate-mode.plugin.js');
  await writeFile(invalid, 'const broken = ;');
  await writeFile(builtIn, fixturePluginSource('return null;').replace('test-plugin', 'builtin-simulated-vna'));
  await writeFile(foreign, '<!doctype html><html><body>Other app</body></html>');
  await writeFile(duplicateMode, (await readFile(antenna, 'utf8')).replace("id: 'antenna-check'", "id: 'other-antenna'"));
  await bundle(appFile, alreadyBundled, [example]);
  const bundledBytes = await readFile(alreadyBundled);
  const cases = [
    { input: appFile, target: appFile, plugins: [example], error: /output path must differ from the input/ },
    { input: alreadyBundled, target: output, plugins: [example], error: /input already contains bundled plugins/ },
    { input: foreign, target: output, plugins: [example], error: /input must be a built Mergen Scope app\.html/ },
    { input: appFile, target: output, plugins: [example, invalid], error: /invalid\.plugin\.js: .*Unexpected token/ },
    { input: appFile, target: output, plugins: [example, example], error: /bridge-vna\.plugin\.js: Duplicate or built-in plugin ID/ },
    { input: appFile, target: output, plugins: [builtIn], error: /built-in\.plugin\.js: Duplicate or built-in plugin ID "builtin-simulated-vna"/ },
    { input: appFile, target: output, plugins: [antenna, '--mode', 'missing'], error: /Unknown mode "missing"/ },
    { input: appFile, target: output, plugins: [antenna, duplicateMode, '--mode', 'antenna-simple'], error: /Ambiguous mode "antenna-simple"/ },
    { input: appFile, target: output, plugins: [antenna, '--full-workspace'], error: /--full-workspace requires --mode/ },
  ];
  for (const { input, target, plugins, error } of cases) {
    await expect(bundle(input, target, plugins)).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(error) });
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
  }
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(scratch, 'no-chromium') };
  await expect(bundle(appFile, output, [example], env)).rejects.toMatchObject({
    code: 1, stderr: expect.stringContaining('Playwright Chromium is missing. Run npx playwright install chromium.'),
  });
  await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await readFile(appFile)).equals(original)).toBe(true);
  expect((await readFile(alreadyBundled)).equals(bundledBytes)).toBe(true);
});
