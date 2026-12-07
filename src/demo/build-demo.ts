import type { ParsedFile } from '../types/file';
import type { Trace } from '../types/trace';
import type { TouchstoneFamily, TouchstoneView } from '../types/touchstone';
import type { WorkspaceSnapshotV5 } from '../types/workspace-v5';
import type { DemoRecipe, TraceMatcher } from './recipes';
import { initialWorkspaceState } from '../stores/workspace/workspace-state';
import type { WorkspaceState } from '../stores/workspace/workspace-state';
import { workspaceReducer } from '../stores/workspace/workspace-reducer';
import { snapshotFromWorkspace } from '../stores/workspace/workspace-snapshot';
import { traceView } from '../domain/workspace/workspace-trace-view';
import { paneXUnits } from '../domain/x-link';
import { autoPickIp3 } from '../domain/analysis/ip3-auto';
import { measureTones } from '../domain/analysis/tone-metrics';
import { spectrumUnit } from '../domain/analysis/tools/harmonics';

export interface ParsedDemoFileInput {
  readonly text: string;
  readonly parsed: ParsedFile;
}

function viewToComponent(view: TouchstoneView): string {
  switch (view) {
    case 'dB': return 'magnitude-db';
    case 'Mag': return 'magnitude-linear';
    case 'Phase': return 'phase';
    case 'Real': return 'real';
    case 'Imag': return 'imag';
    case 'VSWR': return 'vswr';
    case 'Return loss': return 'return-loss';
    case 'Group delay': return 'group-delay';
  }
}

function findTouchstoneDisplayTraceId(
  state: WorkspaceState,
  fileName: string,
  family: TouchstoneFamily,
  row: number,
  col: number,
  view: TouchstoneView,
): string | null {
  const file = state.files.files.find((item) => item.fileName === fileName);
  if (!file?.displayTraces) return null;
  const component = viewToComponent(view);
  const display = file.displayTraces.find(
    (dt) =>
      dt.source.sourceType === 'network-parameter' &&
      dt.source.parameterFamily === family &&
      dt.source.row === row - 1 &&
      dt.source.col === col - 1 &&
      dt.source.component === component,
  );
  return display?.id ?? null;
}

function resolveTrace(
  state: WorkspaceState,
  matcher: TraceMatcher,
  outputTraceIdByCardKey: ReadonlyMap<string, string>,
): Trace {
  const view = traceView(state.files, state.traces);

  if (matcher.kind === 'touchstone') {
    const family = matcher.family ?? 'S';
    const viewKind = matcher.view ?? 'dB';
    const displayId = findTouchstoneDisplayTraceId(
      state,
      matcher.fileName,
      family,
      matcher.row,
      matcher.col,
      viewKind,
    );
    if (!displayId) {
      throw new Error(
        `Demo recipe trace not found: ${family}${matcher.row}${matcher.col} (${viewKind}) in ${matcher.fileName}`,
      );
    }
    const trace = view.allKnownTraces.find(
      (t) => t.id === displayId || t.parameters?.['displayTraceId'] === displayId,
    );
    if (!trace) {
      throw new Error(
        `Demo recipe adapted trace not found for display ${displayId} (${family}${matcher.row}${matcher.col} in ${matcher.fileName})`,
      );
    }
    return trace;
  }

  if (matcher.kind === 'file-trace') {
    const file = state.files.files.find((item) => item.fileName === matcher.fileName);
    if (!file) {
      throw new Error(`Demo recipe file not loaded: ${matcher.fileName}`);
    }
    const fileTraces = traceView(
      { ...state.files, files: [file] },
      { derivedTraces: [], vis: state.traces.vis },
    ).allKnownTraces;
    let matched: Trace | undefined;
    if (matcher.nameIncludes !== undefined) {
      const needle = matcher.nameIncludes.toLowerCase();
      matched = fileTraces.find(
        (t) => t.name.toLowerCase().includes(needle) || (t.dn ?? '').toLowerCase().includes(needle),
      );
    } else {
      matched = fileTraces[matcher.index ?? 0];
    }
    if (!matched) {
      throw new Error(`Demo recipe file trace not found in ${matcher.fileName}`);
    }
    return matched;
  }

  const outputId = outputTraceIdByCardKey.get(matcher.cardKey);
  if (!outputId) {
    throw new Error(`Demo recipe analysis output not found for card key '${matcher.cardKey}'`);
  }
  const derived = view.allKnownTraces.find((t) => t.id === outputId);
  if (!derived) {
    throw new Error(`Demo recipe derived trace '${outputId}' not found for card key '${matcher.cardKey}'`);
  }
  return derived;
}

