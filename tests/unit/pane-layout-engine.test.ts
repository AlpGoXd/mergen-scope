import { describe, expect, it } from 'vitest';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/aggregate-workspace-store';
import { DEFAULT_TRANSACTION_HISTORY_LIMITS } from '../../src/domain/transaction-history';
import { captureLayoutSession } from '../../src/stores/workspace/workspace-state';
import { makeTestTrace } from './helpers';
import { lineView } from '../../src/domain/line-view';

it('swaps pane identities in one silent undo step without moving slot sizes or memberships', () => {
  let engine = initialWorkspaceEngine();
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 3, maxGrid: 4 } } });
  engine = workspaceEngineReducer(engine, {
    type: 'change',
    command: {
      slice: 'restore',
      state: {
        ...engine.present,
        panes: {
          ...engine.present.panes,
          panes: engine.present.panes.panes.map(pane => pane.id === 'pane-3' ? { ...pane, title: 'Custom', customTitle: true } : pane),
        },
      },
    },
  });
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: { type: 'SET_GRID_WEIGHTS', colWeights: [1], rowWeights: [0.4, 0.4, 0.2] } } });
  const traces = ['a', 'b', 'c'].map(name => makeTestTrace({ name, id: name }));
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: { id: 'f', fileName: 'f.dat', text: 'source', parsed: { format: 'rs-dat', meta: {}, traces } } } } });
  traces.forEach((trace, index) => { engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'panes', action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: `pane-${index + 1}`, allTraces: traces } } } }); });
  const trace = traces[0]; if (!trace) throw new Error('missing trace');
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace, targetFreq: 0 } } } });
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'lines', action: { type: 'ADD_LINE', payload: { id: 1, type: 'v', paneIds: ['pane-1'], value: 0, label: 'V1' } } } });
  const before = engine.present;
  const first = before.panes.panes[0]; const last = before.panes.panes[2];
  const historyLength = engine.history.past.length;
  if (!first || !last) throw new Error('missing panes');
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: { type: 'SWAP_PANES', sourcePaneId: first.id, targetPaneId: last.id } } });
  expect(engine.present.panes.panes.map(p => p.id)).toEqual([last.id, before.panes.panes[1]?.id, first.id]);
  expect(engine.present.panes.panes.map(p => p.title)).toEqual(['Custom', 'Pane 2', 'Pane 3']);
  expect(engine.present.layout.paneOrder).toEqual(engine.present.panes.panes.map(p => p.id));
  expect(engine.present.layout.grid).toEqual(before.layout.grid);
  expect(engine.present.panes.tracePaneMap).toEqual(before.panes.tracePaneMap);
  expect(engine.present.lines).toEqual(before.lines);
  expect(engine.present.markers.markers).toEqual(before.markers.markers);
  expect(engine.present.panes.tracePaneMap.a).toEqual(['pane-1']);
  const marker = engine.present.markers.markers[0]; if (!marker) throw new Error('missing marker');
  const markerPane = engine.present.panes.tracePaneMap[marker.trace]?.[0];
  expect(engine.present.panes.panes.findIndex(pane => pane.id === markerPane) + 1).toBe(3);
  const line = engine.present.lines.refLines[0]; if (!line) throw new Error('missing line');
  expect(lineView(line, engine.present.panes.panes, {}, [], '').panes).toEqual(['P3']);
  expect(engine.history.past).toHaveLength(historyLength + 1);
  expect(engine.toastMessage).toBeUndefined();
  engine = workspaceEngineReducer(engine, { type: 'undo' });
  expect(engine.present.panes).toEqual(before.panes);
  expect(engine.present.layout).toEqual(before.layout);
  expect(engine.present.markers.markers).toEqual(before.markers.markers);
  expect(engine.present.lines.refLines).toEqual(before.lines.refLines);
});


it('groups a layout session into one step, or restores its start without adding to history', () => {
  const start = initialWorkspaceEngine();
  const snapshot = captureLayoutSession(start.present);
  const begin = () => workspaceEngineReducer(start, { type: 'begin-layout' });
  const edits = () => {
    let engine = begin();
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 2, maxGrid: 4 } } });
    return workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: { type: 'MERGE_RECT', rect: { c0: 0, c1: 1, r0: 0, r1: 0 } } } });
  };

  const during = edits();
  expect(during.history).toBe(start.history);
  const saved = workspaceEngineReducer(during, { type: 'finish-layout' });
  expect(saved.history.past).toHaveLength(1);
  expect(saved.toastMessage).toBe('Layout applied');
  if (!saved.paneSessionUndo) throw new Error('missing layout Undo');
  const undone = workspaceEngineReducer(saved, { type: 'undo-pane-session-toast', session: saved.paneSessionUndo });
  expect(undone.present.layout).toEqual(start.present.layout);
  expect(undone.present.panes.panes).toEqual(start.present.panes.panes);
  expect(workspaceEngineReducer(undone, { type: 'redo' }).present.layout).toEqual(saved.present.layout);

  const reverted = workspaceEngineReducer(during, { type: 'cancel-layout' });
  expect(reverted.history).toBe(start.history);
  expect(reverted.present.layout).toEqual(snapshot.layout);
  expect(reverted.present.panes.panes).toEqual(snapshot.panes.panes);
  const restored = workspaceEngineReducer(saved, { type: 'change', command: { slice: 'layout', action: { type: 'RESTORE_LAYOUT_SESSION', snapshot } } });
  expect(restored.history.past).toHaveLength(saved.history.past.length + 1);
  expect(restored.present.layout).toEqual(snapshot.layout);
});

