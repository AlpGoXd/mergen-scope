# Devices

Connecting to live instruments, streaming sweeps in place, and the built-in Simulated VNA.

## Rules

- Plugins are switched **Off / On** in **App settings → Plugins** (saved in browser storage under `mergen-plugins`, never in a workspace or undo history). The built-in **Simulated VNA** starts **off** by default.
- Turning a plugin off while its device is connecting, connected, or in error disconnects it immediately (same as Disconnect: closes the session once, keeps the live file as a normal file, removes the Device section).
- Plugins declare **schemas** (`FormSchema`) and optional cross-field checks (`session.check`); the host draws all UI (`PluginForm`) and keeps plugins React- and DOM-free.
- **Refused settings keep the connection:** values rejected by `validateFormValues` or `session.check` never start a read and never overwrite the last accepted settings. `Read` and `Continuous` stay in `ready` with the reason; live updates during a continuous run do not stop the run.
- Only **one device** connects at a time; other devices in Connect are disabled with `Disconnect <name> first`.
- Closing runs `session.close()` then `link.close()`, at most once each, with a 1.5 s timeout per step so a hanging plugin cannot block the next Connect. `onLost(reason)` transitions any active phase (including `ready`) to `error` and cleans up.
- Live readings update one live file in place without adding undo steps; **Capture** copies it to a normal undoable file.
- Unmeasured S-parameter cells (from `Not measured` metadata) are disabled in the Matrix (`S12 was not measured`), disable Mixed/Y/Z/ABCD, and disable two-port stability and reciprocity/isolation with `Needs all S-parameters`.

## Behaviour

- **Top bar:** **Connect** appears only while at least one enabled plugin contributes a device (never in embed mode). It shows `Connect`, `Connecting…`, or the active device name with a status dot, and opens `ConnectMenu` (device list, `Cancel`, or `Show device panel` and `Disconnect`); if Connect disappears while open, the menu closes.
- **Left panel:** the **Device** section sits above Files while connecting, connected, or in error, showing identity, `⋯` (`Log`, `Disconnect`), the declarative form, `Read` · `Continuous`/`Pause` · `Capture`, and status/error notices.
- **Live indicators & Y axis:** the live file gets a `Live`/`Paused` badge, pane header trace counts append `· live` or `· paused`, and unzoomed live charts expand Y monotonically until fit or view changes.
- **Built-in Simulated VNA:** models a 3-pole 1 GHz Butterworth filter with configurable noise floor, drift toggle, and `Restart drift` action (`Synthetic data, no hardware`).

## Code

`src/types/plugin.ts`, `src/plugins/registry.ts`, `src/stores/plugin-store.tsx`, `src/domain/device-runner.ts`, `src/domain/plugin-form.ts`, `src/domain/plugin-reading.ts`, `src/domain/live-traces.ts`, `src/domain/touchstone/unmeasured.ts`, `src/domain/chart/live-y-range.ts`, `src/stores/device-store.tsx`, `src/plugins/builtin/simulated-vna.ts`, `src/components/layout/ConnectMenu.tsx`, `src/components/shared/PluginForm.tsx`, `src/components/sidebar/DeviceSection.tsx`

## Tests

`device-runner`, `plugin-form`, `plugin-reading`, `plugin-settings`, `simulated-vna`, `live-y-range`, `device-store-mounted`, `device-ui-mounted` (unit) · `device-panel` (e2e)
