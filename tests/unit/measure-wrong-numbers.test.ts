// Each case printed a wrong number before; see the audit of the measurement tools.
import { describe, expect, it } from 'vitest';
import { computeFft } from '../../src/domain/analysis/fft';
import { measureTones } from '../../src/domain/analysis/tone-metrics';
import { measureWaveform } from '../../src/domain/analysis/waveform';
import { findThresholdCrossings } from '../../src/domain/analysis/threshold';
import { buildPeakSpurTable } from '../../src/domain/analysis/range-stats';
import { bandwidthTool } from '../../src/domain/analysis/tools/bandwidth';
import { channelPowerTool } from '../../src/domain/analysis/tools/channel-power';
import { ip3Tool } from '../../src/domain/analysis/tools/ip3';
import { describeNumbers } from '../../src/domain/analysis/card-view';
import { buildExtrema } from '../../src/domain/markers';
import { searchTarget } from '../../src/domain/default-trace';
import { calcIP3 } from '../../src/domain/analysis/ip3';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/aggregate-workspace-store';
import { makeTestTrace } from './helpers';

const points = (amps: readonly number[]) => amps.map((amp, freq) => ({ freq, amp }));

function tones(cycles: number, window: 'hann' | 'flattop' | 'blackman-harris') {
  const data = Array.from({ length: 4096 }, (_, i) => ({ freq: i / 4096, amp: Math.sin(2 * Math.PI * cycles * i / 4096 + 0.4) + 0.01 * Math.sin(4 * Math.PI * cycles * i / 4096) + 1e-5 * Math.sin(i * i * 0.7) }));
  const out = computeFft(data, { window, points: 'auto', scale: 'dbv' });
  if (!out.ok) throw new Error('no spectrum');
  const x = out.result;
  return measureTones({ freqs: x.spectrum.map(p => p.freq), power: x.power, fft: { enbw: x.facts.enbw, lobe: x.facts.lobe, sampleRate: x.sampleRate, binHz: x.binHz } }, { harmonics: 5 })!;
}

/** 1 MHz square wave with 40 ns edges and Gaussian noise. */
function noisySquare(sigma: number) {
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed + 1) / 2147483649; };
  return Array.from({ length: 20000 }, (_, i) => {
    const p = i % 1000;
    const level = p < 50 ? p / 50 : p < 500 ? 1 : p < 550 ? 1 - (p - 500) / 50 : 0;
    return { freq: i * 1e-9, amp: level + sigma * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()) };
  });
}

