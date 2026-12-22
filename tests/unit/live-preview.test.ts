import { describe, expect, it, vi } from 'vitest';
import { createLivePreviewStore, makeLivePreview, paneCapture, previewTrace } from '../../src/domain/live-preview';
import type { LivePreview } from '../../src/domain/live-preview';
import { pluginTracesToFile } from '../../src/domain/plugin-conversion';

function scopeFile(id: string, points: number, level: number, start = 0) {
  return pluginTracesToFile({ kind: 'traces', name: id, traces: [{
    id: 'ch1', name: 'Channel 1', domain: 'time', yUnit: 'V',
    x: Float64Array.from({ length: points }, (_, i) => start + i), y: new Float64Array(points).fill(level),
  }] }, id);
}

function preview(name: string, points: number, level: number, endX?: number, overPrevious = true, start = 0): LivePreview {
  const made = makeLivePreview(new Map([[name, {
    x: Float64Array.from({ length: points }, (_, i) => start + i), y: new Float64Array(points).fill(level),
  }]]), endX, overPrevious ? start : null);
  if (!made) throw new Error('Expected a preview.');
  return made;
}

function firstTrace(file: ReturnType<typeof scopeFile>) {
  const trace = file.traces[0];
  if (!trace) throw new Error('Expected a trace.');
  return trace;
}

describe('points of a running reading', () => {
  it('finds a live trace by its name and joins the new points with the rest of the previous reading', () => {
    const file = scopeFile('live', 10, 1, -5);
    const trace = firstTrace(file);
    const drawn = previewTrace(trace, preview(trace.name, 4, 9, 4, true, -5), null);
    expect(drawn.data.map(({ freq, amp }) => [freq, amp])).toEqual([
      [-5, 9], [-4, 9], [-3, 9], [-2, 9], [-1, 1], [0, 1], [1, 1], [2, 1], [3, 1], [4, 1],
    ]);
    // The workspace keeps the complete reading.
    expect(trace.data.every((point) => point.amp === 1)).toBe(true);
  });

  it('draws only new points in the first reading, and nothing past a shorter new end', () => {
    const trace = firstTrace(scopeFile('live', 10, 1));
    expect(previewTrace(trace, preview(trace.name, 3, 9, 9, false), null).data).toHaveLength(3);
    expect(previewTrace(trace, preview(trace.name, 3, 9, 5), null).data.at(-1)?.freq).toBe(5);
    expect(previewTrace(trace, preview('another trace', 3, 9), null)).toBe(trace);
  });

  it('reduces long readings but keeps spikes, and is finer inside the visible range', () => {
    const file = scopeFile('live', 200_000, 0);
    const trace = firstTrace(file);
    const running = preview(trace.name, 100_000, 0, 199_999);
    const curve = running.curves.get(trace.name);
    if (!curve) throw new Error('Expected a curve.');
    curve.y[54_321] = 7;
    curve.y[12_345] = -7;
    const all = previewTrace(trace, running, null).data;
    expect(all.length).toBeLessThan(20_000);
    expect(all.some((point) => point.freq === 54_321 && point.amp === 7)).toBe(true);
    expect(all.some((point) => point.freq === 12_345 && point.amp === -7)).toBe(true);
    expect([all[0]?.freq, all.at(-1)?.freq]).toEqual([0, 199_999]);
    const zoomed = previewTrace(trace, running, { left: 1000, right: 1100 }).data;
    expect(zoomed.filter((point) => point.freq >= 1000 && point.freq <= 1100)).toHaveLength(101);
    expect(zoomed.every((point, i) => i === 0 || point.freq > (zoomed[i - 1]?.freq ?? Infinity))).toBe(true);
  });

  it('places the cursor at the slowest channel and dims only when one reading is all there is', () => {
    const live = scopeFile('live', 10, 1);
    const still = scopeFile('still', 10, 1);
    const trace = firstTrace(live);
    const previews = new Map([['live', preview(trace.name, 4, 9, 9)]]);
    expect(paneCapture([trace], [live, still], previews)).toEqual({ cursors: [{ x: 3, overPrevious: true }], end: 9 });
    expect(paneCapture([trace, firstTrace(still)], [live, still], previews).cursors).toEqual([{ x: 3, overPrevious: false }]);
    expect(paneCapture([firstTrace(still)], [live, still], previews)).toEqual({ cursors: [], end: null });
    const two = makeLivePreview(new Map([
      ['a', { x: Float64Array.of(0, 1, 2), y: new Float64Array(3) }], ['b', { x: Float64Array.of(0, 1), y: new Float64Array(2) }],
    ]), 1, 0);
    expect(two).toMatchObject({ cursorX: 1, endX: undefined });
    expect(makeLivePreview(new Map(), 1, 0)).toBeNull();
  });

  it('leaves out a previous reading that starts later than the new one', () => {
    const curves = new Map([['a', { x: Float64Array.of(-10, -9), y: new Float64Array(2) }]]);
    expect(makeLivePreview(curves, 10, -0.1)?.overPrevious).toBe(false);
    expect(makeLivePreview(curves, 10, -10)?.overPrevious).toBe(true);
    expect(makeLivePreview(curves, 10, -20)?.overPrevious).toBe(true);
    expect(makeLivePreview(curves, 10, null)?.overPrevious).toBe(false);
  });

  it('tells listeners only about real changes', () => {
    const store = createLivePreviewStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.set('live', null);
    expect(listener).not.toHaveBeenCalled();
    store.set('live', preview('a', 2, 1));
    expect(store.version(['live', 'other'])).toBe(1);
    store.set('live', null);
    expect(store.get('live')).toBeUndefined();
    expect(store.version(['live'])).toBe(2);
    stop();
    store.set('live', preview('a', 2, 1));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
