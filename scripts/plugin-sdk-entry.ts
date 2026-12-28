import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import {
  APP_VERSION,
  MAX_PARSER_HEAD_BYTES,
  MAX_PARSER_INPUT_BYTES,
  PLUGIN_CONTRIBUTION_LIMITS,
  PLUGIN_FEATURES,
  PROGRESS_INTERVAL_MS,
  hasPluginFeature,
  makePluginVersionChecks,
} from '../src/domain/plugin-api';
import { createDeviceRunner } from '../src/domain/device-runner';
import type { DeviceStatus } from '../src/domain/device-runner';
import { inspectPluginTypedArray, pluginValidationError } from '../src/domain/plugin-data-fields';
import { cleanPluginExportFileName } from '../src/domain/plugin-export';
import { validateFormValues } from '../src/domain/plugin-form';
import type { ReadoutValues } from '../src/domain/plugin-form';
import { validatePluginManifest } from '../src/domain/plugin-manifest';
import { startingFormValues } from '../src/domain/plugin-settings';
import { validatePluginData } from '../src/domain/plugin-reading';
import { makeSerialLink } from '../src/domain/plugin-serial';
import type { NormalizedPluginData } from '../src/domain/plugin-reading';
import {
  validateAnalysisResult,
  validateDetectResult,
  validateExportResult,
  validatePluginProgress,
} from '../src/domain/plugin-results';
import type { NormalizedAnalysisResult, PluginProgress } from '../src/domain/plugin-results';
import { MAX_QUEUED_BYTES, utf8ByteLength } from '../src/plugins/links/websocket-link';
import { MAX_INSTALLED_SOURCE_BYTES, pluginSourceError } from '../src/plugins/plugin-source';
import {
  MAX_ERROR_LENGTH,
  MAX_LINK_TIMEOUT_MS,
  MAX_LOG_LENGTH,
  MAX_MESSAGE_BYTES,
  PLUGIN_CALL_TIMEOUTS,
  STARTUP_TIMEOUT_MS,
  makeWireCopy,
} from '../src/plugins/sandbox/protocol';
import type {
  AnalysisInput,
  DeviceContext,
  DeviceDefinition,
  DeviceIdentity,
  DeviceSession,
  ExportInput,
  ExportResult,
  FormSchema,
  FormValues,
  MessageLink,
  PluginContext,
  PluginManifest,
  PluginManifestDevice,
  PluginNetwork,
  PluginTraceInput,
  ReadOptions,
  SerialLink,
  SkippedReading,
} from '../src/types/plugin';

const MAX_WAITING_MESSAGES = 100;
const DEVICE_SETUP_TIMEOUT_MS = 30_000;
const RECEIVE_TIMEOUT_MS = 30_000;
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const TEXT_ENCODER = new TextEncoder();

interface VmRealm {
  readonly context: vm.Context;
  readonly objectProto: object;
  readonly uint8Array: typeof Uint8Array;
  readonly float32Array: typeof Float32Array;
  readonly float64Array: typeof Float64Array;
  readonly arrayBuffer: typeof ArrayBuffer;
  readonly isView: (value: unknown) => value is ArrayBufferView;
}

interface CallableContribution {
  readonly target: object;
  readonly run: (...args: unknown[]) => unknown;
  readonly detect?: (...args: unknown[]) => unknown;
}

interface EvaluatedPlugin {
  readonly manifest: PluginManifest;
  readonly realm: VmRealm;
  readonly functions: Readonly<Record<string, Readonly<Record<string, CallableContribution>>>>;
}

export interface LoadPluginOptions {
  readonly appVersion?: string;
  readonly maxBytes?: number;
}

export interface ContextOverrides {
  readonly appVersion?: string;
  readonly features?: readonly string[];
  readonly maxBytes?: number;
  /** Values for the plugin's top-level `settings` schema, passed as read-only `ctx.settings`. */
  readonly settings?: FormValues;
}

export interface FakeLinkStep {
  readonly expect?: unknown | ((message: unknown) => boolean | void);
  readonly reply?: unknown | ((message: unknown) => unknown);
  readonly replies?: readonly unknown[];
  readonly push?: unknown;
  readonly delayMs?: number;
  readonly disconnect?: string | true;
}

export interface FakeLinkOptions {
  readonly connectDelayMs?: number;
  readonly failConnect?: string;
  readonly onSend?: (message: unknown) => unknown | Promise<unknown>;
}

export interface FakeLink {
  readonly sent: unknown[];
  readonly closed: boolean;
  push(message: unknown): void;
  lose(reason?: string): void;
  assertDone(): void;
  /** @internal */
  _attach(binary: boolean, onLost: (reason: string) => void, signal: AbortSignal): Promise<{ link: MessageLink; close(): Promise<void> }>;
}

export interface FakeSerial {
  /** Text and bytes the plugin wrote. */
  readonly written: readonly string[];
  readonly closed: boolean;
  /** Send something the plugin did not ask for. */
  push(data: string | Uint8Array): void;
  /** Pull the cable. */
  lose(reason?: string): void;
  /** @internal */
  _attach(onLost: (reason: string) => void): { link: SerialLink; close(): Promise<void> };
}

export interface DeviceCheckResult {
  readonly ok: boolean;
  readonly errors: Readonly<Record<string, string>>;
  readonly reason: string | null;
}

export interface DeviceHarness {
  readonly manifest: PluginManifest;
  readonly device: PluginManifestDevice;
  readonly identity: DeviceIdentity;
  readonly panel: FormSchema | undefined;
  readonly settings: FormValues;
  readonly readouts: ReadoutValues;
  readonly panels: readonly (FormSchema | undefined)[];
  readonly settingsHistory: readonly FormValues[];
  readonly readoutHistory: readonly ReadoutValues[];
  readonly progress: readonly (PluginProgress | undefined)[];
  readonly logs: readonly string[];
  readonly readings: readonly NormalizedPluginData[];
  /** What the chart showed while a read was still running. */
  readonly partialReadings: readonly { readonly reading: NormalizedPluginData; readonly endX?: number }[];
  readonly status: DeviceStatus;
  readonly statuses: readonly DeviceStatus[];
  check(settings?: FormValues): Promise<DeviceCheckResult>;
  /** Resolves to `{ kind: 'skipped', reason }` when the plugin has no new data, and without a reason after `stop()`. */
  read(settings?: FormValues): Promise<NormalizedPluginData | SkippedReading>;
  /** Stop the running read, as the Stop button does. */
  stop(): void;
  action(id: string, settings?: FormValues): Promise<void>;
  updateSettings(settings: FormValues): void;
  close(): Promise<void>;
}

export interface ConnectDeviceOptions extends ContextOverrides {
  readonly deviceId?: string;
  readonly link?: FakeLink;
  readonly serial?: FakeSerial;
}

export interface ParserRunOptions extends ContextOverrides {
  readonly parserId?: string;
  readonly skipDetect?: boolean;
  readonly signal?: AbortSignal;
}

export interface ParserRunResult {
  readonly detected: boolean;
  readonly data?: NormalizedPluginData;
  readonly logs: readonly string[];
  readonly progress: readonly (PluginProgress | undefined)[];
}

export interface AnalysisRunOptions extends ContextOverrides {
  readonly analysisId?: string;
  readonly signal?: AbortSignal;
}

export interface AnalysisRunResult {
  readonly result: NormalizedAnalysisResult;
  readonly logs: readonly string[];
  readonly progress: readonly (PluginProgress | undefined)[];
}

export interface ExporterRunOptions extends ContextOverrides {
  readonly exporterId?: string;
  readonly signal?: AbortSignal;
}

export interface ExporterRunResult {
  readonly result: ExportResult;
  readonly fileName: string;
  readonly logs: readonly string[];
  readonly progress: readonly (PluginProgress | undefined)[];
}

