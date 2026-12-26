import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { headerUnit } from '../../src/domain/import-units';
import { importableYCols, wizardBlocker, wizardLayout } from '../../src/domain/import-wizard';
import { parseForImport } from '../../src/domain/parsers/parse-file';
import { parseTabularFile } from '../../src/domain/parsers/tabular';
import { contentLines, detectTabular, firstContentLines, isTabularNumber, parseTabularNumber, splitCells } from '../../src/domain/parsers/tabular-detect';
import { decodeMeasurementText } from '../../src/domain/text-decoding';

const N = 8;
const rows = (row: (i: number) => string, count = N) => Array.from({ length: count }, (_, i) => row(i)).join('\n') + '\n';
const v = (i: number) => i * 0.5 - 1;
const db = (i: number) => -10 - i * 0.5;
const comma = (value: number) => value.toFixed(2).replace('.', ',');

/** Open a file the way the app does: detect, then import with the suggested settings. */
function open(text: string) {
  const detection = detectTabular(text);
  const layout = wizardLayout(text, detection.config);
  const blocker = wizardBlocker(detection.config, layout);
  const parsed = blocker ? null : parseTabularFile(text, 'f.csv', { ...detection.config, yCols: importableYCols(detection.config, layout) });
  const traces = (parsed?.traces ?? []).map((trace) => ({
    name: trace.dn.replace('f.csv ', ''),
    x: trace.units.x,
    y: trace.units.y,
    points: trace.data.map((point) => [Number(point.freq.toPrecision(12)), Number(point.amp.toPrecision(12))]),
  }));
  return { ...detection, blocker, traces, reasons: detection.confidenceReasons.join(' | ') };
}
const points = (x: (i: number) => number, y: (i: number) => number, count = N) =>
  Array.from({ length: count }, (_, i) => [Number(x(i).toPrecision(12)), Number(y(i).toPrecision(12))]);

describe('decimal commas', () => {
  it.each([
    ['title row, integer X', 'Messung 1\nFrequenz (MHz);Pegel (dBm)\n' + rows((i) => `${100 + i};${comma(db(i))}`), 1e6],
    ['instrument preamble', 'Gerät;FSV;1307\nDatum;12.03.2024;\nFrequenz (Hz);Pegel (dBm)\n' + rows((i) => `${100 + i};${comma(db(i))}`), 1],
    ['tab', 'Zeit (s)\tU (V)\n' + rows((i) => `${comma(100 + i)}\t${comma(db(i))}`), 1],
    ['tab, integer X', 'Zeit (s)\tU (V)\n' + rows((i) => `${100 + i}\t${comma(db(i))}`), 1],
    ['spaces', 't U\n' + rows((i) => `${comma(100 + i)} ${comma(db(i))}`), 1],
    ['no header', rows((i) => `${100 + i};${comma(db(i))}`), 1],
  ])('keeps one column whole: %s', (_name, text, factor) => {
    const { traces } = open(text);
    expect(traces).toHaveLength(1);
    expect(traces[0]?.points).toEqual(points((i) => (100 + i) * factor, db));
  });

  it('warns when both marks appear, since 1.500 may be 1500', () => {
    const result = open('Frequenz (Hz);Pegel (dBm)\n' + rows((i) => `${1 + i}.500;${comma(db(i))}`));
    expect(result.confidenceLevel).toBe('low');
    expect(result.reasons).toMatch(/thousands/);
  });
});

