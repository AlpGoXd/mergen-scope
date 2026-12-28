import { parentTraceId } from '../../domain/trace-parent';
import { appendPaneSlot, gridLimitMessage } from '../../domain/pane-grid';
import '../left-panel/left-panel.css';
import { LeftPanel, DropZone, OpenButton, EMPTY_TEXT } from '../left-panel/LeftPanel';
import { TraceColumnsHeader, TraceSecondaryOutputLink } from '../left-panel/Rows';
import { FileRow as KitFileRow, Info, Matrix } from '../left-panel/FileRow';
import type { FileFormat, MatrixView } from '../left-panel/types';
import type { ToastKind } from '../../stores/toast-store';
import { useAsk } from '../../stores/dialog-store';
import { removeFileText, removeTraceText } from '../../domain/confirm-text';
import { useTraceColors } from '../../hooks/use-trace-colors';
import { planMatrixAdd } from '../../domain/matrix-add';
import type { MatrixTrace } from '../../domain/matrix-add';
import { countTraceListRows, frozenSiblingsById, secondarySourceOutputs, traceListGroups, matchesTraceFilter, nextTraceSort, sortTraceRows, traceListRowKey, visibleTraceListRows } from '../../domain/trace-order';
import type { FlatTraceRow, TraceListRow, TraceSort } from '../../domain/trace-order';
import { createdTraceOperationLabel, eyeCardNames } from '../../domain/analysis/instances';
import { uiPicosecondFactor } from '../../domain/format';
import { useListReorder } from '../../hooks/use-list-reorder';
import { defaultTraceForPane } from '../../domain/default-trace';
import { paneName } from '../../domain/line-view';
import { canPlaceMembership } from '../../domain/pane-placement';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { shortcutText } from '../../domain/shortcuts';
import type { KeyboardEvent } from 'react';
import { computeLineIntersections } from '../../domain/ref-lines';
import { getInterpolationOptionDisabledReason, getResolvedInterpolationStrategy } from '../../domain/interpolation';
import { placeMarker } from '../../domain/markers';
import { appendTouchstoneDisplayTrace, effectiveMixedModeConfig, makeDefaultTouchstoneState, recomputeMixedModeFile, resolveMixedModePorts } from '../../domain/touchstone/selections';
import { canInvertMixedModeOrder } from '../../domain/touchstone/mixed-mode';
import { hasUnmeasuredCells, isViewMeasured, unmeasuredCellLabel } from '../../domain/touchstone/unmeasured';
import { adaptDisplayTracesToLegacyTraces } from '../../domain/display-trace-adapter';
import { useTouchstoneState } from '../../hooks/use-touchstone-state';
import { useTraceActions } from '../../hooks/use-trace-actions';
import { useClearWorkspace } from '../../hooks/use-clear-workspace';
import { useFileDispatch, useFileState } from '../../stores/file-store';
import { useOptionalAggregateWorkspace, workspaceReducer, traceView, type WorkspaceAction } from '../../stores/aggregate-workspace-store';
import { useMarkerDispatch, useMarkerState, type MarkerAction } from '../../stores/marker-store';
import { usePaneDispatch, usePaneLimit, usePaneState } from '../../stores/pane-store';
import { useRefLineDispatch, useRefLineState, type RefLineAction } from '../../stores/ref-line-store';
import { usePaneViews } from '../../stores/pane-view-store';
import { useTraceDispatch, useTraceState } from '../../stores/trace-store';
import { useAnalysisState } from '../../stores/analysis-store';
import { useOptionalDevices } from '../../stores/device-store';
import { useUiDispatch, useUiState } from '../../stores/ui-store';
import type { FileMetadata, MetadataEntry, RawFileRecord } from '../../types/file';
import type { MixedModeConfig, TouchstoneView } from '../../types/touchstone';
import type { Trace } from '../../types/trace';
import type { InterpolationStrategy } from '../../types/interpolation';
import { Menu as KitMenu } from '../left-panel/Menu';
import { Popover } from '../shared/Controls';
import { ActionMenu, PanelSection } from '../sidebar/PanelSection';
import type { SidebarAction } from '../sidebar/PanelSection';
import { ContextMenu } from '../chart/PaneContextMenu';
import type { MenuPoint } from '../chart/PaneContextMenu';
import { SignalPicker } from '../sidebar/SignalPicker';
import type { SignalChip } from '../sidebar/SignalPicker';
import { TouchstoneMatrixPicker } from '../sidebar/TouchstoneMatrixPicker';
import { MixedModePairsControl } from '../sidebar/MixedModePairsControl';
import { TraceRow } from '../sidebar/LiveTraceRow';
import { EyeViewRow } from '../sidebar/EyeViewRow';
import { MarkerItem } from '../sidebar/LiveMarkerItem';
import { CaretDownIcon } from '../shared/Icons';
import { LiveLineRow } from '../sidebar/LiveLineRow';
import { DeviceSection } from '../sidebar/DeviceSection';
import { formatWithUnit } from '../sidebar/live-row-helpers';

const TRACE_SORT_KEY = 'mergen.sidebar.trace-sort';
/** A list longer than this gets a filter field. */
const TRACE_FILTER_FROM = 12;

function readTraceSort(): TraceSort | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(TRACE_SORT_KEY) ?? 'null');
    if (typeof saved !== 'object' || saved === null || !('by' in saved)) return null;
    if (saved.by !== 'name' && saved.by !== 'pane') return null;
    return { by: saved.by, descending: 'descending' in saved && saved.descending === true };
  } catch { return null; }
}


