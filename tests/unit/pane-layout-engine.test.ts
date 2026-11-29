import { expect, it } from 'vitest';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/aggregate-workspace-store';
import { captureLayoutSession } from '../../src/stores/workspace/workspace-state';
import { makeTestTrace } from './helpers';
import { lineView } from '../../src/domain/line-view';

it('swaps pane identities in one silent undo step without moving slot sizes or memberships', () => {
  let engine = initialWorkspaceEngine();
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 3, maxGrid: 4 } } });
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'panes', limit: 4, action: { type: 'SET_PANE_TITLE', payload: { paneId: 'pane-3', title: 'Custom' } } } });
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: { type: 'SET_GRID_WEIGHTS', colWeights: [1], rowWeights: [0.4, 0.4, 0.2] } } });
  const traces = ['a', 'b', 'c'].map(name => makeTestTrace({ name, id: name }));
  engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: { id: 'f', fileName: 'f.dat', text: 'source', parsed: { format: 'rs-dat', meta: {}, traces } } } } });
  traces.forEach((trace, index) => { engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'panes', limit: 4, action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: `pane-${index + 1}`, allTraces: traces } } } }); });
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
