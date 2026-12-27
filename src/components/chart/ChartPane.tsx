import React, { useMemo, useState, useRef, useEffect, useContext, useCallback } from 'react';
import type { LineChart } from 'recharts';
import { planLastPaneLines, planWorkspacePaneRemoval, useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import type { WorkspaceEngineAction } from '../../stores/aggregate-workspace-store';
import { usePaneState, usePaneDispatch } from '../../stores/pane-store';
import type { PaneAction } from '../../stores/pane-store';
import { useMarkerState, useMarkerDispatch } from '../../stores/marker-store';
import type { MarkerAction, MarkerState } from '../../stores/marker-store';
import { useRefLineCoreState, useRefLineDispatch } from '../../stores/ref-line-store';
import type { RefLineAction, RefLineCoreState } from '../../stores/ref-line-store';
import { usePaneViewPublisher } from '../../stores/pane-view-store';
import { useUiState, useUiDispatch } from '../../stores/ui-store';
import type { UiAction } from '../../stores/ui-store';
import { useTraceState } from '../../stores/trace-store';
import { useFileState } from '../../stores/file-store';
import { useDeviceTriggers, useLivePreviews, useRunningDeviceFiles } from '../../stores/device-store';
import { isTraceFromLiveFiles, rawTraceFileId } from '../../domain/live-traces';
import { paneCapture, previewTrace } from '../../domain/live-preview';
import type { CaptureCursor } from '../../domain/live-preview';
import { useChartHover } from '../../hooks/use-chart-hover';
import { useLegendDodge } from '../../hooks/use-legend-dodge';
import { dragReducer, idleDragState } from '../../domain/chart/drag-state';
import { dragEyeBit } from '../../domain/analysis/eye/bit-lines';
import type { EyeBitDrag } from '../../domain/analysis/eye/bit-lines';
import {
  computeLogMarkerHitTolerance,
  computeMarkerHitTolerance as markerHitToleranceForPlot,
  computeNearestPixelDist as nearestPixelDistForPlot,
  findMarkerAt,
  nearestCurveIndex,
  withinXAxisTolerance,
} from '../../domain/chart/marker-placement';
import { axisValueToPixel, centerXDomain, centerYDomain, dragZoomBox, zoomXByFactor, isBoxZoomGesture, paddedYDomain, panXDomain, pixelToAxisValue, refLineYTolerance, wheelAxisDomain } from '../../domain/chart/plot-coords';
import { buildLiveYRangeKey, nextLiveYRange } from '../../domain/chart/live-y-range';
import type { LiveYRangeState } from '../../domain/chart/live-y-range';
import { chartAxisData, isPhase, logTickLabel, logTicks, logXReason, logYReason, positiveDomain, suggestLog } from '../../domain/chart/axis-scale';
import { chartGainView } from '../../domain/chart/gain-view';
import { ampRangeInX, mergePaneData, paneExtent, plotBuckets } from '../../domain/pane-data';
import { useTheme } from '../../hooks/use-theme';
import { usePaneTraces } from '../../hooks/use-pane-data';
import { usePaneEyeCards } from '../../hooks/use-pane-eye-cards';
import { useTableView } from '../../hooks/use-table-view';
import type { TableView } from '../../hooks/use-table-view';
import { useTraceColors } from '../../hooks/use-trace-colors';
import { useFileImport } from '../../hooks/use-file-import';
import { captureDropTransfer } from '../../hooks/drop-transfer';
import { deriveAxisInfo } from '../../domain/units';
import { polarRadius } from '../../domain/polar';
import { traceBands } from '../../domain/sweep-bands';
import { canRenderInPane, planPaneTypeChange } from '../../domain/pane-placement';
import { paneDisplayState } from '../../domain/pane-display-state';
import { createPaneTypeRegistry, paneTypeOfMode } from '../../domain/pane-type-registry';
import type { PaneTypeDefinition } from '../../types/registry-contract';
import type { TypeChangePlan } from '../panes/PaneTypeMenu';
import type { PickerTileId } from '../panes/PaneTypePicker';
import { ResultsSourceChip } from '../panes/ResultsPaneContainer';
import { ANALYSIS_DRAG_MIME, endAnalysisCardDrag, getActiveAnalysisDrag } from '../panes/results-drag';
import { paneTypeCompatibilityNote, summarizePaneTypeChange } from '../../domain/pane-type-change-summary';
import { formatAdaptiveXAxisValue, formatPerDivision, jitterYAxisQuantity, makeYAxisTickFormatter, traceXAxisFormat, uiPicosecondFactor } from '../../domain/format';
import { placeMarker } from '../../domain/markers';
import { nextLineLabel } from '../../domain/ref-lines';
import { makeNiceTicks, NICE_TICK_COUNT } from '../../domain/trace-math';
import { isEnvelopeTrace } from '../../domain/trace-model';
import { sampleDotsVisible, sampleDotsZoomFactor, visibleSampleCount } from '../../domain/dots-and-symbols';
import { formatCount } from '../../domain/import-wizard';
import { allocateTraceColors } from '../../domain/trace-palette';
import type { TraceColorAssignment, TraceSymbol as SymbolKind } from '../../domain/trace-palette';
import type { HuePalette } from '../../domain/trace-colors';
import { Btn } from '../shared/Btn';
import { ChartHoverLegend } from './ChartHoverLegend';
import { ChartReferenceEdgeTags } from './ChartReferenceEdgeTags';
import { TriggerMarkers } from './TriggerMarkers';
import type { PaneTrigger } from './TriggerMarkers';
import { CloseIcon } from '../shared/Icons';
import { ChartPanePlot } from './ChartPanePlot';
import type { ChartMouseEvent } from './ChartPanePlot';
import { useChartPaneAxes } from './use-chart-pane-axes';
import { useTraceSymbols } from '../../hooks/use-trace-symbols';
import type { ToastInput, ToastKind } from '../../stores/toast-store';
import { useOptionalToast } from '../../stores/toast-store';
import { useAsk } from '../../stores/dialog-store';
import type { Ask } from '../../stores/dialog-store';
import { closePaneText } from '../../domain/confirm-text';
import type { PlotView } from './LinesLayer';
import { lineContextEntries, lineShowInEntries } from '../lines/Lines';
import { Menu as KitMenu } from '../left-panel/Menu';
import { PopoverAt } from '../shared/Controls';
import { LineCrossingsContext } from '../analysis/line-crossings-context';
import { lineShowInChoices, linePaneAxisUnit, paneName } from '../../domain/line-view';
import { EmptyChartPane, panePickerTiles } from './EmptyChartPane';
import { rendererFor } from './pane-renderers';
import { EyePane } from '../panes/EyePane';
import type { EyePaneChrome } from '../panes/EyePane';
import { eyeShading } from '../../domain/analysis/eye/colour-maps';
import type { AnalysisInstance } from '../../types/analysis-instance';
import { shortName } from '../../domain/footer-state';
import { AxisScaleChoices, PaneSettingsPopover } from './PaneSettingsPopover';
import type { PaneAxes } from './PaneSettingsPopover';
import { AxisRangeControls } from './AxisRangeControls';
import { PaneHeader, SamplesIcon } from './PaneHeader';
import type { SamplesState } from './PaneHeader';
import { PaneChartTypeControl } from './PaneChartTypeControl';
import { XLinkChip } from './XLinkChip';
import { fittedXBounds, linkedPeers } from '../../domain/x-link';
import { usePaneImageExport } from './export/export-context';
import { exportTraceName } from '../../domain/export-plot';
import type { ExportView, PaneImageExport } from './export/export-context';
import { DEFAULT_CHART_AXES, DEFAULT_POLAR_SETTINGS, defaultPaneSettings } from '../../types/pane';
import type { ChartAxesSettings, Pane, PaneSettings, PolarSettings, SmithSettings, TableSettings, YDomain } from '../../types/pane';
import type { Marker, ZoomWindow } from '../../types/marker';
import type { RefLine } from '../../types/ref-line';
import type { Trace } from '../../types/trace';
import type { DisplayTrace } from '../../types/display';
import type { ThemeColors } from '../../types/theme';
import type { DropHintInput } from '../../domain/pane-drop-hints';
import type { TableVisibleRange } from '../../domain/table-view';
import { copiesTrace, usePaneDrag } from './use-pane-drag';
import { ContextMenu, MarkerContextMenu, PaneHeaderContextMenu, clickPaneHeader } from './PaneContextMenu';
import { shortcutText } from '../../domain/shortcuts';
import type { MenuPoint } from './PaneContextMenu';
import type { MenuEntry } from '../left-panel/Menu';
import { isApplePlatform, isPanModifier, isZoomXModifier, wheelDelta } from '../../domain/platform-keys';
import { PaneDragOverlay } from './PaneDragOverlay';
import { eyePaneDropHint, planTraceDrop } from '../../domain/pane-drop-hints';
import { eyeDropReason } from '../../domain/pane-placement';

export interface ChartPaneProps {
  paneId: string;
  hideXTicks?: boolean;
  onHeaderClose?: (paneId: string, revision: number) => void;
  /** Image export: render only the plot at a fixed size, with no chrome, interaction or shared side effects. */
  exportView?: ExportView;
}

const CHART_MARGIN_RIGHT = 20;
const CHART_MARGIN_TOP = 10;
const CHART_X_AXIS_HEIGHT = 35; // approximate height for x-axis ticks + label
const ENVELOPE_SAMPLES_TITLE = 'This trace is a display envelope, not measured samples. Re-import with Keep all to see samples.';

const EMPTY_STRING_ARRAY: string[] = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_TRACES: Trace[] = [];
const EMPTY_VIS: Readonly<Record<string, boolean>> = {};
const EMPTY_PANE_MARKERS: readonly { marker: Marker; index: number }[] = [];
const NO_CURSORS: readonly CaptureCursor[] = [];
const NO_TRIGGERS: readonly PaneTrigger[] = [];
const EMPTY_REF_LINES: readonly RefLine[] = [];
const EMPTY_COLOR_MAP: ReadonlyMap<string, string> = new Map();
const EMPTY_SYMBOL_MAP: ReadonlyMap<string, SymbolKind | null> = new Map();
const EMPTY_ASSIGNMENTS: ReadonlyMap<string, TraceColorAssignment> = new Map();

function stabilizeArray<T>(prev: T[], next: T[], same: (a: T, b: T) => boolean, empty: T[]): T[] {
  if (next.length === 0) return empty;
  if (prev.length === next.length && prev.every((item, i) => same(item, next[i] as T))) return prev;
  return next;
}

function stabilizeReadonlyArray<T>(prev: readonly T[], next: readonly T[], same: (a: T, b: T) => boolean, empty: readonly T[]): readonly T[] {
  if (next.length === 0) return empty;
  if (prev.length === next.length && prev.every((item, i) => same(item, next[i] as T))) return prev;
  return next;
}

function stabilizeRecord(prev: Readonly<Record<string, boolean>>, next: Record<string, boolean>): Readonly<Record<string, boolean>> {
  const nextKeys = Object.keys(next);
  if (nextKeys.length === 0) return EMPTY_VIS;
  const prevKeys = Object.keys(prev);
  if (prevKeys.length === nextKeys.length && nextKeys.every(k => Object.prototype.hasOwnProperty.call(prev, k) && prev[k] === next[k])) {
    return prev;
  }
  return next;
}

function stabilizeMap<K, V>(
  prev: ReadonlyMap<K, V>,
  next: Map<K, V>,
  empty: ReadonlyMap<K, V>,
  sameValue?: (a: V, b: V) => boolean,
): ReadonlyMap<K, V> {
  if (next.size === 0) return empty;
  if (!sameValue) {
    if (prev.size === next.size) {
      let allSame = true;
      for (const [k, v] of next) {
        if (!prev.has(k) || prev.get(k) !== v) { allSame = false; break; }
      }
      if (allSame) return prev;
    }
    return next;
  }
  let allSame = prev.size === next.size;
  for (const [k, v] of next) {
    if (!prev.has(k)) {
      allSame = false;
      continue;
    }
    const existing = prev.get(k) as V;
    if (sameValue(existing, v)) {
      next.set(k, existing);
    } else {
      allSame = false;
    }
  }
  return allSame ? prev : next;
}

function sameColorAssignment(a: TraceColorAssignment, b: TraceColorAssignment): boolean {
  return a === b || (a.palette === b.palette && a.index === b.index && a.round === b.round && a.hue === b.hue);
}

function sameRangeHz(
  a: { readonly startHz: number; readonly stopHz: number } | null | undefined,
  b: { readonly startHz: number; readonly stopHz: number } | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.startHz === b.startHz && a.stopHz === b.stopHz;
}

function sameChartAxes(a: ChartAxesSettings | undefined, b: ChartAxesSettings | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.gain === b.gain && a.x === b.x && a.y === b.y && a.phase === b.phase && a.uiDisplay === b.uiDisplay;
}

function samePolarSettings(a: PolarSettings | undefined, b: PolarSettings | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const sameManual = a.manual === b.manual || (
    !!a.manual && !!b.manual
    && a.manual.linearMax === b.manual.linearMax
    && a.manual.dbTop === b.manual.dbTop
    && a.manual.dbRange === b.manual.dbRange
  );
  return (
    a.radius === b.radius
    && a.zero === b.zero
    && a.direction === b.direction
    && sameManual
    && sameRangeHz(a.range, b.range)
  );
}

function sameSmithSettings(a: SmithSettings, b: SmithSettings): boolean {
  if (a === b) return true;
  return (
    sameRangeHz(a.range, b.range)
    && a.outside === b.outside
    && a.grid === b.grid
    && a.labels === b.labels
    && a.direction === b.direction
    && a.readout.length === b.readout.length
    && a.readout.every((item, i) => item === b.readout[i])
  );
}

function sameTableSettings(a: TableSettings | undefined, b: TableSettings | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.range === b.range;
}

function samePaneSettings(a: PaneSettings, b: PaneSettings): boolean {
  if (a === b) return true;
  return (
    sameChartAxes(a.axes, b.axes)
    && a.eye === b.eye
    && samePolarSettings(a.polar, b.polar)
    && sameSmithSettings(a.smith, b.smith)
    && sameTableSettings(a.table, b.table)
    && a.gridMajor === b.gridMajor
    && a.gridMinor === b.gridMinor
    && a.gridMajorThickness === b.gridMajorThickness
    && a.gridMinorThickness === b.gridMinorThickness
    && a.gridMajorOpacity === b.gridMajorOpacity
    && a.gridMinorOpacity === b.gridMinorOpacity
    && a.gridDashStyle === b.gridDashStyle
    && a.showSampleDots === b.showSampleDots
    && a.showMarkers === b.showMarkers
    && a.showReferenceLines === b.showReferenceLines
    && a.showLineLabels === b.showLineLabels
    && a.showMarkerLabels === b.showMarkerLabels
  );
}

function samePane(a: Pane, b: Pane): boolean {
  if (a === b) return true;
  return (
    a.id === b.id
    && a.title === b.title
    && a.renderMode === b.renderMode
    && a.typed === b.typed
    && a.xLinkGroup === b.xLinkGroup
    && (a.resultsSource ?? null) === (b.resultsSource ?? null)
    && samePaneSettings(a.settings, b.settings)
  );
}

function sameTableVisible(a: TableVisibleRange, b: TableVisibleRange): boolean {
  if (a === b) return true;
  if (a.available !== b.available) return false;
  if (!a.available && !b.available) return a.reason === b.reason;
  if (a.available && b.available) {
    if (a.window === b.window) return true;
    if (!a.window || !b.window) return false;
    return a.window.min === b.window.min && a.window.max === b.window.max;
  }
  return false;
}

interface ChartPaneLatest {
  aggregate: ReturnType<typeof useOptionalAggregateWorkspace>;
  revision: number | undefined;
  pane: Pane | undefined;
  panes: readonly Pane[];
  tracePaneMap: Readonly<Record<string, readonly string[]>>;
  allTraces: Trace[];
  allKnownTraces: Trace[];
  allDisplayTraces: readonly DisplayTrace[];
  vis: Readonly<Record<string, boolean>>;
  activePaneId: string | null;
  markers: readonly Marker[];
  armed: MarkerState['armed'];
  refLines: readonly RefLine[];
  refMode: RefLineCoreState['refMode'];
  hoveredRefLineId: number | null;
  selectedTraceName: string | null;
  imageExport: PaneImageExport | null;
  toastShow: ((toast: ToastInput) => void) | undefined;
  paneDispatch: React.Dispatch<PaneAction>;
  markerDispatch: React.Dispatch<MarkerAction>;
  refLineDispatch: React.Dispatch<RefLineAction>;
  uiDispatch: React.Dispatch<UiAction>;
  historyDispatch: React.Dispatch<WorkspaceEngineAction> | undefined;
}

interface ChartPaneInnerProps {
  paneId: string;
  pane: Pane;
  hideXTicksProp: boolean;
  exportView: ExportView | undefined;
  paneDisplayTitle: string;
  onHeaderClose: ChartPaneProps['onHeaderClose'];
  canClose: boolean;
  compactEmpty: boolean;
  isActive: boolean;
  hasAggregate: boolean;
  hasImageExport: boolean;
  currentXZoom: ZoomWindow | null;
  currentYZoom: { min: number; max: number } | null;
  activeTraceName: string | null;
  traceNamesInPane: string[];
  sourceTraces: Trace[];
  eyeCards: readonly AnalysisInstance[];
  paneMembers: Trace[];
  paneVis: Readonly<Record<string, boolean>>;
  hasAnyTraces: boolean;
  linkedFit: { min: number; max: number } | null;
  paneSourceMarkers: readonly { marker: Marker; index: number }[];
  selectedPaneMkrIdx: number;
  paneSourceRefLines: readonly RefLine[];
  litPaneRefLineId: number | null;
  selectedPaneRefLineId: number | null;
  hoveredPaneRefLineType: 'v' | 'h' | null;
  selectedPaneTraceName: string | null;
  paneDropWarning: string | null;
  hasLiveTrace: boolean;
  liveWord: 'live' | 'paused';
  captureCursors: readonly CaptureCursor[];
  triggers: readonly PaneTrigger[];
  huePalette: HuePalette;
  paneColorMap: ReadonlyMap<string, string>;
  paneSymbolMap: ReadonlyMap<string, SymbolKind | null>;
  paneColorAssignments: ReadonlyMap<string, TraceColorAssignment>;
  tableView: TableView | null;
  eyeOwner?: AnalysisInstance;
  eyeSourceName?: string;
  eyeChrome?: EyePaneChrome;
  eyePlot?: React.ReactNode;
  colors: ThemeColors | null;
  ask: Ask;
  importFiles: ReturnType<typeof useFileImport>;
  publishPaneView: (paneId: string, view: { x: readonly [number, number] | null; y: readonly [number, number] | null } | null) => void;
  paneDispatch: React.Dispatch<PaneAction>;
  markerDispatch: React.Dispatch<MarkerAction>;
  refLineDispatch: React.Dispatch<RefLineAction>;
  uiDispatch: React.Dispatch<UiAction>;
  historyDispatch: React.Dispatch<WorkspaceEngineAction>;
  getDropHintInput: () => Omit<DropHintInput, 'drag'>;
  latestRef: React.RefObject<ChartPaneLatest>;
}

const ChartPaneInner = React.memo(function ChartPaneInner({
  paneId, pane, hideXTicksProp, exportView, paneDisplayTitle, onHeaderClose, canClose, compactEmpty, isActive,
  hasAggregate, hasImageExport, currentXZoom, currentYZoom, activeTraceName,
  traceNamesInPane, sourceTraces, eyeCards, paneMembers, paneVis, hasAnyTraces, linkedFit,
  paneSourceMarkers, selectedPaneMkrIdx, paneSourceRefLines, litPaneRefLineId, selectedPaneRefLineId,
  hoveredPaneRefLineType, selectedPaneTraceName, paneDropWarning, hasLiveTrace, liveWord, captureCursors, triggers, huePalette,
  paneColorMap, paneSymbolMap, paneColorAssignments, tableView, eyeOwner, eyeSourceName = 'source trace', eyeChrome, eyePlot, colors, ask, importFiles,
  publishPaneView, paneDispatch, markerDispatch, refLineDispatch, uiDispatch, historyDispatch,
  getDropHintInput, latestRef,
}: ChartPaneInnerProps) {
  const isExport = exportView !== undefined;
  const hideXTicks = hideXTicksProp && !isExport;
  const xAxisHeight = hideXTicks ? 0 : CHART_X_AXIS_HEIGHT;

  const swapPanes = useCallback((source: string) => {
    if (hasAggregate) {
      historyDispatch({ type: 'change', command: { slice: 'layout', action: { type: 'SWAP_PANES', sourcePaneId: source, targetPaneId: paneId } } });
    }
  }, [hasAggregate, historyDispatch, paneId]);

  const drag = usePaneDrag(pane.id, getDropHintInput, swapPanes);
  const eyeDropPreview = useRef<{ state: NonNullable<ChartPaneLatest['aggregate']>['state']; id: string; hint: ReturnType<typeof eyePaneDropHint> } | null>(null);
  useEffect(() => {
    if (!paneDropWarning) return;
    drag.showRefusal(paneDropWarning);
    uiDispatch({ type: 'SET', payload: { key: 'paneAssignmentWarning', value: null } });
  }, [paneDropWarning, uiDispatch]);

  const isSmith = pane.renderMode === 'smith' || pane.renderMode === 'smith-inverted';
  const isPolar = pane.renderMode === 'polar';
  const isEye = pane.renderMode === 'eye';
  const isRadial = isSmith || isPolar;
  const appearance = exportView?.appearance;
  const settings = useMemo(() => ({
    ...defaultPaneSettings(),
    ...pane.settings,
    ...(appearance ? { gridMajor: appearance.grid, showMarkerLabels: appearance.include.markerTags, showReferenceLines: appearance.include.refLines } : {}),
  }), [pane.settings, appearance]);

  // The line layer reports the plot rectangle and the real scale domains: they feed the edge tags here and the rows' "off view" text.
  const [plotView, setPlotView] = useState<PlotView | null>(null);
  const [radialFitRequest, setRadialFitRequest] = useState(0);
  const [fitEpoch, setFitEpoch] = useState(0);
  const liveYRangeRef = useRef<LiveYRangeState | null>(null);
  // Radial panes keep their own viewport.
  useEffect(() => {
    if (!isRadial) return;
    const fit = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const target = (event.detail as { paneId?: string | null } | null)?.paneId;
      if (target === paneId || target === null) setRadialFitRequest(value => value + 1);
    };
    window.addEventListener('mergen-fit-pane', fit);
    return () => window.removeEventListener('mergen-fit-pane', fit);
  }, [isRadial, paneId]);
  const [typeAnchor, setTypeAnchor] = useState<HTMLElement | null>(null);
  const [typeChange, setTypeChange] = useState<{ plan: TypeChangePlan; revision: number | undefined } | null>(null);
  const pendingType = typeChange?.plan ?? null;
  const [settingsAnchor, setSettingsAnchor] = useState<HTMLElement | null>(null);
  // Shown once when Samples is switched on while the points are too dense to draw.
  const [samplesCallout, setSamplesCallout] = useState<HTMLElement | null>(null);
  const [hoveredType, setHoveredType] = useState<PickerTileId | null>(null);
  const [focusedType, setFocusedType] = useState<PickerTileId | null>(null);
  const typeButtonRef = useRef<HTMLButtonElement>(null);
  const typeMenuRef = useRef<HTMLDivElement>(null);
  const settingsMenuRef = useRef<HTMLDivElement>(null);
  const typeTriggerRef = useRef<HTMLElement | null>(null);
  const returnToTileRef = useRef<string | null>(null);
  const paneRootRef = useRef<HTMLDivElement>(null);
  const paneTypes = useMemo(() => createPaneTypeRegistry({
    smithCapability: trace => canRenderInPane(
      {
        trace,
        paneIds: [],
        displayTrace: latestRef.current.allDisplayTraces.find(display => display.id === trace.id || display.id === trace.parameters?.['displayTraceId']),
      },
      { ...pane, renderMode: 'smith' },
    ),
  }), [pane, latestRef]);
  const currentType = paneTypeOfMode(pane.renderMode);
  const RadialRenderer = isRadial ? rendererFor(currentType) : null;
  const TableRenderer = currentType === 'table' ? rendererFor(currentType) : null;
  const ResultsRenderer = currentType === 'results' ? rendererFor(currentType) : null;
  useEffect(() => {
    if (isRadial || isEye || TableRenderer || ResultsRenderer) return;
    const fit = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const target = (event.detail as { paneId?: string | null } | null)?.paneId;
      if (target === paneId || target === null) setFitEpoch(value => value + 1);
    };
    window.addEventListener('mergen-fit-pane', fit);
    return () => window.removeEventListener('mergen-fit-pane', fit);
  }, [isRadial, isEye, TableRenderer, ResultsRenderer, paneId]);
  const tileFromTarget = (target: EventTarget | null): PickerTileId | null => {
    if (!(target instanceof Element)) return null;
    const tile = target.closest('.ptm-tile');
    if (!tile || !typeMenuRef.current?.contains(tile)) return null;
    return panePickerTiles(Object.values(paneTypes)).find(item => item.label === tile.textContent?.trim())?.id ?? null;
  };
  const cancelTypeChange = () => {
    returnToTileRef.current = pendingType?.toLabel ?? null;
    setTypeChange(null);
  };
  const selectPaneType = (type: PaneTypeDefinition, confirmed = false) => {
    if (type.status !== 'available' || type.renderMode === null || (type.id === currentType && pane.typed)) return;
    const mode = type.renderMode;
    const { allKnownTraces, tracePaneMap, allDisplayTraces, panes, revision } = latestRef.current;
    const entries = allKnownTraces.map(trace => ({ trace, paneIds: tracePaneMap[trace.name] ?? [], displayTrace: allDisplayTraces.find(display => display.id === trace.id || display.id === trace.parameters?.['displayTraceId']) }));
    const plan = planPaneTypeChange(panes, entries, paneId, mode);
    if (!plan.ok) return;
    const leaving = entries.filter(entry => entry.paneIds.includes(paneId) && !plan.plan.memberships[entry.trace.name]?.includes(paneId))
      .map(entry => ({ name: entry.trace.name, displayName: entry.trace.dn || entry.trace.name }));
    if (confirmed && revision !== typeChange?.revision && !leaving.length) { cancelTypeChange(); return; }
    if (leaving.length && (!confirmed || revision !== typeChange?.revision)) {
      const summary = summarizePaneTypeChange(plan.plan, leaving, id => paneName(panes, id));
      setTypeChange({ plan: { to: type.id as PickerTileId, toLabel: type.title, ...summary }, revision });
      return;
    }
    const action = { type: 'SET_RENDER_MODE' as const, payload: { paneId, mode, confirmed, ...(confirmed && typeChange?.revision !== undefined ? { expectedRevision: typeChange.revision } : {}) } };
    if (hasAggregate) historyDispatch({ type: 'change', command: { slice: 'panes', action } });
    else paneDispatch({ ...action, payload: { ...action.payload, traces: entries } });
    setTypeChange(null);
    setTypeAnchor(null);
    setSettingsAnchor(null);
    typeTriggerRef.current?.focus({ preventScroll: true });
    typeTriggerRef.current = null;
  };

  useEffect(() => {
    const root = typeAnchor ? typeMenuRef.current : settingsAnchor ? settingsMenuRef.current : null;
    if (!root) return;
    if (!pendingType && returnToTileRef.current) {
      const tiles = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
      const target = tiles.find(tile => tile.textContent?.trim() === returnToTileRef.current) ?? tiles[0];
      returnToTileRef.current = null;
      target?.focus({ preventScroll: true });
      return;
    }
    const target = pendingType ? root.querySelector<HTMLButtonElement>('.ptm-actions .ui-btn--solid') : typeAnchor ? root.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]') : null;
    target?.focus({ preventScroll: true });
  }, [typeAnchor, settingsAnchor, pendingType]);

  const displayState = paneDisplayState(pane, traceNamesInPane.length);

  // Panes in one X link group hold the same zoom; the store applies a zoom to the whole group.
  const configuredAxes = settings.axes ?? DEFAULT_CHART_AXES;
  const gain = useMemo(() => chartGainView(paneMembers, !isRadial && !TableRenderer ? configuredAxes.gain : undefined),
    [paneMembers, isRadial, TableRenderer, configuredAxes.gain]);
  const gainConverted = gain.traces !== paneMembers;
  const paneTraces = useMemo(() => gainConverted ? gain.traces.filter(trace => paneVis[trace.name]) : sourceTraces,
    [gainConverted, gain.traces, paneVis, sourceTraces]);
  const allEnvelopes = paneTraces.length > 0 && paneTraces.every(isEnvelopeTrace);
  // What the traces span in the visible range, without building a row per sample.
  const zoomLeft = currentXZoom?.left, zoomRight = currentXZoom?.right;
  const extent = useMemo(() => paneExtent(paneTraces, zoomLeft === undefined || zoomRight === undefined ? null : { left: zoomLeft, right: zoomRight }),
    [paneTraces, zoomLeft, zoomRight]);
  const xReason = useMemo(() => logXReason(paneTraces), [paneTraces]);
  const yReason = useMemo(() => logYReason(gain.traces), [gain.traces]);
  const xScale = xReason ? 'linear' : configuredAxes.x;
  const yScale = yReason ? 'linear' : configuredAxes.y;
  const axisSettings = useMemo(() => ({ ...configuredAxes, x: xScale, y: yScale }), [configuredAxes, xScale, yScale]);
  // Drawing only: the plot gets about one pair of points (min and max) per pixel column. Everything that measures reads the full traces.
  const buckets = plotBuckets(plotView?.plot.width);
  const { displayTraces, byTrace, omitted, logYFit } = useMemo(
    () => chartAxisData(paneTraces, { x: xScale, y: yScale, phase: configuredAxes.phase },
      zoomLeft === undefined || zoomRight === undefined ? null : { left: zoomLeft, right: zoomRight }, buckets),
    [paneTraces, xScale, yScale, configuredAxes.phase, zoomLeft, zoomRight, buckets],
  );
  const displayPlotData = useMemo(
    () => mergePaneData(displayTraces, zoomLeft === undefined || zoomRight === undefined ? null : { left: zoomLeft, right: zoomRight }, true, { buckets }),
    [displayTraces, zoomLeft, zoomRight, buckets],
  );
  const shownCount = TableRenderer && tableView ? tableView.traces.length : paneTraces.length;

  const activePaneTrace = useMemo(() => {
    return paneTraces.find(trace => trace.name === activeTraceName)
      ?? paneTraces.find(trace => trace.name === selectedPaneTraceName)
      ?? paneTraces[0]
      ?? null;
  }, [activeTraceName, paneTraces, selectedPaneTraceName]);
  const uiPsFactor = useMemo(() => uiPicosecondFactor(paneMembers), [paneMembers]);
  const xFormat = useMemo(() => traceXAxisFormat(activePaneTrace, configuredAxes.uiDisplay === 'ps' ? uiPsFactor : undefined),
    [activePaneTrace, configuredAxes.uiDisplay, uiPsFactor]);

  const xDiv = useMemo(() => {
    let lo = Infinity, hi = -Infinity;
    for (const t of paneTraces) {
      const first = t.data[0]?.freq, last = t.data[t.data.length - 1]?.freq;
      if (Number.isFinite(first)) lo = Math.min(lo, first as number);
      if (Number.isFinite(last)) hi = Math.max(hi, last as number);
    }
    const defaultXDomain = linkedFit ?? (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? { min: lo, max: hi } : null);
    const dom = currentXZoom ? { min: currentXZoom.left, max: currentXZoom.right } : defaultXDomain;
    const ticks = makeNiceTicks(dom, NICE_TICK_COUNT);
    if (!ticks || ticks.length < 2) return '—';
    const first = ticks[0], second = ticks[1];
    if (first === undefined || second === undefined) return '—';
    if (xFormat.psFactor || xFormat.unit === 'UI') {
      const step = second - first;
      return `${formatAdaptiveXAxisValue(step, step, xFormat)}/div`;
    }
    return formatPerDivision(second - first);
  }, [paneTraces, currentXZoom, linkedFit, xFormat]);

  const hasRows = extent !== null;
  const axisInfo = useMemo(() => deriveAxisInfo(gain.traces, paneVis, selectedPaneTraceName, null, hasRows),
    [gain.traces, paneVis, selectedPaneTraceName, hasRows]);

  const yZoom = currentYZoom;
  const yAxisUnit = axisInfo.yUnit || activePaneTrace?.units.y || null;
  const yPicosecondFactor = jitterYAxisQuantity(activePaneTrace) ? 1e-12 : undefined;

  const totalVisiblePoints = useMemo(() => {
    if (yScale !== 'log') return 0;
    return displayTraces.reduce((sum, trace) => {
      if (zoomLeft === undefined || zoomRight === undefined) {
        return sum + trace.data.length;
      }
      let count = 0;
      for (const point of trace.data) {
        if (point.freq >= zoomLeft && point.freq <= zoomRight) {
          count += 1;
        }
      }
      return sum + count;
    }, 0);
  }, [yScale, displayTraces, zoomLeft, zoomRight]);

  const currentAutoYDomain = useMemo((): YDomain | null => {
    if (yScale === 'log') {
      return extent !== null && logYFit.min > 0 && logYFit.max >= logYFit.min && omitted < totalVisiblePoints
        ? logYFit
        : null;
    }
    return extent?.y ? paddedYDomain(extent.y.min, extent.y.max, 0.05, yPicosecondFactor ?? 1) : null;
  }, [yScale, extent, logYFit, omitted, totalVisiblePoints, yPicosecondFactor]);

  const heldLiveYDomain = useMemo((): YDomain | null => {
    const active = !exportView && !isRadial && !isEye && !TableRenderer && !ResultsRenderer && hasLiveTrace;
    const xZoom = zoomLeft === undefined || zoomRight === undefined ? null : { left: zoomLeft, right: zoomRight };
    const key = buildLiveYRangeKey({
      traceIds: paneTraces.map(trace => trace.id),
      yUnit: yAxisUnit ?? '',
      yScale,
      phaseMode: configuredAxes.phase,
      xZoom,
      fitEpoch,
    });
    const next = nextLiveYRange(liveYRangeRef.current, {
      active,
      key,
      current: currentAutoYDomain,
      scale: yScale,
    });
    liveYRangeRef.current = next;
    return next?.domain ?? null;
  }, [
    exportView,
    isRadial,
    isEye,
    TableRenderer,
    ResultsRenderer,
    hasLiveTrace,
    paneTraces,
    yAxisUnit,
    yScale,
    configuredAxes.phase,
    zoomLeft,
    zoomRight,
    fitEpoch,
    currentAutoYDomain,
  ]);

  const yDiv = useMemo(() => {
    const fullY = paneExtent(paneTraces, null)?.y;
    const lo = fullY?.min ?? Infinity, hi = fullY?.max ?? -Infinity;
    const defaultYDomain = Number.isFinite(lo) && Number.isFinite(hi) && hi > lo
      ? { min: lo - (hi - lo) * 0.05, max: hi + (hi - lo) * 0.05 }
      : null;
    const dom = currentYZoom ?? heldLiveYDomain ?? defaultYDomain;
    const ticks = makeNiceTicks(dom, NICE_TICK_COUNT);
    if (!ticks || ticks.length < 2) return '—';
    const first = ticks[0], second = ticks[1];
    if (first === undefined || second === undefined) return '—';
    return formatPerDivision(second - first, paneTraces[0]?.units.y);
  }, [paneTraces, currentYZoom, heldLiveYDomain]);

  const paneMarkers = useMemo(() => {
    if (paneSourceMarkers.length === 0) return EMPTY_PANE_MARKERS;
    if (!gainConverted) return paneSourceMarkers;
    return paneSourceMarkers.map(({ marker, index }) => {
      const displayed = gain.traces.find(trace => trace.name === marker.trace);
      return { marker: displayed ? { ...marker, amp: placeMarker(displayed, marker.freq).amp } : marker, index };
    });
  }, [paneSourceMarkers, gainConverted, gain.traces]);

  // Stable between renders: a hover re-renders this pane on every mouse move, and everything that depends on the Y domain would rerun.
  const yDomain = useMemo((): [number, number] | ['auto', 'auto'] => {
    if (yScale === 'log') {
      if (yZoom && yZoom.min > 0) return [yZoom.min, yZoom.max];
      if (heldLiveYDomain && heldLiveYDomain.min > 0) return [heldLiveYDomain.min, heldLiveYDomain.max];
      return [logYFit.min, logYFit.max];
    }
    if (yZoom) return [yZoom.min, yZoom.max];
    if (heldLiveYDomain) return [heldLiveYDomain.min, heldLiveYDomain.max];
    // Recharts fits a flat zero trace in whole units, so use ps-sized padding here.
    const y = extent?.y;
    if (yPicosecondFactor && y && y.min === y.max) {
      const fit = paddedYDomain(y.min, y.max, 0.05, yPicosecondFactor);
      if (fit) return [fit.min, fit.max];
    }
    return ['auto', 'auto'];
  }, [yScale, yZoom, heldLiveYDomain, logYFit, extent?.y, yPicosecondFactor]);
  const visibleXSpan = currentXZoom
    ? Math.max(currentXZoom.right - currentXZoom.left, 1e-12)
    : Math.max((extent?.xMax ?? 0) - (extent?.xMin ?? 0), 1e-12);

  const paneRefLines = useMemo(() => {
    if (paneSourceRefLines.length === 0) return EMPTY_REF_LINES;
    if (!gainConverted) return paneSourceRefLines;
    return paneSourceRefLines
      .map(line => line.type === 'h' ? { ...line, value: gain.toDisplay(line.value) } : line)
      .filter(line => Number.isFinite(line.value));
  }, [paneSourceRefLines, gainConverted, gain.toDisplay]);

  const paneVLines = useMemo(() => paneRefLines.filter(l => l.type === 'v'), [paneRefLines]);
  const paneHLines = useMemo(() => paneRefLines.filter(l => l.type === 'h'), [paneRefLines]);

  const vDeltaPairs = useMemo(() => {
    const pairs: [typeof paneVLines[0], typeof paneVLines[0]][] = [];
    const seen = new Set<string>();
    for (const line of paneVLines) {
      if (line.deltaPartnerId == null) continue;
      const partner = paneVLines.find(l => l.id === line.deltaPartnerId);
      if (!partner) continue;
      const key = `${Math.min(line.id, partner.id)}-${Math.max(line.id, partner.id)}`;
      if (!seen.has(key)) { seen.add(key); pairs.push([line, partner]); }
    }
    return pairs;
  }, [paneVLines]);

  const hDeltaPairs = useMemo(() => {
    const pairs: [typeof paneHLines[0], typeof paneHLines[0]][] = [];
    const seen = new Set<string>();
    for (const line of paneHLines) {
      if (line.deltaPartnerId == null) continue;
      const partner = paneHLines.find(l => l.id === line.deltaPartnerId);
      if (!partner) continue;
      const key = `${Math.min(line.id, partner.id)}-${Math.max(line.id, partner.id)}`;
      if (!seen.has(key)) { seen.add(key); pairs.push([line, partner]); }
    }
    return pairs;
  }, [paneHLines]);

  const xDomain = useMemo(() => {
    const min = currentXZoom?.left ?? linkedFit?.min ?? extent?.xMin ?? null;
    const max = currentXZoom?.right ?? linkedFit?.max ?? extent?.xMax ?? null;
    if (xScale === 'log') {
      const first = Math.min(...paneTraces.map(trace => trace.data[0]?.freq ?? Infinity));
      return positiveDomain(min && min > 0 ? min : first, max ?? first) ?? { min: 1, max: 10 };
    }
    if (min == null || max == null || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
      return null;
    }
    return { min, max };
  }, [currentXZoom, linkedFit, extent, paneTraces, xScale]);
  const [axisMenu, setAxisMenu] = useState<{ axis: 'x' | 'y'; at: { x: number; y: number } } | null>(null);
  const [scaleAnchor, setScaleAnchor] = useState<HTMLElement | null>(null);

  // Right-click menu on a line (kit lineContextEntries; "Show in" opens the checklist as a second menu).
  const [contextMenu, setContextMenu] = useState<{ kind: 'plot' | 'header'; at: MenuPoint } | { kind: 'marker'; at: MenuPoint; index: number } | null>(null);
  const rightPress = useRef<{ x: number; y: number; up: boolean; moved: boolean; wanted: boolean } | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const [lineMenu, setLineMenu] = useState<{ lineId: number; at: { x: number; y: number }; mode: 'main' | 'showin' } | null>(null);
  const { listCrossings } = useContext(LineCrossingsContext);
  const changeLine = (action: Parameters<typeof refLineDispatch>[0], message: string, toastKind?: ToastKind) => {
    if (hasAggregate) historyDispatch({ type: 'change', ...(toastKind ? { toastMessage: message, toastKind } : {}), command: { slice: 'lines', action } });
    else refLineDispatch(action);
  };
  const [pointerDrag, dispatchPointerDrag] = React.useReducer(dragReducer, idleDragState);
  const zoomDrag = 'zoom' in pointerDrag ? pointerDrag.zoom : undefined;
  const panDrag = 'pan' in pointerDrag ? pointerDrag.pan : undefined;
  const zoomDragActive = zoomDrag !== undefined;
  const dragStart = zoomDrag?.start ?? null;
  const dragCurrent = zoomDrag?.current ?? null;
  const dragStartY = zoomDrag?.startY ?? null;
  const dragCurrentY = zoomDrag?.currentY ?? null;
  const dragStartClientY = zoomDrag?.startClientY;
  const dragCurrentClientY = zoomDrag?.currentClientY;
  const dragBoxY: readonly [number, number] | null = zoomDrag
    && dragStartY !== null && dragCurrentY !== null && dragStartY !== dragCurrentY
    && isBoxZoomGesture(dragStartClientY, dragCurrentClientY)
    ? [dragStartY, dragCurrentY]
    : null;
  const panStartZoom = panDrag?.startZoom ?? null;
  const panStartClientX = panDrag?.startClientX ?? null;
  const draggingMarkerIdx = 'marker' in pointerDrag ? pointerDrag.marker ?? null : null;
  const draggingRefLineId = 'line' in pointerDrag ? pointerDrag.line ?? null : null;
  const draggingEyeBit = pointerDrag.kind === 'eye-bit' ? pointerDrag.eyeBit : null;
  const startEyeBitDrag = useCallback((eyeBit: EyeBitDrag) => {
    if (!hasAggregate || pointerDrag.kind !== 'idle') return false;
    historyDispatch({ type: 'begin-gesture' });
    dispatchPointerDrag({ type: 'start-eye-bit', eyeBit });
    return true;
  }, [hasAggregate, pointerDrag.kind, historyDispatch]);
  const chartAreaRef = React.useRef<HTMLDivElement | null>(null);
  const [plotHeight, setPlotHeight] = useState(0);
  const [paneDragOver, setPaneDragOver] = useState(false);
  const hasChart = !isRadial && traceNamesInPane.length > 0 && extent !== null;
  useEffect(() => {
    const el = chartAreaRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const height = Math.max(0, entry.contentRect.height - CHART_MARGIN_TOP - xAxisHeight - 10);
      setPlotHeight(current => current === height ? current : height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasChart, xAxisHeight]);
  useEffect(() => {
    const clear = () => setPaneDragOver(false);
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear, true);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear, true);
    };
  }, []);
  const lastPointerClientXRef = React.useRef<number | null>(null);
  const lastPointerClientYRef = React.useRef<number | null>(null);
  const lastPointerButtonRef = React.useRef<number | null>(null);
  const middlePress = useRef<{ y: number; moved: boolean } | null>(null);
  /** The press in flight pans, zooms to a box or opens the menu, so the chart's own press handler must ignore it. */
  const lastCtrlPanRef = React.useRef(false);
  const yAxisMapRef = React.useRef<Record<string, unknown> | null>(null);
  const lineChartRef = React.useRef<React.ComponentRef<typeof LineChart>>(null);
  const latestPaneTracesRef = React.useRef(paneTraces);
  latestPaneTracesRef.current = paneTraces;

  const finishPointerDrag = React.useCallback((type: 'release' | 'cancel') => {
    dispatchPointerDrag({ type });
    lastPointerClientXRef.current = null;
    lastPointerClientYRef.current = null;
    lastPointerButtonRef.current = null;
    middlePress.current = null;
  }, []);

  const paneDataBounds = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const trace of paneTraces) {
      const first = trace.data[0]?.freq;
      const last = trace.data[trace.data.length - 1]?.freq;
      if (Number.isFinite(first)) min = Math.min(min, first as number);
      if (Number.isFinite(last)) max = Math.max(max, last as number);
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
      return null;
    }
    return { min, max };
  }, [paneTraces]);

  // Visible Y range: the zoom window, or the data extremes when Recharts auto-scales.
  const yValueRange = useMemo((): { min: number; max: number } | null => {
    if (Array.isArray(yDomain) && yDomain[0] !== 'auto') {
      return { min: yDomain[0], max: yDomain[1] };
    }
    return extent?.y ?? null;
  }, [extent, yDomain]);

  const formatYTick = useMemo(
    () => yScale === 'log' ? (value: number) => logTickLabel(value, activePaneTrace?.units.y)
      : makeYAxisTickFormatter(yValueRange, activePaneTrace?.units.y, yPicosecondFactor),
    [activePaneTrace?.units.y, yScale, yValueRange, yPicosecondFactor],
  );
  const logYTicks = useMemo(() => yScale === 'log' && yValueRange
    ? logTicks(yValueRange).filter(tick => tick.label).map(tick => tick.value) : undefined, [yScale, yValueRange]);

  const yAxisWidthRef = useRef<{ key: string; width: number } | null>(null);
  // A grow-only width stops the plot from shifting during pan/zoom.
  // Y axis width follows the longest tick label so ticks never run into the rotated axis title.
  // The pointer math below must use the same width, or clicks/zoom/markers land off by the difference.
  const yAxisWidth = useMemo(() => {
    const niceTicks = logYTicks ?? makeNiceTicks(yValueRange, NICE_TICK_COUNT) ?? [];
    const autoDomainTicks: number[] = [];
    if (!logYTicks && niceTicks.length >= 2) {
      const first = niceTicks[0];
      const second = niceTicks[1];
      const last = niceTicks[niceTicks.length - 1];
      if (first !== undefined && second !== undefined && last !== undefined) {
        const step = second - first;
        // Recharts' auto domain rounds out to these values, so measure them too.
        autoDomainTicks.push(first - step, last + step);
      }
    }
    // Raw range edges are not drawn as labels.
    const ticks = niceTicks.length > 0 ? [...niceTicks, ...autoDomainTicks] : yValueRange ? [yValueRange.min, yValueRange.max] : [];
    const maxChars = Math.max(0, ...ticks.map((tick) => formatYTick(tick).length));
    // Allow for the wider digits in scientific notation at the largest label size.
    const charWidth = logYTicks ? 9 : 7;
    const measuredWidth = Math.min(110, Math.max(56, 26 + maxChars * charWidth));
    const key = `${traceNamesInPane.join('|')}|${activePaneTrace?.units.y ?? ''}`;
    const previous = yAxisWidthRef.current;
    const width = previous?.key === key ? Math.max(previous.width, measuredWidth) : measuredWidth;
    yAxisWidthRef.current = { key, width };
    return width;
  }, [activePaneTrace?.units.y, formatYTick, logYTicks, traceNamesInPane, yValueRange]);
  // The pane's real plot rectangle in client pixels (reported by the lines layer), so the cursor maps to axis values exactly.
  const plotGeometry = (): { svgLeft: number; svgTop: number; plot: PlotView['plot'] } | null => {
    const svg = chartAreaRef.current?.querySelector('svg.recharts-surface');
    if (!svg || !plotView || plotView.plot.width <= 0 || plotView.plot.height <= 0) return null;
    const rect = svg.getBoundingClientRect();
    return { svgLeft: rect.left, svgTop: rect.top, plot: plotView.plot };
  };

  const resolveClientFreq = React.useCallback((
    clientX: number,
    domainOverride?: { left: number; right: number } | null,
  ): number | null => {
    const chartEl = chartAreaRef.current;
    const geometry = plotGeometry();
    const domainLeft = domainOverride?.left ?? (geometry ? plotView?.x?.[0] : undefined) ?? currentXZoom?.left ?? extent?.xMin ?? null;
    const domainRight = domainOverride?.right ?? (geometry ? plotView?.x?.[1] : undefined) ?? currentXZoom?.right ?? extent?.xMax ?? null;
    if (!chartEl || domainLeft == null || domainRight == null || domainRight <= domainLeft) return null;
    if (geometry) {
      const { left, width } = geometry.plot;
      return pixelToAxisValue(clientX - geometry.svgLeft, left, width, domainLeft, domainRight, false, xScale);
    }
    const rect = chartEl.getBoundingClientRect();
    const plotWidth = rect.width - yAxisWidth - CHART_MARGIN_RIGHT;
    return pixelToAxisValue(clientX - rect.left, yAxisWidth, plotWidth, domainLeft, domainRight, false, xScale);
  }, [plotView, currentXZoom, extent, xScale, yAxisWidth]);

  const resolveBaseYDomain = React.useCallback((): { min: number; max: number } | null => {
    if (Array.isArray(yDomain) && yDomain[0] !== 'auto') {
      return { min: yDomain[0], max: yDomain[1] };
    }
    return extent?.y ? paddedYDomain(extent.y.min, extent.y.max, 0.05) : null;
  }, [extent, yDomain]);

  const drawnYDomain = plotView?.y ? { min: plotView.y[0], max: plotView.y[1] } : null;
  const handlePlotView = React.useCallback((view: PlotView) => {
    setPlotView(prev => prev && prev.x?.[0] === view.x?.[0] && prev.x?.[1] === view.x?.[1] && prev.y?.[0] === view.y?.[0] && prev.y?.[1] === view.y?.[1]
      && prev.plot.left === view.plot.left && prev.plot.top === view.plot.top && prev.plot.width === view.plot.width && prev.plot.height === view.plot.height ? prev : view);
    if (!isExport) publishPaneView(paneId, { x: view.x, y: view.y });
  }, [publishPaneView, paneId, isExport]);
  useEffect(() => isExport ? undefined : () => publishPaneView(paneId, null), [publishPaneView, paneId, isExport]);

  const computeRefLineYTolerance = (): number => {
    const chartEl = chartAreaRef.current;
    if (!chartEl) return 0;
    const geometry = plotGeometry();
    const domain = (geometry && drawnYDomain) ?? resolveBaseYDomain();
    const height = geometry?.plot.height ?? chartEl.getBoundingClientRect().height - CHART_MARGIN_TOP - xAxisHeight;
    return domain ? refLineYTolerance(domain, height) : 0;
  };

  const resolveClientAmp = React.useCallback((clientY: number, overshootFraction = 0): number | null => {
    const chartEl = chartAreaRef.current;
    if (!chartEl) return null;
    const geometry = plotGeometry();
    const baseDomain = (geometry && drawnYDomain) ?? resolveBaseYDomain();
    if (!baseDomain) return null;
    const range = overshootFraction > 0 && yScale === 'linear' ? paddedYDomain(baseDomain.min, baseDomain.max, overshootFraction, 0) : baseDomain;
    if (!range) return null;
    const { min: yMin, max: yMax } = range;
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || yMax <= yMin) return null;
    if (geometry) {
      const { top, height } = geometry.plot;
      return pixelToAxisValue(clientY - geometry.svgTop, top, height, yMin, yMax, true, yScale);
    }
    const rect = chartEl.getBoundingClientRect();
    const plotHeight = rect.height - CHART_MARGIN_TOP - xAxisHeight;
    return pixelToAxisValue(clientY - rect.top, CHART_MARGIN_TOP, plotHeight, yMin, yMax, true, yScale);
  }, [plotView, drawnYDomain, resolveBaseYDomain, yScale, xAxisHeight]);

  const resolveEventAmp = (e: ChartMouseEvent | undefined): number | null => {
    if (!e) return null;
    if (e.yAxisMap) yAxisMapRef.current = e.yAxisMap;
    const instanceYMap = lineChartRef.current?.state?.yAxisMap;
    if (instanceYMap && !yAxisMapRef.current) yAxisMapRef.current = instanceYMap;
    const clientY = e.nativeEvent?.clientY ?? lastPointerClientYRef.current;
    if (clientY == null) return null;

    // Explicit yDomain (manual zoom): resolveClientAmp is exact — use it directly.
    if (Array.isArray(yDomain) && yDomain[0] !== 'auto') {
      return resolveClientAmp(clientY);
    }

    // Auto-scale: Recharts' nice-tick domain differs from our 5%-padded estimate,
    // so use scale.invert from the D3 scale which knows the actual rendered domain.
    const yMap = e.yAxisMap ?? yAxisMapRef.current ?? instanceYMap;
    if (yMap && chartAreaRef.current) {
      const yEntry = Object.values(yMap)[0] as { readonly scale?: { readonly invert?: unknown } } | undefined;
      const scale = yEntry?.scale;
      if (typeof scale?.invert === 'function') {
        const svgEl = chartAreaRef.current.querySelector('svg');
        const svgRect = svgEl?.getBoundingClientRect();
        if (svgRect) {
          const val: unknown = scale.invert(clientY - svgRect.top);
          if (typeof val === 'number' && Number.isFinite(val)) return val;
        }
      }
    }

    return resolveClientAmp(clientY);
  };

  const resolveEventFreq = (e: ChartMouseEvent | undefined, preferPointer = false): number | null => {
    if (!e) return null;

    const pointerFreq = (() => {
      if (typeof e.nativeEvent?.clientX === 'number' && Number.isFinite(e.nativeEvent.clientX)) {
        return resolveClientFreq(e.nativeEvent.clientX);
      }
      if (lastPointerClientXRef.current != null) {
        return resolveClientFreq(lastPointerClientXRef.current);
      }
      return null;
    })();
    if ((preferPointer || xScale === 'log') && pointerFreq != null) return pointerFreq;

    const xAxisEntry = e.xAxisMap ? Object.values(e.xAxisMap)[0] : null;
    const scale = xAxisEntry && typeof xAxisEntry === 'object' ? (xAxisEntry as { readonly scale?: unknown }).scale : undefined;
    const invert = scale && (typeof scale === 'function' || typeof scale === 'object')
      ? (scale as { readonly invert?: unknown }).invert
      : undefined;
    if (typeof invert === 'function' && typeof e.chartX === 'number' && Number.isFinite(e.chartX)) {
      const direct = invert(e.chartX);
      if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
    }
    if (typeof e.xValue === 'number' && Number.isFinite(e.xValue)) return e.xValue;
    if (
      typeof e.chartX === 'number' && Number.isFinite(e.chartX)
      && typeof e.offset?.left === 'number' && Number.isFinite(e.offset.left)
      && typeof e.offset?.width === 'number' && Number.isFinite(e.offset.width)
    ) {
      const domainLeft = currentXZoom?.left ?? extent?.xMin ?? null;
      const domainRight = currentXZoom?.right ?? extent?.xMax ?? null;
      if (domainLeft != null && domainRight != null && domainRight > domainLeft && e.offset.width > 0) {
        return pixelToAxisValue(e.chartX, e.offset.left, e.offset.width, domainLeft, domainRight, false, xScale);
      }
    }
    if (e.activeLabel != null) {
      const fallback = Number(e.activeLabel);
      if (Number.isFinite(fallback)) return fallback;
    }
    return pointerFreq;
  };

  const resolveTraceColor = useCallback((traceName: string): string => {
    return paneColorMap.get(traceName) ?? 'var(--accent)';
  }, [paneColorMap]);

  const traceSymbol = useCallback((id: string): SymbolKind | null => {
    return paneSymbolMap.get(id) ?? null;
  }, [paneSymbolMap]);

  const { hoverFreq, hoverRows, crosshairX, paneXUnit, updateHover, clearHover } = useChartHover({
    paneId, paneTraces, activeTrace: activePaneTrace, visibleXSpan, resolveTraceColor, isExport, isSmith: isRadial, subscribeGhost: false, xFormat,
  });

  // The hover legend steps aside for the cursor and the hover dots (see domain/chart/legend-placement.ts).
  const paneTraceNames = useMemo(() => paneTraces.map(trace => trace.name), [paneTraces]);
  const legendDodge = useLegendDodge({ containerRef: chartAreaRef, rows: displayPlotData, xKey: 'fs', yKeys: paneTraceNames, plotView, active: hoverFreq !== null });

  // The pointer in SVG pixels, with the scales that place axis values there. Null until the plot has been measured.
  const pointerProjection = (clientX: number | null | undefined, clientY: number | null | undefined) => {
    const geometry = plotGeometry();
    if (!geometry || !plotView?.x || !plotView.y || clientX == null || clientY == null) return null;
    const { left, top, width, height } = geometry.plot;
    const [xMin, xMax] = plotView.x;
    const [yMin, yMax] = plotView.y;
    return {
      pointer: { x: clientX - geometry.svgLeft, y: clientY - geometry.svgTop },
      view: { top, bottom: top + height },
      toX: (value: number) => axisValueToPixel(value, left, width, xMin, xMax, false, xScale),
      toY: (value: number) => axisValueToPixel(value, top, height, yMin, yMax, true, yScale),
    };
  };

  const markerAtPointer = (clientX: number | null | undefined, clientY: number | null | undefined) => {
    const projection = pointerProjection(clientX, clientY);
    if (!projection) return undefined;
    return findMarkerAt(paneMarkers.map(({ marker, index }) => {
      // An unwrapped phase trace draws its markers on the unwrapped curve.
      const unwrapped = configuredAxes.phase === 'unwrapped' ? displayTraces.find(trace => trace.name === marker.trace) : undefined;
      const x = projection.toX(marker.freq);
      const y = projection.toY(unwrapped ? placeMarker(unwrapped, marker.freq).amp : marker.amp);
      const tag = `${marker.type === 'delta' ? 'DM' : 'M'}${index + 1} ${formatAdaptiveXAxisValue(marker.freq, visibleXSpan, xFormat)}${marker.interpolated ? ' (interp)' : ''}`;
      return { index, centre: x === null || y === null ? null : { x, y }, tag: settings.showMarkerLabels ? tag : null };
    }), projection.pointer);
  };

  // The trace a new marker goes on: the curve nearest to the pointer, among the traces of this pane.
  const resolvePlacementTrace = (clientX: number | null | undefined, clientY: number | null | undefined) => {
    const { selectedTraceName } = latestRef.current;
    const preferredTraceName = selectedTraceName || activeTraceName;
    const projection = pointerProjection(clientX, clientY);
    if (projection) {
      const index = nearestCurveIndex(
        paneTraces.map(trace => ({ bands: traceBands(displayTraces.find(item => item.name === trace.name) ?? trace) })),
        projection.pointer, projection.toX, projection.toY, projection.view,
        paneTraces.findIndex(trace => trace.name === preferredTraceName),
      );
      if (index !== null) return paneTraces[index] ?? null;
    }

    // No curve is in view, or the plot has not been measured yet: use the selected or active trace of this pane.
    return paneTraces.find((trace) => trace.name === preferredTraceName) ?? paneTraces[0] ?? null;
  };

  const computeNearestPixelDist = React.useCallback((trace: typeof paneTraces[0], targetFreq: number): number => {
    const el = chartAreaRef.current;
    if (!el) return Infinity;
    const domainLeft = xDomain?.min ?? 0;
    const domainRight = xDomain?.max ?? 1;
    const plotWidth = el.getBoundingClientRect().width - yAxisWidth - CHART_MARGIN_RIGHT;
    return nearestPixelDistForPlot(trace.data, targetFreq, domainLeft, domainRight, plotWidth, xScale);
  }, [xDomain, xScale, yAxisWidth]);

  const addLineHere = (type: 'v' | 'h', value: number) => {
    const id = Date.now();
    refLineDispatch({ type: 'ADD_LINE', payload: { id, type, value, paneIds: [paneId], label: nextLineLabel(type, latestRef.current.refLines) } });
    refLineDispatch({ type: 'SET_MODE', payload: null });
    refLineDispatch({ type: 'SET_SELECTED', payload: id });
    markerDispatch({ type: 'SET_SELECTED_IDX', payload: -1 });
  };

  const handleMouseDown = (e: ChartMouseEvent | undefined, button: number) => {
    if (draggingEyeBit) return;
    const { activePaneId, refMode, refLines, armed, allTraces } = latestRef.current;
    if (activePaneId !== paneId) {
      paneDispatch({ type: 'SET_ACTIVE_PANE', payload: paneId });
    }
    const freq = resolveEventFreq(e, true);
    if (freq == null || !Number.isFinite(freq)) return;

    if (button === 2) return;
    if (button !== 0) return;
    // Ctrl+drag pans (handleContainerMouseDown starts it): never place, select or drag anything under it.
    if (lastCtrlPanRef.current) return;

    if (refMode === 'v') {
      addLineHere('v', freq);
      return;
    }
    if (refMode === 'h') {
      const yVal = gain.toSource(resolveEventAmp(e) ?? 0);
      if (Number.isFinite(yVal)) addLineHere('h', yVal);
      return;
    }

    if (armed) {
      const reference = armed.kind === 'delta' ? latestRef.current.markers.find(marker => marker.id === armed.refId) : null;
      const placementTrace = reference ? null : resolvePlacementTrace(e?.nativeEvent?.clientX ?? lastPointerClientXRef.current, e?.nativeEvent?.clientY ?? lastPointerClientYRef.current);
      const trace = reference ? allTraces.find(item => item.name === reference.trace && traceNamesInPane.includes(item.name))
        : gainConverted ? allTraces.find(item => item.name === placementTrace?.name) : placementTrace;
      if (trace) { refLineDispatch({ type: 'SET_SELECTED', payload: null }); markerDispatch({ type: 'PLACE_MARKER', payload: { trace, targetFreq: freq, markerType: armed.kind, refId: reference?.id ?? null, magneticSnap: { nearestPointPixelDistance: computeNearestPixelDist(trace, freq), snapThresholdPx: 10 } } }); }
      return;
    }

    const chartWidth = chartAreaRef.current?.getBoundingClientRect().width;
    const fallbackWidth = chartWidth === undefined ? 0 : chartWidth - yAxisWidth - CHART_MARGIN_RIGHT;
    const logView = plotView?.x ? { min: plotView.x[0], max: plotView.x[1] } : xDomain;
    const tol = xScale === 'log'
      ? computeLogMarkerHitTolerance(plotGeometry()?.plot.width ?? fallbackWidth, logView, paneDataBounds)
      : markerHitToleranceForPlot(fallbackWidth, visibleXSpan, paneDataBounds);

    // A press on a marker or its tag selects it and starts a drag.
    const markerHit = markerAtPointer(e?.nativeEvent?.clientX ?? lastPointerClientXRef.current, e?.nativeEvent?.clientY ?? lastPointerClientYRef.current);
    if (markerHit) {
      refLineDispatch({ type: 'SET_SELECTED', payload: null });
      markerDispatch({ type: 'SET_SELECTED_IDX', payload: markerHit.index });
      if (hasAggregate) historyDispatch({ type: 'begin-gesture' });
      dispatchPointerDrag({ type: 'start-marker', index: markerHit.index });
      return;
    }

    const lineHit = refLines
      .filter((line) => line.type === 'v' && line.paneIds.includes(paneId))
      .find((line) => withinXAxisTolerance(line.value, freq, tol, xScale));
    if (lineHit) {
      markerDispatch({ type: 'SET_SELECTED_IDX', payload: -1 });
      refLineDispatch({ type: 'SET_SELECTED', payload: lineHit.id });
      if (hasAggregate) historyDispatch({ type: 'begin-gesture' });
      dispatchPointerDrag({ type: 'start-line', id: lineHit.id });
      return;
    }

    const cursorAmp = resolveEventAmp(e);
    const yTol = computeRefLineYTolerance();
    const hLineHit = cursorAmp != null && yTol > 0
      ? paneHLines.find((line) => Math.abs(cursorAmp - line.value) < yTol)
      : null;
    if (hLineHit) {
      markerDispatch({ type: 'SET_SELECTED_IDX', payload: -1 });
      refLineDispatch({ type: 'SET_SELECTED', payload: hLineHit.id });
      if (hasAggregate) historyDispatch({ type: 'begin-gesture' });
      dispatchPointerDrag({ type: 'start-line', id: hLineHit.id });
      return;
    }

    markerDispatch({ type: 'SET_SELECTED_IDX', payload: -1 });
    refLineDispatch({ type: 'SET_SELECTED', payload: null });
    uiDispatch({ type: 'SET', payload: { key: 'selectedTraceName', value: null } });
  };

  const handleMouseMove = (e: ChartMouseEvent | undefined) => {
    if (e?.yAxisMap) yAxisMapRef.current = e.yAxisMap;
    const freq = resolveEventFreq(e, true);
    if (freq == null || !Number.isFinite(freq)) return;
    updateHover(freq, () => resolveEventAmp(e));

    if (draggingMarkerIdx !== null) {
      const marker = latestRef.current.markers[draggingMarkerIdx];
      const trace = marker ? sourceTraces.find((item) => item.name === marker.trace) : undefined;
      if (trace) {
        const placement = placeMarker(trace, freq, { nearestPointPixelDistance: computeNearestPixelDist(trace, freq), snapThresholdPx: 10 });
        markerDispatch({ type: 'SET_SELECTED_IDX', payload: draggingMarkerIdx });
        markerDispatch({ type: 'UPDATE_MARKER', payload: { idx: draggingMarkerIdx, updates: { requestedFreq: placement.requestedFreq, freq: placement.freq, amp: placement.amp, interpolated: placement.interpolated } } });
      }
      return;
    }
    if (draggingRefLineId !== null) {
      const draggingLine = latestRef.current.refLines.find(l => l.id === draggingRefLineId);
      if (draggingLine) {
        refLineDispatch({ type: 'SET_SELECTED', payload: draggingRefLineId });
        const amplitude = draggingLine.type === 'h' ? resolveEventAmp(e) : null;
        const newValue = draggingLine.type === 'v' ? freq : amplitude === null ? draggingLine.value : gain.toSource(amplitude);
        if (Number.isFinite(newValue)) refLineDispatch({ type: 'UPDATE_LINE', payload: { id: draggingRefLineId, updates: { value: newValue } } });
      }
      return;
    }
  };

  const handleMouseLeave = () => {
    clearHover();
    lastPointerClientXRef.current = null;
    lastPointerClientYRef.current = null;
    legendDodge.onPointerLeave();
  };

  const handleMouseUp = () => {
    if (zoomDragActive || panStartZoom || draggingEyeBit) return;
    if ((draggingMarkerIdx !== null || draggingRefLineId !== null) && hasAggregate) historyDispatch({ type: 'commit-gesture' });
    finishPointerDrag('release');
  };

  const resolveEyeDragTime = draggingEyeBit ? resolveClientFreq : null;
  React.useEffect(() => {
    if (draggingMarkerIdx === null && draggingRefLineId === null && !draggingEyeBit) return;
    let lastClientX = draggingEyeBit?.startClientX;
    let lastParams = draggingEyeBit?.card.params;
    const moveEyeBit = (event: MouseEvent) => {
      if (!draggingEyeBit || !resolveEyeDragTime || event.clientX === lastClientX) return;
      lastClientX = event.clientX;
      const time = resolveEyeDragTime(event.clientX - draggingEyeBit.grabOffset);
      const params = time === null ? null : dragEyeBit(draggingEyeBit, time);
      if (!params || (lastParams?.timing === params.timing && lastParams.offsetPs === params.offsetPs
        && lastParams.bitLengthPs === params.bitLengthPs)) return;
      lastParams = params;
      historyDispatch({ type: 'change', command: { slice: 'analysis', action: {
        type: 'SET_ANALYSIS_PARAMS', payload: { id: draggingEyeBit.card.id, params: { ...params } },
      } } });
    };
    const finish = (event: MouseEvent) => {
      if (draggingEyeBit && event.button !== 0) return;
      if (draggingEyeBit) moveEyeBit(event);
      if (hasAggregate) historyDispatch({ type: 'commit-gesture' });
      finishPointerDrag('release');
    };
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (hasAggregate) historyDispatch({ type: 'cancel-gesture' });
      finishPointerDrag('cancel');
      event.preventDefault();
      event.stopPropagation();
    };
    if (draggingEyeBit) window.addEventListener('mousemove', moveEyeBit);
    window.addEventListener('mouseup', finish);
    window.addEventListener('keydown', cancel, true);
    return () => {
      window.removeEventListener('mousemove', moveEyeBit);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('keydown', cancel, true);
    };
  }, [draggingMarkerIdx, draggingRefLineId, draggingEyeBit, hasAggregate, historyDispatch, finishPointerDrag, resolveEyeDragTime]);

  type QueuedWheel = { direction: -1 | 1; ctrlKey: boolean; shiftKey: boolean; clientX: number; clientY: number };
  const applyWheelBatch = (events: readonly QueuedWheel[]) => {
    let nextX = xDomain;
    let xChanged = false;
    let nextY: { min: number; max: number } | null = null;
    let yChanged = false;
    for (const ev of events) {
      if (ev.ctrlKey) {
        if (!nextX) continue;
        const zoom = wheelAxisDomain(nextX, ev.direction, resolveClientFreq(ev.clientX, { left: nextX.min, right: nextX.max }), false, xScale);
        if (zoom) {
          nextX = zoom;
          xChanged = true;
        }
        continue;
      }
      const baseDomain = nextY ?? (yScale === 'linear' ? yZoom : null) ?? ((plotGeometry() && drawnYDomain) || resolveBaseYDomain());
      if (!baseDomain || !(baseDomain.max > baseDomain.min)) continue;
      const zoom = wheelAxisDomain(baseDomain, ev.direction, resolveClientAmp(ev.clientY), ev.shiftKey, yScale);
      if (zoom) {
        nextY = zoom;
        yChanged = true;
      }
    }
    if (xChanged && nextX) paneDispatch({ type: 'SET_PANE_ZOOM', payload: { paneId, zoom: { left: nextX.min, right: nextX.max } } });
    if (yChanged && nextY) paneDispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId, zoom: nextY } });
  };
  const applyWheelBatchRef = useRef(applyWheelBatch);
  applyWheelBatchRef.current = applyWheelBatch;

  // React attaches wheel listeners as passive, so the 4x4 grid would scroll (and Ctrl+wheel would page-zoom): listen natively instead and batch per frame.
  useEffect(() => {
    const el = chartAreaRef.current;
    if (!el) return;
    let rafId: number | null = null;
    let queued: QueuedWheel[] = [];

    const scheduleFlush = () => {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (queued.length === 0) return;
        const batch = queued;
        queued = [];
        applyWheelBatchRef.current(batch);
        scheduleFlush();
      });
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = wheelDelta(e);
      if (delta === 0) return;
      const item: QueuedWheel = {
        direction: delta > 0 ? 1 : -1, // +1 = out, -1 = in
        ctrlKey: isZoomXModifier(e),
        shiftKey: e.shiftKey,
        clientX: e.clientX,
        clientY: e.clientY,
      };
      if (rafId === null) {
        applyWheelBatchRef.current([item]);
        scheduleFlush();
      } else {
        queued.push(item);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      el.removeEventListener('wheel', onWheel);
    };
  }, [hasChart]);

  const isBoxZoomPress = (e: React.MouseEvent) => e.button === 0 && e.shiftKey && !isPanModifier(e) && !latestRef.current.armed && !latestRef.current.refMode;
  // Right-drag zooms, right-click opens the menu. Windows sends contextmenu after the button is up, macOS and Linux
  // when it goes down: there the menu waits for the button, and a drag drops it.
  const trackRightPress = (e: React.MouseEvent) => {
    const press = { x: e.clientX, y: e.clientY, up: false, moved: false, wanted: false };
    rightPress.current = press;
    const release = (event: MouseEvent) => {
      if (event.button !== 2) return;
      window.removeEventListener('mouseup', release, true);
      press.up = true;
      press.moved = Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4;
      if (!press.wanted) return;
      rightPress.current = null;
      if (!press.moved) openContextMenuRef.current({ x: press.x, y: press.y });
    };
    window.addEventListener('mouseup', release, true);
  };

  const handleContainerMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (draggingEyeBit) return;
    if (!isActive) {
      paneDispatch({ type: 'SET_ACTIVE_PANE', payload: paneId });
    }
    lastPointerButtonRef.current = e.button;
    if ((e.button === 0 && isPanModifier(e)) || e.button === 1) {
      // Middle-click fits on release. Middle-drag pans once it moves beyond the click threshold.
      const zoom = xDomain ? { left: xDomain.min, right: xDomain.max } : null;
      if (!zoom) return;
      e.preventDefault();
      middlePress.current = e.button === 1 ? { y: e.clientY, moved: false } : null;
      dispatchPointerDrag({ type: 'start-pan', startZoom: { left: zoom.left, right: zoom.right }, startClientX: e.clientX });
      return;
    }
    if (e.button === 2) trackRightPress(e);
    // Shift+drag zooms to a box too: a right-drag is hard on a trackpad.
    if (e.button === 2 || isBoxZoomPress(e)) {
      if (latestRef.current.armed || latestRef.current.refMode) return;
      e.preventDefault();
      const startFreq = resolveClientFreq(e.clientX);
      if (startFreq == null || !Number.isFinite(startFreq)) return;
      const startAmp = resolveClientAmp(e.clientY);
      dispatchPointerDrag({
        type: 'start-zoom',
        start: startFreq,
        ...(startAmp != null && Number.isFinite(startAmp) ? { startY: startAmp } : {}),
        startClientY: e.clientY,
      });
      return;
    }
  };

  // Double-click fits both axes, like the Fit button. Not while a tool is armed (its clicks place things) or over a line.
  const handleDoubleClick = () => {
    const { armed, refMode, hoveredRefLineId } = latestRef.current;
    if (armed || refMode || hoveredRefLineId !== null || draggingRefLineId !== null) return;
    fitPane();
  };

  const fitPane = () => {
    paneDispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId, zoom: null } });
    paneDispatch({ type: 'SET_PANE_ZOOM', payload: { paneId, zoom: null } });
    setFitEpoch(value => value + 1);
  };

  // Right-click: the browser menu never appears. A line (or its label) opens its own menu first; with a tool armed it
  // cancels the tool, like Esc; otherwise it opens the menu of the marker, the header or the plot under the pointer.
  const handlePaneContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const handledByLine = e.defaultPrevented;
    e.preventDefault();
    const press = rightPress.current;
    if (press?.up) rightPress.current = null;
    if (handledByLine) return;
    if (latestRef.current.refMode !== null || latestRef.current.armed) {
      refLineDispatch({ type: 'SET_MODE', payload: null });
      markerDispatch({ type: 'ARM', payload: null });
      return;
    }
    if (isExport || (e.target instanceof Element && e.target.closest('input, textarea'))) return;
    if (latestRef.current.activePaneId !== paneId) paneDispatch({ type: 'SET_ACTIVE_PANE', payload: paneId });
    const at = { x: e.clientX, y: e.clientY };
    if (e.target instanceof Element && e.target.closest('.ph')) { setContextMenu({ kind: 'header', at }); return; }
    if (press && !press.up) { press.wanted = true; return; }
    if (press?.moved) return;
    openContextMenu(at);
  };

  const openContextMenu = (at: MenuPoint) => {
    const marker = hasChart ? markerAtPointer(at.x, at.y) : undefined;
    setContextMenu(marker ? { kind: 'marker', at, index: marker.index } : { kind: 'plot', at });
  };
  const openContextMenuRef = useRef(openContextMenu);
  openContextMenuRef.current = openContextMenu;

  const plotMenuEntries = (at: MenuPoint): MenuEntry[] => {
    const freq = hasChart ? resolveClientFreq(at.x) : null;
    const amp = hasChart ? resolveClientAmp(at.y) : null;
    const trace = hasChart ? resolvePlacementTrace(at.x, at.y) : null;
    const source = trace && gainConverted ? latestRef.current.allTraces.find(item => item.name === trace.name) : trace;
    const images = latestRef.current.imageExport;
    const hasImage = hasImageExport && (eyeChrome?.ready || paneTraces.length > 0 || Boolean(ResultsRenderer));
    const placing: MenuEntry[] = freq !== null && amp !== null ? [
      { label: 'Add marker here', disabledReason: source ? undefined : 'No trace in this pane', onSelect: () => {
        if (!source) return;
        refLineDispatch({ type: 'SET_SELECTED', payload: null });
        markerDispatch({ type: 'PLACE_MARKER', payload: { trace: source, targetFreq: freq, magneticSnap: { nearestPointPixelDistance: computeNearestPixelDist(source, freq), snapThresholdPx: 10 } } });
      } },
      { label: 'V line here', onSelect: () => addLineHere('v', freq) },
      { label: 'H line here', onSelect: () => { const value = gain.toSource(amp); if (Number.isFinite(value)) addLineHere('h', value); } },
      'separator',
    ] : [];
    const canFit = hasChart || (Boolean(RadialRenderer) && paneTraces.length > 0);
    return [
      ...placing,
      ...(canFit ? [
        { label: 'Fit', aside: shortcutText('fit-pane'), onSelect: () => { if (hasChart) fitPane(); else window.dispatchEvent(new CustomEvent('mergen-fit-pane', { detail: { paneId } })); } },
        { label: 'Previous zoom', aside: shortcutText('previous-zoom'), onSelect: () => { window.dispatchEvent(new CustomEvent('mergen-previous-zoom', { detail: paneId })); } },
        'separator' as const,
      ] : []),
      { label: 'Copy image', aside: shortcutText('copy-image'), disabledReason: hasImage ? undefined : 'Nothing to copy yet', onSelect: () => images?.copyImage(paneId) },
      { label: 'Export…', disabledReason: hasImage ? undefined : 'Nothing to export yet', onSelect: () => images?.openDialog(paneId) },
      'separator',
      { label: 'Pane settings…', onSelect: () => clickPaneHeader(paneId, '[title="Pane settings"]') },
    ];
  };

  // Fixed-size exports need their axis labels before the resize observer runs.
  const labelRoom = exportView ? Math.max(0, exportView.height - CHART_MARGIN_TOP - xAxisHeight - 10) : plotHeight;
  const { xAxis, yAxis } = useChartPaneAxes({
    paneId, paneTraces, activePaneTrace, axisInfo, xDomain, yDomain, visibleXSpan, plotView,
    labelRoom, yAxisWidth, formatYTick, logYTicks, hideXTicks, exportView, xScale, yScale, xFormat,
  });

  // Pane settings and the header share the same removal, including confirmation and trace/line moves.
  const closePane = async (fromHeader = false) => {
    const aggregate = latestRef.current.aggregate;
    if (!aggregate) return;
    const state = aggregate.state;
    if (isEye) {
      aggregate.historyDispatch({ type: 'change', command: { slice: 'remove-pane', targetPaneId: paneId, expectedRevision: state.revision, confirmed: true } });
      if (fromHeader) onHeaderClose?.(paneId, state.revision);
      return;
    }
    const { panes, allKnownTraces, toastShow } = latestRef.current;
    const result = planWorkspacePaneRemoval(state, paneId);
    if (!result.ok) { toastShow?.({ message: result.reason, kind: 'error' }); return; }
    const { moved, unplaced } = result.plan;
    const lines = planLastPaneLines(state, paneId, result.plan.memberships);
    if (unplaced.length || lines.length) {
      const label = (name: string) => { const trace = allKnownTraces.find(item => item.name === name); return trace ? exportTraceName(trace) : name; };
      const details = [...moved.map(move => `${label(move.traceName)} → ${paneName(panes, move.to)}`), ...unplaced.map(name => `${label(name)} → not in a pane`), ...lines.map(move => `${move.line.label || `Line ${move.line.id}`} → ${move.to ? paneName(panes, move.to) : 'not in a pane'}`)];
      const hiddenMarkers = state.markers.markers.filter(marker => unplaced.includes(marker.trace)).length;
      if (await ask(closePaneText(paneName(panes, paneId), details, unplaced.length, hiddenMarkers)) !== 'confirm') return;
    }
    const latest = aggregate.state;
    const destinations = [...new Set(moved.map(move => paneName(latest.panes.panes, move.to)))];
    aggregate.historyDispatch({ type: 'change', command: { slice: 'remove-pane', targetPaneId: paneId, expectedRevision: latest.revision, confirmed: unplaced.length > 0 || lines.length > 0 }, ...(moved.length ? { toastMessage: `${moved.length} trace${moved.length === 1 ? '' : 's'} moved to ${destinations.join(', ')}`, toastKind: 'moved' as const } : {}) });
    if (fromHeader) onHeaderClose?.(paneId, latest.revision);
  };

  const handlePaneDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes(ANALYSIS_DRAG_MIME)) {
      const card = getActiveAnalysisDrag();
      const state = latestRef.current.aggregate?.state;
      if (card?.kind === 'eye' && state) {
        const preview = eyeDropPreview.current;
        const hint = preview?.state === state && preview.id === card.id ? preview.hint : eyePaneDropHint(state, card.id, paneId);
        if (preview?.hint !== hint) eyeDropPreview.current = { state, id: card.id, hint };
        drag.over(e, hint);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (drag.over(e)) return;
    // dataTransfer.files is always empty during dragover; only `types` is readable then.
    if (e.dataTransfer.types.includes('application/x-mergen-trace') || e.dataTransfer.types.includes('text/plain') || e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      e.stopPropagation();
      setPaneDragOver(true);
      e.dataTransfer.dropEffect = e.dataTransfer.types.includes('application/x-mergen-trace') ? 'move' : 'copy';
    }
  };

  // The pane that takes a drop becomes the selected one, as a click on it would do.
  const selectDropPane = () => { if (latestRef.current.activePaneId !== paneId) paneDispatch({ type: 'SET_ACTIVE_PANE', payload: paneId }); };

  const handlePaneDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes(ANALYSIS_DRAG_MIME)) {
      e.preventDefault();
      e.stopPropagation();
      setPaneDragOver(false);
      const instanceId = e.dataTransfer.getData(ANALYSIS_DRAG_MIME);
      endAnalysisCardDrag();
      drag.leave();
      const workspace = latestRef.current.aggregate;
      if (workspace?.state.analysis.analyses.some(card => card.id === instanceId && card.toolId === 'eye-diagram')) {
        const hint = eyePaneDropHint(workspace.state, instanceId, paneId);
        if (hint.kind === 'move') workspace.dispatch({ slice: 'analysis', action: { type: 'SHOW_EYE_PANE', payload: { id: instanceId, paneId } } });
        else if (hint.kind === 'refused') drag.showRefusal(hint.text);
        return;
      }
      if (instanceId) paneDispatch({ type: 'SHOW_RESULTS_IN_PANE', payload: { paneId, instanceId } });
      return;
    }
    if (drag.drop(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setPaneDragOver(false);
    const traceName = e.dataTransfer.getData('application/x-mergen-trace') || e.dataTransfer.getData('text/plain');
    // Only a known trace name is a trace move; file drags can carry unrelated text/plain too.
    const { panes, allKnownTraces, tracePaneMap, allDisplayTraces, activePaneId } = latestRef.current;
    const trace = traceName ? allKnownTraces.find((item) => item.name === traceName) : undefined;
    if (trace) {
      const plan = planTraceDrop({ pane, panes, traces: allKnownTraces, memberships: tracePaneMap, displays: allDisplayTraces }, trace.name, activePaneId, copiesTrace(e));
      if (plan.kind === 'refused') {
        drag.showRefusal(plan.reason);
        return;
      }
      if (plan.kind !== 'move' && plan.kind !== 'add') return;
      selectDropPane();
      const payload = { trace: plan.trace, targetPaneId: paneId, allTraces: allKnownTraces, drop: true };
      const action = plan.fromPaneId
        ? { type: 'MOVE_MEMBERSHIP' as const, payload: { ...payload, fromPaneId: plan.fromPaneId } }
        : { type: 'ADD_MEMBERSHIP' as const, payload };
      const fromPaneId = plan.fromPaneId;
      const moved = fromPaneId ? {
        toastMessage: `${trace.dn || trace.name} moved to ${paneName(panes, paneId)}`, toastKind: 'moved' as const,
        toastFollowUp: { label: 'Keep in both', command: { slice: 'panes' as const, action: { type: 'ADD_MEMBERSHIP' as const, payload: { trace, targetPaneId: fromPaneId, allTraces: allKnownTraces } } } },
      } : {};
      if (hasAggregate && plan.mode !== pane.renderMode) {
        historyDispatch({ type: 'change', ...moved, command: { slice: 'transaction', actions: [{ slice: 'panes', action: { type: 'SET_RENDER_MODE', payload: { paneId, mode: plan.mode } } }, { slice: 'panes', action }] } });
        return;
      }
      if (hasAggregate) historyDispatch({ type: 'change', ...moved, command: { slice: 'panes', action } });
      else {
        paneDispatch(action);
        paneDispatch({ type: 'SET_PANE_ACTIVE_TRACE', payload: { paneId, traceName: trace.name } });
      }
      return;
    }
    const captured = captureDropTransfer(e.dataTransfer);
    if (captured.files.length > 0 || captured.directories.length > 0) {
      if (isEye) { drag.showRefusal(eyeDropReason(panes.findIndex(item => item.id === paneId) + 1)); return; }
      selectDropPane();
      void importFiles(captured.files, paneId, false, true, captured.directories);
    }
  };

  const panDragActive = panStartZoom !== null && panStartClientX !== null;
  const dragSessionRef = useRef({
    zoomDragActive, panDragActive, dragStart, dragCurrent, dragStartY, dragCurrentY, dragStartClientY,
    panStartZoom, panStartClientX, linkedFit, paneDataBounds, paneDispatch, paneId,
    resolveClientAmp, resolveClientFreq, finishPointerDrag, xScale, yScale, phaseMode: configuredAxes.phase,
  });
  dragSessionRef.current = {
    zoomDragActive, panDragActive, dragStart, dragCurrent, dragStartY, dragCurrentY, dragStartClientY,
    panStartZoom, panStartClientX, linkedFit, paneDataBounds, paneDispatch, paneId,
    resolveClientAmp, resolveClientFreq, finishPointerDrag, xScale, yScale, phaseMode: configuredAxes.phase,
  };

  React.useEffect(() => {
    if (!zoomDragActive && !panDragActive) return;

    let rafId: number | null = null;
    let pendingZoomMove: { clientX: number; clientY: number } | null = null;
    let pendingPanClientX: number | null = null;

    const applyZoomMove = (clientX: number, clientY: number) => {
      const s = dragSessionRef.current;
      if (!s.zoomDragActive || s.dragStart === null) return;
      const freq = s.resolveClientFreq(clientX);
      if (freq != null && Number.isFinite(freq)) {
        const amp = s.resolveClientAmp(clientY);
        dispatchPointerDrag({
          type: 'move',
          current: freq,
          ...(amp != null && Number.isFinite(amp) ? { currentY: amp } : {}),
          currentClientY: clientY,
        });
      }
    };

    const applyPanMove = (clientX: number) => {
      const s = dragSessionRef.current;
      if (!s.panStartZoom || s.panStartClientX == null) return;
      const anchorFreq = s.resolveClientFreq(s.panStartClientX, s.panStartZoom);
      const currentFreq = s.resolveClientFreq(clientX, s.panStartZoom);
      if (anchorFreq == null || currentFreq == null) return;
      // A linked pane pans within the data of its whole group.
      const next = panXDomain(s.panStartZoom, anchorFreq, currentFreq, s.linkedFit ?? s.paneDataBounds, s.xScale);
      s.paneDispatch({ type: 'SET_PANE_ZOOM', payload: { paneId: s.paneId, zoom: next } });
    };

    const scheduleFrame = () => {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (pendingZoomMove) {
          const move = pendingZoomMove;
          pendingZoomMove = null;
          applyZoomMove(move.clientX, move.clientY);
          scheduleFrame();
          return;
        }
        if (pendingPanClientX !== null) {
          const clientX = pendingPanClientX;
          pendingPanClientX = null;
          applyPanMove(clientX);
          scheduleFrame();
        }
      });
    };

    const cancelFrame = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      pendingZoomMove = null;
      pendingPanClientX = null;
    };

    const handleWindowMouseMove = (ev: MouseEvent) => {
      lastPointerClientXRef.current = ev.clientX;
      lastPointerClientYRef.current = ev.clientY;
      const s = dragSessionRef.current;

      if (s.zoomDragActive && s.dragStart !== null) {
        if (rafId === null) {
          applyZoomMove(ev.clientX, ev.clientY);
          scheduleFrame();
        } else {
          pendingZoomMove = { clientX: ev.clientX, clientY: ev.clientY };
        }
        return;
      }

      if (s.panStartZoom && s.panStartClientX != null) {
        const middle = middlePress.current;
        if (middle && !middle.moved) {
          if (Math.hypot(ev.clientX - s.panStartClientX, ev.clientY - middle.y) < 4) return;
          middle.moved = true;
        }
        if (rafId === null) {
          applyPanMove(ev.clientX);
          scheduleFrame();
        } else {
          pendingPanClientX = ev.clientX;
        }
      }
    };

    const handleWindowMouseUp = (ev: MouseEvent) => {
      const s = dragSessionRef.current;
      const flushedPanX = pendingPanClientX;
      cancelFrame();
      if (flushedPanX !== null) {
        applyPanMove(flushedPanX);
      }
      const middle = middlePress.current;
      if (ev.button === 1 && middle && !middle.moved) {
        s.paneDispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId: s.paneId, zoom: null } });
        s.paneDispatch({ type: 'SET_PANE_ZOOM', payload: { paneId: s.paneId, zoom: null } });
        setFitEpoch(value => value + 1);
      }
      if (s.zoomDragActive && s.dragStart !== null) {
        const endFreq = s.resolveClientFreq(ev.clientX) ?? s.dragCurrent ?? s.dragStart;
        const endAmp = s.resolveClientAmp(ev.clientY) ?? s.dragCurrentY;
        const box = dragZoomBox(s.dragStart, endFreq, s.dragStartY, endAmp, s.dragStartClientY, ev.clientY, s.xScale, s.yScale);
        if (box) {
          const { left, right } = box.x;
          s.paneDispatch({ type: 'SET_PANE_ZOOM', payload: { paneId: s.paneId, zoom: box.x } });
          if (box.y) {
            s.paneDispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId: s.paneId, zoom: box.y } });
          } else {
            // Flat horizontal right-drag: auto-fit Y to the new X window
            const fit = ampRangeInX(latestPaneTracesRef.current, left, right);
            const yZoom = s.yScale === 'linear' && s.phaseMode === 'wrapped' ? paddedYDomain(fit?.min ?? Infinity, fit?.max ?? -Infinity, 0.08) : null;
            if (yZoom || s.yScale === 'log' || s.phaseMode === 'unwrapped') {
              s.paneDispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId: s.paneId, zoom: yZoom } });
            }
          }
        }
      }
      s.finishPointerDrag('release');
    };

    const handleWindowKeyDown = (ev: KeyboardEvent) => {
      const s = dragSessionRef.current;
      if (s.zoomDragActive && ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        cancelFrame();
        s.finishPointerDrag('cancel');
      }
    };

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    window.addEventListener('keydown', handleWindowKeyDown, true);
    return () => {
      cancelFrame();
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
      window.removeEventListener('keydown', handleWindowKeyDown, true);
    };
  }, [zoomDragActive, panDragActive]);

  const effectiveYDomain = yZoom ?? (yScale === 'log' ? (heldLiveYDomain && heldLiveYDomain.min > 0 ? heldLiveYDomain : logYFit) : drawnYDomain ?? resolveBaseYDomain());
  const psFactor = xFormat.psFactor ?? 1;
  const xAxisUnit = xFormat.psFactor ? 'ps' : xFormat.unit ?? null;

  const axes: PaneAxes | null = !isRadial && !TableRenderer && paneTraces.length > 0 ? {
    x: xScale === 'log' ? 'Log' : xDiv, y: yScale === 'log' ? 'Log' : yDiv,
    xDomain: xDomain && xFormat.psFactor ? { min: xDomain.min / psFactor, max: xDomain.max / psFactor } : xDomain,
    yDomain: effectiveYDomain,
    xUnit: xAxisUnit,
    yUnit: yAxisUnit,
    effectiveXScale: xScale,
    effectiveYScale: yScale,
    values: configuredAxes, xReason, yReason, hasPhase: paneTraces.some(isPhase),
    gainMode: gain.mode,
    canDisplayUiAsPs: uiPsFactor !== undefined,
    suggestLog: suggestLog(paneDataBounds) && !xReason && xScale !== 'log',
    xRange: xDomain ? [xDomain.min, xDomain.max].map(value => formatAdaptiveXAxisValue(value, visibleXSpan, xFormat)).join(' → ') : '—',
    onSetXRange: range => paneDispatch({ type: 'SET_PANE_ZOOM', payload: { paneId, zoom: { left: range.min * psFactor, right: range.max * psFactor } } }),
    onSetYRange: range => paneDispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId, zoom: range } }),
    onFitX: () => paneDispatch({ type: 'SET_PANE_ZOOM', payload: { paneId, zoom: null } }),
    onFitY: () => {
      paneDispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId, zoom: null } });
      setFitEpoch(value => value + 1);
    },
    onChange: values => {
      paneDispatch({ type: 'SET_PANE_SETTINGS', payload: { paneId, patch: { axes: values } } });
      if (values.phase !== configuredAxes.phase || values.gain !== configuredAxes.gain) {
        paneDispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId, zoom: null } });
        setFitEpoch(value => value + 1);
      }
    },
  } : null;

  const mouseHandlersRef = useRef({ handleMouseDown, handleMouseMove, handleMouseLeave, handleMouseUp });
  mouseHandlersRef.current = { handleMouseDown, handleMouseMove, handleMouseLeave, handleMouseUp };
  const mouseEvents = useMemo(() => ({
    onMouseDown: (state: ChartMouseEvent | undefined) => mouseHandlersRef.current.handleMouseDown(
      state, (state?.nativeEvent as { button?: number } | undefined)?.button ?? lastPointerButtonRef.current ?? 0,
    ),
    onMouseMove: (state: ChartMouseEvent | undefined) => mouseHandlersRef.current.handleMouseMove(state),
    onMouseLeave: () => mouseHandlersRef.current.handleMouseLeave(),
    onMouseUp: () => mouseHandlersRef.current.handleMouseUp(),
  }), []);

  const visibleLines = settings.showReferenceLines ? paneRefLines : EMPTY_REF_LINES;
  const linesLayer = useMemo(() => ({
    lines: visibleLines,
    litId: isExport ? null : litPaneRefLineId,
    selectedId: isExport ? null : selectedPaneRefLineId,
    onView: handlePlotView,
    onHover: (id: number | null) => refLineDispatch({ type: 'SET_HOVERED', payload: id }),
    onContextMenu: (line: RefLine, event: React.MouseEvent<SVGGElement>) => {
      event.preventDefault();
      markerDispatch({ type: 'SET_SELECTED_IDX', payload: -1 });
      refLineDispatch({ type: 'SET_SELECTED', payload: line.id });
      setLineMenu({ lineId: line.id, at: { x: event.clientX, y: event.clientY }, mode: 'main' });
    },
    onLabelClick: (line: RefLine) => {
      markerDispatch({ type: 'SET_SELECTED_IDX', payload: -1 });
      refLineDispatch({ type: 'SET_SELECTED', payload: line.id });
    },
  }), [visibleLines, isExport, litPaneRefLineId, selectedPaneRefLineId, handlePlotView, refLineDispatch, markerDispatch]);

  const prevPlotBoxRef = useRef<PlotView['plot'] | null>(null);
  const plotBox = useMemo(() => {
    const next = plotView?.plot ?? null;
    const prev = prevPlotBoxRef.current;
    if (!next) {
      prevPlotBoxRef.current = null;
      return null;
    }
    if (prev && prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height) {
      return prev;
    }
    prevPlotBoxRef.current = next;
    return next;
  }, [plotView]);

  const prevSampleDotTracesRef = useRef<ReadonlySet<string>>(EMPTY_STRING_SET);
  const sampleDotTraces = useMemo(() => {
    if (!settings.showSampleDots || !plotView) {
      prevSampleDotTracesRef.current = EMPTY_STRING_SET;
      return EMPTY_STRING_SET;
    }
    const next = new Set<string>();
    for (const trace of displayTraces) {
      if (!isEnvelopeTrace(trace) && traceSymbol(trace.id) === null
        && sampleDotsVisible(visibleSampleCount(trace.data, plotView.x), plotView.plot.width)) {
        next.add(trace.id);
      }
    }
    if (next.size === 0) {
      prevSampleDotTracesRef.current = EMPTY_STRING_SET;
      return EMPTY_STRING_SET;
    }
    const prev = prevSampleDotTracesRef.current;
    if (prev.size === next.size && [...next].every(id => prev.has(id))) return prev;
    prevSampleDotTracesRef.current = next;
    return next;
  }, [settings.showSampleDots, plotView, displayTraces, traceSymbol]);

  const chartPlot = hasChart ? (
    <ChartPanePlot
      paneId={paneId} plotData={displayPlotData} plotBox={plotBox} sampleDotTraces={sampleDotTraces} lineChartRef={lineChartRef}
      axisSettings={axisSettings} displayTraces={displayTraces} logRows={byTrace}
      mouseEvents={mouseEvents}
      settings={settings} exportView={exportView} axisInfo={axisInfo} xAxis={xAxis} yAxis={yAxis}
      paneTraces={paneTraces} xFormat={xFormat} visibleXSpan={visibleXSpan}
      resolveTraceColor={resolveTraceColor} traceSymbol={traceSymbol} huePalette={huePalette} colorAssignments={paneColorAssignments}
      hasCrosshair={crosshairX !== null} paneXUnit={paneXUnit} paneMarkers={paneMarkers} selectedMkrIdx={selectedPaneMkrIdx}
      linesLayer={linesLayer}
      eyeCards={eyeCards} eyeBitTraces={sourceTraces} hideXTicks={hideXTicks} onEyeBitGripDown={startEyeBitDrag}
      paneRefLines={paneRefLines} vDeltaPairs={vDeltaPairs} hDeltaPairs={hDeltaPairs}
      colors={colors}
    />
  ) : null;

  // Lightweight crosshair + drag-zoom overlay: moves without re-rendering the Recharts LineChart.
  const plotOverlay = (() => {
    if (!plotView || (crosshairX === null && captureCursors.length === 0 && (dragStart === null || dragCurrent === null))) return null;
    const { plot } = plotView;
    const xDom = plotView.x ? { min: plotView.x[0], max: plotView.x[1] } : xDomain;
    if (!xDom) return null;

    let crosshairLine: React.ReactNode = null;
    if (crosshairX !== null) {
      const xPx = axisValueToPixel(crosshairX, plot.left, plot.width, xDom.min, xDom.max, false, xScale);
      if (xPx !== null && xPx >= plot.left - 0.5 && xPx <= plot.left + plot.width + 0.5) {
        crosshairLine = (
          <line
            data-testid="chart-crosshair"
            x1={xPx}
            x2={xPx}
            y1={plot.top}
            y2={plot.top + plot.height}
            stroke="color-mix(in oklch, var(--accent) 60%, var(--plot))"
            strokeDasharray="4 4"
            strokeWidth={1}
            pointerEvents="none"
          />
        );
      }
    }

    // Where a device is still measuring: new points end here, and the previous reading is dimmed after it.
    const captureShapes = captureCursors.flatMap((cursor, index) => {
      const right = plot.left + plot.width;
      const raw = axisValueToPixel(cursor.x, plot.left, plot.width, xDom.min, xDom.max, false, xScale);
      if (raw === null || raw > right + 0.5) return [];
      const x = Math.max(plot.left, raw);
      return [
        <g key={index} pointerEvents="none">
          {cursor.overPrevious ? (
            <rect data-testid="chart-capture-previous" x={x} y={plot.top} width={Math.max(0, right - x)} height={plot.height} fill="var(--plot)" fillOpacity={0.6} />
          ) : null}
          {raw >= plot.left - 0.5 ? (
            <>
              <line data-testid="chart-capture-cursor" x1={x} x2={x} y1={plot.top} y2={plot.top + plot.height} stroke="var(--accent)" strokeWidth={2} />
              <path d={`M${x - 5} ${plot.top}h10l-5 7z`} fill="var(--accent)" />
            </>
          ) : null}
        </g>,
      ];
    });

    let zoomShape: React.ReactNode = null;
    if (dragStart !== null && dragCurrent !== null) {
      const x1Raw = axisValueToPixel(dragStart, plot.left, plot.width, xDom.min, xDom.max, false, xScale);
      const x2Raw = axisValueToPixel(dragCurrent, plot.left, plot.width, xDom.min, xDom.max, false, xScale);
      if (x1Raw !== null && x2Raw !== null) {
        const clampX = (px: number) => Math.max(plot.left, Math.min(plot.left + plot.width, px));
        const x1 = clampX(x1Raw);
        const x2 = clampX(x2Raw);
        if (dragBoxY !== null && dragStart !== dragCurrent) {
          const yDom = plotView.y ? { min: plotView.y[0], max: plotView.y[1] } : resolveBaseYDomain();
          if (yDom) {
            const y1Raw = axisValueToPixel(dragBoxY[0], plot.top, plot.height, yDom.min, yDom.max, true, yScale);
            const y2Raw = axisValueToPixel(dragBoxY[1], plot.top, plot.height, yDom.min, yDom.max, true, yScale);
            if (y1Raw !== null && y2Raw !== null) {
              const clampY = (px: number) => Math.max(plot.top, Math.min(plot.top + plot.height, px));
              const y1 = clampY(y1Raw);
              const y2 = clampY(y2Raw);
              zoomShape = (
                <rect
                  data-testid="chart-zoom-box"
                  x={Math.min(x1, x2)}
                  y={Math.min(y1, y2)}
                  width={Math.abs(x2 - x1)}
                  height={Math.abs(y2 - y1)}
                  fill="var(--accent)"
                  fillOpacity={0.14}
                  stroke="var(--accent)"
                  strokeWidth={1.25}
                  strokeDasharray="4 2"
                  pointerEvents="none"
                />
              );
            }
          }
        } else if (dragBoxY === null) {
          zoomShape = (
            <>
              <line data-testid="chart-zoom-line" x1={x1} x2={x1} y1={plot.top} y2={plot.top + plot.height} stroke="var(--accent)" strokeWidth={1} pointerEvents="none" />
              <line data-testid="chart-zoom-line" x1={x2} x2={x2} y1={plot.top} y2={plot.top + plot.height} stroke="var(--accent)" strokeWidth={1} pointerEvents="none" />
            </>
          );
        }
      }
    }

    if (!crosshairLine && !zoomShape && captureShapes.length === 0) return null;
    return (
      <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' }}>
        {captureShapes}
        {crosshairLine}
        {zoomShape}
      </svg>
    );
  })();

  const choosePaneType = (id: PickerTileId) => selectPaneType(paneTypes[id]);
  const confirmPaneType = () => { if (pendingType) selectPaneType(paneTypes[pendingType.to], true); };
  const typeNote = () => {
    const id = hoveredType ?? focusedType;
    if (!id) return undefined;
    const { allKnownTraces, panes } = latestRef.current;
    const members = allKnownTraces.filter(trace => traceNamesInPane.includes(trace.name));
    const accepted = members.filter(trace => paneTypes[id].appliesTo(trace).allowed).map(trace => trace.dn || trace.name);
    return paneTypeCompatibilityNote(paneName(panes, paneId), paneTypes[id].title, members.length, accepted);
  };

  // How far to zoom in before the sample dots can be drawn (0 = they already show, or nothing to show).
  const samplesZoomFactor = !allEnvelopes && !isRadial && !TableRenderer && plotView
    ? paneTraces.reduce((most, trace) => isEnvelopeTrace(trace) ? most
      : Math.max(most, sampleDotsZoomFactor(visibleSampleCount(trace.data, plotView.x), plotView.plot.width)), 0)
    : 0;
  const samplesState: SamplesState = !settings.showSampleDots || allEnvelopes ? 'off' : samplesZoomFactor > 0 ? 'dense' : 'on';
  const showSamplesCallout = samplesCallout !== null && samplesState === 'dense';
  useEffect(() => {
    if (!showSamplesCallout) return;
    const timer = window.setTimeout(() => setSamplesCallout(null), 8000);
    return () => window.clearTimeout(timer);
  }, [showSamplesCallout]);

  if (exportView) {
    return (
      <div data-testid={`export-pane-${paneId}`} style={{ position: 'relative', width: exportView.width, height: exportView.height, background: 'var(--bg)' }}>
        {chartPlot && <div data-testid={`export-plot-${paneId}`} data-export-chart="" data-line-labels={settings.showLineLabels ? 'on' : 'off'} ref={chartAreaRef} style={{ width: '100%', height: '100%' }}>{chartPlot}</div>}
      </div>
    );
  }

  const closeLabel = `Close ${paneDisplayTitle}`;
  const baseCountText = isEye
    ? (eyeChrome?.count ?? null)
    : !ResultsRenderer && shownCount > 0
      ? `${shownCount} ${shownCount === 1 ? 'trace' : 'traces'}`
      : null;
  const closeButton = (canClose || isEye) && (
    <button type="button" className="lp-icon-btn ph-close" aria-label={closeLabel} title={closeLabel}
      onClick={event => {
        event.stopPropagation();
        // The confirmation dialog restores the element that had focus when it opened.
        event.currentTarget.focus({ preventScroll: true });
        void closePane(true);
      }}>
      <CloseIcon />
    </button>
  );

  return (
    <div
      ref={paneRootRef}
      data-testid={`chart-pane-${paneId}`}
      data-pane-target={isActive ? '' : undefined}
      onMouseDownCapture={event => {
        // Activating the pane before closing it would add a separate undo entry.
        if (isActive || (event.target instanceof Element && event.target.closest('.ph-close'))) return;
        paneDispatch({ type: 'SET_ACTIVE_PANE', payload: paneId });
      }}
      onContextMenu={handlePaneContextMenu}
      style={{ position: 'relative', flex: 1, display: 'flex', flexDirection: 'column', minHeight: '120px', background: 'var(--plot)', userSelect: 'none', outline: paneDragOver ? '2px solid var(--accent)' : undefined, outlineOffset: '-2px' }}
      onDragEnter={handlePaneDragOver}
      onDragOver={handlePaneDragOver}
      onDragLeave={(e) => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) { setPaneDragOver(false); drag.leave(); } }}
      onDrop={handlePaneDrop}
    >
      <PaneDragOverlay hint={drag.hint} isTarget={drag.isTarget} />
      {displayState === 'picker' ? (
        <div data-testid={`chart-pane-header-${paneId}`} title="Drag to swap with another pane" draggable onPointerDown={drag.pointerDown} onDragStart={drag.start} onDragEnd={drag.end} className={`ph${isActive ? ' is-target' : ''}${drag.dragging ? ' pane-header-dragging' : ''}`}>
          <span className="ph-title t-card-title" title={paneDisplayTitle}>{paneDisplayTitle}</span>
          <span className="t-caption">Empty</span>
          <span className="ph-spacer" />
          {closeButton}
        </div>
      ) : (
        <PaneHeader data-testid={`chart-pane-header-${paneId}`} title="Drag to swap with another pane" draggable onPointerDown={drag.pointerDown} onDragStart={drag.start} onDragEnd={drag.end} className={drag.dragging ? 'pane-header-dragging' : ''}
          name={paneDisplayTitle} target={isActive} closeButton={closeButton}
          afterChip={ResultsRenderer ? <ResultsSourceChip paneId={paneId} sourceId={pane.resultsSource ?? null} /> : null}
          eyeSourceName={isEye ? eyeSourceName : undefined}
          live={hasLiveTrace ? liveWord : null}
          count={baseCountText}
          legend={eyeChrome?.legend}
          overlayToggles={eyeChrome?.overlayToggles}
          scale={isEye ? eyeChrome?.scale ?? null : !ResultsRenderer && axes ? `X ${axes.x} · Y ${axes.y}` : null}
          onScaleClick={!isEye && !ResultsRenderer && axes ? anchor => { setTypeAnchor(null); setSettingsAnchor(null); setAxisMenu(null); setScaleAnchor(current => current ? null : anchor); } : null}
          scaleOpen={scaleAnchor !== null}
          link={!isEye && !ResultsRenderer && traceNamesInPane.length > 0 ? iconOnly => <XLinkChip paneId={paneId} iconOnly={iconOnly} /> : null}
          samples={TableRenderer || isEye || ResultsRenderer ? null : iconOnly => (
            <Btn
              small
              className={`ph-samples${iconOnly ? ' is-icon' : ''}`}
              data-state={samplesState}
              aria-label="Samples"
              aria-pressed={samplesState !== 'off'}
              disabled={allEnvelopes}
              title={allEnvelopes ? ENVELOPE_SAMPLES_TITLE : samplesState === 'dense' ? `Samples are on, but the points are too dense to draw at this zoom. Zoom in about ${formatCount(samplesZoomFactor)}× to see them.` : 'Show the measured sample points'}
              data-testid="samples-toggle"
              onClick={e => {
                e.stopPropagation();
                const turningOn = !settings.showSampleDots;
                setSamplesCallout(turningOn && samplesZoomFactor > 0 ? e.currentTarget : null);
                paneDispatch({ type: 'SET_PANE_SETTINGS', payload: { paneId, patch: { showSampleDots: turningOn } } });
              }}>
              {iconOnly ? <SamplesIcon state={samplesState} /> : <><span className="ph-samples-dot" aria-hidden="true" />Samples</>}
            </Btn>
          )}
          chip={fit => (
            <PaneChartTypeControl
              fit={fit} icon={paneTypes[currentType].iconKey} label={paneTypes[currentType].title} sourceName={isEye ? eyeSourceName : undefined}
              anchor={typeAnchor} buttonRef={typeButtonRef} menuRef={typeMenuRef} getNote={typeNote}
              onToggle={() => { setTypeChange(null); returnToTileRef.current = null; setSettingsAnchor(null); setHoveredType(null); setFocusedType(null); typeTriggerRef.current = typeAnchor ? null : typeButtonRef.current; setTypeAnchor(typeAnchor ? null : typeButtonRef.current); }}
              onClose={() => { setTypeChange(null); returnToTileRef.current = null; setHoveredType(null); setFocusedType(null); setTypeAnchor(null); typeTriggerRef.current?.focus({ preventScroll: true }); typeTriggerRef.current = null; }}
              onTileHover={target => setHoveredType(tileFromTarget(target))}
              onTileFocus={target => setFocusedType(tileFromTarget(target))}
              menu={{
                paneName: paneDisplayTitle,
                current: currentType,
                tiles: panePickerTiles(Object.values(paneTypes)),
                pending: pendingType ?? undefined,
                lockedNote: isEye ? `${paneDisplayTitle} is an Eye pane. It shows the eye from Eye diagram on ${shortName(eyeSourceName)}, so it can't become another type. Traces can't be dropped on it.` : undefined,
                onGoToCard: eyeOwner ? () => {
                  setTypeAnchor(null);
                  uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
                  uiDispatch({ type: 'SET', payload: { key: 'focusAnalysisId', value: eyeOwner.id } });
                } : undefined,
                onCloseEye: isEye ? () => { setTypeAnchor(null); void closePane(); } : undefined,
                onChoose: choosePaneType,
                onConfirm: confirmPaneType,
                onCancel: cancelTypeChange,
              }}
            />
          )}>
          <PaneSettingsPopover paneId={paneId} settings={settings} sections={paneTypes[currentType].settings} paneName={paneDisplayTitle} current={currentType} tiles={panePickerTiles(Object.values(paneTypes))} pending={pendingType} anchor={settingsAnchor} contentRef={settingsMenuRef}
            onAnchorChange={anchor => { setTypeChange(null); returnToTileRef.current = null; setTypeAnchor(null); setSettingsAnchor(anchor); if (anchor) typeTriggerRef.current = anchor; else { typeTriggerRef.current?.focus({ preventScroll: true }); typeTriggerRef.current = null; } }}
            onChoose={choosePaneType} onConfirm={confirmPaneType} onCancel={cancelTypeChange}
            table={TableRenderer && tableView ? { settings: tableView.settings, visible: tableView.visible } : null}
            samplesDisabledReason={allEnvelopes ? ENVELOPE_SAMPLES_TITLE : undefined}
            axes={axes}
            resolvedPolarRadius={isPolar ? polarRadius((settings.polar ?? DEFAULT_POLAR_SETTINGS).radius, paneTraces) : undefined}
            eyeShading={eyeOwner ? {
              value: eyeShading(eyeOwner.params['shading']),
              onChange: shading => latestRef.current.aggregate?.dispatch({
                slice: 'analysis', action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: eyeOwner.id, params: { shading } } },
              }),
            } : undefined}
            eyeChrome={eyeChrome}
            onFit={isRadial && paneTraces.length > 0 ? () => setRadialFitRequest(value => value + 1) : null}
            actions={{
              onCopyResults: hasImageExport && ResultsRenderer ? () => latestRef.current.imageExport?.copyResults(paneId) : null,
              onCopyImage: hasImageExport && (eyeChrome?.ready || paneTraces.length > 0 || Boolean(ResultsRenderer)) ? () => latestRef.current.imageExport?.copyImage(paneId) : null,
              onDownloadImage: hasImageExport && (eyeChrome?.ready || paneTraces.length > 0 || Boolean(ResultsRenderer)) ? () => latestRef.current.imageExport?.downloadImage(paneId) : null,
              onDownloadSvg: hasImageExport && (paneTraces.length > 0 || Boolean(ResultsRenderer)) ? () => latestRef.current.imageExport?.downloadSvg(paneId) : null,
              onCopyLatex: hasImageExport && !TableRenderer && !ResultsRenderer && !isPolar && !isEye && paneTraces.length > 0 ? () => latestRef.current.imageExport?.copyLatex(paneId) : null,
              onExportOptions: hasImageExport && (eyeChrome?.ready || traceNamesInPane.length > 0 || Boolean(ResultsRenderer)) ? () => latestRef.current.imageExport?.openDialog(paneId) : null,
              onExportData: hasImageExport && (traceNamesInPane.length > 0 || Boolean(ResultsRenderer)) ? () => latestRef.current.imageExport?.openDialog(paneId, 'csv') : null,
              onClose: canClose || isEye ? closePane : null,
            }} />
        </PaneHeader>
      )}

      {showSamplesCallout && samplesCallout && (
        <PopoverAt label="Samples too dense" at={samplesCallout} onClose={() => setSamplesCallout(null)}>
          <div className="ph-samples-callout" data-testid="samples-callout" role="status">
            <p className="t-body"><strong>Samples are on</strong>, but the points are too dense to draw at this zoom. Zoom in about {formatCount(samplesZoomFactor)}× to see them: right-drag across a narrower range.</p>
            <div className="ph-samples-callout__actions">
              <Btn small onClick={() => setSamplesCallout(null)}>Dismiss</Btn>
              <Btn small variant="solid" onClick={() => {
                const zoom = plotView?.x ? zoomXByFactor({ left: plotView.x[0], right: plotView.x[1] }, samplesZoomFactor * 1.1, xScale) : null;
                if (zoom) paneDispatch({ type: 'SET_PANE_ZOOM', payload: { paneId, zoom } });
                setSamplesCallout(null);
              }}>Zoom in {formatCount(samplesZoomFactor)}×</Btn>
            </div>
          </div>
        </PopoverAt>
      )}

      {/* overflow hidden: pane content must never paint over (and steal clicks from) the next pane's header */}
      <div onClick={() => { if (traceNamesInPane.length === 0 && !isActive) paneDispatch({ type: 'SET_ACTIVE_PANE', payload: paneId }); }} style={{ flex: 1, position: 'relative', minHeight: 0, overflow: 'hidden', containerType: 'size' }}>
        {isEye ? eyePlot : ResultsRenderer && displayState !== 'picker' ? (
          <ResultsRenderer paneId={paneId} />
        ) : TableRenderer && displayState !== 'picker' ? (
          <TableRenderer paneId={paneId} />
        ) : RadialRenderer && traceNamesInPane.length > 0 ? (
          <RadialRenderer paneId={paneId} fitRequest={radialFitRequest} />
        ) : traceNamesInPane.length === 0 ? (
          <EmptyChartPane mode={hasAnyTraces ? 'traces' : 'files'} paneId={paneId} compact={compactEmpty} types={Object.values(paneTypes)} currentType={currentType} displayState={displayState} onSelectType={selectPaneType} />
        ) : extent === null ? (
          <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--dim)', fontSize: 'var(--font-title)' }}>No visible traces in this pane.</div>
        ) : (
          <div data-testid={`chart-plot-${paneId}`} data-line-labels={settings.showLineLabels ? 'on' : 'off'} ref={chartAreaRef} onMouseDownCapture={(e) => { lastPointerClientXRef.current = e.clientX; lastPointerClientYRef.current = e.clientY; lastPointerButtonRef.current = e.button; lastCtrlPanRef.current = e.button === 0 && (isPanModifier(e) || isBoxZoomPress(e) || (isApplePlatform && e.ctrlKey)); }} onDoubleClick={handleDoubleClick} onMouseMoveCapture={(e) => { lastPointerClientXRef.current = e.clientX; lastPointerClientYRef.current = e.clientY; legendDodge.onPointerMove(e.clientX, e.clientY, hoverRows.map(row => ({ x: row.placement.freq, y: row.placement.amp }))); }} onMouseDown={handleContainerMouseDown} style={{ height: '100%', isolation: 'isolate', background: 'var(--plot)', cursor: draggingRefLineId !== null ? 'grabbing' : hoveredPaneRefLineType !== null ? (hoveredPaneRefLineType === 'h' ? 'ns-resize' : 'ew-resize') : undefined }}>
            <div style={{ position: 'relative', height: omitted ? 'calc(100% - 18px)' : '100%' }} onClick={event => {
              const target = event.target;
              if (!(target instanceof Element) || !target.closest('.recharts-cartesian-axis-tick-value')) return;
              const axis = target.closest('.recharts-xAxis') ? 'x' : 'y';
              setAxisMenu({ axis, at: { x: event.clientX, y: event.clientY } });
            }}>{chartPlot}{plotOverlay}</div>
            {omitted > 0 && <div className="t-caption" style={{ color: 'var(--text-muted)', textAlign: 'center' }}>{omitted} points ≤ 0 not shown</div>}
            {axisMenu && axes && <PopoverAt label={`${axisMenu.axis.toUpperCase()} axis`} at={axisMenu.at} onClose={() => setAxisMenu(null)}>
              <div className="axis-pop" onClick={event => event.stopPropagation()}>
                <AxisScaleChoices axis={axisMenu.axis} axes={axes} />
                <AxisRangeControls
                  axis={axisMenu.axis}
                  showFit={false}
                  x={{ domain: axes.xDomain, scale: axes.effectiveXScale, unit: axes.xUnit, perDiv: axes.x, onSetRange: axes.onSetXRange, onFit: axes.onFitX }}
                  y={{ domain: axes.yDomain, scale: axes.effectiveYScale, unit: axes.yUnit, perDiv: axes.y, onSetRange: axes.onSetYRange, onFit: axes.onFitY }}
                />
                <div className="axis-pop-actions">
                  <Btn small onClick={axisMenu.axis === 'x' ? axes.onFitX : axes.onFitY}>Fit {axisMenu.axis.toUpperCase()}</Btn>
                  <Btn small onClick={() => window.dispatchEvent(new CustomEvent('mergen-previous-zoom', { detail: paneId }))}>Previous zoom</Btn>
                </div>
              </div>
            </PopoverAt>}
            {scaleAnchor && axes && <PopoverAt label={`${paneDisplayTitle} axes`} at={scaleAnchor} onClose={() => setScaleAnchor(null)} keepAnchorVisible>
              <div className="axis-pop" onClick={event => event.stopPropagation()}>
                <AxisRangeControls
                  x={{ domain: axes.xDomain, scale: axes.effectiveXScale, unit: axes.xUnit, perDiv: axes.x, onSetRange: axes.onSetXRange, onFit: axes.onFitX }}
                  y={{ domain: axes.yDomain, scale: axes.effectiveYScale, unit: axes.yUnit, perDiv: axes.y, onSetRange: axes.onSetYRange, onFit: axes.onFitY }}
                />
                <div className="axis-pop-actions">
                  <Btn small onClick={() => { axes.onFitX(); axes.onFitY(); }}>Fit both</Btn>
                  <Btn small onClick={() => window.dispatchEvent(new CustomEvent('mergen-previous-zoom', { detail: paneId }))}>Previous zoom</Btn>
                </div>
              </div>
            </PopoverAt>}
            {plotView && triggers.length > 0 ? <TriggerMarkers triggers={triggers} plotView={plotView} xScale={xScale} yScale={yScale} /> : null}
            {settings.showReferenceLines && plotView && (
              <ChartReferenceEdgeTags
                paneRefLines={paneRefLines} plotView={plotView} activePaneTrace={activePaneTrace}
                yUnit={axisInfo.yUnit} litId={litPaneRefLineId}
                onReveal={(line, range) => {
                  if (line.type === 'v') {
                    const zoom = centerXDomain(line.value, visibleXSpan, paneDataBounds);
                    paneDispatch({ type: 'SET_PANE_ZOOM', payload: { paneId, zoom } });
                  } else {
                    const zoom = centerYDomain(line.value, range[0], range[1]);
                    paneDispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId, zoom } });
                  }
                }}
                onHover={id => refLineDispatch({ type: 'SET_HOVERED', payload: id })}
              />
            )}
            <ChartHoverLegend
              paneId={paneId} hoverFreq={hoverFreq} hoverRows={hoverRows} visibleXSpan={visibleXSpan}
              xFormat={xFormat} legendRef={legendDodge.legendRef}
              corner={legendDodge.corner} style={legendDodge.style}
            />
          </div>
        )}
      </div>
      {contextMenu?.kind === 'marker' && <MarkerContextMenu index={contextMenu.index} at={contextMenu.at} onClose={closeContextMenu} />}
      {contextMenu?.kind === 'plot' && <ContextMenu label="Plot menu" at={contextMenu.at} onClose={closeContextMenu} entries={plotMenuEntries(contextMenu.at)} />}
      {contextMenu?.kind === 'header' && <PaneHeaderContextMenu paneId={paneId} name={paneDisplayTitle} at={contextMenu.at} onClose={closeContextMenu}
        onClosePane={canClose || isEye ? () => { void closePane(true); } : undefined} />}
      {lineMenu && (() => {
        const { refLines, allKnownTraces, tracePaneMap, panes } = latestRef.current;
        const line = refLines.find(item => item.id === lineMenu.lineId);
        if (!line) return null;
        const name = line.label ?? (line.type === 'v' ? 'V' : 'H');
        const entries = allKnownTraces.map(trace => ({ trace, paneIds: tracePaneMap[trace.name] ?? [] }));
        const close = () => setLineMenu(null);
        const toggle = (target: string) => {
          if (line.paneIds.includes(target)) changeLine({ type: 'REMOVE_LINE_PANE', payload: { lineId: line.id, paneId: target, axisUnit: linePaneAxisUnit(line, target, entries) } }, `Removed ${name} from ${paneName(panes, target)}`);
          else changeLine({ type: 'ADD_LINE_PANE', payload: { lineId: line.id, paneId: target, panes, entries } }, `${name} also shown in ${paneName(panes, target)}`);
          close();
        };
        const suffix = line.paneIds.length > 1 ? ` from ${line.paneIds.length} panes` : ` from ${paneName(panes, line.paneIds[0] ?? paneId)}`;
        return (
          <PopoverAt label={`${name} menu`} at={lineMenu.at} onClose={close}>
            {lineMenu.mode === 'showin'
              ? <KitMenu label="Show in" title="Show in" checklist style={{ width: 220 }} entries={lineShowInEntries(lineShowInChoices(line, panes, entries), toggle)} />
              : <KitMenu label={`${name} line`} entries={lineContextEntries({
                  label: name, kind: line.type, paneName: paneName(panes, paneId),
                  onShowIn: () => setLineMenu({ ...lineMenu, mode: 'showin' }),
                  onEdit: () => { close(); const input = document.querySelector<HTMLInputElement>(`[data-testid="ref-line-row-${name}"] input`); input?.focus(); input?.select(); },
                  onListCrossings: () => { close(); listCrossings?.(line.id); },
                  onRemoveHere: () => { changeLine({ type: 'REMOVE_LINE_PANE', payload: { lineId: line.id, paneId, axisUnit: linePaneAxisUnit(line, paneId, entries) } }, `Removed ${name} from ${paneName(panes, paneId)}`); close(); },
                  onDelete: () => { changeLine({ type: 'REMOVE_LINE', payload: line.id }, `Deleted ${name}${suffix}`, 'delete'); close(); },
                })} />}
          </PopoverAt>
        );
      })()}
    </div>
  );
});

