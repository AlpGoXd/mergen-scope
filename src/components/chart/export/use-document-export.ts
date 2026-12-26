import { useMemo, useRef } from 'react';
import { composeSheet, sheetLayout } from './export-sheet';
import { usePaneState } from '../../../stores/pane-store';
import { useTraceState } from '../../../stores/trace-store';
import { useMarkerState } from '../../../stores/marker-store';
import { useRefLineState } from '../../../stores/ref-line-store';
import { usePaneViews } from '../../../stores/pane-view-store';
import { useUiState } from '../../../stores/ui-store';
import { useAnalysisState } from '../../../stores/analysis-store';
import { useAnalysisContext } from '../../../hooks/use-analysis-context';
import { useOptionalAggregateWorkspace } from '../../../stores/aggregate-workspace-store';
import { computeInstance } from '../../../domain/analysis/instances';
import { buildResultsPaneView, formatResultsCsv } from '../../../domain/analysis/results-pane-view';
import type { CardUnits } from '../../../domain/analysis/card-view';
import { linkedPeers } from '../../../domain/x-link';
import { paneTypeOfMode } from '../../../domain/pane-type-registry';
import { paneName } from '../../../domain/line-view';
import { exportGroupLayout, exportTraceName, LATEX_GRID_GAP } from '../../../domain/export-plot';
import { documentCsv, documentGeometry, latexPreviewGeometry } from '../../../domain/export-document';
import { PANE_GAP } from '../../../domain/pane-grid';
import { fromLegacyPreset } from '../../../domain/pane-grid-legacy';
import { ptToCssPx } from '../../../domain/export-image';
import type { ExportBox, ExportDocumentOptions, ExportFormat, ExportGeometry } from '../../../domain/export-document';
import type { ExportImageOptions } from '../../../domain/export-image';
import { exportZip } from '../../../domain/export-zip';
import { latexMarkerTable, latexPaneLayout } from '../../../domain/export-latex';
import type { LatexDocument } from '../../../domain/export-latex';
import type { ExportedPane } from './ExportImageProvider';
import { exportThemeClass, exportTokens, resolveExportTheme } from './export-theme';
import { rememberedExportTheme } from './export-theme-storage';
import { svgToPng } from './export-png';
import type { ExportPlotInfo } from './export-context';

export type RenderExportPane = (paneId: string, options: ExportImageOptions, mode: 'svg' | 'latex', settings: ExportDocumentOptions, geometry: ExportGeometry, pdf?: boolean, latexSize?: { width: number; height: number }) => Promise<ExportedPane>;

interface FigurePreview { svg: string; geometry: ExportGeometry; axes: Record<string, ExportPlotInfo>; markerOverflow: boolean }
export type ExportPreview =
  | ({ kind: 'image' } & FigurePreview)
  | { kind: 'text'; text: string; files?: readonly { name: string; text: string }[]; makeCsv?: () => string; figure?: FigurePreview };

function paneBox(id: string): ExportBox | undefined {
  const pane = document.querySelector(`[data-testid="chart-pane-${CSS.escape(id)}"]`);
  const box = (pane?.closest('.pane-layout-cell') ?? pane)?.getBoundingClientRect();
  return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : undefined;
}

function boundingBox(boxes: readonly ExportBox[]): ExportBox {
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  return { x, y, width: Math.max(1, ...boxes.map(box => box.x + box.width - x)), height: Math.max(1, ...boxes.map(box => box.y + box.height - y)) };
}

const checkAbort = (signal: AbortSignal) => signal.throwIfAborted();

