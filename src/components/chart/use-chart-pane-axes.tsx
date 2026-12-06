import { useEffect, useMemo } from 'react';
import { XAxis, YAxis } from 'recharts';
import { autoExportAxes, exportAxisTitle, exportTick, fitAxisTitle } from '../../domain/export-plot';
import { formatAdaptiveXAxisTickLabels, formatAdaptiveXAxisValue, jitterYAxisQuantity } from '../../domain/format';
import type { XAxisFormat } from '../../domain/format';
import { makeNiceTicks, NICE_TICK_COUNT } from '../../domain/trace-math';
import type { Trace } from '../../types/trace';
import type { AxisInfo } from '../../types/units';
import type { ExportView } from './export/export-context';
import type { PlotView } from './LinesLayer';
import type { AxisScale } from '../../types/pane';
import { logTickLabel, logTicks } from '../../domain/chart/axis-scale';
import { isDecibelGain, isLinearGain, isUnitlessAxisUnit, normalizeUnitName, xAxisLabelForUnit } from '../../domain/units';

function niceYTicks({ min, max }: { min: number; max: number }, factor = 1) {
  const ticks = makeNiceTicks({ min: min / factor, max: max / factor }, NICE_TICK_COUNT);
  return factor === 1 ? ticks : ticks?.map(tick => tick * factor);
}

interface ChartPaneAxesOptions {
  paneId: string;
  paneTraces: readonly Trace[];
  activePaneTrace: Trace | null;
  axisInfo: AxisInfo;
  xDomain: { min: number; max: number } | null;
  yDomain: [number, number] | ['auto', 'auto'];
  visibleXSpan: number;
  plotView: PlotView | null;
  labelRoom: number;
  yAxisWidth: number;
  formatYTick: (value: number) => string;
  logYTicks: number[] | undefined;
  hideXTicks: boolean;
  exportView: ExportView | undefined;
  xScale: AxisScale;
  xFormat: XAxisFormat;
  yScale: AxisScale;
}

