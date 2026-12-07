import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { resolve } from 'node:path';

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
  for (const name of ['Markers', 'Search', 'Lines', 'Pane']) {
    const chip = page.getByRole('button', { name, exact: true });
    if (await chip.getAttribute('aria-expanded') !== 'true') await chip.click();
    await expect(chip).toHaveAttribute('aria-expanded', 'true');
  }
  await waitForToolGroups(page);
}

const rows = (page: Page) => page.locator('.tool-zone').evaluateAll(zones => new Set(zones.map(zone => Math.round(zone.getBoundingClientRect().y))).size);

const probeStyle = (page: Page, property: string, value: string) => page.evaluate(([prop, val]) => { const span = document.createElement('span'); span.style.setProperty(prop!, val!); document.body.appendChild(span); const out = getComputedStyle(span).getPropertyValue(prop!); span.remove(); return out; }, [property, value]);

// The hover tint of a flat zone tool, resolved inside its own zone.
const tint = (target: Locator) => target.evaluate(el => { const span = document.createElement('span'); span.style.backgroundColor = 'color-mix(in oklch, var(--zone-bg) 84%, var(--zone-ink))'; el.closest('.tool-zone')!.appendChild(span); const colour = getComputedStyle(span).backgroundColor; span.remove(); return colour; });

test('each open group is a rounded tint zone with one hairline around its text-label chip: control height like a closed chip, centred, 6 px before the chip and 7 px after the tools, tools inside at 7 px', async ({ page }) => {
  await openApp(page, 2048);
  await expect.poll(() => rows(page)).toBe(1);
  const report = await page.locator('.tool-zone.is-open').evaluateAll(zones => zones.map((zone, index) => {
    const box = (el: Element) => el.getBoundingClientRect();
    const probe = (property: string, value: string) => { const span = document.createElement('span'); span.style.setProperty(property, value); document.body.appendChild(span); const out = getComputedStyle(span).getPropertyValue(property); span.remove(); return out; };
    const tone = /tool-zone--(\w+)/.exec(zone.className)![1]!;
    const root = getComputedStyle(document.documentElement);
    const zoneBox = box(zone), name = zone.querySelector('.tool-zone__chip')!, nameBox = box(name), nameStyle = getComputedStyle(name);
    const tools = Array.from(zone.querySelectorAll('.tool-zone__tools > :not(.tool-zone__gap)')).map(box);
    const style = getComputedStyle(zone), next = zones[index + 1], bar = zone.parentElement!.parentElement!;
    const barBox = box(bar), content = barBox.height - parseFloat(getComputedStyle(bar).borderBottomWidth);
    const mid = (rect: DOMRect) => rect.top + rect.height / 2;
    return {
      tone, control: parseFloat(root.getPropertyValue('--control-height')), small: parseFloat(root.getPropertyValue('--control-sm-height')), row: parseFloat(root.getPropertyValue('--top-row-height')), height: zoneBox.height,
      // Centred in the row, with the same space above and below, and it fits.
      above: zoneBox.top - barBox.top, below: barBox.top + content - zoneBox.bottom, content,
      // ONE outline: a solid 1 px line drawn as an inset shadow (no border), in the tone line colour.
      radius: style.borderTopLeftRadius + style.borderBottomRightRadius, border: style.borderTopWidth, padding: style.padding, marginLeft: style.marginLeft,
      hairline: style.boxShadow === probe('box-shadow', `inset 0 0 0 1px var(--${tone}-line)`),
      bg: style.backgroundColor === probe('background-color', `var(--${tone}-zone)`),
      inside: nameBox.left >= zoneBox.left && tools.every(tool => tool.right <= zoneBox.right + 0.01),
      centred: [nameBox, ...tools].every(rect => Math.abs(mid(rect) - mid(zoneBox)) <= 0.5),
      chipToFirst: Math.round((tools[0]?.left ?? 0) - nameBox.right), toolGaps: tools.slice(1).map((tool, i) => Math.round(tool.left - tools[i]!.right)), toolHeights: tools.map(tool => tool.height),
      lastToEdge: Math.round(zoneBox.right - tools[tools.length - 1]!.right), firstToEdge: Math.round(nameBox.left - zoneBox.left), toNext: next ? Math.round(box(next).left - zoneBox.right) : null,
      // The chip is a text label on the open zone: no fill, no visible border (its 1 px border keeps its width), the group's ink, semibold, control height, 8 px corners.
      name: {
        height: nameBox.height, radius: nameStyle.borderTopLeftRadius, weight: nameStyle.fontWeight, borderWidth: nameStyle.borderTopWidth,
        background: nameStyle.backgroundColor, border: nameStyle.borderTopColor, text: nameStyle.color === probe('color', `var(--${tone}-ink)`),
        expanded: name.getAttribute('aria-expanded'),
      },
    };
  }));
  expect(report).toHaveLength(4);
  for (const zone of report) {
    expect(zone, zone.tone).toMatchObject({ height: zone.control, radius: '8px8px', border: '0px', padding: '0px 7px 0px 6px', marginLeft: '-6px', hairline: true, bg: true, inside: true, centred: true, chipToFirst: 2, lastToEdge: 7, firstToEdge: 6 });
    // As tall as a closed chip, centred: the same room above and below, and it fits inside the row.
    expect(zone.above, zone.tone).toBe((zone.row - zone.height) / 2);
    expect(zone.below, zone.tone).toBe(zone.above);
    expect(zone.height, zone.tone).toBeLessThanOrEqual(zone.row);
    expect(zone.above + zone.height + zone.below, zone.tone).toBe(zone.content);
    // 4 px between tools inside a set, 10 px between sets (a zero-width spacer with 1 px margins).
    expect(zone.toolGaps.every(gap => gap === 4 || gap === 10), zone.tone).toBe(true);
    // The tools inside stay small.
    expect(zone.toolHeights.every(height => height === zone.small), zone.tone).toBe(true);
    // Its 6 px on the left come out of the 12 px before the group (the chip does not move), so two open zones are 6 px apart.
    if (zone.toNext !== null) expect(zone.toNext, zone.tone).toBe(6);
    expect(zone.name, zone.tone).toMatchObject({ height: zone.control, radius: '8px', weight: '600', borderWidth: '1px', background: 'rgba(0, 0, 0, 0)', border: 'rgba(0, 0, 0, 0)', text: true, expanded: 'true' });
  }
});

