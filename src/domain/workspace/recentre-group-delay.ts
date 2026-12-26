import { buildNetworkDerivedScalarTrace } from '../dataset-builders';
import type { DisplayTrace } from '../../types/display';
import type { WorkspaceSnapshotV5 } from '../../types/workspace-v5';

/**
 * Older saves keep group delay at the upper frequency of each step, half a step high. Only a curve whose delays
 * still equal a fresh computation from its own network data is moved to the midpoints; anything else stays.
 */
export function recentreGroupDelay(snapshot: WorkspaceSnapshotV5): WorkspaceSnapshotV5 {
  const datasets = new Map([...snapshot.datasets, ...snapshot.files.flatMap(file => file.datasets ?? [])].map(item => [item.id, item]));
  const moved = new Map<string, DisplayTrace['points']>();
  const fix = (display: DisplayTrace): DisplayTrace => {
    const source = display.source;
    const dataset = datasets.get(display.datasetId);
    if (display.valueType !== 'scalar' || display.semantics !== 'group-delay' || source.sourceType !== 'network-parameter' || dataset?.family !== 'network') return display;
    const fresh = buildNetworkDerivedScalarTrace(dataset, { row: source.row, col: source.col, metric: 'group-delay', label: display.label });
    const old = fresh && fresh.points.length === display.points.length
      && display.points.every((point, i) => point.y === fresh.points[i]?.y && point.x > (fresh.points[i]?.x ?? Infinity));
    if (!old) return display;
    moved.set(display.id, fresh.points);
    return { ...display, points: fresh.points };
  };
  const displayTraces = snapshot.displayTraces.map(fix);
  const files = snapshot.files.map(file => {
    if (!file.displayTraces) return file;
    const own = file.displayTraces.map(fix);
    const traces = file.traces.map(trace => {
      const points = moved.get(String(trace.parameters?.['displayTraceId'] ?? trace.id));
      return points ? { ...trace, data: points.map(point => ({ freq: point.x, amp: (point as { y: number }).y })) } : trace;
    });
    return { ...file, displayTraces: own, traces };
  });
  return moved.size ? { ...snapshot, displayTraces, files } : snapshot;
}
