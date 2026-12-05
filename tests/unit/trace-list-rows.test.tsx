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

function mountTraces(fullGrid = false, secondSource = false) {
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
      type: 'ADD_PARSED_FILE', payload: { id: 'source', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: secondSource
        ? [trace, { ...trace, id: 'ch2', name: 'CH2', dn: 'CH2' }] : [trace] } },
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
  expect(within(view).getByTitle('Eye diagram · An Eye pane is shown while it is open. Close it from the card or the pane.')).toBe(viewGrid?.firstElementChild);
  const compact = css.split(/@container trace-list \(width <= \d+px\) \{/)[1]?.split('\n}')[0];
  expect(compact).toContain('--lp-child-mark-width: 6px');
  expect(compact).toContain('--lp-fx-width: 8px');
  expect(compact).toContain('--lp-child-gap: 2px');
  expect(compact).toContain('--lp-view-icon-width: 11px');
  expect(compact).not.toContain('font-size:');
  expect(css).toMatch(/\.lp-trace__child\s*\{[^}]*font-size:\s*var\(--font-caption\)/);
  expect(css).toMatch(/\.lp-trace__fx\s*\{[^}]*font-size:\s*var\(--font-caption\)/);
  expect(within(view).queryByRole('checkbox')).toBeNull();
  expect(view.querySelector('.lp-swatch, .lp-trace__interp, .lp-trace__handle')).toBeNull();
  expect(view).not.toHaveAttribute('draggable');
  expect(within(view).getByRole('img', { name: 'Pane 2 is the Eye pane of this card. Close it from the card.' })).toHaveTextContent('P2');
  const traces = screen.getByRole('region', { name: 'Traces' });
  expect(within(traces).getByRole('button', { name: 'Traces 1 · 1 view' })).toBeVisible();
  expect(view).toHaveTextContent('Eye pane · 2 UI · PLL');
  expect(source.querySelector('.lp-pane--eye')).toBeNull();
  expect(within(source).getByTitle('Shown in Pane 1')).toBeInTheDocument();
  fireEvent.click(within(source).getByTitle('Shown in Pane 1'));
  const eyeOption = within(screen.getByRole('menu', { name: 'Show in' })).getByRole('menuitemcheckbox', { name: /Pane 2.*Eye/ });
  expect(eyeOption).toHaveAttribute('aria-disabled', 'true');
  expect(eyeOption).toHaveTextContent('Eye pane of the Eye diagram card on CH1');
  fireEvent.keyDown(within(source).getByTitle('Shown in Pane 1'), { key: 'Escape' });
  const selectedTrace = workspace().state.ui.selectedTraceName;
  fireEvent.click(within(view).getByRole('img'));
  expect(workspace().state.ui.paneHighlight).toBeNull();
  fireEvent.click(view);
  expect(workspace().state.panes.activePaneId).toBe('pane-2');
  expect(workspace().state.ui.paneHighlight).toEqual({ paneId: 'pane-2' });
  expect(workspace().state.ui.selectedTraceName).toBe(selectedTrace);
  fireEvent.click(within(view).getByRole('button', { name: 'Go to the Eye diagram card' }));
  expect(workspace().state.ui.focusAnalysisId).toBe(workspace().state.analysis.analyses[0]?.id);
  expect(workspace().state.ui.showRightPanel).toBe(true);
  const fold = within(source).getByRole('button', { name: 'Fold 1 output' });
  expect(fold).toHaveClass('lp-trace__fold');
  expect(css).toMatch(/\.lp-trace__fold\s*\{[^}]*min-width: 32px; height: 20px;/);
  expect(fold).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(fold);
  expect(screen.queryByTestId(/^view-output-/)).toBeNull();
  expect(fold).toHaveAttribute('aria-expanded', 'false');
  expect(fold).toHaveAccessibleName('Unfold 1 output');
  expect(within(traces).getByRole('button', { name: 'Traces 1 · 1 view' })).toBeVisible();
  expect(workspace().state.panes.panes[1]?.renderMode).toBe('eye');
  fireEvent.click(fold);
  expect(screen.getByTestId(/^view-output-/)).toBeVisible();
});

it.each(['pointerUp', 'pointerCancel'] as const)('unblocks trace dragging after %s outside the row', release => {
  mountTraces();
  const source = screen.getByTestId('trace-row-CH1');
  const fold = within(source).getByRole('button', { name: 'Fold 1 output' });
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
  expect(within(view).getByTitle(`${renamedCard} · An Eye pane is shown while it is open. Close it from the card or the pane.`)).toHaveTextContent(renamedCard);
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

function addMath(workspace: ReturnType<typeof mountTraces>, operation = 'subtract') {
  act(() => workspace().dispatch({ slice: 'analysis', action: {
    type: 'ADD_ANALYSIS', payload: { toolId: 'trace-math', source: { traceId: 'ch1', secondTraceId: 'ch2' }, params: { operation } },
  } }));
  const card = workspace().state.analysis.analyses.at(-1);
  if (!card) throw new Error('Missing trace math card');
  return () => {
    act(() => workspace().dispatch({ slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: card.id } } }));
    const output = workspace().state.traces.derivedTraces.at(-1);
    if (!output) throw new Error('Missing math output');
    return output;
  };
}

