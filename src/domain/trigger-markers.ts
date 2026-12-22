// ============================================================================
// Mergen Scope — Trigger Markers
// ============================================================================
// Pure, React-free. Device settings that also show as draggable marks on the
// device's time charts: where time zero sits, and the trigger level.
// ============================================================================

import type { FormSchema, FormValues } from '../types/plugin';
import { isFormFieldConditionMet, stepFormNumber } from './plugin-form';

export type TriggerMarkerKind = 'trigger-position' | 'trigger-level';

export interface TriggerSetting {
  readonly kind: TriggerMarkerKind;
  readonly fieldId: string;
  readonly title: string;
  readonly unit: string;
  readonly value: number;
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly step: number | undefined;
  readonly integer: boolean;
}

/** The marker fields of a panel that the user can see, with their current values. */
export function triggerSettings(schema: FormSchema, values: FormValues): TriggerSetting[] {
  return Object.entries(schema).flatMap(([fieldId, field]) => {
    if (field.kind !== 'number' || !field.marker || !isFormFieldConditionMet(field, schema, values)) return [];
    const value = Object.hasOwn(values, fieldId) ? values[fieldId] : field.defaultValue;
    if (typeof value !== 'number' || !Number.isFinite(value)) return [];
    return [{
      kind: field.marker, fieldId, title: field.title, value, unit: field.unit ?? '',
      min: field.min, max: field.max, step: field.step, integer: field.integer === true,
    }];
  });
}

/** The x range a reading covers, or will cover once it is complete. */
export interface RecordRange { readonly start: number; readonly end: number }

/** Where the next reading puts time zero, on the axis of the one shown now. */
export function triggerTime({ start, end }: RecordRange, percent: number): number {
  const x = start + (end - start) * percent / 100;
  // The device rounds to a sample, so zero is zero when it is that close.
  return Math.abs(x) <= (end - start) * 1e-3 ? 0 : x;
}

export function triggerPercent({ start, end }: RecordRange, x: number): number {
  return end > start ? 100 * (x - start) / (end - start) : 0;
}

/** A dragged value, no finer than one pixel can show and within the field's limits. */
export function roundTriggerValue(setting: TriggerSetting, value: number, perPixel: number): number {
  const { min, max, integer } = setting;
  const decimals = perPixel > 0 && Number.isFinite(perPixel) ? Math.min(12, Math.max(0, -Math.ceil(Math.log10(perPixel)))) : 6;
  const snapTo = setting.kind === 'trigger-position' ? [0, 50, 100] : [0];
  const snapped = snapTo.find((target) => Math.abs(value - target) <= 5 * perPixel);
  let next = snapped ?? Number(value.toFixed(integer ? 0 : decimals));
  if (min !== undefined) next = Math.max(min, next);
  if (max !== undefined) next = Math.min(max, next);
  return next === 0 ? 0 : next;
}

/** One arrow key press: the field's own step, or about a hundredth of what the chart shows. */
export function stepTriggerValue(setting: TriggerSetting, direction: 1 | -1, large: boolean, shownSpan: number): number {
  const { min, max } = setting;
  const automatic = setting.kind === 'trigger-position' ? 1 : 10 ** Math.floor(Math.log10(shownSpan / 100));
  const step = setting.step ?? (setting.integer ? Math.max(1, automatic) : automatic);
  return stepFormNumber(setting.value, step, direction, {
    large, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}),
  });
}

export function formatTriggerValue({ unit }: TriggerSetting, value: number): string {
  const number = String(Number(value.toPrecision(4))).replace('-', '\u2212');
  return unit ? `${number} ${unit}` : number;
}
