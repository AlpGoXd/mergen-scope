import type { DeviceContext, DeviceDefinition, DeviceSession, MessageLink, PluginDefinition } from '../../types/plugin';
import {
  MAX_ERROR_LENGTH, MAX_LINK_REQUESTS, MAX_LOG_LENGTH, MAX_MESSAGE_BYTES, MAX_READOUT_BYTES, makeWireCopy,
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
): () => void {
  'use strict';
  const { apply } = Reflect;
  const { create, defineProperty, getOwnPropertyDescriptor, keys } = Object;
  const { addEventListener } = EventTarget.prototype;
  const stopEvent = Event.prototype.stopImmediatePropagation;
  const getPorts = getOwnPropertyDescriptor(MessageEvent.prototype, 'ports')?.get;
  const getData = getOwnPropertyDescriptor(MessageEvent.prototype, 'data')?.get;
  const post = MessagePort.prototype.postMessage;
  const startPort = MessagePort.prototype.start;
  const abort = AbortController.prototype.abort;
  const slice = String.prototype.slice;
  const isArray = Array.isArray;
  const WasError = Error;
  const WasPromise = Promise;
  const controller = new AbortController();
  const signal = controller.signal;

  let definition: PluginDefinition | undefined;
  let manifest: unknown;
  let invalid: unknown;
  let calls = 0;
  let sealed = false;
  let session: DeviceSession | undefined;
  let send: ((message: WorkerMessage) => void) | undefined;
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

  function projectPanel(value: unknown): unknown {
    if (typeof value !== 'object' || value === null || isArray(value)) return value;
    const panel = value as Record<string, unknown>;
    const fields = keys(panel);
    if (fields.length > 40) throw new WasError('Device panel may contain at most 40 fields.');
    const projected = create(null) as Record<string, unknown>;
    for (let i = 0; i < fields.length; i += 1) {
      const id = fields[i];
      if (id === undefined) continue;
      const raw = panel[id];
      if (typeof raw !== 'object' || raw === null || isArray(raw)) {
        projected[id] = raw;
        continue;
      }
      const { kind, title, help, defaultValue, unit, min, max, step, integer, options, danger } =
        raw as Record<string, unknown>;
      const common = { kind, title, help };
      switch (kind) {
        case 'number': projected[id] = { ...common, defaultValue, unit, min, max, step, integer }; break;
        case 'frequency': projected[id] = { ...common, defaultValue, min, max }; break;
        case 'choice': projected[id] = { ...common, defaultValue, options }; break;
        case 'boolean': projected[id] = { ...common, defaultValue }; break;
        case 'readout': projected[id] = { ...common, unit }; break;
        case 'action': projected[id] = { ...common, danger }; break;
        default: projected[id] = common;
      }
    }
    return projected;
  }

  function register(value: PluginDefinition): void {
    calls += 1;
    if (calls !== 1 || sealed) {
      fatal('Plugin must call definePlugin exactly once, synchronously.');
      return;
    }
    definition = value;
    try {
      // Project the declaration before cloning. Only devices have executable members.
      const { id, name, version, apiVersion, author, description, contributes } = value;
      if (apiVersion !== 1) throw new WasError('This plugin needs a newer Mergen Scope.');
      if (contributes === null || typeof contributes !== 'object' || isArray(contributes)) {
        throw new WasError('Plugin contributions must be an object.');
      }
      const contributionKeys = keys(contributes);
        for (let i = 0; i < contributionKeys.length; i += 1) {
        const kind = contributionKeys[i];
        if (kind !== undefined && kind !== 'devices') {
          throw new WasError(`Unsupported plugin contribution "${apply(slice, kind, [0, 120])}".`);
        }
      }
      const devices = contributes.devices;
      if (!isArray(devices) || devices.length < 1 || devices.length > 8) {
        throw new WasError('A plugin must contribute 1 to 8 devices.');
      }
      const projected: unknown[] = [];
      for (let i = 0; i < devices.length; i += 1) {
        const device: DeviceDefinition | undefined = devices[i];
        if (!device || typeof device.connect !== 'function') throw new WasError('Plugin device must provide connect().');
        const { id, name, note, transport, panel, readTimeoutMs } = device;
        const cleanTransport = transport?.kind === 'websocket'
          ? { kind: transport.kind, defaultPort: transport.defaultPort }
          : { kind: transport?.kind };
        projected[i] = { id, name, note, transport: cleanTransport, panel: projectPanel(panel), readTimeoutMs };
      }
      manifest = copy({ id, name, version, apiVersion, author, description, contributes: { devices: projected } });
    } catch (error) {
      invalid = error;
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
      const message: WorkerMessage = request.op === 'send'
        ? { type: 'link', id, op: 'send', value: copy(request.value, true) }
        : { type: 'link', id, ...request };
      send(message);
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

  async function call(request: HostRequest): Promise<unknown> {
    if (request.op === 'ping') return undefined;
    if (invalid !== undefined) throw invalid;
    if (!sealed || calls !== 1 || !definition) throw new WasError('Plugin must call definePlugin exactly once, synchronously.');

    if (request.op === 'manifest') return manifest;
    if (request.op === 'connect') {
      const devices = definition.contributes.devices ?? [];
      let device: DeviceDefinition | undefined;
      for (let i = 0; i < devices.length && i < 8; i += 1) {
        if (devices[i]?.id === request.deviceId) {
          device = devices[i];
          break;
        }
      }
      if (!device) throw new WasError('Plugin no longer defines the installed device.');
      // The host chooses whether a link exists using the stored manifest.
      const ctx: DeviceContext<null | MessageLink> = {
        link: request.withLink ? link : null,
        signal,
        log(text) {
          if (typeof text === 'string') send?.({ type: 'log', text: apply(slice, text, [0, logLimit]) });
        },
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
      };
      session = await apply(device.connect, device, [ctx]) as DeviceSession;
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
      case 'check': return session.check?.(request.settings) ?? null;
      case 'read': return session.read(request.settings);
      case 'action': await session.action?.(request.actionId, request.settings); return undefined;
      case 'close': await session.close(); return undefined;
    }
  }

  function receive(event: MessageEvent<HostMessage>): void {
    if (!getData) return;
    const message = apply(getData, event, []) as HostMessage;
    if (message.type === 'abort') {
      apply(abort, controller, []);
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
          const result = await call(message);
          const value = message.op === 'check' && typeof result === 'string'
            ? apply(slice, result, [0, errorLimit]) as string
            : copy(result);
          send?.({ type: 'result', id: message.id, ok: true, value });
        } catch (error) {
          send?.({ type: 'result', id: message.id, ok: false, error: errorText(error) });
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
    send = (message) => apply(post, port, [message]);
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
const __mergenSealDefinition = (${workerBootstrap.toString()})(
  (${makeWireCopy.toString()})(${MAX_MESSAGE_BYTES}), ${MAX_ERROR_LENGTH}, ${MAX_LOG_LENGTH}, ${MAX_LINK_REQUESTS},
  (${makeWireCopy.toString()})(${MAX_READOUT_BYTES})
);
${source}
;__mergenSealDefinition();
`;
}
