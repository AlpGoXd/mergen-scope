# Mergen Scope plugin system — design and plan

**Devices, parsers, analyses, exporters, presets and modes are implemented**, with USB serial (experimental), the authoring types and the test kit. The table in "Scope of the first public release" is the source of truth for what works today. See the [plugin guide](../guide/writing-a-plugin.md) for the current authoring contract.

This document explains what a plugin can do, how it plugs in, what it can't do, and the order things get built. It is written for plugin authors (people and AI assistants) as much as for the app itself.

---

## Scope of the first public release

The first public plugin API is the one in Mergen Scope 0.7.0. From then on it only grows (section 13), except the parts marked experimental. On real hardware, only USB serial with one ESP32-C5 board has been tried so far; no VNA, oscilloscope or spectrum analyzer has.

| Part | Status |
|---|---|
| Devices: Read, Continuous, Pause, Capture, readouts, actions, sandbox, install, Reload, bundling | Done |
| Data: S-parameter networks | Done |
| Data: frequency and time traces, several per reading (section 4) | Done |
| Form fields `text` and `section`, `shownWhen`, `step` (section 6) | Done |
| `ctx.has`, `ctx.appVersion`, `minAppVersion` (section 13) | Done |
| Settings, panel and progress updates from a device plugin (section 7.1) | Done |
| Binary WebSocket messages (section 5.1) | Done |
| File parsers, analyses, exporters (sections 7.2 to 7.4) | Done |
| `mergen-plugin.d.ts`, test kit, one example of each kind (section 14) | Done |
| Up to four devices at once, each with its data in its own card (section 8) | Done |
| Stopping a running reading, and readings without new data (section 7.1) | Done |
| USB serial ports (section 5), experimental | Done |
| Data-only presets and modes (sections 7.5 and 7.7) | Done |
| Plugin settings (`settings`, `ctx.settings`, declarative linking) and remembered device/exporter values (section 7.9) | Done |
| NanoVNA plugin, average / max hold / min hold | Soon after |
| Commands and the app API, themes, reviewed list, audio, USB and HID | Later |

Everything under *Soon after* and *Later* can be added without breaking a plugin written for the first release. Sections 7.6, 7.8 and 9 describe proposed API.

---

## 1. Summary

