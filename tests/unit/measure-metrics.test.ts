import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENBW } from '../../src/domain/analysis/noise-psd';
import { computeReciprocityIsolation } from '../../src/domain/analysis/touchstone';
import { parseMeasurementFile } from '../../src/domain/parsers/parse-file';
import { migrateWorkspaceV5 } from '../../src/domain/workspace-migrate-v5';
import { initialWorkspaceState, snapshotFromWorkspace, workspaceReducer } from '../../src/stores/aggregate-workspace-store';
import type { TouchstoneContext } from '../../src/types/analysis';

/** A 10 ns delay line. */
const delayLine = () => {
  const lines = [0, 1, 2, 3].map(i => {
    const freq = 1e6 * (i + 1);
    const angle = -360 * freq * 10e-9;
    return `${freq} 0 0 1 ${angle} 1 ${angle} 0 0`;
  });
  return `# Hz S MA R 50\n${lines.join('\n')}\n`;
};

describe('measurement values', () => {
  it('puts group delay halfway between its two samples, also in an older save', () => {
    const text = delayLine();
    let state = workspaceReducer(initialWorkspaceState(), { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: { id: 'f', fileName: 'line.s2p', parsed: parseMeasurementFile(text, 'line.s2p'), text } } });
    state = workspaceReducer(state, { slice: 'files', action: { type: 'APPEND_TOUCHSTONE_VIEW', payload: { fileId: 'f', family: 'S', row: 2, col: 1, view: 'Group delay' } } });
    const snapshot = JSON.parse(JSON.stringify(snapshotFromWorkspace(state))) as NonNullable<ReturnType<typeof snapshotFromWorkspace>>;
    const delayId = state.files.files[0]?.displayTraces?.at(-1)?.id;
    const read = (saved: typeof snapshot) => {
      const file = saved.files[0];
      const display = file?.displayTraces?.find(item => item.id === delayId);
      const trace = file?.traces.find(item => item.parameters?.['displayTraceId'] === delayId);
      return { display: display?.points.map(point => point.x), trace: trace?.data.map(point => point.freq) };
    };
    const midpoints = [1.5e6, 2.5e6, 3.5e6];
    expect(read(snapshot)).toEqual({ display: midpoints, trace: midpoints });

    // What an older version saved: the same delays at the upper frequency of each step.
    const older = structuredClone(snapshot) as unknown as {
      displayTraces: { id: string; points: { x: number }[] }[];
      files: { displayTraces: { id: string; points: { x: number }[] }[]; traces: { parameters?: Record<string, unknown>; data: { freq: number }[] }[] }[];
    };
    for (const display of [...older.displayTraces, ...(older.files[0]?.displayTraces ?? [])]) {
      if (display.id === delayId) display.points.forEach(point => { point.x = Math.ceil(point.x / 1e6) * 1e6; });
    }
    older.files[0]?.traces.find(item => item.parameters?.['displayTraceId'] === delayId)?.data.forEach(point => { point.freq = Math.ceil(point.freq / 1e6) * 1e6; });
    const migrated = migrateWorkspaceV5(older);
    expect(migrated && read(migrated)).toEqual({ display: midpoints, trace: midpoints });
  });

  it('reads isolation from S12, not from the gain of an amplifier', () => {
    const gain = { re: 10, im: 0 };
    const leak = { re: 0.01, im: 0 };
    const context = { portCount: 2, network: { portCount: 2, samples: [{ freq: 1, sMatrix: [[leak, leak], [gain, leak]] }] } } as unknown as TouchstoneContext;
    expect(computeReciprocityIsolation(context)?.worstIsolationDb.value).toBeCloseTo(40);
  });

  it('uses the noise bandwidth of each filter shape', () => {
    expect(ENBW['gaussian']?.k).toBeCloseTo(Math.sqrt(Math.PI / (4 * Math.LN2)), 3);
    expect(ENBW['fivepole']?.k).toBe(1.111);
  });
});
