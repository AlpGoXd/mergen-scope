import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { eyeResultOf, useCachedAnalysisResult } from '../../hooks/use-analysis-cache';
import { useAnalysisContext } from '../../hooks/use-analysis-context';
import { useTraceColors } from '../../hooks/use-trace-colors';
import { useAnalysisState } from '../../stores/analysis-store';
import { usePaneDispatch, usePaneState } from '../../stores/pane-store';
import { useUiState } from '../../stores/ui-store';
import { formatAxisBound } from '../../domain/chart/axis-range';
import type { AxisRange } from '../../domain/chart/axis-range';
import { axisValueToPixel, panXDomain, pixelToAxisValue, zoomYDomain } from '../../domain/chart/plot-coords';
import { oklchHue } from '../../domain/color-hue';
import { exportTraceName } from '../../domain/export-plot';
import { formatCount, formatScalarWithUnit, makeYAxisTickFormatter } from '../../domain/format';
import { makeNiceTicks } from '../../domain/trace-math';
import { eyeRamp, eyeRampCss, eyeRampStops } from '../../domain/analysis/eye/colour-maps';
import type { EyeShading } from '../../domain/analysis/eye/colour-maps';
import { EYE_OPENING_TICK_HALF, eyeCountAt, eyeOpeningTagPositions, eyeXTicks, paintEyeDensity, validEyeRange } from '../../domain/analysis/eye/eye-pane-model';
import type { EyeViewport } from '../../domain/analysis/eye/eye-pane-model';
import type { EyeHistogram, EyeOverlay } from '../../domain/analysis/eye/types';
import type { AnalysisInstance } from '../../types/analysis-instance';
import { DEFAULT_EYE_SETTINGS } from '../../types/pane';
import type { Pane } from '../../types/pane';
import { CardMsg } from '../analysis/kit/Analysis';
import type { ExportView } from '../chart/export/export-context';
import './eye-pane.css';

export interface EyePaneChrome {
  readonly count: string | null;
  readonly scale: string | null;
  readonly yRange: AxisRange | null;
  readonly yUnit: string;
  readonly setYRange: (range: AxisRange | null) => void;
  readonly ready: boolean;
  readonly shadingRamps: Readonly<Record<EyeShading, string>>;
}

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
  const { result, stale } = useCachedAnalysisResult(instance, inputs, traceById, true);
  const eye = eyeResultOf(result);
  const histogram = eye?.histogram;
  const timing = eye?.timing;
  const trace = traceById.get(instance.source.traceId ?? '');
  const { theme } = useUiState();
  const colourTheme = exportView?.colorTheme ?? (theme === 'light' ? 'light' : 'dark');
  const resolveColor = useTraceColors(exportView?.colorTheme);
  const traceColor = trace ? resolveColor(trace) : 'var(--accent)';
  const hue = trace ? oklchHue(resolveColor(trace, 'palette-a')) ?? 0 : 0;
  const ramps = useMemo(() => ({
    'trace-hue': eyeRamp('trace-hue', colourTheme, hue),
    grey: eyeRamp('grey', colourTheme, hue),
  }), [colourTheme, hue]);
  const shadingRamps = useMemo(() => ({
    'trace-hue': eyeRampCss(ramps['trace-hue']),
    grey: eyeRampCss(ramps.grey),
  }), [ramps]);
  const shading = instance.params['shading'] === 'grey' ? 'grey' : 'trace-hue';
  const settings = pane.settings.eye ?? DEFAULT_EYE_SETTINGS;
  const { paneXZooms, paneYZooms } = usePaneState();
  const dispatch = usePaneDispatch();
  const xZoom = paneXZooms[paneId];
  const yZoom = paneYZooms[paneId];
  const view = useMemo(() => {
    if (!histogram) return null;
    const [min, max] = histogram.xSpanUI;
    const zoom = xZoom && xZoom.right > xZoom.left ? panXDomain(xZoom, 0, 0, { min, max }) : null;
    const y = yZoom ?? settings.yRange;
    return {
      x: zoom ? { min: zoom.left, max: zoom.right } : { min, max },
      y: y && validEyeRange(y) ? y : { min: histogram.ySpanV[0], max: histogram.ySpanV[1] },
    };
  }, [histogram, xZoom, yZoom, settings.yRange]);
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

  const waiting = !!exportView && stale;
  const ready = !!(histogram && view && xTicks && trace && !waiting);
  const plot = histogram && view && xTicks && trace && !waiting
    ? <EyePlot pane={pane} histogram={histogram} view={view} xTicks={xTicks} yTicks={yTicks} unit={unit}
        bitLengthS={bitLengthS} traceName={exportTraceName(trace, true)} traceColor={traceColor} ramp={ramps[shading]}
        overlay={eye?.overlay ?? null} fit={fit} exportView={exportView} pixelRatio={pixelRatio} exportLegend={exportLegend} />
    : <div className="eye-pane eye-pane-message" data-testid={exportView ? undefined : 'eye-pane'} data-eye-unavailable={exportView && !stale ? '' : undefined}>
        <CardMsg tone={stale ? 'info' : 'warning'} text={stale ? 'Updating the eye diagram.' : 'No eye diagram to show. Check the Eye diagram card.'} />
      </div>;
  const yStep = yTicks[1] !== undefined && yTicks[0] !== undefined ? yTicks[1] - yTicks[0] : null;
  const scale = xTicks && yStep !== null
    ? `X ${formatAxisBound(xTicks.step, xTicks.unit, 6)}/div · Y ${formatAxisBound(yStep, unit)}/div` : null;
  return children ? children(plot, {
    count: timing ? `${formatCount(timing.uiCount)} UI folded` : null,
    scale, yRange: view?.y ?? null, yUnit: unit, setYRange, ready, shadingRamps,
  }) : plot;
}

