# Roadmap

What is planned for Mergen Scope. Done work is not listed here; see the release notes. Items are grouped by theme and are not promised for any date.

## Views and pane types

The empty-pane picker already shows Spectrogram as a greyed tile ("later" or "needs data").

- [x] Polar pane (radiation pattern / angle plots with antenna far-field analysis)
- [ ] Spectrogram / waterfall pane, with its "spectrum series" data kind (parked on purpose)
- [ ] IQ spectrum view
- [ ] IQ time view (magnitude over time)
- [ ] IQ constellation view (covers the Constellation pane)
- [x] Eye diagram: an Analysis tool that owns its Eye pane, so it never shows in the picker. Designed 24 Nov; see [design/features/eye-diagram.md](design/features/eye-diagram.md). Built in three steps (merged into `dev` 6 Dec 2026):
  - [x] First version: card and Eye pane, Levels Auto / NRZ / PAM4, Auto and Manual bit timing with the bit lines in the source pane, Clock, UI shown, Range, Trace hue and Grey shading, Amplitude / Timing / ISI and equalization results, opening and crossing overlays, card messages, v5 workspace migration
  - [x] Next: all six shadings, PAM3 and PAM-N, masks (Custom, Import, sourced presets) with hits and margin, created traces (TIE, pulse response, jitter histogram and spectrum, level histogram), "UI" as an X unit, search shortcut
  - [x] Later: Statistics (RJ / DJ, TJ and width at BER), bathtub with a Log Y scale, BER contour
- [x] Equalizer Math card: turns a raw capture into an equalized trace (`EQ · <source name>`) that gets its own Eye card, so after-equalizer masks give a real verdict and CTLE / FFE / DFE settings can be tuned live. See [design/features/equalizer.md](design/features/equalizer.md):
  - [x] E1: CTLE (Peaking, Zero and poles, Poles and zeros list, sourced USB 3.2 Gen 1/2 presets) and FFE (pre/post taps, 1 UI / ½ UI spacing, normalization, generic de-emphasis/preshoot shortcuts), analytical response plot, compact card, Add Eye card / Compare eyes
  - [x] E2: CTLE from a measured trace (Touchstone S21 or CSV response)
  - [x] E3: DFE (manual taps + Auto from the measured pulse response, including USB 3.2 Gen 2 one-tap reference DFE, d1 0–50 mV, §6.8.2.2.2 Eq. 15)
  - [x] E4: Auto-optimise (sweep CTLE steps and FFE presets, keep the largest eye height)

## Smith chart

- [ ] Marker right-click menu
- [ ] Saved zoom
- [ ] Thinning of very large traces
- [ ] Start/end labels avoid grid labels

## Markers, tables and analysis

- [ ] Marker tags avoid each other in narrow panes (touches `ChartPane.tsx`: run the chart e2e specs after the change)
- [ ] Cap reference-line crossing dots on very dense traces: a horizontal line across a 1M-point trace draws about 4,000 crossing dots, so hovering takes 31–45 ms per move instead of 17 (production build). Show the count, or the first N crossings, instead of drawing every one
- [ ] Marker right-click menu: Add Δ, Move to peak, Delete (Help must list it once it works)
- [ ] Expression card in Analysis
- [ ] Analysis card reorder
- [ ] Table "Near cursor" and "Follow" were removed; decide whether they come back
- [ ] Replace file (built but hidden; decide when to show it)

## File import and export

- [ ] Siglent SDS binary formats other than V4.0 (V0.x–V3 for older models, V5/V6), as samples become available
- [ ] Native I/Q data type: I and Q as one complex dataset with sample rate and centre frequency. Raw I/Q (cf32, cs16, cs8, cu8) already imports, but as two separate traces, so the IQ views above, including the constellation, need this first
- [ ] Import several files as one, with a metadata file that names them. First real case: a SPICE export (ngspice, for example a Sky130 design) saved as `__meta__.npy` plus one `p<analysis>v<signal>.npy` per signal. The meta file (a JSON text stored as an array) lists the analyses and signal names; each analysis becomes one file with named traces, `p1v0` / `p2v0` supply the frequency / time axis, AC signals arrive complex (magnitude and phase), and the operating-point values (one number per file) go into a table of scalars. Today each `.npy` opens alone: no names, no shared axis, and one-value files are refused. The same grouping step is what SigMF and the R&S RTx files need. Goal: paste a whole SPICE result folder and analyse it
- [ ] Table view for scalar values (SPICE operating point, other one-number results): a name / value table in the file's info or a table pane, not a chart
- [ ] SigMF support (`.sigmf-meta` + `.sigmf-data`; needs two-file import)
- [ ] R&S RTE/RTO/RTP `.bin` + `.Wfm.bin` (on hold: needs two-file import, and only RTP samples are public; these scopes' CSV export already opens)
- [ ] R&S I/Q files (`.iq.tar`, `.iqw`), after the native I/Q data type
- [ ] Legacy Rigol `.wfm` (DS1000Z and older), as people ask for it
- [ ] Tektronix `.wfm`: other FastFrame frames than frame 1, digital and I/Q waveforms
- [ ] MP3 import
- [ ] Audio metrics
- [x] Mixed-mode S-parameters (differential/common conversion, Touchstone 2.x `[Mixed-Mode Order]`, and S-matrix UI)
- [ ] Saved import-wizard layouts ("format profiles"; design first)
- [ ] More instrument file formats, as people send samples
- [ ] Vector PDF export in the app's own fonts (parked on purpose)

## Live data

- [ ] Live data source interface
- [ ] Fake signal generator
- [ ] Canvas-based live renderer
- [ ] Stream format spec
- [ ] Python reference bridge

## Optional

- [ ] Spec masks
- [ ] Touchstone de-embedding

## Design and accessibility (design first, then port)

- [x] Neutral tints (Slate, Stone, Zinc, plus 5 more tints) as theme choices
- [x] High-contrast theme
- [x] Bench-keys neutral toolbar (retired per-group hues app-wide) and per-type colour-blind trace palettes (Universal, Protan, Deutan, Tritan) with forced hollow symbols for created traces
- [x] Icon pass: replace the × ▾ ‹ › ✓ text characters with drawn icons

## Cleanup left over from the redesign

- [ ] Replace the remaining `var(--dim)` uses, then remove the alias
- [ ] Marker glyph outlines in `ChartPanePlot.tsx` use fixed colours, not tokens
- [ ] Remove the legacy `glass` theme strings once old workspaces no longer need them, and the legacy `active` / `soft` props of `Btn`
- [ ] Screen-by-screen text contrast audit at 4.5:1 (the neutral tints are already covered by a unit test)
- [ ] The e2e test `long menus stay visible and track their anchor` was intermittent in November; check whether it still is

## Known limits that may become work

- FFT, Waveform and Harmonics run on the main thread, so very large captures are slow.
- Network analysis is Touchstone only; stability and reciprocity are two-port only.
- No PWA install.
