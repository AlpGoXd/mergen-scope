import { DEVICE_SETTINGS_WIRE_BYTES, PROGRESS_INTERVAL_MS } from '../../domain/plugin-api';
import { validatePluginProgress } from '../../domain/plugin-results';
import type { PluginProgress } from '../../domain/plugin-results';
import { makeDeviceSettingsCopy, validateReadoutValues } from '../../domain/plugin-form';
import { isPlainRecord, validateFormSchema } from '../../domain/plugin-manifest';
import { inspectPluginTypedArray, pluginValidationError } from '../../domain/plugin-data-fields';
import type { FormSchema, FormValues, MessageLink } from '../../types/plugin';
import {
  MAX_ERROR_LENGTH, MAX_LINK_REQUESTS, MAX_LINK_TIMEOUT_MS, MAX_LOG_LENGTH, MAX_MESSAGE_BYTES,
  STARTUP_TIMEOUT_MS, errorText, makeWireCopy,
} from './protocol';
import type { Call, HostMessage, Reply } from './protocol';

type Decoded<T> = { readonly value: T };
type Decode<T> = (value: unknown) => Decoded<T> | undefined;

export const MAX_MESSAGES_PER_SECOND = 2_000;
export const MESSAGE_RATE_ERROR = 'Plugin sent more than 2000 messages in one second.';

// Also serialized into the frame to bound notifications from the default channel.
export function makeMessageRateLimit(limit: number): () => boolean {
  const arrivals = new Float64Array(limit);
  let messages = 0;
  return () => {
    const now = performance.now();
    const slot = messages % limit;
    if (messages >= limit && now - (arrivals[slot] ?? now) < 1_000) return false;
    arrivals[slot] = now;
    messages += 1;
    return true;
  };
}
const MAX_PENDING_CALLS = 128;
const copyWireValue = makeWireCopy(MAX_MESSAGE_BYTES);
const copyBinary = makeWireCopy(MAX_MESSAGE_BYTES + 8);
const copySettings = makeDeviceSettingsCopy(DEVICE_SETTINGS_WIRE_BYTES);
const encoder = new TextEncoder();

export interface PeerCallbacks {
  readonly link: MessageLink | null;
  readonly binary?: boolean;
  readonly log: (message: string) => void;
  readonly onFailure: (reason: string) => void;
  /** Structurally valid readout updates; the runner checks them against the panel. */
  readonly onReadouts?: (values: Readonly<Record<string, string | number | boolean | null>>) => void;
  readonly onProgress?: (progress: PluginProgress) => void;
  /** Points of the running read as the worker sent them. The runner limits their rate and validates them. */
  readonly onPartialReading?: (value: unknown, endX: unknown) => void;
  readonly onSettings?: (values: FormValues) => void;
  readonly onPanel?: (panel: FormSchema) => void;
}

interface PendingCall {
  readonly reading: boolean;
  progress(fraction: unknown, text: unknown): void;
  receive(reply: Reply): void;
  reject(error: Error): void;
}

