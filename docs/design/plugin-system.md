# Mergen Scope plugin system — plan (draft, 2026-12-10)

Status: **device plugins are implemented**. The Simulated VNA ships built in and starts off. External device plugins can be installed from a file or bundled into a copy of the app. They run in a sandbox, with a host-managed loopback WebSocket when needed. All use the same Device panel, readouts, actions and live sweeps. Web Serial, other contribution kinds, the `text` and `section` field kinds, `shownWhen`, a reviewed plugin list and per-plugin settings remain planned. Sections 7.2 onward and 9 describe planned designs, not available API. See the [device plugin guide](../guide/writing-a-device-plugin.md) for the current authoring contract.

This document explains what a plugin can do, how it plugs in, what it can't do, and the order things get built. It is written for plugin authors (people and AI assistants) as much as for the app itself.

---

## 1. Summary

- An external **device plugin** is a single JavaScript file that adds one or more devices to Mergen Scope.
- Other planned contributions include **file parsers**, **analyses**, **exporters**, **presets**, **commands** (scripts), **modes** and **themes**.
- Install from a file in **App settings → Plugins**. Drag-and-drop and a reviewed list are future installation routes.
- Plugins work with **plain data**: traces are arrays of numbers with units. They never touch the app's internals.
- **Built-in plugins** ship with the app. **External plugins** run in a sandboxed Web Worker and can come from a local file or from a bundle inside `app.html`. All are available offline.
- The app (the **host**) provides the device connection and user interface. Plugins provide the instrument protocol and logic.
- Work split: **Alp builds the host and the API**; **Dale and Quip build plugins** on it, starting with the NanoVNA.

---

## 2. What a plugin can do

| Kind | What it does | Where the user sees it | Example |
|---|---|---|---|
| **Device** | Talks to an instrument: reads sweeps, sets sweep parameters, runs actions | **Connect** button → device panel | NanoVNA-H/H4, TinySA |
| **Parser** | Opens a file format the app doesn't know | Nowhere: the file just opens (drag-drop, Open) | A lab's custom logger format |
| **Analysis** | Computes results from traces: values, tables, derived traces, markers | Analysis card list, Results panes | Antenna bandwidth at SWR ≤ 2 |
| **Exporter** | Writes the current data to a file format | Export menu | A report format, another tool's format |
| **Preset** | A ready-made layout: panes, which traces go where, markers, with inputs | Layout menu | "Antenna check" |
| **Command** | A script: runs a workflow using the app API | Scripts menu, shortcut palette | "Compare this sweep to my reference antenna" |
| **Mode** | A simpler (or specialised) version of the app: which parts are shown, which tools, which preset, a guide form | Mode switch in the top bar | "Antenna (simple)" for beginners |
| **Theme** | Colours: neutral tint, accent, plot background, trace palette, for light and dark | Settings → Appearance | A lab's colour scheme, an e-ink friendly theme |

Only Device is implemented. Plugin-specific **settings** and **private storage** are planned.

### What a plugin cannot do

These limits keep the app stable, private and easy to change:

- No drawing its own UI. Plugins describe **forms** (section 6) and the app draws them in its own style.
- No new drawing code in v1. Plugins use the existing pane renderers (chart, table, Smith, polar, results, eye, spectrogram), but can configure them (section 7.7). Plugin-drawn panes may come much later, in a sandboxed frame.
- Themes change colours through the app's design tokens only, not arbitrary CSS (section 7.8).
- No direct access to the app's internal state, React components, the page (DOM), or other plugins.
- No access to files the user didn't open, and no reading or writing the user's disk.
- External workers have no direct network access. A device can exchange JSON with a program on `127.0.0.1` over the host-managed link opened by the user (section 5).
- No changes to data it didn't create, unless the user gives it a trace as input.
- External plugins can't open USB, serial or audio themselves; they ask the host (section 5).

---

## 3. How a plugin file looks

A plugin is one classic `.js` script which calls the global `definePlugin` once and synchronously. TypeScript authors can use the [contract types](../../src/types/plugin.ts) and emit a single classic script without `import` or `export`.

```js
// bridge-vna.plugin.js (outline)
definePlugin({
  id: 'bridge-vna',
  name: 'Bench VNA Bridge',
  version: '1.0.0',
  apiVersion: 1,
  author: 'Mergen Scope',
  description: 'Measure S-parameters with a VNA through a local WebSocket bridge.',
  contributes: {
    devices: [ /* one to eight device definitions; see section 7.1 */ ],
  },
});
```

Only `contributes.devices` is accepted. The host validates a function-free manifest before it can be saved. It includes identity, version and author details, and each device's ID, name, optional note, transport, optional panel and optional read timeout. A device ID is unique inside the file and becomes `<plugin id>/<device id>` in the app.

---

## 4. The data plugins work with