test('wrapped, every line is one row tall (8 px between groups), lines after the first use the full bar width, and nothing runs under Analysis', async ({ page }) => {
  await openApp(page, 1024);
  const { zone, row, inset, content, padLeft, analysis, zones } = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const zone = parseFloat(root.getPropertyValue('--control-height')), row = parseFloat(root.getPropertyValue('--top-row-height'));
    const bar = document.querySelector('.topbar')!;
    const barBox = bar.getBoundingClientRect(), borderBottom = parseFloat(getComputedStyle(bar).borderBottomWidth);
    const analysis = document.querySelector('.topbar-analysis')!.getBoundingClientRect();
    const zones = Array.from(document.querySelectorAll('.tool-zone')).map(el => { const rect = el.getBoundingClientRect(); return { top: rect.top - barBox.top, bottom: rect.bottom - barBox.top, height: rect.height, left: rect.left - barBox.left, right: rect.right - barBox.left }; });
    return { zone, row, inset: (row - zone) / 2, content: barBox.height - borderBottom, padLeft: parseFloat(getComputedStyle(bar).paddingLeft), analysis: { left: analysis.left - barBox.left, bottom: analysis.bottom - barBox.top }, zones };
  });
  const tops = [...new Set(zones.map(item => item.top))].sort((a, b) => a - b);
  expect(tops.length).toBeGreaterThan(1);
  // The first line is centred in the row; every next line is exactly one row lower (8 px between groups).
  expect(tops).toEqual(tops.map((_, line) => inset + line * row));
  expect(content).toBe(tops.length * row);
  for (const item of zones) expect(item.height).toBe(zone);
  // Lines after the first start at the bar's left edge (under the brand): an open zone's chip sits on the bar padding.
  for (const top of tops.slice(1)) expect(Math.min(...zones.filter(item => item.top === top).map(item => item.left))).toBe(padLeft - 6);
  // No group overlaps Analysis.
  for (const item of zones) expect(item.top >= analysis.bottom || item.right <= analysis.left, JSON.stringify(item)).toBe(true);
  // Side by side the open zones are 6 px apart (12 px between the groups, less the 6 px of zone before each chip).
  for (const top of tops) {
    const line = zones.filter(item => item.top === top).sort((a, b) => a.left - b.left);
    line.slice(1).forEach((item, i) => expect(Math.round(item.left - line[i]!.right)).toBe(6));
  }
});

test('a group never runs past the bar: in a window narrower than a group, it is capped and its tools scroll inside it', async ({ page }) => {
  await openApp(page, 480);
  const report = await page.evaluate(() => {
    const bar = document.querySelector('.topbar')!.getBoundingClientRect();
    return Array.from(document.querySelectorAll('.tool-zone.is-open')).map(zone => { const rect = zone.getBoundingClientRect(); const clip = zone.querySelector('.tool-zone__clip')!; return { inside: rect.left >= bar.left && rect.right <= bar.right, scrolls: clip.scrollWidth > clip.clientWidth, overflow: getComputedStyle(clip).overflowX }; });
  });
  expect(report.every(zone => zone.inside), JSON.stringify(report)).toBe(true);
  expect(report.some(zone => zone.scrolls)).toBe(true);
  expect(report.every(zone => zone.overflow === 'auto')).toBe(true);
});
test('only the groups wrap: Analysis stands alone at the right end and Clear All is gone from the top bar', async ({ page }) => {
  await openApp(page, 1024);
  expect(await rows(page)).toBeGreaterThan(1);
  await expect(page.getByRole('button', { name: 'Clear All' })).toHaveCount(0);
  const [analysisBox, firstZone, barBox] = await Promise.all([page.getByRole('button', { name: 'Analysis', exact: true }).boundingBox(), page.locator('.tool-zone').first().boundingBox(), page.locator('.tool-groups').evaluate(el => el.parentElement!.getBoundingClientRect().toJSON() as { right: number })]);
  // On the first line (centred in the first row, like the first line of groups), at the right end of the bar (its 8 px padding), and no divider before it.
  expect((analysisBox?.y ?? 0) + (analysisBox?.height ?? 0) / 2).toBe((firstZone?.y ?? 0) + (firstZone?.height ?? 0) / 2);
  expect(Math.round(barBox.right - ((analysisBox?.x ?? 0) + (analysisBox?.width ?? 0)))).toBe(8);
  expect(await page.getByRole('button', { name: 'Analysis', exact: true }).evaluate(el => (el.previousElementSibling as HTMLElement | null)?.getAttribute('aria-hidden') ?? null)).toBeNull();
});

