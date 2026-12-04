import { useId, useMemo } from 'react';
import type { MouseEvent } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceDot, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import { decimateMinMax } from '../../domain/trace-math';
import { formatAdaptiveEngineeringValue } from '../../domain/format';
import { inspectSweep, nearestSample } from '../../domain/vna-inspection';
import type { RawFileRecord } from '../../types/file';
import type { TouchstoneNetwork } from '../../types/touchstone';
import './guided-sweep.css';

interface GuidedSweepProps {
  mode: 'beginner' | 'intermediate';
  file: RawFileRecord & { touchstoneNetwork: TouchstoneNetwork };
  reading?: GuidedReading;
  onRead: (reading: GuidedReading) => void;
}

const metrics = [
  { key: 'swr', label: 'SWR', axis: 'S11 standing wave ratio' },
  { key: 'returnLoss', label: 'Return loss', axis: 'S11 return loss (dB)' },
  { key: 'phaseDeg', label: 'S11 phase', axis: 'S11 phase (°)' },
  { key: 'transmissionDb', label: 'S21', axis: 'S21 transmission (dB)' },
] as const;

type Metric = typeof metrics[number]['key'];
export interface GuidedReading {
  metric?: Metric;
  frequency?: string;
  sampleIndex?: number;
}
type Sweep = ReturnType<typeof inspectSweep>;
type Sample = Sweep['points'][number];

function valueText(value: number | null | undefined, metric: Metric) {
  if (value == null || Number.isNaN(value)) return 'Unavailable';
  const unit = metric === 'swr' ? ' : 1' : metric === 'phaseDeg' ? '°' : ' dB';
  if (!Number.isFinite(value)) return (value < 0 ? '−∞' : '∞') + unit;
  const text = Math.abs(value) >= 10000 ? value.toExponential(2) : value.toFixed(metric === 'phaseDeg' ? 1 : 2);
  return text + unit;
}

function mhzText(hz: number) {
  return String(Number((hz / 1e6).toPrecision(15)));
}

const yAxisWidth = 58;
const chartMargin = { top: 12, right: 20, bottom: 6, left: 0 };

function SamplePlot({ points, metric, selected, onSelect }: {
  points: Sweep['points']; metric: Metric; selected: Sample | null; onSelect: (point: Sample) => void;
}) {
  const first = points[0];
  const last = points.at(-1);
  const rows = useMemo(() => {
    if (!first || !last) return [];
    const series = [];
    let previousPhase: number | null = null;
    for (const point of points) {
      const value = point[metric];
      if (metric === 'phaseDeg' && value !== null && previousPhase !== null && Math.abs(value - previousPhase) > 180) {
        series.push({ freq: point.hz, amp: NaN });
      }
      series.push({ freq: point.hz, amp: value ?? NaN });
      previousPhase = value;
    }
    return decimateMinMax(series, first.hz, last.hz, 1000, point => Number.isFinite(point.amp))
      .map(point => ({ hz: point.freq, value: Number.isFinite(point.amp) ? point.amp : null }));
  }, [points, metric, first, last]);
  if (!first || !last || !rows.some(row => row.value !== null)) {
    return <p className="gs-no-plot">This sweep has no finite values to plot for this measurement.</p>;
  }
  const span = last.hz - first.hz;
  const singlePadding = Math.max(1, Math.abs(first.hz) * 0.001);
  const domain: [number, number] = span ? [first.hz, last.hz] : [first.hz - singlePadding, first.hz + singlePadding];
  const chartClick = (event: MouseEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const left = bounds.left + chartMargin.left + yAxisWidth;
    const width = bounds.width - chartMargin.left - yAxisWidth - chartMargin.right;
    if (width <= 0 || event.clientX < left || event.clientX > left + width) return;
    const hz = domain[0] + (event.clientX - left) / width * (domain[1] - domain[0]);
    const match = span ? nearestSample(points, Math.max(first.hz, Math.min(last.hz, hz))) : first;
    if (match) onSelect(match);
  };
  const selectedValue = selected?.[metric];
  return <div className="gs-chart" role="img" aria-label={`${metrics.find(item => item.key === metric)?.axis} against frequency. Use the frequency controls below to inspect measured samples.`} onClick={chartClick}>
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <LineChart data={rows} margin={chartMargin} accessibilityLayer={false}>
        <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" />
        <XAxis type="number" dataKey="hz" domain={domain} tick={{ fill: 'var(--text-muted)', fontSize: 11 }} tickLine={false}
          axisLine={{ stroke: 'var(--border-strong)' }} minTickGap={24} height={32} allowDataOverflow
          tickFormatter={value => formatAdaptiveEngineeringValue(Number(value), 'Hz', span || singlePadding)} />
        <YAxis type="number" width={yAxisWidth} domain={metric === 'swr' ? [1, 'auto'] : ['auto', 'auto']} tickLine={false} axisLine={false}
          tick={{ fill: 'var(--text-muted)', fontSize: 11 }} tickFormatter={value => String(Number(Number(value).toPrecision(4)))} />
        <Line type="linear" dataKey="value" stroke="var(--accent)" strokeWidth={2.5} activeDot={false}
          dot={rows.length <= 70 ? { r: 2.2, fill: 'var(--accent)' } : false} connectNulls={false} isAnimationActive={false} />
        {selected && <ReferenceLine x={selected.hz} stroke="var(--text-muted)" strokeDasharray="4 3" />}
        {selected && selectedValue != null && Number.isFinite(selectedValue) &&
          <ReferenceDot x={selected.hz} y={selectedValue} r={5} fill="var(--accent)" stroke="var(--panel)" strokeWidth={2} />}
      </LineChart>
    </ResponsiveContainer>
  </div>;
}

