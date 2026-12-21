import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_QUEUED_BYTES, MAX_SEND_BUFFER_BYTES, openWebSocketLink, utf8ByteLength,
} from '../../src/plugins/links/websocket-link';

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static sockets: FakeSocket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  binaryType = 'blob';
  readonly send = vi.fn();
  readonly close = vi.fn(() => {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  });

  constructor(readonly url: string) {
    super();
    FakeSocket.sockets.push(this);
  }

  open() {
    this.readyState = FakeSocket.OPEN;
    this.dispatchEvent(new Event('open'));
  }

  receive(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

function begin(binary = false) {
  const controller = new AbortController();
  const lost = vi.fn();
  const opening = openWebSocketLink(8765, lost, controller.signal, binary);
  const socket = FakeSocket.sockets.at(-1);
  if (!socket) throw new Error('Expected a socket');
  return { controller, lost, opening, socket };
}

async function connected(binary = false) {
  const state = begin(binary);
  state.socket.open();
  return { ...state, ...await state.opening };
}

describe('loopback WebSocket link', () => {
  beforeEach(() => {
    FakeSocket.sockets = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens the fixed loopback URL, sends JSON, and delivers both queued and pending messages in order', async () => {
    const { socket, link, lost, close } = await connected();
    expect(socket.url).toBe('ws://127.0.0.1:8765/');
    await link.send({ tune: 3 });
    expect(socket.send).toHaveBeenCalledWith('{"tune":3}');
    socket.receive('null');
    socket.receive('[1,2]');
    await expect(link.receive()).resolves.toBeNull();
    await expect(link.receive()).resolves.toEqual([1, 2]);
    const first = link.receive();
    const second = link.receive();
    socket.receive('true');
    socket.receive('3');
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(3);
    const pending = expect(link.receive()).rejects.toThrow('The WebSocket was closed.');
    await close();
    await close();
    await pending;
    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(lost).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects invalid ports and pre-aborted signals before making a socket', async () => {
    const controller = new AbortController();
    await expect(openWebSocketLink(65_536, vi.fn(), controller.signal)).rejects.toThrow('Invalid loopback');
    controller.abort();
    await expect(openWebSocketLink(8765, vi.fn(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeSocket.sockets).toHaveLength(0);
  });

  it('cancels a connecting socket immediately without reporting a loss', async () => {
    const { controller, opening, socket, lost } = begin();
    const assertion = expect(opening).rejects.toThrow('Connection cancelled.');
    controller.abort();
    expect(socket.close).toHaveBeenCalledOnce();
    await assertion;
    expect(lost).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['timeout', 'error', 'close'])('reports the same connection failure on %s before opening', async (event) => {
    const { opening, socket, lost } = begin();
    const assertion = expect(opening).rejects.toThrow('Nothing answered on 127.0.0.1:8765. Start the program this plugin talks to, then connect again.');
    if (event === 'timeout') {
      await vi.advanceTimersByTimeAsync(4_999);
      expect(socket.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    } else socket.dispatchEvent(new Event(event));
    await assertion;
    expect(socket.close).toHaveBeenCalledOnce();
    expect(lost).not.toHaveBeenCalled();
  });

  it('times out receives independently and keeps the link open', async () => {
    const { link, socket, close } = await connected();
    const short = expect(link.receive({ timeoutMs: 5 })).rejects.toThrow('Timed out waiting');
    const normal = expect(link.receive()).rejects.toThrow('Timed out waiting');
    await vi.advanceTimersByTimeAsync(5);
    await short;
    await vi.advanceTimersByTimeAsync(29_994);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await normal;
    const next = link.receive();
    socket.receive('42');
    await expect(next).resolves.toBe(42);
    await close();
  });

  it.each(['close', 'error'])('fails pending receives and reports a single loss on %s after opening', async (event) => {
    const { socket, controller, link, lost } = await connected();
    const pending = expect(link.receive()).rejects.toThrow('The connection to 127.0.0.1:8765 was lost.');
    controller.abort();
    expect(socket.close).not.toHaveBeenCalled();
    socket.dispatchEvent(new Event(event));
    socket.dispatchEvent(new Event('close'));
    await pending;
    await expect(link.receive()).rejects.toThrow('was lost.');
    expect(lost).toHaveBeenCalledExactlyOnceWith('The connection to 127.0.0.1:8765 was lost.');
  });

  it.each([
    { data: () => new ArrayBuffer(1), reason: 'binary message' },
    { data: () => '{', reason: 'invalid JSON' },
    { data: () => '"' + 'é'.repeat(8 * 1024 * 1024) + '"', reason: 'exceeded 16 MiB' },
  ])('closes on a frame with $reason', async ({ data, reason }) => {
    const { socket, link, lost } = await connected();
    const pending = expect(link.receive()).rejects.toThrow(reason);
    socket.receive(data());
    await pending;
    expect(lost).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('accepts 100 queued messages and closes on the next unconsumed message', async () => {
    const { socket, link, lost } = await connected();
    for (let index = 0; index < 100; index++) socket.receive(String(index));
    expect(lost).not.toHaveBeenCalled();
    await expect(link.receive()).resolves.toBe(0);
    socket.receive('100');
    socket.receive('101');
    await expect(link.receive()).rejects.toThrow('More than 100 WebSocket messages were waiting.');
    expect(lost).toHaveBeenCalledOnce();
  });

  it('refuses oversized outbound JSON before the socket sends it', async () => {
    const { socket, link, lost } = await connected();
    await expect(link.send('a'.repeat(16 * 1024 * 1024))).rejects.toThrow('exceeded 16 MiB');
    expect(socket.send).not.toHaveBeenCalled();
    expect(lost).toHaveBeenCalledOnce();
  });

  it('keeps binary and JSON in order and sends only the requested Uint8Array slice', async () => {
    const { socket, link, close } = await connected(true);
    expect(socket.binaryType).toBe('arraybuffer');
    const first = link.receive();
    const bytes = Uint8Array.of(7, 8, 9);
    socket.receive('{"samples":3}');
    socket.receive(bytes.buffer);
    socket.receive('true');
    await expect(first).resolves.toEqual({ samples: 3 });
    await expect(link.receive()).resolves.toEqual(bytes);
    await expect(link.receive()).resolves.toBe(true);
    await link.send(bytes.subarray(1, 2));
    expect(socket.send).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(8));
    await close();
  });

  it('refuses undeclared outbound binary and non-byte views without sending or closing', async () => {
    const { socket, link, lost, close } = await connected();
    await expect(link.send(Uint8Array.of(1))).rejects.toThrow('require binary: true');
    await expect(link.send(new DataView(new ArrayBuffer(4)))).rejects.toThrow('must be a Uint8Array');
    expect(socket.send).not.toHaveBeenCalled();
    expect(lost).not.toHaveBeenCalled();
    await close();
  });

  it('counts empty binary frames against the 100-message limit', async () => {
    const { socket, link, lost } = await connected(true);
    for (let index = 0; index < 100; index++) socket.receive(new ArrayBuffer(0));
    expect(lost).not.toHaveBeenCalled();
    socket.receive('null');
    await expect(link.receive()).rejects.toThrow('More than 100 WebSocket messages');
  });

  it('counts binary and JSON together at the 64 MiB queue boundary', async () => {
    const { socket, link, lost } = await connected(true);
    const full = new ArrayBuffer(MAX_SEND_BUFFER_BYTES);
    for (let index = 0; index < 4; index++) socket.receive(full);
    expect(lost).not.toHaveBeenCalled();
    await expect(link.receive()).resolves.toHaveProperty('byteLength', MAX_SEND_BUFFER_BYTES);
    socket.receive(full);
    socket.receive('0');
    expect(lost).toHaveBeenCalledOnce();
    await expect(link.receive()).rejects.toThrow('More than 64 MiB');
  });

  it('enforces binary frame and send-buffer byte limits at the boundary', async () => {
    const incoming = await connected(true);
    const wait = expect(incoming.link.receive()).rejects.toThrow('exceeded 16 MiB');
    incoming.socket.receive(new ArrayBuffer(MAX_SEND_BUFFER_BYTES + 1));
    await wait;
    const outgoing = await connected(true);
    await outgoing.link.send(new Uint8Array(MAX_SEND_BUFFER_BYTES));
    await expect(outgoing.link.send(new Uint8Array(MAX_SEND_BUFFER_BYTES + 1))).rejects.toThrow('exceeded 16 MiB');
    expect(outgoing.socket.send).toHaveBeenCalledTimes(1);
    const buffered = await connected(true);
    buffered.socket.bufferedAmount = MAX_SEND_BUFFER_BYTES - 1;
    await buffered.link.send(Uint8Array.of(1));
    await expect(buffered.link.send(Uint8Array.of(1, 2))).rejects.toThrow('More than 16 MiB');
    expect(buffered.socket.send).toHaveBeenCalledTimes(1);
  });

  describe('memory bounds', () => {
    const MiB = 1024 * 1024;
    // 'é' is two bytes in UTF-8, so these frames are 14 MiB + 2 bytes but only 7 Mi characters long.
    const frame = (index: number) => `"${index}${'é'.repeat(7 * MiB - 1)}"`;

    it('counts UTF-8 bytes, including surrogate pairs and lone surrogates', () => {
      expect(utf8ByteLength('abc')).toBe(3);
      expect(utf8ByteLength('é')).toBe(2);
      expect(utf8ByteLength('€')).toBe(3);
      expect(utf8ByteLength('😀')).toBe(4);
      expect(utf8ByteLength('\ud800x')).toBe(4);
      const sample = 'aé€😀\udc00z';
      expect(utf8ByteLength(sample)).toBe(new TextEncoder().encode(sample).byteLength);
    });

    it('closes when queued text passes 64 MiB before the message-count limit', async () => {
      expect(MAX_QUEUED_BYTES).toBe(64 * MiB);
      const { socket, link, lost } = await connected();
      for (let index = 0; index < 4; index++) socket.receive(frame(index));
      expect(lost).not.toHaveBeenCalled();
      socket.receive(frame(4));
      expect(lost).toHaveBeenCalledExactlyOnceWith(
        'More than 64 MiB of WebSocket messages were waiting. The plugin is not reading replies.',
      );
      await expect(link.receive()).rejects.toThrow('More than 64 MiB');
      expect(socket.close).toHaveBeenCalledOnce();
    });

    it('releases queued bytes as messages are consumed and keeps FIFO order', async () => {
      const { socket, link, lost, close } = await connected();
      for (let index = 0; index < 4; index++) socket.receive(frame(index));
      const first = await link.receive();
      const second = await link.receive();
      socket.receive(frame(4));
      socket.receive(frame(5));
      expect(lost).not.toHaveBeenCalled();
      const rest = [await link.receive(), await link.receive(), await link.receive(), await link.receive()];
      expect([first, second, ...rest].map((value) => String(value).charAt(0))).toEqual(['0', '1', '2', '3', '4', '5']);
      await close();
    });

    it('applies the per-message limit to UTF-8 bytes of four-byte characters', async () => {
      const ok = await connected();
      const atLimit = `"${'😀'.repeat(4 * MiB - 1)}"`;
      ok.socket.receive(atLimit);
      await expect(ok.link.receive()).resolves.toHaveLength(2 * (4 * MiB - 1));
      expect(ok.lost).not.toHaveBeenCalled();
      await ok.close();
      const over = await connected();
      over.socket.receive(`"${'😀'.repeat(4 * MiB)}"`);
      expect(over.lost).toHaveBeenCalledExactlyOnceWith('A WebSocket message exceeded 16 MiB.');
    });

    it('rejects queued messages on disconnect and reports one loss', async () => {
      const { socket, link, lost } = await connected();
      socket.receive('1');
      socket.receive(frame(2));
      socket.dispatchEvent(new Event('close'));
      await expect(link.receive()).rejects.toThrow('was lost.');
      expect(lost).toHaveBeenCalledOnce();
    });

    it('rejects pending receivers when closed by the host and never reports a loss', async () => {
      const { socket, link, lost, close } = await connected();
      socket.receive(frame(0));
      await link.receive();
      const waiting = [link.receive(), link.receive()];
      const assertions = waiting.map((pending) => expect(pending).rejects.toThrow('The WebSocket was closed.'));
      await close();
      await Promise.all(assertions);
      expect(lost).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('carries a maximum 4-port, 20,001-point sweep and queues several of them', async () => {
      const points = 20_001;
      const series = (seed: number) => Array.from({ length: points }, (_, i) => Math.sin(seed + i * 0.001) * 0.987654321012345);
      const s: Record<string, { re: number[]; im: number[] }> = {};
      for (let r = 1; r <= 4; r++) for (let c = 1; c <= 4; c++) s[`S${r}${c}`] = { re: series(r * 10 + c), im: series(c * 10 + r) };
      const freqHz = Array.from({ length: points }, (_, i) => 1e6 + i * 299_950.123456789);
      const text = JSON.stringify({ id: 7, result: { z0: 50, freqHz, s } });
      const bytes = utf8ByteLength(text);
      expect(bytes).toBeGreaterThan(12 * MiB);
      expect(bytes).toBeLessThan(16 * MiB);
      const { socket, link, lost, close } = await connected();
      socket.receive(text);
      socket.receive(text);
      socket.receive(text);
      expect(lost).not.toHaveBeenCalled();
      const reply = await link.receive() as { result: { freqHz: number[] } };
      expect(reply.result.freqHz).toHaveLength(points);
      await close();
    });

    it('fails clearly when the bridge stops reading and outgoing data piles up', async () => {
      expect(MAX_SEND_BUFFER_BYTES).toBe(16 * MiB);
      const { socket, link, lost } = await connected();
      socket.bufferedAmount = 16 * MiB - 8;
      await link.send({ ok: 1 });
      expect(socket.send).toHaveBeenCalledTimes(1);
      await expect(link.send('more than eight bytes')).rejects.toThrow(
        'More than 16 MiB were waiting to be sent to 127.0.0.1:8765. The bridge is not reading messages.',
      );
      expect(socket.send).toHaveBeenCalledTimes(1);
      expect(lost).toHaveBeenCalledOnce();
    });
  });
});