describe('units', () => {
  it('gives each column its own unit and never invents one', () => {
    const text = 'Time (s),Shunt (mV),Temp (C),I (uA),Phase (deg),Aux\n' + rows((i) => `${i},${i},${20 + i},${i},${i},${i}`);
    const { traces, config, confidenceLevel, reasons } = open(text);
    expect(config.yUnit).toBeUndefined();
    expect(config.yMult).toBe(1);
    expect(traces.map((trace) => trace.y)).toEqual(['mV', null, 'µA', '°', null]);
    expect(traces[1]?.points[0]).toEqual([0, 20]);
    expect(confidenceLevel).toBe('medium');
    expect(reasons).toMatch(/Temp \(C\)/);
  });

  it.each([
    ['Frequency (mHz)', 'mHz'], ['Frequency (MHz)', 'MHz'], ['FREQ (MHZ)', 'MHz'], ['freq (mhz)', 'MHz'], ['freq_ghz', 'GHz'],
    ['Power (MW)', 'MW'], ['Power (mW)', 'mW'], ['HV (kV)', 'kV'], ['Level (dBµV)', 'dBµV'], ['Level (dBuV)', 'dBµV'],
    ['Time (min)', 'min'], ['time_ms', 'ms'], ['Time (usec)', 'µs'], ['Time msec', 'ms'], ['Time (mS)', 'ms'], ['Time / ms', 'ms'],
    ['C1 in V', 'V'], ['I(R1)', 'A'], ['V(out)', 'V'], ['S11 dB', 'dB'], ['ch2 v', 'V'],
    ['Channel A', null], ['Gm (mS)', null], ['Noise (dBc/Hz)', null], ['PSD (V/Hz)', null], ['Rate (S/s)', null], ['Pressure (Pa)', null], ['Time (\uFFFDs)', null],
  ])('reads %s as %s', (header, unit) => {
    expect(headerUnit(header).unit).toBe(unit);
  });

  it('converts the units that only differ by case or spelling', () => {
    expect(open('Frequency (mHz),Level (dB)\n' + rows((i) => `${1 + i},${db(i)}`)).traces[0]?.points[0]).toEqual([0.001, -10]);
    expect(open('Time (min),A (V)\n' + rows((i) => `${i},${v(i)}`)).traces[0]?.points[1]).toEqual([60, -0.5]);
    expect(open('Time (s),P (MW)\n' + rows((i) => `${i},${1 + i}`)).traces[0]).toMatchObject({ y: 'W' });
    expect(open('Time (s),P (MW)\n' + rows((i) => `${i},${1 + i}`)).confidenceLevel).toBe('medium');
    expect(open('freq_ghz,s21_db\n' + rows((i) => `${1 + i},${db(i)}`)).traces[0]).toMatchObject({ x: 'Hz', y: 'dB', points: points((i) => (1 + i) * 1e9, db) });
  });

  it('does not call an unknown X unit or a sample number seconds', () => {
    expect(open('Length (mm),Gain (dB)\n' + rows((i) => `${i},${db(i)}`))).toMatchObject({ confidenceLevel: 'low', config: { xUnit: '' } });
    expect(open('Sequence,CH1 (V)\n' + rows((i) => `${i},${v(i)}`))).toMatchObject({ confidenceLevel: 'low', config: { xUnit: '' } });
  });
});

describe('X column', () => {
  it.each([
    'Supply (V),Rise time (ns)', 'Frequency,Group delay (ns)', 'Cycle,Jitter (ps)', 'Vds (V),Gm (mS)', 'Vgs (V),Slew (V/s)', 'Offset,Noise (dBc/Hz)', 'F,Phase (deg)',
  ])('keeps the first column of "%s"', (header) => {
    expect(detectTabular(`${header}\n` + rows((i) => `${i + 1},${50 - i}`)).config.xCol).toBe(0);
  });

  it('refuses instead of using a channel when X holds dates or suffixes', () => {
    for (const x of ['2024-01-15 10:20:3', '10:20:0']) {
      const result = open('Timestamp,Temp (C),Voltage (V)\n' + rows((i) => `${x}${i},${25 + i},${v(i)}`));
      expect(result.blocker).toMatch(/No X column/);
      expect(result.reasons).toMatch(/not plain numbers/);
    }
    expect(open('Frequency,A (dBm),B (dBm)\n' + rows((i) => `${100 + i} MHz,${db(i)},${db(i)}`)).blocker).toMatch(/No X column/);
  });

  it('does not import a repeated X or a row counter as a trace', () => {
    const same = open('Time (s),CH1 (V),Time (s),CH2 (V)\n' + rows((i) => `${i},${v(i)},${i},${db(i)}`));
    expect(same.traces.map((trace) => trace.name)).toEqual(['ch1 (v)', 'ch2 (v)']);
    const other = open('Frequency (MHz),Gain A (dB),Frequency (MHz),Gain B (dB)\n' + rows((i) => `${100 + i},${db(i)},${500 + i},${db(i)}`));
    expect(other.traces).toHaveLength(1);
    expect(other).toMatchObject({ confidenceLevel: 'low' });
    expect(other.reasons).toMatch(/'Gain B \(dB\)' has its own X/);
    expect(open(',time (ms),voltage (V)\n' + rows((i) => `${i},${i * 0.5},${v(i)}`)).config).toMatchObject({ xCol: 1, yCols: [2] });
  });
});

