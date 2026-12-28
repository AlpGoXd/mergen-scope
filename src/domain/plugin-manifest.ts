import type {
  FormCondition, FormField, FormSchema, PluginManifest, PluginManifestAnalysis, PluginManifestDevice,
  PluginManifestExporter, PluginManifestParser, SerialDeviceMatch,
} from '../types/plugin';
import { APP_VERSION, PLUGIN_CONTRIBUTION_LIMITS, makePluginVersionChecks } from './plugin-api';
import { dataField, dataList, dataRecord, pluginValidationError } from './plugin-data-fields';
import { cleanMode, cleanPreset } from './plugin-preset-manifest';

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

const KNOWN_KINDS = 'number, frequency, choice, boolean, text, section, readout or action';

function cleanField(value: unknown): FieldResult {
  const record = dataRecord(value);
  if (!record) return { reason: 'must be an object.' };
  const { kind, title, help, defaultValue, unit, min, max, step, integer, options, danger, maxLength, marker } = record;
  if (!text(title, 60)) return { reason: 'title must contain 1 to 60 characters.' };
  if (!optionalText(help, 200)) return { reason: 'help may contain at most 200 characters.' };
  let shownWhen: FormCondition | undefined;
  if (record.shownWhen !== undefined) {
    const condition = dataRecord(record.shownWhen);
    const values = dataList(condition?.values, 100);
    if (typeof condition?.field !== 'string' || !values?.length
      || !values.every((item) => typeof item === 'string' || typeof item === 'boolean')) {
      return { reason: 'shownWhen must name a field and list its matching values.' };
    }
    shownWhen = { field: condition.field, values };
  }
  const common = { title, ...(help !== undefined ? { help } : {}), ...(shownWhen ? { shownWhen } : {}) };
  if (kind !== 'number' && step !== undefined) return { reason: 'step is only supported for number fields.' };

  if (kind !== 'number' && marker !== undefined) return { reason: 'marker is only supported for number fields.' };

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
      if (marker !== undefined && marker !== 'trigger-position' && marker !== 'trigger-level') {
        return { reason: "marker must be 'trigger-position' or 'trigger-level'." };
      }
      if (marker === 'trigger-position' && !(min !== undefined && min >= 0 && max !== undefined && max <= 100)) {
        return { reason: 'a trigger-position marker needs min and max within 0 to 100 percent.' };
      }
      return {
        field: {
          kind, ...common, ...range,
          ...(unit !== undefined ? { unit } : {}),
          ...(step !== undefined ? { step } : {}),
          ...(integer !== undefined ? { integer } : {}),
          ...(marker !== undefined ? { marker } : {}),
        },
      };
    }
    case 'choice': {
      const choices = dataList(options, 100);
      if (!choices?.length) {
        return { reason: 'options must list 1 to 100 choices.' };
      }
      if (typeof defaultValue !== 'string') return { reason: 'defaultValue must be one of the options.' };
      const clean = new Set<string>();
      for (const option of choices) {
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
    case 'section':
      return { field: { kind, ...common } };
    case 'text': {
      if (maxLength !== undefined && (!finite(maxLength) || !Number.isInteger(maxLength) || maxLength < 1 || maxLength > 500)) {
        return { reason: 'maxLength must be an integer from 1 to 500.' };
      }
      if (typeof defaultValue !== 'string' || defaultValue.length > (maxLength ?? 120)) {
        return { reason: 'defaultValue must be text within maxLength.' };
      }
      return { field: { kind, ...common, defaultValue, ...(maxLength !== undefined ? { maxLength } : {}) } };
    }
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

export function validateFormSchema(value: unknown, form = 'device panel'): FormSchemaResult {
  try {
    return cleanFormSchema(value, form);
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, 'Invalid plugin form.') };
  }
}

