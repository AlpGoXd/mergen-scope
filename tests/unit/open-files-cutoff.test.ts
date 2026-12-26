import { describe, expect, it, vi } from 'vitest';
import { parseLeCroyTrc } from '../../src/domain/parsers/lecroy-trc';
import { parseTekIsf } from '../../src/domain/parsers/tek-isf';
import { parseNpyBin } from '../../src/domain/parsers/npy-bin';
import { parseWavBin } from '../../src/domain/parsers/wav-bin';
import { parseTouchstoneFile } from '../../src/domain/parsers/touchstone';
import {
  buildSpectreParsedFile, inspectSpectreFile, inspectSpectreFolder, inspectSingleSpectreFile, readSpectreSignals,
} from '../../src/domain/parsers/spectre';
import type { SpectreFolderFile } from '../../src/domain/parsers/spectre';
import { MAX_FOLDER_FILES } from '../../src/domain/parsers/spectre';
import { REFUSE_BYTES } from '../../src/domain/file-size-policy';
import { readDroppedDirectory } from '../../src/hooks/drop-transfer';
import type { WebkitDirectoryEntry } from '../../src/hooks/drop-transfer';

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const warningOf = (parsed: { readonly meta: Record<string, unknown> }) => String(parsed.meta['Import warning'] ?? '');

/** A two-segment sequence capture of 10 samples each, keeping `present` samples. */
function lecroy(present: number): ArrayBuffer {
  const desc = 346;
  const buffer = new ArrayBuffer(desc + 20);
  const view = new DataView(buffer);
  new Uint8Array(buffer).set(new TextEncoder().encode('WAVEDESC'));
  view.setInt16(34, 1, true);
  view.setInt32(36, desc, true);
  view.setInt32(60, 20, true);
  view.setInt32(116, 20, true);
  view.setInt32(144, 2, true);
  view.setFloat32(156, 1, true);
  view.setFloat32(176, 1e-6, true);
  for (let i = 0; i < 20; i++) view.setInt8(desc + i, i);
  return buffer.slice(0, desc + present);
}

describe('cut-off files open what is complete and say so', () => {
  it('LeCroy keeps the segment boundaries the header declares', () => {
    const result = parseLeCroyTrc(lecroy(13), 'cut.trc');
    if (!result.ok) throw new Error(result.error);
    expect(result.parsed.traces.map((t) => t.data.map((p) => p.amp))).toEqual([
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [10, 11, 12],
    ]);
    expect(result.parsed.traces[1]?.data[0]?.freq).toBe(0);
    expect(warningOf(result.parsed)).toContain('13 of the 20 samples');
    expect(parseLeCroyTrc(lecroy(1), 'none.trc').ok).toBe(false);
  });

  it('Tek ISF drops the half sample', () => {
    const head = bytes(':WFMP:BYT_N 2;BN_F RI;BYT_O MSB;NR_P 4;XIN 1E-3;XZE 0;PT_O 0;YMU 1;YOF 0;YZE 0;XUN "s";YUN "V";:CURVE #18');
    const file = new Uint8Array([...new Uint8Array(head), 0, 1, 0, 2, 0]);
    const result = parseTekIsf(file.buffer, 'cut.isf');
    if (!result.ok) throw new Error(result.error);
    expect(result.parsed.traces[0]?.data).toEqual([{ freq: 0, amp: 1 }, { freq: 1e-3, amp: 2 }]);
    expect(warningOf(result.parsed)).toContain('2 of the 4 samples');
  });

  it('NPY keeps whole channels and the whole part of the next one', () => {
    let header = "{'descr': '<i2', 'fortran_order': False, 'shape': (20, 6), }";
    header = header.replace('(20, 6)', '(2, 20)').padEnd(117, ' ') + '\n';
    const file = new Uint8Array(10 + header.length + 2 * 25 + 1);
    file.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, header.length, 0]);
    file.set(new Uint8Array(bytes(header)), 10);
    const result = parseNpyBin(file.buffer, 'cut.npy');
    if (!result.ok) throw new Error(result.error);
    expect(result.parsed.traces.map((t) => t.data.length)).toEqual([20, 5]);
    expect(warningOf(result.parsed)).toContain('CH2: ');
    expect(warningOf(result.parsed)).toContain('5 of the 20 samples');
  });

  it('WAV says how many frames are missing', () => {
    const buffer = new ArrayBuffer(44 + 7);
    const view = new DataView(buffer);
    const text = (at: number, value: string) => new Uint8Array(buffer).set(new TextEncoder().encode(value), at);
    text(0, 'RIFF'); text(8, 'WAVE'); text(12, 'fmt '); text(36, 'data');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 1000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    view.setUint32(40, 20, true);
    const result = parseWavBin(buffer, 'cut.wav');
    if (!result.ok) throw new Error(result.error);
    expect(result.parsed.traces[0]?.data).toHaveLength(3);
    expect(warningOf(result.parsed)).toContain('3 of the 10 sample frames');
  });

  it.each([
    ['a missing value', '# Hz S RI\n1 0 0\n2 0'],
    ['half a number', '# Hz S RI\n1 0 0\n2 0 1e-'],
  ])('Touchstone drops the last point cut inside %s', (_name, text) => {
    const parsed = parseTouchstoneFile(text, 'cut.s1p');
    expect(parsed.touchstoneNetwork?.samples.map((s) => s.freq)).toEqual([1]);
    expect(warningOf(parsed)).toContain('cut off');
  });

  it('Touchstone still refuses a value missing in the middle', () => {
    expect(() => parseTouchstoneFile('# Hz S RI\n1 0 0\n2 0\n3 0 0\n4 0 0\n', 'bad.s1p')).toThrow(/Incomplete|unreadable/);
  });

  it('Spectre PSF ASCII drops a half-written value and says how much is there', () => {
    const text = [
      'HEADER', '"PSFversion" "1.00"', '"analysis type" "tran"', '"PSF sweep points" 4',
      'TYPE', '"sweep" FLOAT DOUBLE', '"V" FLOAT DOUBLE PROP("units" "V")',
      'SWEEP', '"time" "sweep" PROP("units" "s")', 'TRACE', '"out" "V"', 'VALUE',
      '"time" 0', '"out" 1.5', '"time" 1', '"out" 2.5', '"time" 2', '"out" 3.',
    ].join('\n');
    const inspected = inspectSpectreFile(bytes(text));
    if (!inspected.ok || !inspected.analyses[0]) throw new Error('not inspected');
    const info = inspected.analyses[0];
    const decoded = readSpectreSignals(bytes(text), info, ['out']);
    if (!decoded.ok) throw new Error(decoded.error);
    expect(Array.from(decoded.x)).toEqual([0, 1]);
    const built = buildSpectreParsedFile({ fileName: 'cut.tran', analysis: info, decoded, complexDisplay: 'mag-db' });
    if (!built.ok) throw new Error(built.error);
    expect(warningOf(built.parsed)).toContain('2 of the 4 points');
  });
});

