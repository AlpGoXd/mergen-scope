// @vitest-environment jsdom
import { useReducer } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EyeMaskSettings } from '../../src/components/analysis/EyeMaskSettings';
import { EyeMaskWizard } from '../../src/components/analysis/EyeMaskWizard';
import { defaultMaskTemplate } from '../../src/domain/analysis/eye/mask-templates';
import type { SavedEyeMask } from '../../src/domain/analysis/eye/mask-templates';
import { addSavedMask, getSavedMasks, SAVED_MASKS_KEY, writeSavedMasks } from '../../src/components/analysis/saved-masks-storage';
import {
  AnalysisDispatchContext, AnalysisStateContext, analysisReducer, defaultAnalysisState, useAnalysisDispatch, useAnalysisState,
} from '../../src/stores/analysis-store';
import { ToastProvider } from '../../src/stores/toast-store';
import type { AnalysisInstance } from '../../src/types/analysis-instance';

HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute('open', ''); };
HTMLDialogElement.prototype.close ??= function () { this.removeAttribute('open'); };

const firstMask: SavedEyeMask = { id: 'hex', name: 'My hex', note: 'From our lab', ...defaultMaskTemplate('hexagon', 'normalized') };
const secondMask: SavedEyeMask = { id: 'rectangle', name: 'My rectangle', ...defaultMaskTemplate('rectangle', 'normalized') };

function MaskCards({ cards }: { cards: { id: string; mask?: SavedEyeMask }[] }) {
  const [state, dispatch] = useReducer(analysisReducer, cards, entries => ({
    ...defaultAnalysisState,
    analyses: entries.map(({ id, mask }): AnalysisInstance => ({
      id, toolId: 'eye-diagram', source: { traceId: null }, collapsed: false, outputTraceId: null,
      params: mask ? { mask: `user:${mask.id}`, userMask: JSON.stringify(mask) } : {},
    })),
  }));
  return <ToastProvider>
    <AnalysisStateContext.Provider value={state}>
      <AnalysisDispatchContext.Provider value={dispatch}>
        {cards.map(({ id }) => <MaskCard key={id} id={id} />)}
      </AnalysisDispatchContext.Provider>
    </AnalysisStateContext.Provider>
  </ToastProvider>;
}

function MaskCard({ id }: { id: string }) {
  const { analyses } = useAnalysisState();
  const dispatch = useAnalysisDispatch();
  const instance = analyses.find(card => card.id === id);
  if (!instance) throw new Error(`Missing card ${id}`);
  return <section aria-label={id}>
    <EyeMaskSettings instance={instance} onParams={params => dispatch({ type: 'SET_ANALYSIS_PARAMS', payload: { id, params } })} />
  </section>;
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  });
  window.dispatchEvent(new StorageEvent('storage', { key: SAVED_MASKS_KEY }));
});
afterEach(() => vi.unstubAllGlobals());

