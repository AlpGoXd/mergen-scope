import { describe, expect, it, vi } from 'vitest';
import { hasPluginFeature, makePluginVersionChecks, MAX_EXPORT_BYTES, PLUGIN_FEATURES } from '../../src/domain/plugin-api';
import { pluginTracesToFile, touchstoneToPluginNetwork, traceToPluginInput } from '../../src/domain/plugin-conversion';
import { defaultFormValues, validateFormValues } from '../../src/domain/plugin-form';
import { validateFormSchema, validatePluginManifest } from '../../src/domain/plugin-manifest';
import { metadataFromReading, networkFromReading, networkParameterKey, readingShapeKey, validatePluginData } from '../../src/domain/plugin-reading';
import { validateAnalysisResult, validateDetectResult, validateExportResult, validatePluginProgress } from '../../src/domain/plugin-results';
import { makeWireCopy, READING_WIRE_BYTES, TRACE_WIRE_NODES } from '../../src/plugins/sandbox/protocol';
import { externalPluginDefinition, findAnalysis, findExporter, findParser, pluginContributionLabel } from '../../src/plugins/registry';

it('bounds every kind of analysis result text and reports the offending field', () => {
  const maxLabel = 'l'.repeat(120);
  const maxValue = 'v'.repeat(500);
  expect(validateAnalysisResult({
    values: [{ label: maxLabel, unit: maxLabel, value: maxValue }],
    table: { columns: [maxLabel], rows: [[maxValue]] },
    marks: [{ label: maxLabel, x: 1 }], bands: [{ label: maxLabel, from: 0, to: 2 }],
    checks: [{ label: maxLabel, status: 'unknown', detail: maxLabel }],
  }).ok).toBe(true);
  const cases = [
    [{ values: [{ label: maxLabel + '!', value: 0 }] }, 'Value label', 120],
    [{ values: [{ label: 'Value', unit: maxLabel + '!', value: 0 }] }, 'Value unit', 120],
    [{ values: [{ label: 'Value', value: maxValue + '!' }] }, 'Analysis value', 500],
    [{ table: { columns: [maxLabel + '!'], rows: [] } }, 'Table heading', 120],
    [{ table: { columns: ['Heading'], rows: [[maxValue + '!']] } }, 'Table cell', 500],
    [{ marks: [{ x: 0, label: maxLabel + '!' }] }, 'Mark label', 120],
    [{ bands: [{ from: 0, to: 1, label: maxLabel + '!' }] }, 'Band label', 120],
    [{ checks: [{ label: maxLabel + '!', status: 'pass' }] }, 'Check label', 120],
    [{ checks: [{ label: 'Check', status: 'pass', detail: maxLabel + '!' }] }, 'Check detail', 120],
  ] as const;
  for (const [input, label, limit] of cases) {
    expect(validateAnalysisResult(input)).toEqual({ ok: false, reason: `${label} may contain at most ${limit} characters.` });
  }
});

export const manifestInput = {
  id: 'lab', name: 'Lab', version: '1.1.0', apiVersion: 1, author: 'Lab', description: 'Measurement tools',
  contributes: {
    parsers: [{ id: 'reader', name: 'Reader', extensions: ['.lab'], detect: true }],
    analyses: [{ id: 'bandwidth', title: 'Bandwidth', description: 'Find bandwidth', accepts: ['spectrum'] }],
    exporters: [{ id: 'report', title: 'Report', fileExtension: '.txt' }],
  },
} as const;

const curve = { id: 'ch1', name: 'Channel 1', domain: 'time', x: { start: 0, step: 0.1 }, y: new Float32Array([1, 2]), yUnit: 'v' };
const curves = (...traces: unknown[]) => ({ kind: 'traces', name: 'Scope', traces });