- An external **plugin** is a single JavaScript file that adds any mix of **devices**, **file parsers**, **analyses**, **exporters**, **presets** and **modes** to Mergen Scope. **Commands** (scripts) and **themes** come later.
- Install from a file with **Plugins** in the top bar or in **App settings → Plugins**, or open or drop the `.js` file in the app. **Get plugins** opens the [plugin store](https://github.com/AlpGoXd/mergen-plugins#plugins) in a browser tab. The app installs files the user selects.
- Plugins work with **plain data**: traces are arrays of numbers with units. They never touch the app's internals.
- **External plugins** run in a sandboxed Web Worker and come from a local file or from a bundle inside `app.html`. **Built-in plugins** are part of the app's code; today these are only the three simulated devices, which exist in the development version and not in the published app. All work offline.
- The app (the **host**) provides the device connection and user interface. Plugins provide the instrument protocol and logic.
- Work split: **Alp builds the host and the API**; **Dale and Quip build plugins** on it, starting with the NanoVNA.

---

## 2. What a plugin can do

| Kind | What it does | Where the user sees it | Example |
|---|---|---|---|
| **Device** | Talks to an instrument: reads sweeps, sets sweep parameters, runs actions | **Connect** button → device card | An ESP32 voltage meter; later NanoVNA-H/H4, TinySA |
| **Parser** | Opens a file format the app doesn't know | Nowhere: the file just opens (drag-drop, Open) | A lab's custom logger format |
| **Analysis** | Computes results from traces: values, tables, derived traces, markers | Analysis card list, Results panes | Antenna bandwidth at SWR ≤ 2 |
| **Exporter** | Writes the current data to a file format | Export dialog | A report format, another tool's format |
| **Preset** | A ready-made layout: panes, which traces go where, markers, with inputs | Presets & modes | "Antenna check" |
| **Command** | A script: runs a workflow using the app API | Scripts menu, shortcut palette | "Compare this sweep to my reference antenna" |
| **Mode** | A simpler (or specialised) version of the app: which parts are shown, which tools, which preset, a guide form | Presets & modes | "Antenna (simple)" for beginners |
| **Theme** | Colours: neutral tint, accent, plot background, trace palette, for light and dark | Settings → Appearance | A lab's colour scheme, an e-ink friendly theme |

Device, Parser, Analysis, Exporter, Preset, Mode and plugin-specific **settings** work today. Plugin **private storage** is planned for later.

### What a plugin cannot do

These limits keep the app stable, private and easy to change:

- No drawing its own UI. Plugins describe **forms** (section 6) and the app draws them in its own style.
- No new drawing code in v1. Plugins use the existing pane renderers (chart, table, Smith, polar, results, eye, spectrogram), but can configure them (section 7.7). Plugin-drawn panes may come much later, in a sandboxed frame.
- Themes change colours through the app's design tokens only, not arbitrary CSS (section 7.8).
- No direct access to the app's internal state, React components, the page (DOM), or other plugins.
- No access to files the user didn't open, and no reading or writing the user's disk.
- External workers have no direct network access. A device can exchange JSON and declared binary messages with a program on `127.0.0.1` over the host-managed link opened by the user, or bytes with the USB serial port the user picked (section 5).
- No changes to data it didn't create, unless the user gives it a trace as input.
- External plugins can't open USB, serial or audio themselves; they ask the host (section 5).

---

## 3. How a plugin file looks

A plugin is one classic `.js` script which calls the global `definePlugin` once and synchronously. TypeScript authors can use the [contract types](../../src/types/plugin.ts) and emit a single classic script without `import` or `export`.

```js
// vna-bridge.plugin.js (outline)
definePlugin({
  id: 'vna-bridge',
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

`contributes` may hold any of these lists, and at least one entry in total:

| List | Most entries |
|---|---|
| `devices` | 8 |
| `parsers` | 8 |
| `analyses` | 16 |
| `exporters` | 8 |
| `presets` | 8 |
| `modes` | 8 |

The host validates a function-free manifest before it can be saved: identity, version, author, the optional `minAppVersion`, and every contribution without its functions. A contribution ID is unique inside its list and becomes `<plugin id>/<id>` in the app.

---

## 4. The data plugins work with

Plugins never see internal app objects. They see these plain shapes (from `src/types/plugin.ts`):

```ts
/** Real and imaginary component arrays for one S-parameter over frequency. */
interface PluginComplexArray {
  readonly re: PluginNumbers;
  readonly im: PluginNumbers;
}

/** Complex S-parameter network data returned by a device plugin. */
interface PluginNetwork {
  readonly name: string;                       // 1 to 120 characters
  readonly ports: number;                      // integer 1 to 16
  readonly z0: number;                         // reference impedance, ohms (> 0)
  readonly freqHz: PluginNumbers;              // strictly increasing, 2 to 100,001 points; points x ports squared up to 1,000,000
  /** Keyed 'S11', 'S21', …; 'S10_1' when a port has two digits. Missing entries mean not measured. */
  readonly s: Readonly<Record<string, PluginComplexArray>>;
  readonly meta?: Readonly<Record<string, string | number>>;
}

/** Numbers in a trace or network. Typed arrays are much cheaper for long readings. A network handed to a plugin has plain arrays. */
type PluginNumbers = readonly number[] | Float32Array | Float64Array;

/** One curve over frequency or time. */
interface PluginTrace {
  readonly id: string;                         // unique in the reading and the same in every reading: 'ch1'
  readonly name: string;                       // 1 to 120 characters, shown to the user: 'Channel 1'
  readonly domain: 'frequency' | 'time';       // x is in Hz or in seconds
  /** Strictly increasing values, or evenly spaced ones without sending them. */
  readonly x: PluginNumbers | { readonly start: number; readonly step: number };
  readonly y: PluginNumbers;                   // finite, 2 or more
  readonly yUnit: string;                      // 'dBm', 'V', 'A', ...; up to 20 characters
}

/** What a device reads and what a parser returns. */
type PluginData =
  | { readonly kind: 'network'; readonly network: PluginNetwork }
  | {
      readonly kind: 'traces';
      readonly name: string;                   // 1 to 120 characters
      readonly traces: readonly PluginTrace[]; // 1 to 64, all in the same domain
      readonly meta?: Readonly<Record<string, string | number>>;
    };

type DeviceReading = PluginData;

/** A trace the app hands to a plugin. The arrays are always Float64Array. */
interface PluginTraceInput {
  readonly id: string;
  readonly name: string;
  readonly domain: 'frequency' | 'time';
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly yUnit: string;
}
```

- A **network** shows up exactly like an imported Touchstone file: SWR, return loss, Smith, polar, markers and the existing analyses all work on it with no extra code.
- **Frequency traces** from devices now open like imported spectrum files, and **time traces** like oscilloscope files, so peaks, channel power, FFT, waveform measurements and the eye diagram work on them. The simulated spectrum analyzer and oscilloscope can be enabled in Settings → Plugins of the development version.
- One reading holds one domain. An instrument that has both returns them in separate readings.
- One `traces` value may hold 1,000,000 points in total. Text and metadata have the same limits as a network.
- `yUnit` is shown as written. Units the app knows (`dBm`, `dBV`, `dBuV`, `dB`, `V`, `A`, `W`, `Hz`...) also enable the unit conversions and analyses that need them.
- A trace `id` has 1 to 40 letters, digits, hyphens and underscores.
- More domains, such as angle or distance, may come later. A plugin only ever receives the kinds of data it declared, so a new domain can't surprise an old plugin.
- A trace reading updates the device's data in place while the domain stays the same, it shares at least one trace ID with the last one, and shared IDs keep their unit. Trace IDs it no longer has disappear, and new ones join the pane of the others. Any other reading starts new data, and the previous data moves to Files.

---

## 5. Hardware access: the host owns the connection

Browsers only let the page itself open hardware, and only after the user picks the device. So:

1. The plugin declares which transport and devices it supports (`none`, `serial` USB vendor/product IDs, or loopback `websocket`).
2. The user connects from the host. The host shows any browser device chooser, opens the link, and handles timeouts, size limits, disconnects and clean closing.
3. The plugin gets a ready-made **link** (`null`, `SerialLink`, or `MessageLink`) and only implements the instrument's protocol.

All three work. `serial` and `SerialLink` are `@experimental`, outside the additive-only promise of section 13, until they have been used with more instruments than one ESP32 board. The stored manifest fixes the WebSocket address to `ws://127.0.0.1:<defaultPort>/`, with a port from 1024 to 65535. The host opens it only when the user connects the device.

### 5.1 Transports and links (`src/types/plugin.ts`)

```ts
interface SerialDeviceMatch {
  readonly usbVendorId: number;
  readonly usbProductId?: number;
}

type DeviceTransport =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'serial';
      readonly baudRate: number;                    // 300 to 12,000,000; 8 data bits, 1 stop bit, no parity
      readonly match?: readonly SerialDeviceMatch[]; // shortens the browser's list of ports
    }
  | {
      /** Host only ever connects to the loopback address. */
      readonly kind: 'websocket';
      readonly defaultPort: number;
      /** Allow binary frames next to JSON text. */
      readonly binary?: boolean;
    };

interface SerialReadOptions { readonly timeoutMs?: number; readonly signal?: AbortSignal }

/** Experimental. */
interface SerialLink {
  write(data: string | Uint8Array): Promise<void>;
  readLine(options?: SerialReadOptions): Promise<string>;
  readUntil(text: string, options?: SerialReadOptions): Promise<string>;   // for prompts such as 'ch> '
  readBytes(length: number, options?: SerialReadOptions): Promise<Uint8Array>;
  /** Drop what came in, until the device is quiet. */
  clear(options?: { readonly quietMs?: number }): Promise<void>;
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

The WebSocket link sends and receives messages in order. It has a 5 s connection timeout and a 30 s default receive timeout. Each message may be at most 16 MiB, measured as UTF-8 bytes for JSON or as raw bytes for a binary frame. A JSON sweep of 4 ports, all 16 S-parameters and 20,001 points at full precision is about 13 MiB; send larger sweeps as binary. The sandbox also limits one JSON message to 700,000 values and 16 MiB counted at two bytes per text character. Messages the plugin has not received yet are limited to 100 and to 64 MiB together (four maximum-size readings). Outgoing data the browser still holds for the bridge (`bufferedAmount`) is limited to 16 MiB. Invalid JSON, undeclared incoming binary frames, and exceeding a link limit close the link with an error. The host reports link loss even when the device is idle.

**Binary messages (implemented).** With `binary: true` in the transport, `receive()` returns a `Uint8Array` for a binary frame and `send()` accepts a `Uint8Array`. Text frames stay JSON. A plugin usually sends a small JSON request and gets a JSON header followed by one binary frame with the samples. Without `binary: true`, the link refuses outgoing bytes and closes on an incoming binary frame.

**USB serial (experimental).** The page calls the browser's port chooser from the click on **Connect**, opens the port and passes raw bytes to the plugin; lines, prompts and blocks are built in the plugin's worker (`src/domain/plugin-serial.ts`), so a reply of a thousand lines costs a few messages. A plugin never sees the list of ports. Closing the chooser on the first connection removes the card without an error. **Reconnect** uses the same port without asking, but only that very port: equal USB IDs can belong to another instrument with the same adapter, so otherwise the user picks again. Every serial device card (and its error card) shows a host-drawn **Baud rate** selector offering the standard speeds (9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600) plus the plugin's declared `transport.baudRate` if different, defaulting to the declared one. Picking another speed while connected stops any running read without losing captured data and reopens the same port at that speed without the browser's port list; on the error card it applies on **Reconnect**. The picked speed is remembered per plugin ID + device ID (never passed in the plugin's panel settings), forgotten when the plugin is removed, and shown in the device Log's `Transport` line (`USB serial, N baud`). Damaged bytes and more than 8 MiB of unread data are dropped and reported to one read; a pulled cable ends the connection. Parity, other frame formats and control lines are left out until an instrument needs them.

### 5.2 Later transports

| Transport | For | When |
|---|---|---|
| `ctx.audio` | Microphone / line-in as a signal source | With live audio |
| `ctx.usb`, `ctx.hid` | USB devices without a serial port | When a plugin needs one |

WebUSB and WebHID availability will depend on browser support when those transports are implemented.

---

## 6. Forms: how plugins get a user interface

**All plugin UI is drawn by the app.** Plugins only describe *what* to show (fields, readouts, buttons); the app decides *how*, with its own components and design rules (the design docs in `docs/design/`), in every theme and size. Plugin authors write no HTML, CSS or React, and every plugin looks native.

Host UI:

| Piece | Used by | Status |
|---|---|---|
| Connect menu and device cards (log, Read / Stop, Continuous / Pause, Capture) | Devices | Done |
| Form field set: number, frequency, choice, toggle, text, section, readout, action (incl. danger confirm) | Devices, analyses, exporters | Done |
| Settings → Plugins and the install dialog | All | Done; permissions and the reviewed list later |
| Live and Paused marks | Live data | Done |
| Trace mode menu, pane live settings, Pause all | Live data | Later |
| **Presets & modes** switch, guide inputs and large marker readouts | Presets, modes | Done |
| Scripts menu | Commands | Later |

Plugins describe fields; the app draws them consistently with the rest of the app, in every theme, including High contrast. The field kinds extend the ones analysis cards already use.

| Field kind | Looks like | Options | Status |
|---|---|---|---|
| `number` | Number input | `unit`, `min`, `max`, `integer`; `step` sets how much the arrow keys change it | Implemented |
| `frequency` | Number input that accepts `28.074 MHz`, `1.2G` | `min`, `max` (Hz) | Implemented |
| `choice` | Dropdown | `options` | Implemented |
| `boolean` | Toggle | — | Implemented |
| `readout` | Read-only value published by the plugin with `ctx.setReadouts`; `—` until it has one | `unit` | Implemented |
| `action` | Button handled by `session.action` | `danger: true` → the app asks for confirmation first | Implemented |
| `text` | Text input | `defaultValue`, `maxLength` (1 to 500, default 120) | Implemented |
| `section` | Heading for the fields after it | — | Implemented |

Every field can have `help` (a one-line explanation, shown as a tooltip). The manifest validator refuses unknown kinds and names the field. The host validates values before the plugin sees them. Sections, readouts and actions are never part of the settings.

**Fields that depend on others.** `shownWhen: { field: 'mode', values: ['Pulse'] }` shows a field only while a `choice` or `boolean` field of the same form has one of those values. A field may not depend on itself or on a field that has its own `shownWhen`. A hidden field keeps its value, is still validated and is still sent, so a plugin always gets the complete settings. If a hidden value is refused, the field is shown with its error so the user can fix it.

**Readouts.** `ctx.setReadouts({ id: value })` sets values for the panel's `readout` fields: text up to 120 characters, a finite number, or `true`/`false`; `null` clears a value and keys left out keep theirs. One call may set up to 40 values, and every key must be a readout field of the active panel; anything else is ignored with a line in the device log. Values sent during `connect` or `identify` are kept until the panel is known. The host shows a value only when it changes, keeps readouts out of settings, validation and reads, and clears them on disconnect, error or a new connection. Readouts can change at any time, so they suit temperature, battery, calibration status, link quality or the instrument's mode.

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

/** No trigger yet, or nothing new. The last reading stays and Continuous goes on. */
interface SkippedReading {
  readonly kind: 'skipped';
  readonly reason?: string;                   // shown to the user, up to 120 characters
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
  /** Take one reading using validated panel settings, or say that there is no new data. */
  read(settings: FormValues, options: { readonly signal: AbortSignal }): Promise<DeviceReading | SkippedReading>;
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
      readonly transport: { readonly kind: 'serial'; readonly baudRate: number; readonly match?: readonly SerialDeviceMatch[] };
      connect(ctx: DeviceContext<SerialLink>): Promise<DeviceSession>;
    })
  | (DeviceDefinitionBase & {
      readonly transport: { readonly kind: 'websocket'; readonly defaultPort: number; readonly binary?: boolean };
      connect(ctx: DeviceContext<MessageLink>): Promise<DeviceSession>;
    });
```

**Implemented.** Every plugin function gets the same small context. A device gets more:

```ts
interface PluginContext {
  readonly appVersion: string;                // 'x.y.z'
  has(feature: string): boolean;              // section 13
  readonly signal: AbortSignal;               // aborted when the host stops waiting
  readonly settings: FormValues;              // current top-level plugin settings (empty if none)
  log(message: string): void;
  /** 0 to 1 while a call runs; null when unknown. */
  setProgress(fraction: number | null, text?: string): void;
}

interface DeviceContext<Link = null | SerialLink | MessageLink> extends PluginContext {
  readonly link: Link;
  onFailure(reason: string): void;
  setReadouts(values: Readonly<Record<string, ReadoutValue | null>>): void;
  /** The instrument changed: update what the panel shows. Unlisted fields keep their value. */
  setSettings(values: FormValues): void;
  /** Replace the panel, for example when a mode changes the allowed range. */
  setPanel(panel: FormSchema): void;
  /** Show the points measured so far while read() runs. endX is the last x of the finished reading. */
  setPartialReading(reading: DeviceReading, endX?: number): void;
}
```

- `setSettings` values go through the same validation and `check` as an edit by the user. Refused or unknown fields are logged and valid fields can still apply. A newer user edit wins for that field. A device update creates no undo step and never starts a read.
- `setPanel` validates the replacement against the manifest panel rules. It keeps the value of every field that still exists with the same kind and is still valid. Other fields take their defaults, removed readouts disappear, and the host checks the resulting settings. A panel sent during a read or an action applies when it ends. Continuous pauses if the replacement panel's settings are refused.
- Both calls are held during `connect` and `identify` until the panel is known, and ignored from expired sessions or when `check` calls them directly. A read may send them while an async check runs. The host bounds their size and rate and logs refused updates.
- `setProgress` shows a bar with up to 120 characters of text, at most ten times a second, in the device panel during a read or an action, or where the user started a parser, analysis or exporter. Continuous reads that finish quickly skip the bar. The host clears progress when the call ends; in Continuous it stays between readings until one reports none, so the bar does not blink. The deadline stays the same.
- `setPartialReading` works only while `read()` runs. The host validates it like a finished reading, shows at most ten a second (fewer when drawing takes longer), skips the rest, and logs the first refused one. Partial points never enter the workspace: charts draw them over the last complete reading, and saving, undo, analysis and Capture see only what `read()` returns. The exception is a first reading that is cut off: its points are kept with `Capture: Incomplete` in the metadata.
- `read` gets its own `signal`. Stop, Pause and Disconnect abort it. After Stop the host waits for `read` to end, because the plugin alone knows when the instrument is quiet; an error then is not a failure, and the usual deadline still applies. A plugin that ignores the signal simply finishes.
- An error from `read` ends the session, since the host cannot know what state the instrument is in. A skipped reading is the way to say that nothing is wrong.

What the user gets for free from the host:

- **Read** (single) and **Continuous** buttons. In Continuous, the host calls `read()` again and again and **updates the same traces in place** (section 8). The plugin never writes a loop. Between readings the host waits at least as long as showing the last one took, so the app stays responsive with many traces.
- Pause, Capture, disconnect handling, error messages, a busy state for reads and actions, and `Live`/`Paused` badges.
- Refused settings (`validateFormValues` or `session.check`) keep the connection open and preserve the last accepted settings. While an async check runs, Continuous still uses the last accepted settings, and only the latest validation result can update them. Actions never use those last accepted settings: they wait for the visible settings to pass (section 6). A check that throws or takes more than 2 s transitions to `error` and closes the session and link. Disconnect cancels in-flight checks.
- Readings go through the normal import path, so files, traces, Smith, markers and workspace saving all work. A later reading with the same port count and measured S-parameters updates the device's network and its metadata (reference impedance, plugin `meta`, *Not measured*) in one step, without undo entries; keys the new reading no longer sends disappear. Capture copies both, and earlier captures never change.
- Up to four devices connect at once. Each external device runs in its own sandbox with its own link and permissions; devices of one plugin share no memory. The app enforces the limit, so plugins need no changes.
- The live data is drawn in the device's card and moves to Files on disconnect. After an error, **Reconnect** starts a new session, continues the same data if the reading has the same shape, and passes the earlier settings that still fit the form. Connecting again after Disconnect does the same, until the page closes.
- Built-in plugins get the same checks as external ones: panel schema, identity (model 1–120 characters, firmware and serial up to 120), reading and metadata limits.
- Errors name the step that failed (connection, identification, settings check, read, action or plugin) next to the plugin's message. The device panel's **Log** shows the plugin name, version and API version, the transport, the state, the last read time and the last 100 log lines (500 characters each), without payloads or plugin source.

The plugin's job: identify the instrument, translate panel settings into commands, parse replies into `DeviceReading`, and validate everything it receives (point counts, number formats, frequency lists unchanged during a read).

The functions of sections 7.2 to 7.4 run in the same sandbox as an external device, without any link. The host starts a sandbox when it needs one, stops it on a timeout, on cancel and when the plugin is removed, replaced or turned off, and never lets a plugin error reach the rest of the app.

### 7.2 Parsers

```ts
interface ParserDefinition {
  readonly id: string;
  readonly name: string;                      // shown in import messages
  readonly extensions: readonly string[];     // 1 to 16, for example ['.xyz']
  /** Optional: look at the first 64 KiB and say whether this file is yours. */
  detect?(input: { readonly fileName: string; readonly head: Uint8Array }, ctx: PluginContext): boolean | Promise<boolean>;
  parse(input: { readonly fileName: string; readonly bytes: Uint8Array }, ctx: PluginContext): PluginData | Promise<PluginData>;
}
```

- The host first tries its own formats, including Spectre. A file the app recognises never goes to a plugin, and `.json` files and the workspace route never go to a plugin, so the manifest refuses parser extensions that end in `.json`.
- For other files it asks the enabled parsers whose `extensions` match (case-insensitive whole suffix, so `.a.xyz` works), in install order, before the import wizard. A plugin never sees a file with another extension.
- With `detect`, the host passes the file name and at most the first 64 KiB with a 2-second deadline; `false`, an error or a timeout moves to the next parser. Without `detect`, the host calls `parse` directly. Once a parser accepts, it owns the file: if `parse` fails or times out (60 seconds), the host stops asking other parsers, shows the plugin's name and reason, and still offers **Import wizard…**.
- `parse` gets the whole file up to 100 MiB (copied across the worker boundary); larger files are not sent to a plugin and the user is told why, with the import wizard still available. Every runner is disposed on success, failure, timeout, cancel or plugin removal.
- While parsing, the app stays usable and shows which plugin is reading which file, with `ctx.setProgress` if reported, and a **Cancel** button. Cancelling skips only that file so remaining files of the same open still open together as one undo step. Turning off, removing or replacing the plugin during a parse stops it and says so.
- Several files in one open are parsed one at a time; one failure does not stop the others, and succeeded results open together with the other files of the same open as one undo step. Asks and results use the workspace after the wait; if another workspace was opened meanwhile, the result is dropped with a message naming what was not opened.
- The Open file picker accepts the extensions of enabled parsers in addition to the built-in formats and updates when plugins change.
- The result is stored as ordinary data (networks as S-parameter files, traces as `plugin-traces`) with `Plugin` recorded in the file's **Info**. Undo, redo and saved workspaces work without the plugin.

### 7.3 Analyses

```ts
interface AnalysisDefinition {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** Data only, so the Add menu can answer without running the plugin. */
  readonly accepts: readonly ('spectrum' | 'waveform' | 'network')[];
  /** Ask for a second trace of an accepted kind, for example a reference. */
  readonly secondTrace?: { readonly title: string };
  readonly params?: FormSchema;               // every kind except readout and action
  compute(input: AnalysisInput, params: FormValues, ctx: PluginContext): AnalysisResult | Promise<AnalysisResult>;
}

interface AnalysisInput {
  readonly trace: PluginTraceInput;
  readonly secondTrace?: PluginTraceInput;
  /** The complete network when the trace comes from one, with the parameter the trace shows ('S11'). */
  readonly network?: PluginNetwork;
  readonly parameter?: string;
  readonly markers: readonly { readonly x: number; readonly y: number; readonly label?: string }[];
  readonly visibleRange?: { readonly start: number; readonly stop: number };
}

interface AnalysisResult {
  readonly values?: readonly { readonly label: string; readonly value: number | string; readonly unit?: string }[]; // up to 40
  readonly table?: { readonly columns: readonly string[]; readonly rows: readonly (readonly (string | number)[])[] }; // 20 by 1,000
  /** Points marked on the source trace. */
  readonly marks?: readonly { readonly x: number; readonly label?: string }[]; // up to 50
  /** Labelled ranges shaded on the source trace, for example a ham band. */
  readonly bands?: readonly { readonly from: number; readonly to: number; readonly label?: string }[]; // up to 20
  /** Pass or fail lines. Use 'unknown' when the data doesn't cover the limit. */
  readonly checks?: readonly { readonly label: string; readonly status: 'pass' | 'fail' | 'unknown'; readonly detail?: string }[]; // up to 20
  /** New curves. The user adds them with one click. */
  readonly traces?: readonly PluginTrace[];   // up to 8
  readonly note?: string;                     // up to 500 characters
}
```

- Plugin analyses are in the same Add menu and card list as the built-in ones, with the plugin's name as a caption.
- Values, marks, bands and checks may have labels up to 120 characters. Units, table headings and check details have the same limit. Text values, table cells and the note may have up to 500 characters. Longer text is refused with the field and limit in the error.
- `checks` show as Pass, Fail or Unknown with a word and a mark, never by colour alone. The app adds no overall verdict of its own.
- `compute` has 10 seconds. An error it throws is shown in the card as the reason, so "Needs at least one crossing" is a normal answer. After a timeout, computation needs an input change or **Retry**.
- The host computes again when either trace, parameters, source markers or the source pane's visible X range changes. It waits 150 ms for edits to settle, keeps the previous result visible with progress, and discards superseded runs. On live data it samples the inputs at most once a second and the card shows that rate.
- Marks and bands use the source pane's analysis overlay. The app omits marks outside the source's X range and clips bands to that range. **Add traces** stores the result curves as ordinary data, like Capture, in one undo step. The curves are independent of the source and plugin.
- Without the plugin the card shows its saved result and "Needs <plugin name>". When the plugin becomes available, the card recomputes. If the current version refuses saved parameters, the card uses defaults for those fields and shows a message.

### 7.4 Exporters

```ts
interface ExporterDefinition {
  readonly id: string;
  readonly title: string;                     // 'Lab report (.txt)'
  readonly fileExtension: string;             // '.txt'
  readonly options?: FormSchema;              // every kind except readout and action
  export(input: ExportInput, options: FormValues, ctx: PluginContext): ExportResult | Promise<ExportResult>;
}

interface ExportInput {
  readonly name: string;                      // the pane's name
  readonly traces: readonly PluginTraceInput[]; // the visible traces of the target pane
  readonly networks: readonly PluginNetwork[]; // the networks they come from
}

interface ExportResult {
  readonly data: string | Uint8Array;         // up to 64 MiB
  readonly fileName?: string;                 // without the extension
}
```

- Exporters are in the **Export** dialog under **Plugin formats**, below the built-in formats, and act on the target pane. Their non-linked options appear in the dialog form and are remembered across reloads (per plugin + exporter), with no preview until the user saves.
- The app cleans the file name, always uses the declared extension, and downloads the file. Extensions the system would run or open as a web page (`.exe`, `.bat`, `.cmd`, `.ps1`, `.js`, `.vbs`, `.sh`, `.html`, `.svg` and similar) are refused in the manifest.
- `export` has 60 seconds.

### 7.5 Presets

Presets are **data only**. The plugin registers the declaration during install. Applying a preset uses the stored, validated data without starting the plugin.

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
    "grid": { "rows": 2, "cols": 2 },
    "panes": [
      { "cell": [0, 0], "type": "chart", "traces": ["s11"], "view": "swr" },
      { "cell": [0, 1], "type": "smith", "traces": ["s11"] },
      { "cell": [1, 0], "span": [1, 2], "type": "chart", "traces": ["s11"] }
    ]
  },
  "markers": [
    { "trace": "s11", "at": "min", "label": "Best match" },
    { "trace": "s11", "at": { "input": "planned" }, "snap": "nearest-sample", "label": "Planned" }
  ]
}
```

- `requires` names up to 16 trace slots. Use `network` with a single-ended S-parameter such as `S11` (use `S10,10` for two-digit port numbers), or `spectrum` or `waveform`. The app picks a sole match and asks the user to choose when several match. A missing trace warns and setup proceeds with the available data.
- `inputs` accepts up to 12 standard form fields. A preset accepts number, frequency, choice, boolean, text and section fields.
- `at` can be a number (Hz or s), an input, `"min"` or `"max"`.
- Up to 24 markers can have distinct labels. `"snap": "nearest-sample"` puts the marker on the nearest measured point. The readout shows that point's actual X position.
- Presets use a grid up to 4 × 4 with zero-based `[row, column]` cells. Supported pane types are `chart`, `table`, `smith`, `smith-inverted` and `polar`. A chart can use `view: "swr"` for reflection slots, and an optional fixed Y range.
- A pane can occupy multiple cells with `span: [rows, columns]`. The default is `[1, 1]`. Each positive integer span starts at the pane's cell and must fit inside the grid without overlapping another pane.
- `analyses` opens up to 4 of the plugin's own analysis cards, each on a slot's trace: `{ "analysis": "bandwidth", "trace": "s21" }`. The Analysis panel opens, and one Undo removes the cards with the layout. A card already on that trace is not added twice.
- A mode computes its preset's analyses too: marks and bands draw on the chart, and the guide shows each result's checks with their detail. The mode keeps its own card, points it at the newest source, and drops it at **Full workspace**, so it never changes the user's cards.
- Apply from **Presets & modes**. The preset takes over the starting pane when it is empty or holds only the traces the preset lays out itself (a just-opened file). Otherwise it adds its grid alongside the existing panes. If there is no room at the current grid limit, the app warns and keeps the existing layout. A single Undo restores the workspace before the preset was applied.

### 7.6 Commands (scripts), later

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
definePlugin({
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

A **mode** has its own screen with the panes its preset declares. It is data only (JSON), like a preset.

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

- `show` sets sidebar, Analysis panel and footer visibility. Toolbar groups are `markers` (Mark), `search`, `pane`, `zoom` (Focus), `fit` (Fit all) and `connect`. Open is always available. Connect can bring the left panel back to show a device card.
- Enter a mode from **Presets & modes**. Its `preset` must belong to the same plugin. Only the declared panes appear, including spans. Unused cells have no pane.
- `guide` sits below the toolbar. It shows the preset inputs by default. An optional `fields` object lists input definitions copied from the preset. Editing an input moves the preset markers that use it without adding Undo steps. Up to 12 distinct `readouts` bind to marker labels and show the marker's value and X position.
- Opening or dropping a file or getting device data automatically fills matching panes and markers. A missing source prompts the user to open a file or connect a device. Multiple matches default to the newest source and offer a guide selector.
- **Full workspace** restores the earlier panes, contents, merges, weights, zooms, active pane and X links. Data added during the visit stays available. Undo and Redo work within the current screen. After leaving a mode, work done during the visit can be undone as one workspace edit. Saving writes the full layout with the latest data. Loading replaces the backing workspace and refreshes the mode against the loaded data.

A **configured pane** is an existing renderer with fixed settings, used by presets and modes:

```json
{ "cell": [0, 0], "type": "chart", "traces": ["s11"], "view": "swr", "y": { "min": 1, "max": 3, "scale": "fixed" } }
```

Large marker readouts live in the mode guide.

### 7.8 Themes, later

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

### 7.9 Plugin settings and remembered values

- **Remembered values (automatic):** non-linked device panel values (keyed by plugin ID + device ID), a serial device's picked baud rate (stored separately from its panel values, also keyed by plugin ID + device ID), and exporter option values (keyed by plugin ID + exporter ID) persist in `localStorage` under one key (`mergen-plugin-values`). Restoring lays saved values over field defaults and silently drops any value that no longer validates (including when `ctx.setPanel` replaces a panel at run time). Storage unavailability or corruption falls back cleanly without failing.
- **Plugin settings (`settings?: FormSchema`):** a plugin may declare `settings` next to `contributes` in `definePlugin`, validated with the same rules as analysis/exporter forms (at most 40 fields; no `readout`, `action` or `marker`). Saved per plugin ID in `localStorage`.
- **Context:** every code contribution (`connect`, `detect`, `parse`, `compute`, `export`) receives the current saved values as read-only `ctx.settings` (empty object when no settings are declared).
- **Declarative link:** when a preset input, analysis parameter, device panel field or exporter option in the same plugin has the same key and the same field kind as a setting, the setting's value is used as its starting value (if it validates for that field). Linked fields are not remembered separately; they start from the setting.
- **UI:** in **Plugins** and **App settings → Plugins**, rows for plugins that declare settings (including bundled plugins) show a settings cog button beside **Off / On** (rows without settings leave that column empty so **Off / On** and **⋯** stay aligned) and **Settings…** first in their **⋯** and right-click menus. Either opens a window titled `<plugin name> settings` in the standard window frame above the Plugins window, using `PluginForm` with **Reset to defaults**, **Cancel** and **Save** (disabled with a visible reason while invalid). Closing returns focus to the button that opened it; Escape closes only this window.
- **Lifecycle:** removing a plugin deletes its settings and remembered values; reloading or replacing keeps them. Never stored in workspace files or undo history. A settings change applies to the next connect, read of defaults, analysis run or export.

## 8. Live data

Done for networks, frequency traces and time traces: live updates in place, Capture, Pause and the Live and Paused badges. The modes below, the pane settings and Pause all are not built. Until then a device plugin averages or holds its own readings; the [AI reference](../guide/plugin-reference-for-ai.md) has a template.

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

## 9. The app API (for commands), later

All calls are `async` (for external plugins they cross a worker boundary). Each needs the matching permission.

| Area | Calls | Permission |
|---|---|---|
| Info | `app.appVersion`, `app.has(feature)`, as in `PluginContext` | — |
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
| Preset or mode | Stored manifest data is used by the host after install preview | Data only, checked against a strict schema for both installed and included plugins |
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

**App settings → Plugins** lists built-in, included and installed plugins together with **Off / On** controls. Included and installed rows show the version, and the author unless the plugin is unreviewed: that name is not verified. A plugin that connects to something says so on the same line (*Uses USB serial*, *Uses port 8765*). Installed rows offer **Reload** and ask for confirmation before **Remove**. **Install from file…** validates a `.js` file in a temporary sandbox. A plugin **reviewed by Mergen Scope** is then installed or updated at once (a file dropped on the app or opened with **Open** gets a short question first, since that can also mean "open this"); the app asks only when the file is older than the installed version, or wants a connection (USB serial or a local port) that the installed version does not have. For any other plugin it asks before saving or enabling it. Under its title, the question says whether Mergen Scope reviewed the plugin, with the same mark and words as the Plugins list. Then come the description and two groups of label and value rows: **Plugin** (version, author and what it adds) and **Permissions**, built from the manifest (connections, data it reads and screen layout). For an unreviewed plugin the author is marked *(not verified)*, and a plugin that connects to something has the **⚠** on **Connections** with what that could lead to. When an unreviewed file would replace a reviewed plugin, the question says so; **Reload** then asks too, even if nothing else changed.

After confirmation, installed devices appear in **Connect**. Built-in and included IDs are reserved. Reinstalling an existing ID with an unreviewed file asks to replace it and shows both versions. Of several files chosen or dropped together, reviewed ones are installed and the rest are asked about once, in one list with each version change; a file identical to the installed copy is skipped and counted as already up to date. Removing or replacing an active plugin disconnects its devices before the change.

**Reload** uses a remembered file handle when it can and opens a picker otherwise. It validates the file before replacing the stored record. Changes to the ID or to a device's transport or ports, including added devices, require confirmation. A successful reload shows the version, keeps the enabled choice and disconnects the plugin's devices. The user can then connect again.

Included plugins start on and remember the user's choice. Reset turns them on again, turns built-in and installed plugins off, and keeps installed files.

### Sources

- **Built-in:** the simulated devices of the development version (`npm run dev`), listed in Settings → Plugins and off at first. The published app has none; their IDs stay reserved.
- **Local file.** IndexedDB (`mergen-plugins`) holds up to 20 installed plugins of up to 1 MiB each, with their source, validated manifest, install time and optional file handle. The app revalidates stored records and skips invalid ones on load. If IndexedDB is unavailable, the current page can still install plugins and Settings identifies the session-only storage. The enable choice is stored separately in local storage. Plugin installations and choices do not go into workspace files or undo history.
- **Bundle.** `npm run bundle:plugins` validates plugins and writes their manifests and source as inert JSON into a new copy of a built `app.html`. The total UTF-8 source limit is 20 MiB, separate from the installed file limits. At startup the app validates the entries and skips invalid ones without running plugin code. Devices use the same sandbox as installed plugins. An included ID takes precedence over an installed copy in shared storage and leaves the installed record and its choice intact.
- Add `--mode <modeId>` to start the built app in a mode declared by exactly one included plugin. The page uses the mode name as its title. The mode-only build hides plugin management and keeps its startup plugin enabled. Add `--full-workspace` to provide an exit. A broken mode bundle opens Full workspace and shows a warning.
- **Planned reviewed list:** a separate repository with an `index.json` of id, name, version, apiVersion, permissions, file URL and a SHA-256 hash. Contributions would include the plugin file, documentation and tests.

### Reviewed mark

A reviewed plugin is a single JavaScript file. Its last two comment lines carry an Ed25519 signing certificate and a plugin signature. An offline root key certifies the signing public key and an integer serial from 1 to 2,147,483,647. The signing key signs the plugin source together with the certificate, using a separate signature context. The app verifies both signatures offline using its built-in root public keys. It accepts LF and CRLF line endings and an optional UTF-8 BOM.

The app remembers the highest serial in a valid certificate for each root. It uses local storage when available and page memory otherwise. After the app sees a higher serial, signatures under older serials for that root lose their **Reviewed** mark. The install question says **Reviewed by Mergen Scope** or **Not reviewed by Mergen Scope**. An installed plugin's row shows a green **✔** with **Reviewed by Mergen Scope**, or a yellow **⚠** character with **Not reviewed by Mergen Scope**, beside its name. Any plugin that otherwise passes install validation can install and run.

A signing key can be replaced by certifying a new one with the next serial and signing the plugins again. A copy of the app that has never seen a newer certificate can still accept signatures from the old key. Losing the root key or having it stolen requires an app release with a new root public key. Older app copies keep trusting the root keys they shipped with.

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
- Files a plugin parsed also save as ordinary data.
- Up to 64 plugin analysis cards save in the optional v5 `pluginAnalyses` field. Each stores its namespaced analysis ID, plugin name, title, source IDs, parameters, custom name, collapsed and overlay state, position in the full card list, and the last result. Older apps can open the workspace because `analyses` contains only built-in tools. Files without plugin cards omit the field.
- A saved result may use up to 256 KiB of UTF-8 JSON. Result curves are omitted if there are more than 16,384 points in total or if the curves would push the result over the byte limit. If the remaining result exceeds the byte limit, the card is saved without it. Traces already added to the workspace save as ordinary data.
- Loading validates each plugin card and result independently. A malformed card is dropped and the rest of the workspace opens. Validation uses saved data and does not start a plugin.
- A record of which plugin made the data is planned for later.

---

## 13. Versions and compatibility

- The external device format accepts `apiVersion: 1`. A different API version is refused with **This plugin needs a newer Mergen Scope.** The plugin's separate `version` uses `x.y.z` and is shown during replacement.
- Within v1 only additive changes are allowed once the API is published.
- **`minAppVersion: 'x.y.z'`** in the plugin definition (implemented). An older app refuses the plugin with **This plugin needs Mergen Scope x.y.z or newer.** This is checked before anything else, so a new field kind never shows up as a confusing manifest error. The first public API is **0.7.0**. `minAppVersion` and `ctx.appVersion` always name a Mergen Scope version: another host, such as instro-scope, reports the version whose API it supports.
- Unknown keys at the top level of the definition are ignored, except `permissions`: a plugin that declares permissions is refused until they work, so nobody believes they protect something.
- **`ctx.has(feature)`** (implemented) lets a plugin use something newer and still run without it. Unknown names return `false`. The names are `traces`, `readouts`, `settings`, `panel`, `progress`, `binary-messages`, `parsers`, `analyses`, `exporters`, `partial-readings`, `trigger-markers`, `skipped-readings`, `stop-reading`, `serial`, `presets` and `modes`. A later app never removes a name within v1.
- `ctx.has` can't help with the manifest, which is checked before any plugin code runs. A plugin that wants a newer field kind only where it exists returns that panel from `connect` as `session.panel`; otherwise it sets `minAppVersion`.
- Manifest errors name the offending device and field, for example `Device "bench": Invalid device panel field "start": defaultValue must lie between min and max.`

---

## 14. Writing plugins with AI assistants

The plugin docs are designed so an AI assistant can write a working plugin on the first try:

- `mergen-plugin.d.ts`: every type in this document, with comments.
- The [plugin store](https://github.com/AlpGoXd/mergen-plugins#plugins) hosts runnable device, parser, analysis and exporter plugins. The [AI reference](../guide/plugin-reference-for-ai.md#preset-and-mode) includes an Antenna check preset and mode template. App releases carry the app. Installable plugins are downloaded separately.
- Clear rules: what plugins may and may not do (section 2), how to validate input, how to test with the fake device.
- A **test kit** without dependencies: load a plugin file in Node, check its manifest with the app's own rules, and run its devices, parsers, analyses and exporters with a scripted fake link and sample traces and networks. It has a fake serial port too.

**Success test:** an assistant given only the `.d.ts`, the guide and the test kit writes a plugin that passes review on the first try.

**Later:** AI agents controlling a running Mergen Scope (load data, set up panes, read results) through the same app API, exposed via the local bridge (for example as an MCP server), behind an explicit "allow automation" switch.

---

## 15. Roadmap and who does what

| Step | Host (Alp) | Plugins | Done when |
|---|---|---|---|
| **1. First public release** | Every row marked *Done* in the scope table | instro-scope is the first outside user: S-parameters first, then a spectrum analyzer with traces | Each kind has an example that installs from a file and passes its tests, and instro-scope runs on the same API |
| **2. Soon after** | Hardware and live-data support | Average and hold. NanoVNA-H/H4 from the PR #21 reader (Dale and Quip). TinySA when hardware is available | A real NanoVNA-H is read and controlled on Dale's bench |
| **3. Later** | Commands and the app API, themes | Scripts written from the guide alone | An assistant writes a working script from the docs only |
| **4. Browse** | Plugins repository with `index.json`, hash check, review status | First plugins in the repository | A reviewed plugin installs from the list and works offline |
| **Further out** | Audio transport and fast live views (waterfall, scrolling time), USB and HID, AI automation | Plugins for the instruments people use | — |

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

Asked before the first release. Answers still help with the NanoVNA plugin and presets:

1. **Device panel (section 6, 7.1):** which NanoVNA controls do you actually use from a PC? Start/stop, points, S11 vs S11+S21, calibration slot recall, anything else? Should the app ever *save* a calibration, or only recall one?
2. **Continuous (section 8):** how often does your NanoVNA-H deliver a sweep at 101 points? Is updating SWR and Smith in place, with Pause and Capture, what you'd use at the antenna?
3. **Antenna check (section 7.5):** is the two-marker preset right? Would you add anything: the SWR ≤ 2 bandwidth, a band (e.g. 28.0–29.7 MHz) shown on the chart, return loss next to SWR?
4. **Second device:** after the NanoVNA, which instrument would you build a plugin for, and do you have it on your bench?
5. **API reference (section 14):** for Quip, what makes an API reference work best: full type definitions, complete examples, a rules list, a test kit? Anything that tripped Quip up in the current codebase?
6. **Contract review:** the contract in `src/types/plugin.ts` is published with 0.7.0. What is missing for a NanoVNA? USB serial is still experimental, so it can change.
7. **The app since 0.6:** how do the pane grid (Edit layout, merged cells, Focus, Link X groups, Results panes), the eye diagram and equalizer, and the six demos (especially **VNA** and **Antenna**) work for you? What was confusing, missing or annoying?

---

## 18. Open questions (host side)

1. Prerelease channel for testers: a GitHub prerelease with `app.html` attached, or a preview deploy.

---

## 19. Idea list, not planned

Collected on 2026-12-22. All of these can be added after the first release without breaking plugins.

| Idea | What the user gets | What it needs |
|---|---|---|
| **Black box** | Record the messages between a plugin and its instrument, and replay them without the instrument | Host only; a size limit and a preview before sharing, since recordings can hold serial numbers |
| **Guided steps** | "Connect OPEN, then press Continue" during a calibration | An optional `ctx.prompt`; deadlines must pause while the user works |
| **Sweep a setting** | Read at 10, 20, 30 of any numeric setting and overlay the results | Host only at first; explicit limits and a stop button, because it changes power or voltage unattended |
| **Measurement receipt** | Device, firmware, plugin version, settings and time on every reading | Host only; may need a workspace migration |
| **Limit-line packs** | Regional EMC or product limits as data, with margins | A data-only contribution, using the same checks as analyses |
| **Fixture remover** | Measure a cable once, then see the live device without it | `networks` in `AnalysisResult` |
| **Listen to the match** | Pitch follows SWR while your eyes are on the antenna | Host only |
| **Plot description** | One plain sentence about the plot for screen readers | An optional `summary` in `AnalysisResult` |
| **Turntable to polar plot** | A rotator turns, the analyzer reads, the antenna pattern draws itself | An angle domain, and a plugin that reads two devices together |
