import { expect, it } from 'vitest';
import { maxPanes } from '../../src/domain/pane-grid';
import { readMaxGrid } from '../../src/stores/pane-store';
import { initialWorkspaceEngine, snapshotFromWorkspace, workspaceEngineReducer, workspaceReducer } from '../../src/stores/aggregate-workspace-store';

it('migrates the old setting, preserves an explicit new setting and defaults to 4', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  expect(readMaxGrid(storage)).toBe(4);
  values.set('mergen-experimental-eight-panes', 'true');
  expect(readMaxGrid(storage)).toBe(8);
  expect(values.get('mergen-experimental-grid-max')).toBe('8');
  expect(values.has('mergen-experimental-eight-panes')).toBe(false);
  values.set('mergen-experimental-grid-max', '6');
  values.set('mergen-experimental-eight-panes', 'true');
  expect(readMaxGrid(storage)).toBe(6);
  expect([maxPanes(4), maxPanes(6), maxPanes(8)]).toEqual([16, 36, 64]);
});

it('opens oversized grids with a notice, blocks growth, and allows shrinking above the limit', () => {
  const engine = initialWorkspaceEngine();
  const large = workspaceReducer(engine.present, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 6, rows: 6, maxGrid: 6 } });
  expect(large.panes.panes).toHaveLength(36);
  const snapshot = snapshotFromWorkspace(large);
  if (!snapshot) throw new Error('No snapshot');
  const loaded = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'load', snapshot, legacy: false, maxGrid: 4 } });
  expect(loaded.present.layout).toEqual(large.layout);
  expect(loaded.toastMessage).toBe('This workspace uses a 6 × 6 grid, above your 4 × 4 limit. It opens as saved; raise the limit in Settings › Experimental to grow it.');
  const shrunk = workspaceReducer(loaded.present, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 5, rows: 6, maxGrid: 4 } });
  expect(shrunk.panes.panes).toHaveLength(30);
  expect(workspaceReducer(shrunk, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 6, rows: 6, maxGrid: 4 } })).toBe(shrunk);
  expect(workspaceReducer(shrunk, { slice: 'layout', action: { type: 'APPEND_PANE', maxGrid: 4 } })).toBe(shrunk);
});
