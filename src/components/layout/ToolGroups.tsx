import React from 'react';
import { useUiState, useUiDispatch } from '../../stores/ui-store';
import type { UiState } from '../../stores/ui-store';
import type { ModeToolbarGroup } from '../../types/plugin';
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
import { presetMarkerId } from '../../domain/workspace/workspace-preset';
import { ChainIcon } from '../chart/XLinkChip';
import './tool-zones.css';

type ZoneId = 'marker' | 'search' | 'pane';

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
    if (!open) {
      if (prefersReducedMotion()) finishClose(); // before paint
      return;
    }
    void track.current?.offsetWidth;
    setMounted(true);
    setShown(true);
  }, [open, finishClose]);

  // Closing: unmount when the track has finished closing (transitionend), or after a fallback timeout.
  React.useEffect(() => {
    if (open || !mounted) return;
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

/** The Mark / Search / Pane groups of the top bar (chart-local actions in the active pane). Only a click opens or closes one; a group that does not fit moves to a second line. */
export function ToolGroups({ modeTools }: { modeTools?: readonly ModeToolbarGroup[] } = {}) {
  const {
    showPaneTools,
    showSearchTools,
    showMarkerTools,
    searchDirection,
    selectedTraceName,
  } = useUiState();

  const { allTraces, vis } = useTraceState();
  const aggregate = useOptionalAggregateWorkspace();
  const { markers, selectedMkrIdx } = useMarkerState();
  const { activePaneId, tracePaneMap } = usePaneState();
  const { refMode, refLines } = useRefLineState();
  const refDispatch = useRefLineDispatch();

  const uiDispatch = useUiDispatch();
  const markerDispatch = useMarkerDispatch();
  const paneDispatch = usePaneDispatch();
  const { toggleRefPlacement, toggleLayout, toggleLinkX, finishPaneSession, layoutArmed, linkArmed } = useInteractionMode();
  const { focused, setFocused } = useLayoutModeView();
  const toggle = (key: keyof UiState, value: boolean) => uiDispatch({ type: 'SET', payload: { key, value: !value } });
  const [modeFolded, setModeFolded] = React.useState<ReadonlySet<ZoneId>>(() => new Set());
  React.useEffect(() => { if (modeTools) setModeFolded(new Set()); }, [modeTools]);
  const zone = (id: ZoneId, key: keyof UiState, open: boolean) => ({
    id,
    open: modeTools ? !modeFolded.has(id) : open,
    onToggle: () => {
      if (!modeTools) return toggle(key, open);
      setModeFolded(current => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      });
    },
  });
  const showAllPaneTools = !modeTools || modeTools.includes('pane');
  const showZoom = showAllPaneTools || modeTools?.includes('zoom');
  const showFit = showAllPaneTools || modeTools?.includes('fit');

  const { trace: activeTr, markerIdx } = searchTarget(allTraces, markers, selectedMkrIdx,
    defaultTraceForPane(allTraces, selectedTraceName, activePaneId, tracePaneMap, vis));

  // A mode hides the lists that hold the × buttons, so it needs its own way to remove what the user added.
  // The mode's own readout markers stay.
  const application = aggregate?.modeApplication;
  const guideIds = new Set(application?.preset.markers?.map((_, index) => presetMarkerId(application.key, index)));
  const keptMarkers = markers.filter(marker => guideIds.has(marker.id));
  const hasAddedMarks = markers.length > keptMarkers.length || refLines.length > 0;
  const clearMarks = () => {
    if (!aggregate) return;
    finishPaneSession();
    aggregate.historyDispatch({ type: 'change', command: { slice: 'transaction', actions: [
      { slice: 'markers', action: { type: 'RESTORE', payload: { ...aggregate.state.markers, markers: keptMarkers, armed: null, selectedMkrIdx: -1 } } },
      ...refLines.map(line => ({ slice: 'lines' as const, action: { type: 'REMOVE_LINE' as const, payload: line.id } })),
    ] } });
  };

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
    {(!modeTools || modeTools.includes('markers')) && <ToolZone label="Mark" {...zone('marker', 'showMarkerTools', showMarkerTools)}>
      <MarkerSplitButton />
      <Btn small className="zone-tool" variant="armed" active={refMode === 'v'} aria-pressed={refMode === 'v'} aria-label="V-Line" title="Place vertical line" onClick={() => toggleRefPlacement('v')}>V line</Btn>
      <Btn small className="zone-tool" variant="armed" active={refMode === 'h'} aria-pressed={refMode === 'h'} aria-label="H-Line" title="Place horizontal line" onClick={() => toggleRefPlacement('h')}>H line</Btn>
      {modeTools && <Btn small className="zone-tool" disabled={!hasAddedMarks} onClick={clearMarks}
        title={hasAddedMarks ? 'Remove the markers and lines you added. Right-click one to remove just that one.' : 'No markers or lines of your own yet'}>Clear marks</Btn>}
    </ToolZone>}
    {(!modeTools || modeTools.includes('search')) && <ToolZone label="Search" {...zone('search', 'showSearchTools', showSearchTools)}>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find peak' : 'Select a trace with data'} onClick={handlePeak}>Peak</Btn>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find next peak' : 'Select a trace with data'} onClick={handleNextPeak}>Next peak</Btn>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find minimum' : 'Select a trace with data'} onClick={handleMin}>Min</Btn>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find next minimum' : 'Select a trace with data'} onClick={handleNextMin}>Next min</Btn>
      <Btn small className="zone-tool" title="Change search direction" onClick={() => uiDispatch({ type: 'SET', payload: { key: 'searchDirection', value: searchDirection === 'right' ? 'left' : 'right' } })}>{searchDirection === 'right' ? 'Dir L → R' : 'Dir L ← R'}</Btn>
    </ToolZone>}
    {(showAllPaneTools || showZoom || showFit) && <ToolZone label="Pane" {...zone('pane', 'showPaneTools', showPaneTools)}>
      {aggregate && showAllPaneTools && !modeTools && <>
        <Btn small className="zone-tool" variant="armed" active={layoutArmed} aria-pressed={layoutArmed}
          title={layoutArmed ? 'Press Edit layout again to finish' : 'Edit layout'}
          data-testid="layout-mode-button" onClick={toggleLayout}>
          <EditLayoutIcon grid={aggregate.state.layout.grid} />Edit layout
        </Btn>
        <GridSizeMenu />
      </>}
      {aggregate && showZoom && <Btn small className="zone-tool" variant="slate" active={focused} aria-pressed={focused}
          disabled={layoutArmed} data-testid="pane-focus-button" title="Focus the target pane" onClick={() => {
            if (linkArmed) finishPaneSession();
            setFocused(current => !current);
          }}>Focus</Btn>}
      {showFit && <Btn small className="zone-tool" title="Fit all panes" data-testid="pane-fit-all" disabled={layoutArmed} onClick={() => {
        paneDispatch({ type: 'CLEAR_ALL_ZOOMS' });
        window.dispatchEvent(new CustomEvent('mergen-fit-pane', { detail: { paneId: null } }));
      }}>Fit all</Btn>}
      {aggregate && showAllPaneTools && <>
        <Btn small className="zone-tool" variant="armed" active={linkArmed} aria-pressed={linkArmed}
          data-testid="link-x-mode-button" title="Choose panes that share one X axis" onClick={toggleLinkX}><ChainIcon />Link X</Btn>
      </>}
    </ToolZone>}
  </div>;
}
