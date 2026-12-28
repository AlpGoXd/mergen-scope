# Plugin reference for AI assistants

## For people

Give this file to your AI assistant with what you want to build: a device plugin (simulated, USB serial or through a local WebSocket bridge), a file parser, an analysis card, or an exporter.
Ask the assistant to save its answer as `<name>.plugin.js`.
Install it in **App settings → Plugins → Install from file…** and use **Reload** while you edit it.
Paste this raw link into a chat: https://raw.githubusercontent.com/AlpGoXd/mergen-scope/main/docs/guide/plugin-reference-for-ai.md

Browse the [Mergen Scope plugin store](https://github.com/AlpGoXd/mergen-plugins#plugins) for ready-to-install plugins.

## Which kind do I need?

| What you want to add | Plugin kind (`contributes.<kind>`) | Example to start from |
| --- | --- | --- |
| Live or simulated instrument | `devices` | [`bridge-vna.plugin.js`](https://github.com/AlpGoXd/mergen-scope/blob/main/tests/fixtures/plugins/bridge-vna.plugin.js), [`simulated-spectrum-analyzer.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/simulated-spectrum-analyzer/simulated-spectrum-analyzer.plugin.js), [`simulated-oscilloscope.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/simulated-oscilloscope/simulated-oscilloscope.plugin.js) |
| Custom file format to open | `parsers` | [`vcd-import.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/vcd-import/vcd-import.plugin.js) |
| Calculation, check or overlay on traces | `analyses` | [`gain-phase.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/gain-phase/gain-phase.plugin.js), [`antenna-check.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/antenna-check/antenna-check.plugin.js) |
| Custom download / report format | `exporters` | [`matlab-export.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/matlab-export/matlab-export.plugin.js) |
| Set up panes and markers or simplify the workspace | `presets`, `modes` | [Antenna check template](#preset-and-mode) |

### What is not a plugin kind yet

**Scripts (commands), themes and `permissions`** are reserved for future support. Use the documented contribution kinds only.

## Instructions for the AI

Produce one classic `.js` plugin file. For a physical instrument, also produce one small companion bridge program if needed. Do not use `import` or `export`; call the global `definePlugin(definition)` once, synchronously, at top level, and set `apiVersion: 1`. External plugins run in an isolated Web Worker with no direct network, DOM, page, storage or file access. A WebSocket device uses only the host-provided `ctx.link`, which connects solely to `ws://127.0.0.1:<defaultPort>/`. Never try to bypass these boundaries.

Before writing code, ask for missing details rather than guessing:
- **Device:** transport (`none` or `websocket`), bridge port and binary mode, frequency/time range, point count, S-parameters or trace units, and the instrument protocol. Never invent undocumented commands.
- **Parser:** file extension(s), sample header/bytes, domain (`time` or `frequency`), units and column layout.
- **Analysis:** accepted trace kinds (`spectrum`, `waveform`, `network`), formula and edge cases. Never invent or extrapolate values outside the measured range; label interpolated values and use check status `'unknown'` when data does not cover a limit.
- **Exporter:** target file extension, layout and options.

## How it works

1. The host runs external plugins inside a sandboxed Web Worker. It never runs plugin code on the main thread.
2. All UI is declarative (`FormSchema`). The app draws forms in every theme and validates values before passing them to the plugin.
3. **Devices** appear under **Connect** in the top bar and open in the left panel's **Device** section. Lifecycle: `connect(ctx)` → `identify()` → `check(settings)` → **Read** / **Continuous** (`read(settings)`) or panel buttons (`action(id, settings)`) → `close()`. A device returns a `network` or `traces` (`frequency` or `time`) reading. It can update readouts with `ctx.setReadouts({ id: value })`, adjust settings with `ctx.setSettings(values)`, replace its panel with `ctx.setPanel(schema)`, report progress with `ctx.setProgress(fraction, text)`, show the points measured so far during a long `read` with `ctx.setPartialReading(reading, endX)` (same shape as the finished reading, from its first point, at least two points; `read` still returns the finished reading), and report fatal background errors with `ctx.onFailure(reason)`. `read` may also return `{ kind: 'skipped', reason: 'No trigger' }` when there is nothing new; an error thrown by `read` ends the connection. Its second argument `{ signal }` is aborted when the user presses **Stop** or **Pause**. An async `check` can run while a `read` is waiting, so never let both use `ctx.link` at the same time.
4. **Parsers** run automatically from **Open** (`Ctrl+O`) or drag-and-drop after built-in formats, for enabled parsers whose `extensions` match (in install order), before the import wizard. Optional `detect({ fileName, head }, ctx)` inspects up to 64 KiB; `parse({ fileName, bytes }, ctx)` returns `PluginData` (`network` or `traces`).
5. **Analyses** appear in **+ Add analysis** with the plugin name as a caption. `compute(input, params, ctx)` returns values, a table, marks, shaded bands, pass/fail/unknown checks, derived traces (added via **Add traces**), and a note. On live sources the card samples at most once a second (**Updates every 1 s**).
6. **Exporters** appear under **Export… → Plugin formats** and export **This pane** (visible traces and their source networks), with **No preview for plugin formats** until the user clicks **Save <ext>**. `export(input, options, ctx)` returns `{ data, fileName? }`.
7. **Plugin settings & remembered values:** a plugin may declare top-level `settings?: FormSchema` next to `contributes` (same field kinds as analysis/exporter forms — no `readout`, `action` or `marker`). Users edit them from **⋯ → Settings…** (or right-click) in **Plugins** or **App settings → Plugins**. Code contributions receive the current saved values as read-only `ctx.settings`. Any preset input, analysis parameter, device panel field or exporter option in the same plugin with the same key and field kind starts from the setting's value (when valid for that field) and is not remembered separately. Non-linked device panel values and exporter options are remembered across reloads in browser storage; saved values that no longer validate are dropped silently, and removing the plugin deletes both its settings and remembered values (reloading keeps them). Changes to plugin settings apply to the next connect, read of defaults, analysis run or export.

Implemented form field kinds: `number` (with `step`), `frequency`, `choice`, `boolean`, `text`, `section`, plus `readout` and `action` (device panels only). Give every field and action a one-line `help` (up to 200 characters): it is the explanation shown on hover. Any field may set `shownWhen: { field, values }` targeting an unconditional `choice` or `boolean` field in the same form.

## Contract types

These public declarations match `src/types/plugin.ts` (verified by unit tests). `serial` transport and `SerialLink` are **experimental**: they work, but may still change.

```ts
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

/** Register a plugin once, synchronously, at top level of a classic .js file. */
declare function definePlugin(definition: PluginDefinition): void;
```

## Limits

| Area | Limit or rule |
| --- | --- |
| Plugin source | 1 MiB (UTF-8) per installed plugin; up to 20 installed plugins. Bundled source total: 20 MiB. |
| Contributions | At least 1 entry total. Up to 8 `devices`, 8 `parsers`, 16 `analyses`, 8 `exporters`, 8 `presets` and 8 `modes`. |
| Features (`ctx.has`) | `traces`, `readouts`, `settings`, `panel`, `progress`, `binary-messages`, `parsers`, `analyses`, `exporters`, `partial-readings`, `trigger-markers`, `skipped-readings`, `stop-reading`, `serial`, `presets`, `modes`. Unknown names return `false`. |
| IDs | Plugin and contribution IDs: `/^[a-z0-9][a-z0-9-]{0,63}$/` (unique per list). Field IDs: `/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/` (`__proto__`, `constructor`, `prototype`, `_form` reserved). Trace IDs: `/^[a-zA-Z0-9_-]{1,40}$/` (unique per reading/result). |
| Text | Plugin/device/parser name, analysis/secondTrace/exporter/field title: 1–60 chars (nonblank). Author: 1–80. Device note: up to 80. Plugin/analysis description: 1–200. Field `help`: up to 200. Version and `minAppVersion`: `x.y.z` (digits, up to 64 chars). Number/readout `unit`: up to 40. Trace `yUnit`: up to 20. |
| Forms | At most 40 fields. `readout` and `action` are device-panel only. `step` is positive finite and `number` only. `choice` has 1–100 distinct options (1–120 chars each) containing `defaultValue`. `text.maxLength` is integer 1–500 (default 120). `shownWhen` lists 1–100 matching values for an unconditional `choice` or `boolean` in the same form. |
| Plugin settings | Top-level `settings?: FormSchema` follows the same rules as analysis/exporter forms (at most 40 fields; no `readout`, `action` or `marker`). Saved per plugin ID in `localStorage` together with remembered device panel and exporter option values (never in workspace files or undo history). Removing a plugin deletes its settings and remembered values; reloading keeps them. |
| Device updates | `ctx.setReadouts(values)`: up to 40 keys (each a `readout` field), text up to 120 chars, finite number, boolean or `null` (16 KiB wire budget). `ctx.setSettings`: up to 40 keys, strings up to 500 chars (48 KiB wire budget). `ctx.setPanel`: up to 2 MiB wire budget. Settings/panel updates are rate-limited (100 ms interval, short burst) and ignored during `check`. |
| Trigger marks | `marker: 'trigger-position'` (percent of the record, `min`/`max` within 0–100) or `marker: 'trigger-level'` (`unit` must equal the traces' `yUnit`) on a `number` field of a device panel; at most one of each. The user can then drag it on the device's time charts. Older versions ignore it. |
| Partial readings | `ctx.setPartialReading(reading, endX?)` only while `read` runs: same limits and shape as the finished reading, from its first point. At most 10 a second are shown; the first refused one is logged. |
| Skipping & stopping | `read` returns a reading or `{ kind: 'skipped', reason? }` (`reason` up to 120 chars; the last data stays and Continuous goes on). `read(settings, { signal })`: `signal` aborts on **Stop**, **Pause** and Disconnect. After Stop the session stays open: return or throw soon, and make sure a late reply cannot be taken for the next one (for example by numbering requests). |
| USB serial | `serial` with integer `baudRate` 300–12,000,000 and optional `match` (1–16 of `{ usbVendorId, usbProductId? }`, 0–65535). 8 data bits, 1 stop bit, no parity. Reads: 30 s default, `timeoutMs` 1–600,000; one at a time; up to 16 MiB each. `clear({ quietMs })`: 1–2,000 ms, 50 by default, 2 s in total. More than 8 MiB unread is dropped, and the next read says so. |
| Transport & WebSocket | `none`, `serial` or `websocket` (integer `defaultPort` 1024–65535, optional `binary?: boolean`). Loopback `ws://127.0.0.1:<port>/` only; 5 s open timeout; 30 s default `receive` timeout (caller `timeoutMs` integer 1–600,000 ms); 16 MiB max message (UTF-8 JSON or `Uint8Array`); one JSON message holds up to 700,000 values and about 8 million text characters, so send more as binary; 100 messages / 64 MiB unread queue; 16 MiB send buffer. |
| Identity | `model` 1–120 chars (nonblank); optional `firmware` and `serialNumber` up to 120 chars. |
| Network data | `kind: 'network'`; `name` 1–120 chars (nonblank); `ports` integer 1–16; `z0` positive finite; `freqHz` 2–100,001 finite, non-negative, strictly increasing, as a plain array, `Float64Array` or `Float32Array` (`re` and `im` too); points × `ports`² up to 1,000,000 (for example 62,500 points for 4 ports, 3,906 for 16), also when few S-parameters are measured; at least 1 key within `ports` with finite `re`/`im` matching `freqHz.length`. Keys are `S<row><col>` (`S11`, `S21`); when either port has two digits write `_` between them (`S10_1`, `S1_12`), and only then; optional `meta` up to 50 entries (key 1–120 chars, string up to 500 chars or finite number). |
| Trace data | `kind: 'traces'`; `name` 1–120 chars (nonblank); 1–64 traces in one domain (`'frequency'` or `'time'`); at least 2 points each; at most 1,000,000 points total; finite `y`; strictly increasing `x` or uniform `{ start, step }` with positive finite `step`; optional `meta` (same limits as network). |
| Parsers | 1–16 distinct extensions of up to 32 characters, each made of one or more parts matching `/\.[a-z0-9][a-z0-9_-]{0,19}/i` (for example `.log` or `.a.xyz`); a multi-part extension must match the whole end of the file name. `detect`: up to 64 KiB `head`, 2 s deadline, must return boolean. `parse`: up to 100 MiB `bytes`, 60 s deadline. |
| Analyses | `accepts`: 1–3 distinct values from `'spectrum'`, `'waveform'`, `'network'`. `compute`: 10 s deadline; 150 ms edit settle; 1 s live sampling; up to 64 plugin cards per workspace. `AnalysisResult`: 40 `values`, 20 × 1,000 `table`, 50 `marks`, 20 `bands` (`from <= to`), 20 `checks` (`pass`/`fail`/`unknown`), 8 `traces` (1,000,000 points total), 500-char `note`. Labels, units, headings and check details: up to 120 chars; text values and table cells: up to 500 chars. Saved workspace results cap at 256 KiB JSON (result traces omitted above 16,384 points). |
| Exporters | `fileExtension` matches `/^\.[a-z0-9][a-z0-9_-]{0,19}$/i` and excludes executable/web extensions (`.exe`, `.bat`, `.cmd`, `.ps1`, `.js`, `.mjs`, `.sh`, `.html`, `.svg`, `.xml`, etc.). `export`: 60 s deadline; `data` string or `Uint8Array` up to 64 MiB (UTF-8 for strings); sanitized base `fileName` up to 120 chars. |
| Deadlines & traffic | Manifest: 5 s. Device `connect`/`identify`: 30 s; `check`: 2 s; `read`/`action`: `readTimeoutMs` (default 30 s, 1,000–600,000 ms); `close`: 1 s. Up to 4 concurrent non-device workers (analysis worker stays warm 30 s). Progress: `fraction` in `[0, 1]` or `null`, text up to 120 chars, at most once per 100 ms. Errors truncated at 300 chars, logs at 500 chars. At most 2,000 worker messages/s, 16 pending link requests, 128 pending host calls. |

## Templates

### Simulated device (traces, conditional field, readout and action)

```js
/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
definePlugin({
  id: 'example-sim-device', name: 'Example simulated device', version: '1.0.0',
  apiVersion: 1, author: 'Example', description: 'Synthetic waveform with readout and conditional field.',
  contributes: { devices: [{
    id: 'sim-scope', name: 'Simulated scope', transport: { kind: 'none' },
    panel: {
      acquisition: { kind: 'section', title: 'Acquisition' },
      sampleRate: { kind: 'frequency', title: 'Sample rate', defaultValue: 100e3, min: 1e3, max: 10e6 },
      points: { kind: 'number', title: 'Points', defaultValue: 200, min: 2, max: 100_000, integer: true, step: 50 },
      waveform: { kind: 'choice', title: 'Waveform', defaultValue: 'Sine', options: ['Sine', 'Square'] },
      duty: { kind: 'number', title: 'Duty cycle', unit: '%', defaultValue: 50, min: 10, max: 90, step: 5,
        shownWhen: { field: 'waveform', values: ['Square'] } },
      sweeps: { kind: 'readout', title: 'Sweeps' },
      reset: { kind: 'action', title: 'Reset counter' },
    },
    /** @param {DeviceContext<null>} ctx @returns {Promise<DeviceSession>} */
    async connect(ctx) {
      let sweeps = 0;
      const publish = () => ctx.setReadouts({ sweeps });
      return {
        async identify() { publish(); return { model: 'Synthetic scope', firmware: '1.0' }; },
        async action(id) { if (id === 'reset') { sweeps = 0; publish(); } },
        async read(settings) {
          ctx.signal.throwIfAborted();
          const n = Number(settings.points);
          const fs = Number(settings.sampleRate);
          const duty = Number(settings.duty) / 100;
          const y = new Float32Array(n);
          for (let i = 0; i < n; i += 1) {
            const phase = ((i * 1000) / fs) % 1;
            y[i] = settings.waveform === 'Square' ? (phase < duty ? 1 : -1) : Math.sin(2 * Math.PI * phase);
          }
          sweeps += 1;
          publish();
          return { kind: 'traces', name: 'Synthetic scope',
            traces: [{ id: 'ch1', name: 'Channel 1', domain: 'time', x: { start: 0, step: 1 / fs }, y, yUnit: 'V' }] };
        },
        async close() {},
      };
    },
  }] },
});
```

### Device with averaging and max/min hold

Averaging and hold work with today's device API by keeping sweep state inside the session and returning the live curve alongside the processed curve as a second trace.

- **Maths rule:** average power in **linear units (mW)**, never in dB (`pMw = 10 ** (dBm / 10)`), then convert the mean back to dBm (`10 * Math.log10(meanMw)`). For Max hold and Min hold, compare point by point (`Math.max` / `Math.min`).
- **State reset:** clear the accumulated sweeps whenever `start`, `stop`, `points`, `level` or any other setting that changes the axis, level or mode changes, and when the user clicks **Restart**.

```js
/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
definePlugin({
  id: 'example-average-hold', name: 'Example average and hold', version: '1.0.0',
  apiVersion: 1, author: 'Example', description: 'Live sweep with linear-power averaging and point-by-point hold.',
  contributes: { devices: [{
    id: 'avg-hold', name: 'Spectrum (average & hold)', transport: { kind: 'none' },
    panel: {
      start: { kind: 'frequency', title: 'Start', defaultValue: 50e6, min: 0, max: 6e9 },
      stop: { kind: 'frequency', title: 'Stop', defaultValue: 150e6, min: 0, max: 6e9 },
      points: { kind: 'number', title: 'Points', defaultValue: 101, min: 2, max: 100_000, integer: true, step: 10 },
      level: { kind: 'number', title: 'Signal level', unit: 'dBm', defaultValue: -20, min: -100, max: 0, step: 5 },
      traceMode: { kind: 'choice', title: 'Trace mode', defaultValue: 'Live', options: ['Live', 'Average', 'Max hold', 'Min hold'] },
      count: { kind: 'number', title: 'Sweeps to average', defaultValue: 4, min: 2, max: 100, integer: true, step: 1,
        shownWhen: { field: 'traceMode', values: ['Average'] } },
      sweeps: { kind: 'readout', title: 'Sweeps' },
      restart: { kind: 'action', title: 'Restart' },
    },
    /** @param {DeviceContext<null>} ctx @returns {Promise<DeviceSession>} */
    async connect(ctx) {
      let readSeq = 0;
      let stateKey = '';
      /** @type {Float64Array[]} */
      let linearWindow = [];
      /** @type {Float64Array | null} */
      let held = null;
      let accumulated = 0;
      const publish = () => ctx.setReadouts({ sweeps: accumulated });
      const resetState = () => { linearWindow = []; held = null; accumulated = 0; publish(); };

      return {
        async identify() { publish(); return { model: 'Average & Hold Demo', firmware: '1.0' }; },
        check(settings) {
          return Number(settings.stop) > Number(settings.start) ? null : 'Stop must be above Start.';
        },
        async action(id) {
          ctx.signal.throwIfAborted();
          if (id === 'restart') resetState();
        },
        async read(settings) {
          ctx.signal.throwIfAborted();
          const start = Number(settings.start);
          const stop = Number(settings.stop);
          const points = Number(settings.points);
          const level = Number(settings.level);
          const mode = String(settings.traceMode);
          const count = Number(settings.count);
          if (stop <= start) throw new Error('Stop must be above Start.');

          const nextKey = `${start}|${stop}|${points}|${level}|${mode}|${mode === 'Average' ? count : 0}`;
          if (nextKey !== stateKey) {
            stateKey = nextKey;
            resetState();
          }

          const step = (stop - start) / (points - 1);
          const center = 0.5 * (start + stop);
          const span = stop - start;
          const jitter = [0, 10, -10][readSeq % 3] ?? 0;
          readSeq += 1;

          const live = new Float32Array(points);
          for (let i = 0; i < points; i += 1) {
            const f = start + i * step;
            live[i] = level + jitter - 20 * ((f - center) / span) ** 2;
          }

          const x = { start, step };
          /** @type {PluginTrace[]} */
          const traces = [{ id: 'live', name: 'Live', domain: 'frequency', x, y: live, yUnit: 'dBm' }];

          if (mode === 'Average') {
            const linear = new Float64Array(points);
            for (let i = 0; i < points; i += 1) linear[i] = 10 ** ((live[i] ?? -200) / 10);
            linearWindow.push(linear);
            if (linearWindow.length > count) linearWindow.shift();
            accumulated = linearWindow.length;
            const avgDbm = new Float32Array(points);
            for (let i = 0; i < points; i += 1) {
              let sumMw = 0;
              for (const frame of linearWindow) sumMw += frame[i] ?? 0;
              avgDbm[i] = 10 * Math.log10(sumMw / accumulated);
            }
            traces.push({ id: 'average', name: `Average (${accumulated})`, domain: 'frequency', x, y: avgDbm, yUnit: 'dBm' });
          } else if (mode === 'Max hold' || mode === 'Min hold') {
            const takeMax = mode === 'Max hold';
            if (!held) {
              held = Float64Array.from(live);
            } else {
              for (let i = 0; i < points; i += 1) {
                const a = held[i] ?? 0;
                const b = live[i] ?? 0;
                held[i] = takeMax ? Math.max(a, b) : Math.min(a, b);
              }
            }
            accumulated += 1;
            traces.push({ id: takeMax ? 'max-hold' : 'min-hold', name: mode, domain: 'frequency', x, y: Float32Array.from(held), yUnit: 'dBm' });
          } else {
            accumulated += 1;
          }

          publish();
          return { kind: 'traces', name: 'Average & Hold', traces };
        },
        async close() {},
      };
    },
  }] },
});
```

### USB serial instruments such as an ESP32 or a NanoVNA

Use `transport: { kind: 'serial', baudRate: 115200 }` (**experimental**: it may still change). When the user connects the device, the browser shows its list of ports; the app opens the chosen one and gives you `ctx.link`. Nothing has to run beside the browser. It works in Chrome, Edge and Firefox on a computer.

- Add `match: [{ usbVendorId: 0x303a }]` only if you know the USB IDs. A wrong one hides the instrument from the list.
- The host draws a **Baud rate** selector automatically in every serial device card (and its error card), defaulting to `transport.baudRate` and remembered per device — plugins do not need to declare a baud rate setting or panel field.
- `await link.clear()` first in `identify`: many boards print text when the port opens. Then ask who is there, and throw if the answer is not the expected instrument.
- `write` adds no line ending. Send exactly what the instrument expects (`\n`, `\r` or `\r\n`).
- Text answers: `readLine()`, or `readUntil('ch> ')` for a prompt without a line ending. Binary answers: `readBytes(n)`.
- Pass the `signal` from `read` to each serial read. When it aborts, tell the instrument to stop, and call `clear()` before the next request, so an old answer is not taken for a new one.
- One serial read at a time. Set `timeoutMs` to what the instrument needs.

[`esp32-voltage.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/esp32-voltage/esp32-voltage.plugin.js) shows how a plugin talks to an ESP32 over USB serial.

```js
/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
definePlugin({
  id: 'example-serial', name: 'Example serial meter', version: '1.0.0',
  apiVersion: 1, author: 'Example', description: 'Reads comma-separated volts from a serial instrument.',
  contributes: { devices: [{
    id: 'meter', name: 'Serial meter', transport: { kind: 'serial', baudRate: 115200 },
    /** @param {DeviceContext<SerialLink>} ctx @returns {Promise<DeviceSession>} */
    async connect({ link }) {
      return {
        async identify() {
          await link.clear();
          await link.write('*IDN?\n');
          const model = (await link.readLine({ timeoutMs: 2000 })).trim();
          if (!model) throw new Error('The instrument did not say what it is.');
          return { model: model.slice(0, 120) };
        },
        async read(_settings, { signal }) {
          await link.clear();
          await link.write('READ?\n');
          const y = (await link.readLine({ timeoutMs: 5000, signal })).split(',').map(Number);
          if (y.length < 2 || !y.every(Number.isFinite)) throw new Error('The instrument sent invalid numbers.');
          return { kind: 'traces', name: 'Serial meter', traces: [{
            id: 'v', name: 'Voltage', domain: 'time', x: { start: 0, step: 0.001 }, y, yUnit: 'V',
          }] };
        },
        async close() {},
      };
    },
  }] },
});
```

Do **not** invent instrument commands, framing or firmware quirks, and do **not** claim hardware was tested. Ask the user for the protocol documentation first. For an instrument the browser cannot reach (GPIB, LAN, a vendor driver), write a small local bridge program and use a `websocket` device instead:

### WebSocket device and Python bridge

Add `binary: true` to `transport` when sending or receiving `Uint8Array` frames alongside JSON. For Python, install `websockets>=14.0` (`python -m pip install "websockets>=14.0"`). Bind only to `127.0.0.1` and allowlist explicit origins; `null` does not identify Mergen Scope and should not be allowed when sensitive control is exposed.

```js
/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
definePlugin({
  id: 'example-bridge', name: 'Example bridge device', version: '1.0.0',
  apiVersion: 1, author: 'Example', description: 'A local JSON bridge device.',
  contributes: { devices: [{
    id: 'vna-bridge', name: 'VNA bridge', transport: { kind: 'websocket', defaultPort: 8765 },
    panel: { points: { kind: 'number', title: 'Points', defaultValue: 101, min: 2, max: 20001, integer: true } },
    /** @param {DeviceContext<MessageLink>} ctx @returns {Promise<DeviceSession>} */
    async connect(ctx) {
      /** @param {string} op @param {Record<string, unknown>} extra */
      async function request(op, extra = {}) {
        await ctx.link.send({ op, ...extra });
        const reply = /** @type {Record<string, unknown>} */ (await ctx.link.receive({ timeoutMs: 10000 }));
        if (!reply || reply.op !== op || reply.ok !== true) {
          throw new Error(typeof reply?.error === 'string' ? reply.error : `Bridge ${op} failed.`);
        }
        return reply;
      }
      return {
        async identify() {
          const r = await request('identify');
          return { model: typeof r.model === 'string' && r.model.trim() ? r.model : 'Bridge instrument' };
        },
        async read(settings) {
          ctx.signal.throwIfAborted();
          const n = Number(settings.points);
          const r = await request('read', { points: n });
          const freqHz = /** @type {number[]} */ (r.freqHz);
          const re = /** @type {number[]} */ (r.re);
          const im = /** @type {number[]} */ (r.im);
          if (!Array.isArray(freqHz) || !Array.isArray(re) || !Array.isArray(im)
            || freqHz.length !== n || re.length !== n || im.length !== n) {
            throw new Error('Bridge returned arrays with the wrong length.');
          }
          return { kind: 'network', network: { name: 'Bridge sweep', ports: 1, z0: 50, freqHz, s: { S11: { re, im } } } };
        },
        async close() { await request('close'); },
      };
    },
  }] },
});
```

```python
import asyncio, json
from websockets.asyncio.server import serve

ALLOWED_ORIGINS = {'https://mergenscope.com', 'http://localhost:5173'}

async def handle(websocket):
    async for raw in websocket:
        req = None
        try:
            req = json.loads(raw)
            op = req.get('op')
            if op == 'identify':
                res = {'op': op, 'ok': True, 'model': 'Replace with instrument identity'}
            elif op == 'read':
                points = req.get('points')
                if not isinstance(points, int) or not 2 <= points <= 20001:
                    raise ValueError('points must be from 2 to 20001')
                freq = [1e6 + i * 1e6 / (points - 1) for i in range(points)]
                res = {'op': op, 'ok': True, 'freqHz': freq, 're': [0.1] * points, 'im': [0.0] * points}
            elif op == 'close':
                res = {'op': op, 'ok': True}
            else:
                raise ValueError('unsupported operation')
        except (ValueError, TypeError, json.JSONDecodeError) as error:
            res = {'op': req.get('op') if isinstance(req, dict) else None, 'ok': False, 'error': str(error)[:200]}
        await websocket.send(json.dumps(res, allow_nan=False))

async def main():
    async with serve(handle, '127.0.0.1', 8765, origins=list(ALLOWED_ORIGINS), max_size=16 * 1024 * 1024):
        await asyncio.Future()

asyncio.run(main())
```

### File parser

```js
/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
definePlugin({
  id: 'example-parser', name: 'Example parser', version: '1.0.0',
  apiVersion: 1, author: 'Example', description: 'Reads two-column .mlog files.',
  contributes: { parsers: [{
    id: 'mlog', name: 'Bench log (.mlog)', extensions: ['.mlog'],
    detect(input, ctx) {
      ctx.signal.throwIfAborted();
      const first = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(input.head).split(/\r?\n/, 1)[0];
      return first?.trim() === '# MERGEN-LOG v1';
    },
    parse(input, ctx) {
      ctx.signal.throwIfAborted();
      const rows = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input.bytes)
        .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
      if (rows.length < 2) throw new Error('Expected at least two data rows.');
      const x = new Float64Array(rows.length);
      const y = new Float64Array(rows.length);
      for (let i = 0; i < rows.length; i += 1) {
        // Number('') is 0, so treat a blank cell as missing data.
        const [a = NaN, b = NaN] = (rows[i] ?? '').split(',').map(cell => cell.trim() ? Number(cell) : NaN);
        if (!Number.isFinite(a) || !Number.isFinite(b) || (i > 0 && a <= (x[i - 1] ?? -Infinity))) {
          throw new Error(`Invalid row ${i + 1}.`);
        }
        x[i] = a; y[i] = b;
      }
      return { kind: 'traces', name: input.fileName.slice(0, 120),
        traces: [{ id: 'ch1', name: 'Channel 1', domain: 'time', x, y, yUnit: 'V' }] };
    },
  }] },
});
```

### Analysis

```js
/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
definePlugin({
  id: 'example-analysis', name: 'Example analysis', version: '1.0.0',
  apiVersion: 1, author: 'Example', description: 'Checks whether peak level stays below a limit.',
  contributes: { analyses: [{
    id: 'peak-limit', title: 'Peak limit check', description: 'Find peak Y and compare against a limit.',
    accepts: ['spectrum', 'waveform'],
    params: { maxY: { kind: 'number', title: 'Maximum', defaultValue: -10, step: 1 } },
    compute(input, params, ctx) {
      ctx.signal.throwIfAborted();
      const { x, y, yUnit } = input.trace;
      let peakIdx = 0;
      for (let i = 1; i < y.length; i += 1) if ((y[i] ?? -Infinity) > (y[peakIdx] ?? -Infinity)) peakIdx = i;
      const peakX = x[peakIdx] ?? 0;
      const peakY = y[peakIdx] ?? 0;
      const limit = Number(params.maxY);
      return {
        values: [{ label: 'Peak', value: peakY, unit: yUnit }, { label: 'At', value: peakX, unit: input.trace.domain === 'time' ? 's' : 'Hz' }],
        marks: [{ x: peakX, label: 'Peak' }],
        checks: [{ label: `Peak ≤ ${limit} ${yUnit}`.trim(), status: peakY <= limit ? 'pass' : 'fail' }],
      };
    },
  }] },
});
```

### Exporter

```js
/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
definePlugin({
  id: 'example-exporter', name: 'Example exporter', version: '1.0.0',
  apiVersion: 1, author: 'Example', description: 'Exports trace samples as TSV.',
  contributes: { exporters: [{
    id: 'tsv', title: 'Tab-separated values (.tsv)', fileExtension: '.tsv',
    options: { header: { kind: 'boolean', title: 'Include header', defaultValue: true } },
    export(input, options, ctx) {
      ctx.signal.throwIfAborted();
      if (input.traces.length === 0) throw new Error('No visible traces to export.');
      const lines = options.header ? ['trace\tx\ty\tunit'] : [];
      for (const trace of input.traces) {
        for (let i = 0; i < trace.x.length; i += 1) {
          lines.push(`${trace.name}\t${trace.x[i]}\t${trace.y[i]}\t${trace.yUnit}`);
        }
      }
      return { data: `${lines.join('\n')}\n`, fileName: input.name };
    },
  }] },
});
```

### Preset and mode

Keep both contributions JSON-compatible. A preset uses numbered grid cells starting at `[0, 0]`, names required trace slots and assigns them to panes. An optional `span: [rows, columns]` has two positive integers and starts at the pane's cell. Spans must stay inside the grid and must not overlap. Marker positions can use a number, an input reference, `'min'` or `'max'`. A mode must name a preset in its own plugin, and each guide readout must match a label in that preset's markers. A preset may open up to 4 analysis cards of its own plugin with `analyses: [{ analysis, trace }]`, where `trace` is a slot in `requires`. A mode draws their marks and bands and shows their `checks` in its guide.

Save this template as `antenna-check.plugin.js` and adjust the reference path to point to your local copy of `mergen-plugin.d.ts`.

```js
/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check

definePlugin({
  id: 'antenna-check',
  minAppVersion: '0.8.0',
  name: 'Antenna check',
  version: '1.0.0',
  apiVersion: 1,
  author: 'Mergen Scope',
  description: 'Compare the lowest SWR with the SWR at your planned frequency.',
  contributes: {
    presets: [{
      id: 'antenna-check',
      name: 'Antenna check',
      description: 'Show SWR, a Smith chart and S11 in dB, with markers for best match and your planned frequency.',
      inputs: {
        planned: { kind: 'frequency', title: 'Planned frequency', defaultValue: 28_074_000 },
      },
      requires: { s11: { kind: 'network', parameter: 'S11' } },
      layout: {
        grid: { rows: 2, cols: 2 },
        panes: [
          { cell: [0, 0], type: 'chart', traces: ['s11'], view: 'swr' },
          { cell: [0, 1], type: 'smith', traces: ['s11'] },
          { cell: [1, 0], span: [1, 2], type: 'chart', traces: ['s11'] },
        ],
      },
      markers: [
        { trace: 's11', at: 'min', label: 'Best match' },
        { trace: 's11', at: { input: 'planned' }, snap: 'nearest-sample', label: 'Planned' },
      ],
    }],
    modes: [{
      id: 'antenna-simple',
      name: 'Antenna (simple)',
      show: { sidebar: false, rightPanel: false, footer: false, toolbar: ['markers', 'zoom', 'fit', 'connect'] },
      preset: 'antenna-check',
      guide: { title: 'Antenna check', readouts: ['Best match', 'Planned'] },
    }],
  },
});
```

Validate the declaration with `node plugin-sdk/test-kit.mjs antenna-check.plugin.js`. In the app, install the example and choose **Presets & modes**. An applied preset edits the workspace. An active mode shows its own panes and automatically binds opened, dropped or live data. The newest source wins when several match until the user selects one in the guide.

## Errors you may see

| Error text | Fix |
| --- | --- |
| `Plugin must call definePlugin exactly once, synchronously.` | Call the global once at file top level, outside timers or promises. |
| `This plugin needs a newer Mergen Scope.` | Set `apiVersion: 1`. |
| `This plugin needs Mergen Scope <x.y.z> or newer.` | Everything in this file works from `0.7.0`, except presets and modes, which need `0.8.0`. Lower `minAppVersion` or guard newer calls with `ctx.has(...)`. |
| `Plugin permissions are not supported yet.` | Remove the `permissions` property. |
| `Could not open the port. Close other programs that use it…` | Close the Arduino Serial Monitor, a terminal or another tab that has the port open. |
| `The device did not answer within <ms> ms.` | Check `baudRate`, the line ending you send and the socket the cable is in; call `clear()` before asking. |
| `Another serial read is still waiting…` | Await each serial read before starting the next. |
| `Invalid <form> field "<field>": <reason>` | Fix the field schema; the reason names the exact rule. |
| `Binary WebSocket messages require binary: true in the transport.` | Add `binary: true` to the WebSocket transport, or send JSON. |
| `Nothing answered on 127.0.0.1:<port>…` / `The connection to 127.0.0.1:<port> was lost.` | Start the local bridge on the declared port and verify its `Origin` allowlist. |
| `More than 64 MiB of WebSocket messages were waiting…` | Call `ctx.link.receive()` for every bridge message. |
| `All traces must share one frequency or time domain.` | Return one domain per reading or parse result. |
| `Trace values must be finite and x must increase.` | Filter/validate samples and ensure strictly increasing X values. |
| `Read failed` and the device is disconnected | `read` threw. Return `{ kind: 'skipped', reason }` for a missing trigger or an empty buffer; throw only when the connection is unusable. |
| `Port count must be an integer from 1 to 16.` / `S-parameter key '<key>' is not valid…` | Set integer `ports` 1–16 and use only keys within that port count; two-digit ports need `_`, such as `S10_1`. |
| `File extension "<ext>" is not allowed.` | Choose a non-executable data extension such as `.csv`, `.tsv`, `.txt`, `.json`. |
| `.json files are Mergen Scope workspaces, so a parser cannot open them.` | Use another extension, such as `.log` or `.dat`. |
| `Export data exceeds 64 MiB.` | Reduce precision or split exported output under 64 MiB (UTF-8 / bytes). |
| `Plugin <operation> timed out after <ms> ms.` | Stay within the operation's deadline and check `ctx.signal.throwIfAborted()`. |
| `Plugin sent more than 2000 messages in one second.` | Reduce log, readout and link message frequency. |

## Test and ship

Check types against `plugin-sdk/mergen-plugin.d.ts`, then validate and exercise your plugin in Node 20+ with `plugin-sdk/test-kit.mjs`:

```sh
node plugin-sdk/test-kit.mjs my.plugin.js
```

Then run each function from a small script. Every function takes the plugin's file path (not the loaded manifest) and throws an `Error` with the app's own message when something is refused:

```js
import * as kit from './plugin-sdk/test-kit.mjs';

// Device. For a WebSocket device add { link: kit.createFakeLink([{ expect: { op: 'read' }, reply: { … } }]) },
// for a serial device { serial: kit.createFakeSerial((text) => (text === 'id\n' ? 'METER 1.0\n' : undefined)) }.
const device = await kit.connectDevice('my.plugin.js');
device.updateSettings({ points: 101 });
const reading = await device.read(); // or { kind: 'skipped', reason }; device.stop() stops a running read
console.log(device.readouts, device.progress, device.logs);
await device.close();

// Parser: { detected, data }.
const parsed = await kit.runParser('my.plugin.js', { fileName: 'run.log', bytes: 'text or a Uint8Array' });

// Analysis: input, then params, then options. Kinds: 'spectrum', 'waveform', 'network'. Returns { result }.
const analysed = await kit.runAnalysis('my.plugin.js', kit.sampleAnalysisInput('spectrum'), { limit: 3 });

// Exporter: input, then its options, then run options. Returns { result: { data }, fileName }.
const exported = await kit.runExporter('my.plugin.js', kit.sampleExportInput(), { header: true });

// Cancel: pass a signal in the last argument; the call must reject.
await kit.runExporter('my.plugin.js', kit.sampleExportInput(), {}, { signal: AbortSignal.abort() }).catch(error => console.log(error.message));
```

With several devices, parsers, analyses or exporters in one file, name one with `{ deviceId }`, `{ parserId }`, `{ analysisId }` or `{ exporterId }`.

> **Security note:** `plugin-sdk/test-kit.mjs` executes plugin code in Node using `node:vm`, which is **not a security boundary**. Never run untrusted plugins with it.

Install the `.plugin.js` file in **App settings → Plugins → Install from file…** and iterate with **Reload**. To include plugins in a built copy of `app.html`, run `npm run build` and `npm run bundle:plugins -- dist/app.html output.html my.plugin.js`.

Append `--mode <modeId>` to start in a mode from the bundled plugins. The ID must match exactly one mode. Append `--full-workspace` to let users leave the startup mode.

## Checklist for the AI

- [ ] One classic `.js` file, no `import`/`export`, one synchronous `definePlugin` call, `apiVersion: 1`.
- [ ] Asked for missing protocol, format, math or export details rather than inventing them.
- [ ] Validated all external bytes, strings, lengths, numbers and bridge replies; checked `ctx.signal.throwIfAborted()`.
- [ ] Never invented or extrapolated values outside the measured range; labelled interpolated edges and used `'unknown'` when data does not cover a limit.
- [ ] Handled every `action` field in `session.action`; returned `{ kind: 'skipped' }` instead of throwing when the instrument just has no new data; stopped a slow `read` when its `signal` aborts.
- [ ] WebSocket bridge binds only to `127.0.0.1`, allowlists explicit origins and validates incoming commands.
- [ ] Verified manifest and behaviour with `plugin-sdk/test-kit.mjs` (or gave exact steps to run it).
