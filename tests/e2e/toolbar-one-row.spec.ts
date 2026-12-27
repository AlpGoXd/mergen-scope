import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { resolve } from 'node:path';
import { enableSimulatedVnaPlugin } from './device-helpers';

async function waitForToolGroups(page: Page) {
  await page.locator('.tool-groups').evaluate(async groups => {
    await document.fonts.ready;
    await Promise.allSettled(groups.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
}

async function openApp(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  for (const name of ['Mark', 'Search', 'Pane']) {
    const chip = page.getByRole('button', { name, exact: true });
    if (await chip.getAttribute('aria-expanded') !== 'true') await chip.click();
    await expect(chip).toHaveAttribute('aria-expanded', 'true');
    await waitForToolGroups(page);
  }
  await page.mouse.move(0, 0); // off the last label cell, so it has no hover tint
  await waitForToolGroups(page);
}

const rows = (page: Page) => page.locator('.tool-zone').evaluateAll(zones => new Set(zones.map(zone => Math.round(zone.getBoundingClientRect().y))).size);

const probeStyle = (page: Page, property: string, value: string) => page.evaluate(([prop, val]) => { const span = document.createElement('span'); span.style.setProperty(prop, val); document.body.appendChild(span); const out = getComputedStyle(span).getPropertyValue(prop); span.remove(); return out; }, [property, value] as const);
async function expectPaint(target: Locator, fill: string, line: string, ink: string) {
  const page = target.page();
  for (const [property, value] of [['background-color', fill], ['border-top-color', line], ['color', ink]] as const) {
    await expect(target).toHaveCSS(property, await probeStyle(page, property, value));
  }
}

// Fill and text colour only: the left edge of a cell is a divider, so a cell has no full border to compare.
async function expectFill(target: Locator, fill: string, ink: string) {
  const page = target.page();
  await expect(target).toHaveCSS('background-color', await probeStyle(page, 'background-color', fill));
  await expect(target).toHaveCSS('color', await probeStyle(page, 'color', ink));
}

// The hover tint of a tool cell and of the group's label cell.
const toolHover = (page: Page) => probeStyle(page, 'background-color', 'color-mix(in oklch, var(--on-fill) 55%, var(--raised))');
const labelTint = (page: Page) => probeStyle(page, 'background-color', 'color-mix(in oklch, var(--on-fill) 60%, var(--raised))');
const labelHover = (page: Page) => probeStyle(page, 'background-color', 'color-mix(in oklch, var(--on-fill) 85%, var(--raised))');

test('each open group is one joined strip: control height, one 1 px border, 7 px corners, the raised surface, centred in the row; the label cell then the tools as square cells with no gaps', async ({ page }) => {
  await openApp(page, 2048);
  await expect.poll(() => rows(page)).toBe(1);
  const report = await page.locator('.tool-zone.is-open').evaluateAll(zones => zones.map((zone, index) => {
    const box = (el: Element) => el.getBoundingClientRect();
    const probe = (property: string, value: string) => { const span = document.createElement('span'); span.style.setProperty(property, value); document.body.appendChild(span); const out = getComputedStyle(span).getPropertyValue(property); span.remove(); return out; };
    const id = /tool-zone--(\w+)/.exec(zone.className)![1]!;
    const root = getComputedStyle(document.documentElement);
    const zoneBox = box(zone), name = zone.querySelector('.tool-zone__chip')!, nameBox = box(name), nameStyle = getComputedStyle(name);
    const tools = Array.from(zone.querySelectorAll('.tool-zone__tools .zone-tool')).map(box);
    const style = getComputedStyle(zone), next = zones[index + 1], bar = zone.parentElement!.parentElement!;
    const barBox = box(bar), content = barBox.height - parseFloat(getComputedStyle(bar).borderBottomWidth);
    const mid = (rect: DOMRect) => rect.top + rect.height / 2;
    return {
      id, control: parseFloat(root.getPropertyValue('--control-height')), row: parseFloat(root.getPropertyValue('--top-row-height')), height: zoneBox.height,
      // Centred in the row, with the same space above and below, and it fits.
      above: zoneBox.top - barBox.top, below: barBox.top + content - zoneBox.bottom, content,
      // One 1 px border in the strong border colour, 7 px corners, the raised surface, clipped, no shadow, no padding or margin animation.
      radius: style.borderTopLeftRadius + style.borderBottomRightRadius, border: style.borderTopWidth + ' ' + style.borderTopStyle, padding: style.padding, marginLeft: style.marginLeft, overflow: style.overflow, shadow: style.boxShadow,
      borderColour: style.borderTopColor === probe('border-top-color', 'var(--border-strong)'),
      bg: style.backgroundColor === probe('background-color', 'var(--raised)'),
      inside: nameBox.left >= zoneBox.left && tools.every(tool => tool.right <= zoneBox.right + 0.01),
      centred: [nameBox, ...tools].every(rect => Math.abs(mid(rect) - mid(zoneBox)) <= 0.5),
      // Joined cells: the first tool starts where the label cell ends, and each tool where the previous one ends.
      labelToFirst: Math.round((tools[0]?.left ?? 0) - nameBox.right), toolGaps: tools.slice(1).map((tool, i) => Math.round(tool.left - tools[i]!.right)), toolHeights: tools.map(tool => tool.height),
      lastToEdge: Math.round(zoneBox.right - tools[tools.length - 1]!.right), firstToEdge: Math.round(nameBox.left - zoneBox.left), toNext: next ? Math.round(box(next).left - zoneBox.right) : null,
      gapSpans: zone.querySelectorAll('.tool-zone__gap').length,
      // The label cell: inside the border, no border or radius of its own, uppercase, letter-spaced, semibold, at the caption size.
      name: {
        height: nameBox.height, radius: nameStyle.borderTopLeftRadius, weight: nameStyle.fontWeight, borderWidth: nameStyle.borderTopWidth, transform: nameStyle.textTransform,
        spacing: parseFloat(nameStyle.letterSpacing) / parseFloat(nameStyle.fontSize), size: parseFloat(nameStyle.fontSize), caption: parseFloat(root.getPropertyValue('--font-caption')),
        background: nameStyle.backgroundColor === probe('background-color', 'color-mix(in oklch, var(--on-fill) 60%, var(--raised))'), text: nameStyle.color === probe('color', 'var(--on-ink)'),
        expanded: name.getAttribute('aria-expanded'),
      },
    };
  }));
  expect(report).toHaveLength(3);
  for (const zone of report) {
    expect(zone, zone.id).toMatchObject({ height: zone.control, radius: '7px7px', border: '1px solid', padding: '0px', marginLeft: '0px', overflow: 'hidden', shadow: 'none', borderColour: true, bg: true, inside: true, centred: true, labelToFirst: 0, lastToEdge: 1, firstToEdge: 1, gapSpans: 0 });
    // As tall as a closed chip, centred: the same room above and below, and it fits inside the row.
    expect(zone.above, zone.id).toBe((zone.row - zone.height) / 2);
    expect(zone.below, zone.id).toBe(zone.above);
    expect(zone.height, zone.id).toBeLessThanOrEqual(zone.row);
    expect(zone.above + zone.height + zone.below, zone.id).toBe(zone.content);
    // No gaps inside a group: every tool starts where the previous one ends.
    expect(zone.toolGaps.every(gap => gap === 0), zone.id).toBe(true);
    // Every cell fills the strip inside its 1 px border.
    expect(zone.toolHeights.every(height => height === zone.control - 2), zone.id).toBe(true);
    // 10 px between groups: nothing of the strip is taken back before the label cell any more.
    if (zone.toNext !== null) expect(zone.toNext, zone.id).toBe(10);
    expect(zone.name, zone.id).toMatchObject({ height: zone.control - 2, radius: '0px', weight: '600', borderWidth: '0px', transform: 'uppercase', background: true, text: true, expanded: 'true' });
    expect(zone.name.spacing, zone.id).toBeCloseTo(0.08, 2);
    expect(zone.name.size, zone.id).toBe(zone.name.caption);
  }
});

const openZones = (page: Page) => page.locator('.tool-zone.is-open').evaluateAll(zones => zones.map(zone => (zone as HTMLElement).dataset['zone']));

test('the bar stays one row: opening a group folds the one used longest ago, and it comes back when there is room', async ({ page }) => {
  await openApp(page, 1440);
  // Opened last, Pane stays; Search folds and Mark still fits beside it.
  await expect.poll(() => openZones(page)).toEqual(['marker', 'pane']);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect.poll(() => openZones(page)).toEqual(['marker', 'search']);
  const bar = () => page.evaluate(() => { const top = document.querySelector('.topbar')!; const row = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--top-row-height')); return { rows: Math.round((top.clientHeight) / row), overflow: top.scrollWidth - top.clientWidth }; });
  for (const width of [1920, 1600, 1440, 1280, 1100, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await waitForToolGroups(page);
    expect(await bar(), `${width} px`).toEqual({ rows: 1, overflow: 0 });
    expect(await rows(page), `${width} px`).toBe(1);
    const apart = await page.evaluate(() => document.querySelector('.topbar-analysis')!.getBoundingClientRect().left - document.querySelector('.tool-zone--pane')!.getBoundingClientRect().right);
    expect(apart, `${width} px`).toBeGreaterThanOrEqual(8);
  }
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect.poll(() => openZones(page)).toEqual(['marker', 'search', 'pane']);
  // A group the user closes stays closed, whatever the width.
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect.poll(() => openZones(page)).toEqual(['marker', 'pane']);
});

test('a web font that loads late does not leave a group folded, and a placed marker folds nothing', async ({ page }) => {
  await page.route(/\.woff2?(\?|$)/, async route => { await new Promise(resolve => setTimeout(resolve, 1500)); await route.continue(); });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/app.html');
  await expect.poll(() => openZones(page)).toEqual(['marker', 'pane']);
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
  const vLine = page.getByRole('button', { name: 'V-Line', exact: true });
  const before = await vLine.boundingBox();
  await page.getByRole('button', { name: 'New Marker', exact: true }).click();
  await page.getByTestId('chart-plot-pane-1').click();
  await expect(page.locator('.lp-marker')).toHaveCount(1);
  expect(await vLine.boundingBox()).toEqual(before);
  expect(await openZones(page)).toEqual(['marker', 'pane']);
});

test('Mark and Pane are open at first and Search is folded, also at 1280 px', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/app.html');
  await expect.poll(() => openZones(page)).toEqual(['marker', 'pane']);
});

test('a group never runs past the bar: in a window narrower than a group, it is capped and its tools scroll inside it', async ({ page }) => {
  // 400 px: narrower than the widest open group (Pane, about 440 px since the 8 px cell padding).
  await openApp(page, 400);
  const report = await page.evaluate(() => {
    const bar = document.querySelector('.topbar')!.getBoundingClientRect();
    return Array.from(document.querySelectorAll('.tool-zone.is-open')).map(zone => { const rect = zone.getBoundingClientRect(); const clip = zone.querySelector('.tool-zone__clip')!; return { inside: rect.left >= bar.left && rect.right <= bar.right, scrolls: clip.scrollWidth > clip.clientWidth, overflow: getComputedStyle(clip).overflowX }; });
  });
  expect(report.every(zone => zone.inside), JSON.stringify(report)).toBe(true);
  expect(report.some(zone => zone.scrolls)).toBe(true);
  expect(report.every(zone => zone.overflow === 'auto')).toBe(true);
});
test('all three open groups fit at 1920 px (normal and high contrast) and at 1707 px in compact size (150 % scaling), also while a device is connected', async ({ page }) => {
  await enableSimulatedVnaPlugin(page);
  for (const [width, size] of [[1920, null], [1707, 'compact']] as const) {
    await openApp(page, width);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('menuitem', { name: /Simulated VNA/ }).click();
    await expect(page.getByRole('button', { name: 'Connect, Simulated VNA', exact: true })).toBeVisible();
    for (const contrast of [null, 'high'] as const) {
      await page.evaluate(([s, c]) => {
        const root = document.documentElement;
        if (s) root.dataset['size'] = s; else delete root.dataset['size'];
        if (c) root.dataset['contrast'] = c; else delete root.dataset['contrast'];
      }, [size, contrast] as const);
      await waitForToolGroups(page);
      await expect.poll(() => openZones(page), `${width} px, size ${size ?? 'comfortable'}, contrast ${contrast ?? 'normal'}`).toEqual(['marker', 'search', 'pane']);
    }
  }
});

test('the toolbar has no trace picker, and a group label cell keeps the same box closed and open', async ({ page }) => {
  await openApp(page, 2048);
  await expect(page.locator('.topbar select')).toHaveCount(0);

  const chip = page.getByRole('button', { name: 'Pane', exact: true });
  // The label cell keeps the SAME box closed and open: same size and position, padding, text size, colours, label cell
  // and chevron box; only the chevron flips. Its width does not change either.
  const read = () => chip.evaluate(el => {
    const rect = (node: Element) => { const box = node.getBoundingClientRect(); return [box.x, box.y, box.width, box.height]; };
    const style = getComputedStyle(el), chevron = el.querySelector('svg')!;
    return {
      box: rect(el), label: rect(el.querySelector('.tool-zone__label')!), chevron: rect(chevron), padding: style.padding, fontSize: style.fontSize, borderWidth: style.borderTopWidth, radius: style.borderTopLeftRadius,
      weight: style.fontWeight, background: style.backgroundColor, border: style.borderTopColor, color: style.color, flipped: getComputedStyle(chevron).transform !== 'none', expanded: el.getAttribute('aria-expanded'), name: el.getAttribute('aria-label') ?? el.textContent,
    };
  });
  const token = (name: string) => page.evaluate(variable => getComputedStyle(document.documentElement).getPropertyValue(variable).trim(), name);
  const control = parseFloat(await token('--control-height'));
  const open = await read();
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  await waitForToolGroups(page);
  // Move the pointer off the cell so the closed read is not its hover tint.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(200); // the 120 ms hover fade
  const closed = await read();
  expect(open.box[3]).toBe(control - 2);
  expect(closed).toMatchObject({ box: open.box, label: open.label, chevron: open.chevron, padding: open.padding, fontSize: open.fontSize, borderWidth: '0px', radius: '0px', weight: '600', background: open.background, color: open.color });
  // The label cell is a plain cell of the strip (no radius, no border) in theme ink on the selection tint, open or closed.
  expect(open).toMatchObject({ flipped: true, expanded: 'true' });
  expect(closed).toMatchObject({ flipped: false, expanded: 'false' });
  expect(open.background).toBe(await labelTint(page));
  expect(open.color).toBe(await probeStyle(page, 'color', 'var(--on-ink)'));
  // The accessible name is still just the label (the hidden semibold copy is aria-hidden).
  await expect(chip).toHaveAccessibleName('Pane');
});

test('Left and Analysis are panel toggles with their icon, and the wordmark is semibold', async ({ page }) => {
  await openApp(page, 1024);
  const left = page.getByRole('button', { name: 'Left', exact: true });
  const analysis = page.getByRole('button', { name: 'Analysis', exact: true });
  const group = page.getByRole('button', { name: 'Pane', exact: true });
  await group.click();
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  for (const [button, path] of [[left, 'M3 4h18v16H3zM9 4v16'], [analysis, 'M3 4h18v16H3zM15 4v16']] as const) {
    const icon = button.locator('svg');
    await expect(icon).toHaveAttribute('aria-hidden', 'true');
    await expect(icon.locator('path')).toHaveAttribute('d', path);
    expect(await icon.evaluate(el => { const style = getComputedStyle(el); return [el.getBoundingClientRect().width, style.strokeWidth, style.strokeLinecap, style.strokeLinejoin]; })).toEqual([13, '1.75px', 'round', 'round']);
    // The text stays visible at 1024 px, 5 px after the icon, and the chip is as tall as a (closed) group strip.
    const [iconBox, textGap, height] = await button.evaluate(el => { const svg = el.querySelector('svg')!.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(el.lastChild!); return [svg.right, Math.round(range.getBoundingClientRect().left - svg.right), el.getBoundingClientRect().height]; });
    expect(iconBox).toBeGreaterThan(0);
    expect(textGap).toBe(5);
    expect(height).toBe((await page.locator('.tool-zone--pane').boundingBox())?.height);
  }
  // Active panel toggles share the theme selection colours.
  await expect(analysis).toHaveAttribute('aria-pressed', 'false');
  await expect(analysis).toHaveCSS('color', await probeStyle(page, 'color', 'var(--text)'));
  await analysis.click();
  for (const button of [left, analysis]) {
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(0, 0);
    await expectPaint(button, 'var(--on-fill)', 'var(--on-line)', 'var(--on-ink)');
    await button.hover();
    await expectPaint(button, 'var(--on-fill)', 'var(--on-line)', 'var(--on-ink)');
  }

  await page.setViewportSize({ width: 1600, height: 900 }); // narrow windows drop the name
  // Wordmark: semibold, accent "Scope", logo centred on the text.
  const brand = page.getByText('Mergen', { exact: false }).first();
  expect(await brand.evaluate(el => { const wrap = el.closest('span[style*="font-weight"]')!; const style = getComputedStyle(wrap); const logo = wrap.querySelector('svg')!.getBoundingClientRect(), text = wrap.lastElementChild!.getBoundingClientRect(); return { weight: style.fontWeight, centred: Math.abs((logo.top + logo.height / 2) - (text.top + text.height / 2)) <= 1 }; })).toEqual({ weight: '600', centred: true });
});

test('every tool in an open strip is the same square cell (no radius, only a 1 px divider on its left edge, 8 px padding), flat at rest, and the split button is two adjacent cells', async ({ page }) => {
  await openApp(page, 2048);
  const read = () => page.locator('.tool-zone.is-open .zone-tool').evaluateAll(tools => {
    const root = getComputedStyle(document.documentElement);
    return {
      cell: parseFloat(root.getPropertyValue('--control-height')) - 2,
      tools: tools.map(tool => {
        const style = getComputedStyle(tool), box = tool.getBoundingClientRect();
        return { name: tool.textContent!.trim().slice(0, 14), height: box.height, radius: style.borderTopLeftRadius, top: style.borderTopWidth, left: style.borderLeftWidth, style: style.borderLeftStyle, others: [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle].join(' '), padding: style.padding, size: style.fontSize, line: style.lineHeight, sizing: style.boxSizing, bg: style.backgroundColor };
      }),
    };
  });
  const idle = await read();
  expect(idle.tools.length).toBe(14); // Mark 4 (+ Marker, caret, V line, H line) + Search 5 + Pane 5 (Edit layout, Grid, Focus, Fit all, Link X)
  for (const tool of idle.tools) {
    expect(tool, tool.name).toMatchObject({ height: idle.cell, radius: '0px', top: '0px', left: '1px', style: 'solid', others: 'none none none', padding: '0px 8px', size: '13px', line: '18px', sizing: 'border-box' });
  }
  // Plain buttons, the Edit layout button, Dir and both split button parts are all flat: no fill at rest, the strip's surface shows.
  expect([...new Set(idle.tools.map(tool => tool.bg))]).toEqual(['rgba(0, 0, 0, 0)']);
  // The divider is the plain --border colour.
  const divider = await probeStyle(page, 'border-left-color', 'var(--border)');
  expect(await page.locator('.tool-zone.is-open .zone-tool').evaluateAll(tools => [...new Set(tools.map(tool => getComputedStyle(tool).borderLeftColor))])).toEqual([divider]);

  // The split button is two adjacent cells with no box of its own.
  expect(await page.locator('.split-btn > *').evaluateAll(parts => parts.map(part => { const style = getComputedStyle(part); return [style.borderTopLeftRadius, style.borderTopWidth, style.borderLeftWidth]; }))).toEqual([['0px', '0px', '1px'], ['0px', '0px', '1px']]);
  expect(await page.locator('.split-btn').evaluate(el => { const style = getComputedStyle(el); return [style.borderTopWidth, style.borderLeftWidth, style.borderTopLeftRadius, style.boxShadow]; })).toEqual(['0px', '0px', '0px', 'none']);
  await expect(page.locator('.tool-zone .ui-select')).toHaveCount(0);

  // Hover lays the selection tint on plain buttons and both split button parts alike; the divider stays.
  const hover = await toolHover(page);
  for (const target of [page.getByRole('button', { name: 'Peak', exact: true }), page.locator('.split-btn__main'), page.locator('.split-btn__more')]) {
    await target.hover();
    await expect.poll(() => target.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(hover);
    expect(await target.evaluate(el => getComputedStyle(el).borderLeftColor)).toBe(divider);
  }

  // Armed tools keep the same shape, only the fill changes.
  const shape = (state: typeof idle) => state.tools.map(tool => [tool.height, tool.radius, tool.top, tool.left]);
  await page.getByRole('button', { name: 'New Marker', exact: true }).click();
  expect(shape(await read())).toEqual(shape(idle));
  await page.getByRole('button', { name: 'V-Line', exact: true }).click();
  expect(shape(await read())).toEqual(shape(idle));

  // The group's label lines up with the tools' text: the same vertical centre (the label is one px smaller than the caption size).
  const alignment = await page.locator('.tool-zone.is-open').evaluateAll(zones => zones.map(zone => {
    const mid = (el: Element) => { const range = document.createRange(); range.selectNodeContents(el); const box = range.getBoundingClientRect(); return box.top + box.height / 2; };
    const chip = zone.querySelector('.tool-zone__chip')!, first = zone.querySelector('.tool-zone__tools .zone-tool')!;
    const label = first.querySelector('.split-btn__main') ?? first;
    // Measure the first text, not a leading icon (Edit layout starts with one).
    const firstText = (el: Element): Node => { const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: node => node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP }); return walker.nextNode() ?? el; };
    return { chip: mid(chip.querySelector('.tool-zone__label > span')!.firstChild!), tool: mid(firstText(label)), smaller: parseFloat(getComputedStyle(chip).fontSize) < parseFloat(getComputedStyle(label).fontSize) };
  }));
  for (const zone of alignment) { expect(Math.abs(zone.chip - zone.tool)).toBeLessThanOrEqual(1); expect(zone.smaller).toBe(true); }
});

test('every part of the bar shares one centre line', async ({ page }) => {
  await openApp(page, 1440);
  const mids = await page.locator('.topbar').evaluate(bar => Array.from(bar.querySelectorAll('.topbar-brand, .ui-btn:not(.zone-tool), .tool-zone, [data-testid="topbar-groups-divider"]')).map(el => { const box = el.getBoundingClientRect(); return box.top + box.height / 2; }));
  expect(Math.max(...mids) - Math.min(...mids)).toBeLessThanOrEqual(0.5);
});
test('top-bar buttons use 8 px, the strip 7 px, the cells inside it none, selects the control radius; text inputs keep the input radius', async ({ page }) => {
  await openApp(page, 2048);
  const token = (name: string) => page.evaluate(variable => getComputedStyle(document.documentElement).getPropertyValue(variable).trim(), name);
  const radius = (selector: string) => page.locator(selector).first().evaluate(el => getComputedStyle(el).borderTopLeftRadius);
  await page.getByTestId('chart-pane-pane-1').getByTitle('Pane settings').click();
  const select = page.getByLabel('Grid line style');
  await expect(select).toBeVisible();
  const control = await token('--radius-control');
  expect(control).toBe('6px');
  // Outside the top bar, selects use the control radius.
  expect(await select.evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe(control);
  // Top bar: the other buttons 8 px.
  for (const name of ['Left', 'Open', 'Connect', 'Save', 'Export', 'Plugins', 'Analysis']) {
    expect(await page.locator('.topbar').getByRole('button', { name, exact: true }).first().evaluate(el => getComputedStyle(el).borderTopLeftRadius), name).toBe('8px');
  }
  // The group's label cell and every cell inside an open strip have no radius of their own: the strip clips them.
  for (const name of ['Mark', 'Search', 'Pane']) {
    expect(await page.locator('.topbar').getByRole('button', { name, exact: true }).first().evaluate(el => getComputedStyle(el).borderTopLeftRadius), name).toBe('0px');
  }
  expect(await page.getByRole('button', { name: 'Peak', exact: true }).evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe('0px');
  expect(await radius('.split-btn__main')).toBe('0px');
  // The strip itself is 7 px.
  expect(await radius('.tool-zone.is-open')).toBe('7px');
  // Text inputs keep the input radius.
  expect(await radius('.pset-num')).toBe(await token('--radius-input'));
  expect(control).not.toBe(await token('--radius-input'));
});

test('Dir is a normal tool cell with a text label that flips the direction Next peak and Next min search in', async ({ page }) => {
  await openApp(page, 2048);
  const dir = page.getByRole('button', { name: /^Dir L/ });
  const peak = page.getByRole('button', { name: 'Peak', exact: true });
  await expect(dir).toHaveCount(1);
  // Same label, same tooltip, same accessible name as before.
  await expect(dir).toHaveText('Dir L → R');
  await expect(dir).toHaveAccessibleName('Dir L → R');
  await expect(dir).toHaveAttribute('title', 'Change search direction');
  // The same look as every other tool: .ui-btn.is-small, flat (no fill), no radius, only the 1 px left divider, the
  // shared padding; no dashed border and no special colour.
  const look = (button: typeof dir) => button.evaluate(el => {
    const style = getComputedStyle(el);
    return { small: el.classList.contains('ui-btn') && el.classList.contains('is-small'), height: el.getBoundingClientRect().height, radius: style.borderTopLeftRadius, borderStyle: style.borderTopStyle, borderWidth: style.borderTopWidth, borderLeftWidth: style.borderLeftWidth, borderLeft: style.borderLeftColor, bg: style.backgroundColor, color: style.color, padding: style.padding, fontSize: style.fontSize };
  });
  const tool = await look(peak);
  expect(await look(dir)).toEqual(tool);
  expect(tool).toMatchObject({ small: true, radius: '0px', borderStyle: 'none', borderWidth: '0px', borderLeftWidth: '1px', borderLeft: await probeStyle(page, 'border-left-color', 'var(--border)'), bg: 'rgba(0, 0, 0, 0)' });
  // Hover lays the selection tint, as on the other tools.
  await dir.hover();
  await expect.poll(() => dir.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await toolHover(page));
  // The direction is the UI store's searchDirection: Next peak moves the marker up in frequency when it reads
  // L → R and down when it reads L ← R.
  const frequency = async () => Number(/([\d.]+) GHz/.exec(await page.getByTestId('marker-row-1').innerText())![1]);
  const nextPeak = async () => { const before = await frequency(); await page.getByRole('button', { name: 'Next peak', exact: true }).click(); await expect.poll(frequency).not.toBe(before); return frequency(); };
  await peak.click();
  await expect(page.getByTestId('marker-row-1')).toBeVisible();
  const start = await frequency();
  const up = await nextPeak();
  expect(up).toBeGreaterThan(start);
  await dir.click();
  await expect(dir).toHaveText('Dir L ← R');
  await expect(dir).toHaveAccessibleName('Dir L ← R');
  expect(await nextPeak()).toBeLessThan(up);
  await dir.click();
  await expect(dir).toHaveText('Dir L → R');
});

test('pressing a group label cell moves nothing: not the cell, nothing to its left; the tools appear only to its right', async ({ page }) => {
  await openApp(page, 2048);
  const chip = page.getByRole('button', { name: 'Search', exact: true });
  const snapshot = () => page.evaluate(() => {
    const rect = (node: Element) => { const box = node.getBoundingClientRect(); return [box.x, box.y, box.width, box.height]; };
    const search = document.querySelector('.tool-zone--search')!;
    const left = Array.from(document.querySelectorAll('.tool-zone')).filter(zone => zone.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING);
    const fixed = Array.from(document.querySelectorAll('.topbar-panel-toggle, [data-testid="topbar-groups-divider"], [data-testid="topbar-workspace-input"] ~ button')).map(rect);
    return {
      chip: rect(search.querySelector('.tool-zone__chip')!), toolsLeft: left.map(zone => ({ zone: rect(zone), kids: Array.from(zone.querySelectorAll('button, .split-btn')).map(rect) })),
      fixed: fixed.slice(0, 3), toolsRight: Array.from(search.querySelectorAll('.tool-zone__tools > *')).map(rect), tools: search.querySelectorAll('.tool-zone__tools').length,
    };
  });
  const open = await snapshot();
  expect(open.tools).toBe(1);
  expect(open.toolsLeft.length).toBe(1);
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  // The tools unmount when the close ends (they glide shut and stay mounted, inert, until then).
  await expect(page.locator('.tool-zone--search .tool-zone__tools')).toHaveCount(0);
  await waitForToolGroups(page);
  const closed = await snapshot();
  expect(closed.tools).toBe(0);
  expect(closed.chip).toEqual(open.chip);
  expect(closed.toolsLeft).toEqual(open.toolsLeft);
  expect(closed.fixed).toEqual(open.fixed);
  // The tools sit to the right of the label cell, the first one starting where it ends.
  for (const tool of open.toolsRight) expect(tool[0]!).toBeGreaterThanOrEqual(open.chip[0]! + open.chip[2]! - 0.01);
  // And opening it again brings them back without moving the chip.
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'true');
  await waitForToolGroups(page);
  expect((await snapshot()).chip).toEqual(open.chip);
});

// Clicks the chip inside the page and reads the DOM in the same task, after React has committed, before any frame
// (and so before a close can finish): the state a closing or just-opened group is in is read deterministically.
const clickAndRead = (page: Page, label: string) => page.evaluate(async name => {
  const chip = Array.from(document.querySelectorAll<HTMLElement>('.tool-zone__chip')).find(el => el.querySelector('.tool-zone__label > span')?.textContent === name)!;
  const zone = chip.closest('.tool-zone')!;
  chip.click();
  await Promise.resolve();
  const track = zone.querySelector('.tool-zone__track');
  return {
    isOpen: zone.classList.contains('is-open'), expanded: chip.getAttribute('aria-expanded'), track: track !== null, inert: track?.hasAttribute('inert') ?? null,
    tools: zone.querySelectorAll('.tool-zone__tools > *').length, trackTransition: track ? getComputedStyle(track).transitionDuration : null, toolsTransition: track ? getComputedStyle(zone.querySelector('.tool-zone__tools')!).transitionDuration : null,
  };
}, label);

test('Glide: tools stay mounted and inert while a group closes, then unmount; opening mounts them closed and the zone is .is-open at once', async ({ page }) => {
  await openApp(page, 2048);
  const zone = page.locator('.tool-zone--pane');
  const tools = zone.locator('.tool-zone__tools > *');
  await expect(tools).toHaveCount(5);
  expect(await zone.locator('.tool-zone__track').evaluate(el => { const clip = el.firstElementChild!; return { columns: getComputedStyle(el).gridTemplateColumns !== '0px', display: getComputedStyle(el).display, overflow: getComputedStyle(clip).overflow, open: getComputedStyle(el).transitionDuration }; })).toEqual({ columns: true, display: 'grid', overflow: 'auto hidden', open: '0.12s' });

  // Closing: .is-open goes at once, the tools stay (inert) for the 120 ms close, then the track unmounts.
  const closing = await clickAndRead(page, 'Pane');
  expect(closing).toMatchObject({ isOpen: false, expanded: 'false', track: true, inert: true, tools: 5, trackTransition: '0.12s', toolsTransition: '0.09s' });
  await expect(zone.locator('.tool-zone__track')).toHaveCount(0);
  await expect(zone).not.toHaveClass(/is-open/);
  await expect(tools).toHaveCount(0);
  await waitForToolGroups(page);

  // A closed group is a strip with only its label cell: the strip's border and radius, control height, no padding or margin, width of the label cell plus the 1 px borders.
  const closed = await zone.evaluate(el => { const style = getComputedStyle(el); return { padding: style.padding, marginLeft: style.marginLeft, radius: style.borderTopLeftRadius, border: style.borderTopWidth, height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width - el.querySelector('.tool-zone__chip')!.getBoundingClientRect().width, shadow: style.boxShadow }; });
  expect(closed).toEqual({ padding: '0px', marginLeft: '0px', radius: '7px', border: '1px', height: parseFloat(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--control-height'))), width: 2, shadow: 'none' });

  // Opening: the track is mounted and .is-open is set before the first frame, so the 120 ms open timing applies.
  const opening = await clickAndRead(page, 'Pane');
  expect(opening).toMatchObject({ isOpen: true, expanded: 'true', track: true, inert: false, tools: 5, trackTransition: '0.12s', toolsTransition: '0.1s' });
  await waitForToolGroups(page);
  await expect(tools).toHaveCount(5);
  for (const box of await tools.evaluateAll(els => els.map(el => el.getBoundingClientRect().width))) expect(box).toBeGreaterThan(0);

  // Closing and reopening before the close ends keeps the tools (nothing unmounts them afterwards).
  await clickAndRead(page, 'Pane');
  expect(await clickAndRead(page, 'Pane')).toMatchObject({ isOpen: true, inert: false, tools: 5 });
  await waitForToolGroups(page);
  await page.waitForTimeout(300);
  await expect(tools).toHaveCount(5);
});

test('the label cell uses theme ink on the selection tint, open or closed, and a stronger tint on hover', async ({ page }) => {
  await openApp(page, 2048);
  const chip = page.getByRole('button', { name: 'Pane', exact: true });
  await page.mouse.move(0, 0);
  const tint = await labelTint(page);
  await expect.poll(() => chip.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(tint);
  expect(await chip.evaluate(el => getComputedStyle(el).borderTopWidth)).toBe('0px');
  await chip.hover();
  await expect.poll(() => chip.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await labelHover(page));
  // Hover keeps the same ink and no border.
  expect(await chip.evaluate(el => getComputedStyle(el).borderTopWidth)).toBe('0px');
  expect(await chip.evaluate(el => getComputedStyle(el).color)).toBe(await probeStyle(page, 'color', 'var(--on-ink)'));
  // Closed, it keeps the same tint.
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  await page.mouse.move(0, 0);
  await expect.poll(() => chip.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(tint);
});

test('reduced motion: no transitions, and a closing group unmounts its tools at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page, 2048);
  const result = await page.evaluate(async () => {
    const chip = Array.from(document.querySelectorAll<HTMLElement>('.tool-zone__chip')).find(el => el.querySelector('.tool-zone__label > span')?.textContent === 'Pane')!;
    const zone = chip.closest('.tool-zone')!;
    const track = zone.querySelector('.tool-zone__track')!;
    const durations = [getComputedStyle(zone).transitionDuration, getComputedStyle(track).transitionDuration, getComputedStyle(zone.querySelector('.tool-zone__tools')!).transitionDuration];
    chip.click();
    // Two frames (about 32 ms) are far less than the 120 ms close, so only an immediate unmount passes.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { durations, track: zone.querySelectorAll('.tool-zone__track').length };
  });
  expect(result).toEqual({ durations: ['0s', '0s', '0s'], track: 0 });
});

for (const size of ['compact', 'comfortable', 'large'] as const) {
  test(`the strip fits the row and the label cell keeps its box in ${size} size`, async ({ page }) => {
    await openApp(page, 2048);
    await page.evaluate(value => { document.documentElement.dataset['size'] = value; }, size);
    const chip = page.getByRole('button', { name: 'Search', exact: true });
    const measure = () => page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const zone = document.querySelector('.tool-zone--search')!, bar = zone.closest('.tool-groups')!.parentElement!;
      const box = zone.getBoundingClientRect(), barBox = bar.getBoundingClientRect(), chipBox = zone.querySelector('.tool-zone__chip')!.getBoundingClientRect();
      return { row: parseFloat(root.getPropertyValue('--top-row-height')), control: parseFloat(root.getPropertyValue('--control-height')), zone: box.height, above: box.top - barBox.top, below: barBox.top + barBox.height - parseFloat(getComputedStyle(bar).borderBottomWidth) - box.bottom, chip: [chipBox.x, chipBox.y, chipBox.width, chipBox.height] };
    });
    const open = await measure();
    // Control height (the same as the closed group), and it fits the row with the same room above and below in every size.
    expect(open.zone).toBe(open.control);
    expect(open.zone).toBeLessThanOrEqual(open.row);
    // Same room above and below within its line (below is measured from the first line, as wider strips may wrap a later group onto a second line in large size).
    expect([open.above, open.row - open.above - open.zone]).toEqual([(open.row - open.zone) / 2, (open.row - open.zone) / 2]);
    expect(open.chip[3]).toBe(open.control - 2);
    // Compact (the 150 % scaling case) uses 6 px cell and top-bar button padding and 8 px between groups; the other sizes 8 px and 10 px.
    const spacing = await page.evaluate(() => {
      const search = document.querySelector('.tool-zone--search')!, pane = document.querySelector('.tool-zone--pane')!;
      return {
        cell: getComputedStyle(search.querySelector('.zone-tool')!).padding,
        label: getComputedStyle(search.querySelector('.tool-zone__chip')!).padding,
        file: getComputedStyle(document.querySelector('.topbar-left .ui-btn')!).padding,
        gap: Math.round(pane.getBoundingClientRect().left - search.getBoundingClientRect().right),
      };
    });
    const pad = size === 'compact' ? '0px 6px' : '0px 8px';
    expect(spacing).toEqual({ cell: pad, label: pad, file: pad, gap: size === 'compact' ? 8 : 10 });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect((await measure()).chip).toEqual(open.chip);
  });
}

test('armed tools use solid theme accent and Focus on uses the selection fill', async ({ page }) => {
  await openApp(page, 2048);
  const vLine = page.getByRole('button', { name: 'V-Line', exact: true });
  const weight = await vLine.evaluate(el => getComputedStyle(el).fontWeight);
  const box = await vLine.boundingBox();
  await vLine.click();
  await expect(vLine).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(0, 0);
  await expectFill(vLine, 'var(--accent)', 'var(--bg)');
  // Nothing moves: same weight, same box.
  expect(await vLine.evaluate(el => getComputedStyle(el).fontWeight)).toBe(weight);
  expect(await vLine.boundingBox()).toEqual(box);
  await vLine.hover();
  await expectFill(vLine, 'var(--accent)', 'var(--bg)');
  await vLine.click();
  const focus = page.getByTestId('pane-focus-button');
  await focus.click();
  await expect(focus).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(0, 0);
  await expectFill(focus, 'var(--on-fill)', 'var(--on-ink)');
  await focus.hover();
  await expectFill(focus, 'var(--on-fill)', 'var(--on-ink)');
  await focus.click();
});

test('open label cells use theme ink, tools use neutral text, and there are no gaps inside a group', async ({ page }) => {
  await openApp(page, 2048);
  const report = await page.locator('.tool-zone.is-open').evaluateAll(zones => zones.map(zone => {
    const colour = (value: string) => { const span = document.createElement('span'); span.style.color = value; zone.appendChild(span); const out = getComputedStyle(span).color; span.remove(); return out; };
    const tools = Array.from(zone.querySelectorAll<HTMLElement>('.tool-zone__tools .zone-tool:not(.is-active):not(.is-armed)'));
    const boxes = Array.from(zone.querySelectorAll('.tool-zone__tools .zone-tool')).map(el => el.getBoundingClientRect());
    const gaps = [...new Set(boxes.slice(1).map((box, i) => Math.round(box.left - boxes[i]!.right)))];
    return {
      id: /tool-zone--(\w+)/.exec(zone.className)![1]!,
      name: getComputedStyle(zone.querySelector('.tool-zone__chip')!).color === colour('var(--on-ink)'),
      // Every tool's text, the split button's "+ Marker" part included, is neutral (an action, design review H1).
      ink: tools.every(tool => getComputedStyle(tool).color === colour('var(--text)')),
      count: boxes.length, gaps,
      spacers: zone.querySelectorAll('.tool-zone__gap, .tool-zone__sep').length,
    };
  }));
  expect(report).toEqual([
    { id: 'marker', name: true, ink: true, count: 4, gaps: [0], spacers: 0 },
    { id: 'search', name: true, ink: true, count: 5, gaps: [0], spacers: 0 },
    { id: 'pane', name: true, ink: true, count: 5, gaps: [0], spacers: 0 },
  ]);
});

test('high contrast: strip border and one-sided dividers are 1.5 px in one colour, the strip and label cell keep a light theme tint, the label is bold, and armed or "on" cells use the accent', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page, 2048);
  await page.evaluate(() => { document.documentElement.dataset['contrast'] = 'high'; });
  // Chrome rounds border widths down to whole device pixels, so compare with a 1.5 px probe border.
  const width = await page.evaluate(() => { const span = document.createElement('span'); span.style.border = '1.5px solid'; document.body.appendChild(span); const out = getComputedStyle(span).borderTopWidth; span.remove(); return out; });
  const zone = page.locator('.tool-zone--search');
  await expect(zone).toHaveCSS('border-top-width', width);
  await expect(zone).toHaveCSS('border-top-color', await probeStyle(page, 'border-top-color', 'var(--border-strong)'));
  await expect(zone).toHaveCSS('box-shadow', 'none');
  await expect(zone).toHaveCSS('background-color', await probeStyle(page, 'background-color', 'color-mix(in oklch, var(--accent) 6%, var(--raised))'));
  const chip = page.getByRole('button', { name: 'Search', exact: true });
  await page.mouse.move(0, 0);
  // The label cell: a light accent tint (not plain black or white), text colour, bold, no border.
  await expect.poll(() => chip.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await probeStyle(page, 'background-color', 'color-mix(in oklch, var(--accent) 20%, var(--raised))'));
  expect(await chip.evaluate(el => { const style = getComputedStyle(el); return { color: style.color, weight: style.fontWeight, border: style.borderTopWidth }; })).toEqual({ color: await probeStyle(page, 'color', 'var(--text)'), weight: '700', border: '0px' });
  // Every tool cell has one 1.5 px divider on its left, in the strip's own line colour (--border-strong), and no
  // underline (underlines mean links). The global high-contrast rule widens every side, so the other sides must not draw.
  const border = await probeStyle(page, 'border-left-color', 'var(--border-strong)');
  const looks = await page.locator('.tool-zone.is-open .zone-tool:not(.is-active):not(.is-armed)').evaluateAll(tools => tools.map(tool => {
    const style = getComputedStyle(tool);
    return { image: style.backgroundImage, width: style.borderLeftWidth, border: style.borderLeftColor, bg: style.backgroundColor, others: [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle].join(' ') };
  }));
  expect(looks.length).toBeGreaterThan(0);
  for (const look of looks) expect(look).toEqual({ image: 'none', width, border, bg: 'rgba(0, 0, 0, 0)', others: 'none none none' });
  // Armed tools and Focus on are the strong theme accent with background ink in high contrast.
  const vLine = page.getByRole('button', { name: 'V-Line', exact: true });
  await vLine.click();
  await expect(vLine).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(0, 0);
  await expectFill(vLine, 'var(--accent)', 'var(--bg)');
  await vLine.click();
  const focus = page.getByTestId('pane-focus-button');
  await focus.click();
  await expect(focus).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(0, 0);
  await expectFill(focus, 'var(--accent)', 'var(--bg)');
  await focus.click();
});