describe('plugin data and conversions', () => {
  it('normalizes axes, preserves metadata, and builds waveform projections', () => {
    const result = validatePluginData({ ...curves(curve), meta: { model: 'Scope', serial: 120 } });
    if (!result.ok || result.reading.kind !== 'traces') throw new Error('Expected trace data.');
    expect(result.reading.traces[0]?.x).toEqual(new Float64Array([0, 0.1]));
    expect(result.reading.traces[0]?.y).toEqual(new Float64Array([1, 2]));
    const file = pluginTracesToFile(result.reading, 'scope-1');
    const trace = file.traces[0];
    if (!trace) throw new Error('Expected waveform trace.');
    expect(file.meta).toEqual({ model: 'Scope', serial: '120' });
    expect(file.datasets?.[0]).toMatchObject({ family: 'waveform', xDomain: 'time', fileId: 'scope-1' });
    expect(file.displayTraces?.[0]).toMatchObject({ id: trace.id, semantics: 'time-amplitude', yUnit: 'V' });
    expect(traceToPluginInput(trace)).toEqual({
      id: trace.id, name: 'Channel 1', domain: 'time', x: new Float64Array([0, 0.1]),
      y: new Float64Array([1, 2]), yUnit: 'V',
    });
  });

  it('converts a representable network without changing numbers', () => {
    const network = { name: 'Bench', ports: 1, z0: 50, freqHz: [20, 30], s: { S11: { re: [0, 1], im: [0, 0] } } };
    expect(touchstoneToPluginNetwork(networkFromReading(network), network.name)).toEqual(network);
  });

  it('leaves S-parameters the device did not measure out of the network', () => {
    const network = { name: 'Bench', ports: 2, z0: 50, freqHz: [20, 30], s: { S11: { re: [0, 1], im: [0, 0] }, S21: { re: [1, 1], im: [0, 0] } } };
    const converted = touchstoneToPluginNetwork(networkFromReading(network), 'x'.repeat(200), metadataFromReading(network));
    expect(converted?.s).toEqual(network.s);
    expect(converted?.name).toHaveLength(120);
  });

  it('keys continuous readings by domain and channel IDs and units independent of order', () => {
    const a = { ...curve, domain: 'time' as const };
    const b = { ...a, id: 'ch2' };
    const key = (traces: (typeof a)[]) => readingShapeKey({ kind: 'traces', name: 'Scope', traces });
    expect(key([a, b])).toBe(key([b, { ...a, name: 'Renamed' }]));
    expect(key([a, b])).not.toBe(key([a, { ...b, yUnit: 'A' }]));
    expect(key([a, b])).not.toBe(key([a]));
  });

  it('accepts exactly one million points and no more than sixty-four curves', () => {
    const y = new Float64Array(1_000_000);
    expect(validatePluginData(curves({ ...curve, y })).ok).toBe(true);
    expect(validatePluginData(curves({ ...curve, y }, { ...curve, id: 'over' })).ok).toBe(false);
    const most = Array.from({ length: 64 }, (_, i) => ({ ...curve, id: `ch${i}` }));
    expect(validatePluginData(curves(...most)).ok).toBe(true);
    expect(validatePluginData(curves(...most, { ...curve, id: 'extra' })).ok).toBe(false);
  });

  it.each([
    { id: 'bad/id' }, { name: '' }, { name: 'x'.repeat(121) }, { domain: 'angle' },
    { x: { start: 1e308, step: 1e308 } }, { x: { start: 1e100, step: 1 } },
    { x: { start: 0, step: 0 } }, { x: { start: 0, step: Infinity } },
    { x: [1, 1] }, { x: [0, 1, 2] }, { x: new Float32Array([1, 0]) },
    { y: [0, NaN] }, { y: [1] }, { y: new Uint8Array(2) }, { y: new Int32Array(2) },
    { y: new DataView(new ArrayBuffer(16)) }, { y: new Array(100_000_000) },
    { yUnit: 'x'.repeat(21) },
  ])('rejects invalid trace fields %#', (change) => {
    expect(validatePluginData(curves({ ...curve, ...change })).ok).toBe(false);
  });

  it('rejects mixed domains, duplicate IDs, accessors, throwing proxies and reserved keys', () => {
    const getter = vi.fn(() => [1, 2]);
    const hostile = Object.defineProperty({ ...curve }, 'y', { get: getter, enumerable: true });
    const array = [0, 1];
    Object.defineProperty(array, 1, { get: getter });
    expect(validatePluginData(curves(hostile)).ok).toBe(false);
    expect(validatePluginData(curves({ ...curve, y: array })).ok).toBe(false);
    expect(getter).not.toHaveBeenCalled();
    const proxy = new Proxy(curve, { getPrototypeOf() { throw new Error('Bad record'); } });
    expect(validatePluginData(curves(proxy)).ok).toBe(false);
    expect(validatePluginData(curves(curve, curve)).ok).toBe(false);
    expect(validatePluginData(curves(curve, { ...curve, id: 'ch2', domain: 'frequency' })).ok).toBe(false);
    expect(validatePluginData({ ...curves(curve), meta: JSON.parse('{"__proto__":"bad"}') }).ok).toBe(false);
  });
});

