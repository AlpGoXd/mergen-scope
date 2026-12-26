# Equalizer

A Math card: a raw time capture in, an equalized trace (`EQ · <source>`) out. The output can have its own [Eye diagram](eye-diagram.md), so before and after compare side by side and after-equalizer masks give a real verdict.

## Rules

- Stages run in a fixed order: **CTLE → FFE → DFE**. Each is off until turned on and collapses to a one-line summary.
- Standard presets are sourced from the public specification and say so.
- The response plot is analytical.
- DFE taps are true millivolts whatever unit the trace is in (V, mV, …; a trace with no unit reads as volts). A trace that is not a voltage gets no DFE, with the reason.
- A measured response keeps its delay. A delay too long for the filter is applied as a shift of the output; if the delay cannot be read from the phase steps, or the response rings for longer than the filter holds, the card says so and creates nothing.

## Stages

| Stage | Choices |
|---|---|
| CTLE | Peaking; zero and poles; a list of poles and zeros; USB 3.2 Gen 1 and Gen 2 presets; or a measured response (Touchstone S21 or a CSV trace) |
| FFE | Pre- and post-cursor taps, 1 UI or ½ UI spacing, normalised so the absolute taps sum to 1 |
| DFE | Manual taps, Auto from the measured pulse response, or the USB 3.2 Gen 2 one-tap reference |

**Auto-optimise** sweeps CTLE and FFE settings on a capped number of samples, shows progress, can be cancelled, and keeps the largest eye height.

## Code

`src/domain/analysis/equalizer/`, `tools/equalizer.ts`, `src/components/analysis/EqualizerSettings.tsx`, `EqualizerResponsePlot.tsx`

## Tests

`equalizer`, `equalizer-dfe`, `equalizer-from-trace`, `equalizer-optimize`, `equalizer-card` (unit) · `equalizer` (e2e)
