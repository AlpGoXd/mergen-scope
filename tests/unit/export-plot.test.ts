import { latexPaneLayout } from '../../src/domain/export-latex';
import { DEFAULT_LATEX_OPTIONS } from '../../src/domain/export-document';
import { describe, expect, it } from 'vitest';
import { autoExportAxes, engineeringExportAxis, exportAxisTitle, exportGroupLayout, exportTick, exportTraceName, groupExportLegends, placeExportLabels } from '../../src/domain/export-plot';
import type { Trace } from '../../src/types/trace';

describe('export axes', () => {
  it('uses units and a shared engineering prefix with plain ticks', () => {
    const trace = { domain: 'frequency', units: { x: 'Hz', y: 'dB' }, kind: 'raw', networkSource: { family: 'S', view: 'dB' } } as Trace;
    const axes = autoExportAxes(trace, [0.5e9, 2e9], [-40, -10], [0.5e9, 1e9, 1.5e9]);
    expect(axes.x.title).toBe('Frequency (GHz)');
    expect(exportTick(axes.x, 0.5e9)).toBe('0.5');
    expect(exportTick(axes.x, 1e9)).toBe('1.0');
    expect(axes.y.title).toBe('Magnitude (dB)');
    const time = autoExportAxes({ ...trace, domain: 'time', units: { x: 's', y: 'V' } }, [0, 0.004], [-2, 2]);
    expect([time.x.title, time.y.title]).toEqual(['Time (ms)', 'Voltage (V)']);
    expect(autoExportAxes({ ...trace, units: { x: 'Hz', y: 'dBm' } }, [0, 1e9], [-60, 20]).y.title).toBe('Power (dBm)');
  });

  it('uses an offset for a narrow span near a large base frequency', () => {
    const axis = engineeringExportAxis('Frequency', 'Hz', [1.4202e9, 1.4208e9], [1.4202e9, 1.4204e9, 1.4206e9]);
    expect(axis.title).toBe('Frequency − 1.42 GHz (kHz)');
    expect(exportTick(axis, 1.4202e9)).toBe('200');
    expect(exportTick(axis, 1.4208e9)).toBe('800');
    expect(exportAxisTitle(axis, 'edit', 'Sweep (MHz)')).toBe('Sweep − 1.42 GHz (kHz)');
    expect(exportAxisTitle(axis, 'off')).toBe('− 1.42 GHz (kHz)');
  });

  it('keeps fractional tick intervals and the full offset needed to reconstruct a value', () => {
    const regular = engineeringExportAxis('Frequency', 'Hz', [0, 10e9], [0, 2.5e9, 5e9, 7.5e9, 10e9]);
    expect(exportTick(regular, 2.5e9)).toBe('2.5');
    const narrow = engineeringExportAxis('Frequency', 'Hz', [1234567890, 1234567891], [1234567890, 1234567891]);
    expect(narrow.title).toContain('1.23456789 GHz');
  });
});

it('groups legends by pane without removing a trace shared between panes', () => {
  const a = { id: 's11' }, b = { id: 's21' };
  const grouped = groupExportLegends([{ id: 'P1', traces: [a, b, a] }, { id: 'P2', traces: [b] }]);
  expect([...grouped]).toEqual([['P1', [a, b]], ['P2', [b]]]);
  const trace = { kind: 'raw', file: 'chain.s2p', dn: 'chain.s2p S21 magnitude-db', networkSource: { family: 'S', row: 1, col: 0, view: 'dB' } } as Trace;
  expect(exportTraceName(trace)).toBe('S21 · dB');
  expect(exportTraceName({ ...trace, dn: 'My measurement' })).toBe('My measurement');
});

it('stacks coincident marker labels and reports ones that cannot fit', () => {
  const anchor = { x: 60, y: 40, width: 70, height: 10 };
  const positions = placeExportLabels([anchor, anchor, anchor, { ...anchor, width: 150 }], 120, 80);
  expect(positions.slice(0, 3).every(Boolean)).toBe(true);
  const first = positions[0]!, second = positions[1]!, third = positions[2]!;
  expect(new Set([first.y, second.y, third.y]).size).toBe(3);
  expect(positions[3]).toBeNull();
});

it('honours merges, weights and gaps when laying out exported panes', () => {
  const grid = { cols: 2, rows: 2, colWeights: [0.25, 0.75], rowWeights: [0.5, 0.5], merges: [{ c0: 0, c1: 0, r0: 0, r1: 1 }] };
  expect(exportGroupLayout(grid)).toEqual({ columns: 2, rows: 2, boxes: [
    { x: 0, y: 0, width: 0.25, height: 1 },
    { x: 0.25, y: 0, width: 0.75, height: 0.5 },
    { x: 0.25, y: 0.5, width: 0.75, height: 0.5 },
  ] });
  expect(exportGroupLayout(grid, [1, 2], [0.25, 0.25])).toEqual({ columns: 1, rows: 2, boxes: [
    { x: 0, y: 0, width: 1, height: 0.375 },
    { x: 0, y: 0.625, width: 1, height: 0.375 },
  ] });
});

it('positions LaTeX axes by weighted grid rectangles, leaving skipped pane positions intact', () => {
  const grid = {
    cols: 2, rows: 2, colWeights: [0.4, 0.6], rowWeights: [0.5, 0.5],
    merges: [{ c0: 0, c1: 0, r0: 0, r1: 1 }],
  };
  const axis = { source: '', files: [], axis: { colors: [], options: ['width=1mm, height=1mm,'], body: [] } };
  const output = latexPaneLayout([axis, null, axis], { ...DEFAULT_LATEX_OPTIONS, width: 'fixed', widthMm: 100 }, '', grid, undefined, 0.6);
  expect(output.source).toContain('at={(0mm,-0mm)},width=38.6mm,height=60mm,');
  expect(output.source).toContain('at={(42.1mm,-31.35mm)},width=57.9mm,height=28.65mm,');
  expect(output.source).not.toContain('width=1mm');
});


it('uses groupplot for an unmerged grid and preserves empty cells', () => {
  const grid = { cols: 2, rows: 2, colWeights: [0.4, 0.6], rowWeights: [0.5, 0.5], merges: [] };
  const axis = { source: '', files: [], axis: { colors: [], options: ['width=1mm, height=1mm,'], body: ['% trace'] } };
  const output = latexPaneLayout([axis, null, axis, axis], DEFAULT_LATEX_OPTIONS, '', grid);
  expect(output.source).toContain('\\usepgfplotslibrary{groupplots}');
  expect(output.source).toContain('group size=2 by 2');
  expect(output.source).toContain('\\nextgroupplot[group/empty plot]');
  expect(output.source).not.toContain('\\begin{axis}');
});
