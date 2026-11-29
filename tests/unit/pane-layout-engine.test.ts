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
  const begin = () => workspaceEngineReducer(start, { type: 'begin-gesture' });
  const edits = () => {
    let engine = begin();
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 2, maxGrid: 4 } } });
    return workspaceEngineReducer(engine, { type: 'change', command: { slice: 'layout', action: { type: 'MERGE_RECT', rect: { c0: 0, c1: 1, r0: 0, r1: 0 } } } });
  };

  const saved = workspaceEngineReducer(edits(), { type: 'commit-gesture', toastMessage: 'Layout applied' });
  expect(saved.history.past).toHaveLength(1);
  expect(saved.toastMessage).toBe('Layout applied');
  const undone = workspaceEngineReducer(saved, { type: 'undo' });
  expect(undone.present.layout).toEqual(start.present.layout);
  expect(undone.present.panes.panes).toEqual(start.present.panes.panes);

  const reverted = workspaceEngineReducer(edits(), { type: 'cancel-gesture' });
  expect(reverted.history).toBe(start.history);
  expect(reverted.present.layout).toEqual(snapshot.layout);
  expect(reverted.present.panes.panes).toEqual(snapshot.panes.panes);
  const restored = workspaceEngineReducer(saved, { type: 'change', command: { slice: 'layout', action: { type: 'RESTORE_LAYOUT_SESSION', snapshot } } });
  expect(restored.history.past).toHaveLength(saved.history.past.length + 1);
  expect(restored.present.layout).toEqual(snapshot.layout);
});
