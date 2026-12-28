import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { resolve } from 'node:path';
import { addAnalysis } from './analysis-helpers';
import { centerOf, plotView, pointAt, span } from './chart-helpers';
import { acceptImport } from './import-helpers';
import { addPane } from './pane-grid-helpers';

const csv = 'Time (s),CH1 (V)\n0,-40\n10,1\n20,2\n30,3\n40,4\n50,5\n60,6\n70,7\n80,8\n90,9\n100,80\n';
const plot = (page: Page) => page.getByTestId('chart-plot-pane-1');

type Wheel = { deltaX?: number; deltaY?: number; ctrlKey?: boolean; shiftKey?: boolean };

/** Dispatch a swipe as a trackpad sends it; true when every event was kept from the browser. */
const swipe = (target: Locator, point: { x: number; y: number }, count: number, event: Wheel) =>
  target.evaluate((element, { point, count, event }) => {
    let kept = true;
    for (let i = 0; i < count; i += 1) {
      const wheel = new WheelEvent('wheel', { ...event, clientX: point.x, clientY: point.y, bubbles: true, cancelable: true });
      element.dispatchEvent(wheel);
      kept = kept && wheel.defaultPrevented;
    }
    return kept;
  }, { point, count, event });

/** A Safari pinch: cumulative scales, with an optional wheel event of the same pinch in the middle. */
const safariPinch = (target: Locator, point: { x: number; y: number }, scales: number[], alsoWheel = false) =>
  target.evaluate((element, { point, scales, alsoWheel }) => {
    let kept = true;
    const send = (type: string, scale: number) => {
      const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: point.x, clientY: point.y });
      element.dispatchEvent(event);
      kept = kept && event.defaultPrevented;
    };
    send('gesturestart', 1);
    for (const scale of scales) send('gesturechange', scale);
    if (alsoWheel) element.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -20, clientX: point.x, clientY: point.y, bubbles: true, cancelable: true }));
    send('gestureend', scales.at(-1) ?? 1);
    return kept;
  }, { point, scales, alsoWheel });

/** Let queued wheel frames and the redraw land. */
const settle = (page: Page) => page.evaluate(() => new Promise<void>(done => {
  let frames = 6;
  const tick = () => { frames -= 1; if (frames === 0) done(); else requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}));

async function view(page: Page) {
  await settle(page);
  return plotView(page);
}

async function fit(page: Page) {
  const { box } = await view(page);
  const point = pointAt(box, 0.5, 0.2);
  await page.mouse.dblclick(point.x, point.y);
  await expect(plot(page).getByTestId('lines-layer')).toHaveAttribute('data-x-domain', '0,100');
}

function expectRange(actual: readonly [number, number], expected: readonly [number, number], digits = 3) {
  expect(actual[0]).toBeCloseTo(expected[0], digits);
  expect(actual[1]).toBeCloseTo(expected[1], digits);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
});