export interface SidebarProps {
  width?: number;
  /** Embed mode: stays mounted (it owns the Touchstone trace reconciliation) but renders nothing. */
  hidden?: boolean;
  show?: boolean;
  onOpenFiles?: () => void;
  onOpenFolder?: () => void;
  onDropFiles?: (files: FileList) => void;
  onLoadDemo?: () => void;
  onReplaceFile?: (fileId: string) => void;
  onEditColumns?: (fileId: string) => void;
  onRenameFile?: (fileId: string) => void;
  onThresholdCrossings?: (lineId: number) => void;
}
export function Sidebar({ width = 280, hidden = false, show, onOpenFiles, onOpenFolder, onDropFiles, onLoadDemo, onReplaceFile, onEditColumns, onThresholdCrossings }: SidebarProps) {
  const { files, liveFileIds, rawFileData, rawBinaryData } = useFileState();
  const deviceHub = useOptionalDevices();
  // A connected device shows its data in its own card, so the Files list leaves that file out.
  const deviceByFileId = new Map(deviceHub?.connections.flatMap(item => item.liveFileId !== null ? [[item.liveFileId, item] as const] : []));
  const listedFiles = files.filter(file => !deviceByFileId.has(String(file.id)));
  /** Someone measuring with a device is not looking for a file to open. */
  const hasDevice = Boolean(deviceHub?.connections.length);
  const { allTraces, allKnownTraces, allDisplayTraces, derivedTraces, vis, listOrder, foldedTraceIds } = useTraceState();
  const { analyses } = useAnalysisState();
  const { markers, selectedMkrIdx } = useMarkerState();
  const { refLines, selectedRefLineId, hoveredRefLineId, paneViews: reducerPaneViews } = useRefLineState();
  const livePaneViews = usePaneViews();
  const paneViews = useMemo(() => {
    const hasReducer = Object.keys(reducerPaneViews).length > 0;
    const hasLive = Object.keys(livePaneViews).length > 0;
    if (!hasReducer) return livePaneViews;
    if (!hasLive) return reducerPaneViews;
    return { ...reducerPaneViews, ...livePaneViews };
  }, [reducerPaneViews, livePaneViews]);
  const { selectedTraceName, showSidebar, traceColors, outputHighlights } = useUiState();
  const { panes, activePaneId, tracePaneMap, paneXZooms } = usePaneState();

  const fileDispatch = useFileDispatch();
  const paneDispatch = usePaneDispatch();
  const { maxGrid } = usePaneLimit();
  const aggregate = useOptionalAggregateWorkspace();
  const ask = useAsk();
  const markerDispatch = useMarkerDispatch();
  const refLineDispatch = useRefLineDispatch();
  const traceDispatch = useTraceDispatch();
  const namesByCard = useMemo(() => eyeCardNames(analyses), [analyses]);
  const knownById = useMemo(() => new Map(allKnownTraces.map(trace => [trace.id, trace])), [allKnownTraces]);
  const eyeSourcesByPane = useMemo(() => new Map(analyses.flatMap(card => {
    const source = card.source.traceId ? knownById.get(card.source.traceId) : undefined;
    return card.ownedPaneId && source ? [[card.ownedPaneId, source.dn || source.name] as const] : [];
  })), [analyses, knownById]);
  const placementEntries = useMemo(() => {
    const displays = new Map(allDisplayTraces.map(display => [display.id, display]));
    return allKnownTraces.map(trace => ({ trace, paneIds: tracePaneMap[trace.name] ?? [], displayTrace: displays.get(trace.id) }));
  }, [allKnownTraces, allDisplayTraces, tracePaneMap]);
  const placementByTrace = useMemo(() => new Map(placementEntries.map(entry => [entry.trace.id, entry])), [placementEntries]);
  const uiPsFactors = useMemo(() => new Map(panes.filter(pane => pane.settings.axes?.uiDisplay === 'ps').map(pane => [
    pane.id, uiPicosecondFactor(placementEntries.filter(entry => entry.paneIds.includes(pane.id)).map(entry => entry.trace)),
  ])), [panes, placementEntries]);
  const { traceGroups, groupIds, siblingsById, traceCount, viewCount, visibleRows, secondaryOutputs, foldedParents, unfoldedParents } = useMemo(() => {
    const traceGroups = traceListGroups(allTraces, analyses, listOrder, foldedTraceIds);
    const foldedParents: string[] = [];
    const unfoldedParents: string[] = [];
    const folded = new Set(foldedTraceIds);
    for (const group of traceGroups) {
      if (group.outputs.length) (folded.has(group.root.id) ? foldedParents : unfoldedParents).push(group.root.id);
    }
    const counts = countTraceListRows(traceGroups);
    return {
      traceGroups,
      groupIds: traceGroups.map(group => group.root.id),
      siblingsById: frozenSiblingsById(traceGroups),
      traceCount: counts.traces,
      viewCount: counts.views,
      visibleRows: visibleTraceListRows(traceGroups),
      secondaryOutputs: secondarySourceOutputs(traceGroups),
      foldedParents,
      unfoldedParents,
    };
  }, [allTraces, analyses, listOrder, foldedTraceIds]);
  // A crossing scans the whole trace: recompute when the lines, traces or panes change, not on every render.
  const lineCrossings = useMemo(
    () => new Map(refLines.map(line => [line.id, computeLineIntersections(line, refLines, allTraces, tracePaneMap, vis)] as const)),
    [refLines, allTraces, tracePaneMap, vis],
  );
  const changeTraceOrder = (source: number, index: number, siblings: readonly string[]) => {
    const next = [...siblings];
    const [moved] = next.splice(source, 1);
    if (moved === undefined) return;
    next.splice(index, 0, moved);
    const byRoot = new Map(traceGroups.map(group => [group.root.id, group.traces]));
    traceDispatch({ type: 'SET_LIST_ORDER', payload: next.flatMap(id => byRoot.get(id)?.map(trace => trace.id) ?? []) });
  };
  const traceReorder = useListReorder('application/x-mergen-trace-reorder', groupIds, changeTraceOrder);
  const childReorder = useListReorder('application/x-mergen-trace-siblings', id => siblingsById.get(id) ?? [], (source, index, siblings) => {
    const next = [...siblings];
    const [moved] = next.splice(source, 1);
    if (moved === undefined) return;
    next.splice(index, 0, moved);
    const ids = new Set(siblings);
    const ordered = next.values();
    const order = traceGroups.flatMap(group => group.traces.map(({ id }) => ids.has(id) ? ordered.next().value ?? id : id));
    traceDispatch({ type: 'SET_LIST_ORDER', payload: order });
  });
  const uiDispatch = useUiDispatch();
  const { touchstoneStateByFileId, appendCell, setActiveFamily, setActiveView } = useTouchstoneState();
  const { selectTrace, removeTrace, toggleVisibility } = useTraceActions();
  const { clearWorkspace, canClear } = useClearWorkspace();
  const [emptyMenu, setEmptyMenu] = useState<MenuPoint | null>(null);
  const closeEmptyMenu = useCallback(() => setEmptyMenu(null), []);
  const traceListRef = useRef<HTMLDivElement>(null);
  const pendingOutputScroll = useRef<string | null>(null);
  const [focusedRow, setFocusedRow] = useState<string | null>(null);
  const [traceSort, setTraceSort] = useState<TraceSort | null>(readTraceSort);
  const [traceQuery, setTraceQuery] = useState('');
  const changeTraceSort = (by: TraceSort['by']) => {
    const next = nextTraceSort(traceSort, by);
    setTraceSort(next);
    try { if (next) localStorage.setItem(TRACE_SORT_KEY, JSON.stringify(next)); else localStorage.removeItem(TRACE_SORT_KEY); } catch { /* Storage can be unavailable. */ }
  };
  const tabStop = visibleRows.find(row => row.key === focusedRow)?.key ?? visibleRows[0]?.key;
  const findRow = (key: string | undefined) => Array.from(traceListRef.current?.querySelectorAll<HTMLElement>('[data-trace-list-row]') ?? [])
    .find(row => row.dataset['traceListRow'] === key);
  const setOutputsFolded = (traceIds: readonly string[], folded: boolean) =>
    traceDispatch({ type: 'SET_TRACE_OUTPUTS_FOLDED', payload: { traceIds, folded } });
  const onTraceListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const key = event.target instanceof HTMLElement ? event.target.dataset['traceListRow'] : undefined;
    if (!key || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    // Sorted or filtered, the rows on screen are not in list order: move through them as shown.
    if (traceSort || traceQuery.trim()) {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') return;
      event.preventDefault();
      event.stopPropagation();
      const shown = Array.from(traceListRef.current?.querySelectorAll<HTMLElement>('[data-trace-list-row]') ?? []);
      shown[shown.findIndex(row => row.dataset['traceListRow'] === key) + (event.key === 'ArrowUp' ? -1 : 1)]?.focus();
      return;
    }
    const index = visibleRows.findIndex(item => item.key === key);
    const item = visibleRows[index];
    if (!item) return;
    event.preventDefault();
    event.stopPropagation();
    const { row, parentKey } = item;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      findRow(visibleRows[index + (event.key === 'ArrowUp' ? -1 : 1)]?.key)?.focus();
    } else if (row.kind === 'trace') {
      const folded = event.key === 'ArrowLeft';
      if (row.outputCount && row.folded !== folded) setOutputsFolded([row.trace.id], folded);
    } else if (event.key === 'ArrowLeft') {
      findRow(parentKey)?.focus();
    }
  };
  useLayoutEffect(() => {
    const key = pendingOutputScroll.current;
    if (!key) return;
    pendingOutputScroll.current = null;
    findRow(key)?.scrollIntoView?.({ block: 'nearest' });
  });

  const [hoveredMarkerId, setHoveredMarkerId] = useState<string | null>(null);
  const [expandedByFileId, setExpandedByFileId] = useState<Record<string, { signals?: boolean; meta?: boolean }>>({});
  const compactSidebar = files.length <= 1 && allTraces.length <= 1 && markers.length === 0 && refLines.length === 0;
  const effectiveWidth = width;
  const fileCardRadius = '6px';

  const visibleDisplayTraces = allDisplayTraces.filter((displayTrace) => !displayTrace.hidden);
  const displayTraceLocationByLegacyName = useMemo(() => {
    const result = new Map<string, { fileId: string; displayTraceId: string }>();
    files.forEach((file) => {
      (file.displayTraces ?? []).forEach((displayTrace) => {
        result.set(displayTrace.compat?.legacyTraceName ?? displayTrace.id, {
          fileId: String(file.id),
          displayTraceId: displayTrace.id,
        });
      });
    });
    return result;
  }, [files]);

  const resolveColor = useTraceColors();
  const resolveTraceColor = (trace: Trace, _fallbackIndex: number) => resolveColor(trace);

  // Removed toggleMetadata usage

  const changeMarker = (action: MarkerAction, message: string, toastKind?: ToastKind) => {
    if (aggregate) aggregate.historyDispatch({ type: 'change', ...(toastKind ? { toastMessage: message, toastKind } : {}), command: { slice: 'markers', action } });
    else markerDispatch(action);
  };
  const changeLine = (action: RefLineAction, message: string, toastKind?: ToastKind) => {
    if (aggregate) aggregate.historyDispatch({ type: 'change', ...(toastKind ? { toastMessage: message, toastKind } : {}), command: { slice: 'lines', action } });
    else refLineDispatch(action);
  };

  const getTraceDataSpan = (trace: Trace | null): number => {
    if (!trace || trace.data.length < 2) {
      return 1;
    }
    const span = (trace.data[trace.data.length - 1]?.freq ?? 0) - (trace.data[0]?.freq ?? 0);
    if (Number.isFinite(span) && span > 0) {
      return span;
    }
    const step = Math.abs((trace.data[1]?.freq ?? 0) - (trace.data[0]?.freq ?? 0));
    return Number.isFinite(step) && step > 0 ? step : 1;
  };

  const getVisibleXSpanForPaneId = (paneId: string | null): number => {
    const pid = paneId ?? 'pane-1';
    const zoom = paneXZooms[pid] ?? null;
    if (zoom && Number.isFinite(zoom.left) && Number.isFinite(zoom.right) && zoom.right > zoom.left) {
      return zoom.right - zoom.left;
    }
    const tracesInPane = allTraces.filter((t) => tracePaneMap[t.name]?.includes(pid));
    for (const trace of tracesInPane) {
      const span = getTraceDataSpan(trace);
      if (span > 0) return span;
    }
    return 1;
  };

  const getVisibleTraceXSpan = (trace: Trace | null): number => {
    if (!trace) {
      return 1;
    }
    const paneId = tracePaneMap[trace.name]?.[0] ?? 'pane-1';
    const zoom = paneXZooms[paneId] ?? null;
    if (zoom && Number.isFinite(zoom.left) && Number.isFinite(zoom.right) && zoom.right > zoom.left) {
      return zoom.right - zoom.left;
    }
    return getTraceDataSpan(trace);
  };

  /** The texts of a trace row. The list sorts and filters by them too. */
  const traceTexts = (trace: Trace) => {
    const displayTraceLocation = displayTraceLocationByLegacyName.get(trace.name) ?? null;
    const displayForName = allDisplayTraces.find(item => (item.compat?.legacyTraceName ?? item.id) === trace.name);
    const automaticName = trace.kind === 'derived'
      ? analyses.find(item => item.outputTraceId === trace.id)?.autoName
        ?? trace.automaticDisplayName
        ?? trace.dn
      : displayForName?.compat?.automaticDisplayName
        ?? displayForName?.compat?.legacyDisplayName
        ?? trace.automaticDisplayName
        ?? trace.dn;
    const sourceFile = trace.kind === 'raw' ? files.find(file => displayTraceLocation
      ? String(file.id) === displayTraceLocation.fileId
      : file.traces.some(item => item.id === trace.id)) : undefined;
    const rowName = trace.kind === 'raw' && trace.dn === automaticName
      ? sourceFile?.fileName || trace.file || trace.dn
      : trace.dn;
    const displayName = trace.kind === 'derived' && trace.dn === automaticName
      ? createdTraceOperationLabel(trace)
      : rowName;
    const fileName = sourceFile?.fileName || trace.file;
    const columnName = fileName && trace.dn.toLowerCase().startsWith(`${fileName.toLowerCase()} `)
      ? trace.dn.slice(fileName.length).trim() || trace.dn
      : trace.dn;
    const fileTraceCount = sourceFile?.displayTraces?.length ?? sourceFile?.traces.length ?? 0;
    const readSubtitle = (): string | undefined => {
      if (trace.kind === 'derived') {
        const reason = trace.parameters?.['outputReason'];
        if (trace.data.length === 0 && typeof reason === 'string') return reason;
        const parent = parentTraceId(trace);
        const otherSourceId = trace.sourceTraceIds.find(id => id !== parent);
        if (!otherSourceId) return undefined;
        const otherSource = knownById.get(otherSourceId);
        return `with ${otherSource ? otherSource.dn || otherSource.name : 'missing trace'}`;
      }
      const source = displayForName?.source;
      if (source?.sourceType === 'network-parameter') {
        const param = trace.kind === 'raw' && trace.networkSource?.parameterLabel
          ? trace.networkSource.parameterLabel
          : `${source.parameterFamily}${source.row + 1}${source.col + 1}`;
        return `${param} · ${({
          'magnitude-db': 'dB',
          'magnitude-linear': 'Mag',
          phase: 'Phase',
          real: 'Re',
          imag: 'Im',
          vswr: 'VSWR',
          'return-loss': 'Return loss',
          'group-delay': 'Group delay',
          complex: 'Complex',
          'stability-k': 'K',
          'stability-mu1': 'mu1',
          'stability-mu2': 'mu2',
          'stability-muprime': 'mu-prime'
        } as const)[source.component]}`;
      }
      if (fileTraceCount < 2) return undefined;
      return source?.sourceType === 'series' ? columnName : undefined;
    };
    const subtitle = readSubtitle();
    // With automatic names the row's main text is the file's name, and the subtitle tells the file's traces apart.
    const subtitleFirst = trace.kind === 'raw' && subtitle !== undefined && displayName === fileName;
    return { automaticName, rowName, displayName, subtitle: subtitleFirst || trace.kind !== 'raw' || subtitle !== displayName ? subtitle : undefined, subtitleFirst };
  };
  const panesOf = (paneIds: readonly string[]) => panes.flatMap((pane, index) => paneIds.includes(pane.id) ? [index + 1] : []);
  const flatRow = (row: TraceListRow): FlatTraceRow & { text: string } => {
    if (row.kind === 'view') {
      const label = namesByCard.get(row.analysis.id) ?? 'Eye diagram';
      return { row, label, text: label, panes: row.analysis.ownedPaneId ? panesOf([row.analysis.ownedPaneId]) : [] };
    }
    const { displayName, rowName, subtitle, subtitleFirst } = traceTexts(row.trace);
    const label = subtitleFirst && subtitle ? `${subtitle} ${displayName}` : displayName;
    return { row, label, text: [displayName, rowName, subtitle, row.trace.dn].filter(Boolean).join(' '), panes: panesOf(tracePaneMap[row.trace.name] ?? []) };
  };
  const query = traceQuery.trim();
  const showTraceFilter = traceCount > TRACE_FILTER_FROM || query !== '';
  // Sorted or filtered, the list is flat: outputs leave their source and folding does not apply.
  const allFlat = traceSort || query ? traceGroups.flatMap(group => [...group.rows.slice(0, 1), ...group.outputs]).map(flatRow) : null;
  const matching = allFlat?.filter(item => !query || matchesTraceFilter(item.text, query)) ?? null;
  const flatRows = matching && (traceSort ? sortTraceRows(matching, traceSort) : matching).map(item => item.row);
  const listGroups = flatRows ? [{ id: 'flat', rows: flatRows, target: undefined }]
    : traceGroups.map(group => ({ id: group.root.id, rows: group.rows, target: traceReorder.target(group.root.id) }));
  const matchingTraces = flatRows ? flatRows.flatMap(row => row.kind === 'view' ? [] : [row.trace]) : allTraces;
  const matchingNames = new Set(matchingTraces.map(trace => trace.name));
  const othersShown = query ? allTraces.filter(trace => vis[trace.name] && !matchingNames.has(trace.name)) : [];
  const hideOthers = () => {
    const actions = othersShown.map(trace => ({ slice: 'traces' as const, action: { type: 'SET_VISIBILITY' as const, name: trace.name, visible: false } }));
    if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'transaction', actions } }); else actions.forEach(item => traceDispatch(item.action));
  };

  if (!(show ?? showSidebar) || hidden) {
    return null;
  }

  /** A file with its S-parameter grid, columns and Info; in a device card it is that device's live data. */
  const renderFile = (file: RawFileRecord) => {
    const fileId = String(file.id);
    const isMatrixTab = !!file.matrixOpen;
    const isMetaTab = !!expandedByFileId[fileId]?.meta;
    const touchstoneState = touchstoneStateByFileId[fileId] ?? makeDefaultTouchstoneState(file);
    const activeFamily = touchstoneState.activeFamily;
    const activeView = touchstoneState.activeViewByFamily[activeFamily];
    const targetPane = panes.find(pane => pane.id === activePaneId);
    const smithTarget = targetPane?.renderMode === 'smith' || targetPane?.renderMode === 'smith-inverted';
    const matrixView: TouchstoneView = smithTarget ? (activeFamily === 'S' || activeFamily === 'MM' ? 'dB' : 'Mag') : activeView;
    const mixedModePorts = file.touchstoneNetwork ? resolveMixedModePorts(file) : null;
    const mixedModeConfig = file.touchstoneNetwork ? effectiveMixedModeConfig(file) : null;
    const mmAllowed = (file.touchstoneNetwork?.portCount ?? 0) >= 2;
    const seAllowed = !file.touchstoneNetwork?.mixedModeOrder || canInvertMixedModeOrder(file.touchstoneNetwork.mixedModeOrder);
    const allSMeasured = !hasUnmeasuredCells(file.meta);
    const device = deviceByFileId.get(fileId);
    const isLiveFile = (liveFileIds ?? []).includes(fileId);
    const liveStatus: 'live' | 'paused' | undefined = isLiveFile
      ? (device && (device.status.phase === 'continuous' || device.drawing) ? 'live' : 'paused')
      : undefined;
    const expectedParameterFamily = activeFamily === 'MM' ? 'S' : activeFamily;
    const expectedBasis = activeFamily === 'MM' ? 'mixed-mode' : 'single-ended';
    const componentViews: Record<string, TouchstoneView> = {
      'magnitude-db': 'dB',
      'magnitude-linear': 'Mag',
      phase: 'Phase',
      real: 'Real',
      imag: 'Imag',
      vswr: 'VSWR',
      'return-loss': 'Return loss',
      'group-delay': 'Group delay'
    };
    const matrixTraces: MatrixTrace[] = (file.displayTraces ?? []).flatMap(display => {
      const source = display.source;
      if (display.hidden || source.sourceType !== 'network-parameter') return [];
      const traceFamily = source.parameterFamily === 'S' && source.basis === 'mixed-mode'
        ? 'MM'
        : source.parameterFamily;
      if (traceFamily !== 'S' && traceFamily !== 'MM' && traceFamily !== 'Y' && traceFamily !== 'Z' && traceFamily !== 'ABCD') return [];
      const view = componentViews[source.component];
      if (!view) return [];
      const name = display.compat?.legacyTraceName ?? display.id;
      return [{ name, family: traceFamily, row: source.row, col: source.col, view, paneIds: tracePaneMap[name] ?? [] }];
    });
    const handleMixedModeConfigChange = (nextConfig: MixedModeConfig) => {
      const { file: nextFile, removedTraceNames } = recomputeMixedModeFile(file, nextConfig);
      if (nextFile === file) return;
      const fileAction = { type: 'SET_MIXED_MODE_CONFIG' as const, payload: { fileId, config: nextConfig } };
      const paneActions = removedTraceNames.flatMap(traceName =>
        (tracePaneMap[traceName] ?? []).map(paneId => ({
          slice: 'panes' as const,
          maxGrid,
          action: { type: 'REMOVE_MEMBERSHIP' as const, payload: { traceName, paneId } },
        })),
      );
      if (aggregate) {
        aggregate.historyDispatch({
          type: 'change',
          command: paneActions.length
            ? { slice: 'transaction', actions: [{ slice: 'files', action: fileAction }, ...paneActions] }
            : { slice: 'files', action: fileAction },
        });
      } else {
        fileDispatch(fileAction);
        paneActions.forEach(item => paneDispatch(item.action));
      }
    };
    const hiddenViewCount = (file.displayTraces ?? []).filter((displayTrace) => displayTrace.hidden).length;
    const totalTraces = file.traces.length + hiddenViewCount;
    const traceSummary = `${hiddenViewCount ? `${file.traces.length} of ` : ''}${totalTraces} ${totalTraces === 1 ? 'trace' : 'traces'}`;
    const showTraceRow = (traceName: string): void => {
      selectTrace(traceName);
      const rowElement = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="trace-row-"]')).find(
        element => element.dataset.testid === `trace-row-${traceName}`
      );
      rowElement?.scrollIntoView({ block: 'nearest' });
      rowElement?.classList.add('matrix-highlight');
      window.setTimeout(() => rowElement?.classList.remove('matrix-highlight'), 1000);
    };

    // Everything that is not a network has Signals: always for a device, else when there is something to choose.
    const displays = file.touchstoneNetwork ? [] : file.displayTraces ?? [];
    const allClosed = displays.length > 0 && hiddenViewCount === displays.length;
    const hasSignals = device ? displays.length > 0 : displays.length > 1 || allClosed;
    const signalsOpen = hasSignals && (expandedByFileId[fileId]?.signals ?? (Boolean(device) || allClosed));
    const targetPaneId = targetPane?.id ?? 'pane-1';
    const signals = signalsOpen ? displays.map((display, index): SignalChip & { readonly traceName: string } => {
      const traceName = display.compat?.legacyTraceName ?? display.id;
      const paneIds = display.hidden ? [] : tracePaneMap[traceName] ?? [];
      const trace = allKnownTraces.find(item => item.name === traceName);
      const inTarget = paneIds.includes(targetPaneId);
      const placement = !trace || inTarget ? null : canPlaceMembership({ trace, paneIds: [], displayTrace: display }, targetPaneId, panes,
        allTraces.map(item => ({ trace: item, paneIds: tracePaneMap[item.name] ?? [] })));
      return {
        id: display.id, traceName, shown: inTarget,
        color: trace && paneIds.length > 0 ? resolveColor(trace) : null,
        otherPanes: paneIds.filter(id => id !== targetPaneId).map(id => `P${panes.findIndex(pane => pane.id === id) + 1}`),
        name: file.columnIdentities?.[index]?.header || (display.compat?.legacyDisplayName ?? display.label).replace(`${file.fileName} `, ''),
        ...(placement && !placement.allowed ? { reason: placement.reason } : {}),
      };
    }) : [];
    const plotSignals = (displayTraceIds: readonly string[]): void => {
      aggregate?.historyDispatch({ type: 'change', command: { slice: 'plotTraces', fileId, displayTraceIds, paneId: targetPaneId } });
    };
    const toggleSignal = async (id: string): Promise<void> => {
      const signal = signals.find(item => item.id === id);
      if (!signal) return;
      if (!signal.shown) { plotSignals([id]); return; }
      const trace = allTraces.find(item => item.name === signal.traceName);
      if (!trace) return;
      if (signal.otherPanes.length > 0) {
        const action = { type: 'REMOVE_MEMBERSHIP' as const, payload: { traceName: trace.name, paneId: targetPaneId } };
        if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'panes', action, maxGrid } }); else paneDispatch(action);
        return;
      }
      // Its last pane: the same as the × in Traces, which asks when markers would go too.
      const markerCount = markers.filter(marker => marker.trace === trace.name).length;
      if (markerCount > 0 && await ask(removeTraceText(trace.dn, markerCount)) !== 'confirm') return;
      aggregate?.historyDispatch({ type: 'change', command: { slice: 'deleteTrace', traceId: trace.id } });
    };

    const toggleMatrix = (row: number, col: number, view: TouchstoneView) => {
                view = smithTarget ? matrixView : view;
                const plan = planMatrixAdd(
                  {
                    family: activeFamily,
                    row,
                    col,
                    view,
                    targetPaneId: activePaneId ?? 'pane-1',
                    targetPaneType: targetPane?.renderMode ?? 'cartesian',
                    traces: matrixTraces
                  }
                );
                if (plan.kind === 'refused') return;
                if (plan.kind === 'duplicate') {
                  showTraceRow(plan.traceName);
                  return;
                }
                const component = ({
                  dB: 'magnitude-db',
                  Mag: 'magnitude-linear',
                  Phase: 'phase',
                  Real: 'real',
                  Imag: 'imag',
                  VSWR: 'vswr',
                  'Return loss': 'return-loss',
                  'Group delay': 'group-delay'
                } as const)[view];
                const display = (file.displayTraces ?? []).find(
                  item => !item.hidden
                    && item.source.sourceType === 'network-parameter'
                    && item.source.parameterFamily === expectedParameterFamily
                    && item.source.basis === expectedBasis
                    && item.source.row === row
                    && item.source.col === col
                    && item.source.component === component
                );
                const trace = display && allKnownTraces.find(item => item.name === (display.compat?.legacyTraceName ?? display.id));
                const paneId = activePaneId ?? 'pane-1';
                if (!trace) {
                  const nextFile = appendTouchstoneDisplayTrace(file, touchstoneState, activeFamily, row + 1, col + 1, view);
                  const added = nextFile.displayTraces?.[nextFile.displayTraces.length - 1];
                  const created = added && adaptDisplayTracesToLegacyTraces(nextFile.datasets ?? [], [added], nextFile)[0];
                  if (!created || nextFile === file) return;
                  const fileAction = { type: 'APPEND_TOUCHSTONE_VIEW' as const, payload: { fileId, family: activeFamily, row: row + 1, col: col + 1, view } };
                  const paneAction = {
                    type: 'ADD_MEMBERSHIP' as const,
                    payload: {
                      trace: created,
                      targetPaneId: paneId,
                      allTraces: [...allKnownTraces, created],
                      displayTraces: [...allDisplayTraces, added]
                    }
                  };
                  const entries = allKnownTraces.map(
                    item => ({
                      trace: item,
                      paneIds: tracePaneMap[item.name] ?? [],
                      displayTrace: allDisplayTraces.find(itemDisplay => itemDisplay.id === item.id)
                    })
                  );
                  const result = canPlaceMembership({ trace: created, paneIds: [], displayTrace: added }, paneId, panes, entries);
                  if (!result.allowed) { uiDispatch({ type: 'SET', payload: { key: 'paneAssignmentWarning', value: { message: result.reason, paneId, traceName: created.name } } }); return; }
                  if (aggregate) aggregate.historyDispatch(
                    {
                      type: 'change',
                      command: {
                        slice: 'transaction',
                        actions: [{ slice: 'files', action: fileAction }, { slice: 'panes', action: paneAction, maxGrid }]
                      }
                    }
                  );
                  else { appendCell(fileId, activeFamily, row + 1, col + 1, view); paneDispatch(paneAction); }
                  return;
                }
                if ((tracePaneMap[trace.name] ?? []).includes(paneId)) { selectTrace(trace.name); return; }
                const action = { type: 'ADD_MEMBERSHIP' as const, payload: { trace, targetPaneId: paneId, allTraces: allKnownTraces, displayTraces: allDisplayTraces } };
                if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'panes', action, maxGrid } });
                else paneDispatch(action);
    };

    return (
      <div
        key={fileId}
        data-device-data={device ? '' : undefined}
        data-context-menu
        style={device ? undefined : {
          border: `1px ${allClosed ? 'dashed' : 'solid'} ${file.error ? 'var(--danger-line)' : 'var(--border)'}`,
          color: file.error ? 'var(--danger-ink)' : undefined,
          borderRadius: fileCardRadius,
          padding: '0 5px',
          background: file.error ? 'var(--danger-fill)' : 'var(--raised)',
          display: 'flex',
          flexDirection: 'column',
          gap: 0,
          minWidth: 0,
        }}
      >
        <FileTitleRow
          inDevice={Boolean(device)}
          fileName={file.fileName}
          fileFormat={file.format}
          liveStatus={liveStatus}
          error={file.error}
          summary={file.touchstoneNetwork
            ? `${file.touchstoneNetwork.portCount} ${file.touchstoneNetwork.portCount === 1 ? 'port' : 'ports'} \u00b7 ${file.touchstoneNetwork.samples.length} pts${file.touchstoneNetwork.samples.length
              ? ` \u00b7 ${formatWithUnit(
                (file.touchstoneNetwork.samples[0]?.freq ?? 0), "Hz"
              )}\u2013${formatWithUnit(
                (file.touchstoneNetwork.samples[file.touchstoneNetwork.samples.length - 1]?.freq ?? 0), "Hz"
              )}`
              : ""} \u00b7 ${file.displayTraces?.length ?? file.traces.length}\u00a0${(file.displayTraces?.length ?? file.traces.length) === 1 ? "trace" : "traces"}`
            : traceSummary}
          shortSummary={file.touchstoneNetwork
            ? `${file.touchstoneNetwork.portCount} ${file.touchstoneNetwork.portCount === 1 ? 'port' : 'ports'} \u00b7 ${file.touchstoneNetwork.samples.length} pts`
            : traceSummary}
          matrixOpen={file.touchstoneNetwork ? isMatrixTab : undefined}
          onMatrix={file.touchstoneNetwork ? () => fileDispatch({ type: 'SET_MATRIX_OPEN', payload: { fileId, open: !isMatrixTab } }) : undefined}
          onReplace={onReplaceFile && !device ? () => onReplaceFile(fileId) : undefined}
          onRename={name => {
            const action = { type: 'RENAME_FILE' as const, payload: { fileId, name } };
            if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'files', action } }); else fileDispatch(action);
          }}
          onEdit={file.format !== 'spectre' && (file.format === 'tabular' || Boolean(file.wizardConfig) || Boolean(rawBinaryData?.[fileId])) ? () => onEditColumns ? onEditColumns(fileId) : fileDispatch({ type: 'RERUN_WIZARD', payload: { fileId, fileName: file.fileName } }) : undefined}
          onVisibility={(visible) => {
            const traces = allTraces.filter(item => displayTraceLocationByLegacyName.get(item.name)?.fileId === fileId);
            const actions = traces.map(item => ({ slice: 'traces' as const, action: { type: 'SET_VISIBILITY' as const, name: item.name, visible } }));
            if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'transaction', actions } }); else actions.forEach(item => traceDispatch(item.action));
          }}
          onInfo={() => setExpandedByFileId(prev => ({ ...prev, [fileId]: { ...prev[fileId], meta: !prev[fileId]?.meta } }))}
          warning={typeof file.meta['Import warning'] === 'string' ? file.meta['Import warning'] : undefined}
          onWarning={() => setExpandedByFileId(prev => ({ ...prev, [fileId]: { ...prev[fileId], meta: true } }))}
          compact={compactSidebar}
          showSummary={isMatrixTab || isMetaTab}
          signalsOpen={signalsOpen}
          onSignals={hasSignals
            ? () => setExpandedByFileId(prev => ({ ...prev, [fileId]: { ...prev[fileId], signals: !signalsOpen } }))
            : undefined}
          allClosed={allClosed && !device}
          multiTrace={(file.displayTraces?.length ?? file.traces.length) > 1}
          onRemove={async () => {
            const names = new Set([...file.traces.map(trace => trace.name), ...(file.displayTraces ?? []).map(display => display.compat?.legacyTraceName ?? display.id)]);
            const traceCount = file.displayTraces?.length ?? file.traces.length;
            const markerCount = markers.filter(marker => names.has(marker.trace)).length;
            if ((traceCount > 1 || markerCount > 0) && await ask(removeFileText(file.fileName, traceCount, markerCount)) !== 'confirm') return;
            const action = {type:'REMOVE_FILE' as const,payload:{fileId}};
            if (aggregate) aggregate.historyDispatch({type:'change',toastMessage:`Removed ${file.fileName}`,toastKind:'close',command:{slice:'files',action}});
            else fileDispatch(action);
          }}
        />

        {file.error && <span role="alert" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{file.error}</span>}

        {isMatrixTab && file.touchstoneNetwork && (
          <div
            data-testid="matrix-controls"
            style={{
              display: 'grid',
              gap: '4px',
              padding: '2px 0 5px',
            }}
          >
            <Matrix ports={file.touchstoneNetwork.portCount} family={activeFamily} plotAsDisabled={smithTarget}
              view={(activeView === 'Real' ? 'Re' : activeView === 'Imag' ? 'Im' : activeView) as MatrixView}
              mmAllowed={mmAllowed}
              seAllowed={seAllowed}
              allSMeasured={allSMeasured}
              abcdAllowed={file.touchstoneNetwork.portCount === 2 && seAllowed} cells={[]} moreViews={[]}
              onFamily={family => setActiveFamily(fileId, family)}
              onView={view => setActiveView(fileId, activeFamily, view === 'Re' ? 'Real' : view === 'Im' ? 'Imag' : view)}
              onMore={() => {}} onToggleCell={(row, col) => toggleMatrix(row - 1, col - 1, activeView)}
              pairsControl={activeFamily === 'MM' && mmAllowed ? (
                <MixedModePairsControl
                  portCount={file.touchstoneNetwork.portCount}
                  nativeOrder={file.touchstoneNetwork.mixedModeOrder}
                  config={mixedModeConfig}
                  onChange={handleMixedModeConfigChange}
                />
              ) : null}
              moreControl={<MoreViews family={activeFamily} view={activeView} onChange={view => setActiveView(fileId, activeFamily, view)} />}
              quickControl={activeFamily === 'MM' && mixedModePorts?.some(p => p.kind === 'D') ? <div className="lp-picks">
              {(['SDDii', 'SDDij', 'SCD', 'SCC'] as const).map(pick => {
                const reflectionOnly = matrixView === 'VSWR' || matrixView === 'Return loss';
                const hasMultipleDiff = mixedModePorts.filter(p => p.kind === 'D').length >= 2;
                if (pick === 'SDDij' && !hasMultipleDiff) return null;
                const label = pick === 'SCC' && (smithTarget || reflectionOnly) ? 'SCCii' : pick;
                const disabled = !aggregate || ((smithTarget || reflectionOnly) && (pick === 'SDDij' || pick === 'SCD'));
                const title = smithTarget && (pick === 'SDDij' || pick === 'SCD')
                  ? 'Smith shows reflections (SDDii, SCCii …)'
                  : reflectionOnly && (pick === 'SDDij' || pick === 'SCD')
                    ? 'Reflection parameters only'
                    : !aggregate
                      ? 'Batch actions require workspace history'
                      : pick === 'SDDii'
                        ? 'Add all differential reflection (SDDii) parameters'
                        : pick === 'SDDij'
                          ? 'Add all differential transmission (SDDij, i ≠ j) parameters'
                          : pick === 'SCD'
                            ? 'Add all mode-conversion (SCD) parameters'
                            : smithTarget || reflectionOnly
                              ? 'Add all common-mode reflection (SCCii) parameters'
                              : 'Add all common-mode (SCC) parameters';
                return <button type="button" key={pick} className="lp-chip" onClick={() => {
                  const n = file.touchstoneNetwork?.portCount ?? 0;
                  if (!aggregate || !mixedModePorts) return;
                  let candidate = aggregate.state;
                  const actions: Extract<WorkspaceAction, { slice: 'transaction' }>['actions'][number][] = [];
                  const apply = (action: typeof actions[number]) => { candidate = workspaceReducer(candidate, action); actions.push(action); };
                  const component = ({
                    dB: 'magnitude-db',
                    Mag: 'magnitude-linear',
                    Phase: 'phase',
                    Real: 'real',
                    Imag: 'imag',
                    VSWR: 'vswr',
                    'Return loss': 'return-loss',
                    'Group delay': 'group-delay'
                  } as const)[matrixView];
                  const paneId = activePaneId ?? 'pane-1';
                  for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) {
                    const rp = mixedModePorts[row];
                    const cp = mixedModePorts[col];
                    if (!rp || !cp) continue;
                    if (
                      smithTarget
                        && planMatrixAdd({
                          family: activeFamily,
                          row,
                          col,
                          view: matrixView,
                          targetPaneId: paneId,
                          targetPaneType: targetPane?.renderMode ?? 'cartesian',
                          traces: []
                        }).kind === 'refused'
                    ) continue;
                    if (reflectionOnly && row !== col) continue;
                    const matches = pick === 'SDDii'
                      ? rp.kind === 'D' && cp.kind === 'D' && row === col
                      : pick === 'SDDij'
                        ? rp.kind === 'D' && cp.kind === 'D' && row !== col
                        : pick === 'SCD'
                          ? rp.kind === 'C' && cp.kind === 'D'
                          : rp.kind === 'C' && cp.kind === 'C' && (!(smithTarget || reflectionOnly) || row === col);
                    if (!matches) continue;
                    const currentFile = candidate.files.files.find(item => String(item.id) === fileId);
                    if (!currentFile) continue;
                    const projection = (currentFile.displayTraces ?? []).find(
                      item => !item.hidden
                        && item.source.sourceType === 'network-parameter'
                        && item.source.parameterFamily === 'S'
                        && item.source.basis === 'mixed-mode'
                        && item.source.row === row
                        && item.source.col === col
                        && item.source.component === component
                    );
                    let currentView = traceView(candidate.files, candidate.traces);
                    let trace = projection && currentView.allKnownTraces.find(item => item.name === (projection.compat?.legacyTraceName ?? projection.id));
                    const selected = !!trace && (candidate.panes.tracePaneMap[trace.name] ?? []).includes(paneId);
                    if (selected) continue;
                    if (!trace) {
                      const nextFile = appendTouchstoneDisplayTrace(currentFile, touchstoneState, 'MM', row + 1, col + 1, matrixView);
                      const added = nextFile === currentFile ? undefined : nextFile.displayTraces?.at(-1);
                      const created = added && adaptDisplayTracesToLegacyTraces(nextFile.datasets ?? [], [added], nextFile)[0];
                      if (!created) continue;
                      const entries = currentView.allKnownTraces.map(
                        item => ({
                          trace: item,
                          paneIds: candidate.panes.tracePaneMap[item.name] ?? [],
                          displayTrace: currentView.allDisplayTraces.find(display => display.id === item.id)
                        })
                      );
                      if (!canPlaceMembership({ trace: created, paneIds: [], displayTrace: added }, paneId, candidate.panes.panes, entries).allowed) continue;
                      apply({ slice: 'files', action: { type: 'APPEND_TOUCHSTONE_VIEW', payload: { fileId, family: 'MM', row: row + 1, col: col + 1, view: matrixView } } });
                      currentView = traceView(candidate.files, candidate.traces);
                      trace = currentView.allKnownTraces.find(item => item.id === created.id);
                    }
                    if (trace) apply({
                      slice: 'panes',
                      maxGrid,
                      action: {
                        type: 'ADD_MEMBERSHIP',
                        payload: {
                          trace,
                          targetPaneId: paneId,
                          allTraces: currentView.allKnownTraces,
                          displayTraces: currentView.allDisplayTraces
                        }
                      }
                    });
                  }
                  if (actions.length) aggregate.historyDispatch({ type: 'change', command: { slice: 'transaction', actions } });
                }} disabled={disabled} title={title}>{label}</button>;
              })}
            </div> : file.touchstoneNetwork.portCount >= 3 && <div className="lp-picks">
              {(['All Sii', 'All Sij', 'Lower'] as const).map(pick => {
                const reflectionOnly = matrixView === 'VSWR' || matrixView === 'Return loss';
                const label = pick === 'All Sii'
                  ? `All ${activeFamily}ii`
                  : pick === 'All Sij'
                    ? `All ${activeFamily}ij`
                    : 'Lower \u25e3';
                const portCount = file.touchstoneNetwork?.portCount ?? 0;
                let hasMeasuredQuickCell = true;
                if (activeFamily === 'S' && !allSMeasured) {
                  hasMeasuredQuickCell = false;
                  for (let r = 0; r < portCount && !hasMeasuredQuickCell; r++) {
                    for (let c = 0; c < portCount; c++) {
                      const matchesPick = pick === 'All Sii' ? r === c : pick === 'All Sij' ? r !== c : r > c;
                      if (!matchesPick) continue;
                      if (reflectionOnly && r !== c) continue;
                      if (isViewMeasured(file.meta, 'S', r, c)) {
                        hasMeasuredQuickCell = true;
                        break;
                      }
                    }
                  }
                }
                const disabled = !aggregate || ((smithTarget || reflectionOnly) && pick !== 'All Sii') || !hasMeasuredQuickCell;
                const title = !hasMeasuredQuickCell
                  ? 'Needs all S-parameters'
                  : smithTarget && pick !== 'All Sii'
                    ? 'Smith shows reflections (S11, S22 …)'
                    : reflectionOnly && pick !== 'All Sii'
                      ? 'Reflection parameters only'
                      : !aggregate
                        ? 'Batch actions require workspace history'
                        : pick === 'All Sii'
                          ? `Add all diagonal (${activeFamily}ii) parameters`
                          : pick === 'All Sij'
                            ? `Add all off-diagonal (${activeFamily}ij) parameters`
                            : `Add lower-triangle (${activeFamily}ij, i > j) parameters`;
                return <button type="button" key={pick} className="lp-chip" onClick={() => {
                const n = file.touchstoneNetwork?.portCount ?? 0;
                if (!aggregate) return;
                let candidate = aggregate.state;
                const actions: Extract<WorkspaceAction, { slice: 'transaction' }>['actions'][number][] = [];
                const apply = (action: typeof actions[number]) => { candidate = workspaceReducer(candidate, action); actions.push(action); };
                const component = ({
                  dB: 'magnitude-db',
                  Mag: 'magnitude-linear',
                  Phase: 'phase',
                  Real: 'real',
                  Imag: 'imag',
                  VSWR: 'vswr',
                  'Return loss': 'return-loss',
                  'Group delay': 'group-delay'
                } as const)[matrixView];
                const paneId = activePaneId ?? 'pane-1';
                for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) {
                  if (
                    smithTarget
                      && planMatrixAdd(
                        {
                          family: activeFamily,
                          row,
                          col,
                          view: matrixView,
                          targetPaneId: paneId,
                          targetPaneType: targetPane?.renderMode ?? 'cartesian',
                          traces: []
                        }
                      ).kind === 'refused'
                  ) continue;
                  if ((matrixView === 'VSWR' || matrixView === 'Return loss') && row !== col) continue;
                  if (!isViewMeasured(file.meta, activeFamily, row, col)) continue;
                  const matches = pick === 'All Sii' ? row === col : pick === 'All Sij' ? row !== col : pick === 'Lower' ? row > col : true;
                  if (!matches) continue;
                  const currentFile = candidate.files.files.find(item => String(item.id) === fileId);
                  if (!currentFile) continue;
                  const projection = (currentFile.displayTraces ?? []).find(
                    item => !item.hidden
                      && item.source.sourceType === 'network-parameter'
                      && item.source.parameterFamily === expectedParameterFamily
                      && item.source.basis === expectedBasis
                      && item.source.row === row
                      && item.source.col === col
                      && item.source.component === component
                  );
                  let currentView = traceView(candidate.files, candidate.traces);
                  let trace = projection && currentView.allKnownTraces.find(item => item.name === (projection.compat?.legacyTraceName ?? projection.id));
                  const selected = !!trace && (candidate.panes.tracePaneMap[trace.name] ?? []).includes(paneId);
                  if (selected) continue;
                  if (!trace) {
                    const nextFile = appendTouchstoneDisplayTrace(currentFile, touchstoneState, activeFamily, row + 1, col + 1, matrixView);
                    const added = nextFile === currentFile ? undefined : nextFile.displayTraces?.at(-1);
                    const created = added && adaptDisplayTracesToLegacyTraces(nextFile.datasets ?? [], [added], nextFile)[0];
                    if (!created) continue;
                    const entries = currentView.allKnownTraces.map(
                      item => ({
                        trace: item,
                        paneIds: candidate.panes.tracePaneMap[item.name] ?? [],
                        displayTrace: currentView.allDisplayTraces.find(display => display.id === item.id)
                      })
                    );
                    if (!canPlaceMembership({ trace: created, paneIds: [], displayTrace: added }, paneId, candidate.panes.panes, entries).allowed) continue;
                    apply({ slice: 'files', action: { type: 'APPEND_TOUCHSTONE_VIEW', payload: { fileId, family: activeFamily, row: row + 1, col: col + 1, view: matrixView } } });
                    currentView = traceView(candidate.files, candidate.traces);
                    trace = currentView.allKnownTraces.find(item => item.id === created.id);
                  }
                  if (trace) apply(
                    {
                      slice: 'panes',
                      maxGrid,
                      action: {
                        type: 'ADD_MEMBERSHIP',
                        payload: {
                          trace,
                          targetPaneId: paneId,
                          allTraces: currentView.allKnownTraces,
                          displayTraces: currentView.allDisplayTraces
                        }
                      }
                    }
                  );
                }
                if (actions.length) aggregate.historyDispatch({ type: 'change', command: { slice: 'transaction', actions } });
              }} disabled={disabled} title={title}>{label}</button>;
              })}
            </div>}
              grid={<div style={{ marginLeft: file.touchstoneNetwork.portCount <= 2 ? 51 : 0, maxWidth: file.touchstoneNetwork.portCount <= 2 ? 168 : undefined }}><TouchstoneMatrixPicker
              portCount={file.touchstoneNetwork.portCount}
              family={activeFamily}
              mixedModePorts={activeFamily === 'MM' ? mixedModePorts ?? undefined : undefined}
              view={matrixView}
              traces={matrixTraces}
              targetPaneId={activePaneId ?? 'pane-1'}
              targetPaneType={targetPane?.renderMode ?? 'cartesian'}
              targetPaneTitle={targetPane ? paneName(panes, targetPane.id) : 'Pane 1'}
              paneTitle={id => paneName(panes, id)}
              disabledReason={(row, col) => {
                if (!isViewMeasured(file.meta, activeFamily, row, col)) {
                  return activeFamily === 'S'
                    ? `${unmeasuredCellLabel(row, col, file.touchstoneNetwork?.portCount)} was not measured`
                    : 'Needs all S-parameters, and some were not measured';
                }
                if (
                  smithTarget
                  && planMatrixAdd(
                    {
                      family: activeFamily,
                      row,
                      col,
                      view: matrixView,
                      targetPaneId: activePaneId ?? 'pane-1',
                      targetPaneType: targetPane?.renderMode ?? 'cartesian',
                      traces: []
                    }
                  ).kind === 'refused'
                ) {
                  return 'Smith shows reflections (S11, S22 …)';
                }
                if ((matrixView === 'VSWR' || matrixView === 'Return loss') && row !== col) {
                  return 'Reflection parameters only';
                }
                return undefined;
              }}
              onToggle={toggleMatrix}
            /></div>} />
          </div>
        )}

        {signalsOpen && (
          <SignalPicker signals={signals} targetPaneTitle={targetPane ? paneName(panes, targetPane.id) : 'Pane 1'} 
            targetPaneShort={panes.length > 1 ? `P${panes.findIndex(pane => pane.id === targetPaneId) + 1}` : null}
            onToggle={id => void toggleSignal(id)} onShowAll={plotSignals} />
        )}

        {isMetaTab
          && <MetadataPanel
            meta={file.meta}
            raw={rawFileData[fileId] ?? ''}
            compact={compactSidebar}
            onClose={() => setExpandedByFileId(prev => ({ ...prev, [fileId]: { ...prev[fileId], meta: false } }))}
          />}


      </div>
    );
  };

  return (
    <LeftPanel width={effectiveWidth} onEmptyMenu={setEmptyMenu}>
        {emptyMenu && <ContextMenu label="Left panel menu" at={emptyMenu} onClose={closeEmptyMenu} entries={[
          { label: 'Open…', aside: shortcutText('open'), onSelect: () => onOpenFiles?.() },
          // Some plugin modes have no Connect button.
          ...(document.querySelector('.devices-btn') ? [{ label: 'Connect…', onSelect: () => document.querySelector<HTMLElement>('.devices-btn')?.click() }] : []),
          'separator',
          { label: 'Clear workspace…', danger: true, disabledReason: canClear ? undefined : 'Nothing to clear', onSelect: clearWorkspace },
        ]} />}
        <DeviceSection renderData={fileId => {
          const file = files.find(item => String(item.id) === fileId);
          return file ? renderFile(file) : null;
        }} />
        <PanelSection title="Files" count={listedFiles.length} actions={[{ label: 'Remove all files…', disabled: !listedFiles.length, reason: 'No files open', run: () => {
          const closedTraceIds = new Set(allKnownTraces.filter(trace => trace.kind !== 'derived'
            && !deviceByFileId.has(displayTraceLocationByLegacyName.get(trace.name)?.fileId ?? '')).map(trace => trace.id));
          const childIds = new Set<string>();
          let grew = true;
          while (grew) {
            grew = false;
            for (const trace of derivedTraces) {
              if (trace.kind !== 'derived' || childIds.has(trace.id) || trace.parameters?.['analysisFrozen'] === true) continue;
              if (trace.sourceTraceIds.some(id => closedTraceIds.has(id) || childIds.has(id))) {
                childIds.add(trace.id);
                grew = true;
              }
            }
          }
          const linkedAnalyses = analyses.filter(item =>
            (item.outputTraceId !== null && childIds.has(item.outputTraceId))
            || (item.source.traceId !== null && (closedTraceIds.has(item.source.traceId) || childIds.has(item.source.traceId)))
            || (item.source.secondTraceId != null && (closedTraceIds.has(item.source.secondTraceId) || childIds.has(item.source.secondTraceId))),
          );
          const actions: Extract<WorkspaceAction, { slice: 'transaction' }>['actions'][number][] = [
            ...linkedAnalyses.map(item => ({ slice: 'analysis' as const, action: { type: 'REMOVE_ANALYSIS' as const, payload: { id: item.id } } })),
            ...(childIds.size > 0 ? [{ slice: 'traces' as const, action: { type: 'REMOVE_MULTIPLE_DERIVED' as const, payload: [...childIds] } }] : []),
            ...listedFiles.map(file => ({ slice: 'files' as const, action: { type: 'REMOVE_FILE' as const, payload: { fileId: String(file.id) } } })),
          ];
          if (aggregate) aggregate.historyDispatch({ type: 'change', toastMessage: `Removed ${listedFiles.length} files`, toastKind: 'close', command: { slice: 'transaction', actions } });
          else {
            listedFiles.forEach(file => fileDispatch({ type: 'REMOVE_FILE', payload: { fileId: String(file.id) } }));
            if (childIds.size > 0) traceDispatch({ type: 'REMOVE_MULTIPLE_DERIVED', payload: [...childIds] });
          }
        } }, ...(onOpenFolder ? [{ label: 'Open results folder…', separatorBefore: true, run: () => onOpenFolder() }] : []), { label: 'Try a demo…', separatorBefore: !onOpenFolder, run: () => onLoadDemo?.() }, { label: 'Clear workspace…', danger: true, separatorBefore: true, disabled: !canClear, reason: 'Nothing to clear', run: clearWorkspace }]} rightElement={
          // With no file open the drop area below offers Open… and Try a demo; otherwise the header has the button.
          listedFiles.length > 0 || hasDevice ? <OpenButton onOpen={() => onOpenFiles?.()} /> : undefined
        }>
          {listedFiles.map(file => renderFile(file))}
          {listedFiles.length === 0
            && <div
              onDragOver={onDropFiles ? event => event.preventDefault() : undefined}
              onDrop={onDropFiles
                ? event => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.dataTransfer.files.length) onDropFiles(event.dataTransfer.files);
                }
                : undefined}
            >
              {hasDevice
                ? <SidebarEmpty text={EMPTY_TEXT.filesWithDevice} />
                : <DropZone onOpen={() => onOpenFiles?.()} onOpenFolder={onOpenFolder} onDemo={() => onLoadDemo?.()} />}
            </div>}
        </PanelSection>

        {(files.length > 0 || allTraces.length > 0 || markers.length > 0 || refLines.length > 0) && <>
        <PanelSection title="Traces" count={traceCount}
          countDetail={viewCount ? `· ${viewCount} view${viewCount === 1 ? '' : 's'}` : undefined}
          actions={[
          ...([true, false] as const).map(
            visible => ({
              label: visible ? 'Show all' : 'Hide all',
              disabled: !allTraces.length,
              reason: 'No traces yet',
              run: () => {
                const actions = allTraces.map(
                  trace => ({ slice: 'traces' as const, action: { type: 'SET_VISIBILITY' as const, name: trace.name, visible } })
                );
                if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'transaction', actions } }); else actions.forEach(item => traceDispatch(item.action));
              }
            })
          ),
          { label: 'Fold all outputs', separatorBefore: true, disabled: !unfoldedParents.length, reason: 'No unfolded outputs', run: () => setOutputsFolded(unfoldedParents, true) },
          { label: 'Unfold all outputs', disabled: !foldedParents.length, reason: 'No folded outputs', run: () => setOutputsFolded(foldedParents, false) },
        ]}>
          <div className="lp-traces-list" ref={traceListRef} onKeyDown={onTraceListKey} onFocus={event => {
            if (!(event.target instanceof HTMLElement)) return;
            const key = event.target.dataset['traceListRow'];
            if (key) setFocusedRow(key);
          }}>
            {showTraceFilter && <div className="lp-trace-filter">
              <input type="search" className="lp-trace-filter__input" aria-label="Filter traces" placeholder="Filter traces" value={traceQuery} onChange={event => setTraceQuery(event.target.value)}
                onKeyDown={event => { if (event.key === 'Escape' && traceQuery) { event.preventDefault(); event.stopPropagation(); setTraceQuery(''); } }} />
              {query && <span className="lp-trace-filter__count" role="status">{matchingTraces.length} of {traceCount}</span>}
              {othersShown.length > 0 && matchingTraces.length > 0 && <button type="button" className="lp-link" title="Hide every trace the filter leaves out" onClick={hideOthers}>Hide the other {othersShown.length}</button>}
            </div>}
            {allTraces.length > 0 && <TraceColumnsHeader sort={traceSort} onSort={changeTraceSort} />}
            {query && flatRows?.length === 0 && <SidebarEmpty text="No trace matches the filter." compact />}
            {listGroups.map(group => <div key={group.id} className={`lp-trace-group${flatRows ? ' is-flat' : ''}`} {...group.target}>{group.rows.map((row, index) => {
              const rowKey = traceListRowKey(row);
              const tabIndex = (flatRows && !flatRows.some(item => traceListRowKey(item) === tabStop) ? index === 0 : tabStop === rowKey) ? 0 : -1;
              const highlighted = outputHighlights?.includes(rowKey) ?? false;
              if (row.kind === 'view') {
                const card = row.analysis;
                const paneIndex = panes.findIndex(pane => pane.id === card.ownedPaneId && pane.renderMode === 'eye');
                const source = card.source.traceId ? knownById.get(card.source.traceId) : undefined;
                return <EyeViewRow key={rowKey} rowKey={rowKey} tabIndex={tabIndex} highlighted={highlighted}
                  card={card} name={namesByCard.get(card.id) ?? 'Eye diagram'}
                  paneNumber={paneIndex >= 0 ? paneIndex + 1 : undefined}
                  active={paneIndex >= 0 && card.ownedPaneId === activePaneId}
                  sourceName={source?.kind === 'derived' ? source.dn || source.name : undefined} />;
              }
              const { trace } = row;
              const siblingTarget = !flatRows && siblingsById.has(trace.id);
              const reorder = row.depth === 0 ? traceReorder : childReorder;
              const links = secondaryOutputs.get(trace.id) ?? [];
              const firstLink = links[0];
              const outputName = firstLink && (firstLink.trace.dn || firstLink.trace.name);
              const secondaryOutputLink = firstLink && <TraceSecondaryOutputLink
                outputName={links.length === 1 ? outputName : undefined}
                count={links.length}
                title={links.length === 1 ? `Select ƒ ${outputName} (under ${firstLink.parent.dn || firstLink.parent.name})`
                  : links.map(link => link.trace.dn || link.trace.name).join('\n')}
                onSelect={() => {
                  pendingOutputScroll.current = firstLink.key;
                  if (foldedParents.includes(firstLink.parent.id)) setOutputsFolded([firstLink.parent.id], false);
                  selectTrace(firstLink.trace.name);
                }} />;
              const traceColor = resolveTraceColor(trace, index);
              const isBackedByDisplayTrace = visibleDisplayTraces.some(
                (displayTrace) => (displayTrace.compat?.legacyTraceName ?? displayTrace.id) === trace.name,
              );
              const displayTraceLocation = displayTraceLocationByLegacyName.get(trace.name) ?? null;
              const { automaticName, rowName, displayName, subtitle, subtitleFirst } = traceTexts(trace);
              const effectiveInterpolation = getResolvedInterpolationStrategy(
                trace.family,
                trace.interpolation,
                trace.isUniform ?? false,
              );
              const sincDisabledReason = getInterpolationOptionDisabledReason(
                trace.family,
                'sinc',
                trace.isUniform ?? false,
              );

              const applyInterpolation = (interpolation: InterpolationStrategy, allFile: boolean) => {
                const targets = allFile && displayTraceLocation ? allKnownTraces.filter(item => displayTraceLocationByLegacyName.get(item.name)?.fileId === displayTraceLocation.fileId) : [trace];
                const actions: Extract<WorkspaceAction, { slice: 'transaction' }>['actions'][number][] = [];
                for (const target of targets) {
                  if (getInterpolationOptionDisabledReason(target.family, interpolation, target.isUniform ?? false)) continue;
                  markers.forEach((marker, idx) => {
                    if (marker.trace !== target.name) return;
                    const placement = placeMarker({ ...target, interpolation }, marker.requestedFreq ?? marker.freq);
                    actions.push(
                      {
                        slice: 'markers',
                        action: {
                          type: 'UPDATE_MARKER',
                          payload: {
                            idx,
                            updates: {
                              requestedFreq: placement.requestedFreq,
                              freq: placement.freq,
                              amp: placement.amp,
                              interpolated: placement.interpolated
                            }
                          }
                        }
                      }
                    );
                  });
                  const location = displayTraceLocationByLegacyName.get(target.name);
                  if (target.kind === 'derived') actions.push({ slice: 'traces', action: { type: 'SET_DERIVED_INTERPOLATION', payload: { traceId: target.id, interpolation } } });
                  else if (location) actions.push({ slice: 'files', action: { type: 'SET_DISPLAY_TRACE_INTERPOLATION', payload: { ...location, interpolation } } });
                }
                if (!actions.length) return;
                if (aggregate) aggregate.historyDispatch(
                  {
                    type: 'change',
                    ...(allFile ? { toastMessage: 'Applied interpolation to all traces of the file', toastKind: 'apply-all' as const } : {}),
                    command: { slice: 'transaction', actions }
                  }
                );
                else actions.forEach(
                  item => {
                    if (item.slice === 'markers') markerDispatch(item.action); else if (item.slice === 'traces') traceDispatch(item.action); else if (item.slice === 'files') fileDispatch(item.action);
                  }
                );
              };
              return (
                <TraceRow
                  key={rowKey}
                  rowKey={rowKey}
                  tabIndex={tabIndex}
                  highlighted={highlighted}
                  trace={trace}
                  dropTarget={siblingTarget ? childReorder.target(trace.id) : undefined}
                  onReorderStart={!flatRows && (row.depth === 0 || siblingTarget) ? event => reorder.start(event, trace.id) : undefined}
                  onDragEnd={reorder.clear}
                  displayName={displayName}
                  editName={rowName}
                  secondaryOutputLink={secondaryOutputLink}
                  child={!flatRows && row.depth === 1}
                  outputs={!flatRows && row.kind === 'trace' && row.outputCount > 0 ? {
                    count: row.outputCount, folded: row.folded,
                    onToggle: () => traceDispatch({ type: 'TOGGLE_TRACE_OUTPUTS', payload: trace.id }),
                  } : undefined}
                  subtitle={subtitle}
                  subtitleFirst={subtitleFirst}
                  isVisible={!!vis[trace.name]}
                  isSelected={selectedTraceName === trace.name}
                  paneIds={tracePaneMap[trace.name] ?? []}
                  panes={panes.map(pane => {
                    const entry = placementByTrace.get(trace.id);
                    const result = entry && canPlaceMembership(entry, pane.id, panes, placementEntries);
                    const eyeSourceName = eyeSourcesByPane.get(pane.id);
                    return {
                      id: pane.id,
                      title: paneName(panes, pane.id),
                      type: pane.renderMode,
                      disabledReason: pane.renderMode === 'eye'
                        ? eyeSourceName ? `Eye pane of the Eye diagram card on ${eyeSourceName}` : 'Eye panes belong to Eye diagram cards.'
                        : !(tracePaneMap[trace.name] ?? []).includes(pane.id) && result && !result.allowed ? result.reason : undefined
                    };
                  })}
                  newPaneDisabledReason={aggregate && !appendPaneSlot(aggregate.state.layout.grid, maxGrid).added.length ? gridLimitMessage(maxGrid) : undefined}
                  onNewPane={() => {
                    const action = { type: 'CREATE_PANE_WITH_TRACE' as const, payload: { trace, allTraces: allKnownTraces, displayTraces: allDisplayTraces } };
                    if (aggregate) aggregate.historyDispatch({ type: 'change', toastMessage: 'Added pane with trace', toastKind: 'moved', command: { slice: 'panes', action, maxGrid } });
                    else paneDispatch(action);
                  }}
                  onTogglePane={(paneId) => {
                    const action = (tracePaneMap[trace.name] ?? []).includes(paneId)
                      ? { type: 'REMOVE_MEMBERSHIP' as const, payload: { traceName: trace.name, paneId } }
                      : { type: 'ADD_MEMBERSHIP' as const, payload: { trace, targetPaneId: paneId, allTraces: allKnownTraces, displayTraces: allDisplayTraces } };
                    if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'panes', action, maxGrid } });
                    else paneDispatch(action);
                  }}
                  traceColor={traceColor}
                  onSelect={() => selectTrace(trace.name)}
                  onAnalyse={() => {
                    selectTrace(trace.name);
                    uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
                    // The panel may only mount now; its button is the menu's anchor.
                    requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new Event('mergen-add-analysis'))));
                  }}
                  onRename={(value) => {
                    if (value.trim() === rowName) return;
                    const label = value.trim() || automaticName;
                    if (label === trace.dn) return;
                    if (trace.kind === 'derived') {
                      const action = { type: 'RENAME_DERIVED' as const, payload: { traceId: trace.id, label } };
                      if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'traces', action } }); else traceDispatch(action);
                    } else if (displayTraceLocation) {
                      const action = { type: 'RENAME_DISPLAY_TRACE' as const, payload: { ...displayTraceLocation, label } };
                      if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'files', action } }); else fileDispatch(action);
                    } else {
                      const action = { type: 'RENAME_RAW_TRACE' as const, payload: { traceId: trace.id, label } };
                      if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'files', action } }); else fileDispatch(action);
                    }
                  }}
                  onRemove={async () => {
                    const markerCount = markers.filter(marker => marker.trace === trace.name).length;
                    if (markerCount > 0 && await ask(removeTraceText(trace.dn, markerCount)) !== 'confirm') return;
                    removeTrace(trace);
                  }}
                  onToggle={() => toggleVisibility(trace.name)}
                  onColorChange={(color) => {
                    const next = { ...traceColors, [trace.name]: color };
                    const action = { type: 'SET' as const, payload: { key: 'traceColors' as const, value: next } };
                    if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'ui', action } }); else uiDispatch(action);
                  }}
                  interpolation={effectiveInterpolation}
                  sincDisabledReason={sincDisabledReason}
                  onInterpolationChange={interpolation => applyInterpolation(interpolation, false)}
                  onApplyInterpolation={interpolation => applyInterpolation(interpolation, true)}
                  compact={compactSidebar}
                  removeLabel={
                    trace.kind === 'derived'
                      ? 'Remove derived trace'
                      : isBackedByDisplayTrace
                        ? 'Hide view'
                        : 'Remove source file'
                  }
                />
              );
            })}</div>)}
            {allTraces.length === 0 && <SidebarEmpty text={EMPTY_TEXT.traces} compact={compactSidebar} />}
          </div>
        </PanelSection>

          <PanelSection 
            title="Markers" 
            count={markers.length}
            actions={[
              {
                label: 'Remove all',
                disabled: !markers.length,
                reason: 'No markers',
                run: () => {
                  const action = { type: 'CLEAR_ALL' as const };
                  if (aggregate) aggregate.historyDispatch(
                    {
                      type: 'change',
                      toastMessage: 'Removed all markers',
                      toastKind: 'delete',
                      command: { slice: 'markers', action }
                    }
                  ); else markerDispatch(action);
                }
              }
            ]}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px', minWidth: 0 }}>
              {markers.map((marker, index) => {
                const trace = allTraces.find((item) => item.name === marker.trace) ?? null;
                const traceIndex = trace ? allTraces.findIndex((item) => item.name === trace.name) : index;
                const traceColor = trace
                  ? resolveTraceColor(trace, Math.max(traceIndex, 0))
                  : 'var(--text)';
                const paneId = tracePaneMap[marker.trace]?.[0] ?? 'pane-1';
                const paneNumber = panes.findIndex(pane => pane.id === paneId) + 1;

                const refMarker = marker.refId ? markers.find(item => item.id === marker.refId) ?? null : null;

                return (
                  <MarkerItem
                    key={`${marker.trace}-${index}`}
                    marker={marker}
                    index={index}
                    trace={trace}
                    traceColor={traceColor}
                    xSpan={getVisibleTraceXSpan(trace)}
                    uiPsFactor={uiPsFactors.get(paneId)}
                    isSelected={selectedMkrIdx === index}
                    isVisible={!!vis[marker.trace]}
                    isRelated={!!hoveredMarkerId && (marker.refId === hoveredMarkerId || markers.some(other => other.id === hoveredMarkerId && other.refId === marker.id))}
                    onHover={(hovered) => setHoveredMarkerId(hovered ? marker.id : null)}
                    paneNumbers={panes.flatMap((pane, index) => (tracePaneMap[marker.trace] ?? []).includes(pane.id) ? [index + 1] : [])}
                    onSelect={() => {
                      uiDispatch({ type: 'SET', payload: { key: 'selectedTraceName', value: null } });
                      refLineDispatch({ type: 'SET_SELECTED', payload: null });
                      markerDispatch({ type: 'SET_SELECTED_IDX', payload: index });
                    }}
                    onRemove={() => changeMarker({ type: 'REMOVE_MARKER', payload: index }, 'Removed marker', 'delete')}
                    onSetRole={label => changeMarker({ type: 'SET_MARKER_ROLE', payload: { idx: index, label } }, 'Set marker role')}
                    compact={compactSidebar}
                    paneNumber={paneNumber}
                    refMarker={refMarker}
                    allMarkers={markers}
                    onUpdateRefIdx={(refIdx) => {
                      changeMarker({
                        type: 'UPDATE_MARKER',
                        payload: {
                          idx: index,
                          updates: { refId: refIdx != null ? markers[refIdx]?.id ?? null : null, type: refIdx != null && markers[refIdx] ? 'delta' : 'normal' },
                        },
                      }, 'Updated marker');
                    }}
                    onUpdateFreq={(freq) => {
                      if (!trace) {
                        return;
                      }
                      const placement = placeMarker(trace, freq);
                      changeMarker({
                        type: 'UPDATE_MARKER',
                        payload: {
                          idx: index,
                          updates: {
                            requestedFreq: placement.requestedFreq,
                            freq: placement.freq,
                            amp: placement.amp,
                            interpolated: placement.interpolated,
                          },
                        },
                      }, 'Updated marker');
                    }}
                  />
                );
              })}
            </div>
            {markers.length === 0 && <SidebarEmpty text={EMPTY_TEXT.markers} />}
          </PanelSection>

          <PanelSection title="Lines" count={refLines.length} actions={[{ label: 'Remove all', disabled: !refLines.length, reason: 'No lines', run: () => {
            const actions = refLines.map(line => ({ slice: 'lines' as const, action: { type: 'REMOVE_LINE' as const, payload: line.id } }));
            if (aggregate) aggregate.historyDispatch({ type: 'change', toastMessage: 'Removed all lines', toastKind: 'delete', command: { slice: 'transaction', actions } });
            else actions.forEach(item => refLineDispatch(item.action));
          } }]}>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px', minWidth: 0 }}>
              {(() => {
                return refLines
                  .map((refLine) => {
                    const intersections = lineCrossings.get(refLine.id) ?? [];
                    return (
                      <LiveLineRow
                        key={refLine.id}
                        refLine={refLine}
                        lit={(hoveredRefLineId ?? selectedRefLineId) === refLine.id}
                        selected={selectedRefLineId === refLine.id}
                        onHover={hovered => refLineDispatch({ type: 'SET_HOVERED', payload: hovered ? refLine.id : null })}
                        intersections={intersections}
                        panes={panes}
                        paneViews={paneViews}
                        entries={allKnownTraces.map(
                          trace => ({
                            trace,
                            paneIds: tracePaneMap[trace.name] ?? [],
                            displayTrace: allDisplayTraces.find(display => display.id === trace.id || display.id === trace.parameters?.['displayTraceId'])
                          })
                        )}
                        onList={() => {
                          markerDispatch({ type: 'SET_SELECTED_IDX', payload: -1 });
                          refLineDispatch({ type: 'SET_SELECTED', payload: refLine.id });
                          onThresholdCrossings?.(refLine.id);
                        }}
                        onSelect={() => {
                          uiDispatch({ type: 'SET', payload: { key: 'selectedTraceName', value: null } });
                          refLineDispatch({ type: 'SET_SELECTED', payload: refLine.id });
                          markerDispatch({ type: 'SET_SELECTED_IDX', payload: -1 });
                        }}
                        changeLine={changeLine}
                        selectedTrace={defaultTraceForPane(allTraces, selectedTraceName, refLine.paneIds[0] ?? activePaneId, tracePaneMap, vis)}
                        xSpan={getVisibleXSpanForPaneId(refLine.paneIds[0] ?? null)}
                      />
                    );
                  });
              })()}
            </div>
            {refLines.length === 0 && <SidebarEmpty text={EMPTY_TEXT.lines} />}
          </PanelSection>
        </>}
    </LeftPanel>
  );
}

