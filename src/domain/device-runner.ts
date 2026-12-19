// ============================================================================
// Mergen Scope — Device Runner State Machine
// ============================================================================
// Plain TypeScript (React-free; only timers and AbortController).
// Owns lifecycle, single-session close, read serialization, timeouts, and
// continuous sweep pacing for a DeviceDefinition.
// ============================================================================

import type {
  DeviceContext,
  DeviceDefinition,
  DeviceIdentity,
  DeviceReading,
  DeviceSession,
  DeviceTransport,
  FormSchema,
  FormValues,
  MessageLink,
  SerialLink,
} from '../types/plugin';
import { defaultFormValues, validateFormValues } from './plugin-form';
import { validateDeviceReading } from './plugin-reading';

export type DeviceRunnerPhase = 'idle' | 'connecting' | 'ready' | 'reading' | 'continuous' | 'error';

export interface DeviceStatus {
  readonly phase: DeviceRunnerPhase;
  readonly identity?: DeviceIdentity;
  readonly panel?: FormSchema;
  readonly error?: string;
}

export interface DeviceRunnerOptions {
  readonly device: DeviceDefinition;
  readonly openLink: (transport: DeviceTransport) => Promise<null | SerialLink | MessageLink>;
  readonly onReading: (reading: DeviceReading) => Promise<void> | void;
  readonly onStatus: (status: DeviceStatus) => void;
  readonly onLog?: (message: string) => void;
  readonly minIntervalMs?: number;
}

export interface DeviceRunner {
  connect(): Promise<void>;
  readOnce(settings?: FormValues): Promise<void>;
  start(settings?: FormValues): void;
  pause(): void;
  updateSettings(settings: FormValues): void;
  action(id: string): Promise<void>;
  disconnect(): Promise<void>;
}

const DEFAULT_READ_TIMEOUT_MS = 30_000;
const DEFAULT_MIN_INTERVAL_MS = 100;

type NoneDevice = Extract<DeviceDefinition, { readonly transport: { readonly kind: 'none' } }>;
type SerialDevice = Extract<DeviceDefinition, { readonly transport: { readonly kind: 'serial' } }>;
type WebSocketDevice = Extract<DeviceDefinition, { readonly transport: { readonly kind: 'websocket' } }>;

function isNoneDevice(device: DeviceDefinition): device is NoneDevice {
  return device.transport.kind === 'none';
}

function isSerialDevice(device: DeviceDefinition): device is SerialDevice {
  return device.transport.kind === 'serial';
}

function isWebSocketDevice(device: DeviceDefinition): device is WebSocketDevice {
  return device.transport.kind === 'websocket';
}

function isSerialLink(link: null | SerialLink | MessageLink): link is SerialLink {
  return link !== null && 'command' in link;
}

