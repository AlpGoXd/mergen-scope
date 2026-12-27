import { Fragment, useState } from 'react';
import type { AnalysisInstance } from '../../types/analysis-instance';
import type { AnalysisDefinition, FormValues } from '../../types/plugin';
import type { Trace } from '../../types/trace';
import type { RegisteredContribution } from '../../plugins/registry';
import type { PluginAnalysisStatus } from '../../domain/analysis/plugin-compute';
import type { NormalizedAnalysisResult } from '../../domain/plugin-results';
import { formatPluginAnalysisValue, isPluginTraceLive, pluginAnalysisParams, pluginAnalysisReason } from '../../domain/analysis/plugin-analysis';
import { useAnalysisDispatch, useAnalysisState } from '../../stores/analysis-store';
import { validateFormValues } from '../../domain/plugin-form';
import { useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useFileState } from '../../stores/file-store';
import { useUiDispatch } from '../../stores/ui-store';
import type { useAnalysisContext } from '../../hooks/use-analysis-context';
import { Btn } from '../shared/Btn';
import { PopoverAt, Select } from '../shared/Controls';
import { Menu } from '../left-panel/Menu';
import { PluginForm } from '../shared/PluginForm';
import { AnalysisCard, Busy, CardMsg, Results } from './kit/Analysis';
import type { AnalysisCardProps } from './kit/types';
import './plugin-analysis.css';

const CHECKS = { pass: '✓ Pass', fail: '× Fail', unknown: '? Unknown' };

