import { describe, expect, it } from 'vitest';
import { parseTouchstoneFile } from '../../src/domain/parsers/touchstone';
import {
  computeMixedModeReferenceOhms,
  convertMixedModeToSingleEndedMatrix,
  convertSingleEndedToMixedModeMatrix,
  defaultMixedModeConfig,
  mixedModeCellLabel,
  mixedModePortsFromConfig,
  parseMixedModeOrderTokens,
  renormalizeSMatrix,
  validateMixedModeConfig,
} from '../../src/domain/touchstone/mixed-mode';
import {
  appendTouchstoneDisplayTrace,
  makeDefaultTouchstoneState,
  recomputeMixedModeFile,
} from '../../src/domain/touchstone/selections';
import { canRenderInPane } from '../../src/domain/pane-placement';
import { smithTraceSamples } from '../../src/domain/smith-pane-model';
import { cx } from '../../src/domain/complex';
import type { ComplexMatrix } from '../../src/types/touchstone';
import type { RawFileRecord } from '../../src/types/file';
import type { Pane } from '../../src/types/pane';

/** Build a symmetric 4-port coupled differential line where (1->3) and (2->4) are the through paths. */
function makeFourPortThroughS4P(): string {
  // For Adjacent pairing (1,2)(3,4): port 1 (+in) connects to port 3 (+out) with S31=S13=0.8,
  // port 2 (-in) connects to port 4 (-out) with S42=S24=0.8, reflection Sii=0.1, small cross-coupling 0.05.
  // Row-major 4x4 RI:
  const row1 = '0.1 0   0.05 0   0.8 0   0.02 0';
  const row2 = '0.05 0  0.1 0    0.02 0  0.8 0';
  const row3 = '0.8 0   0.02 0   0.1 0   0.05 0';
  const row4 = '0.02 0  0.8 0    0.05 0  0.1 0';
  return [
    '# GHz S RI R 50',
    `1.0 ${row1}`,
    `    ${row2}`,
    `    ${row3}`,
    `    ${row4}`,
    `2.0 ${row1}`,
    `    ${row2}`,
    `    ${row3}`,
    `    ${row4}`,
  ].join('\n');
}

function toRawFileRecord(name: string, text: string, id = 'file-mm-1'): RawFileRecord {
  const parsed = parseTouchstoneFile(text, name);
  return {
    id,
    fileName: name,
    meta: parsed.meta,
    traces: parsed.traces,
    datasets: parsed.datasets,
    displayTraces: parsed.displayTraces,
    touchstoneNetwork: parsed.touchstoneNetwork,
    format: parsed.format,
  };
}

