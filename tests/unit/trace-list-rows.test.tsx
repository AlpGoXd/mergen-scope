// @vitest-environment jsdom
import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Sidebar } from '../../src/components/layout/Sidebar';
import css from '../../src/components/left-panel/left-panel.css?raw';
import { createDerivedTrace } from '../../src/domain/trace-model';
import { traceView } from '../../src/domain/workspace/workspace-trace-view';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { makeTestTrace } from './helpers';

function mountTraces(fullGrid = false) {
  let current: ReturnType<typeof useAggregateWorkspace> | undefined;
  function Harness() {
    current = useAggregateWorkspace();
    return <Sidebar />;
  }
  const workspace = () => {
    if (!current) throw new Error('Missing workspace');
    return current;
  };
  render(<StoreRoot><Harness /></StoreRoot>);
  const trace = makeTestTrace({
    id: 'ch1', name: 'CH1', dn: 'CH1', domain: 'time', family: 'waveform', units: { x: 's', y: 'V' },
  });
  act(() => {
    workspace().dispatch({ slice: 'files', action: {
      type: 'ADD_PARSED_FILE', payload: { id: 'source', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [trace] } },
    } });
    workspace().dispatch({ slice: 'panes', action: {
      type: 'ADD_MEMBERSHIP', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] },
    } });
    if (fullGrid) workspace().dispatch({ slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 4, maxGrid: 4 } });
    workspace().dispatch({ slice: 'analysis', action: {
      type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId: trace.id } },
    } });
  });
  return workspace;
}

it('aligns the heading, source and view cells on the shared grid and keeps the Eye badge on its view', () => {
  const workspace = mountTraces();
  const source = screen.getByTestId('trace-row-CH1');
  const view = screen.getByTestId(/^view-output-/);
  expect(source.nextElementSibling).toBe(view);
  const viewGrid = view.querySelector('.lp-trace-grid');
  const grids = [source.closest('.lp-traces-list')?.querySelector('.lp-colhead'), source.querySelector('.lp-trace-grid'), viewGrid];
  const stylesheet = document.createElement('style');
  // jsdom can inspect the shared declaration but does not evaluate the container query.
  stylesheet.textContent = css.match(/\.lp-trace-grid\s*\{[^}]+\}/)?.[0] ?? '';
  document.head.append(stylesheet);
  try {
    for (const grid of grids) {
      if (!grid) throw new Error('Missing grid');
      expect(grid.children).toHaveLength(grid === viewGrid ? 4 : 6);
      expect(getComputedStyle(grid).display).toBe('grid');
      expect(getComputedStyle(grid).gridTemplateColumns).toBe('22px 16px minmax(0, 1fr) var(--lp-interp-width) var(--lp-pane-width) 14px');
    }
  } finally {
    stylesheet.remove();
  }

  expect(viewGrid?.firstElementChild).toHaveClass('lp-trace__name--span');
  expect(within(view).queryByRole('checkbox')).toBeNull();
  expect(view.querySelector('.lp-swatch, .lp-trace__interp, .lp-trace__handle')).toBeNull();
  expect(view).not.toHaveAttribute('draggable');
  expect(within(view).getByRole('img', { name: 'Pane 2 is the Eye pane of this card. Close it from the card.' })).toHaveTextContent('P2');
  expect(view).toHaveTextContent('Eye pane · 2 UI · PLL');
  expect(source.querySelector('.lp-pane--eye')).toBeNull();
  expect(within(source).getByTitle('Shown in Pane 1')).toBeInTheDocument();
  fireEvent.click(within(source).getByTitle('Shown in Pane 1'));
  const eyeOption = within(screen.getByRole('menu', { name: 'Show in' })).getByRole('menuitemcheckbox', { name: /Pane 2.*Eye/ });
  expect(eyeOption).toHaveAttribute('aria-disabled', 'true');
  expect(eyeOption).toHaveTextContent('Eye pane of the Eye diagram card on CH1');
  fireEvent.keyDown(within(source).getByTitle('Shown in Pane 1'), { key: 'Escape' });
  const selectedTrace = workspace().state.ui.selectedTraceName;
  fireEvent.click(view);
  expect(workspace().state.panes.activePaneId).toBe('pane-2');
  expect(workspace().state.ui.selectedTraceName).toBe(selectedTrace);
  fireEvent.click(within(view).getByRole('button', { name: 'Go to the Eye diagram card' }));
  expect(workspace().state.ui.focusAnalysisId).toBe(workspace().state.analysis.analyses[0]?.id);
  expect(workspace().state.ui.showRightPanel).toBe(true);
  fireEvent.click(within(source).getByRole('button', { name: 'Fold outputs for CH1' }));
  expect(screen.queryByTestId(/^view-output-/)).toBeNull();
  expect(workspace().state.panes.panes[1]?.renderMode).toBe('eye');
  fireEvent.click(within(source).getByRole('button', { name: 'Expand outputs for CH1' }));
  expect(screen.getByTestId(/^view-output-/)).toBeVisible();
});

