import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { detectSeparators, detectSkipRows, detectTabular, contentLines } from '../../src/domain/parsers/tabular-detect';
import { detectFileSignature, parseForImport } from '../../src/domain/parsers/parse-file';
import { parseTabularFile } from '../../src/domain/parsers/tabular';
import { resetParserFileCounter } from '../../src/domain/parsers/rs-dat';
import {
  columnDisplayName, overviewPlot, plotCaption, previewCaption, previewRangeSummary,
  readNumericTable, setColumnRole, setXUnit, setYUnit, wizardBlocker, wizardLayout,
} from '../../src/domain/import-wizard';
import { traceXGroup } from '../../src/domain/pane-placement';
import { migrateWorkspaceV5 } from '../../src/domain/workspace-migrate-v5';
import { initialWorkspaceEngine, workspaceEngineReducer, snapshotFromWorkspace } from '../../src/stores/aggregate-workspace-store';
import type { WizardConfig } from '../../src/types/file';

const fixture = (name: string) => readFileSync(`test files/${name}`, 'utf8');

// Oscilloscope export: a few metadata rows, then named columns with units.
const SCOPE = [
  'Model,DSOX1204G',
  'Serial,MY00000000',
  'Time (s),CH1 (V),CH2 (V)',
  '-1.000E-03,0.012,-0.004',
  '-0.999E-03,0.015,-0.006',
  '-0.998E-03,0.019,-0.007',
  '-0.997E-03,0.022,-0.009',
].join('\n');

// European spectrum analyser export: semicolons, a title block, MHz and dBm.
const SPECTRUM = [
  'Title;Band scan',
  'Date;12.11.2026',
  'Detector;Peak',
  'Frequency [MHz];Level [dBm]',
  '100.000;-62.1',
  '100.025;-61.8',
  '100.050;-60.4',
].join('\n');

// Data logger: tab separated, an index column first, time in ms, voltage in mV.
const LOGGER = 'Index\tTime(ms)\tVoltage(mV)\n1\t0\t12.5\n2\t10\t13.1\n3\t20\t12.9\n';

describe('import auto-detect', () => {
  it('reads an oscilloscope CSV with metadata rows', () => {
    const { config, domainConfidence } = detectTabular(SCOPE);
    expect(config).toMatchObject({ delimiter: ',', skipRows: 3, xCol: 0, yCols: [1, 2], domain: 'time', xUnit: 's', xMult: 1, yUnit: 'V' });
    expect(config.headers).toEqual(['Time (s)', 'CH1 (V)', 'CH2 (V)']);
    expect(domainConfidence).toBe('high');
  });

  it('reads a semicolon spectrum export and converts MHz', () => {
    const lines = contentLines(SPECTRUM);
    expect(detectSeparators(lines)).toEqual({ delimiter: ';' });
    expect(detectSkipRows(lines, ';')).toBe(4);
    const { config, domainConfidence } = detectTabular(SPECTRUM);
    expect(config).toMatchObject({ xCol: 0, yCols: [1], domain: 'frequency', xUnit: 'MHz', xMult: 1e6, yUnit: 'dBm', yMult: 1 });
    expect(domainConfidence).toBe('high');
  });

  it('skips an index column and picks the named time column as X', () => {
    const { config } = detectTabular(LOGGER);
    expect(config).toMatchObject({ delimiter: '\t', skipRows: 1, xCol: 1, yCols: [2], domain: 'time', xUnit: 'ms', xMult: 1e-3, yUnit: 'mV', yMult: 1e-3 });
  });

  it('guesses the domain from the numbers when nothing is named, with low confidence', () => {
    const time = detectTabular('0.000,1.2\n0.001,2.5\n0.002,3.1\n');
    expect(time.config).toMatchObject({ delimiter: ',', skipRows: 0, xCol: 0, yCols: [1], domain: 'time', xUnit: 's' });
    expect(time.domainConfidence).toBe('low');
    const frequency = detectTabular('1000000;-30\n2000000;-31\n3000000;-29\n');
    expect(frequency.config).toMatchObject({ delimiter: ';', domain: 'frequency', xUnit: 'Hz' });
    expect(frequency.domainConfidence).toBe('low');
  });

  it('reads the shipped waveform fixtures', () => {
    expect(detectTabular(fixture('test_osc_waveform.csv')).config).toMatchObject({ delimiter: ',', skipRows: 1, xCol: 0, yCols: [1, 2], domain: 'time' });
    expect(detectTabular(fixture('waveform_sinc_test.csv')).config).toMatchObject({ skipRows: 1, xCol: 0, yCols: [1, 2], domain: 'time' });
  });
});

