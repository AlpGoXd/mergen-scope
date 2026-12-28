import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isPanModifier } from '../../domain/platform-keys';
import type { PlotWheelAction } from '../../domain/chart/wheel-gesture';
import { listenPlotWheel } from '../../hooks/wheel-gestures';
import type { ReactNode } from 'react';
import { eyeResultOf, useCachedAnalysisResult } from '../../hooks/use-analysis-cache';
import { useAnalysisContext } from '../../hooks/use-analysis-context';
import { useTraceColors } from '../../hooks/use-trace-colors';
import type { RasterEye } from '../../stores/eye-worker';
import type { EyeRaster } from '../../domain/analysis/eye/signal';
import { useAnalysisState } from '../../stores/analysis-store';
import { usePaneDispatch, usePaneState } from '../../stores/pane-store';
import { useUiState } from '../../stores/ui-store';
import { formatAxisBound } from '../../domain/chart/axis-range';
import type { AxisRange } from '../../domain/chart/axis-range';
import { axisValueToPixel, panXDomain, pixelToAxisValue, scrollPanXDomain } from '../../domain/chart/plot-coords';
import { oklchHue } from '../../domain/color-hue';
import { exportTraceName } from '../../domain/export-plot';
import { formatCount, formatScalarWithUnit, makeYAxisTickFormatter } from '../../domain/format';
import { makeNiceTicks } from '../../domain/trace-math';
import { eyeMaskHitsText } from '../../domain/analysis/eye/card-view';
import { eyeBerLabel } from '../../domain/analysis/eye/statistics';
import { eyeRamp, eyeRampCss, eyeRampStops, eyeShading, eyeShadingOptions, eyeUsesDarkPlot } from '../../domain/analysis/eye/colour-maps';
import type { EyeShading } from '../../domain/analysis/eye/colour-maps';
import { EYE_CROSSING_RADIUS, EYE_OPENING_TICK_HALF, EYE_OVERLAY_HALO_WIDTH, eyeCountAt, eyeOpeningTagPositions, eyeRasterSize, eyeXTicks, paintEyeDensity, validEyeRange, visibleEyeCrossings, visibleEyeMask, zoomEyeRange } from '../../domain/analysis/eye/eye-pane-model';
import type { EyeViewport } from '../../domain/analysis/eye/eye-pane-model';
import { foldEye } from '../../domain/analysis/eye/signal';
import type { EyeFold, EyeHistogram, EyeOverlay, EyeResult } from '../../domain/analysis/eye/types';
import type { EyeMaskResult } from '../../domain/analysis/eye/masks';
import type { AnalysisInstance } from '../../types/analysis-instance';
import { DEFAULT_EYE_SETTINGS } from '../../types/pane';
import type { EyePaneSettings, Pane } from '../../types/pane';
import { CardMsg } from '../analysis/kit/Analysis';
import type { ExportView } from '../chart/export/export-context';
import { Btn } from '../shared/Btn';
import './eye-pane.css';

export interface EyePaneChrome {
  readonly count: string | null;
  readonly scale: string | null;
  readonly legend: ReactNode;
  readonly overlayToggles: ReactNode;
  readonly yRange: AxisRange | null;
  readonly yUnit: string;
  readonly setYRange: (range: AxisRange | null) => void;
  readonly ready: boolean;
  readonly shadingOptions: ReturnType<typeof eyeShadingOptions>;
  readonly toggleOverlay: (key: EyeOverlayKey) => void;
}

type EyeOverlayKey = keyof EyePaneSettings['overlays'];
const DIRECT_OVERLAYS = [['opening', 'Opening'], ['crossings', 'Crossings']] as const;
const NO_OPENINGS: EyeOverlay['openings'] = [];

interface EyePaneProps {
  readonly paneId: string;
  readonly exportView?: ExportView;
  readonly pixelRatio?: number;
  readonly exportLegend?: boolean;
  readonly children?: (plot: ReactNode, chrome: EyePaneChrome) => ReactNode;
}

export function EyePane(props: EyePaneProps) {
  const { analyses } = useAnalysisState();
  const { panes } = usePaneState();
  const owner = analyses.find(item => item.toolId === 'eye-diagram' && item.ownedPaneId === props.paneId);
  const pane = panes.find(item => item.id === props.paneId);
  return owner && pane ? <OwnedEyePane key={owner.id} {...props} instance={owner} pane={pane} /> : null;
}

