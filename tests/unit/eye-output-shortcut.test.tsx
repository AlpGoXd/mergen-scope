// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AnalysisPanelStack } from '../../src/components/analysis/AnalysisPanelStack';
import { parseMeasurementFile } from '../../src/domain/parsers/parse-file';
import { AggregateWorkspaceProvider, useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

function mountMenu(trace: Trace) {
  let current: ReturnType<typeof useAggregateWorkspace> | undefined;
  function Panel() {
    current = useAggregateWorkspace();
    return <AnalysisPanelStack />;
  }
  const workspace = () => {
    if (!current) throw new Error('Missing workspace');
    return current;
  };
  render(<AggregateWorkspaceProvider><Panel /></AggregateWorkspaceProvider>);
  act(() => workspace().dispatch({ slice: 'files', action: {
    type: 'ADD_PARSED_FILE',
    payload: { id: 'source', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [trace] } },
  } }));
  return workspace;
}

function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: '+ Add analysis', expanded: false }));
  return within(screen.getByRole('dialog', { name: 'Add analysis' }));
}

describe('Eye output shortcuts', () => {
  it('finds each output by name and keeps the Eye diagram tool searchable by the same terms', () => {
    mountMenu(makeTestTrace({ domain: 'time', units: { x: 's', y: 'V' } }));
    const menu = openMenu();
    const search = menu.getByRole('textbox', { name: 'Search analyses' });
    expect(menu.queryByRole('option', { name: /^Eye diagram ›/ })).toBeNull();
    for (const output of ['Bathtub', 'Level histogram', 'Jitter histogram', 'Pulse response', 'TIE', 'Jitter spectrum']) {
      fireEvent.change(search, { target: { value: output } });
      const shortcut = menu.getByRole('option', { name: new RegExp(`^Eye diagram › ${output}`) });
      expect(within(shortcut).getByText(`Eye diagram › ${output}`, { exact: true })).toBeVisible();
      expect(shortcut).not.toHaveAttribute('aria-disabled');
      expect(menu.getByRole('option', { name: /^Eye diagram\s*Fold/ })).toBeVisible();
    }
    fireEvent.change(search, { target: { value: 'pulse' } });
    expect(menu.getByRole('option', { name: /^Eye diagram › Pulse response/ })).toBeVisible();
    fireEvent.change(search, { target: { value: 'eye analysis' } });
    expect(menu.queryByRole('option', { name: /^Eye diagram ›/ })).toBeNull();
  });

  it('disables output shortcuts with the Eye tool reason on a frequency trace', () => {
    const workspace = mountMenu(makeTestTrace({ domain: 'frequency', units: { x: 'Hz', y: 'V' } }));
    const menu = openMenu();
    const search = menu.getByRole('textbox', { name: 'Search analyses' });
    fireEvent.change(search, { target: { value: 'bathtub' } });
    const shortcut = menu.getByRole('option', { name: /^Eye diagram › Bathtub/ });
    expect(shortcut).toHaveAttribute('aria-disabled', 'true');
    expect(shortcut).toHaveTextContent('Select a time trace.');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(shortcut).toHaveAttribute('aria-selected', 'false');
    fireEvent.click(shortcut);
    expect(workspace().state.analysis.analyses).toHaveLength(0);
  });

  it('creates the card, pane and output in one Undo step, and selects the live output on a repeat pick', () => {
    const fixture = 'eye-prbs7-nrz-noisy.csv';
    const trace = parseMeasurementFile(readFileSync(`tests/fixtures/${fixture}`, 'utf8'), fixture).traces[0];
    if (!trace) throw new Error('Missing noisy capture');
    const workspace = mountMenu(trace);
    const before = workspace().history.past.length;
    const menu = openMenu();
    const search = menu.getByRole('textbox', { name: 'Search analyses' });
    fireEvent.change(search, { target: { value: 'bathtub' } });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(menu.getByRole('option', { name: /^Eye diagram › Bathtub/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(search, { key: 'Enter' });

    const output = workspace().state.traces.derivedTraces[0];
    if (!output) throw new Error('Missing Bathtub output');
    const [card] = workspace().state.analysis.analyses;
    expect(card).toMatchObject({ source: { traceId: trace.id }, outputTraceIds: { bathtub: output.id } });
    expect(workspace().state.panes.panes.find(pane => pane.id === card?.ownedPaneId)?.renderMode).toBe('eye');
    const outputPane = workspace().state.panes.tracePaneMap[output.name]?.[0];
    expect(outputPane).toBeDefined();
    expect(workspace().history.past).toHaveLength(before + 1);

    act(() => workspace().dispatch({ slice: 'ui', action: {
      type: 'SET', payload: { key: 'selectedTraceName', value: trace.name },
    } }));
    const reopened = openMenu();
    fireEvent.change(reopened.getByRole('textbox', { name: 'Search analyses' }), { target: { value: 'bathtub' } });
    fireEvent.click(reopened.getByRole('option', { name: /^Eye diagram › Bathtub/ }));
    expect(workspace().state.analysis.analyses).toEqual([card]);
    expect(workspace().state.traces.derivedTraces).toEqual([output]);
    expect(workspace().state.ui.selectedTraceName).toBe(output.name);
    expect(workspace().state.panes.activePaneId).toBe(outputPane);
    expect(workspace().history.past).toHaveLength(before + 1);

    act(() => workspace().historyDispatch({ type: 'undo' }));
    expect(workspace().state.analysis.analyses).toHaveLength(0);
    expect(workspace().state.traces.derivedTraces).toHaveLength(0);
    expect(workspace().state.panes.panes.map(pane => pane.id)).toEqual(['pane-1']);
    expect(workspace().history.past).toHaveLength(before);
  });
});
