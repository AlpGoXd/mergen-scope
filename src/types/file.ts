// ============================================================================
// Mergen Scope — File / Parser Type Definitions
// ============================================================================
// Ported from: app-modules/parser-helpers.js + file-store-helpers.js shapes
// ============================================================================

import type { Trace, TraceDomain } from "./trace.ts";
import type { MixedModeConfig, TouchstoneNetwork, TouchstoneSelectionState } from "./touchstone.ts";
import type { Dataset } from "./dataset.ts";
import type { DisplayTrace } from "./display.ts";

// ---------------------------------------------------------------------------
// File classification
// ---------------------------------------------------------------------------

/** Domain classification of a file. */
export type FileDomain = "frequency" | "time" | "network" | "unknown";

/** Detected file format. */
export type FileFormat =
  | "touchstone"
  | "rs-dat"
  | "tabular"
  | "wavebin"
  | "lecroy-trc"
  | "tek-isf"
  | "tek-wfm"
  | "siglent-bin"
  | "owon-bin"
  | "wav"
  | "npy"
  | "spectre"
  | "raw-binary"
  | "binary"
  | "needs-import-wizard"
  | "needs-binary-wizard"
  | "unknown";

/** Result of classifying a file before parsing. */
export interface FileClassification {
  /** Detected signal domain. */
  readonly domain: FileDomain;

  /** Detected file format. */
  readonly format: FileFormat;

  /** Confidence of the classification (0–1). */
  readonly confidence: number;
}

// ---------------------------------------------------------------------------
// Metadata value
// ---------------------------------------------------------------------------

/** A numeric metadata value with optional unit. */
export interface MetadataValue {
  readonly value: number;
  readonly unit: string;
}

/** Metadata entries: either a numeric value with unit, or a plain string. */
export type MetadataEntry = MetadataValue | string;

/** File metadata dictionary. */
export type FileMetadata = Record<string, MetadataEntry>;

// ---------------------------------------------------------------------------
// Parsed file (output of a parser)
// ---------------------------------------------------------------------------

/** Source column for each surviving tabular display trace. */
export interface ColumnIdentity { readonly index: number; readonly header?: string }

/** Result of parsing a measurement file. */
export interface ParsedFile {
  /** Detected format string. */
  readonly format: string;

  /** Extracted metadata key-value pairs. */
  readonly meta: FileMetadata;

  /** Parsed traces. */
  readonly traces: readonly Trace[];

  /** Parsed datasets, the new canonical import representation. */
  readonly datasets?: readonly Dataset[];

  /** Display traces generated from the parsed datasets. */
  readonly displayTraces?: readonly DisplayTrace[];

  /** Actual source columns, aligned with tabular display traces. */
  readonly columnIdentities?: readonly ColumnIdentity[];

  /** Touchstone network data (only for Touchstone files). */
  readonly touchstoneNetwork?: TouchstoneNetwork;

  /** Raw text (retained for tabular files needing the import wizard). */
  readonly rawText?: string;

  /** Suggested wizard configuration (for ambiguous tabular files). */
  readonly suggestedConfig?: WizardConfig;

  /** Preview lines for the import wizard. */
  readonly previewLines?: readonly string[];

  /** Original text (for import wizard re-parse). */
  readonly text?: string;

  /** Original file name (for import wizard re-parse). */
  readonly fileName?: string;
}

// ---------------------------------------------------------------------------
// Raw file record (stored in state)
// ---------------------------------------------------------------------------

/** A file record with a unique ID, stored in application state. */
export interface RawFileRecord {
  /** Unique file ID. */
  readonly id: string | number;

  /** Original file name. */
  readonly fileName: string;

  /** Extracted metadata. */
  readonly meta: FileMetadata;

  /** Parsed traces belonging to this file. */
  readonly traces: readonly Trace[];

  /** Canonical datasets belonging to this file. */
  readonly datasets?: readonly Dataset[];

  /** Display traces derived from the datasets. */
  readonly displayTraces?: readonly DisplayTrace[];

  /** Reason a newly opened file could not be parsed. */
  readonly error?: string;

  /** Detected format. */
  readonly format?: string;

  /** Actual source columns, aligned with tabular display traces. */
  readonly columnIdentities?: readonly ColumnIdentity[];

  /** Touchstone network data (only for Touchstone files). */
  readonly touchstoneNetwork?: TouchstoneNetwork;

  /** Pane ID this file was dropped onto, if any. */
  readonly targetPaneId?: string;

  /** Actual settings used for the last completed tabular import. */
  readonly wizardConfig?: WizardConfig;
  readonly touchstoneControls?: Pick<TouchstoneSelectionState, 'activeFamily' | 'activeViewByFamily'>;
  readonly mixedModeConfig?: MixedModeConfig;
  readonly matrixOpen?: boolean;
}

// ---------------------------------------------------------------------------
// Import wizard configuration
// ---------------------------------------------------------------------------

/** One cell mapping in tabular S-parameter import mode (0-based matrix coordinates and column indices). */
export interface WizardNetworkCell {
  readonly row: number;
  readonly col: number;
  readonly first: number;
  readonly second: number;
}

/** Optional S-parameter network configuration for tabular import. */
export interface WizardNetworkConfig {
  readonly portCount: 1 | 2 | 3 | 4;
  readonly format: "RI" | "MA" | "DB";
  readonly angleUnit: "deg" | "rad";
  readonly referenceOhms: number;
  readonly cells: readonly WizardNetworkCell[];
}

/** Configuration for the tabular import wizard. */
export interface WizardConfig {
  /** Separator after the first field, or between all fields when valueDelimiter is absent. */
  readonly delimiter: string;
  readonly valueDelimiter?: "," | ";" | "\t" | " ";

  /** Split plotted frequency traces at gaps between swept bands. */
  readonly breakSweepGaps?: boolean;

  /** Number of header/skip rows before data starts. */
  readonly skipRows: number;

  /** Column index for X values. */
  readonly xCol: number;

  /** Column indices for Y values. */
  readonly yCols: readonly number[];

  /** X value multiplier (for unit conversion). */
  readonly xMult: number;

  /** Y value multiplier (for unit conversion). */
  readonly yMult: number;

  /**
   * Unit the X column is written in (e.g. "ms", "MHz"), as picked in the wizard. When set, X is
   * stored in the domain's base unit (s / Hz) after xMult. Absent in older configs: the unit is
   * then read from the column header and values are kept as written.
   */
  readonly xUnit?: string;

  /** Unit the Y columns are written in (e.g. "mV", "dBm"; "" = none). Absent: read per header. */
  readonly yUnit?: string;

  /** Detected signal domain. */
  readonly domain: TraceDomain;

  /** Classification confidence (0–1). */
  readonly confidence: number;

  /** Parsed headers. */
  readonly headers: readonly string[];

  /** Optional S-parameter network mapping (absent = scalar trace mode). */
  readonly network?: WizardNetworkConfig;
}
