// ============================================================================
// Mergen Scope — Device Plugin Form Defaults & Validation
// ============================================================================
// React-free, no mutable module-level state.
// ============================================================================

import type { FormSchema, FormValue, FormValues } from '../types/plugin';

export type ValidateFormValuesResult =
  | { readonly ok: true; readonly values: FormValues }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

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
    if (field.kind === 'readout' || field.kind === 'action') continue;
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
  if (values !== undefined && !isPlainObject(values)) {
    return { ok: false, errors: { _form: 'Form settings must be an object.' } };
  }

  const supplied: Record<string, unknown> = values ?? {};
  const clean: Record<string, FormValue> = {};
  const errors: Record<string, string> = {};

  for (const [key, field] of Object.entries(schema)) {
    if (field.kind === 'readout' || field.kind === 'action') continue;
    if (key === '__proto__') continue;

    const raw =
      Object.hasOwn(supplied, key) && supplied[key] !== undefined
        ? supplied[key]
        : field.defaultValue;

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