function findHarmonicFrequencies(trace: Trace, harmonicNumbers: readonly number[]): number[] {
  const unit = spectrumUnit(trace.units.y);
  if (!unit) {
    throw new Error(`Cannot find harmonics on trace '${trace.name}' with unit '${String(trace.units.y)}'`);
  }
  const freqs = trace.data.map((pt) => pt.freq);
  const power = trace.data.map((pt) =>
    unit.kind === 'log' ? 10 ** (pt.amp / 10) : unit.kind === 'volts' ? pt.amp * pt.amp : pt.amp,
  );
  const rawFft = trace.parameters?.['fft'];
  let fft: { readonly enbw: number; readonly lobe: number; readonly sampleRate: number; readonly binHz: number } | null = null;
  if (typeof rawFft === 'object' && rawFft !== null) {
    const { enbw, lobe, sampleRate, binHz } = rawFft as Record<string, unknown>;
    if (
      typeof enbw === 'number' && Number.isFinite(enbw) && enbw > 0 &&
      typeof lobe === 'number' && Number.isFinite(lobe) && lobe > 0 &&
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0 &&
      typeof binHz === 'number' && Number.isFinite(binHz) && binHz > 0
    ) {
      fft = { enbw, lobe, sampleRate, binHz };
    }
  }
  const maxOrder = Math.max(...harmonicNumbers, 2);
  const metrics = measureTones({ freqs, power, fft }, { harmonics: maxOrder });
  if (!metrics) {
    throw new Error(`Could not measure tones/harmonics on trace '${trace.name}'`);
  }
  const results: number[] = [];
  for (const n of harmonicNumbers) {
    if (n === 1) {
      results.push(metrics.fundamental.freq);
    } else {
      const h = metrics.harmonics.find((item) => item.order === n);
      if (!h) {
        throw new Error(`Harmonic #${n} not found on trace '${trace.name}'`);
      }
      results.push(h.freq);
    }
  }
  return results;
}

function removeTraceFromAllPanes(state: WorkspaceState, traceName: string): WorkspaceState {
  const paneIds = [...(state.panes.tracePaneMap[traceName] ?? [])];
  let next = state;
  for (const paneId of paneIds) {
    next = workspaceReducer(next, {
      slice: 'panes',
      action: { type: 'REMOVE_MEMBERSHIP', payload: { traceName, paneId } },
    });
  }
  return next;
}

/** Move a pane appended by an analysis action into its recipe slot, keeping its settings. */
function placeAppendedPane(state: WorkspaceState, recipe: DemoRecipe, paneId: string, targetPaneId: string | undefined): WorkspaceState {
  if (!targetPaneId || state.panes.panes.length !== recipe.panes.length + 1) {
    throw new Error(`Demo recipe '${recipe.id}' could not place the new analysis pane in its recipe slot`);
  }
  const swapped = workspaceReducer(state, {
    slice: 'layout',
    action: { type: 'SWAP_PANES', sourcePaneId: paneId, targetPaneId },
  });
  return workspaceReducer(swapped, {
    slice: 'layout',
    action: { type: 'SET_GRID_SIZE', cols: recipe.grid.cols, rows: recipe.grid.rows, maxGrid: 4, confirmed: true },
  });
}

/**
 * Build a portable WorkspaceSnapshotV5 from a DemoRecipe and its parsed files
 * by driving the real workspace reducers and snapshotFromWorkspace.
 */