describe('opening decides by content', () => {
  it('imports recognised signatures directly, whatever the extension', () => {
    expect(detectFileSignature(fixture('cascade_ip3_-12dBm.DAT'))).toBe('rs-dat');
    expect(detectFileSignature(fixture('cascaded chain.s2p'))).toBe('touchstone');
    resetParserFileCounter();
    expect(parseForImport(fixture('cascade_ip3_-12dBm.DAT'), 'renamed.csv').format).not.toBe('needs-import-wizard');
    expect(parseForImport(fixture('cascaded chain.s2p'), 'network.txt').touchstoneNetwork).toBeDefined();
  });

  it('sends everything else to the wizard, even confident CSVs and .dat names', () => {
    expect(detectFileSignature(SCOPE)).toBeNull();
    expect(detectFileSignature('# exported by scope\nTime,CH1\n0,1\n')).toBeNull();
    const parsed = parseForImport(SCOPE, 'capture.dat');
    expect(parsed.format).toBe('needs-import-wizard');
    expect(parsed.suggestedConfig?.skipRows).toBe(3);
  });
});

describe('wizard rules', () => {
  const config = detectTabular(SCOPE).config;
  const layout = wizardLayout(SCOPE, config);

  it('has one X: choosing a new X demotes the old one to skip', () => {
    const next = setColumnRole(config, 1, 'x');
    expect(next.xCol).toBe(1);
    expect(next.yCols).toEqual([2]);
    expect(setColumnRole(next, 1, 'y')).toMatchObject({ xCol: -1, yCols: [1, 2] });
  });

  it('explains why Add is unavailable', () => {
    expect(wizardBlocker(config, layout)).toBeNull();
    expect(wizardBlocker(setColumnRole(config, 0, 'skip'), layout)).toMatch(/No X column/);
    const tab = { ...config, delimiter: '\t' };
    expect(wizardBlocker(tab, wizardLayout(SCOPE, tab))).toMatch(/No numeric columns/);
  });

  it('captions the preview', () => {
    expect(previewCaption(8, 10000, 2)).toBe('first 8 of 10 000 rows · rows 1–2 skipped');
    expect(previewCaption(3, 3, 0)).toBe('first 3 of 3 rows');
  });

  it('converts a picked unit to the base unit', () => {
    resetParserFileCounter();
    const parsed = parseTabularFile(LOGGER, 'log.tsv', detectTabular(LOGGER).config);
    expect(parsed.traces[0]?.units).toEqual({ x: 's', y: 'V' });
    expect(parsed.traces[0]?.data[1]?.freq).toBeCloseTo(0.01);
    expect(parsed.traces[0]?.data[0]?.amp).toBeCloseTo(0.0125);
  });
});