function readSourceFile(file: string | URL): { source: string; fileName: string } {
  const bytes = readFileSync(file);
  const source = TEXT_DECODER.decode(bytes);
  const fileName = file instanceof URL ? file.pathname : String(file);
  return { source, fileName };
}

function createVmRealm(register: (value: unknown) => void): VmRealm {
  const sandbox: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    AbortController,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    URL,
    URLSearchParams,
    performance,
    structuredClone,
  };
  const context = vm.createContext(sandbox);
  Object.defineProperty(context, 'definePlugin', { value: register, configurable: false, writable: false });
  const captured = vm.runInContext(
    '({ objectProto: Object.prototype, uint8Array: Uint8Array, float32Array: Float32Array, float64Array: Float64Array, arrayBuffer: ArrayBuffer, isView: ArrayBuffer.isView })',
    context,
  ) as Omit<VmRealm, 'context'>;
  // Encoded text must be a Uint8Array of the plugin's own realm, as it is in the app.
  vm.runInContext(`{
    const HostTextEncoder = TextEncoder;
    globalThis.TextEncoder = class TextEncoder extends HostTextEncoder {
      encode(text) { return new Uint8Array(super.encode(text)); }
    };
  }`, context);
  return { context, ...captured };
}

function isVmPlainObject(value: unknown, realm: VmRealm): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === realm.objectProto || proto === Object.prototype || proto === null;
}

function readOwnField(target: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, 'value')) throw new Error('Plugin data cannot contain accessors.');
  return descriptor.value as unknown;
}

/** Copy values across the VM boundary into host-realm objects and typed arrays. */
function fromVm(value: unknown, realm: VmRealm, depth = 0): unknown {
  if (depth > 40) throw new Error('Plugin message is too large.');
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (realm.isView(value) || ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView;
    const tag = Object.prototype.toString.call(view);
    const bufTag = Object.prototype.toString.call(view.buffer);
    if (bufTag !== '[object ArrayBuffer]') return view;
    if (tag === '[object Uint8Array]' && Object.getPrototypeOf(view) === realm.uint8Array.prototype) {
      return new Uint8Array(view as Uint8Array);
    }
    if (tag === '[object Float32Array]' && Object.getPrototypeOf(view) === realm.float32Array.prototype) {
      return new Float32Array(view as Float32Array);
    }
    if (tag === '[object Float64Array]' && Object.getPrototypeOf(view) === realm.float64Array.prototype) {
      return new Float64Array(view as Float64Array);
    }
    return view;
  }
  if (Array.isArray(value)) {
    const length = readOwnField(value, 'length');
    if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) return value;
    const out = new Array<unknown>(length);
    for (let i = 0; i < length; i += 1) {
      if (Object.hasOwn(value, i)) out[i] = fromVm(readOwnField(value, i), realm, depth + 1);
    }
    return out;
  }
  if (!isVmPlainObject(value, realm)) return value;
  const keys = Object.keys(value);
  const hasReserved = keys.some((key) => key === '__proto__' || key === 'constructor' || key === 'prototype');
  const out = (hasReserved ? Object.create(null) : {}) as Record<string, unknown>;
  for (const key of keys) {
    out[key] = fromVm(readOwnField(value, key), realm, depth + 1);
  }
  return out;
}

/** Copy host inputs into VM-realm arrays and typed arrays so instanceof checks work and caller buffers stay intact. */
function toVm(value: unknown, realm: VmRealm, depth = 0): unknown {
  if (depth > 40) throw new Error('Plugin input is too deeply nested.');
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value)) {
    if (value instanceof Uint8Array) {
      const copy = new realm.uint8Array(value.length);
      copy.set(value);
      return copy;
    }
    if (value instanceof Float32Array) {
      const copy = new realm.float32Array(value.length);
      copy.set(value);
      return copy;
    }
    if (value instanceof Float64Array) {
      const copy = new realm.float64Array(value.length);
      copy.set(value);
      return copy;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toVm(item, realm, depth + 1));
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = toVm(entry, realm, depth + 1);
  }
  return out;
}

function projectFields(raw: object, fields: readonly string[], realm: VmRealm): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of fields) {
    const val = readOwnField(raw, key);
    if (val !== undefined) out[key] = fromVm(val, realm);
  }
  return out;
}

function evaluatePluginSource(source: string, fileName: string, options: LoadPluginOptions = {}): EvaluatedPlugin {
  const maxBytes = options.maxBytes ?? MAX_INSTALLED_SOURCE_BYTES;
  const sizeError = pluginSourceError(source, maxBytes);
  if (sizeError) throw new Error(sizeError);

  const appVersion = options.appVersion ?? APP_VERSION;
  const { versionError } = makePluginVersionChecks(appVersion);

  let calls = 0;
  let sealed = false;
  let capturedRaw: unknown;
  let capturedError: unknown;

  const realm = createVmRealm((value: unknown) => {
    calls += 1;
    if (calls !== 1 || sealed) {
      capturedError = new Error('Plugin must call definePlugin exactly once, synchronously.');
      return;
    }
    capturedRaw = value;
  });

  const script = new vm.Script(source, { filename: fileName });
  script.runInContext(realm.context, { timeout: STARTUP_TIMEOUT_MS });
  sealed = true;

  if (capturedError !== undefined) {
    throw capturedError instanceof Error ? capturedError : new Error(String(capturedError));
  }
  if (calls !== 1) {
    throw new Error('Plugin must call definePlugin exactly once, synchronously.');
  }
  if (!isVmPlainObject(capturedRaw, realm)) {
    throw new Error('Plugin definition must be an object.');
  }

  const apiVersion = readOwnField(capturedRaw, 'apiVersion');
  if (apiVersion !== 1) throw new Error('This plugin needs a newer Mergen Scope.');
  const minAppVersion = readOwnField(capturedRaw, 'minAppVersion');
  const incompatible = versionError(apiVersion, minAppVersion);
  if (incompatible) throw new Error(incompatible);
  if (Object.hasOwn(capturedRaw, 'permissions')) throw new Error('Plugin permissions are not supported yet.');

  const contributesRaw = readOwnField(capturedRaw, 'contributes');
  if (!isVmPlainObject(contributesRaw, realm)) throw new Error('Plugin contributions must be an object.');

  const functions: Record<string, Record<string, CallableContribution>> = {};
  const projectedContributes: Record<string, unknown> = {};

  for (const key of Object.keys(contributesRaw)) {
    if (key !== 'devices' && key !== 'parsers' && key !== 'analyses' && key !== 'exporters' && key !== 'presets' && key !== 'modes') {
      throw new Error(`Unsupported plugin contribution "${key.slice(0, 120)}".`);
    }
    const entries = readOwnField(contributesRaw, key);
    if (entries === undefined) continue;
    const limit = PLUGIN_CONTRIBUTION_LIMITS[key];
    const length = Array.isArray(entries) ? readOwnField(entries, 'length') : undefined;
    if (!Array.isArray(entries) || typeof length !== 'number' || length > limit) {
      throw new Error(`A plugin may contribute at most ${limit} ${key} in an array.`);
    }
    const table: Record<string, CallableContribution> = {};
    functions[key] = table;
    const list: unknown[] = [];
    for (let i = 0; i < length; i += 1) {
      const entry = readOwnField(entries, i);
      if (key === 'presets' || key === 'modes') {
        list.push(fromVm(entry, realm));
        continue;
      }
      if (!isVmPlainObject(entry, realm)) {
        list.push(fromVm(entry, realm));
        continue;
      }
      const id = readOwnField(entry, 'id');
      if (typeof id !== 'string') {
        list.push({ id: fromVm(id, realm) });
        continue;
      }
      const label = key === 'devices' ? 'Device' : key === 'parsers' ? 'Parser' : key === 'analyses' ? 'Analysis' : 'Exporter';
      let method: string;
      let data: Record<string, unknown>;
      let detect: unknown;
      try {
        switch (key) {
          case 'devices':
            method = 'connect';
            data = projectFields(entry, ['id', 'name', 'note', 'transport', 'panel', 'readTimeoutMs'], realm);
            break;
          case 'parsers':
            method = 'parse';
            data = projectFields(entry, ['id', 'name', 'extensions'], realm);
            detect = readOwnField(entry, 'detect');
            if (detect !== undefined && typeof detect !== 'function') throw new Error('Detect must be a function.');
            if (detect !== undefined) data.detect = true;
            break;
          case 'analyses':
            method = 'compute';
            data = projectFields(entry, ['id', 'title', 'description', 'accepts', 'secondTrace', 'params'], realm);
            break;
          case 'exporters':
            method = 'export';
            data = projectFields(entry, ['id', 'title', 'fileExtension', 'options'], realm);
            break;
        }
        const run = readOwnField(entry, method);
        if (typeof run !== 'function') throw new Error(`Plugin must provide ${method}().`);
        table[id] = {
          target: entry,
          run: run as (...args: unknown[]) => unknown,
          ...(typeof detect === 'function' ? { detect: detect as (...args: unknown[]) => unknown } : {}),
        };
      } catch (error) {
        throw new Error(`${label} "${id.slice(0, 64)}": ${pluginValidationError(error, 'Invalid contribution.')}`);
      }
      list.push(data);
    }
    projectedContributes[key] = list;
  }

  const rawSettings = readOwnField(capturedRaw, 'settings');
  const projected: Record<string, unknown> = {
    ...projectFields(capturedRaw, ['id', 'name', 'version', 'author', 'description'], realm),
    apiVersion,
    ...(minAppVersion !== undefined ? { minAppVersion: fromVm(minAppVersion, realm) } : {}),
    ...(rawSettings !== undefined ? { settings: fromVm(rawSettings, realm) } : {}),
    contributes: projectedContributes,
  };

  // If the caller asked to simulate a newer appVersion, skip the host's lower minAppVersion gate in validatePluginManifest.
  const manifestInput = options.appVersion !== undefined && options.appVersion !== APP_VERSION
    ? { ...projected, minAppVersion: undefined }
    : projected;
  const checked = validatePluginManifest(manifestInput);
  if (!checked.ok) throw new Error(checked.reason);
  const manifest: PluginManifest = typeof minAppVersion === 'string' && checked.manifest.minAppVersion === undefined
    ? { ...checked.manifest, minAppVersion }
    : checked.manifest;

  return { manifest, realm, functions };
}

