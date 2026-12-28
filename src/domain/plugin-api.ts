import { APP_VERSION } from '../components/help/shortcuts';

export { APP_VERSION };

/** Features available in both built-in and sandboxed plugin contexts. */
export const PLUGIN_FEATURES = ['traces', 'readouts', 'settings', 'panel', 'progress', 'binary-messages', 'parsers', 'analyses', 'exporters', 'partial-readings', 'trigger-markers', 'skipped-readings', 'stop-reading', 'serial', 'presets', 'modes'] as const;

export const DEVICE_UPDATE_INTERVAL_MS = 100;
export const DEVICE_SETTINGS_WIRE_BYTES = 48 * 1024;
// Forty fields can each declare a hundred choices of 120 characters.
export const DEVICE_PANEL_WIRE_BYTES = 2 * 1024 * 1024;

/** Used before copying device updates in either realm. A short burst allows setup sequences. */
export function makeDeviceUpdateLimit(interval: number, capacity: number): () => boolean {
  const now = performance.now.bind(performance);
  let tokens = capacity;
  let last = now();
  return () => {
    const time = now();
    const replenished = tokens + (time - last) / interval;
    tokens = replenished > capacity ? capacity : replenished;
    last = time;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

export function hasPluginFeature(feature: string): boolean {
  return PLUGIN_FEATURES.some((available) => available === feature);
}

export const PLUGIN_CONTRIBUTION_LIMITS = { devices: 8, parsers: 8, analyses: 16, exporters: 8, presets: 8, modes: 8 } as const;

/** Instantiated before running external code. Compares decimal components without rounding. */
export function makePluginVersionChecks(appVersion: string) {
  const { apply } = Reflect;
  const exec = RegExp.prototype.exec;
  const slice = String.prototype.slice;
  const versionPattern = /^[0-9]+\.[0-9]+\.[0-9]+$/;

  function validVersion(value: unknown): value is string {
    // Use the captured exec directly. RegExp.test would look up exec again.
    return typeof value === 'string' && value.length <= 64
      && (apply(exec, versionPattern, [value]) as RegExpExecArray | null)?.[0] === value;
  }

  function parts(value: string): string[] {
    const result = ['', '', ''];
    let slot = 0;
    for (let i = 0; i < value.length; i += 1) {
      const char = value[i];
      if (char === '.') slot += 1;
      else if (slot < 3) result[slot] = (result[slot] ?? '') + char;
    }
    return result;
  }

  const current = parts(appVersion);
  function versionError(apiVersion: unknown, minimum: unknown): string | undefined {
    if (apiVersion !== 1) return 'This plugin needs a newer Mergen Scope.';
    if (minimum === undefined) return undefined;
    if (!validVersion(minimum)) return 'Minimum app version must use x.y.z.';
    const required = parts(minimum);
    for (let i = 0; i < 3; i += 1) {
      const left = required[i] ?? '';
      let start = 0;
      while (start < left.length - 1 && left[start] === '0') start += 1;
      const a = apply(slice, left, [start]) as string;
      const b = current[i] ?? '';
      if (a === b) continue;
      if (a.length > b.length || (a.length === b.length && a > b)) {
        return `This plugin needs Mergen Scope ${minimum} or newer.`;
      }
      break;
    }
    return undefined;
  }

  return { validVersion, versionError };
}

export const MAX_PARSER_HEAD_BYTES = 64 * 1024;
export const MAX_PARSER_INPUT_BYTES = 100 * 1024 * 1024;
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
/** Instantiated before plugin code runs. Count UTF-8 bytes without allocating an encoded copy. */
export function makeUtf8Fits() {
  const charCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt) as (text: string, index: number) => number;
  return (text: string, maxBytes: number): boolean => {
    if (text.length > maxBytes) return false;
    let bytes = 0;
    for (let i = 0; i < text.length && bytes <= maxBytes; i += 1) {
      const code = charCodeAt(text, i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else {
        const next = code >= 0xd800 && code <= 0xdbff ? charCodeAt(text, i + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
        } else bytes += 3;
      }
    }
    return bytes <= maxBytes;
  };
}

export const MAX_PROGRESS_TEXT = 120;
export const PROGRESS_INTERVAL_MS = 100;
