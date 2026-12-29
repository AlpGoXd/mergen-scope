# Mergen Scope

<p>
  <img src="landing-assets/brand/logo-mark.svg" alt="Mergen Scope" width="72">
</p>

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)

**A browser workspace for spectrum analyzer, oscilloscope, VNA Touchstone and serial-link eye diagram files, with live real-time sweeps from your instrument. Nothing is uploaded.**

[**Open the app**](https://mergenscope.com/app.html) · [**Try the demos**](https://mergenscope.com/app.html?demo=1) · [User guide](docs/guide/README.md) · [**Plugin store**](https://github.com/AlpGoXd/mergen-plugins#plugins) · [**Plugin reference for AI**](docs/guide/plugin-reference-for-ai.md) · [Design docs](docs/design/README.md) · [Sample files](test%20files/) · [Feedback](https://github.com/AlpGoXd/mergen-scope/discussions)

![Mergen Scope VNA workspace showing a 1450 MHz band-pass filter with S21 3 dB bandwidth, Smith chart and S11 return loss](docs/images/mergen-scope-workspace.png)

## Try it in 30 seconds

1. [Open the app](https://mergenscope.com/app.html) and drop any measurement file from [`test files/`](test%20files/) into the window, or pick one of the six built-in demos below.
2. Place markers, link pane axes, open an analysis card, or export straight to SVG, PNG, PDF or LaTeX (`pgfplots`/TikZ).

## Sweep in real time

Connect an instrument and watch its readings update in the plot as it measures: S-parameter sweeps, spectrum sweeps or time waveforms. Change its settings, place markers, pause and capture snapshots, with up to four devices at once.

![A simulated VNA connected to Mergen Scope, with S11 and S21 updating live](landing-assets/img/live-device-light-moving.webp)

Each instrument needs a plugin. The plugins live in their own repository, the [**Mergen Scope plugin store**](https://github.com/AlpGoXd/mergen-plugins#plugins): a NanoVNA (not yet tried on real hardware), an ESP32 voltage reader, and a simulated VNA, oscilloscope and spectrum analyzer to try without any instrument. Download one, then install it with **Plugins** in the top bar. USB serial is experimental and needs Chrome, Edge or Firefox on a computer; see [Live devices](docs/guide/devices.md).

## Interactive demos

Every demo runs in the browser with real sample files bundled in. Click any title to open that workspace directly.

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://mergenscope.com/app.html?demo=vna"><strong>VNA</strong></a> (<code>.s2p</code>)<br>
      1450 MHz band-pass filter: S21 with 3 dB bandwidth, Smith chart and S11 return loss in a merged linked grid.<br><br>
      <a href="https://mergenscope.com/app.html?demo=vna"><img src="docs/images/mergen-scope-workspace.png" alt="VNA demo: S21 bandpass filter with 3 dB bandwidth, Smith chart and S11"></a>
    </td>
    <td width="50%" valign="top">
      <a href="https://mergenscope.com/app.html?demo=eye"><strong>Eye diagram</strong></a> (<code>.csv</code>)<br>
      2.5 GT/s PRBS7 serial link folded into an Inferno eye with PCIe 1.x mask, opening/crossing overlays and level histogram.<br><br>
      <a href="https://mergenscope.com/app.html?demo=eye"><img src="docs/images/demo-eye.png" alt="Eye diagram demo: 2.5 GT/s PRBS7 Inferno eye with PCIe 1.x mask and level histogram"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://mergenscope.com/app.html?demo=s-matrix"><strong>S-matrix</strong></a> (<code>.s4p</code>)<br>
      4-port hybrid coupler across a 4 × 4 grid with row-linked X axes and the S-matrix quick-picker.<br><br>
      <a href="https://mergenscope.com/app.html?demo=s-matrix"><img src="docs/images/demo-s-matrix.png" alt="S-matrix demo: 4-port hybrid coupler in a 4x4 row-linked grid"></a>
    </td>
    <td width="50%" valign="top">
      <a href="https://mergenscope.com/app.html?demo=spectrum"><strong>Spectrum</strong></a> (<code>.dat</code>)<br>
      Two-tone IP3 sweep with F1/F2/IM3 role markers, Peak table and OIP3/IIP3 pinned in live Results panes.<br><br>
      <a href="https://mergenscope.com/app.html?demo=spectrum"><img src="docs/images/demo-spectrum.png" alt="Spectrum demo: two-tone IP3 spectrum with Peak table and IP3 Results panes"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://mergenscope.com/app.html?demo=scope"><strong>Oscilloscope</strong></a> (<code>.csv</code>)<br>
      1 kHz time capture, 7-term Blackman-Harris FFT and live Harmonics Results pane (THD, SNR, SINAD, ENOB).<br><br>
      <a href="https://mergenscope.com/app.html?demo=scope"><img src="docs/images/demo-scope.png" alt="Oscilloscope demo: 1 kHz sine capture, FFT and Harmonics Results pane"></a>
    </td>
    <td width="50%" valign="top">
      <a href="https://mergenscope.com/app.html?demo=antenna"><strong>Antenna</strong></a> (<code>.s1p</code> + <code>.csv</code>)<br>
      Far-field radiation pattern on a polar plot beside S11 return loss and Smith chart.<br><br>
      <a href="https://mergenscope.com/app.html?demo=antenna"><img src="docs/images/demo-antenna.png" alt="Antenna demo: polar radiation pattern beside S11 return loss and Smith chart"></a>
    </td>
  </tr>
</table>

## Supported files

| Format | What you get | Tested with |
| --- | --- | --- |
| Rohde &amp; Schwarz `.dat` | Spectrum traces with span, RBW and detector metadata. Amplitude-only exports rebuild the X axis from Start/Stop. | R&amp;S FSVA3044 (`cascade_ip3_*.DAT`) |
| Touchstone `.s1p` to `.s16p` (1.x, 2.0 and 2.1) | Single-ended and mixed-mode (`Sdd`, `Sdc`, `Scd`, `Scc`, including Touchstone 2.x `[Mixed-Mode Order]`), Y/Z/H/G conversion to S, S-matrix quick-picker, S/Y/Z and two-port ABCD views, VSWR, return loss, group delay and Z/Y Smith chart. | `cascaded chain.s2p`, `ZX75BP-1450.s2p`, `hybrid_coupler.s4p` |
| `.csv`, `.tsv`, `.txt`, tabular `.dat` | Time or frequency traces from oscilloscopes, spectrum analyzers (including packed tinySA sweeps) or scripts. An import wizard maps delimiters, header rows, X/Y columns, units, multipliers and S-parameter columns. | Oscilloscope &amp; serial-link CSVs (`scope_1khz_sine_100ksps.csv`, `prbs7_pcie_2g5.csv`) |
| Single-file oscilloscope binaries: Keysight `AG` `.bin`, Rigol `RG` `.bin`, LeCroy `.trc`, Tektronix `.isf` &amp; `.wfm` (`WFM#001`–`003`), Siglent SDS V4.0 `.bin`, OWON `.bin` | Calibrated voltage-vs-time traces straight from the file header. Captures over the point budget let you pick a range or reduction. Tektronix FastFrame opens frame 1; digital, I/Q and min/max `.wfm` are refused with the reason. | Tektronix MSO64 / 5 Series (`tests/fixtures/tek-wfm/`), Siglent SDS814X HD (`tests/fixtures/siglent-sds/`), generated fixtures for the rest |
| WAV `.wav`, NumPy `.npy` | Audio, DAQ and array channels opened directly as traces. | Unit and browser tests |
| Cadence Spectre results (PSF binary, PSF ASCII, Nutmeg `.raw`) and results folders (`logFile`) | Pick time or frequency analyses (including parametric and Monte Carlo sweeps), search and select up to 64 signals, and choose Magnitude (dB/dBV), Phase (Degrees), both, or Real/Imag for complex results. PSFXL, DC/op/info analyses, and LTspice `.raw` files are refused with a clear reason. | PSF samples from Spectre 4.4.3, 23.1 and 25.1 (`tests/fixtures/spectre/`); Nutmeg was tested only with files built in the unit tests |
| Headerless binary &amp; raw I/Q (`.bin`, `.raw`, `.cf32`, `.cs16`/`.sc16`, `.cs8`, `.cu8`) | Binary Import Wizard with confidence score, hex inspector, presets (GNU Radio, USRP/BladeRF, HackRF, RTL-SDR), 11 sample types, endianness and live preview. Raw I/Q opens as two separate traces (I and Q) for now. | Unit and browser tests |
| Workspace `.json` | Full saved session: files, panes, grid layout, markers, lines and analyses (schema v5; auto-migrates v1–v4). | Round-trip unit tests |

**Not supported yet:** binary formats that split waveform data and header metadata into two separate files (such as R&amp;S `.bin` + `.Wfm.bin` or SigMF `.sigmf-meta` + `.sigmf-data`), since there is no paired-file import yet; PSFXL (`-format psfxl`) and LTspice `.raw` simulation files. Files over 50 MB ask before opening; files over 500 MB ask with a warning that the browser may run out of memory. Cadence and Spectre are trademarks of Cadence Design Systems, Inc.

## Features

One rule runs through the app: when a measurement does not apply to the selected trace, it explains why instead of failing silently or showing a wrong number.

### Six pane types and custom grids

- **Chart:** Cartesian linear/log axes, scroll to zoom Y, Ctrl+scroll or pinch to zoom X, Ctrl+drag or swipe to pan, right-drag box zoom, double-click fit, a right-click menu, and measured sample dots when zoomed in. **Help** in the bottom bar lists every mouse, trackpad and keyboard control.
- **Smith chart:** Z, Y and Z+Y grids, frequency range bar, and live Z, Y, Γ and VSWR readouts.
- **Polar:** Magnitude against angle for antenna radiation pattern cuts.
- **Eye diagram:** Density-shaded eye panes (6 colour maps including Inferno and Grey), mask regions, opening/crossing overlays and BER contours.
- **Results pane:** Pin any live Measure card (Peak table, IP3, Harmonics, Bandwidth, etc.) right inside the grid beside your plots.
- **Table:** Inspect and copy every sample row of a pane's traces.

Build grids up to 4 × 4, merge cells in **Edit layout**, **Focus** any pane, and group compatible panes with **Link X** so zooming or fitting one moves its group.

### Serial links: Eye diagram and Equalizer

- **Eye diagram:** Folds time-domain captures for NRZ, PAM3, PAM4 and PAM-N with Auto or Manual bit timing and steady or receiver PLL clock recovery. Includes sourced PCIe, USB and HDMI masks plus imported masks (with hits and margin), inner eye height &amp; width, SNR, Q-factor, RJ/DJ jitter, TJ/width at target BER, bathtub curve, BER contour, and derived traces (TIE, pulse response, jitter histogram/spectrum, level histogram).
- **Equalizer:** If an eye looks closed and you want to check whether the link itself is bad or channel loss is just closing it, add an Equalizer card to create a live equalized trace (`EQ · <source>`) and compare the raw and equalized eyes side by side. Supports CTLE (analytical peaking, zero/poles, poles-and-zeros list, USB 3.2 Gen 1/2 presets, or a measured Touchstone S21 / CSV response), FFE, DFE (manual taps or Auto from the measured pulse response, including USB 3.2 Gen 2 one-tap reference DFE), and Auto-optimise.

### RF, spectrum, time-domain, network and antenna analysis

- **Spectrum &amp; RF:** IP3 / TOI (with one-click role markers), Peak table, Bandwidth (N dB), Ripple, Range statistics, Noise PSD, Occupied bandwidth, Channel power, Threshold and Line crossings, Harmonics (THD, SFDR; plus THD+N, SNR, SINAD and ENOB on FFT traces created by the app).
- **Time domain:** Waveform measurements (frequency, period, peak-to-peak, RMS, 10–90% rise/fall, overshoot, duty cycle), Resample (linear, cubic), 14-window FFT with averaging and max hold.
- **Networks:** Single-ended and mixed-mode S-parameters (`Sdd`, `Sdc`, `Scd`, `Scc`), S/Y/Z/ABCD views, VSWR, return loss, group delay, two-port stability (`K`, `μ`, `μ′`) and reciprocity/isolation.
- **Live devices:** Connect up to four devices from the top bar to stream networks, spectrum sweeps or time waveforms in place, pause, and capture snapshots. Instrument plugins come from the [plugin store](https://github.com/AlpGoXd/mergen-plugins#plugins) (see [Sweep in real time](#sweep-in-real-time)). The development version also has simulated devices.
- **Antennas:** Far-field card on polar cuts (half-power beamwidth, peak bearing, front-to-back ratio, secondary lobes).

Every analysis tool is documented in [Analysis tools](docs/guide/analysis-tools.md).

### Unit-aware trace math, markers and lines

- **Trace math (`A + B`, `A − B`, `A × B`, `A ÷ B`):** Tracks physical units (`dBm + dB = dBm`, `dBm − dBm = dB`, `V × V = V²`), warns instead of blocking on mistakes like `dBm + dBm`, aligns mismatched X grids without extrapolation, and interpolates Touchstone traces in the complex domain before converting to dB or phase. More in [Trace math](docs/guide/trace-math.md).
- **Markers &amp; reference lines:** Normal and delta markers, peak/min/next-peak search, IP3 tone roles, per-trace interpolation (Snap to samples, Linear, Cubic spline, Sinc, Nearest, Previous, Next), and vertical/horizontal reference lines with automatic trace crossings.

### Export

- **PNG, SVG, PDF and LaTeX (`pgfplots`/TikZ):** Redrawn cleanly for print with legend below and distinct trace symbols, sized for paper widths (for example IEEE single-column at 300/600 dpi), plus CSV data export and direct clipboard copy (`Ctrl+Shift+C`).

### Offline, privacy and accessibility

- **Zero uploads, works air-gapped:** Everything runs locally in your browser. Download `app.html` from [GitHub Releases](https://github.com/AlpGoXd/mergen-scope/releases/latest) and open it straight from disk with no server or CDN (only PDF export needs a local web server).
- **Local browser storage only:** No cookies, trackers or accounts. Your preferences and saved presets (theme, palettes, export options, custom eye masks) stay in browser storage.
- **Themes &amp; colour-blind palettes:** Light and dark themes, 8 neutral tints, High Contrast mode, and four colour-blind trace palettes (**Universal, Protan, Deutan, Tritan**) paired with distinct trace symbols. Full undo/redo history across the whole workspace.

## Write a plugin with your AI assistant

Add live devices, file parsers, analysis cards or export formats in a single `.js` file.

### 👉 [Open the plugin reference for AI](docs/guide/plugin-reference-for-ai.md)

Give it to your AI assistant and say what you want to build. Or copy this link into the chat:

```text
https://raw.githubusercontent.com/AlpGoXd/mergen-scope/main/docs/guide/plugin-reference-for-ai.md
```

Writing it yourself? Read [Writing a plugin](docs/guide/writing-a-plugin.md), start from a [plugin in the store](https://github.com/AlpGoXd/mergen-plugins#plugins), and type-check and test with the [plugin SDK](plugin-sdk/).

External plugins run in a sandbox with no direct network, DOM or file access; the install dialog lists what a plugin adds and says whether it is signed as reviewed. Unsigned plugins install too.

## Design

How the app looks and behaves is written up in [docs/design/](docs/design/README.md), one short module per area. To read it as one page, download [docs/design/design.html](docs/design/design.html) (Raw) and open it in any browser.

## Feedback

- **Bugs, files that will not open, or missing measurements:** [open an issue](https://github.com/AlpGoXd/mergen-scope/issues/new/choose) and attach a sample file or steps to reproduce (note that GitHub attachments are public).
- **Questions and ideas:** [GitHub Discussions](https://github.com/AlpGoXd/mergen-scope/discussions).
- **No GitHub account?** [Use the feedback form](https://tally.so/r/jeoN9x?src=readme).

## Why I built this

Mergen Scope grew out of a practical problem I encountered while building a radio telescope for my graduation project. While working on [Mergen-21](https://github.com/AlpGoXd/mergen-21), a low-cost 21 cm hydrogen-line radio telescope that made its first on-sky H I detection in April 2026, I wanted a single place to open, visualize, and analyze spectrum analyzer sweeps, oscilloscope captures, and VNA measurements without installing additional software or sending data off my machine.

The name comes from [Mergen](https://en.wikipedia.org/wiki/Mergen), a figure in Turkic mythology associated with wisdom, precision, and skilled marksmanship. What began as a data viewer for my own experiments gradually evolved into a general-purpose RF and signal-integrity workspace.

## Development

### Setup

Requires Node.js 22.13+ (22.x line) or Node.js 24+ with npm. In a fresh clone:

```bash
git clone https://github.com/AlpGoXd/mergen-scope.git
cd mergen-scope
npm ci
npm run dev
```

Open `http://localhost:5173/app.html` for the app, or `http://localhost:5173/` for the landing page (`app.html?demo=1` opens the demo chooser; `app.html?demo=<id>` opens a demo directly). Install Playwright's browser once with `npx playwright install chromium`.

### Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run typecheck` | Run strict TypeScript checking (`tsc --noEmit`) |
| `npm run test:unit` | Run Vitest unit and component tests |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run test:e2e` | Run Playwright browser tests against the dev server |
| `npm run test:e2e:fast` | Run Playwright browser tests excluding `@slow` |
| `npm run build` | Typecheck and build the production site into `dist/` |
| `npm run bundle:plugins -- <input.html> <output.html> <plugin.js>` | Include plugins in a copy of a built app |
| `node scripts/build-plugin-sdk.mjs` | Regenerate `plugin-sdk/mergen-plugin.d.ts` and `plugin-sdk/test-kit.mjs` |
| `npm run test:static` | Verify the built `dist/` site with Playwright |
| `npm run capture:landing` | Regenerate landing posters, export samples and README demo screenshots |
| `npm run preview` | Serve the production build locally |

The production build inlines scripts and styles into `dist/app.html`, alongside the static landing page, fonts, demo files and lazy PDF chunks. Nothing is loaded from a CDN.

Bundle plugins after building, check them with `node plugin-sdk/test-kit.mjs <plugin.js>`, or iterate with **Reload** in the plugin's **⋯** menu in the **Plugins** window. The [plugin guide](docs/guide/writing-a-plugin.md) shows all workflows.

### Codebase

React 19, TypeScript 6 (strict), Vite 7 and Recharts 2. Tests use Vitest, Testing Library and Playwright.

```text
index.html                  Static landing page
app.html                    Application entry page
docs/guide/                 User guide (Markdown)
llms.txt / llms-full.txt    Plain-text summaries for AI crawlers
src/
  App.tsx                   Application shell, demo loader and panel wiring
  components/
    analysis/               Analysis cards, Eye diagram & Equalizer UI, mask wizard
    chart/                  Cartesian plots, pane grid & layout editor, Link X, exports
    demo/                   Demo chooser modal
    help/                   Help sheet and keyboard shortcut reference
    layout/                 Top bar, Bench-keys tool groups, side panels and footer
    left-panel/             Left sidebar primitives
    lines/                  Reference-line controls and crossing UI
    panes/                  Eye pane, Polar pane, Results pane, Table pane and picker
    settings/               Browser-local appearance and colour-blind palette settings
    shared/                 Shared controls and popovers
    sidebar/                File cards, S-matrix / mixed-mode picker, trace & marker rows
    smith/                  Smith chart pane and frequency-range controls
    wizard/                 Tabular and binary import wizards
  demo/                     Demo recipes, workspace builder and asset loader
  domain/
    analysis/               Measurement engine, Eye engine, Equalizer (CTLE/FFE/DFE), registry
    chart/                  Pixel/axis mapping, zoom/pan, marker hit testing, drag state
    parsers/                R&S .dat, Touchstone 1.x/2.x, tabular, scope binaries and raw I/Q
    smith/                  Smith geometry, hit testing and readouts
    touchstone/             Network selections, mixed-mode conversion and ABCD
    workspace/              React-free workspace helpers (trace view, pane-removal plans)
    pane-grid*.ts           Grid layout model, merges and legacy preset conversion
    workspace-migrate-*     Workspace migrations (v1-v4 -> v5)
    transaction-history.ts  Undo/redo transaction history
  hooks/                    UI and domain integration hooks
  plugins/                  Built-in device plugins and plugin registry
  stores/                   React context + reducer stores, analysis cache, Eye worker
    workspace/              Aggregate workspace reducer, undo engine, snapshots, open-data
  types/                    Shared React-free TypeScript contracts
tests/
  unit/                     Domain, state and component tests
  e2e/                      Browser interaction and workflow tests
  static/                   Built-bundle, CSP, landing and offline file:// checks
```

### Current scope

- Chart, Smith, Polar, Eye, Results and Table panes exist. Constellation and spectrogram panes are planned; see [docs/plan.md](docs/plan.md).
- Network analysis uses Touchstone S-parameter data; stability and reciprocity/isolation are two-port only.
- Raw I/Q files open as separate I and Q traces; a native complex I/Q data type (for constellation and I/Q spectrum views) is planned.
- Binary files with separate header files (two-file import) are not supported yet.
- FFT, Waveform and Harmonics run on the main thread, so very large captures can be slow.
- Live devices work through plugins. USB serial ports (Web Serial) are experimental and need Chrome, Edge or Firefox on a computer. PWA installation is not implemented yet.

### Contributing

Issues and pull requests, including ones written with AI assistants, are welcome. Follow [AGENTS.md](AGENTS.md); AI assistants can start with [llms.txt](llms.txt) and the [plugin reference](docs/guide/plugin-reference-for-ai.md). Design guidelines are in the [design docs](docs/design/README.md) and planned work is in [docs/plan.md](docs/plan.md).

## License and contact

[Apache-2.0](LICENSE).

**Alp Gokalp**, RF/Microwave Engineering, Analog IC Design<br>
Made With Love &lt;3<br>
[GitHub](https://github.com/alpgoxd) · [alpgokalp@hotmail.com.tr](mailto:alpgokalp@hotmail.com.tr)
