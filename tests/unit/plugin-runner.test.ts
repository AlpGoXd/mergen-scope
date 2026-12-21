import { MessageChannel as NodeMessageChannel, Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PARSER_HEAD_BYTES, MAX_PARSER_INPUT_BYTES } from '../../src/domain/plugin-api';
import { createDeviceRunner } from '../../src/domain/device-runner';
import type { DeviceStatus } from '../../src/domain/device-runner';
import { validatePluginManifest } from '../../src/domain/plugin-manifest';
import { openPluginRunner, stopPluginRunners } from '../../src/plugins/plugin-runner';
import type { PluginRunner } from '../../src/plugins/plugin-runner';
import { externalDevice, readPluginManifest } from '../../src/plugins/sandbox';
import { createSandboxPeer } from '../../src/plugins/sandbox/peer';
import type { PeerCallbacks } from '../../src/plugins/sandbox/peer';
import { makeWorkerSource } from '../../src/plugins/sandbox/worker-bootstrap';
import { MAX_MESSAGE_BYTES } from '../../src/plugins/sandbox/protocol';
import type { AnalysisInput, MessageLink, PluginDefinition, PluginSource, PluginTraceInput } from '../../src/types/plugin';

const harness = vi.hoisted(() => ({ started: 0, stopped: 0, exits: [] as Promise<number>[] }));

// Exercise the production worker source and private port on a separate thread.
// Node supplies the worker owner and event bridge in place of the browser frame.
vi.mock('../../src/plugins/sandbox/frame', () => ({
  openSandbox(source: string, options: PeerCallbacks) {
    const bootstrap = `
      const { parentPort } = require('node:worker_threads');
      const events = new EventTarget();
      const add = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (...args) {
        return Reflect.apply(add, this === globalThis ? events : this, args);
      };
      parentPort.once('message', (port) => {
        const event = new MessageEvent('message', { data: 'mergen-port', ports: [port] });
        Object.defineProperty(event, 'isTrusted', { value: true });
        events.dispatchEvent(event);
      });
      ${makeWorkerSource(source)}
    `;
    const worker = new Worker(bootstrap, { eval: true });
    const channel = new NodeMessageChannel();
    harness.started += 1;
    const peer = createSandboxPeer(channel.port1 as unknown as MessagePort, {
      ...options,
      remove() {
        harness.stopped += 1;
        harness.exits.push(worker.terminate());
      },
    });
    worker.on('error', (error) => peer.fail(error.message));
    worker.postMessage(channel.port2, [channel.port2]);
    return peer;
  },
}));

const source = `
definePlugin({
  id: 'lab', name: 'Lab', version: '1.0.0', apiVersion: 1, author: 'Lab', description: 'Tools',
  contributes: {
    parsers: [{
      id: 'read', name: 'Read', extensions: ['.lab'],
      detect(input, ctx) {
        if (input.fileName === 'timeout.lab') {
          ctx.log('blocked');
          while (true) {}
        }
        return input.head[0] === 7 && ctx.has('parsers') && ctx.has('binary-messages')
          && ctx.has('settings') && ctx.has('panel') && !ctx.signal.aborted;
      },
      parse(input) {
        input.bytes[0] += 1;
        return { kind: 'traces', name: 'File', traces: [{
          id: 'curve', name: 'Curve', domain: 'time', x: new Float32Array([0, 1]),
          y: new Float64Array([input.bytes[0], input.bytes.length]), yUnit: 'V',
        }] };
      },
    }],
    analyses: [{
      id: 'analyze', title: 'Analyze', description: 'Compute', accepts: ['waveform'],
      params: { mode: { kind: 'text', title: 'Mode', defaultValue: 'test' } },
      async compute(input, params, ctx) {
        if (params.mode === 'hold') await new Promise(resolve => setTimeout(resolve, 300));
        ctx.setProgress(-1, 'invalid');
        ctx.setProgress(0, 'x'.repeat(121));
        ctx.setProgress(0.25, 'started');
        ctx.setProgress(0.5, 'too soon');
        return { values: [{ label: ctx.appVersion, value: input.trace.y[0] }] };
      },
    }],
    exporters: [{
      id: 'write', title: 'Write', fileExtension: '.txt',
      export(input) { return { data: new Uint8Array([input.traces.length]), fileName: input.name }; },
    }],
  },
});
`;
const trace: PluginTraceInput = {
  id: 'ch1', name: 'CH1', domain: 'time', x: new Float64Array([0, 1]), y: new Float64Array([42, 0]), yUnit: 'V',
};
const analysisInput: AnalysisInput = { trace, markers: [] };
const manifest = validatePluginManifest({
  id: 'lab', name: 'Lab', version: '1.0.0', apiVersion: 1, author: 'Lab', description: 'Tools',
  contributes: {
    parsers: [{ id: 'read', name: 'Read', extensions: ['.lab'], detect: true }],
    analyses: [{ id: 'analyze', title: 'Analyze', description: 'Compute', accepts: ['waveform'],
      params: { mode: { kind: 'text', title: 'Mode', defaultValue: 'test' } } }],
    exporters: [{ id: 'write', title: 'Write', fileExtension: '.txt' }],
  },
});
if (!manifest.ok) throw new Error(manifest.reason);
const record: PluginSource = { source, manifest: manifest.manifest };

