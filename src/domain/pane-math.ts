// ============================================================================
// Mergen Scope — Pane Math Functions
// ============================================================================
// Ported from: app-modules/pane-helpers.js (142 lines)
// NEW: canAssignTraceToPane for domain enforcement.
// ============================================================================

import type { Pane, PaneRenderMode, PaneAssignmentResult } from "../types/pane.ts";
import { defaultPaneSettings } from "../types/pane.ts";
import type { Trace } from "../types/trace.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MIN_PANES = 1;
const MAX_PANES = 4;

export const eyePaneLimit = (experimental: boolean): number => experimental ? MAX_PANES * 2 : MAX_PANES;

// ---------------------------------------------------------------------------
// Pane count clamping
// ---------------------------------------------------------------------------

/** Clamp a pane count to the valid range [1, 4]. */
export function clampPaneCount(count: number | unknown): number {
  let n = Number(count);
  if (!Number.isFinite(n)) n = 1;
  n = Math.round(n);
  if (n < MIN_PANES) n = MIN_PANES;
  if (n > MAX_PANES) n = MAX_PANES;
  return n;
}

// ---------------------------------------------------------------------------
// Render mode normalization
// ---------------------------------------------------------------------------

/** Normalize a pane render mode string to a valid PaneRenderMode. */
export function normalizePaneRenderMode(
  renderMode: string | null | undefined,
): PaneRenderMode {
  let mode = String(renderMode ?? "cartesian").trim().toLowerCase()
    .replace(/\s+/g, "-").replace(/_/g, "-");
  if (mode === "smithinverted") mode = "smith-inverted";
  if (mode !== "smith" && mode !== "smith-inverted" && mode !== "cartesian" && mode !== "table" && mode !== "polar" && mode !== "eye" && mode !== "results") mode = "cartesian";
  return mode as PaneRenderMode;
}

// ---------------------------------------------------------------------------
// Pane cloning
// ---------------------------------------------------------------------------

/** Clone a pane object with normalized render mode. */
export function clonePane(pane: Pane | null | undefined, _index: number): Pane | null {
  if (!pane?.id) return null;
  return {
    id: pane.id,
    title: pane.title || '',
    ...(pane.customTitle ? { customTitle: true } : {}),
    renderMode: normalizePaneRenderMode(pane.renderMode),
    typed: pane.typed ?? false,
    ...(pane.resultsSource !== undefined ? { resultsSource: pane.resultsSource } : {}),
    settings: {
      ...defaultPaneSettings(),
      ...(pane.settings ?? {}),
      gridMajor: pane.settings?.gridMajor ?? true,
    },
  };
}

// ---------------------------------------------------------------------------
// Pane building
// ---------------------------------------------------------------------------

/** Build an array of panes from a count, optionally preserving previous panes. */
export function buildPanes(
  mode: number,
  prevPanes?: readonly Pane[],
): Pane[] {
  const count = clampPaneCount(mode);
  const panes: Pane[] = [];
  const prevById: Record<string, Pane> = {};

  for (const pane of prevPanes ?? []) {
    if (pane?.id) prevById[pane.id] = pane;
  }

  for (let i = 1; i <= count; i++) {
    const id = `pane-${i}`;
    const prev = prevById[id] ?? null;
    panes.push({
      id,
      title: prev?.title ?? '',
      ...(prev?.customTitle ? { customTitle: true } : {}),
      renderMode: normalizePaneRenderMode(prev?.renderMode),
      typed: prev?.typed ?? false,
      ...(prev?.resultsSource !== undefined ? { resultsSource: prev.resultsSource } : {}),
      settings: {
        ...defaultPaneSettings(),
        ...(prev?.settings ?? {}),
        gridMajor: prev?.settings?.gridMajor ?? true,
      },
    });
  }

  return panes;
}

// ---------------------------------------------------------------------------
// Pane normalization
// ---------------------------------------------------------------------------

