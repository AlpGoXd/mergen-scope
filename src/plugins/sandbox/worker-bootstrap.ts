import {
  APP_VERSION, MAX_EXPORT_BYTES, MAX_PROGRESS_TEXT, PLUGIN_CONTRIBUTION_LIMITS, PLUGIN_FEATURES, PROGRESS_INTERVAL_MS,
  DEVICE_PANEL_WIRE_BYTES, DEVICE_SETTINGS_WIRE_BYTES, DEVICE_UPDATE_INTERVAL_MS,
  makeDeviceUpdateLimit, makePluginVersionChecks, makeUtf8Fits,
} from '../../domain/plugin-api';
import { makeTypedArrayInspector } from '../../domain/plugin-data-fields';
import { makeDeviceSettingsCopy } from '../../domain/plugin-form';
import { makeSerialLink } from '../../domain/plugin-serial';
import type { DeviceContext, DeviceSession, FormValue, FormValues, MessageLink, PluginContext, SerialLink } from '../../types/plugin';
import {
  ANALYSIS_WIRE_BYTES, EXPORT_WIRE_BYTES, MAX_ERROR_LENGTH, MAX_LINK_REQUESTS, MAX_LOG_LENGTH, MAX_MESSAGE_BYTES,
  MAX_READOUT_BYTES, READING_WIRE_BYTES, TRACE_WIRE_NODES, makeWireCopy,
} from './protocol';
import type { HostMessage, HostRequest, WorkerMessage } from './protocol';

