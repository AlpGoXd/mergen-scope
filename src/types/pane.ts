// ============================================================================
// Mergen Scope — Pane Type Definitions
// ============================================================================
// Ported from: app-modules/pane-helpers.js shapes
// ============================================================================

// ---------------------------------------------------------------------------
// Pane render mode
// ---------------------------------------------------------------------------

/** How a chart pane renders its traces. */
export type PaneRenderMode = "cartesian" | "smith" | "smith-inverted" | "table" | "polar" | "eye" | "results";
export type AxisScale = 'linear' | 'log';

export interface ChartAxesSettings {
  readonly gain?: 'db' | 'linear';
  readonly uiDisplay?: 'ui' | 'ps';
  readonly x: AxisScale;
  readonly y: AxisScale;
  readonly phase: 'wrapped' | 'unwrapped';
}

export const DEFAULT_CHART_AXES: ChartAxesSettings = { x: 'linear', y: 'linear', phase: 'wrapped' };

export interface PolarSettings {
  readonly radius: 'auto' | 'linear' | 'db';
  readonly zero: 'right' | 'top';
  readonly direction: 'ccw' | 'cw';
  readonly manual: { readonly linearMax: number; readonly dbTop: number; readonly dbRange: number } | null;
  readonly range: { readonly startHz: number; readonly stopHz: number } | null;
}

export const DEFAULT_POLAR_SETTINGS: PolarSettings = { radius: 'auto', zero: 'right', direction: 'ccw', manual: null, range: null };
export interface EyePaneSettings {
  readonly density: 'log' | 'linear';
  readonly overlays: { readonly opening: boolean; readonly crossings: boolean; readonly mask: boolean; readonly legend: boolean; readonly berContour: boolean };
  readonly xAxis: 'ui' | 'time';
  readonly yRange: YDomain | null;
}

export const DEFAULT_EYE_SETTINGS: EyePaneSettings = {
  density: 'log', overlays: { opening: true, crossings: true, mask: true, legend: true, berContour: false }, xAxis: 'ui', yRange: null,
};
export interface SmithSettings {
  readonly range?: { readonly startHz: number; readonly stopHz: number } | null;
  readonly outside?: 'hidden' | 'faint';
  readonly grid: 'z' | 'y' | 'both';
  readonly labels: 'normalised' | 'ohms' | 'off';
  readonly direction: 'chevrons' | 'ends' | 'off';
  readonly readout: readonly ('z' | 'y' | 'gamma' | 'vswr' | 'return-loss')[];
}

/** Table pane settings (table kit, P2). */
export interface TableSettings {
  /** 'all' (default) or 'visible': the linked pane's visible X range. */
  readonly range: 'all' | 'visible';
}

export function defaultTableSettings(): TableSettings {
  return { range: 'all' };
}

// ---------------------------------------------------------------------------
// Pane settings
// ---------------------------------------------------------------------------

/** Per-pane display and grid settings. */
export interface PaneSettings {
  axes?: ChartAxesSettings;
  polar?: PolarSettings;
  eye?: EyePaneSettings;
  smith: SmithSettings;
  /** Only read by Table panes; missing means the defaults. */
  table?: TableSettings;
  // Grid
  gridMajor: boolean;
  gridMinor: boolean;          // state preserved; minor grid not supported by Recharts
  gridMajorThickness: number;  // px, clamped [0.5, 5]
  gridMinorThickness: number;  // px, clamped [0.5, 5]
  gridMajorOpacity: number;    // [0, 1]
  gridMinorOpacity: number;    // [0, 1]
  gridDashStyle: string;       // strokeDasharray value, e.g. "3 3" or "solid"

  // Display toggles
  showSampleDots: boolean;
  showMarkers: boolean;
  showReferenceLines: boolean;
  showLineLabels: boolean;
  showMarkerLabels: boolean;
}

export function defaultPaneSettings(): PaneSettings {
  return {
    axes: DEFAULT_CHART_AXES,
    smith: { grid: 'z', labels: 'normalised', direction: 'chevrons', readout: ['z', 'gamma', 'vswr'], range: null, outside: 'hidden' },
    gridMajor: true,
    gridMinor: false,
    gridMajorThickness: 1,
    gridMinorThickness: 0.5,
    gridMajorOpacity: 0.25,
    gridMinorOpacity: 0.15,
    gridDashStyle: '3 3',
    showSampleDots: false,
    showMarkers: true,
    showReferenceLines: true,
    showLineLabels: true,
    showMarkerLabels: true,
  };
}

// ---------------------------------------------------------------------------
// Pane
// ---------------------------------------------------------------------------

/** A chart pane in the multi-pane layout. */
export interface Pane {
  /** Unique pane identifier, e.g. "pane-1". */
  readonly id: string;

  /** User-facing pane title. */
  readonly title: string;
  readonly customTitle?: boolean;

  /** Rendering mode for this pane. */
  readonly renderMode: PaneRenderMode;
  readonly typed: boolean;

  /** Per-pane display and grid settings. */
  readonly settings: PaneSettings;

  /** X link group id: panes with the same id share zoom, pan and fit. Null (or absent) = unlinked. */
  readonly xLinkGroup?: string | null;

  /** AnalysisInstance.id shown by a Results pane. Null or absent on every other pane type. */
  readonly resultsSource?: string | null;
}

// ---------------------------------------------------------------------------
// Pane assignment result (returned by canAssignTraceToPane)
// ---------------------------------------------------------------------------

/** Result of checking whether a trace can be assigned to a pane. */
export interface PaneAssignmentResult {
  /** Whether the assignment is allowed. */
  readonly allowed: boolean;

  /** Reason for rejection, if `allowed` is false. */
  readonly reason?: string;
}

// ---------------------------------------------------------------------------
// Y-axis domain
// ---------------------------------------------------------------------------

/** A Y-axis range for auto/manual scaling. */
export interface YDomain {
  readonly min: number;
  readonly max: number;
}