test('Trace is one control with its label inside it, and a group chip keeps the same box closed and open', async ({ page }) => {
  await openApp(page, 2048);
  const trace = page.getByRole('combobox', { name: 'Trace', exact: true });
  await expect(trace).toHaveCount(1);
  const field = page.locator('.tool-zone__field');
  await expect(field).toContainText('Trace:');
  expect(await field.evaluate(el => getComputedStyle(el).borderTopColor)).toBe('rgba(0, 0, 0, 0)');
  expect(await trace.evaluate(el => getComputedStyle(el).borderTopWidth)).toBe('0px');

  const chip = page.getByRole('button', { name: 'Lines', exact: true });
  // The group chip keeps the SAME box closed and open: same size and position, padding, text size, label cell and
  // chevron box; only its colours change and the chevron flips. Semibold does not change its width.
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
  const closed = await read();
  expect(open.box[3]).toBe(control);
  expect(closed).toMatchObject({ box: open.box, label: open.label, chevron: open.chevron, padding: open.padding, fontSize: open.fontSize, borderWidth: open.borderWidth, radius: '8px' });
  // Open it is a text label: no fill, no visible border, the 8 px top-bar radius, the group ink.
  expect(open).toMatchObject({ flipped: true, expanded: 'true', weight: '600', radius: '8px', background: 'rgba(0, 0, 0, 0)', border: 'rgba(0, 0, 0, 0)' });
  expect(closed).toMatchObject({ flipped: false, expanded: 'false' });
  expect(closed.weight).not.toBe('600');
  // Only the colours and weight change: open, the name turns the group ink (the tools are neutral).
  expect(closed.background).not.toBe(open.background);
  expect(closed.border).not.toBe(open.border);
  expect(open.color).toBe(await probeStyle(page, 'color', 'var(--lines-ink)'));
  expect(closed.color).not.toBe(open.color);
  // The accessible name is still just the label (the hidden semibold copy is aria-hidden).
  await expect(chip).toHaveAccessibleName('Lines');
});

test('Left and Analysis are panel toggles with their icon, and the wordmark is semibold', async ({ page }) => {
  await openApp(page, 1024);
  const left = page.getByRole('button', { name: 'Left', exact: true });
  const analysis = page.getByRole('button', { name: 'Analysis', exact: true });
  const group = page.getByRole('button', { name: 'Lines', exact: true });
  await group.click();
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  for (const [button, path] of [[left, 'M3 4h18v16H3zM9 4v16'], [analysis, 'M3 4h18v16H3zM15 4v16']] as const) {
    const icon = button.locator('svg');
    await expect(icon).toHaveAttribute('aria-hidden', 'true');
    await expect(icon.locator('path')).toHaveAttribute('d', path);
    expect(await icon.evaluate(el => { const style = getComputedStyle(el); return [el.getBoundingClientRect().width, style.strokeWidth, style.strokeLinecap, style.strokeLinejoin]; })).toEqual([13, '1.75px', 'round', 'round']);
    // The text stays visible at 1024 px, 5 px after the icon, and the chip is as tall as a (closed) group chip.
    const [iconBox, textGap, height] = await button.evaluate(el => { const svg = el.querySelector('svg')!.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(el.lastChild!); return [svg.right, Math.round(range.getBoundingClientRect().left - svg.right), el.getBoundingClientRect().height]; });
    expect(iconBox).toBeGreaterThan(0);
    expect(textGap).toBe(5);
    expect(height).toBe((await group.boundingBox())?.height);
  }
  // Off = neutral, on = the panel's chip colours; never the open-group zone look.
  const paint = (button: typeof left) => button.evaluate(el => { const style = getComputedStyle(el); return { bg: style.backgroundColor, border: style.borderTopColor, inZone: !!el.closest('.tool-zone') }; });
  await expect(analysis).toHaveAttribute('aria-pressed', 'false');
  const off = await paint(analysis);
  await analysis.click();
  await expect(analysis).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await paint(analysis)).bg).not.toBe(off.bg);
  expect((await paint(analysis)).inZone || off.inZone).toBe(false);
  const probe = (variable: string) => page.evaluate(name => { const span = document.createElement('span'); span.style.color = `var(${name})`; document.body.appendChild(span); const colour = getComputedStyle(span).color; span.remove(); return colour; }, variable);
  // Colours transition over 120 ms, so poll for the settled value.
  await expect.poll(() => analysis.evaluate(el => getComputedStyle(el).color)).toBe(await probe('--analysis-ink'));
  await expect(left).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => left.evaluate(el => getComputedStyle(el).color)).toBe(await probe('--left-ink'));

  // Wordmark: semibold, accent "Scope", logo centred on the text.
  const brand = page.getByText('Mergen', { exact: false }).first();
  expect(await brand.evaluate(el => { const wrap = el.closest('span[style*="font-weight"]')!; const style = getComputedStyle(wrap); const logo = wrap.querySelector('svg')!.getBoundingClientRect(), text = wrap.lastElementChild!.getBoundingClientRect(); return { weight: style.fontWeight, centred: Math.abs((logo.top + logo.height / 2) - (text.top + text.height / 2)) <= 1 }; })).toEqual({ weight: '600', centred: true });
});

