import type { Trace } from '../../types/trace';
import { formatPointerXY } from '../footer-state';
import { formatAdaptiveXAxisValue, formatScalarWithUnit, traceXAxisFormat } from '../format';
import type { XAxisFormat } from '../format';

export function formatChartPointerReadout(
  x: number, y: number | null, visibleXSpan: number, trace: Pick<Trace, 'domain' | 'units'> | null,
  xFormat: XAxisFormat = traceXAxisFormat(trace),
): string | null {
  if (y == null || !Number.isFinite(y)) return null;
  const xLabel = formatAdaptiveXAxisValue(x, visibleXSpan, xFormat);
  return formatPointerXY(xLabel, formatScalarWithUnit(y, trace?.units.y ?? null, { digits: 2 }));
}
