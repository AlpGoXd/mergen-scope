// ============================================================================
// Mergen Scope — Plugin File Parser Matching, Execution & Conversion
// ============================================================================
// React-free pure domain logic for matching enabled parser contributions,
// running detect/parse with limits and disposal, and converting results to
// ordinary ParsedFile records.
// ============================================================================

import type { ParsedFile } from '../types/file';
import type { ParserDefinition, PluginDefinition } from '../types/plugin';
import type { PluginRunner } from '../plugins/plugin-runner';
import type { RegisteredContribution } from '../plugins/registry';
import type { ReadFileResult } from './open-file-read';
import { MAX_PARSER_HEAD_BYTES, MAX_PARSER_INPUT_BYTES } from './plugin-api';
import { pluginTracesToFile } from './plugin-conversion';
import { metadataFromReading, networkFromReading } from './plugin-reading';
import type { NormalizedPluginData } from './plugin-reading';
import type { PluginProgress } from './plugin-results';

export type PluginDisconnectReason = 'disabled' | 'removed' | 'replaced';

export const PLUGIN_FILE_SIZE_LIMIT_MESSAGE = 'This file is over 100 MiB, so plugin parsers were not run.';

export function isJsonFileName(fileName: string): boolean {
  return /\.json$/i.test(fileName);
}

/** Case-insensitive whole suffix match (so `.a.xyz` matches `run.a.xyz`, not `run.axzy`). */
export function matchesParserExtension(fileName: string, extension: string): boolean {
  const lowerName = fileName.toLowerCase();
  const lowerExt = extension.toLowerCase();
  return lowerExt.startsWith('.') && lowerExt.length > 1 && lowerName.endsWith(lowerExt);
}

/** Enabled parsers whose declared extensions match `fileName`, in install order. `.json` never matches. */
export function matchingParsersForFile(
  parsers: readonly RegisteredContribution<ParserDefinition>[],
  fileName: string,
): readonly RegisteredContribution<ParserDefinition>[] {
  if (isJsonFileName(fileName)) return [];
  return parsers.filter((parser) => parser.extensions.some((ext) => matchesParserExtension(fileName, ext)));
}

/** Combine `DATA_FILE_ACCEPT` with enabled parser extensions (deduped, lowercased, excluding `.json`). */
export function buildDataFileAccept(
  baseAccept: string,
  parsers: readonly Pick<ParserDefinition, 'extensions'>[],
): string {
  const seen = new Set(baseAccept.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean));
  const extras: string[] = [];
  for (const parser of parsers) {
    for (const ext of parser.extensions) {
      const lower = ext.trim().toLowerCase();
      if (!lower.startsWith('.') || lower.length <= 1 || isJsonFileName(lower) || seen.has(lower)) continue;
      seen.add(lower);
      extras.push(lower);
    }
  }
  return extras.length > 0 ? `${baseAccept},${extras.join(',')}` : baseAccept;
}

/**
 * True when the app already recognised the file (workspace, Touchstone, R&S .dat,
 * recognised binary scope/WAV/NPY including over-budget scope files). False when
 * the file would otherwise fail or go to an import wizard.
 */
export function isAppRecognizedRead(result: ReadFileResult): boolean {
  if (result.kind !== 'data') return true;
  const { parsed, binaryConfig, binaryWarning } = result.input;
  if (!parsed) return false;
  if (parsed.format === 'needs-import-wizard') return false;
  if (parsed.format === 'needs-binary-wizard') {
    return binaryConfig?.mode === 'auto-scope' && !binaryWarning;
  }
  return true;
}

/** Convert validated plugin parser output into an ordinary file record for `open-data`. */
export function pluginDataToParsedFile(
  data: NormalizedPluginData,
  fileId: string,
  fileName: string,
  pluginName: string,
): ParsedFile {
  if (data.kind === 'traces') {
    const file = pluginTracesToFile(data, fileId, fileName);
    return { ...file, meta: { ...file.meta, Plugin: pluginName } };
  }
  const touchstoneNetwork = networkFromReading(data.network);
  const meta = metadataFromReading(data.network);
  meta['Format'] = 'Plugin network';
  meta['Plugin'] = pluginName;
  return {
    format: 'touchstone',
    meta,
    touchstoneNetwork,
    traces: [],
  };
}

export function pluginStopMessage(pluginName: string, reason: PluginDisconnectReason): string {
  switch (reason) {
    case 'removed':
      return `${pluginName} was removed while reading this file.`;
    case 'replaced':
      return `${pluginName} was replaced while reading this file.`;
    case 'disabled':
      return `${pluginName} was turned off while reading this file.`;
  }
}

export function staleWorkspaceDropMessage(
  fileNames: readonly string[],
  folderNames: readonly string[] = [],
): string {
  const f = fileNames.length;
  const d = folderNames.length;
  if (f > 0 && d > 0) {
    const filePart = f === 1 ? '1 file' : `${f} files`;
    const folderPart = d === 1 ? '1 folder' : `${d} folders`;
    return `${filePart} and ${folderPart} were not opened because another workspace was opened meanwhile.`;
  }
  if (f === 1 && fileNames[0]) {
    return `${fileNames[0]} was not opened because another workspace was opened meanwhile.`;
  }
  if (f > 1) {
    return `${f} files were not opened because another workspace was opened meanwhile.`;
  }
  if (d === 1 && folderNames[0]) {
    return `${folderNames[0]} was not opened because another workspace was opened meanwhile.`;
  }
  if (d > 1) {
    return `${d} folders were not opened because another workspace was opened meanwhile.`;
  }
  return 'Files were not opened because another workspace was opened meanwhile.';
}

