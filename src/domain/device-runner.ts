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
  FormValue,
  FormValues,
  MessageLink,
  OpenedLink,
  PluginContext,
  SerialLink,
} from '../types/plugin';
import { defaultFormValues, makeDeviceSettingsCopy, readoutFieldIds, validateFormValues, validateReadoutValues } from './plugin-form';
import type { ReadoutValues } from './plugin-form';
import { carryReplacedPanelValues, pickRememberedValues, resolveSerialBaudRate, restoreFormValues, startingFormValues } from './plugin-settings';
import { validateFormSchema } from './plugin-manifest';
import { skippedReading, validateDeviceIdentity, validateDeviceReading } from './plugin-reading';
import type { NormalizedPluginData } from './plugin-reading';
import {
  APP_VERSION, DEVICE_SETTINGS_WIRE_BYTES, DEVICE_UPDATE_INTERVAL_MS, PROGRESS_INTERVAL_MS,
  hasPluginFeature, makeDeviceUpdateLimit,
} from './plugin-api';
import { pluginValidationError } from './plugin-data-fields';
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
  /** The user stopped the running read, and the device has not finished it yet. */
  readonly stopping?: boolean;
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
  /** The points of the running read so far. onReading follows with the finished reading, or the read fails. */
  readonly onPartialReading?: (reading: NormalizedPluginData, endX: number | undefined) => void;
  /** A read ended without data: the reason the device gave, or null after pause(). */
  readonly onNoReading?: (reason: string | null) => void;
  readonly onStatus: (status: DeviceStatus) => void;
  readonly onSettingsErrors?: (errors: Readonly<Record<string, string>>) => void;
  /** True while an asynchronous session.check() for the latest settings is running. */
  readonly onSettingsPending?: (pending: boolean) => void;
  /** Visible settings initialized or changed by the device. */
  readonly onSettings?: (values: FormValues) => void;
  /** Settings of an earlier connection to this device. Those that still fit the form replace its defaults. */
  readonly earlierSettings?: FormValues;
  /** Serial baud rate picked by the user in the device box. Overrides `device.transport.baudRate` when valid. */
  readonly baudRate?: number;
  /** Top-level `settings` schema of the owning plugin (used for declarative linking and `ctx.settings`). */
  readonly pluginSettingsSchema?: FormSchema;
  /** Current plugin settings passed as read-only `ctx.settings` and used for linked panel fields. */
  readonly pluginSettings?: FormValues;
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
  /** Stop a single or continuous reading. The status is `stopping` until the device lets go of a running read. */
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
const CONTINUOUS_PROGRESS_DELAY_MS = 300;
const MAX_PENDING_UPDATES = 8;
const PARTIAL_INTERVAL_MS = 100;
const copyDeviceSettings = makeDeviceSettingsCopy(DEVICE_SETTINGS_WIRE_BYTES);

type SettingsErrors = Readonly<Record<string, string>>;
type DeviceUpdate = { readonly type: 'settings'; readonly values: FormValues; readonly userRevision: number }
  | { readonly type: 'panel'; readonly schema: FormSchema };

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
  return link !== null && 'readUntil' in link;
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

