import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel as NodeMessageChannel, Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeviceRunner } from '../../src/domain/device-runner';
import type { DeviceStatus } from '../../src/domain/device-runner';
import type { NormalizedPluginData } from '../../src/domain/plugin-reading';
import { openSerialLink } from '../../src/plugins/links/serial-link';
import { openPluginRunner } from '../../src/plugins/plugin-runner';
import type { PluginRunner } from '../../src/plugins/plugin-runner';
import { externalDevice, readPluginManifest } from '../../src/plugins/sandbox';
import { BUILTIN_PLUGINS } from '../../src/plugins/registry';
import { createSandboxPeer } from '../../src/plugins/sandbox/peer';
import type { PeerCallbacks } from '../../src/plugins/sandbox/peer';
import { makeWorkerSource } from '../../src/plugins/sandbox/worker-bootstrap';
import type { AnalysisInput, DeviceLink, ExportInput, FormValues, MessageLink, PluginNetwork, PluginTraceInput } from '../../src/types/plugin';
import {
  connectDevice,
  createFakeLink,
  createFakeSerial,
  loadPlugin,
  runAnalysis,
  runExporter,
  runParser,
} from '../../plugin-sdk/test-kit.mjs';
import { buildSimulatedPlugins } from '../../scripts/build-simulated-plugins.mjs';

const harness = vi.hoisted(() => ({ exits: [] as Promise<number>[] }));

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
    const peer = createSandboxPeer(channel.port1 as unknown as MessagePort, {
      ...options,
      remove() {
        harness.exits.push(worker.terminate());
      },
    });
    worker.on('error', (error) => peer.fail(error.message));
    worker.postMessage(channel.port2, [channel.port2]);
    return peer;
  },
}));

const examplesDir = fileURLToPath(new URL('../../examples/plugins', import.meta.url));
const examplePath = (name: string) => resolve(examplesDir, name);

