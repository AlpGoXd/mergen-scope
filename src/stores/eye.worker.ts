import { computeEye } from '../domain/analysis/eye';
import { foldEye } from '../domain/analysis/eye/signal';
import type { EyeRaster } from '../domain/analysis/eye/signal';
import type { EyeFold, EyeHistogram, EyeResult } from '../domain/analysis/eye/types';
import type { prepareEyeCompute } from '../domain/analysis/tools/eye-diagram';

export type EyeWorkerRequest =
  | ({ type: 'build' } & NonNullable<ReturnType<typeof prepareEyeCompute>>)
  | { type: 'raster'; id: number; raster: EyeRaster };

export type EyeWorkerReply =
  | { type: 'built'; result: EyeResult }
  | { type: 'raster'; id: number; histogram: EyeHistogram | null };

let fold: EyeFold | null = null;

self.onmessage = ({ data }: MessageEvent<EyeWorkerRequest>) => {
  if (data.type === 'build') {
    const result = computeEye(data.samples, data.settings, data.traceOutputKeys);
    fold = result.fold;
    const foldBounds = fold ? { xSpanUI: fold.xSpanUI, ySpanV: fold.ySpanV } : undefined;
    self.postMessage({ type: 'built', result: { ...result, fold: null, foldBounds } } satisfies EyeWorkerReply);
  } else {
    const histogram = fold && foldEye(fold, data.raster);
    self.postMessage({ type: 'raster', id: data.id, histogram } satisfies EyeWorkerReply, {
      transfer: histogram ? [histogram.counts.buffer] : [],
    });
  }
};
