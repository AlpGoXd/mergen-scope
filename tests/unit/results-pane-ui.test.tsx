// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ResultsPane } from '../../src/components/panes/ResultsPane';
import { ResultsSourceChip } from '../../src/components/panes/ResultsPaneContainer';
import { ExportResultsSvg } from '../../src/components/chart/export/ExportResultsSvg';
import { PaneTypePicker, PICKER_TILES } from '../../src/components/panes/PaneTypePicker';
import { panePickerTiles } from '../../src/components/chart/EmptyChartPane';
import { createPaneTypeRegistry } from '../../src/domain/pane-type-registry';
import { buildResultsPaneView } from '../../src/domain/analysis/results-pane-view';
import { AggregateWorkspaceProvider, useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { ToastProvider } from '../../src/stores/toast-store';
import { DialogProvider } from '../../src/stores/dialog-store';
import { AnalysisInstanceCard } from '../../src/components/analysis/AnalysisInstanceCard';
import { makeTestTrace } from './helpers';
import type { AnalysisInstance } from '../../src/types/analysis-instance';
import { useEffect } from 'react';

// ResizeObserver stub for jsdom
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
}

const sampleInstance: AnalysisInstance = {
  id: 'analysis-1',
  toolId: 'ip3',
  source: { traceId: 't1' },
  params: {},
  outputTraceId: null,
  collapsed: false,
};

describe('ResultsPane view states', () => {
  it('renders numeric results rows, caption, and triggers Ctrl+C copy shortcut', () => {
    const view = buildResultsPaneView(
      sampleInstance,
      { outputs: [{ type: 'numbers', values: { oip3_avg: 24.5, oip3_l: 24.1, oip3_u: 24.9, deltaL: 40, deltaU: 41 } }] },
      { x: 'Hz', y: 'dBm' },
    );
    const onCopy = vi.fn();
    render(
      <ResultsPane
        paneId="pane-2"
        view={view}
        sourceCaption="Trace 1 · f.dat · Pane 1"
        onCopyShortcut={onCopy}
      />,
    );
    expect(screen.getByTestId('results-pane-pane-2')).toBeTruthy();
    expect(screen.getByTestId('results-row-pane-2-0').textContent).toContain('OIP3');
    expect(screen.getByTestId('results-row-pane-2-0').textContent).toContain('average of the two IM3 products');
    expect(screen.getByText('follows the card')).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('results-pane-pane-2'), { key: 'c', ctrlKey: true });
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it('renders waiting state with placeholder dashes and the card message', () => {
    const view = buildResultsPaneView(
      sampleInstance,
      { reason: 'Place four markers (f1, f2, IM3 lower, IM3 upper).' },
      { x: 'Hz', y: 'dBm' },
    );
    render(<ResultsPane paneId="pane-2" view={view} sourceCaption="No trace selected" />);
    expect(screen.getByRole('status').textContent).toBe('Place four markers (f1, f2, IM3 lower, IM3 upper).');
    expect(screen.getByTestId('results-row-pane-2-0').textContent).toContain('—');
  });

  it('renders removed state with Undo only when canUndoRemoval is true, and Show another card listbox', () => {
    const onUndo = vi.fn();
    const onPick = vi.fn();
    const { rerender } = render(
      <ResultsPane
        paneId="pane-2"
        view={null}
        sourceCaption=""
        removedTitle="IP3"
        canUndoRemoval
        onUndoRemoval={onUndo}
        otherCards={[{ id: 'a-2', title: 'Bandwidth', source: 'S21 · Pane 1' }]}
        onPickCard={onPick}
      />,
    );
    expect(screen.getByTestId('results-removed-pane-2').textContent).toContain('IP3 was removed');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Show another card/ }));
    fireEvent.click(screen.getByRole('option', { name: /Bandwidth/ }));
    expect(onPick).toHaveBeenCalledWith('a-2');

    // Without canUndoRemoval, the Undo button is not rendered.
    rerender(
      <ResultsPane
        paneId="pane-2"
        view={null}
        sourceCaption=""
        canUndoRemoval={false}
        otherCards={[]}
      />,
    );
    expect(screen.getByTestId('results-removed-pane-2').textContent).toContain('Removed card was removed');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('marks narrow panes with data-narrow="true"', () => {
    const view = buildResultsPaneView(
      sampleInstance,
      { outputs: [{ type: 'numbers', values: { oip3_avg: 20, oip3_l: 20, oip3_u: 20, deltaL: 30, deltaU: 30 } }] },
      { x: 'Hz', y: 'dBm' },
    );
    render(<ResultsPane paneId="pane-2" view={view} sourceCaption="Trace 1" forceNarrow />);
    expect(screen.getByTestId('results-pane-pane-2').getAttribute('data-narrow')).toBe('true');
  });
});

