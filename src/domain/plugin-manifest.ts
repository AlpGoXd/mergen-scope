import type { FormField, FormSchema, PluginManifest, PluginManifestDevice } from '../types/plugin';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FIELD_ID = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;
const RESERVED_FIELDS = new Set(['__proto__', 'constructor', 'prototype', '_form']);

export type PluginManifestResult =
  | { readonly ok: true; readonly manifest: PluginManifest }
  | { readonly ok: false; readonly reason: string };

type FormSchemaResult =
  | { readonly ok: true; readonly schema: FormSchema }
  | { readonly ok: false; readonly reason: string };

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0;
}

function optionalText(value: unknown, max: number): value is string | undefined {
  return value === undefined || (typeof value === 'string' && value.length <= max);
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function optionalFinite(value: unknown): value is number | undefined {
  return value === undefined || finite(value);
}

function optionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === 'boolean';
}

type FieldResult = { readonly field: FormField } | { readonly reason: string };

const KNOWN_KINDS = 'number, frequency, choice, boolean, readout or action';

function cleanField(value: unknown): FieldResult {
  if (!isPlainRecord(value)) return { reason: 'must be an object.' };
  const { kind, title, help, defaultValue, unit, min, max, step, integer, options, danger } = value;
  if (!text(title, 60)) return { reason: 'title must contain 1 to 60 characters.' };
  if (!optionalText(help, 200)) return { reason: 'help may contain at most 200 characters.' };
  const common = { title, ...(help !== undefined ? { help } : {}) };

  switch (kind) {
    case 'frequency':
    case 'number': {
      if (!finite(defaultValue)) return { reason: 'defaultValue must be a finite number.' };
      if (!optionalFinite(min) || !optionalFinite(max)) return { reason: 'min and max must be finite numbers.' };
      if ((min !== undefined && defaultValue < min) || (max !== undefined && defaultValue > max)) {
        return { reason: 'defaultValue must lie between min and max.' };
      }
      const range = {
        defaultValue,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
      };
      if (kind === 'frequency') {
        if (defaultValue < 0 || (min !== undefined && min < 0)) return { reason: 'frequencies cannot be negative.' };
        return { field: { kind, ...common, ...range } };
      }
      if (!optionalText(unit, 40)) return { reason: 'unit may contain at most 40 characters.' };
      if (!optionalFinite(step) || (step !== undefined && step <= 0)) return { reason: 'step must be a positive number.' };
      if (!optionalBoolean(integer)) return { reason: 'integer must be true or false.' };
      if (integer && !Number.isInteger(defaultValue)) return { reason: 'defaultValue must be an integer.' };
      return {
        field: {
          kind, ...common, ...range,
          ...(unit !== undefined ? { unit } : {}),
          ...(step !== undefined ? { step } : {}),
          ...(integer !== undefined ? { integer } : {}),
        },
      };
    }
    case 'choice': {
      if (!Array.isArray(options) || options.length < 1 || options.length > 100) {
        return { reason: 'options must list 1 to 100 choices.' };
      }
      if (typeof defaultValue !== 'string') return { reason: 'defaultValue must be one of the options.' };
      const clean = new Set<string>();
      for (const option of options) {
        if (!text(option, 120)) return { reason: 'each option must contain 1 to 120 characters.' };
        if (clean.has(option)) return { reason: 'options must be distinct.' };
        clean.add(option);
      }
      return clean.has(defaultValue)
        ? { field: { kind, ...common, defaultValue, options: [...clean] } }
        : { reason: 'defaultValue must be one of the options.' };
    }
    case 'boolean':
      return typeof defaultValue === 'boolean'
        ? { field: { kind, ...common, defaultValue } }
        : { reason: 'defaultValue must be true or false.' };
    case 'readout':
      return optionalText(unit, 40)
        ? { field: { kind, ...common, ...(unit !== undefined ? { unit } : {}) } }
        : { reason: 'unit may contain at most 40 characters.' };
    case 'action':
      return optionalBoolean(danger)
        ? { field: { kind, ...common, ...(danger !== undefined ? { danger } : {}) } }
        : { reason: 'danger must be true or false.' };
    default:
      return {
        reason: typeof kind === 'string'
          ? `kind "${kind.slice(0, 40)}" is not supported; use ${KNOWN_KINDS}.`
          : `kind must be ${KNOWN_KINDS}.`,
      };
  }
}