Plugins never see internal app objects. They see these plain shapes (from `src/types/plugin.ts`):

```ts
/** Real and imaginary component arrays for one S-parameter over frequency. */
interface PluginComplexArray {
  readonly re: readonly number[];
  readonly im: readonly number[];
}

/** Complex S-parameter network data returned by a device plugin. */
interface PluginNetwork {
  readonly name: string;                       // 1 to 120 characters
  readonly ports: number;                      // integer 1 to 4
  readonly z0: number;                         // reference impedance, ohms (> 0)
  readonly freqHz: readonly number[];          // strictly increasing, 2 to 20,001 points
  /** Keyed 'S11', 'S21', …; missing entries mean not measured. */
  readonly s: Readonly<Record<string, PluginComplexArray>>;
  readonly meta?: Readonly<Record<string, string | number>>;
}

/** A single reading returned by a device session. */
interface DeviceReading {
  readonly kind: 'network';
  readonly network: PluginNetwork;
}
```

A network shows up exactly like an imported Touchstone file: SWR, return loss, Smith, polar, markers and the existing analyses all work on it with no extra code.

Scalar `PluginTrace` / `'spectrum'` readings and multi-item `PluginOutput` envelopes (`traces`, `networks`, `files`) are planned for later phases when parsers and scalar instruments are added.

---

## 5. Hardware access: the host owns the connection

Browsers only let the page itself open hardware, and only after the user picks the device. So:

1. The plugin declares which transport and devices it supports (`none`, `serial` USB vendor/product IDs, or loopback `websocket`).
2. The user connects from the host. The host shows any browser device chooser, opens the link, and handles timeouts, size limits, disconnects and clean closing.
3. The plugin gets a ready-made **link** (`null`, `SerialLink`, or `MessageLink`) and only implements the instrument's protocol.

`none` and `websocket` are active. Web Serial is planned. The stored manifest fixes the WebSocket address to `ws://127.0.0.1:<defaultPort>/`, with a port from 1024 to 65535. The host opens it only when the user connects the device.

### 5.1 Transports and links (`src/types/plugin.ts`)

```ts
interface SerialDeviceMatch {
  readonly usbVendorId: number;
  readonly usbProductId?: number;
}

type DeviceTransport =
  | { readonly kind: 'none' }
  | { readonly kind: 'serial'; readonly match: readonly SerialDeviceMatch[] }
  | {
      /** Host only ever connects to the loopback address. */
      readonly kind: 'websocket';
      readonly defaultPort: number;
    };

interface SerialCommandOptions {
  readonly prompt?: string;
  readonly expectEcho?: boolean;
  readonly timeoutMs?: number;
  readonly maxLines?: number;
}

interface SerialLink {
  /** Send raw text or bytes. */
  write(data: string | Uint8Array): Promise<void>;
  /** Read one line (without the line ending). Rejects on timeout or disconnect. */
  readLine(options?: { readonly timeoutMs?: number }): Promise<string>;
  /**
   * Shell-style command: send `command\r`, wait for its echo, collect lines until
   * the prompt. Covers NanoVNA and TinySA style firmware.
   */
  command(command: string, options?: SerialCommandOptions): Promise<string[]>;
  readonly info: { readonly usbVendorId?: number; readonly usbProductId?: number };
}

interface MessageLink {
  send(message: unknown): Promise<void>;
  receive(options?: { readonly timeoutMs?: number }): Promise<unknown>;
}

type DeviceLink = null | SerialLink | MessageLink;

interface OpenedLink {
  readonly link: DeviceLink;
  close(): Promise<void>;
}
```

The host opens each transport via `openLink` and gives the runner an `OpenedLink`. On disconnect, error, failed `connect`/`identify`, or `onLost(reason)` in any active phase (including `ready`), the runner calls `session.close()` then `openedLink.close()`, at most once each with a 1.5 s timeout per step.

The WebSocket link sends and receives JSON text in order. It has a 5 s connection timeout and a 30 s default receive timeout. Each message may be at most 16 MiB of UTF-8 text; the largest valid reading (4 ports, all 16 S-parameters, 20,001 points at full precision) is about 13 MiB. Messages the plugin has not received yet are limited to 100 and to 64 MiB together (four maximum-size readings), counted as UTF-8 bytes; a bridge answers each request once, so more means the plugin stopped reading. Outgoing data the browser still holds for the bridge (`bufferedAmount`) is limited to 16 MiB. Invalid JSON, binary frames, or passing any of these limits closes the link with an error that names the limit. The host reports link loss even when the device is idle.

### 5.2 Later transports

| Transport | For | When |
|---|---|---|
| `SerialLink` | NanoVNA, TinySA, Arduino-style loggers | Phase 1 (next) |
| `ctx.audio` | Microphone / line-in as a signal source | With live audio |
| `ctx.usb`, `ctx.hid` | USB devices without a serial port | When a plugin needs one |

