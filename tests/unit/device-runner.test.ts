import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeviceRunner } from '../../src/domain/device-runner';
import type { DeviceStatus, OpenedLink } from '../../src/domain/device-runner';
import type {
  DeviceContext,
  DeviceDefinition,
  DeviceIdentity,
  DeviceReading,
  DeviceSession,
  DeviceTransport,
  FormSchema,
  FormValues,
  SerialLink,
  SkippedReading,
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
  readonly check?: DeviceSession['check'];
  readonly read?: DeviceSession['read'];
  readonly action?: (id: string, settings: Record<string, number | string | boolean>) => Promise<void>;
  readonly close?: () => Promise<void>;
  readonly linkClose?: () => Promise<void>;
  readonly openLink?: (transport: DeviceTransport, onLost: (reason: string) => void) => Promise<OpenedLink>;
  readonly onReading?: (reading: DeviceReading) => Promise<void> | void;
}) {
  const statuses: DeviceStatus[] = [];
  const readings: DeviceReading[] = [];
  const logs: string[] = [];
  const settingsErrors: Readonly<Record<string, string>>[] = [];
  const pendingStates: boolean[] = [];
  const noReadings: (string | null)[] = [];
  let closeCalls = 0;
  let linkCloseCalls = 0;
  let capturedSignal: AbortSignal | null = null;
  let capturedOnFailure: DeviceContext<null>['onFailure'];
  let capturedOnLost: ((reason: string) => void) | null = null;

  const defaultSession: DeviceSession = {
    ...(overrides?.sessionPanel ? { panel: overrides.sessionPanel } : {}),
    identify: overrides?.identify ?? (async () => ({ model: 'Test Instrument', firmware: '1.0' })),
    ...(overrides?.check ? { check: overrides.check } : {}),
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
      capturedOnFailure = ctx.onFailure;
      ctx.log('connecting-log');
      if (overrides?.connect) {
        return overrides.connect(ctx);
      }
      return defaultSession;
    },
  };

  const runner = createDeviceRunner({
    device,
    openLink: async (transport, onLost) => {
      capturedOnLost = onLost;
      if (overrides?.openLink) {
        return overrides.openLink(transport, onLost);
      }
      return {
        link: null,
        close: async () => {
          linkCloseCalls += 1;
          await overrides?.linkClose?.();
        },
      };
    },
    onReading: async (reading) => {
      readings.push(reading);
      await overrides?.onReading?.(reading);
    },
    onNoReading: (reason) => {
      noReadings.push(reason);
    },
    onStatus: (status) => {
      statuses.push(status);
    },
    onLog: (msg) => {
      logs.push(msg);
    },
    onSettingsErrors: (errors) => {
      settingsErrors.push(errors);
    },
    onSettingsPending: (pending) => {
      pendingStates.push(pending);
    },
    ...(overrides?.minIntervalMs !== undefined ? { minIntervalMs: overrides.minIntervalMs } : {}),
  });

  return {
    runner,
    statuses,
    readings,
    logs,
    settingsErrors,
    pendingStates,
    noReadings,
    getCloseCalls: () => closeCalls,
    getLinkCloseCalls: () => linkCloseCalls,
    getSignal: () => capturedSignal,
    triggerFailure: (reason: string) => capturedOnFailure?.(reason),
    triggerLost: (reason: string) => {
      capturedOnLost?.(reason);
    },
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
        actionHandler: false,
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

  /** Reads until its signal aborts, then ends as `end` says. */
  const readUntilStopped = (end: () => DeviceReading | SkippedReading): DeviceSession['read'] => (_settings, { signal }) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => {
      try { resolve(end()); } catch (error) { reject(error as Error); }
    }, { once: true }));

  it('stops a single or continuous read when asked, keeps the session and reads again', async () => {
    const failing = () => { throw new Error('Sweep aborted.'); };
    let read = readUntilStopped(failing);
    const h = makeTestHarness({ read: (settings, options) => read(settings, options) });
    await h.runner.connect();
    const single = h.runner.readOnce();
    await vi.advanceTimersByTimeAsync(5_000);
    h.runner.pause();
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'reading', stopping: true });
    await single;
    expect(h.statuses.at(-1)).toEqual(expect.not.objectContaining({ stopping: true }));
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'ready' });
    expect(h.noReadings).toEqual([null]);

    h.runner.start();
    await vi.advanceTimersByTimeAsync(5_000);
    h.runner.pause();
    h.runner.pause();
    expect(h.statuses.filter(({ stopping }) => stopping)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.statuses.at(-1)?.phase).toBe('ready');
    expect(h.getCloseCalls()).toBe(0);

    // The device may still hand over what it has, or say that there is nothing.
    read = readUntilStopped(() => makeReading(0.4));
    const late = h.runner.readOnce();
    h.runner.pause();
    await late;
    expect(h.readings).toEqual([makeReading(0.4)]);
    read = readUntilStopped(() => ({ kind: 'skipped', reason: 'Stopped' }));
    const skipped = h.runner.readOnce();
    h.runner.pause();
    await skipped;
    expect(h.noReadings).toEqual([null, null, null]);
    expect(h.statuses.at(-1)?.phase).toBe('ready');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still reports a lost link and a timeout while a read is being stopped', async () => {
    for (const lose of [true, false]) {
      const h = makeTestHarness({ readTimeoutMs: 1_000, read: () => new Promise(() => {}) });
      await h.runner.connect();
      const reading = h.runner.readOnce();
      h.runner.pause();
      if (lose) h.triggerLost('Cable pulled.');
      else await vi.advanceTimersByTimeAsync(1_000);
      await reading;
      expect(h.statuses.at(-1)).toMatchObject({ phase: 'error', error: lose ? 'Cable pulled.' : 'Device read timed out after 1000 ms.' });
      expect(h.getCloseCalls()).toBe(1);
    }
  });

  it('keeps going when a device has no new data', async () => {
    let calls = 0;
    const h = makeTestHarness({
      read: async () => {
        calls += 1;
        return calls % 2 ? { kind: 'skipped', reason: 'No trigger' } : makeReading();
      },
    });
    await h.runner.connect();
    await h.runner.readOnce();
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'ready' });
    expect(h.noReadings).toEqual(['No trigger']);
    h.runner.start();
    await vi.advanceTimersByTimeAsync(450);
    expect(h.statuses.at(-1)?.phase).toBe('continuous');
    expect(h.readings.length).toBeGreaterThanOrEqual(2);
    expect(h.noReadings.length).toBeGreaterThanOrEqual(3);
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
    expect(cFail.statuses.at(-1)).toEqual({ phase: 'error', error: 'Port busy.', errorKind: 'plugin' });
    expect(cFail.getCloseCalls()).toBe(0);
    expect(cFail.getLinkCloseCalls()).toBe(1);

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
    expect(iFail.statuses.at(-1)).toEqual({ phase: 'error', error: 'Bad IDN.', errorKind: 'identify' });
    expect(iFail.getCloseCalls()).toBe(1);
    expect(iFail.getLinkCloseCalls()).toBe(1);

    // 3. read throws
    const rFail = makeTestHarness({
      read: async () => {
        throw new Error('Sweep failed.');
      },
    });
    await rFail.runner.connect();
    await rFail.runner.readOnce();
    expect(rFail.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Sweep failed.', errorKind: 'read' });
    expect(rFail.getCloseCalls()).toBe(1);
    expect(rFail.getLinkCloseCalls()).toBe(1);

    // 4. action throws
    const aFail = makeTestHarness({
      panel: { ...TEST_PANEL, cal: { kind: 'action', title: 'Calibrate' } },
      action: async () => {
        throw new Error('Calibration failed.');
      },
    });
    await aFail.runner.connect();
    await aFail.runner.action('cal');
    expect(aFail.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Calibration failed.', errorKind: 'action' });
    expect(aFail.getCloseCalls()).toBe(1);
    expect(aFail.getLinkCloseCalls()).toBe(1);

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
    expect(cbFail.getLinkCloseCalls()).toBe(1);
  });

  it('stops with a readable error on invalid reading (closing once) while refused settings keep ready without closing', async () => {
    const badReadingRunner = makeTestHarness({
      read: async () => ({ kind: 'network', network: { name: '', ports: 1, z0: 50, freqHz: [1, 2], s: {} } }) as unknown as DeviceReading,
    });
    await badReadingRunner.runner.connect();
    await badReadingRunner.runner.readOnce();
    expect(badReadingRunner.statuses.at(-1)?.phase).toBe('error');
    expect(badReadingRunner.statuses.at(-1)?.error).toMatch(/Network name/i);
    expect(badReadingRunner.getCloseCalls()).toBe(1);
    expect(badReadingRunner.getLinkCloseCalls()).toBe(1);

    const refusedSettingsRunner = makeTestHarness();
    await refusedSettingsRunner.runner.connect();
    refusedSettingsRunner.runner.start({ averages: 999 });
    await Promise.resolve();
    expect(refusedSettingsRunner.statuses.at(-1)?.phase).toBe('ready');
    expect(refusedSettingsRunner.statuses.at(-1)?.error).toMatch(/Averages must be at most 16/i);
    expect(refusedSettingsRunner.getCloseCalls()).toBe(0);
    expect(refusedSettingsRunner.getLinkCloseCalls()).toBe(0);
  });

  it('serializes action(id) with readingInFlight and passes current settings', async () => {
    const gate = deferred<void>();
    const actionSpy = vi.fn(async () => gate.promise);
    const readSpy = vi.fn(async () => makeReading());
    const h = makeTestHarness({
      panel: { ...TEST_PANEL, zero: { kind: 'action', title: 'Zero' } },
      action: actionSpy,
      read: readSpy,
    });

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

  it('refuses invalid settings and check() failures on readOnce and start while keeping session, link, and last accepted settings', async () => {
    const seenAverages: number[] = [];
    const readSpy = vi.fn(async (settings: Record<string, number | string | boolean>) => {
      seenAverages.push(Number(settings['averages']));
      return makeReading();
    });
    const h = makeTestHarness({
      read: readSpy,
      check: (settings) => {
        if (Number(settings['averages']) === 7) {
          return 'Lucky 7 is not allowed by hardware.';
        }
        return null;
      },
    });

    await h.runner.connect();

    // Accept valid settings first
    await h.runner.readOnce({ averages: 4 });
    expect(seenAverages).toEqual([4]);

    // Field error on readOnce -> stays ready with error, no read, no close
    await h.runner.readOnce({ averages: 99 });
    expect(h.statuses.at(-1)?.phase).toBe('ready');
    expect(h.statuses.at(-1)?.error).toMatch(/Averages must be at most 16/i);
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(h.getCloseCalls()).toBe(0);
    expect(h.getLinkCloseCalls()).toBe(0);

    // Cross-field check() refusal on start -> stays ready with error, no read, no close
    h.runner.start({ averages: 7 });
    await Promise.resolve();
    expect(h.statuses.at(-1)?.phase).toBe('ready');
    expect(h.statuses.at(-1)?.error).toBe('Lucky 7 is not allowed by hardware.');
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(h.getCloseCalls()).toBe(0);
    expect(h.getLinkCloseCalls()).toBe(0);

    // Subsequent readOnce without args uses last accepted settings (4), not refused (99 or 7)
    await h.runner.readOnce();
    expect(seenAverages).toEqual([4, 4]);
    expect(h.statuses.at(-1)?.error).toBeUndefined();

    await h.runner.disconnect();
  });

  it('ignores refused updateSettings during continuous run, preserves last accepted settings, and applies next valid update', async () => {
    const seenAverages: number[] = [];
    const h = makeTestHarness({
      minIntervalMs: 50,
      check: (settings) => (Number(settings['averages']) === 5 ? 'Cannot use 5 averages.' : null),
      read: async (settings) => {
        seenAverages.push(Number(settings['averages']));
        return makeReading();
      },
    });

    await h.runner.connect();
    h.runner.start({ averages: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(seenAverages).toEqual([2]);

    // Invalid schema value and check() refusal during continuous run must not stop or error
    h.runner.updateSettings({ averages: 999 });
    h.runner.updateSettings({ averages: 5 });
    expect(h.statuses.at(-1)?.phase).toBe('continuous');
    expect(h.getCloseCalls()).toBe(0);

    await vi.advanceTimersByTimeAsync(50);
    expect(seenAverages).toEqual([2, 2]);
    expect(h.statuses.at(-1)?.phase).toBe('continuous');

    // Valid update applies on the next sweep
    h.runner.updateSettings({ averages: 8 });
    await vi.advanceTimersByTimeAsync(50);
    expect(seenAverages).toEqual([2, 2, 8]);

    await h.runner.disconnect();
  });

  it('validateSettings is pure even when check() throws, while check() throws in readOnce/start/updateSettings transition to error and close once', async () => {
    let shouldThrow = false;
    const h1 = makeTestHarness({
      check: (settings) => {
        if (shouldThrow) throw new Error('Check exploded.');
        return Number(settings['averages']) === 3 ? 'Bad value 3.' : null;
      },
    });

    expect(h1.runner.validateSettings({ averages: 1 })).toEqual({});
    await h1.runner.connect();
    expect(h1.runner.validateSettings({ averages: 99 })).toHaveProperty('averages');
    expect(h1.runner.validateSettings({ averages: 3 })).toEqual({ _form: 'Bad value 3.' });

    // Pure validateSettings catches throw without changing phase or closing
    shouldThrow = true;
    expect(h1.runner.validateSettings({ averages: 1 })).toEqual({ _form: 'Check exploded.' });
    expect(h1.statuses.at(-1)?.phase).toBe('ready');
    expect(h1.getCloseCalls()).toBe(0);
    expect(h1.getLinkCloseCalls()).toBe(0);

    // readOnce with throwing check() transitions to error and closes once
    await h1.runner.readOnce({ averages: 1 });
    expect(h1.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Check exploded.' });
    expect(h1.getCloseCalls()).toBe(1);
    expect(h1.getLinkCloseCalls()).toBe(1);

    // start with throwing check() transitions to error and closes once
    const h2 = makeTestHarness({
      check: () => {
        throw new Error('Start check failed.');
      },
    });
    await h2.runner.connect();
    h2.runner.start({ averages: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(h2.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Start check failed.' });
    expect(h2.getCloseCalls()).toBe(1);
    expect(h2.getLinkCloseCalls()).toBe(1);

    // updateSettings with throwing check() transitions to error and closes once
    const h3 = makeTestHarness({
      check: () => {
        throw new Error('Update check failed.');
      },
    });
    await h3.runner.connect();
    h3.runner.updateSettings({ averages: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(h3.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Update check failed.' });
    expect(h3.getCloseCalls()).toBe(1);
    expect(h3.getLinkCloseCalls()).toBe(1);
  });

  it('closes link once after session.close() on every exit path and closes late openLink after disconnect', async () => {
    const order: string[] = [];
    const hDisc = makeTestHarness({
      close: async () => {
        order.push('session.close');
      },
      linkClose: async () => {
        order.push('link.close');
      },
    });
    await hDisc.runner.connect();
    await hDisc.runner.disconnect();
    expect(order).toEqual(['session.close', 'link.close']);
    expect(hDisc.getCloseCalls()).toBe(1);
    expect(hDisc.getLinkCloseCalls()).toBe(1);

    // connect() throw: no session created, link still closed once
    const hConnFail = makeTestHarness({
      connect: async () => {
        throw new Error('Connect failed.');
      },
    });
    await hConnFail.runner.connect();
    expect(hConnFail.statuses.at(-1)).toEqual({ phase: 'error', error: 'Connect failed.', errorKind: 'plugin' });
    expect(hConnFail.getCloseCalls()).toBe(0);
    expect(hConnFail.getLinkCloseCalls()).toBe(1);

    // identify() throw: session closed then link closed once
    const idOrder: string[] = [];
    const hIdFail = makeTestHarness({
      identify: async () => {
        throw new Error('ID failed.');
      },
      close: async () => {
        idOrder.push('session');
      },
      linkClose: async () => {
        idOrder.push('link');
      },
    });
    await hIdFail.runner.connect();
    expect(idOrder).toEqual(['session', 'link']);
    expect(hIdFail.getCloseCalls()).toBe(1);
    expect(hIdFail.getLinkCloseCalls()).toBe(1);

    // read timeout: session closed then link closed once
    const tOrder: string[] = [];
    const neverRead = deferred<DeviceReading>();
    const hTimeout = makeTestHarness({
      readTimeoutMs: 100,
      read: () => neverRead.promise,
      close: async () => {
        tOrder.push('session');
      },
      linkClose: async () => {
        tOrder.push('link');
      },
    });
    await hTimeout.runner.connect();
    const readP = hTimeout.runner.readOnce();
    await vi.advanceTimersByTimeAsync(100);
    await readP;
    expect(tOrder).toEqual(['session', 'link']);
    expect(hTimeout.getCloseCalls()).toBe(1);
    expect(hTimeout.getLinkCloseCalls()).toBe(1);

    // openLink resolving after disconnect() closes the late link once and stays idle
    const openGate = deferred<OpenedLink>();
    let lateLinkClosed = 0;
    const hLateOpen = makeTestHarness({
      openLink: () => openGate.promise,
    });
    const cPromise = hLateOpen.runner.connect();
    await hLateOpen.runner.disconnect();
    expect(hLateOpen.statuses.at(-1)).toEqual({ phase: 'idle' });
    openGate.resolve({
      link: null,
      close: async () => {
        lateLinkClosed += 1;
      },
    });
    await cPromise;
    expect(lateLinkClosed).toBe(1);
    expect(hLateOpen.statuses.at(-1)).toEqual({ phase: 'idle' });
  });

  it('handles onLost(reason) while ready and while reading/continuous, cleaning up session and link once', async () => {
    // 1. onLost while ready
    const hReady = makeTestHarness();
    await hReady.runner.connect();
    hReady.triggerLost('USB cable unplugged.');
    await vi.advanceTimersByTimeAsync(0);
    expect(hReady.statuses.at(-1)).toMatchObject({
      phase: 'error',
      error: 'USB cable unplugged.',
    });
    expect(hReady.getCloseCalls()).toBe(1);
    expect(hReady.getLinkCloseCalls()).toBe(1);

    // Duplicate onLost after error does not double-close
    hReady.triggerLost('Again');
    await vi.advanceTimersByTimeAsync(0);
    expect(hReady.getCloseCalls()).toBe(1);
    expect(hReady.getLinkCloseCalls()).toBe(1);

    // 2. onLost while reading (with empty reason fallback)
    const pendingRead = deferred<DeviceReading>();
    const hReading = makeTestHarness({ read: () => pendingRead.promise });
    await hReading.runner.connect();
    const signal = hReading.getSignal();
    const readP = hReading.runner.readOnce();
    hReading.triggerLost('   ');
    await vi.advanceTimersByTimeAsync(0);
    expect(signal?.aborted).toBe(true);
    expect(hReading.statuses.at(-1)).toMatchObject({
      phase: 'error',
      error: 'Device connection was lost.',
    });
    expect(hReading.getCloseCalls()).toBe(1);
    expect(hReading.getLinkCloseCalls()).toBe(1);
    pendingRead.resolve(makeReading());
    await readP;

    // 3. onLost while continuous
    const hCont = makeTestHarness({ minIntervalMs: 50 });
    await hCont.runner.connect();
    hCont.runner.start();
    await vi.advanceTimersByTimeAsync(0);
    hCont.triggerLost('Socket closed.');
    await vi.advanceTimersByTimeAsync(0);
    expect(hCont.statuses.at(-1)).toMatchObject({
      phase: 'error',
      error: 'Socket closed.',
    });
    expect(hCont.getCloseCalls()).toBe(1);
    expect(hCont.getLinkCloseCalls()).toBe(1);
  });

  it('times out hanging session.close() and link.close() after 1,500 ms without blocking the next connect()', async () => {
    const hangingSessionClose = deferred<void>();
    const hangingLinkClose = deferred<void>();
    let attempt = 0;

    const h = makeTestHarness({
      connect: async () => {
        attempt += 1;
        const currentAttempt = attempt;
        return {
          identify: async () => ({ model: `Device ${currentAttempt}` }),
          read: async () => makeReading(currentAttempt * 0.1),
          close: () => (currentAttempt === 1 ? hangingSessionClose.promise : Promise.resolve()),
        };
      },
      openLink: async () => {
        const currentAttempt = attempt + 1;
        return {
          link: null,
          close: () => (currentAttempt === 1 ? hangingLinkClose.promise : Promise.resolve()),
        };
      },
    });

    await h.runner.connect();
    expect(h.statuses.at(-1)?.identity?.model).toBe('Device 1');

    let disconnectDone = false;
    const discPromise = h.runner.disconnect().then(() => {
      disconnectDone = true;
    });

    // 1,500 ms for session.close() + 1,500 ms for link.close()
    await vi.advanceTimersByTimeAsync(1_499);
    expect(disconnectDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    // Now waiting on link.close() (another 1,500 ms)
    await vi.advanceTimersByTimeAsync(1_499);
    expect(disconnectDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await discPromise;
    expect(disconnectDone).toBe(true);

    // Next connect() succeeds cleanly without being blocked
    await h.runner.connect();
    expect(h.statuses.at(-1)).toMatchObject({
      phase: 'ready',
      identity: { model: 'Device 2' },
    });
    await h.runner.readOnce();
    expect(h.readings).toHaveLength(1);
    await h.runner.disconnect();
  });
});

describe('asynchronous device settings checks', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('never starts a requested read until the check accepts the candidate', async () => {
    const check = deferred<string | null>();
    const read = vi.fn(async () => makeReading());
    const h = makeTestHarness({ check: () => check.promise, read });
    await h.runner.connect();
    const reading = h.runner.readOnce({ averages: 2 });
    expect(read).not.toHaveBeenCalled();
    check.resolve('These settings were refused.');
    await reading;
    expect(read).not.toHaveBeenCalled();
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'ready', error: 'These settings were refused.' });
    expect(h.getCloseCalls()).toBe(0);
  });

  it('keeps sweeping with accepted values and ignores overtaken check results and errors', async () => {
    const old = deferred<string | null>();
    const newer = deferred<string | null>();
    const staleFailure = deferred<string | null>();
    const read = vi.fn(async (_settings: FormValues) => makeReading());
    const h = makeTestHarness({
      minIntervalMs: 50,
      check: ({ averages }) => averages === 2 ? old.promise : averages === 3 ? newer.promise
        : averages === 4 ? staleFailure.promise : null,
      read,
    });
    await h.runner.connect();
    h.runner.start({ averages: 1 });
    h.runner.updateSettings({ averages: 4 });
    h.runner.updateSettings({ averages: 2 });
    h.runner.updateSettings({ averages: 3 });
    await vi.advanceTimersByTimeAsync(110);
    expect(read.mock.calls.map(([settings]) => settings.averages)).toEqual([1, 1, 1]);
    newer.resolve(null);
    await vi.advanceTimersByTimeAsync(50);
    old.resolve(null);
    staleFailure.reject(new Error('Older check failed.'));
    await vi.advanceTimersByTimeAsync(50);
    expect(read.mock.calls.map(([settings]) => settings.averages)).toEqual([1, 1, 1, 3, 3]);
    expect(h.statuses.at(-1)?.phase).toBe('continuous');
    await h.runner.disconnect();
  });

  it('cancels a gated read as soon as a settings edit overtakes it', async () => {
    const pending = deferred<string | null>();
    const read = vi.fn(async () => makeReading());
    const h = makeTestHarness({ check: ({ averages }) => averages === 2 ? pending.promise : null, read });
    await h.runner.connect();
    const reading = h.runner.readOnce({ averages: 2 });
    h.runner.updateSettings({ averages: 3 });
    await reading;
    pending.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).not.toHaveBeenCalled();
    await h.runner.readOnce();
    expect(read).toHaveBeenCalledWith({ averages: 3 }, { signal: expect.any(AbortSignal) });
  });

  it.each([
    ['rejects', 'Async check failed.'],
    ['times out', 'Device settings check timed out after 2000 ms.'],
  ])('closes once when the current check %s', async (result, error) => {
    const check = deferred<string | null>();
    const h = makeTestHarness({ check: () => check.promise });
    await h.runner.connect();
    const reading = h.runner.readOnce();
    if (result === 'rejects') check.reject(new Error(error));
    await vi.advanceTimersByTimeAsync(2_000);
    await reading;
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'error', error });
    expect(h.getCloseCalls()).toBe(1);
    expect(h.getLinkCloseCalls()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears pending checks when disconnecting and ignores their eventual results', async () => {
    const check = deferred<string | null>();
    const h = makeTestHarness({ check: () => check.promise });
    await h.runner.connect();
    const reading = h.runner.readOnce();
    await h.runner.disconnect();
    await reading;
    expect(vi.getTimerCount()).toBe(0);
    check.reject(new Error('Old session check failed.'));
    await vi.advanceTimersByTimeAsync(2_500);
    expect(h.statuses.at(-1)).toEqual({ phase: 'idle' });
    expect(h.getCloseCalls()).toBe(1);
    expect(h.readings).toHaveLength(0);
  });

  it('routes idle-session failures through normal cleanup and permits reconnect', async () => {
    const h = makeTestHarness();
    await h.runner.connect();
    h.triggerFailure('Worker stopped.');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Worker stopped.' });
    expect(h.getCloseCalls()).toBe(1);
    expect(h.getLinkCloseCalls()).toBe(1);
    await h.runner.connect();
    expect(h.statuses.at(-1)?.phase).toBe('ready');
  });
});

describe('device actions use the current validated settings', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const ACTION_PANEL: FormSchema = {
    slot: { kind: 'number', title: 'Slot', defaultValue: 1, min: 1, max: 4, integer: true },
    save: { kind: 'action', title: 'Save calibration', danger: true },
  };

  it('runs an action with valid visible settings and reports a busy phase while it runs', async () => {
    const gate = deferred<void>();
    const action = vi.fn(async (_id: string, _settings: FormValues) => gate.promise);
    const h = makeTestHarness({ panel: ACTION_PANEL, action });
    await h.runner.connect();
    const running = h.runner.action('save', { slot: 3 });
    expect(action).toHaveBeenCalledWith('save', { slot: 3 });
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'action', action: 'save' });
    gate.resolve();
    await running;
    expect(h.statuses.at(-1)?.phase).toBe('ready');
  });

  it('refuses invalid schema values and rejected check() results without running the action', async () => {
    const action = vi.fn(async () => undefined);
    const h = makeTestHarness({
      panel: ACTION_PANEL,
      action,
      check: ({ slot }) => slot === 2 ? 'Slot 2 is write-protected.' : null,
    });
    await h.runner.connect();
    await h.runner.action('save', { slot: 9 });
    expect(action).not.toHaveBeenCalled();
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'ready', error: 'Slot must be at most 4.' });
    expect(h.settingsErrors.at(-1)).toEqual({ slot: 'Slot must be at most 4.' });
    await h.runner.action('save', { slot: 2 });
    expect(action).not.toHaveBeenCalled();
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'ready', error: 'Slot 2 is write-protected.' });
    expect(h.getCloseCalls()).toBe(0);
  });

  it('never runs an action with the previous slot while the new slot is pending or refused (reported reproduction)', async () => {
    const checks: ReturnType<typeof deferred<string | null>>[] = [];
    const action = vi.fn(async (_id: string, _settings: FormValues) => undefined);
    const h = makeTestHarness({
      panel: ACTION_PANEL,
      action,
      check: ({ slot }) => {
        if (slot === 1) return null;
        const pending = deferred<string | null>();
        checks.push(pending);
        return pending.promise;
      },
    });
    await h.runner.connect();
    h.runner.updateSettings({ slot: 1 });
    h.runner.updateSettings({ slot: 2 });
    expect(h.pendingStates.at(-1)).toBe(true);

    // Save while slot 2 is pending: nothing runs with slot 1.
    const first = h.runner.action('save');
    expect(action).not.toHaveBeenCalled();
    checks.at(-1)?.resolve('Slot 2 is write-protected.');
    await first;
    expect(action).not.toHaveBeenCalled();
    expect(h.pendingStates.at(-1)).toBe(false);
    expect(h.settingsErrors.at(-1)).toEqual({ _form: 'Slot 2 is write-protected.' });

    // Save again after the refusal: the runner still validates slot 2, not slot 1.
    const second = h.runner.action('save');
    checks.at(-1)?.resolve('Slot 2 is write-protected.');
    await second;
    expect(action).not.toHaveBeenCalled();

    // Recovery: choosing a valid slot makes the action available again.
    h.runner.updateSettings({ slot: 1 });
    await h.runner.action('save');
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith('save', { slot: 1 });
  });

  it('runs a gated action with the new settings once their pending check accepts them', async () => {
    const pending = deferred<string | null>();
    const action = vi.fn(async (_id: string, _settings: FormValues) => undefined);
    const h = makeTestHarness({ panel: ACTION_PANEL, action, check: ({ slot }) => slot === 3 ? pending.promise : null });
    await h.runner.connect();
    const running = h.runner.action('save', { slot: 3 });
    expect(action).not.toHaveBeenCalled();
    pending.resolve(null);
    await running;
    expect(action).toHaveBeenCalledWith('save', { slot: 3 });
  });

  it('drops a gated action when a settings edit overtakes its check and ignores the stale result', async () => {
    const pending = deferred<string | null>();
    const action = vi.fn(async (_id: string, _settings: FormValues) => undefined);
    const h = makeTestHarness({ panel: ACTION_PANEL, action, check: ({ slot }) => slot === 3 ? pending.promise : null });
    await h.runner.connect();
    const running = h.runner.action('save', { slot: 3 });
    h.runner.updateSettings({ slot: 4 });
    pending.resolve(null);
    await running;
    await vi.advanceTimersByTimeAsync(0);
    expect(action).not.toHaveBeenCalled();
    expect(h.statuses.at(-1)?.phase).toBe('ready');
  });

  it('refuses actions during a read, during continuous, for unknown IDs, and ignores repeated clicks', async () => {
    const readGate = deferred<DeviceReading>();
    const actionGate = deferred<void>();
    const action = vi.fn(async () => actionGate.promise);
    const read = vi.fn(async () => readGate.promise);
    const h = makeTestHarness({ panel: ACTION_PANEL, action, read });
    await h.runner.connect();

    const reading = h.runner.readOnce();
    await h.runner.action('save');
    expect(action).not.toHaveBeenCalled();
    readGate.resolve(makeReading());
    await reading;

    await h.runner.action('slot');
    await h.runner.action('missing');
    expect(action).not.toHaveBeenCalled();

    const first = h.runner.action('save');
    const second = h.runner.action('save');
    await h.runner.readOnce();
    h.runner.start();
    expect(action).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    actionGate.resolve();
    await Promise.all([first, second]);
    expect(h.statuses.at(-1)?.phase).toBe('ready');
  });

  it('returns promptly when disconnected during an action and ignores its late result', async () => {
    const gate = deferred<void>();
    const h = makeTestHarness({ panel: ACTION_PANEL, action: async () => gate.promise });
    await h.runner.connect();
    const running = h.runner.action('save');
    await h.runner.disconnect();
    await running;
    gate.reject(new Error('Too late.'));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.statuses.at(-1)).toEqual({ phase: 'idle' });
    expect(h.getCloseCalls()).toBe(1);
  });

  it('times out a hanging action with the read timeout and closes the session once', async () => {
    const h = makeTestHarness({ panel: ACTION_PANEL, readTimeoutMs: 1_000, action: () => new Promise<void>(() => undefined) });
    await h.runner.connect();
    const running = h.runner.action('save');
    await vi.advanceTimersByTimeAsync(1_000);
    await running;
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Device action "Save calibration" timed out after 1000 ms.' });
    expect(h.getCloseCalls()).toBe(1);
    expect(h.getLinkCloseCalls()).toBe(1);
  });

  it('reports whether the session handles action buttons', async () => {
    const withHandler = makeTestHarness({ panel: ACTION_PANEL, action: async () => undefined });
    await withHandler.runner.connect();
    expect(withHandler.statuses.at(-1)).toMatchObject({ phase: 'ready', actionHandler: true });
    const without = makeTestHarness({ panel: ACTION_PANEL });
    await without.runner.connect();
    expect(without.statuses.at(-1)).toMatchObject({ phase: 'ready', actionHandler: false });
    expect(without.logs.some((line) => line.includes('no action handler'))).toBe(true);
  });
});

