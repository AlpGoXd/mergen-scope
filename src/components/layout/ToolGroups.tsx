import React from 'react';
import { useUiState, useUiDispatch } from '../../stores/ui-store';
import type { UiState } from '../../stores/ui-store';
import { useMarkerState, useMarkerDispatch } from '../../stores/marker-store';
import { usePaneState, usePaneDispatch } from '../../stores/pane-store';
import { useTraceState } from '../../stores/trace-store';
import { useRefLineState, useRefLineDispatch } from '../../stores/ref-line-store';
import { findAbsoluteMax, findAbsoluteMin, findNextLocalExtremum } from '../../domain/markers';
import { defaultTraceForPane, searchTarget } from '../../domain/default-trace';
import { useInteractionMode } from '../../hooks/use-interaction-mode';
import { Btn } from '../shared/Btn';
import { EditLayoutIcon } from '../shared/Icons';
import { MarkerSplitButton } from './MarkerSplitButton';
import { useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useLayoutModeView } from '../../stores/layout-mode-store';
import { GridSizeMenu } from '../chart/GridSizeMenu';
import { ChainIcon } from '../chart/XLinkChip';
import './tool-zones.css';

type ZoneId = 'marker' | 'search' | 'lines' | 'pane';

const Chevron = () => <svg className="tool-zone__chevron" aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round"><path d="M8.5 5l7 7-7 7" /></svg>;

const prefersReducedMotion = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Safety net for the close: the track's transitionend normally unmounts the tools, this covers a transition that never runs. */
const CLOSE_FALLBACK_MS = 250;

/**
 * One tool group of the top bar (7 Dec 2026, joined strip): ONE bordered strip per group. Its first cell is the group
 * button, a small uppercase label cell, and when the group is open the tools follow it as square cells in the same strip
 * (no gaps, no colour per group; the cells only differ by a 1 px divider). Closed, the strip is just the label cell.
 * The label cell keeps the SAME box closed and open (only the chevron's direction changes): it also holds a hidden
 * semibold copy of the label, so the cell is as wide as its semibold text in both states and does not jump.
 * The group id only names a neutral class (`tool-zone--marker` and so on) that tests and the layout can select; it has
 * no colour.
 *
 * Lifecycle: `open` (the prop) drives aria-expanded at once. The tools stay mounted while the group closes and unmount
 * when the close ends (the track's grid-template-columns transitionend, or a timeout); while closing the track is inert.
 * `.is-open` (the visual and test signal) is set only while `open` is true. Opening from closed mounts the track while
 * the strip is not yet `.is-open`, flushes style, then sets `.is-open` before paint, so the transition runs from 0fr.
 * A group that is open at first paint renders open with no animation.
 */
