// Run with node tests/fixtures/generate-eye-prbs7-nrz-noisy.mts (Node 22.18+).
import { writeFileSync } from 'node:fs';
import { eyeSignal, gaussianNoise } from '../unit/eye-signal.ts';

const railScale = 0.8;
const samplesPerUI = 160.37 / 10;
const lowPassUI = 0.085;
const { time, value } = eyeSignal({
  symbols: 2050, samplesPerUI, jitterUI: 0.03, lowPassUI,
});
const noise = gaussianNoise(0x37ac);
const noiseRmsV = 0.025;
const decay = Math.exp(-1 / (samplesPerUI * lowPassUI));
// Normalize the one-pole filter to keep the output noise at 25 mV rms.
const innovationRmsV = noiseRmsV * Math.sqrt(1 - decay ** 2);
let noiseV = noiseRmsV * noise();
const rows = Array.from(value, (volts, i) => {
  noiseV = decay * noiseV + innovationRmsV * noise();
  return `${(time[i] ?? NaN).toExponential(8)},${(volts * railScale + noiseV).toFixed(7)}`;
});
writeFileSync(new URL('./eye-prbs7-nrz-noisy.csv', import.meta.url), `Time (s),CH1 (V)\n${rows.join('\n')}\n`);
