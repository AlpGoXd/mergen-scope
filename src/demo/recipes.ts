import type { GridRect } from '../types/pane-grid';
import type { PaneRenderMode } from '../types/pane';
import type { ParameterValue } from '../types/registry-contract';
import type { TouchstoneFamily, TouchstoneView } from '../types/touchstone';

export type DemoId = 'vna' | 's-matrix' | 'spectrum' | 'scope' | 'antenna' | 'eye';

export interface DemoTouchstoneViewSpec {
  readonly family: TouchstoneFamily;
  /** 1-based output port (row). */
  readonly row: number;
  /** 1-based input port (col). */
  readonly col: number;
  readonly view: TouchstoneView;
}

export interface DemoFileSpec {
  /** Path relative to demo-assets/ (forward slashes). */
  readonly path: string;
  /** File name as seen by parsers and the workspace. */
  readonly fileName: string;
  /** Extra Touchstone display traces to add after opening the file. */
  readonly touchstoneViews?: readonly DemoTouchstoneViewSpec[];
}

export type TraceMatcher =
  | {
      readonly kind: 'touchstone';
      readonly fileName: string;
      readonly family?: TouchstoneFamily;
      /** 1-based output port (row). */
      readonly row: number;
      /** 1-based input port (col). */
      readonly col: number;
      readonly view?: TouchstoneView;
    }
  | {
      readonly kind: 'file-trace';
      readonly fileName: string;
      readonly index?: number;
      readonly nameIncludes?: string;
    }
  | {
      readonly kind: 'analysis-output';
      readonly cardKey: string;
    };

export interface DemoGridSpec {
  readonly cols: number;
  readonly rows: number;
  readonly merges?: readonly GridRect[];
  readonly colWeights?: readonly number[];
  readonly rowWeights?: readonly number[];
}

export interface DemoPaneSpec {
  readonly mode: PaneRenderMode;
  readonly traces?: readonly TraceMatcher[];
  /** Initial X window in the trace's X unit. */
  readonly xZoom?: { readonly left: number; readonly right: number };
  /** For mode === 'results', references DemoAnalysisSpec.key. */
  readonly resultsCardKey?: string;
  /** For mode === 'eye', references the card that owns the pane. */
  readonly eyeCardKey?: string;
}

export interface DemoAnalysisSpec {
  /** Recipe-local key used by results panes or analysis-output trace matchers. */
  readonly key: string;
  readonly toolId: string;
  readonly source: TraceMatcher;
  readonly params?: Readonly<Record<string, ParameterValue>>;
  /** True for the default math output, or a key for a named trace output. */
  readonly createOutput?: true | string;
}

export type DemoMarkerSpec =
  | {
      readonly kind: 'extrema';
      readonly trace: TraceMatcher;
      readonly which: 'max' | 'min';
    }
  | {
      readonly kind: 'ip3-auto';
      readonly trace: TraceMatcher;
    }
  | {
      readonly kind: 'harmonic';
      readonly trace: TraceMatcher;
      readonly harmonicNumbers: readonly number[];
    };

export interface DemoRecipe {
  readonly id: DemoId;
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly files: readonly DemoFileSpec[];
  readonly grid: DemoGridSpec;
  readonly panes: readonly DemoPaneSpec[];
  readonly analyses: readonly DemoAnalysisSpec[];
  readonly markers: readonly DemoMarkerSpec[];
  /** Each entry is a list of 0-based pane indices to link on X. */
  readonly linkXGroups?: readonly (readonly number[])[];
  /** 0-based active pane index (defaults to 0 = Pane 1). */
  readonly activePaneIndex?: number;
  /** Whether the Analysis panel opens with the demo (defaults to true). */
  readonly openAnalysisPanel?: boolean;
}

export const VNA_RECIPE: DemoRecipe = {
  id: 'vna',
  title: 'Filter or amplifier',
  description: 'Insertion loss, 3 dB bandwidth and match of a 1450 MHz band-pass filter, from one .s2p file.',
  tags: ['S-parameters', 'Smith chart', 'Bandwidth'],
  files: [
    {
      path: 'vna/ZX75BP-1450.s2p',
      fileName: 'ZX75BP-1450.s2p',
      touchstoneViews: [
        { family: 'S', row: 2, col: 1, view: 'dB' },
        { family: 'S', row: 1, col: 1, view: 'dB' },
      ],
    },
  ],
  grid: {
    cols: 2,
    rows: 2,
    merges: [{ c0: 0, r0: 0, c1: 1, r1: 0 }],
    rowWeights: [1.15, 1],
  },
  panes: [
    {
      mode: 'cartesian',
      traces: [{ kind: 'touchstone', fileName: 'ZX75BP-1450.s2p', family: 'S', row: 2, col: 1, view: 'dB' }],
    },
    {
      mode: 'smith',
      traces: [{ kind: 'touchstone', fileName: 'ZX75BP-1450.s2p', family: 'S', row: 1, col: 1, view: 'dB' }],
    },
    {
      mode: 'cartesian',
      traces: [{ kind: 'touchstone', fileName: 'ZX75BP-1450.s2p', family: 'S', row: 1, col: 1, view: 'dB' }],
    },
  ],
  analyses: [
    {
      key: 'bandwidth',
      toolId: 'bandwidth',
      source: { kind: 'touchstone', fileName: 'ZX75BP-1450.s2p', family: 'S', row: 2, col: 1, view: 'dB' },
      params: { drop: 3 },
    },
  ],
  markers: [
    {
      kind: 'extrema',
      trace: { kind: 'touchstone', fileName: 'ZX75BP-1450.s2p', family: 'S', row: 2, col: 1, view: 'dB' },
      which: 'max',
    },
    {
      kind: 'extrema',
      trace: { kind: 'touchstone', fileName: 'ZX75BP-1450.s2p', family: 'S', row: 1, col: 1, view: 'dB' },
      which: 'min',
    },
  ],
  linkXGroups: [[0, 1, 2]],
  activePaneIndex: 0,
  openAnalysisPanel: true,
};

