import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { choosePlugin, connectButton, deviceData, settingsSheet, test } from '../support/plugin-fixtures';
import { appDialog, answerAppDialog } from './workspace-helpers';

declare global {
  interface Window {
    fakeBoard: { asked: number; opened: number; closed: number; choose: boolean; unplug(): void };
  }
}

/** A port that behaves like the ESP32 example program, in place of the browser's own list of ports. */
async function plugInBoard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let output: ReadableStreamDefaultController<Uint8Array> | undefined;
    const encoder = new TextEncoder();
    const board = window.fakeBoard = {
      asked: 0, opened: 0, closed: 0, choose: true,
      unplug() {
        const old = output;
        port.readable = null;
        old?.error(new DOMException('Lost', 'NetworkError'));
      },
    };
    let sending = 0;
    const answer = async (text: string) => {
      const run = ++sending;
      if (text === 'id\n') output?.enqueue(encoder.encode('MERGEN-VOLTAGE 1.0\r\n'));
      const capture = /^capture (\d+) (\d+)\n$/.exec(text);
      if (!capture) return;
      const [rate, points] = [Number(capture[1]), Number(capture[2])];
      output?.enqueue(encoder.encode(`DATA ${points}\n`));
      for (let sent = 0; sent < points;) {
        await new Promise(resolve => setTimeout(resolve, 50));
        if (run !== sending) return;
        const size = Math.min(points - sent, Math.max(1, Math.round(rate / 20)));
        const data = new DataView(new ArrayBuffer(size * 2));
        for (let i = 0; i < size; i += 1) data.setUint16(i * 2, (sent + i) % 200 < 100 ? 3000 : 200, true);
        output?.enqueue(new Uint8Array(data.buffer));
        sent += size;
      }
      output?.enqueue(encoder.encode(`END ${Math.round(points / rate * 1e6)}\n`));
    };
    const port = {
      readable: null as ReadableStream<Uint8Array> | null,
      writable: null as WritableStream<Uint8Array> | null,
      getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
      async open() {
        board.opened += 1;
        port.readable = new ReadableStream({ start(controller) { output = controller; } });
        port.writable = new WritableStream({ write(chunk) { void answer(new TextDecoder().decode(chunk)); } });
      },
      async close() { board.closed += 1; },
    };
    Object.defineProperty(navigator, 'serial', { configurable: true, value: {
      getPorts: async () => [port],
      async requestPort() {
        board.asked += 1;
        if (!navigator.userActivation.isActive) throw new DOMException('Needs a click', 'SecurityError');
        if (!board.choose) throw new DOMException('Closed', 'NotFoundError');
        return port;
      },
    } });
  });
}

test('an installed plugin measures over USB serial, stops, and survives a pulled cable', async ({ page }) => {
  await plugInBoard(page);
  await page.goto('/app.html');
  await choosePlugin(page, await readFile('tests/fixtures/plugins/esp32-voltage.plugin.js', 'utf8'), 'esp32-voltage.plugin.js');
  await expect(appDialog(page)).toContainText('Uses a USB serial port that you choose');
  await expect(appDialog(page)).not.toContainText('No connections');
  await answerAppDialog(page, 'Install');
  await settingsSheet(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  const card = page.getByRole('group', { name: 'ESP32 voltage', exact: true });
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  const connect = async () => {
    await connectButton(page).click();
    await page.getByRole('menuitem', { name: /ESP32 voltage/ }).click();
  };
  const board = () => page.evaluate(() => ({ ...window.fakeBoard }));

  // Closing the browser's list is not an error.
  await page.evaluate(() => { window.fakeBoard.choose = false; });
  await connect();
  await expect.poll(async () => (await board()).asked).toBe(1);
  await expect(card).toHaveCount(0);
  await page.evaluate(() => { window.fakeBoard.choose = true; });

  await connect();
  await button('Read').click();
  await expect(page.getByTestId('chart-capture-cursor')).toHaveCount(1);
  await expect(deviceData(page, 'ESP32 voltage')).toBeVisible();
  await expect(card.locator('[data-readout="average"]')).toContainText('1.6');
  await expect(button('Capture')).toBeEnabled();

  await button('Continuous').click();
  await expect(page.getByTestId('chart-capture-cursor')).toHaveCount(1);
  await button('Pause').click();
  await expect(button('Continuous')).toBeEnabled({ timeout: 2_000 });
  await button('Read').click();
  await expect(button('Read')).toBeEnabled();
  await expect(card.getByRole('alert')).toHaveCount(0);

  await page.evaluate(() => { window.fakeBoard.unplug(); });
  await expect(card).toContainText('The USB device was disconnected.');
  await button('Reconnect').click();
  await expect(button('Read')).toBeEnabled();
  expect(await board()).toMatchObject({ asked: 2, opened: 2, closed: 1 });
  await button('Read').click();
  await expect(button('Capture')).toBeEnabled();

  await card.getByRole('button', { name: 'Device actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
  await expect.poll(async () => (await board()).closed).toBe(2);

  // Connecting again goes on with the same data instead of adding a second trace.
  const traces = page.getByTestId(/^trace-row-device-live-/);
  await expect(traces).toHaveCount(1);
  await connect();
  await button('Read').click();
  await expect(button('Stop')).toBeVisible();
  await expect(button('Read')).toBeEnabled();
  await expect(traces).toHaveCount(1);
  await expect(deviceData(page, 'ESP32 voltage')).toHaveCount(1);
});
