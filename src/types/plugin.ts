// ============================================================================
// Mergen Scope — Plugin Contract Types
// ============================================================================
// Public contract implemented by built-in and external plugins.
// Keep this file React-free and types-only.
// ============================================================================

/** Real and imaginary component arrays for one S-parameter over frequency. */
export interface PluginComplexArray {
  readonly re: PluginNumbers;
  readonly im: PluginNumbers;
}

/** Complex S-parameter network data exchanged with plugins. */
export interface PluginNetwork {
  /** Human-readable name for the measurement (1 to 120 characters). */
  readonly name: string;
  /** Number of network ports (1 to 16). */
  readonly ports: number;
  /** Reference impedance in ohms (positive finite number). */
  readonly z0: number;
  /** Strictly increasing non-negative frequencies in Hz (2 to 100,001 points). Points times ports squared: up to 1,000,000. */
  readonly freqHz: PluginNumbers;
  /** Keyed 'S11', 'S21', ...; with a two-digit port 'S10_1', 'S1_12'. A missing key means not measured. */
  readonly s: Readonly<Record<string, PluginComplexArray>>;
  /** Optional key-value metadata (up to 50 string or finite number entries). */
  readonly meta?: Readonly<Record<string, string | number>>;
}

/** Network passed to a plugin. Its numbers are always plain arrays. */
export interface PluginNetworkInput extends Omit<PluginNetwork, 'freqHz' | 's'> {
  readonly freqHz: readonly number[];
  readonly s: Readonly<Record<string, { readonly re: readonly number[]; readonly im: readonly number[] }>>;
}

/** Numbers in a trace or network. Typed arrays are cheaper for long readings. */
export type PluginNumbers = readonly number[] | Float32Array | Float64Array;

/** One curve over frequency (Hz) or time (seconds). */
export interface PluginTrace {
  /** Stable ID, unique within a reading. */
  readonly id: string;
  /** User-visible name, up to 120 characters. */
  readonly name: string;
  readonly domain: 'frequency' | 'time';
  /** Strictly increasing values, or a start and a positive uniform step. */
  readonly x: PluginNumbers | { readonly start: number; readonly step: number };
  /** Finite values, at least two. */
  readonly y: PluginNumbers;
  /** Unit as shown to the user, up to 20 characters. */
  readonly yUnit: string;
}

/** Trace passed to a plugin with independent, explicit Float64Array axes. */
export interface PluginTraceInput extends Omit<PluginTrace, 'x' | 'y'> {
  readonly x: Float64Array;
  readonly y: Float64Array;
}

/** What a device reads and what a parser returns. A trace reading has 1–64 curves and up to 1,000,000 points in one domain. */
export type PluginData =
  | { readonly kind: 'network'; readonly network: PluginNetwork }
  | { readonly kind: 'traces'; readonly name: string; readonly traces: readonly PluginTrace[];
      readonly meta?: Readonly<Record<string, string | number>> };

/** Data returned by a device session. */
export type DeviceReading = PluginData;

/**
 * Returned by `read` when there is nothing new to show, for example because no trigger came. The
 * last reading stays, Continuous goes on, and the device stays connected. Throw only when the
 * connection is no longer usable.
 */
export interface SkippedReading {
  readonly kind: 'skipped';
  /** Shown to the user, up to 120 characters: `No trigger`. */
  readonly reason?: string;
}

/** Second argument of `read`. */
export interface ReadOptions {
  /**
   * Aborted when the user stops this reading (Stop or Pause) and on Disconnect. Stop the instrument
   * and return or throw soon; the connection stays open. What `read` still returns is shown, and an
   * error after Stop is not a device failure. A `read` that ignores it runs to its end.
   */
  readonly signal: AbortSignal;
}

/** A single scalar value stored in a device form. */
export type FormValue = number | string | boolean;

/** Map of form field IDs to their current values. */
export type FormValues = Readonly<Record<string, FormValue>>;

/** A value shown in a `readout` field: text up to 120 characters, a finite number, or true/false. */
export type ReadoutValue = string | number | boolean;

