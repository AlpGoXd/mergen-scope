import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { validateDeviceReading } from '../../src/domain/plugin-reading';
import { validateAnalysisResult, validateExportResult } from '../../src/domain/plugin-results';
import {
  connectDevice,
  createFakeLink,
  loadPlugin,
  runAnalysis,
  runExporter,
  runParser,
  sampleAnalysisInput,
  sampleExportInput,
  sampleOnePortNetwork,
  sampleSpectrumTrace,
  sampleTimeTrace,
  sampleTwoPortNetwork,
} from '../../plugin-sdk/test-kit.mjs';
import { buildReferenceTypes } from '../../scripts/build-plugin-sdk.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const buildScript = resolve(root, 'scripts/build-plugin-sdk.mjs');
const testKitCli = resolve(root, 'plugin-sdk/test-kit.mjs');
const dtsPath = resolve(root, 'plugin-sdk/mergen-plugin.d.ts');
const fixturesDir = resolve(root, 'tests/fixtures/plugins');
const aiReferencePath = resolve(root, 'docs/guide/plugin-reference-for-ai.md');
const tscBin = resolve(root, 'node_modules/typescript/bin/tsc');

const tempDirs: string[] = [];
function makeTempPlugin(name: string, source: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'mergen-plugin-sdk-'));
  tempDirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, source, 'utf8');
  return file;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('plugin-sdk build, staleness and docs sync', () => {
  it('plugin-sdk/mergen-plugin.d.ts and plugin-sdk/test-kit.mjs match the app source', () => {
    expect(() => execFileSync(process.execPath, [buildScript, '--check'], { stdio: 'pipe' })).not.toThrow();
  });

  it('plugin-sdk/test-kit.mjs contains no machine paths and states the node:vm security warning', () => {
    const kit = readFileSync(testKitCli, 'utf8');
    const normalizedRoot = root.replace(/\\/g, '/').replace(/\/$/, '');
    expect(kit).not.toContain(normalizedRoot);
    expect(kit).not.toContain(root);
    expect(kit).not.toMatch(/[A-Za-z]:\/Users\/|\/home\/|\/Users\//);
    expect(kit).toMatch(/node:vm is NOT a security boundary/i);
  });

  it('docs/guide/plugin-reference-for-ai.md contract types match src/types/plugin.ts', () => {
    const doc = readFileSync(aiReferencePath, 'utf8').replace(/\r\n/g, '\n');
    const section = doc.match(/## Contract types[\s\S]*?```ts\n([\s\S]*?)\n```/);
    expect(section?.[1]).toBe(buildReferenceTypes());
  });

  it('compiles every example plugin cleanly against plugin-sdk/mergen-plugin.d.ts without imports', () => {
    const fixtures = readdirSync(fixturesDir)
      .filter((name) => name.endsWith('.plugin.js'))
      .sort()
      .map((name) => resolve(fixturesDir, name));
    expect(fixtures.length).toBeGreaterThanOrEqual(6);
    const doc = readFileSync(aiReferencePath, 'utf8').replace(/\r\n/g, '\n');
    const avgHold = doc.match(/### Device with averaging and max\/min hold[\s\S]*?```js\n([\s\S]*?)\n```/)?.[1];
    expect(avgHold).toBeDefined();
    const rewritten = (avgHold ?? '').replace('../../plugin-sdk/mergen-plugin.d.ts', dtsPath.replace(/\\/g, '/'));
    const tempTemplate = makeTempPlugin('average-hold.plugin.js', rewritten);
    expect(() => execFileSync(process.execPath, [
      tscBin, '--ignoreConfig', '--noEmit', '--allowJs', '--checkJs',
      '--target', 'es2022', '--lib', 'es2022,dom',
      ...fixtures, tempTemplate,
    ], { stdio: 'pipe' })).not.toThrow();
  });

  it('catches contract errors in a plain .js file using /// <reference path> and // @ts-check', () => {
    const bad = makeTempPlugin('bad.plugin.js', `/// <reference path="${dtsPath.replace(/\\/g, '/')}" />
// @ts-check
definePlugin({
  id: 'bad', name: 'Bad', version: '1.0.0', apiVersion: 2, author: 'Test', description: 'Bad apiVersion',
  contributes: {},
});
`);
    let failed = false;
    try {
      execFileSync(process.execPath, [
        tscBin, '--ignoreConfig', '--noEmit', '--allowJs', '--checkJs',
        '--target', 'es2022', '--lib', 'es2022,dom', bad,
      ], { stdio: 'pipe' });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  });
});

describe('plugin-sdk CLI and manifest validation', () => {
  it('prints declarations for a valid plugin and exits 0', () => {
    const example = resolve(fixturesDir, 'bridge-vna.plugin.js');
    const out = execFileSync(process.execPath, [testKitCli, example], { encoding: 'utf8' });
    expect(out).toContain('Bench VNA Bridge (bridge-vna) v1.0.0');
    expect(out).toContain('device: bench-vna');
    expect(out).toContain('websocket :8765');
  });

  it('exits non-zero with the app refusal reason for an invalid plugin', () => {
    const bad = makeTempPlugin('invalid.plugin.js', `
      definePlugin({
        id: 'bad-ext', name: 'Bad', version: '1.0.0', apiVersion: 1, author: 'Test', description: 'Blocked extension',
        contributes: { exporters: [{ id: 'x', title: 'Run', fileExtension: '.exe', export() { return { data: '' }; } }] },
      });
    `);
    let status = 0;
    let stderr = '';
    try {
      execFileSync(process.execPath, [testKitCli, bad], { encoding: 'utf8', stdio: 'pipe' });
    } catch (error) {
      const err = error as { status?: number; stderr?: string };
      status = err.status ?? 0;
      stderr = err.stderr ?? '';
    }
    expect(status).not.toBe(0);
    expect(stderr).toContain('File extension ".exe" is not allowed.');
  });

  it('loadPlugin enforces app manifest rules (apiVersion, minAppVersion, unknown fields)', () => {
    const futureApi = makeTempPlugin('future-api.plugin.js', 'definePlugin({ apiVersion: 2 });');
    expect(() => loadPlugin(futureApi)).toThrow('This plugin needs a newer Mergen Scope.');

    const futureApp = makeTempPlugin('future-app.plugin.js', `
      definePlugin({ id: 'a', name: 'A', version: '1.0.0', apiVersion: 1, minAppVersion: '99.0.0',
        author: 'A', description: 'A', contributes: {} });
    `);
    expect(() => loadPlugin(futureApp)).toThrow('This plugin needs Mergen Scope 99.0.0 or newer.');
  });
});

describe('plugin-sdk device, fake link, parser, analysis, exporter and samples', () => {
  it('runs a binary WebSocket device with delays, readouts, settings, panel updates, progress, logs and lost connection', async () => {
    const file = makeTempPlugin('binary-dev.plugin.js', `
      definePlugin({
        id: 'bin-dev', name: 'Bin Dev', version: '1.0.0', apiVersion: 1, author: 'Test', description: 'Binary test',
        contributes: { devices: [{
          id: 'scope', name: 'Scope', transport: { kind: 'websocket', defaultPort: 8766, binary: true },
          panel: {
            gain: { kind: 'number', title: 'Gain', defaultValue: 1, min: 1, max: 10 },
            state: { kind: 'readout', title: 'State' },
            ping: { kind: 'action', title: 'Ping' },
          },
          async connect(ctx) {
            ctx.log('connected');
            return {
              async identify() {
                await ctx.link.send({ op: 'id' });
                const reply = await ctx.link.receive({ timeoutMs: 2000 });
                ctx.setReadouts({ state: 'Ready' });
                return { model: reply.model };
              },
              check(settings) {
                return settings.gain === 9 ? 'Gain 9 not calibrated.' : null;
              },
              async action(id) {
                if (id === 'ping') {
                  ctx.setSettings({ gain: 4 });
                  ctx.setPanel({
                    gain: { kind: 'number', title: 'Gain', defaultValue: 1, min: 1, max: 5 },
                    state: { kind: 'readout', title: 'State' },
                    ping: { kind: 'action', title: 'Ping' },
                  });
                }
              },
              async read(settings) {
                ctx.setProgress(0.5, 'Reading bytes');
                await ctx.link.send(new Uint8Array([settings.gain]));
                const bytes = await ctx.link.receive({ timeoutMs: 2000 });
                if (!(bytes instanceof Uint8Array)) throw new Error('Expected Uint8Array');
                ctx.setPartialReading({
                  kind: 'traces', name: 'Frame',
                  traces: [{ id: 'ch1', name: 'CH1', domain: 'time', x: { start: 0, step: 1 }, y: Array.from(bytes.slice(0, 2)), yUnit: 'V' }],
                }, 2);
                return {
                  kind: 'traces', name: 'Frame',
                  traces: [{ id: 'ch1', name: 'CH1', domain: 'time', x: { start: 0, step: 1 }, y: Array.from(bytes), yUnit: 'V' }],
                };
              },
              async close() { ctx.log('closed'); },
            };
          },
        }] },
      });
    `);

    const link = createFakeLink([
      { expect: { op: 'id' }, delayMs: 10, reply: { model: 'Binary Scope' } },
      { expect: new Uint8Array([4]), delayMs: 10, reply: new Uint8Array([10, 20, 30]) },
    ]);

    const device = await connectDevice(file, { link });
    expect(device.identity).toEqual({ model: 'Binary Scope' });
    expect(device.readouts).toEqual({ state: 'Ready' });
    expect(device.logs).toContain('connected');

    expect(await device.check({ gain: 9 })).toMatchObject({ ok: false, reason: 'Gain 9 not calibrated.' });
    await device.action('ping');
    expect(device.settings).toEqual({ gain: 4 });
    expect(device.panels.length).toBeGreaterThanOrEqual(2);
    expect(device.panel?.gain).toMatchObject({ kind: 'number', max: 5 });

    const reading = await device.read();
    expect(reading.kind).toBe('traces');
    if (reading.kind === 'traces') {
      expect(Array.from(reading.traces[0]?.y ?? [])).toEqual([10, 20, 30]);
    }
    expect(device.progress.some((p) => p?.fraction === 0.5 && p.text === 'Reading bytes')).toBe(true);
    expect(device.partialReadings).toMatchObject([{ endX: 2, reading: { kind: 'traces', traces: [{ id: 'ch1' }] } }]);
    link.assertDone();

    // Simulate a lost connection while idle.
    link.lose('Bridge stopped.');
    expect(device.status).toMatchObject({ phase: 'error', errorKind: 'connection', error: 'Bridge stopped.' });
    await device.close();
  });

  it('returns skipped readings and stops a running read', async () => {
    const file = makeTempPlugin('skips.plugin.js', `
      definePlugin({
        id: 'skips', name: 'Skips', version: '1.0.0', apiVersion: 1, minAppVersion: '0.7.0', author: 'Test', description: 'Waits for a trigger',
        contributes: { devices: [{
          id: 'dev', name: 'Dev', transport: { kind: 'none' },
          panel: { wait: { kind: 'boolean', title: 'Wait', defaultValue: false } },
          async connect(ctx) {
            if (!ctx.has('skipped-readings') || !ctx.has('stop-reading')) throw new Error('Missing feature.');
            return {
              async identify() { return { model: 'Dev' }; },
              read(settings, { signal }) {
                if (!settings.wait) return Promise.resolve({ kind: 'skipped', reason: 'No trigger' });
                return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Stopped.'))));
              },
              async close() {},
            };
          },
        }] },
      });
    `);
    const device = await connectDevice(file);
    expect(await device.read()).toEqual({ kind: 'skipped', reason: 'No trigger' });
    const reading = device.read({ wait: true });
    device.stop();
    expect(await reading).toEqual({ kind: 'skipped' });
    expect(device.status.phase).toBe('ready');
    await device.close();
  });

  it('refuses binary frames when transport does not declare binary: true', async () => {
    const file = makeTempPlugin('no-bin.plugin.js', `
      definePlugin({
        id: 'no-bin', name: 'No Bin', version: '1.0.0', apiVersion: 1, author: 'Test', description: 'JSON only',
        contributes: { devices: [{
          id: 'dev', name: 'Dev', transport: { kind: 'websocket', defaultPort: 8767 },
          async connect(ctx) {
            return {
              async identify() {
                await ctx.link.send(new Uint8Array([1]));
                return { model: 'X' };
              },
              async read() { return { kind: 'traces', name: 'X', traces: [] }; },
              async close() {},
            };
          },
        }] },
      });
    `);
    await expect(connectDevice(file, { link: createFakeLink() })).rejects.toThrow('Binary WebSocket messages require binary: true');
  });

  it('refuses what the app refuses: changed JSON values, an invalid check result, and a missing second trace', async () => {
    const device = (connect: string, transport: string) => makeTempPlugin('strict.plugin.js', `
      definePlugin({
        id: 'strict', name: 'Strict', version: '1.0.0', apiVersion: 1, author: 'Test', description: 'Strict',
        contributes: { devices: [{ id: 'dev', name: 'Dev', transport: ${transport}, async connect(ctx) { ${connect} } }] },
      });
    `);
    const session = (identify: string, check = 'null') => `return {
      async identify() { ${identify} return { model: 'X' }; }, check() { return ${check}; },
      async read() { return { kind: 'traces', name: 'X', traces: [] }; }, async close() {},
    };`;
    const websocket = "{ kind: 'websocket', defaultPort: 8767 }";
    for (const value of ['{ a: undefined }', '{ a: NaN }', 'new Map()']) {
      await expect(connectDevice(device(session(`await ctx.link.send(${value});`), websocket), { link: createFakeLink() }))
        .rejects.toThrow(/Invalid plugin message/);
    }
    const none = "{ kind: 'none' }";
    const encodes = await connectDevice(device(session(
      "if (!(new TextEncoder().encode('x') instanceof Uint8Array)) throw new Error('Wrong realm.');"), none));
    expect(await encodes.check({})).toMatchObject({ ok: true });
    await encodes.close();
    const invalid = await connectDevice(device(session('', 'Promise.resolve(undefined)'), none));
    expect(await invalid.check({})).toMatchObject({ ok: false });
    await invalid.close();

    const analysis = makeTempPlugin('two.plugin.js', `
      definePlugin({
        id: 'two', name: 'Two', version: '1.0.0', apiVersion: 1, author: 'Test', description: 'Two traces',
        contributes: { analyses: [
          { id: 'both', title: 'Both', description: 'Both', accepts: ['network'], secondTrace: { title: 'Reference' },
            compute: (input) => ({ note: input.secondTrace.name + String(input.network) }) },
          { id: 'one', title: 'One', description: 'One', accepts: ['spectrum'], compute: (input) => ({ note: String(input.secondTrace) }) },
        ] },
      });
    `);
    const trace = sampleSpectrumTrace();
    await expect(runAnalysis(analysis, { trace, parameter: 'S11', markers: [] }, {}, { analysisId: 'both' })).rejects.toThrow('Pick a trace for Reference.');
    expect((await runAnalysis(analysis, { trace, secondTrace: trace, parameter: 'S11', markers: [] }, {}, { analysisId: 'both' })).result.note)
      .toBe('Spectrumundefined');
    expect((await runAnalysis(analysis, { trace, secondTrace: trace, markers: [] }, {}, { analysisId: 'one' })).result.note).toBe('undefined');
  });

  it('provides valid sample traces, networks, analysis inputs and export inputs', async () => {
    const time = sampleTimeTrace();
    const spec = sampleSpectrumTrace();
    const onePort = sampleOnePortNetwork();
    const twoPort = sampleTwoPortNetwork();

    expect(validateDeviceReading({ kind: 'traces', name: 'T', traces: [time] }).ok).toBe(true);
    expect(validateDeviceReading({ kind: 'traces', name: 'S', traces: [spec] }).ok).toBe(true);
    expect(validateDeviceReading({ kind: 'network', network: onePort }).ok).toBe(true);
    expect(validateDeviceReading({ kind: 'network', network: twoPort }).ok).toBe(true);

    const analysisIn = sampleAnalysisInput('network');
    expect(analysisIn.network?.ports).toBe(1);
    const exportIn = sampleExportInput();
    expect(exportIn.traces.length).toBe(1);
    expect(exportIn.networks.length).toBe(1);

    // Quick sanity check of runParser / runAnalysis / runExporter validation errors.
    const badResults = makeTempPlugin('bad-results.plugin.js', `
      definePlugin({
        id: 'bad-res', name: 'Bad Res', version: '1.0.0', apiVersion: 1, author: 'Test', description: 'Bad outputs',
        contributes: {
          parsers: [{ id: 'p', name: 'P', extensions: ['.x'], detect() { return 'yes'; }, parse() { return {}; } }],
          analyses: [{ id: 'a', title: 'A', description: 'A', accepts: ['spectrum'], compute() { return { note: 'x'.repeat(501) }; } }],
          exporters: [{ id: 'e', title: 'E', fileExtension: '.txt', export() { return { data: 123 }; } }],
        },
      });
    `);
    await expect(runParser(badResults, { fileName: 'a.x', bytes: new Uint8Array([1]) }))
      .rejects.toThrow('Parser detection must return true or false.');
    await expect(runAnalysis(badResults, sampleAnalysisInput('spectrum')))
      .rejects.toThrow('Analysis note may contain at most 500 characters.');
    await expect(runExporter(badResults, sampleExportInput()))
      .rejects.toThrow('Export data must be text or a Uint8Array.');
    expect(validateAnalysisResult({ values: [{ label: 'A', value: 1 }] }).ok).toBe(true);
    expect(validateExportResult({ data: 'ok' }).ok).toBe(true);
  });
});
