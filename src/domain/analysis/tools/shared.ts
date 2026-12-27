import type { AnalysisInputs, Capability } from '../../../types/registry-contract';
import type { DataPoint, Trace, OperationType } from '../../../types/trace';
import { xDenied, xKind } from '../x-rules';

export const allowed: Capability = { allowed: true };
export const anyTrace = (): Capability => allowed;
export const denied = (reason: string): Capability => ({ allowed: false, reason });
export const envelopeDenied = (originalCount: number): Capability =>
  denied(`This trace is a display envelope of ${originalCount} samples. Re-import with Keep all or Decimate to analyse it.`);

export function derived(trace: Trace, data: readonly DataPoint[], operationType: OperationType, parameters: Record<string, unknown>, sourceTraceIds: readonly string[] = [trace.id]): Trace {
  return { ...trace, kind: 'derived', operationType, parameters, sourceTraceIds, data };
}

/** Eye diagram and Equalizer read a time signal. No unit or an unknown one runs (the card warns); a stated non-time unit is refused. */
export const timeTraceOnly = (title: string) => (trace: Trace): Capability => {
  const kind = xKind(trace);
  if (kind === 'time' || kind === 'unknown') return allowed;
  const what = kind === 'frequency' ? 'This is a frequency trace' : 'This is not a time signal';
  return xDenied(`${what} (X in ${trace.units.x}): ${title} reads a time signal. If X is really time, change its X unit.`);
};

/** The x range shown by the first pane that holds `trace`, or null (use all samples). */
export function sourceVisibleRange(inputs: AnalysisInputs, trace: Trace): { left: number; right: number } | null {
  const paneId = sourceVisiblePaneId(inputs, trace);
  const range = paneId === undefined ? undefined : inputs.paneRanges?.[paneId];
  return range ? { left: range.left, right: range.right } : null;
}

export function sourceVisiblePaneId(inputs: AnalysisInputs, trace: Trace): string | undefined {
  for (const paneId of inputs.tracePaneMap?.[trace.name] ?? []) {
    const range = inputs.paneRanges?.[paneId];
    if (range && Number.isFinite(range.left) && Number.isFinite(range.right) && range.left < range.right) return paneId;
  }
  return undefined;
}
