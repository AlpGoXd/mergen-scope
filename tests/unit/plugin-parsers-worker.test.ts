import { MessageChannel as NodeMessageChannel, Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PARSER_HEAD_BYTES, MAX_PARSER_INPUT_BYTES } from '../../src/domain/plugin-api';
import { PLUGIN_TRACES_FORMAT } from '../../src/domain/plugin-conversion';
import { validatePluginManifest } from '../../src/domain/plugin-manifest';
import {
  buildDataFileAccept,
  matchesParserExtension,
  matchingParsersForFile,
  PLUGIN_FILE_SIZE_LIMIT_MESSAGE,
  pluginDataToParsedFile,
  runPluginParsers,
} from '../../src/domain/plugin-parser';
import { externalPluginDefinition, listParsers, openPluginRunner } from '../../src/plugins/registry';
import { createSandboxPeer } from '../../src/plugins/sandbox/peer';
import type { PeerCallbacks } from '../../src/plugins/sandbox/peer';
import { makeWorkerSource } from '../../src/plugins/sandbox/worker-bootstrap';
import type { PluginDefinition, PluginSource } from '../../src/types/plugin';

const harness = vi.hoisted(() => ({ started: 0, stopped: 0, exits: [] as Promise<number>[] }));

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

function buildExternalPlugin(
  manifestInput: Record<string, unknown>,
  source: string,
): PluginDefinition {
  const checked = validatePluginManifest(manifestInput);
  if (!checked.ok) throw new Error(checked.reason);
  const record: PluginSource = { source, manifest: checked.manifest };
  return externalPluginDefinition(record, 64 * 1024);
}

beforeEach(() => {
  harness.started = 0;
  harness.stopped = 0;
  harness.exits = [];
});

afterEach(async () => {
  await Promise.all(harness.exits);
});

