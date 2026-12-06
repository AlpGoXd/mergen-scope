// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AnalysisInstanceCard } from '../../src/components/analysis/AnalysisInstanceCard';
import { EyeCardTabs } from '../../src/components/analysis/EyeCardTabs';
import { TraceReferenceLayer } from '../../src/components/chart/LinesLayer';
import { computeEye } from '../../src/domain/analysis/eye';
import { USB_PLL_SOURCE } from '../../src/domain/analysis/eye/clock';
import { AggregateWorkspaceProvider, initialWorkspaceState, useAggregateWorkspace, workspaceReducer } from '../../src/stores/aggregate-workspace-store';
import { eyeSignal } from './eye-signal';
import { makeTestTrace } from './helpers';

function mountEyeCard(symbols: number, fullGrid = false, wanderUI = 0, jitterUI = 0) {
  const signal = eyeSignal({ symbols, samplesPerUI: 12, wanderUI, wanderPeriodUI: 1024, jitterUI });
  const time = signal.time.map(seconds => seconds + 1e-9);
  const trace = makeTestTrace({
    id: 'ch1', name: 'CH1', domain: 'time', family: 'waveform', units: { x: 's', y: 'V' },
    data: Array.from(time, (freq, index) => ({ freq, amp: signal.value[index] ?? NaN })),
  });
  let state = workspaceReducer(initialWorkspaceState(), { slice: 'files', action: {
    type: 'ADD_PARSED_FILE', payload: { id: 'source', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [trace] } },
  } });
  if (fullGrid) state = workspaceReducer(state, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 4, maxGrid: 4 } });
  state = workspaceReducer(state, { slice: 'analysis', action: {
    type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId: trace.id } },
  } });
  let current: ReturnType<typeof useAggregateWorkspace> | undefined;
  function Card() {
    current = useAggregateWorkspace();
    const instance = current.state.analysis.analyses[0];
    return instance ? <>
      <AnalysisInstanceCard instance={instance} />
      <svg><TraceReferenceLayer traces={current.state.traces.derivedTraces}
        resolveColor={() => 'oklch(0.5 0.15 250)'} offset={{ left: 0, top: 0, width: 300, height: 200 }}
        xAxisMap={{ x: { scale: value => value * 300 } }} yAxisMap={{ y: { scale: value => -8 * Math.log10(value) } }} /></svg>
    </> : null;
  }
  const workspace = () => {
    if (!current) throw new Error('Missing workspace');
    return current;
  };
  render(<AggregateWorkspaceProvider><Card /></AggregateWorkspaceProvider>);
  act(() => workspace().historyDispatch({ type: 'change', command: { slice: 'restore', state } }));
  return { workspace, timing: computeEye({ time, value: signal.value }).timing };
}

const tab = (name: string | RegExp) => screen.getByRole('tab', { name });
const openSection = (name: RegExp) => {
  const head = screen.getByRole('button', { name });
  if (head.getAttribute('aria-expanded') !== 'true') fireEvent.click(head);
};

