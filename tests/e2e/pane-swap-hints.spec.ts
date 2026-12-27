import { addPane } from './pane-grid-helpers';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'path';
import { acceptImport } from './import-helpers';
import { addAnalysis } from './analysis-helpers';

const fixture = resolve(process.cwd(), 'test files/cascade_ip3_-12dBm.DAT');
const frequencyCsv = 'Frequency (Hz),Magnitude (dBm)\n100,1\n200,2\n300,3\n';
const timeCsv = 'Time (s),CH1 (V)\n0,1\n0.5,2\n1,3\n';
const pane = (page: Page, id: number) => page.getByTestId(`chart-pane-pane-${id}`);
const header = (page: Page, id: number) => page.getByTestId(`chart-pane-header-pane-${id}`);

test.use({ contextOptions: { reducedMotion: 'reduce' } });

async function threePanes(page: Page) {
  await page.goto('/app.html');
  await page.getByTestId('app-open-input').setInputFiles(fixture);
  await expect(page.getByTestId('chart-plot-pane-1')).toBeVisible();
  for (let i = 1; i < 3; i += 1) { await page.locator('[data-testid^="chart-pane-header-"] .ph-title').last().click(); await addPane(page); } // 3 panes, appended (the 1–4 keys were retired)
  await expect(pane(page, 3)).toBeVisible();
  await expect(pane(page, 2)).toBeVisible();
}

async function dropCsv(page: Page, id: number, name: string, text: string) {
  await pane(page, id).evaluate((target, file) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([file.text], file.name, { type: 'text/csv' }));
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, { name, text });
  await acceptImport(page);
}

test('pane swap follows position, is one undo step, and self drops and cancellation do nothing', async ({ page }) => {
  await threePanes(page);
  const trace = page.locator('[data-testid^="trace-row-"]').first();
  await expect(trace).toContainText('P1');
  const firstBox = await pane(page, 1).boundingBox();
  const thirdBox = await pane(page, 3).boundingBox();
  if (!firstBox || !thirdBox) throw new Error('Panes are not visible');
  expect(thirdBox.y).toBeGreaterThan(firstBox.y);
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await header(page, 1).dispatchEvent('dragstart', { dataTransfer: transfer });
  await expect(header(page, 1)).toHaveClass(/pane-header-dragging/);
  await pane(page, 3).dispatchEvent('dragover', { dataTransfer: transfer });
  await expect(pane(page, 3).locator('.pane-drag-overlay--swap')).toHaveText('⇄ Swap with Pane 3');
  await pane(page, 3).dispatchEvent('drop', { dataTransfer: transfer });
  await header(page, 1).dispatchEvent('dragend', { dataTransfer: transfer });
  await expect(header(page, 1).locator('.ph-title')).toHaveText('Pane 3');
  await expect(header(page, 3).locator('.ph-title')).toHaveText('Pane 1');
  await expect(trace).toContainText('P3');
  await expect.poll(async () => (await pane(page, 1).boundingBox())?.y ?? -1).toBeGreaterThan(firstBox.y + 10);
  await expect.poll(async () => (await pane(page, 3).boundingBox())?.y ?? Infinity).toBeLessThan(thirdBox.y - 10);
  await page.keyboard.press('Control+z');
  await expect(header(page, 1).locator('.ph-title')).toHaveText('Pane 1');
  await expect(header(page, 3).locator('.ph-title')).toHaveText('Pane 3');
  await expect(trace).toContainText('P1');
  await expect.poll(async () => Math.abs(((await pane(page, 1).boundingBox())?.y ?? -1000) - firstBox.y)).toBeLessThan(3);

  const self = await page.evaluateHandle(() => new DataTransfer());
  await header(page, 1).dispatchEvent('dragstart', { dataTransfer: self });
  await pane(page, 1).dispatchEvent('dragover', { dataTransfer: self });
  await expect(pane(page, 1).locator('.pane-drag-overlay')).toHaveCount(0);
  await pane(page, 1).dispatchEvent('drop', { dataTransfer: self });
  await header(page, 1).dispatchEvent('dragend', { dataTransfer: self });
  await expect(trace).toContainText('P1');
  await expect(header(page, 1).locator('.ph-title')).toHaveText('Pane 1');

  const cancelled = await page.evaluateHandle(() => new DataTransfer());
  await header(page, 1).dispatchEvent('dragstart', { dataTransfer: cancelled });
  await pane(page, 3).dispatchEvent('dragover', { dataTransfer: cancelled });
  await expect(pane(page, 3).locator('.pane-drag-overlay--swap')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pane(page, 3).locator('.pane-drag-overlay')).toHaveCount(0);
  await header(page, 1).dispatchEvent('dragend', { dataTransfer: cancelled });
  await expect(header(page, 1)).not.toHaveClass(/pane-header-dragging/);
  await expect(trace).toContainText('P1');
  const ended = await page.evaluateHandle(() => new DataTransfer());
  await header(page, 1).dispatchEvent('dragstart', { dataTransfer: ended });
  await pane(page, 3).dispatchEvent('dragover', { dataTransfer: ended });
  await expect(pane(page, 3).locator('.pane-drag-overlay--swap')).toBeVisible();
  await header(page, 1).dispatchEvent('dragend', { dataTransfer: ended });
  await expect(pane(page, 3).locator('.pane-drag-overlay')).toHaveCount(0);
});

