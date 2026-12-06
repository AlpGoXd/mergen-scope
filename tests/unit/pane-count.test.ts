import { describe, expect, it } from 'vitest';
import { closePane, resizeGrid } from '../../src/domain/pane-grid';
import { migrateWorkspaceV5 } from '../../src/domain/workspace-migrate-v5';
import { initialWorkspaceEngine, initialWorkspaceState, snapshotFromWorkspace, workspaceEngineReducer, workspaceReducer } from '../../src/stores/aggregate-workspace-store';
import type { WorkspaceState } from '../../src/stores/aggregate-workspace-store';
import type { GridRect } from '../../src/types/pane-grid';
import { makeTestTrace } from './helpers';

const resize = (state: WorkspaceState, cols: number, rows: number, maxGrid: 4 | 6 = 4, confirmed = false) =>
  workspaceReducer(state, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols, rows, maxGrid, confirmed } });

function withTraces(state: WorkspaceState, placements: Readonly<Record<string, string>>) {
  const traces = Object.keys(placements).map(name => makeTestTrace({ name, id: name, units: { x: 'Hz', y: 'dB' } }));
  let next = workspaceReducer(state, { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
    id: 'file', fileName: 'test.dat', text: 'source', parsed: { format: 'rs-dat', meta: {}, traces },
  } } });
  for (const trace of traces) {
    const pane = placements[trace.name];
    if (!pane) throw new Error('Missing target');
    next = workspaceReducer(next, { slice: 'panes', action: { type: 'ADD_MEMBERSHIP', payload: { trace, targetPaneId: pane, allTraces: traces } } });
  }
  return next;
}

function addLine(state: WorkspaceState, id: number, paneId: string) {
  return workspaceReducer(state, { slice: 'lines', action: { type: 'ADD_LINE', payload: { id, type: 'h', value: 2, paneIds: [paneId], label: `H${id}` } } });
}

it('merges into the top-left pane even when another compatible pane is closer', () => {
  const start = withTraces(resize(initialWorkspaceState(), 3, 2), { keep: 'pane-1', absorbed: 'pane-5', near: 'pane-6' });
  const next = workspaceReducer(start, { slice: 'layout', action: { type: 'MERGE_RECT', rect: { c0: 0, r0: 0, c1: 1, r1: 1 } } });
  expect(next.layout.paneOrder).toEqual(['pane-1', 'pane-3', 'pane-6']);
  expect(next.panes.tracePaneMap).toEqual({ keep: ['pane-1'], absorbed: ['pane-1'], near: ['pane-6'] });
});

it('deletes a band with traces and renumbers the surviving pane IDs', () => {
  const start = withTraces(resize(initialWorkspaceState(), 2, 2), {
    near: 'pane-1', far: 'pane-3', first: 'pane-2', second: 'pane-4',
  });
  const next = workspaceReducer(start, { slice: 'layout', action: { type: 'DELETE_TRACKS', axis: 'column', first: 1, last: 1 } });
  expect(next.layout.paneOrder).toEqual(['pane-1', 'pane-3']);
  expect(next.panes.panes.map(pane => pane.title)).toEqual(['Pane 1', 'Pane 2']);
  expect(next.panes.tracePaneMap).toEqual({ near: ['pane-1'], far: ['pane-3'], first: ['pane-1'], second: ['pane-3'] });
});