function cleanFormSchema(value: unknown, form: string): FormSchemaResult {
  const title = form === 'device panel' ? 'Device panel' : 'Form';
  if (!isPlainRecord(value)) return { ok: false, reason: `${title} must be an object.` };
  const schema: Record<string, FormField> = {};
  const ids = Object.keys(value);
  if (ids.length > 40) return { ok: false, reason: `${title} may contain at most 40 fields.` };
  const markers = new Set<string>();
  const fieldError = (id: string, reason: string): FormSchemaResult =>
    ({ ok: false, reason: `Invalid ${form} field "${id}": ${reason}` });
  for (const id of ids) {
    if (!FIELD_ID.test(id) || RESERVED_FIELDS.has(id)) {
      return { ok: false, reason: `Invalid device panel field ID "${id.slice(0, 64)}".` };
    }
    try {
      const checked = cleanField(dataField(value, id));
      if ('reason' in checked) return fieldError(id, checked.reason);
      if (form !== 'device panel' && (checked.field.kind === 'readout' || checked.field.kind === 'action')) {
        return fieldError(id, `${checked.field.kind} is only supported in device panels.`);
      }
      const marker = checked.field.kind === 'number' ? checked.field.marker : undefined;
      if (marker) {
        if (form !== 'device panel') return fieldError(id, 'marker is only supported in device panels.');
        if (markers.has(marker)) return fieldError(id, `only one field can have the ${marker} marker.`);
        markers.add(marker);
      }
      schema[id] = checked.field;
    } catch (error) {
      return fieldError(id, pluginValidationError(error, 'invalid field.'));
    }
  }
  for (const [id, field] of Object.entries(schema)) {
    const condition = field.shownWhen;
    if (!condition) continue;
    const target = Object.hasOwn(schema, condition.field) ? schema[condition.field] : undefined;
    if (condition.field === id || !target || target.shownWhen || (target.kind !== 'choice' && target.kind !== 'boolean')) {
      return fieldError(id, 'shownWhen must refer to an unconditional choice or boolean in the same form.');
    }
    if (!condition.values.every((value) => target.kind === 'boolean' ? typeof value === 'boolean'
      : typeof value === 'string' && target.options.includes(value))) {
      return fieldError(id, 'shownWhen values must be possible values of its target field.');
    }
  }
  return { ok: true, schema };
}

const { validVersion, versionError } = makePluginVersionChecks(APP_VERSION);
const EXTENSION = /^\.[a-z0-9][a-z0-9_-]{0,19}$/i;
const PARSER_EXTENSION = /^(?:\.[a-z0-9][a-z0-9_-]{0,19})+$/i;
const MAX_PARSER_EXTENSION_LENGTH = 32;
const BLOCKED_EXTENSIONS = new Set([
  '.apk', '.app', '.application', '.appref-ms', '.asp', '.aspx', '.bash', '.bat', '.cgi', '.cmd', '.com', '.command',
  '.cpl', '.csh', '.desktop', '.dll', '.dmg', '.exe', '.gadget', '.hta', '.htm', '.html', '.htc', '.inf', '.ins',
  '.iso', '.jar', '.js', '.jse', '.ksh', '.lnk', '.mht', '.mhtml', '.mjs', '.msc', '.msi', '.msp', '.mst',
  '.ocx', '.php', '.pif', '.pl', '.ps1', '.ps1xml', '.ps2', '.psc1', '.py', '.rb', '.reg', '.scf', '.scr',
  '.sct', '.sh', '.svg', '.svgz', '.url', '.vb', '.vbe', '.vbs', '.website', '.ws', '.wsc', '.wsf',
  '.wsh', '.xht', '.xhtml', '.xml', '.xsl', '.xslt', '.zsh',
]);

function reject(reason: string): never { throw new Error(reason); }

function cleanSerialMatch(value: unknown): SerialDeviceMatch[] {
  const usbId = (id: unknown): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 0 && id <= 0xffff;
  const list = dataList(value, 16);
  if (!list?.length) return reject('Serial match must list 1 to 16 USB devices.');
  return list.map((entry) => {
    const { usbVendorId, usbProductId } = dataRecord(entry) ?? {};
    if (!usbId(usbVendorId) || (usbProductId !== undefined && !usbId(usbProductId))) {
      return reject('Serial match needs a usbVendorId and an optional usbProductId from 0 to 65535.');
    }
    return { usbVendorId, ...(usbProductId !== undefined ? { usbProductId } : {}) };
  });
}

