import { describe, expect, it } from 'vitest';
import {
  dragEyeBit, eyeBitGeometry, eyeBitTagPositions, eyeTraceTimeSpan, foundEyeBitParams, hitEyeBitGrip,
} from '../../src/domain/analysis/eye/bit-lines';
import type { EyeBitLines } from '../../src/domain/analysis/eye/bit-lines';
import { eyeFoldWindow } from '../../src/domain/analysis/eye/signal';
import { dragReducer, idleDragState } from '../../src/domain/chart/drag-state';

const ps = (value: number) => value / 1e12;
const card: EyeBitLines = {
  id: 'first',
  params: { timing: 'manual', offsetPs: 1070, bitLengthPs: 100 },
  span: [ps(1000), ps(2000)],
  xSpanUI: eyeFoldWindow(2),
};

function geometry(left = 1000, right = 2000, width = 1000, lines = card) {
  return eyeBitGeometry(lines, [ps(left), ps(right)], { left: 50, width },
    time => 50 + (time * 1e12 - left) * width / (right - left),
    x => ps(left + (x - 50) * (right - left) / width));
}

describe('Eye bit lines', () => {
  it('uses absolute trace time for the grips and repeats whole bits only within the capture and view', () => {
    const lines = geometry();
    expect(lines?.grips).toEqual([
      { side: 'left', x: 120, timePs: 1070 }, { side: 'right', x: 220, timePs: 1170 },
    ]);
    expect(lines?.band).toEqual([120, 220]);
    expect(lines?.ticks).toEqual([320, 420, 520, 620, 720, 820, 920, 1020].map(x => expect.closeTo(x, 8)));
    expect(geometry(1100, 1400, 300)).toMatchObject({
      band: [50, 120], grips: [{ side: 'right', x: 120 }], ticks: [220, 320],
    });
    expect(geometry(1500, 2050, 550)).toMatchObject({
      band: null, grips: [], ticks: [120, 220, 320, 420, 520].map(x => expect.closeTo(x, 8)),
    });
    expect(geometry(1670, 1870, 200)?.ticks).toEqual([50, 150, 250].map(x => expect.closeTo(x, 8)));
  });

  it('skips dense boundaries without losing alignment or enumerating the capture', () => {
    const denseCard = { ...card, params: { ...card.params, bitLengthPs: 0.000001 } };
    const lines = geometry(1000, 2000, 60, denseCard);
    expect(lines?.ticks.length).toBeGreaterThan(5);
    for (const [i, x] of (lines?.ticks ?? []).entries()) {
      const bit = (1000 + (x - 50) * 1000 / 60 - 1070) / 0.000001;
      expect(bit - Math.round(bit)).toBeCloseTo(0, 4);
      const last = lines?.ticks[i - 1];
      if (last !== undefined) expect(x - last).toBeGreaterThanOrEqual(5.999999);
    }
  });

  it('projects odd and even fold spans around the same Bit 1 grips', () => {
    const odd = { ...card, xSpanUI: eyeFoldWindow(3) };
    expect(geometry()?.foldSpan).toEqual([expect.closeTo(70), expect.closeTo(270)]);
    expect(geometry(1000, 2000, 1000, odd)?.foldSpan).toEqual([expect.closeTo(120), expect.closeTo(420)]);
    expect(geometry(1100, 1300, 200, odd)?.foldSpan).toEqual([expect.closeTo(50), expect.closeTo(250)]);
    expect(geometry(1000, 2000, 1000, odd)?.grips).toEqual(geometry()?.grips);
  });

  it('thins by pixel distance on a log axis', () => {
    const project = (time: number) => 20 * Math.log10(time / ps(1000));
    const lines = eyeBitGeometry({ ...card, span: [ps(1000), ps(1e7)] }, [ps(1000), ps(1e7)], { left: 0, width: 80 },
      project, x => ps(1000 * 10 ** (x / 20)));
    expect(lines?.ticks.length).toBeGreaterThan(5);
    for (const [i, x] of (lines?.ticks ?? []).entries()) {
      const last = lines?.ticks[i - 1] ?? project(ps(1170));
      expect(x - last).toBeGreaterThanOrEqual(5.999999);
    }
  });

  it('hits only the grip and prefers the nearest grip when two cards overlap', () => {
    const first = geometry();
    const second = geometry(1000, 2000, 1000, {
      ...card, id: 'second', params: { ...card.params, offsetPs: 1074 },
    });
    if (!first || !second) throw new Error('Expected two bit pairs');
    const lines = [first, second];
    expect(hitEyeBitGrip(lines, 10, 121, 17)?.card.id).toBe('first');
    expect(hitEyeBitGrip(lines, 10, 122, 17)?.card.id).toBe('second');
    expect(hitEyeBitGrip(lines, 10, 220, 17)?.grip.side).toBe('right');
    expect(hitEyeBitGrip(lines, 10, 220, 25)).toBeNull();
    expect(hitEyeBitGrip(lines, 10, 160, 17)).toBeNull();
  });

  it('stacks overlapping tags and clamps them to the plot edges', () => {
    expect(eyeBitTagPositions([{ x: 50, width: 30 }, { x: 58, width: 40 }, { x: 149, width: 35 }], { left: 50, width: 100 }))
      .toEqual([{ left: 50, width: 30, row: 0 }, { left: 50, width: 40, row: 1 }, { left: 115, width: 35, row: 0 }]);
  });

  it('omits a tag wider than the plot without taking up a row', () => {
    expect(eyeBitTagPositions([{ x: 75, width: 51 }, { x: 75, width: 50 }], { left: 50, width: 50 }))
      .toEqual([null, { left: 50, width: 50, row: 0 }]);
  });

  it('uses the finite samples for the capture span and rejects decreasing or empty time', () => {
    expect(eyeTraceTimeSpan([{ freq: 0, amp: NaN }, { freq: 1, amp: 0 }, { freq: 3, amp: 1 }])).toEqual([1, 3]);
    expect(eyeTraceTimeSpan([{ freq: 3, amp: 1 }, { freq: 1, amp: 0 }])).toBeNull();
    expect(eyeTraceTimeSpan([])).toBeNull();
    expect(geometry(1000, 2000, 1000, { ...card, params: { ...card.params, bitLengthPs: NaN } })).toBeNull();
  });
});