Web Serial, WebUSB and WebHID availability will depend on browser support when those transports are implemented.

---

## 6. Forms: how plugins get a user interface

**All plugin UI is drawn by the app.** Plugins only describe *what* to show (fields, readouts, buttons); the app decides *how*, with its own components and design rules (the design docs in `docs/design/`), in every theme and size. Plugin authors write no HTML, CSS or React, and every plugin looks native.

Host UI to design (by Alp, in the design review first, then ported):

| Piece | Used by |
|---|---|
| Connect menu + device panel (status, log, Read / Continuous) | Devices |
| Form field set: number, frequency, choice, toggle, readout, action (incl. danger confirm); text and section planned | Devices, analyses, commands, plugin settings, guide panel |
| Settings → Plugins page + install dialog (permissions, reviewed / not reviewed) | All |
| Mode switch + guide panel | Modes |
| LIVE / PAUSED badges, trace mode menu, pane live settings, Pause all | Live data |
| Large readout style for configured panes | Presets, modes |
| Scripts menu, "needs plugin X" card state | Commands, workspaces |

Plugins describe fields; the app draws them consistently with the rest of the app, in every theme, including High contrast. The field kinds extend the ones analysis cards already use.

| Field kind | Looks like | Options | Status |
|---|---|---|---|
| `number` | Number input | `unit`, `min`, `max`, `integer`; `step` is accepted but not used yet | Implemented |
| `frequency` | Number input that accepts `28.074 MHz`, `1.2G` | `min`, `max` (Hz) | Implemented |
| `choice` | Dropdown | `options` | Implemented |
| `boolean` | Toggle | — | Implemented |
| `readout` | Read-only value published by the plugin with `ctx.setReadouts`; `—` until it has one | `unit` | Implemented |
| `action` | Button handled by `session.action` | `danger: true` → the app asks for confirmation first | Implemented |
| `text` | Text input | `maxLength` | Planned |
| `section` | Heading that groups fields | — | Planned |

Every field can have `help` (a one-line explanation, shown as a tooltip). `shownWhen` (show only when another field has certain values) is planned. The manifest validator refuses planned kinds and names the field. The host validates values before the plugin sees them. Readouts and actions are never part of the settings.

**Readouts.** `ctx.setReadouts({ id: value })` sets values for the panel's `readout` fields: text up to 120 characters, a finite number, or `true`/`false`; `null` clears a value and keys left out keep theirs. One call may set up to 40 values, and every key must be a readout field of the active panel; anything else is ignored with a line in the device log. Values sent during `connect` or `identify` are kept until the panel is known. The host shows a value only when it changes, keeps readouts out of settings, validation and reads, and clears them on disconnect, error or a new connection. Readouts can change at any time, so they suit temperature, battery, calibration status, link quality or the instrument's mode. `setReadouts` is optional in the type so plugins can call `ctx.setReadouts?.(…)` and still run on Mergen Scope 0.7.0, which ignores readouts.

**Actions.** An action runs only while the device is ready (not reading, streaming or running another action), only with the visible settings after they pass validation and `check`, and with the `read` deadline. A pending check delays the action; a refused or overtaken check cancels it. Buttons are disabled with the reason while the device is busy, settings are refused or being checked, or the session has no `action` handler. When a dangerous action's confirmation closes, the host refuses it if the settings or the device state changed meanwhile. While an action runs, the panel shows *Running …* and Read and Continuous wait.

Example, a NanoVNA device panel:

```js
panel: {
  start:  { kind: 'frequency', title: 'Start', defaultValue: 1e6, min: 50e3, max: 1.5e9 },
  stop:   { kind: 'frequency', title: 'Stop',  defaultValue: 30e6, min: 50e3, max: 1.5e9 },
  points: { kind: 'choice', title: 'Points', options: ['51', '101', '201', '401'], defaultValue: '101' },
  params: { kind: 'choice', title: 'Measure', options: ['S11', 'S11 + S21'], defaultValue: 'S11' },
  model:  { kind: 'readout', title: 'Device' },
  saveCal: { kind: 'action', title: 'Save calibration to slot…', danger: true },
}
```

---

## 7. Contribution kinds in detail

### 7.1 Devices