export const ChartPane = React.memo(function ChartPane({ paneId, hideXTicks: hideXTicksProp = false, exportView, onHeaderClose }: ChartPaneProps) {
  const isExport = exportView !== undefined;
  const imageExport = usePaneImageExport();
  const aggregate = useOptionalAggregateWorkspace();
  const ask = useAsk();
  const toast = useOptionalToast();
  const historyDispatch = aggregate?.historyDispatch;
  const revision = aggregate?.state.revision;
  const { panes, activePaneId, tracePaneMap, paneActiveTraceMap, paneXZooms, paneYZooms } = usePaneState();
  const { markers, selectedMkrIdx, armed } = useMarkerState();
  const markerDispatch = useMarkerDispatch();
  const { refLines, refMode, selectedRefLineId, hoveredRefLineId } = useRefLineCoreState();
  const refLineDispatch = useRefLineDispatch();
  const publishPaneView = usePaneViewPublisher();
  const { selectedTraceName, traceHueSlots, paneAssignmentWarning, huePalette } = useUiState();
  const resolveColor = useTraceColors(exportView?.colorTheme, exportView?.paperTone);
  const traceSymbol = useTraceSymbols(isExport ? 'always' : undefined);
  const uiDispatch = useUiDispatch();
  const paneDispatch = usePaneDispatch();
  const importFiles = useFileImport();
  const { allTraces, allKnownTraces, allDisplayTraces, vis } = useTraceState();
  const { files, liveFileIds } = useFileState();
  const runningFileIds = useRunningDeviceFiles();
  const rawTableView = useTableView(paneId);
  const { colors } = useTheme();

  const rawPane = panes.find((item) => item.id === paneId) || panes[0];
  const prevPaneRef = useRef<Pane | undefined>(undefined);
  const pane = useMemo(() => {
    if (!rawPane) {
      prevPaneRef.current = undefined;
      return undefined;
    }
    const prev = prevPaneRef.current;
    if (prev && samePane(prev, rawPane)) return prev;
    prevPaneRef.current = rawPane;
    return rawPane;
  }, [rawPane]);

  const latestRef = useRef<ChartPaneLatest>({
    aggregate, revision, pane, panes, tracePaneMap, allTraces, allKnownTraces, allDisplayTraces, vis,
    activePaneId, markers, armed, refLines, refMode, hoveredRefLineId, selectedTraceName,
    imageExport, toastShow: toast?.show, paneDispatch, markerDispatch, refLineDispatch, uiDispatch, historyDispatch,
  });
  latestRef.current = {
    aggregate, revision, pane, panes, tracePaneMap, allTraces, allKnownTraces, allDisplayTraces, vis,
    activePaneId, markers, armed, refLines, refMode, hoveredRefLineId, selectedTraceName,
    imageExport, toastShow: toast?.show, paneDispatch, markerDispatch, refLineDispatch, uiDispatch, historyDispatch,
  };

  const stablePaneDispatch = useCallback<React.Dispatch<PaneAction>>(action => latestRef.current.paneDispatch(action), []);
  const stableMarkerDispatch = useCallback<React.Dispatch<MarkerAction>>(action => latestRef.current.markerDispatch(action), []);
  const stableRefLineDispatch = useCallback<React.Dispatch<RefLineAction>>(action => latestRef.current.refLineDispatch(action), []);
  const stableUiDispatch = useCallback<React.Dispatch<UiAction>>(action => latestRef.current.uiDispatch(action), []);
  const stableHistoryDispatch = useCallback<React.Dispatch<WorkspaceEngineAction>>(action => latestRef.current.historyDispatch?.(action), []);
  const getDropHintInput = useCallback((): Omit<DropHintInput, 'drag'> => ({
    pane: latestRef.current.pane ?? { id: paneId, title: '', renderMode: 'cartesian', typed: false, xLinkGroup: null, resultsSource: null, settings: defaultPaneSettings() },
    panes: latestRef.current.panes,
    traces: latestRef.current.allKnownTraces,
    memberships: latestRef.current.tracePaneMap,
    displays: latestRef.current.allDisplayTraces,
  }), [paneId]);

  const prevTraceNamesRef = useRef<string[]>(EMPTY_STRING_ARRAY);
  const traceNamesInPane = useMemo(() => {
    const next = Object.entries(tracePaneMap)
      .filter(([_, ids]) => ids.includes(paneId))
      .map(([name]) => name);
    const stable = stabilizeArray(prevTraceNamesRef.current, next, (a, b) => a === b, EMPTY_STRING_ARRAY);
    prevTraceNamesRef.current = stable;
    return stable;
  }, [tracePaneMap, paneId]);

  const sourceTraces = usePaneTraces(traceNamesInPane);
  const eyeCards = usePaneEyeCards(sourceTraces, !isExport && pane?.renderMode === 'cartesian');

  const prevMembersRef = useRef<Trace[]>(EMPTY_TRACES);
  const paneMembers = useMemo(() => {
    const next = allTraces.filter(trace => traceNamesInPane.includes(trace.name));
    const stable = stabilizeArray(prevMembersRef.current, next, (a, b) => a === b, EMPTY_TRACES);
    prevMembersRef.current = stable;
    return stable;
  }, [allTraces, traceNamesInPane]);

  const prevVisRef = useRef<Readonly<Record<string, boolean>>>(EMPTY_VIS);
  const paneVis = useMemo(() => {
    const next: Record<string, boolean> = {};
    for (const name of traceNamesInPane) {
      if (Object.prototype.hasOwnProperty.call(vis, name)) {
        next[name] = vis[name] as boolean;
      }
    }
    const stable = stabilizeRecord(prevVisRef.current, next);
    prevVisRef.current = stable;
    return stable;
  }, [traceNamesInPane, vis]);

  const prevLinkedFitRef = useRef<{ min: number; max: number } | null>(null);
  const linkedPeersList = useMemo(() => linkedPeers(panes, paneId), [panes, paneId]);
  const linkedFit = useMemo(() => {
    if (linkedPeersList.length === 0) {
      prevLinkedFitRef.current = null;
      return null;
    }
    const next = fittedXBounds([paneId, ...linkedPeersList], allTraces, tracePaneMap, vis);
    const prev = prevLinkedFitRef.current;
    if (next === null) {
      prevLinkedFitRef.current = null;
      return null;
    }
    if (prev && prev.min === next.min && prev.max === next.max) return prev;
    prevLinkedFitRef.current = next;
    return next;
  }, [linkedPeersList, paneId, allTraces, tracePaneMap, vis]);

  // While a device is still measuring, the X axis already shows the whole reading, in every linked pane.
  const xRangeTraces = useMemo(() => (linkedPeersList.length === 0 ? sourceTraces : allTraces.filter(trace => vis[trace.name]
    && [paneId, ...linkedPeersList].some(id => tracePaneMap[trace.name]?.includes(id)))),
  [linkedPeersList, sourceTraces, allTraces, vis, paneId, tracePaneMap]);
  const previewFileIds = useMemo(() => {
    if (isExport || !liveFileIds?.length || rawPane?.renderMode !== 'cartesian') return EMPTY_STRING_ARRAY;
    return liveFileIds.filter(fileId => xRangeTraces.some(trace => rawTraceFileId(trace, files) === fileId));
  }, [isExport, liveFileIds, rawPane?.renderMode, xRangeTraces, files]);
  const previews = useLivePreviews(previewFileIds);
  const previewZoom = paneXZooms[paneId] ?? null;
  const drawn = useMemo(() => {
    if (!previews) return null;
    const { cursors } = paneCapture(sourceTraces, files, previews);
    const { end } = paneCapture(xRangeTraces, files, previews);
    const draw = (trace: Trace): Trace => {
      const fileId = rawTraceFileId(trace, files);
      const preview = fileId === null ? undefined : previews.get(fileId);
      return preview ? previewTrace(trace, preview, previewZoom) : trace;
    };
    const members = paneMembers.map(draw);
    const byId = new Map(members.map(trace => [trace.id, trace]));
    const traces = sourceTraces.map(trace => byId.get(trace.id) ?? trace);
    let range = linkedFit;
    if (end !== null) {
      let min = linkedFit?.min ?? Infinity;
      let max = Math.max(end, linkedFit?.max ?? end);
      if (!linkedFit) {
        for (const trace of traces) {
          min = Math.min(min, trace.data[0]?.freq ?? Infinity);
          max = Math.max(max, trace.data.at(-1)?.freq ?? max);
        }
      }
      if (Number.isFinite(min) && max > min) range = { min, max };
    }
    return { cursors, members, traces, range };
  }, [previews, sourceTraces, paneMembers, xRangeTraces, files, previewZoom, linkedFit]);

  const deviceTriggers = useDeviceTriggers();
  const paneTriggers = useMemo((): readonly PaneTrigger[] => {
    if (isExport || deviceTriggers.length === 0 || rawPane?.renderMode !== 'cartesian') return NO_TRIGGERS;
    const found = deviceTriggers.flatMap((trigger): PaneTrigger[] => {
      const shown = (drawn?.traces ?? sourceTraces).filter(trace => trace.domain === 'time' && rawTraceFileId(trace, files) === trigger.fileId);
      const start = shown[0]?.data[0]?.freq;
      const end = previews?.get(trigger.fileId)?.endX ?? shown[0]?.data.at(-1)?.freq;
      if (start === undefined || end === undefined || !(end > start)) return [];
      return [{ trigger, record: { start, end }, yUnits: [...new Set(shown.map(trace => trace.units.y ?? ''))] }];
    });
    return found.length ? found : NO_TRIGGERS;
  }, [isExport, deviceTriggers, rawPane?.renderMode, drawn, sourceTraces, files, previews]);

  const prevMarkersRef = useRef<readonly { marker: Marker; index: number }[]>(EMPTY_PANE_MARKERS);
  const paneSourceMarkers = useMemo(() => {
    const next = markers.flatMap((marker, index) => traceNamesInPane.includes(marker.trace) ? [{ marker, index }] : []);
    const stable = stabilizeReadonlyArray(
      prevMarkersRef.current,
      next,
      (a, b) => a.index === b.index && a.marker === b.marker,
      EMPTY_PANE_MARKERS,
    );
    prevMarkersRef.current = stable;
    return stable;
  }, [markers, traceNamesInPane]);

  const selectedPaneMkrIdx = paneSourceMarkers.some(item => item.index === selectedMkrIdx) ? selectedMkrIdx : -1;

  const prevRefLinesRef = useRef<readonly RefLine[]>(EMPTY_REF_LINES);
  const paneSourceRefLines = useMemo(() => {
    const next = refLines.filter(line => line.paneIds.includes(paneId));
    const stable = stabilizeReadonlyArray(prevRefLinesRef.current, next, (a, b) => a === b, EMPTY_REF_LINES);
    prevRefLinesRef.current = stable;
    return stable;
  }, [refLines, paneId]);

  const rawLitRefLineId = hoveredRefLineId ?? selectedRefLineId;
  const litPaneRefLineId = rawLitRefLineId !== null && paneSourceRefLines.some(line => line.id === rawLitRefLineId) ? rawLitRefLineId : null;
  const selectedPaneRefLineId = selectedRefLineId !== null && paneSourceRefLines.some(line => line.id === selectedRefLineId) ? selectedRefLineId : null;
  const hoveredPaneRefLineType = hoveredRefLineId !== null ? (paneSourceRefLines.find(line => line.id === hoveredRefLineId)?.type ?? null) : null;

  const allColorAssignments = useMemo(
    () => allocateTraceColors(allKnownTraces, new Map(Object.entries(traceHueSlots))),
    [allKnownTraces, traceHueSlots],
  );
  const prevAssignmentsRef = useRef<ReadonlyMap<string, TraceColorAssignment>>(EMPTY_ASSIGNMENTS);
  const paneColorAssignments = useMemo(() => {
    const next = new Map<string, TraceColorAssignment>();
    for (const trace of paneMembers) {
      const assignment = allColorAssignments.get(trace.id);
      if (assignment) next.set(trace.id, assignment);
    }
    const stable = stabilizeMap(prevAssignmentsRef.current, next, EMPTY_ASSIGNMENTS, sameColorAssignment);
    prevAssignmentsRef.current = stable;
    return stable;
  }, [paneMembers, allColorAssignments]);

  const prevColorMapRef = useRef<ReadonlyMap<string, string>>(EMPTY_COLOR_MAP);
  const paneColorMap = useMemo(() => {
    const next = new Map<string, string>();
    for (const trace of paneMembers) {
      next.set(trace.name, resolveColor(trace));
    }
    for (const { marker } of paneSourceMarkers) {
      if (marker.trace && !next.has(marker.trace)) {
        const trace = allTraces.find(item => item.name === marker.trace);
        next.set(marker.trace, trace ? resolveColor(trace) : 'var(--accent)');
      }
    }
    const stable = stabilizeMap(prevColorMapRef.current, next, EMPTY_COLOR_MAP);
    prevColorMapRef.current = stable;
    return stable;
  }, [paneMembers, paneSourceMarkers, allTraces, resolveColor]);

  const prevSymbolMapRef = useRef<ReadonlyMap<string, SymbolKind | null>>(EMPTY_SYMBOL_MAP);
  const paneSymbolMap = useMemo(() => {
    const next = new Map<string, SymbolKind | null>();
    for (const trace of paneMembers) {
      next.set(trace.id, traceSymbol(trace.id));
    }
    const stable = stabilizeMap(prevSymbolMapRef.current, next, EMPTY_SYMBOL_MAP);
    prevSymbolMapRef.current = stable;
    return stable;
  }, [paneMembers, traceSymbol]);

  const prevTableRef = useRef<TableView | null>(null);
  const tableView = useMemo<TableView | null>(() => {
    if (pane?.renderMode !== 'table') {
      prevTableRef.current = null;
      return null;
    }
    const prev = prevTableRef.current;
    if (
      prev
      && prev.xGroup === rawTableView.xGroup
      && prev.settings.range === rawTableView.settings.range
      && sameTableVisible(prev.visible, rawTableView.visible)
      && prev.traces.length === rawTableView.traces.length
      && prev.traces.every((t, i) => t === rawTableView.traces[i])
    ) {
      return prev;
    }
    prevTableRef.current = rawTableView;
    return rawTableView;
  }, [pane?.renderMode, rawTableView]);

  const eyeOwner = pane?.renderMode === 'eye'
    ? aggregate?.state.analysis.analyses.find(item => item.toolId === 'eye-diagram' && item.ownedPaneId === paneId)
    : undefined;
  const eyeSource = eyeOwner && allKnownTraces.find(trace => trace.id === eyeOwner.source.traceId);
  const traceById = useMemo(() => new Map(allKnownTraces.map(trace => [trace.id, trace])), [allKnownTraces]);
  const liveWord = useMemo((): 'live' | 'paused' | null => {
    if (!pane || !liveFileIds || liveFileIds.length === 0) return null;
    const showsAny = (fileIds: readonly string[]): boolean => {
      if (pane.renderMode === 'table' && tableView) {
        return tableView.traces.some(trace => isTraceFromLiveFiles(trace, files, fileIds, traceById));
      }
      if (pane.renderMode === 'eye') {
        return Boolean(eyeSource && isTraceFromLiveFiles(eyeSource, files, fileIds, traceById));
      }
      return sourceTraces.some(trace => isTraceFromLiveFiles(trace, files, fileIds, traceById));
    };
    if (!showsAny(liveFileIds)) return null;
    return runningFileIds.length > 0 && showsAny(runningFileIds) ? 'live' : 'paused';
  }, [pane, tableView, eyeSource, sourceTraces, files, liveFileIds, runningFileIds, traceById]);

  if (!pane) return null;

  const paneDisplayTitle = paneName(panes, paneId);
  const canClose = panes.length > 1;
  const compactEmpty = panes.length > 2;
  const isActive = activePaneId === paneId;
  const hasAggregate = aggregate !== null;
  const hasImageExport = imageExport !== null;
  const currentXZoom = paneXZooms[paneId] || null;
  const currentYZoom = paneYZooms[paneId] ?? null;
  const activeTraceName = paneActiveTraceMap[paneId] ?? null;
  const hasAnyTraces = allTraces.length > 0;
  const selectedPaneTraceName = selectedTraceName && traceNamesInPane.includes(selectedTraceName) ? selectedTraceName : null;
  const paneDropWarning = !isExport && paneAssignmentWarning?.source === 'drop' && paneAssignmentWarning.paneId === paneId ? paneAssignmentWarning.message : null;

  const render = (eyePlot?: React.ReactNode, eyeChrome?: EyePaneChrome) => (
    <ChartPaneInner
      paneId={paneId}
      pane={pane}
      hideXTicksProp={hideXTicksProp}
      exportView={exportView}
      paneDisplayTitle={paneDisplayTitle}
      onHeaderClose={onHeaderClose}
      canClose={canClose}
      compactEmpty={compactEmpty}
      isActive={isActive}
      hasAggregate={hasAggregate}
      hasImageExport={hasImageExport}
      currentXZoom={currentXZoom}
      currentYZoom={currentYZoom}
      activeTraceName={activeTraceName}
      traceNamesInPane={traceNamesInPane}
      sourceTraces={drawn?.traces ?? sourceTraces}
      eyeCards={eyeCards}
      paneMembers={drawn?.members ?? paneMembers}
      paneVis={paneVis}
      hasAnyTraces={hasAnyTraces}
      linkedFit={drawn ? drawn.range : linkedFit}
      paneSourceMarkers={paneSourceMarkers}
      selectedPaneMkrIdx={selectedPaneMkrIdx}
      paneSourceRefLines={paneSourceRefLines}
      litPaneRefLineId={litPaneRefLineId}
      selectedPaneRefLineId={selectedPaneRefLineId}
      hoveredPaneRefLineType={hoveredPaneRefLineType}
      selectedPaneTraceName={selectedPaneTraceName}
      paneDropWarning={paneDropWarning}
      hasLiveTrace={liveWord !== null}
      liveWord={liveWord ?? 'paused'}
      captureCursors={drawn?.cursors ?? NO_CURSORS}
      triggers={paneTriggers}
      huePalette={huePalette}
      paneColorMap={paneColorMap}
      paneSymbolMap={paneSymbolMap}
      paneColorAssignments={paneColorAssignments}
      tableView={tableView}
      eyeOwner={eyeOwner}
      eyeSourceName={eyeSource ? eyeSource.dn || eyeSource.name : undefined}
      eyeChrome={eyeChrome}
      eyePlot={eyePlot}
      colors={colors}
      ask={ask}
      importFiles={importFiles}
      publishPaneView={publishPaneView}
      paneDispatch={stablePaneDispatch}
      markerDispatch={stableMarkerDispatch}
      refLineDispatch={stableRefLineDispatch}
      uiDispatch={stableUiDispatch}
      historyDispatch={stableHistoryDispatch}
      getDropHintInput={getDropHintInput}
      latestRef={latestRef}
    />
  );
  return eyeOwner ? <EyePane paneId={paneId}>{render}</EyePane> : render();
});
