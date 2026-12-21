# Live devices and simulated instruments

Mergen Scope can connect to live measurement devices, stream sweeps into a live workspace file, and capture snapshots for comparison. A device can stream **S-parameter networks**, **frequency-domain spectrum traces**, or **time-domain waveforms**. Use the built-in simulated devices to try the workflow, or install a plugin for your instrument.

> **Note:** The built-in devices (**Simulated VNA**, **Simulated Spectrum Analyzer**, and **Simulated Oscilloscope**) generate synthetic data for testing and demos and are **not real hardware measurements**.

## Connecting to a device

1. Open **App settings → Plugins** (from the **Settings** button in the footer) and switch a device plugin (such as **Simulated VNA**, **Simulated Spectrum Analyzer**, or **Simulated Oscilloscope**) to **On**. The **Connect** button appears in the top bar while at least one enabled plugin provides a device (your choice is saved in this browser).
2. Click **Connect** in the top bar and pick a device.
3. The **Device** section opens at the top of the left panel, and the top bar button shows the device name with a status dot.
4. Only one device can be connected at a time; use **Disconnect** (from the Connect menu or the Device section's **⋯** menu) before switching devices. Turning a plugin off in **App settings → Plugins** also disconnects its active device and keeps the file.

## Installing a plugin

1. Open **App settings → Plugins → Install from file…** and choose the plugin's `.js` file.
2. Review its author, version, contributions and any connection ports, then choose **Install**. Files you install yourself are marked **Not reviewed by Mergen Scope**. The plugin starts **On** and its devices appear in **Connect**.
3. If a device plugin uses a local bridge, start the companion program on this computer before you choose the device. If nothing answers, check that the program is listening on the port shown in the install dialog and connect again.

Installations are saved in this browser and available offline. If browser storage is unavailable, the Plugins section tells you they will last until the page closes. Use **Remove** to uninstall a plugin, or use **Reload** to read an updated file and keep your **Off / On** choice. Your browser may ask you to choose the file again. Removing or successfully reloading a plugin disconnects its active device and keeps any live file as a normal workspace file.

Plugins marked **Included** ship with this copy of the app. They start **On** and can be switched off. **Reset all to defaults** turns included plugins on and turns installed and built-in plugins off. It keeps installed files.

## Taking readings

- **Read:** runs a single reading with the current panel settings and opens a live file (for example `Simulated VNA.s2p`, a spectrum sweep, or multi-channel time waveforms).
- **Continuous / Pause:** streams readings into the same live file in place, without filling your undo history. While streaming, the file shows a **Live** badge in Files and pane headers show `· live`; pausing switches both to **Paused** / `· paused`. If a device changes its domain, trace IDs, units or measured S-parameter set, the new shape opens a new live file.
- **Capture:** saves a static snapshot (`… captured …`) as a normal file you can compare against live readings or undo with **Ctrl+Z**.

All normal tools work on live traces: Smith and S-parameter tools on live networks, spectrum tools (Peak table, Bandwidth, Channel power) on live frequency traces, and time-domain tools (Waveform, FFT, Eye diagram) on live time traces.

## Settings, readouts and actions

- You can edit device settings during a continuous run. A device can also adjust its own settings or panel controls when a mode or span changes.
- If a setting is invalid (for example **Stop** below **Start**), the field or form shows the reason and **Read** / **Continuous** stay disabled until fixed, while keeping the device connected and the last valid settings active.
- Readouts show values the device reports, such as the Simulated VNA's **Temperature** and **Sweeps** count. A readout shows **—** until the device sends a value, and readouts reset when you disconnect.
- Action buttons (such as **Restart drift**) run with the settings you see, and only after they are accepted. While settings are invalid or still being checked, or while a reading runs, the button is disabled and its tooltip says why. If you change settings while a confirmation is open, the action is not run; check the settings and run it again. While an action runs, the panel shows **Running …**.
- Long readings and actions can show a progress bar below the buttons.
- Each reading updates the live file's metadata too. **Capture** keeps the data and metadata of that moment.
- If something fails, the panel says which step failed (connection, identification, settings check, read, action or plugin). **⋯ → Log** (or **Log** in the error panel) shows the plugin and its version, the connection, the state, how long the last read took and the device's messages.
- When measuring `S11 + S21` only, unmeasured cells (`S12`, `S22`), derived families (`Mixed`, `Y`, `Z`, `ABCD`), and two-port network tools (**Stability**, **Reciprocity / Isolation**) are disabled with the reason instead of plotting invented zeros.

## Related

- [User guide](README.md)
- [Writing a plugin](writing-a-plugin.md)
- [Touchstone files and the Smith chart](touchstone-and-smith-chart.md)
- [Analysis tools](analysis-tools.md)
