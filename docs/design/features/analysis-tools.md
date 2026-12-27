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
- Min/max envelope data (decimated captures): peak, level and bandwidth tools compute and warn which was used (max for Peak table, Bandwidth, IP3 and Antenna far field; middle for Noise PSD, Channel power and Occupied bandwidth; the stored max and min samples for Range statistics and Ripple). Tools that need the real waveform (FFT, Waveform, Harmonics, Trace math, Smoothing, Resample, Threshold and line crossings, Equalizer, Eye) refuse it. Offset / scale maps each stored point, so it is exact and its result is still an envelope.

### X axis

A stated X unit decides what a trace is. No unit, or an unknown one, is only a guess: the tool runs and says what it assumed.

| Tool | Refused when | Otherwise |
|---|---|---|
| FFT | X is Hz, or another stated unit on a trace that is not a time capture | runs; X not stated in s: "read as seconds" |
| Waveform | X is Hz | same warning; levels stay right for any X |
| Noise PSD, Channel power, Occupied bandwidth, Harmonics | X is in seconds (the card suggests FFT) | X not stated in Hz: "read as Hz" |
| Harmonics | also S-parameter traces: there are no tones to measure | |
| Eye diagram, Equalizer | X is in Hz or another stated non-time unit | no unit or an unknown one: "read as seconds" |
| Antenna far field | never | no angle unit: read as degrees |
| Resample | never (envelope apart) | |

- A prefixed second (ms, µs, ns) is scaled to seconds.
- FFT resamples unevenly spaced samples by linear interpolation to their mean rate, and says so.
- A refusal says why and offers the way out on the card: **Change X unit** (and **Add FFT** for a time signal). The Add menu keeps such a tool pickable, so the card can be reached. The card menu changes the X or Y unit of its trace at any time.
- Changing a unit relabels the axis without rescaling values, is one undo step and is saved with the workspace. Touchstone traces and a card's live output keep their own.

### Trace math

- Same X points: computed point by point.
- Different points: show the mismatch and use A's points with linear fill (B's when A has almost no points in the shared range), say so, and let the user choose the points (A's, B's, both) and the fill method.
- Compute only where both exist, never extrapolated. Stated Hz against stated s, or no overlap, is refused; a guessed domain never refuses.
- Units combine by one table (`trace-math-units.ts`: for example dBm − dBm = dB); other pairs are allowed with a warning and no unit.
- Every unit written dB… is logarithmic. level ± dB keeps the level; a level or density minus the same one is dB; dB + dB is dB; dBm + dBi is dBm. Two levels or densities are never added, dBc and dBFS are never turned into an absolute level, and nothing in dB is multiplied or divided: those results have no unit, with a warning. A trace with no unit is assumed to have the other's (for × and ÷, to be a plain factor).

## Outputs

A math output is a created trace nested under the trace whose points it uses (its first source, unless the points are B's). It goes to a pane with matching units, else a new pane, else it is "not in a pane" with the reason. Renaming it keeps the name across setting changes. If it cannot be recomputed from its inputs, it is emptied and shows the reason until it can; if an input was removed, it keeps its last samples.

## Code

`src/domain/analysis/` (`tools/`, `tool-registry.ts`, `instances.ts`, `trace-math-align.ts`, `output-placement.ts` in `domain/`), `src/stores/analysis-store.tsx`, `analysis-cache-store.tsx`

## Tests

`analysis-registry`, `analysis-tools`, `analysis-instances`, `analysis-math-lifecycle`, `trace-math-align`, `output-placement` (unit) · `analysis-*`, `ip3`, `fft-placement` (e2e)
