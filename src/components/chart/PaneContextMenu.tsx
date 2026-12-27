import { useEffect, useRef } from 'react';
import { findAbsoluteMax, findAbsoluteMin, findNextLocalExtremum } from '../../domain/markers';
import { markerDisplayName } from '../../domain/footer-state';
import { shortcutText } from '../../domain/shortcuts';
import { useInteractionMode } from '../../hooks/use-interaction-mode';
import { useMarkerDispatch, useMarkerState } from '../../stores/marker-store';
import { useRefLineDispatch } from '../../stores/ref-line-store';
import { useTraceState } from '../../stores/trace-store';
import { useLayoutModeView } from '../../stores/layout-mode-store';
import { useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { usePaneState } from '../../stores/pane-store';
import { Menu } from '../left-panel/Menu';
import type { MenuEntry } from '../left-panel/Menu';
import { PopoverAt } from '../shared/Controls';
import '../left-panel/left-panel.css';

export interface MenuPoint { readonly x: number; readonly y: number }

/** A right-click menu. Choosing a row closes it first. */
export function ContextMenu({ label, at, entries, onClose }: { label: string; at: MenuPoint; entries: readonly MenuEntry[]; onClose: () => void }) {
  return <PopoverAt label={label} at={at} onClose={onClose}>
    <div className="context-menu"><Menu label={label} entries={entries.map(entry => entry === 'separator' || 'heading' in entry ? entry
      : { ...entry, onSelect: () => { onClose(); entry.onSelect?.(); } })} /></div>
  </PopoverAt>;
}

/** The menu of one marker, on the chart and in the left panel. */
export function MarkerContextMenu({ index, at, onClose }: { index: number; at: MenuPoint; onClose: () => void }) {
  const { markers } = useMarkerState();
  const dispatch = useMarkerDispatch();
  const refLineDispatch = useRefLineDispatch();
  const { allTraces } = useTraceState();
  const { selectDelta } = useInteractionMode();
  const opened = useRef(false);
  // Its actions are the selected marker's, so the marker they act on is visible.
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    refLineDispatch({ type: 'SET_SELECTED', payload: null });
    dispatch({ type: 'SET_SELECTED_IDX', payload: index });
  }, [dispatch, refLineDispatch, index]);
  const marker = markers[index];
  if (!marker) return null;
  const name = markerDisplayName(markers, index);
  const data = allTraces.find(trace => trace.name === marker.trace)?.data ?? [];
  const reason = data.length ? undefined : 'Its trace has no data';
  const moveTo = (point: { freq: number; amp: number } | null) => {
    if (point) dispatch({ type: 'UPDATE_MARKER', payload: { idx: index, updates: { requestedFreq: point.freq, freq: point.freq, amp: point.amp, interpolated: false } } });
  };
  return <ContextMenu label={`${name} menu`} at={at} onClose={onClose} entries={[
    { label: 'Move to peak', disabledReason: reason, onSelect: () => moveTo(findAbsoluteMax(data)) },
    { label: 'Move to minimum', disabledReason: reason, onSelect: () => moveTo(findAbsoluteMin(data)) },
    { label: 'Next peak left', disabledReason: reason, onSelect: () => moveTo(findNextLocalExtremum(data, marker.freq, 'left', 'max')) },
    { label: 'Next peak right', disabledReason: reason, onSelect: () => moveTo(findNextLocalExtremum(data, marker.freq, 'right', 'max')) },
    'separator',
    { label: 'Add Δ from here', aside: shortcutText('delta-marker'), disabledReason: marker.type === 'delta' ? 'A delta needs a normal marker' : undefined, onSelect: selectDelta },
    { label: 'Edit position…', onSelect: () => {
      const row = document.querySelector<HTMLElement>(`[data-testid="marker-row-${index + 1}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      row?.querySelector<HTMLElement>('.lp-ev')?.click();
    } },
    'separator',
    { label: `Remove ${name}`, aside: shortcutText('delete'), danger: true, onSelect: () => dispatch({ type: 'REMOVE_MARKER', payload: index }) },
  ]} />;
}

/** Presses a control of a pane's header, so its menu opens where the control is. */
export function clickPaneHeader(paneId: string, selector: string) {
  document.querySelector<HTMLElement>(`[data-testid="chart-pane-header-${paneId}"] ${selector}`)?.click();
}

/** The menu of a pane's header. Its own component, so panes do not follow the layout view's changes. */
export function PaneHeaderContextMenu({ paneId, name, at, onClose, onClosePane }: { paneId: string; name: string; at: MenuPoint; onClose: () => void; onClosePane?: () => void }) {
  const { panes } = usePaneState();
  const historyDispatch = useOptionalAggregateWorkspace()?.historyDispatch;
  const { focused, setFocused, units } = useLayoutModeView();
  const alone = panes.length > 1 ? undefined : 'Only one pane is open';
  return <ContextMenu label={`${name} menu`} at={at} onClose={onClose} entries={[
    { label: 'Chart type…', onSelect: () => clickPaneHeader(paneId, '.ptc') },
    { label: focused ? 'Show all panes' : 'Focus', disabledReason: focused ? undefined : alone, onSelect: () => setFocused(value => !value) },
    { label: 'Link X…', disabledReason: alone, onSelect: () => historyDispatch?.({ type: 'begin-link-x', selection: { ids: units[paneId] ? [paneId] : [], anchor: paneId } }) },
    'separator',
    { label: 'Pane settings…', onSelect: () => clickPaneHeader(paneId, '[title="Pane settings"]') },
    { label: 'Close pane', disabledReason: onClosePane ? undefined : 'The last pane stays open', onSelect: onClosePane },
  ]} />;
}