```ts
type FormValue = number | string | boolean;
type FormValues = Readonly<Record<string, FormValue>>;
type FormSchema = Readonly<Record<string, FormField>>; // number, frequency, choice, boolean, readout, action

interface DeviceContext<Link = null | SerialLink | MessageLink> {
  readonly link: Link;                        // narrowed by transport.kind
  readonly signal: AbortSignal;               // aborted on Disconnect / timeout
  log(message: string): void;                 // goes to the device log
  onFailure?(reason: string): void;           // fatal background failure, even while idle
  setReadouts?(values: Readonly<Record<string, string | number | boolean | null>>): void; // section 6
}

interface DeviceIdentity {
  readonly model: string;
  readonly firmware?: string;
  readonly serialNumber?: string;
}

interface DeviceSession {
  /** Confirm this really is the expected instrument; show model and firmware. */
  identify(): Promise<DeviceIdentity>;
  /** Optional dynamic panel replacing the definition's panel once connected. */
  readonly panel?: FormSchema;
  /** Cross-field check after validateFormValues; returns null if valid or an error string. */
  check?(settings: FormValues): string | null | Promise<string | null>;
  /** Take one reading using validated panel settings. */
  read(settings: FormValues): Promise<DeviceReading>;
  /** Run a panel action button with validated, checked settings. Optional; without it actions stay disabled. */
  action?(id: string, settings: FormValues): Promise<void>;
  close(): Promise<void>;
}

interface DeviceDefinitionBase {
  readonly id: string;
  readonly name: string;
  readonly note?: string;
  readonly panel?: FormSchema;            // section 6
  readonly readTimeoutMs?: number;
}

type DeviceDefinition =
  | (DeviceDefinitionBase & {
      readonly transport: { readonly kind: 'none' };
      connect(ctx: DeviceContext<null>): Promise<DeviceSession>;
    })
  | (DeviceDefinitionBase & {
      readonly transport: { readonly kind: 'serial'; readonly match: readonly SerialDeviceMatch[] };
      connect(ctx: DeviceContext<SerialLink>): Promise<DeviceSession>;
    })
  | (DeviceDefinitionBase & {
      readonly transport: { readonly kind: 'websocket'; readonly defaultPort: number };
      connect(ctx: DeviceContext<MessageLink>): Promise<DeviceSession>;
    });
```

What the user gets for free from the host:

- **Read** (single) and **Continuous** buttons. In Continuous, the host calls `read()` again and again and **updates the same traces in place** (section 8). The plugin never writes a loop.
- Pause, Capture, disconnect handling, error messages, a busy state for reads and actions, and `Live`/`Paused` badges.
- Refused settings (`validateFormValues` or `session.check`) keep the connection open and preserve the last accepted settings. While an async check runs, Continuous still uses the last accepted settings, and only the latest validation result can update them. Actions never use those last accepted settings: they wait for the visible settings to pass (section 6). A check that throws or takes more than 2 s transitions to `error` and closes the session and link. Disconnect cancels in-flight checks.
- Readings go through the normal import path, so files, traces, Smith, markers and workspace saving all work. A later reading with the same port count and measured S-parameters updates the live file's network and its metadata (reference impedance, plugin `meta`, *Not measured*) in one step, without undo entries; keys the new reading no longer sends disappear. Capture copies both, and earlier captures never change.
- Built-in plugins get the same checks as external ones: panel schema, identity (model 1–120 characters, firmware and serial up to 120), reading and metadata limits.
- Errors name the step that failed (connection, identification, settings check, read, action or plugin) next to the plugin's message. The device panel's **Log** shows the plugin name, version and API version, the transport, the state, the last read time and the last 100 log lines (500 characters each), without payloads or plugin source.

The plugin's job: identify the instrument, translate panel settings into commands, parse replies into `DeviceReading`, and validate everything it receives (point counts, number formats, frequency lists unchanged during a read).

### 7.2 Parsers

```ts
interface ParserDefinition {
  id: string;
  name: string;                               // shown in import messages
  extensions: string[];                       // ['.xyz'] — a hint, not a requirement
  /** Look at the first bytes; 0 = not mine, 1 = certainly mine. Must be fast. */
  detect(head: Uint8Array, fileName: string): number;
  parse(bytes: Uint8Array, fileName: string): Promise<PluginOutput>;
}
```

The host asks plugin parsers after its own formats and before the import wizard. Size limits follow the app's existing file-size rules. Parsers must treat files as untrusted: check lengths, counts and numbers before using them.

### 7.3 Analyses

```ts
interface AnalysisDefinition {
  id: string;
  title: string;
  description: string;
  params: FormSchema;                         // the card's settings
  /** Which traces this works on; the reason is shown when it doesn't. */
  appliesTo(trace: TraceInfo): { ok: true } | { ok: false; reason: string };
  compute(input: {
    traces: PluginTrace[];
    networks: PluginNetwork[];
    markers: MarkerInfo[];
    visibleRange?: { left: number; right: number };
  }, params: FormValues): AnalysisResult;
}

interface AnalysisResult {
  values?: { label: string; value: number; unit: string }[];      // headline numbers
  table?: { columns: string[]; rows: (string | number)[][] };
  traces?: PluginTrace[];                     // derived traces, e.g. 'SWR ≤ 2 band'
  markers?: { trace: string; x: number; label?: string }[];
  notes?: string[];
}
```