test('every control in an open zone shares one shape (6 px corners, flat); only the split button (its parts carry the padding) differs in padding', async ({ page }) => {
  await openApp(page, 2048);
  const read = () => page.locator('.tool-zone.is-open .zone-tool').evaluateAll(tools => {
    const small = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--control-sm-height'));
    return {
      small, radius: getComputedStyle(document.querySelector('.topbar')!).getPropertyValue('--zone-tool-radius').trim(),
      tools: tools.map(tool => {
        const style = getComputedStyle(tool), box = tool.getBoundingClientRect();
        return { name: tool.textContent!.trim().slice(0, 14), height: box.height, radius: style.borderTopLeftRadius, width: style.borderTopWidth, style: style.borderTopStyle, padding: style.padding, size: style.fontSize, line: style.lineHeight, sizing: style.boxSizing, split: tool.classList.contains('split-btn'), bg: style.backgroundColor, active: tool.classList.contains('is-active') || tool.classList.contains('is-armed') };
      }),
    };
  });
  const idle = await read();
  expect(idle.radius).toBe('6px');
  expect(idle.tools.length).toBe(14); // Markers 2 + Search 5 + Lines 2 + Pane 5 (Edit layout, Grid, Focus, Fit all, Link X)
  for (const tool of idle.tools) {
    expect(tool, tool.name).toMatchObject({ height: idle.small, radius: idle.radius, width: '1px', size: '13px', line: '18px', sizing: 'border-box' });
    expect(tool.style, tool.name).toBe('solid');
    expect(tool.padding, tool.name).toBe(tool.split ? '0px' : '0px 7px');
  }
  // Plain buttons, the select's field, the Edit layout button, Dir and the split button are all flat: no fill at rest.
  expect([...new Set(idle.tools.map(tool => tool.bg))]).toEqual(['rgba(0, 0, 0, 0)']);

  // The inner parts of the split button and the native select have no box of their own.
  expect(await page.locator('.split-btn > *').evaluateAll(parts => parts.map(part => { const style = getComputedStyle(part); return [style.borderTopLeftRadius, style.borderTopWidth]; }))).toEqual([['0px', '0px'], ['0px', '0px'], ['0px', '0px']]);
  expect(await page.locator('.tool-zone__select').evaluate(el => { const style = getComputedStyle(el); return [style.borderTopLeftRadius, style.borderTopWidth, style.padding]; })).toEqual(['0px', '0px', '0px']);
  await expect(page.locator('.tool-zone .ui-select')).toHaveCount(0);

  // Hover lays a darker tint of the zone's colour (no border) on plain buttons, the select's field and the split button alike.
  for (const target of [page.getByRole('button', { name: 'Peak', exact: true }), page.locator('.tool-zone__field'), page.locator('.split-btn')]) {
    await target.hover();
    await expect.poll(() => target.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await tint(target));
    expect(await target.evaluate(el => getComputedStyle(el).borderTopColor)).toBe('rgba(0, 0, 0, 0)');
  }

  // Armed tools keep the same shape, only the fill changes.
  await page.getByRole('button', { name: 'New Marker', exact: true }).click();
  const armed = await read();
  expect(armed.tools.map(tool => [tool.height, tool.radius, tool.width])).toEqual(idle.tools.map(tool => [tool.height, tool.radius, tool.width]));
  await page.getByRole('button', { name: 'V-Line', exact: true }).click();
  expect((await read()).tools.map(tool => [tool.height, tool.radius, tool.width])).toEqual(idle.tools.map(tool => [tool.height, tool.radius, tool.width]));

  // The zone title chip lines up with the tools' text: same size, same vertical position.
  const alignment = await page.locator('.tool-zone.is-open').evaluateAll(zones => zones.map(zone => {
    const mid = (el: Element) => { const range = document.createRange(); range.selectNodeContents(el); const box = range.getBoundingClientRect(); return [box.top + box.height / 2, box.bottom]; };
    const chip = zone.querySelector('.tool-zone__chip')!, first = zone.querySelector('.tool-zone__tools .zone-tool')!;
    const label = first.querySelector('.tool-zone__field-label') ?? first.querySelector('.split-btn__main') ?? first;
    // Measure the first text, not a leading icon (Edit layout starts with one).
    const firstText = (el: Element): Node => { const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: node => node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP }); return walker.nextNode() ?? el; };
    return { chip: mid(chip.querySelector('.tool-zone__label > span')!.firstChild!), tool: mid(firstText(label)), size: getComputedStyle(chip).fontSize === getComputedStyle(label).fontSize };
  }));
  for (const zone of alignment) expect(zone).toEqual({ chip: zone.tool, tool: zone.chip, size: true });
});