describe('Edit columns', () => {
  const text = 'Time (s),CH1 (V),CH2 (V)\n0,1,2\n1,3,4\n2,5,6\n';
  const open = () => {
    const parsed = parseForImport(text, 'scope.csv');
    let engine = workspaceEngineReducer(initialWorkspaceEngine(), { type: 'change', command: { slice: 'open-data', inputs: [{ id: 'f', name: 'scope.csv', text, parsed }], maxGrid: 4 } });
    const queued = engine.present.files.wizardQueue[0];
    if (!queued?.suggestedConfig) throw Error('wizard entry');
    const picked: WizardConfig = { ...queued.suggestedConfig, yCols: [2], yUnit: 'mV', yMult: 1e-3 };
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'files', maxGrid: 4, action: { type: 'RESOLVE_WIZARD', payload: { id: 'f', config: picked } } } });
    return { engine, picked };
  };

  it('opens pre-filled with the last settings and adds no undo step until Apply', () => {
    const { engine: imported, picked } = open();
    expect(imported.present.files.files).toHaveLength(1);
    const pastBefore = imported.history.past.length;
    let engine = workspaceEngineReducer(imported, { type: 'change', command: { slice: 'files', action: { type: 'RERUN_WIZARD', payload: { fileId: 'f', fileName: 'scope.csv' } } } });
    const entry = engine.present.files.wizardQueue[0];
    expect(entry?.mode).toBe('edit');
    expect(entry?.suggestedConfig).toEqual(picked);
    expect(engine.history.past).toHaveLength(pastBefore);

    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'files', maxGrid: 4, action: { type: 'RESOLVE_WIZARD', payload: { id: 'f', config: { ...picked, yCols: [1, 2] } } } } });
    expect(engine.present.files.wizardQueue).toHaveLength(0);
    expect(engine.present.files.files[0]?.columnIdentities?.map(column => column.header)).toEqual(['CH1 (V)', 'CH2 (V)']);
    expect(engine.history.past).toHaveLength(pastBefore + 1);

    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.files.files[0]?.columnIdentities?.map(column => column.header)).toEqual(['CH2 (V)']);
    expect(engine.present.files.wizardQueue).toHaveLength(0);
  });

  it('cancelling Edit columns leaves history alone', () => {
    const { engine: imported } = open();
    const pastBefore = imported.history.past.length;
    let engine = workspaceEngineReducer(imported, { type: 'change', command: { slice: 'files', action: { type: 'RERUN_WIZARD', payload: { fileId: 'f', fileName: 'scope.csv' } } } });
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'files', action: { type: 'SKIP_WIZARD', payload: { id: 'f' } } } });
    expect(engine.present.files.wizardQueue).toHaveLength(0);
    expect(engine.history.past).toHaveLength(pastBefore);
  });

  it('saves and restores the picked units in a workspace', () => {
    const { engine } = open();
    const snapshot = snapshotFromWorkspace(engine.present);
    const restored = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshot)));
    expect(restored?.files[0]?.wizardConfig).toMatchObject({ xUnit: 's', yUnit: 'mV', yMult: 1e-3 });
    const broken = JSON.parse(JSON.stringify(snapshot));
    broken.files[0].wizardConfig.yUnit = 5;
    expect(migrateWorkspaceV5(broken)).toBeNull();
  });
});

describe('whole-file preview plot', () => {
  const csv = (rows: number, value: (i: number) => number) => ['t,a', ...Array.from({ length: rows }, (_, i) => `${i},${value(i)}`)].join('\n');
  const plotOf = (text: string, maxRows?: number) => {
    const config = detectTabular(text).config;
    const layout = wizardLayout(text, config);
    const table = readNumericTable(layout.lines, config, config.skipRows, layout.headers.length, maxRows);
    return { table, plot: overviewPlot(table, config.xCol, config.yCols, 8) };
  };

  it('uses every row, but stays within about two points per bucket', () => {
    const { table, plot } = plotOf(csv(20000, (i) => Math.sin(i / 50)));
    expect(table.total).toBe(20000);
    expect(table.stride).toBe(1);
    expect(plotCaption(table)).toBe('Plot: all 20 000 rows');
    expect(plot.series[0]?.[0]?.length).toBeLessThanOrEqual(2 * 600 + 4);
    expect(plot.series[0]?.[0]?.length).toBeGreaterThan(600);
  });

  it('keeps a single-sample spike far beyond the first rows', () => {
    const { plot } = plotOf(csv(20000, (i) => (i === 15321 ? 50 : 0)));
    const line = plot.series[0]?.[0] ?? [];
    // The spike sets the top of the shared scale (y = 0) and sits about 77 % along X.
    const top = line.find((point) => point.y === 0);
    expect(top?.x).toBeCloseTo(15321 / 19999, 3);
  });

  it('marks where the table rows sit', () => {
    const { plot } = plotOf(csv(1000, (i) => i));
    expect(plot.band?.from).toBe(0);
    expect(plot.band?.to).toBeCloseTo(7 / 999, 5);
  });

  it('reads every k-th row of very long files and says so', () => {
    const { table, plot } = plotOf(csv(2000, (i) => i), 500);
    expect(table.stride).toBe(4);
    expect(plotCaption(table)).toBe('Plot: every 4th of 2 000 rows');
    expect(plot.series[0]?.[0]?.at(-1)?.x).toBe(1);
  });

  it('plots unsorted X the way the importer will read it', () => {
    const { plot } = plotOf('x,y\n3,30\n1,10\n2,20\n');
    expect(plot.series[0]?.[0]).toEqual([{ x: 0, y: 1 }, { x: 0.5, y: 0.5 }, { x: 1, y: 0 }]);
  });
});

