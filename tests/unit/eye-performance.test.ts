import { expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import type { EyeSettings } from '../../src/domain/analysis/eye';
import { eyeSignal } from './eye-signal';

it.skipIf(process.env.EYE_PERF !== '1')('measures eye builds on long NRZ captures', () => {
  const masked: EyeSettings = { mask: { id: '10gbase', point: 'tx', csv: '' }, targetBer: '1e-15' };
  const rows = [];
  const mib = (bytes: number) => Math.round(bytes / 1024 ** 2);
  for (const count of [100_000, 1_000_000, 3_000_000, 10_000_000]) {
    const samples = eyeSignal({ symbols: count / 20, samplesPerUI: 20, noiseV: 0.025, jitterUI: 0.03 });
    expect(samples.time.length).toBe(count);
    const timings = [[], []] as [number[], number[]];
    let heap = 0;
    let buffers = 0;
    for (let run = 0; run < 3; run++) {
      for (const mode of [0, 1] as const) {
        const start = performance.now();
        const result = computeEye(samples, mode === 0 ? {} : masked);
        timings[mode].push(performance.now() - start);
        const memory = process.memoryUsage();
        heap = Math.max(heap, memory.heapUsed);
        buffers = Math.max(buffers, memory.arrayBuffers);
        expect(result.fold).not.toBeNull();
        expect(result.statistics?.contours[0]).toBeTruthy();
        if (mode === 1) expect(result.mask).toBeDefined();
      }
    }
    const median = (values: number[]) => Math.round(values.sort((a, b) => a - b)[1] ?? NaN);
    rows.push(`| ${count.toLocaleString('en-US')} | ${median(timings[0])} | ${median(timings[1])} | ${mib(heap)} | ${mib(buffers)} |`);
  }
  console.log([
    '| Samples | Default (ms) | Mask + BER (ms) | Max sampled heap (MiB) | Max sampled buffers (MiB) |',
    '| ---: | ---: | ---: | ---: | ---: |',
    ...rows,
  ].join('\n'));
}, 120_000);
