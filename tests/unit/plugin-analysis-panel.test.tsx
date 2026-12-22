// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalysisPanelStack } from '../../src/components/analysis/AnalysisPanelStack';
import { usePluginAnalysisCompute } from '../../src/hooks/use-plugin-analysis-compute';
import { PaneOverlaysLayer } from '../../src/components/chart/PaneOverlaysLayer';
import { AggregateWorkspaceProvider, useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { PLUGIN_STORAGE_KEY, PluginProvider, usePlugins } from '../../src/stores/plugin-store';
import type { AnalysisDefinition, PluginDefinition } from '../../src/types/plugin';
import { makeTestTrace } from './helpers';

const compute = vi.fn<AnalysisDefinition['compute']>((_input, params) => ({
  values: [{ label: 'Reading', value: String(params.mode) }],
  checks: [{ label: 'Level', status: 'pass' }, { label: 'Range', status: 'fail' }, { label: 'Coverage', status: 'unknown' }],
  table: { columns: ['Heading'], rows: [['<strong>Plain text</strong>']] },
  marks: [{ x: 10 }], bands: [{ from: 0, to: 10 }],
  note: 'Analysis note',
}));
const plugin: PluginDefinition = {
  id: 'bench', name: 'Bench tools', apiVersion: 1, version: '1.0.0',
  author: 'Tests', description: 'Test plugin',
  contributes: { analyses: [
    { id: 'sweep', title: 'Lab sweep', description: 'Reads the sweep.', accepts: ['spectrum'],
      secondTrace: { title: 'Reference trace' }, params: { mode: {
        kind: 'choice', title: 'Mode', defaultValue: 'Normal', options: ['Normal', 'Detailed'],
      } }, compute },
    { id: 'wave', title: 'Lab wave', description: 'Reads the waveform.', accepts: ['waveform'], compute },
  ] },
};
const plugins = [plugin];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  compute.mockClear();
});

async function mount(enabled: boolean) {
  vi.useFakeTimers();
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const storage = new Map([[PLUGIN_STORAGE_KEY, JSON.stringify({ bench: enabled })]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  let workspace: ReturnType<typeof useAggregateWorkspace> | undefined;
  let store: ReturnType<typeof usePlugins> | undefined;
  function Panel() {
    workspace = useAggregateWorkspace();
    store = usePlugins();
    usePluginAnalysisCompute();
    return <><AnalysisPanelStack /><svg>
      <PaneOverlaysLayer paneId="pane-1" xAxisMap={{ x: { scale: x => x } }} yAxisMap={{ y: { scale: y => y } }}
        offset={{ left: 0, top: 0, width: 20, height: 20 }} />
    </svg></>;
  }
  await act(async () => {
    render(<AggregateWorkspaceProvider><PluginProvider plugins={plugins}><Panel /></PluginProvider></AggregateWorkspaceProvider>);
  });
  const trace = makeTestTrace({ id: 'source' });
  const second = makeTestTrace({ id: 'reference' });
  act(() => workspace?.dispatch({ slice: 'files', action: {
    type: 'ADD_PARSED_FILE',
    payload: { id: 'test', fileName: 'sweep.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [trace, second] } },
  } }));
  act(() => workspace?.dispatch({ slice: 'panes', action: {
    type: 'ADD_MEMBERSHIP', payload: { trace, allTraces: [trace, second], targetPaneId: 'pane-1' },
  } }));
  return { get workspace() { return workspace; }, get store() { return store; }, trace, second };
}

it('searches plugin captions, disables incompatible tools, and runs a card only after the user adds it', async () => {
  await mount(true);
  fireEvent.click(screen.getByRole('button', { name: '+ Add analysis', expanded: false }));
  const menu = within(screen.getByRole('dialog', { name: 'Add analysis' }));
  fireEvent.change(menu.getByRole('textbox', { name: 'Search analyses' }), { target: { value: 'bench tools' } });
  const wave = menu.getByRole('option', { name: /^Lab wave/ });
  expect(wave).toHaveAttribute('aria-disabled', 'true');
  expect(wave).toHaveTextContent('Needs a waveform trace.');
  expect(compute).not.toHaveBeenCalled();
  fireEvent.click(menu.getByRole('option', { name: /^Lab sweep/ }));
  const card = within(screen.getByRole('article', { name: 'Lab sweep' }));
  expect(card.getByRole('combobox', { name: 'Source trace' })).toBeEnabled();
  fireEvent.change(card.getByRole('combobox', { name: 'Reference trace' }), { target: { value: 'reference' } });
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(compute).toHaveBeenCalledTimes(1);
  expect(card.getByText('✓ Pass')).toBeVisible();
  expect(card.getByText('× Fail')).toBeVisible();
  expect(card.getByText('? Unknown')).toBeVisible();
  expect(card.getByText('<strong>Plain text</strong>')).toBeVisible();
  expect(card.getByText('Analysis note')).toBeVisible();
  expect(screen.getByTestId('analysis-shape-band')).toBeInTheDocument();
  expect(screen.getByTestId('analysis-shape-dot')).toBeInTheDocument();
  fireEvent.click(card.getByRole('button', { name: 'Hide Lab sweep on the chart' }));
  expect(screen.queryByTestId('analysis-shape-band')).toBeNull();
  fireEvent.change(card.getByRole('combobox', { name: 'Mode' }), { target: { value: 'Detailed' } });
  expect(card.getByText('Computing…')).toBeVisible();
  expect(card.getByText('Normal', { selector: 'dd' })).toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(card.getByText('Detailed', { selector: 'dd' })).toBeVisible();
});

it('keeps saved results while a plugin is off and uses current defaults for refused parameters on enable', async () => {
  const fixture = await mount(false);
  act(() => fixture.workspace?.dispatch({ slice: 'analysis', action: {
    type: 'ADD_PLUGIN_ANALYSIS', payload: {
      toolId: 'bench/sweep', source: { traceId: fixture.trace.id, secondTraceId: fixture.second.id },
      params: { mode: 'Old mode' }, plugin: { name: 'Bench tools', title: 'Lab sweep', result: { note: 'Saved note' } },
    },
  } }));
  const card = within(screen.getByRole('article', { name: 'Lab sweep' }));
  expect(card.getByText('Needs Bench tools')).toBeVisible();
  expect(card.getByText('Saved note')).toBeVisible();
  expect(card.getByRole('textbox', { name: 'mode' })).toBeDisabled();
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(compute).not.toHaveBeenCalled();
  await act(async () => fixture.store?.setEnabled('bench', true));
  expect(card.getByText(/Some saved parameters/)).toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(compute).toHaveBeenCalledTimes(1);
  expect(card.getByText('Normal', { selector: 'dd' })).toBeVisible();
  await act(async () => fixture.store?.setEnabled('bench', false));
  expect(card.getByText('Needs Bench tools')).toBeVisible();
  expect(card.getByText('Normal', { selector: 'dd' })).toBeVisible();
});
