import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseMeasurementFile } from '../../src/domain/parsers/parse-file';
import { migrateWorkspaceV5 } from '../../src/domain/workspace-migrate-v5';
import { initialWorkspaceState } from '../../src/stores/workspace/workspace-state';
import { workspaceFromSnapshot } from '../../src/stores/workspace/workspace-snapshot';
import { traceView } from '../../src/domain/workspace/workspace-trace-view';
import { computeInstance } from '../../src/domain/analysis/instances';
import { buildDemoSnapshot, type ParsedDemoFileInput } from '../../src/demo/build-demo';
import {
  ANTENNA_RECIPE,
  DEMO_RECIPES,
  SCOPE_RECIPE,
  S_MATRIX_RECIPE,
  SPECTRUM_RECIPE,
  VNA_RECIPE,
  type DemoRecipe,
} from '../../src/demo/recipes';

const DEMO_ASSETS_DIR = resolve('demo-assets');

function loadRecipeFiles(recipe: DemoRecipe): Map<string, ParsedDemoFileInput> {
  const map = new Map<string, ParsedDemoFileInput>();
  for (const spec of recipe.files) {
    const text = readFileSync(join(DEMO_ASSETS_DIR, spec.path), 'utf8');
    const parsed = parseMeasurementFile(text, spec.fileName);
    map.set(spec.path, { text, parsed });
  }
  return map;
}