describe('tinySA packed multi-trace sweeps', () => {
  const text = [
    '880000000,-114.313 -114.813  -105.250  -104.313',
    '880156250,-112.313\t-116.813 -104.813 -104.813',
    '880312500,-1 -2 -3 -4',
    '925000000,-5 -6 -7 -8',
    '925156250,-9 -10 -11 -12',
    '925312500,-13 -14 -15 -16',
  ].join('\r\n');

  it('uses the signature with any filename, keeps channel identities and reopens selected channels', () => {
    const config = parseForImport(text, 'renamed.txt').suggestedConfig;
    if (!config) throw Error('Missing wizard config');
    expect(config).toMatchObject({ delimiter: ',', valueDelimiter: ' ', skipRows: 0, domain: 'frequency', xUnit: 'Hz', yUnit: '', yCols: [1, 2, 3, 4] });
    const parsed = parseTabularFile(text, 'renamed.txt', { ...config, yCols: [2, 4] });
    expect(parsed.columnIdentities).toEqual([{ index: 2 }, { index: 4 }]);
    expect(parsed.traces.map(t => [t.units, t.data.length, t.data[0]?.amp, t.data.at(-1)?.amp])).toEqual([
      [{ x: 'Hz', y: null }, 6, -114.813, -14],
      [{ x: 'Hz', y: null }, 6, -104.313, -16],
    ]);
    expect(parseTabularFile(text, 'renamed.txt', null).traces).toHaveLength(4);
    const layout = wizardLayout(text, config);
    const table = readNumericTable(layout.lines, config, 0, layout.headers.length);
    expect(overviewPlot(table, 0, config.yCols, 8, 600, true).series.map(bands => bands.map(run => run.length)))
      .toEqual([[3, 3], [3, 3], [3, 3], [3, 3]]);
  });

  it('keeps blanks and invalid readings out of their channel without shifting later values', () => {
    const parsed = parseTabularFile(text + '\n925468750,-17 NaN -19 -20\n925625000,', 'scope.csv', detectTabular(text).config);
    expect(parsed.traces.map(t => t.data.at(-1)?.amp)).toEqual([-17, -14, -19, -20]);
  });

  it('keeps ordinary CSV, TSV and text fields with embedded spaces on their existing paths', () => {
    expect(detectTabular('Time (ms),Measured voltage (V)\n0,1\n1,2').config.delimiter).toBe(',');
    expect(detectTabular('0\t1\t2\n1\t2\t3').config.delimiter).toBe('\t');
    expect(detectTabular('0,run one\n1,run two').config.delimiter).toBe(',');
  });
});

