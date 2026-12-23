// ============================================================================
// Mergen Scope — Device Plugin Reading Validation & Conversion
// ============================================================================
// Validates untrusted DeviceReading objects and converts PluginNetwork into
// TouchstoneNetwork and FileMetadata. React-free, no mutable module state.
// ============================================================================

import type { FileMetadata } from '../types/file';
import type { DeviceIdentity, DeviceReading, PluginNetworkInput, PluginTraceInput, SkippedReading } from '../types/plugin';
import type { TouchstoneNetwork, TouchstoneSample } from '../types/touchstone';
import { makeComplexMatrix } from './touchstone-math';
import { unmeasuredCellLabel } from './touchstone/unmeasured';
import { dataArrayLength, dataField, dataList, dataRecord, inspectPluginTypedArray, pluginValidationError } from './plugin-data-fields';

const MIN_POINTS = 2;
const MAX_POINTS = 100_001;
const MAX_PORTS = 16;
/** Points times ports squared: the app stores the whole matrix at every point, also the cells nobody measured. */
const MAX_NETWORK_CELLS = 1_000_000;
const MAX_NAME_LENGTH = 120;
const MAX_META_ENTRIES = 50;
const MAX_META_KEY_LENGTH = 120;
const MAX_META_TEXT_LENGTH = 500;
const S_PARAM_KEY_RE = /^S(?:([1-9])([1-9])|([1-9]\d?)_([1-9]\d?))$/;
const TRACE_ID = /^[a-zA-Z0-9_-]{1,40}$/;

/** Plugin key for a cell (ports from 1). `S111` would be ambiguous, so two-digit ports use `S11_1` and `S1_11`. */
export function networkParameterKey(family: string, row: number, col: number): string {
  return `${family}${row}${row > 9 || col > 9 ? '_' : ''}${col}`;
}

/** Whether a network fits the public plugin shape. */
export function pluginNetworkFits(ports: number, points: number): boolean {
  return Number.isInteger(ports) && ports >= 1 && ports <= MAX_PORTS
    && points >= MIN_POINTS && points <= MAX_POINTS && points * ports * ports <= MAX_NETWORK_CELLS;
}

export type ValidateDeviceReadingResult =
  | { readonly ok: true; readonly reading: NormalizedPluginData }
  | { readonly ok: false; readonly reason: string };

export const MAX_PLUGIN_TRACE_POINTS = 1_000_000;
/** Traces in one reading. The point limit above bounds the memory. */
export const MAX_PLUGIN_TRACES = 64;

type PluginMetadata = Readonly<Record<string, string | number>>;
export type NormalizedPluginData =
  | { readonly kind: 'network'; readonly network: PluginNetworkInput }
  | (Omit<Extract<DeviceReading, { kind: 'traces' }>, 'traces'> & { readonly traces: readonly PluginTraceInput[] });

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_NAME_LENGTH && value.trim().length > 0;
}

function cleanMetadata(value: unknown): PluginMetadata | undefined {
  if (value === undefined) return undefined;
  const record = dataRecord(value);
  if (!record) throw new Error('Reading metadata must be an object.');
  const entries = Object.entries(record);
  if (entries.length > MAX_META_ENTRIES) throw new Error('Reading metadata may contain at most 50 entries.');
  const result: Record<string, string | number> = {};
  for (const [key, entry] of entries) {
    if (key.length === 0 || key.length > MAX_META_KEY_LENGTH) {
      throw new Error('Metadata keys must contain 1 to 120 characters.');
    }
    if (typeof entry === 'string' && entry.length > MAX_META_TEXT_LENGTH) {
      throw new Error(`Metadata entry '${key}' may contain at most 500 characters.`);
    }
    if (typeof entry === 'string' || finite(entry)) {
      result[key] = entry;
    } else {
      throw new Error(`Metadata entry '${key}' must be a finite number or text up to 500 characters.`);
    }
  }
  return result;
}

function normalizeNumbers(value: unknown, min: number, max: number, increasing: boolean): Float64Array {
  const view = inspectPluginTypedArray(value);
  if (view?.tag === 'Uint8Array') throw new Error('Trace arrays must contain floating-point numbers.');
  const length = view?.length ?? dataArrayLength(value);
  if (length === undefined || length < min || length > max) {
    throw new Error('Trace array length is out of bounds or does not match the other axis.');
  }
  const result = new Float64Array(length);
  let previous = -Infinity;
  if (view) {
    const values = value as Float64Array | Float32Array;
    for (let i = 0; i < length; i += 1) {
      const n = values[i];
      if (!finite(n) || (increasing && n <= previous)) throw new Error('Trace values must be finite and x must increase.');
      result[i] = n;
      previous = n;
    }
  } else if (Array.isArray(value)) {
    for (let i = 0; i < length; i += 1) {
      const n = dataField(value, i);
      if (!finite(n) || (increasing && n <= previous)) throw new Error('Trace values must be finite and x must increase.');
      result[i] = n;
      previous = n;
    }
  }
  return result;
}

