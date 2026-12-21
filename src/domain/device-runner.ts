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
  DeviceSession,
  DeviceTransport,
  FormSchema,
  FormValues,
  MessageLink,
  OpenedLink,
  PluginContext,
  SerialLink,
} from '../types/plugin';
import { defaultFormValues, readoutFieldIds, validateFormValues, validateReadoutValues } from './plugin-form';
import type { ReadoutValues } from './plugin-form';
import { validateFormSchema } from './plugin-manifest';
import { validateDeviceIdentity, validateDeviceReading } from './plugin-reading';
import type { NormalizedPluginData } from './plugin-reading';
import { APP_VERSION, PROGRESS_INTERVAL_MS, hasPluginFeature } from './plugin-api';
import { validatePluginProgress } from './plugin-results';
import type { PluginProgress } from './plugin-results';

export type DeviceRunnerPhase = 'idle' | 'connecting' | 'ready' | 'reading' | 'continuous' | 'action' | 'error';

/** Which step failed, so the host can say more than the plugin's message. */
export type DeviceErrorKind = 'connection' | 'identify' | 'settings' | 'read' | 'action' | 'plugin';

export interface DeviceStatus {
  readonly phase: DeviceRunnerPhase;
  readonly identity?: DeviceIdentity;
  readonly panel?: FormSchema;
  readonly error?: string;
  /** Set with phase 'error'. */
  readonly errorKind?: DeviceErrorKind;
  /** The action field ID while phase is 'action'. */
  readonly action?: string;
  /** Whether the connected session handles action buttons. Set once connected. */
  readonly actionHandler?: boolean;
}

export type DeviceLink = null | SerialLink | MessageLink;

export type { OpenedLink } from '../types/plugin';

// Host adapters can abandon an overtaken check without changing the plugin API.
export const checkWithSignal = Symbol('checkWithSignal');

export interface HostDeviceSession extends DeviceSession {
  [checkWithSignal]?(settings: FormValues, signal: AbortSignal): ReturnType<NonNullable<DeviceSession['check']>>;
}

export interface DeviceRunnerOptions {
  readonly device: DeviceDefinition;
  readonly openLink: (
    transport: DeviceTransport,
    onLost: (reason: string) => void,
    signal: AbortSignal,
  ) => Promise<OpenedLink>;
  readonly onReading: (reading: NormalizedPluginData) => Promise<void> | void;
  readonly onStatus: (status: DeviceStatus) => void;
  readonly onSettingsErrors?: (errors: Readonly<Record<string, string>>) => void;
  /** True while an asynchronous session.check() for the latest settings is running. */
  readonly onSettingsPending?: (pending: boolean) => void;
  /** Validated readout values for the active panel; called only when they change. */
  readonly onReadouts?: (values: ReadoutValues) => void;
  /** Duration of each successful read, measured from the call to read() until validation. */
  readonly onReadComplete?: (durationMs: number) => void;
  readonly onLog?: (message: string) => void;
  readonly onProgress?: (progress: PluginProgress | undefined) => void;
  readonly minIntervalMs?: number;
}

export interface DeviceRunner {
  connect(): Promise<void>;
  readOnce(settings?: FormValues): Promise<void>;
  start(settings?: FormValues): void;
  pause(): void;
  updateSettings(settings: FormValues): void;
  /** Validate against the active panel schema and session.check; returns field errors (and '_form' if check fails). */
  validateSettings(settings: FormValues): SettingsErrors | Promise<SettingsErrors>;
  /**
   * Run a panel action with `settings` (default: the latest settings passed to the runner). The
   * settings go through the same validation and session.check() as a read; the action runs only
   * once they are accepted, and never while a read, continuous run or another action is active.
   */
  action(id: string, settings?: FormValues): Promise<void>;
  disconnect(): Promise<void>;
}

const DEFAULT_READ_TIMEOUT_MS = 30_000;
const DEFAULT_MIN_INTERVAL_MS = 100;
const CLOSE_TIMEOUT_MS = 1_500;
const CHECK_TIMEOUT_MS = 2_000;

type SettingsErrors = Readonly<Record<string, string>>;

function checkErrors(error: string | null): SettingsErrors {
  return error !== null && error.trim() !== '' ? { _form: error } : {};
}

function withCheckTimeout(check: Promise<string | null>, signal: AbortSignal): Promise<SettingsErrors> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    };
    const cancel = () => {
      cleanup();
      resolve({});
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Device settings check timed out after 2000 ms.'));
    }, CHECK_TIMEOUT_MS);
    signal.addEventListener('abort', cancel, { once: true });
    check.then((error) => {
      cleanup();
      try {
        resolve(checkErrors(error));
      } catch (invalid) {
        reject(invalid);
      }
    }, (error: unknown) => {
      cleanup();
      reject(error);
    });
    if (signal.aborted) cancel();
  });
}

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

