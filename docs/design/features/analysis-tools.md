# Analysis tools

Card behaviour is in the [analysis panel](../shell/analysis-panel.md).

## Contract

Each tool is one module plus one registry line: **kind** (measure or math) · **meta** (title, description, search aliases) · **appliesTo** (yes, or the reason) · **params** (a schema the form is built from) · **compute** (pure, may run in a worker) · **outputs** (numbers, table, overlay, traces).

A new tool also needs a task group, or a test fails.

## Tools

| Group | Tools |
|---|---|
| Signal integrity | [Eye diagram](eye-diagram.md) · [Equalizer](equalizer.md) · Threshold crossings · Waveform |
| Spectrum & RF | FFT · Harmonics · Noise PSD · Channel power · Occupied bandwidth · IP3 |
| Network & antenna | Reciprocity / isolation · Two-port stability · Antenna far field |
| Measure | Peak table · Range statistics · Bandwidth · Ripple |
| Math | Trace math · Offset / scale · Resample · Smoothing |

Line crossings is added from a line, not from the menu. VSWR, return loss and group delay are [matrix views](touchstone.md), not tools.

## Rules for results

- **Warn, never block.** A tool is not refused or blanked because the app doubts the result. It computes, and a warning on the card says what was assumed or why the value may be wrong. The warning stays with the value: card (the collapsed summary starts with ⚠), Results pane, Copy results, CSV and pane image.
- A value is "—" only when there is nothing to compute it from.
- A missing or unknown Y unit reads as dB when some values are negative, else as a linear amplitude. Bandwidth ("Y is") and IP3 ("Levels are") let the user set it.
- Level tools read other units as dBm: dBW exactly; dBV, dBmV, dBµV and volts across 50 Ω; watts directly.
- A missing RBW is the file header's, else the FFT's noise bandwidth, else span / 100, with a warning.
- Averages of dB traces (Range statistics, Noise PSD, Moving average) are of the dB values by default, and labelled so; "Power" averages in linear power (about 2.5 dB higher on noise).
- A difference of two levels is dB, not the level unit: ripple of a dBm trace and the ΔY of two horizontal lines read in dB.
- Bandwidth's drop in dB is subtracted on a dB trace and applied as a factor on a linear one.
- IP3 labels its results in the trace's dB unit; linear levels are converted to dBm.
- Harmonics: a harmonic that shares bins with the fundamental or DC is left out and reads "—"; THD and the other figures are of the rest, with a warning.
- Waveform: noise adds warnings, in this order: overshoot; then rise and fall time; then, on a signal without clear levels, frequency, duty cycle and edge times, which are read from a smoothed copy.
- Channel power integrates the band asked for (edges between samples are interpolated); a band wider than the trace gives the covered part, with a warning. A trace that is not a density is divided by the RBW noise bandwidth first.
- A peak is a sample or flat run with lower values on both sides, listed once.
- Noise PSD gives dBm/Hz (dBc/Hz, dB/Hz on relative input). A trace that is already a density gets no RBW correction. A typed RBW wins; the point spacing is never used as one.
- Min/max envelope data (decimated captures) is refused by tools that would give wrong answers on it.

### Trace math

- Same X points: computed point by point.
- Different points: show the mismatch and make the user choose the points (A's, B's, both) and the fill method. No default.
- Compute only where both exist. Hz against s, or no overlap, is refused.
- Units combine by one table (`trace-math-units.ts`: for example dBm − dBm = dB); other pairs are allowed with a warning and no unit.
- Every unit written dB… is logarithmic. level ± dB keeps the level; a level or density minus the same one is dB; dB + dB is dB; dBm + dBi is dBm. Two levels or densities are never added, dBc and dBFS are never turned into an absolute level, and nothing in dB is multiplied or divided: those results have no unit, with a warning. A trace with no unit is assumed to have the other's (for × and ÷, to be a plain factor).

## Outputs

A math output is a created trace nested under its first source. It goes to a pane with matching units, else a new pane, else it is "not in a pane" with the reason. Renaming it keeps the name across setting changes. If it cannot be recomputed from its inputs, it is emptied and shows the reason until it can; if an input was removed, it keeps its last samples.

## Code

`src/domain/analysis/` (`tools/`, `tool-registry.ts`, `instances.ts`, `trace-math-align.ts`, `output-placement.ts` in `domain/`), `src/stores/analysis-store.tsx`, `analysis-cache-store.tsx`

## Tests

`analysis-registry`, `analysis-tools`, `analysis-instances`, `analysis-math-lifecycle`, `trace-math-align`, `output-placement` (unit) · `analysis-*`, `ip3`, `fft-placement` (e2e)
