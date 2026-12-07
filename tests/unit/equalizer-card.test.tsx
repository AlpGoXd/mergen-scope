// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AnalysisInstanceCard } from '../../src/components/analysis/AnalysisInstanceCard';
import { AggregateWorkspaceProvider, initialWorkspaceState, useAggregateWorkspace, workspaceReducer } from '../../src/stores/aggregate-workspace-store';
import { eyeSignal } from './eye-signal';
import { makeTestTrace } from './helpers';

function mountEqualizerCard(extraTraces: readonly ReturnType<typeof makeTestTrace>[] = []) {
  const signal = eyeSignal({ symbols: 256, samplesPerUI: 16 });
  const trace = makeTestTrace({
    id: 'ch1',
    name: 'CH1',
    domain: 'time',
    family: 'waveform',
    units: { x: 's', y: 'V' },
    data: Array.from(signal.time, (freq, i) => ({ freq, amp: signal.value[i] ?? 0 })),
  });
  let state = workspaceReducer(initialWorkspaceState(), {
    slice: 'files',
    action: {
      type: 'ADD_PARSED_FILE',
      payload: { id: 'source', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [trace, ...extraTraces] } },
    },
  });
  state = workspaceReducer(state, {
    slice: 'analysis',
    action: {
      type: 'ADD_ANALYSIS',
      payload: { toolId: 'equalizer', source: { traceId: trace.id } },
    },
  });

  let current: ReturnType<typeof useAggregateWorkspace> | undefined;
  function Card() {
    current = useAggregateWorkspace();
    const instance = current.state.analysis.analyses[0];
    return instance ? <AnalysisInstanceCard instance={instance} /> : null;
  }
  const workspace = () => {
    if (!current) throw new Error('Missing workspace');
    return current;
  };
  render(<AggregateWorkspaceProvider><Card /></AggregateWorkspaceProvider>);
  act(() => workspace().historyDispatch({ type: 'change', command: { slice: 'restore', state } }));
  return { workspace };
}

