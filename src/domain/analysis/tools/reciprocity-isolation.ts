import type { AnalysisTool } from '../../../types/registry-contract';
import { computeReciprocityIsolation } from '../touchstone';
import { allowed, denied } from './shared';

const params = {} as const;
export const reciprocityIsolationTool: AnalysisTool<typeof params> = {
  kind: 'measure', meta: { id: 'reciprocity-isolation', title: 'Reciprocity / Isolation', description: 'Measure two-port reciprocity and isolation.' }, params,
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
  compute: inputs => { const r = computeReciprocityIsolation(inputs.touchstone ?? null); return r ? [{ type: 'numbers', values: { reciprocityError: r.reciprocityError.value, worstIsolationDb: r.worstIsolationDb.value, averageReciprocityErrorDb: r.averageReciprocityErrorDb, count: r.count } }] : []; },
};