describe('New mask wizard', () => {
  it('validates the one-window form and saves a trimmed definition with Enter', async () => {
    const user = userEvent.setup();
    const save = vi.fn<(mask: SavedEyeMask) => string | undefined>();
    render(<EyeMaskWizard masks={[firstMask]} onSave={save} onClose={() => undefined} onImport={() => undefined} />);
    const preview = () => screen.getByRole('img', { name: 'Eye mask preview' });
    const saveButton = screen.getByRole('button', { name: 'Save mask' });
    expect(saveButton).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Hexagon' })).toBeChecked();
    expect(screen.getByText('Hexagon · X1 0.15 UI · X2 0.35 UI · Y1 0.3 · Bars +0.2 / −0.2')).toBeVisible();
    const points = () => preview().querySelector('polygon')?.getAttribute('points');
    const original = points();
    const x1 = screen.getByRole('spinbutton', { name: 'X1 (UI)' });
    await user.click(x1);
    expect(preview().querySelector('[data-dimension="x1"]')).toHaveAttribute('stroke', 'var(--text)');
    const name = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: '  New hex  ' } });
    expect(saveButton).toBeEnabled();
    fireEvent.change(x1, { target: { value: '0.5' } });
    expect(saveButton).toBeDisabled();
    expect(x1).toHaveAccessibleDescription('Use 0 to less than 0.5 UI.');
    expect(points()).toBe(original);
    fireEvent.change(x1, { target: { value: '0.16' } });
    expect(points()).not.toBe(original);
    await user.click(name);
    fireEvent.change(name, { target: { value: '  MY HEX  ' } });
    expect(name).toHaveAccessibleDescription('A saved mask already has this name.');
    expect(saveButton).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: '  New hex  ' } });
    const note = screen.getByRole('textbox', { name: 'Note (optional)' });
    fireEvent.change(note, { target: { value: 'x'.repeat(201) } });
    expect(saveButton).toBeDisabled();
    fireEvent.change(note, { target: { value: '  Lab note  ' } });
    await user.keyboard('{Enter}');
    expect(save).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^[a-f0-9]{32}$/), name: 'New hex', note: 'Lab note',
      shape: 'hexagon', amplitude: 'normalized', params: { x1: 0.16, x2: 0.35, y1: 0.3 }, bars: { upper: 0.2, lower: 0.2 },
    });
  });

  it('shows voltage limits from the eye middle only when bars are enabled and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<MaskCards cards={[{ id: 'first' }]} />);
    const mask = screen.getByRole('button', { name: 'Mask', exact: true });
    await user.click(mask);
    await user.click(screen.getByRole('menuitem', { name: 'New mask…' }));
    await user.click(screen.getByRole('radio', { name: 'Octagon' }));
    await user.click(screen.getByRole('radio', { name: 'Volts' }));
    expect(screen.getByRole('spinbutton', { name: 'Y2 (V)' })).toHaveValue(-0.22);
    const bars = screen.getByRole('checkbox', { name: 'Top and bottom bars' });
    expect(bars).not.toBeChecked();
    await user.click(bars);
    const top = screen.getByRole('spinbutton', { name: 'Top limit (V from middle)' });
    expect(top).toHaveValue(0.7);
    expect(top).toHaveAccessibleDescription('Measured from the eye middle, like the inner mask.');
    expect(screen.getByRole('spinbutton', { name: 'Bottom limit (V from middle)' })).toHaveValue(-0.7);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mask).toHaveFocus();
    expect(getSavedMasks()).toEqual([]);
  });

  it('closes the wizard and opens the same CSV picker as the menu', async () => {
    const user = userEvent.setup();
    render(<MaskCards cards={[{ id: 'first' }]} />);
    const mask = screen.getByRole('button', { name: 'Mask', exact: true });
    const input = screen.getByLabelText('Import mask CSV');
    const openFile = vi.spyOn(input, 'click');
    await user.click(mask);
    await user.click(screen.getByRole('menuitem', { name: 'Import mask…' }));
    await user.click(mask);
    await user.click(screen.getByRole('menuitem', { name: 'New mask…' }));
    await user.click(screen.getByRole('button', { name: 'Import CSV…' }));
    expect(openFile).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mask).toHaveFocus();
  });
});

