import React from 'react';
import { useUiState, useUiDispatch } from '../../stores/ui-store';
import type { UiState } from '../../stores/ui-store';
import { useMarkerState, useMarkerDispatch } from '../../stores/marker-store';
import { usePaneState, usePaneDispatch } from '../../stores/pane-store';
import { useTraceState } from '../../stores/trace-store';
import { useRefLineState, useRefLineDispatch } from '../../stores/ref-line-store';
import { findAbsoluteMax, findAbsoluteMin, findNextLocalExtremum } from '../../domain/markers';
import { defaultTraceForPane } from '../../domain/default-trace';
import { paneRects } from '../../domain/pane-grid';
import { useInteractionMode } from '../../hooks/use-interaction-mode';
import { Btn } from '../shared/Btn';
import { MarkerSplitButton } from './MarkerSplitButton';
import { useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useLayoutModeView } from '../../stores/layout-mode-store';
import { GridSizeMenu } from '../chart/GridSizeMenu';
import { ChainIcon } from '../chart/XLinkChip';
import './tool-zones.css';

type ZoneTone = 'marker' | 'search' | 'lines' | 'pane';

const Chevron = () => <svg className="tool-zone__chevron" aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round"><path d="M8.5 5l7 7-7 7" /></svg>;

/**
 * One tool group of the top bar: its chip is the zone's title, and when open the tools follow inline,
 * in the same row. Closed, it is just the chip. The tools slide out when the group goes from closed to open,
 * not when it is already open at first paint. The chip keeps the SAME box closed and pressed (only its colours and
 * the chevron's direction change): the label cell also holds a hidden semibold copy of the label, so the chip is as
 * wide as its semibold text in both states and does not jump when it opens.
 */
function ToolZone({ tone, label, open, onToggle, children }: { tone: ZoneTone; label: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  const wasOpen = React.useRef(open);
  const slideRef = React.useRef(false);
  if (open && !wasOpen.current) slideRef.current = true;
  if (!open) slideRef.current = false;
  wasOpen.current = open;
  const slide = slideRef.current;
  return <div className={`tool-zone tool-zone--${tone}${open ? ' is-open' : ''}`} data-testid={tone === 'pane' ? 'pane-tool-group' : undefined}>
    <Btn variant="chip" tone={tone} active={open} aria-expanded={open} className="tool-zone__chip" onClick={onToggle}><span className="tool-zone__label"><span>{label}</span><span aria-hidden="true">{label}</span></span><Chevron /></Btn>
    {open && <div className={`tool-zone__tools${slide ? ' is-sliding' : ''}`}>{children}</div>}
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
  const activeTr = allTraces.find(t => t.name === activeTraceName) ?? null;

  // --- Peak/Min search handlers ---
  const moveOrPlace = (freq: number, amp: number) => {
    if (!activeTr) return;
    finishPaneSession();
    refDispatch({ type: 'SET_SELECTED', payload: null });
    if (selectedMkrIdx >= 0) {
      markerDispatch({ type: 'UPDATE_MARKER', payload: { idx: selectedMkrIdx, updates: { requestedFreq: freq, freq, amp, interpolated: false } } });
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
    const fromFreq = selectedMkrIdx >= 0 ? (markers[selectedMkrIdx]?.freq ?? null) : null;
    const best = findNextLocalExtremum(activeTr.data, fromFreq, searchDirection, 'max');
    if (!best) return;
    moveOrPlace(best.freq, best.amp);
  };

  const handleNextMin = () => {
    if (!activeTr || activeTr.data.length === 0) return;
    const fromFreq = selectedMkrIdx >= 0 ? (markers[selectedMkrIdx]?.freq ?? null) : null;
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
    <ToolZone tone="marker" label="Markers" open={showMarkerTools} onToggle={() => toggle('showMarkerTools', showMarkerTools)}>
      {/* "Trace:" and the arrow sit inside the control's face; a click anywhere on it opens the same picker. */}
      <span className="zone-tool tool-zone__field" onMouseDown={event => { if (event.target === traceSelect.current) return; event.preventDefault(); traceSelect.current?.focus(); traceSelect.current?.showPicker?.(); }}>
        <span className="tool-zone__field-label" aria-hidden="true">Trace:</span>
        <select ref={traceSelect} className="tool-zone__select" aria-label="Trace" value={markerTrace} onChange={e => uiDispatch({ type: 'SET', payload: { key: 'markerTrace', value: e.target.value } })} title="Auto picks the selected trace or first visible trace">
          <option value="__auto__">Auto</option>{visiblePaneTraces.map(trace => <option key={trace.name} value={trace.name}>{trace.dn || trace.name}</option>)}
        </select>
      </span>
      <MarkerSplitButton />
    </ToolZone>
    <ToolZone tone="search" label="Search" open={showSearchTools} onToggle={() => toggle('showSearchTools', showSearchTools)}>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find peak' : 'Select a trace with data'} onClick={handlePeak}>Peak</Btn>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find next peak' : 'Select a trace with data'} onClick={handleNextPeak}>Next peak</Btn>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find minimum' : 'Select a trace with data'} onClick={handleMin}>Min</Btn>
      <Btn small className="zone-tool" disabled={!canSearch} title={canSearch ? 'Find next minimum' : 'Select a trace with data'} onClick={handleNextMin}>Next min</Btn>
      <Btn small className="zone-tool" title="Change search direction" onClick={() => uiDispatch({ type: 'SET', payload: { key: 'searchDirection', value: searchDirection === 'right' ? 'left' : 'right' } })}>{searchDirection === 'right' ? 'Dir L → R' : 'Dir L ← R'}</Btn>
    </ToolZone>
    <ToolZone tone="lines" label="Lines" open={showLineTools} onToggle={() => toggle('showLineTools', showLineTools)}>
      <Btn small className="zone-tool" variant="armed" tone="lines" active={refMode === 'v'} aria-pressed={refMode === 'v'} aria-label="V-Line" title="Place vertical line" onClick={() => toggleRefPlacement('v')}>V line</Btn>
      <Btn small className="zone-tool" variant="armed" tone="lines" active={refMode === 'h'} aria-pressed={refMode === 'h'} aria-label="H-Line" title="Place horizontal line" onClick={() => toggleRefPlacement('h')}>H line</Btn>
    </ToolZone>
    <ToolZone tone="pane" label="Pane" open={showPaneTools} onToggle={() => toggle('showPaneTools', showPaneTools)}>
      {aggregate && <>
        <Btn small className="zone-tool" variant="armed" tone="pane" active={layoutArmed} aria-pressed={layoutArmed}
          data-testid="layout-mode-button" onClick={toggleLayout}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" className="layout-grid-glyph">
            {paneRects(aggregate.state.layout.grid).map(({ c0, c1, r0, r1 }) => {
              const width = 12 / aggregate.state.layout.grid.cols;
              const height = 12 / aggregate.state.layout.grid.rows;
              return <rect key={`${c0}-${r0}`} x={1 + c0 * width} y={1 + r0 * height}
                width={(c1 - c0 + 1) * width} height={(r1 - r0 + 1) * height} />;
            })}
          </svg>Layout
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
      {aggregate && <Btn small className="zone-tool" variant="armed" tone="pane" active={linkArmed} aria-pressed={linkArmed}
        data-testid="link-x-mode-button" onClick={toggleLinkX}><ChainIcon />Link X</Btn>}
    </ToolZone>
  </div>;
}