describe('Empty-pane picker Results tile', () => {
  const registry = Object.values(createPaneTypeRegistry({ smithCapability: () => ({ allowed: true }) }));

  it('disables the Results tile with reason when there are no Measure cards', () => {
    const tiles = panePickerTiles(registry, 0);
    const resultsTile = tiles.find(t => t.id === 'results');
    expect(resultsTile?.state).toBe('needs-data');
    expect(resultsTile?.reason).toBe('Add a Measure analysis first');
    const onPick = vi.fn();
    render(<PaneTypePicker tiles={tiles} onPick={onPick} onOpenFile={vi.fn()} />);
    const btn = screen.getByRole('button', { name: /Results/ });
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(btn);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('opens the Measure card listbox with keyboard Enter and Esc support when Measure cards exist', () => {
    const tiles = panePickerTiles(registry, 2);
    const onPickResultsCard = vi.fn();
    render(
      <PaneTypePicker
        tiles={tiles}
        onPick={vi.fn()}
        onOpenFile={vi.fn()}
        measureCards={[
          { id: 'a-1', title: 'Peak Table', source: 'S21 · Pane 1' },
          { id: 'a-2', title: 'Bandwidth', source: 'S21 · Pane 1' },
        ]}
        onPickResultsCard={onPickResultsCard}
      />,
    );
    const resultsBtn = screen.getByRole('button', { name: /Results/ });
    expect(resultsBtn.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(resultsBtn);
    const listbox = screen.getByRole('listbox', { name: 'Measure analysis cards' });
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(onPickResultsCard).toHaveBeenCalledWith('a-2');

    // Open again and press Escape to return to tiles.
    fireEvent.click(screen.getByRole('button', { name: /Results/ }));
    const listbox2 = screen.getByRole('listbox', { name: 'Measure analysis cards' });
    fireEvent.keyDown(listbox2, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Measure analysis cards' })).toBeNull();
    expect(PICKER_TILES.map(t => t.id).indexOf('results')).toBe(2); // after Table
  });
});

describe('Card ⋯ menu "Show in pane…" and "In Pane N" chip', () => {
  function CardMenuHarness() {
    const { state, dispatch } = useAggregateWorkspace();
    useEffect(() => {
      const trace = makeTestTrace({ id: 'tr-1', name: 'S21', domain: 'frequency', units: { x: 'Hz', y: 'dBm' } });
      dispatch({
        slice: 'files',
        action: { type: 'ADD_PARSED_FILE', payload: { id: 'f-1', fileName: 'f.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } } },
      });
      dispatch({ slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 2, maxGrid: 4 } });
      dispatch({ slice: 'panes', action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } } });
      dispatch({ slice: 'panes', action: { type: 'SET_RENDER_MODE', payload: { paneId: 'pane-2', mode: 'table' } } });
      dispatch({ slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'peak-table', source: { traceId: trace.id } } } });
      dispatch({ slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'bandwidth', source: { traceId: trace.id } } } });
    }, [dispatch]);
    const peak = state.analysis.analyses.find(a => a.toolId === 'peak-table');
    const bw = state.analysis.analyses.find(a => a.toolId === 'bandwidth');
    useEffect(() => {
      if (bw && state.panes.panes[3]?.renderMode !== 'results') {
        dispatch({ slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: 'pane-4', instanceId: bw.id } } });
      }
    }, [bw, state.panes.panes, dispatch]);
    return peak ? <AnalysisInstanceCard instance={peak} /> : null;
  }

  it('lists enabled and disabled panes with reasons, shows the card in an empty pane, and renders "In Pane N" chip', () => {
    render(
      <ToastProvider>
        <DialogProvider>
          <AggregateWorkspaceProvider>
            <CardMenuHarness />
          </AggregateWorkspaceProvider>
        </DialogProvider>
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Peak Table actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show in pane…' }));

    // Disabled rows with reasons
    const pane1 = screen.getByRole('menuitem', { name: /Pane 1/ });
    expect(pane1.getAttribute('aria-disabled')).toBe('true');
    expect(pane1.textContent).toContain('Chart · takes traces');

    const pane2 = screen.getByRole('menuitem', { name: /Pane 2/ });
    expect(pane2.getAttribute('aria-disabled')).toBe('true');
    expect(pane2.textContent).toContain('Table · lists trace values');

    // Enabled rows: Pane 3 (empty) and Pane 4 (replaces Bandwidth)
    const pane3 = screen.getByRole('menuitem', { name: /Pane 3 · empty/ });
    expect(pane3.getAttribute('aria-disabled')).toBeNull();
    const pane4 = screen.getByRole('menuitem', { name: /Pane 4 · replaces Bandwidth/ });
    expect(pane4.getAttribute('aria-disabled')).toBeNull();

    // Choosing Pane 3 shows the card there and displays the "In Pane 3" chip on the card.
    fireEvent.click(pane3);
    expect(screen.getByRole('button', { name: 'In Pane 3' })).toBeTruthy();
  });
});