describe('My masks', () => {
  it('selects a wizard mask in its opening card and makes it searchable by note in other cards', async () => {
    const user = userEvent.setup();
    render(<MaskCards cards={[{ id: 'first' }, { id: 'second' }]} />);
    const first = within(screen.getByRole('region', { name: 'first' }));
    const second = within(screen.getByRole('region', { name: 'second' }));
    await user.click(first.getByRole('button', { name: 'Mask', exact: true }));
    await user.click(screen.getByRole('menuitem', { name: 'New mask…' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Local mask');
    await user.type(screen.getByRole('textbox', { name: 'Note (optional)' }), 'Lab notes');
    await user.click(screen.getByRole('button', { name: 'Save mask' }));
    expect(first.getByRole('button', { name: 'Mask', exact: true })).toHaveTextContent('Local mask');
    await user.click(second.getByRole('button', { name: 'Mask', exact: true }));
    await user.type(screen.getByRole('searchbox', { name: 'Search masks' }), 'lab notes');
    await user.click(screen.getByRole('menuitemcheckbox', { name: /Local mask/ }));
    expect(second.getByRole('button', { name: 'Mask', exact: true })).toHaveTextContent('Local mask');
  });

  it('deletes a library entry, keeps the selected copy, and restores its position with Undo', async () => {
    const user = userEvent.setup();
    addSavedMask(firstMask);
    addSavedMask(secondMask);
    render(<MaskCards cards={[{ id: 'first', mask: firstMask }, { id: 'second' }]} />);
    const first = within(screen.getByRole('region', { name: 'first' })).getByRole('button', { name: 'Mask', exact: true });
    const second = within(screen.getByRole('region', { name: 'second' })).getByRole('button', { name: 'Mask', exact: true });
    await user.click(second);
    const menu = screen.getByRole('menu', { name: 'Mask' });
    expect(Array.from(menu.querySelectorAll('[role^="menuitem"], .lp-menu__heading'), item => item.textContent).slice(0, 9))
      .toEqual(['New mask…', 'Import mask…', 'Custom points…', 'None', 'My masks', 'My hexHexagon',
        'My rectangleRectangle', 'Manage my masks…', 'Telecom (SDH/SONET)']);
    await user.click(screen.getByRole('menuitem', { name: 'Manage my masks…' }));
    const dialog = screen.getByRole('dialog', { name: 'Manage my masks' });
    expect(within(dialog).getAllByRole('button', { name: /^Delete / })).toHaveLength(2);
    await user.click(within(dialog).getByRole('button', { name: 'Delete My hex' }));
    expect(getSavedMasks()).toEqual([secondMask]);
    expect(first).toHaveTextContent('My hex');
    expect(first).toHaveAttribute('title', firstMask.note);
    await user.click(first);
    expect(screen.getByRole('menuitemcheckbox', { name: /My hex \(not in My masks\)/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getSavedMasks()).toEqual([firstMask, secondMask]);
    await user.click(first);
    expect(screen.getByRole('menuitemcheckbox', { name: /^My hex\s*Hexagon$/ })).toBeChecked();
  });

  it('keeps the card copy checked when another tab updates a mask with the same ID', async () => {
    const user = userEvent.setup();
    addSavedMask(firstMask);
    render(<MaskCards cards={[{ id: 'first', mask: firstMask }]} />);
    writeSavedMasks([{ ...firstMask, note: 'Changed note' }]);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SAVED_MASKS_KEY })); });
    const trigger = screen.getByRole('button', { name: 'Mask', exact: true });
    expect(trigger).toHaveAttribute('title', firstMask.note);
    await user.click(trigger);
    expect(screen.getByRole('menuitemcheckbox', { name: /not in My masks/ })).toBeChecked();
    expect(screen.getByRole('menuitemcheckbox', { name: /^My hex\s*Hexagon$/ })).not.toBeChecked();
  });

  it('renames the library and matching cards with Enter, keeps different geometry, and undoes the rename', async () => {
    const user = userEvent.setup();
    addSavedMask(firstMask);
    render(<MaskCards cards={[
      { id: 'first', mask: firstMask }, { id: 'second', mask: firstMask },
      { id: 'detached', mask: { ...firstMask, params: { ...firstMask.params, x1: 0.16 } } },
    ]} />);
    const trigger = (id: string) => within(screen.getByRole('region', { name: id }))
      .getByRole('button', { name: 'Mask', exact: true });
    await user.click(trigger('detached'));
    expect(screen.getByRole('menuitemcheckbox', { name: /not in My masks/ })).toBeChecked();
    await user.click(screen.getByRole('menuitem', { name: 'Manage my masks…' }));
    await user.click(screen.getByRole('button', { name: 'Rename My hex' }));
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Rename My hex' });
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, firstMask.name.length]);
    await user.keyboard('  Hex 2  ');
    await user.keyboard('{Enter}');
    expect(getSavedMasks()).toEqual([{ ...firstMask, name: 'Hex 2' }]);
    expect(trigger('first')).toHaveTextContent('Hex 2');
    expect(trigger('second')).toHaveTextContent('Hex 2');
    expect(trigger('first')).toHaveAttribute('title', firstMask.note);
    expect(trigger('detached')).toHaveTextContent('My hex');
    expect(screen.getByText('Renamed to Hex 2')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getSavedMasks()).toEqual([firstMask]);
    expect(trigger('first')).toHaveTextContent('My hex');
    expect(trigger('second')).toHaveTextContent('My hex');
  });

  it('keeps a duplicate open on blur, lets Escape cancel, and saves a valid rename on blur', async () => {
    const user = userEvent.setup();
    addSavedMask(firstMask);
    addSavedMask(secondMask);
    render(<MaskCards cards={[{ id: 'first' }]} />);
    await user.click(screen.getByRole('button', { name: 'Mask', exact: true }));
    await user.click(screen.getByRole('menuitem', { name: 'Manage my masks…' }));
    const rename = screen.getByRole('button', { name: 'Rename My hex' });
    await user.click(rename);
    const field = screen.getByRole('textbox', { name: 'Rename My hex' });
    await user.keyboard('  MY RECTANGLE ');
    await user.keyboard('{Enter}');
    expect(field).toHaveAccessibleDescription('A saved mask already has this name.');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(field).toBeVisible();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(getSavedMasks()).toEqual([firstMask, secondMask]);
    await user.keyboard('{Escape}');
    expect(field).not.toBeInTheDocument();
    expect(rename).toHaveFocus();
    expect(getSavedMasks()).toEqual([firstMask, secondMask]);
    await user.click(rename);
    await user.keyboard('Hex 2');
    await user.tab();
    expect(getSavedMasks()).toEqual([{ ...firstMask, name: 'Hex 2' }, secondMask]);
    expect(screen.getByText('Renamed to Hex 2')).toBeVisible();
  });
});
