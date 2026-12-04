import { useEffect } from 'react';
import type { RefObject } from 'react';
import type { GridRect } from '../../types/pane-grid';
import { isTextEntry } from '../../stores/shortcut-store';

export const FOCUSED_PANE_RECT: GridRect = { c0: 0, c1: 0, r0: 0, r1: 0 };

export function resolveFocusedPaneId(
  focused: boolean,
  layoutArmed: boolean,
  linkArmed: boolean,
  activePaneId: string | null,
  paneIds: readonly string[],
): string | undefined {
  if (!focused || layoutArmed || linkArmed) return undefined;
  return activePaneId && paneIds.includes(activePaneId) ? activePaneId : paneIds[0];
}

export function LayoutFocusHandler({
  gridRef,
  layoutArmed,
  linkArmed,
  onHistoryDispatch,
}: {
  gridRef: RefObject<HTMLDivElement | null>;
  layoutArmed: boolean;
  linkArmed: boolean;
  onHistoryDispatch: (action: { type: 'cancel-link-x' | 'cancel-layout' | 'finish-layout' }) => void;
}) {
  useEffect(() => {
    if (!layoutArmed && !linkArmed) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== 'Escape' && (!layoutArmed || event.key !== 'Enter')) return;
      if (document.querySelector('.ui-popover, [role="dialog"][aria-modal="true"]')) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const toolButton = document.querySelector<HTMLButtonElement>(layoutArmed ? '[data-testid="layout-mode-button"]' : '[data-testid="link-x-mode-button"]');
      if (event.key === 'Enter' && (isTextEntry(target) || target?.closest('button:not(.layout-pane-control):not([data-testid="layout-mode-button"]), a[href]'))) return;
      event.preventDefault();
      if (event.key === 'Escape' || (target && gridRef.current?.contains(target))) toolButton?.focus({ preventScroll: true });
      onHistoryDispatch({ type: linkArmed ? 'cancel-link-x' : event.key === 'Escape' ? 'cancel-layout' : 'finish-layout' });
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [gridRef, layoutArmed, linkArmed, onHistoryDispatch]);
  return null;
}