/**
 * Load and validate a plugin file using Mergen Scope's real manifest rules.
 * Runs the plugin in Node's `node:vm`, which is NOT a security boundary; only use on trusted code.
 */
export function loadPlugin(file: string | URL, options?: LoadPluginOptions): PluginManifest {
  const { source, fileName } = readSourceFile(file);
  return evaluatePluginSource(source, fileName, options).manifest;
}

/** Load and validate plugin source text directly. */
export function loadPluginSource(source: string, fileName = 'plugin.js', options?: LoadPluginOptions): PluginManifest {
  return evaluatePluginSource(source, fileName, options).manifest;
}

function deepEqual(actual: unknown, expected: unknown): boolean {
  if (Object.is(actual, expected)) return true;
  if (actual instanceof Uint8Array && expected instanceof Uint8Array) {
    if (actual.byteLength !== expected.byteLength) return false;
    for (let i = 0; i < actual.byteLength; i += 1) {
      if (actual[i] !== expected[i]) return false;
    }
    return true;
  }
  if (typeof actual !== 'object' || actual === null || typeof expected !== 'object' || expected === null) return false;
  if (Array.isArray(actual) !== Array.isArray(expected)) return false;
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return false;
    return actual.every((item, index) => deepEqual(item, expected[index]));
  }
  const actualKeys = Object.keys(actual);
  const expectedKeys = Object.keys(expected);
  if (actualKeys.length !== expectedKeys.length) return false;
  return actualKeys.every((key) => Object.hasOwn(expected, key)
    && deepEqual((actual as Record<string, unknown>)[key], (expected as Record<string, unknown>)[key]));
}

const copyJsonMessage = makeWireCopy(MAX_MESSAGE_BYTES);

function cloneLinkValue(value: unknown, binary: boolean, direction: 'send' | 'receive'): { value: unknown; bytes: number } {
  if (ArrayBuffer.isView(value)) {
    const view = inspectPluginTypedArray(value);
    if (view?.tag !== 'Uint8Array') throw new Error('WebSocket binary messages must be a Uint8Array.');
    if (!binary) {
      throw new Error(direction === 'send'
        ? 'Binary WebSocket messages require binary: true in the transport.'
        : 'The WebSocket sent a binary message. Only JSON text is supported.');
    }
    if (view.bytes > MAX_MESSAGE_BYTES) throw new Error('A WebSocket message exceeded 16 MiB.');
    return { value: new Uint8Array(value as Uint8Array), bytes: view.bytes };
  }
  let encoded: string | undefined;
  // The app refuses undefined, NaN, Infinity and class instances instead of letting JSON change them.
  if (direction === 'send') copyJsonMessage(value, true);
  try {
    encoded = JSON.stringify(value);
  } catch {
    encoded = undefined;
  }
  if (encoded === undefined) throw new Error('A WebSocket message could not be encoded as JSON.');
  const bytes = encoded.length > MAX_MESSAGE_BYTES ? MAX_MESSAGE_BYTES + 1 : utf8ByteLength(encoded);
  if (bytes > MAX_MESSAGE_BYTES) throw new Error('A WebSocket message exceeded 16 MiB.');
  return { value: JSON.parse(encoded) as unknown, bytes };
}

/**
 * Create a fake USB serial port. `answer` gets what the plugin wrote, as text and as bytes, and returns
 * what the instrument sends back, if anything.
 */
export function createFakeSerial(
  answer: (text: string, bytes: Uint8Array) => string | Uint8Array | undefined | void = () => undefined,
  info: SerialLink['info'] = {},
): FakeSerial {
  const written: string[] = [];
  let unread: Uint8Array[] = [];
  let closed: Error | undefined;
  let lost: ((reason: string) => void) | undefined;
  let waiting: (() => void) | undefined;

  function push(data: string | Uint8Array): void {
    unread.push(typeof data === 'string' ? TEXT_ENCODER.encode(data) : Uint8Array.from(data));
    waiting?.();
  }
  function end(reason: string, report: boolean): void {
    if (closed) return;
    closed = new Error(reason);
    waiting?.();
    if (report) lost?.(reason);
  }

  return {
    written,
    get closed() { return closed !== undefined; },
    push,
    lose(reason = 'The USB device was disconnected.') { end(reason, true); },
    _attach(onLost) {
      lost = onLost;
      const link = makeSerialLink({
        async send(bytes) {
          if (closed) throw closed;
          const text = new TextDecoder().decode(bytes);
          written.push(text);
          const reply = answer(text, bytes);
          if (reply !== undefined) push(reply);
        },
        async receive(timeoutMs) {
          if (!closed && unread.length === 0) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, timeoutMs);
              waiting = () => { clearTimeout(timer); resolve(); };
            });
            waiting = undefined;
          }
          if (closed) throw closed;
          const bytes = Buffer.concat(unread);
          unread = [];
          return Uint8Array.from(bytes);
        },
      }, info);
      return { link, close: async () => end('The serial port was closed.', false) };
    },
  };
}

/**
 * Create a scripted fake MessageLink for testing WebSocket device plugins.
 * Supports JSON and Uint8Array messages, expected sends, scripted replies, delays, and lost connections.
 */