function OwnedEyePane({ paneId, instance, pane, exportView, pixelRatio, exportLegend = true, children }: EyePaneProps & {
  instance: AnalysisInstance;
  pane: Pane;
}) {
  const { inputs, traceById } = useAnalysisContext();
  const { result, stale, rasterEye } = useCachedAnalysisResult(instance, inputs, traceById, true);
  const eye = eyeResultOf(result);
  const fold = eye?.fold ?? eye?.foldBounds;
  const timing = eye?.timing;
  const trace = traceById.get(instance.source.traceId ?? '');
  const { theme } = useUiState();
  const colourTheme = exportView?.colorTheme ?? (theme === 'light' ? 'light' : 'dark');
  const shading = eyeShading(instance.params['shading']);
  const darkPlot = eyeUsesDarkPlot(shading);
  const resolveColor = useTraceColors(darkPlot && colourTheme === 'light' ? 'dark' : exportView?.colorTheme);
  const traceColor = trace ? resolveColor(trace) : 'var(--accent)';
  const hue = trace ? oklchHue(resolveColor(trace, 'palette-a')) ?? 0 : 0;
  const ramp = useMemo(() => eyeRamp(shading, colourTheme, hue), [shading, colourTheme, hue]);
  const legendRamp = useMemo(() => eyeRampCss(ramp), [ramp]);
  const shadingOptions = useMemo(() => eyeShadingOptions(colourTheme, hue), [colourTheme, hue]);
  const settings = pane.settings.eye ?? DEFAULT_EYE_SETTINGS;
  const { paneXZooms, paneYZooms } = usePaneState();
  const dispatch = usePaneDispatch();
  const xZoom = paneXZooms[paneId];
  const yZoom = paneYZooms[paneId];
  const view = useMemo(() => {
    if (!fold) return null;
    const [min, max] = fold.xSpanUI;
    const zoom = xZoom && validEyeRange({ min: xZoom.left, max: xZoom.right })
      ? panXDomain(xZoom, 0, 0, { min, max }) : null;
    const y = yZoom ?? settings.yRange;
    return {
      x: zoom ? { min: zoom.left, max: zoom.right } : { min, max },
      y: y && validEyeRange(y) ? y : { min: fold.ySpanV[0], max: fold.ySpanV[1] },
    };
  }, [fold, xZoom, yZoom, settings.yRange]);
  const voltages = eye?.levels?.voltages;
  const levelSpan = (voltages?.at(-1) ?? fold?.ySpanV[1] ?? 0) - (voltages?.[0] ?? fold?.ySpanV[0] ?? 0);
  const bitLengthS = timing?.bitLengthS ?? 0;
  const unit = trace?.units.y ?? 'V';
  const xTicks = view ? eyeXTicks(view.x, settings.xAxis, bitLengthS) : null;
  const yTicks = useMemo(() => {
    if (!view) return [];
    const { min, max } = view.y;
    // Near floating point precision, a tick step smaller than an ULP cannot advance.
    if (max - min < 16 * Number.EPSILON * Math.max(Math.abs(min), Math.abs(max))) return [min, max];
    return makeNiceTicks(view.y, 6) ?? [];
  }, [view]);
  const setSavedYRange = useCallback((range: AxisRange | null) => {
    if (range && !validEyeRange(range)) return;
    if (range !== settings.yRange) {
      dispatch({ type: 'SET_PANE_SETTINGS', payload: { paneId, patch: { eye: { ...settings, yRange: range } } } });
    }
  }, [dispatch, paneId, settings]);
  const setYRange = useCallback((range: AxisRange | null) => {
    if (yZoom) dispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId, zoom: null } });
    setSavedYRange(range);
  }, [dispatch, paneId, setSavedYRange, yZoom]);
  const fit = useCallback(() => {
    if (xZoom) dispatch({ type: 'SET_PANE_ZOOM', payload: { paneId, zoom: null } });
    setYRange(null);
  }, [dispatch, paneId, setYRange, xZoom]);
  const toggleOverlay = (key: EyeOverlayKey) => dispatch({
    type: 'SET_PANE_SETTINGS',
    payload: { paneId, patch: { eye: { ...settings, overlays: { ...settings.overlays, [key]: !settings.overlays[key] } } } },
  });
  useEffect(() => {
    if (exportView) return;
    const onFit = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      // Space and Fit all have already cleared the shared zoom entries.
      if (event.detail?.paneId === paneId || event.detail?.paneId === null) setSavedYRange(null);
    };
    window.addEventListener('mergen-fit-pane', onFit);
    return () => window.removeEventListener('mergen-fit-pane', onFit);
  }, [exportView, paneId, setSavedYRange]);

  const building = eye?.messages.some(message => message.code === 'building') === true;
  const waiting = !!exportView && (stale || building);
  const ready = !!(fold && view && xTicks && trace && !waiting);
  const plot = fold && view && xTicks && trace && !waiting
    ? <EyePlot pane={pane} fold={fold} rasterEye={rasterEye} view={view} levelSpan={levelSpan} xTicks={xTicks} yTicks={yTicks} unit={unit}
        bitLengthS={bitLengthS} traceName={exportTraceName(trace, true)} traceColor={traceColor} ramp={ramp} shading={shading}
        darkPlot={darkPlot}
        overlay={eye?.overlay ?? null} mask={eye?.mask} statistics={eye?.statistics}
        fit={fit} exportView={exportView} pixelRatio={pixelRatio} exportLegend={exportLegend} />
    : <div className="eye-pane eye-pane-message" data-testid={exportView ? undefined : 'eye-pane'} data-eye-unavailable={exportView && !waiting ? '' : undefined}>
        <CardMsg tone={building || stale ? 'info' : 'warning'} text={building ? 'Building eye…' : stale ? 'Updating the eye diagram.' : 'No eye diagram to show. Check the Eye diagram card.'} />
      </div>;
  const yStep = yTicks[1] !== undefined && yTicks[0] !== undefined ? yTicks[1] - yTicks[0] : null;
  const scale = xTicks && yStep !== null
    ? `X ${formatAxisBound(xTicks.step, xTicks.unit, 6)}/div · Y ${formatAxisBound(yStep, unit)}/div` : null;
  return children ? children(plot, {
    count: timing ? `${formatCount(timing.uiCount)} UI folded` : null,
    legend: ready && settings.overlays.legend && <div className={`eye-legend eye-caption-mono${darkPlot ? ' eye-dark-plot' : ''}`}>
      rare <span aria-hidden="true" style={{ background: legendRamp }} /> often
    </div>,
    overlayToggles: ready && <div className="eye-header-toggles">
      {DIRECT_OVERLAYS.map(([key, label]) => <Btn key={key} small className="ph-samples"
        data-state={settings.overlays[key] ? 'on' : 'off'} aria-pressed={settings.overlays[key]}
        onClick={event => { event.stopPropagation(); toggleOverlay(key); }}>
        <span className="ph-samples-dot" aria-hidden="true" />{label}
      </Btn>)}
    </div>,
    scale, yRange: view?.y ?? null, yUnit: unit, setYRange, ready, shadingOptions, toggleOverlay,
  }) : plot;
}