it('moves row focus in visible order, folds with Left, and leaves rename fields alone', () => {
  const workspace = mountTraces(false, true);
  const output = addMath(workspace)();
  const source = screen.getByTestId('trace-row-CH1');
  const second = screen.getByTestId('trace-row-CH2');
  const view = screen.getByTestId(/^view-output-/);
  const child = screen.getByTestId(`trace-row-${output.name}`);
  expect(source).toHaveAttribute('aria-level', '1');
  expect(source).toHaveAttribute('aria-expanded', 'true');
  expect(view).toHaveAttribute('aria-level', '2');
  expect(child).toHaveAttribute('aria-level', '2');
  expect(second).not.toHaveAttribute('aria-expanded');
  expect([source, view, child, second].map(row => row.tabIndex)).toEqual([0, -1, -1, -1]);
  act(() => source.focus());
  fireEvent.keyDown(source, { key: 'ArrowDown' });
  expect(view).toHaveFocus();
  expect([source, view, child, second].map(row => row.tabIndex)).toEqual([-1, 0, -1, -1]);
  fireEvent.keyDown(view, { key: 'ArrowDown' });
  expect(child).toHaveFocus();
  fireEvent.keyDown(child, { key: 'ArrowLeft' });
  expect(source).toHaveFocus();
  fireEvent.keyDown(source, { key: 'ArrowLeft' });
  expect(source).toHaveAttribute('aria-expanded', 'false');
  fireEvent.keyDown(source, { key: 'ArrowDown' });
  expect(second).toHaveFocus();
  fireEvent.keyDown(second, { key: 'ArrowUp' });
  expect(source).toHaveFocus();
  fireEvent.keyDown(source, { key: 'ArrowRight' });
  expect(source).toHaveAttribute('aria-expanded', 'true');
  fireEvent.keyDown(source, { key: 'F2' });
  const field = within(source).getByRole('textbox', { name: 'Trace name' });
  fireEvent.keyDown(field, { key: 'ArrowLeft' });
  expect(field).toHaveFocus();
  expect(source).toHaveAttribute('aria-expanded', 'true');
  expect(within(source).getByRole('checkbox')).toHaveProperty('tabIndex', 0);
});

it('drags outputs to panes with the trace payload and keeps reordering at group boundaries', () => {
  const workspace = mountTraces(false, true);
  const output = addMath(workspace)();
  const source = screen.getByTestId('trace-row-CH1');
  const child = screen.getByTestId(`trace-row-${output.name}`);
  const second = screen.getByTestId('trace-row-CH2');
  const listMime = 'application/x-mergen-trace-reorder';
  const payload = new Map<string, string>();
  const dataTransfer = {
    setData: (key: string, value: string) => payload.set(key, value),
    getData: (key: string) => payload.get(key),
    get types() { return [...payload.keys()]; },
    setDragImage: vi.fn(),
  };
  fireEvent.dragStart(child, { dataTransfer });
  expect(payload.get('application/x-mergen-trace')).toBe(output.name);
  expect(payload.has(listMime)).toBe(false);
  fireEvent.drop(second, { dataTransfer });
  expect(workspace().state.traces.listOrder).toBeUndefined();
  fireEvent.dragEnd(child);
  payload.clear();
  fireEvent.dragStart(second, { dataTransfer });
  const drop = createEvent.drop(child, { dataTransfer });
  Object.defineProperty(drop, 'clientY', { value: -1 });
  fireEvent(child, drop);
  fireEvent.dragEnd(second);
  expect(workspace().state.traces.listOrder).toEqual(['ch2', 'ch1', output.id]);
  expect(second.parentElement?.nextElementSibling).toBe(source.parentElement);
  expect(child.parentElement).toBe(source.parentElement);
});

it('reorders frozen siblings below live outputs and undoes the move', () => {
  const workspace = mountTraces(false, true);
  const live = addMath(workspace)();
  const { files, traces } = workspace().state;
  const source = traceView(files, traces).allTraces.find(trace => trace.id === 'ch1');
  if (!source) throw new Error('Missing source trace');
  const frozen = createDerivedTrace(source, 'smooth', { analysisFrozen: true }, source.data);
  const unowned = createDerivedTrace(source, 'offset-scale', {}, source.data);
  for (const trace of [frozen, unowned]) {
    act(() => workspace().dispatch({ slice: 'traces', action: { type: 'ADD_DERIVED', payload: trace } }));
  }
  const first = screen.getByTestId(`trace-row-${frozen.name}`);
  const second = screen.getByTestId(`trace-row-${unowned.name}`);
  const liveRow = screen.getByTestId(`trace-row-${live.name}`);
  const view = screen.getByTestId(/^view-output-/);
  const other = screen.getByTestId('trace-row-CH2');
  const payload = new Map<string, string>();
  const dataTransfer = {
    setData: (key: string, value: string) => payload.set(key, value),
    getData: (key: string) => payload.get(key),
    get types() { return [...payload.keys()]; },
    setDragImage: vi.fn(),
  };
  const before = (type: 'dragOver' | 'drop', target: HTMLElement) => {
    const event = createEvent[type](target, { dataTransfer });
    Object.defineProperty(event, 'clientY', { value: -1 });
    fireEvent(target, event);
    return event;
  };

  fireEvent.dragStart(second, { dataTransfer });
  for (const target of [liveRow, view, other]) {
    expect(before('dragOver', target).defaultPrevented).toBe(false);
    before('drop', target);
  }
  expect(workspace().state.traces.listOrder).toBeUndefined();
  expect(before('dragOver', first).defaultPrevented).toBe(true);
  expect(first).toHaveAttribute('data-reorder-edge', 'before');
  before('drop', first);
  fireEvent.dragEnd(second);
  expect(view.nextElementSibling).toBe(liveRow);
  expect(liveRow.nextElementSibling).toBe(second);
  expect(second.nextElementSibling).toBe(first);
  act(() => workspace().historyDispatch({ type: 'undo' }));
  expect(liveRow.nextElementSibling).toBe(first);
  expect(first.nextElementSibling).toBe(second);
});

