// @vitest-environment jsdom
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PaneLayoutGrid } from '../../src/components/chart/PaneLayoutGrid';
import { XLinkOverlay } from '../../src/components/chart/XLinkOverlay';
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

it('shows the merge outline, joining count, and Merge hover/focus preview only when untapped panes join', () => {
  render(<StoreRoot><Workspace /></StoreRoot>);
  click('layout-mode-button');
  const grid = screen.getByTestId('layout-pane-pane-1').closest<HTMLDivElement>('.pane-layout-grid');
  expect(grid).toBeTruthy();

  // Single pane selected: no outline, no "more join"
  click('layout-pane-pane-1');
  expect(within(screen.getByTestId('layout-selection-bar')).getByText('1 selected')).toBeTruthy();
  expect(screen.queryByTestId('layout-merge-outline')).toBeNull();

  // Adjacent panes selected (no untapped joining panes): none of the louder merge UI shows
  click('layout-pane-pane-2');
  expect(within(screen.getByTestId('layout-selection-bar')).getByText('2 selected')).toBeTruthy();
  expect(screen.getByTestId('layout-merge').textContent).toBe('Merge 2 panes');
  expect(screen.queryByTestId('layout-merge-outline')).toBeNull();
  fireEvent.mouseEnter(screen.getByTestId('layout-merge'));
  expect(grid?.classList.contains('is-merge-preview')).toBe(false);
  fireEvent.focus(screen.getByTestId('layout-merge'));
  expect(grid?.classList.contains('is-merge-preview')).toBe(false);
  fireEvent.blur(screen.getByTestId('layout-merge'));
  fireEvent.mouseLeave(screen.getByTestId('layout-merge'));

  // Switch to diagonal panes (pane-1 + pane-4) -> pane-2 and pane-3 join
  click('layout-pane-pane-2');
  click('layout-pane-pane-4');
  const outline = screen.getByTestId('layout-merge-outline');
  expect(outline.getAttribute('aria-hidden')).toBe('true');
  expect(outline.style.gridColumn).toBe('1 / 4');
  expect(outline.style.gridRow).toBe('1 / 4');
  expect(screen.getByTestId('layout-pane-pane-2').classList.contains('joins-merge')).toBe(true);
  expect(screen.getByTestId('layout-pane-pane-3').classList.contains('joins-merge')).toBe(true);
  expect(within(screen.getByTestId('layout-selection-bar')).getByText('2 selected · 2 more join')).toBeTruthy();
  expect(screen.getByTestId('layout-merge').textContent).toBe('Merge 4 panes');

  // Hovering or focusing Merge previews the result on joining panes
  const merge = screen.getByTestId('layout-merge');
  fireEvent.mouseEnter(merge);
  expect(grid?.classList.contains('is-merge-preview')).toBe(true);
  fireEvent.mouseLeave(merge);
  expect(grid?.classList.contains('is-merge-preview')).toBe(false);

  fireEvent.focus(merge);
  expect(grid?.classList.contains('is-merge-preview')).toBe(true);
  fireEvent.mouseEnter(merge);
  fireEvent.mouseLeave(merge);
  expect(grid?.classList.contains('is-merge-preview')).toBe(true);
  fireEvent.blur(merge);
  expect(grid?.classList.contains('is-merge-preview')).toBe(false);

  // Tapping the remaining joining panes removes the louder preview immediately
  fireEvent.focus(merge);
  expect(grid?.classList.contains('is-merge-preview')).toBe(true);
  click('layout-pane-pane-2');
  click('layout-pane-pane-3');
  expect(screen.queryByTestId('layout-merge-outline')).toBeNull();
  expect(screen.getByTestId('layout-pane-pane-2').classList.contains('joins-merge')).toBe(false);
  expect(screen.getByTestId('layout-pane-pane-3').classList.contains('joins-merge')).toBe(false);
  expect(within(screen.getByTestId('layout-selection-bar')).getByText('4 selected')).toBeTruthy();
  expect(grid?.classList.contains('is-merge-preview')).toBe(false);

  // Exiting layout mode while Merge preview is active cleans up the preview class
  click('layout-pane-pane-2');
  click('layout-pane-pane-3');
  fireEvent.mouseEnter(screen.getByTestId('layout-merge'));
  expect(grid?.classList.contains('is-merge-preview')).toBe(true);
  click('layout-mode-button');
  expect(grid?.classList.contains('is-merge-preview')).toBe(false);
});