export function buildDemoSnapshot(
  recipe: DemoRecipe,
  parsedFiles: ReadonlyMap<string, ParsedDemoFileInput>,
): WorkspaceSnapshotV5 {
  let state = initialWorkspaceState();
  const maxGrid = 4 as const;

  // 1. Open all measurement files through the real open-data path.
  const openInputs = recipe.files.map((spec, idx) => {
    const loaded = parsedFiles.get(spec.path) ?? parsedFiles.get(spec.fileName);
    if (!loaded) {
      throw new Error(`Missing parsed demo file '${spec.path}' for recipe '${recipe.id}'`);
    }
    return {
      id: `demo-file-${recipe.id}-${idx + 1}`,
      name: spec.fileName,
      text: loaded.text,
      parsed: loaded.parsed,
    };
  });

  state = workspaceReducer(state, {
    slice: 'open-data',
    inputs: openInputs,
    maxGrid,
  });

  // 2. Ensure requested Touchstone views exist (append any missing ones).
  for (const fileSpec of recipe.files) {
    if (!fileSpec.touchstoneViews?.length) continue;
    const file = state.files.files.find((item) => item.fileName === fileSpec.fileName);
    if (!file) {
      throw new Error(`Touchstone file '${fileSpec.fileName}' failed to open in recipe '${recipe.id}'`);
    }
    for (const tv of fileSpec.touchstoneViews) {
      const existing = findTouchstoneDisplayTraceId(
        state,
        fileSpec.fileName,
        tv.family,
        tv.row,
        tv.col,
        tv.view,
      );
      if (!existing) {
        state = workspaceReducer(state, {
          slice: 'files',
          action: {
            type: 'APPEND_TOUCHSTONE_VIEW',
            payload: {
              fileId: String(file.id),
              family: tv.family,
              row: tv.row,
              col: tv.col,
              view: tv.view,
            },
          },
          maxGrid,
        });
      }
    }
  }

  // 3. Configure grid size, merges, and weights.
  state = workspaceReducer(state, {
    slice: 'layout',
    action: {
      type: 'SET_GRID_SIZE',
      cols: recipe.grid.cols,
      rows: recipe.grid.rows,
      maxGrid,
      confirmed: true,
    },
  });

  for (const rect of recipe.grid.merges ?? []) {
    state = workspaceReducer(state, {
      slice: 'layout',
      action: { type: 'MERGE_RECT', rect, confirmed: true },
    });
  }

  if (recipe.grid.colWeights || recipe.grid.rowWeights) {
    const colWeights = recipe.grid.colWeights ?? Array.from({ length: recipe.grid.cols }, () => 1);
    const rowWeights = recipe.grid.rowWeights ?? Array.from({ length: recipe.grid.rows }, () => 1);
    state = workspaceReducer(state, {
      slice: 'layout',
      action: { type: 'SET_GRID_WEIGHTS', colWeights, rowWeights },
    });
  }

  if (state.panes.panes.length !== recipe.panes.length) {
    throw new Error(
      `Demo recipe '${recipe.id}' expects ${recipe.panes.length} panes, but grid produced ${state.panes.panes.length}`,
    );
  }

  // 4. Clear auto-placed memberships so each pane contains only what the recipe specifies.
  for (const traceName of Object.keys(state.panes.tracePaneMap)) {
    state = removeTraceFromAllPanes(state, traceName);
  }

  // 5. Configure ordinary panes and assign non-derived traces.
  const outputTraceIdByCardKey = new Map<string, string>();
  for (let i = 0; i < recipe.panes.length; i++) {
    const paneSpec = recipe.panes[i];
    const pane = state.panes.panes[i];
    if (!paneSpec || !pane) continue;
    if (paneSpec.mode === 'results' || paneSpec.mode === 'eye') continue;

    if (paneSpec.mode !== pane.renderMode) {
      state = workspaceReducer(state, {
        slice: 'panes',
        action: {
          type: 'SET_RENDER_MODE',
          payload: { paneId: pane.id, mode: paneSpec.mode, confirmed: true },
        },
        maxGrid,
      });
    }

    for (const matcher of paneSpec.traces ?? []) {
      if (matcher.kind === 'analysis-output') continue;
      const trace = resolveTrace(state, matcher, outputTraceIdByCardKey);
      const view = traceView(state.files, state.traces);
      state = workspaceReducer(state, {
        slice: 'panes',
        action: {
          type: 'ADD_MEMBERSHIP',
          payload: {
            trace,
            targetPaneId: pane.id,
            allTraces: view.allKnownTraces,
            displayTraces: view.allDisplayTraces,
          },
        },
        maxGrid,
      });
      if (!(state.panes.tracePaneMap[trace.name] ?? []).includes(pane.id)) {
        throw new Error(
          `Demo recipe '${recipe.id}' could not place trace '${trace.name}' into ${pane.id} (mode=${paneSpec.mode})`,
        );
      }
    }
  }

  // 6. Add analysis cards and create any requested outputs (e.g. FFT).
  const cardIdByKey = new Map<string, string>();
  for (const analysisSpec of recipe.analyses) {
    const sourceTrace = resolveTrace(state, analysisSpec.source, outputTraceIdByCardKey);
    const beforeCardIds = new Set(state.analysis.analyses.map((a) => a.id));
    const panesBeforeCard = state.panes.panes;
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: {
        type: 'ADD_ANALYSIS',
        payload: {
          toolId: analysisSpec.toolId,
          source: { traceId: sourceTrace.id },
          ...(analysisSpec.params ? { params: { ...analysisSpec.params } } : {}),
        },
      },
      maxGrid,
    });
    const addedCard = state.analysis.analyses.find((a) => !beforeCardIds.has(a.id));
    if (!addedCard) {
      throw new Error(`Demo recipe '${recipe.id}' failed to add analysis '${analysisSpec.toolId}'`);
    }
    cardIdByKey.set(analysisSpec.key, addedCard.id);

    const eyePaneIndex = recipe.panes.findIndex(pane => pane.mode === 'eye' && pane.eyeCardKey === analysisSpec.key);
    if (eyePaneIndex >= 0 && addedCard.ownedPaneId) {
      state = placeAppendedPane(state, recipe, addedCard.ownedPaneId, panesBeforeCard[eyePaneIndex]?.id);
    }

    if (analysisSpec.createOutput) {
      const outputKey = analysisSpec.createOutput === true ? undefined : analysisSpec.createOutput;
      const beforeDerivedIds = new Set(state.traces.derivedTraces.map((t) => t.id));
      const panesBeforeOutput = state.panes.panes;
      state = workspaceReducer(state, {
        slice: 'analysis',
        action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: addedCard.id, key: outputKey } },
        maxGrid,
      });
      const createdTrace = state.traces.derivedTraces.find((t) => !beforeDerivedIds.has(t.id));
      if (!createdTrace) {
        throw new Error(
          `Demo recipe '${recipe.id}' failed to create output trace for analysis '${analysisSpec.key}'`,
        );
      }
      outputTraceIdByCardKey.set(analysisSpec.key, createdTrace.id);
      if (state.panes.panes.length > panesBeforeOutput.length) {
        const outputPaneIndex = recipe.panes.findIndex(pane => pane.traces?.some(
          matcher => matcher.kind === 'analysis-output' && matcher.cardKey === analysisSpec.key,
        ));
        const outputPaneId = state.panes.tracePaneMap[createdTrace.name]?.find(
          paneId => !panesBeforeOutput.some(pane => pane.id === paneId),
        );
        if (!outputPaneId) {
          throw new Error(`Demo recipe '${recipe.id}' could not find the new pane for analysis '${analysisSpec.key}'`);
        }
        state = placeAppendedPane(state, recipe, outputPaneId, panesBeforeOutput[outputPaneIndex]?.id);
      }
    }
  }

  // 7. Place any analysis-output traces into their exact target panes, and bind Results panes.
  for (let i = 0; i < recipe.panes.length; i++) {
    const paneSpec = recipe.panes[i];
    const pane = state.panes.panes[i];
    if (!paneSpec || !pane) continue;

    if (paneSpec.mode === 'eye') {
      const cardId = paneSpec.eyeCardKey && cardIdByKey.get(paneSpec.eyeCardKey);
      if (pane.renderMode !== 'eye' || !state.analysis.analyses.some(card => card.id === cardId && card.ownedPaneId === pane.id)) {
        throw new Error(`Demo recipe '${recipe.id}' eye pane at index ${i} must be owned by its eyeCardKey`);
      }
      continue;
    }

    if (paneSpec.mode === 'results') {
      if (!paneSpec.resultsCardKey) {
        throw new Error(`Demo recipe '${recipe.id}' results pane at index ${i} is missing resultsCardKey`);
      }
      const instanceId = cardIdByKey.get(paneSpec.resultsCardKey);
      if (!instanceId) {
        throw new Error(
          `Demo recipe '${recipe.id}' resultsCardKey '${paneSpec.resultsCardKey}' does not match any analysis card`,
        );
      }
      state = workspaceReducer(state, {
        slice: 'panes',
        action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: pane.id, instanceId } },
        maxGrid,
      });
      continue;
    }

    for (const matcher of paneSpec.traces ?? []) {
      if (matcher.kind !== 'analysis-output') continue;
      const trace = resolveTrace(state, matcher, outputTraceIdByCardKey);
      state = removeTraceFromAllPanes(state, trace.name);
      const view = traceView(state.files, state.traces);
      state = workspaceReducer(state, {
        slice: 'panes',
        action: {
          type: 'ADD_MEMBERSHIP',
          payload: {
            trace,
            targetPaneId: pane.id,
            allTraces: view.allKnownTraces,
            displayTraces: view.allDisplayTraces,
          },
        },
        maxGrid,
      });
      if (!(state.panes.tracePaneMap[trace.name] ?? []).includes(pane.id)) {
        throw new Error(
          `Demo recipe '${recipe.id}' could not place analysis output '${trace.name}' into ${pane.id}`,
        );
      }
    }
  }

  // 8. Place markers.
  for (const markerSpec of recipe.markers) {
    const trace = resolveTrace(state, markerSpec.trace, outputTraceIdByCardKey);
    if (markerSpec.kind === 'extrema') {
      const points = trace.data.filter((pt) => Number.isFinite(pt.freq) && Number.isFinite(pt.amp));
      const best = points.reduce<(typeof points)[number] | null>((acc, pt) => {
        if (!acc) return pt;
        return markerSpec.which === 'max' ? (pt.amp > acc.amp ? pt : acc) : (pt.amp < acc.amp ? pt : acc);
      }, null);
      if (!best) {
        throw new Error(`Demo recipe '${recipe.id}' found no finite points on '${trace.name}' for extrema marker`);
      }
      state = workspaceReducer(state, {
        slice: 'markers',
        action: { type: 'PLACE_MARKER', payload: { trace, targetFreq: best.freq } },
      });
    } else if (markerSpec.kind === 'ip3-auto') {
      const picked = autoPickIp3(trace.data);
      if (!picked.ok) {
        throw new Error(`Demo recipe '${recipe.id}' autoPickIp3 failed: ${picked.reason}`);
      }
      state = workspaceReducer(state, {
        slice: 'markers',
        action: {
          type: 'SET_ROLE_MARKERS',
          payload: {
            trace,
            items: picked.items.map((item) => ({ freq: item.freq, label: item.label })),
          },
        },
      });
    } else {
      const freqs = findHarmonicFrequencies(trace, markerSpec.harmonicNumbers);
      for (const freq of freqs) {
        state = workspaceReducer(state, {
          slice: 'markers',
          action: { type: 'PLACE_MARKER', payload: { trace, targetFreq: freq } },
        });
      }
    }
  }

  // 9. Configure X zoom and Link X groups after all pane slots are settled.
  for (const [index, paneSpec] of recipe.panes.entries()) {
    const pane = state.panes.panes[index];
    if (!pane || !paneSpec.xZoom) continue;
    state = workspaceReducer(state, {
      slice: 'panes',
      action: { type: 'SET_PANE_ZOOM', payload: { paneId: pane.id, zoom: paneSpec.xZoom } },
    });
  }

  for (const groupIndices of recipe.linkXGroups ?? []) {
    const paneIds = groupIndices.map((idx) => {
      const pane = state.panes.panes[idx];
      if (!pane) {
        throw new Error(`Demo recipe '${recipe.id}' linkXGroups index ${idx} is out of bounds`);
      }
      return pane.id;
    });
    const view = traceView(state.files, state.traces);
    const units = paneXUnits(state.panes.panes, view.allKnownTraces, state.panes.tracePaneMap);
    state = workspaceReducer(state, {
      slice: 'panes',
      action: { type: 'SET_X_LINK_GROUP', payload: { paneIds, units } },
    });
  }

  // 10. Set active pane, open Analysis panel, and keep Lines toolbar closed by default on demos.
  const activePane = state.panes.panes[recipe.activePaneIndex ?? 0];
  if (activePane) {
    state = workspaceReducer(state, {
      slice: 'panes',
      action: { type: 'SET_ACTIVE_PANE', payload: activePane.id },
    });
  }
  state = workspaceReducer(state, {
    slice: 'ui',
    action: { type: 'SET', payload: { key: 'showRightPanel', value: recipe.openAnalysisPanel ?? true } },
  });
  state = workspaceReducer(state, {
    slice: 'ui',
    action: { type: 'SET', payload: { key: 'showLineTools', value: false } },
  });

  const snapshot = snapshotFromWorkspace(state);
  if (!snapshot) {
    throw new Error(`Demo recipe '${recipe.id}' failed to produce a valid WorkspaceSnapshotV5`);
  }
  return snapshot;
}
