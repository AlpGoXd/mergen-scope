// @vitest-environment jsdom
import { useEffect, useRef } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FooterBar } from '../../src/components/layout/FooterBar';
import { PaneLayoutGrid } from '../../src/components/chart/PaneLayoutGrid';
import { ToolGroups } from '../../src/components/layout/ToolGroups';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { makeTestTrace } from './helpers';

vi.mock('../../src/components/chart/ChartPane', () => ({
  ChartPane: ({ paneId }: { paneId: string }) => <div data-testid={`chart-${paneId}`} />,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const traces = [
  makeTestTrace({ name: 'first' }),
  makeTestTrace({ name: 'second' }),
];

function Harness({ expose }: { expose?: (workspace: ReturnType<typeof useAggregateWorkspace>) => void }) {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const workspace = useAggregateWorkspace();
  const { state, dispatch } = workspace;
  expose?.(workspace);
  useEffect(() => {
    dispatch({ slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } });
    dispatch({ slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
      id: 'data', fileName: 'f.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces },
    } } });
    traces.forEach((trace, index) => dispatch({ slice: 'panes', action: { type: 'ASSIGN_TRACE_TO_PANE', payload: {
      trace, targetPaneId: `pane-${index + 1}`, allTraces: traces,
    } } }));
    dispatch({ slice: 'ui', action: { type: 'SET', payload: { key: 'showPaneTools', value: true } } });
  }, [dispatch]);
  return <div ref={workspaceRef}>
    <ToolGroups />
    <PaneLayoutGrid paneIds={[...state.layout.paneOrder]} />
    <FooterBar workspaceRef={workspaceRef} />
  </div>;
}

const click = (id: string) => fireEvent.click(screen.getByTestId(id));