export function GuidedSweep({ file, mode, reading, onRead }: GuidedSweepProps) {
  const missing = file.meta['Not in file'];
  const sweep = useMemo(() => inspectSweep(file.touchstoneNetwork, typeof missing === 'string' ? missing : undefined), [file.touchstoneNetwork, missing]);
  const { points, best } = sweep;
  const first = points[0];
  const last = points.at(-1);
  const inputId = useId();
  const available = useMemo(() => metrics.filter(metric => points.some(point => point[metric.key] !== null)), [points]);
  const metric = mode === 'beginner' ? metrics[0] : available.find(item => item.key === reading?.metric) ?? available[0] ?? metrics[0];
  const initial = best ?? first ?? null;
  const query = reading?.frequency;
  const queryHz = query?.trim() ? Number(query) * 1e6 : NaN;
  const stepped = reading?.sampleIndex === undefined ? undefined : points[reading.sampleIndex];
  const selected = query === undefined ? initial : stepped && mhzText(stepped.hz) === query ? stepped : nearestSample(points, queryHz);
  const index = useMemo(() => selected ? points.indexOf(selected) : -1, [selected, points]);
  if (!first || !last) return <p className="gs-no-plot">This sweep contains no measured frequencies.</p>;
  const frequencyText = (hz: number) => `${mhzText(hz)} MHz`;
  const select = (point: Sample | undefined) => { if (point) onRead({ ...reading, frequency: mhzText(point.hz), sampleIndex: points.indexOf(point) }); };
  return <section className="guided-sweep" aria-label="Sweep measurements">
    <div className="gs-span">Measured span <strong>{mhzText(first.hz)}–{frequencyText(last.hz)}</strong>
      <span> · {points.length.toLocaleString()} {points.length === 1 ? 'point' : 'points'}</span></div>
    {best ? <div className="gs-best">
      <div><span className="gs-label">Lowest measured SWR</span><strong>{valueText(best.swr, 'swr')}</strong></div>
      {Number.isFinite(best.swr)
        ? <div><span className="gs-label">Best match frequency</span><strong>{frequencyText(best.hz)}</strong></div>
        : <p>All valid SWR samples show total reflection.</p>}
      {mode === 'beginner' && Number.isFinite(best.swr) && <p>Closer to 1 : 1 means a better match at the measurement port.</p>}
      {Number.isFinite(best.swr) && selected !== best &&
        <button type="button" onClick={() => onRead({ metric: reading?.metric })}>Go to best match</button>}
    </div> : <p className="gs-no-match">Antenna match needs a usable S11 reflection measurement.{mode === 'beginner' && available.length > 0 && ' Choose Intermediate to inspect the available measurements.'}</p>}
    {(mode === 'intermediate' || best) && <div className="gs-plot-card">
      <div className="gs-heading">
        <h3>{mode === 'beginner' ? 'SWR across the sweep' : metric.axis}</h3>
        {mode === 'intermediate' && available.length > 0 && <div className="gs-options" role="group" aria-label="Sweep measurement">
          {available.map(item => <button key={item.key} type="button" aria-pressed={item.key === metric.key} onClick={() => onRead({ ...reading, metric: item.key })}>{item.label}</button>)}
        </div>}
      </div>
      <SamplePlot points={points} metric={metric.key} selected={selected} onSelect={select} />
      <div className="gs-inspect">
        <div className="gs-target">
          <label htmlFor={inputId}>Inspect frequency (MHz)</label>
          <div className="gs-frequency-controls">
            <input id={inputId} type="number" step="any" value={query ?? (initial ? mhzText(initial.hz) : '')}
              aria-invalid={query !== undefined && !selected} onChange={event => onRead({ metric: reading?.metric, frequency: event.target.value })} />
            <button type="button" title="Previous measured sample" aria-label="Previous measured sample" disabled={index < 1} onClick={() => select(points[index - 1])}>‹</button>
            <button type="button" title="Next measured sample" aria-label="Next measured sample" disabled={index < 0 || index >= points.length - 1} onClick={() => select(points[index + 1])}>›</button>
          </div>
        </div>
        <div className="gs-readout" aria-live="polite">
          {selected ? <><span>Measured at {frequencyText(selected.hz)}</span><strong>{valueText(selected[metric.key], metric.key)}</strong></>
            : <span>Enter a frequency from {frequencyText(first.hz)} to {frequencyText(last.hz)}.</span>}
        </div>
      </div>
    </div>}
  </section>;
}
