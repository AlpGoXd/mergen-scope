import { describe, expect, it } from 'vitest';
import {
  buildPluginExportInput, cleanPluginExportFileName, MAX_EXPORT_BASE_NAME, paneVisibleTraces, pluginExportMimeType,
} from '../../src/domain/plugin-export';
import type { RawFileRecord } from '../../src/types/file';
import type { TouchstoneNetwork } from '../../src/types/touchstone';
import type { DerivedTrace, RawTrace } from '../../src/types/trace';

function makeTouchstoneNetwork(overrides: Partial<TouchstoneNetwork> = {}): TouchstoneNetwork {
  return {
    parameterType: 'S',
    portCount: 2,
    referenceOhms: [50, 50],
    freqUnit: 'Hz',
    dataFormat: 'RI',
    comments: [],
    matrixFormat: 'full',
    version: 1,
    samples: [
      {
        freq: 1e9,
        sMatrix: [
          [{ re: 0.1, im: 0.0 }, { re: 0.8, im: 0.0 }],
          [{ re: 0.8, im: 0.0 }, { re: 0.2, im: 0.0 }],
        ],
      },
      {
        freq: 2e9,
        sMatrix: [
          [{ re: 0.15, im: 0.05 }, { re: 0.75, im: -0.05 }],
          [{ re: 0.75, im: -0.05 }, { re: 0.25, im: 0.05 }],
        ],
      },
    ],
    ...overrides,
  };
}

function makeRawTrace(overrides: Partial<RawTrace> & { id: string; name: string }): RawTrace {
  return {
    kind: 'raw',
    operationType: null,
    sourceTraceIds: [overrides.id],
    parameters: null,
    units: { x: 'Hz', y: 'dB' },
    paneId: 'pane-1',
    mode: '',
    detector: '',
    family: 'spectrum',
    domain: 'frequency',
    data: [
      { freq: 1e9, amp: -10 },
      { freq: 2e9, amp: -12 },
    ],
    file: 'sweep.csv',
    fileName: 'sweep.csv',
    dn: overrides.name,
    ...overrides,
  };
}

describe('paneVisibleTraces', () => {
  it('selects visible traces for the target pane in shown order', () => {
    const t1 = makeRawTrace({ id: 't1', name: 'T1' });
    const t2 = makeRawTrace({ id: 't2', name: 'T2' });
    const t3 = makeRawTrace({ id: 't3', name: 'T3' });
    const t4 = makeRawTrace({ id: 't4', name: 'T4' });
    const result = paneVisibleTraces(
      [t1, t2, t3, t4],
      { T1: ['pane-1'], T2: ['pane-2'], T3: ['pane-1', 'pane-2'], T4: ['pane-1'] },
      { T1: true, T2: true, T3: true, T4: false },
      'pane-1',
    );
    expect(result.map((trace) => trace.id)).toEqual(['t1', 't3']);
  });
});