// This function is serialized into a classic worker. Its only dependencies are the parameters.
// Plugin source follows the initializer at global scope, outside the closure holding the port.
function workerBootstrap(
  copy: ReturnType<typeof makeWireCopy>,
  errorLimit: number,
  logLimit: number,
  linkLimit: number,
  copyReadouts: ReturnType<typeof makeWireCopy>,
  copySettings: ReturnType<typeof makeDeviceSettingsCopy>,
  copyPanel: ReturnType<typeof makeWireCopy>,
  copyPanelField: ReturnType<typeof makeWireCopy>,
  withinDeviceUpdateLimit: ReturnType<typeof makeDeviceUpdateLimit>,
  copyBinary: ReturnType<typeof makeWireCopy>,
  maxMessageBytes: number,
  copyReading: ReturnType<typeof makeWireCopy>,
  copyAnalysis: ReturnType<typeof makeWireCopy>,
  copyExport: ReturnType<typeof makeWireCopy>,
  appVersion: string,
  versionError: ReturnType<typeof makePluginVersionChecks>['versionError'],
  features: readonly string[],
  limits: typeof PLUGIN_CONTRIBUTION_LIMITS,
  progressTextLimit: number,
  progressInterval: number,
  maxExportBytes: number,
  utf8Fits: ReturnType<typeof makeUtf8Fits>,
  inspectTypedArray: ReturnType<typeof makeTypedArrayInspector>,
  openSerial: typeof makeSerialLink,
): () => void {
  'use strict';
  const { apply } = Reflect;
  const { create, defineProperty, freeze, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, keys, prototype } = Object;
  const WasAbortController = AbortController;
  const getSignal = getOwnPropertyDescriptor(AbortController.prototype, 'signal')?.get;
  const iterator: typeof Symbol.iterator = Symbol.iterator;
  const now = performance.now.bind(performance);
  const isFinite = Number.isFinite;
  const { addEventListener } = EventTarget.prototype;
  const stopEvent = Event.prototype.stopImmediatePropagation;
  const getPorts = getOwnPropertyDescriptor(MessageEvent.prototype, 'ports')?.get;
  const getData = getOwnPropertyDescriptor(MessageEvent.prototype, 'data')?.get;
  const post = MessagePort.prototype.postMessage;
  const startPort = MessagePort.prototype.start;
  const abort = AbortController.prototype.abort;
  const slice = String.prototype.slice;
  const isArray = Array.isArray;
  const isView = ArrayBuffer.isView;
  const WasError = Error;
  const WasPromise = Promise;
  const controller = new AbortController();
  const signal = controller.signal;

  const functions = create(null) as Record<string, Record<string, { target: object; run: CallableFunction; detect?: CallableFunction }>>;
  let activeCall: { readonly id: number; at: number; partialAt: number; readonly reading: boolean; readonly controller?: AbortController } | undefined;
  let manifest: unknown;
  let invalid: unknown;
  let calls = 0;
  let sealed = false;
  let session: DeviceSession | undefined;
  let binary = false;
  let closed = false;
  // Only the call into check(): a read may overlap an asynchronous check.
  let callingCheck = false;
  let warnedCheck = false;
  let warnedRate = false;
  let warnedPartial = false;
  let send: ((message: WorkerMessage, transfer?: Iterable<ArrayBuffer>) => void) | undefined;
  let nextLinkId = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const getPending = pending.get.bind(pending);
  const setPending = pending.set.bind(pending);
  const deletePending = pending.delete.bind(pending);

  function errorText(error: unknown): string {
    try {
      const message = error instanceof WasError ? error.message : error;
      if (typeof message === 'string' && message.length > 0) return apply(slice, message, [0, errorLimit]);
    } catch { /* A thrown value can itself be untrusted. */ }
    return 'Plugin worker failed.';
  }

  function fatal(error: unknown): void {
    if (send) send({ type: 'fatal', text: errorText(error) });
    else invalid = error;
  }

  function field(value: object, key: PropertyKey): unknown {
    const descriptor = getOwnPropertyDescriptor(value, key);
    if (!descriptor) return undefined;
    if (!hasOwn(descriptor, 'value')) throw new WasError('Plugin declaration cannot contain accessors.');
    return descriptor.value as unknown;
  }

  function record(value: unknown): value is object {
    if (typeof value !== 'object' || value === null || isArray(value)) return false;
    const proto: unknown = getPrototypeOf(value);
    return proto === null || proto === prototype;
  }

  function project(value: object, fields: readonly string[]): Record<string, unknown> {
    const clean = create(null) as Record<string, unknown>;
    for (let i = 0; i < fields.length; i += 1) {
      const key = fields[i];
      if (key !== undefined) clean[key] = field(value, key);
    }
    return clean;
  }

  function projectPanel(value: unknown, copyField?: ReturnType<typeof makeWireCopy>): unknown {
    if (!record(value)) return value;
    const fields = keys(value);
    if (fields.length > 40) throw new WasError('Device panel may contain at most 40 fields.');
    const projected = create(null) as Record<string, unknown>;
    for (let i = 0; i < fields.length; i += 1) {
      const id = fields[i];
      if (id === undefined) continue;
      try {
        const raw = field(value, id);
        if (!record(raw)) {
          if (copyField) throw new WasError('Field must be an object.');
          projected[id] = raw;
          continue;
        }
        const kind = field(raw, 'kind');
        const common = ['kind', 'title', 'help', 'shownWhen', 'step', 'marker'];
        let extras: readonly string[] = [];
        switch (kind) {
          case 'number': extras = ['defaultValue', 'min', 'max', 'integer', 'unit']; break;
          case 'frequency': extras = ['defaultValue', 'min', 'max']; break;
          case 'choice': extras = ['defaultValue', 'options']; break;
          case 'boolean': extras = ['defaultValue']; break;
          case 'readout': extras = ['unit']; break;
          case 'action': extras = ['danger']; break;
          case 'text': extras = ['defaultValue', 'maxLength']; break;
        }
        const data = { ...project(raw, common), ...project(raw, extras) };
        if (record(data.shownWhen)) data.shownWhen = project(data.shownWhen, ['field', 'values']);
        projected[id] = copyField ? copyField(data) : data;
      } catch (error) {
        throw new WasError(`Invalid device panel field "${apply(slice, id, [0, 64])}": ${errorText(error)}`);
      }
    }
    return projected;
  }

  function projectContribution(raw: object, kind: Exclude<keyof typeof limits, 'presets' | 'modes'>, id: string, table: typeof functions[string]): unknown {
    let method: string;
    let data: Record<string, unknown>;
    let detect: unknown;
    switch (kind) {
      case 'devices':
        method = 'connect';
        data = project(raw, ['name', 'note', 'transport', 'panel', 'readTimeoutMs']);
        if (record(data.transport)) data.transport = project(data.transport, ['kind', 'defaultPort', 'binary', 'baudRate', 'match']);
        data.panel = projectPanel(data.panel);
        break;
      case 'parsers':
        method = 'parse';
        data = project(raw, ['name', 'extensions']);
        detect = field(raw, 'detect');
        if (detect !== undefined && typeof detect !== 'function') throw new WasError('Detect must be a function.');
        if (detect !== undefined) data.detect = true;
        break;
      case 'analyses':
        method = 'compute';
        data = project(raw, ['title', 'description', 'accepts', 'secondTrace', 'params']);
        if (record(data.secondTrace)) data.secondTrace = project(data.secondTrace, ['title']);
        data.params = projectPanel(data.params);
        break;
      case 'exporters':
        method = 'export';
        data = project(raw, ['title', 'fileExtension', 'options']);
        data.options = projectPanel(data.options);
        break;
    }
    const run = field(raw, method);
    if (typeof run !== 'function') throw new WasError(`Plugin must provide ${method}().`);
    table[id] = { target: raw, run, ...(typeof detect === 'function' ? { detect } : {}) };
    data.id = id;
    return copy(data);
  }

  function register(value: unknown): void {
    calls += 1;
    if (calls !== 1 || sealed) {
      fatal('Plugin must call definePlugin exactly once, synchronously.');
      return;
    }
    try {
      if (!record(value)) throw new WasError('Plugin definition must be an object.');
      const apiVersion = field(value, 'apiVersion');
      if (apiVersion !== 1) throw new WasError('This plugin needs a newer Mergen Scope.');
      const minAppVersion = field(value, 'minAppVersion');
      const incompatible = versionError(apiVersion, minAppVersion);
      if (incompatible) throw new WasError(incompatible);
      if (hasOwn(value, 'permissions')) throw new WasError('Plugin permissions are not supported yet.');
      const contributes = field(value, 'contributes');
      if (!record(contributes)) throw new WasError('Plugin contributions must be an object.');
      const contributionKeys = keys(contributes);
      const projected = create(null) as Record<string, unknown>;
      for (let i = 0; i < contributionKeys.length; i += 1) {
        const key = contributionKeys[i];
        if (key !== 'devices' && key !== 'parsers' && key !== 'analyses' && key !== 'exporters' && key !== 'presets' && key !== 'modes') {
          throw new WasError(`Unsupported plugin contribution "${apply(slice, key ?? '', [0, 120])}".`);
        }
        const entries = field(contributes, key);
        if (entries === undefined) continue;
        const length = isArray(entries) ? field(entries, 'length') : undefined;
        if (!isArray(entries) || typeof length !== 'number' || length > limits[key]) {
          throw new WasError(`A plugin may contribute at most ${limits[key]} ${key} in an array.`);
        }
        const list: unknown[] = [];
        const table = create(null) as typeof functions[string];
        functions[key] = table;
        for (let j = 0; j < length; j += 1) {
          const entry = field(entries, j);
          const id = record(entry) ? field(entry, 'id') : undefined;
          let item: unknown = { id };
          if (record(entry) && typeof id === 'string') {
            try {
              item = key === 'presets' || key === 'modes' ? copyPanel(entry, true) : projectContribution(entry, key, id, table);
            } catch (error) {
              const kind = key === 'devices' ? 'Device' : key === 'parsers' ? 'Parser'
                : key === 'analyses' ? 'Analysis' : key === 'exporters' ? 'Exporter' : key === 'presets' ? 'Preset' : 'Mode';
              throw new WasError(`${kind} "${apply(slice, id, [0, 64])}": ${errorText(error)}`);
            }
          }
          const descriptor = create(null) as PropertyDescriptor;
          descriptor.value = item;
          descriptor.enumerable = true;
          defineProperty(list, j, descriptor);
        }
        projected[key] = list;
      }
      const rawSettings = field(value, 'settings');
      const projectedSettings = rawSettings === undefined ? undefined : projectPanel(rawSettings);
      manifest = copy({
        ...project(value, ['id', 'name', 'version', 'author', 'description']),
        apiVersion,
        minAppVersion,
        ...(projectedSettings !== undefined ? { settings: projectedSettings } : {}),
        contributes: projected,
      });
    } catch (error) {
      invalid = error ?? new WasError('Invalid plugin declaration.');
    }
  }

  defineProperty(globalThis, 'definePlugin', { value: register });

  function invokeLink(request: { op: 'send'; value: unknown } | { op: 'receive'; timeoutMs?: number }): Promise<unknown> {
    return new WasPromise((resolve, reject) => {
      // Reject locally as well as enforcing the independent host limit.
      if (!send || linkRequests >= linkLimit) {
        reject(new WasError('Too many pending plugin link requests.'));
        return;
      }
      const id = ++nextLinkId;
      if (request.op === 'send' && isView(request.value)) {
        const view = inspectTypedArray(request.value);
        if (view?.tag !== 'Uint8Array') throw new WasError('WebSocket binary messages must be a Uint8Array.');
        if (!binary) throw new WasError('Binary WebSocket messages require binary: true in the transport.');
        if (view.bytes > maxMessageBytes) throw new WasError('A WebSocket message exceeded 16 MiB.');
        let buffer: ArrayBuffer | undefined;
        const value = copyBinary(request.value, false, (copied) => { buffer = copied; });
        send({ type: 'link', id, op: 'send', value }, {
          [iterator]() {
            return {
              next() {
                const value = buffer;
                buffer = undefined;
                return value === undefined ? { done: true, value } : { done: false, value };
              },
            };
          },
        });
      } else {
        const message: WorkerMessage = request.op === 'send'
          ? { type: 'link', id, op: 'send', value: copy(request.value, true) }
          : { type: 'link', id, ...request };
        send(message);
      }
      setPending(id, { resolve, reject });
      linkRequests += 1;
    });
  }

  let linkRequests = 0;
  const link: MessageLink = {
    async send(value) { await invokeLink({ op: 'send', value }); },
    receive(options) {
      const timeout = options?.timeoutMs;
      if (timeout !== undefined && typeof timeout !== 'number') {
        return new WasPromise((_resolve, reject) => reject(new WasError('Invalid plugin receive timeout.')));
      }
      return invokeLink({ op: 'receive', timeoutMs: timeout });
    },
  };

  function freezeSettings(raw: FormValues | undefined): FormValues {
    const out: Record<string, FormValue> = {};
    if (record(raw)) {
      const ids = keys(raw);
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i];
        if (id === undefined || id === '__proto__' || id === 'constructor' || id === 'prototype') continue;
        const val = field(raw, id);
        if (typeof val === 'boolean' || (typeof val === 'number' && isFinite(val)) || typeof val === 'string') {
          out[id] = val;
        }
      }
    }
    return freeze(out);
  }

  function setupContext(callSignal: AbortSignal, pluginSettings?: FormValues, requestId?: number): PluginContext {
    const settings = freezeSettings(pluginSettings);
    return {
      appVersion, signal: callSignal, settings,
      has(feature) {
        if (typeof feature !== 'string') return false;
        for (let i = 0; i < features.length; i += 1) if (features[i] === feature) return true;
        return false;
      },
      log(text) {
        if (typeof text === 'string') send?.({ type: 'log', text: apply(slice, text, [0, logLimit]) });
      },
      setProgress(fraction, text) {
        const call = activeCall;
        if (!call || (requestId !== undefined && requestId !== call.id)) return;
        if (fraction !== null && (typeof fraction !== 'number' || !isFinite(fraction) || fraction < 0 || fraction > 1)) return;
        if (text !== undefined && (typeof text !== 'string' || text.length > progressTextLimit)) return;
        const time = now();
        if (time - call.at < progressInterval) return;
        call.at = time;
        send?.({ type: 'progress', id: call.id, fraction, text });
      },
    };
  }

  /** Send a message whose arrays move to the host instead of being copied again. */
  function sendMoved(build: (move: (buffer: ArrayBuffer) => void) => WorkerMessage): void {
    const buffers = create(null) as Record<number, ArrayBuffer>;
    let count = 0;
    const transfer: Iterable<ArrayBuffer> = {
      [iterator]() {
        let i = 0;
        return {
          next() {
            const buffer = buffers[i++];
            return buffer === undefined ? { done: true, value: undefined } : { value: buffer, done: false };
          },
        };
      },
    };
    const message = build((buffer) => { buffers[count++] = buffer; });
    send?.(message, count ? transfer : undefined);
  }

  function deviceUpdate(type: 'settings' | 'panel', raw: unknown, log: PluginContext['log']): void {
    if (closed) return;
    if (callingCheck) {
      if (!warnedCheck) log('Ignored device settings or panel updates during check.');
      warnedCheck = true;
      return;
    }
    if (!withinDeviceUpdateLimit()) {
      if (!warnedRate) log('Ignored device updates sent too often.');
      warnedRate = true;
      return;
    }
    try {
      if (type === 'panel' && !record(raw)) throw new WasError('Device panel must be an object.');
      let rejected = '';
      const values = type === 'settings'
        ? copySettings(raw, (id) => { rejected += ` "${id}"`; })
        : copyPanel(projectPanel(raw, copyPanelField));
      if (rejected) log(`Ignored invalid device settings:${rejected}.`);
      send?.({ type, values });
    } catch (error) {
      log(`Ignored device ${type} update: ${errorText(error)}`);
    }
  }

  async function call(request: HostRequest, callSignal: AbortSignal): Promise<unknown> {
    if (request.op === 'ping') return undefined;
    if (invalid !== undefined) throw invalid;
    if (!sealed || calls !== 1 || !manifest) throw new WasError('Plugin must call definePlugin exactly once, synchronously.');

    if (request.op === 'manifest') return manifest;
    if (request.op === 'detect' || request.op === 'parse' || request.op === 'compute' || request.op === 'export') {
      const kind = request.op === 'compute' ? 'analyses' : request.op === 'export' ? 'exporters' : 'parsers';
      const entry = functions[kind]?.[request.contributionId];
      if (!entry) throw new WasError('Plugin no longer defines this contribution.');
      const ctx = setupContext(callSignal, request.pluginSettings, request.id);
      if (request.op === 'detect') return entry.detect ? apply(entry.detect, entry.target, [request.input, ctx]) : true;
      const args = request.op === 'parse' ? [request.input, ctx] : [request.input, request.settings, ctx];
      return apply(entry.run, entry.target, args);
    }
    if (request.op === 'connect') {
      const device = functions.devices?.[request.deviceId];
      if (!device) throw new WasError('Plugin no longer defines the installed device.');
      const context = setupContext(signal, request.pluginSettings);
      binary = request.binary === true;
      const serial = request.serial && openSerial({
        async send(value) { await invokeLink({ op: 'send', value }); },
        async receive(timeoutMs) { return await invokeLink({ op: 'receive', timeoutMs }) as Uint8Array; },
      }, request.serial);
      const ctx: DeviceContext<null | MessageLink | SerialLink> = {
        ...context,
        link: serial ?? (request.withLink ? link : null),
        setSettings(values) { deviceUpdate('settings', values, context.log); },
        setPanel(panel) { deviceUpdate('panel', panel, context.log); },
        onFailure(reason) {
          fatal(typeof reason === 'string' && reason.length > 0 ? reason : 'The device plugin reported a failure.');
        },
        // Copied with a small budget here; the host validates keys and values against the panel.
        setReadouts(values) {
          let copied: unknown;
          try {
            copied = copyReadouts(values);
          } catch (error) {
            // Same outcome as a value the host refuses: a log line, no failure.
            send?.({ type: 'log', text: apply(slice, `Ignored readout update: ${errorText(error)}`, [0, logLimit]) });
            return;
          }
          send?.({ type: 'readouts', values: copied });
        },
        setPartialReading(reading, endX) {
          const call = activeCall;
          if (!call?.reading || callingCheck || closed) return;
          const time = now();
          if (time - call.partialAt < progressInterval) return;
          call.partialAt = time;
          try {
            sendMoved((move) => ({
              type: 'partial', id: call.id, value: copyReading(reading, false, move),
              endX: typeof endX === 'number' && isFinite(endX) ? endX : undefined,
            }));
          } catch (error) {
            if (!warnedPartial) context.log(`Ignored partial reading: ${errorText(error)}`);
            warnedPartial = true;
          }
        },
      };
      session = await apply(device.run, device.target, [ctx]) as DeviceSession;
      if (!session || typeof session.identify !== 'function' || typeof session.read !== 'function'
        || typeof session.close !== 'function' || (session.check !== undefined && typeof session.check !== 'function')
        || (session.action !== undefined && typeof session.action !== 'function')) {
        throw new WasError('Plugin returned an invalid device session.');
      }
      return { panel: projectPanel(session.panel), check: session.check !== undefined, action: session.action !== undefined };
    }

    if (!session) throw new WasError('Plugin session is not connected.');
    switch (request.op) {
      case 'identify': return session.identify();
      case 'check':
        callingCheck = true;
        try {
          return session.check?.(request.settings) ?? null;
        } finally {
          callingCheck = false;
        }
      case 'read': return session.read(request.settings, { signal: callSignal });
      case 'action': await session.action?.(request.actionId, request.settings); return undefined;
      case 'close': closed = true; await session.close(); return undefined;
    }
  }

  function receive(event: MessageEvent<HostMessage>): void {
    if (!getData) return;
    const message = apply(getData, event, []) as HostMessage;
    if (message.type === 'abort') {
      closed = true;
      apply(abort, controller, []);
      if (activeCall?.controller) apply(abort, activeCall.controller, []);
    } else if (message.type === 'stop') {
      if (activeCall?.id === message.id && activeCall.controller) apply(abort, activeCall.controller, []);
    } else if (message.type === 'link-result') {
      const request = getPending(message.id);
      if (!request) return;
      deletePending(message.id);
      linkRequests -= 1;
      if (message.ok) request.resolve(message.value);
      else request.reject(new WasError(message.error));
    } else if (message.type === 'call') {
      void (async () => {
        try {
          const op = message.op;
          const local = op === 'detect' || op === 'parse' || op === 'compute' || op === 'export' || op === 'read' ? new WasAbortController() : undefined;
          if (local || op === 'action') {
            activeCall = { id: message.id, at: -Infinity, partialAt: -Infinity, reading: op === 'read', controller: local };
          }
          const callSignal = local && getSignal ? apply(getSignal, local, []) as AbortSignal : signal;
          const result = await call(message, callSignal);
          if (op === 'detect' && typeof result !== 'boolean') throw new WasError('Parser detection must return true or false.');
          if (op === 'export') {
            const data = record(result) ? field(result, 'data') : undefined;
            if (typeof data === 'string') {
              if (!utf8Fits(data, maxExportBytes)) throw new WasError('Export data exceeds 64 MiB.');
            } else {
              const view = inspectTypedArray(data);
              if (view?.tag !== 'Uint8Array') throw new WasError('Export data must be text or a Uint8Array.');
              if (view.bytes > maxExportBytes) throw new WasError('Export data exceeds 64 MiB.');
            }
          }
          const resultCopy = op === 'read' || op === 'parse' ? copyReading : op === 'compute' ? copyAnalysis
            : op === 'export' ? copyExport : copy;
          sendMoved((move) => ({
            type: 'result', id: message.id, ok: true,
            value: op === 'check' && typeof result === 'string'
              ? apply(slice, result, [0, errorLimit]) as string : resultCopy(result, false, move),
          }));
        } catch (error) {
          send?.({ type: 'result', id: message.id, ok: false, error: errorText(error) });
        } finally {
          if (activeCall?.id === message.id) activeCall = undefined;
        }
      })();
    }
  }

  apply(addEventListener, globalThis, ['message', (event: MessageEvent) => {
    if (!event.isTrusted || send || !getPorts || !getData) return;
    const data: unknown = apply(getData, event, []);
    if (data !== 'mergen-port') return;
    // The first capture handler consumes the transfer before any plugin listener can see it.
    apply(stopEvent, event, []);
    const ports = apply(getPorts, event, []) as readonly MessagePort[];
    const port = ports[0];
    if (!port) return;
    send = (message, transfer) => apply(post, port, transfer ? [message, transfer] : [message]);
    apply(addEventListener, port, ['message', receive]);
    apply(startPort, port, []);
  }, true]);
  apply(addEventListener, globalThis, ['error', (event: ErrorEvent) => {
    fatal(event.message || 'Plugin script failed.');
  }]);
  apply(addEventListener, globalThis, ['unhandledrejection', (event: PromiseRejectionEvent) => {
    fatal(event.reason);
  }]);

  return () => { sealed = true; };
}

