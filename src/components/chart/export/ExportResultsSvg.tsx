import { useMemo } from 'react';
import { useAnalysisContext } from '../../../hooks/use-analysis-context';
import { useCachedAnalysisResult } from '../../../hooks/use-analysis-cache';
import { useAnalysisState } from '../../../stores/analysis-store';
import { usePaneState } from '../../../stores/pane-store';
import { analysisCardTitle, buildResultsPaneView } from '../../../domain/analysis/results-pane-view';
import type { CardUnits } from '../../../domain/analysis/card-view';
import { paneName } from '../../../domain/line-view';
import type { AnalysisInstance } from '../../../types/analysis-instance';
import type { ExportView } from './export-context';

const FALLBACK_INSTANCE: AnalysisInstance = {
  id: '__missing__',
  toolId: 'range-stats',
  source: { traceId: null },
  params: {},
  outputTraceId: null,
  collapsed: false,
};

export function ExportResultsSvg({ paneId, view, fontPx }: { paneId: string; view: ExportView; fontPx: number }) {
  const { panes } = usePaneState();
  const { analyses } = useAnalysisState();
  const ctx = useAnalysisContext();
  const { width, height } = view;

  const pane = panes.find(item => item.id === paneId);
  const instance = pane?.resultsSource ? analyses.find(item => item.id === pane.resultsSource) : undefined;
  const line = instance?.source.lineId != null
    ? ctx.refLines.find(item => item.id === instance.source.lineId)
    : undefined;
  const sourceTrace = instance?.source.traceId ? ctx.traceById.get(instance.source.traceId) : undefined;
  const units: CardUnits = {
    x: sourceTrace?.units.x ?? ctx.targetTrace?.units.x ?? 'Hz',
    y: sourceTrace?.units.y ?? ctx.targetTrace?.units.y,
  };
  const { result } = useCachedAnalysisResult(
    instance ?? FALLBACK_INSTANCE,
    ctx.inputs,
    ctx.traceById,
    instance !== undefined,
  );

  const title = instance ? analysisCardTitle(instance, line) : 'Removed card';
  const paneOrder = useMemo(() => ctx.panes.map(item => item.id), [ctx.panes]);
  const resultsView = useMemo(() => {
    if (!instance) return null;
    const firstPaneId = sourceTrace ? ctx.tracePaneMap[sourceTrace.name]?.[0] : undefined;
    return buildResultsPaneView(instance, result, units, {
      paneOrder,
      paneId: firstPaneId,
      traceName: sourceTrace ? (sourceTrace.dn || sourceTrace.name) : undefined,
      lineType: line?.type,
      paneLabel: id => paneName(ctx.panes, id),
    });
  }, [instance, result, units.x, units.y, paneOrder, sourceTrace, ctx.tracePaneMap, line?.type, ctx.panes]);

  const rowHeight = Math.ceil(fontPx * 1.7);
  const rows: { left: string; right: string; header?: boolean }[] = [
    { left: title, right: '', header: true },
  ];
  if (resultsView) {
    for (const row of resultsView.rows) {
      rows.push({ left: row.label, right: row.value });
    }
    if (resultsView.table) {
      rows.push({
        left: resultsView.table.columns[0]?.title ?? '',
        right: resultsView.table.columns.slice(1).map(c => c.title).join('   '),
        header: true,
      });
      for (const cells of resultsView.table.rows) {
        rows.push({ left: cells[0] ?? '', right: cells.slice(1).join('   ') });
      }
    }
    if (resultsView.message) {
      rows.push({ left: resultsView.message, right: '' });
    }
  } else {
    rows.push({ left: `${title} was removed`, right: '' });
  }

  const maxRows = Math.max(1, Math.floor(height / rowHeight));
  const shown = rows.slice(0, maxRows);

  return (
    <svg data-export-table="" width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ display: 'block' }}>
      <rect width={width} height={height} fill="var(--bg)" />
      {shown.map((row, index) => {
        const y = index * rowHeight;
        return (
          <g key={index}>
            {row.header && <rect x={0} y={y} width={width} height={rowHeight} fill="var(--raised)" />}
            {index > 0 && <line x1={0} x2={width} y1={y} y2={y} stroke="var(--border)" />}
            <text
              x={8}
              y={y + rowHeight * 0.7}
              fill={row.header ? 'var(--text)' : 'var(--text-muted)'}
              fontSize={fontPx}
              fontFamily="var(--font-sans)"
              fontWeight={row.header ? 600 : 400}
            >
              {row.left}
            </text>
            {row.right && (
              <text
                x={width - 8}
                y={y + rowHeight * 0.7}
                fill="var(--text)"
                fontSize={fontPx}
                fontFamily="var(--font-mono)"
                textAnchor="end"
              >
                {row.right}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
