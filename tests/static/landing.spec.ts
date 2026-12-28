import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const ORIGIN = `http://127.0.0.1:${process.env.PW_STATIC_PORT ?? 4173}`;
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };

function watchOrigins(page: Page) {
  const external: string[] = [];
  page.on('request', request => { const url = new URL(request.url()); if (url.protocol.startsWith('http') && url.origin !== ORIGIN) external.push(request.url()); });
  return external;
}

const visiblePoster = (page: Page) => page.locator('.poster:visible');
const posterFile = (page: Page) => visiblePoster(page).evaluate((img: HTMLImageElement) => img.currentSrc.split('?')[0]?.split('/').pop());

test('at 1440 wide the landing shows a live example on the first screen, without the bars of the app', async ({ page }) => {
  const external = watchOrigins(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await expect(visiblePoster(page)).toHaveCount(1);
  expect(await posterFile(page)).toBe('demo-vna-light.webp');
  expect((await visiblePoster(page).boundingBox())!.y).toBeLessThan(500);
  const stage = page.locator('[data-stage]');
  await expect(stage).toHaveClass(/is-live/, { timeout: 15_000 });
  const app = page.frameLocator('[data-stage] iframe');
  await expect(app.locator('.topbar')).toBeHidden();
  await expect(app.locator('.footer-bar')).toBeHidden();
  const picture = (await visiblePoster(page).boundingBox())!;
  const frame = (await stage.locator('iframe').boundingBox())!;
  for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(frame[side] - picture[side]), side).toBeLessThan(1.5);
  // The wheel over a plot scrolls the page and leaves the plot as it was.
  const ticks = app.getByTestId('chart-plot-pane-1').locator('.recharts-yAxis');
  const before = await ticks.first().textContent();
  await page.mouse.move(frame.x + frame.width / 2, frame.y + 150);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(200);
  expect(await ticks.first().textContent()).toBe(before);
  await expect(page.getByRole('link', { name: 'Open the app' }).first()).toHaveAttribute('href', 'app.html');

  const tikz = page.locator('.tex');
  await expect(tikz).toContainText('\\begin{tikzpicture}');
  await expect(tikz).toContainText('\\addplot');
  await expect(tikz).toContainText('\\end{tikzpicture}');
  await expect(page.locator('[data-version]')).toHaveText([`v${version}`]);
  const svg = page.locator('#export .paper img');
  await svg.scrollIntoViewIfNeeded();
  await svg.evaluate(async (img: HTMLImageElement) => img.decode());
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  expect(external).toEqual([]);
});

test('at 390 wide the landing offers phone pictures and a folded menu, without horizontal scroll', async ({ page }) => {
  const external = watchOrigins(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => posterFile(page)).toBe('demo-vna-dark-phone.webp');
  await page.locator('[data-demo-tab="eye"]').click();
  await expect.poll(() => posterFile(page)).toBe('demo-eye-dark-phone.webp');
  await expect(page.getByRole('link', { name: 'See examples' })).toHaveAttribute('href', '#examples');

  const menu = page.getByRole('button', { name: 'Menu' });
  const files = page.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'Files' });
  await expect(files).toBeHidden();
  await menu.click();
  await expect(files).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(files).toBeHidden();
  await expect(menu).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(external).toEqual([]);
});

test('the theme follows the system until it is switched, then the pictures follow the switch', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  // A visit must not store a theme nobody chose: the app reads the same key.
  expect(await page.evaluate(() => localStorage.getItem('mergen-theme-preference'))).toBeNull();
  await page.locator('[data-theme-switch]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => localStorage.getItem('mergen-theme-preference'))).toBe('dark');
  await expect.poll(() => posterFile(page)).toBe('demo-vna-dark.webp');
  await expect(page.locator('[data-stage]')).toHaveClass(/is-live/, { timeout: 15_000 });
  await expect(page.frameLocator('[data-stage] iframe').getByTestId('app-root')).toHaveClass(/theme-dark/);
});