/** A plain copy of a number list from a plugin, or null when it is not one of `length` finite numbers. */
function networkNumbers(value: unknown, length: number): number[] | null {
  const view = inspectPluginTypedArray(value);
  if (view ? view.tag === 'Uint8Array' || view.length !== length : !Array.isArray(value) || dataArrayLength(value) !== length) return null;
  const result = new Array<number>(length);
  for (let i = 0; i < length; i += 1) {
    const n = view ? (value as Float64Array | Float32Array)[i] : dataField(value as unknown[], i);
    if (!finite(n)) throw new Error('A network contains a non-finite number.');
    result[i] = n;
  }
  return result;
}

/** Validate curves sharing a domain and the reading-wide point budget. */
export function normalizePluginTraces(value: unknown, maxTraces = MAX_PLUGIN_TRACES, minTraces = 1, sharedDomain = true): PluginTraceInput[] {
  const list = dataList(value, maxTraces);
  if (!list || list.length < minTraces) throw new Error(`Expected ${minTraces} to ${maxTraces} traces.`);
  const traces: PluginTraceInput[] = [];
  const ids = new Set<string>();
  let remaining = MAX_PLUGIN_TRACE_POINTS;
  for (const raw of list) {
    const trace = dataRecord(raw);
    if (!trace) throw new Error('Trace must be an object.');
    const { id, name, domain, yUnit } = trace;
    if (typeof id !== 'string' || !TRACE_ID.test(id) || ids.has(id)) {
      throw new Error('Trace IDs must be unique and contain 1 to 40 letters, digits, hyphens or underscores.');
    }
    if (!validName(name)) throw new Error(`Trace "${id}" needs a name of 1 to 120 characters.`);
    if ((domain !== 'frequency' && domain !== 'time') || (sharedDomain && traces[0] && traces[0].domain !== domain)) {
      throw new Error('All traces must share one frequency or time domain.');
    }
    if (typeof yUnit !== 'string' || yUnit.length > 20) throw new Error('Trace yUnit may contain at most 20 characters.');
    const y = normalizeNumbers(trace.y, 2, remaining, false);
    const uniform = dataRecord(trace.x);
    let x: Float64Array;
    if (uniform) {
      const { start, step } = uniform;
      if (!finite(start) || !finite(step) || step <= 0 || !Number.isFinite(start + (y.length - 1) * step)) {
        throw new Error('Uniform x needs a finite start, positive step and finite last value.');
      }
      x = new Float64Array(y.length);
      for (let i = 0, previous = -Infinity; i < y.length; i += 1) {
        const point = start + i * step;
        if (point <= previous) throw new Error('Uniform x values must be strictly increasing.');
        x[i] = point;
        previous = point;
      }
    } else {
      x = normalizeNumbers(trace.x, y.length, y.length, true);
    }
    ids.add(id);
    remaining -= y.length;
    traces.push({ id, name, domain, x, y, yUnit });
  }
  return traces;
}

/** Validate untrusted plugin data, normalizing trace arrays to Float64Array. */
export function validateDeviceReading(value: unknown): ValidateDeviceReadingResult {
  try {
    return validateReading(value);
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, 'Invalid plugin reading.') };
  }
}

export const validatePluginData = validateDeviceReading;

const MAX_SKIP_REASON_LENGTH = 120;

/** The plugin's `SkippedReading`, or null for anything else. */
export function skippedReading(value: unknown): SkippedReading | null {
  let record: ReturnType<typeof dataRecord>;
  try {
    record = dataRecord(value);
  } catch {
    return null;
  }
  if (record?.kind !== 'skipped') return null;
  const reason = typeof record.reason === 'string' ? record.reason.trim().slice(0, MAX_SKIP_REASON_LENGTH) : '';
  return { kind: 'skipped', ...(reason ? { reason } : {}) };
}

/** What a reading measures, without its samples. */
export type ReadingShape = { readonly kind: 'network'; readonly key: string }
  | { readonly kind: 'traces'; readonly domain: string; readonly units: ReadonlyMap<string, string> };

export function readingShape(reading: DeviceReading): ReadingShape {
  if (reading.kind === 'network') return { kind: 'network', key: readingShapeKey(reading) };
  return { kind: 'traces', domain: reading.traces[0]?.domain ?? '', units: new Map(reading.traces.map(({ id, yUnit }) => [id, yUnit])) };
}

