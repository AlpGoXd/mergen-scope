import { appendPaneSlot, closePane, mergeRect, mergeSurvivor, resizeGrid } from '../pane-grid';
import type { MaxGrid } from '../pane-grid';
import type { PaneChange } from '../pane-grid';
import type { GridRect } from '../../types/pane-grid';
import { createPane, eyePaneLimit } from '../pane-math';
import { planPaneRemoval } from '../pane-placement';
import { decodeXAxisUnit, encodeXAxisUnit } from '../../types/ref-line';
import type { Pane } from '../../types/pane';
import type { WorkspaceState } from '../../stores/workspace/workspace-state';
import { linePaneAxisUnit } from '../line-view';
import { traceView } from './workspace-trace-view';
import { toolAppliesTo } from '../analysis/tool-registry';
import { eyeDiagramTool } from '../analysis/tools/eye-diagram';
import type { AnalysisInstance } from '../../types/analysis-instance';
import type { Trace } from '../../types/trace';

const idsAt = (panes: readonly Pane[], indices: readonly number[]) => indices.flatMap(index => {
  const pane = panes[index];
  return pane ? [pane.id] : [];
});

/** The same projection is used for preview and execution. */
export function planGridPaneChange(state: WorkspaceState, change: PaneChange, preferredPaneId?: string, clearedIndex?: number) {
  const old = state.panes.panes;
  const source = old.find(pane => pane.id === state.panes.activePaneId) ?? old[0];
  const issued = new Set([...state.panes.issuedPaneIds, ...old.map(pane => pane.id)]);
  const removed = idsAt(old, clearedIndex === undefined ? change.removed : [clearedIndex]);
  const slots: Pane[] = [];
  const fresh: Pane[] = [];
  for (const [oldIndex, newIndex] of change.oldToNew) {
    const pane = old[oldIndex];
    if (pane) slots[newIndex] = pane;
  }
  for (const index of change.added) {
    if (!source) return { ok: false as const, reason: 'There is no pane to copy settings from.' };
    const pane = createPane(source, issued);
    issued.add(pane.id);
    slots[index] = pane;
    fresh.push(pane);
  }
  if (!removed.length) return { ok: true as const, panes: slots, issued, plan: null, lines: [] };
  const view = traceView(state.files, state.traces);
  const entries = view.allKnownTraces.map(trace => ({
    trace,
    paneIds: state.panes.tracePaneMap[trace.name] ?? [],
    displayTrace: view.allDisplayTraces.find(display => display.id === trace.id || display.id === trace.parameters?.['displayTraceId']),
  }));
  const result = planPaneRemoval([...old, ...fresh], entries, removed, preferredPaneId, fresh.map(pane => pane.id));
  if (!result.ok) return result;
  return {
    ...result, panes: slots, issued,
    lines: planRemovedPaneLines(state, removed, result.plan.memberships, fresh),
  };
}

/**
 * A merge keeps the pane chosen by `mergeSurvivor`. When that is not the top-left pane, the two panes swap
 * positions first, so the survivor owns the merged rectangle. `state` is the arranged state to plan and apply on.
 */
export function planMerge(state: WorkspaceState, rect: GridRect, selection: readonly string[] = []) {
  const { grid } = state.layout;
  const change = mergeRect(grid, rect);
  if (change.grid === grid) return { change, state, survivorId: undefined };
  const { survivor, topLeft } = mergeSurvivor(grid, rect, state.panes.panes, state.panes.tracePaneMap, selection);
  const panes = [...state.panes.panes];
  const first = panes[topLeft];
  const kept = panes[survivor];
  if (survivor !== topLeft && first && kept) {
    panes[topLeft] = kept;
    panes[survivor] = first;
  }
  const moved = panes.some((pane, index) => pane !== state.panes.panes[index]);
  return { change, state: moved ? { ...state, panes: { ...state.panes, panes } } : state, survivorId: (kept ?? first)?.id };
}

/** Compatibility entry point for the pane header's close confirmation. */
export function planWorkspacePaneRemoval(state: WorkspaceState, targetPaneId: string) {
  const index = state.panes.panes.findIndex(pane => pane.id === targetPaneId);
  const change = closePane(state.layout.grid, index);
  if (change.outcome === 'refused') return { ok: false as const, reason: 'At least one pane must remain.' };
  const result = planGridPaneChange(state, change, undefined, change.outcome === 'cleared' ? index : undefined);
  if (!result.ok) return result;
  if (!result.plan) return { ok: false as const, reason: 'The pane is no longer available.' };
  return { ...result, plan: result.plan };
}

