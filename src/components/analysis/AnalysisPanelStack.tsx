// The right panel: only Analysis (spec 5.5). Header with the count and "+ Add analysis"; one kit card per instance.
import { useEffect, useMemo, useState } from 'react';
import './kit/analysis.css';
import { AddAnalysisMenu, AnalysisEmpty, AnalysisPanel } from './kit/Analysis';
import type { AddMenuFilter, AddMenuItem } from './kit/types';
import { AnalysisInstanceCard } from './AnalysisInstanceCard';
import { PopoverAt } from '../shared/Controls';
import { useAnalysisContext } from '../../hooks/use-analysis-context';
import { useAnalysisDispatch, useAnalysisState } from '../../stores/analysis-store';
import { useUiDispatch, useUiState } from '../../stores/ui-store';
import { listAddableTools } from '../../domain/analysis/tool-registry';
import { namedTraceOutputs } from '../../domain/analysis/instances';
import { analysisCardTitle, canShowInResultsPane } from '../../domain/analysis/results-pane-view';
import { useListReorder } from '../../hooks/use-list-reorder';
import { ANALYSIS_DRAG_MIME, beginAnalysisCardDrag, endAnalysisCardDrag } from '../panes/results-drag';

const RECENT_KEY = 'mergen-recent-analyses';
const ANALYSIS_REORDER_MIME = 'application/x-mergen-analysis-reorder';
function readRecent(): string[] {
  try { const raw: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string').slice(0, 3) : []; } catch { return []; }
}
function writeRecent(ids: string[]): void {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(ids.slice(0, 3))); } catch { /* storage unavailable */ }
}