it('hides the merge outline when grid-size preview is active', () => {
  render(<StoreRoot><Workspace /></StoreRoot>);
  click('layout-mode-button');
  click('layout-pane-pane-1');
  click('layout-pane-pane-4');
  expect(screen.getByTestId('layout-merge-outline')).toBeTruthy();

  click('grid-size-button');
  fireEvent.pointerEnter(screen.getByTestId('grid-size-cell-3-2'));
  expect(screen.queryByTestId('layout-merge-outline')).toBeNull();
  expect(screen.queryByTestId('layout-selection-bar')).toBeNull();
  fireEvent.pointerLeave(screen.getByRole('group', { name: 'Columns by rows' }));
  expect(screen.getByTestId('layout-merge-outline')).toBeTruthy();
});

function stubPaneWidths(initial: Record<string, number> = {}) {
  const widths = new Map<string, number>(Object.entries(initial));
  const observers = new Map<Element, (width: number) => void>();
  vi.stubGlobal('ResizeObserver', class {
    private callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element) {
      const id = target.getAttribute('data-testid');
      if (!id) return;
      const emit = (width: number) => this.callback(
        [{ target, contentRect: { width, height: 200 } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
      observers.set(target, emit);
      const initialWidth = widths.get(id);
      if (initialWidth !== undefined) emit(initialWidth);
    }
    disconnect() {
      for (const [target] of observers) {
        if (!target.isConnected) observers.delete(target);
      }
    }
  });
  return (testId: string, width: number) => {
    widths.set(testId, width);
    for (const [target, emit] of observers) {
      if (target.getAttribute('data-testid') === testId) emit(width);
    }
  };
}

function paneHintDescription(testId: string): string {
  const id = screen.getByTestId(testId).getAttribute('aria-describedby') ?? '';
  return document.getElementById(id)?.textContent ?? '';
}

it('uses short layout hints per pane width while keeping full title and accessible description', () => {
  const setWidth = stubPaneWidths({
    'layout-pane-pane-1': 220,
    'layout-pane-pane-2': 360,
    'layout-pane-pane-3': 220,
    'layout-pane-pane-4': 360,
  });
  try {
    render(<StoreRoot><Workspace /></StoreRoot>);
    click('layout-mode-button');

    // Narrow panes shorten while wide panes in the same 2x2 grid stay full.
    expect(screen.getByTestId('layout-pane-hint-pane-1').textContent).toBe('Tap');
    expect(screen.getByTestId('layout-pane-hint-pane-1').getAttribute('title')).toBe('Tap to select · merge');
    expect(paneHintDescription('layout-pane-pane-1')).toContain('Tap to select · merge');
    expect(screen.getByTestId('layout-pane-hint-pane-2').textContent).toBe('Tap to select · merge');

    // Select pane-1 (narrow) and pane-4 (wide) -> pane-3 becomes Add, pane-2 joins merge
    click('layout-pane-pane-1');
    expect(screen.getByTestId('layout-pane-hint-pane-1').textContent).toBe('✓');
    expect(screen.getByTestId('layout-pane-hint-pane-1').getAttribute('title')).toBe('✓ Selected · tap to drop');
    expect(paneHintDescription('layout-pane-pane-1')).toContain('Selected · tap to drop');
    expect(screen.getByTestId('layout-pane-hint-pane-3').textContent).toBe('Add');
    expect(screen.getByTestId('layout-pane-hint-pane-3').getAttribute('title')).toBe('Tap to add');
    expect(paneHintDescription('layout-pane-pane-3')).toContain('Tap to add');

    click('layout-pane-pane-4');
    expect(screen.getByTestId('layout-pane-hint-pane-2').textContent).toBe('Joins the merge');
    act(() => setWidth('layout-pane-pane-2', 220));
    expect(screen.getByTestId('layout-pane-hint-pane-2').textContent).toBe('Joins');
    expect(screen.getByTestId('layout-pane-hint-pane-2').getAttribute('title')).toBe('Joins the merge');
    expect(paneHintDescription('layout-pane-pane-2')).toContain('Joins the merge');

    act(() => setWidth('layout-pane-pane-1', 360));
    expect(screen.getByTestId('layout-pane-hint-pane-1').textContent).toBe('✓ Selected · tap to drop');

    // Merge pane-1 and pane-2, then make the merged pane narrow: full text mentions split or merge, short text is Tap.
    click('layout-pane-pane-4');
    click('layout-pane-pane-2');
    click('layout-merge');
    act(() => setWidth('layout-pane-pane-1', 220));
    expect(screen.getByTestId('layout-pane-hint-pane-1').textContent).toBe('Tap');
    expect(screen.getByTestId('layout-pane-hint-pane-1').getAttribute('title')).toBe('Tap to select · split or merge');
    expect(paneHintDescription('layout-pane-pane-1')).toContain('Tap to select · split or merge');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('uses short Link X hints per pane width while keeping full title and accessible description', () => {
  const setWidth = stubPaneWidths({
    'link-x-pane-pane-1': 220,
    'link-x-pane-pane-2': 220,
    'link-x-pane-pane-3': 220,
    'link-x-pane-pane-4': 360,
  });
  try {
    render(<StoreRoot><Workspace /></StoreRoot>);
    click('link-x-mode-button');

    expect(screen.getByTestId('link-x-pane-hint-pane-1').textContent).toBe('Tap');
    expect(screen.getByTestId('link-x-pane-hint-pane-1').getAttribute('title')).toBe('Tap to select');
    expect(screen.getByTestId('link-x-pane-pane-1').getAttribute('aria-label')).toContain('Tap to select');
    expect(screen.getByTestId('link-x-pane-hint-pane-4').textContent).toBe('Tap to select');
    expect(screen.getByTestId('link-x-pane-hint-pane-3').textContent).toBe('No data');

    click('link-x-pane-pane-1');
    expect(screen.getByTestId('link-x-pane-hint-pane-1').textContent).toBe('✓');
    expect(screen.getByTestId('link-x-pane-hint-pane-1').getAttribute('title')).toBe('✓ Selected · tap to drop');
    expect(screen.getByTestId('link-x-pane-pane-1').getAttribute('aria-label')).toContain('Selected · tap to drop');
    expect(screen.getByTestId('link-x-pane-hint-pane-2').textContent).toBe('s ≠ Hz');
    expect(screen.getByTestId('link-x-pane-hint-pane-2').getAttribute('title')).toBe('Shows time (s)');
    expect(screen.getByTestId('link-x-pane-pane-2').getAttribute('aria-label')).toContain('Shows time (s)');

    act(() => setWidth('link-x-pane-pane-2', 360));
    expect(screen.getByTestId('link-x-pane-hint-pane-2').textContent).toBe('Shows time (s)');
  } finally {
    vi.unstubAllGlobals();
  }
});

function mockSelectionBarGeometry(initialSelection: { left: number; top: number; width: number; height: number }) {
  let selection = initialSelection;
  const listeners = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    private callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe() {
      listeners.add(() => this.callback([], this as unknown as ResizeObserver));
    }
    disconnect() {}
  });
  const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('pane-layout-scroll')) return rect(0, 80, 1000, 600);
    if (this.classList.contains('pane-layout-grid')) return rect(2, 82, 996, 596);
    if (this.classList.contains('layout-selection-area')) return rect(selection.left, selection.top, selection.width, selection.height);
    if (this.classList.contains('layout-selection-header-offset')) return rect(0, 0, 100, 30);
    if (this.classList.contains('layout-selection-bar')) return rect(0, 0, 280, 32);
    if (this.getAttribute('data-testid') === 'layout-rows-columns') {
      const bar = this.closest('.layout-selection-bar');
      const top = bar?.getAttribute('data-docked') === 'true' ? 84 : selection.top + 30;
      return rect(selection.left, top, 140, 22);
    }
    if (this.classList.contains('ui-popover')) return rect(0, 0, 180, 160);
    return rect(0, 0, 0, 0);
  });
  return (next: { left: number; top: number; width: number; height: number }) => {
    selection = next;
    for (const emit of listeners) emit();
  };
}

