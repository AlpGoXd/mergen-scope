import { createContext, useContext, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { unavailableEye } from '../domain/analysis/eye';
import { shouldDeferEye } from '../domain/analysis/tools/eye-diagram';
import { buildEyeInWorker } from './eye-worker';
import type { RasterEye } from './eye-worker';
import { computeInstance } from '../domain/analysis/instances';
import type { InstanceResult } from '../domain/analysis/instances';
import type { TouchstoneContext } from '../types/analysis';
import type { AnalysisInstance } from '../types/analysis-instance';
import type { Marker } from '../types/marker';
import type { RefLine } from '../types/ref-line';
import type { AnalysisInputs, ParameterValue } from '../types/registry-contract';
import type { Trace } from '../types/trace';
import { useAnalysisState } from './analysis-store';

export const RANGE_SETTLE_DELAY_MS = 150;
export const EMPTY_ANALYSIS_RESULT: InstanceResult = { outputs: [] };

const BUILDING_EYE: InstanceResult = { outputs: [{ type: 'eye', result: unavailableEye({ code: 'building' }) }] };

export interface RangeSnapshot {
  readonly paneKey: string;
  readonly left: number;
  readonly right: number;
}

interface NonRangeDeps {
  readonly toolId: string;
  readonly paramsKey: string;
  readonly primary: Trace | undefined;
  readonly second: Trace | undefined;
  readonly outputTraceId: string | null;
  readonly isRangeDependent: boolean;
  readonly eyeOutputKeys?: readonly string[];
  readonly worker?: boolean;
  readonly lineId?: number | null;
  readonly line?: RefLine | undefined;
  readonly tracesRef?: readonly Trace[];
  readonly tracePaneMap?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly vis?: Readonly<Record<string, boolean>> | undefined;
  readonly markers?: readonly Marker[] | undefined;
  readonly touchstone?: TouchstoneContext | null;
}

export interface AnalysisComputePlan {
  readonly instanceId: string;
  readonly computeTarget: AnalysisInstance;
  readonly scopedInputs: AnalysisInputs;
  readonly nonRangeDeps: NonRangeDeps;
  readonly isRangeDependent: boolean;
  readonly range: RangeSnapshot | null;
}

export interface CachedReadResult {
  readonly result: InstanceResult;
  readonly stale: boolean;
  readonly needsSync: boolean;
  readonly rasterEye?: RasterEye;
}

interface CacheEntry {
  nonRangeDeps: NonRangeDeps;
  settledRange: RangeSnapshot | null;
  pendingRange: RangeSnapshot | null;
  result: InstanceResult;
  computeEpoch: number;
  notifyVersion: number;
  stopWorker?: () => void;
  rasterEye?: RasterEye;
  timer: ReturnType<typeof setTimeout> | null;
}

interface LineCrossingsOverlayEntry {
  readonly paramsKey: string;
  readonly lineId: number | null;
  readonly line: RefLine | undefined;
  readonly trace: Trace;
  readonly visValue: boolean | undefined;
  readonly sourceTraceId: string | null;
  readonly secondTraceId: string | null;
  readonly result: InstanceResult;
}

export interface AnalysisCacheStore {
  readResult: (plan: AnalysisComputePlan) => CachedReadResult;
  syncSettle: (plan: AnalysisComputePlan) => void;
  readLineCrossingsOverlay: (
    instance: AnalysisInstance,
    paneId: string,
    trace: Trace,
    line: RefLine | undefined,
    visValue: boolean | undefined,
  ) => InstanceResult;
  subscribeInstance: (instanceId: string) => (listener: () => void) => () => void;
  getInstanceVersion: (instanceId: string) => number;
  subscribeAll: (listener: () => void) => () => void;
  getGlobalVersion: () => number;
  setPaneOverlayIds: (paneId: string, ids: ReadonlySet<string>) => void;
  prune: (analyses: readonly AnalysisInstance[]) => void;
  cancelTimers: () => void;
  dispose: () => void;
}

function stableParamsKey(params: Readonly<Record<string, ParameterValue>>, displayOnlyKey?: string): string {
  const keys = Object.keys(params).filter(key => key !== displayOnlyKey).sort();
  return JSON.stringify(
    keys.map(key => {
      const value = params[key];
      return [key, typeof value === 'number' && Number.isNaN(value) ? '__NaN__' : value];
    }),
  );
}

function sameRange(a: RangeSnapshot | null, b: RangeSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.paneKey === b.paneKey && a.left === b.left && a.right === b.right;
}

function sameArrayElements<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameNonRangeDeps(a: NonRangeDeps, b: NonRangeDeps): boolean {
  if (
    a.toolId !== b.toolId ||
    a.paramsKey !== b.paramsKey ||
    a.primary !== b.primary ||
    a.second !== b.second ||
    a.outputTraceId !== b.outputTraceId ||
    a.isRangeDependent !== b.isRangeDependent ||
    a.worker !== b.worker ||
    a.lineId !== b.lineId ||
    a.line !== b.line ||
    a.tracePaneMap !== b.tracePaneMap ||
    a.vis !== b.vis ||
    a.touchstone !== b.touchstone
  ) {
    return false;
  }
  if (!sameArrayElements(a.eyeOutputKeys, b.eyeOutputKeys)) return false;
  if (!sameArrayElements(a.tracesRef, b.tracesRef)) return false;
  if (!sameArrayElements(a.markers, b.markers)) return false;
  return true;
}

export function resolveAnalysisComputePlan(
  instance: AnalysisInstance,
  inputs: AnalysisInputs,
  traceById: ReadonlyMap<string, Trace>,
): AnalysisComputePlan {
  const primary = instance.source.traceId ? traceById.get(instance.source.traceId) : undefined;
  const ctleTraceId = instance.toolId === 'equalizer' && typeof instance.params['ctleTraceId'] === 'string'
    ? instance.params['ctleTraceId']
    : '';
  const second = instance.source.secondTraceId
    ? traceById.get(instance.source.secondTraceId)
    : ctleTraceId
      ? traceById.get(ctleTraceId)
      : undefined;
  const traceMathOutputId = instance.toolId === 'trace-math' ? instance.outputTraceId : null;
  const computeTarget: AnalysisInstance = {
    id: instance.id,
    toolId: instance.toolId,
    params: instance.params,
    source: instance.source,
    collapsed: false,
    outputTraceId: traceMathOutputId,
  };
  const paramsKey = stableParamsKey(instance.params, instance.toolId === 'eye-diagram' ? 'shading' : undefined);
  const worker = instance.toolId === 'eye-diagram' && typeof Worker !== 'undefined'
    && shouldDeferEye(primary, inputs, instance.params['range']);
  const eyeOutputKeys = worker ? Object.keys(instance.outputTraceIds ?? {}).sort() : undefined;
  const workerDeps = worker ? { worker, eyeOutputKeys } : {};

  if (instance.toolId === 'line-crossings') {
    const lineId = instance.source.lineId ?? null;
    const line = lineId !== null ? inputs.lines?.find(item => item.id === lineId) : undefined;
    const scopedInputs: AnalysisInputs = {
      traces: inputs.traces,
      ...(inputs.lines ? { lines: inputs.lines } : {}),
      ...(inputs.tracePaneMap ? { tracePaneMap: inputs.tracePaneMap } : {}),
      ...(inputs.vis ? { vis: inputs.vis } : {}),
    };
    return {
      instanceId: instance.id,
      computeTarget,
      scopedInputs,
      nonRangeDeps: {
        toolId: instance.toolId,
        paramsKey,
        primary,
        second,
        outputTraceId: traceMathOutputId,
        isRangeDependent: false,
        lineId,
        line,
        tracesRef: inputs.traces,
        tracePaneMap: inputs.tracePaneMap,
        vis: inputs.vis,
      },
      isRangeDependent: false,
      range: null,
    };
  }

  if (instance.toolId === 'ip3') {
    // IP3 reads the role markers of every trace, as before the cache (the card passed all inputs).
    const markers = inputs.markers;
    const scopedInputs: AnalysisInputs = {
      traces: inputs.traces,
      ...(markers ? { markers } : {}),
    };
    return {
      instanceId: instance.id,
      computeTarget,
      scopedInputs,
      nonRangeDeps: {
        toolId: instance.toolId,
        paramsKey,
        primary,
        second,
        outputTraceId: traceMathOutputId,
        isRangeDependent: false,
        markers,
      },
      isRangeDependent: false,
      range: null,
    };
  }

  if (instance.toolId === 'stability' || instance.toolId === 'reciprocity-isolation') {
    const touchstone = inputs.touchstone ?? null;
    return {
      instanceId: instance.id,
      computeTarget,
      scopedInputs: {
        traces: primary ? [primary] : [],
        touchstone,
      },
      nonRangeDeps: {
        toolId: instance.toolId,
        paramsKey,
        primary,
        second,
        outputTraceId: traceMathOutputId,
        isRangeDependent: false,
        touchstone,
      },
      isRangeDependent: false,
      range: null,
    };
  }

  if (instance.toolId === 'range-stats') {
    const isRangeDependent = Boolean(primary) && instance.params['range'] !== 'all';
    const view = isRangeDependent ? (inputs.visibleRange ?? null) : null;
    const range: RangeSnapshot | null = isRangeDependent && view && Number.isFinite(view.left) && Number.isFinite(view.right) && view.left < view.right
      ? { paneKey: '__active__', left: view.left, right: view.right }
      : null;
    return {
      instanceId: instance.id,
      computeTarget,
      scopedInputs: {
        traces: primary ? [primary] : [],
        visibleRange: view,
      },
      nonRangeDeps: {
        toolId: instance.toolId,
        paramsKey,
        primary,
        second,
        outputTraceId: traceMathOutputId,
        isRangeDependent,
      },
      isRangeDependent,
      range,
    };
  }

  if (((instance.toolId === 'waveform' || instance.toolId === 'fft') && instance.params['range'] !== 'all')
    || (instance.toolId === 'eye-diagram' && instance.params['range'] === 'visible')) {
    const isRangeDependent = Boolean(primary);
    let sourcePaneId: string | undefined;
    let sourceRange: { readonly left: number; readonly right: number } | undefined;
    if (primary) {
      for (const paneId of inputs.tracePaneMap?.[primary.name] ?? []) {
        const candidate = inputs.paneRanges?.[paneId];
        if (candidate !== undefined && Number.isFinite(candidate.left) && Number.isFinite(candidate.right) && candidate.left < candidate.right) {
          sourcePaneId = paneId;
          sourceRange = candidate;
          break;
        }
      }
    }
    const range: RangeSnapshot | null = sourcePaneId && sourceRange
      ? { paneKey: sourcePaneId, left: sourceRange.left, right: sourceRange.right }
      : null;
    const traces = [primary, second].filter((trace): trace is Trace => trace !== undefined);
    const scopedInputs: AnalysisInputs = primary && sourcePaneId && sourceRange
      ? {
        traceOutputKeys: eyeOutputKeys,
        traces,
        tracePaneMap: { [primary.name]: [sourcePaneId] },
        paneRanges: { [sourcePaneId]: { left: sourceRange.left, right: sourceRange.right } },
      }
      : { traces, traceOutputKeys: eyeOutputKeys };
    return {
      instanceId: instance.id,
      computeTarget,
      scopedInputs,
      nonRangeDeps: {
        ...workerDeps,
        toolId: instance.toolId,
        paramsKey,
        primary,
        second,
        outputTraceId: traceMathOutputId,
        isRangeDependent,
      },
      isRangeDependent,
      range,
    };
  }

  const traces = [primary, second].filter((trace): trace is Trace => trace !== undefined);
  return {
    instanceId: instance.id,
    computeTarget,
    scopedInputs: { traces, traceOutputKeys: eyeOutputKeys },
    nonRangeDeps: {
      ...workerDeps,
      toolId: instance.toolId,
      paramsKey,
      primary,
      second,
      outputTraceId: traceMathOutputId,
      isRangeDependent: false,
    },
    isRangeDependent: false,
    range: null,
  };
}

export function createAnalysisCacheStore(): AnalysisCacheStore {
  const entries = new Map<string, CacheEntry>();
  const overlayEntries = new Map<string, LineCrossingsOverlayEntry>();
  const instanceListeners = new Map<string, Set<() => void>>();
  const globalListeners = new Set<() => void>();
  const paneOverlayIds = new Map<string, ReadonlySet<string>>();
  let globalVersion = 0;

  const hasOverlayInterest = (instanceId: string): boolean => {
    if (globalListeners.size === 0) return false;
    for (const ids of paneOverlayIds.values()) {
      if (ids.has(instanceId)) return true;
    }
    return false;
  };

  const hasSubscribers = (instanceId: string): boolean => {
    return (instanceListeners.get(instanceId)?.size ?? 0) > 0 || hasOverlayInterest(instanceId);
  };

  const clearEntryTimer = (entry: CacheEntry): void => {
    if (entry.timer !== null) {
      globalThis.clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.pendingRange = null;
  };

  const cancelTimers = (): void => {
    for (const entry of entries.values()) {
      clearEntryTimer(entry);
      if (entry.stopWorker) {
        entry.stopWorker();
        entry.stopWorker = undefined;
        entry.computeEpoch += 1;
        entry.rasterEye = undefined;
        if (entry.nonRangeDeps.worker) entry.result = BUILDING_EYE;
      }
    }
  };

  const notifyInstance = (instanceId: string): void => {
    const listeners = instanceListeners.get(instanceId);
    if (!listeners) return;
    for (const listener of [...listeners]) listener();
  };

  const notifyGlobal = (): void => {
    for (const listener of [...globalListeners]) listener();
  };

  return {
    readResult: (plan: AnalysisComputePlan): CachedReadResult => {
      const existing = entries.get(plan.instanceId);
      if (
        !existing ||
        !sameNonRangeDeps(existing.nonRangeDeps, plan.nonRangeDeps) ||
        (plan.isRangeDependent && ((existing.settledRange === null) !== (plan.range === null)))
      ) {
        if (existing) {
          clearEntryTimer(existing);
          existing.stopWorker?.();
        }
        const result = plan.nonRangeDeps.worker ? BUILDING_EYE : computeInstance(plan.computeTarget, plan.scopedInputs);
        entries.set(plan.instanceId, {
          nonRangeDeps: plan.nonRangeDeps,
          settledRange: plan.range,
          pendingRange: null,
          result,
          computeEpoch: (existing?.computeEpoch ?? 0) + 1,
          notifyVersion: existing?.notifyVersion ?? 0,
          timer: null,
        });
        return { result, stale: false, needsSync: result === BUILDING_EYE };
      }

      if (sameRange(existing.settledRange, plan.range)) {
        return { result: existing.result, rasterEye: existing.rasterEye, stale: false, needsSync: existing.timer !== null || existing.result === BUILDING_EYE };
      }

      return { result: plan.nonRangeDeps.worker ? BUILDING_EYE : existing.result, stale: true, needsSync: true };
    },

    syncSettle: (plan: AnalysisComputePlan): void => {
      const entry = entries.get(plan.instanceId);
      if (!entry || !sameNonRangeDeps(entry.nonRangeDeps, plan.nonRangeDeps)) return;
      if (plan.nonRangeDeps.worker) {
        const settled = sameRange(entry.settledRange, plan.range);
        if (settled && entry.result !== BUILDING_EYE) {
          clearEntryTimer(entry);
          return;
        }
        if (entry.stopWorker && settled && entry.timer === null) return;
        if (entry.timer !== null && sameRange(entry.pendingRange, plan.range)) return;
        clearEntryTimer(entry);
        if (entry.result === BUILDING_EYE) {
          entry.stopWorker?.();
          entry.stopWorker = undefined;
          entry.computeEpoch += 1;
        }
        entry.pendingRange = plan.range;
        entry.timer = globalThis.setTimeout(() => {
          if (entries.get(plan.instanceId) !== entry) return;
          entry.timer = null;
          entry.pendingRange = null;
          entry.settledRange = plan.range;
          entry.result = BUILDING_EYE;
          entry.rasterEye = undefined;
          entry.stopWorker?.();
          const epoch = ++entry.computeEpoch;
          entry.stopWorker = buildEyeInWorker(plan.computeTarget, plan.scopedInputs, (result, rasterEye) => {
            if (entries.get(plan.instanceId) !== entry || entry.computeEpoch !== epoch) return;
            entry.rasterEye = rasterEye;
            entry.result = result;
            entry.notifyVersion += 1;
            globalVersion += 1;
            notifyInstance(plan.instanceId);
            notifyGlobal();
          });
        }, settled ? 0 : RANGE_SETTLE_DELAY_MS);
        return;
      }
      if (!plan.isRangeDependent || entry.settledRange === null || plan.range === null) {
        clearEntryTimer(entry);
        return;
      }
      if (sameRange(entry.settledRange, plan.range)) {
        clearEntryTimer(entry);
        return;
      }
      if (entry.timer !== null && sameRange(entry.pendingRange, plan.range)) {
        return;
      }

      if (entry.timer !== null) {
        globalThis.clearTimeout(entry.timer);
      }

      const scheduledEpoch = entry.computeEpoch;
      const targetRange = plan.range;
      const targetCompute = plan.computeTarget;
      const targetInputs = plan.scopedInputs;
      entry.pendingRange = targetRange;
      entry.timer = globalThis.setTimeout(() => {
        const current = entries.get(plan.instanceId);
        if (!current || current.computeEpoch !== scheduledEpoch || !sameRange(current.pendingRange, targetRange)) {
          return;
        }
        current.timer = null;
        current.pendingRange = null;
        current.result = computeInstance(targetCompute, targetInputs);
        current.settledRange = targetRange;
        current.computeEpoch += 1;
        current.notifyVersion += 1;
        globalVersion += 1;
        notifyInstance(plan.instanceId);
        notifyGlobal();
      }, RANGE_SETTLE_DELAY_MS);
    },

    readLineCrossingsOverlay: (
      instance: AnalysisInstance,
      paneId: string,
      trace: Trace,
      line: RefLine | undefined,
      visValue: boolean | undefined,
    ): InstanceResult => {
      const key = `${instance.id}\0${paneId}\0${trace.id}`;
      const paramsKey = stableParamsKey(instance.params);
      const lineId = instance.source.lineId ?? null;
      const sourceTraceId = instance.source.traceId;
      const secondTraceId = instance.source.secondTraceId ?? null;
      const existing = overlayEntries.get(key);
      if (
        existing &&
        existing.paramsKey === paramsKey &&
        existing.lineId === lineId &&
        existing.line === line &&
        existing.trace === trace &&
        existing.visValue === visValue &&
        existing.sourceTraceId === sourceTraceId &&
        existing.secondTraceId === secondTraceId
      ) {
        return existing.result;
      }
      const computeTarget: AnalysisInstance = {
        id: instance.id,
        toolId: instance.toolId,
        params: instance.params,
        source: instance.source,
        collapsed: false,
        outputTraceId: null,
      };
      const scopedInputs: AnalysisInputs = {
        traces: [trace],
        lines: line ? [line] : [],
        tracePaneMap: { [trace.name]: [paneId] },
        ...(visValue !== undefined ? { vis: { [trace.name]: visValue } } : {}),
      };
      const result = computeInstance(computeTarget, scopedInputs);
      overlayEntries.set(key, {
        paramsKey,
        lineId,
        line,
        trace,
        visValue,
        sourceTraceId,
        secondTraceId,
        result,
      });
      return result;
    },

    subscribeInstance: (instanceId: string) => (listener: () => void) => {
      let set = instanceListeners.get(instanceId);
      if (!set) {
        set = new Set<() => void>();
        instanceListeners.set(instanceId, set);
      }
      set.add(listener);
      return () => {
        const current = instanceListeners.get(instanceId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) instanceListeners.delete(instanceId);
        if (!hasSubscribers(instanceId)) {
          const entry = entries.get(instanceId);
          if (entry) clearEntryTimer(entry);
        }
      };
    },

    getInstanceVersion: (instanceId: string): number => entries.get(instanceId)?.notifyVersion ?? 0,

    subscribeAll: (listener: () => void): (() => void) => {
      globalListeners.add(listener);
      return () => {
        globalListeners.delete(listener);
        if (globalListeners.size === 0) {
          for (const [id, entry] of entries) {
            if (!hasSubscribers(id)) clearEntryTimer(entry);
          }
        }
      };
    },

    getGlobalVersion: (): number => globalVersion,

    setPaneOverlayIds: (paneId: string, ids: ReadonlySet<string>): void => {
      const prev = paneOverlayIds.get(paneId);
      if (ids.size === 0) {
        if (!prev) return;
        paneOverlayIds.delete(paneId);
      } else {
        paneOverlayIds.set(paneId, ids);
      }
      if (prev) {
        for (const id of prev) {
          if (!ids.has(id) && !hasSubscribers(id)) {
            const entry = entries.get(id);
            if (entry) clearEntryTimer(entry);
          }
        }
      }
    },

    prune: (analyses: readonly AnalysisInstance[]): void => {
      const activeIds = new Set(analyses.map(instance => instance.id));
      for (const [id, entry] of entries) {
        if (activeIds.has(id)) continue;
        clearEntryTimer(entry);
        entry.stopWorker?.();
      entries.delete(id);
        instanceListeners.delete(id);
      }
      for (const key of overlayEntries.keys()) {
        const sep = key.indexOf('\0');
        const id = sep >= 0 ? key.slice(0, sep) : key;
        if (!activeIds.has(id)) overlayEntries.delete(key);
      }
      for (const [paneId, ids] of paneOverlayIds) {
        let changed = false;
        for (const id of ids) {
          if (!activeIds.has(id)) {
            changed = true;
            break;
          }
        }
        if (changed) {
          const next = new Set<string>();
          for (const id of ids) {
            if (activeIds.has(id)) next.add(id);
          }
          if (next.size === 0) paneOverlayIds.delete(paneId);
          else paneOverlayIds.set(paneId, next);
        }
      }
    },

    cancelTimers,

    dispose: (): void => {
      cancelTimers();
      entries.clear();
      overlayEntries.clear();
      instanceListeners.clear();
      globalListeners.clear();
      paneOverlayIds.clear();
    },
  };
}

export const AnalysisCacheContext = createContext<AnalysisCacheStore | null>(null);

export function AnalysisCacheProvider({ children }: { children: ReactNode }) {
  const { analyses } = useAnalysisState();
  const storeRef = useRef<AnalysisCacheStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createAnalysisCacheStore();
  }
  const store = storeRef.current;

  useEffect(() => {
    store.prune(analyses);
  }, [store, analyses]);

  useEffect(() => () => store.cancelTimers(), [store]);

  return <AnalysisCacheContext.Provider value={store}>{children}</AnalysisCacheContext.Provider>;
}

export function useOptionalAnalysisCacheStore(): AnalysisCacheStore | null {
  return useContext(AnalysisCacheContext);
}