Plugin analyses appear in the same card list as built-in ones and can be pinned into Results panes. On live data the host recomputes at most about once a second, or on Pause.

### 7.4 Exporters

```ts
interface ExporterDefinition {
  id: string;
  title: string;
  fileExtension: string;
  options?: FormSchema;
  export(snapshot: {
    traces: PluginTrace[];
    networks: PluginNetwork[];
    markers: MarkerInfo[];
  }, options: FormValues): { fileName: string; mimeType: string; data: Uint8Array | string };
}
```

### 7.5 Presets

Presets are **data only** (JSON); no code runs. They are the safest kind of plugin and the easiest to write.

```json
{
  "id": "antenna-check",
  "name": "Antenna check",
  "description": "SWR at your planned frequency and the frequency with the lowest SWR.",
  "inputs": {
    "planned": { "kind": "frequency", "title": "Planned frequency", "defaultValue": 28074000 }
  },
  "requires": {
    "s11": { "kind": "network", "parameter": "S11" }
  },
  "layout": {
    "grid": { "rows": 1, "cols": 2 },
    "panes": [
      { "cell": [0, 0], "type": "chart", "traces": ["s11"], "view": "swr" },
      { "cell": [0, 1], "type": "smith", "traces": ["s11"] }
    ]
  },
  "markers": [
    { "trace": "s11", "at": "min", "label": "Best match" },
    { "trace": "s11", "at": { "input": "planned" }, "snap": "nearest-sample", "label": "Planned" }
  ]
}
```

- `requires` names the traces the preset needs. When applied, the app picks matching traces, or asks the user if several match.
- `at` can be a number (Hz or s), an input, `"min"` or `"max"`.
- `"snap": "nearest-sample"` puts the marker on the nearest measured point, and the readout shows **that point's actual frequency** next to the value. Nothing interpolated is presented as measured.
- Presets use the same pane, cell and view vocabulary as saved workspaces, so anything a workspace can show, a preset can set up.

### 7.6 Commands (scripts)

```ts
interface CommandDefinition {
  id: string;
  title: string;
  description: string;
  args?: FormSchema;                          // asked for in a small form before running
  run(app: AppApi, args: FormValues): Promise<void>;
}
```

A script is a plugin that only has commands. Example, the antenna check as a script instead of a preset:

```js
export default definePlugin({
  id: 'antenna-check-script', name: 'Antenna check (script)', version: '1.0.0', apiVersion: 1,
  permissions: ['traces:read', 'panes', 'markers'],
  contributes: { commands: [{
    id: 'run', title: 'Antenna check', description: 'SWR at a planned frequency and the best match.',
    args: { planned: { kind: 'frequency', title: 'Planned frequency', defaultValue: 28.074e6 } },
    async run(app, { planned }) {
      const [s11] = await app.traces.list({ kind: 'network', parameter: 'S11' });
      if (!s11) return app.ui.notify('Open or read an S11 sweep first.', 'warning');
      const pane = await app.panes.create({ type: 'chart', traces: [s11.id], view: 'swr' });
      await app.markers.add({ trace: s11.id, at: 'min', label: 'Best match', pane });
      await app.markers.add({ trace: s11.id, at: planned, snap: 'nearest-sample', label: 'Planned', pane });
    },
  }] },
});
```

---

### 7.7 Modes and configured panes

A **mode** changes what the app shows around the panes. It is data only (JSON), like a preset. This is how a beginner-friendly app lives inside the real workspace instead of beside it.

```json
"modes": [{
  "id": "antenna-simple",
  "name": "Antenna (simple)",
  "show": {
    "sidebar": false,
    "rightPanel": false,
    "footer": false,
    "toolbar": ["markers", "zoom", "fit", "connect"]
  },
  "preset": "antenna-check",
  "guide": {
    "title": "Antenna check",
    "fields": { "planned": { "kind": "frequency", "title": "Planned frequency", "defaultValue": 28074000 } },
    "readouts": ["Best match", "Planned"]
  }
}]
```

- `show` hides app regions and limits the toolbar to the listed tool groups.
- `preset` is applied when the mode is entered.
- `guide` is a small panel with a form and live readouts bound to the preset's markers ("Planned: 1.20 : 1 at 28.074 MHz").
- **Full workspace** is always one click away in the mode switch. Modes never remove data; switching back shows everything that was there.

A **configured pane** is an existing renderer with fixed settings, used by presets and modes:

```json
{ "type": "chart", "view": "swr", "y": { "min": 1, "max": 3, "scale": "fixed" }, "readout": "large" }
```

`"readout": "large"` shows the marker values as big numbers above the plot, for reading at the antenna.

### 7.8 Themes

A theme sets the app's design tokens (the same ones the built-in tints and High contrast use), for light and dark:

```json
"themes": [{
  "id": "lab-green",
  "name": "Lab green",
  "light": { "neutralHue": 150, "neutralChroma": 1.2, "accent": "oklch(0.50 0.13 150)", "plot": "oklch(0.995 0.003 150)" },
  "dark":  { "neutralHue": 150, "neutralChroma": 1.0, "accent": "oklch(0.72 0.12 150)", "plot": "oklch(0.18 0.01 150)" },
  "tracePalette": ["#1f77b4", "#d62728", "#2ca02c", "#9467bd"]
}]
```

- Only known tokens and plain colour values are accepted; no CSS, no images, no URLs.
- The app checks text and trace contrast and warns when a theme is hard to read.
- High contrast and the colour-blind palettes stay available whatever theme is chosen.

## 8. Live data

Live behaviour is split between the trace (what the data does) and the pane (how the view reacts). Live and frozen traces can share a pane: comparing a live sweep against a stored reference is the main use, like *data vs memory* on a VNA or a frozen trace on a spectrum analyzer.

### Trace side: trace modes

Every trace that comes from a device has a **trace mode**, using spectrum analyzer terms:

| Mode | What happens on each new reading |
|---|---|
| **Live** | The data is replaced by the latest reading |
| **Average N** | Running average of the last N readings (cleans up a noisy S11) |
| **Max hold** / **Min hold** | Keeps the highest / lowest value per point (catches intermittent signals) |
| **Hold** | Frozen; new readings are ignored |

- **Capture** copies the trace's current data into a new frozen trace (`S11 · captured 14:02:31`), typically used as the reference.
- Markers stay where they are and their values update; a "min"/"max" marker re-finds its point every reading.
- **Analyses** on live data recompute at most about once a second; their card says "updates every 1 s".
- **Saving** a workspace stores the current data as ordinary data, with a note "live from NanoVNA-H".

### Pane side: live view settings

