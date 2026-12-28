import type { ReactElement } from 'react';
import type { ChartScaleProps } from './LinesLayer';
import type { AnalysisOverlay } from '../../hooks/use-analysis-overlays';
import { markerTagRect, overlayGeometry, placeDotLabel, shapeGeometry } from '../../domain/analysis/overlay-geometry';

/** A marker's tag in data coordinates, so that labels can keep clear of it. */
export interface MarkerTag { readonly x: number; readonly y: number; readonly text: string; readonly scale: number }
const NO_TAGS: readonly MarkerTag[] = [];

/** Presentation only: Recharts supplies the plot scales and rectangle. */
export function OverlaysLayer({ overlays, xAxisMap, yAxisMap, offset, tags = NO_TAGS }: ChartScaleProps & { overlays: readonly AnalysisOverlay[]; tags?: readonly MarkerTag[] }): ReactElement | null {
  const x = xAxisMap ? Object.values(xAxisMap)[0]?.scale : undefined;
  const y = yAxisMap ? Object.values(yAxisMap)[0]?.scale : undefined;
  if (!x || !y || !offset) return null;
  const taken = tags.map(tag => markerTagRect(x(tag.x), y(tag.y), tag.text, tag.scale)).filter(box => Number.isFinite(box.left) && Number.isFinite(box.top));
  return <g pointerEvents="none">{overlays.map((overlay, overlayIndex) => {
    const colour = overlay.colour || 'var(--accent)';
    if (overlay.kind === 'shapes') return <g key={`${overlay.id}-${overlayIndex}`} pointerEvents="none">{overlay.shapes?.map((shape, index) => {
      const geometry = shapeGeometry(shape, x, y, offset);
      if (!geometry) return null;
      const common = { 'data-analysis-id': overlay.id, pointerEvents: 'none' as const };
      if (geometry.kind === 'band') {
        const rect = <rect {...common} data-testid="analysis-shape-band" x={geometry.x} y={geometry.y} width={geometry.width} height={geometry.height} fill={colour} fillOpacity={0.12} stroke="none" />;
        return shape.kind === 'band' && shape.label
          ? <g key={index}>{rect}<svg x={geometry.x} y={geometry.y} width={geometry.width} height={geometry.height} overflow="hidden">
            <text x={4} y="1em" className="t-caption" fill="var(--text)">{shape.label}</text>
          </svg></g>
          : <g key={index}>{rect}</g>;
      }
      if (geometry.kind === 'dot') {
        const dot = <circle {...common} data-testid="analysis-shape-dot" cx={geometry.x} cy={geometry.y} r={4} fill="none" stroke={colour} strokeWidth={1.5} />;
        const label = shape.kind === 'dot' && shape.label ? placeDotLabel(geometry, shape.label, taken, offset) : null;
        if (label) taken.push(label.box);
        return <g key={index}>{dot}{label && shape.kind === 'dot'
          ? <svg x={offset.left} y={offset.top} width={offset.width} height={offset.height} overflow="hidden">
            <text x={label.x - offset.left} y={label.y - offset.top}
              textAnchor={label.end ? 'end' : 'start'} className="t-caption" fill="var(--text)">{shape.label}</text>
          </svg> : null}</g>;
      }
      if (geometry.kind === 'level') return <line key={index} {...common} data-testid="analysis-shape-level" x1={geometry.x1} x2={geometry.x2} y1={geometry.y} y2={geometry.y} stroke={colour} strokeWidth={1} strokeDasharray="4 3" />;
      if (geometry.kind === 'tick') return <line key={index} {...common} data-testid="analysis-shape-tick" x1={geometry.x} x2={geometry.x} y1={geometry.y - 4} y2={geometry.y + 4} stroke={colour} strokeWidth={1.5} />;
      const highlighted = overlay.highlightedPeak === geometry.n;
      const size = highlighted ? 7 : 5;
      return <g key={index} pointerEvents="none"><path {...common} data-testid="analysis-shape-triangle" data-highlighted={highlighted ? 'true' : undefined} data-rank={geometry.n} d={`M ${geometry.x} ${geometry.y - size * 2} L ${geometry.x - size} ${geometry.y} L ${geometry.x + size} ${geometry.y} Z`} fill="none" stroke={colour} strokeWidth={highlighted ? 2.5 : 1.5} /><text x={geometry.x} y={geometry.y - size * 2 - 3} fill={colour} fontSize={10} textAnchor="middle">{geometry.n}</text></g>;
    })}</g>;
    const d = overlayGeometry('polyline', overlay.points ?? [], x, y, offset);
    return d ? <path key={`${overlay.id}-${overlayIndex}`} data-testid="analysis-overlay" data-analysis-id={overlay.id} d={d} fill="none" stroke={colour} strokeWidth={1.25} strokeDasharray="5 3" /> : null;
  })}</g>;
}