test('the divider before the groups stays 20 px; the fixed clusters stay on the first line when the groups wrap', async ({ page }) => {
  const measure = () => page.evaluate(() => {
    const box = (el: Element) => { const rect = el.getBoundingClientRect(); return { top: rect.top, mid: rect.top + rect.height / 2, height: rect.height }; };
    const bar = document.querySelector('.topbar')!;
    const named = (label: string) => Array.from(bar.querySelectorAll('button')).find(button => button.getAttribute('aria-label') === label || button.textContent!.trim() === label)!;
    return {
      lines: new Set(Array.from(document.querySelectorAll('.tool-zone')).map(zone => Math.round(zone.getBoundingClientRect().top))).size,
      divider: box(document.querySelector('[data-testid="topbar-groups-divider"]')!),
      mids: { brand: box(document.querySelector('svg[viewBox="0 0 24 24"]')!.parentElement!).mid, left: box(named('Left')).mid, open: box(named('Open')).mid, analysis: box(named('Analysis')).mid, firstZone: box(document.querySelector('.tool-zone')!).mid },
    };
  });
  await openApp(page, 2048);
  const one = await measure();
  expect(one.lines).toBe(1);
  expect(one.divider.height).toBe(20);
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect.poll(async () => (await measure()).lines).toBeGreaterThan(1);
  const wrapped = await measure();
  expect(wrapped.divider).toEqual(one.divider);
  // Brand, Left, Open, Analysis and the first line of groups share one centre line (the first row), wrapped or not.
  for (const result of [one, wrapped]) {
    const mids = Object.values(result.mids);
    expect(Math.max(...mids) - Math.min(...mids)).toBeLessThanOrEqual(0.5);
  }
  expect(wrapped.mids.brand).toBe(one.mids.brand);
  expect(wrapped.mids.analysis).toBe(one.mids.analysis);
});
test('top-bar buttons and the open zone use 8 px, controls in an open zone 6 px, selects the control radius; text inputs keep the input radius', async ({ page }) => {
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
  // Top bar: group chips and the other buttons 8 px.
  for (const name of ['Left', 'Open', 'Save', 'Export', 'Analysis', 'Markers', 'Search', 'Lines', 'Pane']) {
    expect(await page.locator('.topbar').getByRole('button', { name, exact: true }).first().evaluate(el => getComputedStyle(el).borderTopLeftRadius), name).toBe('8px');
  }
  // Inside an open zone: buttons, the Trace field and the split button 6 px.
  expect(await page.getByRole('button', { name: 'Peak', exact: true }).evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe('6px');
  expect(await radius('.tool-zone__field')).toBe('6px');
  expect(await radius('.split-btn')).toBe('6px');
  // The zone itself is 8 px, the same as the chips.
  expect(await radius('.tool-zone.is-open')).toBe('8px');
  // Text inputs keep the input radius.
  expect(await radius('.pset-num')).toBe(await token('--radius-input'));
  expect(control).not.toBe(await token('--radius-input'));
});

test('Dir is a normal tool button with a text label that flips the direction Next peak and Next min search in', async ({ page }) => {
  await openApp(page, 2048);
  const dir = page.getByRole('button', { name: /^Dir L/ });
  const peak = page.getByRole('button', { name: 'Peak', exact: true });
  await expect(dir).toHaveCount(1);
  // Same label, same tooltip, same accessible name as before.
  await expect(dir).toHaveText('Dir L → R');
  await expect(dir).toHaveAccessibleName('Dir L → R');
  await expect(dir).toHaveAttribute('title', 'Change search direction');
  // The same look as every other tool: .ui-btn.is-small, flat (no fill), transparent border, the control radius, the
  // shared padding; no dashed border and no special colour.
  const look = (button: typeof dir) => button.evaluate(el => {
    const style = getComputedStyle(el);
    return { small: el.classList.contains('ui-btn') && el.classList.contains('is-small'), height: el.getBoundingClientRect().height, radius: style.borderTopLeftRadius, borderStyle: style.borderTopStyle, borderWidth: style.borderTopWidth, border: style.borderTopColor, bg: style.backgroundColor, color: style.color, padding: style.padding, fontSize: style.fontSize };
  });
  const tool = await look(peak);
  expect(await look(dir)).toEqual(tool);
  expect(tool).toMatchObject({ small: true, borderStyle: 'solid', borderWidth: '1px', border: 'rgba(0, 0, 0, 0)', bg: 'rgba(0, 0, 0, 0)' });
  // Hover lays the zone tint, as on the other tools.
  await dir.hover();
  await expect.poll(() => dir.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await tint(dir));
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

test('pressing a group chip moves nothing: not the chip, nothing to its left; the tools appear only to its right', async ({ page }) => {
  await openApp(page, 2048);
  const chip = page.getByRole('button', { name: 'Search', exact: true });
  const snapshot = () => page.evaluate(() => {
    const rect = (node: Element) => { const box = node.getBoundingClientRect(); return [box.x, box.y, box.width, box.height]; };
    const search = document.querySelector('.tool-zone--search')!;
    const left = Array.from(document.querySelectorAll('.tool-zone')).filter(zone => zone.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING);
    const fixed = Array.from(document.querySelectorAll('.topbar-panel-toggle, [data-testid="topbar-groups-divider"], [data-testid="topbar-workspace-input"] ~ button')).map(rect);
    return {
      chip: rect(search.querySelector('.tool-zone__chip')!), toolsLeft: left.map(zone => ({ zone: rect(zone), kids: Array.from(zone.querySelectorAll('button, .split-btn, .tool-zone__field')).map(rect) })),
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
  // The tools sit to the right of the chip.
  for (const tool of open.toolsRight) expect(tool[0]!).toBeGreaterThan(open.chip[0]! + open.chip[2]!);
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
    tools: zone.querySelectorAll('.tool-zone__tools > :not(.tool-zone__gap)').length, trackTransition: track ? getComputedStyle(track).transitionDuration : null, toolsTransition: track ? getComputedStyle(zone.querySelector('.tool-zone__tools')!).transitionDuration : null,
  };
}, label);

test('Glide: tools stay mounted and inert while a group closes, then unmount; opening mounts them closed and the zone is .is-open at once', async ({ page }) => {
  await openApp(page, 2048);
  const zone = page.locator('.tool-zone--lines');
  const tools = zone.locator('.tool-zone__tools > :not(.tool-zone__gap)');
  await expect(tools).toHaveCount(2);
  expect(await zone.locator('.tool-zone__track').evaluate(el => { const clip = el.firstElementChild!; return { columns: getComputedStyle(el).gridTemplateColumns !== '0px', display: getComputedStyle(el).display, overflow: getComputedStyle(clip).overflow, open: getComputedStyle(el).transitionDuration }; })).toEqual({ columns: true, display: 'grid', overflow: 'auto hidden', open: '0.12s' });

  // Closing: .is-open goes at once, the tools stay (inert) for the 120 ms close, then the track unmounts.
  const closing = await clickAndRead(page, 'Lines');
  expect(closing).toMatchObject({ isOpen: false, expanded: 'false', track: true, inert: true, tools: 2, trackTransition: '0.12s', toolsTransition: '0.09s' });
  await expect(zone.locator('.tool-zone__track')).toHaveCount(0);
  await expect(zone).not.toHaveClass(/is-open/);
  await expect(tools).toHaveCount(0);
  await waitForToolGroups(page);

  // A closed group is just its chip: no side padding or margin, the zone's radius and height, transparent fill and hairline.
  const closed = await zone.evaluate(el => { const style = getComputedStyle(el); return { padding: style.padding, marginLeft: style.marginLeft, radius: style.borderTopLeftRadius, height: el.getBoundingClientRect().height, bg: style.backgroundColor, shadow: style.boxShadow }; });
  expect(closed).toEqual({ padding: '0px', marginLeft: '0px', radius: '8px', height: parseFloat(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--control-height'))), bg: 'rgba(0, 0, 0, 0)', shadow: 'rgba(0, 0, 0, 0) 0px 0px 0px 1px inset' });

  // Opening: the track is mounted and .is-open is set before the first frame, so the 120 ms open timing applies.
  const opening = await clickAndRead(page, 'Lines');
  expect(opening).toMatchObject({ isOpen: true, expanded: 'true', track: true, inert: false, tools: 2, trackTransition: '0.12s', toolsTransition: '0.1s' });
  await waitForToolGroups(page);
  await expect(tools).toHaveCount(2);
  for (const box of await tools.evaluateAll(els => els.map(el => el.getBoundingClientRect().width))) expect(box).toBeGreaterThan(0);

  // Closing and reopening before the close ends keeps the tools (nothing unmounts them afterwards).
  await clickAndRead(page, 'Lines');
  expect(await clickAndRead(page, 'Lines')).toMatchObject({ isOpen: true, inert: false, tools: 2 });
  await waitForToolGroups(page);
  await page.waitForTimeout(300);
  await expect(tools).toHaveCount(2);
});

test('the open chip is a text label: transparent, the group ink, a faint fill on hover that reads as clickable', async ({ page }) => {
  await openApp(page, 2048);
  const chip = page.getByRole('button', { name: 'Lines', exact: true });
  await page.mouse.move(0, 0);
  await expect.poll(() => chip.evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  expect(await chip.evaluate(el => getComputedStyle(el).borderTopColor)).toBe('rgba(0, 0, 0, 0)');
  await chip.hover();
  const faint = await probeStyle(page, 'background-color', 'color-mix(in oklch, var(--lines-zone) 85%, var(--lines-ink))');
  await expect.poll(() => chip.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(faint);
  // Still no visible border, and still the group ink (the tools are neutral).
  expect(await chip.evaluate(el => getComputedStyle(el).borderTopColor)).toBe('rgba(0, 0, 0, 0)');
  expect(await chip.evaluate(el => getComputedStyle(el).color)).toBe(await probeStyle(page, 'color', 'var(--lines-ink)'));
});

test('reduced motion: no transitions, and a closing group unmounts its tools at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page, 2048);
  const result = await page.evaluate(async () => {
    const chip = Array.from(document.querySelectorAll<HTMLElement>('.tool-zone__chip')).find(el => el.querySelector('.tool-zone__label > span')?.textContent === 'Lines')!;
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
  test(`the zone fits the row and the chip keeps its box in ${size} size`, async ({ page }) => {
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
    // Control height (the same as the closed chip), and it fits the row with the same room above and below in every size.
    expect(open.zone).toBe(open.control);
    expect(open.zone).toBeLessThanOrEqual(open.row);
    expect([open.above, open.below]).toEqual([(open.row - open.zone) / 2, (open.row - open.zone) / 2]);
    expect(open.chip[3]).toBe(open.control);
    await chip.click();
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect((await measure()).chip).toEqual(open.chip);
  });
}

test('armed tools fill solid in the group colour; the Focus toggle takes the Slate selected look, so the two read apart', async ({ page }) => {
  await openApp(page, 2048);
  const filled = (target: Locator, bg: string, ink: string) => target.evaluate((el, [b, i]) => { const span = document.createElement('span'); span.style.backgroundColor = b!; span.style.color = i!; el.appendChild(span); const want = getComputedStyle(span); const out = { bg: want.backgroundColor, ink: want.color }; span.remove(); const style = getComputedStyle(el); return style.backgroundColor === out.bg && style.borderTopColor === out.bg && style.color === out.ink; }, [bg, ink]);
  const vLine = page.getByRole('button', { name: 'V-Line', exact: true });
  const weight = await vLine.evaluate(el => getComputedStyle(el).fontWeight);
  const box = await vLine.boundingBox();
  await vLine.click();
  await expect(vLine).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(0, 0);
  await expect.poll(() => filled(vLine, 'oklch(0.50 0.14 var(--lines-hue))', 'oklch(1 0 0)')).toBe(true);
  // Nothing moves: same weight, same box.
  expect(await vLine.evaluate(el => getComputedStyle(el).fontWeight)).toBe(weight);
  expect(await vLine.boundingBox()).toEqual(box);
  await vLine.click();
  const focus = page.getByTestId('pane-focus-button');
  await focus.click();
  await expect(focus).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(0, 0);
  await expect.poll(() => focus.evaluate(el => { const span = document.createElement('span'); span.style.backgroundColor = 'var(--on-fill)'; span.style.borderTopColor = 'var(--on-line)'; span.style.color = 'var(--on-ink)'; el.appendChild(span); const want = getComputedStyle(span); const style = getComputedStyle(el); const ok = style.backgroundColor === want.backgroundColor && style.borderTopColor === want.borderTopColor && style.color === want.color; span.remove(); return ok; })).toBe(true);
  await focus.click();
});

test('neutral tools: the open name is the group ink, tools are neutral text, and space (not lines) splits the sets', async ({ page }) => {
  await openApp(page, 2048);
  const report = await page.locator('.tool-zone.is-open').evaluateAll(zones => zones.map(zone => {
    const colour = (value: string) => { const span = document.createElement('span'); span.style.color = value; zone.appendChild(span); const out = getComputedStyle(span).color; span.remove(); return out; };
    const tools = Array.from(zone.querySelectorAll<HTMLElement>('.tool-zone__tools .zone-tool:not(.is-active):not(.is-armed)'));
    // Tools per set: a gap wider than the 4 px inside a set starts a new set.
    const boxes = Array.from(zone.querySelectorAll('.tool-zone__tools .zone-tool')).map(el => el.getBoundingClientRect());
    const sets = boxes.slice(1).reduce<number[]>((counts, box, i) => { if (Math.round(box.left - boxes[i]!.right) > 4) counts.push(1); else counts[counts.length - 1]! += 1; return counts; }, [1]);
    const gaps = [...new Set(boxes.slice(1).map((box, i) => Math.round(box.left - boxes[i]!.right)))].sort((a, b) => a - b);
    return {
      tone: /tool-zone--(\w+)/.exec(zone.className)![1]!,
      name: getComputedStyle(zone.querySelector('.tool-zone__chip')!).color === colour('var(--zone-ink)'),
      // Every tool's text, the split button's "+ Marker" part included, is neutral (an action, design review H1).
      ink: tools.every(tool => getComputedStyle(tool).color === colour('var(--text)')) && Array.from(zone.querySelectorAll('.split-btn__main')).every(part => getComputedStyle(part).color === colour('var(--text)')),
      sets, gaps,
      lines: zone.querySelectorAll('.tool-zone__sep').length,
    };
  }));
  expect(report).toEqual([
    { tone: 'marker', name: true, ink: true, sets: [1, 1], gaps: [10], lines: 0 },
    { tone: 'search', name: true, ink: true, sets: [2, 2, 1], gaps: [4, 10], lines: 0 },
    { tone: 'lines', name: true, ink: true, sets: [2], gaps: [4], lines: 0 },
    { tone: 'pane', name: true, ink: true, sets: [2, 2, 1], gaps: [4, 10], lines: 0 },
  ]);
});

test('high contrast: the open name is inverted (text fill, background label, bold, a tint ring inside the chip box), and every tool shows the neutral button border (no underlines)', async ({ page }) => {
  await openApp(page, 2048);
  await page.evaluate(() => { document.documentElement.dataset['contrast'] = 'high'; });
  // The zone uses the tone's high-contrast set: its tint, and a 1.5 px outline in its line colour.
  const zone = page.locator('.tool-zone--search');
  // Polled: switching contrast fades the tint and outline (120 ms).
  await expect.poll(() => zone.evaluate(el => { const probe = (property: string, value: string) => { const span = document.createElement('span'); span.style.setProperty(property, value); document.body.appendChild(span); const out = getComputedStyle(span).getPropertyValue(property); span.remove(); return out; }; const style = getComputedStyle(el); return { bg: style.backgroundColor === probe('background-color', 'var(--search-zone)'), outline: style.boxShadow === probe('box-shadow', 'inset 0 0 0 1.5px var(--search-line)') }; })).toEqual({ bg: true, outline: true });
  const chip = page.getByRole('button', { name: 'Search', exact: true });
  await page.mouse.move(0, 0);
  // Inverted like every selected small chip in high contrast: --text fill, --bg label, bold, no visible border, and an inset 1.5 px ring of the zone tint
  // (the dark pill sits inside the chip box, so the chip's size and position are the same closed and open).
  const ringShadow = await probeStyle(page, 'box-shadow', 'inset 0 0 0 1.5px var(--search-zone)');
  await expect.poll(() => chip.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await probeStyle(page, 'background-color', 'var(--text)'));
  expect(await chip.evaluate(el => { const style = getComputedStyle(el); return { color: style.color, border: style.borderTopColor, weight: style.fontWeight, shadow: style.boxShadow, clip: style.backgroundClip }; })).toEqual({ color: await probeStyle(page, 'color', 'var(--bg)'), border: 'rgba(0, 0, 0, 0)', weight: '700', shadow: ringShadow, clip: 'padding-box' });
  // Every tool shows the neutral high-contrast button border (1.5 px in --border) and no underline (underlines mean links).
  const border = await probeStyle(page, 'border-top-color', 'var(--border)');
  // Chrome rounds border widths down to whole device pixels, so compare with a 1.5 px probe border.
  const width = await page.evaluate(() => { const span = document.createElement('span'); span.style.border = '1.5px solid'; document.body.appendChild(span); const out = getComputedStyle(span).borderTopWidth; span.remove(); return out; });
  const looks = await page.locator('.tool-zone.is-open .zone-tool:not(.is-active):not(.is-armed)').evaluateAll(tools => tools.map(tool => {
    const style = getComputedStyle(tool);
    return { image: style.backgroundImage, width: style.borderTopWidth, border: style.borderTopColor, bg: style.backgroundColor };
  }));
  expect(looks.length).toBeGreaterThan(0);
  for (const look of looks) expect(look).toEqual({ image: 'none', width, border, bg: 'rgba(0, 0, 0, 0)' });
  // Armed keeps the app's solid high-contrast armed fill (the group's armed colour and ink).
  const vLine = page.getByRole('button', { name: 'V-Line', exact: true });
  await vLine.click();
  await expect(vLine).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => vLine.evaluate(el => { const span = document.createElement('span'); span.style.backgroundColor = 'var(--armed-fill)'; span.style.color = 'var(--armed-ink)'; el.appendChild(span); const want = getComputedStyle(span); const out = { bg: want.backgroundColor, ink: want.color }; span.remove(); const style = getComputedStyle(el); return { solid: style.backgroundColor === out.bg, ink: style.color === out.ink }; })).toEqual({ solid: true, ink: true });
  await vLine.click();
});