let runners: PluginRunner[] = [];
let devices: ReturnType<typeof createDeviceRunner>[] = [];
function open(log?: (message: string) => void) {
  const runner = openPluginRunner(record, { log });
  runners.push(runner);
  return runner;
}

beforeEach(() => {
  harness.started = 0;
  harness.stopped = 0;
  harness.exits = [];
});
afterEach(async () => {
  await Promise.all(devices.map((device) => device.disconnect()));
  devices = [];
  for (const runner of runners) runner.dispose();
  runners = [];
  await Promise.all(harness.exits);
  vi.useRealTimers();
});

const readingSource = `{ kind: 'traces', name: 'Bench', traces: [{
  id: 'ch1', name: 'Channel 1', domain: 'time', x: { start: 0, step: 1 }, y: [1, 2], yUnit: 'V'
}] }`;

async function openWorkerDevice(
  body: string,
  link: MessageLink | null = null,
  binary = true,
) {
  const transport = link ? { kind: 'websocket', defaultPort: 8765, binary } : { kind: 'none' };
  const source = `
    const gain = { kind: 'number', title: 'Gain', defaultValue: 1, min: 0, max: 10 };
    const panel = { gain, offset: { ...gain, title: 'Offset' }, old: { kind: 'readout', title: 'Old' },
      run: { kind: 'action', title: 'Run' } };
    definePlugin({ id: 'bench', name: 'Bench', version: '1.0.0', apiVersion: 1, author: 'Lab', description: 'Tests',
      contributes: { devices: [{ id: 'scope', name: 'Scope', transport: ${JSON.stringify(transport)}, panel,
        async connect(ctx) { ${body} }
      }] }
    });`;
  const result = await readPluginManifest(source, 40_000);
  if (!result.ok) throw new Error(result.reason);
  const declaration = result.manifest.contributes.devices?.[0];
  if (!declaration) throw new Error('No device in worker manifest.');
  const onSettings = vi.fn();
  const onLog = vi.fn();
  const onReadouts = vi.fn();
  const onProgress = vi.fn();
  const onReading = vi.fn();
  const statuses: DeviceStatus[] = [];
  const runner = createDeviceRunner({
    device: externalDevice({ manifest: result.manifest, source }, declaration, 40_000),
    openLink: async () => ({ link, close: async () => {} }),
    onStatus: status => statuses.push(status), onSettings, onLog, onReadouts, onProgress, onReading,
  });
  devices.push(runner);
  await runner.connect();
  expect(statuses.at(-1)).toMatchObject({ phase: 'ready' });
  return { runner, statuses, onSettings, onLog, onReadouts, onProgress, onReading };
}