export function validateFormSchema(value: unknown): FormSchemaResult {
  if (!isPlainRecord(value)) return { ok: false, reason: 'Device panel must be an object.' };
  const schema: Record<string, FormField> = {};
  const ids = Object.keys(value);
  if (ids.length > 40) return { ok: false, reason: 'Device panel may contain at most 40 fields.' };
  for (const id of ids) {
    if (!FIELD_ID.test(id) || RESERVED_FIELDS.has(id)) {
      return { ok: false, reason: `Invalid device panel field ID "${id.slice(0, 64)}".` };
    }
    const checked = cleanField(value[id]);
    if ('reason' in checked) return { ok: false, reason: `Invalid device panel field "${id}": ${checked.reason}` };
    schema[id] = checked.field;
  }
  return { ok: true, schema };
}

export function validatePluginManifest(value: unknown): PluginManifestResult {
  if (!isPlainRecord(value)) return { ok: false, reason: 'Plugin definition must be an object.' };
  const { id, name, version, apiVersion, author, description, contributes } = value;
  if (apiVersion !== 1) return { ok: false, reason: 'This plugin needs a newer Mergen Scope.' };
  if (typeof id !== 'string' || !ID.test(id)) return { ok: false, reason: 'Invalid plugin ID.' };
  if (!text(name, 60)) return { ok: false, reason: 'Plugin name must contain 1 to 60 characters.' };
  if (typeof version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version) || version.length > 64) {
    return { ok: false, reason: 'Plugin version must use x.y.z.' };
  }
  if (!text(author, 80)) return { ok: false, reason: 'Plugin author must contain 1 to 80 characters.' };
  if (!text(description, 200)) return { ok: false, reason: 'Plugin description must contain 1 to 200 characters.' };
  if (!isPlainRecord(contributes)) return { ok: false, reason: 'Plugin contributions must be an object.' };
  const unsupported = Object.keys(contributes).find((kind) => kind !== 'devices');
  if (unsupported !== undefined) {
    return { ok: false, reason: `Unsupported plugin contribution "${unsupported.slice(0, 120)}".` };
  }
  if (!Array.isArray(contributes.devices) || contributes.devices.length < 1 || contributes.devices.length > 8) {
    return { ok: false, reason: 'A plugin must contribute 1 to 8 devices.' };
  }

  const devices: PluginManifestDevice[] = [];
  const ids = new Set<string>();
  for (const [index, device] of contributes.devices.entries()) {
    if (!isPlainRecord(device)) return { ok: false, reason: `Plugin device ${index + 1} must be an object.` };
    const { id, name, note, transport, panel, readTimeoutMs } = device;
    if (typeof id !== 'string' || !ID.test(id)) {
      return { ok: false, reason: `Plugin device ${index + 1} needs an ID of lower-case letters, digits and hyphens.` };
    }
    if (ids.has(id)) return { ok: false, reason: `Plugin device ID "${id}" is used twice.` };
    // Name the device so authors of multi-device plugins can find the problem.
    const fail = (reason: string): PluginManifestResult => ({ ok: false, reason: `Device "${id}": ${reason}` });
    if (!text(name, 60)) return fail('Device name must contain 1 to 60 characters.');
    if (!optionalText(note, 80)) return fail('Device note may contain at most 80 characters.');
    if (readTimeoutMs !== undefined && (!finite(readTimeoutMs) || readTimeoutMs < 1_000 || readTimeoutMs > 600_000)) {
      return fail('Device read timeout must be from 1000 to 600000 ms.');
    }
    let cleanTransport: PluginManifestDevice['transport'];
    if (isPlainRecord(transport) && transport.kind === 'none') {
      cleanTransport = { kind: 'none' };
    } else if (isPlainRecord(transport) && transport.kind === 'websocket') {
      const port = transport.defaultPort;
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) {
        return fail('WebSocket port must be an integer from 1024 to 65535.');
      }
      cleanTransport = { kind: 'websocket', defaultPort: port };
    } else {
      return fail(isPlainRecord(transport) && transport.kind === 'serial'
        ? 'USB serial devices are not supported yet.'
        : "Unsupported device transport; use { kind: 'none' } or { kind: 'websocket', defaultPort }.");
    }

    const checkedPanel = panel === undefined ? undefined : validateFormSchema(panel);
    if (checkedPanel && !checkedPanel.ok) return fail(checkedPanel.reason);
    ids.add(id);
    devices.push({
      id, name, transport: cleanTransport,
      ...(note !== undefined ? { note } : {}),
      ...(readTimeoutMs !== undefined ? { readTimeoutMs } : {}),
      ...(checkedPanel ? { panel: checkedPanel.schema } : {}),
    });
  }

  return { ok: true, manifest: { id, name, version, apiVersion, author, description, contributes: { devices } } };
}
