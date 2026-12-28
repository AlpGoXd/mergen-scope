# Live devices

Mergen Scope can connect to live measurement devices, stream sweeps into the workspace, and capture snapshots for comparison. A device can stream **S-parameter networks**, **frequency-domain spectrum traces**, or **time-domain waveforms**. Every device comes from a plugin, so first [install one](#installing-a-plugin) for your instrument, or [write one](writing-a-plugin.md).

> **No instrument at hand?** Download a simulated VNA, oscilloscope or spectrum analyzer from the [plugin store](https://github.com/AlpGoXd/mergen-plugins#simulated-instruments) and install it. They make synthetic data, **not real measurements**. The development version of the app (`npm run dev`) also has a **Simulated VNA**, a **Simulated spectrum analyzer** and a **Simulated oscilloscope** under **App settings → Plugins**, switched off at first. The published app does not.

The **Plugins** window has a **Get plugins** link to the [plugin store](https://github.com/AlpGoXd/mergen-plugins#plugins). Download a plugin there, then use **Install from file…**. The app itself downloads nothing.

## Connecting to a device

1. Install a device plugin, or switch an installed one to **On** in **App settings → Plugins** (from the **Settings** button in the footer). Your choice is saved in this browser, and the device is then listed under **Connect** in the top bar.
2. Click **Connect** in the top bar and pick a device.
3. The **Device** section opens at the top of the left panel, and the links of the chain in the top bar join. An outline means a device is measuring, a number counts several devices, and a red **!** means one failed.
4. To add another device, open the same button again. Up to four devices can be connected at once. Each has its own card with its own settings, readouts and data, and works on its own: pausing or losing one does not affect the others. The arrow beside a device's name hides its settings to save space.
5. **Disconnect** is in the Connect menu and in each card's **⋯** menu. The device's last data then moves to **Files**, so nothing is lost, and undo keeps it. Connecting the device again takes its settings and data back into its card, and the next reading updates that data, so you never get a second copy. To keep the old data for comparison, use **Capture**, or rename the file in **Files** before you connect. This works until you close the page. Turning a plugin off in **App settings → Plugins** does the same.

## Installing a plugin

1. Press **Plugins** in the top bar, then **Install from file…**, and choose the plugin's `.js` file.
2. A plugin **reviewed by Mergen Scope** is installed at once, or after a short question if you dropped the file on the app. For any other, check its author, version and permissions, then choose **Install**. You can choose several files together, also to update. The plugin starts **On** and its devices appear in **Connect**.
3. If a device plugin uses a USB serial port, **Connect** opens the browser's list of ports: pick your instrument there. This works in Chrome, Edge and Firefox on a computer. Close other programs that use the port, such as a serial monitor.
4. If a device plugin uses a local bridge, start the companion program on this computer before you choose the device. If nothing answers, check that the program is listening on the port named in the error message and connect again.

Installations are saved in this browser and available offline. If browser storage is unavailable, the Plugins section tells you they will last until the page closes. A plugin's **⋯** menu (or a right-click on its row) has **Remove…** to uninstall it and **Reload** to read an updated file and keep your **Off / On** choice. Your browser may ask you to choose the file again. Removing or successfully reloading a plugin disconnects its devices and moves their data to **Files**.

Plugins marked **Included** ship with this copy of the app. They start **On** and can be switched off. **Reset all to defaults** turns included plugins on and turns the others off. It keeps installed files.

## Taking readings

- **Read:** runs a single reading with the current panel settings. While a longer reading runs, the button says **Stop**. The data (a network, a spectrum sweep, or time waveforms) appears at the bottom of the device's card and in a pane. It is not listed in **Files** while the device is connected.
- **Continuous / Pause:** updates the same data in place, without filling your undo history. While streaming, the card and every pane with this data show a **Live** mark in the theme's colour; pausing changes it to an outlined **Paused** mark. **Pause** and **Stop** end a running reading and keep the last complete data; the button waits if the device cannot stop at once. If a device has no new data, for example without a trigger, the card says so and Continuous goes on. In small panes only the symbol shows. Turning channels on or off adds or removes their traces. If a device changes its domain, units or measured S-parameter set, the new shape starts new data and the previous data moves to **Files**.
- **Closing and adding traces:** **×** in **Traces** takes a trace off the chart with its markers; the device keeps measuring it. To plot it again, use the device's card: the cells under **Matrix** for a VNA, or the chips under **Signals** for every other device. One click on a chip shows a trace in the target pane, another hides it, and its square has the colour of the curve. A device can measure up to 64 channels at once; the first 16 are plotted, and **Show all** adds the rest. If you closed all of them, **Read** or **Continuous** plots them again.
- **Capture:** saves a static snapshot (`… captured …`) in **Files** that you can compare against live readings or undo with **Ctrl+Z**.

### Long captures

When a reading takes a while, the chart draws it from left to right while it is measured. A line in the theme's colour marks the newest point, and the previous reading stays dimmed after it until it is overwritten. The device must support this.

To try it on the Simulated oscilloscope of the development version, set **Sample rate** to `100 kHz` and **Record length** to `500000`, then press **Read**: the capture time is record length divided by sample rate, here 5 seconds. As on a real oscilloscope, time zero is the trigger. It starts in the middle, so this capture runs from −2.5 s to 2.5 s. **Trigger position** moves it: `0 %` puts it at the left edge (0 to 5 s) and `100 %` at the right edge (−5 s to 0). The change applies to the next reading.

If the device supports it, the chart shows the trigger too. Drag the **T** above the plot to move time zero, or the **T** arrow beside its right edge to change **Trigger level**, the channel 1 voltage at time zero; **Trigger edge** picks rising or falling. You can also select a mark and use the arrow keys (**Shift** for bigger steps). A dashed outline means the mark lies outside the visible range. If the level is outside the signal, the simulated scope captures anyway, like Auto mode, and its **Trigger** readout says so.

Until the reading is complete, only charts show the new points. Tables, Smith charts, other non-chart panes, analysis results, saved workspaces and **Capture** keep the last complete reading. If you stop or disconnect during the very first reading, the points measured so far are kept and the file's info says **Capture: Incomplete**.

All normal tools work on live traces: Smith and S-parameter tools on live networks, spectrum tools (Peak table, Bandwidth, Channel power) on live frequency traces, and time-domain tools (Waveform, FFT, Eye diagram) on live time traces.

## Settings, readouts and actions

- You can edit device settings during a continuous run. A device can also adjust its own settings or panel controls when a mode or span changes.
- If a setting is invalid (for example **Stop** below **Start**), the field or form shows the reason and **Read** / **Continuous** stay disabled until fixed, while keeping the device connected and the last valid settings active.
- Readouts show values the device reports, such as a temperature or a count of sweeps. A readout shows **—** until the device sends a value, and readouts reset when you disconnect.
- Action buttons run with the settings you see, and only after they are accepted. While settings are invalid or still being checked, or while a reading runs, the button is disabled and its tooltip says why. If you change settings while a confirmation is open, the action is not run; check the settings and run it again. While an action runs, the panel shows **Running …**.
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
