import type { Trace } from '../types/trace';
import type { AnalysisInstance } from '../types/analysis-instance';
import { parentTraceId } from './trace-parent';

export interface TraceListGroup {
  root: Trace;
  traces: Trace[];
}

/** Apply the saved order within each set of siblings and keep subtrees together. */
export function groupTracesForList(traces: readonly Trace[], preferred: readonly string[] = []): TraceListGroup[] {
  const ids = new Set(traces.map(trace => trace.id));
  const children = new Map<string, Trace[]>();
  const roots: Trace[] = [];
  const orphans: Trace[] = [];
  for (const trace of traces) {
    if (trace.kind !== 'derived') { roots.push(trace); continue; }
    const parent = parentTraceId(trace);
    if (!parent || !ids.has(parent) || parent === trace.id) { orphans.push(trace); continue; }
    const group = children.get(parent) ?? [];
    group.push(trace);
    children.set(parent, group);
  }
  const order = new Map(preferred.map((id, index) => [id, index]));
  const rank = (trace: Trace) => order.get(trace.id) ?? preferred.length;
  const compare = (a: Trace, b: Trace) => rank(a) - rank(b);
  const orderedRoots = [...roots, ...orphans].sort(compare);
  for (const siblings of children.values()) siblings.sort(compare);
  const groups: TraceListGroup[] = [];
  const seen = new Set<string>();
  for (const root of [...orderedRoots, ...traces]) {
    if (seen.has(root.id)) continue;
    const group: TraceListGroup = { root, traces: [] };
    const pending = [root];
    for (let trace = pending.pop(); trace; trace = pending.pop()) {
      if (seen.has(trace.id)) continue;
      seen.add(trace.id);
      group.traces.push(trace);
      const siblings = children.get(trace.id) ?? [];
      for (let index = siblings.length - 1; index >= 0; index--) {
        const child = siblings[index];
        if (child) pending.push(child);
      }
    }
    groups.push(group);
  }
  return groups;
}

export function orderTracesForList(traces: readonly Trace[], preferred?: readonly string[]): Trace[] {
  return groupTracesForList(traces, preferred).flatMap(group => group.traces);
}

type TraceOutputRow = {
  kind: 'trace-output';
  depth: 1;
  trace: Trace;
  analysis?: AnalysisInstance;
};

export type TraceListRow =
  | { kind: 'trace'; depth: 0; trace: Trace; outputCount: number; folded: boolean }
  | TraceOutputRow
  | { kind: 'view'; depth: 1; analysis: AnalysisInstance };

type OutputRow = Extract<TraceListRow, { depth: 1 }>;
type OutputGroup = TraceListGroup & { rows: TraceListRow[]; outputs: OutputRow[] };

export function traceListRowKey(row: TraceListRow): string {
  return row.kind === 'view' ? `view:${row.analysis.id}` : `trace:${row.trace.id}`;
}

/** Use the existing first-source groups, then arrange their visible rows in card order. */
export function traceListGroups(
  traces: readonly Trace[],
  analyses: readonly AnalysisInstance[],
  preferred?: readonly string[],
  foldedIds: readonly string[] = [],
): OutputGroup[] {
  const groups = groupTracesForList(traces, preferred);
  const rootByTrace = new Map(groups.flatMap(group => group.traces.map(trace => [trace.id, group.root.id] as const)));
  const folded = new Set(foldedIds);
  const byCard = new Map<string, Trace[]>();
  const ownerByOutput = new Map(analyses.flatMap(card => card.outputTraceId ? [[card.outputTraceId, card.id] as const] : []));
  for (const group of groups) for (const trace of group.traces) {
    if (trace.kind !== 'derived' || trace.parameters?.['analysisFrozen'] === true) continue;
    const owner = ownerByOutput.get(trace.id) ?? trace.analysisId;
    if (!owner) continue;
    const outputs = byCard.get(owner) ?? [];
    outputs.push(trace);
    byCard.set(owner, outputs);
  }

  const liveByRoot = new Map<string, OutputRow[]>();
  const liveIds = new Set<string>();
  const append = (rootId: string, row: OutputRow) => {
    const rows = liveByRoot.get(rootId) ?? [];
    rows.push(row);
    liveByRoot.set(rootId, rows);
  };
  for (const analysis of analyses) {
    const sourceId = analysis.source.traceId;
    const rootId = sourceId ? rootByTrace.get(sourceId) : undefined;
    if (rootId && analysis.toolId === 'eye-diagram') {
      append(rootId, { kind: 'view', depth: 1, analysis });
    }
    for (const trace of byCard.get(analysis.id) ?? []) {
      const outputRoot = rootByTrace.get(trace.id);
      if (!outputRoot || trace.id === outputRoot) continue;
      append(outputRoot, { kind: 'trace-output', depth: 1, trace, analysis });
      liveIds.add(trace.id);
    }
  }
  return groups.map(group => {
    const outputs: OutputRow[] = [...(liveByRoot.get(group.root.id) ?? [])];
    for (const trace of group.traces.slice(1)) {
      if (!liveIds.has(trace.id)) outputs.push({ kind: 'trace-output', depth: 1, trace });
    }
    const isFolded = folded.has(group.root.id);
    const rows: TraceListRow[] = [{
      kind: 'trace', depth: 0, trace: group.root,
      outputCount: outputs.length, folded: isFolded,
    }];
    if (!isFolded) for (const row of outputs) rows.push(row);
    return { ...group, rows, outputs };
  });
}