const S_MATRIX_VIEWS: readonly DemoTouchstoneViewSpec[] = Array.from({ length: 16 }, (_, idx) => ({
  family: 'S',
  row: Math.floor(idx / 4) + 1,
  col: (idx % 4) + 1,
  view: 'dB',
}));

export const S_MATRIX_RECIPE: DemoRecipe = {
  id: 's-matrix',
  title: '4-port S-matrix',
  description: 'Every S-parameter of a hybrid coupler in its own pane, rows zooming together.',
  tags: ['4-port', 'S-matrix', 'Link X'],
  files: [
    {
      path: 's-matrix/hybrid_coupler.s4p',
      fileName: 'hybrid_coupler.s4p',
      touchstoneViews: S_MATRIX_VIEWS,
    },
  ],
  grid: {
    cols: 4,
    rows: 4,
  },
  panes: S_MATRIX_VIEWS.map((tv) => ({
    mode: 'cartesian',
    traces: [
      {
        kind: 'touchstone',
        fileName: 'hybrid_coupler.s4p',
        family: tv.family,
        row: tv.row,
        col: tv.col,
        view: tv.view,
      },
    ],
  })),
  analyses: [],
  markers: [],
  linkXGroups: [
    [0, 1, 2, 3],
    [4, 5, 6, 7],
    [8, 9, 10, 11],
    [12, 13, 14, 15],
  ],
  activePaneIndex: 0,
  openAnalysisPanel: true,
};

export const SPECTRUM_RECIPE: DemoRecipe = {
  id: 'spectrum',
  title: 'Spectrum analyzer',
  description: 'Two-tone IP3: the tones, the peaks and the IP3 number side by side.',
  tags: ['IP3', 'Peak table', 'Results pane'],
  files: [
    {
      path: 'spectrum/demo_cascade_ip3_-15dBm.DAT',
      fileName: 'demo_cascade_ip3_-15dBm.DAT',
    },
  ],
  grid: {
    cols: 3,
    rows: 2,
    merges: [{ c0: 0, r0: 0, c1: 1, r1: 1 }],
    colWeights: [1.2, 1.2, 1],
  },
  panes: [
    {
      mode: 'cartesian',
      traces: [{ kind: 'file-trace', fileName: 'demo_cascade_ip3_-15dBm.DAT', index: 0 }],
    },
    {
      mode: 'results',
      resultsCardKey: 'peaks',
    },
    {
      mode: 'results',
      resultsCardKey: 'ip3',
    },
  ],
  analyses: [
    {
      key: 'peaks',
      toolId: 'peak-table',
      source: { kind: 'file-trace', fileName: 'demo_cascade_ip3_-15dBm.DAT', index: 0 },
      params: { count: 5 },
    },
    {
      key: 'ip3',
      toolId: 'ip3',
      source: { kind: 'file-trace', fileName: 'demo_cascade_ip3_-15dBm.DAT', index: 0 },
    },
  ],
  markers: [
    {
      kind: 'ip3-auto',
      trace: { kind: 'file-trace', fileName: 'demo_cascade_ip3_-15dBm.DAT', index: 0 },
    },
  ],
  activePaneIndex: 0,
  openAnalysisPanel: true,
};

