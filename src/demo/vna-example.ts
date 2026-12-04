// A synthetic 10 m antenna sweep. Generate the file and its preview from the same 50 ohm model.
const resonanceMHz = 28.074;
const frequencies = [...Array.from({ length: 61 }, (_, index) => 27 + index * 0.05), resonanceMHz].sort((a, b) => a - b);
export const exampleSweep = frequencies.map(mhz => {
  const resistance = 60;
  const reactance = 45 * (mhz - resonanceMHz);
  const denominator = (resistance + 50) ** 2 + reactance ** 2;
  const re = (resistance ** 2 + reactance ** 2 - 50 ** 2) / denominator;
  const im = 100 * reactance / denominator;
  const gamma = Math.hypot(re, im);
  return { mhz, re, im, swr: (1 + gamma) / (1 - gamma) };
});

export function makeExampleFile() {
  const rows = exampleSweep.map(({ mhz, re, im }) => [mhz.toFixed(3), re.toPrecision(12), im.toPrecision(12)].join(' '));
  return new File([['! Synthetic 10 m antenna example', '# MHz S RI R 50', ...rows].join('\n')], '10m-example.s1p', { type: 'text/plain' });
}
