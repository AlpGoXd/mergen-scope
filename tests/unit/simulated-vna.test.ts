import { describe, expect, it, vi } from 'vitest';
import { defaultFormValues } from '../../src/domain/plugin-form';
import { validateDeviceReading } from '../../src/domain/plugin-reading';
import { createSimulatedVnaDevice, createSimulatedVnaPlugin } from '../../src/plugins/builtin/simulated-vna';
import { BUILTIN_PLUGIN_IDS, BUILTIN_PLUGINS, findDevice, listDevices } from '../../src/plugins/registry';
import type { DeviceContext, DeviceDefinition, DeviceSession } from '../../src/types/plugin';

/** A read that nobody stops. */
const RUN = { signal: new AbortController().signal };

type NoneDevice = Extract<DeviceDefinition, { readonly transport: { readonly kind: 'none' } }>;

function isNoneDevice(device: DeviceDefinition): device is NoneDevice {
  return device.transport.kind === 'none';
}

function getSimulatedDevice(options?: { readonly seed?: number; readonly sweepMs?: number }): NoneDevice {
  const device = createSimulatedVnaDevice(options);
  if (!isNoneDevice(device)) {
    throw new Error('Expected Simulated VNA to use transport kind none.');
  }
  return device;
}

async function connectSimulated(
  options?: { readonly seed?: number; readonly sweepMs?: number },
  signal = new AbortController().signal,
): Promise<{ readonly device: NoneDevice; readonly session: DeviceSession; readonly logs: string[] }> {
  const device = getSimulatedDevice(options);
  const logs: string[] = [];
  const ctx: DeviceContext<null> = {
    link: null,
    signal,
    settings: {},
    appVersion: '0.7.0',
    has: () => false,
    setProgress() {},
    onFailure() {},
    setReadouts() {},
    setSettings() {},
    setPanel() {},
    setPartialReading() {},
    log: (msg) => {
      logs.push(msg);
    },
  };
  const session = await device.connect(ctx);
  return { device, session, logs };
}

describe('Built-in plugin registry', () => {
  it('registers simulated-vna in BUILTIN_PLUGINS and exposes listDevices/findDevice', () => {
    expect(BUILTIN_PLUGIN_IDS).toEqual(BUILTIN_PLUGINS.map(({ id }) => id));
    const devices = listDevices(BUILTIN_PLUGINS);
    expect(devices.some((d) => d.id === 'simulated-vna')).toBe(true);
    const found = findDevice(BUILTIN_PLUGINS, 'simulated-vna');
    expect(found?.name).toBe('Simulated VNA');
    expect(findDevice(BUILTIN_PLUGINS, 'unknown-device')).toBeUndefined();

    const customPlugin = createSimulatedVnaPlugin({ seed: 42, sweepMs: 0 });
    expect(findDevice([customPlugin], 'simulated-vna')?.id).toBe('simulated-vna');
  });
});

