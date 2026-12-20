# Mergen Scope plugin system — plan (draft, 2026-12-10)

Status: **core engine, Settings → Plugins toggle, Connect menu, Device panel, live indicators, and non-jumping live Y axis built (Simulated VNA only, off by default)**. The plugin contract (`src/types/plugin.ts`), reading and form validation (`src/domain/plugin-reading.ts`, `src/domain/plugin-form.ts`), live workspace engine (`updateNetworkFile`, `liveFileIds`), device runner (`src/domain/device-runner.ts`), plugin registry (`src/plugins/registry.ts`), `PluginProvider` (`src/stores/plugin-store.tsx`), `DeviceProvider` (`src/stores/device-store.tsx`), UI (`SettingsSheet` Plugins section, `ConnectMenu`, `DeviceSection`, `PluginForm`), live badges/Y-range (`live-traces.ts`, `unmeasured.ts`, `live-y-range.ts`), and built-in **Simulated VNA** (`src/plugins/builtin/simulated-vna.ts`) exist. The NanoVNA-H plugin, Web Serial/WebSocket transports, external/worker plugins, installing from a file or list, and per-plugin settings remain planned.

This document explains what a plugin can do, how it plugs in, what it can't do, and the order things get built. It is written for plugin authors (people and AI assistants) as much as for the app itself.

---

## 1. Summary

- A **plugin** is a single JavaScript file (or a JSON file, for presets) that adds things to Mergen Scope.
- It can add eight kinds of things: **devices**, **file parsers**, **analyses**, **exporters**, **presets**, **commands** (scripts), **modes** (simpler or specialised versions of the app) and **themes**. One plugin can add any mix of them.
- Plugins can be installed from Settings → Plugins, by dragging the file onto the app, or from a reviewed list. A good plugin can later be promoted into the app itself.
- Plugins work with **plain data**: traces are arrays of numbers with units. They never touch the app's internals.
- **Built-in plugins** ship inside `app.html` and work offline (the NanoVNA first). **External plugins** are installed from a file or from a reviewed plugin list, and run sandboxed in a Web Worker.
- The app (the **host**) provides access to hardware (USB serial, audio, …) and the user interface. Plugins provide the **protocol** and the **logic**.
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

A plugin may also have **settings** (a small form in Settings → Plugins) and **small private storage** (for example a remembered reference value).

### What a plugin cannot do

These limits keep the app stable, private and easy to change:

- No drawing its own UI. Plugins describe **forms** (section 6) and the app draws them in its own style.
- No new drawing code in v1. Plugins use the existing pane renderers (chart, table, Smith, polar, results, eye, spectrogram), but can configure them (section 7.7). Plugin-drawn panes may come much later, in a sandboxed frame.
- Themes change colours through the app's design tokens only, not arbitrary CSS (section 7.8).
- No direct access to the app's internal state, React components, the page (DOM), or other plugins.
- No access to files the user didn't open, and no reading or writing the user's disk.
- No network access (planned rule, see open questions). Measurement data never leaves the browser, as today.
- No changes to data it didn't create, unless the user gives it a trace as input.
- External plugins can't open USB, serial or audio themselves; they ask the host (section 5).

---

## 3. How a plugin file looks

A plugin is one ES module whose default export is a plugin definition:

```js
// nanovna.plugin.js
export default definePlugin({
  id: 'nanovna',                     // unique, kebab-case, never changes
  name: 'NanoVNA-H / H4',
  version: '1.0.0',                  // the plugin's own version (semver)
  apiVersion: 1,                     // the plugin API it was written for
  minAppVersion: '0.7.0',
  author: 'Dale and Quip',
  description: 'Read and control NanoVNA-H and H4 sweeps over USB.',
  license: 'Apache-2.0',
  permissions: ['serial'],           // shown to the user on install
  contributes: {
    devices: [ /* section 7.1 */ ],
    presets: [ /* section 7.5 */ ],
  },
});
```

TypeScript authors write against `mergen-plugin.d.ts` and compile to a single `.js` file. Presets can also be standalone `.json` files (section 7.5).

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

Currently only `transport: { kind: 'none' }` is active; `'serial'` and `'websocket'` reject until their browser/bridge transports are wired.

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

