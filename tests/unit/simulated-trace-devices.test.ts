import { describe, expect, it, vi } from 'vitest';
import { defaultFormValues } from '../../src/domain/plugin-form';
import { validateDeviceReading } from '../../src/domain/plugin-reading';
import { createSimulatedOscilloscopeDevice } from '../../src/plugins/builtin/simulated-oscilloscope';
import { createSimulatedSpectrumAnalyzerDevice } from '../../src/plugins/builtin/simulated-spectrum-analyzer';
import { BUILTIN_PLUGINS, DEFAULT_ENABLED_PLUGIN_IDS, enabledPlugins, findDevice } from '../../src/plugins/registry';
import type { DeviceContext, DeviceDefinition, DeviceReading, FormValues } from '../../src/types/plugin';

type NoneDevice = Extract<DeviceDefinition, { transport: { kind: 'none' } }>;

function isNoneDevice(device: DeviceDefinition): device is NoneDevice {
  return device.transport.kind === 'none';
}

async function connect(device: DeviceDefinition, updates: Partial<Pick<DeviceContext, 'setSettings' | 'setProgress'>> = {}) {
  if (!isNoneDevice(device)) throw new Error('Expected a simulated device with no transport.');
  return device.connect({
    link: null, signal: new AbortController().signal, appVersion: '0.7.0', has: () => false,
    log: vi.fn(), onFailure() {}, setProgress() {}, setReadouts() {}, setSettings() {}, setPanel() {},
    ...updates,
  });
}

async function read(device: DeviceDefinition, settings: FormValues = {}) {
  const session = await connect(device);
  const output = await session.read({ ...defaultFormValues(device.panel ?? {}), ...settings });
  return checkedTraces(output);
}

function checkedTraces(output: DeviceReading) {
  const checked = validateDeviceReading(output);
  if (output.kind !== 'traces' || !checked.ok || checked.reading.kind !== 'traces') throw new Error('Expected valid trace data.');
  for (const trace of output.traces) {
    expect(trace.y).toBeInstanceOf(Float32Array);
    expect(trace.x).toEqual({ start: expect.any(Number), step: expect.any(Number) });
  }
  return checked.reading.traces;
}

describe('simulated trace devices', () => {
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
    expect(first?.x[1]).toBe(1 / 100e3);
    expect(first?.y[0]).toBe(0);
    expect(second?.y[0]).toBe(2);
    for (const waveform of ['Square', 'PRBS']) {
      const [trace] = await read(device, { ...settings, waveform });
      expect(new Set(trace?.y)).toEqual(new Set([2, -2]));
      const noisy = { ...settings, waveform, noise: 0.1 };
      expect(await read(device, noisy)).toEqual(await read(createSimulatedOscilloscopeDevice(42), noisy));
    }
  });

  it('coerces RBW only when it exceeds the span and uses the coerced value in the reading', async () => {
    const device = createSimulatedSpectrumAnalyzerDevice();
    const setSettings = vi.fn();
    const session = await connect(device, { setSettings });
    const settings = { ...defaultFormValues(device.panel ?? {}), start: 70e6, stop: 70.05e6, rbw: '1 MHz' };
    expect(await session.read(settings)).toMatchObject({ meta: { 'Resolution bandwidth': '10 kHz' } });
    expect(setSettings).toHaveBeenCalledExactlyOnceWith({ rbw: '10 kHz' });
    await session.read({ ...settings, rbw: '10 kHz' });
    expect(setSettings).toHaveBeenCalledOnce();
  });

  it('reports progress for long records only', async () => {
    const device = createSimulatedOscilloscopeDevice();
    const setProgress = vi.fn();
    const session = await connect(device, { setProgress });
    const defaults = defaultFormValues(device.panel ?? {});
    await session.read(defaults);
    expect(setProgress).not.toHaveBeenCalled();
    await session.read({ ...defaults, recordLength: 65_536 });
    expect(setProgress.mock.calls).toEqual([[0, 'Acquiring waveform'], [0.5, 'Acquiring waveform']]);
  });

  it('accepts exactly one million scope samples and checks record lengths and sample rates', async () => {
    const device = createSimulatedOscilloscopeDevice();
    const traces = await read(device, { recordLength: 500_000 });
    expect(traces.map(trace => trace.y.length)).toEqual([500_000, 500_000]);
    const session = await connect(device);
    expect(await session.check?.({ recordLength: 500_001, sampleRate: 1e6 })).toMatch(/per channel/);
    expect(await session.check?.({ recordLength: 64, sampleRate: 1 })).toMatch(/sample rate/i);
  });
});