it('restores ten panes, closes one, shrinks by one, and saves and reloads the eight survivors intact', () => {
  const full = resize(initialWorkspaceState(), 2, 5, 6);
  const bottomMerged = workspaceReducer(full, { slice: 'layout', action: { type: 'MERGE_RECT', rect: { c0: 0, r0: 4, c1: 1, r1: 4 } } });
  const tenPanes = workspaceReducer(bottomMerged, { slice: 'layout', action: { type: 'APPEND_PANE', maxGrid: 6 } });
  const big = withTraces(tenPanes, { closing: 'pane-4', shrinking: 'pane-11' });
  const before = addLine(addLine(big, 1, 'pane-4'), 2, 'pane-11');
  const original = snapshotFromWorkspace(before);
  if (!original) throw new Error('Could not save fixture');
  const loaded = workspaceReducer(initialWorkspaceState(), { slice: 'load', snapshot: original, legacy: false, maxGrid: 4 });
  expect(loaded.panes.panes).toHaveLength(10);

  const closing = closePane(loaded.layout.grid, 3);
  expect(closing.removed).toEqual([3]);
  expect([...closing.oldToNew]).toEqual([[0, 0], [1, 1], [2, 2], [4, 3], [5, 4], [6, 5], [7, 6], [8, 7], [9, 8]]);
  const closed = workspaceReducer(loaded, { slice: 'remove-pane', targetPaneId: 'pane-4', expectedRevision: loaded.revision, confirmed: true });
  expect(closed.layout.paneOrder).toHaveLength(9);
  expect(closed.panes.tracePaneMap.closing).toEqual(['pane-3']);
  expect(closed.lines.refLines[0]?.paneIds).toEqual(['pane-3']);

  const shrunkGeometry = resizeGrid(closed.layout.grid, 2, 5);
  expect(shrunkGeometry.removed).toEqual([8]);
  expect([...shrunkGeometry.oldToNew]).toEqual(Array.from({ length: 8 }, (_, i) => [i, i]));
  const shrunk = resize(closed, 2, 5, 4, true);
  expect(shrunk.layout.paneOrder).toEqual(['pane-1', 'pane-2', 'pane-3', 'pane-5', 'pane-6', 'pane-7', 'pane-8', 'pane-9']);
  expect(shrunk.panes.tracePaneMap.shrinking).toEqual(['pane-9']);
  expect(shrunk.lines.refLines.map(line => line.paneIds)).toEqual([['pane-3'], ['pane-9']]);

  const saved = snapshotFromWorkspace(shrunk);
  if (!saved) throw new Error('Could not save shrunken workspace');
  const migrated = migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)));
  if (!migrated) throw new Error('Could not reload shrunken workspace');
  const reloaded = workspaceReducer(initialWorkspaceState(), { slice: 'load', snapshot: migrated, legacy: false, maxGrid: 4 });
  expect(reloaded.layout).toEqual(shrunk.layout);
  expect(reloaded.panes.tracePaneMap).toEqual(shrunk.panes.tracePaneMap);
  expect(reloaded.lines.refLines).toEqual(shrunk.lines.refLines);
});

it('restores pane identity, memberships, lines and merged grid after one close undo', () => {
  const merged = workspaceReducer(resize(initialWorkspaceState(), 2, 2), {
    slice: 'layout', action: { type: 'MERGE_RECT', rect: { c0: 0, r0: 0, c1: 0, r1: 1 } },
  });
  const present = addLine(withTraces(merged, { keep: 'pane-1', move: 'pane-4' }), 1, 'pane-4');
  const closed = workspaceEngineReducer({ ...initialWorkspaceEngine(), present }, {
    type: 'change', command: { slice: 'remove-pane', targetPaneId: 'pane-4', expectedRevision: present.revision, confirmed: true },
  });
  expect(closed.history.past).toHaveLength(1);
  expect(closed.present.layout.paneOrder).toEqual(['pane-1', 'pane-2']);
  expect(closed.present.layout.grid.merges).not.toEqual(present.layout.grid.merges);
  expect(closed.present.panes.tracePaneMap.move).not.toContain('pane-4');
  expect(closed.present.lines.refLines[0]?.paneIds).not.toContain('pane-4');

  const undone = workspaceEngineReducer(closed, { type: 'undo' });
  expect(undone.history.past).toHaveLength(0);
  expect(undone.present.layout).toEqual(present.layout);
  expect(undone.present.panes).toEqual(present.panes);
  expect(undone.present.lines.refLines).toEqual(present.lines.refLines);
});

it('drops removed zooms and never reuses a removed id', () => {
  let state = resize(initialWorkspaceState(), 1, 3);
  state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_PANE_ZOOM', payload: { paneId: 'pane-3', zoom: { left: 1, right: 2 } } } });
  state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_PANE_Y_ZOOM', payload: { paneId: 'pane-3', zoom: { min: 0, max: 1 } } } });
  const regrown = resize(resize(state, 1, 2), 1, 3);
  expect(regrown.layout.paneOrder).toEqual(['pane-1', 'pane-2', 'pane-4']);
  expect(regrown.panes.paneXZooms['pane-3']).toBeUndefined();
  expect(regrown.panes.paneYZooms['pane-3']).toBeUndefined();
});