/** Declarative field descriptor rendered by the host for a device panel. */
export type FormField = { readonly shownWhen?: FormCondition } & (
  | {
      readonly kind: 'number';
      readonly title: string;
      readonly help?: string;
      readonly defaultValue: number;
      readonly unit?: string;
      readonly min?: number;
      readonly max?: number;
      readonly step?: number;
      readonly integer?: boolean;
      /**
       * Device panels only: also show this setting on the device's time charts as a mark the user
       * can drag, at most one of each. `trigger-position` is where time zero sits in the record,
       * from 0 (left edge) to 100 (right edge) percent. `trigger-level` is a value on the Y axis,
       * in the field's `unit`, which must match the `yUnit` of the traces.
       */
      readonly marker?: 'trigger-position' | 'trigger-level';
    }
  | {
      readonly kind: 'frequency';
      readonly title: string;
      readonly help?: string;
      /** Default frequency in Hz. */
      readonly defaultValue: number;
      /** Minimum frequency in Hz. */
      readonly min?: number;
      /** Maximum frequency in Hz. */
      readonly max?: number;
    }
  | {
      readonly kind: 'choice';
      readonly title: string;
      readonly help?: string;
      readonly defaultValue: string;
      readonly options: readonly string[];
    }
  | {
      readonly kind: 'boolean';
      readonly title: string;
      readonly help?: string;
      readonly defaultValue: boolean;
    }
  | {
      /** Read-only value published by the session with `ctx.setReadouts`; never sent as a setting. */
      readonly kind: 'readout';
      readonly title: string;
      readonly help?: string;
      readonly unit?: string;
    }
  | {
      readonly kind: 'action';
      readonly title: string;
      readonly help?: string;
      /** When true, the host asks the user to confirm before running the action. */
      readonly danger?: boolean;
    }
  | {
      /** Free text. The default maximum is 120 characters. */
      readonly kind: 'text';
      readonly title: string;
      readonly help?: string;
      readonly defaultValue: string;
      readonly maxLength?: number;
    }
  | {
      /** Heading for the fields that follow. Has no settings value. */
      readonly kind: 'section';
      readonly title: string;
      readonly help?: string;
    }
);

/** Show a field while a choice or boolean in the same form has a matching value. */
export interface FormCondition {
  readonly field: string;
  readonly values: readonly (string | boolean)[];
}

/** Schema of controls, readouts, and actions for a device panel. */
export type FormSchema = Readonly<Record<string, FormField>>;

/** USB IDs of a serial device. */
export interface SerialDeviceMatch {
  readonly usbVendorId: number;
  readonly usbProductId?: number;
}

/** Transport mechanism requested by a device definition. */
export type DeviceTransport =
  | { readonly kind: 'none' }
  | {
      /** @experimental A USB serial port that the user picks when connecting. See `SerialLink`. */
      readonly kind: 'serial';
      /** Speed in bits per second (300 to 12,000,000), the same as in the instrument. */
      readonly baudRate: number;
      /** Show only these USB devices in the browser's list (1 to 16). Without it, all ports are listed. */
      readonly match?: readonly SerialDeviceMatch[];
    }
  | {
      /** Host only ever connects to the loopback address. */
      readonly kind: 'websocket';
      readonly defaultPort: number;
      /** Allow binary frames alongside JSON when the host supports them. */
      readonly binary?: boolean;
    };

/** How long a serial read waits. */
export interface SerialReadOptions {
  /** 1 to 600,000 ms. Defaults to 30 seconds. */
  readonly timeoutMs?: number;
  /** Stop waiting, for example with the signal given to `read`. */
  readonly signal?: AbortSignal;
}

/**
 * An open USB serial port. The app opens and closes it. Reads wait their turn one at a time; when one
 * fails, the bytes received so far stay for the next, so call `clear` before starting over.
 * @experimental May still change until it has been used with more instruments.
 */
export interface SerialLink {
  /** Send text (UTF-8, no line ending added) or bytes. */
  write(data: string | Uint8Array): Promise<void>;
  /** Text up to the next line feed, without the line ending. */
  readLine(options?: SerialReadOptions): Promise<string>;
  /** Text up to `text`, for example a prompt such as `'ch> '`. `text` itself is removed. */
  readUntil(text: string, options?: SerialReadOptions): Promise<string>;
  /** Exactly `length` bytes (1 to 16 MiB). */
  readBytes(length: number, options?: SerialReadOptions): Promise<Uint8Array>;
  /**
   * Throw away what the device sent, until it is quiet for `quietMs` (50 by default) or 2 seconds
   * have passed. Use it after connecting and after a stopped reading.
   */
  clear(options?: { readonly quietMs?: number }): Promise<void>;
  readonly info: { readonly usbVendorId?: number; readonly usbProductId?: number };
}