test('trace and file drags describe each destination and refuse incompatible drops', async ({ page }) => {
  await threePanes(page);
  await dropCsv(page, 2, 'frequency.csv', frequencyCsv);
  await expect(page.getByTestId('chart-plot-pane-2')).toBeVisible();
  await dropCsv(page, 3, 'time.csv', timeCsv);
  const time = page.locator('[data-testid^="trace-row-"]').filter({ hasText: 'time.csv' }).first();
  await expect(time).toContainText('P3');
  const frequency = page.locator('[data-testid^="trace-row-"]').first();
  await expect(frequency).toContainText('P1');
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await frequency.dispatchEvent('dragstart', { dataTransfer: transfer });
  await expect(pane(page, 1).locator('.pane-drag-overlay--already')).toHaveText('Already in Pane 1');
  await expect(pane(page, 2).locator('.pane-drag-overlay--move')).toHaveText(/^Move .+ here$/);
  await expect(pane(page, 3).locator('.pane-drag-overlay--refused')).toHaveText('This pane is in seconds');
  await frequency.dispatchEvent('dragend', { dataTransfer: transfer });
  await expect(pane(page, 2).locator('.pane-drag-overlay')).toHaveCount(0);

  const timeTransfer = await page.evaluateHandle(() => new DataTransfer());
  await time.dispatchEvent('dragstart', { dataTransfer: timeTransfer });
  await pane(page, 2).dispatchEvent('dragover', { dataTransfer: timeTransfer });
  await expect(pane(page, 2).locator('.pane-drag-overlay--refused')).toHaveText('This pane is in hertz');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await pane(page, 2).dispatchEvent('drop', { dataTransfer: timeTransfer });
  await time.dispatchEvent('dragend', { dataTransfer: timeTransfer });
  await expect(pane(page, 2).getByRole('status')).toContainText('Pane 2 shows frequency');
  await expect(time).toContainText('P3');
  await expect(page.getByRole('alert')).toHaveCount(0);

  const fileTransfer = await page.evaluateHandle(() => { const transfer = new DataTransfer(); transfer.items.add(new File(['data'], 'drag.csv', { type: 'text/csv' })); return transfer; });
  await pane(page, 1).dispatchEvent('dragover', { dataTransfer: fileTransfer });
  await expect(pane(page, 1).locator('.pane-drag-overlay--open')).toHaveText('Drop here to open in Pane 1Opens the file and plots it');
  await expect(pane(page, 1).locator('.pane-drag-overlay')).toHaveClass(/is-target/);
  // The other places say what they would do too, less strongly.
  await expect(pane(page, 2).locator('.pane-drag-overlay')).toHaveText('Drop here to open in Pane 2');
  await expect(pane(page, 2).locator('.pane-drag-overlay')).not.toHaveClass(/is-target/);
  await expect(page.locator('.lp-file-over')).toHaveText('Drop here to open the file');
  await pane(page, 1).dispatchEvent('dragleave', { dataTransfer: fileTransfer });
  await expect(pane(page, 1).locator('.pane-drag-overlay')).toHaveCount(0);
});