describe('wrong measurements', () => {
  it('keeps marker values in step with a recomputed trace', () => {
    const trace = makeTestTrace({ id: 'a', name: 'a', fileId: 'f', units: { x: 'Hz', y: 'dBm' }, data: points([-50, -50, 0, -50]) });
    type Command = Parameters<typeof workspaceEngineReducer>[1] extends infer A ? A extends { type: 'change'; command: infer C } ? C : never : never;
    const change = (engine: ReturnType<typeof initialWorkspaceEngine>, command: Command) => workspaceEngineReducer(engine, { type: 'change', command });
    let engine = change(initialWorkspaceEngine(), { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: { id: 'f', fileName: 'f.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } } } });
    engine = { ...engine, present: { ...engine.present, files: { ...engine.present.files, files: engine.present.files.files.map(file => ({ ...file, traces: [trace], datasets: [], displayTraces: [] })) } } };
    engine = change(engine, { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'offset-scale', source: { traceId: 'a' }, params: { offset: 0, scale: 1 } } } });
    engine = change(engine, { slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: 'analysis-1' } } });
    engine = change(engine, { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace: engine.present.traces.derivedTraces[0]!, targetFreq: 2 } } });
    engine = change(engine, { slice: 'analysis', action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { offset: 20 } } } });
    expect(engine.present.markers.markers[0]?.amp).toBe(20);
  });

  it('lists every crossing of a 10 GHz sine', () => {
    const sine = Array.from({ length: 2001 }, (_, i) => ({ freq: i * 1e-12, amp: Math.sin(2 * Math.PI * 10e9 * i * 1e-12 + 0.3) }));
    expect(findThresholdCrossings(sine, 0)).toHaveLength(40);
  });

  it('searches the Trace: choice or the marker trace, and never moves a marker of another trace', () => {
    const a = makeTestTrace({ name: 'a' }), b = makeTestTrace({ name: 'b' });
    const markers = [{ trace: 'b' }];
    expect(searchTarget([a, b], markers, 0, '__auto__', [a, b], a)).toEqual({ trace: b, markerIdx: 0 });
    expect(searchTarget([a, b], markers, 0, 'a', [a, b], b)).toEqual({ trace: a, markerIdx: -1 });
    expect(searchTarget([a, b], markers, -1, '__auto__', [a, b], a)).toEqual({ trace: a, markerIdx: -1 });
  });

  it('gives no THD when a harmonic cannot be separated from the fundamental', () => {
    for (const [cycles, window] of [[3, 'hann'], [4, 'flattop'], [5, 'blackman-harris']] as const) {
      const m = tones(cycles, window);
      expect(m.unseparable).toBe(2);
      expect([m.thd, m.sfdr, m.sinad]).toEqual([NaN, NaN, null]);
    }
    const m = tones(20, 'hann');
    expect(m.unseparable).toBeNull();
    expect(m.thd).toBeCloseTo(1, 2);
  });

  it('finds the levels of a noisy square wave, and drops the readings noise decides', () => {
    const quiet = measureWaveform(noisySquare(0.012))!;
    expect(quiet.riseTime! * 1e9).toBeCloseTo(40, 0);
    expect(quiet.overshoot).toBeNull();
    const noisy = measureWaveform(noisySquare(0.06))!;
    expect(noisy.top).toBeCloseTo(1, 1);
    expect(noisy.base).toBeCloseTo(0, 1);
    expect([noisy.riseTime, noisy.fallTime, noisy.overshoot]).toEqual([null, null, null]);
    expect(noisy.frequency! / 1e6).toBeCloseTo(1, 2);
    expect(measureWaveform(noisySquare(0.3))!.frequency).toBeNull();
  });

  it('shows IP3 in the trace unit and refuses linear data', () => {
    const view = describeNumbers('ip3', [{ type: 'numbers', values: { ...calcIP3(1, 60, 2, 60, 20, 20) } }], { x: 'Hz', y: 'dBµV' });
    expect(view?.result?.unit).toBe('dBuV');
    expect(ip3Tool.appliesTo(makeTestTrace({ units: { x: 'Hz', y: 'V' } })).allowed).toBe(false);
  });

  it('applies the 3 dB drop to linear data as a ratio', () => {
    const data = Array.from({ length: 401 }, (_, f) => ({ freq: f, amp: 10 / Math.sqrt(1 + ((f - 200) / 20) ** 2) }));
    const out = bandwidthTool.compute({ traces: [makeTestTrace({ units: { x: 'Hz', y: 'V' }, data })] }, { drop: 3 })[0];
    expect(out?.type === 'numbers' && out.values['bandwidth']).toBeCloseTo(39.9, 1);
    expect(bandwidthTool.appliesTo(makeTestTrace({ units: { x: 'Hz', y: 'unitless' } })).allowed).toBe(false);
  });

  it('integrates a channel to its edges and refuses one wider than the trace', () => {
    const data = Array.from({ length: 101 }, (_, i) => ({ freq: 1e6 + i * 1000, amp: -100 }));
    const trace = makeTestTrace({ units: { x: 'Hz', y: 'dBm/Hz' }, data });
    for (const bandwidthHz of [500, 3000, 10500]) {
      const out = channelPowerTool.compute({ traces: [trace] }, { bandwidthHz })[0];
      expect(out?.type === 'numbers' && out.values['powerDbm']).toBeCloseTo(-100 + 10 * Math.log10(bandwidthHz), 6);
    }
    expect(channelPowerTool.appliesToInputs?.({ traces: [trace] }, { bandwidthHz: 2e5 }).allowed).toBe(false);
  });

  it('lists a flat top once and no shoulder', () => {
    expect(buildPeakSpurTable(points([0, 5, 5, 10, 0, 0])).map(row => row.freq)).toEqual([3]);
    expect(buildPeakSpurTable(points([0, 7, 7, 7, 0])).map(row => row.freq)).toEqual([1]);
    expect(buildExtrema(points([0, 7, 7, 7, 0]), 'max').map(p => p.freq)).toEqual([1]);
    expect(buildExtrema(points([9, 3, 3, 1, 9]), 'min').map(p => p.freq)).toEqual([3]);
  });
});