describe('demo recipes (SPEC 2, 4, 7)', () => {
  it('exposes the five recipes in order', () => {
    expect(DEMO_RECIPES.map((r) => r.id)).toEqual([
      'vna',
      's-matrix',
      'spectrum',
      'scope',
      'antenna',
    ]);
  });

  it('builds the vna recipe end to end and passes strict v5 validation', () => {
    const files = loadRecipeFiles(VNA_RECIPE);
    const snapshot = buildDemoSnapshot(VNA_RECIPE, files);

    expect(migrateWorkspaceV5(snapshot)).not.toBeNull();
    const restored = workspaceFromSnapshot(initialWorkspaceState(), snapshot, false);
    expect(restored).not.toBeNull();
    if (!restored) return;

    expect(snapshot.layout.grid.cols).toBe(2);
    expect(snapshot.layout.grid.rows).toBe(2);
    expect(snapshot.layout.grid.merges).toEqual([{ c0: 0, r0: 0, c1: 1, r1: 0 }]);
    const [w0, w1] = snapshot.layout.grid.rowWeights;
    if (w0 !== undefined && w1 !== undefined) {
      expect(w0 / w1).toBeCloseTo(1.15, 2);
    }

    expect(snapshot.panes.length).toBe(3);
    expect(snapshot.panes.map((p) => p.renderMode)).toEqual(['cartesian', 'smith', 'cartesian']);
    expect(snapshot.activePaneId).toBe(snapshot.panes[0]?.id);

    const view = traceView(restored.files, restored.traces);
    const tracesInPane = (idx: number) => {
      const id = snapshot.panes[idx]?.id;
      if (!id) return [];
      return Object.entries(snapshot.traceAssignments)
        .filter(([, ids]) => ids.includes(id))
        .map(([name]) => view.allKnownTraces.find((t) => t.name === name)?.dn ?? name);
    };
    expect(tracesInPane(0).some((n) => /S21/i.test(n))).toBe(true);
    expect(tracesInPane(1).some((n) => /S11/i.test(n))).toBe(true);
    expect(tracesInPane(2).some((n) => /S11/i.test(n))).toBe(true);

    expect(snapshot.panes[0]?.xLinkGroup).toBeTruthy();
    expect(snapshot.panes[0]?.xLinkGroup).toBe(snapshot.panes[2]?.xLinkGroup);
    expect(snapshot.panes[1]?.xLinkGroup).toBe(snapshot.panes[0]?.xLinkGroup);

    expect(snapshot.markers.length).toBe(2);

    expect(snapshot.analyses.length).toBe(1);
    const bwCard = snapshot.analyses[0];
    expect(bwCard?.toolId).toBe('bandwidth');
    if (bwCard) {
      const res = computeInstance(bwCard, {
        traces: view.allKnownTraces,
        markers: restored.markers.markers,
        refLines: restored.lines.refLines,
        files: restored.files.files,
      });
      const numOut = res.outputs?.find((o) => o.type === 'numbers');
      expect(numOut).toBeDefined();
      if (numOut && numOut.type === 'numbers') {
        expect(numOut.values['refAmp']).toBeCloseTo(-0.78, 1);
        expect(numOut.values['bandwidth']).toBeCloseTo(414.2e6, -5);
      }
    }
  });

  it('builds the s-matrix recipe (4x4, 16 S-parameters, 4 row Link X groups)', () => {
    const files = loadRecipeFiles(S_MATRIX_RECIPE);
    const snapshot = buildDemoSnapshot(S_MATRIX_RECIPE, files);

    expect(migrateWorkspaceV5(snapshot)).not.toBeNull();
    const restored = workspaceFromSnapshot(initialWorkspaceState(), snapshot, false);
    expect(restored).not.toBeNull();
    if (!restored) return;

    expect(snapshot.layout.grid.cols).toBe(4);
    expect(snapshot.layout.grid.rows).toBe(4);
    expect(snapshot.layout.grid.merges).toEqual([]);
    expect(snapshot.panes.length).toBe(16);
    expect(snapshot.panes.every((p) => p.renderMode === 'cartesian')).toBe(true);
    expect(snapshot.analyses.length).toBe(0);
    expect(snapshot.markers.length).toBe(0);

    const view = traceView(restored.files, restored.traces);
    for (let r = 0; r < 4; r++) {
      const rowGroup = snapshot.panes[r * 4]?.xLinkGroup;
      expect(rowGroup).toBeTruthy();
      for (let c = 0; c < 4; c++) {
        const idx = r * 4 + c;
        const pane = snapshot.panes[idx];
        expect(pane?.xLinkGroup).toBe(rowGroup);
        const assigned = Object.entries(snapshot.traceAssignments)
          .filter(([, ids]) => pane && ids.includes(pane.id))
          .map(([name]) => view.allKnownTraces.find((t) => t.name === name)?.dn ?? name);
        const expectedParam = `S${r + 1}${c + 1}`;
        expect(assigned.some((n) => n.includes(expectedParam)), `pane ${idx} should hold ${expectedParam}`).toBe(true);
      }
    }
    const distinctRowGroups = new Set([0, 4, 8, 12].map((i) => snapshot.panes[i]?.xLinkGroup));
    expect(distinctRowGroups.size).toBe(4);
  });

  it('builds the spectrum recipe (IP3 auto-markers, Peak table + IP3 Results panes)', () => {
    const files = loadRecipeFiles(SPECTRUM_RECIPE);
    const snapshot = buildDemoSnapshot(SPECTRUM_RECIPE, files);

    expect(migrateWorkspaceV5(snapshot)).not.toBeNull();
    const restored = workspaceFromSnapshot(initialWorkspaceState(), snapshot, false);
    expect(restored).not.toBeNull();
    if (!restored) return;

    expect(snapshot.layout.grid.cols).toBe(3);
    expect(snapshot.layout.grid.rows).toBe(2);
    expect(snapshot.layout.grid.merges).toEqual([{ c0: 0, r0: 0, c1: 1, r1: 1 }]);
    expect(snapshot.panes.length).toBe(3);
    expect(snapshot.panes.map((p) => p.renderMode)).toEqual(['cartesian', 'results', 'results']);

    // Results panes point at existing cards
    const cardIds = new Set(snapshot.analyses.map((a) => a.id));
    expect(snapshot.panes[1]?.resultsSource).toBeTruthy();
    expect(snapshot.panes[2]?.resultsSource).toBeTruthy();
    expect(cardIds.has(snapshot.panes[1]?.resultsSource ?? '')).toBe(true);
    expect(cardIds.has(snapshot.panes[2]?.resultsSource ?? '')).toBe(true);

    // 4 IP3 role markers (F1, F2, IM3L, IM3U)
    const labels = snapshot.markers.map((m) => m.label).sort();
    expect(labels).toEqual(['F1', 'F2', 'IM3L', 'IM3U']);

    // Compute Peak Table (5 peaks) and IP3 value
    const view = traceView(restored.files, restored.traces);
    const peakCard = snapshot.analyses.find((a) => a.toolId === 'peak-table');
    const ip3Card = snapshot.analyses.find((a) => a.toolId === 'ip3');
    expect(peakCard).toBeDefined();
    expect(ip3Card).toBeDefined();

    if (peakCard) {
      const res = computeInstance(peakCard, {
        traces: view.allKnownTraces,
        markers: restored.markers.markers,
        refLines: restored.lines.refLines,
        files: restored.files.files,
      });
      const tbl = res.outputs?.find((o) => o.type === 'table');
      expect(tbl?.type).toBe('table');
      if (tbl && tbl.type === 'table') {
        expect(tbl.rows.length).toBe(5);
      }
    }

    if (ip3Card) {
      const res = computeInstance(ip3Card, {
        traces: view.allKnownTraces,
        markers: restored.markers.markers,
        refLines: restored.lines.refLines,
        files: restored.files.files,
      });
      const numOut = res.outputs?.find((o) => o.type === 'numbers');
      expect(numOut).toBeDefined();
      if (numOut && numOut.type === 'numbers') {
        expect(numOut.values['oip3_avg']).toBeCloseTo(30.37, 1);
      }
    }
  });

  it('builds the scope recipe (time capture, FFT output, Harmonics Results pane)', () => {
    const files = loadRecipeFiles(SCOPE_RECIPE);
    const snapshot = buildDemoSnapshot(SCOPE_RECIPE, files);

    expect(migrateWorkspaceV5(snapshot)).not.toBeNull();
    const restored = workspaceFromSnapshot(initialWorkspaceState(), snapshot, false);
    expect(restored).not.toBeNull();
    if (!restored) return;

    expect(snapshot.layout.grid.cols).toBe(3);
    expect(snapshot.layout.grid.rows).toBe(2);
    expect(snapshot.layout.grid.merges).toEqual([
      { c0: 0, r0: 0, c1: 2, r1: 0 },
      { c0: 0, r0: 1, c1: 1, r1: 1 },
    ]);
    expect(snapshot.panes.length).toBe(3);
    expect(snapshot.panes.map((p) => p.renderMode)).toEqual(['cartesian', 'cartesian', 'results']);

    // FFT derived trace created and placed in Pane 2
    expect(snapshot.derivedTraces.length).toBe(1);
    const fftTrace = snapshot.derivedTraces[0];
    expect(fftTrace).toBeDefined();
    if (fftTrace) {
      expect(snapshot.traceAssignments[fftTrace.name]).toEqual([snapshot.panes[1]?.id]);
    }

    // Markers on fundamental and 5th harmonic
    expect(snapshot.markers.length).toBe(2);
    const freqs = snapshot.markers.map((m) => m.freq).sort((a, b) => a - b);
    expect(freqs[0]).toBeGreaterThan(900);
    expect(freqs[0]).toBeLessThan(1100);
    expect(freqs[1]).toBeGreaterThan(4500);
    expect(freqs[1]).toBeLessThan(5200);

    // Harmonics Results pane points to existing card and computes THD, SNR, SINAD, ENOB, SFDR
    const harmCard = snapshot.analyses.find((a) => a.toolId === 'harmonics');
    expect(harmCard).toBeDefined();
    expect(snapshot.panes[2]?.resultsSource).toBe(harmCard?.id);
    if (harmCard) {
      const view = traceView(restored.files, restored.traces);
      const res = computeInstance(harmCard, {
        traces: view.allKnownTraces,
        markers: restored.markers.markers,
        refLines: restored.lines.refLines,
        files: restored.files.files,
      });
      const numOut = res.outputs?.find((o) => o.type === 'numbers');
      expect(numOut).toBeDefined();
      if (numOut && numOut.type === 'numbers') {
        expect(numOut.values['thd']).toBeLessThan(1e-5);
        expect(numOut.values['snr']).toBeCloseTo(127.9, 0);
        expect(numOut.values['enob']).toBeCloseTo(20.9, 0);
      }
    }
  });

  it('builds the antenna recipe (polar far-field, S11 chart + Smith)', () => {
    const files = loadRecipeFiles(ANTENNA_RECIPE);
    const snapshot = buildDemoSnapshot(ANTENNA_RECIPE, files);

    expect(migrateWorkspaceV5(snapshot)).not.toBeNull();
    const restored = workspaceFromSnapshot(initialWorkspaceState(), snapshot, false);
    expect(restored).not.toBeNull();
    if (!restored) return;

    expect(snapshot.layout.grid.cols).toBe(3);
    expect(snapshot.layout.grid.rows).toBe(2);
    expect(snapshot.layout.grid.merges).toEqual([{ c0: 0, r0: 0, c1: 1, r1: 1 }]);
    expect(snapshot.panes.length).toBe(3);
    expect(snapshot.panes.map((p) => p.renderMode)).toEqual(['polar', 'cartesian', 'smith']);
    expect(snapshot.markers.length).toBe(1);

    const ffCard = snapshot.analyses.find((a) => a.toolId === 'antenna-far-field');
    expect(ffCard).toBeDefined();
    if (ffCard) {
      const view = traceView(restored.files, restored.traces);
      const res = computeInstance(ffCard, {
        traces: view.allKnownTraces,
        markers: restored.markers.markers,
        refLines: restored.lines.refLines,
        files: restored.files.files,
      });
      const numOut = res.outputs?.find((o) => o.type === 'numbers');
      expect(numOut).toBeDefined();
      if (numOut && numOut.type === 'numbers') {
        expect(numOut.values['peakGain']).toBeCloseTo(8.5, 1);
        expect(numOut.values['bw3']).toBeCloseTo(39.93, 1);
        expect(numOut.values['frontToBack']).toBeCloseTo(23.45, 1);
      }
    }
  });

  it('fails loudly when a recipe trace matcher finds nothing', () => {
    const badRecipe: DemoRecipe = {
      ...VNA_RECIPE,
      panes: [
        {
          mode: 'cartesian',
          traces: [{ kind: 'touchstone', fileName: 'cascaded chain.s2p', family: 'S', row: 4, col: 4, view: 'dB' }],
        },
        ...VNA_RECIPE.panes.slice(1),
      ],
    };
    const files = loadRecipeFiles(VNA_RECIPE);
    expect(() => buildDemoSnapshot(badRecipe, files)).toThrow(/not found/i);
  });
});