it.each(['pointerUp', 'pointerCancel'] as const)('unblocks trace dragging after %s outside the row', release => {
  mountTraces();
  const source = screen.getByTestId('trace-row-CH1');
  const fold = within(source).getByRole('button', { name: 'Fold outputs for CH1' });
  const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn() };
  const startDrag = () => {
    const event = createEvent.dragStart(source, { dataTransfer });
    fireEvent(source, event);
    return event;
  };

  fireEvent.pointerDown(fold);
  expect(startDrag().defaultPrevented).toBe(true);
  fireEvent[release](document.body);
  if (release === 'pointerUp') fireEvent.click(fold);
  expect(startDrag().defaultPrevented).toBe(false);
  expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-mergen-trace', 'CH1');
  fireEvent.dragEnd(source);
});

it('opens a closed Eye pane from its row and confirms a replacement when the layout is full', () => {
  const workspace = mountTraces(true);
  const view = screen.getByTestId(/^view-output-/);
  expect(view).toHaveTextContent('Not shown · all panes in use');
  const badge = within(view).getByRole('button', { name: 'Show in a pane' });
  expect(badge).toHaveTextContent('—');
  fireEvent.click(badge);
  const menu = within(screen.getByRole('menu', { name: 'Show in a pane' }));
  fireEvent.click(menu.getByRole('menuitemcheckbox', { name: /^Pane 2/ }));
  expect(workspace().state.panes.panes[1]?.renderMode).toBe('cartesian');
  fireEvent.click(menu.getByRole('button', { name: 'Show eye' }));
  expect(workspace().state.panes.panes[1]?.renderMode).toBe('eye');
  expect(within(view).getByRole('img')).toHaveTextContent('P2');
});

it('keeps both Eye views under a hidden source and reflects a renamed card', () => {
  const workspace = mountTraces();
  act(() => workspace().dispatch({ slice: 'analysis', action: {
    type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId: 'ch1' } },
  } }));
  const source = screen.getByTestId('trace-row-CH1');
  const views = screen.getAllByTestId(/^view-output-/);
  expect(views.map(view => view.querySelector('.lp-name')?.textContent)).toEqual(['Eye diagram', 'Eye diagram 2']);
  const second = workspace().state.analysis.analyses[1];
  if (!second) throw new Error('Missing second Eye card');
  const renamedCard = 'Reference capture with a long file name · CH2';
  act(() => workspace().dispatch({ slice: 'analysis', action: {
    type: 'SET_EYE_CARD_NAME', payload: { id: second.id, name: renamedCard },
  } }));
  fireEvent.click(within(source).getByRole('checkbox', { name: 'Hide CH1' }));
  expect(screen.getAllByTestId(/^view-output-/)).toEqual(views);
  const view = screen.getByTestId(`view-output-${second.id}`);
  expect(within(view).getByTitle(renamedCard)).toHaveTextContent(renamedCard);
  expect(within(view).getByRole('button', { name: `Go to the ${renamedCard} card` })).toBeVisible();
  expect(workspace().state.panes.panes.filter(pane => pane.renderMode === 'eye')).toHaveLength(2);
});

it('removes a card’s view, keeps its trace outputs frozen and restores ownership on Undo', () => {
  const workspace = mountTraces();
  const { analysis, files, traces } = workspace().state;
  const card = analysis.analyses[0];
  const source = traceView(files, traces).allTraces[0];
  if (!card || !source) throw new Error('Missing Eye card or its source');
  const created = createDerivedTrace(source, 'smooth', {}, source.data);
  const output = { ...created, analysisId: card.id };
  act(() => workspace().dispatch({ slice: 'traces', action: { type: 'ADD_DERIVED', payload: output } }));
  const row = screen.getByTestId(`trace-row-${output.name}`);
  expect(row.previousElementSibling).toBe(screen.getByTestId(`view-output-${card.id}`));
  act(() => workspace().dispatch({ slice: 'analysis', action: { type: 'REMOVE_ANALYSIS', payload: { id: card.id } } }));
  expect(screen.queryByTestId(`view-output-${card.id}`)).toBeNull();
  expect(row).toHaveTextContent('Frozen copy');
  expect(workspace().state.traces.derivedTraces[0]).toMatchObject({ sourceTraceIds: [source.id], parameters: { analysisFrozen: true } });
  act(() => workspace().historyDispatch({ type: 'undo' }));
  expect(row.previousElementSibling).toBe(screen.getByTestId(`view-output-${card.id}`));
  expect(workspace().state.traces.derivedTraces[0]).toMatchObject({ analysisId: card.id });
});