export function useDocumentExport(renderPane: RenderExportPane) {
  const { panes, activePaneId, tracePaneMap, paneXZooms } = usePaneState();
  const { allTraces, allKnownTraces, vis } = useTraceState();
  const { analyses } = useAnalysisState();
  const eyeSources = useMemo(() => {
    const byId = new Map(allKnownTraces.map(trace => [trace.id, trace]));
    return new Map(analyses.flatMap(instance => {
      if (instance.toolId !== 'eye-diagram' || !instance.ownedPaneId || !instance.source.traceId) return [];
      const trace = byId.get(instance.source.traceId);
      return trace ? [[instance.ownedPaneId, trace] as const] : [];
    }));
  }, [allKnownTraces, analyses]);
  const { markers } = useMarkerState();
  const { paneViews: reducerPaneViews } = useRefLineState();
  const livePaneViews = usePaneViews();
  const paneViews = Object.keys(livePaneViews).length ? (Object.keys(reducerPaneViews).length ? { ...reducerPaneViews, ...livePaneViews } : livePaneViews) : reducerPaneViews;
  const { theme: appTheme } = useUiState();
  const analysisCtx = useAnalysisContext();
  const grid = useOptionalAggregateWorkspace()?.state.layout.grid ?? fromLegacyPreset('rows', Math.max(1, panes.length), {});
  // Only one offscreen pane renders at a time. Stale previews exit before taking the renderer.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const render = (ids: readonly string[], format: ExportFormat, options: ExportDocumentOptions, now: Date, signal: AbortSignal): Promise<ExportPreview> => {
    const task = queue.current.then(async (): Promise<ExportPreview> => {
      checkAbort(signal);
      const selected = panes.filter(pane => ids.includes(pane.id));
      if (!selected.length) throw new Error('Select a pane to export.');
      const indices = selected.map(pane => panes.indexOf(pane));
      const mapped = exportGroupLayout(grid, indices);
      const fallbacks = mapped.boxes.map(box => ({
        x: box.x * 800 * mapped.columns, y: box.y * 500 * mapped.rows,
        width: box.width * 800 * mapped.columns, height: box.height * 500 * mapped.rows,
      }));
      const entries = selected.map((pane, index) => {
        const type = paneTypeOfMode(pane.renderMode);
        const eyeSource = type === 'eye' ? eyeSources.get(pane.id) : undefined;
        const traces = allTraces.filter(trace => (tracePaneMap[trace.name] ?? []).includes(pane.id) && (format === 'csv' && options.csvTraces === 'all' || vis[trace.name] !== false));
        // A trace emptied by a failed recompute has no value at its markers.
        const traceNames = new Set(traces.flatMap(trace => trace.data.length ? [trace.name] : []));
        const selectedMarkers = markers.flatMap((marker, index) => traceNames.has(marker.trace)
          ? [{ trace: marker.trace, x: marker.freq, y: marker.amp, name: `${marker.type === 'delta' ? 'DM' : 'M'}${index + 1}` }] : []);
        const resultsInstance = type === 'results' && pane.resultsSource
          ? analyses.find(item => item.id === pane.resultsSource)
          : undefined;
        return { pane, type, traces, eyeSource, resultsInstance, selectedMarkers, box: paneBox(pane.id) ?? fallbacks[index] ?? { x: 0, y: 0, width: 800, height: 500 } };
      });
      const imageFormat = format === 'png' || format === 'svg' || format === 'pdf';
      if (format === 'latex' && entries.every(entry => entry.type === 'results')) {
        throw new Error('Choose CSV or an image for a Results pane');
      }
      if (!entries.some(entry => entry.traces.length > 0 || (imageFormat && entry.eyeSource) || entry.resultsInstance)) throw new Error('The selected panes have no traces to export.');

      if (format === 'csv') {
        const formatResultsEntry = (paneId: string, instance: NonNullable<(typeof entries)[number]['resultsInstance']>) => {
          const line = instance.source.lineId != null ? analysisCtx.refLines.find(item => item.id === instance.source.lineId) : undefined;
          const sourceTrace = instance.source.traceId ? analysisCtx.traceById.get(instance.source.traceId) : undefined;
          const units: CardUnits = {
            x: sourceTrace?.units.x ?? analysisCtx.targetTrace?.units.x ?? 'Hz',
            y: sourceTrace?.units.y ?? analysisCtx.targetTrace?.units.y,
          };
          const result = computeInstance(instance, analysisCtx.inputs);
          const firstPaneId = sourceTrace ? analysisCtx.tracePaneMap[sourceTrace.name]?.[0] : undefined;
          const view = buildResultsPaneView(instance, result, units, {
            paneOrder: analysisCtx.panes.map(item => item.id),
            paneId: firstPaneId,
            traceName: sourceTrace ? (sourceTrace.dn || sourceTrace.name) : undefined,
            lineType: line?.type,
            paneLabel: id => paneName(analysisCtx.panes, id),
          });
          const csv = formatResultsCsv(view);
          return entries.length > 1 ? `# ${paneName(panes, paneId)}\n${csv}` : csv;
        };
        const buildCsv = (previewLimit?: number) => {
          const parts: string[] = [];
          const traceEntries = entries.filter(entry => entry.traces.length > 0);
          if (traceEntries.length > 0) {
            const data = traceEntries.map(({ pane, type, traces, selectedMarkers }) => {
              const linked = linkedPeers(panes, pane.id).find(id => panes.find(item => item.id === id)?.renderMode === 'cartesian');
              const local = paneXZooms[pane.id];
              const peer = linked ? paneXZooms[linked] : null;
              const manual = linked ? null : type === 'smith' ? pane.settings.smith.range : type === 'polar' ? pane.settings.polar?.range : null;
              const zoom = local || peer;
              const range = options.csvRange === 'full' ? null : paneViews[pane.id]?.x ?? (zoom
                ? [zoom.left, zoom.right] as const : manual ? [manual.startHz, manual.stopHz] as const : null);
              return { name: paneName(panes, pane.id), traces, range, markers: options.csvMarkers ? selectedMarkers : [] };
            });
            parts.push(documentCsv(data, previewLimit));
          }
          for (const entry of entries) {
            if (entry.resultsInstance) parts.push(formatResultsEntry(entry.pane.id, entry.resultsInstance));
          }
          return parts.filter(Boolean).join('\n\n');
        };
        const previewRowsPerPane = Math.max(1, Math.floor(24 / entries.length));
        return { kind: 'text', text: buildCsv(previewRowsPerPane), makeCsv: () => buildCsv() };
      }

      const pdf = format === 'pdf';
      const paper = options.preset === 'ieee-1' || options.preset === 'ieee-2';
      const latex = format === 'latex';
      const appearance = pdf || latex ? { ...options, paperFont: 'serif' as const } : options;
      const theme = paper || pdf ? 'print' : resolveExportTheme(options.theme ?? rememberedExportTheme(), appTheme);
      const image: ExportImageOptions = { size: options.preset === 'ieee-1' || options.preset === 'ieee-2' ? options.preset : 'pane', dpi: options.dpi, theme: theme === 'print' ? 'print' : options.theme };
      const bounds = boundingBox(entries.map(entry => entry.box));
      const base = documentGeometry(options, bounds);
      const mapping = exportGroupLayout(grid, indices, LATEX_GRID_GAP);
      // Keep the pane proportions while reserving room for labels on each row of the preview.
      const aspect = Math.max(Math.min(0.57, base.cssHeight / base.cssWidth / mapping.rows), 0.27) * mapping.rows;
      const geometry = latex ? latexPreviewGeometry(base, mapping.rows, aspect / mapping.rows, ptToCssPx(options.paperText)) : base;
      const imageMapping = exportGroupLayout(grid, indices, [
        Math.min(PANE_GAP / bounds.width, 1 / (mapped.columns * 2)),
        Math.min(PANE_GAP / bounds.height, 1 / (mapped.rows * 2)),
      ]);

      const title = (options.figureTitle ?? !paper) ? options.title.trim() || (selected.length === 1 ? paneName(panes, selected[0]!.id) : 'Mergen Scope') : '';
      const date = options.include.date ? new Intl.DateTimeFormat('sv-SE').format(now) : '';
      const markerRows = options.include.markerTable ? entries.flatMap(entry => entry.selectedMarkers.map(marker => {
        const trace = entry.traces.find(item => item.name === marker.trace);
        return `${marker.name}   ${Number(marker.x.toPrecision(10))} ${trace?.units.x ?? ''}   ${Number(marker.y.toPrecision(10))} ${trace?.units.y ?? ''}   ${trace ? exportTraceName(trace) : ''}`;
      })) : [];
      const layout = sheetLayout(appearance, geometry, markerRows, title, date);
      const drawings = [];
      const axes: Record<string, ExportPlotInfo> = {};
      const documents: (LatexDocument | null)[] = [];
      let markerOverflow = false;
      const group = latex && entries.length > 1;
      const settings = { ...appearance, include: { ...appearance.include, title: !!title }, title, latex: group ? { ...appearance.latex, wrap: 'picture' as const } : appearance.latex };
      for (const [index, entry] of entries.entries()) {
        checkAbort(signal);
        const rect = (latex ? mapping : imageMapping).boxes[index];
        if (!rect) continue;
        const box = {
          x: Math.round(rect.x * geometry.cssWidth),
          y: layout.header + Math.round(rect.y * layout.plotHeight),
          width: Math.max(1, Math.round(rect.width * geometry.cssWidth)),
          height: Math.max(1, Math.round(rect.height * layout.plotHeight)),
        };
        const eyeImage = imageFormat && !!entry.eyeSource;
        const hasExportContent = eyeImage || entry.traces.length > 0 || Boolean(entry.resultsInstance);
        const drawing = hasExportContent && (!latex || entry.type === 'chart') ? await renderPane(
          entry.pane.id, image, latex ? 'latex' : 'svg', settings,
          {
            ...geometry, cssWidth: box.width, cssHeight: box.height,
            pixelWidth: eyeImage ? Math.max(1, Math.round(box.width * geometry.pixelWidth / geometry.cssWidth)) : box.width,
            pixelHeight: eyeImage ? Math.max(1, Math.round(box.height * geometry.pixelHeight / geometry.cssHeight)) : box.height,
          },
          pdf, group ? { width: rect.width, height: rect.height * aspect } : latex ? { width: 1, height: base.cssHeight / base.cssWidth } : undefined,
        ) : null;
        drawings.push({ box, svg: drawing?.fileSvg ?? null });
        if (drawing?.axes) axes[entry.pane.id] = drawing.axes;
        markerOverflow ||= !!drawing?.markerOverflow;
        documents.push(drawing?.latex ?? null);
      }
      checkAbort(signal);
      const probe = document.createElement('div');
      probe.className = exportThemeClass(theme);
      for (const [property, value] of Object.entries(exportTokens(theme, paper, appearance))) probe.style.setProperty(property, value);
      document.body.append(probe);
      const style = getComputedStyle(probe);
      const palette = { background: style.getPropertyValue('--bg').trim(), ink: style.getPropertyValue('--text').trim(), border: style.getPropertyValue('--border').trim() };
      probe.remove();
      const svg = await composeSheet({ geometry, layout, panes: drawings, ...palette, embedFonts: !pdf });
      const figure = { svg, geometry, axes, markerOverflow };
      if (latex) {
        const first = documents.find(document => document !== null);
        if (!first) throw new Error('Select a chart pane with traces to export as TikZ.');
        const output = group ? latexPaneLayout(documents, appearance.latex, title, grid, indices, aspect) : first;
        return { kind: 'text', text: latexMarkerTable(output, appearance.latex, markerRows), files: output.files, figure };
      }
      return { kind: 'image', ...figure };
    });
    queue.current = task.then(() => {}, () => {});
    return task;
  };
  return { panes, activePaneId, allTraces, eyeSources, tracePaneMap, vis, render };
}

export async function exportDocumentBlob(preview: ExportPreview, format: ExportFormat, options: ExportDocumentOptions, name: string): Promise<Blob> {
  if (preview.kind === 'text') {
    if (format === 'csv') return new Blob([preview.makeCsv?.() ?? preview.text], { type: 'text/csv;charset=utf-8' });
    if (options.latex.data === 'zip') return exportZip([{ name: name.replace(/\.zip$/i, '.tex'), text: preview.text }, ...preview.files ?? []]);
    return new Blob([preview.text], { type: 'application/x-tex;charset=utf-8' });
  }
  if (format === 'pdf') {
    if (options.preset !== 'ieee-1' && options.preset !== 'ieee-2') throw new Error('Choose an IEEE paper size for PDF.');
    const { paperPdf } = await import('./export-pdf');
    return paperPdf(preview.svg, options.preset);
  }
  if (format === 'svg') return new Blob([preview.svg], { type: 'image/svg+xml;charset=utf-8' });
  return svgToPng(preview.svg, preview.geometry.pixelWidth, preview.geometry.pixelHeight);
}
