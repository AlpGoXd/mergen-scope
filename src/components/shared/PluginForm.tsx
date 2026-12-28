import { Fragment, useId } from 'react';
import type { ReactNode } from 'react';
import { formatEngineeringValue, parseFrequencyToken } from '../../domain/format';
import {
  formatReadoutValue, parseFormNumberText, stepFormNumberText, visibleFormFieldIds,
} from '../../domain/plugin-form';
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
  /** Host-owned fields drawn in the same grid before the plugin's own fields. */
  readonly leading?: ReactNode;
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
  leading,
  onChange,
  onAction,
}: PluginFormProps) {
  const baseId = useId();
  const ask = useAsk();
  const visibleIds = visibleFormFieldIds(schema, values, errors);
  const formError = errors?.['_form'];

  if (!leading && visibleIds.length === 0 && !formError) {
    return null;
  }

  return (
    <div className="plugin-form-wrap">
      {(leading || visibleIds.length > 0) && (
        <div className="plugin-form">
          {leading}
          {visibleIds.map((id) => {
            const field = schema[id];
            if (!field) return null;
            if (field.kind === 'section') {
              return (
                <div
                  key={id}
                  className="plugin-form__section t-section"
                  role="heading"
                  aria-level={4}
                  title={field.help}
                >
                  {field.title}
                </div>
              );
            }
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
                    title={field.help}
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
                const step = field.step;
                control = (
                  <EditableValue
                    label={field.title}
                    title={field.help}
                    value={`${String(numVal).replace('-', '\u2212')}${field.unit ? ` ${field.unit}` : ''}`}
                    editValue={String(numVal)}
                    onStep={step !== undefined
                      ? (text, direction, large) => stepFormNumberText(text, step, direction, {
                          unit: field.unit, min: field.min, max: field.max, large,
                        })
                      : undefined}
                    onCommit={(text) => {
                      const parsed = parseFormNumberText(text, field.unit);
                      if (parsed === null) {
                        return 'Enter a finite number.';
                      }
                      onChange({ ...values, [id]: parsed });
                      return null;
                    }}
                  />
                );
                break;
              }
              case 'text': {
                const raw = values[id];
                const textVal = typeof raw === 'string' ? raw : field.defaultValue;
                control = (
                  <input
                    id={controlId}
                    type="text"
                    className="plugin-form__text t-label"
                    value={textVal}
                    maxLength={field.maxLength ?? 120}
                    aria-invalid={fieldError ? true : undefined}
                    title={field.help}
                    onChange={(event) => onChange({ ...values, [id]: event.target.value })}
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
                    title={field.help}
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
                    title={field.help ?? `Turn ${field.title} ${boolVal ? 'off' : 'on'}`}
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
                  <span className="plugin-form__readout t-label" data-readout={id} title={field.help}>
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
                    title={actionDisabledReason ? undefined : field.help ?? `Run "${field.title}" on the device`}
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
                {field.kind === 'choice' || field.kind === 'text' ? (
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
