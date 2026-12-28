import type { usePluginWorkspaceMode } from '../../hooks/use-plugin-workspace-mode';
import { formatAdaptiveXAxisValue, formatWithUnit } from '../../domain/format';
import { validateFormValues } from '../../domain/plugin-form';
import { presetBindings, presetCandidates, presetMarkerId } from '../../domain/workspace/workspace-preset';
import { useAnalysisState } from '../../stores/analysis-store';
import { useAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useMarkerState } from '../../stores/marker-store';
import { useTraceState } from '../../stores/trace-store';
import { Dialog, MessageBar, Select } from '../shared/Controls';
import { PluginForm } from '../shared/PluginForm';
import './plugin-workspace.css';

type WorkspaceMode = ReturnType<typeof usePluginWorkspaceMode>;

const CHECK_MARKS = { pass: '✓ Pass', fail: '× Fail', unknown: '? Unknown' };

export function PresetDialog({ controls }: { controls: WorkspaceMode }) {
  const { state } = useAggregateWorkspace();
  const { pending, setPending, apply } = controls;
  if (!pending) return null;
  const { preset, values, bindings } = pending;
  const options = presetCandidates(state, preset);
  const checked = validateFormValues(preset.inputs ?? {}, values);
  const unresolved = Object.entries(options).some(([slot, items]) =>
    items.length > 1 && !items.some(item => item.id === bindings[slot]));
  const missing = Object.entries(options).filter(([, items]) => !items.length)
    .map(([slot]) => requirementName(preset, slot));
  return <Dialog open title={preset.name} confirmLabel="Apply preset"
    confirmDisabled={!checked.ok || unresolved} onConfirm={() => apply(pending)} onClose={() => setPending(undefined)}>
    <div className="app-dialog__body preset-dialog">
      <p className="t-label">{preset.description}</p>
      {preset.inputs && <PluginForm schema={preset.inputs} values={values} errors={checked.ok ? undefined : checked.errors}
        onChange={next => setPending({ ...pending, values: next })} />}
      {Object.entries(options).filter(([, items]) => items.length > 1).map(([slot, items]) => {
        const label = requirementName(preset, slot);
        return <label className="preset-dialog__choice" key={slot}>
          <span className="t-label">{label}</span>
          <Select value={items.some(item => item.id === bindings[slot]) ? bindings[slot] : ''} onChange={event => {
            setPending({ ...pending, bindings: { ...bindings, [slot]: event.target.value } });
          }}>
            <option value="">Choose a trace</option>
            {items.map((item, index) => <option key={item.id} value={item.id}>
              {item.label}{items.filter(candidate => candidate.label === item.label).length > 1 ? ` (${index + 1})` : ''}
            </option>)}
          </Select>
        </label>;
      })}
      {missing.length > 0 && <MessageBar status="warning">Missing traces · {missing.join(', ')}</MessageBar>}
    </div>
  </Dialog>;
}

function requirementName(preset: NonNullable<WorkspaceMode['pending']>['preset'], slot: string): string {
  const requirement = preset.requires[slot];
  return requirement?.kind === 'network' ? requirement.parameter : slot;
}

export function ModeGuide({ controls }: { controls: WorkspaceMode }) {
  const { markers } = useMarkerState();
  const { allKnownTraces } = useTraceState();
  const { analyses } = useAnalysisState();
  const { state, modeApplication } = useAggregateWorkspace();
  const active = controls.active;
  if (!active || !modeApplication) return null;
  const { choice, values, key } = active;
  const { bindings, sourceOrder } = modeApplication;
  const { mode, preset } = choice;
  const fields = mode.guide.fields ?? preset.inputs ?? {};
  const result = validateFormValues(preset.inputs ?? {}, values);
  const options = presetCandidates(state, preset, sourceOrder);
  const missing = Object.entries(options).filter(([, items]) => !items.length)
    .map(([slot]) => requirementName(preset, slot));
  const byId = new Map(markers.map(marker => [marker.id, marker]));
  const definitions = new Map(preset.markers?.map((marker, index) => [marker.label, presetMarkerId(key, index)]));
  const multiple = Object.entries(options).filter(([, items]) => items.length > 1);
  const selected = presetBindings(options, bindings, true);
  // A mode has no Analysis panel: its cards report through their checks, in the plugin's own words.
  const checks = analyses.filter(card => card.modeCard).flatMap(card => card.plugin?.result?.checks ?? []);
  return <section className="plugin-mode-guide" aria-label={mode.guide.title} data-testid="plugin-mode-guide">
    <div className="plugin-mode-guide__inputs">
      <h2 className="t-title">{mode.guide.title}</h2>
      <PluginForm schema={fields} values={values} errors={result.ok ? undefined : result.errors} onChange={controls.changeGuide} />
    </div>
    {mode.guide.readouts.length > 0 && <dl className="plugin-mode-guide__readouts">
      {mode.guide.readouts.map(label => {
        const marker = byId.get(definitions.get(label) ?? '');
        const trace = marker && allKnownTraces.find(item => item.name === marker.trace);
        const y = !marker ? '' : trace?.units.y === 'VSWR' ? `${formatWithUnit(marker.amp, null)} : 1`
          : formatWithUnit(marker.amp, trace?.units.y);
        const at = preset.markers?.find(item => item.label === label)?.at;
        const asked = typeof at === 'object' ? values[at.input] : at;
        const outside = trace && typeof asked === 'number' && trace.data.length > 0
          && (asked < (trace.data[0]?.freq ?? asked) || asked > (trace.data[trace.data.length - 1]?.freq ?? asked));
        return <div key={label}>
          <dt className="t-label">{label}</dt>
          <dd><span className="t-readout plugin-mode-guide__value">{marker && trace ? y : '—'}</span>
            {marker && trace && <span className="t-caption">{formatAdaptiveXAxisValue(marker.freq, Math.abs(marker.freq),
              { domain: trace.domain, unit: trace.units.x })}
              {marker.interpolated ? ' · Interpolated' : ''}</span>}
            {marker && outside && <span className="t-caption plugin-mode-guide__outside">Outside the data · showing the nearest end</span>}
          </dd>
        </div>;
      })}
    </dl>}
    {checks.length > 0 && <ul className="plugin-mode-guide__checks">
      {checks.map((check, index) => <li key={index}>
        <span className="t-label">{CHECK_MARKS[check.status]} · {check.label}</span>
        {check.detail && <span className="t-caption">{check.detail}</span>}
      </li>)}
    </ul>}
    {(missing.length > 0 || multiple.length > 0) && <div className="plugin-mode-guide__status">
      {missing.length > 0 && <MessageBar status="warning">Missing traces · {missing.join(', ')}. Open a file or connect a device.</MessageBar>}
      {multiple.length > 0 && <MessageBar status="warning">Multiple traces match. Choose a source or use the newest.</MessageBar>}
      {multiple.map(([slot, items]) => (
        <label className="preset-dialog__choice" key={slot}>
          <span className="t-label">{requirementName(preset, slot)}</span>
          <Select value={selected[slot] === bindings[slot] ? selected[slot] : ''}
            onChange={event => controls.chooseTrace(slot, event.target.value)}>
            <option value="">Newest · {items.at(-1)?.label}</option>
            {items.map((item, index) => <option key={item.id} value={item.id}>
              {item.label}{items.filter(candidate => candidate.label === item.label).length > 1 ? ` (${index + 1})` : ''}
            </option>)}
          </Select>
        </label>
      ))}
    </div>}
  </section>;
}