function FileTitleRow({
  inDevice, fileName, fileFormat, liveStatus, error, summary, shortSummary, matrixOpen, onMatrix, compact: _compact = false, showSummary, multiTrace,
  signalsOpen, onSignals, allClosed, onRemove, onInfo, warning, onWarning, onReplace, onRename, onEdit, onVisibility
}: {
  /** Shown in a device card: names the data by its contents and has no file badge. */
  inDevice: boolean;
  fileName: string;
  fileFormat?: string;
  liveStatus?: 'live' | 'paused';
  error?: string;
  summary: string;
  /** Short form for the device card, where the sweep range is already in the form above. */
  shortSummary: string;
  matrixOpen?: boolean;
  onMatrix?: () => void;
  compact?: boolean;
  showSummary: boolean;
  multiTrace: boolean;
  signalsOpen: boolean;
  onSignals?: () => void;
  allClosed: boolean;
  onRemove: () => void;
  onInfo: () => void;
  warning?: string;
  onWarning: () => void;
  onReplace?: () => void;
  onRename: (name: string) => void;
  onEdit?: () => void;
  onVisibility: (visible: boolean) => void
}) {
  const [editing, setEditing] = useState(false);
  const extension = fileName.split('.').pop()?.toUpperCase() ?? '';
  const format: FileFormat = fileFormat === 'spectre'
    ? 'PSF'
    : /^S[0-9]+P$/.test(extension)
      ? extension as FileFormat
      : extension === 'CSV' || extension === 'TXT' || extension === 'TSV' || extension === 'DAT'
        || extension === 'BIN' || extension === 'TRC' || extension === 'ISF' || extension === 'WFM'
        || extension === 'WAV' || extension === 'NPY' || extension === 'RAW'
        ? extension as FileFormat
        : /^(?:CF32|FC32|SC16|CS16|CI16|CU8|CS8|CFILE|IQ)$/.test(extension)
          ? 'IQ'
          : /^(?:F32|F64|I32|U32|I24|U24|I16|S16|U16|U8|PCM)$/.test(extension)
            ? 'BIN'
            : 'DAT';
  const actions: SidebarAction[] = [
    { label: 'Info', run: onInfo },
    ...(onReplace ? [{ label: 'Replace file\u2026', run: onReplace }] : []),
    ...(onEdit ? [{ label: 'Import settings\u2026', run: onEdit }] : []),
    { label: 'Rename', run: () => setEditing(true) },
    ...(multiTrace
      ? [
        { label: 'Show all', run: () => onVisibility(true) },
        { label: 'Hide all', run: () => onVisibility(false) }
      ]
      : []),
    { label: inDevice ? 'Remove data\u2026' : 'Remove file\u2026', danger: true, run: onRemove }
  ];
  return <KitFileRow
    headerOnly
    format={inDevice ? undefined : format}
    warning={warning}
    onWarning={onWarning}
    name={inDevice && !editing ? shortSummary : fileName}
    liveStatus={liveStatus}
    title={inDevice ? `${summary}. Moves to Files as ${fileName} when you disconnect.` : `${fileName} \u00b7 ${summary}`}
    state={error ? 'error' : allClosed ? 'closed' : 'ready'}
    errorReason={error}
    summary={showSummary && !inDevice ? summary : undefined}
    matrix={onMatrix ? { open: !!matrixOpen, onToggle: onMatrix } : undefined}
    signals={onSignals ? { open: signalsOpen, onToggle: onSignals } : undefined}
    editingName={editing} onCommitName={value => { setEditing(false); if (value.trim() && value.trim() !== fileName) onRename(value); }} onCancelName={() => setEditing(false)}
    onFix={onEdit ?? onReplace} onMenu={() => {}} onRemove={inDevice ? undefined : onRemove}
    menuControl={<ActionMenu label={inDevice ? 'Data actions' : `Actions for ${fileName}`} title={inDevice ? 'Info, rename or remove this data' : undefined} actions={actions} />} />;
}