describe('analysis, export, detection and progress results', () => {
  const values = Array.from({ length: 40 }, (_, i) => ({ label: String(i), value: i, unit: 'Hz' }));
  const checks = Array.from({ length: 20 }, () => ({ label: 'test', status: 'unknown' }));
  const marks = Array.from({ length: 50 }, () => ({ x: 0, label: 'marker' }));
  const bands = Array.from({ length: 20 }, () => ({ from: 0, to: 1, label: 'band' }));
  const traces = Array.from({ length: 8 }, (_, i) => ({ ...curve, id: `ch${i}` }));
  const columns = Array.from({ length: 20 }, (_, i) => String(i));
  const rows = Array.from({ length: 1000 }, () => columns.map(() => 2));
  const table = { columns, rows };

  it('accepts each documented analysis limit and normalizes returned curves', () => {
    const result = validateAnalysisResult({ values, checks, marks, bands, traces, table, note: 'x'.repeat(500) });
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.traces?.[0]?.y).toEqual(new Float64Array([1, 2]));
    expect(result.value.table?.rows).toHaveLength(1000);
  });

  it.each([
    { values: [...values, values[0]] }, { values: [{ label: 'Value', value: NaN }] },
    { checks: [...checks, checks[0]] }, { checks: [{ label: 'Check', status: 'maybe' }] },
    { bands: [...bands, bands[0]] }, { bands: [{ from: 2, to: 1 }] },
    { marks: [...marks, marks[0]] }, { marks: [{ x: Infinity }] },
    { traces: [...traces, { ...curve, id: 'extra' }] },
    { table: { columns: ['A'], rows: [[1, 2]] } }, { table: { columns: [...columns, 'extra'], rows } },
    { table: { columns, rows: [...rows, rows[0]] } }, { note: 'x'.repeat(501) },
  ])('rejects invalid and over-limit analysis results %#', (input) => {
    expect(validateAnalysisResult(input).ok).toBe(false);
  });

  it('accepts text by UTF-8 size and byte arrays by their view length', () => {
    expect(validateExportResult({ data: 'x'.repeat(MAX_EXPORT_BYTES) }).ok).toBe(true);
    expect(validateExportResult({ data: 'é'.repeat(MAX_EXPORT_BYTES / 2 + 1) }).ok).toBe(false);
    const bytes = new Uint8Array(MAX_EXPORT_BYTES + 1);
    expect(validateExportResult({ data: bytes }).ok).toBe(false);
    expect(validateExportResult({ data: bytes.subarray(1) }).ok).toBe(true);
    expect(validateExportResult({ data: new Float32Array(1) }).ok).toBe(false);
    expect(validateExportResult({ data: 'hi', fileName: 2 }).ok).toBe(false);
  });

  it('requires plain data, a literal detection decision, and bounded progress', () => {
    const getter = vi.fn(() => 'unsafe');
    const input = Object.defineProperty({}, 'data', { get: getter, enumerable: true });
    expect(validateExportResult(input).ok).toBe(false);
    expect(validateAnalysisResult(Object.defineProperty({}, 'note', { get: getter, enumerable: true })).ok).toBe(false);
    expect(getter).not.toHaveBeenCalled();
    expect(validateDetectResult(false)).toEqual({ ok: true, value: false });
    expect(validateDetectResult(new Boolean(true)).ok).toBe(false);
    expect(validatePluginProgress(null, 'x'.repeat(120))).toEqual({ fraction: null, text: 'x'.repeat(120) });
    expect(validatePluginProgress(1, undefined)).toEqual({ fraction: 1 });
    expect(validatePluginProgress(0, 'x'.repeat(121))).toBeUndefined();
    expect(validatePluginProgress(NaN, undefined)).toBeUndefined();
    expect(validatePluginProgress(1.01, undefined)).toBeUndefined();
  });
});

