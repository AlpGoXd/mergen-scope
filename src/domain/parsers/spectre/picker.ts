// ============================================================================
// Mergen Scope — Pure Selection & Search Helpers for "Open simulation results"
// ============================================================================
// React-free domain helpers used by the Spectre results dialog.
// ============================================================================

import { pointBudget } from "../../point-budget.ts";
import type { PointBudget } from "../../point-budget.ts";
import { MAX_SELECTED_SIGNALS } from "./types.ts";
import type { SpectreComplexDisplay, SpectreSignalInfo } from "./types.ts";

/** Maximum rows rendered at once in the signal list so thousands of signals stay responsive. */
export const SPECTRE_SIGNAL_RENDER_CAP = 200;

/**
 * Plain-text, case-insensitive multi-word filter: every whitespace-separated
 * word in `query` must appear in the signal's name.
 */
export function filterSpectreSignals(
  signals: readonly SpectreSignalInfo[],
  query: string,
): readonly SpectreSignalInfo[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return signals;
  return signals.filter((sig) => {
    const hay = sig.name.toLowerCase();
    for (const w of words) {
      if (!hay.includes(w)) return false;
    }
    return true;
  });
}

/** How many scalar traces one complex signal produces for the chosen Show mode. */
export function tracesPerComplexSignal(display: SpectreComplexDisplay): 1 | 2 {
  return display === "mag-db-phase" || display === "re-im" ? 2 : 1;
}

export interface SpectreSelectionSummary {
  readonly selectedSignals: number;
  readonly traceCount: number;
  readonly totalPoints: number | null;
  readonly budget: PointBudget | null;
  readonly atLimit: boolean;
}

/** Summarize selected signals, resulting trace count, and point budget for the dialog footer. */
export function summarizeSpectreSelection(
  signals: readonly SpectreSignalInfo[],
  selectedNames: ReadonlySet<string>,
  pointCount: number | null,
  complexDisplay: SpectreComplexDisplay,
): SpectreSelectionSummary {
  let selectedSignals = 0;
  let traceCount = 0;
  for (const sig of signals) {
    if (!sig.supported || !selectedNames.has(sig.name)) continue;
    selectedSignals += 1;
    traceCount += sig.complex ? tracesPerComplexSignal(complexDisplay) : 1;
  }
  const totalPoints = pointCount !== null ? traceCount * pointCount : null;
  const budget = totalPoints !== null ? pointBudget(totalPoints) : null;
  return {
    selectedSignals,
    traceCount,
    totalPoints,
    budget,
    atLimit: selectedSignals >= MAX_SELECTED_SIGNALS,
  };
}

/**
 * Compute the next selected set when clicking "Select all shown" (or unselecting all shown
 * when every selectable shown signal is already selected). Enforces `MAX_SELECTED_SIGNALS`.
 */
export function toggleSelectShownSignals(
  current: ReadonlySet<string>,
  shownSignals: readonly SpectreSignalInfo[],
): { readonly next: Set<string>; readonly hitCap: boolean } {
  const selectableShown = shownSignals.filter((s) => s.supported);
  const allSelected = selectableShown.length > 0 && selectableShown.every((s) => current.has(s.name));
  const next = new Set(current);
  if (allSelected) {
    for (const sig of selectableShown) next.delete(sig.name);
    return { next, hitCap: false };
  }
  let hitCap = false;
  for (const sig of selectableShown) {
    if (next.has(sig.name)) continue;
    if (next.size >= MAX_SELECTED_SIGNALS) {
      hitCap = true;
      break;
    }
    next.add(sig.name);
  }
  return { next, hitCap };
}