export function AnalysisPanelStack() {
  const { analyses } = useAnalysisState();
  const analysisDispatch = useAnalysisDispatch();
  const reorder = useListReorder(ANALYSIS_REORDER_MIME, analyses.map(instance => instance.id), (source, index) => {
    const instance = analyses[source];
    if (instance) analysisDispatch({ type: 'MOVE_ANALYSIS', payload: { id: instance.id, index } });
  });
  const uiDispatch = useUiDispatch();
  const { focusAnalysisId } = useUiState();
  useEffect(() => {
    if (!focusAnalysisId) return;
    const card = document.querySelector<HTMLElement>(`[data-testid="analysis-card-${CSS.escape(focusAnalysisId)}"]`);
    card?.scrollIntoView({ block: 'nearest' });
    card?.focus({ preventScroll: true });
    uiDispatch({ type: 'SET', payload: { key: 'focusAnalysisId', value: null } });
  }, [focusAnalysisId, uiDispatch]);
  const ctx = useAnalysisContext();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AddMenuFilter>('all');
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  const [recent, setRecent] = useState<string[]>(readRecent);
  const traceId = ctx.targetTrace?.id ?? null;

  const items = useMemo<AddMenuItem[]>(() => listAddableTools({ trace: ctx.targetTrace, inputs: ctx.inputs, analyses }).map(item => ({
    id: item.id, kind: item.kind === 'math' ? 'math' : 'measure', title: item.title, note: item.description, aliases: item.aliases,
    ...(item.disabledReason ? { disabledReason: item.disabledReason } : {}), ...(item.open ? { added: true } : {}),
  })), [ctx.targetTrace, ctx.inputs, analyses]);
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const byKind = items.filter(item => filter === 'all' || item.kind === filter);
    const matching = byKind.filter(item =>
      [item.title, item.note, ...(item.aliases ?? [])].some(value => value.toLowerCase().includes(term)));
    if (!term) return matching;
    const shortcuts = byKind.flatMap(item => namedTraceOutputs(item.id)
      .filter(output => output.title?.toLowerCase().includes(term))
      .map(output => ({
        id: `${item.id}/${output.key}`, kind: item.kind, title: `${item.title} › ${output.title}`,
        note: 'Create or select this trace.', disabledReason: item.disabledReason,
      })));
    return [...shortcuts.sort((a, b) => a.title.localeCompare(b.title)), ...matching];
  }, [items, filter, query]);
  const recentItems = recent.map(id => items.find(item => item.id === id)).filter((item): item is AddMenuItem => item !== undefined && (filter === 'all' || item.kind === filter));

  const close = () => { setAnchor(null); setQuery(''); setActiveId(undefined); };
  const pick = (id: string) => {
    const picked = visible.find(item => item.id === id);
    if (!picked || picked.disabledReason) return;
    const other = ctx.visibleTraces.find(trace => trace.id !== traceId);
    const [toolId = id, outputKey] = id.split('/');
    const owners = outputKey ? analyses.filter(card => card.toolId === toolId && card.source.traceId === traceId) : [];
    const owner = outputKey ? owners.find(card => card.outputTraceIds?.[outputKey]) ?? owners[0] : undefined;
    if (owner) analysisDispatch({ type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: owner.id, key: outputKey } });
    else analysisDispatch({ type: 'ADD_ANALYSIS', payload: { toolId, outputKey, source: { traceId, ...(id === 'trace-math' ? { secondTraceId: other?.id ?? null } : {}) } } });
    uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
    const next = [toolId, ...recent.filter(entry => entry !== toolId)].slice(0, 3);
    setRecent(next); writeRecent(next);
    close();
  };
  const move = (delta: number) => {
    const enabled = visible.filter(item => !item.disabledReason);
    if (!enabled.length) return;
    const index = enabled.findIndex(item => item.id === activeId);
    setActiveId(enabled[(index + delta + enabled.length) % enabled.length]?.id);
  };
  const onAdd = (button: HTMLElement) => setAnchor(button);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        reorder.clear();
        endAnalysisCardDrag();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      endAnalysisCardDrag();
    };
  }, []);

  return (
    <>
      <AnalysisPanel count={analyses.length} addOpen={anchor !== null} onAdd={onAdd}
        empty={<AnalysisEmpty onAdd={onAdd} />}>
        {analyses.map(instance => {
          const line = instance.source.lineId != null
            ? ctx.refLines.find(ref => ref.id === instance.source.lineId)
            : undefined;
          const title = analysisCardTitle(instance, line);
          const canDropOnPane = canShowInResultsPane(instance.toolId);
          return (
            <AnalysisInstanceCard key={instance.id} instance={instance} dropTarget={reorder.target(instance.id)}
              dragHandle={<span className="an-card__drag-handle" data-testid={`analysis-drag-handle-${instance.id}`} title={canDropOnPane ? 'Drag to reorder or drop onto a pane' : 'Drag to reorder'} aria-hidden="true" draggable
                onClick={event => event.stopPropagation()}
                onDragStart={event => {
                  reorder.start(event, instance.id);
                  event.dataTransfer.effectAllowed = 'move';
                  if (event.currentTarget.parentElement) event.dataTransfer.setDragImage(event.currentTarget.parentElement, 8, 10);
                  if (canDropOnPane) {
                    event.dataTransfer.setData(ANALYSIS_DRAG_MIME, instance.id);
                    beginAnalysisCardDrag({ id: instance.id, title });
                  }
                }}
                onDragEnd={() => {
                  reorder.clear();
                  endAnalysisCardDrag();
                }} />} />
          );
        })}
      </AnalysisPanel>
      {anchor ? (
        <PopoverAt label="Add analysis" at={anchor} onClose={close}>
          <div onKeyDown={event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
            else if (event.key === 'Enter' && activeId && event.target instanceof HTMLInputElement) {
              event.preventDefault();
              pick(activeId);
            }
          }}>
            <AddAnalysisMenu query={query} filter={filter} {...(recentItems.length ? { recent: recentItems } : {})} items={visible}
              {...(activeId ? { activeId } : {})}
              onQuery={value => { setQuery(value); setActiveId(undefined); }}
              onFilter={value => { setFilter(value); setActiveId(undefined); }} onPick={pick} />
          </div>
        </PopoverAt>
      ) : null}
    </>
  );
}