function isMessageLink(link: null | SerialLink | MessageLink): link is MessageLink {
  return link !== null && 'send' in link;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function firstFormError(errors: Readonly<Record<string, string>>): string {
  const first = Object.values(errors)[0];
  return first ?? 'Invalid device settings.';
}

async function connectDeviceSession(
  device: DeviceDefinition,
  link: null | SerialLink | MessageLink,
  signal: AbortSignal,
  log: (message: string) => void,
): Promise<DeviceSession> {
  if (isNoneDevice(device)) {
    const ctx: DeviceContext<null> = { link: null, signal, log };
    return device.connect(ctx);
  }
  if (isSerialDevice(device)) {
    if (!isSerialLink(link)) {
      throw new Error('Serial transport did not provide a serial link.');
    }
    const ctx: DeviceContext<SerialLink> = { link, signal, log };
    return device.connect(ctx);
  }
  if (isWebSocketDevice(device)) {
    if (!isMessageLink(link)) {
      throw new Error('WebSocket transport did not provide a message link.');
    }
    const ctx: DeviceContext<MessageLink> = { link, signal, log };
    return device.connect(ctx);
  }
  throw new Error('Unsupported device transport.');
}

/** Create a controller for connecting to, reading from, and disconnecting a DeviceDefinition. */
export function createDeviceRunner(options: DeviceRunnerOptions): DeviceRunner {
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;

  let epoch = 0;
  let runSeq = 0;
  let phase: DeviceRunnerPhase = 'idle';
  let session: DeviceSession | null = null;
  const closePromises = new WeakMap<DeviceSession, Promise<void>>();
  let controller: AbortController | null = null;
  let identity: DeviceIdentity | undefined = undefined;
  let panel: FormSchema | undefined = undefined;
  let currentSettings: FormValues = {};
  let pauseRequested = false;
  let readingInFlight = false;
  let intervalTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalResolve: (() => void) | null = null;

  function getPhase(): DeviceRunnerPhase {
    return phase;
  }

  function emitStatus(next: DeviceStatus): void {
    phase = next.phase;
    options.onStatus(next);
  }

  function readyStatus(): DeviceStatus {
    return {
      phase: 'ready',
      ...(identity !== undefined ? { identity } : {}),
      ...(panel !== undefined ? { panel } : {}),
    };
  }

  function clearIntervalWait(): void {
    if (intervalTimer !== null) {
      clearTimeout(intervalTimer);
      intervalTimer = null;
    }
    if (intervalResolve !== null) {
      const resolve = intervalResolve;
      intervalResolve = null;
      resolve();
    }
  }

  function closeSessionTargetOnce(target: DeviceSession | null): Promise<void> {
    if (!target) {
      return Promise.resolve();
    }
    const existing = closePromises.get(target);
    if (existing) {
      return existing;
    }
    const promise = (async () => {
      try {
        await target.close();
      } catch {
        // Never reject while closing a session.
      }
    })();
    closePromises.set(target, promise);
    return promise;
  }

  function closeSessionOnce(): Promise<void> {
    return closeSessionTargetOnce(session);
  }

  async function transitionToError(myEpoch: number, message: string): Promise<void> {
    if (myEpoch !== epoch || phase === 'error' || phase === 'idle') return;
    runSeq += 1;
    clearIntervalWait();
    controller?.abort();
    emitStatus({
      phase: 'error',
      ...(identity !== undefined ? { identity } : {}),
      ...(panel !== undefined ? { panel } : {}),
      error: message,
    });
    await closeSessionOnce();
  }

  async function executeRead(
    settingsSnapshot: FormValues,
    myEpoch: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    const validated = validateFormValues(panel ?? {}, settingsSnapshot);
    if (!validated.ok) {
      await transitionToError(myEpoch, firstFormError(validated.errors));
      return false;
    }
    if (!session || myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
      return false;
    }

    const timeoutMs = options.device.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;

    try {
      const readPromise = session.read(validated.values);
      // Avoid unhandled rejection if the underlying read rejects after timeout wins the race.
      readPromise.catch(() => undefined);

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Device read timed out after ${timeoutMs} ms.`));
        }, timeoutMs);
      });

      const rawReading = await Promise.race([readPromise, timeoutPromise]);
      if (myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
        return false;
      }

      const checked = validateDeviceReading(rawReading);
      if (!checked.ok) {
        await transitionToError(myEpoch, checked.reason);
        return false;
      }

      await options.onReading(checked.reading);
      if (myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
        return false;
      }
      return true;
    } catch (error) {
      if (timedOut) {
        await transitionToError(myEpoch, errorMessage(error));
        return false;
      }
      if (myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
        return false;
      }
      await transitionToError(myEpoch, errorMessage(error));
      return false;
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    }
  }

  async function runContinuous(myEpoch: number, myRunSeq: number, signal: AbortSignal): Promise<void> {
    try {
      while (myEpoch === epoch && myRunSeq === runSeq && !signal.aborted && phase === 'continuous') {
        const startedAt = Date.now();
        readingInFlight = true;
        let ok = false;
        try {
          ok = await executeRead(currentSettings, myEpoch, signal);
        } finally {
          if (myEpoch === epoch) {
            readingInFlight = false;
          }
        }

        if (!ok || myEpoch !== epoch || myRunSeq !== runSeq || signal.aborted || phase !== 'continuous') {
          return;
        }
        if (pauseRequested) {
          emitStatus(readyStatus());
          return;
        }

        const delay = Math.max(0, minIntervalMs - (Date.now() - startedAt));
        await new Promise<void>((resolve) => {
          intervalResolve = resolve;
          intervalTimer = setTimeout(() => {
            intervalTimer = null;
            intervalResolve = null;
            resolve();
          }, delay);
        });

        if (myEpoch !== epoch || myRunSeq !== runSeq || signal.aborted || phase !== 'continuous' || pauseRequested) {
          return;
        }
      }
    } catch (error) {
      if (myEpoch === epoch && !signal.aborted && phase !== 'error') {
        await transitionToError(myEpoch, errorMessage(error));
      }
    }
  }

  return {
    async connect(): Promise<void> {
      if (phase === 'connecting' || phase === 'ready' || phase === 'reading' || phase === 'continuous') {
        return;
      }

      epoch += 1;
      runSeq += 1;
      const myEpoch = epoch;
      clearIntervalWait();
      controller?.abort();

      const nextController = new AbortController();
      controller = nextController;
      const signal = nextController.signal;

      session = null;
      identity = undefined;
      panel = undefined;
      currentSettings = {};
      pauseRequested = false;
      readingInFlight = false;

      emitStatus({ phase: 'connecting' });

      let localSession: DeviceSession | null = null;
      try {
        const link = await options.openLink(options.device.transport);
        if (myEpoch !== epoch || signal.aborted) {
          return;
        }

        const connectedSession = await connectDeviceSession(
          options.device,
          link,
          signal,
          (message) => {
            if (myEpoch === epoch && !signal.aborted) {
              options.onLog?.(message);
            }
          },
        );

        if (myEpoch !== epoch) {
          await closeSessionTargetOnce(connectedSession);
          return;
        }
        if (signal.aborted) {
          session = connectedSession;
          await closeSessionOnce();
          return;
        }

        localSession = connectedSession;
        session = connectedSession;

        const nextIdentity = await localSession.identify();
        if (myEpoch !== epoch) {
          await closeSessionTargetOnce(localSession);
          return;
        }
        if (signal.aborted) {
          await closeSessionOnce();
          return;
        }

        identity = nextIdentity;
        panel = localSession.panel ?? options.device.panel;
        currentSettings = defaultFormValues(panel ?? {});
        emitStatus(readyStatus());
      } catch (error) {
        if (myEpoch !== epoch) {
          await closeSessionTargetOnce(localSession);
          return;
        }
        if (signal.aborted) {
          await closeSessionOnce();
          return;
        }
        await transitionToError(myEpoch, errorMessage(error));
      }
    },

    async readOnce(settings?: FormValues): Promise<void> {
      if (phase !== 'ready' || readingInFlight || !session || !controller) {
        return;
      }
      const myEpoch = epoch;
      const signal = controller.signal;
      const candidate = settings ?? currentSettings;
      const validated = validateFormValues(panel ?? {}, candidate);
      if (!validated.ok) {
        await transitionToError(myEpoch, firstFormError(validated.errors));
        return;
      }

      currentSettings = validated.values;
      readingInFlight = true;
      emitStatus({
        phase: 'reading',
        ...(identity !== undefined ? { identity } : {}),
        ...(panel !== undefined ? { panel } : {}),
      });

      try {
        await executeRead(currentSettings, myEpoch, signal);
      } finally {
        if (myEpoch === epoch) {
          readingInFlight = false;
        }
      }

      if (myEpoch === epoch && !signal.aborted && getPhase() === 'reading') {
        emitStatus(readyStatus());
      }
    },

    start(settings?: FormValues): void {
      if (phase !== 'ready' || readingInFlight || !session || !controller) {
        return;
      }
      const myEpoch = epoch;
      const signal = controller.signal;
      const candidate = settings ?? currentSettings;
      const validated = validateFormValues(panel ?? {}, candidate);
      if (!validated.ok) {
        void transitionToError(myEpoch, firstFormError(validated.errors));
        return;
      }

      currentSettings = validated.values;
      pauseRequested = false;
      const myRunSeq = ++runSeq;
      emitStatus({
        phase: 'continuous',
        ...(identity !== undefined ? { identity } : {}),
        ...(panel !== undefined ? { panel } : {}),
      });
      void runContinuous(myEpoch, myRunSeq, signal);
    },

    pause(): void {
      if (phase !== 'continuous') {
        return;
      }
      pauseRequested = true;
      if (!readingInFlight && intervalTimer !== null) {
        runSeq += 1;
        clearIntervalWait();
        emitStatus(readyStatus());
      }
    },

    updateSettings(settings: FormValues): void {
      if (phase === 'idle' || phase === 'error') {
        return;
      }
      const validated = validateFormValues(panel ?? {}, settings);
      if (!validated.ok) {
        void transitionToError(epoch, firstFormError(validated.errors));
        return;
      }
      currentSettings = validated.values;
    },

    async action(id: string): Promise<void> {
      if (phase !== 'ready' || readingInFlight || !session?.action || !controller) {
        return;
      }
      const myEpoch = epoch;
      const signal = controller.signal;
      readingInFlight = true;
      try {
        await session.action(id, currentSettings);
      } catch (error) {
        if (myEpoch === epoch && !signal.aborted && getPhase() !== 'error') {
          await transitionToError(myEpoch, errorMessage(error));
        }
      } finally {
        if (myEpoch === epoch) {
          readingInFlight = false;
        }
      }
    },

    async disconnect(): Promise<void> {
      epoch += 1;
      const disconnectEpoch = epoch;
      runSeq += 1;
      clearIntervalWait();
      controller?.abort();
      controller = null;
      readingInFlight = false;
      pauseRequested = false;
      identity = undefined;
      panel = undefined;
      currentSettings = {};
      if (phase !== 'idle') {
        emitStatus({ phase: 'idle' });
      }
      await closeSessionOnce();
      if (disconnectEpoch === epoch) {
        session = null;
      }
    },
  };
}
