import { describe, expect, it } from 'vitest';
import { helpCurve } from '../../src/domain/help-curve';

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });

describe('help curve', () => {
  const points = (line: string) => line.slice(1).split('L').map(pair => pair.split(' ').map(Number));
  /** Stretches that run back to the left: one per loop on the way to a button on the right. */
  const loops = (line: string) => points(line).reduce((count, [x = 0], i, all) => {
    const back = (k: number) => k > 0 && (all[k]?.[0] ?? 0) < (all[k - 1]?.[0] ?? 0) - 0.05;
    return x !== undefined && back(i) && !back(i - 1) ? count + 1 : count;
  }, 0);

  it('leaves the text sideways, loops three times and lands on the button from above', () => {
    const curve = helpCurve(box(500, 640, 300, 20), box(1374, 880, 16, 16));
    if (!curve) throw new Error('no curve');
    const all = points(curve.line);
    expect(all[0]).toEqual([808, 650]);
    expect(all.at(-1)).toEqual([1382, 872]);
    expect(loops(curve.line)).toBe(3);
    // Nothing rises over the text it starts from, where the tiles are.
    expect(Math.min(...all.map(([, y = 0]) => y))).toBeGreaterThan(645);
    expect(curve.head).toBe('M1376 866L1382 872L1388 866');
  });
  it('has fewer loops on a short way', () => {
    expect(loops(helpCurve(box(500, 640, 300, 20), box(1080, 880, 16, 16))?.line ?? '')).toBe(1);
    expect(loops(helpCurve(box(500, 640, 300, 20), box(900, 760, 16, 16))?.line ?? '')).toBe(0);
  });
  it('is left out when the button is not below and to the right', () => {
    expect(helpCurve(box(500, 640, 300, 20), box(820, 880, 16, 16))).toBeNull();
    expect(helpCurve(box(500, 640, 300, 20), box(1374, 670, 16, 16))).toBeNull();
  });
});
