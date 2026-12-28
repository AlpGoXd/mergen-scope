import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { helpCurve } from '../../domain/help-curve';
import './help-pointer.css';

const SEEN_KEY = 'mergen.help.opened';
const OPENED = 'mergen-help-opened';

function readSeen(): boolean {
  try { return localStorage.getItem(SEEN_KEY) === 'true'; } catch { return false; }
}

/** Help was opened: the line and its curve have done their job in this browser. */
export function markHelpOpened(): void {
  try { localStorage.setItem(SEEN_KEY, 'true'); } catch { /* Storage can be unavailable. */ }
  window.dispatchEvent(new Event(OPENED));
}

const helpButton = () => document.querySelector<HTMLElement>('.footer-bar button[aria-label="Help"]');

/** The "New here?" line of an empty pane, with a dashed curve to the Help button. Both go for good once Help has been opened. */
export function HelpPointer() {
  const note = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(readSeen);
  const [curve, setCurve] = useState<ReturnType<typeof helpCurve>>(null);
  useEffect(() => {
    const opened = () => setSeen(true);
    window.addEventListener(OPENED, opened);
    return () => window.removeEventListener(OPENED, opened);
  }, []);
  useLayoutEffect(() => {
    const el = note.current;
    const button = helpButton();
    const icon = button?.querySelector('svg');
    if (seen || !el || !button || !icon) { setCurve(null); return; }
    const measure = () => {
      const next = el.offsetWidth > 0 ? helpCurve(el.getBoundingClientRect(), icon.getBoundingClientRect()) : null;
      setCurve(current => current?.line === next?.line ? current : next);
    };
    measure();
    // The pane and the bottom bar change size on their own: a panel opens, the grid changes, a word is dropped.
    const observer = new ResizeObserver(measure);
    for (const item of [el, el.closest('.ptp'), button, button.closest('.footer-row')]) if (item) observer.observe(item);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [seen]);
  if (seen) return null;
  return <>
    <span ref={note} className="help-pointer t-label" data-testid="help-pointer">New here? <button type="button" className="lp-link t-label" onClick={event => { event.stopPropagation(); const button = helpButton(); button?.focus({ preventScroll: true }); button?.click(); }}>See how to zoom and move around</button></span>
    {curve && createPortal(<svg className="help-pointer-curve" data-testid="help-pointer-curve" aria-hidden="true"><path d={curve.line} strokeDasharray="7 6" /><path d={curve.head} /></svg>, document.body)}
  </>;
}