/** Host-managed bidirectional message link (e.g. loopback WebSocket bridge). */
export interface MessageLink {
  /** Send a JSON value, or a Uint8Array on a transport with binary enabled. */
  send(message: unknown): Promise<void>;
  /** Receive the next JSON value or Uint8Array in arrival order. */
  receive(options?: { readonly timeoutMs?: number }): Promise<unknown>;
}

/** Capabilities and lifetime of a plugin operation. */
export interface PluginContext {
  /** Mergen Scope version of the plugin API, in x.y.z form. Other apps report the version they support. */
  readonly appVersion: string;
  /** Returns false for unknown or unavailable capabilities. */
  has(feature: string): boolean;
  /** Aborted when the host stops waiting. */
  readonly signal: AbortSignal;
  /** Current plugin settings from the top-level `settings` schema (empty if none are declared). */
  readonly settings: FormValues;
  log(message: string): void;
  /** Report a fraction from 0 to 1, or null for indeterminate progress. */
  setProgress(fraction: number | null, text?: string): void;
}

/** Link supplied to a connection, narrowed by its transport. */
export type DeviceLink = null | SerialLink | MessageLink;

/** Host-owned transport and its cleanup action. */
export interface OpenedLink {
  readonly link: DeviceLink;
  close(): Promise<void>;
}

/** Context passed to `DeviceDefinition.connect` by the host. */
export interface DeviceContext<Link = DeviceLink> extends PluginContext {
  readonly link: Link;
  /** Report a fatal background failure to the host, even when no session call is pending. */
  onFailure(reason: string): void;
  /**
   * Publish values for the panel's `readout` fields, for example `{ temperature: 23.5 }`.
   * Keys not listed keep their value; `null` clears one. Every key must be a readout field of
   * the active panel. Values shown before the device is ready are kept until the panel is known.
   */
  setReadouts(values: Readonly<Record<string, ReadoutValue | null>>): void;
  /** Update displayed settings. Unlisted fields keep their values. */
  setSettings(values: FormValues): void;
  /** Replace the form, preserving still-valid values. */
  setPanel(panel: FormSchema): void;
  /**
   * Show the points measured so far while `read` runs, for long captures and slow sweeps. Send
   * the same shape as the finished reading, always from its first point and with at least two points.
   * The chart draws it over the previous reading with a line at the newest point. `endX` is the
   * last x of the finished reading (Hz or seconds) and keeps the axis still. The host shows at
   * most ten a second, skips the rest, and replaces them with what `read` returns.
   */
  setPartialReading(reading: DeviceReading, endX?: number): void;
}

/** Identity information reported by a connected device. */
export interface DeviceIdentity {
  readonly model: string;
  readonly firmware?: string;
  readonly serialNumber?: string;
}

/** Active connection session to a device. */
export interface DeviceSession {
  /** Confirm the connected hardware/instrument and return its identity. */
  identify(): Promise<DeviceIdentity>;
  /** Optional dynamic panel replacing the definition's panel once connected. */
  readonly panel?: FormSchema;
  /** Cross-field check called after validateFormValues. Returns null if valid, or an error string. */
  check?(settings: FormValues): string | null | Promise<string | null>;
  /** Take a single reading using the validated panel settings, or return a `SkippedReading`. */
  read(settings: FormValues, options: ReadOptions): Promise<DeviceReading | SkippedReading>;
  /**
   * Optional handler for `action` buttons defined in the panel. The host calls it only with
   * settings that passed validation and `check`, never during a read or another action, and
   * with the same deadline as `read`. Without it, action buttons stay disabled.
   */
  action?(id: string, settings: FormValues): Promise<void>;
  /** Close the session and release any device resources. */
  close(): Promise<void>;
}

interface DeviceDefinitionBase {
  readonly id: string;
  readonly name: string;
  readonly note?: string;
  readonly panel?: FormSchema;
  /** Deadline in milliseconds for reads and actions (1,000 to 600,000). Defaults to 30 seconds. */
  readonly readTimeoutMs?: number;
}

/** Discriminated on `transport.kind` so `ctx.link` is narrowed in `connect(ctx)` without casts. */
export type DeviceDefinition =
  | (DeviceDefinitionBase & {
      readonly transport: { readonly kind: 'none' };
      connect(ctx: DeviceContext<null>): Promise<DeviceSession>;
    })
  | (DeviceDefinitionBase & {
      readonly transport: Extract<DeviceTransport, { readonly kind: 'serial' }>;
      connect(ctx: DeviceContext<SerialLink>): Promise<DeviceSession>;
    })
  | (DeviceDefinitionBase & {
      readonly transport: Extract<DeviceTransport, { readonly kind: 'websocket' }>;
      connect(ctx: DeviceContext<MessageLink>): Promise<DeviceSession>;
    });