export function createFakeLink(steps: readonly FakeLinkStep[] = [], options: FakeLinkOptions = {}): FakeLink {
  const queue = [...steps];
  const sent: unknown[] = [];
  const waiting: { data: unknown; bytes: number }[] = [];
  let queuedBytes = 0;
  const receivers: { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let binary = false;
  let closed = false;
  let closedError: Error | undefined;
  let onLostCallback: ((reason: string) => void) | undefined;

  function schedule(delayMs: number | undefined, fn: () => void): void {
    if (!delayMs || delayMs <= 0) {
      fn();
      return;
    }
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, delayMs);
    timers.add(id);
  }

  function terminate(reason: string, reportLoss: boolean): void {
    if (closed) return;
    closed = true;
    closedError = new Error(reason);
    for (const id of timers) clearTimeout(id);
    timers.clear();
    waiting.length = 0;
    queuedBytes = 0;
    for (const waiter of receivers.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(closedError);
    }
    if (reportLoss) onLostCallback?.(reason);
  }

  function deliver(raw: unknown): void {
    if (closed) return;
    let payload: { value: unknown; bytes: number };
    try {
      payload = cloneLinkValue(raw, binary, 'receive');
    } catch (error) {
      terminate(error instanceof Error ? error.message : String(error), true);
      return;
    }
    if (receivers.length === 0) {
      if (waiting.length >= MAX_WAITING_MESSAGES) {
        terminate('More than 100 WebSocket messages were waiting.', true);
        return;
      }
      if (queuedBytes + payload.bytes > MAX_QUEUED_BYTES) {
        terminate('More than 64 MiB of WebSocket messages were waiting. The plugin is not reading replies.', true);
        return;
      }
    }
    const waiter = receivers.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(payload.value);
    } else {
      waiting.push({ data: payload.value, bytes: payload.bytes });
      queuedBytes += payload.bytes;
    }
  }

  function drainLeadingPushes(): void {
    while (queue.length > 0 && !closed) {
      const next = queue[0];
      if (!next || Object.hasOwn(next, 'expect') || Object.hasOwn(next, 'reply') || Object.hasOwn(next, 'replies')) break;
      if (Object.hasOwn(next, 'push')) {
        queue.shift();
        schedule(next.delayMs, () => deliver(next.push));
      } else if (next.disconnect !== undefined) {
        queue.shift();
        const reason = typeof next.disconnect === 'string' ? next.disconnect : 'The connection was lost.';
        schedule(next.delayMs, () => terminate(reason, true));
      } else {
        break;
      }
    }
  }

  const fake: FakeLink = {
    sent,
    get closed() { return closed; },
    push(message: unknown) {
      deliver(message);
    },
    lose(reason = 'The connection was lost.') {
      terminate(reason, true);
    },
    assertDone() {
      if (queue.length > 0) {
        throw new Error(`Fake link has ${queue.length} unconsumed scripted step(s).`);
      }
    },
    async _attach(isBinary, onLost, signal) {
      binary = isBinary;
      onLostCallback = onLost;
      if (signal.aborted) throw new Error('Connection cancelled.');
      if (options.connectDelayMs && options.connectDelayMs > 0) {
        await new Promise<void>((resolveDelay, rejectDelay) => {
          const onAbort = () => {
            clearTimeout(timer);
            rejectDelay(new Error('Connection cancelled.'));
          };
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolveDelay();
          }, options.connectDelayMs);
          signal.addEventListener('abort', onAbort, { once: true });
        });
      }
      if (options.failConnect) throw new Error(options.failConnect);

      const link: MessageLink = {
        async send(message: unknown) {
          if (closed) throw closedError ?? new Error('The WebSocket was closed.');
          const payload = cloneLinkValue(message, binary, 'send');
          sent.push(payload.value);

          if (options.onSend) {
            const dynamic = await options.onSend(payload.value);
            if (dynamic !== undefined) deliver(dynamic);
            return;
          }

          if (queue.length > 0) {
            const step = queue.shift();
            if (!step) return;
            if (Object.hasOwn(step, 'expect')) {
              const expected = step.expect;
              if (typeof expected === 'function') {
                const ok = (expected as (msg: unknown) => boolean | void)(payload.value);
                if (ok === false) {
                  throw new Error(`Unexpected message sent to fake link: ${JSON.stringify(payload.value)}`);
                }
              } else if (!deepEqual(payload.value, expected)) {
                throw new Error(`Fake link expected ${JSON.stringify(expected)} but received ${JSON.stringify(payload.value)}.`);
              }
            }
            const runReply = () => {
              if (closed) return;
              if (step.disconnect !== undefined) {
                const reason = typeof step.disconnect === 'string' ? step.disconnect : 'The connection was lost.';
                terminate(reason, true);
                return;
              }
              if (step.replies !== undefined) {
                for (const item of step.replies) deliver(item);
              } else if (Object.hasOwn(step, 'reply')) {
                const value = typeof step.reply === 'function'
                  ? (step.reply as (msg: unknown) => unknown)(payload.value)
                  : step.reply;
                deliver(value);
              }
              drainLeadingPushes();
            };
            schedule(step.delayMs, runReply);
          }
        },
        async receive(receiveOptions?: { readonly timeoutMs?: number }) {
          if (closed) throw closedError ?? new Error('The WebSocket was closed.');
          const timeoutMs = receiveOptions?.timeoutMs ?? RECEIVE_TIMEOUT_MS;
          if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_LINK_TIMEOUT_MS) {
            throw new Error('Invalid plugin receive timeout.');
          }
          const next = waiting.shift();
          if (next) {
            queuedBytes -= next.bytes;
            return next.data;
          }
          return new Promise<unknown>((resolveMessage, rejectMessage) => {
            const waiter = {
              resolve: resolveMessage,
              reject: rejectMessage,
              timer: setTimeout(() => {
                const index = receivers.indexOf(waiter);
                if (index >= 0) receivers.splice(index, 1);
                rejectMessage(new Error('Timed out waiting for a WebSocket message.'));
              }, timeoutMs),
            };
            receivers.push(waiter);
          });
        },
      };

      drainLeadingPushes();
      return {
        link,
        async close() {
          terminate('The WebSocket was closed.', false);
        },
      };
    },
  };

  return fake;
}

function pickContribution<T extends { readonly id: string }>(
  list: readonly T[] | undefined,
  pluginId: string,
  requestedId: string | undefined,
  kind: string,
): T {
  if (!list || list.length === 0) throw new Error(`Plugin "${pluginId}" does not declare any ${kind}.`);
  if (requestedId === undefined) {
    if (list.length === 1 && list[0]) return list[0];
    throw new Error(`Plugin "${pluginId}" declares multiple ${kind}; pass the ID (${list.map((item) => item.id).join(', ')}).`);
  }
  const local = requestedId.startsWith(`${pluginId}/`) ? requestedId.slice(pluginId.length + 1) : requestedId;
  const found = list.find((item) => item.id === local);
  if (!found) throw new Error(`Plugin "${pluginId}" does not declare ${kind} "${requestedId}".`);
  return found;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string, signal?: AbortSignal): Promise<T> {
  // Always observe the underlying promise so an abort/timeout never leaks an unhandled rejection.
  promise.catch(() => {});
  return new Promise<T>((resolveResult, rejectResult) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectResult(new Error('Plugin operation cancelled.'));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectResult(new Error(message));
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    promise.then((value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveResult(value);
    }, (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectResult(error);
    });
  });
}

function makeHas(features?: readonly string[]): (feature: string) => boolean {
  if (!features) return hasPluginFeature;
  const allowed = new Set(features);
  return (feature: string) => typeof feature === 'string' && allowed.has(feature);
}

