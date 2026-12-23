import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSerialLink } from '../../src/domain/plugin-serial';
import { MAX_UNREAD_BYTES, PortNotChosen, openSerialLink, rawSerialLink } from '../../src/plugins/links/serial-link';
import type { SerialChoice, WebSerialPort } from '../../src/plugins/links/serial-link';

const bytes = (text: string) => new TextEncoder().encode(text);

function pipe() {
  const waiting: { resolve(value: Uint8Array): void; reject(error: Error): void }[] = [];
  const send = vi.fn(async (_bytes: Uint8Array) => undefined);
  const receive = vi.fn((_timeoutMs: number) => new Promise<Uint8Array>((resolve, reject) => { waiting.push({ resolve, reject }); }));
  return {
    link: makeSerialLink({ send, receive }, {}), send, receive,
    async give(data: string | Uint8Array | Error) {
      await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0), { interval: 1 });
      const next = waiting.shift();
      if (data instanceof Error) next?.reject(data);
      else next?.resolve(typeof data === 'string' ? bytes(data) : data);
    },
  };
}

describe('serial lines and blocks', () => {
  it('reads lines, prompts and blocks however the bytes are split', async () => {
    const { link, give } = pipe();
    const line = link.readLine();
    await give('ver');
    await give('sion\r');
    await give('\n1.2\nch');
    expect(await line).toBe('version');
    expect(await link.readLine()).toBe('1.2');
    const reply = link.readUntil('ch> ');
    await give('ch');
    await give('> ');
    expect(await reply).toBe('ch');
    const block = link.readBytes(5000);
    await give(Uint8Array.from({ length: 4999 }, (_, i) => i));
    await give(Uint8Array.of(7, 10));
    const read = await block;
    expect(read).toHaveLength(5000);
    expect([read[0], read[4998], read[4999]]).toEqual([0, 4998 & 255, 7]);
    expect(await link.readLine()).toBe('');
  });

  it('keeps bytes that arrive after a read gave up', async () => {
    const { link, give, receive } = pipe();
    await expect(link.readLine({ timeoutMs: 5 })).rejects.toThrow('The device did not answer within 5 ms.');
    const stop = new AbortController();
    const stopped = link.readLine({ signal: stop.signal });
    stop.abort();
    await expect(stopped).rejects.toThrow('Serial read stopped.');
    await expect(link.readLine({ signal: stop.signal })).rejects.toThrow('Serial read stopped.');
    expect(receive).toHaveBeenCalledTimes(1);
    const next = link.readLine();
    await give('late\n');
    expect(await next).toBe('late');
  });

  it('refuses wrong arguments and a second read at the same time', async () => {
    const { link, give, send } = pipe();
    await expect(link.readUntil('')).rejects.toThrow('must not be empty');
    for (const timeoutMs of [0, NaN, 600_001]) await expect(link.readLine({ timeoutMs })).rejects.toThrow('from 1 to 600000');
    for (const length of [0, 1.5, 17 * 1024 * 1024]) await expect(link.readBytes(length)).rejects.toThrow('1 to 16777216');
    await expect(link.write(5 as unknown as string)).rejects.toThrow('text or a Uint8Array');
    const first = link.readLine();
    await expect(link.readLine()).rejects.toThrow('Another serial read');
    await expect(link.clear()).rejects.toThrow('Another serial read');
    await give('x\n');
    await first;
    await link.write('id\n');
    await link.write(Uint8Array.of(1, 2));
    expect(send.mock.calls.map(([data]) => [...data])).toEqual([[105, 100, 10], [1, 2]]);
  });

  it('clears old data, one report of lost bytes, but not a lost port', async () => {
    const { link, give } = pipe();
    const cleared = link.clear({ quietMs: 200 });
    await give('boot text');
    await give(new Error('damaged'));
    await give('more');
    await cleared;
    const next = link.readLine();
    await give('ok\n');
    expect(await next).toBe('ok');
    const gone = link.clear({ quietMs: 200 });
    await give(new Error('gone'));
    await give(new Error('gone'));
    await expect(gone).rejects.toThrow('gone');
  });

  it('gives a failure to one read and then goes on', async () => {
    const { link, give } = pipe();
    const read = link.readLine();
    await give(new Error('damaged'));
    await expect(read).rejects.toThrow('damaged');
    const next = link.readLine();
    await give('fine\n');
    expect(await next).toBe('fine');
  });
});