describe('serialized device worker', () => {
  it('checks setup updates and applies a queued panel after a binary read with progress', async () => {
    const samples = Uint8Array.of(3, 4);
    const reading = Promise.withResolvers<Uint8Array>();
    const send = vi.fn(async (_message: unknown) => {});
    const receive = vi.fn()
      .mockResolvedValueOnce({ count: 2 })
      .mockReturnValueOnce(reading.promise);
    const h = await openWorkerDevice(`
      for (const feature of ['settings', 'panel', 'binary-messages']) {
        if (!ctx.has(feature)) throw new Error('Missing feature ' + feature);
      }
      ctx.setSettings({ gain: 2 });
      return {
        async identify() {
          ctx.setReadouts({ old: 'Ready' });
          ctx.setSettings({ offset: 3, unknown: 1 });
          return { model: 'Worker scope' };
        },
        async check(settings) {
          ctx.setSettings({ offset: 9 });
          ctx.setPanel({});
          await Promise.resolve();
          return settings.gain === 10 ? 'Gain refused.' : null;
        },
        async read(settings) {
          const command = new Uint8Array([0, settings.gain, 0]);
          await ctx.link.send(command.subarray(1, 2));
          if (command.length !== 3) throw new Error('Command buffer was detached.');
          const header = await ctx.link.receive();
          if (header.count !== 2) throw new Error('Header was out of order.');
          ctx.setProgress(null, 'Waiting for frame');
          ctx.setPanel({ gain, offset: { ...gain, title: 'New offset', max: 2 } });
          const bytes = await ctx.link.receive();
          const result = ${readingSource};
          if (!(bytes instanceof Uint8Array)) throw new Error('Expected byte view.');
          result.traces[0].y = Array.from(bytes);
          bytes[0] = 0;
          return result;
        },
        async close() {
          ctx.setSettings({ gain: 9 });
          ctx.setPanel({});
        },
      };
    `, { send, receive });
    expect(h.onSettings).toHaveBeenLastCalledWith({ gain: 2, offset: 3 });
    expect(h.onReadouts).toHaveBeenLastCalledWith({ old: 'Ready' });
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('"unknown"'));
    expect(h.onLog.mock.calls.filter(([line]) => line.includes('during check'))).toHaveLength(1);
    const read = h.runner.readOnce();
    await vi.waitFor(() => expect(h.onProgress).toHaveBeenCalledWith({ fraction: null, text: 'Waiting for frame' }));
    expect(h.statuses.at(-1)).toMatchObject({ phase: 'reading', panel: { old: { kind: 'readout' } } });
    expect(send).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(2));
    reading.resolve(samples);
    await read;
    expect(samples).toEqual(Uint8Array.of(3, 4));
    expect(h.onReading).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'traces', traces: [expect.objectContaining({ y: new Float64Array([3, 4]) })],
    }));
    expect(h.onProgress).toHaveBeenLastCalledWith(undefined);
    expect(h.onSettings).toHaveBeenLastCalledWith({ gain: 2, offset: 1 });
    expect(h.onReadouts).toHaveBeenLastCalledWith({});
    expect(h.statuses.at(-1)?.panel).not.toHaveProperty('old');
    h.onSettings.mockClear();
    await h.runner.disconnect();
    expect(h.onSettings).not.toHaveBeenCalled();
  });

  it('rejects getters, invalid views and excessive updates while applying valid siblings', async () => {
    const h = await openWorkerDevice(`
      let getterRan = false;
      ctx.setPanel({ ...panel, bad: { ...gain, get title() { getterRan = true; return 'Bad'; } } });
      ctx.setSettings({ gain: 4, get offset() { getterRan = true; return 7; } });
      ctx.setSettings({ offset: new DataView(new ArrayBuffer(2)) });
      ctx.setSettings({ offset: 'x'.repeat(50000) });
      for (let i = 0; i < 2500; i += 1) ctx.setSettings({ offset: 2 });
      return {
        async identify() {
          if (getterRan) throw new Error('A getter ran.');
          return { model: 'Worker scope' };
        },
        async check(settings) {
          return settings.offset === 2 ? 'Offset refused.' : null;
        },
        async read() { return ${readingSource}; },
        async close() {},
      };
    `);
    expect(h.onSettings).toHaveBeenLastCalledWith({ gain: 4, offset: 1 });
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('field "bad"'));
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('"offset"'));
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('too large'));
    expect(h.onLog).toHaveBeenCalledWith(expect.stringContaining('Offset refused.'));
    expect(h.onLog.mock.calls.filter(([line]) => line.includes('too often'))).toHaveLength(1);
    expect(h.onReading).not.toHaveBeenCalled();
  });

  it('keeps a newer user edit while an action-originated update waits on a worker check', async () => {
    const oldCheck = Promise.withResolvers<null>();
    const send = vi.fn(async (_message: unknown) => {});
    const h = await openWorkerDevice(`
      return {
        async identify() { return { model: 'Worker scope' }; },
        async check(settings) {
          if (settings.gain === 5) {
            await ctx.link.send({ checking: true });
            await ctx.link.receive();
          }
          return null;
        },
        async action() {
          ctx.setProgress(0.4, 'Working');
          ctx.setSettings({ gain: 5, offset: 4 });
        },
        async read() { return ${readingSource}; },
        async close() {},
      };
    `, { send, receive: () => oldCheck.promise });
    const action = h.runner.action('run');
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ checking: true }));
    h.runner.updateSettings({ gain: 8, offset: 1 });
    oldCheck.resolve(null);
    await action;
    await vi.waitFor(() => expect(h.onSettings).toHaveBeenLastCalledWith({ gain: 8, offset: 4 }));
    expect(h.onProgress.mock.calls).toEqual([[{ fraction: 0.4, text: 'Working' }], [undefined]]);
    expect(h.onReading).not.toHaveBeenCalled();
  });

  it.each([true, false])('enforces the declared binary mode (%s) and the exact worker copy limit', async (binary) => {
    const send = vi.fn(async (_message: unknown) => {});
    const bytes = new Uint8Array(MAX_MESSAGE_BYTES);
    const receive = vi.fn(async () => bytes);
    await openWorkerDevice(`
      async function refuses(promise, reason) {
        try { await promise; } catch (error) {
          if (error.message.includes(reason)) return;
          throw error;
        }
        throw new Error('Accepted unsafe byte view.');
      }
      return {
        async identify() {
          await refuses(ctx.link.send(new Float32Array(1)), 'must be a Uint8Array');
          await refuses(ctx.link.send(new Uint8Array(new SharedArrayBuffer(1))), 'must be a Uint8Array');
          await refuses(ctx.link.send(new DataView(new ArrayBuffer(1))), 'must be a Uint8Array');
          if (${binary}) {
            const source = new Uint8Array(${MAX_MESSAGE_BYTES} + 1);
            source[1] = 12;
            await refuses(ctx.link.send(source), 'exceeded 16 MiB');
            await ctx.link.send(source.subarray(1));
            if (source[1] !== 12) throw new Error('Original buffer was detached.');
            const reply = await ctx.link.receive();
            if (!(reply instanceof Uint8Array) || reply.length !== ${MAX_MESSAGE_BYTES}) throw new Error('Invalid reply.');
            reply[0] = 77;
          } else {
            await refuses(ctx.link.send(new Uint8Array(1)), 'require binary: true');
            await refuses(ctx.link.receive(), 'require binary: true');
          }
          return { model: 'Worker scope' };
        },
        async read() { return ${readingSource}; },
        async close() {},
      };
    `, { send, receive }, binary);
    if (binary) {
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0]?.[0]).toBeInstanceOf(Uint8Array);
      const sent = send.mock.calls[0]?.[0] as Uint8Array;
      expect(sent.byteLength).toBe(MAX_MESSAGE_BYTES);
      expect(sent[0]).toBe(12);
      expect(bytes[0]).toBe(0);
    } else expect(send).not.toHaveBeenCalled();
  });
});

