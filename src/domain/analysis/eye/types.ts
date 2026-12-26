import type { EyeTraceData } from './outputs';
import type { EyeMaskResult, MaskTestPoint } from './masks';
import type { BerContour, jitterAtBer } from './statistics';
import type { EyePllSettings } from './clock';

export type EyeModulation = 'nrz' | `pam${3 | 4 | 5 | 6 | 7 | 8}`;
export type EyeLevelMode = 'auto' | 'nrz' | 'pam3' | 'pam4' | 'pam6' | 'pam8' | 'custom';

export interface EyeSamples {
  readonly time: ArrayLike<number>;
  readonly value: ArrayLike<number>;
}

export interface EyeSettings extends EyePllSettings {
  readonly levels?: EyeLevelMode;
  /** Comma-separated voltages, using the same representation as the card param. */
  readonly customLevels?: string;
  readonly timing?: 'auto' | 'manual';
  /** A bit boundary in trace time, in seconds. */
  readonly offsetS?: number;
  readonly bitLengthS?: number;
  readonly clock?: 'constant' | 'pll';
  readonly uiShown?: number;
  readonly riseFall?: '20-80' | '10-90';
  readonly targetBer?: typeof import('./statistics').EYE_BER_OPTIONS[number];
  readonly mask?: { id: string; point: MaskTestPoint; csv: string; userMask?: string; voltsToTrace?: number | null };
}

export interface EyeTiming {
  readonly source: 'auto' | 'manual';
  /** The first boundary at or after the first valid sample in Auto, in trace seconds. */
  readonly offsetS: number;
  readonly bitLengthS: number;
  /** One symbol per UI, including for multilevel signals. */
  readonly bitRate: number;
  readonly edgeCount: number;
  readonly uiCount: number;
  /** Rows skipped because a value was non-finite or the timestamp was a duplicate. */
  readonly skippedSamples: number;
}

export interface EyeLevels {
  readonly source: 'auto' | 'forced';
  readonly count: number;
  readonly modulation: EyeModulation;
  readonly voltages: readonly (number | null)[];
  readonly isiSubLevelsIgnored?: boolean;
}

export interface EyeHistogram {
  readonly xBins: number;
  readonly yBins: number;
  /** Row-major, with lower voltages in the first row. */
  readonly counts: Uint32Array;
  readonly xSpanUI: readonly [number, number];
  readonly ySpanV: readonly [number, number];
  readonly pointCount: number;
  readonly maxCount: number;
}

/** Screen-independent samples in recovered clock coordinates. */
export interface EyeFold {
  readonly phaseUI: Float64Array;
  readonly value: Float64Array;
  readonly xSpanUI: readonly [number, number];
  readonly ySpanV: readonly [number, number];
}

export interface EyeOpening {
  readonly heightV: number | null;
  readonly height3SigmaV: number | null;
  readonly widthUI: number | null;
  readonly widthS: number | null;
  readonly qFactor: number | null;
  /** Centre of the horizontal opening relative to the recovered UI boundary. */
  readonly centreUI: number | null;
  /** The rails run into each other: the eye is closed. */
  readonly overlapping?: boolean;
}

export interface EyeMeasurements {
  readonly amplitude: {
    readonly eyeHeightV: number | null;
    readonly eyeHeight3SigmaV: number | null;
    readonly eyeAmplitudeV: number | null;
    readonly oneLevelV: number | null;
    readonly zeroLevelV: number | null;
    readonly railNoiseRmsV: readonly (number | null)[];
    readonly qFactor: number | null;
    readonly snrDb: number | null;
    readonly crossingPercent: number | null;
    readonly overshootPercent: number | null;
    readonly undershootPercent: number | null;
    readonly settlingTimeS: number | null;
    /** Set when too many edges are not settled by the next edge: the time is of the others. */
    readonly settlingIncomplete?: boolean;
    /** Set when no edge settled: the time is the longest one followed. */
    readonly settlingAtLeast?: boolean;
    /** Set when the averaged edge holds too few edges to average noise out. */
    readonly overshootFewEdges?: boolean;
    readonly undershootFewEdges?: boolean;
  };
  readonly timing: {
    readonly eyeWidthUI: number | null;
    readonly eyeWidthS: number | null;
    readonly jitterRmsS: number | null;
    readonly jitterPeakToPeakS: number | null;
    readonly dcdS: number | null;
    readonly riseTimeS: number | null;
    readonly fallTimeS: number | null;
    readonly slewRateVPerS: number | null;
    /** Set when the capture lacks long runs, so edge levels come from short ones. */
    readonly levelsUnsettled?: boolean;
    /** Set when too many edges turn back before the far threshold: the time is of the others. */
    readonly riseIncomplete?: boolean;
    readonly fallIncomplete?: boolean;
  };
  readonly equalization: {
    readonly transitionMeanV: number | null;
    readonly runMeanV: number | null;
    readonly ratioDb: number | null;
    readonly verdict: 'under' | 'balanced' | 'over' | null;
    readonly ddjS: number | null;
  };
  readonly eyes: readonly EyeOpening[];
  readonly levelSpacing: number | null;
  /** Time between the earliest and latest eye opening centres. */
  readonly eyeSkewS: number | null;
}

export interface EyeOverlay {
  /** One entry per eye, from the bottom up. A closed eye has a null entry. */
  readonly openings: readonly ({
    readonly height: { readonly x: number; readonly y1: number; readonly y2: number };
    readonly width: { readonly x1: number; readonly x2: number; readonly y: number };
    readonly crossings: readonly { readonly x: number; readonly y: number }[];
  } | null)[];
}

export type EyeMessage =
  | { readonly code: 'too-little-data' | 'rough-statistics'; readonly uiCount: number; readonly edgeCount: number }
  | { readonly code: 'no-edges' | 'timing-not-found'; readonly edgeCount: number }
  | { readonly code: 'few-edges'; readonly edgeCount: number }
  | { readonly code: 'too-many-samples' }
  | { readonly code: 'building' | 'worker-failed' }
  | { readonly code: 'time-not-increasing'; readonly sampleIndex: number }
  | { readonly code: 'invalid-custom-levels'; readonly reason: string }
  | { readonly code: 'closed-eye'; readonly closedEyeCount: number };

export interface EyeResult {
  readonly timing: EyeTiming | null;
  readonly levels: EyeLevels | null;
  readonly fold: EyeFold | null;
  /** When the browser worker keeps the fold, the pane only needs its extents. */
  readonly foldBounds?: Pick<EyeFold, 'xSpanUI' | 'ySpanV'>;
  readonly measurements: EyeMeasurements | null;
  readonly overlay: EyeOverlay | null;
  readonly mask?: EyeMaskResult;
  readonly maskInfo?: { readonly id: string } & ({ readonly limits: string } | { readonly reason: string });
  readonly statistics?: {
    readonly ber: number;
    readonly eyes: readonly (ReturnType<typeof jitterAtBer> | null)[];
    readonly contours: readonly (BerContour | null)[];
  };
  readonly messages: readonly EyeMessage[];
  readonly captureRangeV?: readonly [number, number];
  readonly traceData?: Readonly<Partial<Record<string, EyeTraceData>>>;
}
