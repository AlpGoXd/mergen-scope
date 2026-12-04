import { afterEach, describe, expect, it, vi } from 'vitest';
import { canReadNanoVna, readNanoVnaSweep } from '../../src/device/nanovna';

const identity = { usbVendorId: 0x0483, usbProductId: 0x5740 };
const commands = ['version', 'info', 'frequencies', 'data 0', 'frequencies'];
const defaults = ['1.2.50', 'Board: NanoVNA-H\r\nVersion: 1.2.50 [p:101]', '27000000\r\n28000000', '-0.1 0.20\r\n3.0e-2 -0.4', '27000000\r\n28000000'];
function device(replies: (string | null | 'disconnect')[] = defaults) {
  const received: string[] = [];
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const cancel = vi.fn();
  const abort = vi.fn();
  const readable = new ReadableStream<Uint8Array>({
    start(input) { controller = input; },
    cancel,
  });
  const encoder = new TextEncoder();
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const raw = new TextDecoder().decode(chunk);
      expect(raw.endsWith('\r')).toBe(true);
      const command = raw.slice(0, -1);
      const index = received.length;
      received.push(command);
      const body = replies[index];
      if (body === null) return;
      if (body === 'disconnect') { controller?.close(); return; }
      const frame = (index === 0 ? 'ch> ' : '') + command + '\r\n' + body + '\r\nch> ';
      for (let offset = 0; offset < frame.length; offset += 3) controller?.enqueue(encoder.encode(frame.slice(offset, offset + 3)));
    },
    abort,
  });
  const port = { open: vi.fn(async () => {}), close: vi.fn(async () => {}), getInfo: vi.fn(() => identity), readable, writable };
  const requestPort = vi.fn(async () => port);
  vi.stubGlobal('navigator', { serial: { requestPort } });
  return { port, received, requestPort, cancel, abort, readable, writable };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('read a NanoVNA-H current sweep', () => {
  it('reads fragmented echo/prompt frames, checks the axis and emits only measured S11', async () => {
    const vna = device();
    expect(canReadNanoVna()).toBe(true);
    const file = await readNanoVnaSweep();
    expect(file.name).toMatch(/^NanoVNA-H-.*\.s1p$/);
    expect((await file.text()).split('\r\n').slice(-4)).toEqual(['# Hz S RI R 50', '27000000 -0.1 0.20', '28000000 3.0e-2 -0.4', '']);
    expect(vna.received).toEqual(commands);
    expect(vna.requestPort).toHaveBeenCalledWith({ filters: [identity] });
    expect(vna.port.open).toHaveBeenCalledWith({ baudRate: 115200 });
    expect(vna.cancel).toHaveBeenCalledOnce();
    expect(vna.readable.locked || vna.writable.locked).toBe(false);
    expect(vna.port.close).toHaveBeenCalledOnce();
  });

  it('handles unsupported browsers, declined selection and already-busy ports', async () => {
    vi.stubGlobal('navigator', {});
    expect(canReadNanoVna()).toBe(false);
    await expect(readNanoVnaSweep()).rejects.toThrow(/Chrome or Edge/);
    const vna = device();
    vna.requestPort.mockRejectedValueOnce(new DOMException('dismissed', 'NotFoundError'));
    await expect(readNanoVnaSweep()).rejects.toThrow(/No NanoVNA was selected/);
    vna.port.open.mockRejectedValueOnce(new DOMException('busy', 'NetworkError'));
    await expect(readNanoVnaSweep()).rejects.toThrow(/Close other VNA software/);
    expect(vna.port.close).not.toHaveBeenCalled();
    expect(vna.received).toEqual([]);
  });

  it('checks both USB identity and the reported board before requesting data', async () => {
    const vna = device(['1.2.50', 'Board: NanoVNA-H4']);
    vna.port.getInfo.mockReturnValueOnce({ usbVendorId: 0x0483, usbProductId: 0x0001 });
    await expect(readNanoVnaSweep()).rejects.toThrow(/does not match/);
    expect(vna.port.open).not.toHaveBeenCalled();
    await expect(readNanoVnaSweep()).rejects.toThrow(/did not identify/);
    expect(vna.received).toEqual(['version', 'info']);
    expect(vna.port.close).toHaveBeenCalledOnce();
  });

  it.each([
    [0, 'unrelated device', /firmware version/],
    [2, '27000000\r\n27000000', /frequency list/],
    [2, '27000000\r\n28000000garbage', /frequency list/],
    [3, '-0.5 0\r\nNaN 0', /invalid S11/],
    [3, '-0.5 0\r\n1 2 3', /invalid S11/],
    [3, '-0.5 0', /point counts differ/],
    [3, 'x'.repeat(2049), /invalid response line|supported sweep size/],
    [4, '27000000\r\n28100000', /span changed/],
  ] as const)('rejects incomplete, changed or garbled replies from query %i', async (index, invalid, message) => {
    const replies = [...defaults];
    replies[index] = invalid;
    const vna = device(replies);
    await expect(readNanoVnaSweep()).rejects.toThrow(message);
    expect(vna.readable.locked || vna.writable.locked).toBe(false);
    expect(vna.port.close).toHaveBeenCalledOnce();
  });

  it('releases the streams if the port disconnects during a reply', async () => {
    const vna = device([...defaults.slice(0, 3), 'disconnect']);
    await expect(readNanoVnaSweep()).rejects.toThrow(/disconnected/);
    expect(vna.readable.locked || vna.writable.locked).toBe(false);
    expect(vna.port.close).toHaveBeenCalledOnce();
  });

  it('cancels a pending read on timeout and releases the physical port', async () => {
    vi.useFakeTimers();
    const vna = device([null]);
    const failure = expect(readNanoVnaSweep()).rejects.toThrow(/timed out answering "version"/);
    await vi.advanceTimersByTimeAsync(8001);
    await failure;
    expect(vna.cancel).toHaveBeenCalledOnce();
    expect(vna.abort).toHaveBeenCalledOnce();
    expect(vna.readable.locked || vna.writable.locked).toBe(false);
    expect(vna.port.close).toHaveBeenCalledOnce();
  });
});