describe('independent field separators', () => {
  it.each([
    [';', ',', '-1;1,2,3\n0;4,5,6'],
    [' ', ';', '-1  1;2;3\n0  4;5;6'],
    ['\t', ',', '-1\t1,2,3\n0\t4,5,6'],
    [',', '\t', '-1,1\t2\t3\n0,4\t5\t6'],
    [';', ' ', '-1;1  2\t3\n0;4   5 6'],
  ])('detects %j then %j and keeps the channel order', (delimiter, valueDelimiter, text) => {
    const { config } = detectTabular(text);
    expect(config).toMatchObject({ delimiter, valueDelimiter, yCols: [1, 2, 3] });
    const result = parseTabularFile(text, 'readings.csv', config);
    expect(result.traces.map(trace => trace.data.map(point => point.amp))).toEqual([[1, 4], [2, 5], [3, 6]]);
  });

  it('reads headers and units independently of the separator pair', () => {
    const text = 'Time (ms);Left (mV),Right (mV)\n-1;1,2\n0;3,4';
    const { config, domainConfidence } = detectTabular(text);
    expect(domainConfidence).toBe('high');
    expect(config).toMatchObject({ domain: 'time', xUnit: 'ms', yUnit: 'mV', yCols: [1, 2] });
    const result = parseTabularFile(text, 'readings.txt', config);
    expect(result.columnIdentities).toEqual([{ index: 1, header: 'Left (mV)' }, { index: 2, header: 'Right (mV)' }]);
    expect(result.traces[1]?.data[0]).toEqual({ freq: -0.001, amp: 0.002 });
  });

  it('keeps channel names when the header uses a single separator and the data uses two', () => {
    const text = 'Time (ms),Left channel (V),Right channel (V)\n0,1 2\n1,3 4';
    const { config } = detectTabular(text);
    expect(config.headers).toEqual(['Time (ms)', 'Left channel (V)', 'Right channel (V)']);
    expect(parseTabularFile(text, 'scope.csv', config).columnIdentities).toEqual([
      { index: 1, header: 'Left channel (V)' }, { index: 2, header: 'Right channel (V)' },
    ]);
  });

  it('preserves empty explicit fields even when headers contain spaces', () => {
    const text = 'Time (s)\tSignal A\tSignal B\n0\t\t2\n1\t3\t4\n2\t5\t6';
    const { config } = detectTabular(text);
    expect(config.delimiter).toBe('\t');
    expect(config.valueDelimiter).toBeUndefined();
    expect(parseTabularFile(text, 'readings.tsv', config).traces.map(trace => trace.data[0]?.amp)).toEqual([3, 2]);
    const mixed = '0;1,,3\n1;4,5,6\n2;7,8,9';
    expect(parseTabularFile(mixed, 'mixed.txt', detectTabular(mixed).config).traces.map(t => t.data[0]?.amp)).toEqual([1, 5, 3]);
  });

  it('detects repeated whitespace as the only separator', () => {
    const { config } = detectTabular('0   1  2\n1  3   4');
    expect(config.delimiter).toBe(' ');
    expect(config.valueDelimiter).toBeUndefined();
    expect(config.yCols).toEqual([1, 2]);
  });

  it('uses sweep spacing for suggested band breaks across row layouts and non-Hz axes', () => {
    const table = (header: string, xs: number[], sep: string) => header + ',A' + sep + 'B\n' + xs.map(x => x + ',1' + sep + '2').join('\n');
    for (const sep of [',', ';']) {
      expect(detectTabular(table('Frequency (Hz)', [0, 1, 2, 100, 101, 102], sep)).config.breakSweepGaps).toBe(true);
      expect(detectTabular(table('Frequency (Hz)', [1, 2, 10, 11], sep)).config.breakSweepGaps).toBeUndefined();
    }
    const timeGaps = detectTabular(table('Time (ms)', [0, 1, 2, 100, 101, 102], ','));
    expect(timeGaps.config.breakSweepGaps).toBe(true);
    expect(parseTabularFile(table('Time (ms)', [0, 1, 2, 100, 101, 102], ','), 'burst.csv', timeGaps.config).traces[0]?.parameters?.sweepFormat).toBe('multiband');
  });
});

