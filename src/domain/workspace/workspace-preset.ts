import type { WorkspaceState } from '../../stores/workspace/workspace-state';
import type { RawFileRecord } from '../../types/file';
import type { Marker, MarkerPlacement } from '../../types/marker';
import type { Pane } from '../../types/pane';
import type { PaneGrid } from '../../types/pane-grid';
import type { FormValues, PresetDefinition, PresetMarker, PresetPane, PresetTrace } from '../../types/plugin';
import type { Trace } from '../../types/trace';
import { pluginTraceKind } from '../analysis/plugin-analysis';
import { findAbsoluteMax, findAbsoluteMin, nearestIndexByFreq, placeMarker } from '../markers';
import { equal, paneRects } from '../pane-grid';
import type { MaxGrid } from '../pane-grid';
import { createPane } from '../pane-math';
import { canPlaceMembership } from '../pane-placement';
import { networkParameterPorts } from '../plugin-preset-manifest';
import { appendTouchstoneDisplayTrace, touchstoneStateFromFile } from '../touchstone/selections';
import { isViewMeasured } from '../touchstone/unmeasured';
import { traceView } from './workspace-trace-view';

export interface PresetApplication {
  readonly preset: PresetDefinition;
  readonly values: FormValues;
  readonly bindings: Readonly<Record<string, string>>;
  readonly maxGrid: MaxGrid;
  /** Session-generated token for the panes and markers that belong to this application. */
  readonly key: string;
  readonly updateInputs?: boolean;
}

export interface PresetCandidate { readonly id: string; readonly label: string }

function networkFileMatches(file: RawFileRecord, row: number, col: number): boolean {
  const network = file.touchstoneNetwork;
  return network?.parameterType === 'S' && !network.mixedModeOrder?.length
    && row < network.portCount && col < network.portCount
    && isViewMeasured(file.meta, 'S', row, col)
    && network.samples.some(sample => {
      const value = sample.sMatrix[row]?.[col];
      return value !== undefined && Number.isFinite(value.re) && Number.isFinite(value.im);
    });
}

export function presetCandidates(state: WorkspaceState, preset: PresetDefinition): Readonly<Record<string, PresetCandidate[]>> {
  const traces = traceView(state.files, state.traces).allTraces;
  return Object.fromEntries(Object.entries(preset.requires).map(([id, requirement]) => {
    if (requirement.kind === 'network') {
      const [row, col] = networkParameterPorts(requirement.parameter);
      return [id, state.files.files.filter(file => networkFileMatches(file, row, col))
        .map(file => ({ id: String(file.id), label: file.fileName }))];
    }
    return [id, traces.filter(trace => pluginTraceKind(trace) === requirement.kind && trace.data.length)
      .map(trace => ({ id: trace.id, label: trace.dn }))];
  }));
}

export function presetBindings(
  candidates: Readonly<Record<string, PresetCandidate[]>>, bindings: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(candidates).flatMap(([slot, options]) => {
    const selected = options.find(option => option.id === bindings[slot]) ?? (options.length === 1 ? options[0] : undefined);
    return selected ? [[slot, selected.id]] : [];
  }));
}

export function presetMarkerId(key: string, index: number): string {
  return `preset-${key}-marker-${index}`;
}

function presetPaneId(key: string, cell: string): string {
  return `pane-preset-${key}-${cell.replace(',', '-')}`;
}

function markerPosition(trace: Trace, marker: PresetMarker, values: FormValues): MarkerPlacement | undefined {
  const { at } = marker;
  if (at === 'min' || at === 'max') {
    const point = (at === 'min' ? findAbsoluteMin : findAbsoluteMax)(trace.data);
    return point ? { requestedFreq: point.freq, freq: point.freq, amp: point.amp, interpolated: false } : undefined;
  }
  const target = typeof at === 'number' ? at : values[at.input];
  if (typeof target !== 'number' || !Number.isFinite(target) || !trace.data.length) return undefined;
  if (marker.snap === 'nearest-sample') {
    const point = trace.data[nearestIndexByFreq(trace.data, target)];
    return point && Number.isFinite(point.amp)
      ? { requestedFreq: point.freq, freq: point.freq, amp: point.amp, interpolated: false } : undefined;
  }
  const position = placeMarker(trace, target);
  return Number.isFinite(position.amp) ? position : undefined;
}

function updateInputMarkers(state: WorkspaceState, application: PresetApplication): WorkspaceState {
  const { preset, key, values } = application;
  const inputs = new Map(preset.markers?.flatMap((marker, index) =>
    typeof marker.at === 'object' ? [[presetMarkerId(key, index), marker] as const] : []));
  const traces = new Map(traceView(state.files, state.traces).allKnownTraces.map(trace => [trace.name, trace]));
  let changed = false;
  const markers = state.markers.markers.map(marker => {
    const definition = inputs.get(marker.id);
    const trace = traces.get(marker.trace);
    const position = definition && trace && markerPosition(trace, definition, values);
    if (!position || (marker.freq === position.freq && marker.requestedFreq === position.requestedFreq
      && marker.amp === position.amp && marker.interpolated === position.interpolated)) return marker;
    changed = true;
    return { ...marker, ...position };
  });
  return changed ? { ...state, markers: { ...state.markers, markers } } : state;
}