The runner opens each transport via `openLink(transport, onLost)` returning an `OpenedLink`. On disconnect, error, failed `connect`/`identify`, or `onLost(reason)` in any active phase (including `ready`), the runner closes `session.close()` then `openedLink.close()` at most once each with a 1.5 s timeout per step. The host enforces hard limits whatever the plugin asks for (reply size, line length, ASCII-only for text commands, total time), using the careful checks from the PR #21 reader.

### 5.2 Later transports

| Transport | For | When |
|---|---|---|
| `SerialLink` | NanoVNA, TinySA, Arduino-style loggers | Phase 1 (next) |
| `ctx.audio` | Microphone / line-in as a signal source | With live audio |
| `ctx.usb`, `ctx.hid` | USB devices without a serial port | When a plugin needs one |
| `MessageLink` (`websocket`) | LAN / VISA / SCPI bench instruments through a small helper app on the PC (`ws://localhost`, loopback only) | Contract defined; bridge planned |

Web Serial, WebUSB and WebHID work in desktop Chrome and Edge. In other browsers the Connect menu explains that and offers file import instead.

---

## 6. Forms: how plugins get a user interface

**All plugin UI is drawn by the app.** Plugins only describe *what* to show (fields, readouts, buttons); the app decides *how*, with its own components and design rules (the design docs in `docs/design/`), in every theme and size. Plugin authors write no HTML, CSS or React, and every plugin looks native.

Host UI to design (by Alp, in the design review first, then ported):

| Piece | Used by |
|---|---|
| Connect menu + device panel (status, log, Read / Continuous) | Devices |
| Form field set: number, frequency, choice, toggle, text, readout, action (incl. danger confirm), section | Devices, analyses, commands, plugin settings, guide panel |
| Settings → Plugins page + install dialog (permissions, reviewed / not reviewed) | All |
| Mode switch + guide panel | Modes |
| LIVE / PAUSED badges, trace mode menu, pane live settings, Pause all | Live data |
| Large readout style for configured panes | Presets, modes |
| Scripts menu, "needs plugin X" card state | Commands, workspaces |

Plugins describe fields; the app draws them consistently with the rest of the app, in every theme, including High contrast. The field kinds extend the ones analysis cards already use.

| Field kind | Looks like | Options |
|---|---|---|
| `number` | Number input | `unit`, `min`, `max`, `step`, `integer` |
| `frequency` | Number input that accepts `28.074 MHz`, `1.2G` | `min`, `max` (Hz) |
| `choice` | Dropdown or segmented control | `options` |
| `boolean` | Toggle | — |
| `text` | Text input | `maxLength` |
| `readout` | Read-only value, updated by the plugin | `unit` |
| `action` | Button | `danger: true` → the app asks for confirmation first |
| `section` | Heading that groups fields | — |

Every field can have `shownWhen` (show only when another field has certain values) and `help` (a one-line explanation). The host validates values before the plugin sees them.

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
  /** Optional synchronous cross-field check called after validateFormValues; returns null if valid or an error string. */
  check?(settings: FormValues): string | null;
  /** Take one reading using validated panel settings. */
  read(settings: FormValues): Promise<DeviceReading>;
  /** Run a panel action button. Optional. */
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
- Pause, Capture, disconnect handling, error messages, a busy state, and `Live`/`Paused` badges.
- Refused settings (`validateFormValues` or `session.check`) keep the connection open and preserve the last accepted settings (`readOnce`/`start` stay in `ready` with the reason; `updateSettings` ignores refused updates during a continuous run). Exceptions from `check`, `read`, `action`, or timeouts transition to `error` and close the session and link.
- Readings go through the normal import path, so files, traces, Smith, markers and workspace saving all work.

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
| Preset (JSON) | Nowhere: the app reads it like a workspace file | Data only, checked against a schema |
| External | Its own Web Worker | Sandboxed: no page access, talks only through the API and its permissions |

- **Permissions** are shown before install and can be reviewed in Settings → Plugins.
- **Timeouts and limits:** a plugin call that hangs or crashes is stopped; the plugin is disabled with a message, and the rest of the app keeps working. Output sizes follow the app's existing point limits.
- **Ownership:** a plugin can change or remove only traces, markers and panes it created.
- **Dangerous device actions** (`danger: true`) always ask the user first.
- Built-in plugins use the **same API** as external ones, so they are the reference implementation and the API gets tested every day.

---

## 11. Installing and sharing plugins

### Where in the UI

**Settings → Plugins** is the one place to manage plugins. Today it lists built-in plugins with **Off / On** (saved in browser storage; Simulated VNA starts off), while installing from a file, browsing a plugin list, and per-plugin settings remain planned:

```
Settings → Plugins
  Built-in
    [on ] NanoVNA-H / H4        Device                         ⚙
    [off] TinySA                Device                         ⚙
  Installed
    [on ] Antenna check         Preset + Mode · Dale · v1.0    ⚙  ⋯ (update, remove)
    [on ] Lab green             Theme · v1.0                   ⋯
  [ Browse plugins… ]  [ Install from file… ]
```

Three ways to install, all ending in the same **install dialog**:

1. **Install from file…** in Settings → Plugins.
2. **Drag a plugin file onto the app.** The app recognises a plugin (`.js` with a plugin definition, or a `.json` preset/mode/theme) and opens the install dialog instead of importing it as data.
3. **Browse plugins…**: the reviewed list (below).

The install dialog shows name, author, version, what it adds ("1 device, 1 preset"), the permissions in plain words ("Talk to USB serial devices", "Create panes and markers"), and whether it is **reviewed** or **not reviewed**. Nothing runs before the user clicks Install.

After install, the plugin's parts appear where they belong (section 2): devices in Connect, themes in Appearance, modes in the mode switch, analyses in the card list, and so on. Each plugin's ⚙ opens its settings form.

### Sources

- **Built-in:** listed in Settings → Plugins; can be hidden there.
- **Browse plugins:** a list of **reviewed** plugins from a separate repository (`mergen-scope-plugins`), with an `index.json` of id, name, version, apiVersion, permissions, file URL and a SHA-256 hash. A file that changed after review won't install.
- Installed plugins are stored in the browser and **work offline** from then on.
- Contributions to the list come as pull requests to the plugins repository, one folder per plugin: `plugin.js`, `README.md`, `CHANGELOG.md`, tests.

### Promoting a plugin into the app

Because built-in and external plugins use the same contract, a good external plugin can become built-in:

1. Its folder is copied into `src/plugins/builtin/<id>/` and its tests join the app's test suite.
2. It is reviewed like any app code (it now runs on the main thread, trusted).
3. The original authors are credited (`Co-authored-by` on the commit, and in the plugin's About).
4. Its license must allow it (Apache-2.0 like the app, or MIT/BSD).
5. Users who had the external version installed are switched to the built-in one automatically (same `id`; the newer version wins, and the installed copy is removed with a note).

### Review checklist for the reviewed list

1. Permissions are the minimum it needs.
2. All device and file input is validated (lengths, counts, number formats, timeouts).
3. No network access, no obfuscated code.
4. Tests run against the fake device or sample files.
5. README explains what it does and which devices or files it supports.
6. A license that allows redistribution (Apache-2.0, like the app, or MIT/BSD).

---

## 12. Workspaces and plugins

- Saved workspaces store **results and data**, plus a note "made with plugin X v1.2". A workspace always opens, even without the plugin.
- When the plugin is installed, its analysis cards recompute and its device traces can go live again.
- Without the plugin, the data shows as ordinary traces and the card shows "needs plugin X".

---

## 13. Versions and compatibility

- `apiVersion: 1` is frozen when Phase 3 starts. Before that, the API can still change based on feedback.
- **Within v1, changes are additive only**: new calls, new optional fields, new field kinds. A v1 plugin keeps working.
- Plugins check for newer features with `app.has('panes.arrange')` instead of comparing version numbers.
- Breaking changes mean `apiVersion: 2`; v1 plugins stay supported for a while.
- An older app refuses a plugin it can't run, with "needs Mergen Scope ≥ x.y".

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
| **4. Install + browse** | Install from file, plugins repository with `index.json`, hash check, permission prompt | First plugins in the plugins repository | A reviewed plugin installs from the list and works offline |
| **Later** | Audio transport and fast live views (waterfall, scrolling time), USB/HID, local bridge, AI automation | Plugins for the instruments they use | — |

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

1. Single-file build: confirm module Workers from Blob URLs run in `app.html` opened from disk (`file://`). The eye worker already uses `?worker&inline`, which suggests yes.
2. Network blocking for plugin workers: a Content Security Policy, or a `network` permission the user must grant.
3. Do presets also add analysis cards, or only panes, traces and markers?
4. Connect default: visible in the top bar whenever the browser supports Web Serial (proposal), or hidden until a device plugin is enabled.
5. Prerelease channel for testers: a GitHub prerelease with `app.html` attached, or a preview deploy.