describe('flexible X units, mixed Y units, preview summaries and 4-factor confidence', () => {
  it('supports grouped X units (angle, electrical, THz, ps, unitless) and derives domain automatically', () => {
    const base = detectTabular(SCOPE).config;
    const deg = setXUnit(base, '°');
    expect(deg).toMatchObject({ domain: 'frequency', xUnit: '°', xMult: 1 });
    const ps = setXUnit(deg, 'ps');
    expect(ps).toMatchObject({ domain: 'time', xUnit: 'ps', xMult: 1e-12 });
    const thz = setXUnit(ps, 'THz');
    expect(thz).toMatchObject({ domain: 'frequency', xUnit: 'THz', xMult: 1e12 });
    const mv = setXUnit(thz, 'mV');
    expect(mv).toMatchObject({ domain: 'frequency', xUnit: 'mV', xMult: 1e-3 });
    const unitless = setXUnit(mv, '');
    expect(unitless).toMatchObject({ domain: 'frequency', xUnit: '', xMult: 1 });

    resetParserFileCounter();
    const parsedUnitless = parseTabularFile('Step,CH1 (V),CH2 (V)\n0,1,2\n1,3,4\n', 'unitless.csv', {
      ...unitless, skipRows: 1, xCol: 0, yCols: [1, 2], headers: ['Step', 'CH1 (V)', 'CH2 (V)'],
    });
    expect(parsedUnitless.traces[0]?.units.x).toBe('unitless');
    expect(traceXGroup(parsedUnitless.traces[0]!)).toBe('unitless');
    expect(traceXGroup(parsedUnitless.traces[1]!)).toBe('unitless');
  });

  it('auto-detects angle and electrical sweep axes without promoting CH1 (V) to X', () => {
    const iv = detectTabular('Vgs (V),Id (mA)\n0,0.1\n1,2.5\n2,8.0\n');
    expect(iv.config).toMatchObject({ xCol: 0, yCols: [1], xUnit: 'V', yUnit: 'mA', domain: 'frequency' });
    expect(iv.confidenceLevel).toBe('high');
    expect(iv.detectedXLabel).toBe('Voltage');

    const powerSweep = detectTabular('Pin [dBm],Gain [dB]\n-20,15\n-10,15\n0,14\n');
    expect(powerSweep.config).toMatchObject({ xCol: 0, yCols: [1], xUnit: 'dBm', yUnit: 'dB' });
    expect(powerSweep.confidenceLevel).toBe('high');
    expect(powerSweep.detectedXLabel).toBe('Power');

    const indexed = detectTabular('Sample,CH1 (V),CH2 (V)\n1,0.1,0.2\n2,0.3,0.4\n');
    expect(indexed.config.xCol).toBe(0);
    expect(indexed.config.yCols).toEqual([1, 2]);
    expect(indexed.confidenceLevel).toBe('low');
  });

  it('keeps per-column units when Y columns have mixed units and allows reverting to from-column-names', () => {
    const mixedText = 'Time (s),Voltage (V),Current (mA)\n0,1,10\n1,2,20\n';
    const detected = detectTabular(mixedText);
    expect(detected.config.yUnit).toBeUndefined();
    resetParserFileCounter();
    const parsed = parseTabularFile(mixedText, 'mixed.csv', detected.config);
    expect(parsed.traces.map(t => t.units.y)).toEqual(['V', 'mA']);

    const forced = setYUnit(detected.config, 'V');
    expect(forced.yUnit).toBe('V');
    const reverted = setYUnit(forced, undefined);
    expect(reverted.yUnit).toBeUndefined();
    expect(reverted.yMult).toBe(1);
  });

  it('computes honest 4-factor confidence scores with concrete reasons', () => {
    const clean = detectTabular(SCOPE);
    expect(clean.confidenceLevel).toBe('high');
    expect(clean.config.confidence).toBe(1);
    expect(clean.confidenceReasons).toEqual([]);

    const missingUnit = detectTabular('Frequency,Level\n100,-30\n200,-20\n300,-25\n');
    expect(missingUnit.confidenceLevel).toBe('medium');
    expect(missingUnit.config.confidence).toBeGreaterThanOrEqual(0.55);
    expect(missingUnit.config.confidence).toBeLessThan(0.8);
    expect(missingUnit.confidenceReasons.some(r => /Frequency.*no unit/i.test(r))).toBe(true);

    const genericHeaders = detectTabular('X,Y\n0,1\n1,2\n2,3\n');
    expect(genericHeaders.confidenceLevel).toBe('low');
    expect(genericHeaders.config.confidence).toBeLessThan(0.55);
    expect(genericHeaders.confidenceReasons.some(r => /no recognized unit or axis name/i.test(r))).toBe(true);

    const headerless = detectTabular('0.000,1.2\n0.001,2.5\n0.002,3.1\n');
    expect(headerless.confidenceLevel).toBe('low');
    expect(headerless.config.confidence).toBeLessThan(0.5);
    expect(headerless.confidenceReasons.some(r => /No column headers/i.test(r))).toBe(true);

    const unsorted = detectTabular('Frequency (Hz),Level (dBm)\n300,-30\n100,-10\n200,-20\n');
    expect(unsorted.confidenceFactors.data).toBeLessThan(1);
    expect(unsorted.confidenceReasons.some(r => /not monotonic/i.test(r))).toBe(true);
  });

  it('annotates overridden units in preview column headers and formats scaled preview ranges', () => {
    const cfg = detectTabular(SCOPE).config;
    expect(columnDisplayName('CH1 (V)', 'y', cfg)).toBe('CH1 (V)');
    expect(columnDisplayName('CH1 (V)', 'y', setYUnit(cfg, 'mV'))).toBe('CH1 (V) → mV');
    expect(columnDisplayName('Time (s)', 'x', setXUnit(cfg, 'ms'))).toBe('Time (s) → ms');
    expect(columnDisplayName('CH1 (V)', 'y', setYUnit(cfg, undefined))).toBe('CH1 (V)');

    const layout = wizardLayout(SPECTRUM, detectTabular(SPECTRUM).config);
    const specCfg = detectTabular(SPECTRUM).config;
    const table = readNumericTable(layout.lines, specCfg, specCfg.skipRows, layout.headers.length);
    const plot = overviewPlot(table, specCfg.xCol, specCfg.yCols, 8);
    const range = previewRangeSummary(plot, specCfg);
    expect(range).toContain('100 MHz');
    expect(range).toContain('100.05 MHz');
    expect(range).toContain('-62.100 dBm');
  });
});
