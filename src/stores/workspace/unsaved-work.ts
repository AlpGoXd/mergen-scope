// What a saved workspace file holds, and whether closing the page would lose any of it.
import { sameValue } from './workspace-memento';
import type { WorkspaceState } from './workspace-state';

/** Selection, hover and other view-only state is left out: losing it loses no work. */
function savedParts(state: WorkspaceState): readonly unknown[] {
  const { files, traces, panes, markers, lines, analysis, layout, ui } = state;
  return [
    files.files, files.rawFileData, traces.derivedTraces, traces.vis, traces.listOrder,
    panes.panes, panes.tracePaneMap, panes.paneXZooms, panes.paneYZooms,
    markers.markers, lines.refLines, analysis.analyses, layout,
    ui.traceColors, ui.traceInterpolations, ui.noiseFilter, ui.noiseSource, ui.ip3Gain,
  ];
}

export interface WorkGuard {
  /** The newest state seen, including one whose rendering failed. */
  current: WorkspaceState | null;
  /** The last state that reached the screen. */
  committed: WorkspaceState | null;
  record(state: WorkspaceState): void;
  /** The user did something: from here on, changes are their work. */
  touch(): void;
  markSaved(state: WorkspaceState): void;
  /** The demo file about to be loaded. Its workspace is not the user's work. */
  expectDemo(file: File): void;
  /** A workspace is about to open, from `sources`, with `extraFiles` data files added to it. */
  openingWorkspace(sources: readonly File[], extraFiles: number): void;
  unsaved(): boolean;
}

export function createWorkGuard(): WorkGuard {
  let saved: WorkspaceState | null = null;
  // A just-opened workspace keeps settling (recomputed results, reconciled traces) until the user acts.
  let settling = false;
  let demoFile: File | null = null;
  let nextIsDemo = false;
  let nextHasExtraFiles = false;
  let demoFileIds: ReadonlySet<string> | null = null;
  const seen = new WeakSet<object>();
  const guard: WorkGuard = {
    current: null,
    committed: null,
    record(state) {
      guard.current = state;
      const identity = state.workspaceIdentity;
      // A new identity is a newly opened workspace; undo back to an earlier one is not.
      if (identity && !seen.has(identity)) {
        seen.add(identity);
        demoFileIds = nextIsDemo ? new Set(state.files.files.map(file => String(file.id))) : null;
        settling = !nextHasExtraFiles;
        saved = settling ? state : null;
        nextIsDemo = false;
        nextHasExtraFiles = false;
      } else if (settling) saved = state;
    },
    touch() { settling = false; },
    markSaved(state) {
      saved = state;
      settling = false;
      demoFileIds = null;
    },
    expectDemo(file) { demoFile = file; },
    openingWorkspace(sources, extraFiles) {
      nextIsDemo = demoFile !== null && sources.includes(demoFile);
      nextHasExtraFiles = extraFiles > 0;
    },
    unsaved() {
      const state = guard.current;
      if (!state || !(state.files.files.length || state.traces.derivedTraces.length)) return false;
      // A demo stays exempt until the user adds a file of their own or saves it.
      if (demoFileIds && state.files.files.every(file => demoFileIds?.has(String(file.id)))) return false;
      if (!saved) return true;
      const before = savedParts(saved);
      return !savedParts(state).every((part, index) => sameValue(part, before[index]));
    },
  };
  return guard;
}