describe('rows that would be lost', () => {
  const sweep = (offset: number) => rows((i) => `${100 + i},${db(i) - offset}`, 200);
  it.each([
    ['appended sweep', 'Frequency (MHz),Level (dBm)\n' + sweep(0) + sweep(9), /200 rows of 400 would be lost/],
    ['repeated header', 'Frequency (MHz),Level (dBm)\n' + sweep(0) + 'Frequency (MHz),Level (dBm)\n' + sweep(9), /Another table starts at row 202/],
    ['nested sweep', 'Vgs (V),Vds (V),Id (mA)\n' + rows((i) => `${1 + Math.floor(i / 8)},${i % 8},${i}`, 24), /21 rows of 24 would be lost/],
    ['marker table', 'Frequency (Hz),Level (dBm)\n' + rows((i) => `${1e9 + i},${db(i)}`) + 'Marker,Frequency (Hz),Level (dBm)\n1,1000000003,-11\n2,1000000005,-12\n', /Another table/],
    ['separator changes late', 'Time (s),CH1 (V)\n' + rows((i) => `${i},${i}`, 100) + rows((i) => `${i + 100};${i}`, 300), /300 rows of 400 cannot be read/],
  ])('says so and is never confident: %s', (_name, text, reason) => {
    const result = open(text);
    expect(result.confidenceLevel).toBe('low');
    expect(result.reasons).toMatch(reason);
  });

  it('is not high for even one repeated X', () => {
    const result = open('Time (s),A (V)\n' + rows((i) => `${i === 50 ? 49 : i},${i}`, 100));
    expect(result.confidenceLevel).toBe('medium');
    expect(result.reasons).toMatch(/1 row of 100 would be lost/);
  });

  it('finds a channel that starts after the sampled rows', () => {
    const text = 'Time (s),A (V),B (V)\n' + rows((i) => `${i},${i},${i < 60 ? '' : i}`, 100);
    expect(open(text).traces.map((trace) => trace.points.length)).toEqual([100, 40]);
    expect(open(text).config.confidence).toBe(1);
  });
});

describe('header and data rows', () => {
  const clean = points((i) => i / 1000, v);
  const body = rows((i) => `${i},${v(i)}`);
  it.each([
    ['comment under the header', `Time (ms),CH1 (V)\n# start of data\n${body}`],
    ['two-part comment under the header', `Time (ms),CH1 (V)\n# range 1 V, coupling DC\n${body}`],
    ['rule', `Time (ms),CH1 (V)\n--------,-------\n${body}`],
    ['empty row', `Time (ms),CH1 (V)\n,\n${body}`],
    ['header in a comment', `Model,X1\n# Time (ms),CH1 (V)\n${body}`],
    ['quoted header with line breaks', `"Time\n(ms)","CH1\n(V)"\n${body}`],
    ['text column', 'Time (ms),CH1 (V),Status\n' + rows((i) => `${i},${v(i)},PASS`)],
    ['comments between rows', `# tool, v1\nTime (ms),CH1 (V)\n` + rows((i) => `${i},${v(i)}\n# mark, ${i}`)],
    ['comments after readings', 'Time (ms),CH1 (V)\n' + rows((i) => `${i},${v(i)}${i % 2 ? ' # glitch' : ''}`)],
    ['70-line preamble with other separators', rows((i) => `Setting ${i}: a, b, c`, 70) + 'Time (ms)\tCH1 (V)\n' + rows((i) => `${i}\t${v(i)}`)],
    ['210-line preamble', rows((i) => `Setting ${i},value`, 210) + `Time (ms),CH1 (V)\n${body}`],
    ['CR line ends', `Time (ms),CH1 (V)\n${body}`.replaceAll('\n', '\r')],
  ])('reads names, units and every row: %s', (_name, text) => {
    const result = open(text);
    expect(result.traces).toHaveLength(1);
    expect(result.traces[0]).toMatchObject({ name: 'ch1 (v)', x: 's', y: 'V', points: clean });
    expect(result.config.confidence).toBe(1);
  });

  it.each([['blank', ''], ['-inf', '-inf'], ['NaN', 'NaN']])('keeps the header when the first reading is %s', (_name, cell) => {
    const result = open('Time (ms),CH1 (V)\n' + rows((i) => `${i},${i < 2 ? cell : v(i)}`));
    expect(result.traces[0]).toMatchObject({ name: 'ch1 (v)', points: clean.slice(2) });
  });

  it('lines up a "# time ch1 ch2" header and R row names', () => {
    expect(open('# time ch1 ch2\n' + rows((i) => `${i * 0.5} ${v(i)} ${db(i)}`)).config).toMatchObject({ xCol: 0, yCols: [1, 2], headers: ['time', 'ch1', 'ch2'] });
    expect(open('time voltage\n' + rows((i) => `${i + 1} ${i * 0.5} ${v(i)}`)).config).toMatchObject({ xCol: 1, yCols: [2], headers: ['Column 1', 'time', 'voltage'] });
  });

  it('treats SCPI not-a-number codes as gaps', () => {
    const { traces } = open('Frequency (Hz),Level (dBm)\n' + rows((i) => `${i},${i === 4 ? '9.91E+37' : i === 5 ? '-9.9E37' : db(i)}`));
    expect(traces[0]?.points).toHaveLength(6);
  });

  it('caps the score when the header does not fit the data', () => {
    const result = open('Time (s),CH1 (V)\n' + rows((i) => `${i},${v(i)},${db(i)}`));
    expect(result.confidenceLevel).toBe('low');
    expect(result.reasons).toMatch(/2 names for 3 columns/);
  });
});

