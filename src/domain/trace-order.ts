import type { Trace } from '../types/trace';
import type { AnalysisInstance } from '../types/analysis-instance';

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
    const parent = trace.sourceTraceIds[0];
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

/** Use the existing first-source groups, then arrange their visible rows in card order. */
export function traceListGroups(
  traces: readonly Trace[],
  analyses: readonly AnalysisInstance[],
  preferred?: readonly string[],
  foldedIds: readonly string[] = [],
) {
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

  const liveByRoot = new Map<string, TraceListRow[]>();
  const liveIds = new Set<string>();
  const append = (rootId: string, row: TraceListRow) => {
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
    const frozen = group.traces.slice(1).filter(trace => !liveIds.has(trace.id));
    const live = liveByRoot.get(group.root.id) ?? [];
    const isFolded = folded.has(group.root.id);
    const rows: TraceListRow[] = [{
      kind: 'trace', depth: 0, trace: group.root,
      outputCount: live.length + frozen.length, folded: isFolded,
    }];
    if (!isFolded) {
      for (const row of live) rows.push(row);
      for (const trace of frozen) rows.push({ kind: 'trace-output', depth: 1, trace });
    }
    return { ...group, rows, frozen };
  });
}

/** Pane numbers are one-based and shown in layout order. Reserve a slot for overflow. */
export function splitPaneBadges(paneNumbers: readonly number[], slots: number) {
  const sorted = [...paneNumbers].sort((a, b) => a - b);
  const visibleCount = sorted.length > slots ? Math.max(0, slots - 1) : sorted.length;
  return { visible: sorted.slice(0, visibleCount), overflow: sorted.slice(visibleCount) };
}