it('clears a pane whose neighbours cannot cover it and reports what happened', () => {
  const merges = [
    { c0: 0, r0: 0, c1: 0, r1: 1 }, { c0: 1, r0: 0, c1: 2, r1: 0 },
    { c0: 2, r0: 1, c1: 2, r1: 2 }, { c0: 0, r0: 2, c1: 1, r1: 2 },
  ];
  const arranged = merges.reduce((state, rect) => workspaceReducer(state, { slice: 'layout', action: { type: 'MERGE_RECT', rect } }),
    resize(initialWorkspaceState(), 3, 3));
  const target = arranged.layout.paneOrder[2];
  const previous = arranged.layout.paneOrder[1];
  if (!target || !previous) throw new Error('Missing panes');
  const present = withTraces(arranged, { example: target });
  const engine = workspaceEngineReducer({ ...initialWorkspaceEngine(), present }, {
    type: 'change', command: { slice: 'remove-pane', targetPaneId: target, expectedRevision: present.revision, confirmed: false },
  });
  expect(engine.present.layout).toEqual(present.layout);
  expect(engine.present.panes.tracePaneMap.example).toEqual([previous]);
  expect(engine.toastMessage).toBe('Pane 3 was cleared, not closed: no neighbour fits its space. Use Edit layout to merge or delete it.');
  expect(engine.history.past).toHaveLength(1);
});

describe('which pane survives a merge', () => {
  const merge = (state: WorkspaceState, rect: GridRect, selection?: readonly string[]) =>
    workspaceReducer(state, { slice: 'layout', action: { type: 'MERGE_RECT', rect, ...(selection ? { selection } : {}) } });

  function smithAtCentre() {
    let state = resize(initialWorkspaceState(), 3, 3);
    state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_RENDER_MODE', payload: { paneId: 'pane-5', mode: 'smith' } } });
    return workspaceReducer(state, { slice: 'panes', action: { type: 'SET_PANE_ZOOM', payload: { paneId: 'pane-5', zoom: { left: 1e9, right: 2e9 } } } });
  }

  it('keeps a zoomed Smith pane when it merges with an empty Chart pane above and to its left', () => {
    const start = smithAtCentre();
    expect(start.panes.panes[4]?.renderMode).toBe('smith');
    const next = merge(start, { c0: 1, r0: 0, c1: 2, r1: 1 }, ['pane-5', 'pane-2']);
    expect(next.layout.paneOrder).toEqual(['pane-1', 'pane-5', 'pane-4', 'pane-7', 'pane-8', 'pane-9']);
    const kept = next.panes.panes.find(pane => pane.id === 'pane-5');
    expect(kept?.renderMode).toBe('smith');
    expect(next.panes.paneXZooms['pane-5']).toEqual({ left: 1e9, right: 2e9 });
    expect(next.panes.panes.map(pane => pane.id)).toEqual(next.layout.paneOrder);
    expect(next.layout.grid.merges).toEqual([{ c0: 1, r0: 0, c1: 2, r1: 1 }]);
  });

  it('keeps the first selected pane that has content, not the first in reading order', () => {
    const start = withTraces(resize(initialWorkspaceState(), 2, 1), { a: 'pane-1', b: 'pane-2' });
    const rect = { c0: 0, r0: 0, c1: 1, r1: 0 };
    const ba = merge(start, rect, ['pane-2', 'pane-1']);
    expect(ba.layout.paneOrder).toEqual(['pane-2']);
    expect(ba.panes.tracePaneMap).toEqual({ a: ['pane-2'], b: ['pane-2'] });
    expect(merge(start, rect, ['pane-1', 'pane-2']).layout.paneOrder).toEqual(['pane-1']);
    expect(merge(start, rect).layout.paneOrder).toEqual(['pane-1']);
  });

  it('keeps the top-left pane when no pane has content', () => {
    const next = merge(resize(initialWorkspaceState(), 2, 2), { c0: 1, r0: 0, c1: 1, r1: 1 }, ['pane-4', 'pane-2']);
    expect(next.layout.paneOrder).toEqual(['pane-1', 'pane-2', 'pane-3']);
  });

  it('is one undo step that restores the layout and the pane order', () => {
    const present = smithAtCentre();
    const engine = workspaceEngineReducer({ ...initialWorkspaceEngine(), present }, {
      type: 'change', command: { slice: 'layout', action: { type: 'MERGE_RECT', rect: { c0: 1, r0: 0, c1: 2, r1: 1 }, selection: ['pane-5'] } },
    });
    expect(engine.history.past).toHaveLength(1);
    expect(engine.present.layout.paneOrder).toContain('pane-5');
    const undone = workspaceEngineReducer(engine, { type: 'undo' });
    expect(undone.present.layout).toEqual(present.layout);
    expect(undone.present.panes.panes).toEqual(present.panes.panes);
    expect(undone.present.panes.paneXZooms).toEqual(present.panes.paneXZooms);
  });
});