describe('device readouts', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const READOUT_PANEL: FormSchema = {
    averages: { kind: 'number', title: 'Averages', defaultValue: 1, min: 1, max: 16, integer: true },
    temperature: { kind: 'readout', title: 'Temperature', unit: '\u00b0C' },
    mode: { kind: 'readout', title: 'Mode' },
  };

  function readoutHarness(onConnect?: (ctx: DeviceContext<null>) => void) {
    const updates: Readonly<Record<string, string | number | boolean>>[] = [];
    let ctxRef: DeviceContext<null> | null = null;
    const read = vi.fn(async (_settings: FormValues) => makeReading());
    const runner = createDeviceRunner({
      device: {
        id: 'r', name: 'Readout device', transport: { kind: 'none' }, panel: READOUT_PANEL,
        connect: async (ctx) => {
          ctxRef = ctx;
          onConnect?.(ctx);
          return { identify: async () => ({ model: 'R' }), read, close: async () => undefined };
        },
      },
      openLink: async () => ({ link: null, close: async () => undefined }),
      onReading: () => undefined,
      onStatus: () => undefined,
      onReadouts: (values) => { updates.push(values); },
      onLog: (message) => { logs.push(message); },
    });
    const logs: string[] = [];
    return { runner, updates, logs, read, ctx: () => ctxRef };
  }

  it('publishes validated values, keeps early values that match the panel, merges updates, and clears with null', async () => {
    const h = readoutHarness((ctx) => ctx.setReadouts?.({ temperature: 23.5, stray: 'x' }));
    await h.runner.connect();
    expect(h.updates.at(-1)).toEqual({ temperature: 23.5 });
    h.ctx()?.setReadouts?.({ mode: 'Fast' });
    expect(h.updates.at(-1)).toEqual({ temperature: 23.5, mode: 'Fast' });
    h.ctx()?.setReadouts?.({ temperature: null });
    expect(h.updates.at(-1)).toEqual({ mode: 'Fast' });
  });

  it('ignores invalid updates with a log line, skips unchanged values, and never reads or changes settings', async () => {
    const h = readoutHarness();
    await h.runner.connect();
    h.ctx()?.setReadouts?.({ mode: 'Fast' });
    const count = h.updates.length;
    h.ctx()?.setReadouts?.({ mode: 'Fast' });
    expect(h.updates).toHaveLength(count);
    h.ctx()?.setReadouts?.({ averages: 3 });
    h.ctx()?.setReadouts?.({ mode: 'x'.repeat(121) });
    h.ctx()?.setReadouts?.({ mode: Number.NaN });
    h.ctx()?.setReadouts?.(['Fast'] as unknown as Record<string, string>);
    expect(h.updates).toHaveLength(count);
    expect(h.logs.filter((line) => line.startsWith('Ignored readout update'))).toHaveLength(4);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.runner.validateSettings({ averages: 2, temperature: 'hot' })).toEqual({});
  });

  it('clears readouts on disconnect and ignores updates from a replaced session', async () => {
    const h = readoutHarness();
    await h.runner.connect();
    const first = h.ctx();
    first?.setReadouts?.({ mode: 'Fast' });
    await h.runner.disconnect();
    expect(h.updates.at(-1)).toEqual({});
    await h.runner.connect();
    first?.setReadouts?.({ mode: 'Stale' });
    expect(h.updates.at(-1)).toEqual({});
    h.ctx()?.setReadouts?.({ mode: 'Fresh' });
    expect(h.updates.at(-1)).toEqual({ mode: 'Fresh' });
  });
});