function withCloseTimeout(closeFn: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, CLOSE_TIMEOUT_MS);
    try {
      Promise.resolve(closeFn()).then(finish, finish);
    } catch {
      finish();
    }
  });
}

type HostContextParts = PluginContext & Pick<DeviceContext, 'onFailure' | 'setReadouts' | 'setSettings' | 'setPanel'>;

async function connectDeviceSession(
  device: DeviceDefinition,
  link: DeviceLink,
  parts: HostContextParts,
): Promise<DeviceSession> {
  if (isNoneDevice(device)) {
    const ctx: DeviceContext<null> = { link: null, ...parts };
    return device.connect(ctx);
  }
  if (isSerialDevice(device)) {
    if (!isSerialLink(link)) {
      throw new Error('Serial transport did not provide a serial link.');
    }
    const ctx: DeviceContext<SerialLink> = { link, ...parts };
    return device.connect(ctx);
  }
  if (isWebSocketDevice(device)) {
    if (!isMessageLink(link)) {
      throw new Error('WebSocket transport did not provide a message link.');
    }
    const ctx: DeviceContext<MessageLink> = { link, ...parts };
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
  let session: HostDeviceSession | null = null;
  let openedLink: OpenedLink | null = null;
  const closePromises = new WeakMap<DeviceSession, Promise<void>>();
  const linkClosePromises = new WeakMap<OpenedLink, Promise<void>>();
  let controller: AbortController | null = null;
  let identity: DeviceIdentity | undefined = undefined;
  let panel: FormSchema | undefined = undefined;
  let currentSettings: FormValues = {};
  // The latest settings the host asked for, accepted or not. Actions default to these.
  let requestedSettings: FormValues = {};
  let readouts: ReadoutValues = {};
  let checkController: AbortController | null = null;
  let checkPending = false;
  let pauseRequested = false;
  let readingInFlight = false;
  let hasProgress = false;
  let lastProgress = -Infinity;

  function clearProgress(): void {
    if (hasProgress) options.onProgress?.(undefined);
    hasProgress = false;
    lastProgress = -Infinity;
  }
  let intervalTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalResolve: (() => void) | null = null;

  function getPhase(): DeviceRunnerPhase {
    return phase;
  }

  function emitStatus(next: DeviceStatus): void {
    phase = next.phase;
    options.onStatus(next);
  }

  function connectedStatus<P extends DeviceRunnerPhase>(nextPhase: P): DeviceStatus & { readonly phase: P } {
    return {
      phase: nextPhase,
      ...(identity !== undefined ? { identity } : {}),
      ...(panel !== undefined ? { panel } : {}),
      actionHandler: typeof session?.action === 'function',
    };
  }

  function readyStatus(): DeviceStatus {
    return connectedStatus('ready');
  }

  function setPending(pending: boolean): void {
    if (checkPending === pending) return;
    checkPending = pending;
    options.onSettingsPending?.(pending);
  }

  function emitReadouts(next: ReadoutValues): void {
    const keys = Object.keys(next);
    const same = keys.length === Object.keys(readouts).length
      && keys.every((key) => Object.hasOwn(readouts, key) && readouts[key] === next[key]);
    readouts = next;
    if (!same) options.onReadouts?.(next);
  }

  function clearReadouts(): void {
    emitReadouts({});
  }

  // Readouts can arrive before the panel is known (during connect or identify); they are
  // filtered against the panel when the device becomes ready.
  function applyReadouts(myEpoch: number, raw: unknown): void {
    if (myEpoch !== epoch || phase === 'error' || phase === 'idle') return;
    const checked = validateReadoutValues(raw, panel);
    if (!checked.ok) {
      options.onLog?.(`Ignored readout update: ${checked.reason}`);
      return;
    }
    const next: Record<string, ReadoutValues[string]> = { ...readouts };
    for (const [key, value] of Object.entries(checked.values)) {
      if (value === null) delete next[key];
      else next[key] = value;
    }
    emitReadouts(next);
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
    const promise = withCloseTimeout(() => target.close());
    closePromises.set(target, promise);
    return promise;
  }

  function closeLinkTargetOnce(target: OpenedLink | null): Promise<void> {
    if (!target) {
      return Promise.resolve();
    }
    const existing = linkClosePromises.get(target);
    if (existing) {
      return existing;
    }
    const promise = withCloseTimeout(() => target.close());
    linkClosePromises.set(target, promise);
    return promise;
  }

  async function closeTargetOnce(
    targetSession: DeviceSession | null,
    targetLink: OpenedLink | null,
  ): Promise<void> {
    await closeSessionTargetOnce(targetSession);
    await closeLinkTargetOnce(targetLink);
  }

  function checkValues(values: FormValues, signal: AbortSignal): SettingsErrors | Promise<SettingsErrors> {
    const result = session?.[checkWithSignal]
      ? session[checkWithSignal](values, signal)
      : session?.check?.(values) ?? null;
    return result === null || typeof result === 'string'
      ? checkErrors(result)
      : withCheckTimeout(Promise.resolve(result), signal);
  }

  function cancelCheck(): void {
    checkController?.abort();
    checkController = null;
    setPending(false);
  }

  // Keep synchronous devices synchronous and leave the last accepted snapshot available during async checks.
  function gateSettings(
    candidate: FormValues,
    onAccepted?: () => void,
  ): Promise<void> | void {
    if (!session || !controller || controller.signal.aborted) return;
    requestedSettings = candidate;
    cancelCheck();
    const check = new AbortController();
    checkController = check;
    const myEpoch = epoch;
    const isCurrent = () => myEpoch === epoch && !check.signal.aborted && checkController === check;
    const fail = (error: unknown) => {
      if (isCurrent()) return transitionToError(myEpoch, errorMessage(error), 'settings');
    };
    const finish = (errors: SettingsErrors, values?: FormValues) => {
      if (!isCurrent()) return;
      checkController = null;
      setPending(false);
      if (Object.keys(errors).length > 0) {
        options.onSettingsErrors?.(errors);
        if (onAccepted) emitStatus({ ...readyStatus(), error: firstFormError(errors) });
      } else if (values !== undefined) {
        currentSettings = values;
        options.onSettingsErrors?.({});
        onAccepted?.();
      }
    };

    try {
      const validation = validateFormValues(panel ?? {}, candidate);
      if (!validation.ok) {
        finish(validation.errors);
        return;
      }
      const errors = checkValues(validation.values, check.signal);
      if (errors instanceof Promise) {
        setPending(true);
        return errors.then((result) => finish(result, validation.values), fail);
      }
      finish(errors, validation.values);
    } catch (error) {
      return fail(error);
    }
  }

  async function transitionToError(myEpoch: number, message: string, errorKind: DeviceErrorKind): Promise<void> {
    if (myEpoch !== epoch || phase === 'error' || phase === 'idle') return;
    const failedSession = session;
    const failedLink = openedLink;
    runSeq += 1;
    clearIntervalWait();
    cancelCheck();
    controller?.abort();
    clearReadouts();
    emitStatus({
      phase: 'error',
      ...(identity !== undefined ? { identity } : {}),
      ...(panel !== undefined ? { panel } : {}),
      error: message,
      errorKind,
    });
    await closeTargetOnce(failedSession, failedLink);
  }

  async function executeRead(
    settingsSnapshot: FormValues,
    myEpoch: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!session || myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
      return false;
    }

    const timeoutMs = options.device.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    let onAbort: (() => void) | undefined;

    const startedAt = Date.now();
    try {
      const readPromise = session.read(settingsSnapshot);
      // Avoid unhandled rejection if the underlying read rejects after timeout wins the race.
      readPromise.catch(() => undefined);

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Device read timed out after ${timeoutMs} ms.`));
        }, timeoutMs);
      });

      const abortPromise = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new Error('Device read cancelled.'));
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const rawReading = await Promise.race([readPromise, timeoutPromise, abortPromise]);
      if (myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
        return false;
      }

      const checked = validateDeviceReading(rawReading);
      if (!checked.ok) {
        await transitionToError(myEpoch, checked.reason, 'read');
        return false;
      }
      options.onReadComplete?.(Date.now() - startedAt);

      await options.onReading(checked.reading);
      if (myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
        return false;
      }
      return true;
    } catch (error) {
      if (timedOut) {
        await transitionToError(myEpoch, errorMessage(error), 'read');
        return false;
      }
      if (myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
        return false;
      }
      await transitionToError(myEpoch, errorMessage(error), 'read');
      return false;
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      if (myEpoch === epoch) clearProgress();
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
        await transitionToError(myEpoch, errorMessage(error), 'read');
      }
    }
  }

  // Same deadline and cancellation rules as a read.
  async function executeAction(
    id: string,
    title: string,
    settingsSnapshot: FormValues,
    myEpoch: number,
    signal: AbortSignal,
  ): Promise<void> {
    const handler = session?.action;
    if (!session || !handler || myEpoch !== epoch || signal.aborted) return;
    const timeoutMs = options.device.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let onAbort: (() => void) | undefined;
    try {
      const running = Promise.resolve(handler.call(session, id, settingsSnapshot));
      running.catch(() => undefined);
      const timeout = new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error(`Device action "${title}" timed out after ${timeoutMs} ms.`)),
          timeoutMs,
        );
      });
      const cancelled = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new Error('Device action cancelled.'));
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      await Promise.race([running, timeout, cancelled]);
    } catch (error) {
      if (myEpoch === epoch && !signal.aborted && getPhase() !== 'error') {
        await transitionToError(myEpoch, errorMessage(error), 'action');
      }
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      if (myEpoch === epoch) clearProgress();
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  }

  return {
    async connect(): Promise<void> {
      if (phase === 'connecting' || phase === 'ready' || phase === 'reading' || phase === 'continuous'
        || phase === 'action') {
        return;
      }

      epoch += 1;
      runSeq += 1;
      const myEpoch = epoch;
      clearIntervalWait();
      cancelCheck();
      controller?.abort();

      const nextController = new AbortController();
      controller = nextController;
      const signal = nextController.signal;

      session = null;
      openedLink = null;
      identity = undefined;
      panel = undefined;
      currentSettings = {};
      requestedSettings = {};
      pauseRequested = false;
      readingInFlight = false;
      clearReadouts();

      emitStatus({ phase: 'connecting' });

      let localLink: OpenedLink | null = null;
      let localSession: DeviceSession | null = null;
      const onLost = (reason: string) => {
        if (myEpoch !== epoch || phase === 'error' || phase === 'idle') return;
        const msg = reason.trim() || 'Device connection was lost.';
        void transitionToError(myEpoch, msg, 'connection');
      };
      const onFailure = (reason: string) => {
        if (myEpoch !== epoch || phase === 'error' || phase === 'idle') return;
        const msg = (typeof reason === 'string' ? reason.trim() : '') || 'The device plugin failed.';
        void transitionToError(myEpoch, msg, 'plugin');
      };
      // Tracks which step a thrown error belongs to.
      let step: DeviceErrorKind = 'connection';

      try {
        const opened = await options.openLink(options.device.transport, onLost, signal);
        localLink = opened;
        if (myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
          await closeLinkTargetOnce(opened);
          return;
        }
        openedLink = opened;

        step = 'plugin';
        const connectedSession = await connectDeviceSession(options.device, opened.link, {
          signal,
          appVersion: APP_VERSION,
          has: hasPluginFeature,
          setSettings: () => options.onLog?.('setSettings is not available yet.'),
          setPanel: () => options.onLog?.('setPanel is not available yet.'),
          setProgress(fraction, text) {
            if (myEpoch !== epoch || signal.aborted || !readingInFlight) return;
            const value = validatePluginProgress(fraction, text);
            const time = performance.now();
            if (!value || time - lastProgress < PROGRESS_INTERVAL_MS) return;
            lastProgress = time;
            hasProgress = true;
            options.onProgress?.(value);
          },
          log: (message) => {
            if (myEpoch === epoch && !signal.aborted) {
              options.onLog?.(message);
            }
          },
          onFailure,
          setReadouts: (values) => applyReadouts(myEpoch, values),
        });

        if (myEpoch !== epoch) {
          await closeTargetOnce(connectedSession, opened);
          return;
        }
        if (signal.aborted || getPhase() === 'error') {
          session = connectedSession;
          await closeTargetOnce(connectedSession, opened);
          return;
        }

        localSession = connectedSession;
        session = connectedSession;

        step = 'identify';
        const nextIdentity = await localSession.identify();
        if (myEpoch !== epoch) {
          await closeTargetOnce(localSession, opened);
          return;
        }
        if (signal.aborted || getPhase() === 'error') {
          await closeTargetOnce(localSession, opened);
          return;
        }

        const checkedIdentity = validateDeviceIdentity(nextIdentity);
        if (!checkedIdentity) {
          throw new Error('Device identity needs a model of 1 to 120 characters; firmware and serial number are optional text up to 120.');
        }
        step = 'plugin';
        identity = checkedIdentity;
        const declaredPanel = localSession.panel ?? options.device.panel;
        if (declaredPanel !== undefined) {
          // Built-in panels get the same checks as external ones.
          const checkedPanel = validateFormSchema(declaredPanel);
          if (!checkedPanel.ok) throw new Error(checkedPanel.reason);
          panel = checkedPanel.schema;
        }
        currentSettings = defaultFormValues(panel ?? {});
        requestedSettings = currentSettings;
        const actionFields = Object.entries(panel ?? {}).filter(([, field]) => field.kind === 'action');
        if (actionFields.length > 0 && typeof localSession.action !== 'function') {
          options.onLog?.('This device has action buttons but no action handler; they stay disabled.');
        }
        const readoutIds = new Set(readoutFieldIds(panel ?? {}));
        emitReadouts(Object.fromEntries(Object.entries(readouts).filter(([key]) => readoutIds.has(key))));
        emitStatus(readyStatus());
      } catch (error) {
        if (myEpoch !== epoch) {
          await closeTargetOnce(localSession, localLink);
          return;
        }
        if (signal.aborted || getPhase() === 'error') {
          await closeTargetOnce(localSession ?? session, localLink ?? openedLink);
          return;
        }
        await transitionToError(myEpoch, errorMessage(error), step);
      }
    },

    async readOnce(settings?: FormValues): Promise<void> {
      if (phase !== 'ready' || readingInFlight || !session || !controller) return;
      const myEpoch = epoch;
      const signal = controller.signal;
      let reading: Promise<boolean> | undefined;
      await gateSettings(settings ?? currentSettings, () => {
        if (readingInFlight || getPhase() !== 'ready') return;
        readingInFlight = true;
        emitStatus(connectedStatus('reading'));
        reading = executeRead(currentSettings, myEpoch, signal);
      });
      if (!reading) return;
      try {
        await reading;
      } finally {
        if (myEpoch === epoch) readingInFlight = false;
      }
      if (myEpoch === epoch && !signal.aborted && getPhase() === 'reading') emitStatus(readyStatus());
    },

    start(settings?: FormValues): void {
      if (phase !== 'ready' || readingInFlight || !session || !controller) return;
      const myEpoch = epoch;
      const signal = controller.signal;
      void gateSettings(settings ?? currentSettings, () => {
        if (readingInFlight || getPhase() !== 'ready') return;
        pauseRequested = false;
        const myRunSeq = ++runSeq;
        emitStatus(connectedStatus('continuous'));
        void runContinuous(myEpoch, myRunSeq, signal);
      });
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
      if (phase === 'ready' || phase === 'reading' || phase === 'continuous' || phase === 'action') {
        void gateSettings(settings);
      }
    },

    validateSettings(settings: FormValues): SettingsErrors | Promise<SettingsErrors> {
      if (!session || !controller) return {};
      const validation = validateFormValues(panel ?? {}, settings);
      if (!validation.ok) return validation.errors;
      const toError = (error: unknown) => ({ _form: errorMessage(error) });
      try {
        const errors = checkValues(validation.values, controller.signal);
        return errors instanceof Promise ? errors.catch(toError) : errors;
      } catch (error) {
        return toError(error);
      }
    },

    async action(id: string, settings?: FormValues): Promise<void> {
      if (phase !== 'ready' || readingInFlight || !session?.action || !controller) {
        return;
      }
      const field = panel !== undefined && Object.hasOwn(panel, id) ? panel[id] : undefined;
      if (field?.kind !== 'action') {
        options.onLog?.(`Ignored unknown action "${id.slice(0, 64)}".`);
        return;
      }
      const myEpoch = epoch;
      const signal = controller.signal;
      let running: Promise<void> | undefined;
      // The candidate settings are validated exactly like a read's; a refused or overtaken
      // check never runs the action, and a pending one delays it.
      await gateSettings(settings ?? requestedSettings, () => {
        if (readingInFlight || getPhase() !== 'ready') return;
        readingInFlight = true;
        emitStatus({ ...connectedStatus('action'), action: id });
        running = executeAction(id, field.title, currentSettings, myEpoch, signal);
      });
      if (!running) return;
      try {
        await running;
      } finally {
        if (myEpoch === epoch) readingInFlight = false;
      }
      if (myEpoch === epoch && !signal.aborted && getPhase() === 'action') emitStatus(readyStatus());
    },

    async disconnect(): Promise<void> {
      clearProgress();
      epoch += 1;
      const disconnectEpoch = epoch;
      runSeq += 1;
      clearIntervalWait();
      cancelCheck();
      controller?.abort();
      controller = null;
      readingInFlight = false;
      pauseRequested = false;
      identity = undefined;
      panel = undefined;
      currentSettings = {};
      requestedSettings = {};
      clearReadouts();
      const closingSession = session;
      const closingLink = openedLink;
      if (phase !== 'idle') {
        emitStatus({ phase: 'idle' });
      }
      await closeTargetOnce(closingSession, closingLink);
      if (disconnectEpoch === epoch) {
        session = null;
        openedLink = null;
      }
    },
  };
}