function presetGrid(
  state: WorkspaceState, preset: PresetDefinition, maxGrid: MaxGrid,
): { grid: PaneGrid; existing: ReadonlyMap<string, Pane> } | undefined {
  const { rows, cols } = preset.layout.grid;
  const before = state.layout.grid;
  const original = state.panes.panes[0];
  const pristine = original && before.rows === 1 && before.cols === 1
    && !original.typed && !original.customTitle && !Object.values(state.panes.tracePaneMap).some(ids => ids.length)
    && !state.lines.refLines.length && !state.panes.paneXZooms[original.id] && !state.panes.paneYZooms[original.id]
    && !state.analysis.analyses.some(item => item.ownedPaneId === original.id);
  if (pristine) {
    return { grid: { rows, cols, merges: [], rowWeights: equal(rows), colWeights: equal(cols) },
      existing: new Map([['0,0', original]]) };
  }
  const below = before.rows + rows <= maxGrid && Math.max(before.cols, cols) <= maxGrid;
  const right = before.cols + cols <= maxGrid && Math.max(before.rows, rows) <= maxGrid;
  if (!below && !right) return undefined;
  const rowOffset = below ? rows : 0;
  const colOffset = below ? 0 : cols;
  const gridRows = Math.max(rows, before.rows + rowOffset);
  const gridCols = Math.max(cols, before.cols + colOffset);
  const extend = (weights: readonly number[], count: number, prepend: number) =>
    Array.from({ length: count }, (_, index) => (weights[index - prepend] ?? 1 / weights.length) * weights.length / count);
  return {
    grid: {
      rows: gridRows, cols: gridCols,
      merges: before.merges.map(({ r0, r1, c0, c1 }) =>
        ({ r0: r0 + rowOffset, r1: r1 + rowOffset, c0: c0 + colOffset, c1: c1 + colOffset })),
      rowWeights: extend(before.rowWeights, gridRows, rowOffset),
      colWeights: extend(before.colWeights, gridCols, colOffset),
    },
    existing: new Map(paneRects(before).flatMap((rect, index) => {
      const pane = state.panes.panes[index];
      return pane ? [[`${rect.r0 + rowOffset},${rect.c0 + colOffset}`, pane] as const] : [];
    })),
  };
}

export const presetCapacityWarning = 'The preset grid does not fit beside the existing panes. Existing panes were kept.';

