// ============================================================================
// Mergen Scope — Plugin Settings & Remembered Form Values
// ============================================================================
// Pure, React-free domain logic for:
// - Restoring saved form values over defaults, silently dropping invalid entries
// - Declaratively linking contribution fields to same-plugin settings
// - Carrying values across runtime setPanel() replacements
// - Sanitizing and mutating persisted per-plugin values in localStorage
// ============================================================================

import type { FormField, FormSchema, FormValue, FormValues } from '../types/plugin';
import { dataField } from './plugin-data-fields';
import { defaultFormValues, validateFormValues } from './plugin-form';
import { isPlainRecord } from './plugin-manifest';

/** Single localStorage key holding plugin settings and remembered device/exporter values. */
export const PLUGIN_VALUES_STORAGE_KEY = 'mergen-plugin-values';

export interface StoredPluginEntry {
  readonly settings?: Readonly<Record<string, FormValue>>;
  readonly devices?: Readonly<Record<string, Readonly<Record<string, FormValue>>>>;
  readonly deviceBaudRates?: Readonly<Record<string, number>>;
  readonly exporters?: Readonly<Record<string, Readonly<Record<string, FormValue>>>>;
}

/** Standard baud rates offered in the device card for every serial device. */
export const STANDARD_SERIAL_BAUD_RATES: readonly number[] = [
  9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600,
];

export function isValidSerialBaudRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 300 && value <= 12_000_000;
}

/** Allowed baud rates for a serial device: the standard list plus its declared speed if different, sorted ascending. */
export function serialBaudRateOptions(declared: number): readonly number[] {
  if (!isValidSerialBaudRate(declared) || STANDARD_SERIAL_BAUD_RATES.includes(declared)) {
    return STANDARD_SERIAL_BAUD_RATES;
  }
  return [...STANDARD_SERIAL_BAUD_RATES, declared].sort((a, b) => a - b);
}

/** Resolve a remembered or picked serial baud rate against the choices for `declared`, falling back to `declared`. */
export function resolveSerialBaudRate(declared: number, saved: unknown): number {
  const options = serialBaudRateOptions(declared);
  return isValidSerialBaudRate(saved) && options.includes(saved) ? saved : declared;
}

export type StoredPluginValues = Readonly<Record<string, StoredPluginEntry>>;

function isSafeKey(key: string): boolean {
  return key.length > 0 && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

type ValueFormField = Exclude<FormField, { readonly kind: 'readout' | 'action' | 'section' }>;

function isValueField(field: FormField): field is ValueFormField {
  return field.kind !== 'readout' && field.kind !== 'action' && field.kind !== 'section';
}

function isFormScalar(value: unknown): value is FormValue {
  return typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string';
}

function cleanValueMap(raw: unknown): Record<string, FormValue> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const clean: Record<string, FormValue> = {};
  let hasAny = false;
  for (const key of Object.keys(raw)) {
    if (!isSafeKey(key)) continue;
    let value: unknown;
    try {
      value = dataField(raw, key);
    } catch {
      continue;
    }
    if (isFormScalar(value)) {
      clean[key] = value;
      hasAny = true;
    }
  }
  return hasAny ? clean : undefined;
}

function cleanNestedValueMap(raw: unknown): Record<string, Readonly<Record<string, FormValue>>> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const clean: Record<string, Readonly<Record<string, FormValue>>> = {};
  let hasAny = false;
  for (const key of Object.keys(raw)) {
    if (!isSafeKey(key)) continue;
    let entry: unknown;
    try {
      entry = dataField(raw, key);
    } catch {
      continue;
    }
    const values = cleanValueMap(entry);
    if (values) {
      clean[key] = values;
      hasAny = true;
    }
  }
  return hasAny ? clean : undefined;
}

function cleanBaudRateMap(raw: unknown): Record<string, number> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const clean: Record<string, number> = {};
  let hasAny = false;
  for (const key of Object.keys(raw)) {
    if (!isSafeKey(key)) continue;
    let value: unknown;
    try {
      value = dataField(raw, key);
    } catch {
      continue;
    }
    if (isValidSerialBaudRate(value)) {
      clean[key] = value;
      hasAny = true;
    }
  }
  return hasAny ? clean : undefined;
}

/** True when a plugin declares at least one editable setting field. */
export function hasPluginSettings(schema: FormSchema | undefined): schema is FormSchema {
  if (!schema) return false;
  return Object.entries(schema).some(([key, field]) => isSafeKey(key) && isValueField(field));
}

