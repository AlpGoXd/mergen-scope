import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { boundaryPercentages, evenPair, moveBoundary } from '../../domain/pane-grid';
import type { GapSegment } from '../../domain/pane-grid';
import type { PaneGrid } from '../../types/pane-grid';

export function LayoutDivider({ segment, saved, grid, original, pixels, minima, style, onLive, onCommit, onCancel, onActive }: {
  segment: GapSegment; saved: PaneGrid; grid: PaneGrid; original: PaneGrid; pixels: number;
  minima: readonly [number, number]; style: CSSProperties;
  onLive: (grid: PaneGrid) => void; onCommit: (grid: PaneGrid) => void; onCancel: () => void;
  onActive: (active: boolean) => void;
}) {
  const drag = useRef<{ start: number; saved: PaneGrid; original: PaneGrid; latest: PaneGrid; pointerId: number; element: HTMLDivElement; moved: boolean } | null>(null);
  const [active, setActive] = useState(false);
  const notify = useRef(onActive);
  notify.current = onActive;
  useEffect(() => {
    if (!active) return;
    const notifyActive = notify.current;
    notifyActive(true);
    return () => notifyActive(false);
  }, [active]);
  const cancel = () => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    setActive(false);
    if (current.element.hasPointerCapture(current.pointerId)) current.element.releasePointerCapture(current.pointerId);
    onCancel();
  };
  useEffect(() => {
    if (drag.current && drag.current.saved !== saved) cancel();
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && drag.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancel();
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  });
  const { axis, boundary } = segment;
  const vertical = axis === 'column';
  const coordinate = (event: PointerEvent) => vertical ? event.clientX : event.clientY;
  const move = (source: PaneGrid, delta: number) => moveBoundary(source, axis, boundary, delta, pixels, minima);
  const reset = () => onCommit(evenPair(saved, axis, boundary));
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const backward = vertical ? 'ArrowLeft' : 'ArrowUp';
    const forward = vertical ? 'ArrowRight' : 'ArrowDown';
    if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); reset(); return; }
    const step = pixels * (event.shiftKey ? 0.1 : 0.02);
    const delta = event.key === backward ? -step : event.key === forward ? step : event.key === 'Home' ? -pixels : event.key === 'End' ? pixels : null;
    if (delta !== null) {
      event.preventDefault();
      const next = move(original, delta);
      if (next !== original) onCommit(next);
    }
  };
  const percentages = boundaryPercentages(grid, axis, boundary);
  return <div role="separator" aria-label="Resize panes" aria-orientation={vertical ? 'vertical' : 'horizontal'} tabIndex={0} style={style}
    className={`layout-divider layout-divider--${vertical ? 'vertical' : 'horizontal'}${active ? ' is-dragging' : ''}`}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { start: coordinate(event), saved, original, latest: original, pointerId: event.pointerId, element: event.currentTarget, moved: false };
    }}
    onPointerMove={event => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      const delta = coordinate(event) - current.start;
      if (!current.moved && Math.abs(delta) <= 4) return;
      current.moved = true;
      setActive(true);
      current.latest = move(current.original, delta);
      onLive(current.latest);
    }}
    onPointerUp={event => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      drag.current = null;
      setActive(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      if (current.original === current.latest) onCancel();
      else onCommit(current.latest);
    }}
    onPointerCancel={cancel} onLostPointerCapture={cancel} onDoubleClick={reset} onKeyDown={onKeyDown}>
    {active && percentages && <span className="layout-divider__tag t-readout">{percentages[0]}% · {percentages[1]}%</span>}
  </div>;
}
