import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeviceRunner } from '../../src/domain/device-runner';
import type { DeviceStatus } from '../../src/domain/device-runner';
import type { DeviceContext, DeviceReading, DeviceSession, FormSchema } from '../../src/types/plugin';

const gain = { kind: 'number', title: 'Gain', defaultValue: 1, min: 0, max: 10 } as const;
const panel = {
  gain,
  offset: { ...gain, title: 'Offset' },
  mode: { kind: 'choice', title: 'Mode', options: ['AC', 'DC'], defaultValue: 'AC' },
  old: { kind: 'readout', title: 'Old readout' },
  run: { kind: 'action', title: 'Run' },
} satisfies FormSchema;
const sample: DeviceReading = { kind: 'traces', name: 'Bench', traces: [{
  id: 'ch1', name: 'Channel 1', domain: 'time', x: { start: 0, step: 1 }, y: [1, 2], yUnit: 'V',
}] };

const liveRunners: ReturnType<typeof createDeviceRunner>[] = [];
afterEach(async () => {
  await Promise.all(liveRunners.splice(0).map((runner) => runner.disconnect()));
  vi.useRealTimers();
});

function testDevice(connect: (context: DeviceContext<null>) => Partial<DeviceSession>) {
  const status: DeviceStatus[] = [];
  const onSettings = vi.fn();
  const onProgress = vi.fn();
  const onReadouts = vi.fn();
  const onLog = vi.fn();
  const onReading = vi.fn();
  const onPartialReading = vi.fn();
  const runner = createDeviceRunner({
    device: {
      id: 'bench', name: 'Bench', transport: { kind: 'none' }, panel,
      async connect(ctx: DeviceContext<null>) {
        return { identify: async () => ({ model: 'Bench' }), read: async () => sample, close: async () => {}, ...connect(ctx) };
      },
    },
    openLink: async () => ({ link: null, close: async () => {} }),
    onStatus: (next) => status.push(next), onSettings, onProgress, onLog, onReadouts, onReading, onPartialReading,
  });
  liveRunners.push(runner);
  return { runner, status, onSettings, onProgress, onLog, onReadouts, onReading, onPartialReading };
}

