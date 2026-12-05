import { useEffect, useRef, useState } from 'react';
import { middleEllipsis } from '../domain/middle-ellipsis';

let canvasContext: CanvasRenderingContext2D | null | undefined;

export function useMiddleEllipsis(text: string) {
  const ref = useRef<HTMLSpanElement>(null);
  const [result, setResult] = useState({ text, shown: text });

  useEffect(() => {
    const label = ref.current;
    if (!label || typeof ResizeObserver === 'undefined') return;

    let width = 0;
    let measuredWidth = -1;
    let measuredFont = '';
    const update = () => {
      const style = getComputedStyle(label);
      const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      if (width === measuredWidth && font === measuredFont) return;
      measuredWidth = width;
      measuredFont = font;
      let shown = text;
      if (width > 0) {
        if (canvasContext === undefined) canvasContext = document.createElement('canvas').getContext('2d');
        const context = canvasContext;
        if (context) {
          context.font = font;
          shown = middleEllipsis(text, width, value => context.measureText(value).width);
        }
      }
      setResult(previous => previous.text === text && previous.shown === shown ? previous : { text, shown });
    };
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      width = entry.contentRect.width;
      update();
    });
    const onFontLoad = () => {
      measuredFont = '';
      update();
    };
    observer.observe(label);
    document.fonts?.addEventListener('loadingdone', onFontLoad);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener('loadingdone', onFontLoad);
    };
  }, [text]);

  return [ref, result.text === text ? result.shown : text] as const;
}
