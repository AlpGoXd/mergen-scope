import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultFormValues } from '../../src/domain/plugin-form';
import { validateDeviceReading } from '../../src/domain/plugin-reading';
import { createSimulatedOscilloscopeDevice } from '../../src/plugins/builtin/simulated-oscilloscope';
import { createSimulatedSpectrumAnalyzerDevice } from '../../src/plugins/builtin/simulated-spectrum-analyzer';
import { BUILTIN_PLUGINS, DEFAULT_ENABLED_PLUGIN_IDS, enabledPlugins, findDevice } from '../../src/plugins/registry';
import type { DeviceContext, DeviceDefinition, DeviceReading, FormValues, SkippedReading } from '../../src/types/plugin';

/** A read that nobody stops. */
const RUN = { signal: new AbortController().signal };

type NoneDevice = Extract<DeviceDefinition, { transport: { kind: 'none' } }>;

function isNoneDevice(device: DeviceDefinition): device is NoneDevice {
  return device.transport.kind === 'none';
}

async function connect(device: DeviceDefinition, updates: Partial<Pick<DeviceContext, 'setSettings' | 'setProgress' | 'setPartialReading' | 'setReadouts' | 'signal'>> = {}) {
  if (!isNoneDevice(device)) throw new Error('Expected a simulated device with no transport.');
  return device.connect({
    link: null, signal: new AbortController().signal, appVersion: '0.7.0', has: () => false,
    log: vi.fn(), onFailure() {}, setProgress() {}, setReadouts() {}, setSettings() {}, setPanel() {}, setPartialReading() {},
    ...updates,
  });
}

async function read(device: DeviceDefinition, settings: FormValues = {}) {
  const session = await connect(device);
  const output = await session.read({ ...defaultFormValues(device.panel ?? {}), ...settings }, RUN);
  return checkedTraces(output);
}

function checkedTraces(output: DeviceReading | SkippedReading) {
  const checked = validateDeviceReading(output);
  if (output.kind !== 'traces' || !checked.ok || checked.reading.kind !== 'traces') throw new Error('Expected valid trace data.');
  for (const trace of output.traces) {
    expect(trace.y).toBeInstanceOf(Float32Array);
    expect(trace.x).toEqual({ start: expect.any(Number), step: expect.any(Number) });
  }
  return checked.reading.traces;
}