/** Build a normal workspace edit. The history engine captures it as one transaction. */
export function applyWorkspacePreset(
  state: WorkspaceState, application: PresetApplication,
): { state: WorkspaceState; warnings: readonly string[] } {
  const { preset, values, bindings, key, maxGrid } = application;
  if (application.updateInputs) return { state: updateInputMarkers(state, application), warnings: [] };
  const warnings = new Set<string>();
  const candidates = presetCandidates(state, preset);
  const resolved = presetBindings(candidates, bindings);
  for (const [slot, options] of Object.entries(candidates)) {
    if (!resolved[slot]) warnings.add(`${options.length ? 'Choose a trace for' : 'Missing trace'} ${slot}.`);
  }
  let files = state.files;
  let view = traceView(files, state.traces);
  const visible = { ...state.traces.vis };

  const networkTrace = (fileId: string, requirement: Extract<PresetTrace, { kind: 'network' }>, swr: boolean) => {
    const file = files.files.find(item => String(item.id) === fileId);
    if (!file) return undefined;
    const [row, col] = networkParameterPorts(requirement.parameter);
    let display = file.displayTraces?.find(({ hidden, source }) => !hidden
      && source.sourceType === 'network-parameter' && source.parameterFamily === 'S' && source.basis === 'single-ended'
      && source.row === row && source.col === col && source.component === (swr ? 'vswr' : 'magnitude-db'));
    if (!display) {
      const updated = appendTouchstoneDisplayTrace(file, touchstoneStateFromFile(file), 'S', row + 1, col + 1, swr ? 'VSWR' : 'dB');
      if (updated === file) return undefined;
      files = { ...files, files: files.files.map(item => item === file ? updated : item) };
      view = traceView(files, state.traces);
      display = updated.displayTraces?.at(-1);
    }
    return view.allTraces.find(trace => trace.id === display?.id);
  };

  const slotTrace = (slot: string, swr: boolean) => {
    const id = resolved[slot];
    const requirement = preset.requires[slot];
    if (!id || !requirement) return undefined;
    const trace = requirement.kind === 'network' ? networkTrace(id, requirement, swr) : view.allTraces.find(trace => trace.id === id);
    if (!trace?.data.length) {
      warnings.add(`No samples for ${slot}.`);
      return undefined;
    }
    return trace;
  };

  const markerTraces = new Map<string, Trace>();
  const swrSlots = new Set(preset.layout.panes.flatMap(pane => pane.view === 'swr' ? pane.traces : []));
  const definitions = new Map(preset.layout.panes.map(pane => [pane.cell.join(','), pane]));
  const existingPresetPanes = state.panes.panes.some(pane =>
    preset.layout.panes.some(definition => pane.id === presetPaneId(key, definition.cell.join(','))));
  const placement = existingPresetPanes ? {
    grid: state.layout.grid,
    existing: new Map(paneRects(state.layout.grid).flatMap((rect, index) => {
      const pane = state.panes.panes[index];
      return pane ? [[`${rect.r0},${rect.c0}`, pane] as const] : [];
    })),
  } : presetGrid(state, preset, maxGrid);
  let panes = state.panes;
  let layout = state.layout;
  if (!placement) warnings.add(presetCapacityWarning);
  if (placement) {
    const { grid, existing } = placement;
    const issued = new Set(panes.issuedPaneIds);
    const source = panes.panes[0];
    const tracePaneMap = { ...panes.tracePaneMap };
    const paneActiveTraceMap = { ...panes.paneActiveTraceMap };
    const paneYZooms = { ...panes.paneYZooms };
    let activePaneId = panes.activePaneId;
    let firstConfigured: string | undefined;
    const configured = (pane: Pane, definition: PresetPane): Pane => {
      const changed = { ...pane, renderMode: definition.type === 'chart' ? 'cartesian' as const : definition.type, typed: true };
      if (definition.y) paneYZooms[pane.id] = { min: definition.y.min, max: definition.y.max };
      firstConfigured ??= pane.id;
      for (const slot of definition.traces) {
        const swr = definition.view === 'swr' || (definition.type.startsWith('smith') && swrSlots.has(slot));
        const trace = slotTrace(slot, swr);
        if (!trace) continue;
        const entry = (item: Trace) => ({ trace: item, paneIds: tracePaneMap[item.name] ?? [],
          displayTrace: view.allDisplayTraces.find(display => display.id === item.id) });
        const allowed = canPlaceMembership(entry(trace), pane.id, [changed], view.allTraces.map(entry));
        if (!allowed.allowed) {
          warnings.add(`${slot}: ${allowed.reason}`);
          continue;
        }
        tracePaneMap[trace.name] = [...new Set([...(tracePaneMap[trace.name] ?? []), pane.id])];
        paneActiveTraceMap[pane.id] ??= trace.name;
        visible[trace.name] = true;
        if (!markerTraces.has(slot) || swr) markerTraces.set(slot, trace);
      }
      return changed;
    };
    if (source) {
      const nextPanes = paneRects(grid).map(({ r0, c0 }) => {
        const cell = `${r0},${c0}`;
        const prior = existing.get(cell);
        const definition = existingPresetPanes
          ? preset.layout.panes.find(item => prior?.id === presetPaneId(key, item.cell.join(',')))
          : definitions.get(cell);
        const seed = prior ?? createPane(source, issued);
        const pane = definition && !existingPresetPanes ? { ...seed, id: presetPaneId(key, cell) } : seed;
        issued.add(seed.id);
        issued.add(pane.id);
        if (existingPresetPanes && definition
          && pane.renderMode !== (definition.type === 'chart' ? 'cartesian' : definition.type)) {
          warnings.add('A preset pane changed type. Apply the preset again from Full workspace to restore its layout.');
          return pane;
        }
        return definition ? configured(pane, definition) : pane;
      });
      activePaneId = firstConfigured ?? activePaneId;
      panes = { ...panes, panes: nextPanes, issuedPaneIds: [...issued], tracePaneMap, paneActiveTraceMap, paneYZooms, activePaneId };
      layout = { grid, paneOrder: nextPanes.map(pane => pane.id) };
    }
  }
  const additions: Marker[] = [];
  for (const [index, marker] of (preset.markers ?? []).entries()) {
    const trace = markerTraces.get(marker.trace) ?? slotTrace(marker.trace, swrSlots.has(marker.trace));
    const position = trace && markerPosition(trace, marker, values);
    if (!trace || !position) continue;
    additions.push({ ...position, id: presetMarkerId(key, index), trace: trace.name, label: marker.label, type: 'normal', refId: null });
  }
  const markerIds = new Set(additions.map(marker => marker.id));
  const markers = additions.length
    ? { ...state.markers, armed: null, selectedMkrIdx: -1,
      markers: [...state.markers.markers.filter(marker => !markerIds.has(marker.id)), ...additions] }
    : state.markers;
  const visChanged = Object.entries(visible).some(([name, isVisible]) => state.traces.vis[name] !== isVisible);
  const traces = visChanged ? { ...state.traces, vis: visible } : state.traces;
  const changed = files !== state.files || panes !== state.panes || markers !== state.markers || traces !== state.traces;
  return { state: changed ? { ...state, files, layout, panes, markers, traces } : state, warnings: [...warnings] };
}