it('disarms placement when starting Edit layout and keeps the next armed tool through layout Undo', () => {
  const initial = initialWorkspaceEngine();
  const marker = workspaceEngineReducer(initial, { type: 'change', command: { slice: 'markers', action: { type: 'ARM', payload: { kind: 'normal' } } } });
  const started = workspaceEngineReducer(marker, { type: 'begin-layout' });
  expect(started.present.markers.armed).toBeNull();
  const edited = workspaceEngineReducer(started, { type: 'change', command: { slice: 'layout', action: { type: 'INSERT_TRACK', axis: 'row', after: 0, maxGrid: 4 } } });
  const line = workspaceEngineReducer(edited, { type: 'change', command: { slice: 'lines', action: { type: 'SET_MODE', payload: 'v' } } });
  expect(line.paneSession).toBeNull();
  expect(line.present.lines.refMode).toBe('v');
  expect(line.present.layout.grid.rows).toBe(2);
  expect(line.toastMessage).toBe('Layout applied');
  if (!line.paneSessionUndo) throw new Error('missing layout Undo');
  const undone = workspaceEngineReducer(line, { type: 'undo-pane-session-toast', session: line.paneSessionUndo });
  expect(undone.present.layout).toEqual(initial.present.layout);
  expect(undone.present.lines.refMode).toBe('v');
});

it('restores only the layout when a Search marker edit follows the session', () => {
  const initial = initialWorkspaceEngine();
  const trace = makeTestTrace({ id: 'source', name: 'source' });
  const start = workspaceEngineReducer(initial, { type: 'change', command: { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
    id: 'f', fileName: 'f.dat', text: 'source', parsed: { format: 'rs-dat', meta: {}, traces: [trace] },
  } } } });
  const started = workspaceEngineReducer(start, { type: 'begin-layout' });
  const edited = workspaceEngineReducer(started, { type: 'change', command: { slice: 'layout', action: { type: 'INSERT_TRACK', axis: 'row', after: 0, maxGrid: 4 } } });
  const finished = workspaceEngineReducer(edited, { type: 'finish-layout' });
  const searched = workspaceEngineReducer(finished, { type: 'change', command: { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace, targetFreq: 0 } } } });
  expect(searched.present.markers.markers).toHaveLength(1);
  expect(searched.toastMessage).toBe('Layout applied');
  if (!searched.paneSessionUndo) throw new Error('missing layout Undo');
  const undone = workspaceEngineReducer(searched, { type: 'undo-pane-session-toast', session: searched.paneSessionUndo });
  expect(undone.present.layout).toEqual(start.present.layout);
  expect(undone.present.markers.markers).toEqual(searched.present.markers.markers);
  expect(undone.history.past).toHaveLength(searched.history.past.length + 1);
});

it.each([false, true])('preserves newer line selection and surviving views on session Undo (fallback: %s)', fallback => {
  let engine = initialWorkspaceEngine();
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'lines', action: {
    type: 'ADD_LINE', payload: { id: 1, type: 'v', paneIds: ['pane-1'], value: 0, label: 'V1' },
  } } });
  const startLayout = engine.present.layout;
  engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: {
    type: 'INSERT_TRACK', axis: 'row', after: 0, maxGrid: 4,
  } } });
  engine = workspaceEngineReducer(engine, { type: 'finish-layout' });
  const session = engine.paneSessionUndo;
  if (!session) throw new Error('missing layout Undo');
  if (fallback) {
    const trace = makeTestTrace({ id: 'source', name: 'source' });
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'markers', action: {
      type: 'PLACE_MARKER', payload: { trace, targetFreq: 0 },
    } } });
    expect(engine.history.past.at(-1)).not.toBe(session.entry);
  }
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'lines', action: { type: 'SET_SELECTED', payload: 1 } } });
  const view = { x: [2, 4] as [number, number], y: [3, 5] as [number, number] };
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view } } } });
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-2', view } } } });
  const undone = workspaceEngineReducer(engine, { type: 'undo-pane-session-toast', session });
  expect(undone.present.layout).toEqual(startLayout);
  expect(undone.present.lines.selectedRefLineId).toBe(1);
  expect(undone.present.lines.paneViews).toEqual({ 'pane-1': view });
  if (fallback) expect(undone.present.markers.markers).toEqual(engine.present.markers.markers);
});

function linkWorkspace() {
  const start = initialWorkspaceEngine();
  const grid = workspaceEngineReducer(start, { type: 'change', command: {
    slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 2, maxGrid: 4 },
  } });
  const traces = ['a', 'b', 'c', 'd'].map(name => makeTestTrace({ id: name, name, units: { x: 'Hz', y: 'dBm' } }));
  const loaded = workspaceEngineReducer(grid, { type: 'change', command: { slice: 'files', action: {
    type: 'ADD_PARSED_FILE', payload: { id: 'f', fileName: 'f.dat', text: 'source', parsed: { format: 'rs-dat', meta: {}, traces } },
  } } });
  const filled = traces.reduce((engine, trace, index) => workspaceEngineReducer(engine, { type: 'change', command: {
    slice: 'panes', action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: `pane-${index + 1}`, allTraces: traces } },
  } }), loaded);
  return workspaceEngineReducer(filled, { type: 'change', command: { slice: 'panes', action: {
    type: 'SET_PANE_ZOOM', payload: { paneId: 'pane-1', zoom: { left: 2, right: 4 } },
  } } });
}

