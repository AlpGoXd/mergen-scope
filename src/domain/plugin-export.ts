// ============================================================================
// Mergen Scope — Plugin Exporter Input & File Name Helpers
// ============================================================================
// React-free, pure domain logic for building ExportInput and cleaning download
// file names returned by untrusted exporter plugins.
// ============================================================================

import type { RawFileRecord } from '../types/file';
import type { ExportInput, PluginNetwork } from '../types/plugin';
import type { TouchstoneNetwork } from '../types/touchstone';
import type { RawTrace, Trace } from '../types/trace';
import { touchstoneToPluginNetwork, traceToPluginInput } from './plugin-conversion';

export const MAX_EXPORT_BASE_NAME = 120;

const CONTROL_AND_BIDI = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const FORBIDDEN_FILENAME_CHARS = /[\\/:*?"<>|]+/g;
const RESERVED_WINDOWS_NAME = /^(?:CON|PRN|AUX|NUL|COM[0-9\u00B9\u00B2\u00B3]|LPT[0-9\u00B9\u00B2\u00B3])(?:\.|$)/i;

/** Visible traces assigned to `paneId`, in the order shown in `allTraces`. */
export function paneVisibleTraces(
  allTraces: readonly Trace[],
  tracePaneMap: Readonly<Record<string, readonly string[]>>,
  vis: Readonly<Record<string, boolean>>,
  paneId: string,
): Trace[] {
  return allTraces.filter(
    (trace) => (tracePaneMap[trace.name] ?? []).includes(paneId) && vis[trace.name] !== false,
  );
}

function findSourceFile(trace: RawTrace, files: readonly RawFileRecord[] | undefined): RawFileRecord | undefined {
  if (!files || files.length === 0) return undefined;
  const lookupId = trace.networkSource?.parentFileId ?? trace.fileId;
  if (lookupId != null) {
    const byId = files.find((file) => String(file.id) === String(lookupId));
    if (byId) return byId;
  }
  const fileName = trace.fileName ?? trace.file;
  if (fileName) {
    return files.find((file) => file.fileName === fileName);
  }
  return undefined;
}

/**
 * Build `ExportInput` from the visible traces of a pane (in shown order) and the
 * distinct source Touchstone networks they come from, skipping networks the public
 * plugin format cannot represent.
 */
export function buildPluginExportInput(
  name: string,
  visibleTraces: readonly Trace[],
  files?: readonly RawFileRecord[],
): ExportInput {
  const traces = visibleTraces.map((trace) => traceToPluginInput(trace));
  const networks: PluginNetwork[] = [];
  const seenNetworks = new Set<TouchstoneNetwork>();
  const seenFileIds = new Set<string>();

  for (const trace of visibleTraces) {
    if (trace.kind !== 'raw') continue;
    const file = findSourceFile(trace, files);
    const network = trace.touchstoneNetwork ?? file?.touchstoneNetwork;
    if (!network) continue;
    if (seenNetworks.has(network)) continue;
    const fileKey = file ? String(file.id) : null;
    if (fileKey !== null && seenFileIds.has(fileKey)) continue;
    seenNetworks.add(network);

    const rawName = (file?.fileName ?? trace.fileName ?? trace.file ?? name).trim();
    const networkName = rawName.slice(0, 120) || 'Network';
    const converted = touchstoneToPluginNetwork(network, networkName);
    if (!converted) continue;
    if (fileKey !== null) seenFileIds.add(fileKey);
    networks.push(converted);
  }

  return { name, traces, networks };
}

function normalizeExtension(declaredExtension: string): string {
  const trimmed = declaredExtension.trim().toLowerCase();
  if (!trimmed) return '.txt';
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

function sanitizeBaseName(raw: string, ext: string): string {
  let text = raw.replace(CONTROL_AND_BIDI, '').trim();
  if (ext.length > 1 && text.toLowerCase().endsWith(ext)) {
    text = text.slice(0, text.length - ext.length);
  }
  text = text
    .replace(FORBIDDEN_FILENAME_CHARS, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '');
  if (!text) return '';
  text = Array.from(text).slice(0, MAX_EXPORT_BASE_NAME).join('').replace(/[.\s-]+$/g, '');
  if (!text || RESERVED_WINDOWS_NAME.test(text)) return '';
  return text;
}

/**
 * Clean an untrusted plugin file name and always append the exporter's declared extension.
 * Removes path separators, control/bidi characters, reserved Windows device names, leading
 * dots and trailing dots/spaces, bounds length, and falls back to the pane name (or "export").
 */
export function cleanPluginExportFileName(
  rawName: string | undefined,
  fallbackPaneName: string,
  declaredExtension: string,
): string {
  const ext = normalizeExtension(declaredExtension);
  const base = sanitizeBaseName(rawName ?? '', ext)
    || sanitizeBaseName(fallbackPaneName, ext)
    || 'export';
  return `${base}${ext}`;
}

/** MIME type used when downloading plugin export results. */
export function pluginExportMimeType(data: string | Uint8Array): 'text/plain;charset=utf-8' | 'application/octet-stream' {
  return typeof data === 'string' ? 'text/plain;charset=utf-8' : 'application/octet-stream';
}
