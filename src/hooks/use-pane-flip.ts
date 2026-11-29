import { useCallback, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

const DURATION = 180;
const EASING = 'ease-out';
/** Layout shifts below this many pixels are not worth animating. */
const EPSILON = 1;

interface Box { x: number; y: number; w: number; h: number }

const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Layout boxes (offset based, so an animation in flight does not skew them) of the visible layout cells by pane id. */
function measure(grid: HTMLElement): Map<string, Box> {
  const boxes = new Map<string, Box>();
  for (const cell of grid.querySelectorAll<HTMLElement>(':scope > .pane-layout-cell')) {
    const id = cell.dataset['paneId'];
    if (id === undefined || cell.hidden) continue;
    boxes.set(id, { x: cell.offsetLeft, y: cell.offsetTop, w: cell.offsetWidth, h: cell.offsetHeight });
  }
  return boxes;
}

/**
 * FLIP the layout cells of a pane grid: when `layoutKey` changes (a merge, split, swap, insert, delete, grid-size change
 * or close-pane absorb) panes slide from their old box to the new one, new panes fade and scale in, and removed panes
 * leave a fading ghost. Only the cell wrappers animate; ChartPane stays mounted and its internals are never touched.
 * `settleKey` marks renders where the layout moves for another reason (a live gap drag, focus mode): those only
 * refresh the remembered boxes.
 */
export function usePaneFlip(grid: RefObject<HTMLElement | null>, layoutKey: string, settleKey: string) {
  const before = useRef<Map<string, Box> | null>(null);
  const keys = useRef({ layoutKey, settleKey });

  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const previous = before.current;
    const last = keys.current;
    keys.current = { layoutKey, settleKey };
    const next = measure(element);
    before.current = next;
    if (!previous || previous.size === 0 || last.layoutKey === layoutKey || last.settleKey !== settleKey) return;
    if (reducedMotion() || typeof element.animate !== 'function') return;

    for (const cell of element.querySelectorAll<HTMLElement>(':scope > .pane-layout-cell')) {
      const id = cell.dataset['paneId'];
      const to = id === undefined ? undefined : next.get(id);
      if (id === undefined || !to) continue;
      cell.getAnimations().forEach(animation => animation.cancel());
      const from = previous.get(id);
      if (!from) {
        cell.animate([{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { duration: DURATION, easing: EASING });
        continue;
      }
      if (Math.abs(from.x - to.x) < EPSILON && Math.abs(from.y - to.y) < EPSILON
        && Math.abs(from.w - to.w) < EPSILON && Math.abs(from.h - to.h) < EPSILON) continue;
      const scale = `scale(${to.w > 0 ? from.w / to.w : 1}, ${to.h > 0 ? from.h / to.h : 1})`;
      cell.animate([
        { transformOrigin: '0 0', transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) ${scale}` },
        { transformOrigin: '0 0', transform: 'none' },
      ], { duration: DURATION, easing: EASING });
    }
    for (const [id, from] of previous) {
      if (next.has(id)) continue;
      const ghost = document.createElement('div');
      ghost.className = 'pane-layout-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      Object.assign(ghost.style, { left: `${from.x}px`, top: `${from.y}px`, width: `${from.w}px`, height: `${from.h}px` });
      element.appendChild(ghost);
      const fade = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DURATION, easing: EASING });
      fade.onfinish = () => ghost.remove();
      fade.oncancel = () => ghost.remove();
    }
  }, [grid, layoutKey, settleKey]);

  /** Re-measure after the layout moved on its own (window or panel resize) so the next change starts from the right boxes. */
  return useCallback(() => {
    const element = grid.current;
    if (element) before.current = measure(element);
  }, [grid]);
}