/** A port with streams like Chrome's: an error ends one stream, and `readable` then gives the next. */
function fakePort(info = { usbVendorId: 0x303a, usbProductId: 0x1001 }) {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const stream = () => new ReadableStream<Uint8Array>({ start(next) { controller = next; } });
  const written: string[] = [];
  let readable: ReadableStream<Uint8Array> | null = null;
  const open = vi.fn(async () => { readable = stream(); });
  const close = vi.fn(async () => {
    if (readable?.locked || port.writable?.locked) throw new Error('A stream is still locked.');
    readable = null;
  });
  const port = {
    get readable() { return readable; },
    writable: new WritableStream<Uint8Array>({ write(chunk) { written.push(new TextDecoder().decode(chunk)); } }),
    getInfo: () => info,
    open, close,
  } satisfies WebSerialPort;
  return {
    port, written,
    push: (data: string | Uint8Array) => controller.enqueue(typeof data === 'string' ? bytes(data) : data),
    damage: () => { const old = controller; readable = stream(); old.error(new DOMException('Framing', 'FramingError')); },
    unplug: () => { readable = null; controller.error(new DOMException('Lost', 'NetworkError')); },
  };
}

function useSerial(ports: readonly WebSerialPort[], requestPort = vi.fn(async (_options: unknown) => ports[0])) {
  vi.stubGlobal('navigator', { serial: { getPorts: async () => ports, requestPort } });
  return requestPort;
}

const transport = { kind: 'serial', baudRate: 115200, match: [{ usbVendorId: 0x303a }] } as const;

