// @vitest-environment jsdom
import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EyeMaskSettings } from '../../src/components/analysis/EyeMaskSettings';
import { EyeMaskWizard } from '../../src/components/analysis/EyeMaskWizard';
import { defaultMaskTemplate } from '../../src/domain/analysis/eye/mask-templates';
import type { SavedEyeMask } from '../../src/domain/analysis/eye/mask-templates';
import { addSavedMask, getSavedMasks, SAVED_MASKS_KEY, writeSavedMasks } from '../../src/domain/analysis/eye/saved-masks';
import { ToastProvider } from '../../src/stores/toast-store';
import type { AnalysisInstance } from '../../src/types/analysis-instance';

const firstMask: SavedEyeMask = { id: 'hex', name: 'My hex', note: 'From our lab', ...defaultMaskTemplate('hexagon', 'normalized') };
const secondMask: SavedEyeMask = { id: 'rectangle', name: 'My rectangle', ...defaultMaskTemplate('rectangle', 'normalized') };

function MaskCard({ id, mask }: { id: string; mask?: SavedEyeMask }) {
  const [params, setParams] = useState<AnalysisInstance['params']>(() => mask
    ? { mask: `user:${mask.id}`, userMask: JSON.stringify(mask) } : {});
  const instance: AnalysisInstance = {
    id, params, toolId: 'eye-diagram', source: { traceId: null }, collapsed: false, outputTraceId: null,
  };
  return <section aria-label={id}>
    <EyeMaskSettings instance={instance} before={[]} after={{
      id: 'shading', label: 'Shading', control: { type: 'select', value: 'Trace hue', onOpen: () => undefined },
    }} onParams={patch => setParams(current => ({ ...current, ...patch }))} />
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
  it('validates size live, keeps values on Back and saves a trimmed definition with Enter', async () => {
    const user = userEvent.setup();
    const save = vi.fn<(mask: SavedEyeMask) => string | undefined>();
    render(<EyeMaskWizard masks={[firstMask]} onSave={save} onClose={() => undefined} />);
    const preview = () => screen.getByRole('img', { name: 'Eye mask preview' });
    expect(screen.getByRole('button', { name: 'Hexagon' })).toHaveFocus();
    expect(screen.getByText('1 of 3')).toBeVisible();
    const original = preview().querySelector('polygon')?.getAttribute('points');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    const x1 = screen.getByRole('spinbutton', { name: 'X1 (UI)' });
    expect(x1).toHaveFocus();
    expect(preview().querySelector('[data-dimension="x1"]')).not.toBeNull();
    fireEvent.change(x1, { target: { value: '0.5' } });
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(x1).toHaveAccessibleDescription('Use 0 to less than 0.5 UI.');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('spinbutton', { name: 'X1 (UI)' })).toHaveValue(0.5);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'X1 (UI)' }), { target: { value: '0.16' } });
    expect(preview().querySelector('polygon')?.getAttribute('points')).not.toBe(original);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('3 of 3')).toBeVisible();
    expect(preview()).toBeVisible();
    const name = screen.getByRole('textbox', { name: 'Name' });
    expect(name).toHaveFocus();
    await user.type(name, '  MY HEX  ');
    expect(name).toHaveAccessibleDescription('A saved mask already has this name.');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: '  New hex  ' } });
    const note = screen.getByRole('textbox', { name: 'Note (optional)' });
    fireEvent.change(note, { target: { value: 'x'.repeat(201) } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(note, { target: { value: '  Lab note  ' } });
    await user.keyboard('{Enter}');
    expect(save).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^[a-f0-9]{32}$/), name: 'New hex', note: 'Lab note',
      shape: 'hexagon', amplitude: 'normalized', params: { x1: 0.16, x2: 0.35, y1: 0.3 }, bars: { upper: 0.2, lower: 0.2 },
    });
  });

  it('shows absolute voltage bar fields only when enabled and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<ToastProvider><MaskCard id="first" /></ToastProvider>);
    const mask = screen.getByRole('button', { name: 'Mask', exact: true });
    await user.click(mask);
    await user.click(screen.getByRole('menuitem', { name: 'New mask…' }));
    await user.click(screen.getByRole('button', { name: 'Octagon' }));
    await user.click(screen.getByRole('button', { name: 'Volts' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('spinbutton', { name: 'Y2 (V)' })).toHaveValue(-0.22);
    const bars = screen.getByRole('checkbox', { name: 'Top and bottom bars' });
    expect(bars).not.toBeChecked();
    await user.click(bars);
    expect(screen.getByRole('spinbutton', { name: 'Top limit (V)' })).toHaveValue(0.7);
    expect(screen.getByRole('spinbutton', { name: 'Bottom limit (V)' })).toHaveValue(-0.7);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mask).toHaveFocus();
    expect(getSavedMasks()).toEqual([]);
  });
});

describe('My masks', () => {
  it('selects a wizard mask in its opening card and makes it searchable by note in other cards', async () => {
    const user = userEvent.setup();
    render(<ToastProvider><MaskCard id="first" /><MaskCard id="second" /></ToastProvider>);
    const first = within(screen.getByRole('region', { name: 'first' }));
    const second = within(screen.getByRole('region', { name: 'second' }));
    await user.click(first.getByRole('button', { name: 'Mask', exact: true }));
    await user.click(screen.getByRole('menuitem', { name: 'New mask…' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Local mask');
    await user.type(screen.getByRole('textbox', { name: 'Note (optional)' }), 'Lab notes');
    await user.click(screen.getByRole('button', { name: 'Save' }));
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
    render(<ToastProvider><MaskCard id="first" mask={firstMask} /><MaskCard id="second" /></ToastProvider>);
    const first = within(screen.getByRole('region', { name: 'first' })).getByRole('button', { name: 'Mask', exact: true });
    const second = within(screen.getByRole('region', { name: 'second' })).getByRole('button', { name: 'Mask', exact: true });
    await user.click(second);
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
    render(<ToastProvider><MaskCard id="first" mask={firstMask} /></ToastProvider>);
    writeSavedMasks([{ ...firstMask, note: 'Changed note' }]);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SAVED_MASKS_KEY })); });
    const trigger = screen.getByRole('button', { name: 'Mask', exact: true });
    expect(trigger).toHaveAttribute('title', firstMask.note);
    await user.click(trigger);
    expect(screen.getByRole('menuitemcheckbox', { name: /not in My masks/ })).toBeChecked();
    expect(screen.getByRole('menuitemcheckbox', { name: /^My hex\s*Hexagon$/ })).not.toBeChecked();
  });
});
