# Writing a device plugin

For AI-assisted plugin work, start with the [complete reference for AI assistants](plugin-reference-for-ai.md).

A device plugin is one JavaScript `.js` file. It is a classic script with no `import` or `export`. Call the global `definePlugin(definition)` once, synchronously. Set `apiVersion` to `1` and give the plugin its own `x.y.z` version. Keep the plugin ID stable so a later file can replace it. The supported types are in [`src/types/plugin.ts`](../../src/types/plugin.ts).

## Smallest working example

Save this as `demo-sweep.plugin.js`. It adds a synthetic one-port sweep. **Read** returns the same two samples each time.

```js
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
      async connect() {
        return {
          async identify() { return { model: 'Demo sweep' }; },
          async read() {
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

Open **App settings → Plugins → Install from file…**, select the file, verify the details, and click **Install**. Close Settings, pick **Demo sweep** from **Connect** and click **Read** in the Device panel. Installation works offline. See the [live devices guide](devices.md) for Continuous, Capture, and removal.

## Panel and session

Put a `panel` schema on the device, keyed by field ID. The app draws the controls and passes the current settings to the session. The session can return its own panel after connecting if controls depend on the instrument.

- Use `frequency` for Hz, `number` for numeric values (with `integer: true` for a point count), `choice` for string options, and `boolean` for toggles. Supply a `title`, a valid `defaultValue`, and any relevant bounds. `step` is accepted but not used yet. The `text` and `section` kinds and `shownWhen` are planned and refused for now.
- Use `readout` for a read-only value such as temperature, battery, calibration status or the instrument's mode, and publish it with `ctx.setReadouts?.({ temperature: 23.5 })` from `connect`, `identify`, `read`, `action` or a background task. Values are text up to 120 characters, finite numbers or `true`/`false`; `null` clears one, and keys you leave out keep their value. Keys must be readout fields of the panel. Readouts are never sent as settings, and the app clears them on disconnect. Write `?.` so the plugin also loads on Mergen Scope 0.7.0, which has no readouts.
- Use `action` for a button handled by `session.action(id, settings)`. Set `danger: true` if the app should ask first. The app calls `action` only while nothing else runs, only with the visible settings after they pass validation and `check`, and with the `read` deadline. The button is disabled, with the reason, while settings are refused or being checked, while reading, and when the session has no `action` handler.
- Use `session.check(settings)` for cross-field rules. Return `null` to accept settings or a reason such as `Stop must be above Start.` to refuse them while keeping the connection. It can return a promise. Continuous uses the last accepted settings while a new check runs.
- Return one sweep per `read(settings)`. The app calls it again in Continuous and updates the same file. Return only measured S-parameters and use the instrument's actual sample frequencies.
- Return metadata that describes this reading in `network.meta`. Each reading replaces the live file's metadata, so leave out keys that no longer apply.
- Throw an `Error` with a readable reason when a call cannot complete, for example when a bridge returns the wrong number of samples. Use `ctx.log(message)` for diagnostics, `ctx.onFailure?.(reason)` for a fatal problem noticed outside a call, and `ctx.signal` to observe cancellation. Keep `close()` short and safe to call after cancellation. The device panel's **Log** shows your log lines with the plugin version, transport, state and last read time.

## Talking to a local bridge

Use `transport: { kind: 'websocket', defaultPort: 8765 }` and take `link` from the context passed to `connect(ctx)`. The host opens `ws://127.0.0.1:8765/` when the user connects the device. `await link.send(value)` sends JSON and `await link.receive({ timeoutMs })` returns the next parsed JSON message. The timeout defaults to 30 seconds. Validate every reply, including its type, identifiers, array lengths, and numeric values. There is no app-level instrument protocol. The [Bench VNA Bridge example](../../examples/plugins/bridge-vna.plugin.js) documents its own identify, read and close requests at the top of the file.

For the companion program, bind the listening socket to `127.0.0.1` only. Any web page can try to connect to a local port, so check the WebSocket handshake's `Origin` header against an explicit allowlist before accepting it. Allow the exact Mergen Scope origins you use, including the port for local development. A page opened from disk can send an opaque origin such as `null`. A `null` origin does not identify Mergen Scope. Require separate authentication if your bridge needs to support file pages. Validate the bridge's incoming commands and bounds too.

## Limits and availability

- An external plugin runs in an isolated worker. It has no direct network, app storage, page, or workspace access. Use `none` for a device without a connection. USB serial is planned.
- A file may declare 1–8 devices and each panel up to 40 fields. Plugin and device IDs use lower-case letters, digits and hyphens, start with a letter or digit, and are at most 64 characters. See the type definitions for other bounds.
- The host allows ports 1024–65535. The socket has 5 seconds to open and accepts JSON text messages up to 16 MiB (UTF-8). It holds at most 100 messages your plugin has not received yet, and at most 64 MiB of them together, and up to 16 MiB of outgoing data the bridge has not read. Passing a limit closes the link with an error that names it.
- A reading can contain 2–20,001 strictly increasing, non-negative frequencies and 1–4 ports. Every measured component array must match the frequency count. Metadata has at most 50 entries with keys of 1–120 characters and text values up to 500 characters. An identity needs a model of 1–120 characters; firmware and serial number are optional, up to 120.
- For external plugins, `connect()` and `identify()` have 30 seconds each. `read()` and `action()` share the `readTimeoutMs` setting, which defaults to 30 seconds and accepts 1,000–600,000 ms, for built-in and external plugins alike. `check()` has 2 seconds and `close()` has 1 second.
- Installation errors name the device and field, for example `Device "sweep": Invalid device panel field "points": defaultValue must lie between min and max.`
- Store up to 20 installed plugins of up to 1 MiB each in a browser. If the browser blocks plugin storage, an installation lasts until that page closes.

## Editing and reloading

Save your changes, then click **Reload** next to your installed plugin in **App settings → Plugins**. Browsers that support the file picker can remember the original file across page reloads. If the app asks you to choose a file, pick the edited `.js` file. If the original file is missing or access was refused, click **Reload** again to choose it.

The app validates the file and asks you to confirm changes to the plugin ID or to its devices' transports or ports. If it accepts the file, it shows the version and keeps your **Off / On** choice. An active device disconnects. Connect again to try the new code. If validation fails or you cancel, the current plugin and connection stay in place, and the error says which plugin was not reloaded.

## Bundling plugins into app.html

Build Mergen Scope with `npm run build` and make sure Playwright Chromium is installed. To include the Bench VNA Bridge in a copy of the built app, run this from the repository root.

```sh
node scripts/bundle-plugins.mjs dist/app.html dist/bench-scope.html examples/plugins/bridge-vna.plugin.js
```

Add more plugin paths at the end of the command. Bundled plugins can use up to 20 MiB of UTF-8 source in total. The command validates each file and writes a new HTML file. The Plugins section shows these plugins as **Included**, and they start on. To update one, run the command again with the original built app as input.

PDF export loads files from the `lazy/` folder next to `app.html`. Keep the output HTML beside the input if you need PDF export.