function resolvePluginSettings(schema: FormSchema | undefined, supplied: FormValues | undefined): FormValues {
  const checked = validateFormValues(schema ?? {}, supplied);
  if (!checked.ok) throw new Error(Object.values(checked.errors).join(' '));
  return Object.freeze({ ...checked.values });
}

/**
 * Connect to a device declared by a plugin file using Mergen Scope's real DeviceRunner and validators.
 * Runs the plugin in Node's `node:vm`, which is NOT a security boundary; only use on trusted code.
 */
export async function connectDevice(file: string | URL, options: ConnectDeviceOptions = {}): Promise<DeviceHarness> {
  const { source, fileName } = readSourceFile(file);
  const evaluated = evaluatePluginSource(source, fileName, options);
  const declaration = pickContribution(evaluated.manifest.contributes.devices, evaluated.manifest.id, options.deviceId, 'devices');
  const callable = evaluated.functions.devices?.[declaration.id];
  if (!callable) throw new Error(`Device "${declaration.id}" is missing its connect() handler.`);

  if (declaration.transport.kind === 'websocket' && !options.link) {
    throw new Error(`Device "${declaration.id}" uses a WebSocket transport; pass { link: createFakeLink(...) }.`);
  }
  if (declaration.transport.kind === 'serial' && !options.serial) {
    throw new Error(`Device "${declaration.id}" uses a serial transport; pass { serial: createFakeSerial(...) }.`);
  }
  if (declaration.transport.kind === 'none' && (options.link || options.serial)) {
    throw new Error(`Device "${declaration.id}" has transport "none" and does not accept a link.`);
  }

  const appVersion = options.appVersion ?? APP_VERSION;
  const has = makeHas(options.features);
  const pluginSettings = resolvePluginSettings(evaluated.manifest.settings, options.settings);
  const logs: string[] = [];
  const readings: NormalizedPluginData[] = [];
  const partialReadings: { readonly reading: NormalizedPluginData; readonly endX?: number }[] = [];
  const statuses: DeviceStatus[] = [];
  const panels: (FormSchema | undefined)[] = [];
  const settingsHistory: FormValues[] = [];
  const readoutHistory: ReadoutValues[] = [];
  const progress: (PluginProgress | undefined)[] = [];
  let currentSettings: FormValues = startingFormValues(declaration.panel ?? {}, {
    settingsSchema: evaluated.manifest.settings,
    settings: pluginSettings,
  });
  let settingsSeq = 0;
  let currentReadouts: ReadoutValues = {};
  let lastSettingsErrors: Readonly<Record<string, string>> = {};
  let lastStatus: DeviceStatus = { phase: 'idle' };
  let skipped: SkippedReading | undefined;

  const deviceDefinition: DeviceDefinition = {
    ...declaration,
    async connect(ctx: DeviceContext<null | MessageLink | SerialLink>): Promise<DeviceSession> {
      const serial = ctx.link && 'readUntil' in ctx.link ? ctx.link : undefined;
      const messages = ctx.link && 'send' in ctx.link ? ctx.link : undefined;
      const vmLink: MessageLink | SerialLink | null = serial ? {
        ...serial,
        write: (data) => serial.write(typeof data === 'string' ? data : fromVm(data, evaluated.realm) as Uint8Array),
        readBytes: async (length, readOptions) => toVm(await serial.readBytes(length, readOptions), evaluated.realm) as Uint8Array,
      } : messages
        ? {
            async send(message: unknown) {
              await messages.send(fromVm(message, evaluated.realm));
            },
            async receive(receiveOpts?: { readonly timeoutMs?: number }) {
              const reply = await messages.receive(receiveOpts);
              return toVm(reply, evaluated.realm);
            },
          }
        : null;

      const vmCtx: DeviceContext<null | MessageLink | SerialLink> = {
        appVersion,
        has,
        signal: ctx.signal,
        settings: Object.freeze(toVm(ctx.settings, evaluated.realm) as FormValues),
        link: vmLink,
        log(message: string) {
          if (typeof message === 'string') ctx.log(message.slice(0, MAX_LOG_LENGTH));
        },
        setProgress(fraction: number | null, text?: string) {
          ctx.setProgress(fraction, text);
        },
        onFailure(reason: string) {
          ctx.onFailure(typeof reason === 'string' ? reason.slice(0, MAX_ERROR_LENGTH) : 'The device plugin failed.');
        },
        setReadouts(values) {
          try {
            ctx.setReadouts(fromVm(values, evaluated.realm) as Readonly<Record<string, string | number | boolean | null>>);
          } catch (error) {
            ctx.log(`Ignored readout update: ${pluginValidationError(error, 'Invalid readouts.')}`);
          }
        },
        setSettings(values) {
          try {
            ctx.setSettings(fromVm(values, evaluated.realm) as FormValues);
          } catch (error) {
            ctx.log(`Ignored device settings update: ${pluginValidationError(error, 'Invalid settings.')}`);
          }
        },
        setPanel(panel) {
          try {
            ctx.setPanel(fromVm(panel, evaluated.realm) as FormSchema);
          } catch (error) {
            ctx.log(`Ignored device panel update: ${pluginValidationError(error, 'Invalid panel.')}`);
          }
        },
        setPartialReading(reading, endX) {
          try {
            ctx.setPartialReading(fromVm(reading, evaluated.realm) as DeviceReading, endX);
          } catch (error) {
            ctx.log(`Ignored partial reading: ${pluginValidationError(error, 'Invalid reading.')}`);
          }
        },
      };

      const rawSession = await withTimeout(
        Promise.resolve(callable.run.call(callable.target, vmCtx)),
        DEVICE_SETUP_TIMEOUT_MS,
        `Plugin connect timed out after ${DEVICE_SETUP_TIMEOUT_MS} ms.`,
        ctx.signal,
      ) as DeviceSession | null | undefined;

      if (!rawSession || typeof rawSession.identify !== 'function' || typeof rawSession.read !== 'function'
        || typeof rawSession.close !== 'function'
        || (rawSession.check !== undefined && typeof rawSession.check !== 'function')
        || (rawSession.action !== undefined && typeof rawSession.action !== 'function')) {
        throw new Error('Plugin returned an invalid device session.');
      }

      const rawPanel = readOwnField(rawSession, 'panel');
      const sessionPanel = rawPanel === undefined ? undefined : fromVm(rawPanel, evaluated.realm) as FormSchema;

      return {
        ...(sessionPanel !== undefined ? { panel: sessionPanel } : {}),
        async identify() {
          const result = await withTimeout(
            Promise.resolve(rawSession.identify()),
            DEVICE_SETUP_TIMEOUT_MS,
            `Plugin identify timed out after ${DEVICE_SETUP_TIMEOUT_MS} ms.`,
            ctx.signal,
          );
          return fromVm(result, evaluated.realm) as DeviceIdentity;
        },
        ...(rawSession.check ? {
          async check(values: FormValues) {
            const vmValues = toVm(values, evaluated.realm) as FormValues;
            const checked: unknown = await (rawSession.check?.(vmValues) ?? null);
            if (checked === null) return null;
            if (typeof checked !== 'string') throw new Error('Plugin returned an invalid check result.');
            return checked.slice(0, MAX_ERROR_LENGTH);
          },
        } : {}),
        async read(values: FormValues, readOptions: ReadOptions) {
          const vmValues = toVm(values, evaluated.realm) as FormValues;
          const result = await rawSession.read(vmValues, { signal: readOptions.signal });
          return fromVm(result, evaluated.realm) as NormalizedPluginData;
        },
        ...(rawSession.action ? {
          async action(id: string, values: FormValues) {
            const vmValues = toVm(values, evaluated.realm) as FormValues;
            await rawSession.action?.(id, vmValues);
          },
        } : {}),
        async close() {
          await rawSession.close();
        },
      };
    },
  } as DeviceDefinition;

  const runner = createDeviceRunner({
    device: deviceDefinition,
    pluginSettingsSchema: evaluated.manifest.settings,
    pluginSettings,
    openLink: async (transport, onLost, signal) => {
      if (transport.kind === 'none') return { link: null, close: async () => {} };
      if (transport.kind === 'websocket' && options.link) {
        return options.link._attach(transport.binary === true, onLost, signal);
      }
      if (transport.kind === 'serial' && options.serial) return options.serial._attach(onLost);
      throw new Error('Unsupported device transport.');
    },
    onReading(reading) {
      readings.push(reading);
    },
    onNoReading(reason) {
      skipped = { kind: 'skipped', ...(reason !== null ? { reason } : {}) };
    },
    onPartialReading(reading, endX) {
      partialReadings.push({ reading, ...(endX !== undefined ? { endX } : {}) });
    },
    onStatus(status) {
      lastStatus = status;
      statuses.push(status);
      if (status.panel !== undefined && panels.at(-1) !== status.panel) {
        panels.push(status.panel);
      }
    },
    onSettings(values) {
      currentSettings = { ...values };
      settingsSeq += 1;
      settingsHistory.push(currentSettings);
    },
    onSettingsErrors(errors) {
      lastSettingsErrors = errors;
    },
    onReadouts(values) {
      currentReadouts = { ...values };
      readoutHistory.push(currentReadouts);
    },
    onLog(message) {
      logs.push(message.slice(0, MAX_LOG_LENGTH));
    },
    onProgress(update) {
      progress.push(update);
    },
  });

  const currentStatus = () => lastStatus;
  await runner.connect();
  if (currentStatus().phase === 'error') {
    throw new Error(currentStatus().error || 'Device connection failed.');
  }
  const identity = currentStatus().identity;
  if (!identity) {
    throw new Error('Device did not complete identification.');
  }

  return {
    manifest: evaluated.manifest,
    device: declaration,
    identity,
    get panel() { return currentStatus().panel; },
    get settings() { return currentSettings; },
    get readouts() { return currentReadouts; },
    panels,
    settingsHistory,
    readoutHistory,
    progress,
    logs,
    readings,
    partialReadings,
    get status() { return currentStatus(); },
    statuses,
    async check(partial?: FormValues): Promise<DeviceCheckResult> {
      const merged = partial ? { ...currentSettings, ...partial } : currentSettings;
      const errors = await runner.validateSettings(merged);
      const first = Object.values(errors)[0] ?? null;
      return { ok: first === null, errors, reason: first };
    },
    stop() {
      runner.pause();
    },
    async read(partial?: FormValues): Promise<NormalizedPluginData | SkippedReading> {
      if (currentStatus().phase === 'error') throw new Error(currentStatus().error || 'Device is in an error state.');
      const merged = partial ? { ...currentSettings, ...partial } : currentSettings;
      const before = readings.length;
      skipped = undefined;
      const seqBefore = settingsSeq;
      lastSettingsErrors = {};
      await runner.readOnce(merged);
      if (currentStatus().phase === 'error') throw new Error(currentStatus().error || 'Device read failed.');
      if (skipped) {
        if (partial && settingsSeq === seqBefore) currentSettings = merged;
        return skipped;
      }
      if (readings.length === before) {
        const reason = currentStatus().error ?? Object.values(lastSettingsErrors)[0] ?? 'Device read was refused.';
        throw new Error(reason);
      }
      if (partial && settingsSeq === seqBefore) currentSettings = merged;
      const latest = readings.at(-1);
      if (!latest) throw new Error('Device read did not return data.');
      return latest;
    },
    async action(id: string, partial?: FormValues): Promise<void> {
      if (currentStatus().phase === 'error') throw new Error(currentStatus().error || 'Device is in an error state.');
      const activePanel = currentStatus().panel ?? {};
      if (!Object.hasOwn(activePanel, id) || activePanel[id]?.kind !== 'action') {
        throw new Error(`Unknown action "${id}".`);
      }
      if (!currentStatus().actionHandler) {
        throw new Error('This device does not handle actions.');
      }
      const merged = partial ? { ...currentSettings, ...partial } : currentSettings;
      const seqBefore = settingsSeq;
      lastSettingsErrors = {};
      await runner.action(id, merged);
      if (currentStatus().phase === 'error') throw new Error(currentStatus().error || 'Device action failed.');
      const refused = Object.values(lastSettingsErrors)[0] ?? currentStatus().error;
      if (refused) throw new Error(refused);
      if (partial && settingsSeq === seqBefore) currentSettings = merged;
    },
    updateSettings(partial: FormValues) {
      currentSettings = { ...currentSettings, ...partial };
      runner.updateSettings(currentSettings);
    },
    async close() {
      await runner.disconnect();
    },
  };
}