export const SCOPE_RECIPE: DemoRecipe = {
  id: 'scope',
  title: 'Oscilloscope',
  description: 'A 1 kHz capture with its FFT and THD, SNR and ENOB beside it.',
  tags: ['Time domain', 'FFT', 'Harmonics'],
  files: [
    {
      path: 'scope/scope_1khz_sine_100ksps.csv',
      fileName: 'scope_1khz_sine_100ksps.csv',
    },
  ],
  grid: {
    cols: 3,
    rows: 2,
    merges: [
      { c0: 0, r0: 0, c1: 2, r1: 0 },
      { c0: 0, r0: 1, c1: 1, r1: 1 },
    ],
    colWeights: [1, 1, 0.8],
    rowWeights: [1, 1.1],
  },
  panes: [
    {
      mode: 'cartesian',
      traces: [{ kind: 'file-trace', fileName: 'scope_1khz_sine_100ksps.csv', index: 0 }],
    },
    {
      mode: 'cartesian',
      traces: [{ kind: 'analysis-output', cardKey: 'fft' }],
    },
    {
      mode: 'results',
      resultsCardKey: 'harmonics',
    },
  ],
  analyses: [
    {
      key: 'fft',
      toolId: 'fft',
      source: { kind: 'file-trace', fileName: 'scope_1khz_sine_100ksps.csv', index: 0 },
      params: { window: 'blackman-harris', terms: '7', range: 'all' },
      createOutput: true,
    },
    {
      key: 'harmonics',
      toolId: 'harmonics',
      source: { kind: 'analysis-output', cardKey: 'fft' },
    },
  ],
  markers: [
    {
      kind: 'harmonic',
      trace: { kind: 'analysis-output', cardKey: 'fft' },
      harmonicNumbers: [1, 5],
    },
  ],
  activePaneIndex: 0,
  openAnalysisPanel: true,
};

export const ANTENNA_RECIPE: DemoRecipe = {
  id: 'antenna',
  title: 'Antenna',
  description: 'Radiation pattern on a polar plot next to the match over frequency.',
  tags: ['Polar', 'Far field', 'Smith chart'],
  files: [
    {
      path: 'antenna/antenna_horn.s1p',
      fileName: 'antenna_horn.s1p',
      touchstoneViews: [{ family: 'S', row: 1, col: 1, view: 'dB' }],
    },
    {
      path: 'antenna/antenna-far-field-azimuth.csv',
      fileName: 'antenna-far-field-azimuth.csv',
    },
  ],
  grid: {
    cols: 3,
    rows: 2,
    merges: [{ c0: 0, r0: 0, c1: 1, r1: 1 }],
  },
  panes: [
    {
      mode: 'polar',
      traces: [{ kind: 'file-trace', fileName: 'antenna-far-field-azimuth.csv', index: 0 }],
    },
    {
      mode: 'cartesian',
      traces: [{ kind: 'touchstone', fileName: 'antenna_horn.s1p', family: 'S', row: 1, col: 1, view: 'dB' }],
    },
    {
      mode: 'smith',
      traces: [{ kind: 'touchstone', fileName: 'antenna_horn.s1p', family: 'S', row: 1, col: 1, view: 'dB' }],
    },
  ],
  analyses: [
    {
      key: 'far-field',
      toolId: 'antenna-far-field',
      source: { kind: 'file-trace', fileName: 'antenna-far-field-azimuth.csv', index: 0 },
    },
  ],
  markers: [
    {
      kind: 'extrema',
      trace: { kind: 'touchstone', fileName: 'antenna_horn.s1p', family: 'S', row: 1, col: 1, view: 'dB' },
      which: 'min',
    },
  ],
  activePaneIndex: 0,
  openAnalysisPanel: true,
};

const eyeCapture: TraceMatcher = { kind: 'file-trace', fileName: 'prbs7_pcie_2g5.csv', index: 0 };

export const EYE_RECIPE: DemoRecipe = {
  id: 'eye',
  title: 'Serial link (eye diagram)',
  description: 'A 2.5 GT/s PRBS7 transmitter capture folded into an eye with the PCIe 1.x mask, jitter measurements and a level histogram.',
  tags: ['Eye diagram', 'PCIe mask', 'Jitter', 'Level histogram'],
  files: [{ path: 'eye/prbs7_pcie_2g5.csv', fileName: eyeCapture.fileName }],
  grid: {
    cols: 2,
    rows: 2,
    merges: [{ c0: 0, r0: 1, c1: 1, r1: 1 }],
    rowWeights: [1, 1.6],
  },
  panes: [
    { mode: 'cartesian', traces: [eyeCapture], xZoom: { left: 0, right: 4e-9 } },
    { mode: 'cartesian', traces: [{ kind: 'analysis-output', cardKey: 'eye' }] },
    { mode: 'eye', eyeCardKey: 'eye' },
  ],
  analyses: [
    {
      key: 'eye',
      toolId: 'eye-diagram',
      source: eyeCapture,
      params: { mask: 'pcie-1', maskTestPoint: 'tx', shading: 'inferno' },
      createOutput: 'level-histogram',
    },
  ],
  markers: [],
  activePaneIndex: 2,
  openAnalysisPanel: true,
};

export const DEMO_RECIPES: readonly DemoRecipe[] = [
  VNA_RECIPE,
  S_MATRIX_RECIPE,
  SPECTRUM_RECIPE,
  SCOPE_RECIPE,
  ANTENNA_RECIPE,
  EYE_RECIPE,
];

export function getDemoRecipe(id: string): DemoRecipe | undefined {
  return DEMO_RECIPES.find((recipe) => recipe.id === id);
}