describe('plugin file parsers via real serialized worker', () => {
  it('matches extensions case-insensitively by whole suffix (including .a.xyz) and excludes .json', () => {
    const plugin = buildExternalPlugin(
      {
        id: 'suffix-pack',
        name: 'Suffix Pack',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Compound suffix parser',
        contributes: {
          parsers: [
            { id: 'compound', name: 'Compound', extensions: ['.a.xyz'], detect: false },
          ],
        },
      },
      `definePlugin({ id: 'suffix-pack', name: 'Suffix Pack', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Compound suffix parser', contributes: { parsers: [{ id: 'compound', name: 'Compound', extensions: ['.a.xyz'], parse() { return { kind: 'traces', name: 'x', traces: [] }; } }] } });`,
    );
    const parsers = listParsers([plugin]);
    expect(matchesParserExtension('capture.A.XYZ', '.a.xyz')).toBe(true);
    expect(matchesParserExtension('capture.b.xyz', '.a.xyz')).toBe(false);
    expect(matchesParserExtension('a.xyz', '.a.xyz')).toBe(false);
    expect(matchingParsersForFile(parsers, 'run.A.XYZ')).toHaveLength(1);
    expect(matchingParsersForFile(parsers.map(parser => ({ ...parser, extensions: ['.json'] })), 'run.json')).toHaveLength(0);
    expect(matchingParsersForFile(parsers, 'RUN.JSON')).toHaveLength(0);
    expect(buildDataFileAccept('.csv,.s2p', parsers)).toBe('.csv,.s2p,.a.xyz');
  });

  it('tries next parser when detect returns false, throws, or times out, and disposes every worker', async () => {
    const detectFalse = buildExternalPlugin(
      {
        id: 'p-false',
        name: 'False Parser',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Returns false',
        contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'], detect: true }] },
      },
      `definePlugin({
        id: 'p-false', name: 'False Parser', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Returns false',
        contributes: { parsers: [{
          id: 'p', name: 'P', extensions: ['.benchlog'],
          detect(input) { return input.head.byteLength === 0; },
          parse() { throw new Error('Should not parse'); },
        }] },
      });`,
    );
    const detectThrows = buildExternalPlugin(
      {
        id: 'p-throws',
        name: 'Throwing Detect',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Throws in detect',
        contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'], detect: true }] },
      },
      `definePlugin({
        id: 'p-throws', name: 'Throwing Detect', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Throws in detect',
        contributes: { parsers: [{
          id: 'p', name: 'P', extensions: ['.benchlog'],
          detect() { throw new Error('detect boom'); },
          parse() { throw new Error('Should not parse'); },
        }] },
      });`,
    );
    const detectTimeout = buildExternalPlugin(
      {
        id: 'p-timeout',
        name: 'Timeout Detect',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Hangs in detect',
        contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'], detect: true }] },
      },
      `definePlugin({
        id: 'p-timeout', name: 'Timeout Detect', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Hangs in detect',
        contributes: { parsers: [{
          id: 'p', name: 'P', extensions: ['.benchlog'],
          detect() { while (true) {} },
          parse() { throw new Error('Should not parse'); },
        }] },
      });`,
    );
    const winner = buildExternalPlugin(
      {
        id: 'p-winner',
        name: 'Bench Reader',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Parses benchlog',
        contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'], detect: true }] },
      },
      `definePlugin({
        id: 'p-winner', name: 'Bench Reader', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Parses benchlog',
        contributes: { parsers: [{
          id: 'p', name: 'P', extensions: ['.benchlog'],
          detect(input) { return input.head.byteLength <= ${MAX_PARSER_HEAD_BYTES} && input.head[0] === 0x42; },
          parse(input, ctx) {
            ctx.setProgress(0.5, 'Decoding samples');
            input.bytes[0] = 0xff; // Mutating the transferred copy must not alter host bytes.
            return {
              kind: 'traces',
              name: 'Bench run',
              traces: [{
                id: 'ch1', name: 'CH1', domain: 'time',
                x: { start: 0, step: 0.001 },
                y: new Float64Array([1.5, 2.5, 3.5]),
                yUnit: 'V',
              }],
              meta: { Instrument: 'Bench-1' },
            };
          },
        }] },
      });`,
    );

    const payload = new Uint8Array(MAX_PARSER_HEAD_BYTES + 16);
    payload[0] = 0x42;
    const readBytes = vi.fn(async () => payload);
    const progressEvents: unknown[] = [];

    const outcome = await runPluginParsers({
      fileName: 'sample.benchlog',
      fileSize: payload.byteLength,
      readBytes,
      parsers: listParsers([detectFalse, detectThrows, detectTimeout, winner]),
      openRunner: (plugin) => openPluginRunner(plugin),
      onProgress: (p) => { if (p) progressEvents.push(p); },
    });

    expect(readBytes).toHaveBeenCalledTimes(1);
    expect(payload[0]).toBe(0x42);
    expect(outcome.kind).toBe('parsed');
    if (outcome.kind !== 'parsed') throw new Error('Expected parsed outcome');
    expect(outcome.pluginName).toBe('Bench Reader');
    expect(progressEvents).toContainEqual({ fraction: 0.5, text: 'Decoding samples' });

    const parsed = pluginDataToParsedFile(outcome.data, 'file-1', 'sample.benchlog', outcome.pluginName);
    expect(parsed.format).toBe(PLUGIN_TRACES_FORMAT);
    expect(parsed.meta).toEqual({ Instrument: 'Bench-1', Plugin: 'Bench Reader' });
    expect(parsed.traces).toHaveLength(1);
    expect(parsed.traces[0]?.data).toHaveLength(3);

    // Every started worker was terminated and disposed.
    expect(harness.started).toBe(5);
    expect(harness.stopped).toBe(5);
  });

  it('stops asking further parsers when the first accepting parser fails during parse', async () => {
    const failing = buildExternalPlugin(
      {
        id: 'p-fail',
        name: 'First Parser',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Accepts without detect and fails parse',
        contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'] }] },
      },
      `definePlugin({
        id: 'p-fail', name: 'First Parser', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Fails parse',
        contributes: { parsers: [{
          id: 'p', name: 'P', extensions: ['.benchlog'],
          parse() { throw new Error('Corrupt CRC in block 2'); },
        }] },
      });`,
    );
    const backup = buildExternalPlugin(
      {
        id: 'p-backup',
        name: 'Second Parser',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Would succeed if asked',
        contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'] }] },
      },
      `definePlugin({
        id: 'p-backup', name: 'Second Parser', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Backup',
        contributes: { parsers: [{
          id: 'p', name: 'P', extensions: ['.benchlog'],
          parse() {
            return { kind: 'traces', name: 'Backup', traces: [{ id: 't', name: 'T', domain: 'time', x: [0, 1], y: [1, 2], yUnit: 'V' }] };
          },
        }] },
      });`,
    );

    const outcome = await runPluginParsers({
      fileName: 'broken.benchlog',
      fileSize: 8,
      readBytes: async () => new Uint8Array([1, 2, 3, 4]),
      parsers: listParsers([failing, backup]),
      openRunner: (plugin) => openPluginRunner(plugin),
    });

    expect(outcome).toEqual({
      kind: 'failed',
      pluginName: 'First Parser',
      reason: 'Corrupt CRC in block 2',
    });
    // Only the first parser started a worker; backup was never invoked.
    expect(harness.started).toBe(1);
    expect(harness.stopped).toBe(1);
  });

  it('refuses files over 100 MiB without reading bytes or starting a worker', async () => {
    const parser = buildExternalPlugin(
      {
        id: 'p-size',
        name: 'Size Test',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Size test',
        contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'] }] },
      },
      `definePlugin({ id: 'p-size', name: 'Size Test', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Size test', contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'], parse() { return { kind: 'traces', name: 'x', traces: [] }; } }] } });`,
    );
    const readBytes = vi.fn(async () => new Uint8Array(4));

    const outcome = await runPluginParsers({
      fileName: 'huge.benchlog',
      fileSize: MAX_PARSER_INPUT_BYTES + 1,
      readBytes,
      parsers: listParsers([parser]),
      openRunner: (plugin) => openPluginRunner(plugin),
    });

    expect(outcome).toEqual({ kind: 'too-large', message: PLUGIN_FILE_SIZE_LIMIT_MESSAGE });
    expect(readBytes).not.toHaveBeenCalled();
    expect(harness.started).toBe(0);
  });

  it('terminates an endless synchronous worker immediately on cancel', async () => {
    const endless = buildExternalPlugin(
      {
        id: 'p-endless',
        name: 'Endless Reader',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Loops forever',
        contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'] }] },
      },
      `definePlugin({
        id: 'p-endless', name: 'Endless Reader', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Loops forever',
        contributes: { parsers: [{
          id: 'p', name: 'P', extensions: ['.benchlog'],
          parse(_input, ctx) {
            ctx.setProgress(0.25, 'Spinning');
            while (true) {}
          },
        }] },
      });`,
    );
    const controller = new AbortController();

    const outcome = await runPluginParsers({
      fileName: 'loop.benchlog',
      fileSize: 4,
      readBytes: async () => new Uint8Array([1, 2, 3, 4]),
      parsers: listParsers([endless]),
      openRunner: (plugin) => openPluginRunner(plugin),
      signal: controller.signal,
      onProgress: (p) => {
        if (p?.text === 'Spinning') controller.abort();
      },
    });

    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(harness.started).toBe(1);
    expect(harness.stopped).toBe(1);
  });

  it('converts a validated network result into a normal Touchstone file with Plugin metadata', async () => {
    const netPlugin = buildExternalPlugin(
      {
        id: 'p-net',
        name: 'Network Reader',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'Returns a 2-port network',
        contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'] }] },
      },
      `definePlugin({
        id: 'p-net', name: 'Network Reader', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Returns a 2-port network',
        contributes: { parsers: [{
          id: 'p', name: 'P', extensions: ['.benchlog'],
          parse() {
            return {
              kind: 'network',
              network: {
                name: 'Filter sweep',
                ports: 2,
                z0: 50,
                freqHz: [1e6, 2e6, 3e6],
                s: {
                  S11: { re: [0.1, 0.2, 0.15], im: [0, 0.05, -0.05] },
                  S21: { re: [0.8, 0.7, 0.6], im: [0.1, 0, -0.1] },
                },
              },
            };
          },
        }] },
      });`,
    );

    const outcome = await runPluginParsers({
      fileName: 'filter.benchlog',
      fileSize: 4,
      readBytes: async () => new Uint8Array([1, 2, 3, 4]),
      parsers: listParsers([netPlugin]),
      openRunner: (plugin) => openPluginRunner(plugin),
    });

    expect(outcome.kind).toBe('parsed');
    if (outcome.kind !== 'parsed') throw new Error('Expected parsed outcome');
    const parsed = pluginDataToParsedFile(outcome.data, 'net-1', 'filter.benchlog', outcome.pluginName);
    expect(parsed.format).toBe('touchstone');
    expect(parsed.touchstoneNetwork?.portCount).toBe(2);
    expect(parsed.touchstoneNetwork?.samples).toHaveLength(3);
    expect(parsed.meta['Plugin']).toBe('Network Reader');
    expect(parsed.meta['Format']).toBe('Plugin network');
    expect(parsed.meta['Not measured']).toBe('S12, S22');
    expect(harness.stopped).toBe(1);
  });
});