export function createSandboxPeer(port: MessagePort, options: PeerCallbacks & { readonly remove: () => void }) {
  let stopped: Error | undefined;
  let closing = false;
  let nextId = 0;
  let lastLinkId = 0;
  let linkRequests = 0;
  const calls = new Map<number, PendingCall>();
  const withinRateLimit = makeMessageRateLimit(MAX_MESSAGES_PER_SECOND);

  function dispose(reason = 'Plugin sandbox closed.'): void {
    if (stopped) return;
    stopped = new Error(reason);
    port.onmessage = null;
    port.onmessageerror = null;
    port.close();
    for (const call of calls.values()) call.reject(stopped);
    calls.clear();
    options.remove();
  }

  function fail(reason: string): void {
    if (stopped) return;
    dispose(reason);
    options.onFailure(reason);
  }

  function send(message: HostMessage, transfer: Transferable[] = []): void {
    if (!stopped) port.postMessage(message, transfer);
  }

  function call<T>(
    request: Call, decode: Decode<T>, timeoutMs = STARTUP_TIMEOUT_MS, signal?: AbortSignal,
    onProgress = options.onProgress, transfer?: Transferable[],
    /** Asks the plugin to end this call soon. Unlike `signal`, the call still waits for its result. */
    stop?: AbortSignal,
  ): Promise<T> {
    if (stopped) return Promise.reject(stopped);
    if (signal?.aborted) return Promise.reject(new Error('Plugin operation cancelled.'));
    if (calls.size >= MAX_PENDING_CALLS) return Promise.reject(new Error('Too many pending plugin calls.'));
    const id = ++nextId;
    const killOnCancel = request.op === 'detect' || request.op === 'parse' || request.op === 'compute' || request.op === 'export';
    return new Promise((resolve, reject) => {
      let lastProgress = -Infinity;
      const finish = () => {
        clearTimeout(timer);
        calls.delete(id);
        signal?.removeEventListener('abort', cancel);
        stop?.removeEventListener('abort', askToStop);
      };
      const askToStop = () => { if (!closing) send({ type: 'stop', id }); };
      const timer = setTimeout(() => {
        finish();
        const reason = `Plugin ${request.op} timed out after ${timeoutMs} ms.`;
        reject(new Error(reason));
        if (killOnCancel) dispose(reason);
      }, timeoutMs);
      const pending: PendingCall = {
        reading: request.op === 'read',
        progress(fraction, text) {
          if (!onProgress || closing) return;
          const value = validatePluginProgress(fraction, text);
          const now = performance.now();
          if (!value || now - lastProgress < PROGRESS_INTERVAL_MS) return;
          lastProgress = now;
          onProgress(value);
        },
        receive(reply) {
          if (!reply.ok) {
            pending.reject(new Error(reply.error));
            return;
          }
          const invalidResult = `Plugin returned an invalid ${request.op} result.`;
          try {
            const checked = decode(reply.value);
            if (!checked) {
              pending.reject(new Error(invalidResult));
              return;
            }
            finish();
            resolve(checked.value);
          } catch (error) {
            pending.reject(new Error(errorText(`${invalidResult} ${errorText(error)}`)));
          }
        },
        reject(error) {
          finish();
          reject(error);
        },
      };
      const cancel = () => {
        const reason = 'Plugin operation cancelled.';
        pending.reject(new Error(reason));
        if (killOnCancel) {
          try {
            send({ type: 'abort' });
          } finally {
            dispose(reason);
          }
        }
      };
      calls.set(id, pending);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        send({ ...request, type: 'call', id }, transfer);
      } catch (error) {
        pending.reject(new Error(errorText(error)));
      }
      if (stop?.aborted) askToStop();
      else stop?.addEventListener('abort', askToStop, { once: true });
    });
  }

  function abort(): void {
    if (stopped || closing) return;
    closing = true;
    const error = new Error('Plugin operation cancelled.');
    for (const call of calls.values()) call.reject(error);
    send({ type: 'abort' });
  }

  async function handleLink(message: Record<string, unknown>, id: number): Promise<void> {
    // IDs increase for this port's lifetime. A replay cannot repeat a host effect.
    if (id <= lastLinkId || (message.op !== 'send' && message.op !== 'receive')) return;
    lastLinkId = id;
    const replyError = (error: unknown) => send({ type: 'link-result', id, ok: false, error: errorText(error) });
    if (!options.link) {
      replyError('This device does not have a message link.');
      return;
    }
    if (linkRequests >= MAX_LINK_REQUESTS) {
      replyError('Too many pending plugin link requests.');
      return;
    }
    linkRequests += 1;
    function checkBinary(data: ArrayBufferView): void {
      const view = inspectPluginTypedArray(data);
      if (view?.tag !== 'Uint8Array') throw new Error('WebSocket binary messages must be a Uint8Array.');
      if (!options.binary) throw new Error('Binary WebSocket messages require binary: true in the transport.');
      if (view.bytes > MAX_MESSAGE_BYTES) throw new Error('A WebSocket message exceeded 16 MiB.');
    }
    try {
      let value: unknown;
      const transfer: Transferable[] = [];
      if (message.op === 'send') {
        const data = message.value;
        if (ArrayBuffer.isView(data)) {
          // The worker transferred an independent copy. Nothing else can mutate this view.
          checkBinary(data);
          await options.link.send(data);
        } else {
          const json = copyWireValue(data, true);
          if (encoder.encode(JSON.stringify(json)).length > MAX_MESSAGE_BYTES) {
            throw new Error('Plugin link message is larger than 16 MiB.');
          }
          await options.link.send(json);
        }
      } else {
        const timeout = message.timeoutMs;
        if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isInteger(timeout)
          || timeout < 1 || timeout > MAX_LINK_TIMEOUT_MS)) {
          throw new Error('Invalid plugin receive timeout.');
        }
        const data = await options.link.receive(timeout === undefined ? undefined : { timeoutMs: timeout });
        if (stopped || (closing && calls.size === 0)) return;
        if (ArrayBuffer.isView(data)) {
          checkBinary(data);
          value = copyBinary(data, false, (buffer) => transfer.push(buffer));
        } else {
          value = copyWireValue(data, true);
        }
      }
      send({ type: 'link-result', id, ok: true, value }, transfer);
    } catch (error) {
      replyError(error);
    } finally {
      linkRequests -= 1;
    }
  }

  function recordWorkerMessage(): boolean {
    if (stopped) return false;
    if (withinRateLimit()) return true;
    fail(MESSAGE_RATE_ERROR);
    return false;
  }

  port.onmessage = (event: MessageEvent<unknown>) => {
    if (!recordWorkerMessage()) return;
    const message = event.data;
    if (!isPlainRecord(message)) return;
    if (message.type === 'fatal' && typeof message.text === 'string') {
      fail(errorText(message.text));
    } else if (message.type === 'log' && typeof message.text === 'string') {
      if (!closing) options.log(message.text.slice(0, MAX_LOG_LENGTH));
    } else if (message.type === 'readouts' && Object.hasOwn(message, 'values')) {
      if (closing) return;
      const checked = validateReadoutValues(message.values);
      if (checked.ok) options.onReadouts?.(checked.values);
      else options.log(`Ignored readout update: ${checked.reason}`);
    } else if (message.type === 'settings' && !closing && options.onSettings && Object.hasOwn(message, 'values')) {
      try {
        const checked = copySettings(message.values, (id) => options.log(`Ignored invalid device setting "${id}".`));
        options.onSettings(checked);
      } catch (error) {
        options.log(`Ignored device settings update: ${pluginValidationError(error, 'Invalid settings.')}`);
      }
    } else if (message.type === 'panel' && !closing && options.onPanel && Object.hasOwn(message, 'values')) {
      const checked = validateFormSchema(message.values);
      if (checked.ok) options.onPanel(checked.schema);
      else options.log(`Ignored device panel update: ${checked.reason}`);
    } else if (typeof message.id === 'number' && Number.isSafeInteger(message.id) && message.id > 0) {
      const { id } = message;
      if (message.type === 'result') {
        const pending = calls.get(id);
        if (!pending) return;
        if (message.ok === true && Object.hasOwn(message, 'value')) {
          pending.receive({ type: 'result', id, ok: true, value: message.value });
        } else if (message.ok === false && typeof message.error === 'string'
          && message.error.length > 0 && message.error.length <= MAX_ERROR_LENGTH) {
          pending.receive({ type: 'result', id, ok: false, error: message.error });
        }
      } else if (message.type === 'progress') {
        calls.get(id)?.progress(message.fraction, message.text);
      } else if (message.type === 'partial') {
        if (!closing && calls.get(id)?.reading) options.onPartialReading?.(message.value, message.endX);
      } else if (message.type === 'link' && (!closing || calls.size > 0)) {
        void handleLink(message, id);
      }
    }
  };
  port.onmessageerror = () => {
    if (recordWorkerMessage()) fail('Plugin worker sent an unreadable message.');
  };
  port.start();

  return { call, abort, dispose, fail, recordWorkerMessage, isIdle: () => !stopped && calls.size === 0 };
}
