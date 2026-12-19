import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeviceRunner } from '../../src/domain/device-runner';
import type { DeviceStatus } from '../../src/domain/device-runner';
import type {
  DeviceContext,
  DeviceDefinition,
  DeviceIdentity,
  DeviceReading,
  DeviceSession,
  FormSchema,
} from '../../src/types/plugin';

const TEST_PANEL: FormSchema = {
  averages: {
    kind: 'number',
    title: 'Averages',
    defaultValue: 1,
    min: 1,
    max: 16,
    integer: true,
  },
};

function makeReading(val = 0.25): DeviceReading {
  return {
    kind: 'network',
    network: {
      name: 'Mock VNA',
      ports: 1,
      z0: 50,
      freqHz: [1e9, 2e9],
      s: {
        S11: { re: [val, val], im: [0, 0] },
      },
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTestHarness(overrides?: {
  readonly readTimeoutMs?: number;
  readonly minIntervalMs?: number;
  readonly panel?: FormSchema;
  readonly sessionPanel?: FormSchema;
  readonly connect?: (ctx: DeviceContext<null>) => Promise<DeviceSession>;
  readonly identify?: () => Promise<DeviceIdentity>;
  readonly read?: (settings: Record<string, number | string | boolean>) => Promise<DeviceReading>;
  readonly action?: (id: string, settings: Record<string, number | string | boolean>) => Promise<void>;
  readonly close?: () => Promise<void>;
  readonly openLink?: () => Promise<null>;
  readonly onReading?: (reading: DeviceReading) => Promise<void> | void;
}) {
  const statuses: DeviceStatus[] = [];
  const readings: DeviceReading[] = [];
  const logs: string[] = [];
  let closeCalls = 0;
  let capturedSignal: AbortSignal | null = null;

  const defaultSession: DeviceSession = {
    ...(overrides?.sessionPanel ? { panel: overrides.sessionPanel } : {}),
    identify: overrides?.identify ?? (async () => ({ model: 'Test Instrument', firmware: '1.0' })),
    read: overrides?.read ?? (async () => makeReading()),
    ...(overrides?.action ? { action: overrides.action } : {}),
    close: async () => {
      closeCalls += 1;
      await overrides?.close?.();
    },
  };

  const device: Extract<DeviceDefinition, { transport: { kind: 'none' } }> = {
    id: 'test-dev',
    name: 'Test Device',
    transport: { kind: 'none' },
    ...(overrides?.panel !== undefined ? { panel: overrides.panel } : { panel: TEST_PANEL }),
    ...(overrides?.readTimeoutMs !== undefined ? { readTimeoutMs: overrides.readTimeoutMs } : {}),
    connect: async (ctx) => {
      capturedSignal = ctx.signal;
      ctx.log('connecting-log');
      if (overrides?.connect) {
        return overrides.connect(ctx);
      }
      return defaultSession;
    },
  };

  const runner = createDeviceRunner({
    device,
    openLink: overrides?.openLink ?? (async () => null),
    onReading: async (reading) => {
      readings.push(reading);
      await overrides?.onReading?.(reading);
    },
    onStatus: (status) => {
      statuses.push(status);
    },
    onLog: (msg) => {
      logs.push(msg);
    },
    ...(overrides?.minIntervalMs !== undefined ? { minIntervalMs: overrides.minIntervalMs } : {}),
  });

  return {
    runner,
    statuses,
    readings,
    logs,
    getCloseCalls: () => closeCalls,
    getSignal: () => capturedSignal,
  };
}

describe('createDeviceRunner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects through connecting -> ready with identity, session panel override, and logs; ignores duplicate connect', async () => {
    const sessionPanel: FormSchema = {
      gain: { kind: 'number', title: 'Gain', defaultValue: 10, min: 0, max: 30 },
    };
    const h = makeTestHarness({ sessionPanel });

    await h.runner.connect();
    expect(h.statuses).toEqual([
      { phase: 'connecting' },
      {
        phase: 'ready',
        identity: { model: 'Test Instrument', firmware: '1.0' },
        panel: sessionPanel,
      },
    ]);
    expect(h.logs).toEqual(['connecting-log']);

    // Duplicate connect while ready is a no-op
    await h.runner.connect();
    expect(h.statuses).toHaveLength(2);
  });

  it('prevents overlapping reads (ignores readOnce and start while a read is in flight)', async () => {
    const pendingRead = deferred<DeviceReading>();
    const readSpy = vi.fn(() => pendingRead.promise);
    const h = makeTestHarness({ read: readSpy });

    await h.runner.connect();
    const first = h.runner.readOnce();
    expect(h.statuses.at(-1)?.phase).toBe('reading');

    // Overlapping calls must be ignored
    await h.runner.readOnce();
    h.runner.start();
    expect(readSpy).toHaveBeenCalledTimes(1);

    pendingRead.resolve(makeReading(0.5));
    await first;
    expect(h.readings).toHaveLength(1);
    expect(h.statuses.at(-1)?.phase).toBe('ready');
  });

  it('paces continuous sweeps by minIntervalMs after async onReading and applies updateSettings on the next read', async () => {
    const seenAverages: number[] = [];
    const onReadingGate = deferred<void>();
    let gateFirst = true;

    const h = makeTestHarness({
      minIntervalMs: 100,
      read: async (settings) => {
        seenAverages.push(Number(settings['averages']));
        await new Promise((resolve) => setTimeout(resolve, 30));
        return makeReading(Number(settings['averages']) * 0.1);
      },
      onReading: async () => {
        if (gateFirst) {
          gateFirst = false;
          await onReadingGate.promise;
        }
      },
    });

    await h.runner.connect();
    h.runner.start();
    expect(h.statuses.at(-1)?.phase).toBe('continuous');

    // First read takes 30 ms
    await vi.advanceTimersByTimeAsync(30);
    expect(h.readings).toHaveLength(1);

    // Next read must wait for onReading to finish (even after 200 ms)
    await vi.advanceTimersByTimeAsync(200);
    expect(seenAverages).toEqual([1]);

    // Update settings while first onReading is still pending
    h.runner.updateSettings({ averages: 4 });
    onReadingGate.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Since 230 ms > minIntervalMs (100), delay is 0 ms but yields >= 1 timer tick
    expect(seenAverages).toEqual([1]);
    await vi.advanceTimersByTimeAsync(0);
    expect(seenAverages).toEqual([1, 4]);

    // Second read takes 30 ms; next sweep starts 70 ms later (at 100 ms from read 2 start)
    await vi.advanceTimersByTimeAsync(30);
    expect(h.readings).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(69);
    expect(seenAverages).toEqual([1, 4]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seenAverages).toEqual([1, 4, 4]);

    await h.runner.disconnect();
  });

  it('pause lets an in-flight read finish, delivers it, and transitions to ready; pause during timer wait emits ready synchronously without duplicate emission', async () => {
    const pendingRead = deferred<DeviceReading>();
    let callCount = 0;
    const h = makeTestHarness({
      minIntervalMs: 100,
      read: () => {
        callCount += 1;
        if (callCount === 1) return pendingRead.promise;
        return Promise.resolve(makeReading(0.8));
      },
    });

    // Safe to call pause before connect
    h.runner.pause();

    await h.runner.connect();
    h.runner.start();
    h.runner.pause(); // while reading is in flight
    expect(h.statuses.at(-1)?.phase).toBe('continuous');

    pendingRead.resolve(makeReading(0.3));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.readings).toHaveLength(1);
    expect(h.statuses.at(-1)?.phase).toBe('ready');

    // Start again, finish instant read, pause during inter-sweep timer wait
    h.runner.start();
    await vi.advanceTimersByTimeAsync(1);
    const countBeforePause = h.statuses.length;
    h.runner.pause();
    expect(h.statuses.at(-1)?.phase).toBe('ready');
    h.runner.pause(); // duplicate pause is a no-op
    await vi.advanceTimersByTimeAsync(200);
    expect(h.statuses).toHaveLength(countBeforePause + 1);
    expect(callCount).toBe(2);

    await h.runner.disconnect();
  });

  it('disconnect during an active read aborts signal, ignores late results, closes session once, and returns to idle', async () => {
    const pendingRead = deferred<DeviceReading>();
    const h = makeTestHarness({
      read: () => pendingRead.promise,
    });

    // Safe to disconnect before connect
    await h.runner.disconnect();
    expect(h.statuses).toEqual([]);

    await h.runner.connect();
    const signal = h.getSignal();
    expect(signal?.aborted).toBe(false);

    const readPromise = h.runner.readOnce();
    await h.runner.disconnect();

    expect(signal?.aborted).toBe(true);
    expect(h.getCloseCalls()).toBe(1);
    expect(h.statuses.at(-1)).toEqual({ phase: 'idle' });

    // Late resolution must be ignored
    pendingRead.resolve(makeReading(0.9));
    await readPromise;
    await Promise.resolve();
    expect(h.readings).toHaveLength(0);
    expect(h.statuses.at(-1)).toEqual({ phase: 'idle' });

    // Calling disconnect again never closes session a second time
    await h.runner.disconnect();
    expect(h.getCloseCalls()).toBe(1);
  });

  it('disconnect mid-connect ignores late session resolution and closes it once', async () => {
    const connectGate = deferred<DeviceSession>();
    let lateCloses = 0;
    const h = makeTestHarness({
      connect: () => connectGate.promise,
    });

    const connectPromise = h.runner.connect();
    expect(h.statuses.at(-1)).toEqual({ phase: 'connecting' });
    // Let openLink resolve so device.connect is awaiting connectGate before disconnect
    await Promise.resolve();
    await h.runner.disconnect();
    expect(h.statuses.at(-1)).toEqual({ phase: 'idle' });

    connectGate.resolve({
      identify: async () => ({ model: 'Late' }),
      read: async () => makeReading(),
      close: async () => {
        lateCloses += 1;
      },
    });
    await connectPromise;
    expect(lateCloses).toBe(1);
    expect(h.statuses.at(-1)).toEqual({ phase: 'idle' });
  });

  it('transitions to error, aborts signal, and closes session once on read timeout', async () => {
    const neverResolves = deferred<DeviceReading>();
    const h = makeTestHarness({
      readTimeoutMs: 500,
      read: () => neverResolves.promise,
    });

    await h.runner.connect();
    const signal = h.getSignal();
    const readPromise = h.runner.readOnce();

    await vi.advanceTimersByTimeAsync(500);
    await readPromise;

    expect(signal?.aborted).toBe(true);
    expect(h.getCloseCalls()).toBe(1);
    expect(h.statuses.at(-1)).toMatchObject({
      phase: 'error',
      error: 'Device read timed out after 500 ms.',
    });

    // Late rejection after timeout must not change status or double-close
    neverResolves.reject(new Error('late failure'));
    await Promise.resolve();
    expect(h.getCloseCalls()).toBe(1);
    expect(h.statuses.at(-1)?.phase).toBe('error');
  });

  it('turns exceptions in connect, identify, read, action, and onReading into error status without unhandled rejections and closes session once', async () => {
    // 1. connect throws
    const cFail = makeTestHarness({
      connect: async () => {
        throw new Error('Port busy.');
      },
    });
    await cFail.runner.connect();
    expect(cFail.statuses.at(-1)).toEqual({ phase: 'error', error: 'Port busy.' });
    expect(cFail.getCloseCalls()).toBe(0);

    // 2. identify throws (session already created -> closed once, even if close throws)
    const iFail = makeTestHarness({
      identify: async () => {
        throw new Error('Bad IDN.');
      },
      close: async () => {
        throw new Error('Close error swallowed.');
      },
    });
    await iFail.runner.connect();
    expect(iFail.statuses.at(-1)).toEqual({ phase: 'error', error: 'Bad IDN.' });
    expect(iFail.getCloseCalls()).toBe(1);

    // 3. read throws
    const rFail = makeTestHarness({
      read: async () => {
        throw new Error('Sweep failed.');
      },
    });
    await rFail.runner.connect();
    await rFail.runner.readOnce();
    expect(rFail.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Sweep failed.' });
    expect(rFail.getCloseCalls()).toBe(1);

    // 4. action throws
    const aFail = makeTestHarness({
      action: async () => {
        throw new Error('Calibration failed.');
      },
    });
    await aFail.runner.connect();
    await aFail.runner.action('cal');
    expect(aFail.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Calibration failed.' });
    expect(aFail.getCloseCalls()).toBe(1);

    // 5. onReading throws
    const cbFail = makeTestHarness({
      onReading: async () => {
        throw new Error('Sink error.');
      },
    });
    await cbFail.runner.connect();
    await cbFail.runner.readOnce();
    expect(cbFail.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Sink error.' });
    expect(cbFail.getCloseCalls()).toBe(1);
  });

  it('stops with a readable error on invalid reading or invalid settings and closes session once', async () => {
    const badReadingRunner = makeTestHarness({
      read: async () => ({ kind: 'network', network: { name: '', ports: 1, z0: 50, freqHz: [1, 2], s: {} } }) as unknown as DeviceReading,
    });
    await badReadingRunner.runner.connect();
    await badReadingRunner.runner.readOnce();
    expect(badReadingRunner.statuses.at(-1)?.phase).toBe('error');
    expect(badReadingRunner.statuses.at(-1)?.error).toMatch(/Network name/i);
    expect(badReadingRunner.getCloseCalls()).toBe(1);

    const badSettingsRunner = makeTestHarness();
    await badSettingsRunner.runner.connect();
    badSettingsRunner.runner.start({ averages: 999 });
    await Promise.resolve();
    expect(badSettingsRunner.statuses.at(-1)?.phase).toBe('error');
    expect(badSettingsRunner.statuses.at(-1)?.error).toMatch(/Averages must be at most 16/i);
    expect(badSettingsRunner.getCloseCalls()).toBe(1);
  });

  it('serializes action(id) with readingInFlight and passes current settings', async () => {
    const gate = deferred<void>();
    const actionSpy = vi.fn(async () => gate.promise);
    const readSpy = vi.fn(async () => makeReading());
    const h = makeTestHarness({ action: actionSpy, read: readSpy });

    await h.runner.connect();
    h.runner.updateSettings({ averages: 3 });
    const actionPromise = h.runner.action('zero');

    // readOnce while action is in flight must be ignored
    await h.runner.readOnce();
    expect(readSpy).not.toHaveBeenCalled();

    gate.resolve();
    await actionPromise;
    expect(actionSpy).toHaveBeenCalledWith('zero', { averages: 3 });

    await h.runner.readOnce();
    expect(readSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps S2 intact if an earlier disconnect() finishes closing S1 after a new connect() succeeds', async () => {
    const s1CloseGate = deferred<void>();
    let connectCount = 0;
    let s2ReadCount = 0;
    let s2CloseCount = 0;

    const h = makeTestHarness({
      connect: async () => {
        connectCount += 1;
        if (connectCount === 1) {
          return {
            identify: async () => ({ model: 'S1' }),
            read: async () => makeReading(0.1),
            close: () => s1CloseGate.promise,
          };
        }
        return {
          identify: async () => ({ model: 'S2' }),
          read: async () => {
            s2ReadCount += 1;
            return makeReading(0.2);
          },
          close: async () => {
            s2CloseCount += 1;
          },
        };
      },
    });

    await h.runner.connect();
    expect(h.statuses.at(-1)?.identity?.model).toBe('S1');

    const pendingDisconnect = h.runner.disconnect();
    await h.runner.connect();
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'ready', identity: { model: 'S2' } });

    // Resolving S1's close after S2 connected must not clear S2's session
    s1CloseGate.resolve();
    await pendingDisconnect;

    await h.runner.readOnce();
    expect(s2ReadCount).toBe(1);
    expect(h.readings).toHaveLength(1);
    expect(h.statuses.at(-1)?.phase).toBe('ready');

    await h.runner.disconnect();
    expect(s2CloseCount).toBe(1);
  });

  it('closes stale connect() #1 without disturbing connect() #2 on late resolution or identify() rejection', async () => {
    // Case A: stale connect #1 resolves while connect #2 is still connecting
    const c1Gate = deferred<DeviceSession>();
    const c2Gate = deferred<DeviceSession>();
    let cIdx = 0;
    let s1CloseCount = 0;
    let s2ReadCount = 0;
    let s2CloseCount = 0;

    const hA = makeTestHarness({
      connect: () => {
        cIdx += 1;
        return cIdx === 1 ? c1Gate.promise : c2Gate.promise;
      },
    });

    const c1 = hA.runner.connect();
    await Promise.resolve();
    await hA.runner.disconnect();

    const c2 = hA.runner.connect();
    await Promise.resolve();
    expect(hA.statuses.at(-1)).toEqual({ phase: 'connecting' });

    c1Gate.resolve({
      identify: async () => ({ model: 'Stale S1' }),
      read: async () => makeReading(0.1),
      close: async () => {
        s1CloseCount += 1;
      },
    });
    await c1;
    expect(s1CloseCount).toBe(1);
    expect(hA.statuses.at(-1)).toEqual({ phase: 'connecting' });

    c2Gate.resolve({
      identify: async () => ({ model: 'Active S2' }),
      read: async () => {
        s2ReadCount += 1;
        return makeReading(0.2);
      },
      close: async () => {
        s2CloseCount += 1;
      },
    });
    await c2;
    expect(hA.statuses.at(-1)).toMatchObject({ phase: 'ready', identity: { model: 'Active S2' } });

    await hA.runner.readOnce();
    expect(s2ReadCount).toBe(1);
    await hA.runner.disconnect();
    expect(s2CloseCount).toBe(1);

    // Case B: stale S1.identify() rejects while connect #2 is connecting
    const s1IdentifyStarted = deferred<void>();
    const s1IdentifyGate = deferred<DeviceIdentity>();
    const c2GateB = deferred<DeviceSession>();
    let bIdx = 0;
    let s1CloseB = 0;
    let s2ReadB = 0;
    let s2CloseB = 0;

    const hB = makeTestHarness({
      connect: async () => {
        bIdx += 1;
        if (bIdx === 1) {
          return {
            identify: () => {
              s1IdentifyStarted.resolve();
              return s1IdentifyGate.promise;
            },
            read: async () => makeReading(0.1),
            close: async () => {
              s1CloseB += 1;
            },
          };
        }
        return c2GateB.promise;
      },
    });

    const c1B = hB.runner.connect();
    await s1IdentifyStarted.promise;
    await hB.runner.disconnect();

    const c2B = hB.runner.connect();
    await Promise.resolve();

    s1IdentifyGate.reject(new Error('Stale identify error.'));
    await c1B;
    expect(s1CloseB).toBe(1);
    expect(hB.statuses.at(-1)).toEqual({ phase: 'connecting' });

    c2GateB.resolve({
      identify: async () => ({ model: 'Active S2B' }),
      read: async () => {
        s2ReadB += 1;
        return makeReading(0.3);
      },
      close: async () => {
        s2CloseB += 1;
      },
    });
    await c2B;
    expect(hB.statuses.at(-1)).toMatchObject({ phase: 'ready', identity: { model: 'Active S2B' } });

    await hB.runner.readOnce();
    expect(s2ReadB).toBe(1);
    await hB.runner.disconnect();
    expect(s2CloseB).toBe(1);
  });
});
