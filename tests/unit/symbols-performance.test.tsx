// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SymbolsLayer } from '../../src/components/chart/SymbolsLayer';
import * as dotsAndSymbols from '../../src/domain/dots-and-symbols';
import { makeTestTrace } from './helpers';

const { planDotsAndSymbols } = dotsAndSymbols;

describe('planning symbols on a long noisy trace', () => {
  it('reads each point a bounded number of times', () => {
    let reads = 0;
    const points = Array.from({ length: 2001 }, (_, i) => {
      const y = (i * 7919) % 401;
      return { get x() { reads += 1; return i * 0.6; }, y };
    });
    const plan = planDotsAndSymbols({ points, showDots: false, showSymbols: true });
    expect(plan.symbols).toHaveLength(points.length);
    expect(new Set(plan.symbols.map(symbol => symbol.sampleIndex)).size).toBe(points.length);
    expect(reads).toBeLessThan(points.length * 20);
  });

  it('snaps to a sample next to the symbol along a line that loops back', () => {
    // Out to the right, then back just above: the closest sample on screen can be on the other leg.
    const out = [0, 100, 200].map(x => ({ x, y: 10 }));
    const back = [145, 0].map(x => ({ x, y: 0 }));
    const plan = planDotsAndSymbols({ points: [...out, ...back], showDots: true, showSymbols: true, spacing: 290 });
    // The one position is at x = 145 on the first leg, between samples 1 and 2.
    expect(plan.symbols[0]?.sampleIndex).toBe(1);
  });

  it('does not plan again when the layer redraws with the same inputs', () => {
    const spy = vi.spyOn(dotsAndSymbols, 'planDotsAndSymbols');
    const trace = makeTestTrace({ id: 'a', name: 'a', data: [{ freq: 0, amp: 0 }, { freq: 4, amp: 1 }] });
    const x = Object.assign((value: number) => value * 100, { domain: () => [0, 4] });
    const y = Object.assign((value: number) => value * 100, { domain: () => [0, 1] });
    const traces = [trace];
    const offset = { left: 0, top: 0, width: 400, height: 100 };
    const layer = () => <svg><SymbolsLayer traces={traces} showDots={false} xAxisMap={{ x: { scale: x } }} yAxisMap={{ y: { scale: y } }} offset={offset}
      resolveColorOverride={() => '#000'} traceSymbolOverride={() => 'circle'} huePaletteOverride="standard" /></svg>;
    const view = render(layer());
    view.rerender(layer());
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
