# Devices

Connecting to live instruments, streaming sweeps in place, and the built-in Simulated VNA.

## Rules

- Built-in and installed device plugins use the same Connect menu and Device panel. A WebSocket plugin gets a message link only when the user connects its device. The host opens it on `127.0.0.1` at the port declared at install time. See [plugin formats and runtime](../plugin-system.md).
- Turning a plugin off while its device is connecting, connected, or in error disconnects it immediately (same as Disconnect: closes the session once, moves its data to Files, removes its card). Removing or replacing a plugin disconnects its device before changing the installation.
- Plugins declare **schemas** (`FormSchema`) and optional cross-field checks (`session.check`); the host draws all UI (`PluginForm`) and keeps plugins React- and DOM-free.
- **Refused settings keep the connection:** values rejected by `validateFormValues` or `session.check` never start a read and never overwrite the last accepted settings. `Read` and `Continuous` stay in `ready` with the reason; live updates during a continuous run do not stop the run.
- `session.check` may return a promise. Only the latest check counts, and Continuous uses the last accepted settings while it waits. A thrown error or a check taking more than 2 s transitions the device to `error` and closes the connection.
- **Up to four devices** connect at once. Each has its own session, settings, log, readouts and data; an error, a removed trace or a disconnect in one never touches another. With four connected, the others in Connect are disabled with `Up to 4 devices at once. Disconnect one first`. One device connects once: two of the same instrument need two devices in the plugin.
- **A device and its data are one thing.** While a device is connected, its live data is drawn in its card and is not listed, counted or closed with Files. Disconnect moves the last data to Files. Captures go to Files at once.
- **Reconnect continues:** a failed device keeps its data in its card. After Reconnect, readings with the same shape continue the same data, and settings that still fit the form are kept.
- Closing runs `session.close()` then `link.close()`, at most once each, with a 1.5 s timeout per step so a hanging plugin cannot block the next Connect. `onLost(reason)` transitions any active phase (including `ready`) to `error` and cleans up.
- Live readings update the device's data in place without adding undo steps; **Capture** copies it to a normal undoable file.
- Unmeasured S-parameter cells (from `Not measured` metadata) are disabled in the Matrix (`S12 was not measured`), disable Mixed/Y/Z/ABCD, and disable two-port stability and reciprocity/isolation with `Needs all S-parameters`.

## Behaviour

- **Top bar:** **Connect** appears only while at least one enabled plugin contributes a device (never in embed mode). It shows `Connect`, `Connecting…`, the device name, or `N devices`, with a status dot (red if any device failed). It opens `ConnectMenu`: connected devices first, each with its state and `Disconnect` or `Cancel`, then the devices that can be added. Choosing a connected device shows its card; if Connect disappears while open, the menu closes.
- **Explanations:** every button in the device card has a normal hint (`title`) that shows when the pointer rests on it, like the toolbar. A disabled button says why instead. Fields and actions show the plugin's `help`; an action without one says `Run "<title>" on the device`.
- **No drop box while measuring:** with a device connected and no files, Files shows one line (`No files yet. Capture saves a copy here.`) and its **Open** button; dropping files still works.
- **Left panel:** the **Device** section (**Devices** with a count for more than one) sits above Files with one card per device: identity, `⋯` (`Log`, `Disconnect`), the declarative form, `Read` · `Continuous`/`Pause` · `Capture`, status/error notices, then its data with the Live mark, Matrix and `⋯` (Info, Rename, `Remove data…`). The arrow by the name folds the form and readouts; a refused setting opens it again.
- **Live indicators & Y axis:** every pane that shows device data has a **Live mark** after its name, in all pane types: a tile in the tint's accent with a broadcast sign and `Live` while any device updates it, a neutral outlined tile with two bars and `Paused` otherwise. The live tile is pale with an accent outline in normal contrast and solid accent in high contrast; it is never green, because green is the success status. In a small pane the word goes right after the scale text and the tile stays, down to 4 × 4 and larger grids. Fill and shape carry the state, so it reads without colour; on the accent-filled high-contrast header the mark is drawn in `--on-ink`. It does not move or blink. The device card uses the same mark. Also, and unzoomed live charts expand Y monotonically until fit or view changes.
- **Reading in progress:** a device may send the points so far (`ctx.setPartialReading`). Charts draw them left to right with a 2 px accent line and a small triangle at the newest point. The rest of the previous reading stays after the line, dimmed with the plot colour, only when that reading is all the pane shows. A previous reading that starts later than the new one (another timebase or span) is not drawn. The X axis covers the whole reading from the start. The workspace keeps the last complete reading, and Capture waits for the first complete one.
- **The card does not move:** once a device has shown a progress bar or its text, their space stays reserved while idle, and in Continuous the bar stays between readings.
- **Built-in Simulated Oscilloscope:** two channels; time zero is the trigger, on a rising edge. **Trigger position** (0–100 %, default 50) sets where it sits in the record.
- **Simulated reading time:** all three take as long as the real instrument would: record length ÷ sample rate on the oscilloscope, **Sweep time** (0.1–60 s) on the VNA and the spectrum analyzer. Readings of 0.3 s and longer are drawn while they are measured.
- **Built-in Simulated VNA:** models a 3-pole 1 GHz Butterworth filter with configurable noise floor, drift toggle, and `Restart drift` action (`Synthetic data, no hardware`).

## Code

`src/types/plugin.ts`, `src/plugins/registry.ts`, `src/stores/plugin-store.tsx`, `src/domain/device-runner.ts`, `src/domain/plugin-form.ts`, `src/domain/plugin-reading.ts`, `src/domain/live-traces.ts`, `src/domain/live-preview.ts` (points of a running reading), `src/domain/touchstone/unmeasured.ts`, `src/domain/chart/live-y-range.ts`, `src/stores/device-store.tsx` (the connected devices), `src/stores/device-connection.ts` (one device), `src/plugins/builtin/simulated-vna.ts`, `src/components/layout/ConnectMenu.tsx`, `src/components/shared/PluginForm.tsx`, `src/components/sidebar/DeviceSection.tsx`

## Tests

`device-runner`, `plugin-form`, `plugin-reading`, `plugin-settings`, `simulated-vna`, `simulated-trace-devices`, `live-preview`, `device-updates`, `live-y-range`, `device-store-mounted`, `device-ui-mounted`, `devices-multi` (unit) · `device-panel`, `device-traces`, `devices-multi` (e2e)
