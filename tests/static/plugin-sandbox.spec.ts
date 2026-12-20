import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectDevice, installExample, test as pluginTest } from '../support/plugin-fixtures';
import { listenOnLoopback } from '../support/plugin-loopback';
import { expectLoopingWorkerTermination, expectSandboxIsolation } from '../support/plugin-sandbox-checks';

const appFile = resolve('dist/app.html');

async function serveBuiltApp() {
  const [app, headerSource] = await Promise.all([readFile(appFile), readFile('dist/_headers', 'utf8')]);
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
  return { ...server, policy };
}

const test = pluginTest.extend<{ delivery: 'Pages CSP' | 'file URL'; builtApp: void }>({
  delivery: ['Pages CSP', { option: true }],
  builtApp: [async ({ page, delivery }, use) => {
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
      if (server) {
        const response = await page.goto(`${server.origin}/app.html`);
        expect(response?.status()).toBe(200);
        expect(response?.headers()['content-security-policy']).toBe(server.policy);
      } else {
        await page.goto(pathToFileURL(appFile).href);
      }
      await expect(page.getByTestId('app-root')).toBeVisible();
      await use();
      expect(violations).toEqual([]);
    } finally {
      await server?.close();
    }
  }, { auto: true }],
});

for (const delivery of ['Pages CSP', 'file URL'] as const) {
  test.describe(`built app via ${delivery}`, () => {
    test.use({ delivery, bypassCSP: false });

    test('installs, connects to the real loopback bridge and reads', async ({ page, vna }) => {
      await installExample(page, vna.port);
      const panel = await connectDevice(page);
      await expect(panel).toContainText('Fixture VNA');
      await panel.getByRole('button', { name: 'Read', exact: true }).click();
      await expect(page.locator('.lp-file')).toContainText('Bench VNA.s2p');
      expect(vna.upgrades).toEqual(['/']);
      expect(vna.requests.map(request => request.op)).toEqual(['identify', 'read']);
    });

    test('blocks network and IndexedDB from a worker that answers', async ({ page }) => {
      await expectSandboxIsolation(page);
    });

    test('kills an endless read on disconnect while the app stays responsive', async ({ page }) => {
      await expectLoopingWorkerTermination(page);
    });
  });
}
