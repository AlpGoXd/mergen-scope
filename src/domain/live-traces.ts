// ============================================================================
// Mergen Scope — Live Trace Resolution
// ============================================================================
// Pure, React-free helper to determine whether a trace originates from any
// currently live device file (directly or through unfrozen derived ancestors).
// ============================================================================

import type { RawFileRecord } from '../types/file';
import type { Trace } from '../types/trace';

/** The file a raw trace was read from. */
export function rawTraceFileId(trace: Trace, files: readonly RawFileRecord[]): string | null {
  if (trace.kind !== 'raw') return null;
  const direct = trace.fileId ?? trace.networkSource?.parentFileId;
  if (direct !== undefined && direct !== null) return String(direct);
  const file = files.find(
    (item) =>
      item.traces.some((other) => other.id === trace.id || other.name === trace.name) ||
      (item.displayTraces ?? []).some(
        (display) => display.id === trace.id || (display.compat?.legacyTraceName ?? display.id) === trace.name,
      ),
  );
  return file ? String(file.id) : null;
}

export function isTraceFromLiveFiles(
  trace: Trace,
  files: readonly RawFileRecord[],
  liveFileIds: readonly string[] | undefined,
  traceById: ReadonlyMap<string, Trace>,
): boolean {
  if (!liveFileIds || liveFileIds.length === 0) {
    return false;
  }

  const visited = new Set<string>();

  const checkTrace = (current: Trace): boolean => {
    if (visited.has(current.id)) {
      return false;
    }
    visited.add(current.id);

    if (current.kind === 'raw') {
      const fileId = rawTraceFileId(current, files);
      return fileId !== null && liveFileIds.includes(fileId);
    }

    if (current.parameters?.['analysisFrozen'] === true) {
      return false;
    }

    for (const sourceId of current.sourceTraceIds) {
      const source = traceById.get(sourceId);
      if (source && checkTrace(source)) {
        return true;
      }
    }
    return false;
  };

  return checkTrace(trace);
}