| Setting | Options |
|---|---|
| **Redraw rate** | Automatic, with a limit (charts about 5–10 per second; extra readings are skipped so the app never freezes) |
| **Y scale while live** | **Fixed** (default: the axis doesn't jump), **Follow** (rescales every reading), **Expand only** (grows, never shrinks) |
| **Pause view** | Freezes this pane's drawing while data keeps coming, to read markers calmly |
| **LIVE badge** | Shown automatically in the header while the pane shows a live trace; **PAUSED** when paused |

### Global

- One **Pause all / Resume** control in the top bar next to Connect, plus a keyboard shortcut: stops every device loop.
- Slow and fast devices get the same tools; nothing changes with device speed.
- Later: views normal panes can't draw (scrolling time view, waterfall history, persistence) for audio and scope streams.

---

## 9. The app API (for commands)

All calls are `async` (for external plugins they cross a worker boundary). Each needs the matching permission.

| Area | Calls | Permission |
|---|---|---|
| Info | `app.version`, `app.has(feature)` | — |
| Files | `files.import(files \| PluginOutput)` | `files:import` |
| Traces | `traces.list(filter?)` → `TraceInfo[]`, `traces.get(id)` → `PluginTrace`, `traces.add(trace)`, `traces.update(id, data)` and `traces.remove(id)` on own traces | `traces:read`, `traces:write` |
| Networks | `networks.list()`, `networks.get(id)` → `PluginNetwork` | `traces:read` |
| Panes | `panes.list()`, `panes.create({ type, traces, view?, title?, cell? })`, `panes.setTraces(id, traces)`, `panes.arrange({ rows, cols, merges? })`, `panes.focus(id)` | `panes` |
| Markers | `markers.list(trace?)`, `markers.add({ trace, at, snap?, label?, pane? })`, `markers.remove(id)` on own markers | `markers` |
| Analysis | `analysis.list()`, `analysis.add(toolId, { trace, params })`, `analysis.results(cardId)` | `panes` |
| Presets | `presets.apply(id, inputs)` | `panes` |
| UI | `ui.notify(text, level?)`, `ui.ask(form)` → values (a small dialog) | — |
| Storage | `storage.get(key)`, `storage.set(key, value)`: small, private to the plugin | `storage` |
| Experimental | `app.experimental.*`: things being tried out, not covered by the compatibility promise | — |

`TraceInfo` is a light description: `{ id, name, kind: 'spectrum' | 'waveform' | 'network', parameter?, domain, xUnit, yUnit, points, live, sourceFile? }`.

---

## 10. Where plugins run, and safety

| Plugin type | Runs where | Trust |
|---|---|---|
| Built-in | Main thread, inside `app.html` | Our code, reviewed and tested with the app |
| Preset (planned) | Nowhere: the app reads it like a workspace file | Data only, checked against a schema |
| External device | Classic Blob Worker created inside a hidden, sandboxed iframe | Opaque origin, no direct network, app storage, page or workspace access |

- The frame uses `sandbox="allow-scripts"` and a separate CSP of `default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:`. The worker inherits that policy. The app's host policy permits the loopback WebSocket.
- A private `MessagePort` carries typed requests with IDs and validates replies and link requests. Setup and manifest reading have bounded timeouts. Errors cross as text up to 300 characters, logs up to 500 characters, readout updates as plain data within 16 KiB (checked again by the host against the panel), and the sandbox stops after more than 2,000 messages in a second. `ctx.onFailure(reason)` ends the session like a worker failure.
- The install preview starts a temporary sandbox to read the manifest and then removes it. The saved manifest is enough to render Settings and Connect after reload. When the user connects, the host starts a new sandbox and takes transport and the initial panel from the stored manifest. Any session-supplied panel is validated separately.
- Disconnect, cancellation or failure removes the sandbox and closes the link. Plugin failure puts the device in `error` with a reason. The next Connect starts a fresh sandbox.
- **Dangerous device actions** (`danger: true`) always ask the user first.
- Built-in plugins use the **same API** as external ones, so they are the reference implementation and the API gets tested every day.

---

## 11. Installing and sharing plugins

### Where in the UI

**App settings → Plugins** lists built-in, included and installed plugins together with **Off / On** controls. Included and installed rows show author and version. Installed rows offer **Reload** and ask for confirmation before **Remove**. **Install from file…** validates a `.js` file in a temporary sandbox and asks before saving or enabling it. The question shows the plugin's name, author, version, description, what devices it adds, any local ports it can connect to, and **Not reviewed by Mergen Scope**.

After confirmation, installed devices appear in **Connect**. Built-in and included IDs are reserved. Reinstalling an existing ID asks to replace it and shows both versions. Removing or replacing an active plugin disconnects its device before the change.

**Reload** uses a remembered file handle when it can and opens a picker otherwise. It validates the file before replacing the stored record. Changes to the ID or to a device's transport or ports, including added devices, require confirmation. A successful reload shows the version, keeps the enabled choice and disconnects the active device. The user can then connect again.

Included plugins start on and remember the user's choice. Reset turns them on again, turns built-in and installed plugins off, and keeps installed files.

### Sources

- **Built-in:** listed in Settings → Plugins; can be hidden there.
- **Local file.** IndexedDB (`mergen-plugins`) holds up to 20 installed plugins of up to 1 MiB each, with their source, validated manifest, install time and optional file handle. The app revalidates stored records and skips invalid ones on load. If IndexedDB is unavailable, the current page can still install plugins and Settings identifies the session-only storage. The enable choice is stored separately in local storage. Plugin installations and choices do not go into workspace files or undo history.
- **Bundle.** `npm run bundle:plugins` validates plugins and writes their manifests and source as inert JSON into a new copy of a built `app.html`. The total UTF-8 source limit is 20 MiB, separate from the installed file limits. At startup the app validates the entries and skips invalid ones without running plugin code. Devices use the same sandbox as installed plugins. An included ID takes precedence over an installed copy in shared storage and leaves the installed record and its choice intact.
- **Planned reviewed list:** a separate repository with an `index.json` of id, name, version, apiVersion, permissions, file URL and a SHA-256 hash. Contributions would include the plugin file, documentation and tests.

### Promoting a plugin into the app

Because built-in and external plugins use the same contract, an external plugin can become built-in. Planned promotion process:

1. Its folder is copied into `src/plugins/builtin/<id>/` and its tests join the app's test suite.
2. It is reviewed like any app code (it now runs on the main thread, trusted).
3. The original authors are credited (`Co-authored-by` on the commit, and in the plugin's About).
4. Its license must allow it (Apache-2.0 like the app, or MIT/BSD).
5. Users who had the external version installed are switched to the built-in one automatically (same `id`; the newer version wins, and the installed copy is removed with a note).

### Review checklist for the reviewed list

1. Permissions are the minimum it needs.
2. All device and file input is validated (lengths, counts, number formats, timeouts).
3. No direct network access or obfuscated code. Any host-managed bridge must be declared.
4. Tests run against the fake device or sample files.
5. README explains what it does and which devices or files it supports.
6. A license that allows redistribution (Apache-2.0, like the app, or MIT/BSD).

---

## 12. Workspaces and plugins

- Device readings save as ordinary workspace data. Opening that workspace does not need the plugin or reconnect a device.
- Plugin provenance and restoring plugin analysis cards are planned.

---

## 13. Versions and compatibility

- The external device format accepts `apiVersion: 1`. A different API version is refused with **This plugin needs a newer Mergen Scope.** The plugin's separate `version` uses `x.y.z` and is shown during replacement.
- Within v1, the intended compatibility rule is additive changes only. Feature detection through `app.has` belongs to the planned command API. Until then, new context members are optional (`ctx.setReadouts?.(…)`), so a plugin can use them and still load on hosts without them.
- Manifest errors name the offending device and field, for example `Device "bench": Invalid device panel field "start": defaultValue must lie between min and max.`

---

## 14. Writing plugins with AI assistants

The plugin docs are designed so an AI assistant can write a working plugin on the first try:

- `mergen-plugin.d.ts`: every type in this document, with comments.
- A plugin guide with complete, runnable examples: a device (NanoVNA), a parser, an analysis, an exporter, a preset and two scripts.
- Clear rules: what plugins may and may not do (section 2), how to validate input, how to test with the fake device.
- A **test kit**: a fake serial port with scripted replies (generalised from the PR #21 tests), sample traces and networks, and a way to run a plugin in tests without the app.

**Success test:** an assistant given only the `.d.ts`, the guide and the test kit writes a plugin that passes review on the first try.

**Later:** AI agents controlling a running Mergen Scope (load data, set up panes, read results) through the same app API, exposed via the local bridge (for example as an MCP server), behind an explicit "allow automation" switch.

---

## 15. Roadmap and who does what

| Phase | Host (Alp) | Plugins (Dale and Quip) | Done when |
|---|---|---|---|
| **1. Contract + NanoVNA** | Plugin types (draft shared for review first), registry, Settings → Plugins, **Connect** button with device panel, forms, `ctx.serial` with host-side limits, fake serial port, Continuous with live traces in chart panes | NanoVNA-H/H4 device plugin from the PR #21 reader: S11 and S21, panel controls (start, stop, points), silent cancel, endpoint rounding fix; tests against the fake port; bench test of the prerelease | A prerelease build (`app.html` + commit) reads and controls a real NanoVNA-H on Dale's bench |
| **2. Parsers, presets, modes, themes** | Plugin parsers, preset format with inputs, snapped markers with measured-frequency readout, modes (mode switch, hidden regions, guide panel), configured panes with large readouts, theme tokens | **Antenna check** preset and **Antenna (simple)** mode; TinySA device plugin (needs hardware) | The preset answers "SWR at my frequency" and "best match" in one step |
| **3. Scripts + AI reference** | Worker runtime, full app API, Scripts menu, `mergen-plugin.d.ts`, guide, test kit; freeze `apiVersion: 1` | Quip writes plugins from the guide alone and reports what was missing | An assistant writes a working plugin from the docs only |
| **4. Browse** | Plugins repository with `index.json`, hash check, review status | First plugins in the plugins repository | A reviewed plugin installs from the list and works offline |
| **Later** | Audio transport and fast live views (waterfall, scrolling time), USB/HID, AI automation | Plugins for the instruments they use | — |

Each prerelease is shared as a build + commit for hardware testing.

---

## 16. Field requirements from Dale (PR #21)

1. **Connect** is easy to find in the main workspace; device-specific controls live behind it.
2. At the antenna, two answers fast: **SWR at the planned frequency** and **the frequency with the lowest SWR**.
3. An optional preset with both markers.
4. When the planned frequency falls between samples, show the **actual measured frequency** beside the SWR.
5. Prereleases shared as **build link + commit** for review and bench tests.

---

## 17. Questions for Dale and Quip

Concrete feedback on these would shape Phase 1–2 directly:

1. **Device panel (section 6, 7.1):** which NanoVNA controls do you actually use from a PC? Start/stop, points, S11 vs S11+S21, calibration slot recall, anything else? Should the app ever *save* a calibration, or only recall one?
2. **Continuous (section 8):** how often does your NanoVNA-H deliver a sweep at 101 points? Is updating SWR and Smith in place, with Pause and Capture, what you'd use at the antenna?
3. **Antenna check (section 7.5):** is the two-marker preset right? Would you add anything: the SWR ≤ 2 bandwidth, a band (e.g. 28.0–29.7 MHz) shown on the chart, return loss next to SWR?
4. **Second device:** after the NanoVNA, which instrument would you build a plugin for, and do you have it on your bench?
5. **API reference (section 14):** for Quip, what makes an API reference work best: full type definitions, complete examples, a rules list, a test kit? Anything that tripped Quip up in the current codebase?
6. **Contract review:** would you review the Phase 1 type draft (`types/plugin.ts`) before it lands? Feedback is most useful before `apiVersion: 1` is frozen.
7. **Mergen Scope 0.6:** how do the new pane grid (Edit layout, merged cells, Focus, Link X groups, Results panes), the eye diagram and equalizer, and the six demos (especially **VNA** and **Antenna**) work for you? What was confusing, missing or annoying?

---

## 18. Open questions (host side)

1. Do presets also add analysis cards, or only panes, traces and markers?
2. Prerelease channel for testers: a GitHub prerelease with `app.html` attached, or a preview deploy.
