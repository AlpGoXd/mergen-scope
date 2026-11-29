// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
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
  const button = screen.getByRole('button', { name: 'Grid: 1 × 1' });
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
    fireEvent.click(screen.getByRole('button', { name: 'Grid: 1 × 2' }));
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
