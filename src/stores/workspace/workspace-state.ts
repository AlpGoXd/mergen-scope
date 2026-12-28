import { defaultFileState } from '../file-store';
import type { FileAction, FileState, PendingOpenInput } from '../file-store';
import { defaultTraceState } from '../trace-store';
import type { TraceAction, TraceState } from '../trace-store';
import { defaultPaneState } from '../pane-store';
import type { PaneAction, PaneState } from '../pane-store';
import { defaultMarkerState } from '../marker-store';
import type { MarkerAction, MarkerState } from '../marker-store';
import { defaultRefLineState } from '../ref-line-store';
import type { RefLineAction, RefLineState } from '../ref-line-store';
import { defaultAnalysisState } from '../analysis-store';
import type { AnalysisAction, AnalysisState } from '../analysis-store';
import { getInitialUiState, readThemePreference } from '../ui-store';
import type { UiAction, UiState } from '../ui-store';
import type { EyeOutputDelivery } from '../../domain/analysis/instances';
import type { WorkspaceSnapshotV5 } from '../../types/workspace-v5';
import type { GridAxis, MaxGrid } from '../../domain/pane-grid';
import type { GridRect, PaneGrid } from '../../types/pane-grid';
import type { PresetApplication } from '../../domain/workspace/workspace-preset';

export interface LayoutSession {
  readonly layout: WorkspaceState['layout'];
  readonly panes: PaneState;
  readonly refLines: RefLineState['refLines'];
  readonly selectedRefLineId: RefLineState['selectedRefLineId'];
  readonly paneViews: RefLineState['paneViews'];
  readonly eyeOwners?: Readonly<Record<string, string>>;
}

export function captureLayoutSession(state: WorkspaceState): LayoutSession {
  const { refLines, selectedRefLineId, paneViews } = state.lines;
  const eyes = state.analysis.analyses.flatMap(item => item.ownedPaneId ? [[item.id, item.ownedPaneId]] : []);
  return {
    layout: state.layout, panes: state.panes, refLines, selectedRefLineId, paneViews,
    ...(eyes.length ? { eyeOwners: Object.fromEntries(eyes) } : {}),
  };
}

type RemovalCheck = { expectedRevision?: number; confirmed?: boolean };
export type LayoutAction =
  | ({ type: 'SET_GRID_SIZE'; cols: number; rows: number; maxGrid: MaxGrid } & RemovalCheck)
  | { type: 'INSERT_TRACK'; axis: GridAxis; after: number; maxGrid: MaxGrid }
  | ({ type: 'DELETE_TRACKS'; axis: GridAxis; first: number; last: number } & RemovalCheck)
  | ({ type: 'MERGE_RECT'; rect: GridRect; /** Pane ids in the order they were tapped. */ selection?: readonly string[] } & RemovalCheck)
  | { type: 'SPLIT_PANES'; paneIndices: readonly number[] }
  | { type: 'SET_GRID_WEIGHTS'; colWeights: readonly number[]; rowWeights: readonly number[] }
  | { type: 'RESTORE_LAYOUT_SESSION'; snapshot: LayoutSession }
  | { type: 'SWAP_PANES'; sourcePaneId: string; targetPaneId: string }
  | { type: 'APPEND_PANE'; maxGrid: MaxGrid };

export interface WorkspaceState {
  files: FileState;
  traces: TraceState;
  panes: PaneState;
  markers: MarkerState;
  lines: RefLineState;
  analysis: AnalysisState;
  ui: UiState;
  layout: { readonly grid: PaneGrid; readonly paneOrder: readonly string[] };
  revision: number;
  /** Changes when another workspace is loaded, including undo across a replacement. */
  readonly workspaceIdentity?: object;
  /** Browser-only mode. The saved workspace contains the output traces as usual. */
  readonly deferLargeEyes?: boolean;
}

type SliceAction =
  | { slice: 'layout'; action: LayoutAction }
  | { slice: 'files'; action: FileAction; maxGrid?: MaxGrid }
  | { slice: 'traces'; action: TraceAction }
  | { slice: 'panes'; action: PaneAction; maxGrid?: MaxGrid }
  | { slice: 'markers'; action: MarkerAction }
  | { slice: 'lines'; action: RefLineAction }
  | { slice: 'analysis'; action: AnalysisAction; maxGrid?: MaxGrid }
  | { slice: 'ui'; action: UiAction };

export type OpenDataCommand = PendingOpenInput;

export type WorkspaceAction =
  | { slice: 'plugin-preset'; application: PresetApplication }
  | { slice: 'remove-pane'; targetPaneId: string; expectedRevision: number; confirmed: boolean }
  | {
      slice: 'open-data';
      /** Set for data from a device rather than an opened file; it words the message. */
      source?: 'device' | 'capture';
      inputs: readonly OpenDataCommand[];
      /** A pane to plot in; null lists the file without plotting it. */
      targetPaneId?: string | null;
      drop?: boolean;
      maxGrid: MaxGrid;
      resolveWizardId?: string;
      resolveBatchId?: string;
      workspace?: {
        readonly snapshot: WorkspaceSnapshotV5;
        readonly legacy: boolean;
        readonly choice?: 'replace' | 'cancel';
      };
    }
  | SliceAction
  | ({ slice: 'eye-output-result' } & EyeOutputDelivery)
  | { slice: 'restore'; state: WorkspaceState }
  | { slice: 'transaction'; actions: readonly SliceAction[] }
  | { slice: 'deleteTrace'; traceId: string }
  /**
   * Plot traces a file holds. Without `displayTraceIds` those a new file would open with; without
   * `paneId` in the target pane, or the first that takes them.
   */
  | { slice: 'plotTraces'; fileId: string; displayTraceIds?: readonly string[]; paneId?: string }
  /** Give traces without a pane one, as opening their file would: the target pane, another that fits, or a new one. */
  | { slice: 'placeTraces'; traceNames: readonly string[]; maxGrid: MaxGrid }
  | { slice: 'load'; snapshot: WorkspaceSnapshotV5; legacy: boolean; maxGrid?: MaxGrid };

export function initialWorkspaceState(): WorkspaceState {
  return {
    files: defaultFileState,
    traces: defaultTraceState,
    panes: defaultPaneState,
    markers: defaultMarkerState,
    lines: defaultRefLineState,
    analysis: defaultAnalysisState,
    ui: getInitialUiState(readThemePreference()),
    layout: { grid: { cols: 1, rows: 1, merges: [], colWeights: [1], rowWeights: [1] }, paneOrder: ['pane-1'] },
    revision: 0,
  };
}
