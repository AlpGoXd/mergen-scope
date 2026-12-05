// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { EyeBitLinesLayer } from '../../src/components/chart/EyeBitLinesLayer';
import { StoreRoot } from '../../src/stores/StoreRoot';
import type { AnalysisInstance } from '../../src/types/analysis-instance';
import { makeTestTrace } from './helpers';

afterEach(() => {
  vi.restoreAllMocks();
});

it('fits the full bit-line labels and remeasures when timing or fonts change', () => {
  let fontGrowth = 0;
  const measureText = vi.fn((label: string) => ({ width: label.length * 7.2 + fontGrowth }));
  const context = { font: '', measureText };
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const fonts = new EventTarget();
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  onTestFinished(() => {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
    else Reflect.deleteProperty(document, 'fonts');
  });

  const sourceTraces = [makeTestTrace({ id: 'capture', domain: 'time', units: { x: 's', y: 'V' },
    data: [{ freq: 0, amp: 0 }, { freq: 500e-12, amp: 1 }] })];
  const scale = Object.assign((time: number) => 50 + time * 1e12, {
    invert: (x: number) => (x - 50) / 1e12,
    domain: () => [0, 500e-12],
  });
  function layer(bitLengthPs: number) {
    const card: AnalysisInstance = {
      id: 'eye', toolId: 'eye-diagram', params: { timing: 'manual', offsetPs: 31, bitLengthPs },
      source: { traceId: 'capture' }, collapsed: false, outputTraceId: null,
    };
    return <>
      <style>{`.ln-edge { font: normal 600 12px monospace; padding: 0 6px; border: 1px solid; }`}</style>
      <svg>
        <EyeBitLinesLayer cards={[card]} sourceTraces={sourceTraces} xAxisMap={{ 0: { scale } }}
          offset={{ left: 50, top: 20, width: 500, height: 200 }} hideXTicks={false} onGripDown={() => true} />
      </svg>
    </>;
  }

  const { getByText, rerender } = render(layer(100), { wrapper: StoreRoot });
  expect(context.font).toBe('normal 600 12px monospace');
  expect(getContext).toHaveBeenCalledExactlyOnceWith('2d');
  const widthOf = (label: string) => {
    const tag = getByText(label).parentElement;
    expect(tag?.localName).toBe('foreignObject');
    return tag?.getAttribute('width');
  };
  expect(widthOf('Bit 1 · 100 ps')).toBe('116');
  expect(widthOf('31 ps')).toBe('51');
  expect(widthOf('131 ps')).toBe('59');

  rerender(layer(80));
  expect(widthOf('Bit 1 · 80 ps')).toBe('109');
  fontGrowth = 3;
  act(() => { fonts.dispatchEvent(new Event('loadingdone')); });
  expect(widthOf('Bit 1 · 80 ps')).toBe('112');
});