describe('Equalizer card', () => {
  it('renders CTLE and FFE collapsed by default with summaries, and Response open', () => {
    mountEqualizerCard();

    const ctleSection = screen.getByTestId('equalizer-ctle-section');
    const ctleToggle = within(ctleSection).getByRole('button', { name: /^CTLE/ });
    expect(ctleToggle).toHaveAttribute('aria-expanded', 'false');
    expect(ctleToggle).toHaveTextContent(/Peaking 6\.0 dB at 5 GHz/);

    const ffeSection = screen.getByTestId('equalizer-ffe-section');
    const ffeToggle = within(ffeSection).getByRole('button', { name: /^FFE/ });
    expect(ffeToggle).toHaveAttribute('aria-expanded', 'false');
    expect(ffeToggle).toHaveTextContent(/Off/);

    const respSection = screen.getByTestId('equalizer-response-section');
    const respToggle = within(respSection).getByRole('button', { name: /Response/i });
    expect(respToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('equalizer-nyquist-readout')).toHaveTextContent(/Nyquist 5 GHz:/);
    expect(screen.getByTestId('equalizer-nyquist-line')).toHaveAttribute('stroke', 'var(--text-muted)');
    expect(screen.getByTestId('equalizer-response-plot').querySelector('svg > path')).toHaveAttribute('stroke', 'var(--text)');
  });

  it('fills Zero and poles form when selecting a USB 3.2 preset and resets preset on edit', async () => {
    const user = userEvent.setup();
    mountEqualizerCard();

    const ctleSection = screen.getByTestId('equalizer-ctle-section');
    await user.click(within(ctleSection).getByRole('button', { name: /^CTLE/ }));
    expect(screen.getByTestId('equalizer-ctle-hint')).toHaveTextContent(/high-frequency boost/i);

    await user.click(screen.getByRole('button', { name: 'CTLE preset' }));
    const presetMenu = screen.getByRole('menu', { name: 'CTLE preset' });
    expect(Array.from(presetMenu.querySelectorAll('.lp-menu__heading'), h => h.textContent))
      .toEqual(['USB 3.2 Gen 1', 'USB 3.2 Gen 2']);
    await user.click(within(presetMenu).getByRole('menuitemcheckbox', { name: /Long channel/i }));

    // Switched to Zero and poles form and displays exact source citation
    expect(screen.getByRole('button', { name: 'CTLE form' })).toHaveTextContent('Zero and poles');
    expect(screen.getByTestId('equalizer-preset-source')).toHaveTextContent(
      'USB 3.2 Specification Rev. 1.1 (June 2022), §6.8.2.1, Equation 13 and Figure 6-27.',
    );
    expect(screen.getByRole('textbox', { name: 'CTLE zero' })).toHaveValue('650M');
    expect(screen.getByRole('textbox', { name: 'CTLE pole 1' })).toHaveValue('1.95G');
    expect(screen.getByRole('textbox', { name: 'CTLE pole 2' })).toHaveValue('5G');

    // Editing a field resets the preset back to None
    const zeroInput = screen.getByRole('textbox', { name: 'CTLE zero' });
    await user.clear(zeroInput);
    await user.type(zeroInput, '700M');
    fireEvent.blur(zeroInput);

    expect(screen.getByRole('button', { name: 'CTLE preset' })).toHaveTextContent('None');
  });

  it('shows an inline error when an invalid poles list is entered', async () => {
    const user = userEvent.setup();
    mountEqualizerCard();

    const ctleSection = screen.getByTestId('equalizer-ctle-section');
    await user.click(within(ctleSection).getByRole('button', { name: /^CTLE/ }));

    await user.click(screen.getByRole('button', { name: 'CTLE form' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Poles and zeros' }));

    const polesInput = screen.getByRole('textbox', { name: 'Poles (Hz)' });
    await user.clear(polesInput);
    await user.type(polesInput, '-2G');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/Real parts must be positive/i);
    expect(polesInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('creates EQ output and opens two Eye panes on Compare eyes, reusing source Eye card', async () => {
    const user = userEvent.setup();
    const { workspace } = mountEqualizerCard();

    await user.click(screen.getByRole('button', { name: 'Compare eyes' }));

    const state = workspace().state;
    const eq = state.analysis.analyses.find(a => a.toolId === 'equalizer');
    expect(eq?.outputTraceId).toBeTruthy();

    const outTrace = state.traces.derivedTraces.find(t => t.id === eq?.outputTraceId);
    expect(outTrace?.dn).toBe('EQ · CH1');

    const eyeCards = state.analysis.analyses.filter(a => a.toolId === 'eye-diagram');
    expect(eyeCards).toHaveLength(2);
    expect(eyeCards.every(card => card.ownedPaneId !== null)).toBe(true);

    // Clicking Compare eyes again reuses existing Eye cards (still 2)
    await user.click(screen.getByRole('button', { name: 'Compare eyes' }));
    expect(workspace().state.analysis.analyses.filter(a => a.toolId === 'eye-diagram')).toHaveLength(2);
  });

  it('supports CTLE from a measured frequency-response trace (E2)', async () => {
    const user = userEvent.setup();
    const s21 = makeTestTrace({
      id: 's21',
      name: 'S21',
      dn: 'Channel S21',
      domain: 'frequency',
      family: 'spectrum',
      units: { x: 'Hz', y: 'dB' },
      data: [
        { freq: 0, amp: -4 },
        { freq: 2.5e9, amp: -1 },
        { freq: 5e9, amp: 2 },
        { freq: 10e9, amp: 0 },
      ],
    });
    mountEqualizerCard([s21]);

    const ctleSection = screen.getByTestId('equalizer-ctle-section');
    const ctleHead = within(ctleSection).getByRole('button', { name: /^CTLE/ });
    await user.click(ctleHead);
    await user.click(screen.getByRole('button', { name: 'CTLE form' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'From a trace' }));

    // Auto-selects the S21 frequency trace and updates CTLE summary + phase hint
    expect(screen.getByRole('button', { name: 'CTLE response trace' })).toHaveTextContent('Channel S21');
    expect(ctleHead).toHaveTextContent('Trace · Channel S21');
    expect(screen.getByTestId('equalizer-trace-phase-note')).toHaveTextContent(/minimum-phase/i);
  });

  it('supports DFE section with Manual, Auto, and USB 3.2 Gen 2 1-tap reference mode (E3)', async () => {
    const user = userEvent.setup();
    mountEqualizerCard();

    const dfeSection = screen.getByTestId('equalizer-dfe-section');
    const dfeHead = within(dfeSection).getByRole('button', { name: /^DFE/ });
    expect(dfeHead).toHaveAttribute('aria-expanded', 'false');
    expect(dfeHead).toHaveTextContent(/Off/);

    await user.click(within(dfeSection).getByRole('button', { name: 'Enable DFE' }));
    await user.click(dfeHead);
    expect(dfeHead).toHaveAttribute('aria-expanded', 'true');

    await user.click(screen.getByRole('button', { name: 'DFE mode' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: /USB 3\.2 Gen 2/i }));

    expect(screen.getByTestId('equalizer-dfe-source')).toHaveTextContent(
      'USB 3.2 Specification Rev. 1.1 (June 2022), §6.8.2.2.2, Equation 15.',
    );
    expect(dfeHead).toHaveTextContent(/USB Gen 2 · d1/);

    await user.click(screen.getByRole('button', { name: 'DFE mode' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Auto (pulse)' }));
    expect(screen.getByTestId('equalizer-dfe-auto-taps')).toHaveTextContent(/Fitted:\s*d1/);
  });

  it('runs Auto-optimise and reports baseline to best eye height (E4)', async () => {
    const user = userEvent.setup();
    mountEqualizerCard();

    const optSection = screen.getByTestId('equalizer-optimize-section');
    await user.click(within(optSection).getByRole('button', { name: 'Auto-optimise scope' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'CTLE peaking' }));
    await user.click(within(optSection).getByRole('button', { name: 'Auto-optimise' }));

    const status = await screen.findByTestId('equalizer-optimize-status');
    expect(status).toHaveTextContent(/→/);
  });
});