describe('built-in device updates', () => {
  it('queues setup updates and checks valid fields even when siblings are refused', async () => {
    const getter = vi.fn(() => 9);
    const h = testDevice((ctx) => {
      expect(['settings', 'panel', 'binary-messages'].every(ctx.has)).toBe(true);
      ctx.setSettings({ gain: 3 });
      return {
        async identify() {
          ctx.setPanel({ ...panel, enabled: { kind: 'boolean', title: 'Enabled', defaultValue: true } });
          ctx.setSettings({ get gain() { return getter(); }, offset: 4, mode: 'DC', unknown: 1 });
          return { model: 'Bench' };
        },
        check: ({ mode }) => mode === 'DC' ? 'DC is unavailable.' : null,
      };
    });
    await h.runner.connect();
    expect(h.status.at(-1)).toMatchObject({ phase: 'ready', panel: { enabled: { kind: 'boolean' } } });
    expect(h.onSettings).toHaveBeenLastCalledWith({ gain: 3, offset: 4, mode: 'AC', enabled: true });
    expect(getter).not.toHaveBeenCalled();
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('"gain"'));
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('"unknown"'));
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('DC is unavailable.'));
    expect(h.onReading).not.toHaveBeenCalled();
  });

  it('applies a panel after an action and drops removed readouts and incompatible values', async () => {
    const finish = Promise.withResolvers<void>();
    const checks = vi.fn(() => null);
    const h = testDevice((ctx) => {
      ctx.setReadouts({ old: 'Watching' });
      return {
        check: checks,
        async action() {
          ctx.setPanel({
            gain: { ...gain, title: 'Gain (new)' },
            offset: { ...gain, title: 'Offset', max: 2 },
            mode: { kind: 'boolean', title: 'Mode', defaultValue: true },
          });
          ctx.setProgress(null, 'Running fixture');
          ctx.setProgress(0.5, 'Too soon');
          await finish.promise;
        },
      };
    });
    await h.runner.connect();
    h.runner.updateSettings({ gain: 6, offset: 5, mode: 'DC' });
    const action = h.runner.action('run');
    expect(h.status.at(-1)).toMatchObject({ phase: 'action', panel: { old: { kind: 'readout' } } });
    expect(h.onProgress).toHaveBeenCalledExactlyOnceWith({ fraction: null, text: 'Running fixture' });
    expect(h.onReadouts).toHaveBeenLastCalledWith({ old: 'Watching' });
    finish.resolve();
    await action;
    expect(h.status.at(-1)?.panel).not.toHaveProperty('old');
    expect(h.onReadouts).toHaveBeenLastCalledWith({});
    expect(h.onSettings).toHaveBeenLastCalledWith({ gain: 6, offset: 1, mode: true });
    expect(checks).toHaveBeenLastCalledWith({ gain: 6, offset: 1, mode: true });
    expect(h.onProgress).toHaveBeenLastCalledWith(undefined);
  });

  it('keeps a newer user edit and merges other fields from the overtaken update', async () => {
    const pending = Promise.withResolvers<null>();
    const checking = vi.fn();
    let update: () => void = () => {};
    const h = testDevice((ctx) => {
      update = () => ctx.setSettings({ gain: 5, offset: 3 });
      return {
        check(values) {
          checking(values);
          return values.gain === 5 ? pending.promise : null;
        },
      };
    });
    await h.runner.connect();
    update();
    await vi.waitFor(() => expect(checking).toHaveBeenCalledWith({ gain: 5, offset: 3, mode: 'AC' }));
    h.runner.updateSettings({ gain: 8, offset: 1, mode: 'AC' });
    await vi.waitFor(() => expect(h.onSettings).toHaveBeenLastCalledWith({ gain: 8, offset: 3, mode: 'AC' }));
    pending.resolve(null);
    expect(h.onReading).not.toHaveBeenCalled();
  });

  it('logs bounded floods and check callbacks, names invalid panel fields and drops stale contexts', async () => {
    const getter = vi.fn(() => 'do not read');
    const contexts: DeviceContext<null>[] = [];
    const h = testDevice((ctx) => {
      contexts.push(ctx);
      return {
        async check() {
          ctx.setSettings({ gain: 10 });
          ctx.setPanel({});
          await Promise.resolve();
          return null;
        },
      };
    });
    await h.runner.connect();
    const ctx = contexts[0];
    if (!ctx) throw new Error('Missing device context.');
    ctx.setPanel({ ...panel, broken: { ...gain, get title() { return getter(); } } });
    ctx.setSettings({ gain: 2, offset: new Uint8Array([7]) } as unknown as Parameters<typeof ctx.setSettings>[0]);
    ctx.setSettings(Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`field${i}`, i])));
    for (let index = 0; index < 500; index += 1) ctx.setSettings({ gain: index % 2 ? 2 : 3 });
    await vi.waitFor(() => expect(h.onSettings).toHaveBeenLastCalledWith({ gain: 3, offset: 1, mode: 'AC' }));
    expect(getter).not.toHaveBeenCalled();
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('field "broken"'));
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('"offset"'));
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('At most 40'));
    expect(h.onLog.mock.calls.filter(([line]) => line.includes('too often'))).toHaveLength(1);
    expect(h.onLog.mock.calls.filter(([line]) => line.includes('during check'))).toHaveLength(1);
    expect(h.status.at(-1)?.panel).toEqual(panel);
    await h.runner.disconnect();
    await h.runner.connect();
    h.onSettings.mockClear();
    h.onLog.mockClear();
    ctx.setSettings({ gain: 9 });
    ctx.setPanel({});
    await Promise.resolve();
    expect(h.onSettings).not.toHaveBeenCalled();
    expect(h.onLog).not.toHaveBeenCalled();
    const next = contexts[1];
    if (!next) throw new Error('Missing replacement context.');
    next.onFailure('Instrument failed.');
    next.setSettings({ gain: 8 });
    next.setPanel({});
    expect(h.status.at(-1)).toMatchObject({ phase: 'error', error: 'Instrument failed.' });
    expect(h.onSettings).not.toHaveBeenCalled();
    expect(h.onLog).not.toHaveBeenCalled();
  });

  it('keeps updates and progress sent by a read while a settings check is still running', async () => {
    const checking = Promise.withResolvers<string | null>();
    const reading = Promise.withResolvers<DeviceReading>();
    let context: DeviceContext<null> | undefined;
    let slow = false;
    const h = testDevice((ctx) => {
      context = ctx;
      return { check: () => slow ? checking.promise : null, read: () => reading.promise };
    });
    await h.runner.connect();
    const read = h.runner.readOnce();
    await vi.waitFor(() => expect(h.status.at(-1)?.phase).toBe('reading'));
    slow = true;
    h.runner.updateSettings({ gain: 4, offset: 1, mode: 'AC' });
    context?.setProgress(0.5);
    context?.setSettings({ offset: 7 });
    context?.setPanel({ gain, offset: { ...gain, title: 'New offset' } });
    expect(h.onProgress).toHaveBeenCalledWith({ fraction: 0.5 });
    slow = false;
    checking.resolve(null);
    reading.resolve(sample);
    await read;
    await vi.waitFor(() => expect(h.onSettings).toHaveBeenLastCalledWith({ gain: 4, offset: 7 }));
    expect(h.status.at(-1)?.panel).not.toHaveProperty('old');
    expect(h.onLog).not.toHaveBeenCalledWith(expect.stringContaining('during check'));
  });

  it('sweeps with device-updated settings on the next read and suppresses progress from fast reads', async () => {
    vi.useFakeTimers();
    const read = vi.fn();
    const h = testDevice((ctx) => ({
      async read(settings) {
        read(settings.gain);
        ctx.setProgress(0.5, 'Fast read');
        if (settings.gain === 1) ctx.setSettings({ gain: 4 });
        return sample;
      },
    }));
    await h.runner.connect();
    h.runner.start();
    await vi.advanceTimersByTimeAsync(250);
    h.runner.pause();
    expect(read.mock.calls).toEqual([[1], [4], [4]]);
    expect(h.onProgress).not.toHaveBeenCalled();
    expect(h.status.at(-1)?.phase).toBe('ready');
  });

  it('keeps the bar between long continuous readings and removes it when it is no longer needed', async () => {
    vi.useFakeTimers();
    let long = true;
    const h = testDevice((ctx) => ({
      async read() {
        if (!long) return sample;
        await new Promise((resolve) => { setTimeout(resolve, 400); });
        ctx.setProgress(0.5);
        await new Promise((resolve) => { setTimeout(resolve, 400); });
        return sample;
      },
    }));
    await h.runner.connect();
    h.runner.start();
    await vi.advanceTimersByTimeAsync(2500);
    expect(h.onReading.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(h.onProgress).toHaveBeenCalledWith({ fraction: 0.5 });
    expect(h.onProgress).not.toHaveBeenCalledWith(undefined);
    long = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.onProgress).toHaveBeenLastCalledWith(undefined);
    long = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.onProgress).toHaveBeenLastCalledWith({ fraction: 0.5 });
    h.runner.pause();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.status.at(-1)?.phase).toBe('ready');
    expect(h.onProgress).toHaveBeenLastCalledWith(undefined);
  });

  it('leaves as much time between continuous readings as showing one takes', async () => {
    vi.useFakeTimers();
    const h = testDevice(() => ({}));
    // Each reading blocks the app for 400 ms.
    let busy = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + busy);
    h.onReading.mockImplementation(() => { busy += 400; });
    await h.runner.connect();
    h.runner.start();
    await vi.advanceTimersByTimeAsync(1000);
    // At 0, 400 and 800 ms; at the usual pace there would be ten.
    expect(h.onReading).toHaveBeenCalledTimes(3);
    h.runner.pause();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.status.at(-1)?.phase).toBe('ready');
    clock.mockRestore();
  });

  it('shows points of a running read at most ten times a second and ignores bad or late ones', async () => {
    vi.useFakeTimers();
    let context: DeviceContext<null> | undefined;
    const partial = (points: number): DeviceReading => ({ kind: 'traces', name: 'Bench', traces: [{
      id: 'ch1', name: 'Channel 1', domain: 'time', x: { start: 0, step: 1 }, y: new Float32Array(points), yUnit: 'V',
    }] });
    const h = testDevice((ctx) => {
      context = ctx;
      return {
        async read() {
          for (let i = 2; i <= 21; i += 1) {
            await new Promise((resolve) => { setTimeout(resolve, 25); });
            ctx.setPartialReading(partial(i), 20);
          }
          ctx.setPartialReading({ kind: 'traces', name: 'Bench', traces: [] });
          await new Promise((resolve) => { setTimeout(resolve, 100); });
          ctx.setPartialReading({ kind: 'traces', name: 'Bench', traces: [] });
          ctx.setPartialReading({ kind: 'traces', name: 'Bench', traces: [] });
          return sample;
        },
      };
    });
    await h.runner.connect();
    context?.setPartialReading(partial(2), 19);
    expect(h.onPartialReading).not.toHaveBeenCalled();
    const read = h.runner.readOnce();
    await vi.advanceTimersByTimeAsync(700);
    await read;
    const points = h.onPartialReading.mock.calls.map(([reading]) => reading.traces[0].y.length);
    expect(points[0]).toBe(2);
    expect(points.length).toBeGreaterThanOrEqual(4);
    expect(points.length).toBeLessThanOrEqual(5);
    expect(h.onPartialReading.mock.calls[0]?.[1]).toBe(20);
    expect(h.onLog.mock.calls.filter(([message]) => String(message).startsWith('Ignored partial reading'))).toHaveLength(1);
    expect(h.onReading).toHaveBeenCalledOnce();
    context?.setPartialReading(partial(2), 19);
    expect(h.onPartialReading).toHaveBeenCalledTimes(points.length);
  });

  it('pauses Continuous when the replacement panel has no accepted settings', async () => {
    vi.useFakeTimers();
    const read = vi.fn();
    const h = testDevice((ctx) => ({
      check: ({ mode }) => typeof mode === 'boolean' ? 'Select a valid instrument mode.' : null,
      async read(settings) {
        read(settings);
        ctx.setPanel({ mode: { kind: 'boolean', title: 'Mode', defaultValue: false } });
        return sample;
      },
    }));
    await h.runner.connect();
    h.runner.start();
    await vi.advanceTimersByTimeAsync(350);
    expect(read).toHaveBeenCalledExactlyOnceWith({ gain: 1, offset: 1, mode: 'AC' });
    expect(h.onSettings).toHaveBeenLastCalledWith({ mode: false });
    expect(h.status.at(-1)).toMatchObject({ phase: 'ready', panel: { mode: { kind: 'boolean' } } });
  });
});