export function frozenSiblingsById(groups: readonly OutputGroup[]): Map<string, readonly string[]> {
  const byId = new Map<string, readonly string[]>();
  for (const group of groups) {
    const byParent = new Map<string, string[]>();
    for (const row of group.outputs) {
      if (row.kind !== 'trace-output' || row.analysis || row.trace.kind !== 'derived') continue;
      const parent = parentTraceId(row.trace);
      if (!parent) continue;
      const siblings = byParent.get(parent) ?? [];
      siblings.push(row.trace.id);
      byParent.set(parent, siblings);
    }
    for (const siblings of byParent.values()) {
      if (siblings.length > 1) for (const id of siblings) byId.set(id, siblings);
    }
  }
  return byId;
}

export function countTraceListRows(groups: readonly OutputGroup[]): { traces: number; views: number } {
  let traces = 0;
  let views = 0;
  for (const group of groups) {
    traces += group.traces.length;
    for (const output of group.outputs) if (output.kind === 'view') views++;
  }
  return { traces, views };
}

export function visibleTraceListRows(groups: readonly OutputGroup[]) {
  return groups.flatMap(group => group.rows.map(row => ({
    key: traceListRowKey(row),
    parentKey: `trace:${group.root.id}`,
    row,
  })));
}

export function secondarySourceOutputs(groups: readonly OutputGroup[]) {
  const bySource = new Map<string, { trace: Trace; parent: Trace; key: string }[]>();
  for (const group of groups) for (const row of group.outputs) {
    if (row.kind !== 'trace-output' || row.trace.kind !== 'derived') continue;
    const first = parentTraceId(row.trace);
    for (const id of new Set(row.trace.sourceTraceIds)) {
      if (id === first || id === row.trace.id) continue;
      const entries = bySource.get(id) ?? [];
      entries.push({ trace: row.trace, parent: group.root, key: traceListRowKey(row) });
      bySource.set(id, entries);
    }
  }
  return bySource;
}

export function newOutputsInFoldedGroups(
  groups: readonly OutputGroup[], previousTraces: readonly Trace[], previousAnalyses: readonly AnalysisInstance[],
) {
  const traceIds = new Set(previousTraces.map(trace => trace.id));
  const analysisIds = new Set(previousAnalyses.map(analysis => analysis.id));
  return groups.flatMap(group => {
    const root = group.rows[0];
    if (root?.kind !== 'trace' || !root.folded) return [];
    const keys = group.outputs
      .filter(row => row.kind === 'view' ? !analysisIds.has(row.analysis.id) : !traceIds.has(row.trace.id))
      .map(traceListRowKey);
    return keys.length ? [{ parentId: group.root.id, keys }] : [];
  });
}

/** Pane numbers are one-based and shown in layout order. Reserve a slot for overflow. */
export function splitPaneBadges(paneNumbers: readonly number[], slots: number) {
  const sorted = [...paneNumbers].sort((a, b) => a - b);
  const visibleCount = sorted.length > slots ? Math.max(0, slots - 1) : sorted.length;
  return { visible: sorted.slice(0, visibleCount), overflow: sorted.slice(visibleCount) };
}

export type TraceSort = { readonly by: 'name' | 'pane'; readonly descending: boolean };

/** A click on a column name: that column up, then down, then back to the user's own order. */
export function nextTraceSort(current: TraceSort | null, by: TraceSort['by']): TraceSort | null {
  if (current?.by !== by) return { by, descending: false };
  return current.descending ? null : { by, descending: true };
}

export interface FlatTraceRow { readonly row: TraceListRow; readonly label: string; readonly panes: readonly number[] }

const byLabel = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** One flat list. Rows without a pane stay last in both directions; equal rows keep their order. */
export function sortTraceRows(rows: readonly FlatTraceRow[], sort: TraceSort): FlatTraceRow[] {
  const direction = sort.descending ? -1 : 1;
  return [...rows].sort((a, b) => {
    if (sort.by === 'name') return direction * byLabel.compare(a.label, b.label);
    if (!a.panes.length || !b.panes.length) return Number(!a.panes.length) - Number(!b.panes.length);
    return direction * (Math.min(...a.panes) - Math.min(...b.panes)) || byLabel.compare(a.label, b.label);
  });
}

/** Every word of the query must be in the row's text. */
export function matchesTraceFilter(text: string, query: string): boolean {
  const haystack = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every(word => haystack.includes(word));
}