/** File name and at most the first 64 KiB for format detection. */
export interface ParserDetectInput {
  readonly fileName: string;
  readonly head: Uint8Array;
}

/** File name and complete bytes, up to 100 MiB. */
export interface ParserInput {
  readonly fileName: string;
  readonly bytes: Uint8Array;
}

/** Recognises and imports a file format. */
export interface ParserDefinition {
  readonly id: string;
  readonly name: string;
  /** One to sixteen file extensions beginning with a dot. */
  readonly extensions: readonly string[];
  /** Optionally inspect the file header before parsing. The deadline is 2 seconds. */
  detect?(input: ParserDetectInput, ctx: PluginContext): boolean | Promise<boolean>;
  /** Parse the complete file within 60 seconds. */
  parse(input: ParserInput, ctx: PluginContext): PluginData | Promise<PluginData>;
}

/** Declares an analysis card and computes its results. */
export interface AnalysisDefinition {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly accepts: readonly ('spectrum' | 'waveform' | 'network')[];
  /** Request a second trace of an accepted kind. */
  readonly secondTrace?: { readonly title: string };
  /** Settings fields. Readouts and actions require a device panel. */
  readonly params?: FormSchema;
  /** Compute a result within 10 seconds. */
  compute(input: AnalysisInput, params: FormValues, ctx: PluginContext): AnalysisResult | Promise<AnalysisResult>;
}

/** Snapshot of the source trace and its analysis context. */
export interface AnalysisInput {
  readonly trace: PluginTraceInput;
  readonly secondTrace?: PluginTraceInput;
  /** Complete source network and the displayed parameter, when available. */
  readonly network?: PluginNetworkInput;
  readonly parameter?: string;
  readonly markers: readonly { readonly x: number; readonly y: number; readonly label?: string }[];
  readonly visibleRange?: { readonly start: number; readonly stop: number };
}

/** Values are plain text and numbers. Marks and bands refer to the source x-axis. */
export interface AnalysisResult {
  /** Up to 40 scalar readouts. */
  readonly values?: readonly { readonly label: string; readonly value: number | string; readonly unit?: string }[];
  /** At most 20 columns and 1,000 rows. */
  readonly table?: { readonly columns: readonly string[]; readonly rows: readonly (readonly (string | number)[])[] };
  /** Up to 50 points marked on the source trace. */
  readonly marks?: readonly { readonly x: number; readonly label?: string }[];
  /** Up to 20 shaded ranges on the source axis. */
  readonly bands?: readonly { readonly from: number; readonly to: number; readonly label?: string }[];
  /** Up to 20 pass, fail or unknown results. */
  readonly checks?: readonly { readonly label: string; readonly status: 'pass' | 'fail' | 'unknown'; readonly detail?: string }[];
  /** Up to eight new curves the user can add as ordinary data. */
  readonly traces?: readonly PluginTrace[];
  /** Up to 500 characters. */
  readonly note?: string;
}

/** Adds a file export format to the target pane. */
export interface ExporterDefinition {
  readonly id: string;
  readonly title: string;
  /** The download extension, including its leading dot. */
  readonly fileExtension: string;
  /** Settings fields. Readouts and actions require a device panel. */
  readonly options?: FormSchema;
  /** Produce a download within 60 seconds. */
  export(input: ExportInput, options: FormValues, ctx: PluginContext): ExportResult | Promise<ExportResult>;
}

/** Snapshot of the pane and the source networks for its visible traces. */
export interface ExportInput {
  readonly name: string;
  readonly traces: readonly PluginTraceInput[];
  readonly networks: readonly PluginNetworkInput[];
}

/** Download content (up to 64 MiB) and an optional base file name. */
export interface ExportResult {
  readonly data: string | Uint8Array;
  readonly fileName?: string;
}

/** A named slot resolved against traces already available in the workspace. */
export type PresetTrace =
  | { readonly kind: 'network'; readonly parameter: string }
  | { readonly kind: 'spectrum' | 'waveform' };

export interface PresetPane {
  /** Number of rows and columns occupied from cell. Defaults to [1, 1]. */
  readonly span?: readonly [number, number];
  /** Zero-based row and column. */
  readonly cell: readonly [number, number];
  readonly type: 'chart' | 'table' | 'smith' | 'smith-inverted' | 'polar';
  readonly traces: readonly string[];
  readonly view?: 'swr';
  readonly y?: { readonly min: number; readonly max: number; readonly scale: 'fixed' };
}

