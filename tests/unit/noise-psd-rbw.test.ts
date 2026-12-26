import { describe, expect, it } from 'vitest';
import { describeInstance } from '../../src/domain/analysis/card-view';
import { computeInstance, createInstance } from '../../src/domain/analysis/instances';
import { rbwFromMeta } from '../../src/domain/analysis/noise-psd';
import { adaptDisplayTracesToLegacyTraces } from '../../src/domain/display-trace-adapter';
import { parseRSDat } from '../../src/domain/parsers/rs-dat';
import type { ParameterValue } from '../../src/types/registry-contract';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

// 1 kHz sweep step: unrelated to the RBW.
const data = [{ freq: 0, amp: -60 }, { freq: 1000, amp: -60 }, { freq: 2000, amp: -60 }];

function run(trace: Trace, params: Record<string, ParameterValue> = { filter: 'flattop' }) {
  const instance = createInstance('a', 'noise-psd', { traceId: trace.id }, params);
  if (!instance) throw new Error('missing instance');
  return computeInstance(instance, { traces: [trace] });
}

function values(result: ReturnType<typeof run>) {
  const numbers = result.outputs?.find(output => output.type === 'numbers');
  if (numbers?.type !== 'numbers') throw new Error(result.reason ?? 'no numbers');
  return numbers.values;
}

function parsedTrace(rbwLine: string): Trace {
  const file = parseRSDat(['Type;FSVA3044;', rbwLine, 'Trace;1;', 'Values;2;', '0;-60', '1000;-60'].join('\n'), 'a.dat');
  const [trace] = adaptDisplayTracesToLegacyTraces(file.datasets ?? [], file.displayTraces ?? [], { id: 'f', fileName: 'a.dat', meta: file.meta, traces: [] });
  if (!trace) throw new Error('no trace');
  return trace;
}

describe('Noise PSD resolution bandwidth', () => {
  it('assumes span / 100 and says so, never the point spacing silently', () => {
    const result = run(makeTestTrace({ data }));
    expect(values(result)['rbw']).toBe(20);
    expect(result.outputs?.some(output => output.type === 'warning' && output.text.startsWith('RBW not given'))).toBe(true);
  });
  it('uses the typed RBW', () => {
    expect(values(run(makeTestTrace({ data }), { filter: 'flattop', rbwHz: 100_000 }))).toMatchObject({ avg: -110, rbw: 100_000 });
  });
  it('reads the RBW from an R&S header, and a typed one replaces it', () => {
    const trace = parsedTrace('RBW;3.000000;kHz');
    expect(values(run(trace))['rbw']).toBe(3000);
    expect(values(run(trace))['avg']).toBeCloseTo(-60 - 10 * Math.log10(3000));
    expect(values(run(trace, { filter: 'flattop', rbwHz: 100 }))['rbw']).toBe(100);
    expect(values(run(parsedTrace('VBW;1000;Hz')))['rbw']).toBe(10);
  });
  it('ignores header values that are not a positive frequency', () => {
    for (const entry of [{ value: 0, unit: 'Hz' }, { value: 3, unit: '' }, { value: 3, unit: 's' }]) expect(rbwFromMeta({ RBW: entry })).toBeUndefined();
  });
  it('warns for input that is not dBm power levels', () => {
    for (const [y, warning] of [['dBm/Hz', 'already a density'], ['dB', 'relative'], ['V', 'converted to dBm'], [null, 'Y has no unit']] as const) {
      const outputs = run(makeTestTrace({ data, units: { x: 'Hz', y }, rbwHz: 1000 })).outputs ?? [];
      expect(outputs.map(output => output.type === 'warning' ? output.text : '').join(' '), String(y)).toContain(warning);
    }
  });
  it('labels the levels as dBm/Hz', () => {
    const trace = makeTestTrace({ data, rbwHz: 1000 });
    const instance = createInstance('a', 'noise-psd', { traceId: trace.id });
    if (!instance) throw new Error('missing instance');
    const rows = describeInstance(instance, computeInstance(instance, { traces: [trace] }), { x: 'Hz', y: 'dBm' }).numbers?.rows ?? [];
    expect(rows.slice(0, 3).every(row => row.value.endsWith('dBm/Hz'))).toBe(true);
    expect(rows[3]?.value).toContain('kHz');
  });
  it('loads a card saved without the RBW parameter', () => {
    const trace = makeTestTrace({ data, rbwHz: 1000 });
    const instance = createInstance('a', 'noise-psd', { traceId: trace.id });
    if (!instance) throw new Error('missing instance');
    expect(computeInstance({ ...instance, params: { filter: 'flattop' } }, { traces: [trace] }).outputs).toBeDefined();
  });
});