describe('files taken for another format', () => {
  const table = 'Frequency (Hz),Level (dBm)\n1000,-1\n2000,-2\n3000,-3\n';
  it.each([
    ['bare #', `#\n# My data\n#\n${table}`],
    ['# Hz dB', '# Hz dB\n1000 -1\n2000 -2\n'],
    ['R&S in a comment', `# R&S ZNB8 export\n${table}`],
    ['R&S with semicolons', '# R&S ZNB export\nfreq[Hz];re:S21;im:S21\n1000;1;2\n2000;2;3\n'],
  ])('opens the wizard: %s', (_name, text) => {
    const parsed = parseForImport(text, 'a.csv');
    expect(parsed.format).toBe('needs-import-wizard');
    expect(parsed.suggestedConfig?.yCols.length).toBeGreaterThan(0);
  });

  it('still opens Touchstone, with a bare # too', () => {
    expect(parseForImport('#\n1 0.5 10\n2 0.4 20\n', 'a.s1p').format).toBe('touchstone');
    expect(parseForImport('# GHz S MA R 50\n1 0.5 10\n2 0.4 20\n', 'a.txt').format).toBe('touchstone');
  });
});

describe('text encodings', () => {
  const text = 'Time (µs),CH1 (V)\n0,1\n1,2\n';
  const utf16 = (big: boolean) => {
    const bytes = new Uint8Array(2 + text.length * 2);
    const view = new DataView(bytes.buffer);
    [0xfeff, ...Array.from(text, (char) => char.charCodeAt(0))].forEach((code, i) => view.setUint16(i * 2, code, !big));
    return bytes;
  };
  it('reads UTF-8, Windows-1252, UTF-16 and padded files the same way', () => {
    const utf8 = new TextEncoder().encode(text);
    const files = [
      utf8, Uint8Array.from(text, (char) => char.charCodeAt(0)), utf16(false), utf16(true),
      Uint8Array.from([...utf8, 0x1a]), Uint8Array.from([...utf8, 0, 0, 0]),
    ];
    for (const bytes of files) expect(decodeMeasurementText(bytes)).toBe(text);
  });

  it('leaves binary captures alone', () => {
    for (const name of ['daq_headerless_f32.dat', 'daq_ascii_hdr_2ch_i16.dat', 'sa_sweep_100M_500M_f32.dat', 'sdr_chirp_burst_1.cf32']) {
      expect(decodeMeasurementText(new Uint8Array(readFileSync(`test files/${name}`)))).toBeNull();
    }
    expect(decodeMeasurementText(new Uint8Array(64))).toBeNull();
    // int16 samples that begin with the UTF-16 mark.
    expect(decodeMeasurementText(new Uint8Array(Int16Array.from({ length: 500 }, (_, i) => (i === 0 ? -257 : Math.round(9000 * Math.sin(i))) || 1).buffer))).toBeNull();
  });
});

describe('the fast row reader matches the plain one', () => {
  let seed = 11;
  const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  it('on 400 random messy tables', () => {
    for (let run = 0; run < 400; run++) {
      const delimiter = pick([',', ';', '\t', ' ']);
      const text = Array.from({ length: 12 }, (_, i) => Array.from({ length: 1 + Math.floor(random() * 5) }, (_cell, col) =>
        col === 0 ? String(i) : pick(['1.5', '-2', '', ' 3 ', '"4"', '"a,b"', 'NaN', '1,5', '0x1F', '9.91e37', '7 # note', 'x', '\u22125'])).join(delimiter)).join(pick(['\n', '\r\n', '\r']));
      const config = { delimiter, skipRows: 0, xCol: pick([0, 1]), yCols: [2, 1, 4], xMult: 1, yMult: 2, domain: 'time' as const, confidence: 1, headers: [], xUnit: 's', yUnit: 'V' };
      const expected = config.yCols.map((col) => {
        const byX = new Map<number, number>();
        for (const line of contentLines(text)) {
          const cells = splitCells(line, config);
          const [x, y] = [cells[config.xCol] ?? '', cells[col] ?? ''];
          if (isTabularNumber(x, config) && isTabularNumber(y, config)) byX.set(parseTabularNumber(x, config), parseTabularNumber(y, config) * 2);
        }
        return [...byX].sort((a, b) => a[0] - b[0]).map(([freq, amp]) => ({ freq, amp }));
      }).filter((data) => data.length > 1);
      expect(parseTabularFile(text, 'r.csv', config).traces.map((trace) => trace.data)).toEqual(expected);
      expect(firstContentLines(text, 5)).toEqual(contentLines(text).slice(0, 5));
    }
  });
});
