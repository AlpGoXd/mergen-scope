// Run with node tests/fixtures/generate-eye-pam.mts (Node 22.18+).
import { writeFileSync } from 'node:fs';
import { eyeSignal } from '../unit/eye-signal.ts';

for (const count of [3, 4]) {
  const levels = Array.from({ length: count }, (_, i) => -0.5 + i / (count - 1));
  const { time, value } = eyeSignal({ levels, symbols: 1024, samplesPerUI: 24, noiseV: 0.012, jitterUI: 0.012 });
  const rows = Array.from(value, (volts, i) => `${(time[i] ?? NaN).toExponential(8)},${volts.toFixed(7)}`);
  writeFileSync(new URL(`./eye-pam${count}.csv`, import.meta.url), `Time (s),CH1 (V)\n${rows.join('\n')}\n`);
}