export type PluginParserOutcome =
  | { readonly kind: 'parsed'; readonly pluginName: string; readonly parserName: string; readonly data: NormalizedPluginData }
  | { readonly kind: 'unmatched' }
  | { readonly kind: 'too-large'; readonly message: string }
  | { readonly kind: 'failed'; readonly pluginName: string; readonly reason: string }
  | { readonly kind: 'plugin-stopped'; readonly pluginName: string; readonly reason: PluginDisconnectReason }
  | { readonly kind: 'cancelled' };

export interface RunPluginParsersOptions {
  readonly fileName: string;
  readonly fileSize?: number;
  readonly readBytes: () => Promise<Uint8Array>;
  readonly parsers: readonly RegisteredContribution<ParserDefinition>[];
  readonly openRunner: (plugin: PluginDefinition) => PluginRunner;
  readonly signal?: AbortSignal;
  readonly onParserChange?: (parser: RegisteredContribution<ParserDefinition>) => void;
  readonly onProgress?: (progress: PluginProgress | undefined) => void;
  readonly getStopReason?: (pluginId: string) => PluginDisconnectReason | undefined;
  readonly isPluginEnabled?: (pluginId: string) => boolean;
  /** The user accepted the risk of a file over MAX_PARSER_INPUT_BYTES. */
  readonly allowLarge?: boolean;
}

/**
 * Ask matching enabled parsers in install order:
 * - Files larger than 100 MiB reach a plugin only with `allowLarge`.
 * - With `detect`: pass at most the first 64 KiB; `false`, throw, or timeout moves to the next parser.
 * - Without `detect`: parse directly.
 * - Once a parser accepts, its `parse` result is final: failure stops asking further parsers.
 * - Every opened runner is disposed on success, failure, timeout, cancel, and plugin stop.
 */
export async function runPluginParsers({
  fileName,
  fileSize,
  readBytes,
  parsers,
  openRunner,
  signal,
  onParserChange,
  onProgress,
  getStopReason,
  isPluginEnabled,
  allowLarge = false,
}: RunPluginParsersOptions): Promise<PluginParserOutcome> {
  if (parsers.length === 0) return { kind: 'unmatched' };
  if (!allowLarge && fileSize !== undefined && fileSize > MAX_PARSER_INPUT_BYTES) {
    return { kind: 'too-large', message: PLUGIN_FILE_SIZE_LIMIT_MESSAGE };
  }
  if (signal?.aborted) return { kind: 'cancelled' };

  const bytes = await readBytes();
  if (signal?.aborted) return { kind: 'cancelled' };
  if (!allowLarge && bytes.byteLength > MAX_PARSER_INPUT_BYTES) {
    return { kind: 'too-large', message: PLUGIN_FILE_SIZE_LIMIT_MESSAGE };
  }

  const head = bytes.subarray(0, Math.min(bytes.byteLength, MAX_PARSER_HEAD_BYTES));

  for (const parser of parsers) {
    if (signal?.aborted) return { kind: 'cancelled' };
    if (isPluginEnabled && !isPluginEnabled(parser.plugin.id)) continue;
    onParserChange?.(parser);
    const runner = openRunner(parser.plugin);
    try {
      if (parser.detect) {
        let accepted = false;
        try {
          accepted = await runner.detect(parser.id, { fileName, head }, { signal, onProgress });
        } catch {
          const stop = getStopReason?.(parser.plugin.id);
          if (stop) return { kind: 'plugin-stopped', pluginName: parser.pluginName, reason: stop };
          if (signal?.aborted) return { kind: 'cancelled' };
          continue;
        }
        const stopAfterDetect = getStopReason?.(parser.plugin.id);
        if (stopAfterDetect) return { kind: 'plugin-stopped', pluginName: parser.pluginName, reason: stopAfterDetect };
        if (signal?.aborted) return { kind: 'cancelled' };
        if (!accepted) continue;
      }

      try {
        const data = await runner.parse(parser.id, { fileName, bytes }, { signal, onProgress, allowLargeInput: allowLarge });
        const stopAfterParse = getStopReason?.(parser.plugin.id);
        if (stopAfterParse) return { kind: 'plugin-stopped', pluginName: parser.pluginName, reason: stopAfterParse };
        if (signal?.aborted) return { kind: 'cancelled' };
        return { kind: 'parsed', pluginName: parser.pluginName, parserName: parser.name, data };
      } catch (error) {
        const stop = getStopReason?.(parser.plugin.id);
        if (stop) return { kind: 'plugin-stopped', pluginName: parser.pluginName, reason: stop };
        if (signal?.aborted) return { kind: 'cancelled' };
        const reason = error instanceof Error && error.message ? error.message : 'Parser failed.';
        return { kind: 'failed', pluginName: parser.pluginName, reason };
      }
    } finally {
      runner.dispose();
    }
  }

  return { kind: 'unmatched' };
}
