// ============================================================================
// Mergen Scope — Device Plugin Form Defaults & Validation
// ============================================================================
// React-free, no mutable module-level state.
// ============================================================================

import { dataField, dataRecord } from './plugin-data-fields';
import type { FormField, FormSchema, FormValue, FormValues, ReadoutValue } from '../types/plugin';

/** Readout values the host shows; null in an update clears a value. */
export type ReadoutValues = Readonly<Record<string, ReadoutValue>>;
export type ReadoutUpdate = Readonly<Record<string, ReadoutValue | null>>;

export const MAX_READOUT_ENTRIES = 40;
export const MAX_READOUT_TEXT = 120;
const READOUT_KEY = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;

export type ValidateReadoutsResult =
  | { readonly ok: true; readonly values: ReadoutUpdate }
  | { readonly ok: false; readonly reason: string };

export type ValidateFormValuesResult =
  | { readonly ok: true; readonly values: FormValues }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

/** Serialized into the worker as well as used by the host. Accessors are refused per field. */
export function makeDeviceSettingsCopy(maxBytes: number) {
  const { create, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, keys, prototype } = Object;
  const { apply } = Reflect;
  const { slice } = String.prototype;
  const { isFinite } = Number;
  const WasError = Error;
  return (raw: unknown, onRejected: (id: string) => void): FormValues => {
    if (typeof raw !== 'object' || raw === null) throw new WasError('Settings must be an object.');
    const proto: unknown = getPrototypeOf(raw);
    if (proto !== null && proto !== prototype) throw new WasError('Settings must be a plain object.');
    const ids = keys(raw);
    if (ids.length > 40) throw new WasError('At most 40 settings can be updated at once.');
    let bytes = 0;
    const values = create(null) as Record<string, FormValue>;
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      if (id === undefined) continue;
      const descriptor = getOwnPropertyDescriptor(raw, id);
      const value: unknown = descriptor && hasOwn(descriptor, 'value') ? descriptor.value : undefined;
      bytes += id.length * 2 + 8 + (typeof value === 'string' ? value.length * 2 : 0);
      if (bytes > maxBytes) throw new WasError('Settings update is too large.');
      if (id.length > 64 || id === '__proto__' || id === 'constructor' || id === 'prototype'
        || !(typeof value === 'boolean' || (typeof value === 'number' && isFinite(value))
          || (typeof value === 'string' && value.length <= 500))) {
        onRejected(apply(slice, id, [0, 64]) as string);
        continue;
      }
      values[id] = value;
    }
    return values;
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Extract default values for all value-bearing fields in a form schema. */
export function defaultFormValues(schema: FormSchema): Record<string, FormValue> {
  const values: Record<string, FormValue> = {};
  for (const [key, field] of Object.entries(schema)) {
    if (field.kind === 'readout' || field.kind === 'action' || field.kind === 'section') continue;
    if (key === '__proto__') continue;
    values[key] = field.defaultValue;
  }
  return values;
}

/**
 * Validate and normalize form values against a FormSchema.
 * Unknown keys are dropped, missing keys receive defaults, and readout/action fields are excluded.
 */
export function validateFormValues(schema: FormSchema, values: unknown): ValidateFormValuesResult {
  let supplied: Record<string, unknown>;
  try {
    if (values !== undefined && !isPlainObject(values)) throw new Error();
    supplied = values ?? {};
  } catch {
    return { ok: false, errors: { _form: 'Form settings must be an object.' } };
  }
  const clean: Record<string, FormValue> = {};
  const errors: Record<string, string> = {};

  for (const [key, field] of Object.entries(schema)) {
    if (field.kind === 'readout' || field.kind === 'action' || field.kind === 'section') continue;
    if (key === '__proto__') continue;

    let raw: unknown;
    try {
      const stored = dataField(supplied, key);
      raw = stored === undefined ? field.defaultValue : stored;
    } catch {
      errors[key] = `${field.title} must be a plain value.`;
      continue;
    }

    switch (field.kind) {
      case 'number': {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          errors[key] = `${field.title} must be a finite number.`;
          break;
        }
        if (field.integer && !Number.isInteger(raw)) {
          errors[key] = `${field.title} must be an integer.`;
          break;
        }
        if (field.min !== undefined && raw < field.min) {
          errors[key] = `${field.title} must be at least ${field.min}.`;
          break;
        }
        if (field.max !== undefined && raw > field.max) {
          errors[key] = `${field.title} must be at most ${field.max}.`;
          break;
        }
        clean[key] = raw;
        break;
      }

      case 'frequency': {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          errors[key] = `${field.title} must be a finite number.`;
          break;
        }
        if (raw < 0) {
          errors[key] = `${field.title} cannot be negative.`;
          break;
        }
        if (field.min !== undefined && raw < field.min) {
          errors[key] = `${field.title} must be at least ${field.min}.`;
          break;
        }
        if (field.max !== undefined && raw > field.max) {
          errors[key] = `${field.title} must be at most ${field.max}.`;
          break;
        }
        clean[key] = raw;
        break;
      }

      case 'choice': {
        if (typeof raw !== 'string' || !field.options.includes(raw)) {
          errors[key] = `${field.title} must be one of: ${field.options.join(', ')}.`;
          break;
        }
        clean[key] = raw;
        break;
      }

      case 'text': {
        const max = field.maxLength ?? 120;
        if (typeof raw !== 'string' || raw.length > max) {
          errors[key] = `${field.title} must be text up to ${max} characters.`;
          break;
        }
        clean[key] = raw;
        break;
      }
      case 'boolean': {
        if (typeof raw !== 'boolean') {
          errors[key] = `${field.title} must be true or false.`;
          break;
        }
        clean[key] = raw;
        break;
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, values: clean };
}

/** IDs of the read-only readout fields in a schema. */
export function readoutFieldIds(schema: FormSchema): string[] {
  return Object.entries(schema).filter(([, field]) => field.kind === 'readout').map(([id]) => id);
}

/**
 * Validate an untrusted readout update. With a schema, every key must name one of its readout
 * fields; without one (before the panel is known) keys only need to be valid field IDs.
 */
export function validateReadoutValues(value: unknown, schema?: FormSchema): ValidateReadoutsResult {
  let record: ReturnType<typeof dataRecord>;
  try {
    record = dataRecord(value);
  } catch {
    return { ok: false, reason: 'Readouts must contain plain values and valid IDs.' };
  }
  if (!record) return { ok: false, reason: 'Readouts must be an object.' };
  const keys = Object.keys(record);
  if (keys.length > MAX_READOUT_ENTRIES) {
    return { ok: false, reason: `At most ${MAX_READOUT_ENTRIES} readouts can be set at once.` };
  }
  const clean: Record<string, ReadoutValue | null> = {};
  for (const key of keys) {
    const shown = key.slice(0, 64);
    if (!READOUT_KEY.test(key) || key === '__proto__') return { ok: false, reason: `Invalid readout ID "${shown}".` };
    if (schema !== undefined) {
      const field = Object.hasOwn(schema, key) ? schema[key] : undefined;
      if (field?.kind !== 'readout') return { ok: false, reason: `"${shown}" is not a readout field in the panel.` };
    }
    const entry = record[key];
    if (entry === null || typeof entry === 'boolean' || (typeof entry === 'number' && Number.isFinite(entry))) {
      clean[key] = entry;
    } else if (typeof entry === 'string' && entry.length <= MAX_READOUT_TEXT) {
      clean[key] = entry;
    } else {
      return {
        ok: false,
        reason: `Readout "${shown}" must be text up to ${MAX_READOUT_TEXT} characters, a finite number, true/false or null.`,
      };
    }
  }
  return { ok: true, values: clean };
}

/** Display text for a readout value; numbers keep at most 6 significant digits. */
export function formatReadoutValue(value: ReadoutValue): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    const text = Number.isInteger(value) && Math.abs(value) < 1e9 ? String(value) : String(Number(value.toPrecision(6)));
    return text.replace('-', '\u2212');
  }
  return value;
}

