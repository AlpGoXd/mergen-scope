import { describe, expect, it } from 'vitest';
import { defaultBinaryConfig, parseBinaryWithConfig } from '../../src/domain/parsers/raw-binary';
import { classifyBinaryConfidence } from '../../src/domain/parsers/binary-detect';
import { parseTekIsf } from '../../src/domain/parsers/tek-isf';
import { parseLeCroyTrc } from '../../src/domain/parsers/lecroy-trc';
import { parseWavBin } from '../../src/domain/parsers/wav-bin';
import { parseRSDat } from '../../src/domain/parsers/rs-dat';

const buffer = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer;

function isf(preamble: string, payload: readonly number[]): ArrayBuffer {
  const head = Buffer.from(`${preamble}:CURVE #1${payload.length}`, 'latin1');
  return buffer(new Uint8Array([...head, ...payload]));
}

function npy(values: readonly number[]): ArrayBuffer {
  let header = `{'descr': '<f8', 'fortran_order': False, 'shape': (${values.length},), }`;
  header = `${header.padEnd(117, ' ')}\n`;
  const out = new Uint8Array(10 + header.length + values.length * 8);
  out.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, header.length, 0]);
  out.set(Buffer.from(header, 'latin1'), 10);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setFloat64(10 + header.length + i * 8, v, true));
  return out.buffer;
}

function trc(segments: number): ArrayBuffer {
  const out = new Uint8Array(346 + segments * 16 + 4);
  out.set(Buffer.from('WAVEDESC', 'latin1'));
  const view = new DataView(out.buffer);
  view.setUint16(34, 1, true);
  view.setInt32(36, 346, true);
  view.setInt32(48, segments > 1 ? segments * 16 : 0, true);
  view.setInt32(60, 4, true);
  view.setInt32(116, 4, true);
  view.setInt32(128, 3, true);
  view.setInt32(144, segments, true);
  view.setFloat32(156, 1, true);
  view.setFloat32(176, 1e-9, true);
  return out.buffer;
}

function wav24(blockAlign: number): ArrayBuffer {
  const data = blockAlign * 2;
  const out = new Uint8Array(44 + data);
  out.set(Buffer.from('RIFF', 'latin1'), 0);
  out.set(Buffer.from('WAVEfmt ', 'latin1'), 8);
  out.set(Buffer.from('data', 'latin1'), 36);
  const view = new DataView(out.buffer);
  view.setUint32(4, 36 + data, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 48000 * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 24, true);
  view.setUint32(40, data, true);
  return out.buffer;
}

function scope(values: readonly number[], patch: object) {
  const file = npy(values);
  const result = parseBinaryWithConfig(file, 'a.npy', { ...defaultBinaryConfig('a.npy', file.byteLength, 'npy'), ...patch });
  if (!result.ok) throw new Error(result.error);
  return result.parsed;
}

const TEK = 'BYT_N 2;BN_F RI;NR_P 2;XIN 1;YMU 1;';

describe('Tektronix .isf', () => {
  it.each(['BYT_OR LSB', 'BYT_O LSB', 'BY_OR LSB'])('honours %s', (order) => {
    const result = parseTekIsf(isf(`:WFMP:${TEK}${order};`, [1, 0, 2, 0]), 'a.isf');
    expect(result.ok && result.parsed.traces[0]?.data.map((p) => p.amp)).toEqual([1, 2]);
  });

  it('refuses envelope records', () => {
    const result = parseTekIsf(isf(`:WFMP:${TEK}PT_F ENV;`, [0, 1, 0, 2]), 'a.isf');
    expect(result.ok ? '' : result.error).toMatch(/envelope/);
  });
});

describe('LeCroy .trc', () => {
  it('refuses sequence mode and keeps single records', () => {
    expect(parseLeCroyTrc(trc(1), 'a.trc').ok).toBe(true);
    const result = parseLeCroyTrc(trc(3), 'a.trc');
    expect(result.ok ? '' : result.error).toMatch(/3 segments/);
  });
});

describe('WAV', () => {
  it('refuses 24-bit samples in 4-byte containers', () => {
    expect(parseWavBin(wav24(3), 'a.wav').ok).toBe(true);
    const result = parseWavBin(wav24(4), 'a.wav');
    expect(result.ok ? '' : result.error).toMatch(/4-byte containers/);
  });
});

describe('X axis override in scope mode', () => {
  it('uses the sample rate for Time when the header has no time base', () => {
    const parsed = scope([1, 2, 3], { xDomain: 'time', sampleRateHz: 1000 });
    expect(parsed.traces[0]?.data.map((p) => p.freq)).toEqual([0, 0.001, 0.002]);
    expect(parsed.traces[0]?.units.x).toBe('s');
    const noRate = scope([1, 2, 3], { xDomain: 'time', sampleRateHz: 0 });
    expect(noRate.traces[0]?.units.x).toBe('unitless');
  });

  it('keeps each sample at its own X when NaN samples are dropped', () => {
    const parsed = scope([1, NaN, 3, 4, 5], { xDomain: 'frequency', freqStartHz: 100, freqStopHz: 500 });
    expect(parsed.traces[0]?.data.map((p) => p.freq)).toEqual([100, 300, 400, 500]);
  });

  it('keeps each block at its own sample index after boxcar decimation', () => {
    const parsed = scope([1, 2, 3, 4, 5, 6], { xDomain: 'index', startSample: 0, reduction: { mode: 'decimate', factor: 3 } });
    expect(parsed.traces[0]?.data.map((p) => p.freq)).toEqual([0, 3]);
    const angle = scope([1, 2, 3, 4], { xDomain: 'angle', xStartValue: 0, xStopValue: 300, reduction: { mode: 'decimate', factor: 2 } });
    expect(angle.traces[0]?.data.map((p) => p.freq)).toEqual([0, 200]);
  });
});

describe('raw extensions', () => {
  it.each([['a.u16', 'uint16'], ['a.i24', 'int24'], ['a.u24', 'uint24'], ['a.pcm', 'int16']])('%s defaults to %s', (name, type) => {
    expect(defaultBinaryConfig(name, 1200, null).sampleType).toBe(type);
  });

  it('does not trust the .pcm sample width', () => {
    expect(classifyBinaryConfidence({ mode: 'raw', detectedScope: null, fileName: 'a.pcm' }).level).toBe('low');
  });
});

describe('R&S DAT', () => {
  const zeroSpan = ['Type;FSVA;', 'x-Unit;s;', 'y-Unit;dBuV;', 'Ref Level;20;dBm', 'Trace;1;', 'Values;2;', '0;50', '0.001;51'];

  it('takes the axis units from x-Unit and y-Unit', () => {
    const parsed = parseRSDat(zeroSpan.join('\n'), 'a.dat');
    expect(parsed.traces[0]?.units).toEqual({ x: 's', y: 'dBuV' });
    expect(parsed.traces[0]?.domain).toBe('time');
    expect(parsed.meta['Import warning']).toBeUndefined();
  });

  it('warns about cut-off files and hidden second levels', () => {
    const cut = parseRSDat(['Trace;1;', 'Values;1001;', '1;-10;-20;', '2;-11;-21;'].join('\n'), 'a.dat');
    expect(cut.meta['Import warning']).toMatch(/declares 1001 points but 2 were read/);
    expect(cut.meta['Import warning']).toMatch(/only the first is shown/);
  });
});