describe('mixed-mode S-parameter math', () => {
  it('converts a symmetric 4-port differential through line with zero mode conversion', () => {
    const file = toRawFileRecord('diff_line.s4p', makeFourPortThroughS4P());
    const s = file.touchstoneNetwork!.samples[0]!.sMatrix;
    const cfg = defaultMixedModeConfig(4, 'adjacent');
    const ports = mixedModePortsFromConfig(cfg);
    expect(ports.map((p) => `${p.kind}${p.index}`)).toEqual(['D1', 'D2', 'C1', 'C2']);
    expect(mixedModeCellLabel(ports[1]!, ports[0]!)).toBe('SDD21');
    expect(mixedModeCellLabel(ports[2]!, ports[0]!)).toBe('SCD11');

    const mm = convertSingleEndedToMixedModeMatrix(s, ports, [50, 50, 50, 50]);
    expect(mm).not.toBeNull();
    // SDD11 = S11 - S12 = 0.1 - 0.05 = 0.05
    expect(mm![0]![0]!.re).toBeCloseTo(0.05, 10);
    // SDD21 = S31 - S32 = 0.8 - 0.02 = 0.78
    expect(mm![1]![0]!.re).toBeCloseTo(0.78, 10);
    // SCC11 = S11 + S12 = 0.1 + 0.05 = 0.15
    expect(mm![2]![2]!.re).toBeCloseTo(0.15, 10);
    // SCC21 = S31 + S32 = 0.8 + 0.02 = 0.82
    expect(mm![3]![2]!.re).toBeCloseTo(0.82, 10);
    // Symmetric network -> zero mode conversion (SCD = SDC = 0)
    expect(mm![2]![0]!.re).toBeCloseTo(0, 10);
    expect(mm![3]![0]!.re).toBeCloseTo(0, 10);
    expect(mm![0]![2]!.re).toBeCloseTo(0, 10);

    // Reference impedances: Zdd = 100, Zcc = 25
    expect(computeMixedModeReferenceOhms(ports, [50, 50, 50, 50])).toEqual([100, 100, 25, 25]);
  });

  it('supports partial pairing (5-port: 2 diff pairs + 1 SE port) and exact SE->MM->SE round-trip', () => {
    const cfg = defaultMixedModeConfig(5, 'adjacent');
    expect(cfg.pairs).toEqual([{ pos: 1, neg: 2 }, { pos: 3, neg: 4 }]);
    expect(cfg.singleEnded).toEqual([5]);
    expect(validateMixedModeConfig(cfg, 5)).toBe(true);

    const ports = mixedModePortsFromConfig(cfg);
    expect(mixedModeCellLabel(ports[0]!, ports[4]!)).toBe('SDS15');
    expect(mixedModeCellLabel(ports[4]!, ports[4]!)).toBe('S55');

    const s: ComplexMatrix = Array.from({ length: 5 }, (_, r) =>
      Array.from({ length: 5 }, (_, c) => cx((r + 1) * 0.07 - (c + 1) * 0.03, (r - c) * 0.04)),
    );
    const refs = [50, 50, 50, 50, 75];
    const mm = convertSingleEndedToMixedModeMatrix(s, ports, refs);
    expect(mm).not.toBeNull();
    expect(computeMixedModeReferenceOhms(ports, refs)).toEqual([100, 100, 25, 25, 75]);

    const recovered = convertMixedModeToSingleEndedMatrix(mm!, ports);
    expect(recovered).not.toBeNull();
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        expect(recovered![r]![c]!.re).toBeCloseTo(s[r]![c]!.re, 10);
        expect(recovered![r]![c]!.im).toBeCloseTo(s[r]![c]!.im, 10);
      }
    }
  });

  it('renormalizes unequal per-port reference impedances accurately', () => {
    // 1-port 75 Ohm load measured at 50 Ohm: S11 = (75-50)/(75+50) = 0.2 -> at 75 Ohm should be 0.
    const s1: ComplexMatrix = [[cx(0.2, 0)]];
    const r1 = renormalizeSMatrix(s1, [50], [75]);
    expect(r1).not.toBeNull();
    expect(r1![0]![0]!.re).toBeCloseTo(0, 10);

    // 2-port with unequal Z0 = [50, 75] converts cleanly without throwing or NaN.
    const s2: ComplexMatrix = [
      [cx(0.1, -0.05), cx(0.7, 0.1)],
      [cx(0.7, 0.1), cx(-0.1, 0.08)],
    ];
    const ports = mixedModePortsFromConfig(defaultMixedModeConfig(2, 'adjacent'));
    const mm = convertSingleEndedToMixedModeMatrix(s2, ports, [50, 75]);
    expect(mm).not.toBeNull();
    expect(Number.isFinite(mm![0]![0]!.re)).toBe(true);
    expect(computeMixedModeReferenceOhms(ports, [50, 75])).toEqual([125, 31.25]);
  });
});

describe('Touchstone 2.x [Mixed-Mode Order] parser', () => {
  it('parses [Mixed-Mode Order] files, sets metadata, opens in MM, and inverts to SE', () => {
    const ts2 = [
      '[Version] 2.0',
      '# GHz S RI R 50',
      '[Number of Ports] 4',
      '[Reference] 100 100 25 25',
      '[Mixed-Mode Order] D1,2 D3,4',
      '  C1,2 C3,4',
      '[Network Data]',
      '1.0 0.05 0  0.78 0  0 0  0 0',
      '    0.78 0  0.05 0  0 0  0 0',
      '    0 0     0 0     0.15 0  0.82 0',
      '    0 0     0 0     0.82 0  0.15 0',
      '[End]',
    ].join('\n');

    const file = toRawFileRecord('native_mm.s4p', ts2);
    expect(file.meta['Mixed-Mode Order']).toBe('D1,2 D3,4 C1,2 C3,4');
    expect(file.touchstoneNetwork?.mixedModeOrder?.map((p) => `${p.kind}${p.index}`)).toEqual(['D1', 'D2', 'C1', 'C2']);
    expect(makeDefaultTouchstoneState(file).activeFamily).toBe('MM');

    // Can add an MM trace (SDD21) directly AND invert back to S (S31 = (SDD21 + SCC21)/2 = 0.80)
    const state = makeDefaultTouchstoneState(file);
    const withMm = appendTouchstoneDisplayTrace(file, state, 'MM', 2, 1, 'Mag');
    expect(withMm.traces[0]?.networkSource?.parameterLabel).toBe('SDD21');
    expect(withMm.traces[0]?.data[0]?.amp).toBeCloseTo(0.78, 6);

    const withSe = appendTouchstoneDisplayTrace(withMm, state, 'S', 3, 1, 'Mag');
    expect(withSe.traces[1]?.data[0]?.amp).toBeCloseTo(0.8, 6);
  });

  it('rejects malformed [Mixed-Mode Order] definitions', () => {
    expect(() => parseMixedModeOrderTokens(['D1,2', 'D3,4', 'C1,2'], 4)).toThrow(/expected 4/i);
    expect(() => parseMixedModeOrderTokens(['D1,2', 'D3,4', 'C1,2', 'S4'], 4)).toThrow(/missing matching C3,4/i);
    expect(() => parseMixedModeOrderTokens(['D1,2', 'C1,2', 'S2', 'S4'], 4)).toThrow(/overlaps/i);
    expect(() => parseMixedModeOrderTokens(['D1,1', 'C1,1'], 2)).toThrow(/Invalid/i);
  });
});

