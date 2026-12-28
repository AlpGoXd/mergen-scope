// The right panel: only Analysis (spec 5.5). Header with the count and "+ Add analysis"; one kit card per instance.
import { useEffect, useMemo, useState } from 'react';
import './kit/analysis.css';
import { AddAnalysisMenu, AnalysisEmpty, AnalysisPanel } from './kit/Analysis';
import type { AddMenuItem } from './kit/types';
import { AnalysisInstanceCard } from './AnalysisInstanceCard';
import { PluginAnalysisCard } from './PluginAnalysisCard';
import { listAnalyses } from '../../plugins/registry';
import { useOptionalPlugins } from '../../stores/plugin-store';
import { pluginAnalysisReason } from '../../domain/analysis/plugin-analysis';
import { MAX_PLUGIN_CARDS } from '../../domain/analysis/plugin-workspace';
import { startingFormValues } from '../../domain/plugin-settings';
import { PopoverAt } from '../shared/Controls';
import { useAnalysisContext } from '../../hooks/use-analysis-context';
import { useAnalysisDispatch, useAnalysisState } from '../../stores/analysis-store';
import { useUiDispatch, useUiState } from '../../stores/ui-store';
import { listAddableTools } from '../../domain/analysis/tool-registry';
import { orderToolGroups, toolGroupLabel, toolGroupOf } from '../../domain/analysis/tool-groups';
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
  const { analyses, pluginRuns } = useAnalysisState();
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
  const [anchor, setAnchor] = useState<HTMLElement | { x: number; y: number } | null>(null);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  const [recent, setRecent] = useState<string[]>(readRecent);
  const traceId = ctx.targetTrace?.id ?? null;
  const pluginStore = useOptionalPlugins();
  const enabledPlugins = pluginStore?.enabled;
  const plugins = useMemo(() => listAnalyses(enabledPlugins ?? []), [enabledPlugins]);
  const pluginById = useMemo(() => new Map(plugins.map(item => [item.id, item])), [plugins]);

  const items = useMemo<AddMenuItem[]>(() => {
    const capped = analyses.filter(card => card.plugin).length >= MAX_PLUGIN_CARDS;
    return [
      ...listAddableTools({ trace: ctx.targetTrace, inputs: ctx.inputs, analyses }).map((item): AddMenuItem => ({
        id: item.id, kind: item.kind === 'math' ? 'math' : 'measure', title: item.title, note: item.description, aliases: item.aliases,
        ...(item.disabledReason ? { disabledReason: item.disabledReason } : {}), ...(item.fixable ? { fixable: true } : {}), ...(item.open ? { added: true } : {}),
      })),
      ...plugins.map((item): AddMenuItem => ({
        id: item.id, kind: 'measure', title: item.title, note: item.description, caption: item.pluginName,
        disabledReason: pluginAnalysisReason(item, ctx.targetTrace) ?? (capped ? `Remove a plugin card to add more (limit ${MAX_PLUGIN_CARDS}).` : undefined),
        added: analyses.some(card => card.toolId === item.id && card.source.traceId === traceId),
      })),
    ];
  }, [ctx.targetTrace, ctx.inputs, analyses, plugins, traceId]);
  const searching = query.trim() !== '';
  // Browsing: task groups for the selected trace, plus the fold of tools that cannot run on it.
  const grouped = useMemo(() => orderToolGroups(items), [items]);
  // Searching: one flat list, disabled tools and output shortcuts included.
  const found = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return [];
    const matching = items.filter(item =>
      [item.title, item.note, item.caption ?? '', ...(item.aliases ?? [])].some(value => value.toLowerCase().includes(term)));
    const shortcuts = items.flatMap(item => namedTraceOutputs(item.id)
      .filter(output => output.title?.toLowerCase().includes(term))
      .map(output => ({
        id: `${item.id}/${output.key}`, kind: item.kind, title: `${item.title} › ${output.title}`,
        note: 'Create or select this trace.', ...(item.disabledReason ? { disabledReason: item.disabledReason } : {}), ...(item.fixable ? { fixable: true } : {}),
      })));
    return [...shortcuts.sort((a, b) => a.title.localeCompare(b.title)), ...matching];
  }, [items, query]);
  const groups = useMemo(() => grouped.groups.map(group => ({ id: group.id, label: group.label, items: group.items })), [grouped]);
  const recentItems = recent.map(id => items.find(item => item.id === id)).filter((item): item is AddMenuItem => item !== undefined)
    .map(item => {
      const group = toolGroupOf(item.id);
      return item.disabledReason || !group ? item : { ...item, note: toolGroupLabel(group) };
    });

  const close = () => { setAnchor(null); setQuery(''); setActiveId(undefined); };
  const pick = (id: string) => {
    const picked = (searching ? found : items).find(item => item.id === id);
    if (!picked || (picked.disabledReason && !picked.fixable)) return;
    const other = ctx.visibleTraces.find(trace => trace.id !== traceId);
    const plugin = pluginById.get(id);
    const [toolId = id, outputKey] = plugin ? [id] : id.split('/');
    const owners = outputKey ? analyses.filter(card => card.toolId === toolId && card.source.traceId === traceId) : [];
    const owner = outputKey ? owners.find(card => card.outputTraceIds?.[outputKey]) ?? owners[0] : undefined;
    if (plugin) {
      const otherAccepted = ctx.visibleTraces.find(trace => trace.id !== traceId && !pluginAnalysisReason(plugin, trace));
      analysisDispatch({ type: 'ADD_PLUGIN_ANALYSIS', payload: {
        toolId, source: { traceId, ...(plugin.secondTrace ? { secondTraceId: otherAccepted?.id ?? null } : {}) },
        plugin: { name: plugin.pluginName, title: plugin.title },
        params: startingFormValues(plugin.params ?? {}, {
          settingsSchema: plugin.plugin.settings,
          settings: pluginStore?.getPluginSettings(plugin.plugin),
        }),
      } });
    } else if (owner) analysisDispatch({ type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: owner.id, key: outputKey } });
    // A trace the tool refuses gets the card (with its fix) and no empty output trace.
    else analysisDispatch({ type: 'ADD_ANALYSIS', payload: { toolId, outputKey: picked.fixable ? undefined : outputKey, source: { traceId, ...(id === 'trace-math' ? { secondTraceId: other?.id ?? null } : {}) } } });
    uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
    const next = [toolId, ...recent.filter(entry => entry !== toolId)].slice(0, 3);
    setRecent(next); writeRecent(next);
    close();
  };
  const move = (delta: number) => {
    const enabled = searching ? found.filter(item => !item.disabledReason) : groups.flatMap(group => group.items);
    if (!enabled.length) return;
    const index = enabled.findIndex(item => item.id === activeId);
    setActiveId(enabled[(index + delta + enabled.length) % enabled.length]?.id);
  };
  const onAdd = (at: HTMLElement | { x: number; y: number }) => setAnchor(at);
  useEffect(() => {
    const open = () => setAnchor(document.querySelector<HTMLElement>('.an-panel__head [aria-haspopup="menu"]'));
    window.addEventListener('mergen-add-analysis', open);
    return () => window.removeEventListener('mergen-add-analysis', open);
  }, []);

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
          const definition = pluginById.get(instance.toolId);
          const title = instance.name ?? definition?.title ?? instance.plugin?.title ?? analysisCardTitle(instance, line);
          const isEye = instance.toolId === 'eye-diagram';
          const canDropOnPane = isEye || canShowInResultsPane(instance.toolId);
          const dragHandle = <span className="an-card__drag-handle" data-testid={`analysis-drag-handle-${instance.id}`} title={canDropOnPane ? 'Drag to reorder or drop onto a pane' : 'Drag to reorder'} aria-hidden="true" draggable
                onClick={event => event.stopPropagation()}
                onDragStart={event => {
                  reorder.start(event, instance.id);
                  event.dataTransfer.effectAllowed = 'move';
                  if (event.currentTarget.parentElement) event.dataTransfer.setDragImage(event.currentTarget.parentElement, 8, 10);
                  if (canDropOnPane) {
                    event.dataTransfer.setData(ANALYSIS_DRAG_MIME, instance.id);
                    beginAnalysisCardDrag({ id: instance.id, title, kind: isEye ? 'eye' : 'results' });
                  }
                }}
                onDragEnd={() => {
                  reorder.clear();
                  endAnalysisCardDrag();
                }} />;
          const props = { instance, dragHandle, dropTarget: reorder.target(instance.id) };
          return instance.plugin
            ? <PluginAnalysisCard key={instance.id} {...props} metadata={instance.plugin} definition={definition} ctx={ctx} status={pluginRuns?.[instance.id]} />
            : <AnalysisInstanceCard key={instance.id} {...props} />;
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
            <AddAnalysisMenu query={query} {...(recentItems.length ? { recent: recentItems } : {})} items={found} groups={groups} unavailable={grouped.unavailable}
              {...(activeId ? { activeId } : {})}
              onQuery={value => { setQuery(value); setActiveId(undefined); }} onPick={pick} />
          </div>
        </PopoverAt>
      ) : null}
    </>
  );
}
