import type { Trace } from './trace';
import type { Marker } from './marker';
import type { RefLine } from './ref-line';
import type { TouchstoneContext } from './analysis';
import type { PaneRenderMode } from './pane';
import type { EyeResult } from '../domain/analysis/eye/types';

/** A capability check either succeeds or explains why the operation is unavailable. */
export type Capability =
  | { readonly allowed: true }
  /** `fix` names the way out the card offers: correct the X unit, or make a spectrum with FFT. */
  | { readonly allowed: false; readonly reason: string; readonly fix?: { readonly xUnit?: boolean; readonly fft?: boolean } };

export type DataKindId = 'spectrum' | 'waveform' | 'network';

export interface DataKindDefinition {
  readonly id: DataKindId;
  readonly title: string;
  readonly description: string;
  readonly xDomain: 'frequency' | 'time';
  readonly xUnit: 'Hz' | 's';
}

export type PaneTypeId = 'chart' | 'table' | 'smith' | 'polar' | 'results' | 'eye' | 'spectrogram';
export type PaneSettingsSection = 'display' | 'grid' | 'smith' | 'table' | 'polar';

export interface PaneTypeDefinition {
  readonly id: PaneTypeId;
  readonly title: string;
  readonly description: string;
  readonly source?: 'pane' | 'analysis';
  readonly status: 'available' | 'later';
  readonly laterReason?: string;
  readonly iconKey: PaneTypeId;
  readonly settings: readonly PaneSettingsSection[];
  readonly renderMode: PaneRenderMode | null;
  readonly appliesTo: (trace: Trace) => Capability;
}

export type AnalysisToolKind = 'math' | 'measure' | 'view';

export interface AnalysisToolMetadata {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly aliases?: readonly string[];
}

export type ParameterValue = number | string | boolean;

export type ParameterField = (
  | {
      readonly kind: 'number';
      readonly title: string;
      readonly defaultValue: number;
      readonly min?: number;
      readonly max?: number;
      readonly integer?: boolean;
    }
  | {
      readonly kind: 'text';
      readonly title: string;
      readonly defaultValue: string;
    }
  | {
      readonly kind: 'boolean';
      readonly title: string;
      readonly defaultValue: boolean;
    }
  | {
      readonly kind: 'choice';
      readonly title: string;
      readonly defaultValue: string;
      readonly options: readonly string[];
      /** Accept a dynamic value that has no static menu entry. */
      readonly accepts?: (value: string) => boolean;
    })
  & {
    /** Show the field only while another (choice) parameter has one of these values, e.g. Kaiser β only for the Kaiser window. */
    readonly shownWhen?: { readonly key: string; readonly values: readonly string[] };
  };

export type ParameterSchema = Readonly<Record<string, ParameterField>>;

type ValueForField<Field extends ParameterField> =
  Field extends { readonly kind: 'number' } ? number :
  Field extends { readonly kind: 'boolean' } ? boolean :
  Field extends { readonly kind: 'choice'; readonly accepts: (value: string) => boolean } ? string :
  Field extends { readonly kind: 'choice'; readonly options: readonly (infer Option extends string)[] } ? Option :
  string;

export type ParameterValues<Schema extends ParameterSchema> = {
  readonly [Key in keyof Schema]: ValueForField<Schema[Key]>;
};

export interface ParameterValidationError {
  readonly key: string;
  readonly message: string;
}

export type ParameterValidationResult<Schema extends ParameterSchema> =
  | { readonly valid: true; readonly values: ParameterValues<Schema> }
  | { readonly valid: false; readonly errors: readonly ParameterValidationError[] };

export interface AnalysisInputs {
  readonly traces: readonly Trace[];
  /** Named traces requested for creation or live refresh. Omit for results alone. */
  readonly traceOutputKeys?: readonly string[];
  readonly markers?: readonly Marker[];
  readonly visibleRange?: { readonly left: number; readonly right: number } | null;
  /** The x range each pane shows, by pane id: lets a tool read the view of the pane that holds its source trace. */
  readonly paneRanges?: Readonly<Record<string, { readonly left: number; readonly right: number }>>;
  readonly lines?: readonly RefLine[];
  readonly lineId?: number | null;
  readonly tracePaneMap?: Readonly<Record<string, readonly string[]>>;
  readonly vis?: Readonly<Record<string, boolean>>;
  readonly touchstone?: TouchstoneContext | null;
}