describe('live mixed-mode recompute and Smith pane Z0', () => {
  it('live-recomputes plotted MM traces when port pairing changes and drops removed port indices', () => {
    const file = toRawFileRecord('diff_line.s4p', makeFourPortThroughS4P());
    const state = makeDefaultTouchstoneState(file);
    const withSdd21 = appendTouchstoneDisplayTrace(file, state, 'MM', 2, 1, 'Mag');
    const originalTrace = withSdd21.traces[0]!;
    expect(originalTrace.networkSource?.parameterLabel).toBe('SDD21');
    expect(originalTrace.data[0]?.amp).toBeCloseTo(0.78, 6);

    // Switch from Adjacent (1,2)(3,4) to Through (1,3)(2,4): keeps exact id & name, updates value live!
    const through = defaultMixedModeConfig(4, 'through');
    const { file: recomputed, removedTraceNames } = recomputeMixedModeFile(withSdd21, through);
    expect(removedTraceNames).toEqual([]);
    expect(recomputed.traces[0]?.id).toBe(originalTrace.id);
    expect(recomputed.traces[0]?.name).toBe(originalTrace.name);
    // Under Through (1,3)(2,4): SDD21 = 0.5*(S21 - S23 - S41 + S43) = 0.5*(0.05 - 0.02 - 0.02 + 0.05) = 0.03
    expect(recomputed.traces[0]?.data[0]?.amp).toBeCloseTo(0.03, 6);

    // Reduce to 1 diff pair (1,2) + 2 SE ports (3,4): D2 no longer exists -> SDD21 dropped!
    const partial = { preset: 'custom' as const, pairs: [{ pos: 1, neg: 2 }], singleEnded: [3, 4] };
    const { file: reduced, removedTraceNames: dropped } = recomputeMixedModeFile(recomputed, partial);
    expect(dropped).toEqual([originalTrace.name]);
    expect(reduced.traces).toHaveLength(0);
  });

  it('supports SDDii (2*Z0) and SCCii (Z0/2) on Smith panes while refusing off-diagonal MM traces', () => {
    const file = toRawFileRecord('diff_line.s4p', makeFourPortThroughS4P());
    const state = makeDefaultTouchstoneState(file);
    const withSdd11 = appendTouchstoneDisplayTrace(file, state, 'MM', 1, 1, 'dB');
    const withScc11 = appendTouchstoneDisplayTrace(withSdd11, state, 'MM', 3, 3, 'dB');
    const withSdd21 = appendTouchstoneDisplayTrace(withScc11, state, 'MM', 2, 1, 'dB');

    const smithPane: Pane = { id: 'pane-smith', title: 'Smith', renderMode: 'smith' };
    const sdd11Trace = withSdd21.traces[0]!;
    const scc11Trace = withSdd21.traces[1]!;
    const sdd21Trace = withSdd21.traces[2]!;

    expect(canRenderInPane({ trace: sdd11Trace, paneIds: [], displayTrace: withSdd21.displayTraces![0] }, smithPane).allowed).toBe(true);
    expect(canRenderInPane({ trace: scc11Trace, paneIds: [], displayTrace: withSdd21.displayTraces![1] }, smithPane).allowed).toBe(true);
    expect(canRenderInPane({ trace: sdd21Trace, paneIds: [], displayTrace: withSdd21.displayTraces![2] }, smithPane).allowed).toBe(false);

    const sdd11Smith = smithTraceSamples(sdd11Trace);
    const scc11Smith = smithTraceSamples(scc11Trace);
    expect(sdd11Smith?.z0).toBe(100);
    expect(sdd11Smith?.shortName).toBe('SDD11');
    expect(sdd11Smith?.samples[0]?.gamma.re).toBeCloseTo(0.05, 6);
    expect(scc11Smith?.z0).toBe(25);
    expect(scc11Smith?.shortName).toBe('SCC11');
    expect(scc11Smith?.samples[0]?.gamma.re).toBeCloseTo(0.15, 6);
  });
});
