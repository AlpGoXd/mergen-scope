import { useMemo } from 'react';
import { useAnalysisContext } from '../../../hooks/use-analysis-context';
import { useCachedAnalysisResult } from '../../../hooks/use-analysis-cache';
import { useAnalysisState } from '../../../stores/analysis-store';
import { usePaneState } from '../../../stores/pane-store';
import { analysisCardTitle, buildResultsPaneView } from '../../../domain/analysis/results-pane-view';
import type { ResultsPaneTableColumn } from '../../../domain/analysis/results-pane-view';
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
  type ExportRow =
    | { kind: 'banner'; text: string }
    | { kind: 'kv'; left: string; right: string }
    | { kind: 'note'; text: string }
    | { kind: 'table-header'; columns: readonly ResultsPaneTableColumn[] }
    | { kind: 'table-row'; columns: readonly ResultsPaneTableColumn[]; cells: readonly string[] };

  const rows: ExportRow[] = [{ kind: 'banner', text: title }];
  if (resultsView) {
    // Above the values, so a short pane never cuts a warning off; wrapped to the pane width.
    const perLine = Math.max(20, Math.floor((width - 16) / (fontPx * 0.52)));
    for (const warning of resultsView.warnings ?? []) {
      let text = '⚠';
      for (const word of warning.split(' ')) {
        if (text.length + word.length >= perLine) { rows.push({ kind: 'note', text }); text = word; }
        else text += ` ${word}`;
      }
      rows.push({ kind: 'note', text });
    }
    for (const row of resultsView.rows) {
      rows.push({ kind: 'kv', left: row.label, right: row.value });
      if (row.note) rows.push({ kind: 'note', text: row.note });
    }
    if (resultsView.table) {
      rows.push({ kind: 'table-header', columns: resultsView.table.columns });
      for (const cells of resultsView.table.rows) {
        rows.push({ kind: 'table-row', columns: resultsView.table.columns, cells });
      }
    }
    if (resultsView.message) {
      rows.push({ kind: 'note', text: resultsView.message });
    }
  } else {
    rows.push({ kind: 'note', text: `${title} was removed` });
  }

  const columnBounds = (columns: readonly ResultsPaneTableColumn[]): { x0: number; x1: number }[] => {
    const pad = 8;
    const inner = Math.max(1, width - pad * 2);
    if (columns.length === 0) return [];
    const hasNarrowFirst = columns.length > 1 && columns[0]?.id === 'rank';
    const firstW = hasNarrowFirst ? Math.min(36, inner * 0.14) : inner / columns.length;
    const restW = hasNarrowFirst ? (inner - firstW) / (columns.length - 1) : inner / columns.length;
    let cursor = pad;
    return columns.map((_, idx) => {
      const w = idx === 0 ? firstW : restW;
      const bounds = { x0: cursor, x1: cursor + w };
      cursor += w;
      return bounds;
    });
  };

  const maxRows = Math.max(1, Math.floor(height / rowHeight));
  const shown = rows.slice(0, maxRows);

  return (
    <svg data-export-table="" width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ display: 'block' }}>
      <rect width={width} height={height} fill="var(--bg)" />
      {shown.map((row, index) => {
        const y = index * rowHeight;
        const baseline = y + rowHeight * 0.7;
        const isHeader = row.kind === 'banner' || row.kind === 'table-header';
        return (
          <g key={index}>
            {isHeader && <rect x={0} y={y} width={width} height={rowHeight} fill="var(--raised)" />}
            {index > 0 && row.kind !== 'note' && <line x1={0} x2={width} y1={y} y2={y} stroke="var(--border)" />}
            {row.kind === 'banner' && (
              <text x={8} y={baseline} fill="var(--text)" fontSize={fontPx} fontFamily="var(--font-sans)" fontWeight={600}>
                {row.text}
              </text>
            )}
            {row.kind === 'kv' && (
              <>
                <text x={8} y={baseline} fill="var(--text-muted)" fontSize={fontPx} fontFamily="var(--font-sans)">
                  {row.left}
                </text>
                {row.right && (
                  <text x={width - 8} y={baseline} fill="var(--text)" fontSize={fontPx} fontFamily="var(--font-mono)" textAnchor="end">
                    {row.right}
                  </text>
                )}
              </>
            )}
            {row.kind === 'note' && (
              <text x={8} y={baseline} fill="var(--text-muted)" fontSize={Math.max(9, fontPx - 1)} fontFamily="var(--font-sans)">
                {row.text}
              </text>
            )}
            {(row.kind === 'table-header' || row.kind === 'table-row') && (() => {
              const bounds = columnBounds(row.columns);
              return row.columns.map((col, colIndex) => {
                const cellBounds = bounds[colIndex];
                if (!cellBounds) return null;
                const text = row.kind === 'table-header' ? col.title : (row.cells[colIndex] ?? '');
                const right = col.align === 'right';
                const x = right ? cellBounds.x1 - 4 : cellBounds.x0 + (colIndex === 0 ? 0 : 4);
                return (
                  <text
                    key={col.id}
                    x={x}
                    y={baseline}
                    fill="var(--text)"
                    fontSize={fontPx}
                    fontFamily={row.kind === 'table-header' ? 'var(--font-sans)' : 'var(--font-mono)'}
                    fontWeight={row.kind === 'table-header' ? 600 : 400}
                    textAnchor={right ? 'end' : 'start'}
                  >
                    {text}
                  </text>
                );
              });
            })()}
          </g>
        );
      })}
    </svg>
  );
}