test('a trace row moves between matching panes, keeps visibility, and can be added or undone', async ({ page }) => {
  await threePanes(page);
  await dropCsv(page, 2, 'frequency.csv', frequencyCsv);
  await dropCsv(page, 3, 'time.csv', timeCsv);
  const trace = page.locator('[data-testid^="trace-row-"]').first();
  const badge = trace.locator('.lp-pane-trigger__face');
  const handle = trace.locator('.lp-trace__handle');
  const checkbox = trace.getByRole('checkbox');

  await expect(badge).toHaveText('P1');
  await expect(handle).toBeVisible();
  await expect(handle).toHaveAttribute('title', 'Drag onto a pane');
  const glyph = await handle.evaluate(element => {
    const style = getComputedStyle(element, '::before');
    return { content: style.content, fontSize: style.fontSize };
  });
  expect(glyph).toEqual({ content: '"⠿"', fontSize: '11px' });
  await checkbox.uncheck();
  await trace.focus();
  await handle.dragTo(pane(page, 2).locator('.ph-title'));
  await expect(badge).toHaveText('P2');
  await expect(checkbox).not.toBeChecked();

  await trace.locator('.lp-name').dragTo(pane(page, 3).locator('.ph-title'));
  await expect(badge).toHaveText('P2');
  await page.keyboard.press('Control+z');
  await expect(badge).toHaveText('P1');
  await expect(checkbox).not.toBeChecked();

  await page.keyboard.down('Alt');
  await handle.dragTo(pane(page, 2).locator('.ph-title'));
  await page.keyboard.up('Alt');
  await expect(badge).toHaveText('P1P2');
  await expect(checkbox).not.toBeChecked();

  // Ctrl copies too, and the toast of a move can keep the trace in both panes.
  await page.keyboard.press('Control+z');
  await expect(badge).toHaveText('P1');
  const copy = await page.evaluateHandle(() => new DataTransfer());
  await trace.dispatchEvent('dragstart', { dataTransfer: copy });
  await pane(page, 2).dispatchEvent('dragover', { dataTransfer: copy });
  await expect(pane(page, 2).locator('.pane-drag-overlay__detail')).toHaveText('Hold Ctrl to copy');
  await pane(page, 2).dispatchEvent('dragover', { dataTransfer: copy, ctrlKey: true });
  await expect(pane(page, 2).locator('.pane-drag-overlay')).toHaveText(/^Copy .+ hereIt stays in Pane 1$/);
  await pane(page, 2).dispatchEvent('drop', { dataTransfer: copy, ctrlKey: true });
  await trace.dispatchEvent('dragend', { dataTransfer: copy });
  await expect(badge).toHaveText('P1P2');
  await page.keyboard.press('Control+z');
  await handle.dragTo(pane(page, 2).locator('.ph-title'));
  await expect(badge).toHaveText('P2');
  await expect(page.getByText(/moved to Pane 2/)).toBeVisible();
  await page.getByRole('button', { name: 'Keep in both' }).click();
  await expect(badge).toHaveText('P1P2');
});

test('a file dropped on the left panel is only opened, and Plot in the message plots it', async ({ page }) => {
  await page.goto('/app.html');
  const transfer = await page.evaluateHandle(text => { const data = new DataTransfer(); data.items.add(new File([text], 'filter.s1p')); return data; }, '# Hz S DB R 50\n1e9 -10 0\n2e9 -20 0\n');
  const panel = page.locator('aside.lp');
  await panel.dispatchEvent('dragover', { dataTransfer: transfer });
  await expect(panel.locator('.lp-file-over')).toHaveText('Drop here to open the fileOpens it without plotting');
  await panel.dispatchEvent('drop', { dataTransfer: transfer });
  await expect(panel.locator('.lp-file-over')).toHaveCount(0);
  const badge = page.locator('[data-testid^="trace-row-"]').first().locator('.lp-pane-trigger__face');
  await expect(badge).toHaveText('—');
  await expect(page.getByText('filter.s1p opened, nothing plotted yet')).toBeVisible();
  await page.getByRole('button', { name: 'Plot', exact: true }).click();
  await expect(badge).toHaveText('P1');
  await page.keyboard.press('Control+z');
  await expect(badge).toHaveText('—');
});

test('the pane that takes a dropped file or trace becomes the selected pane', async ({ page }) => {
  await threePanes(page);
  const target = page.getByTestId('footer-target');
  const select = (number: number) => pane(page, number).locator('.ph-title').click();
  await select(1);
  await expect(target).toContainText('Pane 1');
  await dropCsv(page, 3, 'frequency.csv', frequencyCsv);
  await expect(target).toContainText('Pane 3');
  await select(1);
  await page.locator('[data-testid^="trace-row-"]').first().locator('.lp-trace__handle').dragTo(pane(page, 2).locator('.ph-title'));
  await expect(target).toContainText('Pane 2');
});

test('dragging a created trace leaves its parent in place', async ({ page }) => {
  await threePanes(page);
  await dropCsv(page, 2, 'frequency.csv', frequencyCsv);
  const parent = page.locator('[data-testid^="trace-row-"]').first();
  await parent.locator('.lp-trace-grid').click({ position: { x: 2, y: 8 } });
  const card = await addAnalysis(page, 'Smooth');
  await card.getByRole('button', { name: 'Create trace' }).click();
  const created = page.locator('[data-testid^="trace-row-"]').filter({ has: page.locator('.lp-trace__fx') });
  await expect(created.locator('.lp-pane-trigger__face')).toHaveText('P1');
  await created.locator('.lp-trace__handle').dragTo(pane(page, 2).locator('.ph-title'));
  await expect(created.locator('.lp-pane-trigger__face')).toHaveText('P2');
  await expect(parent.locator('.lp-pane-trigger__face')).toHaveText('P1');
});