function createOperationContext(
  signal: AbortSignal,
  logs: string[],
  progress: (PluginProgress | undefined)[],
  options: ContextOverrides,
  settings: FormValues,
  realm: VmRealm,
): { ctx: PluginContext; finish(): void } {
  const appVersion = options.appVersion ?? APP_VERSION;
  const has = makeHas(options.features);
  const vmSettings = Object.freeze(toVm(settings, realm) as FormValues);
  let lastProgress = -Infinity;
  let reported = false;
  let active = true;

  const ctx: PluginContext = {
    appVersion,
    has,
    signal,
    settings: vmSettings,
    log(message: string) {
      if (active && typeof message === 'string') logs.push(message.slice(0, MAX_LOG_LENGTH));
    },
    setProgress(fraction: number | null, text?: string) {
      if (!active || signal.aborted) return;
      const checked = validatePluginProgress(fraction, text);
      const now = performance.now();
      if (!checked || now - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = now;
      reported = true;
      progress.push(checked);
    },
  };

  return {
    ctx,
    finish() {
      active = false;
      if (reported) progress.push(undefined);
    },
  };
}

function normalizeInputBytes(bytes: Uint8Array | string): Uint8Array {
  if (typeof bytes === 'string') return TEXT_ENCODER.encode(bytes);
  // Copy Buffer or subarray into a plain Uint8Array with its own ArrayBuffer.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/**
 * Run a parser plugin on a file name and raw bytes (or UTF-8 string), including `detect()` when defined.
 * Runs the plugin in Node's `node:vm`, which is NOT a security boundary; only use on trusted code.
 */
export async function runParser(
  file: string | URL,
  input: { readonly fileName: string; readonly bytes: Uint8Array | string },
  options: ParserRunOptions = {},
): Promise<ParserRunResult> {
  const { source, fileName } = readSourceFile(file);
  const evaluated = evaluatePluginSource(source, fileName, options);
  const declaration = pickContribution(evaluated.manifest.contributes.parsers, evaluated.manifest.id, options.parserId, 'parsers');
  const callable = evaluated.functions.parsers?.[declaration.id];
  if (!callable) throw new Error(`Parser "${declaration.id}" is missing its parse() handler.`);

  if (!declaration.extensions.some((ext) => input.fileName.toLowerCase().endsWith(ext.toLowerCase()))) {
    throw new Error('The file extension does not match the parser.');
  }
  const bytes = normalizeInputBytes(input.bytes);
  if (bytes.byteLength > MAX_PARSER_INPUT_BYTES) {
    throw new Error(`Parser input may contain at most ${MAX_PARSER_INPUT_BYTES} bytes.`);
  }
  const pluginSettings = resolvePluginSettings(evaluated.manifest.settings, options.settings);

  const logs: string[] = [];
  const progress: (PluginProgress | undefined)[] = [];

  if (!options.skipDetect && callable.detect) {
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const op = createOperationContext(signal, logs, progress, options, pluginSettings, evaluated.realm);
    try {
      const head = bytes.subarray(0, MAX_PARSER_HEAD_BYTES);
      const vmInput = toVm({ fileName: input.fileName, head }, evaluated.realm);
      const rawDetect = await withTimeout(
        Promise.resolve().then(() => callable.detect?.call(callable.target, vmInput, op.ctx)),
        PLUGIN_CALL_TIMEOUTS.detect,
        `Plugin detect timed out after ${PLUGIN_CALL_TIMEOUTS.detect} ms.`,
        signal,
      );
      const checked = validateDetectResult(fromVm(rawDetect, evaluated.realm));
      if (!checked.ok) throw new Error(checked.reason);
      if (!checked.value) return { detected: false, logs, progress };
    } finally {
      controller.abort();
      op.finish();
    }
  }

  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const op = createOperationContext(signal, logs, progress, options, pluginSettings, evaluated.realm);
  try {
    const vmInput = toVm({ fileName: input.fileName, bytes }, evaluated.realm);
    const rawData = await withTimeout(
      Promise.resolve().then(() => callable.run.call(callable.target, vmInput, op.ctx)),
      PLUGIN_CALL_TIMEOUTS.parse,
      `Plugin parse timed out after ${PLUGIN_CALL_TIMEOUTS.parse} ms.`,
      signal,
    );
    const checked = validatePluginData(fromVm(rawData, evaluated.realm));
    if (!checked.ok) throw new Error(checked.reason);
    return { detected: true, data: checked.reading, logs, progress };
  } finally {
    controller.abort();
    op.finish();
  }
}

function inferTraceKind(input: AnalysisInput): 'spectrum' | 'waveform' | 'network' {
  // The app still names the parameter when it cannot represent the whole network.
  if (input.network || input.parameter !== undefined) return 'network';
  return input.trace.domain === 'time' ? 'waveform' : 'spectrum';
}

/**
 * Run an analysis plugin on sample or custom input and validate the result with Mergen Scope's rules.
 * Runs the plugin in Node's `node:vm`, which is NOT a security boundary; only use on trusted code.
 */
export async function runAnalysis(
  file: string | URL,
  input: AnalysisInput,
  params: FormValues = {},
  options: AnalysisRunOptions = {},
): Promise<AnalysisRunResult> {
  const { source, fileName } = readSourceFile(file);
  const evaluated = evaluatePluginSource(source, fileName, options);
  const declaration = pickContribution(evaluated.manifest.contributes.analyses, evaluated.manifest.id, options.analysisId, 'analyses');
  const callable = evaluated.functions.analyses?.[declaration.id];
  if (!callable) throw new Error(`Analysis "${declaration.id}" is missing its compute() handler.`);

  const kind = inferTraceKind(input);
  if (!declaration.accepts.includes(kind)) {
    throw new Error(`Needs a ${declaration.accepts.join(' or ')} trace.`);
  }
  if (declaration.secondTrace && !input.secondTrace) throw new Error(`Pick a trace for ${declaration.secondTrace.title}.`);
  const { secondTrace, ...single } = input;
  const passed: AnalysisInput = declaration.secondTrace && secondTrace ? { ...single, secondTrace } : single;
  const pluginSettings = resolvePluginSettings(evaluated.manifest.settings, options.settings);
  const linkedDefaults = startingFormValues(declaration.params ?? {}, {
    settingsSchema: evaluated.manifest.settings,
    settings: pluginSettings,
  });
  const checkedParams = validateFormValues(declaration.params ?? {}, { ...linkedDefaults, ...params });
  if (!checkedParams.ok) throw new Error(Object.values(checkedParams.errors).join(' '));

  const logs: string[] = [];
  const progress: (PluginProgress | undefined)[] = [];
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const op = createOperationContext(signal, logs, progress, options, pluginSettings, evaluated.realm);
  try {
    const vmInput = toVm(passed, evaluated.realm);
    const vmParams = toVm(checkedParams.values, evaluated.realm);
    const rawResult = await withTimeout(
      Promise.resolve().then(() => callable.run.call(callable.target, vmInput, vmParams, op.ctx)),
      PLUGIN_CALL_TIMEOUTS.compute,
      `Plugin compute timed out after ${PLUGIN_CALL_TIMEOUTS.compute} ms.`,
      signal,
    );
    const checked = validateAnalysisResult(fromVm(rawResult, evaluated.realm));
    if (!checked.ok) throw new Error(checked.reason);
    return { result: checked.value, logs, progress };
  } finally {
    controller.abort();
    op.finish();
  }
}

/**
 * Run an exporter plugin on sample or custom input and validate the output with Mergen Scope's rules.
 * Runs the plugin in Node's `node:vm`, which is NOT a security boundary; only use on trusted code.
 */
export async function runExporter(
  file: string | URL,
  input: ExportInput,
  exportOptions: FormValues = {},
  options: ExporterRunOptions = {},
): Promise<ExporterRunResult> {
  const { source, fileName } = readSourceFile(file);
  const evaluated = evaluatePluginSource(source, fileName, options);
  const declaration = pickContribution(evaluated.manifest.contributes.exporters, evaluated.manifest.id, options.exporterId, 'exporters');
  const callable = evaluated.functions.exporters?.[declaration.id];
  if (!callable) throw new Error(`Exporter "${declaration.id}" is missing its export() handler.`);

  const pluginSettings = resolvePluginSettings(evaluated.manifest.settings, options.settings);
  const linkedDefaults = startingFormValues(declaration.options ?? {}, {
    settingsSchema: evaluated.manifest.settings,
    settings: pluginSettings,
  });
  const checkedOptions = validateFormValues(declaration.options ?? {}, { ...linkedDefaults, ...exportOptions });
  if (!checkedOptions.ok) throw new Error(Object.values(checkedOptions.errors).join(' '));

  const logs: string[] = [];
  const progress: (PluginProgress | undefined)[] = [];
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const op = createOperationContext(signal, logs, progress, options, pluginSettings, evaluated.realm);
  try {
    const vmInput = toVm(input, evaluated.realm);
    const vmOptions = toVm(checkedOptions.values, evaluated.realm);
    const rawResult = await withTimeout(
      Promise.resolve().then(() => callable.run.call(callable.target, vmInput, vmOptions, op.ctx)),
      PLUGIN_CALL_TIMEOUTS.export,
      `Plugin export timed out after ${PLUGIN_CALL_TIMEOUTS.export} ms.`,
      signal,
    );
    const checked = validateExportResult(fromVm(rawResult, evaluated.realm));
    if (!checked.ok) throw new Error(checked.reason);
    const cleanedName = cleanPluginExportFileName(checked.value.fileName, input.name, declaration.fileExtension);
    return { result: checked.value, fileName: cleanedName, logs, progress };
  } finally {
    controller.abort();
    op.finish();
  }
}

/** Sample 1 kHz time-domain waveform (200 points at 100 kSa/s, 1 V peak). */
export function sampleTimeTrace(overrides: Partial<PluginTraceInput> = {}): PluginTraceInput {
  const points = 200;
  const sampleRate = 100e3;
  const x = new Float64Array(points);
  const y = new Float64Array(points);
  for (let i = 0; i < points; i += 1) {
    const t = i / sampleRate;
    x[i] = t;
    y[i] = Math.sin(2 * Math.PI * 1000 * t);
  }
  return { id: 'ch1', name: 'Channel 1', domain: 'time', x, y, yUnit: 'V', ...overrides };
}

/** Sample frequency-domain spectrum trace (50–150 MHz, 101 points, peak at 100 MHz at -20 dBm). */
export function sampleSpectrumTrace(overrides: Partial<PluginTraceInput> = {}): PluginTraceInput {
  const points = 101;
  const start = 50e6;
  const stop = 150e6;
  const x = new Float64Array(points);
  const y = new Float64Array(points);
  for (let i = 0; i < points; i += 1) {
    const f = start + ((stop - start) * i) / (points - 1);
    x[i] = f;
    const tone = -20 - 12 * ((f - 100e6) / 2e6) ** 2;
    y[i] = Math.max(-90, tone);
  }
  return { id: 'spectrum', name: 'Spectrum', domain: 'frequency', x, y, yUnit: 'dBm', ...overrides };
}

/** Sample 1-port resonant antenna network (27–30 MHz, 61 points, best match at 28.5 MHz). */
export function sampleOnePortNetwork(overrides: Partial<PluginNetwork> = {}): PluginNetwork {
  const points = 61;
  const start = 27e6;
  const stop = 30e6;
  const f0 = 28.5e6;
  const bw = 0.8e6;
  const freqHz: number[] = [];
  const re: number[] = [];
  const im: number[] = [];
  for (let i = 0; i < points; i += 1) {
    const f = start + ((stop - start) * i) / (points - 1);
    freqHz.push(f);
    // Series RLC normalized to Z0 = 50 ohms (R = 50 ohms, Q = f0 / bw).
    const u = (2 * (f - f0)) / bw;
    // Gamma = (j * u) / (2 + j * u) = (u^2 + j * 2u) / (4 + u^2).
    const denom = 4 + u * u;
    re.push((u * u) / denom);
    im.push((2 * u) / denom);
  }
  return { name: 'Sample Antenna', ports: 1, z0: 50, freqHz, s: { S11: { re, im } }, ...overrides };
}

/** Sample 2-port band-pass filter network (800–1200 MHz, 41 points, centered at 1000 MHz). */
export function sampleTwoPortNetwork(overrides: Partial<PluginNetwork> = {}): PluginNetwork {
  const points = 41;
  const start = 800e6;
  const stop = 1200e6;
  const f0 = 1000e6;
  const bw = 100e6;
  const freqHz: number[] = [];
  const s11Re: number[] = [];
  const s11Im: number[] = [];
  const s21Re: number[] = [];
  const s21Im: number[] = [];
  for (let i = 0; i < points; i += 1) {
    const f = start + ((stop - start) * i) / (points - 1);
    freqHz.push(f);
    const u = (2 * (f - f0)) / bw;
    const denom = 1 + u * u;
    // S21 = 1 / (1 + j * u), S11 = (j * u) / (1 + j * u).
    s21Re.push(1 / denom);
    s21Im.push(-u / denom);
    s11Re.push((u * u) / denom);
    s11Im.push(u / denom);
  }
  return {
    name: 'Sample Filter',
    ports: 2,
    z0: 50,
    freqHz,
    s: {
      S11: { re: s11Re, im: s11Im },
      S21: { re: s21Re, im: s21Im },
      S12: { re: [...s21Re], im: [...s21Im] },
      S22: { re: [...s11Re], im: [...s11Im] },
    },
    ...overrides,
  };
}

/** Build a ready-to-use AnalysisInput for a spectrum, waveform or network analysis. */
export function sampleAnalysisInput(
  kind: 'spectrum' | 'waveform' | 'network' = 'network',
  overrides: Partial<AnalysisInput> = {},
): AnalysisInput {
  if (kind === 'waveform') return { trace: sampleTimeTrace(), markers: [], ...overrides };
  if (kind === 'spectrum') return { trace: sampleSpectrumTrace(), markers: [], ...overrides };
  const network = overrides.network ?? sampleOnePortNetwork();
  const parameter = overrides.parameter ?? 'S11';
  const entry = network.s[parameter];
  const x = Float64Array.from(network.freqHz);
  const y = new Float64Array(network.freqHz.length);
  for (let i = 0; i < network.freqHz.length; i += 1) {
    const re = entry?.re[i] ?? 0;
    const im = entry?.im[i] ?? 0;
    const mag = Math.hypot(re, im);
    y[i] = 20 * Math.log10(Math.max(mag, 1e-12));
  }
  const trace: PluginTraceInput = { id: parameter, name: `${network.name} ${parameter}`, domain: 'frequency', x, y, yUnit: 'dB' };
  return { trace, network, parameter, markers: [], ...overrides };
}

/** Build a ready-to-use ExportInput containing sample traces and a network. */
export function sampleExportInput(overrides: Partial<ExportInput> = {}): ExportInput {
  return {
    name: 'Pane 1',
    traces: [sampleSpectrumTrace()],
    networks: [sampleOnePortNetwork()],
    ...overrides,
  };
}

export { APP_VERSION, PLUGIN_FEATURES };

function formatManifestSummary(manifest: PluginManifest): string {
  const lines = [
    `${manifest.name} (${manifest.id}) v${manifest.version} by ${manifest.author}`,
    `  apiVersion: ${manifest.apiVersion}${manifest.minAppVersion ? ` · minAppVersion: ${manifest.minAppVersion}` : ''}`,
    `  ${manifest.description}`,
  ];
  const settingFields = Object.keys(manifest.settings ?? {}).length;
  if (settingFields > 0) {
    lines.push(`  settings: ${settingFields} ${settingFields === 1 ? 'field' : 'fields'}`);
  }
  for (const device of manifest.contributes.devices ?? []) {
    const transport = device.transport.kind === 'websocket'
      ? `websocket :${device.transport.defaultPort}${device.transport.binary ? ' (binary)' : ''}`
      : device.transport.kind === 'serial' ? `USB serial, ${device.transport.baudRate} baud` : device.transport.kind;
    const fields = Object.keys(device.panel ?? {}).length;
    lines.push(`  device: ${device.id} ("${device.name}", ${transport}, ${fields} panel ${fields === 1 ? 'field' : 'fields'})`);
  }
  for (const parser of manifest.contributes.parsers ?? []) {
    lines.push(`  parser: ${parser.id} ("${parser.name}", ${parser.extensions.join(', ')}${parser.detect ? ', detect' : ''})`);
  }
  for (const analysis of manifest.contributes.analyses ?? []) {
    const params = Object.keys(analysis.params ?? {}).length;
    lines.push(`  analysis: ${analysis.id} ("${analysis.title}", accepts: ${analysis.accepts.join(', ')}, ${params} ${params === 1 ? 'param' : 'params'})`);
  }
  for (const exporter of manifest.contributes.exporters ?? []) {
    const opts = Object.keys(exporter.options ?? {}).length;
    lines.push(`  exporter: ${exporter.id} ("${exporter.title}", ${exporter.fileExtension}, ${opts} ${opts === 1 ? 'option' : 'options'})`);
  }
  for (const preset of manifest.contributes.presets ?? []) {
    lines.push(`  preset: ${preset.id} ("${preset.name}")`);
  }
  for (const mode of manifest.contributes.modes ?? []) {
    lines.push(`  mode: ${mode.id} ("${mode.name}", preset: ${mode.preset})`);
  }
  return lines.join('\n');
}

function runCli(args: readonly string[]): void {
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    const text = [
      'Usage: node plugin-sdk/test-kit.mjs <plugin.js> [<plugin2.js> ...]',
      'Checks each plugin manifest with Mergen Scope rules and prints its declarations.',
      'Warning: runs plugin code in Node node:vm, which is not a security boundary.',
      'Do not run untrusted plugins with this tool.',
    ].join('\n');
    console.log(text);
    if (args.length === 0) process.exitCode = 1;
    return;
  }
  for (const file of args) {
    try {
      const manifest = loadPlugin(file);
      console.log(formatManifestSummary(manifest));
    } catch (error) {
      const reason = error instanceof Error && error.message ? error.message : String(error);
      console.error(`${file}: ${reason}`);
      process.exitCode = 1;
    }
  }
}

const isMain = process.argv[1] !== undefined
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  runCli(process.argv.slice(2));
}
