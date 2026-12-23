import type { SerialLink, SerialReadOptions } from '../types/plugin';

/** The port as raw bytes. */
export interface SerialBytes {
  send(bytes: Uint8Array): Promise<void>;
  /** Everything that came in since the last call, or an empty array when nothing did in time. */
  receive(timeoutMs: number): Promise<Uint8Array>;
}

/**
 * Lines, blocks and prompts on top of raw bytes. Also serialized into the plugin worker, where it
 * saves a message to the app for every line, so it must not use anything from outside.
 */
export function makeSerialLink(port: SerialBytes, info: SerialLink['info']): SerialLink {
  const MAX_BYTES = 16 * 1024 * 1024;
  const MAX_TIMEOUT_MS = 600_000;
  const MAX_CLEAR_MS = 2_000;
  const PULL_MS = 60_000;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = new Uint8Array(4096);
  let start = 0;
  let end = 0;
  let pulling = false;
  let failure: { readonly error: unknown } | undefined;
  let reading = false;
  let wake: (() => void) | undefined;

  function append(bytes: Uint8Array): void {
    if (buffer.length - end < bytes.length) {
      const held = end - start;
      let size = buffer.length;
      while (size < held + bytes.length) size *= 2;
      const next = size === buffer.length ? buffer : new Uint8Array(size);
      next.set(buffer.subarray(start, end));
      buffer = next;
      start = 0;
      end = held;
    }
    buffer.set(bytes, end);
    end += bytes.length;
  }

  /** At most one request to the app at a time. It outlives a read that timed out, so no bytes get lost. */
  function pull(): void {
    if (pulling || failure) return;
    pulling = true;
    port.receive(PULL_MS).then((bytes) => {
      pulling = false;
      append(bytes);
      wake?.();
    }, (error: unknown) => {
      pulling = false;
      failure = { error };
      wake?.();
    });
  }

  function change(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        wake = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      wake = done;
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  function claim(): void {
    if (reading) throw new Error('Another serial read is still waiting. Read one thing at a time.');
    reading = true;
  }

  async function take<T>(find: () => T | undefined, { timeoutMs = 30_000, signal }: SerialReadOptions = {}): Promise<T> {
    if (typeof timeoutMs !== 'number' || !(timeoutMs >= 1 && timeoutMs <= MAX_TIMEOUT_MS)) {
      throw new Error('A serial read timeout must be from 1 to 600000 ms.');
    }
    claim();
    const deadline = performance.now() + timeoutMs;
    try {
      for (;;) {
        const found = find();
        if (found !== undefined) return found;
        if (failure) {
          const { error } = failure;
          failure = undefined;
          throw error;
        }
        if (end - start >= MAX_BYTES) throw new Error('The device sent 16 MiB without the expected end.');
        if (signal?.aborted) throw new Error('Serial read stopped.');
        const left = deadline - performance.now();
        if (left <= 0) throw new Error(`The device did not answer within ${timeoutMs} ms.`);
        pull();
        await change(left, signal);
      }
    } finally {
      reading = false;
    }
  }

  function readUntil(text: string, options?: SerialReadOptions): Promise<string> {
    const pattern = encoder.encode(text);
    const first = pattern[0];
    if (first === undefined) return Promise.reject(new Error('Serial text to wait for must not be empty.'));
    let checked = 0;
    return take(() => {
      const bytes = buffer.subarray(start, end);
      for (let at = bytes.indexOf(first, checked); at >= 0 && at + pattern.length <= bytes.length; at = bytes.indexOf(first, at + 1)) {
        if (!pattern.every((byte, i) => bytes[at + i] === byte)) continue;
        start += at + pattern.length;
        return decoder.decode(bytes.subarray(0, at));
      }
      checked = Math.max(0, bytes.length - pattern.length + 1);
      return undefined;
    }, options);
  }

  return {
    info,
    async write(data) {
      const bytes = typeof data === 'string' ? encoder.encode(data) : data;
      if (!(bytes instanceof Uint8Array)) throw new Error('Serial data must be text or a Uint8Array.');
      if (bytes.length > 0) await port.send(bytes);
    },
    readUntil,
    async readLine(options) {
      const line = await readUntil('\n', options);
      return line.endsWith('\r') ? line.slice(0, -1) : line;
    },
    async readBytes(length, options) {
      if (!Number.isInteger(length) || length < 1 || length > MAX_BYTES) {
        throw new Error('A serial block must have 1 to 16777216 bytes.');
      }
      return take(() => {
        if (end - start < length) return undefined;
        const bytes = buffer.slice(start, start + length);
        start += length;
        return bytes;
      }, options);
    },
    async clear({ quietMs = 50 } = {}) {
      if (typeof quietMs !== 'number' || !(quietMs >= 1 && quietMs <= MAX_CLEAR_MS)) {
        throw new Error('quietMs must be from 1 to 2000 ms.');
      }
      claim();
      const deadline = performance.now() + MAX_CLEAR_MS;
      let failures = 0;
      try {
        for (;;) {
          start = 0;
          end = 0;
          if (failure) {
            // Lost bytes are what clear() is for. A second failure means that the port is gone.
            failures += 1;
            const { error } = failure;
            failure = undefined;
            if (failures > 1) throw error;
          }
          pull();
          await change(quietMs);
          if (!failure && (end === 0 || performance.now() >= deadline)) {
            start = 0;
            end = 0;
            return;
          }
        }
      } finally {
        reading = false;
      }
    },
  };
}