describe('buildPluginExportInput', () => {
  it('converts visible traces in order and includes each representable source network once', () => {
    const netA = makeTouchstoneNetwork();
    const netB = makeTouchstoneNetwork({
      portCount: 1,
      referenceOhms: [75],
      samples: [
        { freq: 500e6, sMatrix: [[{ re: 0.3, im: -0.1 }]] },
        { freq: 600e6, sMatrix: [[{ re: 0.4, im: -0.2 }]] },
      ],
    });

    const s11 = makeRawTrace({
      id: 's11',
      name: 'filter.s2p S11',
      dn: 'Filter S11',
      family: 'network',
      fileId: 'file-a',
      fileName: 'filter.s2p',
      file: 'filter.s2p',
      touchstoneNetwork: netA,
    });
    const s21 = makeRawTrace({
      id: 's21',
      name: 'filter.s2p S21',
      dn: 'Filter S21',
      family: 'network',
      fileId: 'file-a',
      fileName: 'filter.s2p',
      file: 'filter.s2p',
      // Distinct clone from the same file should still deduplicate by file ID.
      touchstoneNetwork: { ...netA },
    });
    const derived: DerivedTrace = {
      id: 'd1',
      name: 'Diff',
      dn: 'S21 - S11',
      kind: 'derived',
      operationType: 'subtract',
      sourceTraceIds: ['s21', 's11'],
      parameters: null,
      units: { x: 'Hz', y: 'dB' },
      paneId: 'pane-1',
      mode: '',
      detector: '',
      family: 'spectrum',
      domain: 'frequency',
      data: [
        { freq: 1e9, amp: 5 },
        { freq: 2e9, amp: 4 },
      ],
      file: null,
    };
    const cableS11 = makeRawTrace({
      id: 'cable-s11',
      name: 'cable.s1p S11',
      dn: 'Cable S11',
      family: 'network',
      fileId: 'file-b',
      fileName: 'cable.s1p',
      file: 'cable.s1p',
      // Network resolved from files record when trace.touchstoneNetwork is absent.
    });
    const files: readonly RawFileRecord[] = [
      { id: 'file-a', fileName: 'filter.s2p', meta: {}, traces: [s11, s21], touchstoneNetwork: netA },
      { id: 'file-b', fileName: 'cable.s1p', meta: {}, traces: [cableS11], touchstoneNetwork: netB },
    ];

    const input = buildPluginExportInput('Pane 1', [s11, derived, s21, cableS11], files);
    expect(input.name).toBe('Pane 1');
    expect(input.traces.map((trace) => trace.name)).toEqual(['Filter S11', 'S21 - S11', 'Filter S21', 'Cable S11']);
    expect(input.traces[0]?.x).toEqual(new Float64Array([1e9, 2e9]));
    expect(input.traces[0]?.y).toEqual(new Float64Array([-10, -12]));
    expect(input.networks).toHaveLength(2);
    expect(input.networks[0]).toMatchObject({ name: 'filter.s2p', ports: 2, z0: 50, freqHz: [1e9, 2e9] });
    expect(input.networks[1]).toMatchObject({ name: 'cable.s1p', ports: 1, z0: 75, freqHz: [500e6, 600e6] });
  });

  it('skips networks that the public format cannot represent while keeping the traces', () => {
    const yNet = makeTouchstoneNetwork({ parameterType: 'Y' });
    const mixedNet = makeTouchstoneNetwork({
      mixedModeOrder: [{ kind: 'D', pair: 1 }, { kind: 'C', pair: 1 }],
    });
    const nonUniformZ0 = makeTouchstoneNetwork({ referenceOhms: [50, 75] });
    const seventeenPort = makeTouchstoneNetwork({
      portCount: 17,
      referenceOhms: Array.from({ length: 17 }, () => 50),
    });

    const traces = [
      makeRawTrace({ id: 'y11', name: 'Y11', touchstoneNetwork: yNet }),
      makeRawTrace({ id: 'sdd11', name: 'SDD11', touchstoneNetwork: mixedNet }),
      makeRawTrace({ id: 'z0', name: 'Z0', touchstoneNetwork: nonUniformZ0 }),
      makeRawTrace({ id: 'p17', name: 'P17', touchstoneNetwork: seventeenPort }),
    ];

    const input = buildPluginExportInput('Pane 2', traces);
    expect(input.traces).toHaveLength(4);
    expect(input.networks).toEqual([]);
  });

  it('bounds network name length to 120 characters', () => {
    const longName = `${'n'.repeat(150)}.s2p`;
    const trace = makeRawTrace({
      id: 'long',
      name: 'Long',
      file: longName,
      fileName: longName,
      touchstoneNetwork: makeTouchstoneNetwork(),
    });
    const input = buildPluginExportInput('Pane 1', [trace]);
    expect(input.networks[0]?.name.length).toBe(120);
  });
});