it('selects a secondary source’s output, unfolds the first source and scrolls to the row', () => {
  const workspace = mountTraces(false, true);
  const output = addMath(workspace)();
  const first = screen.getByTestId('trace-row-CH1');
  const second = screen.getByTestId('trace-row-CH2');
  fireEvent.click(within(first).getByRole('button', { name: 'Fold 2 outputs' }));
  const name = output.dn || output.name;
  const link = within(second).getByRole('button', { name: `↳ ƒ ${name}` });
  expect(link.querySelector('.lp-trace__secondary-name')).toHaveTextContent(name);
  expect(link).toHaveAttribute('title', `Select ƒ ${name} (under CH1)`);
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
  try {
    fireEvent.click(link);
    const row = screen.getByTestId(`trace-row-${output.name}`);
    expect(row).toBeVisible();
    expect(scroll.mock.contexts[0]).toBe(row);
    expect(workspace().state.ui.selectedTraceName).toBe(output.name);
    expect(first).toHaveAttribute('aria-expanded', 'true');
  } finally {
    if (previous) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', previous);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
  const extra = addMath(workspace, 'add')();
  fireEvent.click(within(first).getByRole('button', { name: 'Fold 3 outputs' }));
  const multiple = within(second).getByRole('button', { name: '↳ 2 outputs' });
  expect(multiple).toHaveAttribute('title', `${name}\n${extra.dn || extra.name}`);
  fireEvent.click(multiple);
  expect(first).toHaveAttribute('aria-expanded', 'true');
  expect(workspace().state.ui.selectedTraceName).toBe(output.name);
});

it('folds and unfolds all outputs, records one undo step per action and disables no-ops', () => {
  const workspace = mountTraces(false, true);
  act(() => workspace().dispatch({ slice: 'analysis', action: {
    type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId: 'ch2' } },
  } }));
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Traces actions' }));
  const item = (name: string) => screen.getByRole('menuitem', { name });
  open();
  expect(item('Unfold all outputs')).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(item('Fold all outputs'));
  expect(screen.queryAllByTestId(/^view-output-/)).toHaveLength(0);
  expect(workspace().state.traces.foldedTraceIds).toEqual(['ch1', 'ch2']);
  open();
  expect(item('Fold all outputs')).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(item('Unfold all outputs'));
  expect(screen.getAllByTestId(/^view-output-/)).toHaveLength(2);
  act(() => workspace().historyDispatch({ type: 'undo' }));
  expect(screen.queryAllByTestId(/^view-output-/)).toHaveLength(0);
  act(() => workspace().historyDispatch({ type: 'undo' }));
  expect(screen.getAllByTestId(/^view-output-/)).toHaveLength(2);
});

it.each(['trace', 'view'])('unfolds the parent and briefly highlights the new %s row', (kind) => {
  vi.useFakeTimers();
  try {
    const workspace = mountTraces(false, true);
    const makeOutput = kind === 'trace' ? addMath(workspace) : undefined;
    const source = screen.getByTestId('trace-row-CH1');
    fireEvent.click(within(source).getByRole('button', { name: 'Fold 1 output' }));
    let row: HTMLElement;
    if (makeOutput) {
      row = screen.getByTestId(`trace-row-${makeOutput().name}`);
    } else {
      act(() => workspace().dispatch({ slice: 'analysis', action: {
        type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId: 'ch1' } },
      } }));
      const card = workspace().state.analysis.analyses.at(-1);
      row = screen.getByTestId(`view-output-${card?.id}`);
    }
    expect(source).toHaveAttribute('aria-expanded', 'true');
    expect(row).toHaveClass('lp-output-highlight');
    expect(screen.getAllByTestId(/^view-output-/)[0]).not.toHaveClass('lp-output-highlight');
    act(() => vi.advanceTimersByTime(600));
    expect(row).not.toHaveClass('lp-output-highlight');
    act(() => workspace().historyDispatch({ type: 'undo' }));
    expect(source).toHaveAttribute('aria-expanded', 'false');
    expect(row).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});