describe('USB serial port', () => {
  const signal = new AbortController().signal;
  beforeEach(() => { vi.stubGlobal('navigator', {}); });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('asks for a matching port, talks to it and frees it again', async () => {
    const usb = fakePort();
    const requestPort = useSerial([usb.port]);
    const lost = vi.fn();
    const { link, close } = await openSerialLink(transport, lost, signal);
    expect(requestPort).toHaveBeenCalledWith({ filters: [{ usbVendorId: 0x303a }] });
    expect(usb.port.open).toHaveBeenCalledWith({ baudRate: 115200, bufferSize: 65536 });
    expect(link.info).toEqual({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    await link.write('id\n');
    usb.push('ESP');
    usb.push('32\r\n');
    expect(await link.readLine()).toBe('ESP32');
    expect(usb.written).toEqual(['id\n']);
    await close();
    expect(usb.port.close).toHaveBeenCalledOnce();
    await expect(usb.port.close.mock.results[0]?.value).resolves.toBeUndefined();
    await expect(link.readLine()).rejects.toThrow('closed');
    expect(lost).not.toHaveBeenCalled();
  });

  it('lists every port without a match and reports each way of not opening one', async () => {
    await expect(openSerialLink(transport, vi.fn(), signal)).rejects.toThrow('Use Chrome, Edge or Firefox');
    const usb = fakePort();
    const requestPort = useSerial([usb.port]);
    const open = () => openSerialLink({ kind: 'serial', baudRate: 9600 }, vi.fn(), signal);
    requestPort.mockRejectedValueOnce(new DOMException('closed', 'NotFoundError'));
    await expect(open()).rejects.toBeInstanceOf(PortNotChosen);
    expect(requestPort).toHaveBeenLastCalledWith({});
    requestPort.mockRejectedValueOnce(new DOMException('no', 'SecurityError'));
    await expect(open()).rejects.toThrow('did not allow');
    usb.port.open.mockRejectedValueOnce(new DOMException('busy', 'NetworkError'));
    await expect(open()).rejects.toThrow('Close other programs');
    usb.port.open.mockRejectedValueOnce(new DOMException('open', 'InvalidStateError'));
    await expect(open()).rejects.toThrow('Another device card already uses this port.');
    vi.useFakeTimers();
    usb.port.open.mockReturnValueOnce(new Promise(() => {}));
    const slow = expect(open()).rejects.toThrow('Could not open the port');
    await vi.advanceTimersByTimeAsync(8_000);
    await slow;
  });

  it('does not open a port that was chosen after Cancel', async () => {
    const usb = fakePort();
    let choose: (port: WebSerialPort) => void = () => undefined;
    useSerial([usb.port], vi.fn(() => new Promise<WebSerialPort>((resolve) => { choose = resolve; })));
    const cancel = new AbortController();
    const opening = openSerialLink(transport, vi.fn(), cancel.signal);
    cancel.abort();
    choose(usb.port);
    await expect(opening).rejects.toThrow();
    expect(usb.port.open).not.toHaveBeenCalled();
  });

  it('reconnects to the chosen device without asking, unless it is not clear which one that is', async () => {
    const first = fakePort();
    const choice: SerialChoice = {};
    const requestPort = useSerial([first.port]);
    await (await openSerialLink(transport, vi.fn(), signal, choice)).close();
    await (await openSerialLink(transport, vi.fn(), signal, choice)).close();
    const again = fakePort();
    useSerial([fakePort({ usbVendorId: 1, usbProductId: 2 }).port, again.port], requestPort);
    await (await openSerialLink(transport, vi.fn(), signal, choice)).close();
    expect(again.port.open).toHaveBeenCalledOnce();
    expect(requestPort).toHaveBeenCalledTimes(1);
    useSerial([fakePort().port, fakePort().port], requestPort);
    requestPort.mockResolvedValueOnce(fakePort().port);
    await (await openSerialLink(transport, vi.fn(), signal, choice)).close();
    expect(requestPort).toHaveBeenCalledTimes(2);
  });

  it('goes on after damaged bytes, reports a pulled cable once and still closes', async () => {
    const usb = fakePort();
    useSerial([usb.port]);
    const lost = vi.fn();
    const { link, close } = await openSerialLink(transport, lost, signal);
    const damaged = link.readLine();
    usb.damage();
    await expect(damaged).rejects.toThrow('damaged or lost');
    const next = link.readLine();
    usb.push('good\n');
    expect(await next).toBe('good');
    const read = link.readLine();
    usb.unplug();
    await expect(read).rejects.toThrow('The USB device was disconnected.');
    await expect(link.write('x')).rejects.toThrow('disconnected');
    expect(lost).toHaveBeenCalledExactlyOnceWith('The USB device was disconnected.');
    await close();
    expect(usb.port.close).toHaveBeenCalledOnce();
  });

  it('drops data nobody reads instead of filling the memory, and says so', async () => {
    const usb = fakePort();
    useSerial([usb.port]);
    const { link, close } = await openSerialLink(transport, vi.fn(), signal);
    usb.push(new Uint8Array(MAX_UNREAD_BYTES));
    usb.push('new\n');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    await expect(link.readLine()).rejects.toThrow('did not read it in time');
    expect(await link.readLine()).toBe('new');
    await close();
  });

  it('takes only bytes from a plugin worker and lets one of its requests wait', async () => {
    const usb = fakePort();
    useSerial([usb.port]);
    const { link, close } = await openSerialLink(transport, vi.fn(), signal);
    const raw = rawSerialLink(link);
    await expect(raw?.send({ op: 'read' })).rejects.toThrow('must be a Uint8Array');
    expect(await raw?.receive({ timeoutMs: 5 })).toHaveLength(0);
    const waiting = raw?.receive({ timeoutMs: 1000 });
    await expect(raw?.receive({ timeoutMs: 5 })).rejects.toThrow('still waiting');
    usb.push('a');
    expect(await waiting).toEqual(bytes('a'));
    await close();
  });
});
