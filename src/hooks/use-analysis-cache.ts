import { useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import {
  AnalysisCacheContext,
  EMPTY_ANALYSIS_RESULT,
  createAnalysisCacheStore,
  resolveAnalysisComputePlan,
} from '../stores/analysis-cache-store';
import type { RasterEye } from '../stores/eye-worker';
import type { AnalysisCacheStore, CachedReadResult } from '../stores/analysis-cache-store';
import type { InstanceResult } from '../domain/analysis/instances';
import type { AnalysisInstance } from '../types/analysis-instance';
import type { AnalysisInputs } from '../types/registry-contract';
import type { Trace } from '../types/trace';
import type { EyeResult } from '../domain/analysis/eye/types';

export function eyeResultOf(result: InstanceResult): EyeResult | undefined {
  return result.outputs?.find(output => output.type === 'eye')?.result;
}

export interface AnalysisQueryResult {
  readonly result: InstanceResult;
  readonly stale: boolean;
  readonly rasterEye?: RasterEye;
}

export function useAnalysisCacheStore(): AnalysisCacheStore {
  const ctxStore = useContext(AnalysisCacheContext);
  const fallbackRef = useRef<AnalysisCacheStore | null>(null);
  const store = ctxStore ?? (fallbackRef.current ??= createAnalysisCacheStore());
  useEffect(() => {
    const local = fallbackRef.current;
    if (!ctxStore && local) return () => local.cancelTimers();
    return undefined;
  }, [ctxStore]);
  return store;
}

export function useCachedAnalysisResult(
  instance: AnalysisInstance,
  inputs: AnalysisInputs,
  traceById: ReadonlyMap<string, Trace>,
  enabled: boolean,
): AnalysisQueryResult {
  const store = useAnalysisCacheStore();
  const subscribe = useMemo(() => store.subscribeInstance(instance.id), [store, instance.id]);
  const getVersion = useMemo(() => () => store.getInstanceVersion(instance.id), [store, instance.id]);
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);

  const plan = useMemo(
    () => (enabled ? resolveAnalysisComputePlan(instance, inputs, traceById) : null),
    [enabled, instance, inputs, traceById],
  );

  const evaluated = useMemo<CachedReadResult>(() => {
    if (!plan) return { result: EMPTY_ANALYSIS_RESULT, stale: false, needsSync: false };
    return store.readResult(plan);
    // `version` re-evaluates after a 150 ms settle commit.
  }, [store, plan, version]);

  useEffect(() => {
    if (!plan || !evaluated.needsSync) return;
    store.syncSettle(plan);
  }, [store, plan, evaluated.needsSync]);

  return useMemo(
    () => ({ result: evaluated.result, stale: evaluated.stale, rasterEye: evaluated.rasterEye }),
    [evaluated.result, evaluated.stale, evaluated.rasterEye],
  );
}
