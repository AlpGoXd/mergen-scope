import EyeWorker from './eye.worker?worker&inline';
import { unavailableEye } from '../domain/analysis/eye';
import { eyeAnalysisOutputs, eyeDiagramTool, prepareEyeCompute } from '../domain/analysis/tools/eye-diagram';
import { validateToolParameters } from '../domain/analysis/tool-contract';
import { toolAppliesTo } from '../domain/analysis/tool-registry';
import type { EyeRaster } from '../domain/analysis/eye/signal';
import type { EyeWorkerReply, EyeWorkerRequest } from './eye.worker';
import type { EyeHistogram, EyeResult } from '../domain/analysis/eye';
import { computeInstance } from '../domain/analysis/instances';
import type { InstanceResult } from '../domain/analysis/instances';
import type { AnalysisInstance } from '../types/analysis-instance';
import type { AnalysisInputs } from '../types/registry-contract';

type RasterListener = (histogram: EyeHistogram | null) => void;
export type RasterEye = (raster: EyeRaster, receive: RasterListener) => () => void;

const EYE_BUILD_TIMEOUT_MS = 10_000;

export function buildEyeInWorker(
  instance: AnalysisInstance, inputs: AnalysisInputs, complete: (result: InstanceResult, rasterEye?: RasterEye) => void,
): () => void {
  const trace = inputs.traces[0];
  const params = validateToolParameters(eyeDiagramTool, instance.params);
  if (!trace || !params.valid || (instance.source.secondTraceId && !inputs.traces[1])) {
    complete({ reason: 'Select a source trace and valid eye settings.' });
    return () => {};
  }
  const capability = toolAppliesTo(eyeDiagramTool, trace);
  if (!capability.allowed) {
    complete({ reason: capability.reason });
    return () => {};
  }
  const finish = (result: EyeResult, rasterEye?: RasterEye) =>
    complete({ outputs: eyeAnalysisOutputs(trace, result, inputs.traceOutputKeys) }, rasterEye);
  let worker: Worker | undefined;
  let buildTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let built = false;
  let nextId = 0;
  const rasterListeners = new Map<number, RasterListener>();
  const clearBuildTimer = () => {
    clearTimeout(buildTimer);
    buildTimer = undefined;
  };
  const stop = () => {
    stopped = true;
    clearBuildTimer();
    worker?.terminate();
    worker = undefined;
    rasterListeners.clear();
  };
  const fallback = () => {
    if (stopped) return;
    stop();
    // The worker owns the transferred buffers. Re-read the original trace.
    let result: InstanceResult;
    try {
      result = computeInstance(instance, inputs);
    } catch {
      finish(unavailableEye({ code: 'worker-failed' }));
      return;
    }
    complete(result);
  };
  const rasterEye: RasterEye = (raster, receive) => {
    if (!worker) return () => {};
    const id = ++nextId;
    rasterListeners.set(id, receive);
    try {
      worker.postMessage({ type: 'raster', id, raster } satisfies EyeWorkerRequest);
    } catch {
      fallback();
    }
    return () => { rasterListeners.delete(id); };
  };
  try {
    const request = prepareEyeCompute(trace, inputs, params.values);
    if (!request) {
      finish(unavailableEye({ code: 'too-many-samples' }));
      return stop;
    }
    worker = new EyeWorker();
    worker.onmessage = ({ data }: MessageEvent<EyeWorkerReply>) => {
      if (!worker) return;
      if (data.type === 'built') {
        if (built) return;
        built = true;
        clearBuildTimer();
        if (!data.result.foldBounds) stop();
        finish(data.result, data.result.foldBounds ? rasterEye : undefined);
      } else {
        const listener = rasterListeners.get(data.id);
        rasterListeners.delete(data.id);
        listener?.(data.histogram);
      }
    };
    worker.onerror = event => {
      event.preventDefault();
      fallback();
    };
    worker.onmessageerror = fallback;
    buildTimer = setTimeout(fallback, EYE_BUILD_TIMEOUT_MS);
    worker.postMessage({ type: 'build', ...request } satisfies EyeWorkerRequest, [request.samples.time.buffer, request.samples.value.buffer]);
  } catch {
    fallback();
  }
  return stop;
}