function EyePlot({ pane, fold, rasterEye, view, levelSpan, xTicks, yTicks, unit, bitLengthS, traceName, traceColor, ramp, shading,
  darkPlot, overlay, mask, statistics, fit, exportView, pixelRatio, exportLegend }: {
  pane: Pane; fold: EyeFold | NonNullable<EyeResult['foldBounds']>; rasterEye?: RasterEye; view: EyeViewport; levelSpan: number; xTicks: ReturnType<typeof eyeXTicks>; yTicks: readonly number[];
  unit: string; bitLengthS: number; traceName: string; traceColor: string; ramp: Uint8ClampedArray; overlay: EyeOverlay | null;
  shading: EyeShading; darkPlot: boolean;
  mask?: EyeMaskResult;
  statistics?: EyeResult['statistics'];
  fit: () => void; exportView?: ExportView; pixelRatio?: number; exportLegend: boolean;
}) {
  const dispatch = usePaneDispatch();
  const paneId = pane.id;
  const settings = pane.settings.eye ?? DEFAULT_EYE_SETTINGS;
  const clip = useId();
  const gradient = useId();
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, ratio: 1 });
  const [histogram, setHistogram] = useState<EyeHistogram | null>(null);
  const [image, setImage] = useState<string>();
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const pan = useRef<{ id: number; x: number; y: number; start: EyeViewport } | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || exportView) return;
    const measure = () => {
      const width = el.clientWidth, height = el.clientHeight, ratio = window.devicePixelRatio || 1;
      setSize(prev => prev.width === width && prev.height === height && prev.ratio === ratio ? prev : { width, height, ratio });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [exportView]);

  const width = exportView?.width ?? size.width;
  const height = exportView?.height ?? size.height;
  const left = Math.min(57, width * 0.24);
  const top = Math.min(22, height * 0.25);
  const plotWidth = Math.max(0, width - left - Math.min(34, width * 0.22));
  const plotHeight = Math.max(0, height - top - Math.min(28, height * 0.3));
  const right = left + plotWidth;
  const bottom = top + plotHeight;
  const draw = plotWidth > 0 && plotHeight > 0;
  const ratio = pixelRatio ?? size.ratio;
  const { xBins, yBins } = draw ? eyeRasterSize(plotWidth, plotHeight, ratio) : { xBins: 0, yBins: 0 };
  const isExport = exportView !== undefined;
  const { x: { min: xMin, max: xMax }, y: { min: yMin, max: yMax } } = view;
  useLayoutEffect(() => {
    if (!draw) return;
    const raster: EyeRaster = { xBins, yBins, xSpanUI: [xMin, xMax], ySpanV: [yMin, yMax] };
    const rasterize = () => {
      if (rasterEye) return rasterEye(raster, setHistogram);
      if ('phaseUI' in fold) setHistogram(foldEye(fold, raster));
      return undefined;
    };
    if (isExport) return rasterize();
    let cancel: (() => void) | undefined;
    const timer = window.setTimeout(() => { cancel = rasterize(); }, 100);
    return () => { window.clearTimeout(timer); cancel?.(); };
  }, [draw, fold, rasterEye, isExport, xBins, yBins, xMin, xMax, yMin, yMax]);
  useLayoutEffect(() => {
    if (!draw) return;
    if (!histogram) {
      if (canvas.current) canvas.current.width = 0;
      return;
    }
    const target = isExport ? document.createElement('canvas') : canvas.current;
    const context = target?.getContext('2d');
    if (!target || !context) return;
    target.width = histogram.xBins;
    target.height = histogram.yBins;
    const pixels = context.createImageData(target.width, target.height);
    paintEyeDensity(pixels.data, histogram, ramp, settings.density);
    context.putImageData(pixels, 0, 0);
    if (isExport) setImage(target.toDataURL('image/png'));
  }, [draw, isExport, histogram, ramp, settings.density]);

  const plotX = useCallback((ui: number) => axisValueToPixel(ui, left, plotWidth, xMin, xMax) ?? left, [left, plotWidth, xMin, xMax]);
  const plotY = useCallback((y: number) => axisValueToPixel(y, top, plotHeight, yMin, yMax, true) ?? top, [top, plotHeight, yMin, yMax]);
  const dataX = (x: number) => pixelToAxisValue(x, left, plotWidth, view.x.min, view.x.max);
  const dataY = (y: number) => pixelToAxisValue(y, top, plotHeight, view.y.min, view.y.max, true);
  const setX = (next: AxisRange) => {
    const [min, max] = fold.xSpanUI;
    const zoom = panXDomain({ left: next.min, right: next.max }, 0, 0, { min, max });
    dispatch({ type: 'SET_PANE_ZOOM', payload: { paneId, zoom: zoom.left === min && zoom.right === max ? null : zoom } });
  };
  const setY = (next: AxisRange) => {
    if (validEyeRange(next)) dispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId, zoom: next } });
  };
  const inside = (x: number, y: number) => x >= left && x <= right && y >= top && y <= bottom;
  const applyWheel = (actions: readonly PlotWheelAction[]) => {
    const box = root.current?.getBoundingClientRect();
    if (!box) return;
    let nextX = view.x, nextY = view.y;
    for (const action of actions) {
      // The axes also accept the wheel. Pixel conversion pins their anchor to the nearest plot edge.
      if (action.kind === 'zoom-x') {
        const anchor = pixelToAxisValue(action.clientX - box.left, left, plotWidth, nextX.min, nextX.max);
        if (anchor !== null) nextX = zoomEyeRange(nextX, action.amount, anchor, 0.1, fold.xSpanUI[1] - fold.xSpanUI[0]);
      } else if (action.kind === 'pan-x') {
        const [min, max] = fold.xSpanUI;
        const next = scrollPanXDomain({ left: nextX.min, right: nextX.max }, action.amount / plotWidth, { min, max });
        if (next) nextX = { min: next.left, max: next.right };
      } else {
        // Shift+scroll has no offset here: it scales the levels, as scroll does.
        const anchor = pixelToAxisValue(action.clientY - box.top, top, plotHeight, nextY.min, nextY.max, true);
        const span = levelSpan > 0 ? levelSpan : fold.ySpanV[1] - fold.ySpanV[0];
        if (anchor !== null) nextY = zoomEyeRange(nextY, action.amount, anchor, 0.01 * span, 4 * span);
      }
    }
    if (nextX !== view.x) setX(nextX);
    if (nextY !== view.y) setY(nextY);
    dispatch({ type: 'SET_ACTIVE_PANE', payload: paneId });
  };
  const applyWheelRef = useRef(applyWheel);
  applyWheelRef.current = applyWheel;
  useEffect(() => {
    const el = root.current;
    if (!el || exportView || !draw) return;
    return listenPlotWheel(el, actions => applyWheelRef.current(actions),
      target => target instanceof Element && target.closest('button') !== null);
  }, [draw, exportView]);

  const formatYTick = makeYAxisTickFormatter(view.y, unit);
  const cursor = hover && inside(hover.x, hover.y) ? hover : null;
  const cursorUI = cursor ? dataX(cursor.x) : null;
  const cursorY = cursor ? dataY(cursor.y) : null;
  const cursorXText = cursorUI === null ? '' : `${formatAxisBound(cursorUI, 'UI', 2)} · ${formatAxisBound(cursorUI * bitLengthS * 1e12, 'ps', 3)}`;
  const legendWidth = 133;
  const showLegend = isExport && settings.overlays.legend && exportLegend && plotWidth >= legendWidth + 10 && plotHeight >= 24;
  const crossings = overlay && settings.overlays.crossings
    ? visibleEyeCrossings(overlay, view, { width: plotWidth, height: plotHeight }) : [];
  const showGrid = exportView?.appearance?.grid ?? pane.settings.gridMajor;
  const darkClass = darkPlot ? 'eye-dark-plot' : undefined;
  // Project the previous raster through the live axes until the new bins are ready.
  const imageLeft = histogram ? plotX(histogram.xSpanUI[0]) : left;
  const imageRight = histogram ? plotX(histogram.xSpanUI[1]) : right;
  const imageTop = histogram ? plotY(histogram.ySpanV[1]) : top;
  const imageBottom = histogram ? plotY(histogram.ySpanV[0]) : bottom;
  return (
    <div ref={root} className="eye-pane" data-testid={exportView ? undefined : 'eye-pane'} data-eye-ready="true"
      data-eye-x-range={`${xMin},${xMax}`} data-eye-y-range={`${yMin},${yMax}`} data-eye-density={settings.density} data-eye-shading={shading}
      onDoubleClick={exportView ? undefined : event => {
        if (event.target instanceof Element && !event.target.closest('button')) fit();
      }}
      onPointerDown={exportView ? undefined : event => {
        if (event.target instanceof Element && event.target.closest('button')) return;
        if (event.button !== 1 && !(event.button === 0 && isPanModifier(event))) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (!inside(event.clientX - box.left, event.clientY - box.top)) return;
        event.preventDefault();
        dispatch({ type: 'SET_ACTIVE_PANE', payload: paneId });
        pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: view };
        event.currentTarget.setPointerCapture(event.pointerId);
        setHover(null);
      }}
      onPointerMove={exportView ? undefined : event => {
        const dragging = pan.current;
        if (dragging?.id === event.pointerId) {
          const { start } = dragging;
          const dx = (dragging.x - event.clientX) / plotWidth * (start.x.max - start.x.min);
          const dy = (event.clientY - dragging.y) / plotHeight * (start.y.max - start.y.min);
          setX({ min: start.x.min + dx, max: start.x.max + dx });
          setY({ min: start.y.min + dy, max: start.y.max + dy });
          return;
        }
        const box = event.currentTarget.getBoundingClientRect();
        const x = event.clientX - box.left, y = event.clientY - box.top;
        setHover(inside(x, y) ? { x, y } : null);
      }}
      onLostPointerCapture={() => { pan.current = null; }}
      onPointerLeave={() => setHover(null)}>
      {draw && !exportView && <div className={`eye-raster ${darkClass ?? ''}`} style={{ left, top, width: plotWidth, height: plotHeight }}>
        <canvas ref={canvas} data-testid="eye-density" aria-hidden="true"
          style={{ left: imageLeft - left, top: imageTop - top, width: imageRight - imageLeft, height: imageBottom - imageTop }} />
      </div>}
      {draw && <svg className="eye-svg" width={width} height={height} role="img" aria-label={`Eye diagram for ${traceName}`}
        data-eye-export-ready={image ? '' : undefined} style={{ fontSize: exportView?.labelPx }}>
        <defs>
          <clipPath id={clip}><rect x={left} y={top} width={plotWidth} height={plotHeight} /></clipPath>
          {showLegend && exportView && <linearGradient id={gradient}>
            {eyeRampStops(ramp).map(stop => <stop key={stop.offset} offset={stop.offset} stopColor={stop.colour} />)}
          </linearGradient>}
        </defs>
        {exportView && <rect width={width} height={height} fill="var(--plot)" />}
        <g className={darkClass} clipPath={`url(#${clip})`}>
          {exportView && <rect x={left} y={top} width={plotWidth} height={plotHeight} fill="var(--plot)" />}
          {image && <image href={image} x={left} y={top} width={plotWidth} height={plotHeight} preserveAspectRatio="none" />}
          {showGrid && <g className="eye-grid" stroke="var(--grid)" strokeDasharray="3 3"
            strokeWidth={pane.settings.gridMajorThickness} opacity={pane.settings.gridMajorOpacity}>
            {xTicks.ticks.map(tick => <line key={tick.value} x1={plotX(tick.value)} x2={plotX(tick.value)} y1={top} y2={bottom} />)}
            {yTicks.map((value, index) => <line key={index} x1={left} x2={right} y1={plotY(value)} y2={plotY(value)} />)}
          </g>}
          {mask && settings.overlays.mask && <EyeMaskOverlay mask={mask} view={view} plotX={plotX} plotY={plotY} />}
          <EyeMeasurementOverlays openings={(settings.overlays.opening && overlay?.openings) || NO_OPENINGS}
            statistics={settings.overlays.berContour ? statistics : undefined}
            shift={(fold.xSpanUI[0] + fold.xSpanUI[1] - 1) / 2}
            crossings={crossings.map(({ x, y }) => ({ x: plotX(x), y: plotY(y) }))}
            plotX={plotX} plotY={plotY} plot={{ left, top, right, bottom }} unit={unit}
            fitX={xMin === fold.xSpanUI[0] && xMax === fold.xSpanUI[1]} />
          {crossings.map(({ x, y }) => <g key={`${x}:${y}`} fill="none">
            <circle cx={plotX(x)} cy={plotY(y)} r={EYE_CROSSING_RADIUS} stroke="var(--plot)" strokeWidth={EYE_OVERLAY_HALO_WIDTH} />
            <circle data-testid="eye-crossing" cx={plotX(x)} cy={plotY(y)} r={EYE_CROSSING_RADIUS} stroke="var(--text)" strokeWidth={1.5} />
          </g>)}
          {cursor && <path d={`M${left} ${cursor.y} H${right} M${cursor.x} ${top} V${bottom}`} fill="none"
            stroke="var(--text-muted)" strokeWidth={1} />}
        </g>
        <path d={`M${left} ${top} V${bottom} H${right}`} fill="none" stroke="var(--border-strong)" />
        <g fill="var(--muted)">
          <text x={left - 7} y={top - 8} textAnchor="end">{unit}</text>
          {yTicks.map((value, index) => plotY(value) >= top && plotY(value) <= bottom &&
            <text key={index} x={left - 7} y={plotY(value)} textAnchor="end" dominantBaseline="middle">{formatYTick(value).replace(/^-/, '−')}</text>)}
          {xTicks.ticks.map((tick, index) => {
            const skip = Math.ceil(xTicks.ticks.length * (xTicks.unit === 'ps' ? 50 : 30) / plotWidth);
            return index % skip === 0 && <text key={tick.value} x={plotX(tick.value)} y={bottom + 17} textAnchor="middle">{tick.label}</text>;
          })}
          <text data-testid="eye-x-unit" x={width - 5} y={bottom + 17} textAnchor="end">{xTicks.unit}</text>
        </g>
        {showLegend && exportView && <g className={darkClass} transform={`translate(${right - legendWidth - 5},${bottom - 25})`} fill="var(--text-muted)">
          <rect width={legendWidth} height={20} rx={3} fill="var(--plot)" stroke="var(--border)" />
          <text className="eye-caption-mono" x={5} y={10} dominantBaseline="central">rare</text>
          <rect x={40} y={6} width={44} height={8} fill={`url(#${gradient})`} />
          <text className="eye-caption-mono" x={89} y={10} dominantBaseline="central">often</text>
        </g>}
      </svg>}
      {cursor && cursorUI !== null && cursorY !== null && <>
        <span className="eye-cursor-x t-readout" style={{ left: Math.max(63, Math.min(width - 63, cursor.x)), top: bottom }}>
          {cursorXText.replaceAll(/(^| )-/g, '$1−')}
        </span>
        <div className="eye-cursor-card" data-testid="eye-cursor-card" style={{
          left: cursor.x + 168 > width ? Math.max(2, cursor.x - 168) : cursor.x + 10,
          top: Math.max(2, Math.min(height - 60, cursor.y + 10)),
        }}>
          <div className="eye-cursor-value t-readout">
            <span style={{ background: traceColor }} />{formatAxisBound(cursorY, unit)}
          </div>
          <div className="t-caption" title={traceName}>{traceName}</div>
          {histogram && <div className="t-caption">{formatCount(eyeCountAt(histogram, cursorUI, cursorY))} passes here</div>}
        </div>
      </>}
    </div>
  );
}