function SidebarEmpty({ text, compact = false }: { text: string; compact?: boolean }) {
  return (
    <div
      style={{
        fontSize: 'var(--font-label)',
        lineHeight: 'var(--lh-label)',
        color: 'var(--dim)',
        padding: compact ? '0.25rem 0.15rem' : '0.32rem 0.15rem',
      }}
    >
      {text}
    </div>
  );
}

function MoreViews({ family, view, onChange }: { family: string; view: TouchstoneView; onChange: (view: TouchstoneView) => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const moreViews: TouchstoneView[] = ['VSWR', 'Return loss', 'Group delay'];
  const text = moreViews.includes(view) ? view : 'More';
  return <span ref={ref} className="lp-more-trigger">
    <Popover label="More network views" title="Plot VSWR, return loss or group delay">
      <KitMenu
        label="More network views"
        entries={moreViews.map(
          option => ({
            label: option,
            disabledReason: option !== 'Group delay' && family !== 'S' && family !== 'MM' ? 'S-parameter views only' : undefined,
            onSelect: () => {
              onChange(option);
              ref.current?.querySelector<HTMLButtonElement>('.ui-menu-root > button')?.click();
            }
          })
        )}
      />
    </Popover>
    <span className="lp-more-trigger__face" aria-hidden="true">{text} <CaretDownIcon /></span>
  </span>;
}
function metadataEntryToDisplay(entry: MetadataEntry): string {
  if (typeof entry === 'string') {
    return entry;
  }
  return formatWithUnit(entry.value, entry.unit);
}

function MetadataPanel({ meta, raw, compact: _compact = false, onClose }: { meta: FileMetadata; raw: string; compact?: boolean; onClose: () => void }) {
  const [mode, setMode] = useState<'table' | 'raw'>('table');
  const entries = useMemo(() => Object.entries(meta), [meta]);
  const rawHeader = useMemo(() => {
    const lines = raw.split(/\r?\n/);
    const header: string[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && !/^[!#;%]/.test(trimmed) && /^[+-]?(?:\d|\.\d)/.test(trimmed)) break;
      header.push(line);
    }
    return header.join('\n').trimEnd();
  }, [raw]);

  const fields = entries.map(([key, value]) => ({ key, value: metadataEntryToDisplay(value) }));
  return <Info mode={mode} fields={fields} raw={rawHeader || 'No header fields in this file'} onMode={setMode}
    onCopy={() => void navigator.clipboard.writeText(fields.map(({ key, value }) => `${key}: ${value}`).join('\n'))} onClose={onClose} />;
}