/** Whether a reading continues the same data. Turning channels on or off does; another domain or unit does not. */
export function continuesReading(previous: ReadingShape, next: ReadingShape): boolean {
  if (previous.kind === 'network' || next.kind === 'network') return previous.kind === next.kind && 'key' in previous && 'key' in next && previous.key === next.key;
  const shared = [...next.units].filter(([id]) => previous.units.has(id));
  return previous.domain === next.domain && shared.length > 0 && shared.every(([id, unit]) => previous.units.get(id) === unit);
}

/** Match readings by their measured channels and units. */
export function readingShapeKey(reading: DeviceReading): string {
  if (reading.kind === 'network') return `${reading.network.ports}:${Object.keys(reading.network.s).sort().join(',')}`;
  return JSON.stringify([reading.traces[0]?.domain, reading.traces.map(({ id, yUnit }) => ({ id, yUnit }))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)]);
}

function validateReading(input: unknown): ReturnType<typeof validateDeviceReading> {
  const value = dataRecord(input);
  if (!value) {
    return { ok: false, reason: 'Device reading must be an object.' };
  }

  if (value.kind === 'traces') {
    if (!validName(value.name)) return { ok: false, reason: 'Reading name must contain 1 to 120 characters.' };
    const traces = normalizePluginTraces(value.traces);
    const meta = cleanMetadata(value.meta);
    return { ok: true, reading: { kind: 'traces', name: value.name, traces, ...(meta ? { meta } : {}) } };
  }
  if (value.kind !== 'network') {
    return { ok: false, reason: "Reading kind must be 'network' or 'traces'." };
  }

  const rawNetwork = dataRecord(value.network);
  if (!rawNetwork) {
    return { ok: false, reason: 'Device reading is missing a network object.' };
  }

  if (
    typeof rawNetwork.name !== 'string'
    || rawNetwork.name.trim().length === 0
    || rawNetwork.name.length > MAX_NAME_LENGTH
  ) {
    return {
      ok: false,
      reason: 'Network name must be a non-empty string of at most 120 characters.',
    };
  }
  const name = rawNetwork.name;

  const ports = rawNetwork.ports;
  if (typeof ports !== 'number' || !Number.isInteger(ports) || ports < 1 || ports > MAX_PORTS) {
    return { ok: false, reason: 'Port count must be an integer from 1 to 16.' };
  }

  const z0 = rawNetwork.z0;
  if (typeof z0 !== 'number' || !Number.isFinite(z0) || z0 <= 0) {
    return { ok: false, reason: 'Reference impedance z0 must be a positive finite number.' };
  }

  const rawFreqHz = rawNetwork.freqHz;
  const frequencyCount = inspectPluginTypedArray(rawFreqHz)?.length ?? dataArrayLength(rawFreqHz);
  if (frequencyCount === undefined || frequencyCount < MIN_POINTS || frequencyCount > MAX_POINTS) {
    return { ok: false, reason: 'Frequency array must contain between 2 and 100,001 points.' };
  }

  if (!pluginNetworkFits(ports, frequencyCount)) {
    return { ok: false, reason: `A ${ports}-port network may have at most ${Math.min(MAX_POINTS, Math.floor(MAX_NETWORK_CELLS / (ports * ports)))} points.` };
  }

  const badFrequencies = 'Frequencies must be finite, non-negative, and strictly increasing.';
  let freqHz: number[] | null;
  try {
    freqHz = networkNumbers(rawFreqHz, frequencyCount);
  } catch {
    return { ok: false, reason: badFrequencies };
  }
  if (!freqHz) return { ok: false, reason: 'Frequencies must be an array, Float64Array or Float32Array.' };
  let prevFreq = -Infinity;
  for (const f of freqHz) {
    if (f < 0 || f <= prevFreq) return { ok: false, reason: badFrequencies };
    prevFreq = f;
  }

  const rawS = dataRecord(rawNetwork.s, MAX_PORTS * MAX_PORTS);
  if (!rawS || Object.keys(rawS).length < 1) {
    return {
      ok: false,
      reason: 'Network reading must include at least one S-parameter entry.',
    };
  }

  const normalizedS: Record<string, PluginNetworkInput['s'][string]> = {};
  for (const [key, rawEntry] of Object.entries(rawS)) {
    const entry = dataRecord(rawEntry);
    const match = S_PARAM_KEY_RE.exec(key);
    const row = Number(match?.[1] ?? match?.[3] ?? 0);
    const col = Number(match?.[2] ?? match?.[4] ?? 0);
    if (!match || row > ports || col > ports || key !== networkParameterKey('S', row, col)) {
      return {
        ok: false,
        reason: `S-parameter key '${key.slice(0, 40)}' is not valid for a ${ports}-port network.`,
      };
    }

    let re: number[] | null;
    let im: number[] | null;
    try {
      re = networkNumbers(entry?.re, freqHz.length);
      im = networkNumbers(entry?.im, freqHz.length);
    } catch {
      return { ok: false, reason: `S-parameter '${key}' contains a non-finite number.` };
    }
    if (!re || !im) {
      return {
        ok: false,
        reason: `S-parameter '${key}' must have 're' and 'im' arrays matching freqHz length (${freqHz.length}).`,
      };
    }

    normalizedS[key] = { re, im };
  }

  const normalizedMeta = cleanMetadata(rawNetwork.meta);

  const network: PluginNetworkInput = {
    name,
    ports,
    z0,
    freqHz,
    s: normalizedS,
    ...(normalizedMeta !== undefined ? { meta: normalizedMeta } : {}),
  };

  return {
    ok: true,
    reading: {
      kind: 'network',
      network,
    },
  };
}

