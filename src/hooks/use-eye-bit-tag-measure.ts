import { useLayoutEffect, useRef, useState } from 'react';

type MeasureTag = (label: string) => number;
let canvasContext: CanvasRenderingContext2D | null | undefined;

export function useEyeBitTagMeasure(enabled: boolean) {
  const ref = useRef<HTMLSpanElement>(null);
  const [measure, setMeasure] = useState<MeasureTag | null>(null);

  useLayoutEffect(() => {
    const probe = ref.current;
    if (!enabled || !probe) {
      setMeasure(null);
      return;
    }
    if (canvasContext === undefined) canvasContext = document.createElement('canvas').getContext('2d');
    const context = canvasContext;
    if (!context) return;

    const update = () => {
      const style = window.getComputedStyle(probe);
      const font = `${style.fontStyle || 'normal'} ${style.fontWeight || 'normal'} ${style.fontSize} ${style.fontFamily}`;
      const insets = [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
        .reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0);
      const measureTag: MeasureTag = label => {
        context.font = font;
        return Math.ceil(context.measureText(label).width + insets) + 1;
      };
      setMeasure(() => measureTag);
    };

    update();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(probe, { box: 'border-box' });
    document.fonts?.addEventListener('loadingdone', update);
    document.fonts?.addEventListener('loadingerror', update);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener('loadingdone', update);
      document.fonts?.removeEventListener('loadingerror', update);
    };
  }, [enabled]);

  return { ref, measure };
}
