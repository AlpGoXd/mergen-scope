// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AnalysisInstanceCard } from '../../src/components/analysis/AnalysisInstanceCard';
import { FileRow } from '../../src/components/left-panel/FileRow';
import { computeInstance, createInstance } from '../../src/domain/analysis/instances';
import { cachedEqualizerOutcome, equalizerTool } from '../../src/domain/analysis/tools/equalizer';
import { eyeDiagramTool, prepareEyeCompute } from '../../src/domain/analysis/tools/eye-diagram';
import { parseTouchstoneFile } from '../../src/domain/parsers/touchstone';
import { defaultFormValues } from '../../src/domain/plugin-form';
import { AggregateWorkspaceProvider, initialWorkspaceEngine, initialWorkspaceState, useAggregateWorkspace, workspaceEngineReducer, workspaceReducer } from '../../src/stores/aggregate-workspace-store';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

const wave = (x: string, extra: Partial<Trace> = {}) => makeTestTrace({
  id: 'a', name: 'a', domain: x === 'Hz' ? 'frequency' : 'time', family: 'waveform', units: { x, y: 'V' },
  data: [{ freq: 0, amp: -1 }, { freq: 1, amp: 2 }, { freq: 2, amp: -3 }, { freq: 3, amp: 4 }], ...extra,
});

describe('import warning', () => {
  const cut = parseTouchstoneFile('# MHz S MA R 50\n100 0.5 0\n101 0.5 -1\n102 0.5', 'cut.s1p');

  it('is in the Opened toast, on the direct open path', () => {
    const engine = workspaceEngineReducer(initialWorkspaceEngine(), { type: 'change', toastKind: 'opened', command: {
      slice: 'open-data', maxGrid: 4, inputs: [{ id: 'f', name: 'cut.s1p', text: '', parsed: cut }],
    } });
    expect(engine.toastMessage).toBe(`Opened 1 file. cut.s1p: ${String(cut.meta['Import warning'])}`);
  });

  it('is in a toast when a wizard finishes the open', () => {
    const text = 'Time (s),CH1 (V)\n0,1\n1,2\n2,3\n';
    let engine = workspaceEngineReducer(initialWorkspaceEngine(), { type: 'change', command: {
      slice: 'open-data', maxGrid: 4, inputs: [{ id: 'w', name: 'w.csv', text, parsed: { format: 'needs-import-wizard', meta: {}, traces: [] } }],
    } });
    // A WAV file whose header declares 100 samples but holds 3.
    const wav = new DataView(new ArrayBuffer(50));
    const tag = (at: number, word: string) => [...word].forEach((char, i) => wav.setUint8(at + i, char.charCodeAt(0)));
    tag(0, 'RIFF'); wav.setUint32(4, 236, true); tag(8, 'WAVE'); tag(12, 'fmt '); wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true); wav.setUint16(22, 1, true); wav.setUint32(24, 1000, true); wav.setUint32(28, 2000, true);
    wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); tag(36, 'data'); wav.setUint32(40, 200, true);
    engine = { ...engine, present: { ...engine.present, files: { ...engine.present.files,
      wizardQueue: engine.present.files.wizardQueue.map(entry => ({ ...entry, rawBinary: wav.buffer, pendingBatch: undefined })) } } };
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'files', maxGrid: 4, action: { type: 'RESOLVE_BINARY_WIZARD', payload: {
      id: 'w', binaryConfig: { mode: 'auto', startSample: 0, sampleCount: 0, xMult: 1, yMult: 1, yOffset: 0 } as never,
    } } } });
    const file = engine.present.files.files[0];
    expect(engine.present.files.importErrors).toEqual([]);
    expect(file?.meta['Import warning']).toBeTruthy();
    expect(engine.toastMessage).toBe(`Opened 1 file. w.csv: ${String(file?.meta['Import warning'])}`);
  });

  it('marks the file card, with the warning as its tooltip', () => {
    const onWarning = vi.fn();
    render(<FileRow name="cut.s1p" title="cut.s1p" state="ready" onMenu={() => {}} warning="The file is cut off." onWarning={onWarning} />);
    const mark = screen.getByRole('button', { name: 'Import warning for cut.s1p' });
    expect(mark).toHaveAttribute('title', 'Import warning: The file is cut off.');
    expect(mark.querySelector('svg')).not.toBeNull();
    fireEvent.click(mark);
    expect(onWarning).toHaveBeenCalledOnce();
  });
});

