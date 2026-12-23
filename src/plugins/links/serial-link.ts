import { inspectPluginTypedArray } from '../../domain/plugin-data-fields';
import { makeSerialLink } from '../../domain/plugin-serial';
import type { DeviceTransport, MessageLink, SerialLink } from '../../types/plugin';

type SerialTransport = Extract<DeviceTransport, { readonly kind: 'serial' }>;

/** The parts of the Web Serial API this file uses. TypeScript's DOM types do not have it. */
export interface WebSerialPort {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  getInfo(): SerialLink['info'];
  open(options: { readonly baudRate: number; readonly bufferSize?: number }): Promise<void>;
  close(): Promise<void>;
}

interface WebSerial {
  getPorts(): Promise<WebSerialPort[]>;
  requestPort(options: { readonly filters?: readonly SerialLink['info'][] }): Promise<WebSerialPort>;
}

/** The port the user chose for one device card, so Reconnect does not ask again. */
export interface SerialChoice {
  port?: WebSerialPort;
}

/** The user closed the browser's list of ports. */
export class PortNotChosen extends Error {}

const OPEN_TIMEOUT_MS = 8_000;
const RECEIVE_TIMEOUT_MS = 60_000;
const BUFFER_BYTES = 64 * 1024;
/** What a plugin may leave unread. A device that sends on its own reaches it only while nothing reads. */
export const MAX_UNREAD_BYTES = 8 * 1024 * 1024;
const MAX_ERRORS_IN_A_ROW = 100;

const LOST = 'The USB device was disconnected.';
const NO_SERIAL = 'This browser cannot open USB serial ports. Use Chrome, Edge or Firefox on a computer.';
const BUSY = 'Could not open the port. Close other programs that use it, such as a serial monitor, and connect again.';
const UNREAD = 'Serial data was lost because the plugin did not read it in time.';
const DAMAGED = 'Serial data was damaged or lost on the way.';

const rawLinks = new WeakMap<SerialLink, MessageLink>();

/** The raw bytes behind a link from `openSerialLink`, for a plugin in its own worker. */
export function rawSerialLink(link: SerialLink): MessageLink | undefined {
  return rawLinks.get(link);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : '';
}

async function choosePort(serial: WebSerial, match: SerialTransport['match'], choice: SerialChoice): Promise<WebSerialPort> {
  if (choice.port) {
    // A device that was plugged in again can be a new object.
    const allowed = await serial.getPorts();
    if (allowed.includes(choice.port)) return choice.port;
    const { usbVendorId, usbProductId } = choice.port.getInfo();
    const same = allowed.filter((port) => {
      const info = port.getInfo();
      return usbVendorId !== undefined && info.usbVendorId === usbVendorId && info.usbProductId === usbProductId;
    });
    if (same.length === 1 && same[0]) return same[0];
  }
  try {
    return await serial.requestPort(match?.length ? { filters: match } : {});
  } catch (error) {
    if (errorName(error) === 'NotFoundError') throw new PortNotChosen('No USB serial port was chosen.');
    throw new Error('The browser did not allow USB serial ports here.');
  }
}

async function openPort(port: WebSerialPort, baudRate: number): Promise<void> {
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const opening = port.open({ baudRate, bufferSize: BUFFER_BYTES });
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { late = true; reject(new Error(BUSY)); }, OPEN_TIMEOUT_MS);
  });
  opening.then(() => { if (late) void port.close().catch(() => undefined); }, () => undefined);
  try {
    await Promise.race([opening, timeout]);
  } catch (error) {
    throw new Error(errorName(error) === 'InvalidStateError' ? 'Another device card already uses this port.' : BUSY);
  } finally {
    clearTimeout(timer);
  }
}

/** Ask the user for a port, open it and pass its bytes on. Must start from a click: the browser's list needs one. */
export async function openSerialLink(
  { baudRate, match }: SerialTransport,
  onLost: (reason: string) => void,
  signal: AbortSignal,
  choice: SerialChoice = {},
): Promise<{ link: SerialLink; close(): Promise<void> }> {
  signal.throwIfAborted();
  const serial = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { readonly serial?: WebSerial }).serial;
  if (!serial) throw new Error(NO_SERIAL);
  const port = await choosePort(serial, match, choice);
  signal.throwIfAborted();
  await openPort(port, baudRate);
  choice.port = port;

  const { writable } = port;
  if (!port.readable || !writable) {
    await port.close().catch(() => undefined);
    throw new Error(BUSY);
  }
  const writer = writable.getWriter();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let closed: Error | undefined;
  let chunks: Uint8Array[] = [];
  let unread = 0;
  /** Told once to the plugin, before the bytes that came after it. */
  let problem: Error | undefined;
  let receiver: { resolve(bytes: Uint8Array): void; reject(error: Error): void; readonly timer: ReturnType<typeof setTimeout> } | undefined;

  function settle(): void {
    if (!receiver || (!closed && !problem && unread === 0)) return;
    const { resolve, reject, timer } = receiver;
    receiver = undefined;
    clearTimeout(timer);
    if (closed || problem) {
      reject(closed ?? problem ?? new Error(LOST));
      problem = undefined;
      return;
    }
    const bytes = new Uint8Array(unread);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    chunks = [];
    unread = 0;
    resolve(bytes);
  }

  function report(text: string): void {
    chunks = [];
    unread = 0;
    problem = new Error(text);
    settle();
  }

  function lose(): void {
    if (closed) return;
    closed = new Error(LOST);
    settle();
    onLost(LOST);
  }

  const readLoop = (async () => {
    let errors = 0;
    // After a damaged byte the port offers a new stream. A lost device offers none.
    while (!closed && port.readable && errors < MAX_ERRORS_IN_A_ROW) {
      reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done || closed) break;
          errors = 0;
          if (unread + value.length > MAX_UNREAD_BYTES) report(UNREAD);
          chunks.push(value);
          unread += value.length;
          settle();
        }
        break;
      } catch {
        errors += 1;
        if (port.readable) report(DAMAGED);
      } finally {
        reader.releaseLock();
      }
    }
    lose();
  })();

  const raw: MessageLink = {
    async send(message) {
      if (closed) throw closed;
      if (inspectPluginTypedArray(message)?.tag !== 'Uint8Array') throw new Error('Serial data must be a Uint8Array.');
      try {
        await writer.write(message as Uint8Array);
      } catch {
        throw closed ?? new Error(LOST);
      }
    },
    receive({ timeoutMs = RECEIVE_TIMEOUT_MS } = {}) {
      return new Promise<Uint8Array>((resolve, reject) => {
        if (receiver) {
          reject(new Error('Another serial read is still waiting.'));
          return;
        }
        const timer = setTimeout(() => {
          receiver = undefined;
          resolve(new Uint8Array(0));
        }, timeoutMs);
        receiver = { resolve, reject, timer };
        settle();
      });
    },
  };

  const link = makeSerialLink({
    send: (bytes) => raw.send(bytes),
    receive: (timeoutMs) => raw.receive({ timeoutMs }) as Promise<Uint8Array>,
  }, port.getInfo());
  rawLinks.set(link, raw);

  return {
    link,
    async close() {
      closed ??= new Error('The serial port was closed.');
      settle();
      // The port closes only after both streams are free.
      await reader?.cancel().catch(() => undefined);
      await readLoop;
      await writer.abort().catch(() => undefined);
      writer.releaseLock();
      await port.close().catch(() => undefined);
    },
  };
}
