import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { boundaryPercentages, equalWeights, evenPair, moveBoundary } from '../../domain/pane-grid';
import type { GapSegment } from '../../domain/pane-grid';
import type { PaneGrid } from '../../types/pane-grid';
import { PopoverAt } from '../shared/Controls';

export function LayoutDivider({ segment, saved, grid, original, pixels, minima, style, onLive, onCommit, onCancel, onActive, insertion }: {
  segment: GapSegment; saved: PaneGrid; grid: PaneGrid; original: PaneGrid; pixels: number;
  minima: readonly [number, number]; style: CSSProperties;
  onLive: (grid: PaneGrid) => void; onCommit: (grid: PaneGrid) => void; onCancel: () => void;
  onActive: (active: boolean) => void;
  insertion?: { run: () => void; reason: string | undefined };
}) {
  const drag = useRef<{ x: number; y: number; saved: PaneGrid; original: PaneGrid; latest: PaneGrid; pointerId: number; element: HTMLDivElement; moved: boolean } | null>(null);
  const [active, setActive] = useState(false);
  const [popup, setPopup] = useState<{ at: { x: number; y: number }; trigger: HTMLDivElement } | null>(null);
  const editing = !!insertion;
  useEffect(() => { if (!editing) setPopup(null); }, [editing]);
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
  const move = (source: PaneGrid, delta: number) => moveBoundary(source, axis, boundary, delta, pixels, minima);
  const close = () => setPopup(null);
  const returnFocus = () => { close(); popup?.trigger.focus({ preventScroll: true }); };
  const open = (trigger: HTMLDivElement, x: number, y: number) => setPopup({ trigger, at: { x: x + 12, y: y + 12 } });
  const reset = () => { returnFocus(); onCommit(evenPair(saved, axis, boundary)); };
  const updateDrag = (event: PointerEvent<HTMLDivElement>, current: NonNullable<typeof drag.current>) => {
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    const distance = insertion ? Math.hypot(dx, dy) : Math.abs(vertical ? dx : dy);
    if (!current.moved && distance <= 4) return distance;
    current.moved = true;
    current.latest = move(current.original, vertical ? dx : dy);
    return distance;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const backward = vertical ? 'ArrowLeft' : 'ArrowUp';
    const forward = vertical ? 'ArrowRight' : 'ArrowDown';
    if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); reset(); return; }
    if (event.key === ' ' && insertion) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      open(event.currentTarget, rect.left + rect.width / 2, rect.top + rect.height / 2);
      return;
    }
    const step = pixels * (event.shiftKey ? 0.1 : 0.02);
    const delta = event.key === backward ? -step : event.key === forward ? step : event.key === 'Home' ? -pixels : event.key === 'End' ? pixels : null;
    if (delta !== null) {
      event.preventDefault();
      const next = move(original, delta);
      if (next !== original) onCommit(next);
    }
  };
  const percentages = boundaryPercentages(active ? grid : original, axis, boundary);
  const testId = `${axis}-${boundary}-${segment.start}`;
  return <><div role="separator" aria-label="Resize panes" aria-orientation={vertical ? 'vertical' : 'horizontal'} tabIndex={0} style={style}
    data-testid={`layout-gap-${testId}`} aria-valuenow={percentages?.[0]}
    aria-valuetext={percentages ? `${percentages[0]}% · ${percentages[1]}%` : undefined}
    aria-describedby={insertion ? 'layout-gap-instructions' : undefined}
    aria-haspopup={insertion ? 'menu' : undefined} aria-expanded={insertion ? !!popup : undefined}
    className={`layout-divider layout-divider--${vertical ? 'vertical' : 'horizontal'}${active ? ' is-dragging' : ''}`}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, y: event.clientY, saved, original, latest: original, pointerId: event.pointerId, element: event.currentTarget, moved: false };
    }}
    onPointerMove={event => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      updateDrag(event, current);
      if (!current.moved) return;
      setActive(true);
      onLive(current.latest);
    }}
    onPointerUp={event => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      const distance = updateDrag(event, current);
      drag.current = null;
      setActive(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      if (current.original === current.latest) onCancel();
      else onCommit(current.latest);
      if (insertion && !current.moved && distance < 4) open(event.currentTarget, event.clientX, event.clientY);
    }}
    onPointerCancel={cancel} onLostPointerCapture={cancel} onDoubleClick={reset} onKeyDown={onKeyDown}>
    {active && percentages && <span className="layout-divider__tag t-readout" data-testid="layout-gap-drag-percentages">{percentages[0]}% · {percentages[1]}%</span>}
  </div>
  {insertion && popup && <PopoverAt label="Pane gap" at={popup.at} onClose={close} onEscape={returnFocus}>
    <div className="layout-gap-menu" role="menu" aria-label="Pane gap" data-testid="layout-gap-menu">
      {percentages && <div className="t-readout" data-testid="layout-gap-percentages">{percentages[0]}% · {percentages[1]}%</div>}
      <button type="button" role="menuitem" data-testid="layout-gap-insert" aria-disabled={!!insertion.reason} title={insertion.reason}
        onClick={() => { if (!insertion.reason) { returnFocus(); insertion.run(); } }}>
        Insert {axis} here
      </button>
      <button type="button" role="menuitem" data-testid="layout-gap-even" onClick={reset}>Even out</button>
      <button type="button" role="menuitem" data-testid="layout-gap-equal-all" onClick={() => {
        returnFocus();
        onCommit(equalWeights(saved));
      }}>Equal sizes</button>
    </div>
  </PopoverAt>}</>;
}
