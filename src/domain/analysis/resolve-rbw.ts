import type { Trace } from '../../types/trace';
import { formatCrossingValue, significantStep } from './crossing-rows';

/** The RBW to use: typed, from the file header, from this app's FFT, else the usual analyzer coupling (span / 100). */
export function resolveRbw(trace: Trace, typed: number, filterFactor: number): { rbw: number; warning: string | null } | null {
  if (typed > 0) return { rbw: typed, warning: null };
  if (trace.rbwHz !== undefined) return { rbw: trace.rbwHz, warning: null };
  const fft = trace.parameters?.['fft'] as { enbw?: unknown; binHz?: unknown } | undefined;
  // An FFT states its noise bandwidth itself, so no filter factor applies on top.
  if (typeof fft?.enbw === 'number' && typeof fft.binHz === 'number' && fft.enbw * fft.binHz > 0) return { rbw: fft.enbw * fft.binHz / filterFactor, warning: null };
  const first = trace.data[0], last = trace.data[trace.data.length - 1];
  const rbw = first && last ? (last.freq - first.freq) / 100 : 0;
  if (!(rbw > 0)) return null;
  return { rbw, warning: `RBW not given. Assumed ${formatCrossingValue(rbw, 'Hz', significantStep(rbw, 3))} (span / 100). Enter the RBW used for the measurement: the result depends on it directly.` };
}