/** Whether a field's `shownWhen` condition currently matches (true when unconditional). */
export function isFormFieldConditionMet(
  field: FormField,
  schema: FormSchema,
  values: FormValues,
): boolean {
  const condition = field.shownWhen;
  if (!condition) return true;
  if (!Object.hasOwn(schema, condition.field)) return false;
  const target = schema[condition.field];
  if (!target || (target.kind !== 'choice' && target.kind !== 'boolean')) return false;
  const raw = Object.hasOwn(values, condition.field) ? values[condition.field] : undefined;
  const effective = target.kind === 'boolean'
    ? (typeof raw === 'boolean' ? raw : target.defaultValue)
    : (typeof raw === 'string' ? raw : target.defaultValue);
  return condition.values.includes(effective);
}

/**
 * Return the IDs of fields that should be shown in schema order.
 * A hidden field with an error is still shown so the user can fix it.
 * A section whose following fields (up to the next section) are all hidden is hidden too.
 */
export function visibleFormFieldIds(
  schema: FormSchema,
  values: FormValues,
  errors?: Readonly<Record<string, string>>,
): string[] {
  const entries = Object.entries(schema);
  const visible = new Array<boolean>(entries.length).fill(false);

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    const [id, field] = entry;
    if (field.kind === 'section') continue;
    const hasError = errors !== undefined && Object.hasOwn(errors, id) && Boolean(errors[id]);
    visible[i] = hasError || isFormFieldConditionMet(field, schema, values);
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    const [, field] = entry;
    if (field.kind !== 'section') continue;
    if (!isFormFieldConditionMet(field, schema, values)) continue;
    let hasVisibleField = false;
    for (let j = i + 1; j < entries.length; j += 1) {
      const next = entries[j];
      if (!next) continue;
      if (next[1].kind === 'section') break;
      if (visible[j]) {
        hasVisibleField = true;
        break;
      }
    }
    visible[i] = hasVisibleField;
  }

  const result: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry && visible[i]) result.push(entry[0]);
  }
  return result;
}