describe('dragging Eye bit lines', () => {
  it('moves the left grip without changing the period, clamping both ends to the capture', () => {
    const drag = { card, side: 'left' } as const;
    expect(dragEyeBit(drag, ps(1200))).toEqual({ timing: 'manual', offsetPs: 1200, bitLengthPs: 100 });
    expect(dragEyeBit(drag, ps(0))?.offsetPs).toBeCloseTo(1000, 8);
    expect(dragEyeBit(drag, ps(2500))?.offsetPs).toBeCloseTo(1900, 8);
  });

  it('resizes at a fixed offset and clamps to a positive period and the end of the capture', () => {
    const drag = { card, side: 'right' } as const;
    expect(dragEyeBit(drag, ps(1230))).toEqual({ timing: 'manual', offsetPs: 1070, bitLengthPs: 160 });
    expect(dragEyeBit(drag, ps(3000))?.bitLengthPs).toBeCloseTo(930, 8);
    expect(dragEyeBit(drag, ps(1060))?.bitLengthPs).toBeGreaterThan(0);
    expect(dragEyeBit(drag, NaN)).toBeNull();
  });

  it('converts found timing to Manual on either grip and shares release and cancel with the chart', () => {
    const params = foundEyeBitParams({ source: 'auto', offsetS: ps(1070), bitLengthS: ps(100), bitRate: 1e10,
      edgeCount: 42, uiCount: 100, skippedSamples: 0 });
    if (!params) throw new Error('Expected Auto timing');
    const auto = { ...card, params };
    expect(dragEyeBit({ card: auto, side: 'left' }, ps(1250))).toEqual({ timing: 'manual', offsetPs: 1250, bitLengthPs: 100 });
    const eyeBit = { card: auto, side: 'right', startClientX: 220, grabOffset: 0 } as const;
    const active = dragReducer(idleDragState, { type: 'start-eye-bit', eyeBit });
    expect(dragEyeBit(eyeBit, ps(1270))).toEqual({ timing: 'manual', offsetPs: 1070, bitLengthPs: 200 });
    expect(dragReducer(active, { type: 'start-zoom', start: 1500 })).toBe(active);
    expect(dragReducer(active, { type: 'release' })).toBe(idleDragState);
    expect(dragReducer(active, { type: 'cancel' })).toBe(idleDragState);
  });
});
