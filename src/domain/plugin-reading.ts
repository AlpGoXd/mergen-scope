// ============================================================================
// Mergen Scope — Device Plugin Reading Validation & Conversion
// ============================================================================
// Validates untrusted DeviceReading objects and converts PluginNetwork into
// TouchstoneNetwork and FileMetadata. React-free, no mutable module state.
// ============================================================================

import type { FileMetadata } from '../types/file';
import type { DeviceIdentity, DeviceReading, PluginComplexArray, PluginNetwork } from '../types/plugin';
import type { TouchstoneNetwork, TouchstoneSample } from '../types/touchstone';
import { makeComplexMatrix } from './touchstone-math';

const MIN_POINTS = 2;
const MAX_POINTS = 20001;
const MAX_NAME_LENGTH = 120;
const MAX_META_ENTRIES = 50;
const MAX_META_KEY_LENGTH = 120;
const MAX_META_TEXT_LENGTH = 500;
const S_PARAM_KEY_RE = /^S([1-4])([1-4])$/;

export type ValidateDeviceReadingResult =
  | { readonly ok: true; readonly reading: DeviceReading }
  | { readonly ok: false; readonly reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Validate an untrusted reading returned by a device plugin or bridge. */
export function validateDeviceReading(value: unknown): ValidateDeviceReadingResult {
  if (!isPlainObject(value)) {
    return { ok: false, reason: 'Device reading must be an object.' };
  }

  if (value.kind !== 'network') {
    return { ok: false, reason: "Reading kind must be 'network'." };
  }

  if (!isPlainObject(value.network)) {
    return { ok: false, reason: 'Device reading is missing a network object.' };
  }

  const rawNetwork = value.network;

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
  if (typeof ports !== 'number' || !Number.isInteger(ports) || ports < 1 || ports > 4) {
    return { ok: false, reason: 'Port count must be an integer from 1 to 4.' };
  }

  const z0 = rawNetwork.z0;
  if (typeof z0 !== 'number' || !Number.isFinite(z0) || z0 <= 0) {
    return { ok: false, reason: 'Reference impedance z0 must be a positive finite number.' };
  }

  const rawFreqHz = rawNetwork.freqHz;
  if (!Array.isArray(rawFreqHz) || rawFreqHz.length < MIN_POINTS || rawFreqHz.length > MAX_POINTS) {
    return { ok: false, reason: 'Frequency array must contain between 2 and 20,001 points.' };
  }

  const freqHz: number[] = [];
  let prevFreq = -Infinity;
  for (let i = 0; i < rawFreqHz.length; i++) {
    const f = rawFreqHz[i];
    if (typeof f !== 'number' || !Number.isFinite(f) || f < 0 || (i > 0 && f <= prevFreq)) {
      return {
        ok: false,
        reason: 'Frequencies must be finite, non-negative, and strictly increasing.',
      };
    }
    prevFreq = f;
    freqHz.push(f);
  }

  const rawS = rawNetwork.s;
  if (!isPlainObject(rawS) || Object.keys(rawS).length < 1) {
    return {
      ok: false,
      reason: 'Network reading must include at least one S-parameter entry.',
    };
  }

  const normalizedS: Record<string, PluginComplexArray> = {};
  for (const [key, entry] of Object.entries(rawS)) {
    const match = S_PARAM_KEY_RE.exec(key);
    const row = match ? Number(match[1]) : 0;
    const col = match ? Number(match[2]) : 0;
    if (!match || row > ports || col > ports) {
      return {
        ok: false,
        reason: `S-parameter key '${key}' is not valid for a ${ports}-port network.`,
      };
    }

    if (
      !isPlainObject(entry)
      || !Array.isArray(entry.re)
      || !Array.isArray(entry.im)
      || entry.re.length !== freqHz.length
      || entry.im.length !== freqHz.length
    ) {
      return {
        ok: false,
        reason: `S-parameter '${key}' must have 're' and 'im' arrays matching freqHz length (${freqHz.length}).`,
      };
    }

    const re: number[] = [];
    const im: number[] = [];
    for (let i = 0; i < freqHz.length; i++) {
      const reVal = entry.re[i];
      const imVal = entry.im[i];
      if (
        typeof reVal !== 'number'
        || !Number.isFinite(reVal)
        || typeof imVal !== 'number'
        || !Number.isFinite(imVal)
      ) {
        return {
          ok: false,
          reason: `S-parameter '${key}' contains a non-finite number.`,
        };
      }
      re.push(reVal);
      im.push(imVal);
    }

    normalizedS[key] = { re, im };
  }

  let normalizedMeta: Record<string, string | number> | undefined;
  if (rawNetwork.meta !== undefined) {
    if (!isPlainObject(rawNetwork.meta)) {
      return { ok: false, reason: 'Network metadata must be an object.' };
    }
    const entries = Object.entries(rawNetwork.meta);
    if (entries.length > MAX_META_ENTRIES) {
      return { ok: false, reason: 'Network metadata may contain at most 50 entries.' };
    }
    normalizedMeta = {};
    for (const [key, val] of entries) {
      // Same bounds for built-in and external plugins.
      if (key.length === 0 || key.length > MAX_META_KEY_LENGTH) {
        return { ok: false, reason: 'Metadata keys must contain 1 to 120 characters.' };
      }
      if (typeof val === 'string' && val.length > MAX_META_TEXT_LENGTH) {
        return { ok: false, reason: `Metadata entry '${key}' may contain at most 500 characters.` };
      }
      if (typeof val !== 'string' && (typeof val !== 'number' || !Number.isFinite(val))) {
        return {
          ok: false,
          reason: `Metadata entry '${key}' must be a string or finite number.`,
        };
      }
      Object.defineProperty(normalizedMeta, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  const network: PluginNetwork = {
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
  if (!isPlainObject(value)) return null;
  const { model, firmware, serialNumber } = value;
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
export function networkFromReading(network: PluginNetwork): TouchstoneNetwork {
  const samples: TouchstoneSample[] = [];
  const pointCount = network.freqHz.length;

  for (let i = 0; i < pointCount; i++) {
    const matrix = makeComplexMatrix(network.ports);
    for (let r = 0; r < network.ports; r++) {
      const targetRow = matrix[r];
      if (!targetRow) continue;
      for (let c = 0; c < network.ports; c++) {
        const key = `S${r + 1}${c + 1}`;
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
export function metadataFromReading(network: PluginNetwork): FileMetadata {
  const missingCells: string[] = [];
  for (let r = 1; r <= network.ports; r++) {
    for (let c = 1; c <= network.ports; c++) {
      const key = `S${r}${c}`;
      if (!Object.hasOwn(network.s, key)) {
        missingCells.push(key);
      }
    }
  }

  const meta: FileMetadata = {};
  if (network.meta) {
    for (const [key, val] of Object.entries(network.meta)) {
      if (key === '__proto__') continue;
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
  } else {
    delete meta['Not measured'];
  }

  return meta;
}
