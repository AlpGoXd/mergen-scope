import { describe, expect, it } from 'vitest';
import { computeInstance, createInstance } from '../../src/domain/analysis/instances';
import { describeNumbers, resultsText } from '../../src/domain/analysis/card-view';
import { traceMathUnit } from '../../src/domain/trace-math-units';
import type { Trace } from '../../src/types/trace';
import type { Marker } from '../../src/types/marker';
import type { ParameterValue } from '../../src/types/registry-contract';
import { makeTestTrace } from './helpers';

const spectrum = (unit: string | null, amps: number[], step = 1000, extra: Partial<Trace> = {}): Trace => ({
  ...makeTestTrace({ name: 'S', domain: 'frequency', family: 'spectrum' }),
  id: 's', units: { x: 'Hz', y: unit },
  data: amps.map((amp, i) => ({ freq: i * step, amp })),
  ...extra,
} as Trace);

function run(toolId: string, trace: Trace, params: Record<string, ParameterValue> = {}, markers?: Marker[]) {
  const instance = createInstance('a', toolId, { traceId: trace.id }, params)!;
  const result = computeInstance(instance, { traces: [trace], ...(markers ? { markers } : {}) });
  expect(result.reason).toBeUndefined();
  const outputs = result.outputs ?? [];
  const numbers = outputs.find(output => output.type === 'numbers');
  return {
    values: numbers?.type === 'numbers' ? numbers.values : {},
    unit: numbers?.type === 'numbers' ? numbers.unit : undefined,
    outputs,
    warnings: outputs.flatMap(output => output.type === 'warning' ? [output.text] : []).join('\n'),
  };
}

const hump = [-20, -10, -1, 0, -1, -10, -20];

describe('warn, never block', () => {
  it('measures bandwidth without a usable unit and lets the user set it', () => {
    const guessed = run('bandwidth', spectrum(null, hump));
    expect(guessed.values['bandwidth']).toBeGreaterThan(0);
    expect(guessed.warnings).toContain('Y has no unit');
    expect(run('bandwidth', spectrum('counts', [1, 5, 10, 5, 1])).warnings).toContain('linear amplitude');
    expect(run('bandwidth', spectrum(null, [1, 5, 10, 5, 1]), { scale: 'watts' }).warnings).toBe('');
  });

  it('computes IP3 from linear levels by converting them', () => {
    const trace = spectrum('V', [0.001, 1, 1, 0.001]);
    const markers = (['IM3L', 'F1', 'F2', 'IM3U'] as const).map((label, i) => ({ id: i, label, trace: 'S', freq: i * 1000, amp: trace.data[i]!.amp }) as unknown as Marker);
    const result = run('ip3', trace, {}, markers);
    // 1 V = 13.01 dBm in 50 Ω, the products are 60 dB down: OIP3 = 13.01 + 30.
    expect(result.values['oip3_avg']).toBeCloseTo(43.01, 2);
    expect(result.unit).toBe('dBm');
    expect(result.warnings).toContain('converted to dBm');
  });

  it('gives noise PSD on dBV input and with no RBW', () => {
    const result = run('noise-psd', spectrum('dBV', Array<number>(101).fill(-100)));
    // −100 dBV = −86.99 dBm; RBW span/100 = 1 kHz, Gaussian noise bandwidth 1.064 kHz.
    expect(result.values['avg']).toBeCloseTo(-86.99 - 10 * Math.log10(1064), 2);
    expect(result.warnings).toContain('RBW not given');
    expect(result.warnings).toContain('50 Ω');
    expect(run('noise-psd', spectrum('dBm/Hz', [-150, -150])).values['avg']).toBeCloseTo(-150, 6);
  });

  it('integrates channel power wider than the trace and from a dBm trace', () => {
    const wide = run('channel-power', spectrum('dBm/Hz', [-60, -60], 1000), { bandwidthHz: 5000 });
    expect(wide.values['powerDbm']).toBeCloseTo(-30, 6);
    expect(wide.warnings).toContain('wider than the trace');
    const levels = run('channel-power', spectrum('dBm', [-60, -60], 1000), { rbwHz: 1000 });
    expect(levels.values['powerDbm']).toBeCloseTo(-60 - 10 * Math.log10(1.064), 6);
    expect(levels.warnings).toContain('not a density');
  });

  it('measures occupied bandwidth and harmonics without a unit', () => {
    expect(run('occupied-bandwidth', spectrum(null, hump)).warnings).toContain('no unit');
    expect(run('harmonics', spectrum('counts', Array.from({ length: 30 }, (_, i) => i === 10 ? 10 : i === 20 ? 3 : 0))).values['thd']).toBeCloseTo(30, 6);
  });

  it('keeps the warning with the copied result', () => {
    const view = describeNumbers('bandwidth', run('bandwidth', spectrum(null, hump)).outputs, { x: 'Hz', y: null });
    expect(view?.warnings).toHaveLength(1);
    expect(resultsText('Bandwidth', view)).toContain('Warning: Y has no unit');
  });

  it('averages a dB trace in linear power on request and says which it did', () => {
    const trace = spectrum('dBm', [0, -20]);
    const shown = run('range-stats', trace, { range: 'all' });
    const power = run('range-stats', trace, { range: 'all', average: 'power' });
    expect(shown.values['average']).toBeCloseTo(-10, 6);
    expect(power.values['average']).toBeCloseTo(10 * Math.log10(0.505), 6);
    expect(describeNumbers('range-stats', shown.outputs, { x: 'Hz', y: 'dBm' })?.rows.map(row => row.label)).toContain('Average of dB values');
    expect(describeNumbers('range-stats', power.outputs, { x: 'Hz', y: 'dBm' }, { average: 'power' })?.rows.map(row => row.label)).toContain('Power average');
    const smoothed = run('smooth', spectrum('dB', [0, -20, 0]), { window: 3, average: 'power' }).outputs.find(output => output.type === 'trace');
    expect(smoothed?.type === 'trace' && smoothed.trace.data[1]?.amp).toBeCloseTo(10 * Math.log10(2.01 / 3), 6);
  });

  it('assumes the other unit in trace math when one is missing', () => {
    expect(traceMathUnit('dBm', null, 'subtract')).toMatchObject({ unit: 'dB' });
    expect(traceMathUnit('V', '', 'multiply')).toMatchObject({ unit: 'V' });
    expect(traceMathUnit('V', '', 'add').warning).toContain('B has no unit: assumed V');
  });
});