export type TableCell = string | number | boolean | null;

export type OverlayShape =
  | { readonly kind: 'triangle'; readonly x: number; readonly y: number; readonly n: number }
  | { readonly kind: 'dot'; readonly x: number; readonly y: number; readonly label?: string }
  | { readonly kind: 'band'; readonly x1: number; readonly x2: number; readonly y1?: number; readonly y2?: number; readonly label?: string }
  | { readonly kind: 'tick'; readonly x: number; readonly y: number }
  /** A thin dashed horizontal line at `y` from x1 to x2 (a reference level over part of the trace). */
  | { readonly kind: 'level'; readonly x1: number; readonly x2: number; readonly y: number };

export type AnalysisOutput =
  | { readonly type: 'numbers'; readonly values: Readonly<Record<string, number>>; /** The level unit of the values, where it is not the source trace's. */ readonly unit?: string }
  /** Warn, never block: what was assumed, or why a value may be wrong. Stays with the result. */
  | { readonly type: 'warning'; readonly text: string }
  | { readonly type: 'eye'; readonly result: EyeResult }
  | {
      readonly type: 'table';
      readonly columns: readonly { readonly id: string; readonly title: string }[];
      readonly rows: readonly (readonly TableCell[])[];
    }
  | { readonly type: 'overlay'; readonly points: readonly { readonly x: number; readonly y: number }[] }
  | { readonly type: 'shapes'; readonly shapes: readonly OverlayShape[] }
  | { readonly type: 'trace'; readonly key?: string; readonly trace: Trace };

export type NamedTracePlacement = 'new-pane' | 'matching-units' | 'matching-log-y' | 'new-linked-pane';

export type AnalysisOutputDeclaration =
  | { readonly type: 'numbers'; readonly units?: Readonly<Record<string, string>> }
  | { readonly type: 'eye' }
  | { readonly type: 'table' }
  | { readonly type: 'overlay' }
  | { readonly type: 'shapes' }
  | { readonly type: 'trace'; readonly key?: never }
  | { readonly type: 'trace'; readonly key: string; readonly title: string; readonly placement: NamedTracePlacement };

/** Pure, typed contract for one analysis module; computation has no UI/store dependency. */
type OutputForDeclarations<Declarations extends readonly AnalysisOutputDeclaration[]> =
  Extract<AnalysisOutput, { readonly type: Declarations[number]['type'] | 'warning' }>;

export interface AnalysisTool<
  Schema extends ParameterSchema,
  Declarations extends readonly AnalysisOutputDeclaration[] = readonly AnalysisOutputDeclaration[],
> {
  readonly kind: AnalysisToolKind;
  readonly addable?: boolean;
  /** What the tool reads from a min-max display envelope; unset = it needs the real waveform and refuses. */
  readonly acceptsEnvelope?: 'max' | 'mid' | 'extremes' | 'pointwise';
  /** The card explains and fixes missing inputs itself (for example IP3's Auto-place markers), so the Add menu does not block it. */
  readonly cardGuidesInputs?: boolean;
  readonly parameterUnits?: Readonly<Record<string, string>>;
  /** `params` is passed when the instance is computed; the Add menu calls it without. */
  readonly appliesToInputs?: (inputs: AnalysisInputs, params?: ParameterValues<Schema>) => Capability;
  readonly meta: AnalysisToolMetadata;
  readonly params: Schema;
  readonly outputs: Declarations;
  readonly appliesTo: (trace: Trace) => Capability;
  readonly compute: (inputs: AnalysisInputs, params: ParameterValues<Schema>) => readonly OutputForDeclarations<Declarations>[];
}
