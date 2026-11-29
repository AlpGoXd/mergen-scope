// @vitest-environment jsdom
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PaneLayoutGrid } from '../../src/components/chart/PaneLayoutGrid';
import { XLinkChip } from '../../src/components/chart/XLinkChip';
import { ToolGroups } from '../../src/components/layout/ToolGroups';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { makeTestTrace } from './helpers';

vi.mock('../../src/components/chart/ChartPane', () => ({
  ChartPane: ({ paneId }: { paneId: string }) => <div data-testid={`chart-${paneId}`}><XLinkChip paneId={paneId} iconOnly /></div>,
}));

afterEach(cleanup);

const traces = [
  makeTestTrace({ name: 'first' }),
  makeTestTrace({ name: 'second', units: { x: 's', y: 'V' }, domain: 'time' }),
  makeTestTrace({ name: 'fourth' }),
];

function Workspace({ expose }: { expose?: (workspace: ReturnType<typeof useAggregateWorkspace>) => void }) {
  const workspace = useAggregateWorkspace();
  const { state, dispatch } = workspace;
  expose?.(workspace);
  useEffect(() => {
    dispatch({ slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 2, maxGrid: 4 } });
    dispatch({ slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
      id: 'data', fileName: 'f.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces },
    } } });
    traces.forEach((trace, index) => dispatch({ slice: 'panes', action: { type: 'ASSIGN_TRACE_TO_PANE', payload: {
      trace, targetPaneId: `pane-${index === 2 ? 4 : index + 1}`, allTraces: traces,
    } } }));
    dispatch({ slice: 'ui', action: { type: 'SET', payload: { key: 'showPaneTools', value: true } } });
  }, [dispatch]);
  return <><ToolGroups /><PaneLayoutGrid paneIds={[...state.layout.paneOrder]} /></>;
}

const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const esc = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

it('selects diagonal panes, ignores other units, and applies only on confirmation', () => {
  render(<StoreRoot><Workspace /></StoreRoot>);
  const pane = within(screen.getByTestId('pane-tool-group'));
  expect(pane.getAllByRole('button').slice(-5).map(button => button.textContent)).toEqual([
    'Edit layout', 'Grid: 2 × 2', 'Focus', 'Fit all', 'Link X',
  ]);
  click('link-x-mode-button');
  expect(screen.getByTestId('link-x-pane-hint-pane-3').textContent).toBe('No data');
  click('link-x-pane-pane-1');
  expect(screen.getByTestId('link-x-selection-bar').textContent).toContain('Tap another Hz pane to link');
  expect(screen.getByTestId('link-x-pane-hint-pane-2').textContent).toBe('Shows time (s)');
  expect(screen.getByTestId('link-x-pane-pane-2').getAttribute('aria-disabled')).toBe('true');
  click('link-x-pane-pane-2');
  click('link-x-pane-pane-4');
  expect(screen.getByTestId('link-x-apply').textContent).toBe('Link 2 panes as A · Hz');
  expect(screen.getByTestId('x-link-chip-pane-1').textContent).toBe('Hz');
  click('link-x-apply');
  expect(screen.queryByTestId('link-x-selection-bar')).toBeNull();
  expect(screen.getByTestId('link-x-mode-button').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('x-link-chip-pane-1').textContent).toBe('A Hz');
  expect(screen.getByTestId('x-link-chip-pane-4').getAttribute('aria-label')).toBe('Group A · X linked in Hz · With Pane 1');
  esc();
  expect(screen.queryByTestId('link-x-pane-pane-1')).toBeNull();
  expect(screen.getByTestId('x-link-chip-pane-1').textContent).toBe('Hz');
});

it('starts Link X from the chip, edits the entire group, and supports one session Undo', () => {
  render(<StoreRoot><Workspace /></StoreRoot>);
  click('x-link-chip-pane-1');
  expect(screen.getByRole('menu', { name: 'Not linked · X in Hz' })).toBeTruthy();
  click('x-link-chip-start');
  expect(screen.getByTestId('link-x-pane-pane-1').getAttribute('aria-pressed')).toBe('true');
  click('link-x-pane-pane-4');
  click('link-x-apply');
  click('link-x-mode-button');
  expect(screen.getByText('Link groups saved')).toBeTruthy();
  click('x-link-chip-pane-4');
  expect(screen.getByText('With Pane 1')).toBeTruthy();
  click('x-link-chip-edit');
  expect(screen.getByTestId('link-x-apply').textContent).toBe('Unlink group A');
  expect(screen.getByTestId('link-x-pane-pane-4').getAttribute('aria-pressed')).toBe('true');
  click('link-x-clear');
  expect(screen.queryByTestId('link-x-selection-bar')).toBeNull();
  click('toast-undo');
  expect(screen.getByTestId('x-link-chip-pane-4').textContent).toBe('Hz');
});

it('can unlink the entire group from Edit group even if a member has lost its data', () => {
  let dispatch: ReturnType<typeof useAggregateWorkspace>['dispatch'] | undefined;
  render(<StoreRoot><Workspace expose={workspace => { dispatch = workspace.dispatch; }} /></StoreRoot>);
  click('link-x-mode-button');
  click('link-x-pane-pane-1');
  click('link-x-pane-pane-4');
  click('link-x-apply');
  click('link-x-mode-button');
  act(() => dispatch?.({ slice: 'panes', action: { type: 'REMOVE_MEMBERSHIP', payload: { paneId: 'pane-4', traceName: 'fourth' } } }));
  click('x-link-chip-pane-1');
  click('x-link-chip-edit');
  expect(screen.getByTestId('link-x-pane-pane-4').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('link-x-apply').textContent).toBe('Unlink group A');
  click('link-x-apply');
  expect(screen.getByTestId('x-link-chip-pane-1').textContent).toBe('Hz');
});

it('focus follows the target and Edit layout brings back the full grid', () => {
  let dispatch: ReturnType<typeof useAggregateWorkspace>['dispatch'] | undefined;
  render(<StoreRoot><Workspace expose={workspace => { dispatch = workspace.dispatch; }} /></StoreRoot>);
  const cell = (id: string) => screen.getByTestId(`chart-pane-${id}`).closest<HTMLDivElement>('.pane-layout-cell');
  const active = () => [1, 2, 3, 4].filter(id => !cell(String(id))?.hidden);
  click('pane-focus-button');
  expect(active()).toEqual([1]);
  act(() => dispatch?.({ slice: 'panes', action: { type: 'SET_ACTIVE_PANE', payload: 'pane-4' } }));
  expect(active()).toEqual([4]);
  expect(cell('4')?.style.gridColumn).toBe('1 / 2');
  click('layout-mode-button');
  expect(active()).toEqual([1, 2, 3, 4]);
  expect((screen.getByTestId('pane-focus-button') as HTMLButtonElement).disabled).toBe(true);
  click('layout-mode-button');
  expect(screen.getByTestId('pane-focus-button').getAttribute('aria-pressed')).toBe('false');
});
