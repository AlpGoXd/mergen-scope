import { expect, test } from '@playwright/test';
import { deviceData } from '../support/plugin-fixtures';
import { addAnalysis } from './analysis-helpers';

test('draws a long capture from left to right over the previous one without moving the card', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-oscilloscope': true })));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('menuitem', { name: /Simulated Oscilloscope/ }).click();
  const device = page.getByRole('group', { name: 'Simulated Oscilloscope', exact: true });
  for (const [label, value] of [['Sample rate', '10k'], ['Record length', '15000']] as const) {
    await device.getByLabel(label, { exact: true }).click();
    const box = device.getByRole('textbox', { name: label, exact: true });
    await box.fill(value);
    await box.press('Enter');
  }
  const cursor = page.getByTestId('chart-capture-cursor');
  const previous = page.getByTestId('chart-capture-previous');
  const capture = device.getByRole('button', { name: 'Capture', exact: true });
  const cursorX = async () => Number(await cursor.getAttribute('x1'));

  await device.getByRole('button', { name: 'Read', exact: true }).click();
  // A vertical line has no width, so Playwright never calls it visible.
  await expect(cursor).toHaveCount(1);
  await expect(previous).toHaveCount(0);
  await expect(capture).toBeDisabled();
  const first = await cursorX();
  await expect.poll(cursorX).toBeGreaterThan(first + 50);
  await expect(capture).toBeEnabled();
  await expect(cursor).toHaveCount(0);

  // In Continuous the bar stays between captures, so what is below it does not move.
  const top = async () => Math.round((await deviceData(page, 'Simulated Oscilloscope').boundingBox())?.y ?? 0);
  const before = await top();
  await device.getByRole('button', { name: 'Continuous', exact: true }).click();
  await expect(previous).toBeVisible();
  const tops = new Set([before]);
  for (let i = 0; i < 25; i += 1) {
    tops.add(await top());
    await page.waitForTimeout(100);
  }
  expect([...tops]).toEqual([before]);
  await device.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(cursor).toHaveCount(0);
  await expect.poll(top).toBe(before);
});

test('a closed channel can be plotted again from the device card, from Files, or by reading again', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-oscilloscope': true })));
  await page.goto('/app.html');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('menuitem', { name: /Simulated Oscilloscope/ }).click();
  const device = page.getByRole('group', { name: 'Simulated Oscilloscope', exact: true });
  const curves = page.getByTestId('chart-plot-pane-1').locator('.recharts-line-curve');
  const closeFirst = () => page.locator('[data-testid^="trace-row-"]').first().getByRole('button', { name: /^Remove trace/ }).click();
  const read = device.getByRole('button', { name: 'Read', exact: true });
  await read.click();
  await expect(curves).toHaveCount(2);

  await closeFirst();
  await expect(curves).toHaveCount(1);
  await expect(device.getByText('1 of 2 traces')).toBeVisible();
  await expect(page.getByRole('contentinfo')).toContainText('Channel 2');
  await device.getByRole('button', { name: 'Channels', exact: true }).click();
  await device.getByRole('checkbox', { name: /Channel 1/ }).check();
  await expect(curves).toHaveCount(2);

  await closeFirst();
  await closeFirst();
  await expect(curves).toHaveCount(0);
  await read.click();
  await expect(curves).toHaveCount(2);

  await closeFirst();
  await device.getByRole('button', { name: 'Device actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
  await expect(device).toHaveCount(0);
  await page.locator('.lp-file').first().locator('..').getByRole('checkbox', { name: /Channel 1/ }).check();
  await expect(curves).toHaveCount(2);
});

test('trigger marks move time zero and the level by dragging and by keyboard', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mergen-plugins', JSON.stringify({ 'builtin-simulated-oscilloscope': true })));
  await page.goto('/app.html');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('menuitem', { name: /Simulated Oscilloscope/ }).click();
  const device = page.getByRole('group', { name: 'Simulated Oscilloscope', exact: true });
  const read = device.getByRole('button', { name: 'Read', exact: true });
  const position = page.getByRole('slider', { name: 'Trigger position, Simulated Oscilloscope' });
  const level = page.getByRole('slider', { name: 'Trigger level, Simulated Oscilloscope' });
  await expect(position).toHaveCount(0);
  await read.click();
  await expect(position).toHaveAttribute('aria-valuetext', '50 %');
  await expect(level).toHaveAttribute('aria-valuetext', '0 V');

  const centre = async (mark: typeof position) => {
    const box = await mark.boundingBox();
    if (!box) throw new Error('Expected a trigger mark.');
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const drag = async (mark: typeof position, dx: number, dy: number, release = true) => {
    const from = await centre(mark);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 5 });
    if (release) await page.mouse.up();
  };
  const positionField = device.getByLabel('Trigger position', { exact: true });
  await drag(position, -200, 0, false);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(position).toHaveAttribute('aria-valuetext', '50 %');

  await drag(position, -200, 0);
  await expect(position).not.toHaveAttribute('aria-valuetext', '50 %');
  await expect(positionField).toHaveText(await position.getAttribute('aria-valuetext') ?? '');
  // The mark stays where it was dropped, and the next reading brings time zero there.
  const dropped = await centre(position);
  const domainStart = async () => Number((await page.getByTestId('lines-layer').getAttribute('data-x-domain'))?.split(',')[0]);
  const before = await domainStart();
  await read.click();
  await expect.poll(domainStart).toBeGreaterThan(before / 1.2);
  expect(Math.abs((await centre(position)).x - dropped.x)).toBeLessThan(2);
  // Dragging a mark neither places a marker nor zooms.
  await expect(page.locator('[data-testid^="marker-row-"]')).toHaveCount(0);

  await level.focus();
  await page.keyboard.press('Shift+ArrowUp');
  await expect(level).toHaveAttribute('aria-valuetext', '0.1 V');
  await drag(level, 0, -400);
  await read.click();
  await expect(device.locator('[data-readout="triggered"]')).toHaveText('Not found (Auto)');
});