/** Strip a leading `<pluginId>/` prefix when a contribution ID is qualified. */
export function localContributionId(pluginId: string, contributionId: string): string {
  const prefix = `${pluginId}/`;
  return contributionId.startsWith(prefix) ? contributionId.slice(prefix.length) : contributionId;
}

/**
 * Overlay saved values onto a schema's defaults. Any saved value that does not
 * validate against its current field definition is dropped silently.
 */
export function restoreFormValues(schema: FormSchema, saved: unknown): Record<string, FormValue> {
  const values = defaultFormValues(schema);
  if (!isPlainRecord(saved)) return values;
  for (const [id, field] of Object.entries(schema)) {
    if (!Object.hasOwn(values, id)) continue;
    let raw: unknown;
    try {
      raw = dataField(saved, id);
    } catch {
      continue;
    }
    if (raw === undefined) continue;
    const checked = validateFormValues({ [id]: field }, { [id]: raw });
    if (checked.ok && Object.hasOwn(checked.values, id)) {
      const validated = checked.values[id];
      if (validated !== undefined) values[id] = validated;
    }
  }
  return values;
}

/**
 * Keys in `schema` that declaratively link to a setting of the same plugin
 * (same key and same value-bearing field kind).
 */
export function linkedSettingKeys(
  schema: FormSchema,
  settingsSchema: FormSchema | undefined,
): ReadonlySet<string> {
  if (!settingsSchema) return new Set();
  const linked = new Set<string>();
  for (const [id, field] of Object.entries(schema)) {
    if (!isSafeKey(id) || !isValueField(field)) continue;
    const setting = Object.hasOwn(settingsSchema, id) ? settingsSchema[id] : undefined;
    if (setting && isValueField(setting) && setting.kind === field.kind) {
      linked.add(id);
    }
  }
  return linked;
}

export interface StartingFormValuesOptions {
  /** Top-level `settings` schema declared by the same plugin. */
  readonly settingsSchema?: FormSchema;
  /** Resolved plugin settings (defaults overlaid with saved settings). */
  readonly settings?: FormValues;
  /** Remembered values for this device or exporter (ignored for linked fields). */
  readonly remembered?: unknown;
}

/**
 * Compute starting values for a preset input, analysis param, device panel, or
 * exporter option form:
 * - Linked fields (same key + same kind as a plugin setting) start from the
 *   setting's value if it validates for that field, else the field's default.
 *   They ignore remembered values.
 * - Unlinked fields restore from `remembered` if valid, else the field's default.
 */
export function startingFormValues(
  schema: FormSchema,
  options: StartingFormValuesOptions = {},
): Record<string, FormValue> {
  const values = defaultFormValues(schema);
  const { settingsSchema, settings, remembered } = options;
  const linked = linkedSettingKeys(schema, settingsSchema);
  const resolvedSettings = settingsSchema ? restoreFormValues(settingsSchema, settings) : undefined;
  const savedRecord = isPlainRecord(remembered) ? remembered : undefined;

  for (const [id, field] of Object.entries(schema)) {
    if (!Object.hasOwn(values, id)) continue;
    let candidate: unknown;
    if (linked.has(id)) {
      candidate = resolvedSettings && Object.hasOwn(resolvedSettings, id) ? resolvedSettings[id] : undefined;
    } else if (savedRecord) {
      try {
        candidate = dataField(savedRecord, id);
      } catch {
        candidate = undefined;
      }
    }
    if (candidate === undefined) continue;
    const checked = validateFormValues({ [id]: field }, { [id]: candidate });
    if (checked.ok && Object.hasOwn(checked.values, id)) {
      const validated = checked.values[id];
      if (validated !== undefined) values[id] = validated;
    }
  }
  return values;
}

/**
 * Compute values when a device calls `ctx.setPanel(nextPanel)` at run time:
 * - Fields present in `previousPanel` with the same kind keep `currentValues[id]`
 *   if still valid; otherwise they drop silently to the linked setting (if valid)
 *   or default.
 * - Newly introduced fields (or fields whose kind changed) follow the same
 *   starting-value rules as initial connect (linked setting, else valid
 *   remembered value, else default).
 */
