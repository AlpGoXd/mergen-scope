# Writing a plugin

For AI-assisted plugin work, start with the [plugin reference for AI assistants](plugin-reference-for-ai.md).

A Mergen Scope plugin is one classic JavaScript `.js` file with no `import` or `export`. Call the global `definePlugin(definition)` once, synchronously, at the top level. Set `apiVersion: 1` and give the plugin its own `x.y.z` `version`. Keep the plugin `id` stable so later files can replace it.

One plugin can contribute any mix of four kinds:

- **Devices** (`contributes.devices`): stream S-parameter networks, frequency traces or time waveforms into a live workspace file.
- **Parsers** (`contributes.parsers`): open custom file formats from **Open** (`Ctrl+O`) or drag-and-drop.
- **Analyses** (`contributes.analyses`): add cards to **+ Add analysis** with values, tables, marks, shaded bands, pass/fail checks and derived traces.
- **Exporters** (`contributes.exporters`): add download formats under **Export… → Plugin formats**.
- **Presets** (`contributes.presets`): set up panes and markers from workspace traces.
- **Modes** (`contributes.modes`): apply a preset and show a simplified workspace with a guide.

## Authoring kit and examples

- Type definitions: [`plugin-sdk/mergen-plugin.d.ts`](../../plugin-sdk/mergen-plugin.d.ts) (generated from [`src/types/plugin.ts`](../../src/types/plugin.ts)). Add these two lines at the top of a plain `.js` file for full checking without imports:
  ```js
  /// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
  // @ts-check
  ```
  For a device's `connect`, add `/** @param {DeviceContext<null>} ctx @returns {Promise<DeviceSession>} */` (or `DeviceContext<MessageLink>` for WebSocket) so TypeScript narrows `ctx.link` and checks `read()` return shapes in JavaScript.
