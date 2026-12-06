import EyeWorker from '../domain/analysis/eye/eye.worker?worker&inline';
import { unavailableEye } from '../domain/analysis/eye';
import { eyeAnalysisOutputs, eyeDiagramTool, prepareEyeCompute } from '../domain/analysis/tools/eye-diagram';
import { validateToolParameters } from '../domain/analysis/tool-contract';
import { toolAppliesTo } from '../domain/analysis/tool-registry';
import type { EyeRaster } from '../domain/analysis/eye/signal';
import type { EyeWorkerReply, EyeWorkerRequest } from '../domain/analysis/eye/eye.worker';
import type { EyeHistogram } from '../domain/analysis/eye';
import type { EyeResult } from '../domain/analysis/eye';
import type { InstanceResult } from '../domain/analysis/instances';
import type { AnalysisInstance } from '../types/analysis-instance';
import type { AnalysisInputs } from '../types/registry-contract';

type RasterListener = (histogram: EyeHistogram | null) => void;
export type RasterEye = (raster: EyeRaster, receive: RasterListener) => () => void;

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
  let nextId = 0;
  const rasterListeners = new Map<number, RasterListener>();
  const stop = () => {
    worker?.terminate();
    worker = undefined;
    rasterListeners.clear();
  };
  const rasterEye: RasterEye = (raster, receive) => {
    const id = ++nextId;
    rasterListeners.set(id, receive);
    worker?.postMessage({ type: 'raster', id, raster } satisfies EyeWorkerRequest);
    return () => { rasterListeners.delete(id); };
  };
  const fail = () => {
    stop();
    finish(unavailableEye({ code: 'worker-failed' }));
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
        if (!data.result.foldBounds) stop();
        finish(data.result, data.result.foldBounds ? rasterEye : undefined);
      } else {
        const listener = rasterListeners.get(data.id);
        rasterListeners.delete(data.id);
        listener?.(data.histogram);
      }
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage({ type: 'build', ...request } satisfies EyeWorkerRequest, [request.samples.time.buffer, request.samples.value.buffer]);
  } catch {
    fail();
  }
  return stop;
}