/** Normalize a panes array, preserving existing pane metadata. */
export function normalizePanes(
  panes: readonly Pane[] | null | undefined,
  mode: number | null | undefined,
): Pane[] {
  let next = (Array.isArray(panes) ? panes : [])
    .map((p, i) => clonePane(p, i))
    .filter((p): p is Pane => p !== null);

  if (!next.length) {
    return buildPanes(mode ?? 1);
  }

  const count = clampPaneCount(mode ?? next.length);
  const built = buildPanes(count, next);
  const byId: Record<string, Pane> = {};
  for (const pane of next) byId[pane.id] = pane;

  return built.map((pane) => {
    const prev = byId[pane.id] ?? null;
    return {
      id: pane.id,
      title: prev?.title ?? pane.title,
      ...(prev?.customTitle ? { customTitle: true } : {}),
      renderMode: normalizePaneRenderMode(prev?.renderMode ?? pane.renderMode),
      typed: prev?.typed ?? pane.typed,
      ...((prev?.resultsSource ?? pane.resultsSource) !== undefined ? { resultsSource: prev?.resultsSource ?? pane.resultsSource } : {}),
      settings: {
        ...defaultPaneSettings(),
        ...(prev?.settings ?? pane.settings ?? {}),
        gridMajor: prev?.settings?.gridMajor ?? pane.settings?.gridMajor ?? true,
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Trace-pane mapping
// ---------------------------------------------------------------------------

/** Normalize the trace→pane assignment map. */
export function normalizeTracePaneMap(
  allTr: readonly Trace[],
  prevMap: Readonly<Record<string, string>> | null,
  panes: readonly Pane[],
): Record<string, string> {
  const next: Record<string, string> = { ...(prevMap ?? {}) };
  const paneIds = panes.filter(pane => pane.renderMode !== "eye" && pane.renderMode !== "results").map(pane => pane.id);
  const traceNames = allTr.map((tr) => tr.name);

  // Traces without a valid pane (new, or their pane was removed) go to the first pane whose
  // domain matches; traces that still have a valid pane are placed first so they define the domains.
  const homeless = allTr.filter((tr) => {
    const paneId = next[tr.name];
    if (paneId && paneIds.includes(paneId)) return false;
    delete next[tr.name];
    return true;
  });
  const fallbackPaneId = paneIds[0];
  if (fallbackPaneId !== undefined) {
    for (const trace of homeless) {
      next[trace.name] = paneIds.find((id) => canAssignTraceToPane(trace, id, allTr, next, panes).allowed) ?? fallbackPaneId;
    }
  }

  // Remove traces that no longer exist
  for (const name of Object.keys(next)) {
    if (!traceNames.includes(name)) delete next[name];
  }

  return next;
}

/** Get the pane ID a trace is assigned to. */
export function getTracePaneId(
  tracePaneMap: Readonly<Record<string, string>> | null | undefined,
  traceName: string,
): string {
  return tracePaneMap?.[traceName] ?? "pane-1";
}

/** Get all traces assigned to a specific pane. */
export function getPaneTraces(
  allTr: readonly Trace[],
  tracePaneMap: Readonly<Record<string, string>>,
  paneId: string,
): Trace[] {
  const id = paneId || "pane-1";
  return allTr.filter((tr) => getTracePaneId(tracePaneMap, tr.name) === id);
}

/** Normalize the pane→active-trace map. */
export function normalizePaneActiveTraceMap(
  allTr: readonly Trace[],
  tracePaneMap: Readonly<Record<string, string>>,
  panes: readonly Pane[],
  prevMap: Readonly<Record<string, string | null>> | null,
): Record<string, string | null> {
  const next: Record<string, string | null> = {};

  for (const pane of panes) {
    const traces = getPaneTraces(allTr, tracePaneMap, pane.id);
    const names = traces.map((tr) => tr.name);
    const prevName = prevMap?.[pane.id] ?? null;
    next[pane.id] = (prevName && names.includes(prevName))
      ? prevName
      : (traces[0]?.name ?? null);
  }

  return next;
}

/** Clear all trace assignments from a pane, moving them to the target pane. */
export function clearPaneAssignments(
  tracePaneMap: Readonly<Record<string, string>>,
  paneId: string,
  targetPaneId: string,
): Record<string, string> {
  const next: Record<string, string> = { ...tracePaneMap };
  for (const traceName of Object.keys(next)) {
    if (next[traceName] === paneId) next[traceName] = targetPaneId;
  }
  return next;
}

/** Get the ID of any pane that is not the given pane. */
export function getAlternatePaneId(
  panes: readonly Pane[],
  paneId: string,
): string {
  for (const pane of panes) {
    if (pane.id !== paneId) return pane.id;
  }
  return "pane-1";
}

// ---------------------------------------------------------------------------
// NEW: Pane domain enforcement
// ---------------------------------------------------------------------------

/**
 * Check whether a trace can be assigned to a pane based on domain compatibility.
 * Frequency traces cannot go into time-domain panes and vice versa.
 */
export function canAssignTraceToPane(
  trace: Trace,
  paneId: string,
  existingTraces: readonly Trace[],
  tracePaneMap: Readonly<Record<string, string>>,
  panes?: readonly Pane[],
): PaneAssignmentResult {
  const mode = panes?.find((p) => p.id === paneId)?.renderMode;
  if (mode === "eye") return { allowed: false, reason: "Traces can't be dropped on an Eye pane." };
  if (mode === "results") {
    return { allowed: false, reason: "Results panes show an analysis card, not traces." };
  }
  // Find traces already in the target pane
  const paneTraces = existingTraces.filter(
    (t) => (tracePaneMap[t.name] ?? "pane-1") === paneId,
  );

  // If pane is empty, any trace can go in
  if (!paneTraces.length) {
    return { allowed: true };
  }

  // Check domain of existing traces in the pane
  const paneDomain = paneTraces[0]!.domain;
  if (trace.domain !== paneDomain) {
    return {
      allowed: false,
      reason: `Cannot assign a ${trace.domain}-domain trace to a pane containing ${paneDomain}-domain traces.`,
    };
  }

  return { allowed: true };
}

/** A new pane inherits display preferences, without copying data-specific ranges or links. */
export function createPane(source: Pane, issued: ReadonlySet<string>): Pane {
  let index = 1;
  while (issued.has(`pane-${index}`)) index++;
  return {
    ...source, id: `pane-${index}`, title: '', customTitle: undefined, renderMode: 'cartesian', typed: false, xLinkGroup: null, resultsSource: null,
    settings: { ...source.settings, eye: undefined, table: undefined, smith: { ...source.settings.smith, range: null } },
  };
}