describe('FooterBar session Done and Cancel', () => {
  it('hides Cancel and Done when neither Edit layout nor Link X is armed', () => {
    render(<StoreRoot><Harness /></StoreRoot>);
    expect(screen.queryByTestId('footer-session-cancel')).toBeNull();
    expect(screen.queryByTestId('footer-session-done')).toBeNull();
  });

  it('commits layout changes with Done (with Undo toast) and reverts them with Cancel', () => {
    let latest: ReturnType<typeof useAggregateWorkspace> | undefined;
    render(<StoreRoot><Harness expose={ws => { latest = ws; }} /></StoreRoot>);

    click('layout-mode-button');
    const sentence = screen.getByTestId('footer-sentence');
    expect(sentence.getAttribute('data-tone')).toBe('pane');
    expect(sentence.textContent).toBe('Edit layout · tap panes to select · drag gaps to resize');
    const cancel = screen.getByTestId('footer-session-cancel');
    const done = screen.getByTestId('footer-session-done');
    expect(cancel.textContent).toBe('Cancel');
    expect(done.textContent).toBe('Done');
    expect(cancel.getAttribute('title')).toBe('Cancel (Esc)');
    expect(done.getAttribute('title')).toBe('Finish editing layout');
    expect(done.className).toContain('ui-btn--solid');
    expect(done.className).toContain('footer-btn');
    expect(cancel.className).toContain('footer-btn');

    // Pressing Done with no edits exits cleanly without an undo toast.
    click('footer-session-done');
    expect(screen.getByTestId('layout-mode-button').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText('Layout applied')).toBeNull();

    click('layout-mode-button');

    // Make a layout change and press Done: keeps change, exits mode, raises Undo toast.
    click('layout-add-column');
    expect(latest?.state.layout.grid.cols).toBe(3);
    click('footer-session-done');
    expect(screen.getByTestId('layout-mode-button').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('footer-session-done')).toBeNull();
    expect(latest?.state.layout.grid.cols).toBe(3);
    expect(screen.getByText('Layout applied')).toBeTruthy();
    click('toast-undo');
    expect(latest?.state.layout.grid.cols).toBe(2);

    // Re-enter Edit layout, make a change, and press Cancel: reverts change and exits mode.
    click('layout-mode-button');
    click('layout-pane-pane-1');
    expect(screen.getByTestId('footer-sentence').textContent).toBe('Edit layout · 1 pane selected · merge, split or swap on the selection');
    click('layout-add-row');
    expect(latest?.state.layout.grid.rows).toBe(2);
    click('footer-session-cancel');
    expect(screen.getByTestId('layout-mode-button').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('footer-session-cancel')).toBeNull();
    expect(latest?.state.layout.grid.rows).toBe(1);
    expect(screen.queryByText('Layout applied')).toBeNull();
  });

  it('commits Link X changes with Done (with Undo toast) and reverts them with Cancel', () => {
    let latest: ReturnType<typeof useAggregateWorkspace> | undefined;
    render(<StoreRoot><Harness expose={ws => { latest = ws; }} /></StoreRoot>);

    click('link-x-mode-button');
    expect(screen.getByTestId('footer-sentence').textContent).toBe('Link X · tap panes to link · nothing links until you apply');
    click('link-x-pane-pane-1');
    click('link-x-pane-pane-2');
    expect(screen.getByTestId('footer-sentence').textContent).toBe('Link X · 2 selected (Hz) · the bar on the panes says what Link does');
    click('link-x-apply');
    expect(latest?.state.panes.panes.every(pane => pane.xLinkGroup === 'x1')).toBe(true);

    click('footer-session-done');
    expect(screen.getByTestId('link-x-mode-button').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('footer-session-done')).toBeNull();
    expect(latest?.state.panes.panes.every(pane => pane.xLinkGroup === 'x1')).toBe(true);
    expect(screen.getByText('Link groups saved')).toBeTruthy();

    // Enter Link X again, unlink, and Cancel: group stays intact.
    click('link-x-mode-button');
    expect(screen.getByTestId('footer-session-done').getAttribute('title')).toBe('Finish linking X');
    click('link-x-pane-pane-1');
    click('link-x-apply');
    expect(latest?.state.panes.panes.every(pane => !pane.xLinkGroup)).toBe(true);
    click('footer-session-cancel');
    expect(screen.getByTestId('link-x-mode-button').getAttribute('aria-pressed')).toBe('false');
    expect(latest?.state.panes.panes.every(pane => pane.xLinkGroup === 'x1')).toBe(true);
  });

  it('drops hints and other droppable items before Cancel and Done and never hides them', () => {
    const rowWidths = new WeakMap<HTMLElement, number>();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('footer-row')) return rowWidths.get(this) ?? 1200;
      return 120;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('footer-row')) {
        const fit = Number(this.dataset['fit'] ?? '0');
        // Still wider than 400 px until fit level 4 drops hints, words, version, and trace.
        return 700 - fit * 80;
      }
      if (this.classList.contains('footer-sentence')) return 300;
      return 120;
    });

    const { rerender } = render(<StoreRoot><Harness /></StoreRoot>);
    const rowEl = document.querySelector<HTMLElement>('.footer-row');
    expect(rowEl).toBeTruthy();
    if (!rowEl) return;
    rowWidths.set(rowEl, 400);

    click('layout-mode-button');
    rerender(<StoreRoot><Harness /></StoreRoot>);

    expect(rowEl.dataset['fit']).toBe('4');
    expect(screen.getByTestId('footer-session-cancel')).toBeTruthy();
    expect(screen.getByTestId('footer-session-done')).toBeTruthy();
    expect(screen.getByTestId('footer-session-actions').closest('.footer-hints')).toBeNull();
  });

  it('keeps the TopBar Pane tool group buttons unchanged while Edit layout or Link X is armed', () => {
    render(<StoreRoot><Harness /></StoreRoot>);
    const paneGroup = screen.getByTestId('pane-tool-group');
    const buttonLabels = () => within(paneGroup).getAllByRole('button').slice(1).map(button => button.textContent);
    const baseline = buttonLabels();
    expect(baseline).toEqual(['Edit layout', 'Grid: 2 × 1', 'Focus', 'Fit all', 'Link X']);

    click('layout-mode-button');
    expect(buttonLabels()).toEqual(baseline);
    expect(within(paneGroup).queryByText('Done')).toBeNull();
    expect(within(paneGroup).queryByText('Cancel')).toBeNull();
    click('footer-session-cancel');

    click('link-x-mode-button');
    expect(buttonLabels()).toEqual(baseline);
    expect(within(paneGroup).queryByText('Done')).toBeNull();
    expect(within(paneGroup).queryByText('Cancel')).toBeNull();
    click('footer-session-done');
  });
});