for (const { id, name } of [
  { id: 'simulated-vna', name: 'Simulated VNA' },
  { id: 'simulated-spectrum-analyzer', name: 'Simulated Spectrum Analyzer' },
]) {
  test(`${name} draws a slow sweep with a cursor`, async ({ page }) => {
    await page.addInitScript(pluginId => {
      localStorage.setItem('mergen-plugins', JSON.stringify({ [`builtin-${pluginId}`]: true }));
    }, id);
    await page.goto('/app.html');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('menuitem', { name: new RegExp(name) }).click();
    const device = page.getByRole('group', { name, exact: true });
    await device.getByLabel('Sweep time', { exact: true }).click();
    const box = device.getByRole('textbox', { name: 'Sweep time', exact: true });
    await box.fill('2');
    await box.press('Enter');
    const cursor = page.getByTestId('chart-capture-cursor');
    const cursorX = async () => Number(await cursor.getAttribute('x1'));
    for (const overPrevious of [false, true]) {
      await device.getByRole('button', { name: 'Read', exact: true }).click();
      await expect(cursor).toHaveCount(1);
      await expect(page.getByTestId('chart-capture-previous')).toHaveCount(overPrevious ? 1 : 0);
      const first = await cursorX();
      await expect.poll(cursorX).toBeGreaterThan(first + 50);
      await expect(cursor).toHaveCount(0);
    }
  });
}

for (const { id, name, scope } of [
  { id: 'simulated-spectrum-analyzer', name: 'Simulated Spectrum Analyzer', scope: false },
  { id: 'simulated-oscilloscope', name: 'Simulated Oscilloscope', scope: true },
]) {
  test(`${name} reads, streams, captures, pauses and disconnects`, async ({ page }) => {
    await page.addInitScript(pluginId => {
      localStorage.setItem('mergen-plugins', JSON.stringify({ [`builtin-${pluginId}`]: true }));
    }, id);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app.html');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'Connect' });
    await expect(menu).toContainText('Synthetic data, no hardware');
    await menu.getByRole('menuitem', { name: new RegExp(name) }).click();
    const device = page.getByRole('region', { name: 'Device' });
    const capture = device.getByRole('button', { name: 'Capture', exact: true });
    const files = page.locator('.lp-file');
    const pane = page.getByTestId('chart-pane-header-pane-1').locator('.live-mark');
    await expect(capture).toBeDisabled();
    await device.getByRole('button', { name: 'Read', exact: true }).click();
    await expect(files).toHaveCount(1);
    await expect(deviceData(page, name)).toBeVisible();
    await expect(files.first().locator('.live-mark--paused')).toHaveText('Paused');

    await device.getByRole('button', { name: 'Continuous', exact: true }).click();
    await expect(files.first().locator('.live-mark--live')).toHaveText('Live');
    await expect(pane).toHaveText('Live');
    await capture.click();
    await expect(files).toHaveCount(2);
    await expect(files.nth(1)).toContainText(`${name} captured`);
    await expect(files.nth(1).locator('.live-mark--live, .live-mark--paused')).toHaveCount(0);

    await device.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(files.first().locator('.live-mark--paused')).toHaveText('Paused');
    await expect(pane).toHaveText('Paused');
    if (scope) {
      const channelOne = page.getByTestId(/^trace-row-device-live-\d+:plugin:ch1$/);
      await channelOne.click({ position: { x: 60, y: 8 } });
      const fft = await addAnalysis(page, 'FFT');
      await expect(fft.getByRole('button', { name: 'Create trace' })).toBeEnabled();
    }

    await device.getByRole('button', { name: 'Device actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
    await expect(device).toHaveCount(0);
    await expect(files).toHaveCount(2);
    await expect(page.locator('.live-mark--live, .live-mark--paused')).toHaveCount(0);
  });
}
