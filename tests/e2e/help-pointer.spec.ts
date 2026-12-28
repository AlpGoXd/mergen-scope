import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';

test('an empty app points to Help until it has been opened, and then stays away', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  const line = page.getByTestId('help-pointer');
  const curve = page.getByTestId('help-pointer-curve');
  await expect(line).toBeVisible();
  await expect(curve).toBeVisible();
  const help = page.getByRole('button', { name: 'Help', exact: true });
  const lands = async () => {
    const icon = (await help.locator('svg').boundingBox())!;
    const end = await curve.locator('path').first().evaluate(path => { const p = (path as SVGPathElement).getPointAtLength(1e6); return [p.x, p.y]; });
    expect(end[0]).toBeCloseTo(icon.x + icon.width / 2, 0);
    expect(icon.y - end[1]!).toBeCloseTo(8, 0);
  };
  await lands();
  // It follows when the window changes, and never blocks what is under it.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(async () => { try { await lands(); return true; } catch { return false; } }).toBe(true);
  await expect(curve).toHaveCSS('pointer-events', 'none');

  // Clear of the row above it.
  const above = (await page.getByTestId('empty-open-folder').boundingBox())!;
  expect((await line.boundingBox())!.y - above.y - above.height).toBeGreaterThan(30);

  // Opening Help removes both for good, and the tiles stay where they are.
  const tile = page.locator('.ptp-tile').first();
  const before = await tile.boundingBox();
  await line.getByRole('button').click();
  await expect(page.getByTestId('help-sheet')).toBeVisible();
  await expect(line).toHaveCount(0);
  await expect(curve).toHaveCount(0);
  expect(await tile.boundingBox()).toEqual(before);
  await page.reload();
  await expect(tile).toBeVisible();
  await expect(line).toHaveCount(0);
});

test('opening a file hides the line too', async ({ page }) => {
  await page.goto('/app.html');
  const line = page.getByTestId('help-pointer');
  await expect(line).toBeVisible();
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await expect(page.locator('.lp-trace').first()).toBeVisible();
  await expect(line).toHaveCount(0);
});
