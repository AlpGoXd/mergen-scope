import type { AnalysisTool } from '../../../types/registry-contract';
import { computeStabilityFactors } from '../touchstone';
import { allowed, denied } from './shared';

const params = {} as const;
export const stabilityTool: AnalysisTool<typeof params> = {
  kind: 'measure', meta: { id: 'stability', title: 'Stability', description: 'Calculate two-port stability factors.' }, params,
  outputs: [{ type: 'numbers' }], appliesTo: () => allowed, // the 2-port check is on the target's network context (appliesToInputs)
  appliesToInputs: inputs => {
    if ((inputs.touchstone?.portCount ?? inputs.touchstone?.network?.portCount) !== 2) {
      return denied('Needs a network with at least 2 ports. Pick a trace from a .s2p (or larger) file.');
    }
    if (inputs.touchstone?.notMeasured?.length) {
      return denied('Needs all S-parameters: some are missing. Measure them, or pick a trace from a complete Touchstone file.');
    }
    return allowed;
  },
  compute: inputs => { const r = computeStabilityFactors(inputs.touchstone ?? null); return r ? [{ type: 'numbers', values: { minK: r.minK.value, minMu1: r.minMu1.value, minMu2: r.minMu2.value, minDelta: r.minDelta.value, maxDelta: r.maxDelta.value, unstableCount: r.unstableCount, count: r.count } }] : []; },
};
