# Live devices and simulated instruments

Mergen Scope can connect to live measurement devices, stream sweeps into the workspace, and capture snapshots for comparison. A device can stream **S-parameter networks**, **frequency-domain spectrum traces**, or **time-domain waveforms**. Use the built-in simulated devices to try the workflow, or install a plugin for your instrument.

> **Note:** The built-in devices (**Simulated VNA**, **Simulated Spectrum Analyzer**, and **Simulated Oscilloscope**) generate synthetic data for testing and demos and are **not real hardware measurements**.

## Connecting to a device

1. Open **App settings → Plugins** (from the **Settings** button in the footer) and switch a device plugin (such as **Simulated VNA**, **Simulated Spectrum Analyzer**, or **Simulated Oscilloscope**) to **On**. The **Connect** button, a chain, appears in the top bar while at least one enabled plugin provides a device (your choice is saved in this browser).
2. Click **Connect** in the top bar and pick a device.
3. The **Device** section opens at the top of the left panel, and the links of the chain in the top bar join. An outline means a device is measuring, a number counts several devices, and a red **!** means one failed.
4. To add another device, open the same button again. Up to four devices can be connected at once. Each has its own card with its own settings, readouts and data, and works on its own: pausing or losing one does not affect the others. The arrow beside a device's name hides its settings to save space.
5. **Disconnect** is in the Connect menu and in each card's **⋯** menu. The device's last data then moves to **Files**, so nothing is lost, and undo keeps it. Connecting the device again brings back its settings until you close the page. Turning a plugin off in **App settings → Plugins** does the same.

## Installing a plugin

1. Open **App settings → Plugins → Install from file…** and choose the plugin's `.js` file.
2. Review its author, version, contributions and any connection ports, then choose **Install**. Files you install yourself are marked **Not reviewed by Mergen Scope**. The plugin starts **On** and its devices appear in **Connect**.
3. If a device plugin uses a local bridge, start the companion program on this computer before you choose the device. If nothing answers, check that the program is listening on the port shown in the install dialog and connect again.

Installations are saved in this browser and available offline. If browser storage is unavailable, the Plugins section tells you they will last until the page closes. Use **Remove** to uninstall a plugin, or use **Reload** to read an updated file and keep your **Off / On** choice. Your browser may ask you to choose the file again. Removing or successfully reloading a plugin disconnects its devices and moves their data to **Files**.

Plugins marked **Included** ship with this copy of the app. They start **On** and can be switched off. **Reset all to defaults** turns included plugins on and turns installed and built-in plugins off. It keeps installed files.

## Taking readings

- **Read:** runs a single reading with the current panel settings. While a longer reading runs, the button says **Stop**. The data (a network, a spectrum sweep, or time waveforms) appears at the bottom of the device's card and in a pane. It is not listed in **Files** while the device is connected.
- **Continuous / Pause:** updates the same data in place, without filling your undo history. While streaming, the card and every pane with this data show a **Live** mark in the theme's colour; pausing changes it to an outlined **Paused** mark. **Pause** and **Stop** end a running reading and keep the last complete data; the button waits if the device cannot stop at once. If a device has no new data, for example without a trigger, the card says so and Continuous goes on. In small panes only the symbol shows. Turning channels on or off adds or removes their traces. If a device changes its domain, units or measured S-parameter set, the new shape starts new data and the previous data moves to **Files**.
- **Closing and adding traces:** **×** in **Traces** takes a trace off the chart with its markers; the device keeps measuring it. To plot it again, use the device's card: the cells under **Matrix** for a VNA, or the chips under **Signals** for every other device. One click on a chip shows a trace in the target pane, another hides it, and its square has the colour of the curve. A device can measure up to 64 channels at once; the first 16 are plotted, and **Show all** adds the rest. If you closed all of them, **Read** or **Continuous** plots them again.
- **Capture:** saves a static snapshot (`… captured …`) in **Files** that you can compare against live readings or undo with **Ctrl+Z**.

### Long captures

When a reading takes a while, the chart draws it from left to right while it is measured. A line in the theme's colour marks the newest point, and the previous reading stays dimmed after it until it is overwritten. The device must support this; all three simulated devices do.

To try it, set **Sample rate** to `100 kHz` and **Record length** to `500000`, then press **Read**: the capture time is record length divided by sample rate, here 5 seconds. As on a real oscilloscope, time zero is the trigger. It starts in the middle, so this capture runs from −2.5 s to 2.5 s. **Trigger position** moves it: `0 %` puts it at the left edge (0 to 5 s) and `100 %` at the right edge (−5 s to 0). The change applies to the next reading.

The chart shows the trigger too. Drag the **T** above the plot to move time zero, or the **T** arrow beside its right edge to change **Trigger level**, the channel 1 voltage at time zero; **Trigger edge** picks rising or falling. You can also select a mark and use the arrow keys (**Shift** for bigger steps). A dashed outline means the mark lies outside the visible range. If the level is outside the signal, the simulated scope captures anyway, like Auto mode, and its **Trigger** readout says so.

For a slow frequency sweep, raise **Sweep time** on the **Simulated VNA** or the **Simulated Spectrum Analyzer**.

Until the reading is complete, only charts show the new points. Tables, Smith charts, other non-chart panes, analysis results, saved workspaces and **Capture** keep the last complete reading. If you stop or disconnect during the very first reading, the points measured so far are kept and the file's info says **Capture: Incomplete**.

All normal tools work on live traces: Smith and S-parameter tools on live networks, spectrum tools (Peak table, Bandwidth, Channel power) on live frequency traces, and time-domain tools (Waveform, FFT, Eye diagram) on live time traces.

## Settings, readouts and actions

- You can edit device settings during a continuous run. A device can also adjust its own settings or panel controls when a mode or span changes.
- If a setting is invalid (for example **Stop** below **Start**), the field or form shows the reason and **Read** / **Continuous** stay disabled until fixed, while keeping the device connected and the last valid settings active.
- Readouts show values the device reports, such as the Simulated VNA's **Temperature** and **Sweeps** count. A readout shows **—** until the device sends a value, and readouts reset when you disconnect.
- Action buttons (such as **Restart drift**) run with the settings you see, and only after they are accepted. While settings are invalid or still being checked, or while a reading runs, the button is disabled and its tooltip says why. If you change settings while a confirmation is open, the action is not run; check the settings and run it again. While an action runs, the panel shows **Running …**.
- Long readings and actions can show a progress bar below the buttons.
- Each reading updates the data's metadata too. **Capture** keeps the data and metadata of that moment.
- After an error the data stays in the card. **Reconnect** continues the same data and keeps your settings where they still fit.
- If something fails, the panel says which step failed (connection, identification, settings check, read, action or plugin). **⋯ → Log** (or **Log** in the error panel) shows the plugin and its version, the connection, the state, how long the last read took and the device's messages.
- When measuring `S11 + S21` only, unmeasured cells (`S12`, `S22`), derived families (`Mixed`, `Y`, `Z`, `ABCD`), and two-port network tools (**Stability**, **Reciprocity / Isolation**) are disabled with the reason instead of plotting invented zeros.

## Related

- [User guide](README.md)
- [Writing a plugin](writing-a-plugin.md)
- [Touchstone files and the Smith chart](touchstone-and-smith-chart.md)
- [Analysis tools](analysis-tools.md)
