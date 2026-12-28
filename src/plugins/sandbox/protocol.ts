import { makeTypedArrayInspector } from '../../domain/plugin-data-fields';
import { MAX_EXPORT_BYTES } from '../../domain/plugin-api';
import type { AnalysisInput, ExportInput, FormValues, ParserDetectInput, ParserInput, SerialLink } from '../../types/plugin';

export type NonDeviceOperation = 'detect' | 'parse' | 'compute' | 'export';

export type HostRequest = { readonly type: 'call'; readonly id: number } & (
  | { readonly op: 'manifest' | 'identify' | 'close' | 'ping' }
  | { readonly op: 'connect'; readonly deviceId: string; readonly withLink: boolean; readonly binary?: boolean; readonly serial?: SerialLink['info']; readonly pluginSettings?: FormValues }
  | { readonly op: 'check' | 'read'; readonly settings: FormValues }
  | { readonly op: 'action'; readonly actionId: string; readonly settings: FormValues }
  | { readonly op: 'detect'; readonly contributionId: string; readonly input: ParserDetectInput; readonly pluginSettings?: FormValues }
  | { readonly op: 'parse'; readonly contributionId: string; readonly input: ParserInput; readonly pluginSettings?: FormValues }
  | { readonly op: 'compute'; readonly contributionId: string; readonly input: AnalysisInput; readonly settings: FormValues; readonly pluginSettings?: FormValues }
  | { readonly op: 'export'; readonly contributionId: string; readonly input: ExportInput; readonly settings: FormValues; readonly pluginSettings?: FormValues }
);

export type Operation = HostRequest['op'];

export type Reply =
  | { readonly type: 'result'; readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly type: 'result'; readonly id: number; readonly ok: false; readonly error: string };

type LinkReply = Reply extends infer Result
  ? Result extends Reply ? Omit<Result, 'type'> & { readonly type: 'link-result' } : never
  : never;

/** `stop` ends one read; `abort` ends everything. */
export type HostMessage = HostRequest | { readonly type: 'abort' } | { readonly type: 'stop'; readonly id: number } | LinkReply;

export type WorkerMessage = Reply
  | { readonly type: 'log' | 'fatal'; readonly text: string }
  | { readonly type: 'readouts' | 'settings' | 'panel'; readonly values: unknown }
  | { readonly type: 'progress'; readonly id: number; readonly fraction: number | null; readonly text?: string }
  | { readonly type: 'partial'; readonly id: number; readonly value: unknown; readonly endX?: number }
  | { readonly type: 'link'; readonly id: number; readonly op: 'send'; readonly value: unknown }
  | { readonly type: 'link'; readonly id: number; readonly op: 'receive'; readonly timeoutMs?: number };

export type Call = HostRequest extends infer Request
  ? Request extends HostRequest ? Omit<Request, 'type' | 'id'> : never
  : never;

export const MAX_ERROR_LENGTH = 300;
export const MAX_LOG_LENGTH = 500;
export const MAX_LINK_REQUESTS = 16;
export const MAX_LINK_TIMEOUT_MS = 600_000;
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
/** Wire budget for one readout update (40 entries of 120-character text fit easily). */
export const MAX_READOUT_BYTES = 16 * 1024;
export const STARTUP_TIMEOUT_MS = 5_000;

export const PLUGIN_CALL_TIMEOUTS = { detect: 2_000, parse: 60_000, compute: 10_000, export: 60_000 } as const;

// Two million plain array numbers also pay for their index keys. Analysis adds a table.
export const READING_WIRE_BYTES = 40 * 1024 * 1024;
export const ANALYSIS_WIRE_BYTES = 48 * 1024 * 1024;
// Wire strings are counted as UTF-16. The host enforces the actual UTF-8 download limit.
export const EXPORT_WIRE_BYTES = MAX_EXPORT_BYTES * 2 + 4096;
export const TRACE_WIRE_NODES = 2_150_000;
/** Input built by the app from its own data, so the byte budget is the real limit. */
export const INPUT_WIRE_NODES = 8_000_000;

