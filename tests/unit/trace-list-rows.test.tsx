// @vitest-environment jsdom
import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Sidebar } from '../../src/components/layout/Sidebar';
import { PaneBadgeFace, TraceRow } from '../../src/components/left-panel/Rows';
import css from '../../src/components/left-panel/left-panel.css?raw';
import { ANALYSIS_DRAG_MIME, endAnalysisCardDrag, getActiveAnalysisDrag } from '../../src/components/panes/results-drag';
import { buildScalarDisplayTraceFromSeriesDataset, buildSeriesDatasetFromTrace } from '../../src/domain/dataset-builders';
import { parseMeasurementFile } from '../../src/domain/parsers/parse-file';
import { createDerivedTrace } from '../../src/domain/trace-model';
import { traceView } from '../../src/domain/workspace/workspace-trace-view';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { makeTestTrace } from './helpers';

function mountTraces(fullGrid = false, secondSource = false, secondName = 'CH2') {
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
    id: 'ch1', name: 'CH1', dn: 'CH1', file: 'scope.csv', domain: 'time', family: 'waveform', units: { x: 's', y: 'V' },
  });
  const traces = secondSource ? [trace, { ...trace, id: 'ch2', name: 'CH2', dn: secondName }] : [trace];
  const datasets = traces.map(trace => buildSeriesDatasetFromTrace(trace, 'waveform', 'source', 'scope.csv'));
  const displayTraces = traces.map((trace, index) => {
    const dataset = datasets[index];
    const series = dataset?.series[0];
    if (!dataset || !series) throw new Error('Missing source series');
    return { ...buildScalarDisplayTraceFromSeriesDataset(dataset, series, trace), id: trace.id };
  });
  act(() => {
    workspace().dispatch({ slice: 'files', action: {
      type: 'ADD_PARSED_FILE', payload: {
        id: 'source', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces, datasets, displayTraces },
      },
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

it('aligns the trailing columns of the heading, source, created trace and Eye view', () => {
  const workspace = mountTraces(false, true);
  const output = addMath(workspace)();
  const source = screen.getByTestId('trace-row-CH1');
  const heading = source.closest('.lp-traces-list')?.querySelector('.lp-colhead');
  const cards = [source, screen.getByTestId(`trace-row-${output.name}`), screen.getByTestId(/^view-output-/)]
    .map(row => row.querySelector('.lp-trace'));
  const grids = [heading, ...cards.map(card => card?.querySelector('.lp-trace-grid'))];
  const stylesheet = document.createElement('style');
  stylesheet.textContent = css;
  document.head.append(stylesheet);
  try {
    expect(heading).toHaveTextContent(/^NamePane$/);
    for (const width of [220, 420]) {
      // jsdom doesn't lay out grids. Resolve the flexible track from the computed
      // CSS, the card's margins and the available width.
      const layouts = grids.map((grid, index) => {
        if (!grid) throw new Error('Missing grid');
        const style = getComputedStyle(grid);
        const box = getComputedStyle(cards[index - 1] ?? grid);
        const inset = Number.parseFloat(box.marginLeft) || 0;
        const left = inset + (Number.parseFloat(box.borderLeftWidth) || 0) + Number.parseFloat(box.paddingLeft);
        const right = width - Number.parseFloat(box.paddingRight) - (Number.parseFloat(box.borderRightWidth) || 0);
        const gap = Number.parseFloat(style.columnGap);
        expect(style.display).toBe('grid');
        expect(style.gridTemplateColumns).toBe('24px 16px minmax(0, 1fr) 44px 16px 14px');
        const tracks = style.gridTemplateColumns.replace('minmax(0, 1fr)', '0px').split(' ').map(Number.parseFloat);
        const nameWidth = right - left - tracks.reduce((sum, track) => sum + track, 0) - gap * (tracks.length - 1);
        tracks[2] = nameWidth;
        let x = left;
        const positions = tracks.map(track => {
          const start = x;
          x += track + gap;
          return start;
        });
        return { inset, nameWidth, trailing: positions.slice(3) };
      });
      const [header, parent, child, view] = layouts;
      if (!header || !parent || !child || !view) throw new Error('Missing row layout');
      expect(parent.inset).toBe(0);
      for (const inset of [child, view]) {
        expect(inset.inset).toBe(14);
        expect(inset.nameWidth).toBe(parent.nameWidth - 14);
        expect(inset.trailing).toEqual(parent.trailing);
      }
      expect(header.trailing).toEqual(parent.trailing);
    }
    const viewIcon = grids.at(-1)?.firstElementChild;
    if (!viewIcon) throw new Error('Missing Eye icon slot');
    expect(getComputedStyle(viewIcon).gridColumn).toBe('span 2');
  } finally {
    stylesheet.remove();
  }
});

it.each([undefined, 'CH1'])('gives rows with subtitle %s the same height with and without a fold button', subline => {
  const props = {
    name: 'scope.csv', hue: 270, visible: true, panes: [1], subline,
    onVisible: vi.fn(), onSelect: vi.fn(), onPanes: vi.fn(), onRename: vi.fn(), onRemove: vi.fn(),
  } as const;
  const { container } = render(<div className="lp">
    <style>{css}</style>
    <TraceRow {...props} />
    <TraceRow {...props} outputs={{ count: 1, folded: false, onToggle: vi.fn() }} />
  </div>);
  const cards = Array.from(container.querySelectorAll('.lp-trace'), card => getComputedStyle(card));
  // jsdom computes the CSS declarations while the browser resolves the density variables.
  expect(cards.map(card => card.height)).toEqual(Array(2).fill('calc(var(--row-height) - 6px)'));
  expect(cards.map(card => card.boxSizing)).toEqual(['border-box', 'border-box']);
  const fold = getComputedStyle(screen.getByRole('button', { name: 'Fold 1 output' }));
  expect([fold.minWidth, fold.height]).toEqual(['32px', '18px']);
});

it('displays the CSV column when a series name starts with its file name', () => {
  mountTraces(false, true, 'Scope.csv signal_1khz');
  expect(screen.getByTestId('trace-row-CH1').querySelector('.lp-sub__text')).toHaveTextContent(/^CH1$/);
  expect(screen.getByTestId('trace-row-CH2').querySelector('.lp-sub__text')).toHaveTextContent(/^signal_1khz$/);
});

it('names trace and file removal buttons separately and identifies each source channel', () => {
  mountTraces(false, true);
  expect(screen.getByRole('button', { name: 'Remove scope.csv', exact: true })).toHaveAttribute('title', 'Remove file');
  for (const channel of ['CH1', 'CH2']) {
    const row = screen.getByTestId(`trace-row-${channel}`);
    expect(within(row).getByRole('button', { name: `Remove trace ${channel} (from scope.csv)`, exact: true })).toBeVisible();
  }
});

it('shows the smoothing operation while keeping the full edit name and frozen tooltip', () => {
  const workspace = mountTraces();
  act(() => workspace().dispatch({ slice: 'analysis', action: {
    type: 'ADD_ANALYSIS', payload: { toolId: 'smooth', source: { traceId: 'ch1' } },
  } }));
  const card = workspace().state.analysis.analyses.at(-1);
  if (!card) throw new Error('Missing Smooth card');
  act(() => workspace().dispatch({ slice: 'analysis', action: {
    type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: card.id },
  } }));
  const output = workspace().state.traces.derivedTraces.at(-1);
  if (!output) throw new Error('Missing smoothed trace');
  const row = screen.getByTestId(`trace-row-${output.name}`);
  const name = () => row.querySelector('.lp-name');
  expect(name()).toHaveTextContent('Smoothed · MA 11');
  expect(row.querySelector('.lp-trace')).toHaveAttribute('title', output.dn);
  expect(within(row).getByRole('button', { name: `Remove trace ${output.dn} (from scope.csv)`, exact: true })).toBeVisible();
  const rename = (value: string) => {
    fireEvent.doubleClick(name() ?? row);
    const input = within(row).getByRole('textbox', { name: 'Trace name' });
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  };
  rename('Smoothed custom');
  expect(name()).toHaveTextContent('Smoothed custom');
  expect(within(row).getByRole('button', { name: 'Remove trace Smoothed custom (from scope.csv)', exact: true })).toBeVisible();
  rename('');
  expect(name()).toHaveTextContent('Smoothed · MA 11');
  fireEvent.doubleClick(name() ?? row);
  const input = within(row).getByRole('textbox', { name: 'Trace name' });
  expect(input).toHaveValue(output.dn);
  fireEvent.blur(input);
  act(() => workspace().dispatch({ slice: 'analysis', action: {
    type: 'FREEZE_ANALYSIS_COPY', payload: { id: card.id },
  } }));
  const copy = workspace().state.traces.derivedTraces.at(-1);
  if (!copy) throw new Error('Missing frozen copy');
  const frozen = screen.getByTestId(`trace-row-${copy.name}`);
  expect(frozen.querySelector('.lp-name')).toHaveTextContent(/^Smoothed · MA 11$/);
  expect(frozen.querySelector('.lp-trace')).toHaveAttribute('title', `${output.dn} (copy) · Frozen copy`);
});

it('keeps the Eye badge on the view and the fold button on the single-trace parent’s name line', () => {
  const workspace = mountTraces();
  const source = screen.getByTestId('trace-row-CH1');
  const view = screen.getByTestId(/^view-output-/);
  expect(source.nextElementSibling).toBe(view);
  expect(within(view).getByTitle('Eye diagram · Drag onto a pane to show or move the eye. Click to select its pane.')).toHaveClass('lp-trace__name');
  expect(css).toMatch(/\.lp-trace__fx\s*\{[^}]*font-size:\s*var\(--font-caption\)/);
  expect(within(view).queryByRole('checkbox')).toBeNull();
  expect(view.querySelector('.lp-swatch')).toBeNull();
  expect(within(view).getByRole('img', { name: 'Pane 2 is the Eye pane of this card. Close it from the card.' })).toHaveTextContent('P2');
  const traces = screen.getByRole('region', { name: 'Traces' });
  expect(within(traces).getByRole('button', { name: 'Traces 1 · 1 view' })).toBeVisible();
  expect(view).toHaveTextContent('Eye pane · 2 UI · Receiver');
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
  expect(source.querySelector('.lp-sub')).toBeNull();
  expect(source.querySelector('.lp-trace__title')).toContainElement(fold);
  expect(fold.previousElementSibling).toHaveTextContent('scope.csv');
  expect(css).toMatch(/\.lp-trace__fold\s*\{[^}]*min-width: 32px; height: 18px;/);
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

it('shows the grip only on draggable rows in the Traces list', () => {
  const workspace = mountTraces(false, true);
  const output = addMath(workspace)();
  const source = screen.getByTestId('trace-row-CH1');
  const child = screen.getByTestId(`trace-row-${output.name}`);
  const view = screen.getByTestId(/^view-output-/);
  for (const row of [source, child, view]) {
    const handle = within(row).getByTitle('Drag onto a pane');
    expect(handle).toHaveClass('lp-trace__handle');
    expect(handle).toHaveAttribute('aria-hidden', 'true');
    expect(handle.closest('[draggable="true"]')).toBe(row);
  }
  fireEvent.keyDown(source, { key: 'F2' });
  expect(source).toHaveAttribute('draggable', 'false');
  expect(source.querySelector('.lp-trace__handle')).toBeNull();
});

it('shows two pane badges or the lowest pane and an overflow count', () => {
  const { container, rerender } = render(<PaneBadgeFace numbers={[3, 1]} />);
  const badges = () => [...container.querySelectorAll('.lp-pane')].map(badge => badge.textContent);
  expect(badges()).toEqual(['P1', 'P3']);
  rerender(<PaneBadgeFace numbers={[4, 3, 1]} />);
  expect(badges()).toEqual(['P1', '+2']);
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

it.each(['shown', 'closed'])('drags the %s Eye row as an analysis card', state => {
  const workspace = mountTraces(state === 'closed');
  const card = workspace().state.analysis.analyses[0];
  if (!card) throw new Error('Missing Eye card');
  const view = screen.getByTestId(`view-output-${card.id}`);
  const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: 'none' };
  expect(view).toHaveAttribute('draggable', 'true');
  const onDocumentDragEnd = vi.fn();
  document.addEventListener('dragend', onDocumentDragEnd);
  try {
    fireEvent.dragStart(within(view).getByTitle('Drag onto a pane'), { dataTransfer });
    expect(view).toHaveClass('is-trace-dragging');
    expect(dataTransfer.setData.mock.calls).toEqual([[ANALYSIS_DRAG_MIME, card.id]]);
    expect(dataTransfer.effectAllowed).toBe('move');
    expect(dataTransfer.setDragImage).toHaveBeenCalledWith(view, 8, 10);
    expect(getActiveAnalysisDrag()).toEqual({ id: card.id, title: 'Eye diagram', kind: 'eye' });
    fireEvent.dragEnd(view, { dataTransfer });
    expect(view).not.toHaveClass('is-trace-dragging');
    expect(getActiveAnalysisDrag()).toBeNull();
    expect(onDocumentDragEnd).toHaveBeenCalledOnce();
  } finally {
    document.removeEventListener('dragend', onDocumentDragEnd);
    endAnalysisCardDrag();
  }

  dataTransfer.setData.mockClear();
  const source = screen.getByTestId('trace-row-CH1');
  fireEvent.dragStart(within(source).getByTitle('Drag onto a pane'), { dataTransfer });
  expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-mergen-trace', 'CH1');
  expect(dataTransfer.setData).not.toHaveBeenCalledWith(ANALYSIS_DRAG_MIME, card.id);
  fireEvent.dragEnd(source);
});

it('opens a closed Eye pane from its row and confirms a replacement when the layout is full', () => {
  const workspace = mountTraces(true);
  const view = screen.getByTestId(/^view-output-/);
  expect(view).toHaveTextContent('Not shown · all panes in use');
  expect(within(view).getByTitle('Eye diagram · Not shown. Drag onto a pane, or use — to pick one.')).toHaveClass('lp-trace__name');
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
  fireEvent.click(within(source).getByRole('checkbox', { name: 'Hide scope.csv' }));
  expect(screen.getAllByTestId(/^view-output-/)).toEqual(views);
  const view = screen.getByTestId(`view-output-${second.id}`);
  expect(within(view).getByTitle(`${renamedCard} · Drag onto a pane to show or move the eye. Click to select its pane.`)).toHaveTextContent(renamedCard);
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
  expect(row.querySelector('.lp-sub')).toBeNull();
  act(() => workspace().dispatch({ slice: 'analysis', action: { type: 'REMOVE_ANALYSIS', payload: { id: card.id } } }));
  expect(screen.queryByTestId(`view-output-${card.id}`)).toBeNull();
  expect(row.querySelector('.lp-trace')).toHaveAttribute('title', `${output.dn} · Frozen copy`);
  expect(row.querySelector('.lp-sub')).toBeNull();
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
  expect(first.querySelector('.lp-name')).toHaveTextContent('scope.csv');
  expect(first.querySelector('.lp-sub__text')).toHaveTextContent(/^CH1$/);
  expect(second.querySelector('.lp-sub__text')).toHaveTextContent(/^CH2$/);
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
    expect(row.querySelector('.lp-name')).toHaveTextContent('A − B');
    expect(row.querySelector('.lp-trace')).toHaveAttribute('title', name);
    expect(row.querySelector('.lp-sub')).toHaveTextContent(/^with CH2$/);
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

it('shows parameter and view subtitle for a single plotted Touchstone trace', () => {
  let current: ReturnType<typeof useAggregateWorkspace> | undefined;
  function Harness() {
    current = useAggregateWorkspace();
    return <Sidebar />;
  }
  render(<StoreRoot><Harness /></StoreRoot>);
  const row1 = '0.1 0 0.05 0 0.8 0 0.02 0';
  const row2 = '0.05 0 0.1 0 0.02 0 0.8 0';
  const row3 = '0.8 0 0.02 0 0.1 0 0.05 0';
  const row4 = '0.02 0 0.8 0 0.05 0 0.1 0';
  const s4p = `# GHz S RI R 50\n1.0 ${row1}\n${row2}\n${row3}\n${row4}\n2.0 ${row1}\n${row2}\n${row3}\n${row4}\n`;
  act(() => {
    current?.dispatch({
      slice: 'files',
      action: { type: 'ADD_PARSED_FILE', payload: { id: 'diff', fileName: 'diff.s4p', text: s4p, parsed: parseMeasurementFile(s4p, 'diff.s4p') } },
    });
  });
  fireEvent.click(screen.getByRole('button', { name: 'Mixed', exact: true }));
  fireEvent.click(screen.getByTestId('touchstone-cell-SDD21'));
  const rows = screen.getAllByTestId(/^trace-row-/);
  expect(rows).toHaveLength(1);
  expect(rows[0]?.querySelector('.lp-sub')).toHaveTextContent('SDD21 · dB');
});

it('sorts by a column name, turns the order around and goes back, in one flat list', () => {
  const workspace = mountTraces(false, true);
  const output = addMath(workspace)();
  const rows = () => screen.getAllByTestId(/^(trace-row|view-output)-/).map(row => row.dataset['testid']);
  const own = rows();
  const child = screen.getByTestId(`trace-row-${output.name}`);
  expect(child).toHaveAttribute('aria-level', '2');
  fireEvent.click(screen.getByRole('button', { name: 'Sort by name', exact: true }));
  expect(screen.getByTestId(`trace-row-${output.name}`)).toHaveAttribute('aria-level', '1');
  expect(rows()[0]).toBe(`trace-row-${output.name}`); // "A − B" before "CH1", "CH2" and "Eye diagram"
  expect(rows()).toHaveLength(own.length);
  fireEvent.click(screen.getByRole('button', { name: 'Sort by name, sorted up' }));
  expect(rows().at(-1)).toBe(`trace-row-${output.name}`);
  fireEvent.click(screen.getByRole('button', { name: 'Sort by name, sorted down' }));
  expect(rows()).toEqual(own);
});

it('keeps interpolation in the settings popup, with what it changes', () => {
  const workspace = mountTraces();
  const row = screen.getByTestId('trace-row-CH1');
  fireEvent.click(within(row).getByRole('button', { name: 'Settings of CH1' }));
  const popup = screen.getByRole('dialog', { name: 'CH1 settings' });
  const choice = within(popup).getByRole('combobox', { name: 'Interpolation' });
  expect(choice).toHaveAccessibleDescription('Cursor, marker and math values');
  fireEvent.change(choice, { target: { value: 'previous' } });
  expect(choice).toHaveValue('previous');
  expect(workspace().state.files.files[0]?.displayTraces?.[0]?.interpolation).toBe('previous');
});