describe('Eye diagram card', () => {
  it('shows key numbers and Setup, Results and Plots tabs, with the Plots count following created outputs', async () => {
    const user = userEvent.setup();
    mountEyeCard(256);
    const keys = screen.getByLabelText('Key numbers');
    expect(Array.from(keys.querySelectorAll('dt'), cell => cell.textContent)).toEqual(['Height', 'Width', 'Q', 'TJ@1e-12']);
    expect(screen.getByRole('tablist', { name: 'Eye card sections' })).toBeVisible();
    expect(screen.getAllByRole('tab').map(item => item.textContent)).toEqual(['Setup', 'Results', 'Plots']);
    expect(tab('Results')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Results')).toHaveAttribute('aria-controls', screen.getByRole('tabpanel').id);
    expect(screen.getByRole('button', { name: /^Amplitude/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Levels', exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Create trace' })).not.toBeInTheDocument();

    await user.click(tab('Plots'));
    const plotTab = screen.getByTestId('eye-tab-plots');
    const plotPanel = screen.getByRole('tabpanel', { name: 'Plots' });
    expect(plotPanel).toHaveAttribute('data-testid', 'eye-panel-plots');
    expect(plotPanel).toHaveAttribute('aria-labelledby', plotTab.id);
    expect(plotTab).toHaveAttribute('aria-controls', plotPanel.id);
    const create = screen.getByRole('region', { name: 'Create trace' });
    await user.click(within(create).getByRole('button', { name: 'Bathtub', exact: true }));
    expect(plotTab).toHaveAccessibleName('Plots · 1');
    expect(screen.getByTestId('eye-output-bathtub')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Remove Bathtub', exact: true }));
    expect(plotTab).toHaveAccessibleName('Plots');
  });

  it('starts on Setup without a source trace', () => {
    render(<EyeCardTabs cardId="eye" hasSource={false} plotCount={0} setup="Setup content" results={null} plots={null} />);
    expect(tab('Setup')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Setup' })).toHaveTextContent('Setup content');
  });

  it('moves between tabs with the arrow keys and keeps the shown pane row under every tab', async () => {
    const user = userEvent.setup();
    mountEyeCard(256);
    expect(tab('Results')).toHaveAttribute('tabindex', '0');
    tab('Setup').focus();
    await user.keyboard('{ArrowRight}');
    expect(tab('Results')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Results')).toHaveFocus();
    expect(tab('Setup')).toHaveAttribute('tabindex', '-1');
    await user.keyboard('{ArrowRight}');
    expect(tab('Plots')).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowRight}');
    expect(tab('Setup')).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowLeft}');
    expect(tab('Plots')).toHaveFocus();
    for (const name of ['Setup', 'Results', 'Plots']) {
      await user.click(tab(name));
      expect(screen.getByText('Shown in')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Copy results' })).toBeVisible();
    }
  });

  it('keeps Shading above Signal, Clock and View, with a summary for each section', async () => {
    const user = userEvent.setup();
    mountEyeCard(256);
    await user.click(tab('Setup'));
    const signal = screen.getByRole('button', { name: /^Signal/ });
    const clock = screen.getByRole('button', { name: /^Clock/ });
    const view = screen.getByRole('button', { name: /^View/ });
    expect(signal).toHaveAttribute('aria-expanded', 'true');
    expect(clock).toHaveAttribute('aria-expanded', 'false');
    expect(view).toHaveAttribute('aria-expanded', 'false');
    expect(signal).toHaveTextContent('NRZ · 10.000 Gb/s');
    expect(clock).toHaveTextContent('Receiver · Standard · 6.0 MHz');
    expect(view).toHaveAccessibleName('View 2 UI · Whole trace');
    const shading = screen.getByRole('button', { name: 'Shading: Trace hue' });
    expect(shading).toBeVisible();
    expect(shading.compareDocumentPosition(signal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(signal);
    expect(shading).toBeVisible();
    await user.click(signal);
    expect(screen.getByRole('button', { name: 'Levels', exact: true })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Steady', exact: true })).not.toBeInTheDocument();
    await user.click(clock);
    await user.click(screen.getByRole('button', { name: 'Steady', exact: true }));
    expect(clock).toHaveTextContent('Steady');
    await user.click(tab('Results'));
    await user.click(tab('Setup'));
    expect(screen.getByRole('button', { name: /^Clock/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('starts with every result group closed until a group is toggled, and Expand all opens every group', async () => {
    const user = userEvent.setup();
    mountEyeCard(256);
    const head = (name: RegExp) => screen.getByRole('button', { name });
    const names = [/^Amplitude/, /^Timing/, /^ISI and equalization/, /^Mask no mask/, /^Statistics/];
    for (const name of names) expect(head(name)).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByRole('button', { name: 'Eye diagram actions', exact: true }));
    await user.click(screen.getByRole('menuitem', { name: 'Expand all groups' }));
    for (const name of names) expect(head(name)).toHaveAttribute('aria-expanded', 'true');
  });

  it('adds an Equalizer on the source from the ISI group, then shows and expands that card', async () => {
    const user = userEvent.setup();
    const { workspace } = mountEyeCard(256);
    const equalizers = () => workspace().state.analysis.analyses.filter(item => item.toolId === 'equalizer');
    expect(screen.queryByText('Try a CTLE / FFE on this signal.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^ISI and equalization/ }));
    expect(screen.getByText('Try a CTLE / FFE on this signal.')).toBeVisible();
    expect(equalizers()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Equalize…', exact: true }));
    expect(equalizers()).toHaveLength(1);
    expect(equalizers()[0]?.source.traceId).toBe('ch1');
    expect(screen.queryByRole('button', { name: 'Equalize…', exact: true })).not.toBeInTheDocument();

    const id = equalizers()[0]?.id;
    if (!id) throw new Error('Missing Equalizer');
    act(() => workspace().historyDispatch({ type: 'change', command: { slice: 'analysis', action: { type: 'SET_ANALYSIS_COLLAPSED', payload: { id, collapsed: true } } } }));
    await user.click(screen.getByRole('button', { name: 'Show Equalizer', exact: true }));
    expect(equalizers()).toHaveLength(1);
    expect(equalizers()[0]?.collapsed).toBeFalsy();
  });

  it('collapses the card to its key numbers', async () => {
    const user = userEvent.setup();
    mountEyeCard(256);
    const head = document.querySelector('.an-card__head');
    if (!head) throw new Error('Missing card head');
    await user.click(head);
    expect(document.querySelector('.an-card__summary')?.textContent).toMatch(/^H \S+ V · W \S+ UI/);
  });

  it('puts the only Mask picker inside the group, collapsed by default', async () => {
    const user = userEvent.setup();
    mountEyeCard(256);
    const group = screen.getByRole('button', { name: 'Mask no mask' });
    expect(group).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Mask', exact: true })).not.toBeInTheDocument();
    await user.click(group);
    const body = document.getElementById(group.getAttribute('aria-controls') ?? '');
    const picker = screen.getByRole('button', { name: 'Mask', exact: true });
    expect(body).toContainElement(picker);
    expect(picker).toHaveTextContent('None');
    await user.click(group);
    expect(picker).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Eye diagram actions', exact: true }));
    await user.click(screen.getByRole('menuitem', { name: 'Expand all groups' }));
    expect(picker).toBeVisible();
  });

  it('updates the estimated jitter, width and live Bathtub tag when Target BER changes', async () => {
    const user = userEvent.setup();
    mountEyeCard(4096, false, 0, 0.03);
    await user.click(screen.getByRole('button', { name: /Statistics estimated TJ/ }));
    expect(screen.getByText(/Below .* UI these are rough/)).toBeVisible();
    const value = (label: string) => screen.getByText(label, { exact: true }).nextElementSibling?.textContent;
    const tj = value('TJ @ 1e-12');
    const width = value('Eye width @ 1e-12');
    expect(tj).toMatch(/UI.*ps/);
    expect(width).toMatch(/UI.*ps/);
    await user.click(tab(/^Plots/));
    await user.click(screen.getByRole('button', { name: 'Bathtub', exact: true }));
    const tag = screen.getByTestId('bathtub-reference');
    expect(tag).toHaveTextContent(/W @ 1e-12 0\.\d+ UI/);
    expect(width).toContain(tag.textContent?.match(/(0\.\d+ UI)/)?.[1]);
    expect(tag.querySelectorAll('.ln-dot')).toHaveLength(2);
    await user.click(tab('Results'));
    await user.click(screen.getByRole('button', { name: 'Target BER', exact: true }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: '1e-9', exact: true }));
    await waitFor(() => expect(value('TJ @ 1e-9')).not.toEqual(tj));
    expect(value('Eye width @ 1e-9')).not.toEqual(width);
    expect(tag).toHaveTextContent(/W @ 1e-9 0\.\d+ UI/);
    expect(value('Eye width @ 1e-9')).toContain(tag.textContent?.match(/(0\.\d+ UI)/)?.[1]);
  });

  it('explains missing tail fits in a short capture', () => {
    mountEyeCard(256);
    openSection(/^Statistics/);
    expect(screen.getByText('RJ rms', { exact: true }).nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText(/Too few distinct crossings in the tails/)).toBeVisible();
  });

  it('searches mask aliases, shows measurements, and only applies valid Custom points', async () => {
    const user = userEvent.setup();
    const { workspace } = mountEyeCard(256);
    await user.click(screen.getByRole('button', { name: 'Mask no mask' }));
    const control = screen.getByRole('button', { name: 'Mask', exact: true });
    await user.click(control);
    const search = screen.getByRole('searchbox', { name: 'Search masks' });
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: 'oc-48' } });
    const preset = screen.getByRole('menuitemcheckbox', { name: /STM-16/ });
    expect(preset).toHaveAttribute('title', expect.stringContaining('Figure 2/G.957'));
    expect(screen.getAllByRole('menuitemcheckbox')).toHaveLength(1);
    await user.click(preset);
    expect(screen.getByRole('button', { name: /^Mask STM-16/ })).toBeVisible();
    expect(screen.getByText('Margin', { exact: true })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'RX' })).toBeNull();
    await user.click(control);
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Custom points…' }));
    const points = screen.getByRole('textbox', { name: 'Polygon 1' });
    fireEvent.change(points, { target: { value: '0.4,0.25\n0.6,0.25' } });
    await user.click(screen.getByRole('button', { name: 'Apply mask' }));
    expect(screen.getByRole('alert')).toHaveTextContent('at least 3');
    expect(workspace().state.analysis.analyses[0]?.params['customMask']).toBe('');
    await user.click(screen.getByRole('button', { name: 'Volts', exact: true }));
    await user.click(screen.getByRole('button', { name: 'Add polygon' }));
    await user.click(screen.getByRole('button', { name: 'Remove polygon 2' }));
    fireEvent.change(points, { target: { value: '0.4,-0.25\n0.6,-0.25\n0.5,0.25' } });
    await user.click(screen.getByRole('button', { name: 'Apply mask' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(workspace().state.analysis.analyses[0]?.params['customMask']).toContain('# amplitude: volts');
  });

  it('lists the electrical masks in order and shows TX / RX only for PCIe 1.x', async () => {
    const user = userEvent.setup();
    const { workspace } = mountEyeCard(256);
    await user.click(screen.getByRole('button', { name: 'Mask no mask' }));
    const control = screen.getByRole('button', { name: 'Mask', exact: true });
    await user.click(control);
    const menu = screen.getByRole('menu', { name: 'Mask', exact: true });
    expect(Array.from(menu.querySelectorAll('[role^="menuitem"]'), row => row.textContent).slice(0, 4))
      .toEqual(['New mask…', 'Import mask…', 'Custom points…', 'None']);
    expect(Array.from(menu.querySelectorAll('.lp-menu__heading'), heading => heading.textContent))
      .toEqual(['Telecom (SDH/SONET)', 'Ethernet', 'HDMI', 'PCI Express', 'USB']);
    const search = screen.getByRole('searchbox', { name: 'Search masks' });
    fireEvent.change(search, { target: { value: 'PCIe Gen1' } });
    const pcie = within(menu).getByRole('menuitemcheckbox', { name: /^PCIe 1\.x/ });
    expect(pcie).toHaveAttribute('title', expect.stringContaining('PCI Express Base Specification 1.1'));
    await user.click(pcie);
    const point = within(screen.getByRole('group', { name: 'Test point' }));
    expect(point.getByRole('button', { name: 'TX', pressed: true })).toBeVisible();
    await user.click(point.getByRole('button', { name: 'RX', pressed: false }));
    expect(point.getByRole('button', { name: 'RX', pressed: true })).toBeVisible();
    expect(workspace().state.analysis.analyses[0]?.params).toMatchObject({ mask: 'pcie-1', maskTestPoint: 'rx' });

    await user.click(control);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search masks' }), { target: { value: 'TMDS' } });
    const hdmi = screen.getByRole('menuitemcheckbox', { name: /^HDMI 1\.4 TMDS \(TP1\)/ });
    expect(hdmi).toHaveAttribute('title', expect.stringContaining('ST AN5121 Rev 3, Figure 4'));
    await user.click(hdmi);
    expect(screen.queryByRole('group', { name: 'Test point' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Mask HDMI 1\.4 TMDS/ })).toBeVisible();
  });

  it('finds the six USB 2.0 templates and shows the USB 3.2 minimum limits', async () => {
    const user = userEvent.setup();
    mountEyeCard(256);
    await user.click(screen.getByRole('button', { name: 'Mask no mask' }));
    await user.click(screen.getByRole('button', { name: 'Mask', exact: true }));
    const menu = within(screen.getByRole('menu', { name: 'Mask', exact: true }));
    const search = screen.getByRole('searchbox', { name: 'Search masks' });
    fireEvent.change(search, { target: { value: 'USB 2' } });
    expect(menu.getAllByRole('menuitemcheckbox').map(row => row.textContent)).toEqual(
      [1, 2, 3, 4, 5, 6].map(template => `USB 2.0 HS Template ${template}480 Mb/s`),
    );
    fireEvent.change(search, { target: { value: 'USB 3.1' } });
    await user.click(menu.getByRole('menuitemcheckbox', { name: /^USB 3\.2 Gen 2/ }));
    expect(screen.getByText('≥ 70 mV, ≥ 0.329 UI')).toBeVisible();
    expect(screen.getByText(/^Universal Serial Bus 3\.2 Specification Revision 1\.1/)).toBeVisible();
  });

  it('lists the TP2_EQ presets in order and updates Mask rows for the found rate', async () => {
    const user = userEvent.setup();
    mountEyeCard(256);
    await user.click(screen.getByRole('button', { name: 'Mask no mask' }));
    const control = screen.getByRole('button', { name: 'Mask', exact: true });
    await user.click(control);
    const hdmi = screen.getAllByRole('menuitemcheckbox', { name: /^HDMI/ });
    expect(hdmi.map(row => row.textContent)).toEqual([
      'HDMI 1.4 TMDS (TP1)≤ 3.4 Gb/s',
      'HDMI 2.0 TMDS (TP2_EQ)3.4–6.0 Gb/s · after equalizer',
      'HDMI 2.1 FRL (TP2_EQ)3–12 Gb/s per lane · after equalizer',
    ]);
    await user.click(screen.getByRole('menuitemcheckbox', { name: /^HDMI 2\.1 FRL/ }));
    expect(screen.getByText('At 10.00 Gb/s: ≥ 120 mV, ≥ 0.37 UI')).toBeVisible();
    expect(screen.getByText(/^ST AN5121 Rev 3, Figure 6/)).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Test point' })).toBeNull();

    await user.click(control);
    await user.click(screen.getByRole('menuitemcheckbox', { name: /^HDMI 2\.0 TMDS/ }));
    expect(screen.getByText('HDMI 2.0 TP2_EQ applies to 3.4–6.0 Gb/s; this eye is 10.0 Gb/s.')).toBeVisible();
    expect(screen.getByText(/^ST AN5121 Rev 3, Figure 5/)).toBeVisible();
    expect(screen.getByText('Hits', { exact: true }).nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText('Margin', { exact: true }).nextElementSibling).toHaveTextContent('—');
  });

  it('keeps the active mask when an imported CSV is malformed', async () => {
    const { workspace } = mountEyeCard(256);
    fireEvent.click(screen.getByRole('button', { name: 'Mask no mask' }));
    const input = screen.getByLabelText('Import mask CSV');
    const importFile = (contents: string) => {
      const file = new File([contents], 'mask.csv', { type: 'text/csv' });
      Object.defineProperty(file, 'text', { value: async () => contents });
      fireEvent.change(input, { target: { files: [file] } });
    };
    importFile('# amplitude: volts\npolygon,time_ui,amplitude\nLab,0.4,-0.25\nLab,0.6,-0.25\nLab,0.5,0.25');
    await waitFor(() => expect(workspace().state.analysis.analyses[0]?.params['mask']).toBe('imported'));
    const saved = workspace().state.analysis.analyses[0]?.params['importedMask'];
    expect(saved).toContain('1,0.4,-0.25');
    importFile('polygon,time_ui,amplitude\nLab,0.5,NaN');
    expect(await screen.findByRole('alert')).toHaveTextContent('Mask CSV row 2');
    expect(workspace().state.analysis.analyses[0]?.params).toMatchObject({ mask: 'imported', importedMask: saved });
  });

  it('toggles a select at its control, switches selects and dismisses on Escape or outside press', async () => {
    const user = userEvent.setup();
    mountEyeCard(256);
    await user.click(tab('Setup'));
    const card = screen.getByRole('article', { name: 'Eye diagram' });
    const shading = within(card).getByRole('button', { name: 'Shading: Trace hue' });
    const levels = within(card).getByRole('button', { name: 'Levels', exact: true });
    const shadingMenu = () => screen.queryByRole('menu', { name: 'Shading' });
    const levelsMenu = () => screen.queryByRole('menu', { name: 'Levels' });

    await user.click(shading);
    expect(shadingMenu()).toBeVisible();
    await user.click(within(shading).getByText('', { selector: '.ramp-swatch > span' }));
    expect(shadingMenu()).not.toBeInTheDocument();
    expect(shading).toHaveFocus();

    await user.click(shading);
    await user.click(levels);
    expect(shadingMenu()).not.toBeInTheDocument();
    expect(levelsMenu()).toBeVisible();
    await user.keyboard('{Escape}');
    expect(levelsMenu()).not.toBeInTheDocument();

    await user.click(levels);
    expect(levelsMenu()).toBeVisible();
    await user.click(card);
    expect(levelsMenu()).not.toBeInTheDocument();
  });

  it('renames the card in place and restores its default name when cleared', () => {
    mountEyeCard(256);
    const rename = (current: string, next: string) => {
      fireEvent.click(screen.getByRole('button', { name: `${current} actions`, exact: true }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename', exact: true }));
      const input = screen.getByRole('textbox', { name: 'Eye card name' });
      fireEvent.change(input, { target: { value: next } });
      fireEvent.blur(input);
    };
    rename('Eye diagram', 'Reference capture');
    expect(screen.getByRole('article', { name: 'Reference capture' })).toBeVisible();
    rename('Reference capture', '');
    expect(screen.getByRole('article', { name: 'Eye diagram' })).toBeVisible();
  });

  it('saves sorted Custom levels and keeps the last valid voltages when an edit fails', async () => {
    const user = userEvent.setup();
    const { workspace } = mountEyeCard(256);
    await user.click(tab('Setup'));
    await user.click(screen.getByRole('button', { name: 'Levels', exact: true }));
    const menu = within(screen.getByRole('menu', { name: 'Levels' }));
    expect(menu.getAllByRole('menuitemcheckbox').map(row => row.getAttribute('aria-label') ?? row.textContent))
      .toEqual(expect.arrayContaining([expect.stringMatching(/PAM3/), expect.stringMatching(/PAM6/), expect.stringMatching(/PAM8/)]));
    await user.click(menu.getByRole('menuitemcheckbox', { name: /^Custom…/ }));
    const input = () => screen.getByRole('textbox', { name: 'Custom levels' });
    const enter = async (value: string) => {
      await user.clear(input());
      await user.type(input(), value);
      await user.keyboard('{Enter}');
    };
    await enter('0.5, -0.5, 0');
    expect(input()).toHaveValue('-0.5, 0, 0.5');
    await user.click(tab('Results'));
    expect(screen.getByRole('button', { name: /^PAM3/ })).toBeVisible();
    await user.click(tab('Setup'));
    await enter('0, 100');
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    expect(workspace().state.analysis.analyses[0]?.params).toMatchObject({
      levels: 'custom', customLevels: '-0.5, 0, 0.5',
    });
  });

  it('prefills the found trace-time timing in one undo step and enables editing in Manual', () => {
    const { workspace, timing } = mountEyeCard(256);
    if (!timing) throw new Error('Fixture timing was unavailable');
    fireEvent.click(tab('Setup'));
    const offset = () => screen.getByRole('textbox', { name: 'Offset', exact: true });
    const bitLength = () => screen.getByRole('textbox', { name: 'Bit length', exact: true });
    expect(offset()).toBeDisabled();
    expect(bitLength()).toBeDisabled();
    expect(Number((offset() as HTMLInputElement).value)).toBeCloseTo((timing.offsetS - 1e-9) * 1e12);
    expect(Number((bitLength() as HTMLInputElement).value)).toBeCloseTo(timing.bitLengthS * 1e12);
    expect(screen.getByText('= 10.000 Gb/s')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Manual', exact: true }));
    expect(offset()).toBeEnabled();
    expect(bitLength()).toBeEnabled();
    expect(workspace().state.analysis.analyses[0]?.params).toMatchObject({
      timing: 'manual', offsetPs: timing.offsetS * 1e12, bitLengthPs: timing.bitLengthS * 1e12,
    });
    act(() => workspace().historyDispatch({ type: 'undo' }));
    expect(offset()).toBeDisabled();
    expect(bitLength()).toBeDisabled();
    expect(workspace().state.analysis.analyses[0]?.params['timing']).toBe('auto');
  });

  it('explains both clock choices and shows tracking controls only for Custom', async () => {
    const { workspace } = mountEyeCard(256);
    const user = userEvent.setup();
    fireEvent.click(tab('Setup'));
    openSection(/^Clock/);
    const receiver = () => screen.getByRole('button', { name: 'Receiver', exact: true });
    const bandwidth = () => screen.getByRole('textbox', { name: 'Follows drift up to', exact: true });
    const hidden = () => {
      expect(screen.queryByRole('textbox', { name: 'Follows drift up to', exact: true })).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'Damping', exact: true })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Tracking', exact: true })).not.toBeInTheDocument();
    };
    const clock = screen.getByRole('group', { name: 'Clock', exact: true });
    expect(clock).toHaveAccessibleDescription('Follows slow drift the way a receiver does. Only faster jitter counts.');
    await user.click(within(clock).getByRole('button', { name: 'Steady', exact: true }));
    expect(clock).toHaveAccessibleDescription('One fixed clock for the whole capture. Slow drift counts as jitter.');
    expect(screen.queryByRole('button', { name: 'Receiver', exact: true })).not.toBeInTheDocument();
    expect(workspace().state.analysis.analyses[0]?.params['clock']).toBe('constant');
    await user.click(within(clock).getByRole('button', { name: 'Like a receiver', exact: true }));
    hidden();
    expect(receiver()).toHaveAccessibleDescription('Follows drift slower than 6.0 MHz.');
    await user.click(receiver());
    expect(screen.getByRole('menuitemcheckbox', { name: /^Standard/ })).toHaveTextContent('Bit rate ÷ 1667, the usual choice');
    const gen1 = screen.getByRole('menuitemcheckbox', { name: /^USB 3\.2 Gen 1/ });
    const gen2 = screen.getByRole('menuitemcheckbox', { name: /^USB 3\.2 Gen 2/ });
    expect(gen1).toHaveAttribute('title', USB_PLL_SOURCE);
    expect(gen1).toHaveTextContent('10 MHz, from the USB spec');
    expect(gen2).toHaveAttribute('title', USB_PLL_SOURCE);
    expect(gen2).toHaveTextContent('15 MHz, from the USB spec');
    await user.click(gen2);
    hidden();
    expect(receiver()).toHaveAccessibleDescription('Follows drift slower than 15 MHz.');
    await user.click(receiver());
    const custom = screen.getByRole('menuitemcheckbox', { name: /^Custom…/ });
    expect(custom).toHaveTextContent('Set the tracking yourself');
    await user.click(custom);
    const tracking = screen.getByRole('group', { name: 'Tracking', exact: true });
    expect(tracking).toHaveAccessibleDescription('Standard is what specs use.');
    expect(within(tracking).getByRole('button', { name: 'Standard', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(bandwidth()).not.toHaveAttribute('readonly');
    expect(bandwidth()).toHaveAccessibleDescription('Drift slower than this is followed, not counted as jitter.');
    const damping = screen.getByRole('textbox', { name: 'Damping', exact: true });
    expect(damping).not.toHaveAttribute('readonly');
    expect(damping).toHaveAccessibleDescription('0.707 is standard. Lower = more peaking.');
    expect(screen.getByText('Peaking 2.1 dB')).toBeVisible();
    await user.click(within(tracking).getByRole('button', { name: 'Simple', exact: true }));
    expect(workspace().state.analysis.analyses[0]?.params['pllOrder']).toBe('first');
    expect(screen.queryByRole('textbox', { name: 'Damping', exact: true })).not.toBeInTheDocument();
    expect(bandwidth()).toHaveValue('');
    expect(bandwidth()).toHaveAttribute('placeholder', '6.0');
    fireEvent.change(bandwidth(), { target: { value: '15 MHz' } });
    fireEvent.blur(bandwidth());
    expect(workspace().state.analysis.analyses[0]?.params['pllBandwidthMHz']).toBe(15);
    expect(bandwidth()).toHaveValue('15');
    fireEvent.change(bandwidth(), { target: { value: '' } });
    fireEvent.blur(bandwidth());
    expect(workspace().state.analysis.analyses[0]?.params['pllBandwidthMHz']).toBe(0);
    expect(bandwidth()).toHaveAttribute('placeholder', '6.0');
    fireEvent.change(bandwidth(), { target: { value: '0' } });
    fireEvent.blur(bandwidth());
    expect(bandwidth()).toHaveValue('');
  });

  it('shows short-data warnings and pane-limit information without rough statistics', () => {
    mountEyeCard(80, true);
    const warning = screen.getByText(/Only \d+ UI in the trace/).closest('[role=status]');
    expect(warning).toHaveClass('an-msg--warning');
    const info = screen.getByText('No pane is free.').closest<HTMLElement>('[role=status]');
    if (!info) throw new Error('Missing pane limit message');
    expect(info).toHaveClass('an-msg--info');
    expect(within(info).getByRole('combobox', { name: 'Show eye in a pane' })).toBeVisible();
    expect(within(info).getByRole('button', { name: 'Show eye', exact: true })).toBeEnabled();
    expect(screen.queryByText(/rough/)).not.toBeInTheDocument();
  });

  it('updates displayed jitter when the clock changes on a capture with wander', () => {
    mountEyeCard(1536, false, 0.12);
    openSection(/^Timing/);
    const jitter = () => screen.getByText('RMS jitter', { exact: true }).nextElementSibling;
    expect(jitter()).toHaveTextContent('ps');
    const pll = jitter()?.textContent;
    fireEvent.click(tab('Setup'));
    openSection(/^Clock/);
    fireEvent.click(screen.getByRole('button', { name: 'Steady', exact: true }));
    fireEvent.click(tab('Results'));
    expect(jitter()).toHaveTextContent('ps');
    expect(jitter()?.textContent).not.toBe(pll);
  });
});
