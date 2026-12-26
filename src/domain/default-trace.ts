import type { Trace } from '../types/trace';

/** Pick the selected trace, then the first visible trace in the target pane. */
export function defaultTraceForPane(traces: readonly Trace[], selectedName: string | null, paneId: string | null, memberships: Readonly<Record<string, readonly string[]>>, visibility: Readonly<Record<string, boolean>>): Trace | null {
  const visible = traces.filter(trace => visibility[trace.name] !== false);
  return visible.find(trace => trace.name === selectedName)
    ?? visible.find(trace => paneId !== null && memberships[trace.name]?.includes(paneId))
    ?? visible[0] ?? null;
}

/**
 * What Peak, Min and Next search: the "Trace:" choice, else (Auto) the selected marker's trace, else `auto`.
 * The selected marker moves only when it is on that trace (`markerIdx`); otherwise a new marker is placed.
 */
export function searchTarget(traces: readonly Trace[], markers: readonly { readonly trace: string }[], selectedIdx: number, choice: string, choices: readonly Trace[], auto: Trace | null): { trace: Trace | null; markerIdx: number } {
  const marker = markers[selectedIdx];
  const trace = choices.find(item => item.name === choice)
    ?? traces.find(item => item.name === marker?.trace)
    ?? auto;
  return { trace, markerIdx: marker && marker.trace === trace?.name ? selectedIdx : -1 };
}
