# Live devices and the Simulated VNA

Mergen Scope can connect to live measurement devices, stream sweeps into a live workspace file, and capture snapshots for comparison.

> **Note:** The only built-in device right now is the **Simulated VNA**. It generates synthetic data from an analytical filter model for testing and demos and is **not a real hardware measurement**.

## Connecting to a device

1. Open **App settings → Plugins** (from the **Settings** button in the footer) and switch **Simulated VNA** to **On**. The **Connect** button appears in the top bar while at least one enabled plugin provides a device (your choice is saved in this browser).
2. Click **Connect** in the top bar and pick **Simulated VNA** (*Synthetic data, no hardware*).
3. The **Device** section opens at the top of the left panel, and the top bar button shows the device name with a status dot.
4. Only one device can be connected at a time; use **Disconnect** (from the Connect menu or the Device section's **⋯** menu) before switching devices. Turning a plugin off in **App settings → Plugins** also disconnects its active device and keeps the file.

## Taking readings

- **Read:** runs a single sweep with the current panel settings and opens a live file (`Simulated VNA.s2p`).
- **Continuous / Pause:** streams sweeps into the same live file in place, without filling your undo history. While streaming, the file shows a **Live** badge in Files and pane headers show `· live`; pausing switches both to **Paused** / `· paused`.
- **Capture:** saves a static snapshot (`Simulated VNA captured …`) as a normal file you can compare against live sweeps or undo with **Ctrl+Z**.

## Settings and partial measurements

- You can edit frequencies, points, measured parameters (`S11 + S21` or `All`), noise floor, and drift even during a continuous run.
- If a setting is invalid (for example **Stop** below **Start**), the field or form shows the reason and **Read** / **Continuous** stay disabled until fixed, while keeping the device connected and the last valid settings active.
- When measuring `S11 + S21` only, unmeasured cells (`S12`, `S22`), derived families (`Mixed`, `Y`, `Z`, `ABCD`), and two-port network tools (**Stability**, **Reciprocity / Isolation**) are disabled with the reason instead of plotting invented zeros.

## Related

- [User guide](README.md)
- [Touchstone files and the Smith chart](touchstone-and-smith-chart.md)
- [Analysis tools](analysis-tools.md)