function linkTwo(engine: ReturnType<typeof linkWorkspace>, paneIds: string[]) {
  return workspaceEngineReducer(engine, { type: 'change', command: { slice: 'panes', action: {
    type: 'SET_X_LINK_GROUP', payload: { paneIds, units: {} },
  } } });
}

it('groups Link X edits into one step and Esc restores membership and X windows without history', () => {
  const start = linkWorkspace();
  const armed = workspaceEngineReducer(start, { type: 'begin-link-x' });
  const first = linkTwo(armed, ['pane-1', 'pane-4']);
  const second = linkTwo(first, ['pane-2', 'pane-3']);
  expect(second.present.panes.panes.map(pane => pane.xLinkGroup)).toEqual(['x1', 'x2', 'x2', 'x1']);
  expect(second.present.panes.paneXZooms['pane-4']).toEqual({ left: 2, right: 4 });
  expect(second.present.layout).toBe(start.present.layout);
  expect(second.history).toBe(start.history);

  const cancelled = workspaceEngineReducer(second, { type: 'cancel-link-x' });
  expect(cancelled.present.panes).toEqual(start.present.panes);
  expect(cancelled.history).toBe(start.history);
  const finished = workspaceEngineReducer(second, { type: 'finish-link-x' });
  expect(finished.paneSession).toBeNull();
  expect(finished.toastMessage).toBe('Link groups saved');
  expect(finished.history.past).toHaveLength(start.history.past.length + 1);
  if (!finished.paneSessionUndo) throw new Error('missing Link X Undo');
  const undone = workspaceEngineReducer(finished, { type: 'undo-pane-session-toast', session: finished.paneSessionUndo });
  expect(undone.present.panes).toEqual(start.present.panes);
  expect(workspaceEngineReducer(undone, { type: 'redo' }).present.panes).toEqual(second.present.panes);
});

it('switches between Edit layout and Link X and lets the previous session Undo while the new one is clean', () => {
  const start = linkWorkspace();
  const linked = linkTwo(workspaceEngineReducer(start, { type: 'begin-link-x' }), ['pane-1', 'pane-4']);
  const layout = workspaceEngineReducer(linked, { type: 'begin-layout' });
  expect(layout.paneSession?.kind).toBe('layout');
  expect(layout.toastMessage).toBe('Link groups saved');
  if (!layout.paneSessionUndo) throw new Error('missing Link X Undo');
  const undone = workspaceEngineReducer(layout, { type: 'undo-pane-session-toast', session: layout.paneSessionUndo });
  expect(undone.paneSession?.kind).toBe('layout');
  expect(undone.present.panes).toEqual(start.present.panes);
  const resized = workspaceEngineReducer(undone, { type: 'change', command: {
    slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 3, rows: 2, maxGrid: 4 },
  } });
  const next = workspaceEngineReducer(resized, { type: 'begin-link-x', selection: { ids: ['pane-2'], anchor: 'pane-2' } });
  expect(next.paneSession).toMatchObject({ kind: 'link-x', selection: { ids: ['pane-2'], anchor: 'pane-2' } });
  expect(next.toastMessage).toBe('Layout applied');
  expect(next.present.layout.grid.cols).toBe(3);
});

it('finishes Link X when another placement tool is armed', () => {
  const start = linkWorkspace();
  const marker = workspaceEngineReducer(start, { type: 'change', command: { slice: 'markers', action: { type: 'ARM', payload: { kind: 'normal' } } } });
  const linked = linkTwo(workspaceEngineReducer(marker, { type: 'begin-link-x' }), ['pane-1', 'pane-4']);
  expect(linked.present.markers.armed).toBeNull();
  const line = workspaceEngineReducer(linked, { type: 'change', command: { slice: 'lines', action: { type: 'SET_MODE', payload: 'v' } } });
  expect(line.present.lines.refMode).toBe('v');
  expect(line.paneSession).toBeNull();
  expect(line.toastMessage).toBe('Link groups saved');
  if (!line.paneSessionUndo) throw new Error('missing Link X Undo');
  const undone = workspaceEngineReducer(line, { type: 'undo-pane-session-toast', session: line.paneSessionUndo });
  expect(undone.present.lines.refMode).toBe('v');
  expect(undone.present.panes).toEqual(start.present.panes);
});