const EyeMaskOverlay = memo(function EyeMaskOverlay({ mask, view, plotX, plotY }: {
  mask: EyeMaskResult;
  view: EyeViewport;
  plotX: (ui: number) => number;
  plotY: (volts: number) => number;
}) {
  const { polygons, bars, marks } = visibleEyeMask(mask, view);
  const left = plotX(view.x.min);
  const right = plotX(view.x.max);
  const hitPath = marks.map(([x, y]) => `M${plotX(x) - 1.5} ${plotY(y)} a1.5 1.5 0 1 0 3 0 a1.5 1.5 0 1 0 -3 0`).join(' ');
  return <g data-testid="eye-mask">
    <g fill="var(--text)" fillOpacity={0.12} stroke="var(--text)" strokeWidth={1}>
      {polygons.map((points, index) => <polygon key={index} points={points.map(([x, y]) => `${plotX(x)},${plotY(y)}`).join(' ')} />)}
      {bars.map(({ limit, top, bottom }, i) => <g key={i}>
        <rect x={left} y={plotY(top)} width={right - left} height={plotY(bottom) - plotY(top)} stroke="none" />
        {limit >= bottom && limit <= top && <line x1={left} x2={right} y1={plotY(limit)} y2={plotY(limit)} />}
      </g>)}
    </g>
    {hitPath && <g fill="none">
      <path d={hitPath} stroke="var(--plot)" strokeWidth={2.5} />
      <path data-testid="eye-mask-hits" d={hitPath} stroke="var(--solid-danger)" />
    </g>}
    <text className="eye-caption-mono" x={left + 5} y={plotY(view.y.max) + 13} fill="var(--text)"
      stroke="var(--plot)" strokeWidth={3} paintOrder="stroke">{mask.name} · {eyeMaskHitsText(mask.hits)}</text>
  </g>;
});