describe('simulated trace devices', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('registers both devices with their plugins off by default', () => {
    for (const id of ['simulated-spectrum-analyzer', 'simulated-oscilloscope']) {
      expect(findDevice(BUILTIN_PLUGINS, id)).toMatchObject({ note: 'Synthetic data, no hardware' });
      expect(findDevice(enabledPlugins(BUILTIN_PLUGINS, Object.fromEntries(DEFAULT_ENABLED_PLUGIN_IDS.map(id => [id, true]))), id)).toBeUndefined();
    }
  });

  it('generates a repeatable frequency sweep with a carrier, harmonics and an RBW-dependent noise floor', async () => {
    const device = createSimulatedSpectrumAnalyzerDevice(42);
    const [wide] = await read(device, { rbw: '100 kHz' });
    const [narrow] = await read(device, { rbw: '1 kHz' });
    expect(wide).toMatchObject({ id: 'spectrum', domain: 'frequency', yUnit: 'dBm' });
    expect(wide?.x[0]).toBe(50e6);
    expect(wide?.x[125]).toBe(75e6);
    expect(wide?.y[125]).toBe(-22);
    expect(wide?.y[500]).toBe(-49);
    expect(wide?.y[875]).toBe(-62);
    expect((wide?.y[0] ?? 0) - (narrow?.y[0] ?? 0)).toBeCloseTo(20, 4);
    const [repeat] = await read(device, { rbw: '100 kHz' });
    expect(repeat?.y).toEqual(wide?.y);
    const [clipped] = await read(device, { reference: -30 });
    expect(clipped?.y[125]).toBe(-30);
    const session = await connect(device);
    expect(await session.check?.({ start: 50e6, stop: 40e6, points: 10 })).toMatch(/greater than start/);
    expect(await session.check?.({ start: 50e6, stop: 60e6, points: 2.5 })).toMatch(/points/);
  });

  it('generates independent time channels for sine, square and PRBS', async () => {
    const device = createSimulatedOscilloscopeDevice(42);
    const settings = { sampleRate: 100e3, recordLength: 256, amplitude: 2, noise: 0 };
    const [first, second] = await read(device, settings);
    expect(first).toMatchObject({ id: 'ch1', domain: 'time', yUnit: 'V' });
    expect(second).toMatchObject({ id: 'ch2', domain: 'time', yUnit: 'V' });
    // Time zero is the trigger, in the middle of the record.
    expect(first?.x[0]).toBe(-128 / 100e3);
    expect(first?.x[128]).toBe(0);
    expect(first?.y[128]).toBe(0);
    expect(first?.y[129]).toBeGreaterThan(0);
    expect(second?.y[128]).toBe(2);
    for (const waveform of ['Square', 'PRBS']) {
      const [trace] = await read(device, { ...settings, waveform });
      expect(new Set(trace?.y)).toEqual(new Set([2, -2]));
      const noisy = { ...settings, waveform, noise: 0.1 };
      expect(await read(device, noisy)).toEqual(await read(createSimulatedOscilloscopeDevice(42), noisy));
    }
  });

  it('captures as many channels as asked for, sharing the point budget', async () => {
    const device = createSimulatedOscilloscopeDevice(42);
    const traces = await read(device, { channels: 64, recordLength: 1000, noise: 0 });
    expect(traces.map(trace => trace.id)).toEqual(Array.from({ length: 64 }, (_, i) => `ch${i + 1}`));
    // At time zero every channel stands at its own point of the signal.
    expect(new Set(traces.map(trace => `${trace.y[500]?.toFixed(4)} ${trace.y[501]?.toFixed(4)}`)).size).toBe(64);
    const session = await connect(device);
    const base = defaultFormValues(device.panel ?? {});
    expect(await session.check?.({ ...base, channels: 64, recordLength: 15_625 })).toBeNull();
    expect(await session.check?.({ ...base, channels: 64, recordLength: 15_626 })).toBe('Enter between 2 and 15,625 points per channel with 64 channels.');
    expect(await session.check?.({ ...base, channels: 65 })).toMatch(/between 1 and 64 channels/);
    expect(await session.check?.({ ...base, channels: 1, recordLength: 1_000_000 })).toBeNull();
  });

  it('moves time zero with the trigger position', async () => {
    const device = createSimulatedOscilloscopeDevice(42);
    const settings = { sampleRate: 100e3, recordLength: 256, noise: 0 };
    const at = async (trigger: number) => (await read(device, { ...settings, trigger }))[0];
    const [left, middle, right] = [await at(0), await at(50), await at(100)];
    expect(Object.is(left?.x[0], 0)).toBe(true);
    expect(middle?.x[128]).toBe(0);
    expect(right?.x[255]).toBe(0);
    // The signal stays put: time zero is the same rising edge wherever it sits.
    expect([left?.y[0], middle?.y[128], right?.y[255]]).toEqual([0, 0, 0]);
    expect(left?.y[1]).toBeCloseTo(middle?.y[129] ?? NaN, 6);
    await expect(read(device, { ...settings, trigger: 101 })).rejects.toThrow(/trigger position/);
  });

  it.each(['Sine', 'Square', 'PRBS'])('starts a %s capture where channel 1 crosses the trigger level', async (waveform) => {
    const settings = { sampleRate: 1e6, recordLength: 2048, noise: 0, waveform, amplitude: 1 };
    for (const [edge, level] of [['Rising', 0.5], ['Rising', -0.5], ['Falling', 0.5]] as const) {
      const [first] = await read(createSimulatedOscilloscopeDevice(7), { ...settings, edge, level });
      const at = first?.x.indexOf(0) ?? -1;
      expect(at).toBe(1024);
      const direction = edge === 'Rising' ? 1 : -1;
      expect(((first?.y[at - 1] ?? 0) - level) * direction).toBeLessThan(0);
      expect(((first?.y[at + 1] ?? 0) - level) * direction).toBeGreaterThan(0);
      if (waveform === 'Sine') expect(first?.y[at]).toBeCloseTo(level, 5);
    }
  });

  it('captures anyway when the level is outside the signal, starting somewhere else each time', async () => {
    const device = createSimulatedOscilloscopeDevice(7);
    const setReadouts = vi.fn();
    const session = await connect(device, { setReadouts });
    const settings = { ...defaultFormValues(device.panel ?? {}), noise: 0, level: 2 };
    const starts = [];
    for (let i = 0; i < 3; i += 1) starts.push(checkedTraces(await session.read(settings, RUN))[0]?.y[1024]);
    expect(new Set(starts).size).toBe(3);
    expect(setReadouts).toHaveBeenLastCalledWith({ triggered: 'Not found (Auto)' });
    await session.read({ ...settings, level: 0 }, RUN);
    expect(setReadouts).toHaveBeenLastCalledWith({ triggered: 'Found' });
  });

  it('draws a slow spectrum sweep while it is measured, with the same result as a fast one', async () => {
    const [fast] = await read(createSimulatedSpectrumAnalyzerDevice(42));
    vi.useFakeTimers();
    const device = createSimulatedSpectrumAnalyzerDevice(42);
    const partials: [number, number | undefined][] = [];
    const session = await connect(device, {
      setPartialReading: (reading, endX) => { partials.push([checkedTraces(reading)[0]?.y.length ?? 0, endX]); },
    });
    const slow = session.read({ ...defaultFormValues(device.panel ?? {}), sweepTime: 2 }, RUN);
    await vi.advanceTimersByTimeAsync(1000);
    expect(partials).toHaveLength(10);
    expect(partials.at(-1)).toEqual([501, 250e6]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(checkedTraces(await slow)[0]?.y).toEqual(fast?.y);
  });

  it('coerces RBW only when it exceeds the span and uses the coerced value in the reading', async () => {
    const device = createSimulatedSpectrumAnalyzerDevice();
    const setSettings = vi.fn();
    const session = await connect(device, { setSettings });
    const settings = { ...defaultFormValues(device.panel ?? {}), start: 70e6, stop: 70.05e6, rbw: '1 MHz' };
    expect(await session.read(settings, RUN)).toMatchObject({ meta: { 'Resolution bandwidth': '10 kHz' } });
    expect(setSettings).toHaveBeenCalledExactlyOnceWith({ rbw: '10 kHz' });
    await session.read({ ...settings, rbw: '10 kHz' }, RUN);
    expect(setSettings).toHaveBeenCalledOnce();
  });

  it('captures long records in real time and shows the points as they come in', async () => {
    const device = createSimulatedOscilloscopeDevice();
    const setProgress = vi.fn();
    const partials: { readonly points: number; readonly first: number | undefined; readonly endX: number | undefined }[] = [];
    const stop = new AbortController();
    const session = await connect(device, {
      setProgress,
      setPartialReading: (reading, endX) => {
        const [trace] = checkedTraces(reading);
        partials.push({ points: trace?.y.length ?? 0, first: trace?.x[0], endX });
      },
    });
    const defaults = defaultFormValues(device.panel ?? {});
    await session.read(defaults, RUN);
    expect(setProgress).not.toHaveBeenCalled();
    expect(partials).toEqual([]);

    vi.useFakeTimers();
    const settings = { ...defaults, sampleRate: 10e3, recordLength: 10_000 };
    const long = session.read(settings, RUN);
    await vi.advanceTimersByTimeAsync(900);
    expect(partials).toHaveLength(9);
    expect(partials[4]).toEqual({ points: 5000, first: -0.5, endX: expect.closeTo(0.4999, 9) });
    expect(setProgress).toHaveBeenLastCalledWith(0.9, 'Capturing');
    await vi.advanceTimersByTimeAsync(100);
    const [finished] = checkedTraces(await long);
    expect(finished?.y).toHaveLength(10_000);
    expect(partials).toHaveLength(9);

    const cancelled = expect(session.read(settings, { signal: stop.signal })).rejects.toThrow('Reading aborted.');
    await vi.advanceTimersByTimeAsync(150);
    stop.abort();
    await cancelled;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('accepts exactly one million scope samples and checks record lengths and sample rates', async () => {
    const device = createSimulatedOscilloscopeDevice();
    const traces = await read(device, { recordLength: 500_000, sampleRate: 1e9 });
    expect(traces.map(trace => trace.y.length)).toEqual([500_000, 500_000]);
    const session = await connect(device);
    expect(await session.check?.({ recordLength: 500_001, sampleRate: 1e6 })).toMatch(/per channel/);
    expect(await session.check?.({ recordLength: 64, sampleRate: 1 })).toMatch(/sample rate/i);
  });
});