- Test kit: [`plugin-sdk/test-kit.mjs`](../../plugin-sdk/test-kit.mjs) (zero dependencies, Node 20+). Validate a manifest from the command line or drive devices, parsers, analyses and exporters from tests.
- Simulated devices: run the app with `npm run dev` and switch on **Simulated VNA**, **Simulated spectrum analyzer** or **Simulated oscilloscope** in **App settings → Plugins** (source in [`src/plugins/builtin/`](../../src/plugins/builtin/)).
- Complete plugins from the [Mergen Scope plugin store](https://github.com/AlpGoXd/mergen-plugins#plugins):
  - [`vna-bridge.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/vna-bridge/vna-bridge.plugin.js) — VNA device over a local WebSocket bridge
  - [`esp32-voltage.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/esp32-voltage/esp32-voltage.plugin.js) — voltage on an ESP32 pin over USB serial
  - [`simulated-spectrum-analyzer.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/simulated-spectrum-analyzer/simulated-spectrum-analyzer.plugin.js) — simulated spectrum analyzer with trace readings
  - [`simulated-oscilloscope.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/simulated-oscilloscope/simulated-oscilloscope.plugin.js) — simulated oscilloscope with configurable channels and trigger settings
  - [`mlog-import.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/mlog-import/mlog-import.plugin.js) — text log file parser
  - [`antenna-swr-bandwidth.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/antenna-swr-bandwidth/antenna-swr-bandwidth.plugin.js) — network analysis with marks, bands and checks
  - [`csv-report-export.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/csv-report-export/csv-report-export.plugin.js) — configurable CSV report exporter

## Smallest working example

Save this as `demo-sweep.plugin.js`. It adds a synthetic one-port sweep.

```js
/// <reference path="./mergen-plugin.d.ts" />
// @ts-check
definePlugin({
  id: 'demo-sweep',
  name: 'Demo sweep',
  version: '1.0.0',
  apiVersion: 1,
  author: 'Example',
  description: 'A two-point synthetic S11 sweep.',
  contributes: {
    devices: [{
      id: 'sweep',
      name: 'Demo sweep',
      transport: { kind: 'none' },
      /** @param {DeviceContext<null>} ctx @returns {Promise<DeviceSession>} */
      async connect(ctx) {
        return {
          async identify() { return { model: 'Demo sweep' }; },
          async read() {
            ctx.signal.throwIfAborted();
            return {
              kind: 'network',
              network: {
                name: 'Demo sweep', ports: 1, z0: 50,
                freqHz: [100e6, 200e6],
                s: { S11: { re: [0.1, 0.2], im: [0, 0] } },
              },
            };
          },
          async close() {},
        };
      },
    }],
  },
});
```

Open **App settings → Plugins → Install from file…**, pick the file, review the details and click **Install**. Close Settings, choose **Demo sweep** from **Connect** in the top bar, and click **Read** in the **Device** section. Installation works offline. See [Live devices](devices.md) for **Continuous**, **Capture**, and removal.

## Forms

Plugins never write HTML or CSS. Declare a `FormSchema` keyed by field ID and the app renders it natively in every theme.

- `number`: numeric input (`defaultValue`, optional `unit`, `min`, `max`, `step`, `integer`). `step` sets arrow-key increment.
- `frequency`: frequency input in Hz that accepts engineering suffixes (`defaultValue`, optional `min`, `max`).
- `choice`: dropdown (`options`, `defaultValue`).
- `boolean`: toggle (`defaultValue`).
- `text`: single-line text input (`defaultValue`, optional `maxLength` 1–500, default 120).
- `section`: heading for the fields that follow. Carries no setting value and hides automatically if every field under it is hidden.
- `readout` *(device panels only)*: read-only value published with `ctx.setReadouts({ id: value })`. Shows **—** until set.
- `action` *(device panels only)*: button handled by `session.action(id, settings)`. Set `danger: true` to ask before running.

Give every field a one-line `help`: it is the explanation shown when the user points at the field or button (up to 200 characters). Every field also accepts `shownWhen: { field, values }` targeting an unconditional `choice` or `boolean` field in the same form. Hidden fields keep their value, are still validated and are still passed to your code.

## Context and compatibility

Every handler receives a `PluginContext` (`ctx`):

- `ctx.appVersion`: the Mergen Scope version of the plugin API (`x.y.z`). Another app that runs these plugins gives the version it supports, not its own.
- `ctx.has(feature)` returns `false` for unknown names. Current names include `traces`, `readouts`, `settings`, `panel`, `progress`, `binary-messages`, `parsers`, `analyses`, `exporters`, `partial-readings`, `trigger-markers`, `skipped-readings`, `stop-reading`, `serial`, `presets` and `modes`.
- `ctx.signal`: `AbortSignal` aborted when the user cancels, disconnects or a deadline expires. Check `ctx.signal.throwIfAborted()` in long loops.
- `ctx.settings`: read-only object of the plugin's current top-level `settings` values (empty when none are declared).
- `ctx.log(message)`: diagnostic line (shown in the device panel's **Log**).
- `ctx.setProgress(fraction, text?)`: report `0` to `1` or `null` (indeterminate) with optional text, throttled to 10 updates per second.

The first public plugin API is Mergen Scope **0.7.0**, and everything on this page works there except presets, modes and plugin settings, which need **0.8.0**. If your plugin needs something added later, set `minAppVersion: 'x.y.z'` at the top level, or check `ctx.has(…)` and do without it. `minAppVersion` always means a Mergen Scope version, also in other apps that run these plugins.

## Plugin settings and remembered values

Add an optional `settings?: FormSchema` next to `contributes` in `definePlugin` to let users configure plugin-wide defaults (same field kinds and validation as analysis and exporter forms — no `readout`, `action` or `marker`).

- Plugins that declare settings show **Settings…** at the top of their **⋯** and right-click menus in **Plugins** and **App settings → Plugins** (including bundled plugins).
- Code contributions (devices, parsers, analyses and exporters) receive the saved values as read-only `ctx.settings`.
- **Declarative link:** if a preset input, analysis parameter, device panel field or exporter option in the same plugin has the same key and the same field kind as a setting, it starts from that setting's value (whenever it validates for that field) instead of its own `defaultValue`.
- **Remembered values:** non-linked device panel values (per plugin + device) and exporter options (per plugin + exporter) are remembered across browser reloads automatically. Linked fields are not remembered separately — they always start from the setting. Any saved value that no longer validates after a plugin update is dropped silently (including when `ctx.setPanel` replaces a panel at run time).
- Settings and remembered values stay in browser storage (never in workspace files or undo history). Removing a plugin deletes them; reloading or replacing keeps them. A settings change applies to the next connect, read of defaults, analysis run or export.

## Devices

A device returns either a `network` (`PluginNetwork`) or `traces` (`kind: 'traces'`, 1–64 frequency or time curves sharing one domain, with `Float32Array`/`Float64Array` or plain arrays and optional uniform `x: { start, step }`).

- `session.check(settings)` validates cross-field rules. Return `null` to accept or a short reason to refuse while keeping the connection open. An async `check` can run while `read` is waiting, so do not let both talk to the instrument at once.
- `session.read(settings, { signal })` returns one reading, or says that there is none: see below. **Continuous** calls it repeatedly and updates the device's data in place while the domain and units (or network ports and measured keys) stay the same. A trace reading may add or drop channels between readings: use a stable `id` per channel.
- `session.action(id, settings)` handles panel buttons. The host runs it only when idle and only with validated, checked visible settings.
- `ctx.setReadouts(values)` updates `readout` fields (`string`, finite `number`, `boolean`, or `null` to clear).
- `ctx.setSettings(values)` pushes instrument-side setting edits to the panel (validated like user edits; newer user edits win).
- `ctx.setPanel(schema)` replaces the panel, keeping still-valid values of fields whose kind stayed the same.
- `ctx.setPartialReading(reading, endX?)` shows the points measured so far while `read` runs: see below.
- `ctx.onFailure(reason)` reports a fatal background failure even while idle.

### No new data, and stopping

An error thrown by `read` ends the connection, so throw only when the instrument can no longer be used. When it just has nothing new, for example because no trigger came, return a skipped reading. The last data stays, the card shows your reason, and **Continuous** goes on:

```js
if (!triggered) return { kind: 'skipped', reason: 'No trigger' };
```

`read` gets a second argument with a `signal`. It is aborted when the user presses **Stop** or **Pause** during the reading, and on **Disconnect**. Tell the instrument to stop, then return or throw; after **Stop** an error does not end the connection. Without this, **Pause** waits until the reading is finished.

```js
async read(settings, { signal }) {
  signal.addEventListener('abort', () => void ctx.link.send({ op: 'stop' }), { once: true });
  // …
}
```

After a stop, the instrument may still send the old answer. Number your requests, or read until the stop is confirmed, so the next `read` does not take it for its own.

### Trigger marks on the chart

An oscilloscope plugin can let the user drag its trigger on the chart. Add `marker` to the two number fields:

```js
panel: {
  position: { kind: 'number', title: 'Trigger position', unit: '%', defaultValue: 50, min: 0, max: 100, marker: 'trigger-position' },
  level: { kind: 'number', title: 'Trigger level', unit: 'V', defaultValue: 0, min: -10, max: 10, marker: 'trigger-level' },
}
```

- `trigger-position` is where time zero sits in the record, in percent from the left edge. Convert it if your instrument uses a delay in seconds.
- `trigger-level` is a value on the Y axis. The mark shows only when the field's `unit` equals the `yUnit` of the traces.
- Dragging a mark changes the field like typing in it, so `check` and the next `read` receive the new value. Older versions of the app ignore `marker`.

### Long captures and slow sweeps

When a reading takes more than about half a second, send the points you already have. The chart draws them from left to right with a line at the newest point, over the dimmed previous reading:

```js
async read(settings, { signal }) {
  const y = new Float32Array(settings.points);
  const reading = (count) => ({
    kind: 'traces', name: 'Scope',
    traces: [{ id: 'ch1', name: 'Channel 1', domain: 'time', x: { start: 0, step }, y: y.subarray(0, count), yUnit: 'V' }],
  });
  for (let count = 0; count < y.length;) {
    signal.throwIfAborted();
    count = await receiveBlock(y, count);
    ctx.setProgress(count / y.length, 'Capturing');
    if (count >= 2) ctx.setPartialReading(reading(count), (y.length - 1) * step);
  }
  return reading(y.length);
}
```

- Send the same shape as the finished reading (same trace IDs and units, or the same S-parameters), always from its first point and with at least two points.
- `endX` is the last x of the finished reading, in seconds or hertz. It keeps the axis still. Leave it out if you do not know it.
- For an oscilloscope, put the trigger at time zero: with the trigger in the middle, `x.start` is negative.
- Call it as often as you like: the app shows at most ten updates a second and skips the rest.
- `read` must still return the finished reading. Only that one is saved, analysed and copied by **Capture**.
- Set `readTimeoutMs` if a reading can take longer than the default, and stop when the `signal` given to `read` is aborted.

### Talking to a USB serial port

`transport: { kind: 'serial', baudRate: 115200 }` lets the user pick a USB serial port when they connect the device. The app opens and closes it; your plugin gets `ctx.link`:

| Call | What it does |
|---|---|
| `write(data)` | Sends text or a `Uint8Array`. Adds no line ending |
| `readLine(options?)` | The next line, without its ending |
| `readUntil(text, options?)` | Everything up to `text`, for example a prompt |
| `readBytes(length, options?)` | Exactly `length` bytes |
| `clear({ quietMs }?)` | Throws away what the device sent, until it is quiet |

```js
async identify() {
  await ctx.link.clear(); // many boards print text when the port opens
  await ctx.link.write('id\n');
  return { model: await ctx.link.readLine({ timeoutMs: 1000 }) };
}
```

- `options` are `{ timeoutMs, signal }`. Pass the `signal` you get in `read`, so **Stop** ends the waiting. Tell the instrument to stop too, and call `clear()` before the next request.
- `match: [{ usbVendorId, usbProductId }]` shortens the browser's list to your instrument. Leave it out if you are not sure about the IDs.
- **Reconnect** opens the same port again without asking. After the cable was pulled, the browser may treat the device as a new one, and then its list opens again. **Connect** always asks.
- It works in Chrome, Edge and Firefox on a computer. Only one program can use a port at a time, so close the Arduino Serial Monitor.
- This part is **experimental**: it was tested with an ESP32-C5 board and may still change until it has been used with more instruments.

### Talking to a local bridge

For instruments a browser cannot reach, such as GPIB, LAN or a vendor driver, write a small program that runs on the same computer.

Use `transport: { kind: 'websocket', defaultPort: 8765 }` (add `binary: true` to exchange `Uint8Array` frames alongside JSON). The host connects only to `ws://127.0.0.1:<defaultPort>/` when the user connects the device. Use `await ctx.link.send(value)` and `await ctx.link.receive({ timeoutMs })`, and validate every reply. See [`vna-bridge.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/vna-bridge/vna-bridge.plugin.js).

Bind any companion bridge to `127.0.0.1` only and check the WebSocket `Origin` header against an explicit allowlist (for example `https://mergenscope.com` and `http://localhost:5173`). A file opened from disk can send an opaque `null` origin, which does not identify Mergen Scope; require separate authentication if you support `file://` pages. Validate every incoming command and bound in the bridge too.

## File parsers

Declare `id`, `name`, `extensions` (dot-prefixed), optional `detect({ fileName, head }, ctx)`, and `parse({ fileName, bytes }, ctx)`.

- The app always tries built-in formats first.
- For unknown files, it tries enabled parsers whose `extensions` match, in install order, before the import wizard.
- A parser cannot use `.json`, or an extension that ends in it: those files are saved workspaces.
- `detect` gets at most the first 64 KiB and returns `true` or `false`. If omitted, any file with a matching extension goes straight to `parse`.
- `parse` gets the complete bytes and returns `PluginData` (`network` or `traces`). Saved workspaces keep the imported data without needing the plugin.

## Analyses

Declare `id`, `title`, `description`, `accepts` (`'spectrum'`, `'waveform'`, `'network'`), optional `secondTrace: { title }`, optional `params` (no `readout` or `action`), and `compute(input, params, ctx)`.

- Plugin analyses appear in **+ Add analysis** with the plugin name as a caption.
- `input` contains `trace` (`PluginTraceInput` with `Float64Array` axes), optional `secondTrace`, optional `network` and `parameter` (when the trace comes from a network), `markers` and `visibleRange`.
- Return any subset of `values`, `table`, `marks`, `bands`, `checks` (`'pass' | 'fail' | 'unknown'`), `traces` (added to the workspace when the user clicks **Add traces**) and `note`.
- Never invent values outside the measured range. Mark interpolated values clearly and use `'unknown'` when the data does not cover a limit.
- Throw an `Error` with a short message when a measurement cannot run; the card displays it and offers **Retry**. On live sources the card samples at most once a second and shows **Updates every 1 s**.

## Exporters

Declare `id`, `title`, `fileExtension` (leading dot), optional `options` (no `readout` or `action`), and `export(input, options, ctx)`.

- Enabled exporters appear under **Export… → Plugin formats** and act on **This pane** (the target pane's visible traces and their source networks), with **No preview for plugin formats** until the user clicks **Save <ext>**.
- Return `{ data, fileName? }` where `data` is a UTF-8 string or `Uint8Array`. The app sanitizes `fileName` and always applies your declared `fileExtension`. Executable and active web extensions (`.exe`, `.bat`, `.cmd`, `.ps1`, `.js`, `.sh`, `.html`, `.svg`, `.xml` and similar) are refused in the manifest.

## Presets and modes

Use [the Antenna check template](plugin-reference-for-ai.md#preset-and-mode) as a starting point. A preset declares input fields, trace requirements, a pane grid and markers, and can open the plugin's own analysis cards with `analyses: [{ analysis: 'bandwidth', trace: 's21' }]`. Pane coordinates are zero-based. Optional `span: [rows, columns]` defaults to `[1, 1]`. Spans must fit the grid without overlapping other panes. When applying a preset, the app prompts for a source when several traces match and shows a warning when a trace is missing. Applying a preset is one Undo step.

A mode names a preset from the same plugin and shows only that preset's panes. Opened and dropped files and incoming device data fill the panes and markers automatically. If several sources match, the guide uses the newest and offers a selector. An input change moves the markers that use it without adding an Undo step. With `snap: 'nearest-sample'`, the guide shows the marker's actual X position.

Apply or enter from **Presets & modes**. **Full workspace** restores the previous layout and keeps data added during the visit. A save writes the full layout and latest data. Loading a workspace updates the backing layout and refreshes the mode. See the [preset and mode schema](../design/plugin-system.md#75-presets) for bounds and supported pane types.

In a mode, **Clear marks** in the Mark group removes the markers and lines the user added; the mode's readout markers stay.

## Testing with the test kit

Download [`vna-bridge.plugin.js`](https://github.com/AlpGoXd/mergen-plugins/blob/main/plugins/vna-bridge/vna-bridge.plugin.js) to your working directory, then check its manifest from the terminal:

```sh
node plugin-sdk/test-kit.mjs vna-bridge.plugin.js
```

It prints every declared contribution, or exits non-zero with the app's exact refusal reason.

Import `plugin-sdk/test-kit.mjs` in Node 20+ tests to run your plugin against Mergen Scope's real validators (pass `{ settings: { ... } }` in the options argument to supply plugin settings):

```js
import {
  loadPlugin, createFakeLink, createFakeSerial, connectDevice,
  runParser, runAnalysis, runExporter,
  sampleTimeTrace, sampleSpectrumTrace, sampleOnePortNetwork, sampleTwoPortNetwork,
} from './plugin-sdk/test-kit.mjs';
```

> **Security warning:** `plugin-sdk/test-kit.mjs` runs plugin code in Node using `node:vm`, which is **not a security boundary**. Use it only on your own plugins or plugins you trust. In the browser, Mergen Scope runs external plugins inside a sandboxed iframe and Web Worker with no direct network, DOM or storage access.

## Limits

| Area | Limit |
| --- | --- |
| Storage | Up to 20 installed plugins of up to 1 MiB (UTF-8) each; up to 20 MiB total when bundled |
| Contributions | At least 1 total. Up to 8 devices, 8 parsers, 16 analyses, 8 exporters, 8 presets and 8 modes |
| IDs | Plugin and contribution IDs: `^[a-z0-9][a-z0-9-]{0,63}$`. Field IDs: `^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$` (`__proto__`, `constructor`, `prototype`, `_form` reserved). Trace IDs: `^[a-zA-Z0-9_-]{1,40}$` |
| Forms | At most 40 fields; `text.maxLength` 1–500 (default 120); `choice.options` 1–100 distinct (1–120 chars each); `shownWhen.values` 1–100 |
| Network reading | 1–16 ports, `z0 > 0`, 2–100,001 strictly increasing non-negative Hz, points × ports² up to 1,000,000, at least 1 entry named `S11`, `S21`, … (`S10_1` when a port has two digits); up to 50 metadata entries (key 1–120 chars, string up to 500 chars or finite number) |
| Trace reading | 1–64 traces in one domain, at least 2 points each, at most 1,000,000 points total; `yUnit` up to 20 chars |
| WebSocket link | Loopback `127.0.0.1`, port 1024–65535; 5 s open timeout; 30 s default receive timeout; 16 MiB max message (JSON: up to 700,000 values and about 8 million text characters); 100 messages / 64 MiB unread queue; 16 MiB send buffer |
| Parser | 1–16 distinct extensions, up to 32 characters each (multi-part such as `.a.xyz` is allowed); `detect` 64 KiB head / 2 s; `parse` 100 MiB / 60 s |
| Analysis | `compute` 10 s; up to 40 values, 20 × 1,000 table, 50 marks, 20 bands, 20 checks, 8 traces, 500-char note; labels/units/headings/details up to 120 chars, text values/cells up to 500 chars; 64 plugin cards per workspace |
| Exporter | `export` 60 s; up to 64 MiB UTF-8 text or `Uint8Array`; cleaned base name up to 120 chars |
| Device deadlines & updates | Manifest 5 s; `connect` and `identify` 30 s; `check` 2 s; `read` and `action` `readTimeoutMs` (default 30 s, 1,000–600,000 ms); `close` 1 s; readouts up to 40 entries / 120 chars / 16 KiB; progress text 120 chars at 10/s; 2,000 worker messages/s |

## Editing, reloading and bundling

Save changes and choose **Reload** from your plugin's **⋯** menu in **App settings → Plugins**. Browsers with the file picker can remember the file across reloads; otherwise choose it again. Changes to the plugin ID, transports or ports ask for confirmation.

To bundle plugins into a standalone `app.html` copy (after `npm run build`, with Playwright Chromium installed):

```sh
npm run bundle:plugins -- dist/app.html dist/custom-scope.html vna-bridge.plugin.js
```

To make a copy that opens directly as the antenna tool, save [the Antenna check template](plugin-reference-for-ai.md#preset-and-mode) as `antenna-check.plugin.js` in your working directory and choose its mode ID. Add `--full-workspace` if the built app should offer a **Full workspace** button.

```sh
npm run bundle:plugins -- dist/app.html dist/antenna.html antenna-check.plugin.js --mode antenna-simple
```

Bundled plugins appear as **Included** and start **On**. Keep the output HTML beside `lazy/` if you need PDF export.
