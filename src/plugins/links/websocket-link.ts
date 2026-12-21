import type { MessageLink } from '../../types/plugin';
import { inspectPluginTypedArray } from '../../domain/plugin-data-fields';

const CONNECT_TIMEOUT_MS = 5_000;
const RECEIVE_TIMEOUT_MS = 30_000;
const MiB = 1024 * 1024;
/** One message. The largest valid reading (4 ports, 16 S-parameters, 20,001 points) is about 13 MiB of JSON. */
const MAX_MESSAGE_BYTES = 16 * MiB;
const MAX_WAITING_MESSAGES = 100;
/**
 * All waiting incoming messages together, counted in bytes: four maximum-size
 * readings. A bridge answers each request once, so more than that means the plugin stopped reading.
 */
export const MAX_QUEUED_BYTES = 64 * MiB;
/** Outgoing data the browser may hold for a bridge that does not read (WebSocket.bufferedAmount). */
export const MAX_SEND_BUFFER_BYTES = 16 * MiB;

/** UTF-8 length of a string without encoding it; a lone surrogate counts as U+FFFD (3 bytes). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

interface Waiting {
  readonly data: unknown;
  readonly bytes: number;
}

interface Receiver {
  timer: ReturnType<typeof setTimeout>;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export function openWebSocketLink(
  port: number,
  onLost: (reason: string) => void,
  signal: AbortSignal,
  binary = false,
): Promise<{ link: MessageLink; close(): Promise<void> }> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return Promise.reject(new Error('Invalid loopback WebSocket port.'));
  }

  const address = `127.0.0.1:${port}`;
  const noAnswer = `Nothing answered on ${address}. Start the program this plugin talks to, then connect again.`;
  const lost = `The connection to ${address} was lost.`;
  // Each UTF-16 unit is at least one UTF-8 byte, so the length check avoids counting huge strings.
  const textBytes = (text: string) => text.length > MAX_MESSAGE_BYTES ? MAX_MESSAGE_BYTES + 1 : utf8ByteLength(text);

  return new Promise((resolve, reject) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(`ws://${address}/`);
      socket.binaryType = 'arraybuffer';
    } catch {
      reject(new Error(noAnswer));
      return;
    }

    const messages: Waiting[] = [];
    let queuedBytes = 0;
    const receivers: Receiver[] = [];
    let opened = false;
    let closed: Error | undefined;
    const connectTimer = setTimeout(() => finish(new Error(noAnswer)), CONNECT_TIMEOUT_MS);

    function finish(error: Error, reportLoss = true): void {
      if (closed) return;
      closed = error;
      clearTimeout(connectTimer);
      signal.removeEventListener('abort', onAbort);
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('close', onDisconnect);
      socket.removeEventListener('error', onDisconnect);
      socket.removeEventListener('message', onMessage);
      messages.length = 0;
      queuedBytes = 0;
      for (const waiter of receivers.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      socket.close();
      if (!opened) reject(error);
      else if (reportLoss) onLost(error.message);
    }

    function onAbort(): void {
      finish(new Error('Connection cancelled.'), false);
    }

    function onDisconnect(): void {
      finish(new Error(opened ? lost : noAnswer));
    }

    function onMessage(event: MessageEvent<unknown>): void {
      if (closed || !opened) return;
      const raw = event.data;
      if (typeof raw !== 'string' && (!binary || !(raw instanceof ArrayBuffer))) {
        finish(new Error('The WebSocket sent a binary message. Only JSON text is supported.'));
        return;
      }
      const bytes = typeof raw === 'string' ? textBytes(raw) : raw.byteLength;
      if (bytes > MAX_MESSAGE_BYTES) {
        finish(new Error('A WebSocket message exceeded 16 MiB.'));
        return;
      }
      if (receivers.length === 0) {
        // Refuse before parsing, so an unread flood never holds a parsed copy as well.
        if (messages.length >= MAX_WAITING_MESSAGES) {
          finish(new Error('More than 100 WebSocket messages were waiting.'));
          return;
        }
        if (queuedBytes + bytes > MAX_QUEUED_BYTES) {
          finish(new Error('More than 64 MiB of WebSocket messages were waiting. The plugin is not reading replies.'));
          return;
        }
      }
      let data: unknown;
      try {
        data = typeof raw === 'string' ? JSON.parse(raw) : new Uint8Array(raw);
      } catch {
        finish(new Error('The WebSocket sent invalid JSON.'));
        return;
      }
      const waiter = receivers.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(data);
      } else {
        messages.push({ data, bytes });
        queuedBytes += bytes;
      }
    }

    const link: MessageLink = {
      async send(message) {
        if (closed) throw closed;
        let frame: string | Uint8Array<ArrayBuffer> | undefined;
        let bytes = 0;
        if (ArrayBuffer.isView(message)) {
          const view = inspectPluginTypedArray(message);
          if (view?.tag !== 'Uint8Array') throw new Error('WebSocket binary messages must be a Uint8Array.');
          if (!binary) throw new Error('Binary WebSocket messages require binary: true in the transport.');
          frame = message as Uint8Array<ArrayBuffer>;
          bytes = view.bytes;
        } else {
          try {
            frame = JSON.stringify(message);
          } catch {
            // Some JavaScript values cannot be represented as JSON.
          }
          if (typeof frame === 'string') bytes = textBytes(frame);
        }
        if (frame === undefined || bytes > MAX_MESSAGE_BYTES) {
          const error = new Error(frame === undefined
            ? 'A WebSocket message could not be encoded as JSON.'
            : 'A WebSocket message exceeded 16 MiB.');
          finish(error);
          throw error;
        }
        if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount + bytes > MAX_SEND_BUFFER_BYTES) {
          const error = new Error(
            `More than 16 MiB were waiting to be sent to ${address}. The bridge is not reading messages.`,
          );
          finish(error);
          throw error;
        }
        try {
          if (socket.readyState !== WebSocket.OPEN) throw new Error(lost);
          socket.send(frame);
        } catch {
          const error = new Error(lost);
          finish(error);
          throw error;
        }
      },
      async receive({ timeoutMs = RECEIVE_TIMEOUT_MS } = {}) {
        if (closed) throw closed;
        if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647) {
          throw new Error('Invalid WebSocket receive timeout.');
        }
        const next = messages.shift();
        if (next) {
          queuedBytes -= next.bytes;
          return next.data;
        }
        return new Promise((resolveMessage, rejectMessage) => {
          const waiter: Receiver = {
            resolve: resolveMessage,
            reject: rejectMessage,
            timer: setTimeout(() => {
              const index = receivers.indexOf(waiter);
              if (index < 0) return;
              receivers.splice(index, 1);
              rejectMessage(new Error('Timed out waiting for a WebSocket message.'));
            }, timeoutMs),
          };
          receivers.push(waiter);
        });
      },
    };

    function onOpen(): void {
      opened = true;
      clearTimeout(connectTimer);
      // The runner closes the session before closing an open link.
      signal.removeEventListener('abort', onAbort);
      resolve({ link, close: async () => finish(new Error('The WebSocket was closed.'), false) });
    }

    socket.addEventListener('open', onOpen, { once: true });
    socket.addEventListener('close', onDisconnect);
    socket.addEventListener('error', onDisconnect);
    socket.addEventListener('message', onMessage);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}
