export const CTLE_FORMS = ['peaking', 'zero-poles', 'pz-list', 'from-trace'] as const;
export type CtleForm = typeof CTLE_FORMS[number];

export const CTLE_PRESET_IDS = [
  'none',
  'usb-gen1-long',
  'usb-gen1-short',
  'usb-gen2-0',
  'usb-gen2-1',
  'usb-gen2-2',
  'usb-gen2-3',
  'usb-gen2-4',
  'usb-gen2-5',
  'usb-gen2-6',
] as const;
export type CtlePresetId = typeof CTLE_PRESET_IDS[number];

export const CTLE_GAIN_REF_MODES = ['dc', 'freq'] as const;
export type CtleGainRefMode = typeof CTLE_GAIN_REF_MODES[number];

export const BIT_RATE_MODES = ['auto', 'manual'] as const;
export type BitRateMode = typeof BIT_RATE_MODES[number];

export const FFE_SPACINGS = ['1ui', 'half-ui'] as const;
export type FfeSpacing = typeof FFE_SPACINGS[number];

export const FFE_SHORTCUT_IDS = ['custom', 'deemph-3.5', 'deemph-6', 'preshoot-3.5'] as const;
export type FfeShortcutId = typeof FFE_SHORTCUT_IDS[number];

/**
 * A continuous-time pole or zero in Hz with positive real part `re > 0`
 * representing a stable left-half-plane root:
 *   - if `im === 0`, a single real root at `s = -2π·re`;
 *   - if `im > 0`, a conjugate pair at `s = 2π(-re ± j·im)`.
 */
export interface ComplexRootHz {
  readonly re: number;
  readonly im: number;
}

/** Normalized pole-zero representation of any continuous-time CTLE. */
export interface CtleTransferFunction {
  readonly zeros: readonly ComplexRootHz[];
  readonly poles: readonly ComplexRootHz[];
  /**
   * Overall gain factor K such that:
   *   H(s) = K * prod(s + 2π z_i) / prod(s + 2π p_j)
   * where complex conjugate pairs contribute (s² + 2·(2π re)·s + (2π)²(re² + im²)).
   */
  readonly gainK: number;
  /** Reference frequency (Hz) for frequency pre-warping in the bilinear transform. */
  readonly prewarpHz: number;
}

export interface ZeroPolesSpec {
  readonly dcGainDb: number;
  readonly fzHz: number;
  readonly fp1Hz: number;
  readonly fp2Hz: number;
}

export interface CtlePreset {
  readonly id: Exclude<CtlePresetId, 'none'>;
  readonly label: string;
  readonly source: string;
  readonly spec: ZeroPolesSpec;
  /** Exact linear DC gain when specified directly (e.g. USB 3.2 Gen 1: 0.667). */
  readonly adcLinear: number;
  /** High-frequency asymptote in dB when applicable (USB 3.2 Gen 2: +3 dB). */
  readonly aacDb?: number;
}

export interface EqualizerResponsePoint {
  readonly freqHz: number;
  readonly magDb: number;
}

export interface EqualizerFieldErrors {
  readonly zeros?: string;
  readonly poles?: string;
  readonly gainFreq?: string;
  readonly bitRate?: string;
  readonly ctle?: string;
  readonly ffe?: string;
  readonly dfe?: string;
}

export interface EqualizerComputationResult {
  readonly ok: true;
  readonly data: readonly { readonly freq: number; readonly amp: number }[];
  readonly bitRateHz: number;
  readonly bitRateSource: 'auto' | 'manual';
  readonly sampleRateHz: number;
  readonly resampled: boolean;
  readonly droppedSettlingUi: number;
  readonly lowSampleRateWarning: boolean;
  readonly response: readonly EqualizerResponsePoint[];
  readonly nyquistHz: number;
  readonly nyquistGainDb: number;
  readonly ctleSummary: string;
  readonly ffeSummary: string;
  readonly dfeSummary: string;
  readonly dfeAppliedTapsVolts?: readonly number[];
  readonly dfeTapSource?: 'manual' | 'auto-pulse' | 'auto-ls' | 'usb-gen2-ref' | 'usb-gen2-ref-auto';
  readonly ctleTracePhaseUsed?: 'complex' | 'minimum-phase' | 'zero-phase';
  readonly ctleTraceExtrapolated?: boolean;
  /** Why the output may be wrong; shown on the card. */
  readonly warnings?: readonly string[];
}

export interface EqualizerComputationFailure {
  readonly ok: false;
  readonly reason: string;
  readonly fieldErrors?: EqualizerFieldErrors;
  readonly bitRateHz?: number;
  readonly response?: readonly EqualizerResponsePoint[];
  readonly nyquistHz?: number;
  readonly nyquistGainDb?: number;
}

export type EqualizerOutcome = EqualizerComputationResult | EqualizerComputationFailure;