export function carryReplacedPanelValues(
  previousPanel: FormSchema | undefined,
  nextPanel: FormSchema,
  currentValues: FormValues,
  options: StartingFormValuesOptions = {},
): Record<string, FormValue> {
  const linked = linkedSettingKeys(nextPanel, options.settingsSchema);
  const starting = startingFormValues(nextPanel, options);
  for (const [id, field] of Object.entries(nextPanel)) {
    if (!Object.hasOwn(starting, id) || !isValueField(field)) continue;
    const previous = previousPanel && Object.hasOwn(previousPanel, id) ? previousPanel[id] : undefined;
    if (previous?.kind !== field.kind) continue;
    const current = Object.hasOwn(currentValues, id) ? currentValues[id] : undefined;
    if (current !== undefined) {
      const checked = validateFormValues({ [id]: field }, { [id]: current });
      if (checked.ok && Object.hasOwn(checked.values, id)) {
        const validated = checked.values[id];
        if (validated !== undefined) {
          starting[id] = validated;
          continue;
        }
      }
    }
    if (!linked.has(id)) {
      starting[id] = field.defaultValue;
    }
  }
  return starting;
}

/**
 * Extract only individually valid, non-linked values from a form edit so they
 * can be persisted as remembered values for a device or exporter.
 */
export function pickRememberedValues(
  schema: FormSchema,
  settingsSchema: FormSchema | undefined,
  values: FormValues,
): Record<string, FormValue> {
  const linked = linkedSettingKeys(schema, settingsSchema);
  const picked: Record<string, FormValue> = {};
  for (const [id, field] of Object.entries(schema)) {
    if (!isSafeKey(id) || !isValueField(field) || linked.has(id)) continue;
    if (!Object.hasOwn(values, id)) continue;
    const raw = values[id];
    const checked = validateFormValues({ [id]: field }, { [id]: raw });
    if (checked.ok && Object.hasOwn(checked.values, id)) {
      const validated = checked.values[id];
      if (validated !== undefined) picked[id] = validated;
    }
  }
  return picked;
}

/** Parse and sanitize stored plugin values from raw localStorage text. */
export function parseStoredPluginValues(raw: string | null): StoredPluginValues {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isPlainRecord(parsed)) return {};
  const clean: Record<string, StoredPluginEntry> = {};
  for (const pluginId of Object.keys(parsed)) {
    if (!isSafeKey(pluginId)) continue;
    let rawEntry: unknown;
    try {
      rawEntry = dataField(parsed, pluginId);
    } catch {
      continue;
    }
    if (!isPlainRecord(rawEntry)) continue;
    let rawSettings: unknown;
    let rawDevices: unknown;
    let rawDeviceBaudRates: unknown;
    let rawExporters: unknown;
    try {
      rawSettings = dataField(rawEntry, 'settings');
      rawDevices = dataField(rawEntry, 'devices');
      rawDeviceBaudRates = dataField(rawEntry, 'deviceBaudRates');
      rawExporters = dataField(rawEntry, 'exporters');
    } catch {
      continue;
    }
    const settings = cleanValueMap(rawSettings);
    const devices = cleanNestedValueMap(rawDevices);
    const deviceBaudRates = cleanBaudRateMap(rawDeviceBaudRates);
    const exporters = cleanNestedValueMap(rawExporters);
    if (settings || devices || deviceBaudRates || exporters) {
      clean[pluginId] = {
        ...(settings ? { settings } : {}),
        ...(devices ? { devices } : {}),
        ...(deviceBaudRates ? { deviceBaudRates } : {}),
        ...(exporters ? { exporters } : {}),
      };
    }
  }
  return clean;
}

/** Read stored plugin values from browser storage; returns `{}` if unavailable or corrupted. */
export function readStoredPluginValues(): StoredPluginValues {
  try {
    return parseStoredPluginValues(localStorage.getItem(PLUGIN_VALUES_STORAGE_KEY));
  } catch {
    return {};
  }
}

/** Write stored plugin values to browser storage; ignores storage failures silently. */
export function writeStoredPluginValues(store: StoredPluginValues): void {
  try {
    if (Object.keys(store).length === 0) {
      localStorage.removeItem(PLUGIN_VALUES_STORAGE_KEY);
    } else {
      localStorage.setItem(PLUGIN_VALUES_STORAGE_KEY, JSON.stringify(store));
    }
  } catch {
    /* Storage may be unavailable; in-memory state still works for this session. */
  }
}

export function withStoredPluginSettings(
  store: StoredPluginValues,
  pluginId: string,
  values: FormValues,
): StoredPluginValues {
  if (!isSafeKey(pluginId)) return store;
  const clean = cleanValueMap(values);
  const existing = Object.hasOwn(store, pluginId) ? store[pluginId] : undefined;
  const nextEntry: StoredPluginEntry = {
    ...(existing?.devices ? { devices: existing.devices } : {}),
    ...(existing?.deviceBaudRates ? { deviceBaudRates: existing.deviceBaudRates } : {}),
    ...(existing?.exporters ? { exporters: existing.exporters } : {}),
    ...(clean ? { settings: clean } : {}),
  };
  if (!nextEntry.settings && !nextEntry.devices && !nextEntry.deviceBaudRates && !nextEntry.exporters) {
    return withoutStoredPlugin(store, pluginId);
  }
  return { ...store, [pluginId]: nextEntry };
}

