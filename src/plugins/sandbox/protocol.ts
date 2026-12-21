import type { FormValues } from '../../types/plugin';

export type Operation = 'manifest' | 'connect' | 'identify' | 'check' | 'read' | 'action' | 'close' | 'ping';

export type HostRequest = { readonly type: 'call'; readonly id: number } & (
  | { readonly op: 'manifest' | 'identify' | 'close' | 'ping' }
  | { readonly op: 'connect'; readonly deviceId: string; readonly withLink: boolean }
  | { readonly op: 'check' | 'read'; readonly settings: FormValues }
  | { readonly op: 'action'; readonly actionId: string; readonly settings: FormValues }
);

export type Reply =
  | { readonly type: 'result'; readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly type: 'result'; readonly id: number; readonly ok: false; readonly error: string };

type LinkReply = Reply extends infer Result
  ? Result extends Reply ? Omit<Result, 'type'> & { readonly type: 'link-result' } : never
  : never;

export type HostMessage = HostRequest | { readonly type: 'abort' } | LinkReply;

export type WorkerMessage = Reply
  | { readonly type: 'log' | 'fatal'; readonly text: string }
  | { readonly type: 'readouts'; readonly values: unknown }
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

export function errorText(error: unknown, fallback = 'Plugin worker failed.'): string {
  const message = error instanceof Error ? error.message : error;
  return typeof message === 'string' ? message.slice(0, MAX_ERROR_LENGTH).trim() || fallback : fallback;
}

// Instantiated in both realms. Capture the intrinsics before evaluating plugin source.
export function makeWireCopy(maxBytes: number) {
  const { create, defineProperty, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, keys, prototype } = Object;
  const { isArray } = Array;
  const { isFinite } = Number;
  const WireError = Error;

  return function copy(value: unknown, json = false): unknown {
    let budget = maxBytes;
    let nodes = 700_000; // Allows all components of a maximum 4-port reading.

    function visit(input: unknown, depth: number): unknown {
      if (--nodes < 0 || depth > 40 || (budget -= 8) < 0) throw new WireError('Plugin message is too large.');
      if (input === undefined && !json) return undefined;
      if (input === null || typeof input === 'boolean') return input;
      if (typeof input === 'number' && isFinite(input)) return input;
      if (typeof input === 'string') {
        budget -= input.length * 2;
        if (budget >= 0) return input;
        throw new WireError('Plugin message is too large.');
      }
      if (typeof input !== 'object' || input === null) throw new WireError('Invalid plugin message value.');
      const array = isArray(input);
      const proto: unknown = getPrototypeOf(input);
      if (!array && proto !== null && proto !== prototype) throw new WireError('Invalid plugin message object.');
      const entries = keys(input);
      if (entries.length > nodes || (array && input.length !== entries.length)) {
        throw new WireError('Invalid plugin message size.');
      }
      const result: object = array ? [] : create(null);
      for (let i = 0; i < entries.length; i += 1) {
        const key = entries[i];
        if (key === undefined || (array && key !== `${i}`)) throw new WireError('Invalid plugin message key.');
        budget -= key.length * 2;
        const descriptor = getOwnPropertyDescriptor(input, key);
        // Avoid inherited fields and accessors on data crossing the boundary.
        if (!descriptor || !hasOwn(descriptor, 'value')) throw new WireError('Invalid plugin message field.');
        const data: unknown = descriptor.value;
        const field = create(null) as PropertyDescriptor;
        field.value = visit(data, depth + 1);
        field.enumerable = true;
        field.writable = true;
        field.configurable = true;
        defineProperty(result, key, field);
      }
      return result;
    }

    return visit(value, 0);
  };
}
