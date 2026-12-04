import type { CSSProperties } from 'react';
import { MAX_GRID_TRACKS, PANE_GAP, paneRects } from '../../domain/pane-grid';
import type { resizeGrid } from '../../domain/pane-grid';
import { gridTrackMinimums, minimumTrackExtent } from '../../domain/pane-grid-size';
import type { GridRect } from '../../types/pane-grid';

// Keep the same track list shape so CSS can interpolate through inserts and deletes.
const tracks = (weights: readonly number[], minima: readonly number[]) => Array.from({ length: MAX_GRID_TRACKS }, (_, i) => {
  const track = `minmax(${minima[i] ?? 0}px, ${weights[i] ?? 0}fr)`;
  return i === 0 ? track : `${i < weights.length ? PANE_GAP : 0}px ${track}`;
}).join(' ');
const paneSpan = (start: number, end: number) => `${2 * start + 1} / ${2 * end + 2}`;
const paneStyle = (rect: GridRect): CSSProperties => ({ gridColumn: paneSpan(rect.c0, rect.c1), gridRow: paneSpan(rect.r0, rect.r1) });

export function LayoutSizePreview({ candidate, paneIds, names }: {
  candidate: ReturnType<typeof resizeGrid>; paneIds: readonly string[]; names: readonly string[];
}) {
  const { grid, oldToNew } = candidate;
  const cols = gridTrackMinimums(grid, 'column');
  const rows = gridTrackMinimums(grid, 'row');
  const survivors = new Map([...oldToNew].map(([oldIndex, newIndex]) => [newIndex, oldIndex]));
  return <div className="layout-size-preview" aria-hidden="true" data-testid="layout-size-preview" style={{
    gridTemplateColumns: tracks(grid.colWeights, cols), gridTemplateRows: tracks(grid.rowWeights, rows),
    minWidth: minimumTrackExtent(cols), minHeight: minimumTrackExtent(rows),
  }}>
    {paneRects(grid).map((rect, index) => {
      const previous = survivors.get(index);
      const fresh = previous === undefined;
      return <div className={`layout-size-preview-cell${fresh ? ' is-new' : ''}`} style={paneStyle(rect)}
        key={previous === undefined ? `new-${index}` : paneIds[previous] ?? `pane-${index}`}
        data-testid={fresh ? `layout-preview-new-${rect.c0}-${rect.r0}` : undefined}>
        <span className="t-caption">{previous === undefined ? 'new' : names[previous]}</span>
      </div>;
    })}
  </div>;
}
