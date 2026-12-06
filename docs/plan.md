# Roadmap

What is planned for Mergen Scope. Done work is not listed here; see the release notes. Items are grouped by theme and are not promised for any date.

## Views and pane types

The empty-pane picker already shows Polar and Spectrogram as greyed tiles ("later" or "needs data").

- [ ] Polar pane (parked on purpose; registry entry exists, renderer not built)
- [ ] Spectrogram / waterfall pane, with its "spectrum series" data kind (parked on purpose)
- [ ] IQ spectrum view
- [ ] IQ time view (magnitude over time)
- [ ] IQ constellation view (covers the Constellation pane)
- [x] Eye diagram: an Analysis tool that owns its Eye pane, so it never shows in the picker. Designed 24 Nov; the guide is [design/eye-diagram.md](design/eye-diagram.md). Built in three steps (merged into `dev` 6 Dec 2026):
  - [x] First version: card and Eye pane, Levels Auto / NRZ / PAM4, Auto and Manual bit timing with the bit lines in the source pane, Clock, UI shown, Range, Trace hue and Grey shading, Amplitude / Timing / ISI and equalization results, opening and crossing overlays, card messages, v5 workspace migration
  - [x] Next: all six shadings, PAM3 and PAM-N, masks (Custom, Import, sourced presets) with hits and margin, created traces (TIE, pulse response, jitter histogram and spectrum, level histogram), "UI" as an X unit, search shortcut
  - [x] Later: Statistics (RJ / DJ, TJ and width at BER), bathtub with a Log Y scale, BER contour
- [ ] Equalizer Math card (future work): turns a raw capture into an equalized trace that gets its own Eye card, so the after-equalizer masks (HDMI 2.0 / 2.1 FRL at TP2_EQ) give a real verdict and CTLE / FFE settings can be tuned live. Design in [design/eye-diagram.md](design/eye-diagram.md) section 9. Build in three steps:
  - [ ] CTLE (DC gain + peaking frequency, poles/zeros, or a measured response from a Touchstone S21 or CSV trace) and FFE (tap list, de-emphasis shortcut); the card and its output trace. About the size of one Eye stage; low risk
  - [ ] Auto-optimise: sweep CTLE steps and FFE presets, keep the largest eye height (needs a sample cap or progress feedback on large captures)
  - [ ] DFE: taps typed or set automatically from the measured pulse response; acts at the bit centres, so it may live as "eye after DFE" in the Eye card rather than as a trace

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
- [ ] Mixed-mode S-parameters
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

- [ ] Neutral tints (Slate, Stone, Zinc) as theme choices
- [ ] High-contrast theme
- [ ] Colour-blind safe palette for the tool-group chips, not just the traces. Decided direction (Okabe–Ito style): Markers vermillion/orange, Search blue, Lines yellow, Pane sky blue, Analysis reddish purple, Export bluish green. Danger stays red and always appears with its icon and text. Markers and Search then differ in both hue and lightness.
- [ ] Icon pass: replace the × ▾ ‹ › ✓ text characters with drawn icons

## Known limits that may become work

- FFT, Waveform and Harmonics run on the main thread, so very large captures are slow.
- Network analysis is Touchstone only; stability and reciprocity are two-port only.
- No PWA install.