function cleanDevice(device: Record<string, unknown>, id: string): PluginManifestDevice {
  const { name, note, transport: rawTransport, panel, readTimeoutMs } = device;
  const transport = dataRecord(rawTransport);
  if (!text(name, 60)) return reject('Device name must contain 1 to 60 characters.');
  if (!optionalText(note, 80)) return reject('Device note may contain at most 80 characters.');
  if (readTimeoutMs !== undefined && (!finite(readTimeoutMs) || readTimeoutMs < 1_000 || readTimeoutMs > 600_000)) {
    return reject('Device read timeout must be from 1000 to 600000 ms.');
  }
  let cleanTransport: PluginManifestDevice['transport'];
  if (transport?.kind === 'none') {
    cleanTransport = { kind: 'none' };
  } else if (transport?.kind === 'websocket') {
    const port = transport.defaultPort;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) {
      return reject('WebSocket port must be an integer from 1024 to 65535.');
    }
    if (!optionalBoolean(transport.binary)) return reject('WebSocket binary must be true or false.');
    cleanTransport = { kind: 'websocket', defaultPort: port, ...(transport.binary !== undefined ? { binary: transport.binary } : {}) };
  } else if (transport?.kind === 'serial') {
    const { baudRate, match } = transport;
    if (typeof baudRate !== 'number' || !Number.isInteger(baudRate) || baudRate < 300 || baudRate > 12_000_000) {
      return reject('Serial baudRate must be an integer from 300 to 12000000.');
    }
    const filters = match === undefined ? undefined : cleanSerialMatch(match);
    cleanTransport = { kind: 'serial', baudRate, ...(filters ? { match: filters } : {}) };
  } else {
    return reject("Unsupported device transport; use { kind: 'none' }, { kind: 'serial', baudRate } or { kind: 'websocket', defaultPort }.");
  }

  const checkedPanel = panel === undefined ? undefined : validateFormSchema(panel);
  if (checkedPanel && !checkedPanel.ok) return reject(checkedPanel.reason);
  return {
    id, name, transport: cleanTransport,
    ...(note !== undefined ? { note } : {}),
    ...(readTimeoutMs !== undefined ? { readTimeoutMs } : {}),
    ...(checkedPanel ? { panel: checkedPanel.schema } : {}),
  };
}


function cleanParser(parser: Record<string, unknown>, id: string): PluginManifestParser {
  const { name, detect } = parser;
  if (!text(name, 60)) return reject('Name must contain 1 to 60 characters.');
  const extensions = dataList(parser.extensions, 16);
  if (
    !extensions?.length
    || !extensions.every(
      (entry): entry is string => typeof entry === 'string' && entry.length <= MAX_PARSER_EXTENSION_LENGTH && PARSER_EXTENSION.test(entry),
    )
  ) {
    return reject('Expected 1 to 16 file extensions starting with a dot.');
  }
  const canonical = extensions.map((entry) => entry.toLowerCase());
  if (new Set(canonical).size !== canonical.length) return reject('File extensions must be distinct.');
  if (canonical.some((entry) => entry.endsWith('.json'))) return reject('.json files are Mergen Scope workspaces, so a parser cannot open them.');
  if (!optionalBoolean(detect)) return reject('Invalid detect capability.');
  return { id, name, extensions: canonical, ...(detect !== undefined ? { detect } : {}) };
}

function cleanAnalysis(analysis: Record<string, unknown>, id: string): PluginManifestAnalysis {
  const { title, description, secondTrace, params } = analysis;
  if (!text(title, 60)) return reject('Title must contain 1 to 60 characters.');
  if (!text(description, 200)) return reject('Description must contain 1 to 200 characters.');
  const accepts = dataList(analysis.accepts, 3);
  if (!accepts?.length || !accepts.every((entry) => entry === 'spectrum' || entry === 'waveform' || entry === 'network')
    || new Set(accepts).size !== accepts.length) return reject('Accepts must list distinct spectrum, waveform or network kinds.');
  const secondTitle = secondTrace === undefined ? undefined : dataRecord(secondTrace)?.title;
  if (secondTrace !== undefined && !text(secondTitle, 60)) return reject('Second trace needs a title of 1 to 60 characters.');
  const checked = params === undefined ? undefined : validateFormSchema(params, 'analysis parameter');
  if (checked && !checked.ok) return reject(checked.reason);
  return { id, title, description, accepts, ...(typeof secondTitle === 'string' ? { secondTrace: { title: secondTitle } } : {}),
    ...(checked ? { params: checked.schema } : {}) };
}

function cleanExporter(exporter: Record<string, unknown>, id: string): PluginManifestExporter {
  const { title, fileExtension, options } = exporter;
  if (!text(title, 60)) return reject('Title must contain 1 to 60 characters.');
  if (typeof fileExtension !== 'string' || !EXTENSION.test(fileExtension)) return reject('Invalid file extension.');
  const extension = fileExtension.toLowerCase();
  if (BLOCKED_EXTENSIONS.has(extension)) return reject(`File extension "${fileExtension}" is not allowed.`);
  const checked = options === undefined ? undefined : validateFormSchema(options, 'export option');
  if (checked && !checked.ok) return reject(checked.reason);
  return { id, title, fileExtension: extension, ...(checked ? { options: checked.schema } : {}) };
}

