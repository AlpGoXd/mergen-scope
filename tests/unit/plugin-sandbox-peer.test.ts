import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSandboxPeer } from '../../src/plugins/sandbox/peer';
import type { HostMessage } from '../../src/plugins/sandbox/protocol';
import type { MessageLink } from '../../src/types/plugin';

function harness(link: MessageLink | null = null) {
  const messages: HostMessage[] = [];
  const port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onmessageerror: null as (() => void) | null,
    close: vi.fn(),
    start: vi.fn(),
    postMessage: (data: HostMessage) => { messages.push(data); },
  };
  const remove = vi.fn();
  const onFailure = vi.fn();
  const log = vi.fn();
  const onReadouts = vi.fn();
  const onPartialReading = vi.fn();
  const sandbox = createSandboxPeer(port as unknown as MessagePort, { link, remove, onFailure, log, onReadouts, onPartialReading });
  return {
    sandbox, messages, port, remove, onFailure, log, onReadouts, onPartialReading,
    deliver: (data: unknown) => port.onmessage?.({ data }),
  };
}

const decodeNumber = (value: unknown) => typeof value === 'number' ? { value } : undefined;

describe('plugin sandbox private port protocol', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('matches requests by id and ignores unknown, malformed, and duplicate replies', async () => {
    const h = harness();
    const call = h.sandbox.call({ op: 'identify' }, decodeNumber);
    const other = h.sandbox.call({ op: 'identify' }, decodeNumber);
    h.deliver({ type: 'result', id: 86, ok: true, value: 0 });
    h.deliver({ type: 'other', id: 1, ok: true, value: 0 });
    h.deliver({ type: 'result', id: 1, ok: true }); // Missing value makes the envelope malformed.
    h.deliver({ type: 'result', id: 1, ok: false, error: 'x'.repeat(301) });
    h.deliver({ type: 'result', id: 2, ok: true, value: 2 });
    h.deliver({ type: 'result', id: 1, ok: true, value: 1 });
    h.deliver({ type: 'result', id: 1, ok: false, error: 'late' });
    await expect(call).resolves.toBe(1);
    await expect(other).resolves.toBe(2);
    expect(h.messages.map((msg) => msg.type === 'call' && msg.id)).toEqual([1, 2]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drops late and malformed progress and replies after a non-device abort', async () => {
    const h = harness();
    const controller = new AbortController();
    const progress = vi.fn();
    const request = { op: 'detect' as const, contributionId: 'test', input: { fileName: 'sample', head: new Uint8Array(2) } };
    const result = h.sandbox.call(request, decodeNumber, 2000, controller.signal, progress);
    h.deliver({ type: 'progress', id: 100, fraction: 0.5 });
    h.deliver({ type: 'progress', id: 1, fraction: '0.5' });
    h.deliver({ type: 'progress', id: 1, fraction: 0.5, text: 'x'.repeat(121) });
    h.deliver({ type: 'progress', id: 1, fraction: 0.5, text: 'valid' });
    h.deliver({ type: 'progress', id: 1, fraction: 0.7 });
    expect(progress).toHaveBeenCalledExactlyOnceWith({ fraction: 0.5, text: 'valid' });
    const deliverLate = h.port.onmessage;
    controller.abort();
    deliverLate?.({ data: { type: 'result', id: 1, ok: true, value: 2 } });
    deliverLate?.({ data: { type: 'progress', id: 1, fraction: 1 } });
    expect(progress).toHaveBeenCalledTimes(1);
    expect(h.remove).toHaveBeenCalledTimes(1);
    await expect(result).rejects.toThrow('Plugin operation cancelled.');
  });

  it('passes on points only for a read that is still running', async () => {
    const h = harness();
    const identify = h.sandbox.call({ op: 'identify' }, decodeNumber);
    const read = h.sandbox.call({ op: 'read', settings: {} }, decodeNumber);
    h.deliver({ type: 'partial', id: 1, value: 'other call' });
    h.deliver({ type: 'partial', id: 9, value: 'unknown call' });
    h.deliver({ type: 'partial', id: 2, value: 'points', endX: 5 });
    h.deliver({ type: 'result', id: 2, ok: true, value: 2 });
    h.deliver({ type: 'partial', id: 2, value: 'late' });
    h.deliver({ type: 'result', id: 1, ok: true, value: 1 });
    await Promise.all([identify, read]);
    expect(h.onPartialReading).toHaveBeenCalledExactlyOnceWith('points', 5);
    h.sandbox.dispose();
  });

  it('asks a read to stop and still waits for its result', async () => {
    const h = harness();
    const stop = new AbortController();
    const read = h.sandbox.call({ op: 'read', settings: {} }, decodeNumber, 2000, undefined, undefined, undefined, stop.signal);
    stop.abort();
    expect(h.messages.at(-1)).toEqual({ type: 'stop', id: 1 });
    h.deliver({ type: 'result', id: 1, ok: true, value: 4 });
    await expect(read).resolves.toBe(4);

    const done = new AbortController();
    const finished = h.sandbox.call({ op: 'read', settings: {} }, decodeNumber, 2000, undefined, undefined, undefined, done.signal);
    h.deliver({ type: 'result', id: 2, ok: true, value: 5 });
    await finished;
    const sent = h.messages.length;
    done.abort();
    expect(h.messages).toHaveLength(sent);
    h.sandbox.dispose();
  });

  it('rejects an invalid result for a pending call and ignores any second answer', async () => {
    const h = harness();
    const call = h.sandbox.call({ op: 'identify' }, decodeNumber);
    h.deliver({ type: 'result', id: 1, ok: true, value: 'bad' });
    h.deliver({ type: 'result', id: 1, ok: true, value: 1 });
    expect(vi.getTimerCount()).toBe(0);
    await expect(call).rejects.toThrow('Plugin returned an invalid identify result.');
    expect(h.onFailure).not.toHaveBeenCalled();
    h.sandbox.dispose();
  });

  it('retains the validation detail when a decoder rejects a result', async () => {
    const h = harness();
    const call = h.sandbox.call({ op: 'read', settings: {} }, () => {
      throw new Error('Invalid sweep data.');
    });
    h.deliver({ type: 'result', id: 1, ok: true, value: null });
    expect(vi.getTimerCount()).toBe(0);
    await expect(call).rejects.toThrow('Plugin returned an invalid read result. Invalid sweep data.');
    h.sandbox.dispose();
  });

  it('reports bounded worker failures and removes the sandbox exactly once', async () => {
    const h = harness();
    const call = h.sandbox.call({ op: 'identify' }, decodeNumber);
    const text = 'x'.repeat(400);
    h.deliver({ type: 'fatal', text });
    await expect(call).rejects.toThrow('x'.repeat(300));
    expect(h.onFailure).toHaveBeenCalledExactlyOnceWith(text.slice(0, 300));
    h.sandbox.dispose();
    expect(h.remove).toHaveBeenCalledTimes(1);
    expect(h.port.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out an unanswered request and clearing a sandbox cancels every call', async () => {
    const h = harness();
    const first = expect(h.sandbox.call({ op: 'identify' }, decodeNumber, 50)).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(50);
    await first;
    const second = h.sandbox.call({ op: 'identify' }, decodeNumber);
    h.sandbox.dispose();
    await expect(second).rejects.toThrow('sandbox closed');
    expect(h.onFailure).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('truncates log lines and enforces a rolling message rate limit across second boundaries', async () => {
    const h = harness();
    await vi.advanceTimersByTimeAsync(950);
    for (let i = 0; i < 1_000; i++) h.deliver({ type: 'log', text: 'x'.repeat(550) });
    await vi.advanceTimersByTimeAsync(100);
    for (let i = 0; i < 1_000; i++) h.deliver({ type: 'unknown' });
    expect(h.log).toHaveBeenCalledTimes(1_000);
    expect(h.log).toHaveBeenLastCalledWith('x'.repeat(500));
    expect(h.remove).not.toHaveBeenCalled();
    h.deliver({ type: 'unknown' });
    expect(h.onFailure).toHaveBeenCalledExactlyOnceWith('Plugin sent more than 2000 messages in one second.');
    h.deliver({ type: 'log', text: 'late' });
    expect(h.log).toHaveBeenCalledTimes(1_000);
  });

  it('shares the rolling message budget between private-port traffic and default worker events', async () => {
    const h = harness();
    const call = h.sandbox.call({ op: 'identify' }, decodeNumber);
    await vi.advanceTimersByTimeAsync(950);
    for (let i = 0; i < 1_250; i++) h.deliver({ type: 'unknown' });
    await vi.advanceTimersByTimeAsync(100);
    for (let i = 0; i < 750; i++) h.sandbox.recordWorkerMessage();
    expect(h.remove).not.toHaveBeenCalled();

    expect(h.sandbox.recordWorkerMessage()).toBe(false);
    await expect(call).rejects.toThrow('Plugin sent more than 2000 messages in one second.');
    expect(h.sandbox.recordWorkerMessage()).toBe(false);
    expect(h.onFailure).toHaveBeenCalledTimes(1);
    expect(h.remove).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('validates JSON and timeout options, disallowing replays and limiting concurrent link calls', async () => {
    const send = vi.fn(async (_data: unknown) => {});
    const receive = vi.fn(() => new Promise<unknown>(() => {}));
    const h = harness({ send, receive });
    h.deliver({ type: 'link', id: 1, op: 'send', value: { command: 'identify' } });
    h.deliver({ type: 'link', id: 1, op: 'send', value: { command: 'replay' } });
    h.deliver({ type: 'link', id: 2, op: 'send', value: NaN });
    h.deliver({ type: 'link', id: 3, op: 'receive', timeoutMs: 600001 });
    h.deliver({ type: 'link', id: 4, op: 'receive', timeoutMs: '100' });
    await Promise.resolve();
    for (let id = 5; id < 22; id += 1) h.deliver({ type: 'link', id, op: 'receive', timeoutMs: 100 });
    expect(send).toHaveBeenCalledExactlyOnceWith({ command: 'identify' });
    expect(receive).toHaveBeenCalledTimes(16);
    expect(h.messages).toContainEqual({ type: 'link-result', id: 21, ok: false, error: 'Too many pending plugin link requests.' });
    h.sandbox.dispose();
  });

  it('cancels pending operations and only allows link requests during explicit graceful close', async () => {
    const send = vi.fn(async (_data: unknown) => {});
    const h = harness({ send, receive: async () => null });
    const pending = h.sandbox.call({ op: 'identify' }, decodeNumber);
    h.sandbox.abort();
    h.deliver({ type: 'link', id: 1, op: 'send', value: 'ignored' });
    expect(send).not.toHaveBeenCalled();
    await expect(pending).rejects.toThrow('cancelled');
    const close = h.sandbox.call({ op: 'close' }, decodeNumber);
    h.deliver({ type: 'link', id: 2, op: 'send', value: 'close' });
    expect(send).toHaveBeenCalledExactlyOnceWith('close');
    h.deliver({ type: 'result', id: 2, ok: true, value: 0 });
    await expect(close).resolves.toBe(0);
  });

  it('forwards structurally valid readout updates, logs invalid ones, and drops them while closing', () => {
    const h = harness();
    h.deliver({ type: 'readouts', values: { temperature: 23.5, mode: null } });
    expect(h.onReadouts).toHaveBeenCalledWith({ temperature: 23.5, mode: null });
    h.deliver({ type: 'readouts', values: { temperature: { deep: 1 } } });
    h.deliver({ type: 'readouts', values: 'hot' });
    expect(h.onReadouts).toHaveBeenCalledTimes(1);
    expect(h.log).toHaveBeenCalledTimes(2);
    expect(h.log.mock.calls[1]?.[0]).toBe('Ignored readout update: Readouts must be an object.');
    h.sandbox.abort();
    h.deliver({ type: 'readouts', values: { temperature: 1 } });
    expect(h.onReadouts).toHaveBeenCalledTimes(1);
    expect(h.onFailure).not.toHaveBeenCalled();
  });
});