describe('ResultsSourceChip card switcher and ExportResultsSvg table columns', () => {
  function SwitcherAndExportHarness() {
    const { state, dispatch } = useAggregateWorkspace();
    useEffect(() => {
      const trace = makeTestTrace({
        id: 'tr-1',
        name: 'S21',
        domain: 'frequency',
        units: { x: 'Hz', y: 'dBm' },
        data: [
          { freq: 1e6, amp: -40 },
          { freq: 2e6, amp: -5 },
          { freq: 3e6, amp: -40 },
          { freq: 4e6, amp: -12 },
          { freq: 5e6, amp: -40 },
        ],
      });
      dispatch({
        slice: 'files',
        action: { type: 'ADD_PARSED_FILE', payload: { id: 'f-1', fileName: 'f.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } } },
      });
      dispatch({ slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } });
      dispatch({ slice: 'panes', action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } } });
      dispatch({ slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'peak-table', source: { traceId: trace.id } } } });
      dispatch({ slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'bandwidth', source: { traceId: trace.id } } } });
    }, [dispatch]);
    const peak = state.analysis.analyses.find(a => a.toolId === 'peak-table');
    const pane2 = state.panes.panes.find(p => p.id === 'pane-2');
    useEffect(() => {
      if (peak && pane2?.renderMode !== 'results') {
        dispatch({ slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: 'pane-2', instanceId: peak.id } } });
      }
    }, [peak, pane2?.renderMode, dispatch]);
    return (
      <div>
        <ResultsSourceChip paneId="pane-2" sourceId={pane2?.resultsSource ?? null} />
        <ExportResultsSvg paneId="pane-2" view={{ width: 320, height: 200 }} fontPx={12} />
      </div>
    );
  }

  it('switches analysis cards from the header chip and renders separate SVG text nodes per table column', () => {
    const { container } = render(
      <ToastProvider>
        <DialogProvider>
          <AggregateWorkspaceProvider>
            <SwitcherAndExportHarness />
          </AggregateWorkspaceProvider>
        </DialogProvider>
      </ToastProvider>,
    );

    expect(screen.getByTestId('results-source-chip-pane-2').textContent).toContain('Peak Table');

    // Verify Peak Table SVG export renders distinct aligned text elements for #, X (Hz), and Y (dBm).
    const svgTexts = [...container.querySelectorAll('svg[data-export-table] text')].map(el => ({
      text: el.textContent,
      anchor: el.getAttribute('text-anchor'),
    }));
    expect(svgTexts.some(t => t.text === '#' && t.anchor === 'start')).toBe(true);
    expect(svgTexts.some(t => t.text === 'X (Hz)' && t.anchor === 'end')).toBe(true);
    expect(svgTexts.some(t => t.text === 'Y (dBm)' && t.anchor === 'end')).toBe(true);

    // Switch to Bandwidth via the header switcher button.
    fireEvent.click(screen.getByTestId('results-source-switch-pane-2'));
    fireEvent.click(screen.getByRole('option', { name: /Bandwidth/ }));
    expect(screen.getByTestId('results-source-chip-pane-2').textContent).toContain('Bandwidth');
  });
});