function cleanContributions<T>(
  value: unknown, kind: keyof typeof PLUGIN_CONTRIBUTION_LIMITS, label: string,
  clean: (record: Record<string, unknown>, id: string) => T,
): T[] | undefined {
  if (value === undefined) return undefined;
  const limit = PLUGIN_CONTRIBUTION_LIMITS[kind];
  const list = dataList(value, limit);
  if (!list) return reject(`A plugin may contribute at most ${limit} ${kind} in an array.`);
  const ids = new Set<string>();
  return list.map((entry, index) => {
    if (!isPlainRecord(entry)) return reject(`Plugin ${label.toLowerCase()} ${index + 1} must be an object.`);
    const id = dataField(entry, 'id');
    if (typeof id !== 'string' || !ID.test(id)) {
      return reject(`Plugin ${label.toLowerCase()} ${index + 1} needs an ID of lower-case letters, digits and hyphens.`);
    }
    if (ids.has(id)) return reject(label === 'Device'
      ? `Plugin device ID "${id}" is used twice.` : `${label} "${id}": ID is used twice.`);
    ids.add(id);
    try {
      return clean(dataRecord(entry) ?? {}, id);
    } catch (error) {
      return reject(`${label} "${id}": ${pluginValidationError(error, 'Invalid contribution.')}`);
    }
  });
}

export function validatePluginManifest(value: unknown): PluginManifestResult {
  try {
    if (!isPlainRecord(value)) return reject('Plugin definition must be an object.');
    const apiVersion = dataField(value, 'apiVersion');
    if (apiVersion !== 1) return reject('This plugin needs a newer Mergen Scope.');
    const minAppVersion = dataField(value, 'minAppVersion');
    const incompatible = versionError(apiVersion, minAppVersion);
    if (incompatible) return reject(incompatible);
    if (Object.hasOwn(value, 'permissions')) return reject('Plugin permissions are not supported yet.');
    const id = dataField(value, 'id');
    const version = dataField(value, 'version');
    const name = dataField(value, 'name');
    const author = dataField(value, 'author');
    const description = dataField(value, 'description');
    const settings = dataField(value, 'settings');
    const contributes = dataField(value, 'contributes');
    if (typeof id !== 'string' || !ID.test(id)) return reject('Invalid plugin ID.');
    if (!text(name, 60)) return reject('Plugin name must contain 1 to 60 characters.');
    if (!validVersion(version)) return reject('Plugin version must use x.y.z.');
    if (!text(author, 80)) return reject('Plugin author must contain 1 to 80 characters.');
    if (!text(description, 200)) return reject('Plugin description must contain 1 to 200 characters.');
    const checkedSettings = settings === undefined ? undefined : validateFormSchema(settings, 'plugin setting');
    if (checkedSettings && !checkedSettings.ok) return reject(checkedSettings.reason);
    const lists = dataRecord(contributes);
    if (!lists) return reject('Plugin contributions must be an object.');
    const unsupported = Object.keys(lists).find((kind) => !Object.hasOwn(PLUGIN_CONTRIBUTION_LIMITS, kind));
    if (unsupported !== undefined) return reject(`Unsupported plugin contribution "${unsupported.slice(0, 120)}".`);

    const devices = cleanContributions(lists.devices, 'devices', 'Device', cleanDevice);
    const parsers = cleanContributions(lists.parsers, 'parsers', 'Parser', cleanParser);
    const analyses = cleanContributions(lists.analyses, 'analyses', 'Analysis', cleanAnalysis);
    const exporters = cleanContributions(lists.exporters, 'exporters', 'Exporter', cleanExporter);
    const validateInputs = (value: unknown, label: string): FormSchema => {
      const result = validateFormSchema(value, label);
      return result.ok ? result.schema : reject(result.reason);
    };
    const presets = cleanContributions(lists.presets, 'presets', 'Preset', (entry, id) => 
      cleanPreset(entry, id, validateInputs, analyses?.map(item => item.id)));
    const modes = cleanContributions(lists.modes, 'modes', 'Mode', (entry, id) => cleanMode(entry, id, presets ?? [], validateInputs));
    if (!devices?.length && !parsers?.length && !analyses?.length && !exporters?.length && !presets?.length && !modes?.length) {
      return reject('A plugin must provide at least one contribution.');
    }
    return { ok: true, manifest: { id, name, version, apiVersion, author, description,
      ...(typeof minAppVersion === 'string' ? { minAppVersion } : {}),
      ...(checkedSettings ? { settings: checkedSettings.schema } : {}),
      contributes: { ...(devices ? { devices } : {}), ...(parsers ? { parsers } : {}),
        ...(analyses ? { analyses } : {}), ...(exporters ? { exporters } : {}),
        ...(presets ? { presets } : {}), ...(modes ? { modes } : {}) },
    } };
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, 'Invalid plugin definition.') };
  }
}