describe('Eye and Equalizer X rule', () => {
  for (const tool of [eyeDiagramTool, equalizerTool]) {
    it(`${tool.meta.title}: unknown unit runs, a stated non-time unit is refused with the unit fix`, () => {
      for (const unit of ['s', 'ms', '', 'ticks']) expect(tool.appliesTo(wave(unit))).toEqual({ allowed: true });
      for (const unit of ['Hz', 'V', 'UI']) {
        expect(tool.appliesTo(wave(unit))).toMatchObject({ allowed: false, fix: { xUnit: true }, reason: expect.stringContaining(`X in ${unit}`) });
      }
    });
  }

  it('reads milliseconds as milliseconds', () => {
    const request = prepareEyeCompute(wave('ms'), { traces: [] }, defaultFormValues(eyeDiagramTool.params) as never);
    expect(Array.from(request?.samples.time ?? [])).toEqual([0, 0.001, 0.002, 0.003]);
    const data = Array.from({ length: 2000 }, (_, i) => ({ freq: i * 1e-11, amp: Math.floor(i / 10) % 2 }));
    const inMs = data.map(point => ({ freq: point.freq * 1e3, amp: point.amp }));
    const params = { ...defaultFormValues(equalizerTool.params), bitRateMode: 'manual', bitRateGbps: 10 } as never;
    const seconds = cachedEqualizerOutcome(wave('s', { data }), params);
    const millis = cachedEqualizerOutcome(wave('ms', { data: inMs }), params);
    expect(seconds.ok && millis.ok).toBe(true);
    if (!seconds.ok || !millis.ok) return;
    expect(millis.bitRateHz).toBe(seconds.bitRateHz);
    expect(millis.data[5]?.freq).toBeCloseTo((seconds.data[5]?.freq ?? 0) * 1e3, 12);
  });
});

describe('Offset / scale on an envelope', () => {
  it('maps every stored point and stays an envelope', () => {
    const envelope = wave('s', { envelopeOf: 1000 });
    const instance = createInstance('i', 'offset-scale', { traceId: 'a' }, { offset: 1, scale: -2 });
    const result = instance ? computeInstance(instance, { traces: [envelope] }) : undefined;
    const output = result?.outputs?.[0];
    expect(result?.outputs).toHaveLength(1);
    expect(output?.type === 'trace' && output.trace.data.map(point => point.amp)).toEqual([3, -3, 7, -7]);
    expect(output?.type === 'trace' && output.trace.envelopeOf).toBe(1000);
  });
});

function mountCard(toolId: string, traces: Trace[], secondTraceId?: string) {
  let state = workspaceReducer(initialWorkspaceState(), { slice: 'files', action: {
    type: 'ADD_PARSED_FILE', payload: { id: 'source', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces } },
  } });
  state = workspaceReducer(state, { slice: 'analysis', action: {
    type: 'ADD_ANALYSIS', payload: { toolId, source: { traceId: traces[0]?.id ?? '', ...(secondTraceId ? { secondTraceId } : {}) } },
  } });
  let current: ReturnType<typeof useAggregateWorkspace> | undefined;
  function Card() {
    current = useAggregateWorkspace();
    const instance = current.state.analysis.analyses[0];
    return instance ? <AnalysisInstanceCard instance={instance} /> : null;
  }
  const view = render(<AggregateWorkspaceProvider><Card /></AggregateWorkspaceProvider>);
  act(() => current?.historyDispatch({ type: 'change', command: { slice: 'restore', state } }));
  return view;
}

describe('card refusals', () => {
  it('says why trace math is refused once, with the fix and a disabled button', () => {
    const view = mountCard('trace-math', [wave('s'), wave('Hz', { id: 'b', name: 'b' })], 'b');
    const button = screen.getByRole('button', { name: 'Create trace' });
    expect(button).toBeDisabled();
    const reason = button.getAttribute('title') ?? '';
    expect(reason).not.toBe('');
    expect(view.container.textContent?.split(reason)).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Change X unit of B' })).toBeVisible();
  });

  for (const toolId of ['eye-diagram', 'equalizer']) {
    it(`${toolId}: a frequency trace shows why and offers Change X unit`, () => {
      const view = mountCard(toolId, [wave('Hz')]);
      expect(view.container.textContent?.split('reads a time signal')).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'Change X unit' })).toBeVisible();
    });

    it(`${toolId}: a trace with no X unit says what was assumed`, () => {
      mountCard(toolId, [wave('')]);
      expect(screen.getByText('X has no unit: read as seconds.')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Change X unit' })).toBeVisible();
    });
  }
});