export interface PresetMarker {
  readonly trace: string;
  readonly at: number | 'min' | 'max' | { readonly input: string };
  readonly snap?: 'nearest-sample';
  readonly label: string;
}

export interface PresetDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly inputs?: FormSchema;
  readonly requires: Readonly<Record<string, PresetTrace>>;
  readonly layout: {
    readonly grid: { readonly rows: number; readonly cols: number };
    readonly panes: readonly PresetPane[];
  };
  readonly markers?: readonly PresetMarker[];
  /** Analysis cards of the same plugin, each opened on a slot's trace. A mode shows their checks in its guide. */
  readonly analyses?: readonly PresetAnalysis[];
}

export interface PresetAnalysis {
  /** ID of an analysis in the same plugin. */
  readonly analysis: string;
  /** A slot named in requires. */
  readonly trace: string;
}

export type ModeToolbarGroup = 'markers' | 'search' | 'pane' | 'zoom' | 'fit' | 'connect';

export interface ModeDefinition {
  readonly id: string;
  readonly name: string;
  readonly show: {
    readonly sidebar: boolean;
    readonly rightPanel: boolean;
    readonly footer: boolean;
    readonly toolbar: readonly ModeToolbarGroup[];
  };
  /** ID of a preset in the same plugin. */
  readonly preset: string;
  readonly guide: {
    readonly title: string;
    /** If omitted, show every input from the preset. */
    readonly fields?: FormSchema;
    readonly readouts: readonly string[];
  };
}

/** Capabilities contributed by a plugin. */
export interface PluginContributions {
  readonly devices?: readonly DeviceDefinition[];
  readonly parsers?: readonly ParserDefinition[];
  readonly analyses?: readonly AnalysisDefinition[];
  readonly exporters?: readonly ExporterDefinition[];
  readonly presets?: readonly PresetDefinition[];
  readonly modes?: readonly ModeDefinition[];
}

/** Top-level plugin manifest and contribution entry point. */
export interface PluginDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly apiVersion: 1;
  /**
   * Earliest Mergen Scope version whose plugin API this plugin needs, in x.y.z form. Other apps that
   * run these plugins compare it with the Mergen Scope version they support, not with their own.
   */
  readonly minAppVersion?: string;
  readonly author: string;
  readonly description: string;
  /** Optional plugin-wide settings shown under Plugins → Settings… and passed as `ctx.settings`. */
  readonly settings?: FormSchema;
  readonly contributes: PluginContributions;
}

/** Declarative subset of an external device, validated before installation. */
export interface PluginManifestDevice extends DeviceDefinitionBase {
  readonly transport: DeviceTransport;
}

/** Parser declaration with an optional detection capability flag. */
export interface PluginManifestParser extends Omit<ParserDefinition, 'detect' | 'parse'> {
  readonly detect?: boolean;
}

/** Data-only analysis declaration. */
export type PluginManifestAnalysis = Omit<AnalysisDefinition, 'compute'>;

/** Data-only exporter declaration. */
export type PluginManifestExporter = Omit<ExporterDefinition, 'export'>;

/** Function-free declarations available without running plugin code. */
export interface PluginManifestContributions {
  readonly devices?: readonly PluginManifestDevice[];
  readonly parsers?: readonly PluginManifestParser[];
  readonly analyses?: readonly PluginManifestAnalysis[];
  readonly exporters?: readonly PluginManifestExporter[];
  readonly presets?: readonly PresetDefinition[];
  readonly modes?: readonly ModeDefinition[];
}

/** Data-only copy of the supported external plugin declaration. */
export interface PluginManifest extends Omit<PluginDefinition, 'contributes'> {
  readonly contributes: PluginManifestContributions;
}

/** External source and its validated declarations. */
export interface PluginSource {
  readonly source: string;
  readonly manifest: PluginManifest;
}

/** Read-only portion of the native picker API, including Chromium's permission methods. */
export interface PluginFileHandle extends FileSystemFileHandle {
  queryPermission?(descriptor: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(descriptor: { mode: 'read' }): Promise<PermissionState>;
}

/** Installed sources have a storage key and may remember the file they came from. */
export interface InstalledPluginRecord extends PluginSource {
  readonly id: string;
  readonly installedAt: number;
  readonly fileHandle?: PluginFileHandle;
}