for (const demo of ['vna', 'eye', 's-matrix', 'spectrum', 'scope', 'antenna']) {
  test(`the ${demo} example has its picture, goes live once drawn and opens in the app`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    const tab = page.locator(`[data-demo-tab="${demo}"]`);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[role="tab"][aria-selected="true"]')).toHaveCount(1);
    await expect(page.locator('[role="tabpanel"]:visible')).toHaveAttribute('id', `panel-${demo}`);
    await expect.poll(() => posterFile(page)).toBe(`demo-${demo}-light.webp`);
    await expect(page.locator('[data-stage] iframe')).toHaveAttribute('src', `app.html?demo=${demo}&embed=1`);
    // Under the script's own 20 s limit, after which it keeps the picture.
    await expect(page.locator('[data-stage]')).toHaveClass(/is-live/, { timeout: 15_000 });
    await page.locator(`#panel-${demo}`).getByRole('link', { name: 'Open this example in the app' }).click();
    await expect(page).toHaveURL(new RegExp(`/app\\.html\\?demo=${demo}$`));
    await expect(page.locator('.recharts-line, .polar-pane svg').first()).toBeAttached();
  });
}

test('the live device picture moves, and stands still for visitors who asked for less motion', async ({ page }) => {
  const picture = page.locator('.device img');
  const file = () => picture.evaluate((img: HTMLImageElement) => img.currentSrc.split('?')[0]?.split('/').pop());
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await page.goto('/');
  await picture.scrollIntoViewIfNeeded();
  await expect.poll(file).toBe('live-device-light-moving.webp');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await expect.poll(file).toBe('live-device-dark.webp');
});

test('a live example is read-only: it reads values, but clicks, drags and right-clicks change nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1150 });
  await page.goto('/');
  await expect(page.locator('[data-stage]')).toHaveClass(/is-live/, { timeout: 15_000 });
  const app = page.frameLocator('[data-stage] iframe');
  await expect(app.locator('.ph button:visible:not(.ph-scale), .smith-pane button:visible')).toHaveCount(0);
  const labels = () => app.locator('.recharts-cartesian-axis-tick-value').allTextContents();
  const before = await labels();
  const box = (await app.getByTestId('chart-plot-pane-1').boundingBox())!;
  const at = (x: number, y: number) => [box.x + box.width * x, box.y + box.height * y] as const;
  for (const button of ['left', 'right'] as const) {
    await page.mouse.move(...at(0.3, 0.3));
    await page.mouse.down({ button });
    await page.mouse.move(...at(0.6, 0.6), { steps: 5 });
    await page.mouse.up({ button });
  }
  await page.mouse.dblclick(...at(0.5, 0.5));
  await app.locator('.ph-scale').first().click();
  await expect(app.locator('[role="menu"], [role="dialog"], .ui-popover')).toHaveCount(0);
  expect(await labels()).toEqual(before);
  await page.mouse.move(...at(0.45, 0.4));
  await expect(app.getByText(/GHz/).filter({ visible: true }).first()).toBeVisible();
});

test('a file dragged over the page or an example is refused, with the way to open it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1150 });
  await page.goto('/');
  await expect(page.locator('[data-stage]')).toHaveClass(/is-live/, { timeout: 15_000 });
  const note = page.getByRole('alert');
  const app = page.frameLocator('[data-stage] iframe');
  for (const target of [page.locator('h1'), app.getByTestId('chart-plot-pane-1')]) {
    await expect(note).toBeHidden();
    const refused = await target.evaluate(node => ['dragenter', 'dragover', 'drop'].map(type => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['time,v\n0,0\n1,1\n'], 'mine.csv', { type: 'text/csv' }));
      const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    }));
    expect(refused).toEqual([true, true, true]);
    await expect(note).toContainText('Open the app, then drop your file there.');
    await expect(note.getByRole('link', { name: 'Open the app' })).toHaveAttribute('href', 'app.html');
    await expect(app.getByRole('dialog')).toHaveCount(0);
    await note.getByRole('button', { name: 'Close' }).click();
  }
});

