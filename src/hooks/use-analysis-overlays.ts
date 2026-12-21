import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useAnalysisState } from '../stores/analysis-store';
import { getAnalysisTool } from '../domain/analysis/tool-registry';
import type { OverlayPoint } from '../domain/analysis/overlay-geometry';
import type { OverlayShape } from '../types/registry-contract';
import { useAnalysisContext } from './use-analysis-context';
import { useAnalysisCacheStore } from './use-analysis-cache';
import { resolveAnalysisComputePlan } from '../stores/analysis-cache-store';
import type { AnalysisComputePlan } from '../stores/analysis-cache-store';
import { pluginAnalysisShapes } from '../domain/analysis/plugin-analysis';
import { sourceVisiblePaneId } from '../domain/analysis/tools/shared';

export interface AnalysisOverlay {
  id: string;
  kind: 'polyline' | 'shapes';
  points?: readonly OverlayPoint[];
  shapes?: readonly OverlayShape[];
  colour: string;
  highlightedPeak?: number;
}

const EMPTY_OVERLAYS: AnalysisOverlay[] = [];
const EMPTY_SETTLE_PLANS: readonly AnalysisComputePlan[] = [];
const EMPTY_OVERLAY_IDS: ReadonlySet<string> = new Set();

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function sameOverlay(a: AnalysisOverlay, b: AnalysisOverlay): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.colour === b.colour &&
    a.highlightedPeak === b.highlightedPeak &&
    a.points === b.points &&
    a.shapes === b.shapes
  );
}

/** Compute the same output as the card for visible source traces in this pane. Only the card's eye hides it; collapsing the card does not. */
export function useAnalysisOverlays(paneId: string): AnalysisOverlay[] {
  const { analyses, highlightedPeak } = useAnalysisState();
  const ctx = useAnalysisContext();
  const store = useAnalysisCacheStore();
  const globalVersion = useSyncExternalStore(store.subscribeAll, store.getGlobalVersion, store.getGlobalVersion);
  const prevOverlaysRef = useRef<AnalysisOverlay[]>(EMPTY_OVERLAYS);
  const prevOverlayIdsRef = useRef<ReadonlySet<string>>(EMPTY_OVERLAY_IDS);

  const computed = useMemo(() => {
    void globalVersion;
    const raw: AnalysisOverlay[] = [];
    const settlePlans: AnalysisComputePlan[] = [];
    const activeIds = new Set<string>();

    for (const instance of analyses) {
      if (instance.plugin) {
        const source = ctx.traceById.get(instance.source.traceId ?? '');
        const result = instance.plugin.result;
        if (instance.overlay === false || !source || !result || ctx.inputs.vis?.[source.name] === false) continue;
        const sourcePane = sourceVisiblePaneId(ctx.inputs, source) ?? ctx.tracePaneMap[source.name]?.[0];
        if (sourcePane !== paneId) continue;
        const shapes = pluginAnalysisShapes(result, source);
        if (shapes.length) raw.push({ id: instance.id, kind: 'shapes', shapes, colour: ctx.resolveTraceColor(source) });
        continue;
      }
      const tool = getAnalysisTool(instance.toolId);
      if (instance.overlay === false || !tool?.outputs.some(output => output.type === 'overlay' || output.type === 'shapes')) {
        continue;
      }

      if (instance.toolId === 'line-crossings') {
        const lineId = instance.source.lineId ?? null;
        const line = lineId !== null ? ctx.inputs.lines?.find(item => item.id === lineId) : undefined;
        for (const trace of ctx.inputs.traces) {
          const visValue = ctx.inputs.vis?.[trace.name];
          if (visValue === false || !ctx.tracePaneMap[trace.name]?.includes(paneId)) continue;
          const result = store.readLineCrossingsOverlay(instance, paneId, trace, line, visValue);
          const outputs = result.outputs ?? [];
          for (const output of outputs) {
            if (output.type === 'overlay') {
              raw.push({ id: instance.id, kind: 'polyline', points: output.points, colour: ctx.resolveTraceColor(trace) });
            } else if (output.type === 'shapes') {
              raw.push({
                id: instance.id,
                kind: 'shapes',
                shapes: output.shapes,
                colour: ctx.resolveTraceColor(trace),
                ...(highlightedPeak?.analysisId === instance.id ? { highlightedPeak: highlightedPeak.n } : {}),
              });
            }
          }
        }
        continue;
      }

      const source = instance.source.traceId ? ctx.traceById.get(instance.source.traceId) : undefined;
      if (!source) continue;
      if (ctx.inputs.vis?.[source.name] === false || !ctx.tracePaneMap[source.name]?.includes(paneId)) continue;

      activeIds.add(instance.id);
      const plan = resolveAnalysisComputePlan(instance, ctx.inputs, ctx.traceById);
      const read = store.readResult(plan);
      if (read.needsSync) settlePlans.push(plan);
      const outputs = read.result.outputs ?? [];
      for (const output of outputs) {
        if (output.type === 'overlay') {
          raw.push({ id: instance.id, kind: 'polyline', points: output.points, colour: ctx.resolveTraceColor(source) });
        } else if (output.type === 'shapes') {
          raw.push({
            id: instance.id,
            kind: 'shapes',
            shapes: output.shapes,
            colour: ctx.resolveTraceColor(source),
            ...(highlightedPeak?.analysisId === instance.id ? { highlightedPeak: highlightedPeak.n } : {}),
          });
        }
      }
    }

    let overlays: AnalysisOverlay[];
    if (raw.length === 0) {
      overlays = EMPTY_OVERLAYS;
    } else {
      const prev = prevOverlaysRef.current;
      let allSame = prev.length === raw.length;
      const stabilized = raw.map((item, index) => {
        const existing = prev[index];
        if (existing && sameOverlay(existing, item)) return existing;
        allSame = false;
        return item;
      });
      overlays = allSame ? prev : stabilized;
    }
    prevOverlaysRef.current = overlays;

    let overlayIds: ReadonlySet<string>;
    if (activeIds.size === 0) {
      overlayIds = EMPTY_OVERLAY_IDS;
    } else if (sameSet(prevOverlayIdsRef.current, activeIds)) {
      overlayIds = prevOverlayIdsRef.current;
    } else {
      overlayIds = activeIds;
    }
    prevOverlayIdsRef.current = overlayIds;

    return {
      overlays,
      overlayIds,
      settlePlans: settlePlans.length > 0 ? settlePlans : EMPTY_SETTLE_PLANS,
    };
  }, [analyses, highlightedPeak, ctx.inputs, ctx.traceById, ctx.tracePaneMap, ctx.resolveTraceColor, paneId, store, globalVersion]);

  useEffect(() => {
    store.setPaneOverlayIds(paneId, computed.overlayIds);
    for (const plan of computed.settlePlans) {
      store.syncSettle(plan);
    }
  }, [store, paneId, computed.overlayIds, computed.settlePlans]);

  useEffect(() => () => {
    store.setPaneOverlayIds(paneId, EMPTY_OVERLAY_IDS);
  }, [store, paneId]);

  return computed.overlays;
}