describe('first public manifest and form rules', () => {
  it('loads device-free contributions and lists them with namespaced IDs', () => {
    const result = validatePluginManifest(manifestInput);
    if (!result.ok) throw new Error(result.reason);
    const plugin = externalPluginDefinition({ manifest: result.manifest, source: '' }, 1024);
    expect(pluginContributionLabel(plugin)).toBe('Parser, Analysis, Exporter');
    expect(findParser([plugin], 'lab/reader')?.pluginName).toBe('Lab');
    expect(findAnalysis([plugin], 'lab/bandwidth')?.plugin).toBe(plugin);
    expect(findExporter([plugin], 'lab/report')?.fileExtension).toBe('.txt');
    expect(findParser([], 'lab/reader')).toBeUndefined();
  });

  it('reports API then minimum app version before reading other properties', () => {
    const getter = vi.fn(() => { throw new Error('Unexpected'); });
    const api = Object.defineProperty({ ...manifestInput, apiVersion: 2 }, 'minAppVersion', { get: getter });
    expect(validatePluginManifest(api)).toEqual({ ok: false, reason: 'This plugin needs a newer Mergen Scope.' });
    const version = Object.defineProperty({ ...manifestInput, minAppVersion: '99.10.0' }, 'contributes', { get: getter });
    expect(validatePluginManifest(version)).toEqual({ ok: false, reason: 'This plugin needs Mergen Scope 99.10.0 or newer.' });
    expect(getter).not.toHaveBeenCalled();
    const { versionError } = makePluginVersionChecks('2.10.3');
    expect(versionError(1, '02.009.999')).toBeUndefined();
    expect(versionError(1, '2.10.3')).toBeUndefined();
    expect(versionError(1, '2.10.4')).toContain('2.10.4');
    expect(versionError(1, '2.100000000000000000000000001.0')).toContain('2.100000000000000000000000001.0');
    expect(versionError(1, '2.10.3-beta')).toBe('Minimum app version must use x.y.z.');
    expect(validatePluginManifest({ ...manifestInput, permissions: undefined }).ok).toBe(false);
  });

  it('names invalid analysis and exporter contributions and validates the binary transport flag', () => {
    const { contributes } = manifestInput;
    expect(validatePluginManifest({ ...manifestInput, contributes: { analyses: [{
      ...contributes.analyses[0], params: { value: { kind: 'readout', title: 'Value' } },
    }] } })).toMatchObject({ ok: false, reason: expect.stringMatching(/^Analysis "bandwidth".*"value"/) });
    for (const fileExtension of ['.EXE', '.wsf', '.svg', '.ps1', '.html', '.mjs', '.xhtml', '.reg', '.jar']) {
      expect(validatePluginManifest({ ...manifestInput, contributes: {
        exporters: [{ ...contributes.exporters[0], fileExtension }],
      } })).toMatchObject({ ok: false, reason: expect.stringMatching(/^Exporter "report"/) });
    }
    const scope = { id: 'scope', name: 'Scope', transport: { kind: 'websocket', defaultPort: 1024, binary: true } };
    expect(validatePluginManifest({ ...manifestInput, contributes: { devices: [scope] } }))
      .toMatchObject({ ok: true, manifest: { contributes: { devices: [scope] } } });
    const invalid = { ...scope, transport: { ...scope.transport, binary: 'true' } };
    expect(validatePluginManifest({ ...manifestInput, contributes: { devices: [invalid] } }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('WebSocket binary must be true or false.') });
    expect(validatePluginManifest({ ...manifestInput, contributes: { parsers: [] } }).ok).toBe(false);
  });

  it('accepts one trigger marker of each kind, on number fields of a device panel only', () => {
    const position = { kind: 'number', title: 'Position', defaultValue: 50, min: 0, max: 100, unit: '%', marker: 'trigger-position' };
    const level = { kind: 'number', title: 'Level', defaultValue: 0, unit: 'V', marker: 'trigger-level' };
    expect(validateFormSchema({ position, level })).toEqual({ ok: true, schema: { position, level } });
    for (const [panel, reason] of [
      [{ level, other: level }, /only one field/],
      [{ level: { ...level, marker: 'cursor' } }, /marker must be/],
      [{ level: { kind: 'boolean', title: 'Level', defaultValue: true, marker: 'trigger-level' } }, /only supported for number/],
      [{ position: { ...position, max: 200 } }, /0 to 100 percent/],
    ] as const) expect(validateFormSchema(panel)).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
    expect(validateFormSchema({ level }, 'export option')).toMatchObject({ ok: false, reason: expect.stringMatching(/device panels/) });
  });

  it('advertises exactly the v1 feature names', () => {
    expect(PLUGIN_FEATURES).toEqual(['traces', 'readouts', 'settings', 'panel', 'progress', 'binary-messages',
      'parsers', 'analyses', 'exporters', 'partial-readings', 'trigger-markers', 'skipped-readings', 'stop-reading', 'serial', 'presets', 'modes']);
    expect(PLUGIN_FEATURES.every(hasPluginFeature)).toBe(true);
    expect(hasPluginFeature('unknown')).toBe(false);
  });

  it('checks limits and uniqueness per contribution list', () => {
    const { parsers, analyses, exporters } = manifestInput.contributes;
    for (const [kind, base, limit] of [['parsers', parsers[0], 8], ['analyses', analyses[0], 16], ['exporters', exporters[0], 8]] as const) {
      const entries = Array.from({ length: limit }, (_, i) => ({ ...base, id: `id-${i}` }));
      expect(validatePluginManifest({ ...manifestInput, contributes: { [kind]: entries } }).ok).toBe(true);
      expect(validatePluginManifest({ ...manifestInput, contributes: { [kind]: [...entries, { ...base, id: 'over' }] } }).ok).toBe(false);
      expect(validatePluginManifest({ ...manifestInput, contributes: { [kind]: [base, base] } }).ok).toBe(false);
    }
  });

  it('validates hidden values and leaves sections out of defaults and settings', () => {
    const schema = {
      section: { kind: 'section', title: 'Label' },
      enabled: { kind: 'boolean', title: 'Enabled', defaultValue: false },
      label: { kind: 'text', title: 'Label', defaultValue: '', maxLength: 2, shownWhen: { field: 'enabled', values: [true] } },
    };
    const result = validateFormSchema(schema);
    if (!result.ok) throw new Error(result.reason);
    expect(defaultFormValues(result.schema)).toEqual({ enabled: false, label: '' });
    expect(validateFormValues(result.schema, { section: true, label: 'ab' })).toEqual({ ok: true, values: { enabled: false, label: 'ab' } });
    expect(validateFormValues(result.schema, { enabled: false, label: 'abc' }).ok).toBe(false);
    for (const shownWhen of [{ field: 'label', values: [''] }, { field: 'missing', values: [true] },
      { field: 'enabled', values: ['true'] }, { field: 'enabled', values: [] }]) {
      expect(validateFormSchema({ ...schema, label: { ...schema.label, shownWhen } }).ok).toBe(false);
    }
    expect(validateFormSchema({
      ...schema, enabled: { ...schema.enabled, shownWhen: { field: 'label', values: [''] } },
    }).ok).toBe(false);
  });
});