describe('size limits ask instead of refusing', () => {
  const nutmeg = 'Title: t\nPlotname: Transient Analysis\nFlags: real\nNo. Variables: 2\nNo. Points: 2\nVariables:\n\t0\ttime\ttime\n\t1\tv(a)\tvoltage\nValues:\n0\t0\n\t1\n1\t1\n\t2\n';
  const file = (name: string, size: number): SpectreFolderFile => ({
    name, relativePath: name, size,
    readHead: async () => bytes(nutmeg),
    readAll: async () => bytes(nutmeg),
    readRange: async (a, b) => bytes(nutmeg).slice(a, b),
  });

  it('lists a result over 500 MB as openable, flagged for a question', async () => {
    const single = await inspectSingleSpectreFile(file('big.raw', REFUSE_BYTES + 1));
    expect(single.ok && single.entries[0]).toMatchObject({ openable: true, largeFileWarning: true });
    const folder = await inspectSpectreFolder([file('big.raw', REFUSE_BYTES + 1)], 'run');
    expect(folder.ok && folder.entries[0]).toMatchObject({ openable: true, largeFileWarning: true });
  });

  it('inspects a folder over the file limit only when accepted', async () => {
    const files = Array.from({ length: MAX_FOLDER_FILES + 1 }, (_, i) => file(`f${i}.txt`, 10));
    const refused = await inspectSpectreFolder(files, 'run');
    expect(!refused.ok && refused.error).toMatch(/Too many files/);
    const accepted = await inspectSpectreFolder(files.slice(0, 1).concat(files), 'run', () => false, true);
    expect(accepted.ok ? '' : accepted.error).not.toMatch(/Too many files/);
  }, 30_000);

  it('asks once while reading a dropped folder over the file limit', async () => {
    const entries = Array.from({ length: MAX_FOLDER_FILES + 2 }, (_, i) => ({
      name: `f${i}`, isFile: true, isDirectory: false, file: (done: (f: File) => void) => done(new File([''], `f${i}`)),
    }));
    const root = (): WebkitDirectoryEntry => {
      let sent = false;
      return {
        name: 'run', isFile: false, isDirectory: true,
        createReader: () => ({ readEntries: (done: (list: never[]) => void) => { const list = sent ? [] : entries; sent = true; done(list as never[]); } }),
      } as unknown as WebkitDirectoryEntry;
    };
    const yes = vi.fn(async () => true);
    const read = await readDroppedDirectory(root(), undefined, yes);
    expect(read.ok && read.files).toHaveLength(MAX_FOLDER_FILES + 2);
    expect(yes).toHaveBeenCalledTimes(1);
    expect(await readDroppedDirectory(root(), undefined, async () => false)).toMatchObject({ ok: false, cancelled: true });
  }, 30_000);
});