describe('cleanPluginExportFileName', () => {
  it('appends the declared extension and strips a redundant matching extension', () => {
    expect(cleanPluginExportFileName('lab-report', 'Pane 1', '.txt')).toBe('lab-report.txt');
    expect(cleanPluginExportFileName('lab-report.txt', 'Pane 1', '.txt')).toBe('lab-report.txt');
    expect(cleanPluginExportFileName('lab-report.TXT', 'Pane 1', '.txt')).toBe('lab-report.txt');
    expect(cleanPluginExportFileName('sweep v1.2', 'Pane 1', '.CSV')).toBe('sweep v1.2.csv');
  });

  it('never adopts a plugin-chosen executable or web extension', () => {
    expect(cleanPluginExportFileName('payload.exe', 'Pane 1', '.txt')).toBe('payload.exe.txt');
    expect(cleanPluginExportFileName('page.html', 'Pane 1', '.dat')).toBe('page.html.dat');
    expect(cleanPluginExportFileName('.txt', 'Pane 1', '.txt')).toBe('Pane 1.txt');
  });

  it('strips path separators, traversal segments, and Windows-forbidden characters', () => {
    expect(cleanPluginExportFileName('../../etc/passwd', 'Pane 1', '.txt')).toBe('etc-passwd.txt');
    expect(cleanPluginExportFileName('..\\..\\Windows\\System32\\cmd', 'Pane 1', '.txt')).toBe('Windows-System32-cmd.txt');
    expect(cleanPluginExportFileName('C:\\Users\\alice\\report:stream', 'Pane 1', '.txt')).toBe('C-Users-alice-report-stream.txt');
    expect(cleanPluginExportFileName('a<b>c"d|e?f*g', 'Pane 1', '.txt')).toBe('a-b-c-d-e-f-g.txt');
    expect(cleanPluginExportFileName('///\\\\\\:::', 'Pane 1', '.txt')).toBe('Pane 1.txt');
  });

  it('strips control characters and Unicode bidi spoofing overrides', () => {
    expect(cleanPluginExportFileName('good\x00\x07\r\n\t\x1f\x7fname', 'Pane 1', '.txt')).toBe('goodname.txt');
    expect(cleanPluginExportFileName('report\u202Egpj.exe', 'Pane 1', '.txt')).toBe('reportgpj.exe.txt');
    expect(cleanPluginExportFileName('\uFEFF\u200Ehello\u2066world', 'Pane 1', '.txt')).toBe('helloworld.txt');
  });

  it('rejects reserved Windows device names and falls back safely', () => {
    for (const hostile of ['CON', 'con', 'PRN', 'aux', 'NUL', 'COM1', 'com9', 'LPT1', 'lpt9', 'CON.foo', 'nul.txt', '  .aux.  ']) {
      expect(cleanPluginExportFileName(hostile, 'Pane 1', '.txt')).toBe('Pane 1.txt');
    }
    expect(cleanPluginExportFileName('CON', 'NUL', '.txt')).toBe('export.txt');
    expect(cleanPluginExportFileName('control', 'Pane 1', '.txt')).toBe('control.txt');
    expect(cleanPluginExportFileName('console-log', 'Pane 1', '.txt')).toBe('console-log.txt');
  });

  it('strips leading dots and trailing dots and spaces, and bounds length cleanly', () => {
    expect(cleanPluginExportFileName('...hidden...', 'Pane 1', '.txt')).toBe('hidden.txt');
    expect(cleanPluginExportFileName('   report . .   ', 'Pane 1', '.txt')).toBe('report.txt');
    expect(cleanPluginExportFileName('   ...   ', 'Pane 1', '.txt')).toBe('Pane 1.txt');
    expect(cleanPluginExportFileName(undefined, 'Pane 1', '.txt')).toBe('Pane 1.txt');
    expect(cleanPluginExportFileName('', '   ', '.bin')).toBe('export.bin');

    const overlong = cleanPluginExportFileName('a'.repeat(300), 'Pane 1', '.txt');
    expect(overlong).toBe(`${'a'.repeat(MAX_EXPORT_BASE_NAME)}.txt`);

    const trailingDotAtLimit = cleanPluginExportFileName(`${'a'.repeat(MAX_EXPORT_BASE_NAME - 1)}.b`, 'Pane 1', '.txt');
    expect(trailingDotAtLimit).toBe(`${'a'.repeat(MAX_EXPORT_BASE_NAME - 1)}.txt`);

    const trailingSpaceAtLimit = cleanPluginExportFileName(`${'a'.repeat(MAX_EXPORT_BASE_NAME - 1)} b`, 'Pane 1', '.txt');
    expect(trailingSpaceAtLimit).toBe(`${'a'.repeat(MAX_EXPORT_BASE_NAME - 1)}.txt`);
  });
});

describe('pluginExportMimeType', () => {
  it('uses text/plain;charset=utf-8 for strings and application/octet-stream for bytes', () => {
    expect(pluginExportMimeType('hello')).toBe('text/plain;charset=utf-8');
    expect(pluginExportMimeType(new Uint8Array([1, 2, 3]))).toBe('application/octet-stream');
  });
});

it('leaves unmeasured S-parameters out of exported networks', () => {
  const trace = makeRawTrace({ id: 't1', name: 'S11', fileId: 'f1' });
  const file: RawFileRecord = {
    id: 'f1', fileName: 'live.s2p', format: 'touchstone', meta: { 'Not measured': 'S12, S22' }, traces: [trace],
    touchstoneNetwork: makeTouchstoneNetwork(),
  };
  expect(Object.keys(buildPluginExportInput('Pane 1', [trace], [file]).networks[0]?.s ?? {})).toEqual(['S11', 'S21']);
});