describe('typed sandbox wire copies', () => {
  it('copies real views by their byte size, apart from the node budget', () => {
    const copy = makeWireCopy(100, undefined, 1);
    const source = new Float32Array([1, 2, 3, 4]);
    const transfers: ArrayBuffer[] = [];
    const view = copy(source.subarray(1, 3), false, (buffer) => transfers.push(buffer));
    expect(view).toEqual(new Float32Array([2, 3]));
    expect(transfers[0]).not.toBe(source.buffer);
    expect(copy(new Float64Array(11))).toBeInstanceOf(Float64Array);
    expect(() => copy(new Float64Array(12))).toThrow(/too large/);
    expect(copy(new Uint8Array([1, 2]))).toEqual(new Uint8Array([1, 2]));
  });

  it('rejects wrong views, shared, detached, out-of-bounds views and accessors', () => {
    const copy = makeWireCopy(1024);
    class ByteSubclass extends Uint8Array {}
    const detached = new Uint8Array(2);
    structuredClone(detached, { transfer: [detached.buffer] });
    const getter = vi.fn(() => 1);
    const values = [new Int32Array(2), new DataView(new ArrayBuffer(10)), new Uint8Array(new SharedArrayBuffer(2)),
      new ByteSubclass(2), new Proxy(new Uint8Array(2), {}), detached, new Array(100_000_000),
      Object.defineProperty({}, 'value', { get: getter, enumerable: true })];
    for (const value of values) expect(() => copy(value)).toThrow();
    expect(getter).not.toHaveBeenCalled();
    const buffer = new ArrayBuffer(16, { maxByteLength: 32 });
    const view = new Float64Array(buffer, 8, 1);
    buffer.resize(8);
    expect(() => copy(view)).toThrow();
    buffer.resize(16);
    expect(copy(view)).toEqual(new Float64Array([0]));
  });

  it('fits the largest 16-port reading in the wire budget and returns it unchanged through the app shape', () => {
    const freqHz = Array.from({ length: 3906 }, (_, i) => i);
    const s = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [
      networkParameterKey('S', 1 + Math.floor(i / 16), 1 + i % 16), { re: freqHz.map(() => i / 256), im: freqHz.map(() => 0) },
    ]));
    const network = { name: 'Switch', ports: 16, z0: 50, freqHz, s };
    const copy = makeWireCopy(READING_WIRE_BYTES, undefined, TRACE_WIRE_NODES);
    const checked = validatePluginData(copy({ kind: 'network', network }));
    if (!checked.ok) throw new Error(checked.reason);
    expect(touchstoneToPluginNetwork(networkFromReading(network), network.name)).toEqual(network);
  });

  it('fits the densest sweep, 100,001 points of nine S-parameters, in the wire budget', () => {
    const axis = Array.from({ length: 100_001 }, (_, i) => i);
    const s = Object.fromEntries(['S11', 'S12', 'S13', 'S21', 'S22', 'S23', 'S31', 'S32', 'S33'].map(key => [key, { re: axis, im: axis }]));
    const copy = makeWireCopy(READING_WIRE_BYTES, undefined, TRACE_WIRE_NODES);
    expect(validatePluginData(copy({ kind: 'network', network: { name: 'Dense', ports: 3, z0: 50, freqHz: axis, s } })).ok).toBe(true);
  });

  it('keeps a full 4-port reading and typed one-million-point result inside wire budgets', () => {
    const axis = Array.from({ length: 20_001 }, (_, i) => i);
    const fields = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [
      `S${1 + Math.floor(i / 4)}${1 + i % 4}`, { re: axis, im: axis },
    ]));
    const network = { kind: 'network', network: { name: 'Network', ports: 4, z0: 50, freqHz: axis, s: fields } };
    const copy = makeWireCopy(READING_WIRE_BYTES, undefined, TRACE_WIRE_NODES);
    expect(validatePluginData(copy(network)).ok).toBe(true);
    const x = Float64Array.from({ length: 1_000_000 }, (_, i) => i);
    expect(validatePluginData(copy(curves({ ...curve, x, y: new Float64Array(x.length) }))).ok).toBe(true);
  });
});

it('refuses negative frequencies even when the field has no minimum', () => {
  const schema = { center: { kind: 'frequency', title: 'Center', defaultValue: 100e6 } } as const;
  expect(validateFormValues(schema, { center: -1 })).toEqual({ ok: false, errors: { center: 'Center cannot be negative.' } });
  expect(validateFormValues(schema, { center: 0 }).ok).toBe(true);
});

it('refuses an export file name that is far too long before cleaning it', () => {
  expect(validateExportResult({ data: '', fileName: 'a'.repeat(1000) }).ok).toBe(true);
  expect(validateExportResult({ data: '', fileName: 'a'.repeat(1001) }))
    .toEqual({ ok: false, reason: 'Export file name may contain at most 1000 characters.' });
});

it.each(['.json', '.log.JSON'])('refuses a parser for %s, which only opens workspaces', (extension) => {
  const input = { ...manifestInput, contributes: { parsers: [{ id: 'reader', name: 'Reader', extensions: [extension] }] } };
  expect(validatePluginManifest(input)).toMatchObject({ ok: false, reason: expect.stringContaining('.json files are Mergen Scope workspaces') });
});