type HostContextParts = PluginContext & Pick<DeviceContext, 'onFailure' | 'setReadouts' | 'setSettings' | 'setPanel' | 'setPartialReading'>;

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
  let rememberedSettings: FormValues = options.earlierSettings ?? {};
  let resolvedPluginSettings: FormValues = Object.freeze(
    restoreFormValues(options.pluginSettingsSchema ?? {}, options.pluginSettings),
  );
  let readouts: ReadoutValues = {};
  let checkController: AbortController | null = null;
  // Only the call into session.check(): other work of the device may overlap an asynchronous check.
  let callingCheck = false;
  let checkPending = false;
  let pauseRequested = false;
  let readingInFlight = false;
  // Only session.read(): readingInFlight also covers actions.
  let measuring = false;
  let readStop: AbortController | null = null;
  let nextPartialAt = -Infinity;
  let warnedPartial = false;
  /** How long the last complete reading kept the app busy. */
  let drawMs = 0;
  let hasProgress = false;
  let lastProgress = -Infinity;
  let progressTimer: ReturnType<typeof setTimeout> | undefined;
  let latestProgress: PluginProgress | undefined;
  let readStartedAt = 0;
  let updates: DeviceUpdate[] = [];
  let applyingUpdates: Promise<void> | undefined;
  let userRevision = 0;
  const fieldRevisions = new Map<string, number>();
  let warnedUpdateRate = false;
  let warnedCheckUpdate = false;
  let withinUpdateLimit = makeDeviceUpdateLimit(DEVICE_UPDATE_INTERVAL_MS, MAX_PENDING_UPDATES);
  let panelKnown = false;
  let panelNeedsCheck = false;

  function clearProgress(): void {
    clearTimeout(progressTimer);
    progressTimer = undefined;
    latestProgress = undefined;
    if (hasProgress) options.onProgress?.(undefined);
    hasProgress = false;
    lastProgress = -Infinity;
  }

  /** Between continuous readings the bar stays, so it does not blink. A reading without progress removes it. */
  function endReadProgress(): void {
    if (phase !== 'continuous' || !hasProgress || !latestProgress) {
      clearProgress();
      return;
    }
    latestProgress = undefined;
    lastProgress = -Infinity;
  }
  let intervalTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalResolve: (() => void) | null = null;

  function getPhase(): DeviceRunnerPhase {
    return phase;
  }

  function emitStatus(next: DeviceStatus): void {
    if (phase === 'continuous' && next.phase !== 'continuous') clearProgress();
    phase = next.phase;
    options.onStatus(next);
  }

  function connectedStatus<P extends DeviceRunnerPhase>(nextPhase: P): DeviceStatus & { readonly phase: P } {
    return {
      phase: nextPhase,
      ...(identity !== undefined ? { identity } : {}),
      ...(panel !== undefined ? { panel } : {}),
      ...(pauseRequested && (nextPhase === 'continuous' || nextPhase === 'reading') ? { stopping: true } : {}),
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
    const checked = validateReadoutValues(raw, phase === 'connecting' ? undefined : panel ?? {});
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
    let result: string | null | Promise<string | null>;
    callingCheck = true;
    try {
      result = session?.[checkWithSignal]
        ? session[checkWithSignal](values, signal)
        : session?.check?.(values) ?? null;
    } finally {
      callingCheck = false;
    }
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
    deviceCheck?: (errors: SettingsErrors, values?: FormValues) => void,
  ): Promise<void> | void {
    if (!session || !controller || controller.signal.aborted) return;
    if (!deviceCheck) requestedSettings = candidate;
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
      if (updates.length > 0) queueMicrotask(() => { void flushUpdates(); });
      if (deviceCheck) {
        deviceCheck(errors, values);
        return;
      }
      if (Object.keys(errors).length > 0) {
        options.onSettingsErrors?.(errors);
        if (onAccepted) emitStatus({ ...readyStatus(), error: firstFormError(errors) });
      } else if (values !== undefined) {
        currentSettings = values;
        panelNeedsCheck = false;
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

  function recordUserEdit(settings: FormValues): void {
    userRevision += 1;
    for (const id of Object.keys(panel ?? {})) {
      if (requestedSettings[id] !== settings[id]) fieldRevisions.set(id, userRevision);
    }
    if (panel) {
      const picked = pickRememberedValues(panel, options.pluginSettingsSchema, settings);
      if (Object.keys(picked).length > 0) {
        rememberedSettings = { ...rememberedSettings, ...picked };
      }
    }
  }

  function enqueueUpdate(myEpoch: number, type: DeviceUpdate['type'], raw: unknown): void {
    if (myEpoch !== epoch || controller?.signal.aborted || phase === 'error' || phase === 'idle') return;
    if (callingCheck) {
      if (!warnedCheckUpdate) options.onLog?.('Ignored device settings or panel updates during check.');
      warnedCheckUpdate = true;
      return;
    }
    if (updates.length >= MAX_PENDING_UPDATES || !withinUpdateLimit()) {
      if (!warnedUpdateRate) options.onLog?.('Ignored device updates sent too often.');
      warnedUpdateRate = true;
      return;
    }
    if (type === 'panel') {
      const checked = validateFormSchema(raw);
      if (!checked.ok) {
        options.onLog?.(`Ignored device panel update: ${checked.reason}`);
        return;
      }
      updates.push({ type, schema: checked.schema });
    } else {
      try {
        let rejected = '';
        const values = copyDeviceSettings(raw, (id) => { rejected += ` "${id}"`; });
        if (rejected) options.onLog?.(`Ignored invalid device settings:${rejected}.`);
        if (Object.keys(values).length === 0) return;
        updates.push({ type, values, userRevision });
      } catch (error) {
        options.onLog?.(`Ignored device settings update: ${pluginValidationError(error, 'Invalid settings.')}`);
        return;
      }
    }
    if (phase !== 'connecting') queueMicrotask(() => { void flushUpdates(); });
  }

  async function applyDeviceSettings(update: Extract<DeviceUpdate, { type: 'settings' }>, myEpoch: number): Promise<void> {
    const edits: Record<string, FormValue> = {};
    for (const [id, value] of Object.entries(update.values)) {
      if ((fieldRevisions.get(id) ?? 0) > update.userRevision) continue;
      const field = panel && Object.hasOwn(panel, id) ? panel[id] : undefined;
      if (!field || field.kind === 'readout' || field.kind === 'action' || field.kind === 'section') {
        options.onLog?.(`Ignored unknown device setting "${id}".`);
        continue;
      }
      const checked = validateFormValues({ [id]: field }, { [id]: value });
      if (!checked.ok) {
        options.onLog?.(`Ignored device setting "${id}": ${firstFormError(checked.errors)}`);
        continue;
      }
      if (currentSettings[id] !== value || requestedSettings[id] !== value) edits[id] = value;
    }
    const ids = Object.keys(edits);
    if (ids.length === 0) return;

    function check(values: FormValues): Promise<{ errors: SettingsErrors; values?: FormValues } | undefined> {
      let result: { errors: SettingsErrors; values?: FormValues } | undefined;
      return Promise.resolve(gateSettings(values, undefined, (errors, normalized) => {
        result = { errors, values: normalized };
      })).then(() => result);
    }

    const startRevision = userRevision;
    const base = panelNeedsCheck ? requestedSettings : currentSettings;
    let accepted = { ...base, ...edits };
    const batch = await check(accepted);
    if (myEpoch !== epoch || controller?.signal.aborted) return;
    if (startRevision !== userRevision) {
      // Retry against the newest snapshot. Per-field revisions drop edits the user overtook.
      updates.unshift(update);
      return;
    }
    if (!batch) {
      if (checkController || readingInFlight) updates.unshift(update);
      return;
    }
    const applied: Record<string, FormValue> = {};
    if (batch.values && Object.keys(batch.errors).length === 0) {
      accepted = { ...batch.values };
      Object.assign(applied, edits);
    } else {
      // The full patch may be atomic. If refused, try its independently valid fields.
      accepted = { ...base };
      for (const [id, value] of Object.entries(edits)) {
        const candidate = { ...accepted, [id]: value };
        const result = ids.length === 1 ? batch : await check(candidate);
        if (myEpoch !== epoch || controller?.signal.aborted) return;
        if (startRevision !== userRevision) {
          updates.unshift(update);
          return;
        }
        if (!result) return;
        if (!result.values || Object.keys(result.errors).length > 0) {
          options.onLog?.(`Ignored device setting "${id}": ${firstFormError(result.errors).slice(0, 300)}`);
        } else {
          accepted = { ...result.values };
          applied[id] = value;
        }
      }
    }
    if (Object.keys(applied).length === 0) return;
    const otherSettingsDiffer = Object.keys(accepted).some((id) => !Object.hasOwn(applied, id)
      && requestedSettings[id] !== accepted[id]);
    currentSettings = accepted;
    panelNeedsCheck = false;
    requestedSettings = { ...requestedSettings, ...applied };
    options.onSettings?.(requestedSettings);
    if (otherSettingsDiffer) await gateSettings(requestedSettings);
    else options.onSettingsErrors?.({});
  }

  function replacePanel(next: FormSchema): Promise<void> | void {
    const values = carryReplacedPanelValues(panel, next, requestedSettings, {
      settingsSchema: options.pluginSettingsSchema,
      settings: resolvedPluginSettings,
      remembered: rememberedSettings,
    });
    panel = next;
    panelNeedsCheck = true;
    requestedSettings = values;
    if (phase !== 'connecting') pruneReadouts();
    options.onSettings?.(values);
    if (phase === 'ready' || phase === 'continuous') emitStatus(connectedStatus(phase));
    return gateSettings(values);
  }

  function pruneReadouts(): void {
    const readoutIds = new Set(readoutFieldIds(panel ?? {}));
    emitReadouts(Object.fromEntries(Object.entries(readouts).filter(([id]) => readoutIds.has(id))));
  }

  function flushUpdates(): Promise<void> | undefined {
    const canApply = (next: DeviceUpdate | undefined) => next?.type === 'panel' ? !readingInFlight : Boolean(next && !checkController);
    if (applyingUpdates || !canApply(updates[0]) || !panelKnown
      || phase === 'error' || phase === 'idle' || controller?.signal.aborted) return applyingUpdates;
    const myEpoch = epoch;
    applyingUpdates = Promise.resolve().then(async () => {
      while (myEpoch === epoch && !controller?.signal.aborted) {
        const next = updates[0];
        if (!next || !canApply(next)) break;
        updates.shift();
        if (next.type === 'panel') await replacePanel(next.schema);
        else await applyDeviceSettings(next, myEpoch);
      }
    }).finally(() => {
      if (myEpoch === epoch) {
        applyingUpdates = undefined;
        if (updates.length > 0) queueMicrotask(() => { void flushUpdates(); });
      }
    });
    return applyingUpdates;
  }

  async function transitionToError(myEpoch: number, message: string, errorKind: DeviceErrorKind): Promise<void> {
    if (myEpoch !== epoch || phase === 'error' || phase === 'idle') return;
    const failedSession = session;
    const failedLink = openedLink;
    runSeq += 1;
    clearIntervalWait();
    cancelCheck();
    controller?.abort();
    updates = [];
    clearProgress();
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
    const stop = new AbortController();
    readStop = stop;
    const endWithoutReading = (reason: string | null): true => {
      drawMs = 0;
      options.onNoReading?.(stop.signal.aborted ? null : reason);
      return true;
    };

    const startedAt = Date.now();
    readStartedAt = performance.now();
    try {
      measuring = true;
      const readPromise = session.read(settingsSnapshot, { signal: stop.signal });
      // Avoid unhandled rejection if the underlying read rejects after timeout wins the race.
      readPromise.catch(() => undefined);

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Device read timed out after ${timeoutMs} ms.`));
        }, timeoutMs);
      });

      const abortPromise = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          reject(new Error('Device read cancelled.'));
          stop.abort();
        };
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const rawReading = await Promise.race([readPromise, timeoutPromise, abortPromise]);
      if (myEpoch === epoch) measuring = false;
      if (myEpoch !== epoch || signal.aborted || getPhase() === 'error') {
        return false;
      }

      const skipped = skippedReading(rawReading);
      if (skipped) return endWithoutReading(skipped.reason ?? 'No new data');
      const checked = validateDeviceReading(rawReading);
      if (!checked.ok) {
        if (stop.signal.aborted) return endWithoutReading(null);
        await transitionToError(myEpoch, checked.reason, 'read');
        return false;
      }
      options.onReadComplete?.(Date.now() - startedAt);

      const shownAt = performance.now();
      const shown = options.onReading(checked.reading);
      drawMs = performance.now() - shownAt;
      await shown;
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
      if (stop.signal.aborted) return endWithoutReading(null);
      await transitionToError(myEpoch, errorMessage(error), 'read');
      return false;
    } finally {
      if (readStop === stop) readStop = null;
      if (onAbort) signal.removeEventListener('abort', onAbort);
      if (myEpoch === epoch) {
        measuring = false;
        endReadProgress();
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    }
  }

  async function runContinuous(myEpoch: number, myRunSeq: number, signal: AbortSignal): Promise<void> {
    try {
      while (myEpoch === epoch && myRunSeq === runSeq && !signal.aborted && phase === 'continuous') {
        if (panelNeedsCheck) {
          const pendingUpdates = flushUpdates();
          if (pendingUpdates) await pendingUpdates;
          if (myEpoch !== epoch || myRunSeq !== runSeq || signal.aborted || phase !== 'continuous') return;
          // A previous panel's accepted snapshot cannot be sent to the replacement panel.
          if (panelNeedsCheck) {
            emitStatus(readyStatus());
            return;
          }
        }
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
        const pendingUpdates = flushUpdates();
        if (pendingUpdates) await pendingUpdates;
        if (myEpoch !== epoch || myRunSeq !== runSeq || signal.aborted || phase !== 'continuous') return;
        if (pauseRequested) {
          emitStatus(readyStatus());
          return;
        }

        const pause = (ms: number) => new Promise<void>((resolve) => {
          intervalResolve = resolve;
          intervalTimer = setTimeout(() => {
            intervalTimer = null;
            intervalResolve = null;
            resolve();
          }, ms);
        });
        // Many or long traces take time to draw: leave at least as much for everything else, such as the Pause button.
        const delay = Math.max(0, minIntervalMs - (Date.now() - startedAt), drawMs);
        const dueAt = performance.now() + delay;
        await pause(delay);
        // The app may only draw once this loop waits, which then shows as a late timer.
        const late = performance.now() - dueAt;
        if (late > 50 && myEpoch === epoch && myRunSeq === runSeq && !signal.aborted && phase === 'continuous' && !pauseRequested) await pause(late);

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
      rememberedSettings = options.earlierSettings ?? {};
      resolvedPluginSettings = Object.freeze(
        restoreFormValues(options.pluginSettingsSchema ?? {}, options.pluginSettings),
      );
      panelKnown = false;
      panelNeedsCheck = false;
      updates = [];
      applyingUpdates = undefined;
      fieldRevisions.clear();
      userRevision = 0;
      warnedCheckUpdate = false;
      warnedUpdateRate = false;
      withinUpdateLimit = makeDeviceUpdateLimit(DEVICE_UPDATE_INTERVAL_MS, MAX_PENDING_UPDATES);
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
        const declared = options.device.transport;
        const transport = declared.kind === 'serial'
          ? { ...declared, baudRate: resolveSerialBaudRate(declared.baudRate, options.baudRate) }
          : declared;
        const opened = await options.openLink(transport, onLost, signal);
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
          settings: resolvedPluginSettings,
          setSettings: (values) => enqueueUpdate(myEpoch, 'settings', values),
          setPanel: (schema) => enqueueUpdate(myEpoch, 'panel', schema),
          setProgress(fraction, text) {
            if (myEpoch !== epoch || signal.aborted || !readingInFlight || callingCheck) return;
            const value = validatePluginProgress(fraction, text);
            const time = performance.now();
            if (!value || time - lastProgress < PROGRESS_INTERVAL_MS) return;
            lastProgress = time;
            latestProgress = value;
            if (phase === 'continuous' && !hasProgress) {
              progressTimer ??= setTimeout(() => {
                progressTimer = undefined;
                if (myEpoch !== epoch || signal.aborted || !readingInFlight || !latestProgress) return;
                hasProgress = true;
                options.onProgress?.(latestProgress);
              }, Math.max(0, CONTINUOUS_PROGRESS_DELAY_MS - (time - readStartedAt)));
              return;
            }
            hasProgress = true;
            options.onProgress?.(value);
          },
          setPartialReading(reading, endX) {
            if (myEpoch !== epoch || signal.aborted || !measuring || callingCheck || !options.onPartialReading) return;
            const shownAt = performance.now();
            if (shownAt < nextPartialAt) return;
            const checked = validateDeviceReading(reading);
            if (!checked.ok) {
              if (!warnedPartial) options.onLog?.(`Ignored partial reading: ${checked.reason}`);
              warnedPartial = true;
              return;
            }
            nextPartialAt = Infinity;
            // A long capture takes time to draw: leave at least as much for everything else.
            setTimeout(() => {
              const now = performance.now();
              nextPartialAt = shownAt + Math.max(PARTIAL_INTERVAL_MS, 2 * (now - shownAt));
            }, 0);
            options.onPartialReading(checked.reading, typeof endX === 'number' && Number.isFinite(endX) ? endX : undefined);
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
        requestedSettings = startingFormValues(panel ?? {}, {
          settingsSchema: options.pluginSettingsSchema,
          settings: resolvedPluginSettings,
          remembered: rememberedSettings,
        });
        options.onSettings?.(requestedSettings);
        panelKnown = true;
        const pendingUpdates = flushUpdates();
        if (pendingUpdates) await pendingUpdates;
        if (myEpoch !== epoch || signal.aborted || getPhase() === 'error') return;
        const actionFields = Object.entries(panel ?? {}).filter(([, field]) => field.kind === 'action');
        if (actionFields.length > 0 && typeof localSession.action !== 'function') {
          options.onLog?.('This device has action buttons but no action handler; they stay disabled.');
        }
        pruneReadouts();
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
      if (settings) recordUserEdit(settings);
      await gateSettings(settings ?? currentSettings, () => {
        if (readingInFlight || getPhase() !== 'ready') return;
        readingInFlight = true;
        pauseRequested = false;
        emitStatus(connectedStatus('reading'));
        reading = executeRead(currentSettings, myEpoch, signal);
      });
      if (!reading) return;
      try {
        await reading;
      } finally {
        if (myEpoch === epoch) readingInFlight = false;
      }
      if (myEpoch === epoch && !signal.aborted && getPhase() === 'reading') {
        const pendingUpdates = flushUpdates();
        if (pendingUpdates) await pendingUpdates;
        if (myEpoch === epoch && !signal.aborted && getPhase() === 'reading') emitStatus(readyStatus());
      }
    },

    start(settings?: FormValues): void {
      if (phase !== 'ready' || readingInFlight || !session || !controller) return;
      const myEpoch = epoch;
      const signal = controller.signal;
      if (settings) recordUserEdit(settings);
      void gateSettings(settings ?? currentSettings, () => {
        if (readingInFlight || getPhase() !== 'ready') return;
        pauseRequested = false;
        const myRunSeq = ++runSeq;
        emitStatus(connectedStatus('continuous'));
        void runContinuous(myEpoch, myRunSeq, signal);
      });
    },

    pause(): void {
      if ((phase !== 'continuous' && phase !== 'reading') || pauseRequested) {
        return;
      }
      pauseRequested = true;
      if (!readingInFlight && intervalTimer !== null) {
        runSeq += 1;
        clearIntervalWait();
        emitStatus(readyStatus());
      } else if (measuring) {
        emitStatus(connectedStatus(phase));
        readStop?.abort();
      }
    },

    updateSettings(settings: FormValues): void {
      if (phase === 'ready' || phase === 'reading' || phase === 'continuous' || phase === 'action') {
        recordUserEdit(settings);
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
      if (settings) recordUserEdit(settings);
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
      if (myEpoch === epoch && !signal.aborted && getPhase() === 'action') {
        const pendingUpdates = flushUpdates();
        if (pendingUpdates) await pendingUpdates;
        if (myEpoch === epoch && !signal.aborted && getPhase() === 'action') emitStatus(readyStatus());
      }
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
      panelKnown = false;
      updates = [];
      applyingUpdates = undefined;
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
