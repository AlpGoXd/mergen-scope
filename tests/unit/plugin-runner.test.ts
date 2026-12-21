import { MessageChannel as NodeMessageChannel, Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PARSER_HEAD_BYTES, MAX_PARSER_INPUT_BYTES } from '../../src/domain/plugin-api';
import { validatePluginManifest } from '../../src/domain/plugin-manifest';
import { openPluginRunner, stopPluginRunners } from '../../src/plugins/plugin-runner';
import type { PluginRunner } from '../../src/plugins/plugin-runner';
import { readPluginManifest } from '../../src/plugins/sandbox';
import { createSandboxPeer } from '../../src/plugins/sandbox/peer';
import type { PeerCallbacks } from '../../src/plugins/sandbox/peer';
import { makeWorkerSource } from '../../src/plugins/sandbox/worker-bootstrap';
import type { AnalysisInput, PluginDefinition, PluginSource, PluginTraceInput } from '../../src/types/plugin';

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
        return input.head[0] === 7 && ctx.has('parsers') && !ctx.has('binary-messages')
          && !ctx.has('settings') && !ctx.signal.aborted;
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
  for (const runner of runners) runner.dispose();
  runners = [];
  await Promise.all(harness.exits);
  vi.useRealTimers();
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
