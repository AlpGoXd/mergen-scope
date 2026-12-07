import { describe, expect, it } from 'vitest';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/aggregate-workspace-store';
import { makeTestTrace } from './helpers';

function seedWithAnalyses() {
  let engine = initialWorkspaceEngine();
  const trace = makeTestTrace({ id: 'tr-1', name: 'Trace 1', domain: 'frequency', units: { x: 'Hz', y: 'dBm' } });
  engine = workspaceEngineReducer(engine, {
    type: 'change',
    command: {
      slice: 'files',
      action: { type: 'ADD_PARSED_FILE', payload: { id: 'f-1', fileName: 'f.dat', text: 'raw', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } } },
    },
  });
  engine = workspaceEngineReducer(engine, {
    type: 'change',
    command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
  });
  engine = workspaceEngineReducer(engine, {
    type: 'change',
    command: { slice: 'panes', action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } } },
  });
  engine = workspaceEngineReducer(engine, {
    type: 'change',
    command: { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'peak-table', source: { traceId: trace.id } } } },
  });
  engine = workspaceEngineReducer(engine, {
    type: 'change',
    command: { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'bandwidth', source: { traceId: trace.id } } } },
  });
  engine = workspaceEngineReducer(engine, {
    type: 'change',
    command: { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'fft', source: { traceId: trace.id } } } },
  });
  return engine;
}

describe('Results pane store actions', () => {
  it('closes a Results pane in one step, keeps its Measure card and restores its source on undo', () => {
    const seeded = seedWithAnalyses();
    const peak = seeded.present.analysis.analyses[0];
    if (!peak) throw new Error('missing peak analysis');
    const shown = workspaceEngineReducer(seeded, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: 'pane-2', instanceId: peak.id } } },
    });
    const closed = workspaceEngineReducer(shown, {
      type: 'change',
      command: { slice: 'remove-pane', targetPaneId: 'pane-2', expectedRevision: shown.present.revision, confirmed: false },
    });
    expect(closed.history.past).toHaveLength(shown.history.past.length + 1);
    expect(closed.present.panes.panes).toHaveLength(1);
    expect(closed.present.analysis.analyses).toContainEqual(peak);

    const restored = workspaceEngineReducer(closed, { type: 'undo' }).present;
    expect(restored.layout).toEqual(shown.present.layout);
    expect(restored.panes).toEqual(shown.present.panes);
    expect(restored.panes.panes[1]?.resultsSource).toBe(peak.id);
  });

  it('SHOW_RESULTS_IN_PANE works on empty and Results panes, is a no-op on Chart or Math cards, and supports undo/redo', () => {
    let engine = seedWithAnalyses();
    const [peak, bw, fft] = engine.present.analysis.analyses;
    if (!peak || !bw || !fft) throw new Error('missing seeded analyses');

    // No-op on a populated Chart pane (pane-1).
    const onChart = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: 'pane-1', instanceId: peak.id } } },
    });
    expect(onChart.present.panes.panes[0]?.renderMode).toBe('cartesian');

    // No-op for a Math card on an empty pane (pane-2).
    const onMath = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: 'pane-2', instanceId: fft.id } } },
    });
    expect(onMath.present.panes.panes[1]?.renderMode).toBe('cartesian');
    expect(onMath.present.panes.panes[1]?.typed).toBe(false);

    // Allowed on an empty pane (pane-2).
    const historyBefore = engine.history.past.length;
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: 'pane-2', instanceId: peak.id } } },
    });
    expect(engine.present.panes.panes[1]?.renderMode).toBe('results');
    expect(engine.present.panes.panes[1]?.typed).toBe(true);
    expect(engine.present.panes.panes[1]?.resultsSource).toBe(peak.id);
    expect(engine.history.past.length).toBe(historyBefore + 1);

    // Replace with another Measure card on the same Results pane.
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: 'pane-2', instanceId: bw.id } } },
    });
    expect(engine.present.panes.panes[1]?.resultsSource).toBe(bw.id);

    // Undo restores previous card; second undo restores empty pane; redo reapplies.
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.panes.panes[1]?.resultsSource).toBe(peak.id);
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.panes.panes[1]?.renderMode).toBe('cartesian');
    expect(engine.present.panes.panes[1]?.typed).toBe(false);
    engine = workspaceEngineReducer(engine, { type: 'redo' });
    expect(engine.present.panes.panes[1]?.renderMode).toBe('results');
    expect(engine.present.panes.panes[1]?.resultsSource).toBe(peak.id);
  });

  it('SHOW_RESULTS_IN_NEW_PANE appends a Results pane in one undo step and refuses when grid is at its limit', () => {
    let engine = seedWithAnalyses();
    const peak = engine.present.analysis.analyses[0];
    if (!peak) throw new Error('missing peak analysis');

    const beforeCount = engine.present.panes.panes.length;
    const beforeHistory = engine.history.past.length;
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_NEW_PANE', payload: { instanceId: peak.id } }, maxGrid: 4 },
    });
    expect(engine.present.panes.panes.length).toBe(beforeCount + 1);
    const added = engine.present.panes.panes[beforeCount];
    expect(added?.renderMode).toBe('results');
    expect(added?.typed).toBe(true);
    expect(added?.resultsSource).toBe(peak.id);
    expect(engine.history.past.length).toBe(beforeHistory + 1);

    // One undo removes the added pane completely.
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.panes.panes.length).toBe(beforeCount);

    // Fill a 4x4 grid to its limit and verify refusal.
    let full = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 4, rows: 4, maxGrid: 4 } },
    });
    expect(full.present.panes.panes.length).toBe(16);
    full = workspaceEngineReducer(full, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_NEW_PANE', payload: { instanceId: peak.id } }, maxGrid: 4 },
    });
    expect(full.present.panes.panes.length).toBe(16);
    expect(full.present.ui.paneAssignmentWarning?.message).toContain('4 × 4');
  });

  it('clearing a Results pane type via SET_RENDER_MODE clears resultsSource', () => {
    let engine = seedWithAnalyses();
    const peak = engine.present.analysis.analyses[0];
    if (!peak) throw new Error('missing peak analysis');
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: 'pane-2', instanceId: peak.id } } },
    });
    expect(engine.present.panes.panes[1]?.resultsSource).toBe(peak.id);

    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SET_RENDER_MODE', payload: { paneId: 'pane-2', mode: 'cartesian' } } },
    });
    expect(engine.present.panes.panes[1]?.renderMode).toBe('cartesian');
    expect(engine.present.panes.panes[1]?.resultsSource).toBeNull();
  });

  it('REMOVE_ANALYSIS leaves panes untouched and Undo restores the card with the exact same id', () => {
    let engine = seedWithAnalyses();
    const peak = engine.present.analysis.analyses[0];
    if (!peak) throw new Error('missing peak analysis');

    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: 'pane-2', instanceId: peak.id } } },
    });

    // Remove the analysis card.
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'analysis', action: { type: 'REMOVE_ANALYSIS', payload: { id: peak.id } } },
    });
    expect(engine.present.analysis.analyses.some(a => a.id === peak.id)).toBe(false);
    // The Results pane is untouched and still points at the removed card's id.
    expect(engine.present.panes.panes[1]?.renderMode).toBe('results');
    expect(engine.present.panes.panes[1]?.resultsSource).toBe(peak.id);

    // Undo restores the card with the exact same id.
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    const restored = engine.present.analysis.analyses.find(a => a.id === peak.id);
    expect(restored).toBeDefined();
    expect(restored?.id).toBe(peak.id);
    expect(engine.present.panes.panes[1]?.resultsSource).toBe(restored?.id);
  });
});