it('docks both layout and Link X selection bars to the grid top edge for narrow or short selections', () => {
  const resizeSelection = mockSelectionBarGeometry({ left: 320, top: 384, width: 180, height: 294 });
  try {
    render(<StoreRoot><Workspace /></StoreRoot>);

    // Layout mode: narrow bottom-middle pane docks bar to top of grid and opens menu downward.
    click('layout-mode-button');
    click('layout-pane-pane-4');
    const layoutBar = screen.getByTestId('layout-selection-bar');
    expect(layoutBar.getAttribute('data-docked')).toBe('true');
    expect(layoutBar.style.left).toBe('-50px');
    expect(layoutBar.style.top).toBe('-300px');

    click('layout-rows-columns');
    const menuPopover = screen.getByTestId('layout-rows-columns-menu').closest<HTMLElement>('.ui-popover');
    expect(Number.parseFloat(menuPopover?.style.top ?? '0')).toBeGreaterThan(106);
    esc();

    // Resizing to wide & tall enough returns bar under the pane header and opens menu upward in lower half.
    act(() => resizeSelection({ left: 504, top: 384, width: 494, height: 294 }));
    expect(layoutBar.getAttribute('data-docked')).toBeNull();
    expect(layoutBar.style.top).toBe('30px');
    click('layout-rows-columns');
    const upPopover = screen.getByTestId('layout-rows-columns-menu').closest<HTMLElement>('.ui-popover');
    expect(Number.parseFloat(upPopover?.style.top ?? '999')).toBeLessThan(414);
    esc();

    // Wide selection that is too short under the header also docks to the top edge.
    act(() => resizeSelection({ left: 250, top: 280, width: 400, height: 60 }));
    expect(layoutBar.getAttribute('data-docked')).toBe('true');
    expect(layoutBar.style.top).toBe('-196px');
    click('layout-mode-button');

    // Link X mode: narrow rightmost pane docks and clamps horizontally inside the grid.
    act(() => resizeSelection({ left: 818, top: 384, width: 180, height: 294 }));
    click('link-x-mode-button');
    click('link-x-pane-pane-1');
    const linkBar = screen.getByTestId('link-x-selection-bar');
    expect(linkBar.getAttribute('data-docked')).toBe('true');
    expect(linkBar.style.left).toBe('-102px');
    expect(linkBar.style.top).toBe('-300px');

    // Resizing Link X selection wide enough restores placement under the pane header.
    act(() => resizeSelection({ left: 504, top: 384, width: 494, height: 294 }));
    expect(linkBar.getAttribute('data-docked')).toBeNull();
    expect(linkBar.style.top).toBe('30px');

    // Wide Link X selection that is too short under the header also docks to the top edge.
    act(() => resizeSelection({ left: 250, top: 280, width: 400, height: 60 }));
    expect(linkBar.getAttribute('data-docked')).toBe('true');
    expect(linkBar.style.top).toBe('-196px');
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('XLinkOverlay focuses the anchor overlay and dispatches link, unlink, and clear actions', () => {
  const onDispatch = vi.fn();
  const onClearSelection = vi.fn();
  const gridEl = document.createElement('div');
  const scrollEl = document.createElement('div');
  const p1 = document.createElement('button');
  p1.className = 'layout-pane-control link-pane-control';
  p1.dataset['testid'] = 'link-x-pane-pane-1';
  const p2 = document.createElement('button');
  p2.className = 'layout-pane-control link-pane-control';
  p2.dataset['testid'] = 'link-x-pane-pane-2';
  gridEl.append(p1, p2);
  document.body.append(gridEl, scrollEl);

  try {
    const gridRef = { current: gridEl };
    const scrollRef = { current: scrollEl };
    const units = { 'pane-1': 'Hz', 'pane-2': 'Hz' };
    const panes = [
      { id: 'pane-1', title: 'Pane 1', renderMode: 'cartesian', xLinkGroup: null },
      { id: 'pane-2', title: 'Pane 2', renderMode: 'cartesian', xLinkGroup: null },
    ];
    const baseSession = {
      kind: 'link-x' as const,
      snapshot: {
        grid: { cols: 2, rows: 1, merges: [], colWeights: [0.5, 0.5], rowWeights: [1] },
        panes: [],
        tracePaneMap: {},
        paneXZooms: {},
        paneYZooms: {},
        refLines: [],
      },
      before: {
        files: [],
        traces: [],
        panes: {
          panes: [],
          activePaneId: 'pane-1',
          tracePaneMap: {},
          paneActiveTraceMap: {},
          paneXZooms: {},
          paneYZooms: {},
        },
        layout: {
          grid: { cols: 2, rows: 1, merges: [], colWeights: [0.5, 0.5], rowWeights: [1] },
          paneOrder: ['pane-1', 'pane-2'],
        },
        markers: [],
        refLines: [],
        analyses: [],
      },
      selection: { ids: ['pane-1', 'pane-2'], anchor: 'pane-2' },
    };

    const { rerender } = render(
      <StoreRoot>
        <XLinkOverlay
          gridRef={gridRef}
          scrollRef={scrollRef}
          linkSession={baseSession}
          selectionStyle={undefined}
          panes={panes}
          linkIds={['pane-1', 'pane-2']}
          linkUnit="Hz"
          linkAnchor="pane-2"
          units={units}
          onDispatch={onDispatch}
          onClearSelection={onClearSelection}
        />
      </StoreRoot>,
    );
    expect(document.activeElement).toBe(p2);
    expect(screen.queryByTestId('link-x-selection-bar')).toBeNull();

    rerender(
      <StoreRoot>
        <XLinkOverlay
          gridRef={gridRef}
          scrollRef={scrollRef}
          linkSession={baseSession}
          selectionStyle={{ gridColumn: '1 / 2', gridRow: '1 / 2' }}
          panes={panes}
          linkIds={['pane-1', 'pane-2']}
          linkUnit="Hz"
          linkAnchor="pane-1"
          units={units}
          onDispatch={onDispatch}
          onClearSelection={onClearSelection}
        />
      </StoreRoot>,
    );
    expect(screen.getByTestId('link-x-apply').textContent).toBe('Link 2 panes as A · Hz');
    click('link-x-apply');
    expect(onDispatch).toHaveBeenCalledWith({
      slice: 'panes',
      action: { type: 'SET_X_LINK_GROUP', payload: { paneIds: ['pane-1', 'pane-2'], units, group: undefined } },
    });
    expect(onClearSelection).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(p1);

    const linkedPanes = panes.map(pane => ({ ...pane, xLinkGroup: 'x1' }));
    rerender(
      <StoreRoot>
        <XLinkOverlay
          gridRef={gridRef}
          scrollRef={scrollRef}
          linkSession={baseSession}
          selectionStyle={{ gridColumn: '1 / 2', gridRow: '1 / 2' }}
          panes={linkedPanes}
          linkIds={['pane-1', 'pane-2']}
          linkUnit="Hz"
          linkAnchor="pane-2"
          units={units}
          onDispatch={onDispatch}
          onClearSelection={onClearSelection}
        />
      </StoreRoot>,
    );
    expect(screen.getByTestId('link-x-apply').textContent).toBe('Unlink group A');
    click('link-x-apply');
    expect(onDispatch).toHaveBeenCalledWith({
      slice: 'panes',
      action: { type: 'UNLINK_X_PANES', payload: { paneIds: ['pane-1', 'pane-2'] } },
    });
    expect(onClearSelection).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(p2);

    click('link-x-clear');
    expect(onClearSelection).toHaveBeenCalledTimes(3);
    expect(onDispatch).toHaveBeenCalledTimes(2);
  } finally {
    gridEl.remove();
    scrollEl.remove();
  }
});