export function makeWorkerSource(source: string): string {
  return `"use strict";
const __mergenSealDefinition = (() => {
  const inspect = (${makeTypedArrayInspector.toString()})();
  const makeCopy = (${makeWireCopy.toString()});
  return (${workerBootstrap.toString()})(
    makeCopy(${MAX_MESSAGE_BYTES}, inspect), ${MAX_ERROR_LENGTH}, ${MAX_LOG_LENGTH}, ${MAX_LINK_REQUESTS},
    makeCopy(${MAX_READOUT_BYTES}, inspect),
    (${makeDeviceSettingsCopy.toString()})(${DEVICE_SETTINGS_WIRE_BYTES}),
    makeCopy(${DEVICE_PANEL_WIRE_BYTES}, inspect), makeCopy(64 * 1024, inspect),
    (${makeDeviceUpdateLimit.toString()})(${DEVICE_UPDATE_INTERVAL_MS}, 6),
    makeCopy(${MAX_MESSAGE_BYTES + 8}, inspect), ${MAX_MESSAGE_BYTES},
    makeCopy(${READING_WIRE_BYTES}, inspect, ${TRACE_WIRE_NODES}),
    makeCopy(${ANALYSIS_WIRE_BYTES}, inspect, ${TRACE_WIRE_NODES}),
    makeCopy(${EXPORT_WIRE_BYTES}, inspect),
    ${JSON.stringify(APP_VERSION)}, (${makePluginVersionChecks.toString()})(${JSON.stringify(APP_VERSION)}).versionError,
    ${JSON.stringify(PLUGIN_FEATURES)}, ${JSON.stringify(PLUGIN_CONTRIBUTION_LIMITS)},
    ${MAX_PROGRESS_TEXT}, ${PROGRESS_INTERVAL_MS}, ${MAX_EXPORT_BYTES}, (${makeUtf8Fits.toString()})(), inspect,
    (${makeSerialLink.toString()})
  );
})();
${source}
;__mergenSealDefinition();
`;
}