function ToolZone({ id, label, open, onToggle, children }: { id: ZoneId; label: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  const [mounted, setMounted] = React.useState(open);
  const [shown, setShown] = React.useState(open);
  const track = React.useRef<HTMLDivElement>(null);
  const openRef = React.useRef(open);
  openRef.current = open;
  const finishClose = React.useCallback(() => {
    if (openRef.current) return;
    setMounted(false);
    setShown(false);
  }, []);

  // Opening: the track is already in the DOM (rendered while `open` and not yet `shown`); read a layout property so its
  // 0fr state is computed, then show it. React re-renders synchronously, before paint. Reopening mid-close resumes.
  React.useLayoutEffect(() => {
    if (!open) return;
    void track.current?.offsetWidth;
    setMounted(true);
    setShown(true);
  }, [open]);

  // Closing: unmount when the track has finished closing (transitionend), or after a fallback timeout, or at once
  // when the user prefers reduced motion.
  React.useEffect(() => {
    if (open || !mounted) return;
    if (prefersReducedMotion()) { finishClose(); return; }
    const timer = window.setTimeout(finishClose, CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [open, mounted, finishClose]);

  const present = open || mounted;
  const isOpen = open && shown;
  return <div className={`tool-zone tool-zone--${id}${isOpen ? ' is-open' : ''}`} data-testid={id === 'pane' ? 'pane-tool-group' : undefined}>
    <Btn variant="chip" active={open} aria-expanded={open} className="tool-zone__chip" title={`${open ? 'Hide' : 'Show'} the ${label} tools`} onClick={onToggle}><span className="tool-zone__label"><span>{label}</span><span aria-hidden="true">{label}</span></span><Chevron /></Btn>
    {present && <div ref={track} className="tool-zone__track" inert={!open} onTransitionEnd={event => { if (event.target === event.currentTarget && event.propertyName === 'grid-template-columns') finishClose(); }}>
      <div className="tool-zone__clip"><div className="tool-zone__tools">{children}</div></div>
    </div>}
  </div>;
}

/**
 * The Markers / Search / Lines / Pane groups of the top bar (chart-local actions in the active pane).
 * Own flex-wrap container: a whole group moves to a second line when it does not fit. Nothing else lives in
 * it (Clear All and Analysis are outside), so only the groups themselves ever wrap.
 */
export function ToolGroups() {
  const traceSelect = React.useRef<HTMLSelectElement>(null);
  const {
    showPaneTools,
    showSearchTools,
    showLineTools,
    showMarkerTools,
    searchDirection,
    markerTrace,
    selectedTraceName,
  } = useUiState();

  const { allTraces, vis } = useTraceState();
  const aggregate = useOptionalAggregateWorkspace();
  const { markers, selectedMkrIdx } = useMarkerState();
  const { activePaneId, tracePaneMap } = usePaneState();
  const { refMode } = useRefLineState();
  const refDispatch = useRefLineDispatch();

  const uiDispatch = useUiDispatch();
  const markerDispatch = useMarkerDispatch();
  const paneDispatch = usePaneDispatch();
  const { toggleRefPlacement, toggleLayout, toggleLinkX, finishPaneSession, layoutArmed, linkArmed } = useInteractionMode();
  const { focused, setFocused } = useLayoutModeView();
  const toggle = (key: keyof UiState, value: boolean) => uiDispatch({ type: 'SET', payload: { key, value: !value } });

  const paneTraceNames = React.useMemo(() => Object.entries(tracePaneMap)
    .filter(([, pid]) => pid.includes(activePaneId ?? ''))
    .map(([n]) => n), [tracePaneMap, activePaneId]);
  const visiblePaneTraces = allTraces.filter(t => paneTraceNames.includes(t.name) && vis[t.name] !== false);

  // --- Active trace resolution ---
  const activeTraceName = defaultTraceForPane(allTraces, selectedTraceName, activePaneId, tracePaneMap, vis)?.name ?? null;
  const { trace: activeTr, markerIdx } = searchTarget(allTraces, markers, selectedMkrIdx, markerTrace, visiblePaneTraces,
    allTraces.find(t => t.name === activeTraceName) ?? null);

  // --- Peak/Min search handlers ---
  const moveOrPlace = (freq: number, amp: number) => {
    if (!activeTr) return;
    finishPaneSession();
    refDispatch({ type: 'SET_SELECTED', payload: null });
    if (markerIdx >= 0) {
      markerDispatch({ type: 'UPDATE_MARKER', payload: { idx: markerIdx, updates: { requestedFreq: freq, freq, amp, interpolated: false } } });
    } else {
      markerDispatch({ type: 'PLACE_MARKER', payload: { trace: activeTr, targetFreq: freq } });
    }
  };

  const handlePeak = () => {
    if (!activeTr || activeTr.data.length === 0) return;
    const best = findAbsoluteMax(activeTr.data);
    if (!best) return;
    moveOrPlace(best.freq, best.amp);
  };

  const handleMin = () => {
    if (!activeTr || activeTr.data.length === 0) return;
    const best = findAbsoluteMin(activeTr.data);
    if (!best) return;
    moveOrPlace(best.freq, best.amp);
  };

  const handleNextPeak = () => {
    if (!activeTr || activeTr.data.length === 0) return;
    const fromFreq = markerIdx >= 0 ? (markers[markerIdx]?.freq ?? null) : null;
    const best = findNextLocalExtremum(activeTr.data, fromFreq, searchDirection, 'max');
    if (!best) return;
    moveOrPlace(best.freq, best.amp);
  };

  const handleNextMin = () => {
    if (!activeTr || activeTr.data.length === 0) return;
    const fromFreq = markerIdx >= 0 ? (markers[markerIdx]?.freq ?? null) : null;
    const best = findNextLocalExtremum(activeTr.data, fromFreq, searchDirection, 'min');
    if (!best) return;
    moveOrPlace(best.freq, best.amp);
  };

  const canSearch = !!activeTr?.data.length;
  return <div className="tool-groups" onKeyDown={event => {
    // The global shortcut intentionally ignores native controls; let Escape
    // cancel placement when focus remains on a toolbar button.
    if (!layoutArmed && !linkArmed && event.key === 'Escape' && event.target instanceof HTMLButtonElement) {
      markerDispatch({ type: 'ARM', payload: null });
      refDispatch({ type: 'SET_MODE', payload: null });
      markerDispatch({ type: 'SET_SELECTED_IDX', payload: -1 });
      refDispatch({ type: 'SET_SELECTED', payload: null });
      uiDispatch({ type: 'SET', payload: { key: 'selectedTraceName', value: null } });
      event.preventDefault();
    }
  }}>
    <ToolZone id="marker" label="Markers" open={showMarkerTools} onToggle={() => toggle('showMarkerTools', showMarkerTools)}>
      {/* "Trace:" and the arrow sit inside the control's face; a click anywhere on it opens the same picker. */}
      <span className="zone-tool tool-zone__field" onMouseDown={event => { if (event.target === traceSelect.current) return; event.preventDefault(); traceSelect.current?.focus(); traceSelect.current?.showPicker?.(); }}>
        <span className="tool-zone__field-label" aria-hidden="true">Trace:</span>
        <select ref={traceSelect} className="tool-zone__select" aria-label="Trace" value={markerTrace} onChange={e => uiDispatch({ type: 'SET', payload: { key: 'markerTrace', value: e.target.value } })} title="Auto picks the selected trace or first visible trace">
          <option value="__auto__">Auto</option>{visiblePaneTraces.map(trace => <option key={trace.name} value={trace.name}>{trace.dn || trace.name}</option>)}
        </select>
      </span>
      <MarkerSplitButton />
    </ToolZone>
    <ToolZone id="search" label="Search" open={showSearchTools} onToggle={() => toggle('showSearchTools', showSearchTools)}>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find peak' : 'Select a trace with data'} onClick={handlePeak}>Peak</Btn>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find next peak' : 'Select a trace with data'} onClick={handleNextPeak}>Next peak</Btn>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find minimum' : 'Select a trace with data'} onClick={handleMin}>Min</Btn>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find next minimum' : 'Select a trace with data'} onClick={handleNextMin}>Next min</Btn>
      <Btn small className="zone-tool" title="Change search direction" onClick={() => uiDispatch({ type: 'SET', payload: { key: 'searchDirection', value: searchDirection === 'right' ? 'left' : 'right' } })}>{searchDirection === 'right' ? 'Dir L → R' : 'Dir L ← R'}</Btn>
    </ToolZone>
    <ToolZone id="lines" label="Lines" open={showLineTools} onToggle={() => toggle('showLineTools', showLineTools)}>
      <Btn small className="zone-tool" variant="armed" active={refMode === 'v'} aria-pressed={refMode === 'v'} aria-label="V-Line" title="Place vertical line" onClick={() => toggleRefPlacement('v')}>V line</Btn>
      <Btn small className="zone-tool" variant="armed" active={refMode === 'h'} aria-pressed={refMode === 'h'} aria-label="H-Line" title="Place horizontal line" onClick={() => toggleRefPlacement('h')}>H line</Btn>
    </ToolZone>
    <ToolZone id="pane" label="Pane" open={showPaneTools} onToggle={() => toggle('showPaneTools', showPaneTools)}>
      {aggregate && <>
        <Btn small className="zone-tool" variant="armed" active={layoutArmed} aria-pressed={layoutArmed}
          title={layoutArmed ? 'Press Edit layout again to finish' : 'Edit layout'}
          data-testid="layout-mode-button" onClick={toggleLayout}>
          <EditLayoutIcon grid={aggregate.state.layout.grid} />Edit layout
        </Btn>
        <GridSizeMenu />
        <Btn small className="zone-tool" variant="slate" active={focused} aria-pressed={focused}
          disabled={layoutArmed} data-testid="pane-focus-button" title="Focus the target pane" onClick={() => {
            if (linkArmed) finishPaneSession();
            setFocused(current => !current);
          }}>Focus</Btn>
      </>}
      <Btn small className="zone-tool" title="Fit all panes" data-testid="pane-fit-all" disabled={layoutArmed} onClick={() => {
        paneDispatch({ type: 'CLEAR_ALL_ZOOMS' });
        window.dispatchEvent(new CustomEvent('mergen-fit-pane', { detail: { paneId: null } }));
      }}>Fit all</Btn>
      {aggregate && <>
        <Btn small className="zone-tool" variant="armed" active={linkArmed} aria-pressed={linkArmed}
          data-testid="link-x-mode-button" title="Choose panes that share one X axis" onClick={toggleLinkX}><ChainIcon />Link X</Btn>
      </>}
    </ToolZone>
  </div>;
}
