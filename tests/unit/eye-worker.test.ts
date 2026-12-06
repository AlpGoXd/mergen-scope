import { afterEach, expect, it, vi } from 'vitest';
import { unavailableEye } from '../../src/domain/analysis/eye';
import { createInstance } from '../../src/domain/analysis/instances';
import type { InstanceResult } from '../../src/domain/analysis/instances';
import { EYE_WORKER_MIN_SAMPLES } from '../../src/domain/analysis/tools/eye-diagram';
import { eyeResultOf } from '../../src/hooks/use-analysis-cache';
import { createAnalysisCacheStore, resolveAnalysisComputePlan } from '../../src/stores/analysis-cache-store';
import { buildEyeInWorker } from '../../src/stores/eye-worker';
import { makeTestTrace } from './helpers';

vi.mock('../../src/stores/eye-worker', () => ({ buildEyeInWorker: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shares a pending Eye build, cancels it on a compute change, and ignores its late result', () => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', class {});
  const point = { freq: 0, amp: 0 };
  const trace = makeTestTrace({ domain: 'time', data: Array.from({ length: EYE_WORKER_MIN_SAMPLES }, () => point) });
  const card = createInstance('eye', 'eye-diagram', { traceId: trace.id });
  if (!card) throw new Error('Missing Eye card');
  const plan = (instance = card) => resolveAnalysisComputePlan(instance, { traces: [trace] }, new Map([[trace.id, trace]]));
  const store = createAnalysisCacheStore();
  const jobs: { finish: (result: InstanceResult) => void; stop: ReturnType<typeof vi.fn> }[] = [];
  const build = vi.mocked(buildEyeInWorker).mockImplementation((_instance, _inputs, finish) => {
    const stop = vi.fn();
    jobs.push({ finish, stop });
    return stop;
  });

  expect(eyeResultOf(store.readResult(plan()).result)?.messages).toEqual([{ code: 'building' }]);
  store.syncSettle(plan());
  store.syncSettle(plan());
  vi.runOnlyPendingTimers();
  expect(build).toHaveBeenCalledTimes(1);

  const shaded = plan({ ...card, params: { ...card.params, shading: 'grey' } });
  store.readResult(shaded);
  store.syncSettle(shaded);
  vi.runOnlyPendingTimers();
  expect(build).toHaveBeenCalledTimes(1);

  const masked = plan({ ...card, params: { ...card.params, mask: '10gbase' }, outputTraceIds: { bathtub: 'bath' } });
  store.readResult(masked);
  store.syncSettle(masked);
  vi.runOnlyPendingTimers();
  const [old, current] = jobs;
  expect(old?.stop).toHaveBeenCalledOnce();
  expect(build).toHaveBeenLastCalledWith(masked.computeTarget, expect.objectContaining({ traceOutputKeys: ['bathtub'] }), expect.any(Function));
  const result: InstanceResult = { outputs: [{ type: 'eye', result: unavailableEye({ code: 'no-edges', edgeCount: 0 }) }] };
  old?.finish(result);
  expect(eyeResultOf(store.readResult(masked).result)?.messages).toEqual([{ code: 'building' }]);
  current?.finish(result);
  expect(store.readResult(masked).result).toBe(result);
  store.prune([]);
  expect(current?.stop).toHaveBeenCalledOnce();
});