function decimalPlaces(value: number): number {
  const text = String(value);
  const expIndex = text.search(/[eE]/);
  if (expIndex !== -1) {
    const mantissa = text.slice(0, expIndex);
    const exp = Number(text.slice(expIndex + 1));
    const dot = mantissa.indexOf('.');
    const frac = dot === -1 ? 0 : mantissa.length - dot - 1;
    return Math.max(0, frac - exp);
  }
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

/**
 * Step a numeric value by `step` (or `10 * step` when `large` is true), avoiding
 * binary floating-point leftovers and clamping to `[min, max]`.
 */
export function stepFormNumber(
  current: number,
  step: number,
  direction: 1 | -1,
  options?: { readonly min?: number; readonly max?: number; readonly large?: boolean },
): number {
  if (!Number.isFinite(current) || !Number.isFinite(step) || step <= 0) return current;
  const scale = options?.large ? 10 : 1;
  const raw = current + direction * step * scale;
  if (!Number.isFinite(raw)) return current;
  const decimals = Math.max(decimalPlaces(current), decimalPlaces(step));
  let next = decimals <= 20 && Math.abs(raw) < 1e15
    ? Number(raw.toFixed(decimals))
    : Number(raw.toPrecision(12));
  if (options?.min !== undefined && next < options.min) next = options.min;
  if (options?.max !== undefined && next > options.max) next = options.max;
  return Object.is(next, -0) ? 0 : next;
}

/** Parse a user-entered number string, stripping an optional trailing unit and Unicode minus. */
export function parseFormNumberText(text: string, unit?: string): number | null {
  let cleaned = text.trim().replace(/\u2212/g, '-');
  if (unit) {
    const unitNorm = unit.trim().toLowerCase();
    if (unitNorm && cleaned.toLowerCase().endsWith(unitNorm)) {
      cleaned = cleaned.slice(0, cleaned.length - unitNorm.length).trim();
    }
  }
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Step a number input string by `step` for `EditableValue.onStep`. */
export function stepFormNumberText(
  text: string,
  step: number,
  direction: 1 | -1,
  options?: { readonly unit?: string; readonly min?: number; readonly max?: number; readonly large?: boolean },
): string | null {
  const parsed = parseFormNumberText(text, options?.unit);
  if (parsed === null) return null;
  return String(stepFormNumber(parsed, step, direction, options));
}