// Recharts reads direct XAxis and YAxis children before rendering them.
export function useChartPaneAxes({
  paneId, paneTraces, activePaneTrace, axisInfo, xDomain, yDomain, visibleXSpan, plotView,
  labelRoom, yAxisWidth, formatYTick, logYTicks, hideXTicks, exportView, xScale, yScale, xFormat,
}: ChartPaneAxesOptions) {
  const isExport = exportView !== undefined;
  const appearance = exportView?.appearance;
  const xAxisLabelText = useMemo(() => {
    if (xFormat.psFactor) return 'Time (ps)';
    if (!activePaneTrace) return axisInfo.xLabel;
    return xAxisLabelForUnit(activePaneTrace.units.x, activePaneTrace.domain);
  }, [activePaneTrace, axisInfo.xLabel, xFormat.psFactor]);

  const yAxisLabelText = useMemo(() => {
    if (!activePaneTrace) return axisInfo.yLabel;
    const jitterQuantity = jitterYAxisQuantity(activePaneTrace);
    if (jitterQuantity) return `${jitterQuantity} (ps)`;
    const yUnit = activePaneTrace.units.y ? String(activePaneTrace.units.y) : '';
    if (yUnit === 'count') return 'Count';
    if (yUnit === 'BER') return 'BER';
    if (isDecibelGain(activePaneTrace.units.x, yUnit)) return `Gain (${yUnit})`;
    if (isLinearGain(activePaneTrace.units.x, yUnit)) return 'Gain (ratio)';
    const source = activePaneTrace.kind === 'raw' ? activePaneTrace.networkSource : undefined;
    if (source?.view === 'Phase') return `Phase (${yUnit || 'deg'})`;
    if (source?.family === 'S' && source?.view === 'dB') return `Magnitude (${yUnit || 'dB'})`;
    if (source?.view === 'Real') return `Real (${yUnit || 'linear'})`;
    if (source?.view === 'Imag') return `Imag (${yUnit || 'linear'})`;
    if (yUnit) return `Amplitude (${yUnit})`;
    if (activePaneTrace.kind === 'derived') return 'Amplitude (–)';
    return axisInfo.yLabel || 'Amplitude';
  }, [activePaneTrace, axisInfo.yLabel]);

  // Export render: report the drawn ranges and axis titles (Copy as LaTeX builds its axis from them).
  const exportOnPlot = exportView?.onPlot;
  const exportXUnit = activePaneTrace
    ? (isUnitlessAxisUnit(activePaneTrace.units.x) ? null : (activePaneTrace.units.x ? String(activePaneTrace.units.x) : activePaneTrace.domain === 'time' ? 's' : 'Hz'))
    : null;

  const shortYLabel = yAxisLabelText.match(/\([^()]+\)\s*$/)?.[0] ?? yAxisLabelText.split(/\s+/)[0] ?? '';
  const fittedYLabel = yAxisLabelText.length * 7 <= labelRoom ? yAxisLabelText
    : shortYLabel.length * 7 <= labelRoom ? shortYLabel : '';

  const xTickValues = useMemo(() => xScale === 'log' && xDomain
    ? logTicks(xDomain).filter(tick => tick.label).map(tick => tick.value) : makeNiceTicks(xDomain, NICE_TICK_COUNT), [xDomain, xScale]);
  const yPicosecondFactor = jitterYAxisQuantity(activePaneTrace) ? 1e-12 : undefined;
  const yTickValues = useMemo(() => {
    if (logYTicks) return logYTicks;
    if (Array.isArray(yDomain) && yDomain[0] !== 'auto') {
      const domain = { min: yDomain[0], max: Number(yDomain[1]) };
      return niceYTicks(domain, yPicosecondFactor);
    }
    return undefined;
  }, [yDomain, logYTicks, yPicosecondFactor]);
  const xTickLabelMap = useMemo(() => {
    const ticks = xTickValues ?? [];
    const labels = formatAdaptiveXAxisTickLabels(ticks, visibleXSpan, xFormat);
    return new Map(ticks.map((tick, index) => [tick, labels[index] ?? '--']));
  }, [xFormat, visibleXSpan, xTickValues]);
  const exportYTicks = useMemo(() => yScale === 'log' ? yTickValues
    : isExport && plotView?.y ? niceYTicks({ min: plotView.y[0], max: plotView.y[1] }, yPicosecondFactor) : undefined,
  [isExport, plotView?.y, yScale, yTickValues, yPicosecondFactor]);
  const axes = useMemo(() => {
    if (!isExport || !plotView?.x || !plotView.y) return null;
    return autoExportAxes(paneTraces[0], plotView.x, plotView.y, xTickValues, exportYTicks, new Set(paneTraces.map(trace => trace.units.y)).size > 1, xFormat.psFactor);
  }, [isExport, plotView, paneTraces, xTickValues, exportYTicks, xFormat.psFactor]);
  const editedTitles = appearance?.axisTitles === 'edit' ? appearance.paneTitles[paneId] : undefined;
  const exportXTitle = axes ? exportAxisTitle(axes.x, appearance?.axisTitles ?? 'auto', editedTitles?.x) : xAxisLabelText;
  const exportYTitle = axes ? exportAxisTitle(axes.y, appearance?.axisTitles ?? 'auto', editedTitles?.y) : yAxisLabelText;
  useEffect(() => {
    if (!exportOnPlot || !plotView || !axes) return;
    const legacy = !appearance;
    exportOnPlot({
      x: plotView.x, y: plotView.y, xLabel: legacy ? xAxisLabelText : exportXTitle, xUnit: exportXUnit,
      yLabel: legacy ? yAxisLabelText : exportYTitle, autoX: axes.x, autoY: axes.y, xTicks: xTickValues, yTicks: exportYTicks, xScale, yScale, xFormat,
    });
  }, [exportOnPlot, plotView, axes, appearance, exportXTitle, exportYTitle, exportXUnit, xAxisLabelText, yAxisLabelText, xTickValues, exportYTicks, xScale, yScale, xFormat]);

  const tikzStyle = exportView?.tikzStyle;
  const labelPx = exportView?.labelPx;
  const exportPaper = exportView?.paper;
  const activeYUnit = activePaneTrace?.units.y;

  const xAxis = useMemo(() => (
    <XAxis
      dataKey="fs"
      type="number"
      scale={xScale === 'log' ? 'log' : 'auto'}
      domain={xDomain ? [xDomain.min, xDomain.max] : ['dataMin', 'dataMax']}
      allowDataOverflow={!!xDomain}
      ticks={xTickValues}
      {...(hideXTicks ? { tick: false, height: 0 } : {})}
      stroke="var(--muted)"
      fontSize={'var(--font-label)'}
      tickSize={tikzStyle ? -4 : undefined}
      tickMargin={tikzStyle ? 12 : undefined}
      tickFormatter={(value) => xScale === 'log' && !xFormat.psFactor ? logTickLabel(Number(value)) : appearance && axes ? exportTick(axes.x, Number(value)) : xTickLabelMap.get(Number(value)) ?? formatAdaptiveXAxisValue(Number(value), visibleXSpan, xFormat)}
      label={hideXTicks || (appearance && !exportXTitle) ? undefined : { value: appearance ? exportXTitle : xAxisLabelText, position: 'insideBottom', offset: -5, style: { fontSize: 'var(--font-label)', fill: 'var(--muted)', textAnchor: 'middle' } }}
    />
  ), [xScale, xDomain, xTickValues, hideXTicks, tikzStyle, xFormat, appearance, axes, xTickLabelMap, visibleXSpan, exportXTitle, xAxisLabelText]);

  const yAxis = useMemo(() => (
    <YAxis
      scale={yScale === 'log' ? 'log' : 'auto'}
      domain={yDomain}
      allowDataOverflow={Array.isArray(yDomain) && yDomain[0] !== 'auto'}
      ticks={appearance ? exportYTicks ?? yTickValues : yTickValues}
      // Keep the floor labeled when Recharts skips decades on a short BER pane.
      interval={yScale === 'log' && normalizeUnitName(activeYUnit) === 'ber' ? 'preserveStartEnd' : undefined}
      stroke="var(--muted)"
      tickSize={tikzStyle ? -4 : undefined}
      tickMargin={tikzStyle ? 12 : undefined}
      fontSize={'var(--font-label)'}
      width={yAxisWidth}
      tickFormatter={value => yScale !== 'log' && appearance && axes ? exportTick(axes.y, Number(value)) : formatYTick(Number(value))}

      label={appearance && !exportYTitle ? undefined : { value: appearance ? fitAxisTitle(exportYTitle, labelRoom, (labelPx ?? 12) * (exportPaper ? 0.5 : 0.58)) : fittedYLabel, angle: -90, position: 'insideLeft', offset: 10, style: { fontSize: 'var(--font-label)', fill: 'var(--muted)', textAnchor: 'middle' } }}
    />
  ), [yScale, yDomain, appearance, exportYTicks, yTickValues, activeYUnit, tikzStyle, yAxisWidth, axes, formatYTick, exportYTitle, labelRoom, labelPx, exportPaper, fittedYLabel]);
  return { xAxis, yAxis };
}
