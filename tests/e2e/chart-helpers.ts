import type { Locator, Page } from '@playwright/test';

export type Domain = readonly [number, number];
export type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };

// The lines layer publishes the actual scale domains and the plot rectangle inside the SVG.
export async function plotView(page: Page, paneId = 'pane-1') {
  return page.getByTestId(`chart-plot-${paneId}`).getByTestId('lines-layer').evaluate(layer => {
    const svg = layer.closest('svg')?.getBoundingClientRect();
    const [left, top, width, height] = (layer.getAttribute('data-plot') ?? '').split(',').map(Number);
    const [xMin, xMax] = (layer.getAttribute('data-x-domain') ?? '').split(',').map(Number);
    const [yMin, yMax] = (layer.getAttribute('data-y-domain') ?? '').split(',').map(Number);
    if (!svg || left === undefined || top === undefined || !width || !height
      || xMin === undefined || xMax === undefined || yMin === undefined || yMax === undefined) {
      throw new Error('Chart plot geometry is unavailable');
    }
    return { box: { x: svg.x + left, y: svg.y + top, width, height }, x: [xMin, xMax] as const, y: [yMin, yMax] as const };
  });
}

export function pointAt(box: Box, xFraction: number, yFraction: number): Point {
  return { x: Math.round(box.x + box.width * xFraction), y: Math.round(box.y + box.height * yFraction) };
}

export async function centerOf(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Chart target has no bounding box');
  return pointAt(box, 0.5, 0.5);
}

export const span = ([min, max]: Domain) => max - min;

export async function dragZoomX(page: Page, box: Box, leftFraction: number, rightFraction: number) {
  const from = pointAt(box, leftFraction, 0.5);
  const to = pointAt(box, rightFraction, 0.5);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  return { from, to };
}

export async function armTool(page: Page, group: string, tool: string) {
  const chip = page.getByRole('button', { name: group, exact: true });
  if (await chip.getAttribute('aria-pressed') !== 'true') await chip.click();
  await page.getByRole('button', { name: tool, exact: true }).click();
}
