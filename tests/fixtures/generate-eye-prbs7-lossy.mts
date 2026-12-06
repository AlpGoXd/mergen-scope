// Run with node tests/fixtures/generate-eye-prbs7-lossy.mts (Node 22.18+).
import { writeFileSync } from 'node:fs';
import { eyeSignal, gaussianNoise } from '../unit/eye-signal.ts';

// 10 Gb/s NRZ PRBS7 through a 2-pole low-pass channel near 2.1 GHz + mild noise,
// so the raw eye is nearly closed and opens clearly with ~6 dB of CTLE peaking.
const samplesPerUI = 16;
const symbols = 1500;
const { time, value, uiS } = eyeSignal({
  symbols,
  samplesPerUI,
  jitterUI: 0.015,
  lowPassUI: 0,
});

const dt = uiS / samplesPerUI;
// Two-pole real low-pass cascade at f1 = 3.2 GHz, f2 = 4.2 GHz.
const a1 = -Math.expm1(-2 * Math.PI * 3.2e9 * dt);
const a2 = -Math.expm1(-2 * Math.PI * 4.2e9 * dt);
const railScale = 0.8;
const noise = gaussianNoise(0x9b4d);
const noiseRmsV = 0.008;

let stage1 = (value[0] ?? -0.5) * railScale;
let stage2 = stage1;
const rows = Array.from(value, (volts, i) => {
  const x = volts * railScale;
  stage1 += a1 * (x - stage1);
  stage2 += a2 * (stage1 - stage2);
  const y = stage2 + noiseRmsV * noise();
  return `${(time[i] ?? NaN).toExponential(8)},${y.toFixed(7)}`;
});

writeFileSync(new URL('./eye-prbs7-lossy.csv', import.meta.url), `Time (s),CH1 (V)\n${rows.join('\n')}\n`);