describe('built-in plugins follow the external contract', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('refuses an invalid identity and an invalid panel with the step that failed', async () => {
    const badIdentity = makeTestHarness({ identify: async () => ({ model: '' }) });
    await badIdentity.runner.connect();
    expect(badIdentity.statuses.at(-1)).toMatchObject({ phase: 'error', errorKind: 'identify' });
    expect(badIdentity.getCloseCalls()).toBe(1);

    const badPanel = makeTestHarness({
      panel: { gain: { kind: 'number', title: 'Gain', defaultValue: 50, min: 0, max: 10 } },
    });
    await badPanel.runner.connect();
    expect(badPanel.statuses.at(-1)).toMatchObject({
      phase: 'error',
      errorKind: 'plugin',
      error: 'Invalid device panel field "gain": defaultValue must lie between min and max.',
    });
    expect(badPanel.getCloseCalls()).toBe(1);
  });

  it('routes ctx.onFailure from a built-in plugin to a plugin error', async () => {
    const h = makeTestHarness();
    await h.runner.connect();
    h.triggerFailure('Background poll failed.');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'error', error: 'Background poll failed.', errorKind: 'plugin' });
  });
});

describe('serial baud rate option', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const fakeSerial: SerialLink = {
    write: async () => undefined,
    readLine: async () => '',
    readUntil: async () => '',
    readBytes: async () => new Uint8Array(0),
    clear: async () => undefined,
    info: {},
  };

  it('passes the picked baud rate to openLink, ignores a plugin setting named baudRate, and keeps it out of read() settings', async () => {
    const seenTransports: DeviceTransport[] = [];
    const seenReadSettings: FormValues[] = [];
    const settingsSchema: FormSchema = {
      baudRate: { kind: 'choice', title: 'Baud rate', options: ['9600', '57600', '115200'], defaultValue: '57600' },
    };
    const device: Extract<DeviceDefinition, { readonly transport: { readonly kind: 'serial' } }> = {
      id: 'serial-dev',
      name: 'Serial device',
      transport: { kind: 'serial', baudRate: 115200, match: [{ usbVendorId: 0x303a }] },
      panel: TEST_PANEL,
      connect: async () => ({
        identify: async () => ({ model: 'Serial meter' }),
        read: async (settings) => {
          seenReadSettings.push(settings);
          return makeReading();
        },
        close: async () => undefined,
      }),
    };

    const withPicked = createDeviceRunner({
      device,
      baudRate: 9600,
      pluginSettingsSchema: settingsSchema,
      pluginSettings: { baudRate: '57600' },
      openLink: async (transport) => {
        seenTransports.push(transport);
        return { link: fakeSerial, close: async () => undefined };
      },
      onReading: () => undefined,
      onStatus: () => undefined,
    });

    await withPicked.connect();
    await withPicked.readOnce();
    expect(seenTransports).toEqual([{ kind: 'serial', baudRate: 9600, match: [{ usbVendorId: 0x303a }] }]);
    expect(seenReadSettings).toEqual([{ averages: 1 }]);
    await withPicked.disconnect();

    // Without a picked baudRate, uses transport.baudRate (not the plugin setting named baudRate).
    const withDefault = createDeviceRunner({
      device,
      pluginSettingsSchema: settingsSchema,
      pluginSettings: { baudRate: '57600' },
      openLink: async (transport) => {
        seenTransports.push(transport);
        return { link: fakeSerial, close: async () => undefined };
      },
      onReading: () => undefined,
      onStatus: () => undefined,
    });
    await withDefault.connect();
    expect(seenTransports.at(-1)).toEqual({ kind: 'serial', baudRate: 115200, match: [{ usbVendorId: 0x303a }] });
    await withDefault.disconnect();
  });
});
