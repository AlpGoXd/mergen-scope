import type { Trace } from '../types/trace';

/** Pick the selected trace, then the first visible trace in the target pane. */
export function defaultTraceForPane(traces: readonly Trace[], selectedName: string | null, paneId: string | null, memberships: Readonly<Record<string, readonly string[]>>, visibility: Readonly<Record<string, boolean>>): Trace | null {
  const visible = traces.filter(trace => visibility[trace.name] !== false);
  return visible.find(trace => trace.name === selectedName)
    ?? visible.find(trace => paneId !== null && memberships[trace.name]?.includes(paneId))
    ?? visible[0] ?? null;
}

/**
 * What Peak, Min and Next search: the selected marker's trace, else `fallback`.
 * The selected marker moves (`markerIdx`); without one a new marker is placed.
 */
export function searchTarget(traces: readonly Trace[], markers: readonly { readonly trace: string }[], selectedIdx: number, fallback: Trace | null): { trace: Trace | null; markerIdx: number } {
  const marker = markers[selectedIdx];
  const own = traces.find(item => item.name === marker?.trace);
  return own ? { trace: own, markerIdx: selectedIdx } : { trace: fallback, markerIdx: -1 };
}