const activeDevices: ReturnType<typeof createDeviceRunner>[] = [];
const activeRunners: PluginRunner[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(activeDevices.splice(0).map((d) => d.disconnect()));
  for (const runner of activeRunners.splice(0)) runner.dispose();
  await Promise.all(harness.exits.splice(0));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function openWorkerDevice(file: string, link: DeviceLink = null) {
  const source = readFileSync(file, 'utf8');
  const checked = await readPluginManifest(source, 1024 * 1024);
  if (!checked.ok) throw new Error(checked.reason);
  const declaration = checked.manifest.contributes.devices?.[0];
  if (!declaration) throw new Error('Expected device contribution.');

  const readings: NormalizedPluginData[] = [];
  const readouts: Record<string, string | number | boolean>[] = [];
  const settingsLog: FormValues[] = [];
  const statuses: DeviceStatus[] = [];
  const runner = createDeviceRunner({
    device: externalDevice({ manifest: checked.manifest, source }, declaration, 1024 * 1024),
    openLink: async () => ({ link, close: async () => {} }),
    onReading: (reading) => { readings.push(reading); },
    onStatus: (status) => { statuses.push(status); },
    onReadouts: (values) => { readouts.push({ ...values }); },
    onSettings: (values) => { settingsLog.push({ ...values }); },
  });
  activeDevices.push(runner);
  await runner.connect();
  expect(statuses.at(-1)?.phase).toBe('ready');
  return { runner, readings, readouts, settingsLog, statuses };
}

async function openWorkerRunner(file: string): Promise<PluginRunner> {
  const source = readFileSync(file, 'utf8');
  const checked = await readPluginManifest(source, 1024 * 1024);
  if (!checked.ok) throw new Error(checked.reason);
  const runner = openPluginRunner({ manifest: checked.manifest, source });
  activeRunners.push(runner);
  return runner;
}

describe('esp32-voltage.plugin.js', () => {
  const file = examplePath('esp32-voltage.plugin.js');
  /** Behaves like examples/esp32/voltage: 1.5 V, or 0.5 V in every second point. */
  function board() {
    return (text: string): string | Uint8Array | undefined => {
      if (text === 'id\n') return 'MERGEN-VOLTAGE 1.0\r\n';
      const capture = /^capture (\d+) (\d+)\n$/.exec(text);
      if (!capture) return undefined;
      const points = Number(capture[2]);
      const data = new DataView(new ArrayBuffer(points * 2));
      for (let i = 0; i < points; i += 1) data.setUint16(i * 2, i % 2 ? 500 : 1500, true);
      return Buffer.concat([Buffer.from(`DATA ${points}\n`), Buffer.from(data.buffer), Buffer.from(`END ${(points - 1) * 1000}\n`)]);
    };
  }

  it('works through the test kit', async () => {
    const serial = createFakeSerial(board(), { usbVendorId: 0x303a });
    serial.push('ESP-ROM:esp32c5\r\nBuild');
    const dev = await connectDevice(file, { serial });
    expect(dev.identity).toEqual({ model: 'ESP32 voltage', firmware: '1.0' });
    const reading = await dev.read({ rate: 1000, points: 250 });
    if (reading.kind !== 'traces') throw new Error('Expected a waveform.');
    expect(Array.from(reading.traces[0]?.y.slice(0, 2) ?? [])).toEqual([1.5, 0.5]);
    expect(reading.traces[0]?.x[249]).toBeCloseTo(0.249, 9);
    expect(dev.readouts).toEqual({ average: 1 });
    expect(dev.partialReadings.length).toBeGreaterThan(0);
    expect(serial.written).toEqual(['id\n', 'capture 1000 250\n']);
    serial.lose();
    expect(dev.status).toMatchObject({ phase: 'error', error: 'The USB device was disconnected.' });
    await dev.close();
    await expect(connectDevice(file, {})).rejects.toThrow('pass { serial: createFakeSerial(...) }');
  });

  it('asks for nothing when it is stopped while it clears old data, and refuses endless readings', async () => {
    const serial = createFakeSerial(board());
    const dev = await connectDevice(file, { serial });
    expect(await dev.check({ rate: 10, points: 20000 })).toMatchObject({ ok: false, reason: expect.stringContaining('at most 500 s') });
    const reading = dev.read({ rate: 1000, points: 100 });
    await vi.waitFor(() => expect(dev.status.phase).toBe('reading'), { interval: 1 });
    dev.stop();
    expect(await reading).toEqual({ kind: 'skipped' });
    expect(serial.written.some((text: string) => text.startsWith('capture'))).toBe(false);
    await dev.close();
  });

  it('says what to do when the board runs another program', async () => {
    await expect(connectDevice(file, { serial: createFakeSerial(() => 'ESP32 got "id"\n') })).rejects.toThrow('Upload examples/esp32/voltage');
  });

  it('works through the serialized worker on a port like the browser gives', async () => {
    const answer = board();
    let answering = true;
    const written: string[] = [];
    let output: ReadableStreamDefaultController<Uint8Array> | undefined;
    const port = {
      readable: new ReadableStream<Uint8Array>({ start(controller) { output = controller; } }),
      writable: new WritableStream<Uint8Array>({ write(chunk) {
        const text = new TextDecoder().decode(chunk);
        written.push(text);
        const reply = answering ? answer(text) : undefined;
        if (reply === undefined) return;
        const all = typeof reply === 'string' ? new TextEncoder().encode(reply) : Uint8Array.from(reply);
        for (let at = 0; at < all.length; at += 61) output?.enqueue(all.slice(at, at + 61));
      } }),
      getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
      open: async () => undefined, close: async () => undefined,
    };
    vi.stubGlobal('navigator', { serial: { getPorts: async () => [port], requestPort: async () => port } });
    try {
      const { link } = await openSerialLink({ kind: 'serial', baudRate: 115200 }, vi.fn(), new AbortController().signal);
      const { runner, readings, statuses } = await openWorkerDevice(file, link);
      expect(statuses.at(-1)?.identity).toEqual({ model: 'ESP32 voltage', firmware: '1.0' });
      await runner.readOnce({ rate: 1000, points: 1000 });
      expect(readings).toHaveLength(1);
      expect(readings[0]?.kind === 'traces' && readings[0].traces[0]?.y).toHaveLength(1000);

      answering = false;
      const stopped = runner.readOnce({ rate: 1000, points: 900 });
      await vi.waitFor(() => expect(written.at(-1)).toBe('capture 1000 900\n'));
      runner.pause();
      await stopped;
      expect(statuses.at(-1)?.phase).toBe('ready');
      expect(written.at(-1)).toBe('stop\n');
      output?.enqueue(new TextEncoder().encode('DATA 900\nleft over'));
      answering = true;
      await runner.readOnce({ rate: 1000, points: 20 });
      expect(readings.at(-1)?.kind === 'traces' && readings).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('simulated devices as plugin files', () => {
  it('give the same panel and the same readings in the worker as the built-in ones', async () => {
    const files = await buildSimulatedPlugins();
    expect(files.map(({ fileName }: { fileName: string }) => fileName)).toEqual([
      'simulated-vna.plugin.js', 'simulated-oscilloscope.plugin.js', 'simulated-spectrum-analyzer.plugin.js',
    ]);
    const folder = mkdtempSync(join(tmpdir(), 'mergen-simulated-'));
    tempDirs.push(folder);
    for (const { fileName, code } of files) {
      const file = join(folder, fileName);
      writeFileSync(file, code);
      const id = loadPlugin(file).contributes.devices[0].id;
      const builtin = BUILTIN_PLUGINS.flatMap((plugin) => plugin.contributes.devices ?? []).find((device) => device.id === id);
      if (!builtin) throw new Error(`No built-in ${id}.`);
      const expected: NormalizedPluginData[] = [];
      const direct = createDeviceRunner({
        device: builtin, openLink: async () => ({ link: null, close: async () => {} }), onStatus() {},
        onReading: (reading) => { expected.push(reading); },
      });
      activeDevices.push(direct);
      await direct.connect();
      const fromFile = await openWorkerDevice(file);
      for (let i = 0; i < 2; i += 1) {
        await direct.readOnce();
        await fromFile.runner.readOnce();
      }
      expect(fromFile.statuses.at(-1)?.panel, id).toEqual(builtin.panel);
      expect(expected, id).toHaveLength(2);
      expect(fromFile.readings, id).toEqual(expected);
    }
  }, 30_000);
});

describe('bridge-vna.plugin.js', () => {
  const file = examplePath('bridge-vna.plugin.js');
  const sweepReply = {
    z0: 50,
    freqHz: [800e6, 1000e6, 1200e6],
    s: {
      S11: { re: [0.2, 0.05, 0.2], im: [0, 0, 0] },
      S21: { re: [0.1, 0.9, 0.1], im: [0, 0, 0] },
    },
  };

  it('works through the test kit', async () => {
    const manifest = loadPlugin(file);
    expect(manifest.id).toBe('bridge-vna');

    const link = createFakeLink([
      { expect: { id: 1, op: 'identify' }, reply: { id: 1, result: { model: 'Bench VNA', firmware: '2.1' } } },
      { expect: { id: 2, op: 'read', startHz: 800e6, stopHz: 1200e6, points: 3, measure: 'S11 + S21' }, reply: { id: 2, result: sweepReply } },
      { expect: { id: 3, op: 'close' }, reply: { id: 3, result: null } },
    ]);
    const dev = await connectDevice(file, { link });
    expect(dev.identity).toEqual({ model: 'Bench VNA', firmware: '2.1' });
    expect(await dev.check({ startHz: 1200e6, stopHz: 800e6 })).toMatchObject({ ok: false, reason: 'Stop must be above Start.' });
    const reading = await dev.read({ points: 3 });
    expect(reading).toEqual({
      kind: 'network',
      network: { name: 'Bench VNA', ports: 2, z0: 50, freqHz: sweepReply.freqHz, s: sweepReply.s },
    });
    await dev.close();
    link.assertDone();
  });

  it('works through the serialized worker', async () => {
    const replies = [
      { id: 1, result: { model: 'Bench VNA', firmware: '2.1' } },
      { id: 2, result: sweepReply },
      { id: 3, result: null },
    ];
    const link: MessageLink = {
      send: async () => {},
      receive: async () => replies.shift(),
    };
    const worker = await openWorkerDevice(file, link);
    expect(worker.statuses.at(-1)?.identity).toEqual({ model: 'Bench VNA', firmware: '2.1' });
    await worker.runner.readOnce({ startHz: 800e6, stopHz: 1200e6, points: 3, measure: 'S11 + S21' });
    expect(worker.readings[0]).toEqual({
      kind: 'network',
      network: { name: 'Bench VNA', ports: 2, z0: 50, freqHz: sweepReply.freqHz, s: sweepReply.s },
    });
    await worker.runner.disconnect();
  });
});

describe('simulated-spectrum.plugin.js', () => {
  const file = examplePath('simulated-spectrum.plugin.js');

  function verifySpectrumMath(reading: NormalizedPluginData) {
    // 50 MHz to 250 MHz across 1001 points -> step = 0.2 MHz.
    // Index 125 = 75 MHz (carrier = -22 dBm), index 500 = 150 MHz (-49 dBm), index 875 = 225 MHz (-62 dBm).
    expect(reading.kind).toBe('traces');
    if (reading.kind !== 'traces') return;
    const trace = reading.traces[0];
    expect(trace).toMatchObject({ id: 'spectrum', domain: 'frequency', yUnit: 'dBm' });
    expect(trace?.x[0]).toBe(50e6);
    expect(trace?.x[125]).toBe(75e6);
    expect(trace?.y[125]).toBeCloseTo(-22, 4);
    expect(trace?.y[500]).toBeCloseTo(-49, 4);
    expect(trace?.y[875]).toBeCloseTo(-62, 4);
  }

  it('works through the test kit with hand-verified spectrum levels, RBW scaling, clamping and action', async () => {
    const dev = await connectDevice(file);
    expect(dev.identity).toEqual({ model: 'Example Spectrum Analyzer', firmware: '1.0' });
    expect(await dev.check({ start: 200e6, stop: 100e6 })).toMatchObject({ ok: false });

    const sweep = await dev.read();
    verifySpectrumMath(sweep);
    expect(dev.readouts).toEqual({ sweeps: 1, peakPower: -22 });

    // Disabling harmonics removes the 150 MHz tone (falls to ~ -115 dBm noise floor for 100 kHz RBW).
    const noHarm = await dev.read({ showHarmonics: false });
    if (noHarm.kind === 'traces') {
      expect(noHarm.traces[0]?.y[500]).toBeLessThan(-100);
    }

    // Reference level clips the -22 dBm carrier to -30 dBm.
    const clipped = await dev.read({ referenceLevel: -30, showHarmonics: true });
    if (clipped.kind === 'traces') {
      expect(clipped.traces[0]?.y[125]).toBeCloseTo(-30, 4);
    }

    // RBW wider than span (1 MHz > 50 kHz span) is automatically coerced to 10 kHz via ctx.setSettings.
    const narrow = await dev.read({ start: 70e6, stop: 70.05e6, rbw: '1 MHz', referenceLevel: 0 });
    expect(narrow.kind === 'traces' && narrow.meta?.['Resolution bandwidth']).toBe('10 kHz');
    expect(dev.settings.rbw).toBe('10 kHz');

    // Action resets sweep counter readout.
    await dev.action('resetCounter');
    expect(dev.readouts).toEqual({ sweeps: 0 });
    await dev.close();
  });

  it('works through the serialized worker', async () => {
    const worker = await openWorkerDevice(file);
    await worker.runner.readOnce();
    expect(worker.readings).toHaveLength(1);
    const first = worker.readings[0];
    if (first) verifySpectrumMath(first);
    expect(worker.readouts.at(-1)).toEqual({ sweeps: 1, peakPower: -22 });
    await worker.runner.action('resetCounter');
    expect(worker.readouts.at(-1)).toEqual({ sweeps: 0 });
    await worker.runner.disconnect();
  });
});

describe('simulated-scope.plugin.js', () => {
  const file = examplePath('simulated-scope.plugin.js');

  function verifyScopeSine(reading: NormalizedPluginData) {
    // 1 kHz sine at 100 kSa/s -> 100 samples/cycle, amplitude 2 V, noise 0 V.
    // CH1 = sin(2*pi*i/100): i=0 -> 0, i=25 -> +2.
    // CH2 = sin(2*pi*(i/100 + 0.25)) = cos(2*pi*i/100): i=0 -> +2, i=25 -> 0.
    expect(reading.kind).toBe('traces');
    if (reading.kind !== 'traces') return;
    const [ch1, ch2] = reading.traces;
    expect(ch1?.x[1]).toBeCloseTo(1 / 100e3, 12);
    expect(ch1?.y[0]).toBeCloseTo(0, 5);
    expect(ch1?.y[25]).toBeCloseTo(2, 5);
    expect(ch2?.y[0]).toBeCloseTo(2, 5);
    expect(ch2?.y[25]).toBeCloseTo(0, 5);
  }

  it('works through the test kit with hand-verified sine quadrature and square duty cycle', async () => {
    const dev = await connectDevice(file);
    expect(dev.readouts).toEqual({ channels: 2 });
    expect(await dev.check({ recordLength: 500_001 })).toMatchObject({ ok: false });

    const sine = await dev.read({ sampleRate: 100e3, recordLength: 200, waveform: 'Sine', amplitude: 2, noise: 0 });
    verifyScopeSine(sine);

    // 100 samples/cycle, 25% duty cycle -> exactly 25 high (+2 V) and 75 low (-2 V) samples per cycle.
    const square = await dev.read({ sampleRate: 100e3, recordLength: 100, waveform: 'Square', dutyCycle: 25, amplitude: 2, noise: 0 });
    expect(square.kind).toBe('traces');
    if (square.kind === 'traces') {
      const ch1 = square.traces[0]?.y ?? new Float64Array();
      const highs = Array.from(ch1).filter((v) => v > 0).length;
      const lows = Array.from(ch1).filter((v) => v < 0).length;
      expect(highs).toBe(25);
      expect(lows).toBe(75);
      expect(square.meta?.['Duty cycle']).toBe('25%');
    }
    await dev.close();
  });

  it('works through the serialized worker', async () => {
    const worker = await openWorkerDevice(file);
    expect(worker.readouts.at(-1)).toEqual({ channels: 2 });
    await worker.runner.readOnce({
      sampleRate: 100e3, recordLength: 200, waveform: 'Sine', dutyCycle: 50, amplitude: 2, noise: 0,
    });
    const first = worker.readings[0];
    expect(first).toBeDefined();
    if (first) verifyScopeSine(first);
    await worker.runner.disconnect();
  });
});

describe('text-log-parser.plugin.js and sample-logger.mlog', () => {
  const file = examplePath('text-log-parser.plugin.js');
  const sampleBytes = new Uint8Array(readFileSync(examplePath('sample-logger.mlog')));

  function verifyParsedSample(data: NormalizedPluginData | undefined) {
    expect(data?.kind).toBe('traces');
    if (!data || data.kind !== 'traces') return;
    expect(data.name).toBe('1 kHz Quadrature Capture');
    expect(data.traces).toHaveLength(2);
    expect(Array.from(data.traces[0]?.x ?? [])).toEqual([0, 0.00025, 0.0005, 0.00075, 0.001]);
    expect(Array.from(data.traces[0]?.y ?? [])).toEqual([0, 1, 0, -1, 0]);
    expect(Array.from(data.traces[1]?.y ?? [])).toEqual([1, 0, -1, 0, 1]);
    expect(data.traces[0]).toMatchObject({ id: 'ch1', domain: 'time', yUnit: 'V' });
    expect(data.meta).toEqual({ Format: 'Bench Logger v1', 'X column': 'time_s' });
  }

  it('works through the test kit (detect, parse, bad input, cancellation)', async () => {
    const ok = await runParser(file, { fileName: 'sample-logger.mlog', bytes: sampleBytes });
    expect(ok.detected).toBe(true);
    verifyParsedSample(ok.data);

    const other = await runParser(file, { fileName: 'other.mlog', bytes: 'not a mergen log\n0,1\n1,2\n' });
    expect(other.detected).toBe(false);
    expect(other.data).toBeUndefined();

    const nonIncreasing = '# MERGEN-LOG v1\n# domain: time\n# columns: t, ch1\n1, 0\n1, 1\n';
    await expect(runParser(file, { fileName: 'bad.mlog', bytes: nonIncreasing })).rejects.toThrow(/non-increasing/);

    // A blank cell is missing data; it must never be read as 0.
    const header = '# MERGEN-LOG v1\n# domain: time\n# unit: V\n# columns: t, ch1\n';
    await expect(runParser(file, { fileName: 'gap.mlog', bytes: `${header}0,1\n1,\n` })).rejects.toThrow('Row 2, column 2 is empty');
    await expect(runParser(file, { fileName: 'gap.mlog', bytes: `${header} ,1\n1,2\n` })).rejects.toThrow('Row 1 has a missing');

    const ac = new AbortController();
    ac.abort();
    await expect(runParser(file, { fileName: 'sample-logger.mlog', bytes: sampleBytes }, { signal: ac.signal }))
      .rejects.toThrow(/cancelled|abort/i);
  });

  it('works through the serialized worker', async () => {
    const runner = await openWorkerRunner(file);
    await expect(runner.detect('mlog', { fileName: 'sample-logger.mlog', head: sampleBytes })).resolves.toBe(true);
    await expect(runner.detect('mlog', { fileName: 'other.mlog', head: new TextEncoder().encode('hello') })).resolves.toBe(false);
    const parsed = await runner.parse('mlog', { fileName: 'sample-logger.mlog', bytes: sampleBytes });
    verifyParsedSample(parsed);
  });
});

describe('antenna-swr-bandwidth.plugin.js', () => {
  const file = examplePath('antenna-swr-bandwidth.plugin.js');

  function makeNetworkInput(freqHz: number[], gammaMag: number[], key = 'S11'): AnalysisInput {
    const network: PluginNetwork = {
      name: 'Test Antenna',
      ports: key === 'S22' ? 2 : 1,
      z0: 50,
      freqHz,
      s: { [key]: { re: gammaMag, im: gammaMag.map(() => 0) } },
    };
    const trace: PluginTraceInput = {
      id: key,
      name: `Test Antenna ${key}`,
      domain: 'frequency',
      x: Float64Array.from(freqHz),
      y: Float64Array.from(gammaMag, (g) => 20 * Math.log10(Math.max(g, 1e-12))),
      yUnit: 'dB',
    };
    return { trace, network, parameter: key, markers: [] };
  }

  // Hand-worked case 1: f = [10, 20, 30] MHz, |Gamma| = [0.5, 0.2, 0.5], SWR limit L = 2.0.
  // Gamma_L = (2 - 1)/(2 + 1) = 1/3.
  // Low edge:  10 + ((1/3 - 0.5)/(0.2 - 0.5)) * 10 = 10 + 50/9 = 15.555555... MHz.
  // High edge: 20 + ((1/3 - 0.2)/(0.5 - 0.2)) * 10 = 20 + 40/9 = 24.444444... MHz.
  // Bandwidth: 80/9 MHz = 8.888888... MHz; Center: 20 MHz; Fractional BW = 44.44%.
  // Best SWR: (1 + 0.2)/(1 - 0.2) = 1.5 at 20 MHz.
  const passInput = makeNetworkInput([10e6, 20e6, 30e6], [0.5, 0.2, 0.5]);

  // Hand-worked case 2 (never met): |Gamma| = [0.6, 0.5, 0.6] -> min SWR = 3.0 > 2.0.
  const failInput = makeNetworkInput([10e6, 20e6, 30e6], [0.6, 0.5, 0.6]);

  // Hand-worked case 3 (clipped at lower boundary): |Gamma| = [0.2, 0.1, 0.5].
  // Low edge clamped to 10 MHz (no extrapolation!); high edge = 20 + ((1/3 - 0.1)/0.4)*10 = 25.833333... MHz.
  const clippedInput = makeNetworkInput([10e6, 20e6, 30e6], [0.2, 0.1, 0.5]);

  function verifyPass(result: Awaited<ReturnType<typeof runAnalysis>>['result']) {
    const val = (label: string) => result.values?.find((v) => v.label === label)?.value;
    expect(Number(val('Bandwidth'))).toBeCloseTo((80 / 9) * 1e6, 2);
    expect(Number(val('Lower edge'))).toBeCloseTo((10 + 50 / 9) * 1e6, 2);
    expect(Number(val('Upper edge'))).toBeCloseTo((20 + 40 / 9) * 1e6, 2);
    expect(val('Fractional bandwidth')).toBe(44.44);
    expect(val('Best SWR')).toBe(1.5);
    expect(val('Best frequency')).toBe(20e6);
    expect(result.bands).toHaveLength(1);
    expect(result.bands?.[0]?.from).toBeCloseTo((10 + 50 / 9) * 1e6, 2);
    expect(result.bands?.[0]?.to).toBeCloseTo((20 + 40 / 9) * 1e6, 2);
    expect(result.marks).toHaveLength(3);
    expect(result.checks?.[0]?.status).toBe('pass');
  }

  it('works through the test kit for pass, never-met, clipped-edge and S22 cases', async () => {
    const pass = await runAnalysis(file, passInput, { limit: 2, port: 'Auto' });
    verifyPass(pass.result);

    const fail = await runAnalysis(file, failInput, { limit: 2, port: 'Auto' });
    expect(fail.result.values?.find((v) => v.label === 'Bandwidth')?.value).toBe('Not met');
    expect(fail.result.values?.find((v) => v.label === 'Best SWR')?.value).toBe(3);
    expect(fail.result.bands).toBeUndefined();
    expect(fail.result.checks?.[0]?.status).toBe('fail');
    expect(fail.result.note).toMatch(/No measured point/);

    const clipped = await runAnalysis(file, clippedInput, { limit: 2, port: 'Auto' });
    expect(clipped.result.bands?.[0]?.from).toBe(10e6);
    expect(clipped.result.bands?.[0]?.to).toBeCloseTo((20 + ((1 / 3 - 0.1) / 0.4) * 10) * 1e6, 2);
    expect(clipped.result.checks?.[0]?.status).toBe('unknown');
    expect(clipped.result.note).toMatch(/no extrapolation/i);

    const s22 = await runAnalysis(file, makeNetworkInput([10e6, 20e6, 30e6], [0.5, 0.2, 0.5], 'S22'), { limit: 2, port: 'S22' });
    expect(s22.result.values?.find((v) => v.label === 'Parameter')?.value).toBe('S22');

    const ac = new AbortController();
    ac.abort();
    await expect(runAnalysis(file, passInput, { limit: 2, port: 'Auto' }, { signal: ac.signal }))
      .rejects.toThrow(/cancelled|abort/i);
  });

  it('works through the serialized worker', async () => {
    const runner = await openWorkerRunner(file);
    const pass = await runner.compute('swr-bandwidth', passInput, { limit: 2, port: 'Auto' });
    verifyPass(pass);
    const fail = await runner.compute('swr-bandwidth', failInput, { limit: 2, port: 'Auto' });
    expect(fail.checks?.[0]?.status).toBe('fail');
    const clipped = await runner.compute('swr-bandwidth', clippedInput, { limit: 2, port: 'Auto' });
    expect(clipped.checks?.[0]?.status).toBe('unknown');
    expect(clipped.bands?.[0]?.from).toBe(10e6);
  });
});

describe('csv-report-exporter.plugin.js', () => {
  const file = examplePath('csv-report-exporter.plugin.js');
  const exportInput: ExportInput = {
    name: 'Bench Pane',
    traces: [{
      id: 'ch1',
      name: 'Channel 1',
      domain: 'time',
      x: new Float64Array([10, 20, 30]),
      y: new Float64Array([1, 3, 5]),
      yUnit: 'V',
    }],
    networks: [],
  };

  function verifyDefaultCsv(data: string | Uint8Array) {
    expect(typeof data).toBe('string');
    if (typeof data !== 'string') return;
    const lines = data.trim().split('\n');
    expect(lines[0]).toBe('Pane,Bench Pane');
    expect(lines[1]).toBe('Note,"Lab, ""A"""');
    expect(lines[3]).toBe('Trace,Domain,Unit,Points,X min,X max,Y min,Y max,Y mean');
    // Hand-worked stats for x=[10,20,30], y=[1,3,5]: points=3, xMin=10, xMax=30, yMin=1, yMax=5, yMean=3.
    expect(lines[4]).toBe('Channel 1,time,V,3,10,30,1,5,3');
    expect(lines[6]).toBe('Trace,X,Y,Unit');
    expect(lines[7]).toBe('Channel 1,10,1,V');
    expect(lines[8]).toBe('Channel 1,20,3,V');
    expect(lines[9]).toBe('Channel 1,30,5,V');
  }

  it('works through the test kit with delimiters, quoting, options and cancellation', async () => {
    const out = await runExporter(file, exportInput, {
      delimiter: 'Comma',
      includeHeader: true,
      comment: 'Lab, "A"',
      includeSamples: true,
      precision: 6,
    });
    expect(out.fileName).toBe('Bench Pane-report.csv');
    verifyDefaultCsv(out.result.data);

    const semi = await runExporter(file, exportInput, {
      delimiter: 'Semicolon',
      includeHeader: false,
      includeSamples: true,
      precision: 4,
    });
    expect(semi.result.data).toBe('Trace;X;Y;Unit\nChannel 1;10;1;V\nChannel 1;20;3;V\nChannel 1;30;5;V\n');

    // X is never rounded, so 1 Hz steps at 2.4 GHz stay distinct.
    const [trace] = exportInput.traces;
    if (!trace) throw new Error('Expected a sample trace.');
    const close = { ...exportInput, traces: [{ ...trace, x: new Float64Array([2_400_000_000, 2_400_000_001, 2_400_000_002]) }] };
    const fine = await runExporter(file, close, { delimiter: 'Comma', includeHeader: false, includeSamples: true, precision: 4 });
    expect(fine.result.data).toBe('Trace,X,Y,Unit\nChannel 1,2400000000,1,V\nChannel 1,2400000001,3,V\nChannel 1,2400000002,5,V\n');

    const ac = new AbortController();
    ac.abort();
    await expect(runExporter(file, exportInput, {}, { signal: ac.signal })).rejects.toThrow(/cancelled|abort/i);
  });

  it('works through the serialized worker', async () => {
    const runner = await openWorkerRunner(file);
    const out = await runner.export('csv-report', exportInput, {
      delimiter: 'Comma',
      includeHeader: true,
      comment: 'Lab, "A"',
      includeSamples: true,
      precision: 6,
    });
    expect(out.fileName).toBe('Bench Pane-report');
    verifyDefaultCsv(out.data);
  });
});

describe('AI reference averaging & hold device template', () => {
  function extractTemplateFile(): string {
    const refPath = resolve(examplesDir, '../../docs/guide/plugin-reference-for-ai.md');
    const doc = readFileSync(refPath, 'utf8').replace(/\r\n/g, '\n');
    const code = doc.match(/### Device with averaging and max\/min hold[\s\S]*?```js\n([\s\S]*?)\n```/)?.[1];
    if (!code) throw new Error('Could not find averaging & hold template in plugin-reference-for-ai.md.');
    const dir = mkdtempSync(join(tmpdir(), 'mergen-avg-hold-'));
    tempDirs.push(dir);
    const file = join(dir, 'average-hold.plugin.js');
    writeFileSync(file, code, 'utf8');
    return file;
  }

  // Hand-worked values at center frequency (index 50 of 101 points, 50..150 MHz) with level = -20 dBm:
  // Sweep 1 (jitter  0): -20 dBm = 0.01  mW
  // Sweep 2 (jitter +10): -10 dBm = 0.10  mW
  // Sweep 3 (jitter -10): -30 dBm = 0.001 mW
  // Average (count = 2):
  //   after sweep 1: 10 * log10(0.01)              = -20.0000 dBm
  //   after sweep 2: 10 * log10((0.01 + 0.10) / 2) = 10 * log10(0.055)  = -12.596373 dBm (NOT -15 dBm!)
  //   after sweep 3: 10 * log10((0.10 + 0.001) / 2)= 10 * log10(0.0505) = -12.967086 dBm
  const avg2AfterTwo = 10 * Math.log10((0.01 + 0.1) / 2);
  const avg2AfterThree = 10 * Math.log10((0.1 + 0.001) / 2);

  it('works through the test kit for linear-power average, max hold, min hold, restart and setting-change reset', async () => {
    const file = extractTemplateFile();
    const manifest = loadPlugin(file);
    expect(manifest.contributes.devices?.[0]?.panel?.count?.shownWhen).toEqual({ field: 'traceMode', values: ['Average'] });

    const dev = await connectDevice(file);

    // Average mode (count = 2): verify exact linear-power (mW) mean, not dB mean.
    const a1 = await dev.read({ traceMode: 'Average', count: 2, level: -20 });
    const a2 = await dev.read();
    const a3 = await dev.read();
    if (a1.kind !== 'traces' || a2.kind !== 'traces' || a3.kind !== 'traces') throw new Error('Expected traces');
    expect(a1.traces).toHaveLength(2);
    expect(a1.traces[0]?.y[50]).toBeCloseTo(-20, 4);
    expect(a1.traces[1]?.y[50]).toBeCloseTo(-20, 4);
    expect(a2.traces[0]?.y[50]).toBeCloseTo(-10, 4);
    expect(a2.traces[1]?.y[50]).toBeCloseTo(avg2AfterTwo, 4);
    expect(a3.traces[0]?.y[50]).toBeCloseTo(-30, 4);
    expect(a3.traces[1]?.y[50]).toBeCloseTo(avg2AfterThree, 4);
    expect(dev.readouts).toEqual({ sweeps: 2 });

    // Max hold: jitter cycle is [0, +10, -10] -> [-20, -10, -30] -> max stays at -10 on sweep 3.
    const mx1 = await dev.read({ traceMode: 'Max hold' });
    const mx2 = await dev.read();
    const mx3 = await dev.read();
    if (mx1.kind !== 'traces' || mx2.kind !== 'traces' || mx3.kind !== 'traces') throw new Error('Expected traces');
    expect(mx1.traces[1]?.y[50]).toBeCloseTo(-20, 4);
    expect(mx2.traces[1]?.y[50]).toBeCloseTo(-10, 4);
    expect(mx3.traces[1]?.y[50]).toBeCloseTo(-10, 4);
    expect(dev.readouts).toEqual({ sweeps: 3 });

    // Restart action clears held max so the next sweep (-20) does not inherit -10.
    await dev.action('restart');
    expect(dev.readouts).toEqual({ sweeps: 0 });
    const afterRestart = await dev.read();
    if (afterRestart.kind !== 'traces') throw new Error('Expected traces');
    expect(afterRestart.traces[1]?.y[50]).toBeCloseTo(-20, 4);
    expect(dev.readouts).toEqual({ sweeps: 1 });

    // Changing level resets accumulated state immediately (sweeps becomes 1).
    const changedLevel = await dev.read({ level: -40 });
    if (changedLevel.kind !== 'traces') throw new Error('Expected traces');
    // readSeq is now 7 (7 % 3 === 1 -> jitter +10), so live = -40 + 10 = -30 dBm, not -20 from before.
    expect(changedLevel.traces[1]?.y[50]).toBeCloseTo(-30, 4);
    expect(dev.readouts).toEqual({ sweeps: 1 });

    // Min hold across two sweeps: readSeq=8 (jitter -10 -> -50 dBm), then readSeq=9 (jitter 0 -> -40 dBm) -> min stays -50.
    const mn1 = await dev.read({ traceMode: 'Min hold' });
    const mn2 = await dev.read();
    if (mn1.kind !== 'traces' || mn2.kind !== 'traces') throw new Error('Expected traces');
    expect(mn1.traces[1]?.y[50]).toBeCloseTo(-50, 4);
    expect(mn2.traces[1]?.y[50]).toBeCloseTo(-50, 4);
    expect(dev.readouts).toEqual({ sweeps: 2 });

    await dev.close();
  });

  it('works through the serialized worker', async () => {
    const file = extractTemplateFile();
    const worker = await openWorkerDevice(file);
    const settings = { start: 50e6, stop: 150e6, points: 101, level: -20, traceMode: 'Average', count: 2 };
    await worker.runner.readOnce(settings);
    await worker.runner.readOnce(settings);
    await worker.runner.readOnce(settings);
    const second = worker.readings[1];
    const third = worker.readings[2];
    expect(second?.kind === 'traces' && second.traces[1]?.y[50]).toBeCloseTo(avg2AfterTwo, 4);
    expect(third?.kind === 'traces' && third.traces[1]?.y[50]).toBeCloseTo(avg2AfterThree, 4);

    // Switch to Max hold, take 3 sweeps, then Restart and verify state cleared.
    const maxSettings = { ...settings, traceMode: 'Max hold' };
    await worker.runner.readOnce(maxSettings);
    await worker.runner.readOnce(maxSettings);
    await worker.runner.readOnce(maxSettings);
    const sixth = worker.readings[5];
    expect(sixth?.kind === 'traces' && sixth.traces[1]?.y[50]).toBeCloseTo(-10, 4);
    await worker.runner.action('restart', maxSettings);
    expect(worker.readouts.at(-1)).toEqual({ sweeps: 0 });
    await worker.runner.readOnce(maxSettings);
    const seventh = worker.readings[6];
    expect(seventh?.kind === 'traces' && seventh.traces[1]?.y[50]).toBeCloseTo(-20, 4);
    await worker.runner.disconnect();
  });
});
