// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { GridSizeMenu } from '../../src/components/chart/GridSizeMenu';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { makeTestTrace } from './helpers';

function renderPicker() {
  let workspace: ReturnType<typeof useAggregateWorkspace> | undefined;
  function Harness() {
    workspace = useAggregateWorkspace();
    return <GridSizeMenu />;
  }
  render(<StoreRoot><Harness /></StoreRoot>);
  return () => {
    if (!workspace) throw new Error('Workspace is unavailable');
    return workspace;
  };
}

it('moves focus by row and column, applies once, and undoes from the toast', () => {
  const workspace = renderPicker();
  const button = screen.getByRole('button', { name: 'Grid size 1 × 1' });
  expect(button).toHaveAttribute('title', 'Grid size');
  fireEvent.click(button);
  const dialog = screen.getByRole('dialog', { name: 'Grid size' });
  const first = within(dialog).getByRole('button', { name: '1 column by 1 row' });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  const right = within(dialog).getByRole('button', { name: '2 columns by 1 row' });
  expect(right).toHaveFocus();
  fireEvent.keyDown(right, { key: 'ArrowDown' });
  const below = within(dialog).getByRole('button', { name: '2 columns by 2 rows' });
  expect(below).toHaveFocus();
  expect(workspace().state.panes.panes).toHaveLength(1);

  fireEvent.click(below);
  expect(button).toHaveFocus();
  expect(workspace().state.panes.panes).toHaveLength(4);
  expect(workspace().history.past).toHaveLength(1);
  expect(screen.getByText('Layout: 2 × 2')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(workspace().state.panes.panes).toHaveLength(1);

  fireEvent.click(button);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Grid size' })).toBeNull();
  expect(button).toHaveFocus();
});

it('confirms a shrink even if every trace can move and keeps data on cancel', async () => {
  const workspace = renderPicker();
  const trace = makeTestTrace({ name: 'from-bottom', id: 'from-bottom' });
  act(() => workspace().dispatch({ slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 2, maxGrid: 4 } }));
  act(() => workspace().dispatch({ slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
    id: 'file', fileName: 'trace.dat', text: 'source', parsed: { format: 'rs-dat', meta: {}, traces: [trace] },
  } } }));
  act(() => workspace().dispatch({ slice: 'panes', action: { type: 'ADD_MEMBERSHIP', payload: { trace, targetPaneId: 'pane-2', allTraces: [trace] } } }));
  const choose = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Grid size 1 × 2' }));
    fireEvent.click(screen.getByRole('button', { name: '1 column by 1 row' }));
  };

  choose();
  expect(screen.getByText('Resize grid to 1 × 1?')).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
  expect(workspace().state.panes.tracePaneMap[trace.name]).toEqual(['pane-2']);

  const count = workspace().history.past.length;
  choose();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Resize grid', exact: true })); });
  expect(workspace().state.panes.tracePaneMap[trace.name]).toEqual(['pane-1']);
  expect(workspace().history.past).toHaveLength(count + 1);
});

it('hatches cells by tier from the measured chart area and keeps every cell selectable', () => {
  let report: (width: number, height: number) => void = () => undefined;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) {
      report = (width, height) => callback([{ contentRect: { width, height } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    observe() { return undefined; }
    disconnect() { return undefined; }
  });
  const scroll = document.createElement('div');
  scroll.className = 'pane-layout-scroll';
  document.body.append(scroll);
  try {
    renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'Grid size 1 × 1' }));
    act(() => report(1000, 800));
    const dialog = screen.getByRole('dialog', { name: 'Grid size' });
    const cell = (cols: number, rows: number) => within(dialog).getByTestId(`grid-size-cell-${cols}-${rows}`);
    expect(cell(2, 2)).not.toHaveClass('is-small');
    expect(cell(2, 2)).not.toHaveClass('is-too-small');
    expect(cell(4, 4)).toHaveClass('is-small');
    expect(cell(4, 4)).not.toHaveClass('is-too-small');
    act(() => report(500, 800));
    expect(cell(4, 4)).toHaveClass('is-too-small');
    expect(cell(1, 4)).not.toHaveClass('is-too-small');
    fireEvent.pointerEnter(cell(4, 4));
    expect(within(dialog).getByTestId('grid-size-caption')).toHaveTextContent('Screen too small: the chart area will scroll');
    expect(cell(4, 4)).not.toHaveAttribute('aria-disabled');
    act(() => report(1000, 800));
    fireEvent.pointerEnter(cell(4, 4));
    expect(within(dialog).getByTestId('grid-size-caption')).toHaveTextContent('Panes will be small (about 244 × 194 px)');
  } finally {
    scroll.remove();
    vi.unstubAllGlobals();
  }
});
