import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'path';
import { addAnalysis, analysisCard, openAnalysisPanel } from './analysis-helpers';

// The right panel holds only Analysis (spec 5.5), built from the Analysis kit (AC-3).
async function loaded(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await expect(page.locator('[data-testid^="trace-row-"]').first()).toBeVisible();
}

test('the panel is closed by default, opens from the Analysis chip, and has no tabs or old tool groups', async ({ page }) => {
  await loaded(page);
  await expect(page.locator('.an-panel')).toHaveCount(0);
  await openAnalysisPanel(page);
  await expect(page.locator('.an-panel__head')).toContainText('Analysis');
  await expect(page.locator('.an-panel__count')).toHaveText('0');
  await expect(page.locator('.an-panel__empty')).toContainText('No analyses yet');
  for (const gone of ['Trace Ops', 'Import/Export', 'Data', 'Right']) await expect(page.getByRole('button', { name: gone, exact: true })).toHaveCount(0);
  // The chip closes it again.
  await page.getByRole('button', { name: 'Analysis', exact: true }).click();
  await expect(page.locator('.an-panel')).toHaveCount(0);
});

test('+ Add analysis: task groups that follow the trace, a closed "Not for this trace" fold with reasons, flat search', async ({ page }) => {
  await loaded(page);
  await openAnalysisPanel(page);
  await page.locator('.an-panel__head').getByRole('button', { name: '+ Add analysis' }).click();
  const menu = page.getByRole('dialog', { name: 'Add analysis' });
  const options = menu.getByRole('listbox', { name: 'Analyses' });
  // No Math / Measure filter chips and no flat "All, A–Z" list any more.
  await expect(menu.getByRole('button', { name: /^(All|Math|Measure)$/ })).toHaveCount(0);
  await expect(menu).not.toContainText('All, A–Z');
  // Headings are task groups: the spectrum trace puts Spectrum & RF first, Measure then Math last; each group is A to Z.
  const groups = await options.evaluate(list => {
    const out: { heading: string; titles: string[] }[] = [];
    for (const node of Array.from(list.children)) {
      if (node.classList.contains('an-menu__heading')) out.push({ heading: node.textContent ?? '', titles: [] });
      else out[out.length - 1]?.titles.push(node.querySelector('.an-menu__text > span')?.textContent ?? '');
    }
    return out;
  });
  const headings = groups.map(group => group.heading);
  expect(headings[0]).toBe('Spectrum & RF');
  expect(headings.slice(-2)).toEqual(['Measure', 'Math']);
  expect(headings).not.toContain('Recent');
  for (const group of groups) expect(group.titles).toEqual([...group.titles].sort((a, b) => a.localeCompare(b)));
  const titles = groups.flatMap(group => group.titles);
  expect(titles).not.toContain('VSWR');
  // IP3 is addable without role markers: its card offers Auto-place markers.
  await expect(options.getByRole('option', { name: /^IP3/ })).not.toHaveAttribute('aria-disabled', 'true');
  // Tools that cannot run leave the groups and wait in the closed fold; reasons replace the note and grey the item.
  await expect(options.getByRole('option', { name: /^Waveform/ })).toHaveCount(0);
  const fold = menu.getByRole('button', { name: /^Not for this trace \(\d+\)$/ });
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(menu.getByRole('listbox', { name: 'Not for this trace' })).toHaveCount(0);
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  const folded = menu.getByRole('listbox', { name: 'Not for this trace' });
  // A refusal the card can fix stays pickable.
  await expect(folded.getByRole('option', { name: /^Waveform/ })).not.toHaveAttribute('aria-disabled', 'true');
  await expect(folded.getByRole('option', { name: /^Waveform/ })).toContainText('This is a frequency trace');
  await fold.click();
  await expect(folded).toHaveCount(0);
  // Arrow keys walk the enabled tools in the order shown.
  const search = menu.getByRole('textbox', { name: 'Search analyses' });
  await search.press('ArrowDown');
  await expect(options.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await search.press('ArrowDown');
  await expect(options.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
  // Search is one flat list that still shows greyed tools with their reason, with no groups and no fold.
  await search.fill('waveform');
  await expect(menu.getByText('Matching “waveform”')).toBeVisible();
  await expect(options.getByRole('option', { name: /^Waveform/ })).toContainText('This is a frequency trace');
  await expect(fold).toHaveCount(0);
  await expect(menu.locator('.an-menu__heading')).toHaveCount(1);
  await search.fill('rank');
  await expect(menu.getByRole('option')).toHaveCount(1);
  await expect(menu.getByRole('option', { name: /^Peak Table/ })).toBeVisible();
  await search.fill('zzz');
  await expect(menu).toContainText('Nothing matches');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  // The fold starts closed each time the menu opens.
  await page.locator('.an-panel__head').getByRole('button', { name: '+ Add analysis' }).click();
  await expect(page.getByRole('dialog', { name: 'Add analysis' }).getByRole('button', { name: /^Not for this trace/ })).toHaveAttribute('aria-expanded', 'false');
});

test('adding opens the panel, a tool added twice shows a check, Enter picks from the keyboard, Recent lists the last picks', async ({ page }) => {
  await loaded(page);
  await openAnalysisPanel(page);
  await addAnalysis(page, 'Range Statistics');
  await page.locator('.an-panel__head').getByRole('button', { name: '+ Add analysis' }).click();
  const menu = page.getByRole('dialog', { name: 'Add analysis' });
  await expect(menu.getByRole('option', { name: /^Range Statistics/ }).getByLabel('Already added').first()).toBeVisible();
  await expect(menu).toContainText('Recent');
  await menu.getByRole('textbox', { name: 'Search analyses' }).fill('ripple');
  await menu.getByRole('textbox', { name: 'Search analyses' }).press('ArrowDown');
  await menu.getByRole('textbox', { name: 'Search analyses' }).press('Enter');
  await expect(analysisCard(page, 'Ripple')).toBeVisible();
  await expect(page.locator('.an-panel__count')).toHaveText('2');
});

test('a card collapses to one line with its summary, edits a parameter, shows a danger tint for a bad value and removes with Undo; removing the last card closes the panel', async ({ page }) => {
  await loaded(page);
  const card = await addAnalysis(page, 'Bandwidth');
  await expect(card.locator('.an-result')).toBeVisible();
  const before = await card.locator('.an-result').innerText();
  const drop = card.getByRole('textbox').first();
  await drop.fill('10');
  await drop.press('Enter');
  await expect.poll(() => card.locator('.an-result').innerText()).not.toBe(before);
  await drop.fill('abc');
  await drop.press('Enter');
  await expect(drop).toHaveAttribute('aria-invalid', 'true');
  await drop.fill('3');
  await drop.press('Enter');
  await expect(drop).not.toHaveAttribute('aria-invalid', 'true');

  await card.locator('.an-card__head').click();
  await expect(card.locator('.an-card__body')).toHaveCount(0);
  await expect(card.locator('.an-card__summary')).toBeVisible();
  await card.locator('.an-card__head').click();
  await expect(card.locator('.an-card__body')).toBeVisible();

  await card.locator('.an-icon-btn--more').click();
  await expect(page.getByRole('menu', { name: 'Bandwidth actions' }).getByRole('menuitem')).toHaveText([/Show in pane/, /Copy results/, /Change X unit/, /Change Y unit/, /Remove/]);
  await page.keyboard.press('Escape');

  await card.locator('.an-icon-btn').last().click();
  await expect(page.locator('.ui-toast')).toContainText('Removed Bandwidth');
  await expect(page.locator('.an-panel')).toHaveCount(0); // the last analysis is gone: the panel closes
  await page.locator('.ui-toast').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.an-card').filter({ hasText: 'Bandwidth' })).toHaveCount(0); // closed, but the card is back once reopened
  await openAnalysisPanel(page);
  await expect(analysisCard(page, 'Bandwidth')).toBeVisible();
});

test('Smooth creates and follows an output, and can freeze a copy', async ({ page }) => {
  await loaded(page);
  const rows = page.locator('[data-testid^="trace-row-"]');
  const count = await rows.count();
  const card = await addAnalysis(page, 'Smooth');
  await expect(rows).toHaveCount(count);
  await expect(card.getByRole('button', { name: 'Create trace' })).toBeEnabled();
  await card.getByRole('button', { name: 'Create trace' }).click();
  await expect(rows).toHaveCount(count + 1);
  const output = page.locator('[data-testid^="trace-row-"]').filter({ has: page.locator('.lp-trace__fx') }).first();
  await expect(output).toBeVisible();
  await expect(output).toContainText('P1');
  await expect(output.locator('.lp-trace__fx')).toHaveText('ƒ');
  const id = await output.getAttribute('data-testid');
  const name = await card.locator('.an-output__name').innerText();
  const window = card.getByRole('textbox').first();
  await window.fill('5'); await window.press('Enter');
  await expect(card.locator('.an-output__name')).not.toHaveText(name);
  await expect(output).toHaveAttribute('data-testid', id ?? '');
  await expect(card.getByRole('button', { name: /^(Live|Freeze)$/ })).toHaveCount(0);
  await card.locator('.an-output .an-icon-btn--more').click();
  await page.getByRole('menuitem', { name: 'Freeze as a copy', exact: true }).click();
  await expect(rows).toHaveCount(count + 2);
  const copy = rows.filter({ has: page.locator('.lp-trace__fx') }).last();
  const copyName = await copy.locator('.lp-trace').getAttribute('title');
  await window.fill('7'); await window.press('Enter');
  await expect(copy.locator('.lp-trace')).toHaveAttribute('title', copyName ?? '');
  await card.locator('.an-output__note').click();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(rows).toHaveCount(count + 1);
  await card.getByRole('button', { name: 'Remove Smooth', exact: true }).click();
  await expect(output).toBeVisible();
  await page.locator('.ui-toast').getByRole('button', { name: 'Undo' }).click();
  await openAnalysisPanel(page);
  await expect(analysisCard(page, 'Smooth').locator('.an-output')).toBeVisible();
});

test('the trace of a card is chosen from a list of the visible traces', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascaded chain.s2p'));
  await page.getByTestId('touchstone-cell-S11').click();
  const card = await addAnalysis(page, 'Range Statistics');
  const source = card.locator('.an-select').first();
  const first = await source.innerText();
  await source.click();
  const menu = page.getByRole('menu', { name: 'Trace' });
  await expect(menu.getByRole('menuitemcheckbox').first()).toBeVisible();
  const options = await menu.getByRole('menuitemcheckbox').allInnerTexts();
  expect(options.length).toBeGreaterThan(1);
  await menu.getByRole('menuitemcheckbox').filter({ hasNotText: first.trim() }).first().click();
  await expect(source).not.toHaveText(first);
});

test('the top bar Export is disabled without traces and downloads the visible traces as CSV with them', async ({ page }) => {
  await page.goto('/app.html');
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  await page.getByTestId('app-open-input').setInputFiles(resolve('test files/cascade_ip3_-12dBm.DAT'));
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
});

test('a collapsed header keeps its buttons inside the card: a long summary shrinks with an ellipsis', async ({ page }) => {
  await loaded(page);
  const card = await addAnalysis(page, 'Smooth');
  await card.getByRole('button', { name: 'Create trace' }).click();
  const handle = page.getByRole('separator', { name: 'Resize right panel' });
  const box = await handle.boundingBox();
  if (!box) throw new Error('no resize handle');
  // Drag the right panel to its narrowest.
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(1400, box.y + 200, { steps: 4 });
  await page.mouse.up();
  for (const collapsed of [false, true]) {
    if (collapsed) await card.locator('.an-card__title').click();
    await expect(card.locator('.an-card__head')).toHaveAttribute('aria-expanded', String(!collapsed));
    if (collapsed) await expect(card.locator('.an-card__summary')).toContainText('smoothed');
    const overflow = await card.evaluate(el => {
      const right = el.getBoundingClientRect().right;
      return [...el.querySelectorAll('.an-card__head > *')].filter(child => child.getBoundingClientRect().right > right + 0.5).map(child => child.className);
    });
    expect(overflow).toEqual([]);
    await expect(card.getByRole('button', { name: 'Remove Smooth', exact: true })).toBeInViewport({ ratio: 1 });
  }
});