describe('non-device sandbox and runner', () => {
  it('projects a function-free manifest and checks versions before inspecting declarations', async () => {
    expect(await readPluginManifest(source, 40_000)).toEqual(manifest);
    const example = (version: string) => `
      definePlugin({
        ${version},
        get contributes() { throw new Error('read too soon'); },
      });
    `;
    await expect(readPluginManifest(example("apiVersion: 2, get minAppVersion() { throw new Error('too soon'); }"), 40_000))
      .resolves.toEqual({ ok: false, reason: 'This plugin needs a newer Mergen Scope.' });
    await expect(readPluginManifest(example("apiVersion: 1, minAppVersion: '99.1.0'"), 40_000))
      .resolves.toEqual({ ok: false, reason: 'This plugin needs Mergen Scope 99.1.0 or newer.' });
  });

  it('runs typed input and output, checks extension and limits, and leaves the host buffers intact', async () => {
    const runner = open();
    const head = new Uint8Array(MAX_PARSER_HEAD_BYTES);
    head[0] = 7;
    await expect(runner.detect('lab/read', { fileName: 'match.LAB', head })).resolves.toBe(true);
    await expect(runner.detect('read', { fileName: 'match.txt', head })).rejects.toThrow(/extension/);
    await expect(runner.detect('read', { fileName: 'match.lab', head: new Uint8Array(MAX_PARSER_HEAD_BYTES + 1) }))
      .rejects.toThrow(/65536 bytes/);
    await expect(runner.parse('read', { fileName: 'match.lab', bytes: new Uint8Array(MAX_PARSER_INPUT_BYTES + 1) }))
      .rejects.toThrow(/104857600 bytes/);
    const bytes = new Uint8Array([7, 8]);
    const parsed = await runner.parse('lab/read', { fileName: 'match.lab', bytes });
    expect(parsed).toMatchObject({ kind: 'traces', traces: [{ x: new Float64Array([0, 1]), y: new Float64Array([8, 2]) }] });
    expect(bytes).toEqual(new Uint8Array([7, 8]));
    await expect(runner.export('lab/write', { name: 'Pane', traces: [trace], networks: [] }, {}))
      .resolves.toEqual({ data: new Uint8Array([1]), fileName: 'Pane' });
    expect(trace.y[0]).toBe(42);
  });

  it('filters progress and reuses an analysis thread until its idle deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const runner = open();
    const progress = vi.fn();
    await expect(runner.compute('lab/analyze', analysisInput, {}, { onProgress: progress }))
      .resolves.toMatchObject({ values: [{ value: 42 }] });
    expect(progress.mock.calls).toEqual([[{ fraction: 0.25, text: 'started' }], [undefined]]);
    await runner.compute('analyze', analysisInput, {});
    expect(harness.started).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(harness.stopped).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.stopped).toBe(1);
  });

  it('terminates synchronous plugin code at the deadline and creates a new worker next call', async () => {
    const log = vi.fn();
    const runner = open(log);
    await expect(runner.detect('read', { fileName: 'timeout.lab', head: new Uint8Array([7]) }))
      .rejects.toThrow('Plugin detect timed out after 2000 ms.');
    expect(log).toHaveBeenCalledWith('blocked');
    expect(harness.stopped).toBe(1);
    await Promise.all(harness.exits);
    await expect(runner.detect('read', { fileName: 'match.lab', head: new Uint8Array([7]) })).resolves.toBe(true);
    expect(harness.started).toBe(2);
  });

  it('terminates synchronous code on abort and ignores an overtaken operation', async () => {
    const controller = new AbortController();
    const runner = open(() => controller.abort());
    await expect(runner.detect('read', { fileName: 'timeout.lab', head: new Uint8Array([7]) }, { signal: controller.signal }))
      .rejects.toThrow('Plugin operation cancelled.');
    expect(harness.stopped).toBe(1);
    await Promise.all(harness.exits);
    await expect(runner.detect('read', { fileName: 'match.lab', head: new Uint8Array([7]) })).resolves.toBe(true);
    expect(harness.started).toBe(2);
  });

  it('caps concurrent workers at four and cancels queued calls on plugin disable', async () => {
    const progress = vi.fn();
    const pending = Array.from({ length: 5 }, () => open().compute('analyze', analysisInput, { mode: 'hold' }, { onProgress: progress }));
    const settled = Promise.allSettled(pending);
    expect(harness.started).toBe(4);
    stopPluginRunners('lab');
    expect((await settled).every((result) => result.status === 'rejected')).toBe(true);
    expect(harness.stopped).toBe(4);
    expect(progress).not.toHaveBeenCalled();
  });

  it('dispatches built-in contributions through the same interface without a worker', async () => {
    const builtin: PluginDefinition = {
      ...manifest.manifest, apiVersion: 1,
      contributes: { parsers: [{
        id: 'builtin', name: 'Built-in reader', extensions: ['.lab'],
        detect: (input, ctx) => ctx.has('parsers') && input.head[0] === 7,
        parse: () => ({ kind: 'traces', name: 'Test', traces: [trace] }),
      }] },
    };
    const runner = openPluginRunner(builtin);
    runners.push(runner);
    await expect(runner.detect('builtin', { fileName: 'match.lab', head: new Uint8Array([7]) })).resolves.toBe(true);
    await expect(runner.parse('builtin', { fileName: 'match.lab', bytes: new Uint8Array() })).resolves.toMatchObject({ kind: 'traces' });
    expect(harness.started).toBe(0);
  });
});