function PluginResultView({ result, addTraces }: { result: NormalizedAnalysisResult; addTraces: () => void }) {
  return <Results>
    {result.values?.length ? <dl className="an-kv plugin-analysis__values">
      {result.values.map(({ label, value, unit }, index) => <Fragment key={index}>
        <dt>{label}</dt><dd>{formatPluginAnalysisValue(value, unit)}</dd>
      </Fragment>)}
    </dl> : null}
    {result.table?.columns.length ? <div className="plugin-analysis__table" tabIndex={0} role="region" aria-label="Analysis table">
      <table className="t-label">
        <thead><tr>{result.table.columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
        <tbody>{result.table.rows.map((row, index) => <tr key={index}>
          {row.map((cell, cellIndex) => <td key={cellIndex}>{formatPluginAnalysisValue(cell)}</td>)}
        </tr>)}</tbody>
      </table>
    </div> : null}
    {result.checks?.length ? <ul className="plugin-analysis__checks t-label">
      {result.checks.map((check, index) => <li key={index}>
        <strong>{CHECKS[check.status]}</strong> {check.label}
        {check.detail ? <div className="t-caption">{check.detail}</div> : null}
      </li>)}
    </ul> : null}
    {result.note ? <p className="t-caption plugin-analysis__note">{result.note}</p> : null}
    {result.traces?.length ? <Btn small onClick={addTraces}>Add traces</Btn> : null}
  </Results>;
}

function TraceSelect({ name, trace, traces, definition, onChange }: {
  name: string; trace?: Trace; traces: readonly Trace[];
  definition?: AnalysisDefinition; onChange: (id: string | null) => void;
}) {
  return <label className="plugin-analysis__source t-label">
    <span>{name}</span>
    <Select aria-label={name} value={trace?.id ?? ''} onChange={event => onChange(event.target.value || null)}>
      <option value="">Pick a trace</option>
      {traces.map(item => {
        const reason = definition && pluginAnalysisReason(definition, item);
        return <option key={item.id} value={item.id} disabled={Boolean(reason)}>
          {item.dn || item.name}{reason ? ` · ${reason}` : ''}
        </option>;
      })}
    </Select>
  </label>;
}

export function PluginAnalysisCard({ instance, metadata, definition, ctx, status, dropTarget, dragHandle }: {
  instance: AnalysisInstance;
  metadata: NonNullable<AnalysisInstance['plugin']>;
  definition?: RegisteredContribution<AnalysisDefinition>;
  ctx: ReturnType<typeof useAnalysisContext>;
  status?: PluginAnalysisStatus;
} & Pick<AnalysisCardProps, 'dropTarget' | 'dragHandle'>) {
  const dispatch = useAnalysisDispatch();
  const aggregate = useOptionalAggregateWorkspace();
  const { analyses } = useAnalysisState();
  const uiDispatch = useUiDispatch();
  const { liveFileIds } = useFileState();
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<HTMLElement | { x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<{ readonly base: AnalysisInstance['params']; readonly values: FormValues } | null>(null);
  const source = ctx.traceById.get(instance.source.traceId ?? '');
  const second = ctx.traceById.get(instance.source.secondTraceId ?? '');
  const title = instance.name ?? definition?.title ?? metadata.title;
  const pluginName = definition?.pluginName ?? metadata.name;
  const { result } = metadata;
  const sourceReason = definition ? pluginAnalysisReason(definition, source) : `Needs ${pluginName}`;
  const secondReason = definition?.secondTrace
    ? (!second ? `Pick a trace for ${definition.secondTrace.title}.` : pluginAnalysisReason(definition, second))
    : undefined;
  const reason = sourceReason ?? secondReason ?? status?.reason;
  const live = isPluginTraceLive(source, ctx.traceById, liveFileIds) || isPluginTraceLive(second, ctx.traceById, liveFileIds);
  const id = instance.id;
  const params = definition ? pluginAnalysisParams(definition.params, instance.params) : undefined;
  // Refused values stay in the form with their errors; the card keeps calculating with the last accepted ones.
  const refused = draft?.base === instance.params && definition?.params ? validateFormValues(definition.params, draft.values) : undefined;
  const editParams = (values: FormValues) => {
    if (!definition?.params) return;
    const checked = validateFormValues(definition.params, values);
    setDraft(checked.ok ? null : { base: instance.params, values });
    if (checked.ok) dispatch({ type: 'SET_ANALYSIS_PARAMS', payload: { id, params: { ...checked.values } } });
  };
  const setSource = (patch: Partial<AnalysisInstance['source']>) =>
    dispatch({ type: 'SET_ANALYSIS_SOURCE', payload: { id, source: { ...instance.source, ...patch } } });
  const remove = () => {
    const action = { type: 'REMOVE_ANALYSIS' as const, payload: { id } };
    if (aggregate) aggregate.historyDispatch({ type: 'change', toastMessage: `Removed ${title}`, toastKind: 'delete', command: { slice: 'analysis', action } });
    else dispatch(action);
    if (analyses.length <= 1) uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: false } });
  };
  const firstValue = result?.values?.[0];
  const summary = reason ?? (firstValue && formatPluginAnalysisValue(firstValue.value, firstValue.unit));
  const progress = status?.progress;
  const progressPercent = progress?.fraction != null ? `${Math.round(progress.fraction * 100)}%` : '';
  const titleControl = editing ? <input className="an-card__title an-input" aria-label="Analysis card name" maxLength={120}
    defaultValue={title} ref={element => { if (element && document.activeElement !== element) { element.focus(); element.select(); } }}
    onClick={event => event.stopPropagation()}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Enter') event.currentTarget.blur();
      if (event.key === 'Escape') { event.preventDefault(); setEditing(false); }
    }}
    onBlur={event => {
      setEditing(false);
      if (event.currentTarget.value.trim() !== title) dispatch({ type: 'RENAME_PLUGIN_ANALYSIS', payload: { id, name: event.currentTarget.value } });
    }} /> : undefined;

  return <><AnalysisCard id={id} kind="measure" title={title} titleControl={titleControl} source={source?.dn || source?.name || 'Pick a trace'}
    dragHandle={dragHandle} dropTarget={dropTarget} collapsed={instance.collapsed} summary={summary}
    stale={Boolean(status?.busy && result)}
    overlay={result?.marks?.length || result?.bands?.length ? {
      on: instance.overlay !== false,
      onToggle: () => dispatch({ type: 'SET_ANALYSIS_OVERLAY', payload: { id, overlay: instance.overlay === false } }),
    } : undefined}
    onToggle={() => dispatch({ type: 'SET_ANALYSIS_COLLAPSED', payload: { id, collapsed: !instance.collapsed } })}
    onMenu={(anchor, at) => setMenu(at ?? anchor)} menuOpen={menu !== null}
    onRemove={remove}>
    <div className="t-caption">{pluginName}</div>
    <TraceSelect name="Source trace" trace={source} traces={ctx.allKnownTraces} definition={definition} onChange={traceId => setSource({ traceId })} />
    {definition?.secondTrace || (!definition && instance.source.secondTraceId !== undefined)
      ? <TraceSelect name={definition?.secondTrace?.title ?? 'Second trace'} trace={second} traces={ctx.allKnownTraces} definition={definition}
        onChange={secondTraceId => setSource({ secondTraceId })} /> : null}
    {definition?.params && params
      ? <PluginForm schema={definition.params} values={refused && draft ? draft.values : params.values}
        {...(refused && !refused.ok ? { errors: refused.errors } : {})} onChange={editParams} />
      : !definition && Object.keys(instance.params).length ? <fieldset disabled className="plugin-analysis__stored">
        <legend className="t-caption">Parameters</legend>
        {Object.entries(instance.params).map(([key, value]) => <label key={key} className="plugin-analysis__source t-label">
          <span>{key}</span><input className="an-input" value={String(value)} readOnly />
        </label>)}
      </fieldset> : null}
    {params?.reset ? <CardMsg tone="info" text="Some saved parameters changed. Using the current defaults where needed." /> : null}
    {live ? <div className="t-caption">Updates every 1 s</div> : null}
    {reason ? <CardMsg tone={status?.reason && !sourceReason && !secondReason ? 'danger' : 'info'} text={reason}
      action={!sourceReason && !secondReason && status?.reason ? {
        label: 'Retry', onClick: () => dispatch({ type: 'RETRY_PLUGIN_ANALYSIS', payload: { id } }),
      } : undefined} /> : null}
    {status?.busy && definition && !sourceReason && !secondReason
      ? <Busy text={['Computing…', progressPercent, progress?.text].filter(Boolean).join(' ')} /> : null}
    {result ? <PluginResultView result={result} addTraces={() => dispatch({ type: 'ADD_PLUGIN_ANALYSIS_TRACES', payload: { id } })} /> : null}
  </AnalysisCard>
  {menu ? <PopoverAt label={`${title} actions`} at={menu} onClose={() => setMenu(null)}>
    <Menu label={`${title} actions`} entries={[{ label: 'Rename', onSelect: () => { setMenu(null); setEditing(true); } }]} />
  </PopoverAt> : null}</>;
}
