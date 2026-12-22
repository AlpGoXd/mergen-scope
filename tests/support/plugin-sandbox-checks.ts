import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { connectDevice, deviceData, installFixturePlugin, settingsButton, settingsSheet } from './plugin-fixtures';
import { startLoopbackWebSocket } from './plugin-loopback';

const probeNames = [
  'different-origin fetch', 'app fetch', 'WebSocket', 'importScripts',
  'dynamic import', 'IndexedDB', 'nested worker fetch',
] as const;

type LoadFixture = (readBody: string) => Promise<void>;

export async function expectSandboxIsolation(
  page: Page,
  loadFixture: LoadFixture = readBody => installFixturePlugin(page, readBody),
) {
  const hits: string[] = [];
  const peer = await startLoopbackWebSocket({
    onUpgrade: path => hits.push(`upgrade ${path}`),
    request(request, response) {
      const path = request.url ?? '/';
      hits.push(path);
      response.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
        'Content-Type': path.endsWith('.js') ? 'text/javascript' : 'text/plain',
      }).end(path.endsWith('.js') ? 'globalThis.fixtureScriptRan = true;' : 'fixture');
    },
  });
  try {
    const app = new URL(page.url());
    if (app.protocol !== 'file:') app.searchParams.set('sandbox-probe', 'app-fetch');
    const urls = {
      cross: `${peer.origin}/cross`,
      app: app.href,
      socket: `${peer.url}/socket`,
      classic: `${peer.origin}/classic.js`,
      module: `${peer.origin}/module.js`,
      nested: `${peer.origin}/nested`,
    };
    if (app.protocol !== 'file:') expect((await page.request.get(urls.app)).ok()).toBe(true);
    for (const url of [urls.cross, urls.classic, urls.module, urls.nested]) {
      const response = await page.request.get(url, { headers: { Origin: 'null' } });
      expect(response.status(), url).toBe(200);
      expect(response.headers()['access-control-allow-origin'], url).toBe('*');
    }
    await page.evaluate(url => new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.onopen = () => socket.close();
      socket.onclose = () => resolve();
      socket.onerror = () => reject(new Error('Loopback WebSocket control failed.'));
    }), urls.socket);
    expect(hits).toContain('upgrade /socket');
    hits.length = 0;
    const appRequests: string[] = [];
    page.on('request', request => {
      if (request.url() === urls.app) appRequests.push(request.url());
    });

    await loadFixture(`
      const urls = ${JSON.stringify(urls)};
      const check = async (name, expectedError, operation) => {
        try {
          await operation();
          log(name + ': unexpectedly succeeded');
        } catch (error) {
          log(name + ': ' + (error.name === expectedError ? 'blocked' : String(error)));
        }
      };
      // With no-cors, a request that reaches a server can succeed even from an opaque origin.
      const get = url => fetch(url, { mode: 'no-cors' });
      await Promise.all([
        check('different-origin fetch', 'TypeError', () => get(urls.cross)),
        check('app fetch', 'TypeError', () => get(urls.app)),
        check('WebSocket', 'WebSocketError', () => new Promise((resolve, reject) => {
          const socket = new WebSocket(urls.socket);
          socket.onopen = () => { socket.close(); resolve(); };
          socket.onerror = () => reject(new DOMException('Socket failed to open', 'WebSocketError'));
        })),
        check('importScripts', 'NetworkError', () => importScripts(urls.classic)),
        check('dynamic import', 'TypeError', () => import(urls.module)),
        check('IndexedDB', 'SecurityError', () => new Promise((resolve, reject) => {
          const request = indexedDB.open('test-sandbox-db', 1);
          request.onsuccess = () => { request.result.close(); resolve(); };
          request.onerror = () => reject(request.error);
        })),
        check('nested worker fetch', 'FetchTypeError', () => new Promise((resolve, reject) => {
          const source = "self.onmessage = async ({ data }) => {" +
            "try { await fetch(data, { mode: 'no-cors' }); self.postMessage('allowed'); }" +
            "catch (error) { self.postMessage('Fetch' + error.name); }};";
          const blob = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
          const child = new Worker(blob);
          child.onmessage = ({ data }) => {
            child.terminate();
            URL.revokeObjectURL(blob);
            if (data === 'allowed') resolve();
            else reject(new DOMException('Child fetch failed', data));
          };
          child.onerror = () => reject(new Error('Nested worker did not run'));
          child.postMessage(urls.nested);
        })),
      ]);
      return {
        kind: 'network',
        network: {
          name: 'Sandbox sweep', ports: 1, z0: 50, freqHz: [100e6, 200e6],
          s: { S11: { re: [0.1, 0.2], im: [0, 0] } },
        },
      };
    `);
    const panel = await connectDevice(page, 'Fixture device');
    // These values can reach the UI only through the real worker's session and MessagePort.
    await expect(panel).toContainText('Fixture worker null');
    await panel.getByRole('button', { name: 'Device actions' }).click();
    await page.getByRole('menuitem', { name: 'Log', exact: true }).click();
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await expect(deviceData(page, 'Sandbox sweep.s1p')).toBeVisible();
    for (const name of probeNames) {
      await expect(panel.locator('.device-section__log')).toContainText(`${name}: blocked`);
    }
    expect(appRequests).toEqual([]);
    expect(hits).toEqual([]);
    expect(peer.errors).toEqual([]);
  } finally {
    await peer.close();
  }
}

export async function expectLoopingWorkerTermination(
  page: Page,
  loadFixture: LoadFixture = readBody => installFixturePlugin(page, readBody),
) {
  await loadFixture("log('Entering endless read'); while (true) {}");
  const spawned = page.waitForEvent('worker', worker => worker.url().startsWith('blob:null/'));
  const panel = await connectDevice(page, 'Fixture device');
  const worker = await spawned;
  let closed = false;
  worker.once('close', () => { closed = true; });
  const frame = page.locator('iframe[sandbox]');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(frame).toHaveAttribute('hidden', '');
  expect(await frame.getAttribute('srcdoc')).toContain("default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:");
  await expect(panel).toContainText('Fixture worker null');
  await panel.getByRole('button', { name: 'Device actions' }).click();
  await page.getByRole('menuitem', { name: 'Log', exact: true }).click();
  await panel.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(panel.locator('.device-section__log')).toContainText('Entering endless read');

  await settingsButton(page).click({ timeout: 3_000 });
  await expect(settingsSheet(page)).toBeVisible({ timeout: 3_000 });
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  expect(closed).toBe(false);
  expect(page.workers()).toContain(worker);
  await expect(frame).toHaveCount(1);

  await panel.getByRole('button', { name: 'Device actions' }).click();
  await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
  await expect(frame).toHaveCount(0);
  await expect.poll(() => closed, { message: 'the looping worker emitted close while the app remained open' }).toBe(true);
  expect(page.workers()).not.toContain(worker);
  await expect(panel).toHaveCount(0);
  await expect(settingsButton(page)).toBeVisible();
}