export function withStoredContributionValues(
  store: StoredPluginValues,
  pluginId: string,
  bucket: 'devices' | 'exporters',
  contributionId: string,
  values: FormValues,
  dropKeys?: ReadonlySet<string>,
): StoredPluginValues {
  if (!isSafeKey(pluginId) || !isSafeKey(contributionId)) return store;
  const existing = Object.hasOwn(store, pluginId) ? store[pluginId] : undefined;
  const existingBucket = existing?.[bucket];
  const prevValues = existingBucket && Object.hasOwn(existingBucket, contributionId)
    ? existingBucket[contributionId]
    : undefined;
  const merged: Record<string, FormValue> = {};
  if (prevValues) {
    for (const [key, value] of Object.entries(prevValues)) {
      if (isSafeKey(key) && !dropKeys?.has(key) && isFormScalar(value)) {
        merged[key] = value;
      }
    }
  }
  for (const [key, value] of Object.entries(values)) {
    if (isSafeKey(key) && !dropKeys?.has(key) && isFormScalar(value)) {
      merged[key] = value;
    }
  }
  const hasAny = Object.keys(merged).length > 0;
  const nextBucket: Record<string, Readonly<Record<string, FormValue>>> = { ...existingBucket };
  if (hasAny) {
    nextBucket[contributionId] = merged;
  } else {
    delete nextBucket[contributionId];
  }
  const hasBucket = Object.keys(nextBucket).length > 0;
  const nextEntry: StoredPluginEntry = {
    ...(existing?.settings ? { settings: existing.settings } : {}),
    ...(existing?.deviceBaudRates ? { deviceBaudRates: existing.deviceBaudRates } : {}),
    ...(bucket === 'devices'
      ? {
          ...(hasBucket ? { devices: nextBucket } : {}),
          ...(existing?.exporters ? { exporters: existing.exporters } : {}),
        }
      : {
          ...(existing?.devices ? { devices: existing.devices } : {}),
          ...(hasBucket ? { exporters: nextBucket } : {}),
        }),
  };
  if (!nextEntry.settings && !nextEntry.devices && !nextEntry.deviceBaudRates && !nextEntry.exporters) {
    return withoutStoredPlugin(store, pluginId);
  }
  return { ...store, [pluginId]: nextEntry };
}

export function withStoredDeviceBaudRate(
  store: StoredPluginValues,
  pluginId: string,
  deviceId: string,
  baudRate: number | undefined,
): StoredPluginValues {
  if (!isSafeKey(pluginId) || !isSafeKey(deviceId)) return store;
  const existing = Object.hasOwn(store, pluginId) ? store[pluginId] : undefined;
  const nextRates: Record<string, number> = { ...existing?.deviceBaudRates };
  if (isValidSerialBaudRate(baudRate)) {
    nextRates[deviceId] = baudRate;
  } else {
    delete nextRates[deviceId];
  }
  const hasRates = Object.keys(nextRates).length > 0;
  const nextEntry: StoredPluginEntry = {
    ...(existing?.settings ? { settings: existing.settings } : {}),
    ...(existing?.devices ? { devices: existing.devices } : {}),
    ...(hasRates ? { deviceBaudRates: nextRates } : {}),
    ...(existing?.exporters ? { exporters: existing.exporters } : {}),
  };
  if (!nextEntry.settings && !nextEntry.devices && !nextEntry.deviceBaudRates && !nextEntry.exporters) {
    return withoutStoredPlugin(store, pluginId);
  }
  return { ...store, [pluginId]: nextEntry };
}

export function withoutStoredPlugin(store: StoredPluginValues, pluginId: string): StoredPluginValues {
  if (!Object.hasOwn(store, pluginId)) return store;
  const next: Record<string, StoredPluginEntry> = { ...store };
  delete next[pluginId];
  return next;
}

export function renameStoredPlugin(
  store: StoredPluginValues,
  oldId: string,
  newId: string,
): StoredPluginValues {
  if (oldId === newId || !isSafeKey(oldId) || !isSafeKey(newId)) return store;
  if (!Object.hasOwn(store, oldId)) return store;
  const entry = store[oldId];
  const next: Record<string, StoredPluginEntry> = { ...store };
  delete next[oldId];
  if (entry && !Object.hasOwn(next, newId)) {
    next[newId] = entry;
  }
  return next;
}