describe('pane session undo paths', () => {
  const sampleView = { x: [2, 4] as [number, number], y: [3, 5] as [number, number] };

  function placeFirstMarker(engine: ReturnType<typeof linkWorkspace>, freq = 0) {
    const trace = engine.present.files.files[0]?.traces[0];
    if (!trace) throw new Error('missing trace');
    return workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace, targetFreq: freq } } },
    });
  }

  describe('1. fast path', () => {
    it('preserves armed marker, refMode, selectedRefLineId, and surviving paneViews on layout fast path + redo', () => {
      let engine = linkWorkspace();
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'ADD_LINE', payload: { id: 1, type: 'v', paneIds: ['pane-1'], value: 0, label: 'V1' } } },
      });
      const beforeLayout = engine.present.layout;

      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'INSERT_TRACK', axis: 'row', after: 0, maxGrid: 4 } },
      });
      engine = workspaceEngineReducer(engine, { type: 'finish-layout' });
      const session = engine.paneSessionUndo;
      if (!session) throw new Error('missing layout Undo');

      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'markers', action: { type: 'ARM', payload: { kind: 'normal' } } },
      });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_MODE', payload: 'h' } },
      });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_SELECTED', payload: 1 } },
      });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: sampleView } } },
      });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-5', view: sampleView } } },
      });
      expect(engine.history.past.at(-1)).toBe(session.entry);

      const undone = workspaceEngineReducer(engine, { type: 'undo-pane-session-toast', session });
      expect(undone.present.layout).toEqual(beforeLayout);
      expect(undone.present.markers.armed).toEqual({ kind: 'normal' });
      expect(undone.present.lines.refMode).toBe('h');
      expect(undone.present.lines.selectedRefLineId).toBe(1);
      expect(undone.present.lines.paneViews).toEqual({ 'pane-1': sampleView });

      const redone = workspaceEngineReducer(undone, { type: 'redo' });
      expect(redone.present.layout.grid.rows).toBe(3);
    });

    it('preserves armed marker, refMode, selectedRefLineId, and paneViews on Link X fast path + redo', () => {
      let engine = linkWorkspace();
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'ADD_LINE', payload: { id: 1, type: 'v', paneIds: ['pane-1'], value: 0, label: 'V1' } } },
      });
      const beforePanes = engine.present.panes;

      engine = workspaceEngineReducer(engine, { type: 'begin-link-x' });
      engine = linkTwo(engine, ['pane-1', 'pane-4']);
      engine = workspaceEngineReducer(engine, { type: 'finish-link-x' });
      const session = engine.paneSessionUndo;
      if (!session) throw new Error('missing Link X Undo');
      const afterPanes = engine.present.panes;

      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'markers', action: { type: 'ARM', payload: { kind: 'normal' } } },
      });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_MODE', payload: 'v' } },
      });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_SELECTED', payload: 1 } },
      });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-2', view: sampleView } } },
      });
      expect(engine.history.past.at(-1)).toBe(session.entry);

      const undone = workspaceEngineReducer(engine, { type: 'undo-pane-session-toast', session });
      expect(undone.present.panes).toEqual(beforePanes);
      expect(undone.present.markers.armed).toEqual({ kind: 'normal' });
      expect(undone.present.lines.refMode).toBe('v');
      expect(undone.present.lines.selectedRefLineId).toBe(1);
      expect(undone.present.lines.paneViews).toEqual({ 'pane-2': sampleView });

      const redone = workspaceEngineReducer(undone, { type: 'redo' });
      expect(redone.present.panes).toEqual(afterPanes);
    });
  });

  describe('2. fallback path', () => {
    it('restores Link X via RESTORE_LAYOUT_SESSION when newer edits leave layout, panes, and refLines untouched', () => {
      let engine = linkWorkspace();
      const beforePanes = engine.present.panes;
      engine = workspaceEngineReducer(engine, { type: 'begin-link-x' });
      engine = linkTwo(engine, ['pane-1', 'pane-4']);
      engine = workspaceEngineReducer(engine, { type: 'finish-link-x' });
      const session = engine.paneSessionUndo;
      if (!session) throw new Error('missing Link X Undo');

      engine = placeFirstMarker(engine);
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: sampleView } } },
      });
      expect(engine.history.past.at(-1)).not.toBe(session.entry);
      const historyBeforeUndo = engine.history.past.length;

      const undone = workspaceEngineReducer(engine, { type: 'undo-pane-session-toast', session });
      expect(undone.present.panes).toEqual(beforePanes);
      expect(undone.present.markers.markers).toHaveLength(1);
      expect(undone.present.lines.paneViews).toEqual({ 'pane-1': sampleView });
      expect(undone.history.past).toHaveLength(historyBeforeUndo + 1);
    });

    it('refuses fallback undo when a newer edit modified layout, panes, or refLines', () => {
      // Newer layout edit after layout session
      let layoutAfterLayout = linkWorkspace();
      layoutAfterLayout = workspaceEngineReducer(layoutAfterLayout, { type: 'begin-layout' });
      layoutAfterLayout = workspaceEngineReducer(layoutAfterLayout, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      layoutAfterLayout = workspaceEngineReducer(layoutAfterLayout, { type: 'finish-layout' });
      const layoutSession = layoutAfterLayout.paneSessionUndo;
      if (!layoutSession) throw new Error('missing layout Undo');
      layoutAfterLayout = workspaceEngineReducer(layoutAfterLayout, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_WEIGHTS', colWeights: [0.3, 0.7], rowWeights: [1] } },
      });
      expect(workspaceEngineReducer(layoutAfterLayout, { type: 'undo-pane-session-toast', session: layoutSession })).toBe(layoutAfterLayout);

      // Newer panes edit after layout session
      let panesAfterLayout = linkWorkspace();
      panesAfterLayout = workspaceEngineReducer(panesAfterLayout, { type: 'begin-layout' });
      panesAfterLayout = workspaceEngineReducer(panesAfterLayout, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      panesAfterLayout = workspaceEngineReducer(panesAfterLayout, { type: 'finish-layout' });
      const layoutSession2 = panesAfterLayout.paneSessionUndo;
      if (!layoutSession2) throw new Error('missing layout Undo');
      panesAfterLayout = workspaceEngineReducer(panesAfterLayout, {
        type: 'change',
        command: { slice: 'panes', action: { type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-1', patch: { showSampleDots: true } } } },
      });
      expect(workspaceEngineReducer(panesAfterLayout, { type: 'undo-pane-session-toast', session: layoutSession2 })).toBe(panesAfterLayout);

      // Newer refLines edit after layout session
      let linesAfterLayout = linkWorkspace();
      linesAfterLayout = workspaceEngineReducer(linesAfterLayout, { type: 'begin-layout' });
      linesAfterLayout = workspaceEngineReducer(linesAfterLayout, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      linesAfterLayout = workspaceEngineReducer(linesAfterLayout, { type: 'finish-layout' });
      const layoutSession3 = linesAfterLayout.paneSessionUndo;
      if (!layoutSession3) throw new Error('missing layout Undo');
      linesAfterLayout = workspaceEngineReducer(linesAfterLayout, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'ADD_LINE', payload: { id: 1, type: 'v', paneIds: ['pane-1'], value: 0, label: 'V1' } } },
      });
      expect(workspaceEngineReducer(linesAfterLayout, { type: 'undo-pane-session-toast', session: layoutSession3 })).toBe(linesAfterLayout);

      // Newer panes, layout, or refLines edit after Link X session
      let panesAfterLink = linkWorkspace();
      panesAfterLink = workspaceEngineReducer(panesAfterLink, { type: 'begin-link-x' });
      panesAfterLink = linkTwo(panesAfterLink, ['pane-1', 'pane-4']);
      panesAfterLink = workspaceEngineReducer(panesAfterLink, { type: 'finish-link-x' });
      const linkSession = panesAfterLink.paneSessionUndo;
      if (!linkSession) throw new Error('missing Link X Undo');
      const linkTitleEdited = workspaceEngineReducer(panesAfterLink, {
        type: 'change',
        command: { slice: 'panes', action: { type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-2', patch: { showSampleDots: true } } } },
      });
      expect(workspaceEngineReducer(linkTitleEdited, { type: 'undo-pane-session-toast', session: linkSession })).toBe(linkTitleEdited);

      const linkLayoutEdited = workspaceEngineReducer(panesAfterLink, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_WEIGHTS', colWeights: [0.3, 0.7], rowWeights: [0.5, 0.5] } },
      });
      expect(workspaceEngineReducer(linkLayoutEdited, { type: 'undo-pane-session-toast', session: linkSession })).toBe(linkLayoutEdited);

      const linkLinesEdited = workspaceEngineReducer(panesAfterLink, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'ADD_LINE', payload: { id: 1, type: 'v', paneIds: ['pane-1'], value: 0, label: 'V1' } } },
      });
      expect(workspaceEngineReducer(linkLinesEdited, { type: 'undo-pane-session-toast', session: linkSession })).toBe(linkLinesEdited);
    });

    it('refuses when the session entry has been evicted from past or already undone', () => {
      let engine = linkWorkspace();
      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      engine = workspaceEngineReducer(engine, { type: 'finish-layout' });
      const session = engine.paneSessionUndo;
      if (!session) throw new Error('missing layout Undo');

      // Already undone via regular undo -> entry is in future, not past
      const regularUndone = workspaceEngineReducer(engine, { type: 'undo' });
      expect(workspaceEngineReducer(regularUndone, { type: 'undo-pane-session-toast', session })).toBe(regularUndone);

      // Evict entry past maxEntries
      for (let i = 0; i <= DEFAULT_TRANSACTION_HISTORY_LIMITS.maxEntries; i++) {
        engine = placeFirstMarker(engine, i);
      }
      expect(engine.history.past.includes(session.entry)).toBe(false);
      expect(workspaceEngineReducer(engine, { type: 'undo-pane-session-toast', session })).toBe(engine);
    });

    it('refuses while a gesture is active (fast path and fallback path)', () => {
      let engine = linkWorkspace();
      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      engine = workspaceEngineReducer(engine, { type: 'finish-layout' });
      const session = engine.paneSessionUndo;
      if (!session) throw new Error('missing layout Undo');

      const gesturingFast = workspaceEngineReducer(engine, { type: 'begin-gesture' });
      expect(workspaceEngineReducer(gesturingFast, { type: 'undo-pane-session-toast', session })).toBe(gesturingFast);

      const withMarker = placeFirstMarker(engine);
      const gesturingFallback = workspaceEngineReducer(withMarker, { type: 'begin-gesture' });
      expect(workspaceEngineReducer(gesturingFallback, { type: 'undo-pane-session-toast', session })).toBe(gesturingFallback);
    });
  });

  describe('3. active session', () => {
    it('succeeds while a clean paneSession is active and re-arms it with refreshed snapshot and before', () => {
      const start = linkWorkspace();
      let engine = workspaceEngineReducer(start, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      engine = workspaceEngineReducer(engine, { type: 'begin-link-x' });
      const layoutSession = engine.paneSessionUndo;
      if (!layoutSession) throw new Error('missing layout Undo');
      expect(engine.paneSession?.kind).toBe('link-x');

      // Toast undo while Link X session is clean
      const undone = workspaceEngineReducer(engine, { type: 'undo-pane-session-toast', session: layoutSession });
      expect(undone.paneSession?.kind).toBe('link-x');
      expect(undone.present.layout).toEqual(start.present.layout);
      expect(undone.paneSession?.snapshot.layout).toEqual(start.present.layout);

      // Edit Link X then cancel: must keep the undone layout (refreshed snapshot), not revert to pre-undo 2x1 layout
      const linked = linkTwo(undone, ['pane-1', 'pane-4']);
      const cancelled = workspaceEngineReducer(linked, { type: 'cancel-link-x' });
      expect(cancelled.paneSession).toBeNull();
      expect(cancelled.present.layout).toEqual(start.present.layout);
      expect(cancelled.present.panes).toEqual(start.present.panes);

      // Edit Link X then finish + undo: refreshed `before` means undo reverts only Link X while keeping undone layout
      const finished = workspaceEngineReducer(linked, { type: 'finish-link-x' });
      expect(finished.present.layout).toEqual(start.present.layout);
      expect(finished.present.panes.panes[0]?.xLinkGroup).toBe('x1');
      const undoneLink = workspaceEngineReducer(finished, { type: 'undo' });
      expect(undoneLink.present.layout).toEqual(start.present.layout);
      expect(undoneLink.present.panes).toEqual(start.present.panes);
    });

    it('supports fallback toast undo while a clean layout paneSession is active and refreshes snapshot/before', () => {
      const start = linkWorkspace();
      let engine = workspaceEngineReducer(start, { type: 'begin-link-x' });
      engine = linkTwo(engine, ['pane-1', 'pane-4']);
      engine = workspaceEngineReducer(engine, { type: 'finish-link-x' });
      const linkSession = engine.paneSessionUndo;
      if (!linkSession) throw new Error('missing Link X Undo');

      engine = placeFirstMarker(engine);
      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      expect(engine.paneSession?.kind).toBe('layout');

      const undone = workspaceEngineReducer(engine, { type: 'undo-pane-session-toast', session: linkSession });
      expect(undone.paneSession?.kind).toBe('layout');
      expect(undone.present.panes).toEqual(start.present.panes);
      expect(undone.present.markers.markers).toHaveLength(1);

      // Edit layout then cancel -> keeps restored panes & marker
      const resized = workspaceEngineReducer(undone, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      const cancelled = workspaceEngineReducer(resized, { type: 'cancel-layout' });
      expect(cancelled.present.layout).toEqual(start.present.layout);
      expect(cancelled.present.panes).toEqual(start.present.panes);
      expect(cancelled.present.markers.markers).toHaveLength(1);
    });

    it('refuses undo-pane-session-toast while the active paneSession is dirty', () => {
      let engine = linkWorkspace();
      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      engine = workspaceEngineReducer(engine, { type: 'begin-link-x' });
      const layoutSession = engine.paneSessionUndo;
      if (!layoutSession) throw new Error('missing layout Undo');

      const dirtyLink = linkTwo(engine, ['pane-1', 'pane-2']);
      expect(dirtyLink.present.panes.panes.map(p => p.xLinkGroup)).toEqual(['x1', 'x1']);
      expect(workspaceEngineReducer(dirtyLink, { type: 'undo-pane-session-toast', session: layoutSession })).toBe(dirtyLink);

      // And dirty layout blocking Link X toast undo
      let engine2 = linkWorkspace();
      engine2 = workspaceEngineReducer(engine2, { type: 'begin-link-x' });
      engine2 = linkTwo(engine2, ['pane-1', 'pane-4']);
      engine2 = workspaceEngineReducer(engine2, { type: 'begin-layout' });
      const linkSession = engine2.paneSessionUndo;
      if (!linkSession) throw new Error('missing Link X Undo');
      const dirtyLayout = workspaceEngineReducer(engine2, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      expect(workspaceEngineReducer(dirtyLayout, { type: 'undo-pane-session-toast', session: linkSession })).toBe(dirtyLayout);
    });

    it('keeps the clean active session intact when fallback toast undo itself refuses', () => {
      let engine = linkWorkspace();
      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      engine = workspaceEngineReducer(engine, { type: 'finish-layout' });
      const session = engine.paneSessionUndo;
      if (!session) throw new Error('missing layout Undo');

      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_WEIGHTS', colWeights: [0.25, 0.75], rowWeights: [1] } },
      });
      engine = workspaceEngineReducer(engine, { type: 'begin-link-x' });
      expect(workspaceEngineReducer(engine, { type: 'undo-pane-session-toast', session })).toBe(engine);
    });
  });

  describe('4. newer edits that must survive and auto-finishing', () => {
    it('preserves newer marker, view, and analysis edits across fallback toast undo', () => {
      let engine = linkWorkspace();
      const beforeLayout = engine.present.layout;
      const trace = engine.present.files.files[0]?.traces[0];
      if (!trace) throw new Error('missing trace');

      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'INSERT_TRACK', axis: 'row', after: 0, maxGrid: 4 } },
      });
      engine = workspaceEngineReducer(engine, { type: 'finish-layout' });
      const session = engine.paneSessionUndo;
      if (!session) throw new Error('missing layout Undo');

      engine = placeFirstMarker(engine, 1);
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'peak-table', source: { traceId: trace.id } } } },
      });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: sampleView } } },
      });
      const expectedMarkers = engine.present.markers.markers;
      const expectedAnalyses = engine.present.analysis.analyses;

      const undone = workspaceEngineReducer(engine, { type: 'undo-pane-session-toast', session });
      expect(undone.present.layout).toEqual(beforeLayout);
      expect(undone.present.markers.markers).toEqual(expectedMarkers);
      expect(undone.present.analysis.analyses).toEqual(expectedAnalyses);
      expect(undone.present.lines.paneViews).toEqual({ 'pane-1': sampleView });
    });

    it('auto-finishes an active paneSession on non-session recordable edits and preserves or replaces toast', () => {
      // Silent non-session recordable edit preserves Layout applied toast + paneSessionUndo
      let engine = linkWorkspace();
      const beforeLayout = engine.present.layout;
      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      const afterSilent = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'panes', action: { type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-1', patch: { showSampleDots: true } } } },
      });
      expect(afterSilent.paneSession).toBeNull();
      expect(afterSilent.toastMessage).toBe('Layout applied');
      expect(afterSilent.paneSessionUndo?.before.layout).toEqual(beforeLayout);
      expect(afterSilent.history.past).toHaveLength(engine.history.past.length + 2);

      // Recordable edit with nextToast replaces toast and clears paneSessionUndo
      let engine2 = linkWorkspace();
      engine2 = workspaceEngineReducer(engine2, { type: 'begin-link-x' });
      engine2 = linkTwo(engine2, ['pane-1', 'pane-4']);
      engine2 = workspaceEngineReducer(engine2, {
        type: 'change',
        command: { slice: 'panes', action: { type: 'UNLINK_X_PANES', payload: { paneIds: ['pane-4'] } } },
      });
      expect(engine2.paneSession?.kind).toBe('link-x');
      expect(engine2.present.panes.panes[0]?.xLinkGroup).toBeNull();
      engine2 = linkTwo(engine2, ['pane-1', 'pane-4']);
      const afterToast = workspaceEngineReducer(engine2, {
        type: 'change',
        command: { slice: 'panes', action: { type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-1', patch: { showSampleDots: true } } } },
        toastKind: 'info',
        toastMessage: 'Pane updated',
      });
      expect(afterToast.paneSession).toBeNull();
      expect(afterToast.toastMessage).toBe('Pane updated');
      expect(afterToast.paneSessionUndo).toBeUndefined();
      expect(afterToast.history.past).toHaveLength(engine2.history.past.length + 2);
    });

    it('keeps an active paneSession open across non-recordable edits', () => {
      let engine = linkWorkspace();
      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      const historyBefore = engine.history;
      const afterView = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: sampleView } } },
      });
      expect(afterView.paneSession?.kind).toBe('layout');
      expect(afterView.history).toBe(historyBefore);
      expect(afterView.present.lines.paneViews).toEqual({ 'pane-1': sampleView });
    });

    it('auto-finishes an active paneSession on undo, redo, and begin-gesture', () => {
      // undo on dirty session finishes it then undoes it
      let dirtyForUndo = linkWorkspace();
      const beforeLayout = dirtyForUndo.present.layout;
      dirtyForUndo = workspaceEngineReducer(dirtyForUndo, { type: 'begin-layout' });
      dirtyForUndo = workspaceEngineReducer(dirtyForUndo, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      const undone = workspaceEngineReducer(dirtyForUndo, { type: 'undo' });
      expect(undone.paneSession).toBeNull();
      expect(undone.present.layout).toEqual(beforeLayout);
      expect(undone.history.future).toHaveLength(1);
      expect(workspaceEngineReducer(undone, { type: 'redo' }).present.layout.grid).toMatchObject({ cols: 2, rows: 1 });

      // redo on dirty session finishes it (clearing future)
      let dirtyForRedo = workspaceEngineReducer(undone, { type: 'begin-link-x' });
      dirtyForRedo = linkTwo(dirtyForRedo, ['pane-1', 'pane-4']);
      const redone = workspaceEngineReducer(dirtyForRedo, { type: 'redo' });
      expect(redone.paneSession).toBeNull();
      expect(redone.present.panes.panes[0]?.xLinkGroup).toBe('x1');
      expect(redone.history.future).toHaveLength(0);

      // undo & redo & begin-gesture on clean session clear paneSession without recording an extra entry
      const cleanForUndo = workspaceEngineReducer(dirtyForUndo, { type: 'finish-layout' });
      const cleanSessionUndo = workspaceEngineReducer(cleanForUndo, { type: 'begin-link-x' });
      const undonePrior = workspaceEngineReducer(cleanSessionUndo, { type: 'undo' });
      expect(undonePrior.paneSession).toBeNull();
      expect(undonePrior.present.layout).toEqual(beforeLayout);

      const cleanForRedo = workspaceEngineReducer(undone, { type: 'begin-layout' });
      const cleanRedone = workspaceEngineReducer(cleanForRedo, { type: 'redo' });
      expect(cleanRedone.paneSession).toBeNull();
      expect(cleanRedone.present.layout.grid).toMatchObject({ cols: 2, rows: 1 });

      const cleanForGesture = workspaceEngineReducer(cleanForUndo, { type: 'begin-link-x' });
      const cleanGestured = workspaceEngineReducer(cleanForGesture, { type: 'begin-gesture' });
      expect(cleanGestured.paneSession).toBeNull();
      expect(cleanGestured.gesture).not.toBeNull();
      expect(cleanGestured.history).toBe(cleanForUndo.history);

      // begin-gesture on dirty session finishes it and opens gesture
      let dirtyForGesture = linkWorkspace();
      dirtyForGesture = workspaceEngineReducer(dirtyForGesture, { type: 'begin-layout' });
      dirtyForGesture = workspaceEngineReducer(dirtyForGesture, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      const gestured = workspaceEngineReducer(dirtyForGesture, { type: 'begin-gesture' });
      expect(gestured.paneSession).toBeNull();
      expect(gestured.gesture).not.toBeNull();
      expect(gestured.toastMessage).toBe('Layout applied');
      expect(gestured.paneSessionUndo).toBeDefined();
    });

    it('auto-finishes active session on tool hand-off (markers/ARM, lines/SET_MODE, and begin-layout <-> begin-link-x)', () => {
      // markers/ARM non-null finishes layout, whereas ARM(null) does not
      let engine = linkWorkspace();
      engine = workspaceEngineReducer(engine, { type: 'begin-layout' });
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      const disarmNull = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'markers', action: { type: 'ARM', payload: null } },
      });
      expect(disarmNull.paneSession?.kind).toBe('layout');

      const armedMarker = workspaceEngineReducer(engine, {
        type: 'change',
        command: { slice: 'markers', action: { type: 'ARM', payload: { kind: 'normal' } } },
      });
      expect(armedMarker.paneSession).toBeNull();
      expect(armedMarker.present.markers.armed).toEqual({ kind: 'normal' });
      expect(armedMarker.toastMessage).toBe('Layout applied');
      expect(armedMarker.paneSessionUndo).toBeDefined();

      // lines/SET_MODE(null) does not finish Link X; non-null finishes Link X
      let linkEngine = linkWorkspace();
      linkEngine = workspaceEngineReducer(linkEngine, { type: 'begin-link-x' });
      linkEngine = linkTwo(linkEngine, ['pane-1', 'pane-4']);
      const modeNull = workspaceEngineReducer(linkEngine, {
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_MODE', payload: null } },
      });
      expect(modeNull.paneSession?.kind).toBe('link-x');

      // Switching begin-layout -> begin-link-x and begin-link-x -> begin-layout
      const switchedToLink = workspaceEngineReducer(engine, {
        type: 'begin-link-x',
        selection: { ids: ['pane-1'], anchor: 'pane-1' },
      });
      expect(switchedToLink.paneSession?.kind).toBe('link-x');
      expect(switchedToLink.toastMessage).toBe('Layout applied');
      expect(switchedToLink.paneSessionUndo?.after.layout.grid).toMatchObject({ cols: 2, rows: 1 });

      const dirtiedLink = linkTwo(switchedToLink, ['pane-1', 'pane-2']);
      const switchedToLayout = workspaceEngineReducer(dirtiedLink, { type: 'begin-layout' });
      expect(switchedToLayout.paneSession?.kind).toBe('layout');
      expect(switchedToLayout.toastMessage).toBe('Link groups saved');
      expect(switchedToLayout.paneSessionUndo?.after.panes.panes[0]?.xLinkGroup).toBe('x1');
    });
  });

  describe('5. no-op, idempotent, and mismatched sessions', () => {
    it('clears clean sessions on finish/cancel without adding history, toast, or paneSessionUndo', () => {
      const start = linkWorkspace();
      const layoutActions = ['finish-layout', 'cancel-layout', 'finish-pane-session'] as const;
      for (const type of layoutActions) {
        const armed = workspaceEngineReducer(start, { type: 'begin-layout' });
        const finished = workspaceEngineReducer(armed, { type });
        expect(finished.paneSession).toBeNull();
        expect(finished.history).toBe(start.history);
        expect(finished.toastMessage).toBeUndefined();
        expect(finished.paneSessionUndo).toBeUndefined();
        expect(finished.present.layout).toBe(armed.present.layout);
      }

      const linkActions = ['finish-link-x', 'cancel-link-x', 'finish-pane-session'] as const;
      for (const type of linkActions) {
        const armed = workspaceEngineReducer(start, { type: 'begin-link-x' });
        const finished = workspaceEngineReducer(armed, { type });
        expect(finished.paneSession).toBeNull();
        expect(finished.history).toBe(start.history);
        expect(finished.toastMessage).toBeUndefined();
        expect(finished.paneSessionUndo).toBeUndefined();
        expect(finished.present.panes).toBe(armed.present.panes);
      }
    });

    it('finishes dirty sessions via finish-pane-session and is a no-op when idle', () => {
      const start = linkWorkspace();
      expect(workspaceEngineReducer(start, { type: 'finish-pane-session' })).toBe(start);

      let dirtyLayout = workspaceEngineReducer(start, { type: 'begin-layout' });
      dirtyLayout = workspaceEngineReducer(dirtyLayout, {
        type: 'change',
        command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
      });
      const finishedLayout = workspaceEngineReducer(dirtyLayout, { type: 'finish-pane-session' });
      expect(finishedLayout.paneSession).toBeNull();
      expect(finishedLayout.toastMessage).toBe('Layout applied');
      expect(finishedLayout.paneSessionUndo).toBeDefined();

      let dirtyLink = workspaceEngineReducer(start, { type: 'begin-link-x' });
      dirtyLink = linkTwo(dirtyLink, ['pane-1', 'pane-4']);
      const finishedLink = workspaceEngineReducer(dirtyLink, { type: 'finish-pane-session' });
      expect(finishedLink.paneSession).toBeNull();
      expect(finishedLink.toastMessage).toBe('Link groups saved');
      expect(finishedLink.paneSessionUndo).toBeDefined();
    });

    it('treats duplicate begin-layout / begin-link-x and mismatched finish / cancel as no-ops', () => {
      const start = linkWorkspace();
      const inLayout = workspaceEngineReducer(start, { type: 'begin-layout' });
      expect(workspaceEngineReducer(inLayout, { type: 'begin-layout' })).toBe(inLayout);
      expect(workspaceEngineReducer(inLayout, { type: 'finish-link-x' })).toBe(inLayout);
      expect(workspaceEngineReducer(inLayout, { type: 'cancel-link-x' })).toBe(inLayout);

      const inLink = workspaceEngineReducer(start, { type: 'begin-link-x', selection: { ids: ['pane-1'], anchor: 'pane-1' } });
      expect(workspaceEngineReducer(inLink, { type: 'begin-link-x', selection: { ids: ['pane-2'], anchor: 'pane-2' } })).toBe(inLink);
      expect(workspaceEngineReducer(inLink, { type: 'finish-layout' })).toBe(inLink);
      expect(workspaceEngineReducer(inLink, { type: 'cancel-layout' })).toBe(inLink);

      // Idle mismatched/no-op finish & cancel
      for (const type of ['finish-layout', 'cancel-layout', 'finish-link-x', 'cancel-link-x'] as const) {
        expect(workspaceEngineReducer(start, { type })).toBe(start);
      }
    });
  });
});