function EyeMeasurementOverlays({ openings, statistics, shift, crossings, plotX, plotY, plot, unit, fitX }: {
  openings: EyeOverlay['openings'];
  statistics: EyeResult['statistics'];
  shift: number;
  crossings: readonly { readonly x: number; readonly y: number }[];
  plotX: (ui: number) => number;
  plotY: (y: number) => number;
  plot: { left: number; top: number; right: number; bottom: number };
  unit: string;
  fitX: boolean;
}) {
  const root = useRef<SVGGElement>(null);
  const [tagBoxes, setTagBoxes] = useState<{ openings: { height: DOMRect; width: DOMRect }[]; contours: DOMRect[] }>(
    { openings: [], contours: [] },
  );
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const elements = element.querySelectorAll<SVGGElement>('.eye-opening-tags');
    const tags = Array.from(elements).flatMap(group => {
      const [height, width] = group.querySelectorAll('text');
      return height && width ? [{ height, width }] : [];
    });
    // The text stays at the origin in its own coordinate system. Measuring its
    // box also accounts for the baseline and any font change after first paint.
    const contourTags = Array.from(element.querySelectorAll<SVGTextElement>('.eye-contour-tag'));
    const measure = () => setTagBoxes({
      openings: tags.map(({ height, width }) => ({ height: height.getBBox(), width: width.getBBox() })),
      contours: contourTags.map(tag => tag.getBBox()),
    });
    const observer = new ResizeObserver(measure);
    for (const { height, width } of tags) {
      observer.observe(height);
      observer.observe(width);
    }
    for (const tag of contourTags) observer.observe(tag);
    measure();
    return () => observer.disconnect();
  }, [openings, statistics, unit]);

  const eyes = openings.filter(eye => eye !== null);
  // A clean eye can open right up to the plot edges. Leave room for the cap strokes when fitted.
  const inset = EYE_OVERLAY_HALO_WIDTH / 2;
  const pixels = eyes.map(({ height, width }) => ({
    height: { x: plotX(height.x), top: plotY(height.y2), bottom: plotY(height.y1) },
    width: {
      left: fitX ? Math.max(plot.left + inset, plotX(width.x1)) : plotX(width.x1),
      right: fitX ? Math.min(plot.right - inset, plotX(width.x2)) : plotX(width.x2),
      y: plotY(width.y),
    },
  }));
  const contours = statistics?.contours.flatMap(contour => contour
    ? [contour.points.map(({ x, y }) => ({ x: plotX(x + shift), y: plotY(y) }))] : []) ?? [];
  const contourBounds = contours.map((points, index) => ({
    left: Math.min(...points.map(({ x }) => x)), right: Math.max(...points.map(({ x }) => x)),
    top: Math.min(...points.map(({ y }) => y)), bottom: Math.max(...points.map(({ y }) => y)),
    tag: tagBoxes.contours[index],
  }));
  const { openingTags, contourTags } = eyeOpeningTagPositions(pixels, tagBoxes.openings, plot, contourBounds, crossings);
  const tick = EYE_OPENING_TICK_HALF;
  return <g ref={root}>
    {statistics && contours.map((contour, index) => {
      const points = contour.map(({ x, y }) => `${x},${y}`).join(' ');
      const position = contourTags[index];
      const box = tagBoxes.contours[index];
      return <g key={index} data-testid="eye-ber-contour">
        <polygon points={points} fill="none" stroke="var(--plot)" strokeWidth={1.5 + EYE_OVERLAY_HALO_WIDTH} />
        <polygon points={points} fill="none" stroke="var(--text)" strokeWidth={1.5} />
        <text className="eye-contour-tag eye-caption-mono" fill="var(--text)" stroke="var(--plot)" strokeWidth={3} paintOrder="stroke"
          visibility={position ? undefined : 'hidden'}
          transform={position && box ? `translate(${position.x - box.x} ${position.y - box.y})` : undefined}>
          {eyeBerLabel(statistics.ber)}
        </text>
      </g>;
    })}
    {pixels.map(({ height: { x, top, bottom }, width: { left, right, y } }, index) => {
      const eye = eyes[index];
      if (!eye) return null;
      const bars = `M${x} ${top} V${bottom} M${x - tick} ${top} h${2 * tick} M${x - tick} ${bottom} h${2 * tick}`
        + ` M${left} ${y} H${right} M${left} ${y - tick} v${2 * tick} M${right} ${y - tick} v${2 * tick}`;
      const position = openingTags[index];
      const boxes = tagBoxes.openings[index];
      return <g key={index} data-testid="eye-opening">
        <path d={bars} fill="none" stroke="var(--plot)" strokeWidth={EYE_OVERLAY_HALO_WIDTH} strokeLinecap="round" />
        <path d={bars} fill="none" stroke="var(--text)" strokeWidth={1.5} />
        <g className="eye-opening-tags eye-caption-mono" fill="var(--text)" stroke="var(--plot)" strokeWidth={3} paintOrder="stroke">
          <text visibility={position?.height ? undefined : 'hidden'} transform={position?.height && boxes
            ? `translate(${position.height.x - boxes.height.x} ${position.height.y - boxes.height.y})` : undefined}>
            H {formatScalarWithUnit(eye.height.y2 - eye.height.y1, unit, { digits: 2 })}
          </text>
          <text visibility={position?.width ? undefined : 'hidden'} transform={position?.width && boxes
            ? `translate(${position.width.x - boxes.width.x} ${position.width.y - boxes.width.y})` : undefined}>
            W {formatScalarWithUnit(eye.width.x2 - eye.width.x1, 'UI', { digits: 2 })}
          </text>
        </g>
      </g>;
    })}
  </g>;
}
