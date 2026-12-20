// ============================================================================
// Mergen Scope — Live Trace Resolution
// ============================================================================
// Pure, React-free helper to determine whether a trace originates from any
// currently live device file (directly or through unfrozen derived ancestors).
// ============================================================================

import type { RawFileRecord } from '../types/file';
import type { Trace } from '../types/trace';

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
      const directFileId =
        current.fileId !== undefined && current.fileId !== null
          ? String(current.fileId)
          : current.networkSource?.parentFileId !== undefined && current.networkSource.parentFileId !== null
            ? String(current.networkSource.parentFileId)
            : null;
      if (directFileId !== null) {
        return liveFileIds.includes(directFileId);
      }

      const matchingFile = files.find(
        (file) =>
          file.traces.some((item) => item.id === current.id || item.name === current.name) ||
          (file.displayTraces ?? []).some(
            (display) =>
              display.id === current.id || (display.compat?.legacyTraceName ?? display.id) === current.name,
          ),
      );
      return matchingFile ? liveFileIds.includes(String(matchingFile.id)) : false;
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