describe('Simulated VNA plugin (Section 7 #9)', () => {
  it('produces bit-identical sweeps for the same seed and distinct noise for different seeds', async () => {
    const { device: d1, session: s1a } = await connectSimulated({ seed: 123, sweepMs: 0 });
    const { session: s1b } = await connectSimulated({ seed: 123, sweepMs: 0 });
    const { session: s2 } = await connectSimulated({ seed: 456, sweepMs: 0 });

    const defaults = defaultFormValues(d1.panel ?? {});
    const a1 = await s1a.read(defaults, RUN);
    const b1 = await s1b.read(defaults, RUN);
    const a2 = await s1a.read(defaults, RUN);
    const b2 = await s1b.read(defaults, RUN);
    const c1 = await s2.read(defaults, RUN);

    expect(a1).toEqual(b1);
    expect(a2).toEqual(b2);
    expect(a1).not.toEqual(c1);

    await s1a.close();
    await s1b.close();
    await s2.close();
  });

  it('passes validateDeviceReading, identifies as Simulated VNA, marks simulated meta, and obeys |S11|^2 + |S21|^2 ≈ 0.94', async () => {
    const { device, session } = await connectSimulated({ seed: 7, sweepMs: 0 });
    const identity = await session.identify();
    expect(identity.model).toBe('Simulated VNA');

    const reading = await session.read(defaultFormValues(device.panel ?? {}), RUN);
    const validated = validateDeviceReading(reading);
    expect(validated.ok).toBe(true);

    expect(reading.network.name).toBe('Simulated VNA');
    expect(reading.network.ports).toBe(2);
    expect(reading.network.meta?.['Simulated']).toBe('true');
    expect(String(reading.network.meta?.['Source'])).toMatch(/Simulated VNA/i);

    const s11 = reading.network.s['S11'];
    const s21 = reading.network.s['S21'];
    if (!s11 || !s21) throw new Error('Expected S11 and S21');

    let sumPower = 0;
    for (let i = 0; i < reading.network.freqHz.length; i++) {
      const p11 = (s11.re[i] ?? 0) ** 2 + (s11.im[i] ?? 0) ** 2;
      const p21 = (s21.re[i] ?? 0) ** 2 + (s21.im[i] ?? 0) ** 2;
      const total = p11 + p21;
      expect(total).toBeGreaterThan(0.92);
      expect(total).toBeLessThan(0.96);
      sumPower += total;
    }
    const meanPower = sumPower / reading.network.freqHz.length;
    expect(meanPower).toBeCloseTo(0.97 * 0.97, 2);

    // Peak transmission occurs near 1 GHz
    const mags21 = s21.re.map((re, i) => Math.hypot(re, s21.im[i] ?? 0));
    const maxIdx = mags21.reduce((best, val, idx) => (val > (mags21[best] ?? -1) ? idx : best), 0);
    const peakFreq = reading.network.freqHz[maxIdx] ?? 0;
    expect(peakFreq).toBeGreaterThan(960e6);
    expect(peakFreq).toBeLessThan(1040e6);

    await session.close();
  });

  it('drifts the centre frequency by ~±1% over 50 sweeps driven by sweep count, not clock', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const { session } = await connectSimulated({ seed: 1, sweepMs: 0 });
      const settings = { start: 900e6, stop: 1100e6, points: '1001', measure: 'S11 + S21' };

      const centerFreqs: number[] = [];
      const halfPowerMag = 0.97 / Math.SQRT2;
      for (let k = 0; k < 50; k++) {
        // System clock stays frozen while sweep counter advances
        const r = await session.read(settings, RUN);
        const s21 = r.network.s['S21'];
        if (!s21) throw new Error('Expected S21');
        // Estimate passband centre as midpoint of lower and upper -3 dB edges (steep slope, immune to cubic-zero noise)
        const freqs = r.network.freqHz;
        const mags = s21.re.map((re, i) => Math.hypot(re, s21.im[i] ?? 0));
        const inBand = freqs.filter((_, i) => (mags[i] ?? 0) >= halfPowerMag);
        const low = inBand[0] ?? 0;
        const high = inBand[inBand.length - 1] ?? 0;
        centerFreqs.push((low + high) / 2);
      }

      // Sweep index 0: f0 = 1.000 GHz
      expect(centerFreqs[0]).toBeGreaterThan(998e6);
      expect(centerFreqs[0]).toBeLessThan(1002e6);
      // Sweep index 12 (quarter period): f0 ≈ 1.010 GHz (+1%)
      expect(centerFreqs[12]).toBeGreaterThan(1008e6);
      expect(centerFreqs[12]).toBeLessThan(1012e6);
      // Sweep index 37 (three-quarter period): f0 ≈ 0.990 GHz (-1%)
      expect(centerFreqs[37]).toBeGreaterThan(988e6);
      expect(centerFreqs[37]).toBeLessThan(992e6);

      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks stop <= start and non-positive start in session.check() with clear messages', async () => {
    const { session } = await connectSimulated({ seed: 1, sweepMs: 0 });
    expect(session.check?.({ start: 800e6, stop: 1200e6, points: '201', measure: 'All', noise: -70, drift: true })).toBeNull();
    expect(session.check?.({ start: 1e9, stop: 1e9, points: '201', measure: 'All' })).toMatch(/greater than start/i);
    expect(session.check?.({ start: 1.2e9, stop: 0.8e9, points: '201', measure: 'All' })).toMatch(/greater than start/i);
    expect(session.check?.({ start: 0, stop: 1e9, points: '201', measure: 'All' })).toMatch(/positive/i);
    expect(session.check?.({ start: -100, stop: 1e9, points: '201', measure: 'All' })).toMatch(/positive/i);
    await session.close();
  });

  it('aborts immediately when AbortSignal fires even with sweepMs > 0', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const { device, session } = await connectSimulated({ seed: 1, sweepMs: 1000 }, controller.signal);

      const pending = session.read(defaultFormValues(device.panel ?? {}), { signal: controller.signal });
      controller.abort();
      await expect(pending).rejects.toThrow(/abort/i);

      // Already-aborted signal rejects immediately
      await expect(session.read(defaultFormValues(device.panel ?? {}), RUN)).rejects.toThrow(/abort/i);
      await session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws a slow sweep while it is measured and moves the drift on only when it finishes', async () => {
    const { device, session: fast } = await connectSimulated({ seed: 3, sweepMs: 0 });
    const settings = { ...defaultFormValues(device.panel ?? {}), sweepTime: 1 };
    const expected = [await fast.read(settings, RUN), await fast.read(settings, RUN)];
    vi.useFakeTimers();
    try {
      const partials: [number, number | undefined][] = [];
      const setProgress = vi.fn();
      const session = await getSimulatedDevice({ seed: 3 }).connect({
        link: null, signal: new AbortController().signal, settings: {}, appVersion: '0.7.0', has: () => true, log() {},
        onFailure() {}, setReadouts() {}, setSettings() {}, setPanel() {}, setProgress,
        setPartialReading: (reading, endX) => {
          const checked = validateDeviceReading(reading);
          if (!checked.ok || checked.reading.kind !== 'network') throw new Error('Expected a valid network.');
          expect(Object.keys(checked.reading.network.s).sort()).toEqual(['S11', 'S12', 'S21', 'S22']);
          partials.push([checked.reading.network.freqHz.length, endX]);
        },
      });
      for (const result of expected) {
        const sweep = session.read(settings, RUN);
        await vi.advanceTimersByTimeAsync(1000);
        expect(await sweep).toEqual(result);
      }
      expect(partials).toHaveLength(18);
      expect(partials[4]).toEqual([101, 1200e6]);
      expect(setProgress).toHaveBeenLastCalledWith(expect.closeTo(0.9, 2), 'Sweeping');
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits only S11 and S21 for "S11 + S21" and all 4 cells for "All"', async () => {
    const { session } = await connectSimulated({ seed: 1, sweepMs: 0 });

    const twoParam = await session.read({ start: 800e6, stop: 1200e6, points: '101', measure: 'S11 + S21' }, RUN);
    expect(Object.keys(twoParam.network.s).sort()).toEqual(['S11', 'S21']);
    expect(twoParam.network.freqHz).toHaveLength(101);

    const fourParam = await session.read({ start: 800e6, stop: 1200e6, points: '401', measure: 'All' }, RUN);
    expect(Object.keys(fourParam.network.s).sort()).toEqual(['S11', 'S12', 'S21', 'S22']);
    expect(fourParam.network.freqHz).toHaveLength(401);

    await session.close();
  });

  it('exposes note, noise/drift/restart panel fields, and omits Sweep from metadata', async () => {
    const { device, session } = await connectSimulated({ seed: 5, sweepMs: 0 });
    expect(device.note).toBe('Synthetic data, no hardware');
    expect(device.panel?.['noise']).toEqual({
      kind: 'number',
      title: 'Noise floor',
      help: expect.any(String),
      unit: 'dB',
      defaultValue: -70,
      min: -120,
      max: -40,
      integer: true,
    });
    expect(device.panel?.['drift']).toEqual({
      kind: 'boolean',
      title: 'Drift',
      help: expect.any(String),
      defaultValue: true,
    });
    expect(device.panel?.['restart']).toEqual({
      kind: 'action',
      title: 'Restart drift',
      help: expect.any(String),
    });

    const r1 = await session.read(defaultFormValues(device.panel ?? {}), RUN);
    const r2 = await session.read(defaultFormValues(device.panel ?? {}), RUN);
    expect(r1.network.meta?.['Sweep']).toBeUndefined();
    expect(r2.network.meta?.['Sweep']).toBeUndefined();
    expect(r1.network.meta).toEqual({
      Source: 'Simulated VNA (synthetic filter model)',
      Simulated: 'true',
      'Temperature (\u00b0C)': 23,
    });

    await session.close();
  });

  it('publishes temperature and sweep-count readouts that follow the drift model', async () => {
    const device = getSimulatedDevice({ seed: 5, sweepMs: 0 });
    expect(device.panel?.['temperature']).toMatchObject({ kind: 'readout', title: 'Temperature', unit: '\u00b0C' });
    expect(device.panel?.['sweeps']).toMatchObject({ kind: 'readout', title: 'Sweeps' });
    expect(defaultFormValues(device.panel ?? {})).not.toHaveProperty('temperature');
    const updates: unknown[] = [];
    const session = await device.connect({
      link: null,
      signal: new AbortController().signal,
      log: () => undefined,
      setReadouts: (values) => { updates.push(values); },
    });
    await session.identify();
    expect(updates.at(-1)).toEqual({ temperature: 23, sweeps: 0 });
    const settings = defaultFormValues(device.panel ?? {});
    await session.read(settings, RUN);
    expect(updates.at(-1)).toEqual({ temperature: 23, sweeps: 1 });
    const second = await session.read(settings, RUN);
    expect(updates.at(-1)).toEqual({ temperature: 23.2, sweeps: 2 });
    expect(second.network.meta?.['Temperature (\u00b0C)']).toBe(23.2);
    await session.action?.('restart', settings);
    expect(updates.at(-1)).toEqual({ temperature: 23, sweeps: 2 });
    await session.close();
  });

  it('scales noise standard deviation as 10^(noise / 20) and stays deterministic for same seed and settings', async () => {
    const { device, session: sLowA } = await connectSimulated({ seed: 99, sweepMs: 0 });
    const { session: sLowB } = await connectSimulated({ seed: 99, sweepMs: 0 });
    const { session: sHigh } = await connectSimulated({ seed: 99, sweepMs: 0 });

    const base = defaultFormValues(device.panel ?? {});
    const lowSettings = { ...base, points: '1001', noise: -120, drift: false };
    const highSettings = { ...base, points: '1001', noise: -40, drift: false };

    const lowA = await sLowA.read(lowSettings, RUN);
    const lowB = await sLowB.read(lowSettings, RUN);
    const high = await sHigh.read(highSettings, RUN);

    expect(lowA).toEqual(lowB);

    const s21Low = lowA.network.s['S21'];
    const s21High = high.network.s['S21'];
    if (!s21Low || !s21High) throw new Error('Expected S21');

    // Difference at each point equals (10^(-40/20) - 10^(-120/20)) * gaussian
    let sumSq = 0;
    const count = s21Low.re.length * 2;
    for (let i = 0; i < s21Low.re.length; i++) {
      const dRe = (s21High.re[i] ?? 0) - (s21Low.re[i] ?? 0);
      const dIm = (s21High.im[i] ?? 0) - (s21Low.im[i] ?? 0);
      sumSq += dRe * dRe + dIm * dIm;
    }
    const rmsDiff = Math.sqrt(sumSq / count);
    const expectedSigma = Math.pow(10, -40 / 20) - Math.pow(10, -120 / 20);
    expect(rmsDiff).toBeGreaterThan(expectedSigma * 0.85);
    expect(rmsDiff).toBeLessThan(expectedSigma * 1.15);

    await sLowA.close();
    await sLowB.close();
    await sHigh.close();
  });

  it('holds center frequency when drift is off and resets to 1 GHz on restart action', async () => {
    const estimateCenterHz = (reading: Awaited<ReturnType<DeviceSession['read']>>): number => {
      const s21 = reading.network.s['S21'];
      if (!s21) throw new Error('Expected S21');
      const halfPowerMag = 0.97 / Math.SQRT2;
      const freqs = reading.network.freqHz;
      const mags = s21.re.map((re, i) => Math.hypot(re, s21.im[i] ?? 0));
      const inBand = freqs.filter((_, i) => (mags[i] ?? 0) >= halfPowerMag);
      return ((inBand[0] ?? 0) + (inBand[inBand.length - 1] ?? 0)) / 2;
    };

    const { session } = await connectSimulated({ seed: 1, sweepMs: 0 });
    const baseSettings = { start: 900e6, stop: 1100e6, points: '1001', measure: 'S11 + S21', noise: -90 };

    // Advance 13 sweeps with drift on (index 12 is peak +1% at ~1.010 GHz)
    let driftedCenter = 0;
    for (let k = 0; k <= 12; k++) {
      driftedCenter = estimateCenterHz(await session.read({ ...baseSettings, drift: true }, RUN));
    }
    expect(driftedCenter).toBeGreaterThan(1008e6);
    expect(driftedCenter).toBeLessThan(1012e6);

    // Turning drift off holds center frequency at ~1.010 GHz across multiple sweeps
    for (let k = 0; k < 5; k++) {
      const heldCenter = estimateCenterHz(await session.read({ ...baseSettings, drift: false }, RUN));
      expect(heldCenter).toBeGreaterThan(1008e6);
      expect(heldCenter).toBeLessThan(1012e6);
    }

    // Restart action resets center frequency back to 1.000 GHz even while drift remains off
    await session.action?.('restart', { ...baseSettings, drift: false });
    const resetCenter = estimateCenterHz(await session.read({ ...baseSettings, drift: false }, RUN));
    expect(resetCenter).toBeGreaterThan(998e6);
    expect(resetCenter).toBeLessThan(1002e6);

    await session.close();
  });
});
