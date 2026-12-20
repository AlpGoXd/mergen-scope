import type { MessageLink } from '../../types/plugin';

const CONNECT_TIMEOUT_MS = 5_000;
const RECEIVE_TIMEOUT_MS = 30_000;
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const MAX_WAITING_MESSAGES = 100;

interface Receiver {
  timer: ReturnType<typeof setTimeout>;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export function openWebSocketLink(
  port: number,
  onLost: (reason: string) => void,
  signal: AbortSignal,
): Promise<{ link: MessageLink; close(): Promise<void> }> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return Promise.reject(new Error('Invalid loopback WebSocket port.'));
  }

  const address = `127.0.0.1:${port}`;
  const noAnswer = `Nothing answered on ${address}. Start the program this plugin talks to, then connect again.`;
  const lost = `The connection to ${address} was lost.`;
  const encoder = new TextEncoder();
  const oversized = (text: string) =>
    text.length > MAX_MESSAGE_BYTES || encoder.encode(text).byteLength > MAX_MESSAGE_BYTES;

  return new Promise((resolve, reject) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(`ws://${address}/`);
    } catch {
      reject(new Error(noAnswer));
      return;
    }

    const messages: unknown[] = [];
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
      if (typeof event.data !== 'string') {
        finish(new Error('The WebSocket sent a binary message. Only JSON text is supported.'));
        return;
      }
      if (oversized(event.data)) {
        finish(new Error('A WebSocket message exceeded 16 MiB.'));
        return;
      }
      let data: unknown;
      try {
        data = JSON.parse(event.data);
      } catch {
        finish(new Error('The WebSocket sent invalid JSON.'));
        return;
      }
      const waiter = receivers.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(data);
      } else if (messages.length >= MAX_WAITING_MESSAGES) {
        finish(new Error('More than 100 WebSocket messages were waiting.'));
      } else {
        messages.push(data);
      }
    }

    const link: MessageLink = {
      async send(message) {
        if (closed) throw closed;
        let text: string | undefined;
        try {
          text = JSON.stringify(message);
        } catch {
          // Some JavaScript values cannot be represented as JSON.
        }
        if (text === undefined || oversized(text)) {
          const error = new Error(text === undefined
            ? 'A WebSocket message could not be encoded as JSON.'
            : 'A WebSocket message exceeded 16 MiB.');
          finish(error);
          throw error;
        }
        try {
          if (socket.readyState !== WebSocket.OPEN) throw new Error(lost);
          socket.send(text);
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
        if (messages.length > 0) return messages.shift();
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
