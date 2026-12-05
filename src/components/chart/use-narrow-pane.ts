import { useLayoutEffect, useRef, useState } from 'react';
import { isNarrowPaneWidth } from '../../domain/pane-grid-size';

/** Measure the pane overlay's own width; unmeasured width (0) stays wide so jsdom renders keep full hints. */
export function useNarrowPane() {
  const ref = useRef<HTMLButtonElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (element.clientWidth > 0) setWidth(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const entry = entries.find(item => item.target === element) ?? entries[0];
      if (!entry) return;
      setWidth(entry.contentRect.width || element.clientWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, narrow: isNarrowPaneWidth(width) };
}