test('arrow keys move through the demos', async ({ page }) => {
  await page.goto('/');
  await page.locator('[data-demo-tab="vna"]').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('[data-demo-tab="antenna"]')).toBeFocused();
  await expect(page.locator('#panel-antenna')).toBeVisible();
  await page.keyboard.press('Home');
  await expect(page.locator('#panel-vna')).toBeVisible();
});

test('the landing uses content-versioned URLs for its cacheable assets', async ({ page }) => {
  await page.goto('/');
  const assets = await page.locator(
    'link[href^="landing-assets/landing.css"], script[src^="landing-assets/landing.js"], img[src^="landing-assets/img/"], source[srcset^="landing-assets/img/"], [data-tex]',
  ).evaluateAll(nodes => nodes.map(node => node.getAttribute('src') ?? node.getAttribute('srcset') ?? node.getAttribute('href') ?? node.getAttribute('data-tex')!));
  expect(assets).toHaveLength(32);
  for (const asset of assets) {
    const url = new URL(asset, ORIGIN);
    const contents = readFileSync(new URL(`../../dist${url.pathname}`, import.meta.url));
    const revision = createHash('sha256').update(contents).digest('hex').slice(0, 12);
    expect(url.searchParams.get('v'), url.pathname).toBe(revision);
  }
});


test('structured FAQ matches the visible questions and answers', async ({ page }) => {
  await page.goto('/');
  const blocks = await page.locator('head script[type="application/ld+json"]').allTextContents();
  expect(blocks).toHaveLength(3);
  const structured = blocks.map(block => JSON.parse(block) as { '@type': string; mainEntity?: { name: string; acceptedAnswer: { text: string } }[] });
  const faq = structured.find(block => block['@type'] === 'FAQPage');
  expect(faq?.mainEntity).toBeDefined();
  const visible = await page.locator('#faq details').evaluateAll(items => items.map(item => ({
    name: item.querySelector('h3')?.textContent?.trim(),
    answer: item.querySelector('p')?.textContent?.trim(),
  })));
  expect(visible.length).toBe(4);
  expect(visible).toEqual(faq?.mainEntity?.map(item => ({ name: item.name, answer: item.acceptedAnswer.text })));
});

test('serves llms.txt and llms-full.txt', async ({ request }) => {
  const summary = await request.get('/llms.txt');
  expect(summary.status()).toBe(200);
  expect(await summary.text()).toMatch(/^# Mergen Scope(?:\r?\n|$)/);

  const full = await request.get('/llms-full.txt');
  expect(full.status()).toBe(200);
  const fullText = await full.text();
  expect(fullText).toMatch(/^# Mergen Scope/);
  expect(fullText).toContain('Rohde & Schwarz');
  expect(fullText).toContain('Touchstone');
  expect(fullText).toContain('spectrum analyzer');

  const indexNowKey = process.env.INDEXNOW_KEY?.trim();
  if (indexNowKey) {
    const keyResp = await request.get(`/${indexNowKey}.txt`);
    expect(keyResp.status()).toBe(200);
    expect((await keyResp.text()).trim()).toBe(indexNowKey);
  }
});

test('internal landing links resolve', async ({ page, request }) => {
  const links = new Set<string>();
  for (const path of ['/']) {
    await page.goto(path);
    const urls = await page.locator('a[href]').evaluateAll(nodes => nodes.map(node => (node as HTMLAnchorElement).href));
    for (const href of urls) {
      const url = new URL(href);
      if (url.origin === ORIGIN) { url.hash = ''; links.add(url.href); }
    }
  }
  for (const url of links) {
    const response = await request.get(url);
    expect(response.status(), url).toBeLessThan(400);
  }
});
