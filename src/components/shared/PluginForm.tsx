import { Fragment, useId } from 'react';
import { formatEngineeringValue, parseFrequencyToken } from '../../domain/format';
import { formatReadoutValue } from '../../domain/plugin-form';
import type { ReadoutValues } from '../../domain/plugin-form';
import { useAsk } from '../../stores/dialog-store';
import type { FormSchema, FormValues } from '../../types/plugin';
import { Btn } from './Btn';
import { MessageBar, Select, Tooltip } from './Controls';
import { EditableValue } from './EditableValue';
import './plugin-form.css';

export interface PluginFormProps {
  readonly schema: FormSchema;
  readonly values: FormValues;
  readonly errors?: Readonly<Record<string, string>>;
  readonly actionDisabledReason?: string | null;
  /** Values for `readout` fields; a missing value shows as not available. */
  readonly readouts?: ReadoutValues;
  readonly onChange: (nextValues: FormValues) => void;
  /** Receives the action ID and the values seen when it was clicked (before any confirmation). */
  readonly onAction?: (id: string, valuesAtClick: FormValues) => Promise<void> | void;
}

export function PluginForm({
  schema,
  values,
  errors,
  actionDisabledReason,
  readouts,
  onChange,
  onAction,
}: PluginFormProps) {
  const baseId = useId();
  const ask = useAsk();
  const entries = Object.entries(schema);
  const formError = errors?.['_form'];

  if (entries.length === 0 && !formError) {
    return null;
  }

  return (
    <div className="plugin-form-wrap">
      {entries.length > 0 && (
        <div className="plugin-form">
          {entries.map(([id, field]) => {
            const controlId = `${baseId}-${id}`;
            const fieldError = errors?.[id];

            let control: React.ReactNode = null;
            switch (field.kind) {
              case 'frequency': {
                const raw = values[id];
                const numVal = typeof raw === 'number' && Number.isFinite(raw) ? raw : field.defaultValue;
                control = (
                  <EditableValue
                    label={field.title}
                    value={formatEngineeringValue(numVal, 'Hz', 9)}
                    onCommit={(text) => {
                      const parsed = parseFrequencyToken(text);
                      if (!Number.isFinite(parsed)) {
                        return 'Enter a valid frequency (e.g. 800 MHz).';
                      }
                      onChange({ ...values, [id]: parsed });
                      return null;
                    }}
                  />
                );
                break;
              }
              case 'number': {
                const raw = values[id];
                const numVal = typeof raw === 'number' && Number.isFinite(raw) ? raw : field.defaultValue;
                control = (
                  <EditableValue
                    label={field.title}
                    value={`${String(numVal).replace('-', '\u2212')}${field.unit ? ` ${field.unit}` : ''}`}
                    editValue={String(numVal)}
                    onCommit={(text) => {
                      let cleaned = text.trim().replace(/\u2212/g, '-');
                      if (field.unit) {
                        const unitNorm = field.unit.trim().toLowerCase();
                        if (unitNorm && cleaned.toLowerCase().endsWith(unitNorm)) {
                          cleaned = cleaned.slice(0, cleaned.length - unitNorm.length).trim();
                        }
                      }
                      if (!cleaned) {
                        return 'Enter a finite number.';
                      }
                      const parsed = Number(cleaned);
                      if (!Number.isFinite(parsed)) {
                        return 'Enter a finite number.';
                      }
                      onChange({ ...values, [id]: parsed });
                      return null;
                    }}
                  />
                );
                break;
              }
              case 'choice': {
                const raw = values[id];
                const val = typeof raw === 'string' ? raw : field.defaultValue;
                control = (
                  <Select
                    id={controlId}
                    aria-label={field.title}
                    value={val}
                    onChange={(event) => onChange({ ...values, [id]: event.target.value })}
                  >
                    {field.options.map((option) => (
                      <option key={option} value={option}>{option}</option>
                    ))}
                  </Select>
                );
                break;
              }
              case 'boolean': {
                const raw = values[id];
                const boolVal = typeof raw === 'boolean' ? raw : field.defaultValue;
                control = (
                  <Btn
                    variant="chip"
                    small
                    active={boolVal}
                    aria-label={field.title}
                    onClick={() => onChange({ ...values, [id]: !boolVal })}
                  >
                    {boolVal ? 'On' : 'Off'}
                  </Btn>
                );
                break;
              }
              case 'readout': {
                const value = readouts !== undefined && Object.hasOwn(readouts, id) ? readouts[id] : undefined;
                control = value === undefined ? (
                  <span className="plugin-form__readout is-empty t-label" data-readout={id} title="Not available">
                    {'\u2014'}
                  </span>
                ) : (
                  <span className="plugin-form__readout t-label" data-readout={id}>
                    {formatReadoutValue(value)}
                    {field.unit ? <span className="plugin-form__readout-unit">{` ${field.unit}`}</span> : null}
                  </span>
                );
                break;
              }
              case 'action': {
                const handleAction = async () => {
                  if (actionDisabledReason) return;
                  const valuesAtClick = values;
                  if (field.danger) {
                    const result = await ask({
                      title: field.title,
                      message: field.help ?? `Run "${field.title}"?`,
                      confirmLabel: field.title,
                      danger: true,
                    });
                    if (result !== 'confirm') return;
                  }
                  await onAction?.(id, valuesAtClick);
                };
                const button = (
                  <Btn
                    small
                    disabled={Boolean(actionDisabledReason)}
                    title={actionDisabledReason ?? field.help}
                    onClick={() => { void handleAction(); }}
                  >
                    {field.title}
                  </Btn>
                );
                control = actionDisabledReason ? <Tooltip text={actionDisabledReason}>{button}</Tooltip> : button;
                break;
              }
            }

            return (
              <Fragment key={id}>
                {field.kind === 'choice' ? (
                  <label className="plugin-form__label t-label" htmlFor={controlId} title={field.help}>
                    {field.title}
                  </label>
                ) : field.kind === 'action' ? (
                  <span className="plugin-form__label" aria-hidden="true" />
                ) : (
                  <span className="plugin-form__label t-label" title={field.help}>
                    {field.title}
                  </span>
                )}
                <div className="plugin-form__control">
                  {control}
                  {fieldError ? (
                    <div className="plugin-form__field-error t-caption" role="alert">
                      {fieldError}
                    </div>
                  ) : null}
                </div>
              </Fragment>
            );
          })}
        </div>
      )}
      {formError ? <MessageBar status="danger">{formError}</MessageBar> : null}
    </div>
  );
}
