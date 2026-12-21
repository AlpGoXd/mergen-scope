# Live devices and the Simulated VNA

Mergen Scope can connect to live measurement devices, stream sweeps into a live workspace file, and capture snapshots for comparison. Use the built-in Simulated VNA to try the workflow, or install a plugin for your device.

> **Note:** The only built-in device right now is the **Simulated VNA**. It generates synthetic data from an analytical filter model for testing and demos and is **not a real hardware measurement**.

## Connecting to a device

1. Open **App settings → Plugins** (from the **Settings** button in the footer) and switch **Simulated VNA** to **On**. The **Connect** button appears in the top bar while at least one enabled plugin provides a device (your choice is saved in this browser).
2. Click **Connect** in the top bar and pick **Simulated VNA** (*Synthetic data, no hardware*).
3. The **Device** section opens at the top of the left panel, and the top bar button shows the device name with a status dot.
4. Only one device can be connected at a time; use **Disconnect** (from the Connect menu or the Device section's **⋯** menu) before switching devices. Turning a plugin off in **App settings → Plugins** also disconnects its active device and keeps the file.

## Installing a device plugin

1. Open **App settings → Plugins → Install from file…** and choose the plugin's `.js` file.
2. Review its author, version, devices and any connection ports, then choose **Install**. Files you install yourself are marked **Not reviewed by Mergen Scope**. The plugin starts on and its devices appear in **Connect**.
3. If the plugin uses a local bridge, start the companion program on this computer before you choose the device. If nothing answers, check that the program is listening on the port shown in the install question and connect again.

Installations are saved in this browser and available offline. If browser storage is unavailable, the Plugins section tells you they will last until the page closes. Use **Remove** to uninstall a plugin, or use **Reload** to read an updated file and keep your **Off / On** choice. Your browser may ask you to choose the file again. Removing or successfully reloading a plugin disconnects its active device and keeps any live file as a normal workspace file.

Plugins marked **Included** ship with this copy of the app. They start on and can be switched off. **Reset all to defaults** turns included plugins on and turns installed plugins and Simulated VNA off. It keeps installed files.

## Taking readings

- **Read:** runs a single sweep with the current panel settings and opens a live file (`Simulated VNA.s2p`).
- **Continuous / Pause:** streams sweeps into the same live file in place, without filling your undo history. While streaming, the file shows a **Live** badge in Files and pane headers show `· live`; pausing switches both to **Paused** / `· paused`.
- **Capture:** saves a static snapshot (`Simulated VNA captured …`) as a normal file you can compare against live sweeps or undo with **Ctrl+Z**.

## Settings, readouts and actions

- You can edit device settings during a continuous run. For the Simulated VNA these include frequencies, points, measured parameters (`S11 + S21` or `All`), noise floor, and drift.
- If a setting is invalid (for example **Stop** below **Start**), the field or form shows the reason and **Read** / **Continuous** stay disabled until fixed, while keeping the device connected and the last valid settings active.
- Readouts show values the device reports, such as the Simulated VNA's **Temperature** (its drift follows it) and **Sweeps** count. A readout shows **—** until the device sends a value, and readouts reset when you disconnect.
- Action buttons (such as **Restart drift**) run with the settings you see, and only after they are accepted. While settings are invalid or still being checked, or while a reading runs, the button is disabled and its tooltip says why. If you change settings while a confirmation is open, the action is not run; check the settings and run it again. While an action runs, the panel shows **Running …**.
- Each reading updates the live file's metadata too, such as the reference impedance and any values the device reports. **Capture** keeps the data and metadata of that moment.
- If something fails, the panel says which step failed (connection, identification, settings check, read, action or plugin). **⋯ → Log** (or **Log** in the error panel) shows the plugin and its version, the connection, the state, how long the last read took and the device's messages.
- When measuring `S11 + S21` only, unmeasured cells (`S12`, `S22`), derived families (`Mixed`, `Y`, `Z`, `ABCD`), and two-port network tools (**Stability**, **Reciprocity / Isolation**) are disabled with the reason instead of plotting invented zeros.

## Related

- [User guide](README.md)
- [Writing a device plugin](writing-a-device-plugin.md)
- [Touchstone files and the Smith chart](touchstone-and-smith-chart.md)
- [Analysis tools](analysis-tools.md)