/** Validate an untrusted identity: a model of 1 to 120 characters, optional firmware and serial up to 120. */
export function validateDeviceIdentity(value: unknown): DeviceIdentity | null {
  let record: ReturnType<typeof dataRecord>;
  try {
    record = dataRecord(value);
  } catch {
    return null;
  }
  if (!record) return null;
  const { model, firmware, serialNumber } = record;
  if (typeof model !== 'string' || model.length > 120 || !model.trim()
    || (firmware !== undefined && (typeof firmware !== 'string' || firmware.length > 120))
    || (serialNumber !== undefined && (typeof serialNumber !== 'string' || serialNumber.length > 120))) {
    return null;
  }
  return {
    model,
    ...(firmware !== undefined ? { firmware } : {}),
    ...(serialNumber !== undefined ? { serialNumber } : {}),
  };
}

/** Convert a validated PluginNetwork into a TouchstoneNetwork (filling missing cells with 0+0j). */
export function networkFromReading(network: PluginNetworkInput): TouchstoneNetwork {
  const samples: TouchstoneSample[] = [];
  const pointCount = network.freqHz.length;

  for (let i = 0; i < pointCount; i++) {
    const matrix = makeComplexMatrix(network.ports);
    for (let r = 0; r < network.ports; r++) {
      const targetRow = matrix[r];
      if (!targetRow) continue;
      for (let c = 0; c < network.ports; c++) {
        const key = networkParameterKey('S', r + 1, c + 1);
        const entry = Object.hasOwn(network.s, key) ? network.s[key] : undefined;
        if (!entry) continue;
        const re = entry.re[i];
        const im = entry.im[i];
        if (re !== undefined && im !== undefined) {
          targetRow[c] = { re, im };
        }
      }
    }
    samples.push({
      freq: network.freqHz[i] ?? 0,
      sMatrix: matrix,
    });
  }

  return {
    parameterType: 'S',
    portCount: network.ports,
    referenceOhms: Array.from({ length: network.ports }, () => network.z0),
    freqUnit: 'Hz',
    dataFormat: 'RI',
    comments: [],
    samples,
    matrixFormat: 'full',
    version: 1,
    cellOrder: 'spec',
  };
}

/** Build FileMetadata from a PluginNetwork, listing unmeasured S-parameters under "Not measured". */
export function metadataFromReading(network: PluginNetworkInput): FileMetadata {
  const missingCells: string[] = [];
  for (let r = 1; r <= network.ports; r++) {
    for (let c = 1; c <= network.ports; c++) {
      if (!Object.hasOwn(network.s, networkParameterKey('S', r, c))) {
        missingCells.push(unmeasuredCellLabel(r - 1, c - 1));
      }
    }
  }

  const meta: FileMetadata = {};
  if (network.meta) {
    for (const [key, val] of Object.entries(network.meta)) {
      // Only the app says what was not measured, in any spelling it reads.
      if (key === '__proto__' || key.toLowerCase() === 'not measured') continue;
      meta[key] = typeof val === 'string' ? val : String(val);
    }
  }

  meta['Format'] = 'Live device';
  meta['Port Count'] = String(network.ports);
  meta['Data Format'] = 'RI';
  meta['Frequency Unit'] = 'Hz';
  meta['Reference'] = String(network.z0);
  if (missingCells.length > 0) {
    meta['Not measured'] = missingCells.join(', ');
  }

  return meta;
}
