import { EyeMaskSettings } from './EyeMaskSettings';
import { CardMsg, Params } from './kit/Analysis';
import type { ParamField } from './kit/types';
import { eyeCardMessage } from '../../domain/analysis/eye/card-view';
import type { EyeCardGroup } from '../../domain/analysis/eye/card-view';
import type { EyeResult } from '../../domain/analysis/eye/types';
import type { AnalysisInstance, EyeResultGroupId } from '../../types/analysis-instance';
import { Btn } from '../shared/Btn';
import { useAnalysisDispatch, useAnalysisState } from '../../stores/analysis-store';
import { useUiDispatch } from '../../stores/ui-store';

// Leads from the ISI group to the Equalizer card of the same source trace.
function EqualizeRow({ instance }: { instance: AnalysisInstance }) {
  const { analyses } = useAnalysisState();
  const analysisDispatch = useAnalysisDispatch();
  const uiDispatch = useUiDispatch();
  const traceId = instance.source.traceId;
  const existing = traceId ? analyses.find(item => item.toolId === 'equalizer' && item.source.traceId === traceId) : undefined;
  const equalize = () => {
    if (!traceId) return;
    if (existing) {
      if (existing.collapsed) analysisDispatch({ type: 'SET_ANALYSIS_COLLAPSED', payload: { id: existing.id, collapsed: false } });
      uiDispatch({ type: 'SET', payload: { key: 'focusAnalysisId', value: existing.id } });
    } else {
      analysisDispatch({ type: 'ADD_ANALYSIS', payload: { toolId: 'equalizer', source: { traceId } } });
    }
    uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
  };
  return <div className="an-eye-equalize">
    <span className="t-caption">Try a CTLE / FFE on this signal.</span>
    <Btn small disabled={!traceId} title={traceId ? undefined : 'Pick a source trace first.'} onClick={equalize}>
      {existing ? 'Show Equalizer' : 'Equalize…'}
    </Btn>
  </div>;
}

export function EyeDiagramResults({ instance, groups, result, sourcePane, reason, targetBer, closed, onGroups, onParams }: {
  instance: AnalysisInstance;
  groups: EyeCardGroup[];
  result: EyeResult | undefined;
  sourcePane: string | undefined;
  reason: string | undefined;
  targetBer: ParamField;
  closed: readonly EyeResultGroupId[];
  onGroups: (closed: readonly EyeResultGroupId[]) => void;
  onParams: (patch: AnalysisInstance['params']) => void;
}) {
  return <>
    {reason && <CardMsg tone="warning" text={reason} />}
    {result?.messages.map(message => {
      const display = eyeCardMessage(message, instance.params['range'] === 'visible' ? sourcePane : undefined);
      return display && <div key={message.code} data-message-code={message.code}><CardMsg {...display} /></div>;
    })}
    {groups.map(group => {
      const open = !closed.includes(group.id);
      const id = `${instance.id}-eye-${group.id}`;
      return <div className="an-eye-group" key={group.id}>
        <button className="an-eye-group__head" type="button" aria-expanded={open} aria-controls={id}
          onClick={() => onGroups(open ? [...closed, group.id] : closed.filter(item => item !== group.id))}>
          <span className="an-eye-group__caret" aria-hidden="true">{open ? '▾' : '›'}</span>
          <span>{group.label}</span>{' '}
          {group.badge && <><span className="t-caption">{group.badge}</span>{' '}</>}
          <span className="an-eye-group__summary">{group.summary}</span>
        </button>
        <div id={id} hidden={!open}>
          {open && group.id === 'equalization' && <EqualizeRow instance={instance} />}
          {group.id === 'mask' && <EyeMaskSettings key={instance.source.traceId} instance={instance} onParams={onParams} />}
          {open && group.id === 'statistics' && <>
            <Params cardId={instance.id} fields={[targetBer]} />
            {result?.messages.map(message => {
              const display = message.code === 'rough-statistics' && message.uiCount >= 100
                ? eyeCardMessage(message, undefined, true) : undefined;
              return display && <div key={message.code} data-message-code={message.code}><CardMsg {...display} /></div>;
            })}
          </>}
          {open && group.rows.length > 0 && <dl className="an-kv an-eye-group__values">
            {group.rows.map(row => {
              const chip = row.tone ? `an-eye-chip an-eye-chip--${row.tone}` : undefined;
              return [
                <dt key={`${row.label}-label`} title={row.title}>{row.label}</dt>,
                <dd key={`${row.label}-value`}>
                  <span className={row.badge ? undefined : chip}>{row.value}</span>
                  {row.detail && <span className="an-eye-group__detail"> · {row.detail}</span>}
                  {row.badge && <> <span className={chip}>{row.badge}</span></>}
                </dd>,
              ];
            })}
          </dl>}
          {open && group.note && <CardMsg tone="info" text={group.note} />}
        </div>
      </div>;
    })}
  </>;
}