async function openCsv(page: Page) {
  await page.getByTestId('app-open-input').setInputFiles({ name: 'trackpad.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await acceptImport(page);
  await expect(plot(page).locator('.recharts-line')).toBeVisible();
  await expect(plot(page).getByTestId('lines-layer')).toHaveAttribute('data-x-domain', '0,100');
  await page.evaluate(async () => { await document.fonts.ready; });
}

test('many small deltas zoom as far as one notch, for scroll and Shift+scroll', async ({ page }) => {
  await openCsv(page);
  const start = await view(page);
  const point = pointAt(start.box, 0.5, 0.4);
  await page.mouse.move(point.x, point.y);

  await page.mouse.wheel(0, -100);
  const notch = await view(page);
  expect(span(notch.y)).toBeCloseTo(span(start.y) / 1.08, 3);
  await fit(page);

  expect(await swipe(plot(page), point, 20, { deltaY: -5 })).toBe(true);
  expectRange((await view(page)).y, notch.y);
  await fit(page);

  await page.mouse.move(point.x, point.y);
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, 100);
  await page.keyboard.up('Shift');
  const offset = await view(page);
  await fit(page);
  await swipe(plot(page), point, 10, { deltaY: 10, shiftKey: true });
  const small = await view(page);
  expectRange(small.y, offset.y);
  expectRange(small.x, [0, 100]);
});

test('a pinch zooms X by its scale at the pointer, and Ctrl+wheel stays one step', async ({ page }) => {
  await openCsv(page);
  const start = await view(page);
  const point = pointAt(start.box, 0.25, 0.4);
  const anchor = (point.x - start.box.x) / start.box.width * 100;
  const zoomed = (scale: number) => [anchor - anchor / scale, anchor + (100 - anchor) / scale] as const;

  expect(await swipe(plot(page), point, 5, { deltaY: -10, ctrlKey: true })).toBe(true);
  expectRange((await view(page)).x, zoomed(Math.exp(0.5)), 2);
  await fit(page);

  await page.mouse.move(point.x, point.y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  expectRange((await view(page)).x, zoomed(1.08), 2);
  await fit(page);

  await swipe(plot(page), point, 1, { deltaY: -100 });
  const fixed = await view(page);
  expect(await safariPinch(plot(page), point, [1.25, 2], true)).toBe(true);
  const pinched = await view(page);
  expectRange(pinched.x, zoomed(2), 2);
  expectRange(pinched.y, fixed.y);
});

test('a sideways swipe pans X, a vertical one with wobble does not, and a swipe is one previous zoom', async ({ page }) => {
  await openCsv(page);
  const start = await view(page);
  const point = pointAt(start.box, 0.5, 0.4);

  // Nothing to pan at the fitted view, and the browser does not get the swipe.
  expect(await swipe(plot(page), point, 5, { deltaX: 40, deltaY: 1 })).toBe(true);
  const still = await view(page);
  expectRange(still.x, [0, 100]);
  expectRange(still.y, start.y);

  // Each pause ends a gesture for Previous zoom (500 ms).
  await page.waitForTimeout(200);
  await swipe(plot(page), point, 10, { deltaY: -10 });
  const scaled = await view(page);
  await page.waitForTimeout(600);
  await swipe(plot(page), point, 5, { deltaY: -20, ctrlKey: true });
  const zoomed = await view(page);
  await page.waitForTimeout(600);
  await swipe(plot(page), point, 10, { deltaX: zoomed.box.width / 40, deltaY: 1 });
  const panned = await view(page);
  const shift = span(zoomed.x) / 4;
  expectRange(panned.x, [zoomed.x[0] + shift, zoomed.x[1] + shift], 1);
  expectRange(panned.y, zoomed.y);

  await page.waitForTimeout(600);
  await swipe(plot(page), point, 10, { deltaY: -10, deltaX: 3 });
  const vertical = await view(page);
  expectRange(vertical.x, panned.x);
  expect(span(vertical.y)).toBeCloseTo(span(panned.y) / 1.08, 3);

  // One step back per gesture, however many events it had.
  for (const expected of [panned, zoomed, scaled, start]) {
    await page.keyboard.press('Backspace');
    const back = await view(page);
    expectRange(back.x, expected.x, 2);
    expectRange(back.y, expected.y, 2);
  }
});

test('the eye pane takes pinch, sideways swipe and fractional scroll', async ({ page }) => {
  await page.getByTestId('app-open-input').setInputFiles(resolve('tests/fixtures/eye-prbs7-nrz-noisy.csv'));
  await acceptImport(page);
  await addAnalysis(page, 'Eye diagram');
  const eye = page.getByTestId('eye-pane');
  await expect(eye).toHaveAttribute('data-eye-ready', 'true');
  const range = async (axis: 'x' | 'y') => {
    await settle(page);
    const [min = NaN, max = NaN] = (await eye.getAttribute(`data-eye-${axis}-range`) ?? '').split(',').map(Number);
    return [min, max] as const;
  };
  // EyePlot's margins: 57 px left of the plot and 34 px right of it.
  const plotWidth = await eye.evaluate(element => element.clientWidth - 91);
  const point = await centerOf(eye.locator('.eye-raster'));
  const fittedY = await range('y');

  await swipe(eye, point, 5, { deltaX: 40 });
  expectRange(await range('x'), [-0.5, 1.5]);

  await page.waitForTimeout(200);
  await swipe(eye, point, 10, { deltaY: -10 });
  expect(span(await range('y'))).toBeCloseTo(span(fittedY) / 1.08, 3);
  const scrolledY = await range('y');

  await swipe(eye, point, 4, { deltaY: -10, ctrlKey: true });
  const zoomed = await range('x');
  expect(span(zoomed)).toBeCloseTo(2 * Math.exp(-0.4), 3);

  await page.waitForTimeout(200);
  await swipe(eye, point, 5, { deltaX: plotWidth / 40, deltaY: 1 });
  const panned = await range('x');
  expectRange(panned, [zoomed[0] + span(zoomed) / 8, zoomed[1] + span(zoomed) / 8], 2);
  expectRange(await range('y'), scrolledY);

  expect(await safariPinch(eye, point, [0.8])).toBe(true);
  expect(span(await range('x'))).toBeCloseTo(span(zoomed) * 1.25, 3);
});

for (const type of ['Smith', 'Polar'] as const) {
  test(`${type}: a pinch zooms the plot by its scale`, async ({ page }) => {
    await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
    await expect(page.getByTestId('touchstone-cell-S11')).toBeVisible();
    await addPane(page);
    const pane = page.getByTestId('chart-pane-pane-2');
    await pane.locator('.ptp-tile').filter({ hasText: type }).click();
    await page.getByTestId('touchstone-cell-S11').click();
    const surface = pane.getByTestId(`${type.toLowerCase()}-plot`);
    const scaled = type === 'Smith' ? surface.getByTestId('smith-grid-z').locator('..') : surface.getByTestId('polar-viewport');
    await expect(surface.locator(`[data-testid^="${type.toLowerCase()}-trace-"] path`).first()).toBeAttached();
    const zoom = async () => {
      await settle(page);
      return Number(/scale\(([\d.e+-]+)/.exec(await scaled.getAttribute('transform') ?? '')?.[1]);
    };
    const fitted = await zoom();
    const point = await centerOf(surface);
    expect(await swipe(surface, point, 1, { deltaY: -20, ctrlKey: true })).toBe(true);
    expect(await zoom() / fitted).toBeCloseTo(Math.exp(0.2), 3);
    expect(await safariPinch(surface, point, [1.5])).toBe(true);
    expect(await zoom() / fitted).toBeCloseTo(Math.exp(0.2) * 1.5, 3);
    // A sideways swipe does nothing here, and does not leave the page.
    expect(await swipe(surface, point, 3, { deltaX: 40 })).toBe(true);
    expect(await zoom() / fitted).toBeCloseTo(Math.exp(0.2) * 1.5, 3);
  });
}

test('a plain drag on an empty spot leaves the chart where it is', async ({ page }) => {
  await openCsv(page);
  const start = await view(page);
  await swipe(plot(page), pointAt(start.box, 0.5, 0.4), 5, { deltaY: -10, ctrlKey: true });
  const zoomed = await view(page);
  const from = pointAt(zoomed.box, 0.5, 0.2);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y + 90, { steps: 6 });
  await page.mouse.up();
  const after = await view(page);
  expect(after.x).toEqual(zoomed.x);
  expect(after.y).toEqual(zoomed.y);
});

test('the footer uses trackpad words after a trackpad scroll and mouse words after a wheel', async ({ page }) => {
  await openCsv(page);
  const hints = page.getByTestId('footer-hints');
  await expect(hints).toContainText('Double-click fit');
  const wheel = (deltaY: number, wheelDeltaY: number) => plot(page).evaluate((element, sent) => {
    const event = new WheelEvent('wheel', { deltaY: sent.deltaY, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'wheelDeltaY', { value: sent.wheelDeltaY });
    element.dispatchEvent(event);
  }, { deltaY, wheelDeltaY });
  await wheel(6.45, -19);
  for (const text of ['Pinch zoom X', 'Swipe move X', 'Double-tap fit']) await expect(hints).toContainText(text);
  await wheel(100, -120);
  await expect(hints).toContainText('Double-click fit');
});
