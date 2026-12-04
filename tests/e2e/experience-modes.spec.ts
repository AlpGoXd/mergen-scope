import { expect, test } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] } });

test('a clean profile opens Beginner and one click shows the example match', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app.html');
  await expect(page.getByRole('button', { name: 'Beginner', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Try example' }).click();
  await expect(page.locator('.gs-best')).toContainText('1.20 : 1');
  await expect(page.locator('.gs-best')).toContainText('28.074 MHz');
  const target = page.getByRole('spinbutton', { name: 'Inspect frequency (MHz)' });
  await target.fill('29');
  await expect(page.locator('.gs-readout')).toContainText('Measured at 29 MHz');
  await page.getByRole('button', { name: 'Go to best match' }).click();
  await expect(target).toHaveValue('28.074');
  await page.getByRole('button', { name: 'Intermediate', exact: true }).click();
  await page.getByRole('button', { name: 'Return loss', exact: true }).click();
  await expect(page.locator('.gs-readout')).toContainText('20.83 dB');
  await expect(page.getByRole('button', { name: 'S21', exact: true })).toHaveCount(0);
  expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Expert', exact: true }).click();
  await expect(page.locator('.lp-file--header')).toContainText('10m-example.s1p');
  await page.getByRole('button', { name: 'Intermediate', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Return loss', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(target).toHaveValue('28.074');
  await page.getByRole('button', { name: 'Expert', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expert', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('the native Open picker accepts measurements in every mode and switching retains both files', async ({ page }) => {
  const onePort = { name: 'first.s1p', mimeType: 'text/plain', buffer: Buffer.from('# MHz S RI R 50\n28 0.5 0\n29 0.25 0') };
  const twoPort = { name: 'second.s2p', mimeType: 'text/plain', buffer: Buffer.from('# MHz S RI R 50\n28 0.2 0 0.5 0 0.1 0 0.1 0') };
  await page.goto('/app.html');
  const first = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open measurement…' }).click();
  await (await first).setFiles(onePort);
  await expect(page.locator('.gs-best')).toContainText('29 MHz');
  await page.getByRole('button', { name: 'Expert', exact: true }).click();
  const second = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  const chooser = await second;
  expect(await chooser.element().getAttribute('accept')).toContain('.json');
  await chooser.setFiles(twoPort);
  await expect(page.locator('.lp-file--header')).toHaveCount(2);
  await page.getByRole('button', { name: 'Intermediate', exact: true }).click();
  await page.getByRole('button', { name: 'S21', exact: true }).click();
  await expect(page.locator('.gs-readout')).toContainText('-6.02 dB');
  await page.getByLabel('Selected measurement').selectOption({ label: 'first.s1p' });
  await expect(page.getByRole('button', { name: 'S21', exact: true })).toHaveCount(0);
  await expect(page.locator('.gs-best')).toContainText('29 MHz');
});

test('a USB read opens the measured axis and a port error preserves the last sweep', async ({ page }) => {
  await page.addInitScript(() => {
    const axis = '144000000\r\n146520000\r\n148000000';
    const replies: Record<string, string> = {
      version: '1.2.50', info: 'Board: NanoVNA-H', frequencies: axis, 'data 0': '0.5 0\r\n0.2 0\r\n0.5 0',
    };
    let used = false;
    Object.defineProperty(navigator, 'serial', { configurable: true, value: {
      async requestPort() {
        if (used) throw new DOMException('Selection cancelled', 'NotFoundError');
        used = true;
        const channel = new TransformStream<Uint8Array, Uint8Array>();
        const emitter = channel.writable.getWriter();
        return {
          getInfo: () => ({ usbVendorId: 0x0483, usbProductId: 0x5740 }),
          open: async () => {}, close: async () => {},
          readable: channel.readable,
          writable: new WritableStream<Uint8Array>({
            write(bytes) {
              const cmd = new TextDecoder().decode(bytes).trim();
              const response = replies[cmd];
              if (!response) throw new Error('Unexpected serial command');
              void emitter.write(new TextEncoder().encode(cmd + '\r\n' + response + '\r\nch> ')).catch(() => {});
            },
          }),
        };
      },
    } });
  });
  await page.goto('/app.html');
  await page.getByRole('button', { name: 'Read NanoVNA' }).click();
  await expect(page.locator('.gs-best')).toContainText('1.50 : 1');
  await expect(page.locator('.gs-best')).toContainText('146.52 MHz');
  await expect(page.locator('.gs-span')).toContainText('144–148 MHz');
  await page.getByRole('button', { name: 'Read NanoVNA' }).click();
  await expect(page.getByRole('alert')).toContainText('No NanoVNA was selected');
  await expect(page.locator('.gs-best')).toContainText('146.52 MHz');
});