export function planNewEyePane(state: WorkspaceState, maxGrid: MaxGrid) {
  if (state.panes.panes.length >= eyePaneLimit(maxGrid > 4)) return { ok: false as const, code: 'no-pane-free' as const };
  const change = appendPaneSlot(state.layout.grid, maxGrid);
  return change.added.length === 1
    ? { ok: true as const, change }
    : { ok: false as const, code: 'no-pane-free' as const };
}

/** Clear one slot in place, using the same destinations as pane removal. */
export function planEyePaneReplacement(state: WorkspaceState, targetPaneId: string) {
  const index = state.panes.panes.findIndex(pane => pane.id === targetPaneId);
  const pane = state.panes.panes[index];
  if (!pane || pane.renderMode === 'eye') return { ok: false as const, reason: 'Choose a pane that can change type.' };
  const { grid } = state.layout;
  const change = resizeGrid(grid, grid.cols, grid.rows);
  const result = planGridPaneChange(state, change, undefined, index);
  if (!result.ok) return result;
  if (result.plan?.unplaced.length) return { ok: false as const, reason: 'Some traces have no compatible pane.' };
  return { ...result, change, index };
}

export function eyePaneSourceCapability(source: Trace | undefined) {
  if (!source) return { allowed: false as const, reason: 'Pick a trace first.' };
  return toolAppliesTo(eyeDiagramTool, source);
}

/** An explicit target can show a closed Eye or move one that is already shown. */
export function planShowEyeInPane(state: WorkspaceState, card: AnalysisInstance, targetPaneId: string) {
  if (card.toolId !== 'eye-diagram' || card.ownedPaneId === targetPaneId) return null;
  const source = traceView(state.files, state.traces).allKnownTraces.find(trace => trace.id === card.source.traceId);
  const capability = eyePaneSourceCapability(source);
  return capability.allowed ? planEyePaneReplacement(state, targetPaneId) : { ok: false as const, reason: capability.reason };
}

export function planLastPaneLines(state: WorkspaceState, targetPaneId: string, memberships: Record<string, readonly string[]>) {
  return planRemovedPaneLines(state, [targetPaneId], memberships);
}

/** Preview line destinations using pre-removal source units and planned trace memberships. */
function planRemovedPaneLines(
  state: WorkspaceState, removed: readonly string[], memberships: Record<string, readonly string[]>, fresh: readonly Pane[] = [],
) {
  const traces = traceView(state.files, state.traces).allKnownTraces;
  const original = traces.map(trace => ({ trace, paneIds: state.panes.tracePaneMap[trace.name] ?? [] }));
  const projected = traces.map(trace => ({ trace, paneIds: memberships[trace.name] ?? [] }));
  const unitFor = (paneId: string, type: 'h' | 'v', entries: typeof projected) => linePaneAxisUnit({ type }, paneId, entries);
  return state.lines.refLines.filter(line => line.paneIds.some(id => removed.includes(id))).map(line => {
    const pivot = state.panes.panes.findIndex(pane => removed.includes(pane.id) && line.paneIds.includes(pane.id));
    const targetPaneId = state.panes.panes[pivot]?.id ?? '';
    const remaining = state.panes.panes
      .map((pane, index) => ({ pane, index }))
      .filter(item => !removed.includes(item.pane.id))
      .sort((a, b) => Math.abs(a.index - pivot) - Math.abs(b.index - pivot) || a.index - b.index)
      .map(item => item.pane);
    const originalUnit = unitFor(targetPaneId, line.type, original) ?? line.axisUnit ?? null;
    const axisUnit = originalUnit && line.type === 'v' ? encodeXAxisUnit(...decodeXAxisUnit(originalUnit)) : originalUnit;
    const sourceX = unitFor(targetPaneId, 'v', original);
    const destination = line.paneIds.find(id => !removed.includes(id)) ?? (axisUnit
      ? [...remaining, ...fresh].find(pane => unitFor(pane.id, line.type, projected) === axisUnit
        && (line.type === 'v' || (sourceX !== null && unitFor(pane.id, 'v', projected) === sourceX)))?.id
      : undefined);
    return { line, to: destination ?? null, axisUnit };
  });
}