function EyePlot({ pane, histogram, view, xTicks, yTicks, unit, bitLengthS, traceName, traceColor, ramp, overlay, fit, exportView, pixelRatio, exportLegend }: {
  pane: Pane; histogram: EyeHistogram; view: EyeViewport; xTicks: ReturnType<typeof eyeXTicks>; yTicks: readonly number[];
  unit: string; bitLengthS: number; traceName: string; traceColor: string; ramp: Uint8ClampedArray; overlay: EyeOverlay | null;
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
  const [image, setImage] = useState<string>();
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const pan = useRef<{ id: number; x: number; y: number; start: EyeViewport } | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || exportView) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight, ratio: window.devicePixelRatio || 1 });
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
  useLayoutEffect(() => {
    if (!draw) return;
    const target = exportView ? document.createElement('canvas') : canvas.current;
    const context = target?.getContext('2d');
    if (!target || !context) return;
    // Bound the backing allocation for very large print sizes and high-DPI displays.
    const scale = Math.min(ratio, Math.sqrt(16_777_216 / (plotWidth * plotHeight)), 16_384 / Math.max(plotWidth, plotHeight));
    target.width = Math.max(1, Math.floor(plotWidth * scale));
    target.height = Math.max(1, Math.floor(plotHeight * scale));
    const pixels = context.createImageData(target.width, target.height);
    paintEyeDensity(pixels.data, target.width, target.height, histogram, view, ramp, settings.density);
    context.putImageData(pixels, 0, 0);
    if (exportView) setImage(target.toDataURL('image/png'));
  }, [draw, exportView, histogram, plotHeight, plotWidth, ramp, ratio, settings.density, view]);

  const plotX = (ui: number) => axisValueToPixel(ui, left, plotWidth, view.x.min, view.x.max) ?? left;
  const plotY = (y: number) => axisValueToPixel(y, top, plotHeight, view.y.min, view.y.max, true) ?? top;
  const dataX = (x: number) => pixelToAxisValue(x, left, plotWidth, view.x.min, view.x.max);
  const dataY = (y: number) => pixelToAxisValue(y, top, plotHeight, view.y.min, view.y.max, true);
  const setX = (next: AxisRange) => {
    const [min, max] = histogram.xSpanUI;
    const zoom = panXDomain({ left: next.min, right: next.max }, 0, 0, { min, max });
    dispatch({ type: 'SET_PANE_ZOOM', payload: { paneId, zoom: zoom.left === min && zoom.right === max ? null : zoom } });
  };
  const setY = (next: AxisRange) => {
    if (validEyeRange(next)) dispatch({ type: 'SET_PANE_Y_ZOOM', payload: { paneId, zoom: next } });
  };
  const inside = (x: number, y: number) => x >= left && x <= right && y >= top && y <= bottom;
  const onWheel = useRef<(event: WheelEvent) => void>(null);
  onWheel.current = event => {
    const box = root.current?.getBoundingClientRect();
    if (!box) return;
    const x = event.clientX - box.left, y = event.clientY - box.top;
    if (!inside(x, y) || event.deltaY === 0) return;
    event.preventDefault();
    const direction = event.deltaY > 0 ? 1 : -1;
    if (event.ctrlKey) {
      const next = zoomYDomain(view.x, direction, dataX(x));
      if (next) setX(next);
    } else {
      const next = zoomYDomain(view.y, direction, dataY(y));
      if (next) setY(next);
    }
    dispatch({ type: 'SET_ACTIVE_PANE', payload: paneId });
  };
  useEffect(() => {
    const el = root.current;
    if (!el || exportView || !draw) return;
    const wheel = (event: WheelEvent) => onWheel.current?.(event);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [draw, exportView]);

  const formatYTick = makeYAxisTickFormatter(view.y, unit);
  const cursor = hover && inside(hover.x, hover.y) ? hover : null;
  const cursorUI = cursor ? dataX(cursor.x) : null;
  const cursorY = cursor ? dataY(cursor.y) : null;
  const cursorXText = cursorUI === null ? '' : `${formatAxisBound(cursorUI, 'UI', 2)} · ${formatAxisBound(cursorUI * bitLengthS * 1e12, 'ps', 3)}`;
  const legendWidth = 116;
  const legendScale = Math.min(1, (plotWidth - 10) / legendWidth);
  const showLegend = settings.overlays.legend && exportLegend && legendScale > 0.5 && plotHeight >= 24;
  const showGrid = exportView?.appearance?.grid ?? pane.settings.gridMajor;
  return (
    <div ref={root} className="eye-pane" data-testid={exportView ? undefined : 'eye-pane'} data-eye-ready="true"
      data-eye-x-range={`${view.x.min},${view.x.max}`} data-eye-density={settings.density}
      onDoubleClick={exportView ? undefined : fit}
      onPointerDown={exportView ? undefined : event => {
        if (event.button !== 1 && !(event.button === 0 && event.ctrlKey)) return;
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
      {draw && !exportView && <canvas ref={canvas} data-testid="eye-density" aria-hidden="true"
        style={{ left, top, width: plotWidth, height: plotHeight }} />}
      {draw && <svg className="eye-svg" width={width} height={height} role="img" aria-label={`Eye diagram for ${traceName}`}
        data-eye-export-ready={image ? '' : undefined} style={{ fontSize: exportView?.labelPx }}>
        <defs>
          <clipPath id={clip}><rect x={left} y={top} width={plotWidth} height={plotHeight} /></clipPath>
          {showLegend && <linearGradient id={gradient}>
            {eyeRampStops(ramp).map(stop => <stop key={stop.offset} offset={stop.offset} stopColor={stop.colour} />)}
          </linearGradient>}
        </defs>
        {exportView && <rect width={width} height={height} fill="var(--plot)" />}
        {image && <image href={image} x={left} y={top} width={plotWidth} height={plotHeight} preserveAspectRatio="none" />}
        <g clipPath={`url(#${clip})`}>
          {showGrid && <g stroke="var(--grid)" strokeDasharray="3 3"
            strokeWidth={pane.settings.gridMajorThickness} opacity={pane.settings.gridMajorOpacity}>
            {xTicks.ticks.map(tick => <line key={tick.value} x1={plotX(tick.value)} x2={plotX(tick.value)} y1={top} y2={bottom} />)}
            {yTicks.map((value, index) => <line key={index} x1={left} x2={right} y1={plotY(value)} y2={plotY(value)} />)}
          </g>}
          {overlay && settings.overlays.opening && <EyeOpeningOverlay openings={overlay.openings}
            plotX={plotX} plotY={plotY} plot={{ left, top, right, bottom }} unit={unit} colour={traceColor} />}
          {settings.overlays.crossings && overlay?.openings.map((eye, index) => eye && <g key={index}>
            {eye.crossings.map((dot, i) =>
              <circle key={i} data-testid="eye-crossing" cx={plotX(dot.x)} cy={plotY(dot.y)} r={3.5} fill="none" stroke={traceColor} strokeWidth={1.5} />)}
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
        {showLegend && <g transform={`translate(${right - legendWidth * legendScale - 5},${bottom - 18 * legendScale - 5}) scale(${legendScale})`} fill="var(--text-muted)" fontSize={11} fontFamily="var(--font-mono)">
          <rect width={legendWidth} height={18} rx={3} fill="var(--plot)" stroke="var(--border)" />
          <text x={5} y={12}>rare</text><rect x={34} y={5} width={40} height={8} fill={`url(#${gradient})`} />
          <text x={77} y={12}>often</text>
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
          <div className="t-caption">{formatCount(eyeCountAt(histogram, cursorUI, cursorY))} passes here</div>
        </div>
      </>}
    </div>
  );
}

function EyeOpeningOverlay({ openings, plotX, plotY, plot, unit, colour }: {
  openings: EyeOverlay['openings'];
  plotX: (ui: number) => number;
  plotY: (y: number) => number;
  plot: { left: number; top: number; right: number; bottom: number };
  unit: string;
  colour: string;
}) {
  const root = useRef<SVGGElement>(null);
  const [tagBoxes, setTagBoxes] = useState<{ height: DOMRect; width: DOMRect }[]>([]);
  useLayoutEffect(() => {
    const elements = root.current?.querySelectorAll<SVGGElement>('.eye-opening-tags');
    if (!elements) return;
    const tags = Array.from(elements).flatMap(group => {
      const [height, width] = group.querySelectorAll('text');
      return height && width ? [{ height, width }] : [];
    });
    // The text stays at the origin in its own coordinate system. Measuring its
    // box also accounts for the baseline and any font change after first paint.
    const measure = () => setTagBoxes(tags.map(({ height, width }) => ({ height: height.getBBox(), width: width.getBBox() })));
    const observer = new ResizeObserver(measure);
    for (const { height, width } of tags) {
      observer.observe(height);
      observer.observe(width);
    }
    measure();
    return () => observer.disconnect();
  }, [openings, unit]);

  const eyes = openings.filter(eye => eye !== null);
  const pixels = eyes.map(({ height, width }) => ({
    height: { x: plotX(height.x), top: plotY(height.y2), bottom: plotY(height.y1) },
    width: { left: plotX(width.x1), right: plotX(width.x2), y: plotY(width.y) },
  }));
  const positions = eyeOpeningTagPositions(pixels, tagBoxes, plot);
  const tick = EYE_OPENING_TICK_HALF;
  return <g ref={root}>
    {pixels.map(({ height: { x, top, bottom }, width: { left, right, y } }, index) => {
      const eye = eyes[index];
      if (!eye) return null;
      const bars = `M${x} ${top} V${bottom} M${x - tick} ${top} h${2 * tick} M${x - tick} ${bottom} h${2 * tick}`
        + ` M${left} ${y} H${right} M${left} ${y - tick} v${2 * tick} M${right} ${y - tick} v${2 * tick}`;
      const position = positions[index];
      const boxes = tagBoxes[index];
      return <g key={index} data-testid="eye-opening">
        <path d={bars} fill="none" stroke="var(--plot)" strokeWidth={4.5} />
        <path d={bars} fill="none" stroke={colour} strokeWidth={1.5} />
        <g className="eye-opening-tags" fill="var(--muted)" stroke="var(--plot)" strokeWidth={3} paintOrder="stroke">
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