export function errorText(error: unknown, fallback = 'Plugin worker failed.'): string {
  const message = error instanceof Error ? error.message : error;
  return typeof message === 'string' ? message.slice(0, MAX_ERROR_LENGTH).trim() || fallback : fallback;
}

// Instantiated in both realms. Capture the intrinsics before evaluating plugin source.
export function makeWireCopy(
  maxBytes: number, inspect = makeTypedArrayInspector(), maxNodes = 700_000,
) {
  const { create, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, keys, prototype, setPrototypeOf } = Object;
  const { apply } = Reflect;
  const WasFloat32Array = Float32Array;
  const WasFloat64Array = Float64Array;
  const WasUint8Array = Uint8Array;
  const typedSet = Uint8Array.prototype.set;
  const getBuffer = getOwnPropertyDescriptor(getPrototypeOf(Uint8Array.prototype) as object, 'buffer')?.get;
  const { isArray, prototype: arrayPrototype } = Array;
  const isView = ArrayBuffer.isView;
  const { isFinite } = Number;
  const WireError = Error;

  return function copy(value: unknown, json = false, transfer?: (buffer: ArrayBuffer) => void): unknown {
    let budget = maxBytes;
    let nodes = maxNodes; // The default suits link messages; readings pass TRACE_WIRE_NODES.

    function visit(input: unknown, depth: number): unknown {
      if (depth > 40 || (budget -= 8) < 0) throw new WireError('Plugin message is too large.');
      if (!json && typeof input === 'object' && input !== null) {
        const view = inspect(input);
        if (view) {
          if ((budget -= view.bytes) < 0) throw new WireError('Plugin message is too large.');
          const output = view.tag === 'Float64Array' ? new WasFloat64Array(view.length)
            : view.tag === 'Float32Array' ? new WasFloat32Array(view.length) : new WasUint8Array(view.length);
          apply(typedSet, output, [input]);
          if (transfer && getBuffer) transfer(apply(getBuffer, output, []) as ArrayBuffer);
          return output;
        }
      }
      if (--nodes < 0) throw new WireError('Plugin message is too large.');
      if (input === undefined && !json) return undefined;
      if (input === null || typeof input === 'boolean') return input;
      if (typeof input === 'number' && isFinite(input)) return input;
      if (typeof input === 'string') {
        budget -= input.length * 2;
        if (budget >= 0) return input;
        throw new WireError('Plugin message is too large.');
      }
      if (typeof input !== 'object' || input === null) throw new WireError('Invalid plugin message value.');
      if (isView(input)) throw new WireError('Invalid plugin message typed array.');
      const array = isArray(input);
      const proto: unknown = getPrototypeOf(input);
      if (!array && proto !== null && proto !== prototype) throw new WireError('Invalid plugin message object.');
      const length: unknown = array ? getOwnPropertyDescriptor(input, 'length')?.value : undefined;
      if (array && (typeof length !== 'number' || length > nodes || length * 8 > budget)) {
        throw new WireError('Invalid plugin message size.');
      }
      const entries = keys(input);
      if (entries.length > nodes || (array && length !== entries.length)) {
        throw new WireError('Invalid plugin message size.');
      }
      // An empty prototype prevents inherited setters throughout the copy. Restore
      // the captured array prototype once all indices are own properties.
      const result = (array ? setPrototypeOf([], null) : create(null)) as Record<string, unknown>;
      for (let i = 0; i < entries.length; i += 1) {
        const key = entries[i];
        if (key === undefined || (array && key !== `${i}`)
          || (!json && (key === '__proto__' || key === 'constructor' || key === 'prototype'))) {
          throw new WireError('Invalid plugin message key.');
        }
        budget -= key.length * 2;
        const descriptor = getOwnPropertyDescriptor(input, key);
        // Avoid inherited fields and accessors on data crossing the boundary.
        if (!descriptor || !hasOwn(descriptor, 'value')) throw new WireError('Invalid plugin message field.');
        result[key] = visit(descriptor.value as unknown, depth + 1);
      }
      return array ? setPrototypeOf(result, arrayPrototype) : result;
    }

    return visit(value, 0);
  };
}
