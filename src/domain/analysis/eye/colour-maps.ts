import { oklchToRgb } from '../../color-hue';
import { clampChroma } from '../../trace-palette';
import type { Theme } from '../../trace-palette';

export const EYE_SHADINGS = [
  { value: 'trace-hue', label: 'Trace hue', note: 'Uses the trace colour.' },
  { value: 'viridis', label: 'Viridis', note: 'Even steps, colour-blind safe.' },
  { value: 'inferno', label: 'Inferno', note: 'High contrast for rare paths.' },
  { value: 'cividis', label: 'Cividis', note: 'Designed for colour-blind viewers.' },
  { value: 'grey', label: 'Grey', note: 'For print and reports.' },
  { value: 'scope', label: 'Scope', note: 'Classic rainbow. Not colour-blind safe.' },
] as const;
export type EyeShading = (typeof EYE_SHADINGS)[number]['value'];

export function eyeShading(value: unknown): EyeShading {
  return EYE_SHADINGS.find(map => map.value === value)?.value ?? 'trace-hue';
}

export function eyeUsesDarkPlot(shading: EyeShading): boolean {
  return shading !== 'trace-hue' && shading !== 'grey';
}

const darkRamps = {
  viridis: [[0.30, 0.09, 295], [0.52, 0.12, 225], [0.73, 0.15, 155], [0.92, 0.17, 100]],
  inferno: [[0.30, 0.06, 300], [0.42, 0.19, 340], [0.66, 0.22, 30], [0.96, 0.13, 100]],
  cividis: [[0.30, 0.08, 255], [0.49, 0.04, 245], [0.67, 0.04, 100], [0.90, 0.14, 95]],
  scope: [[0.50, 0.16, 265], [0.72, 0.16, 210], [0.67, 0.16, 145], [0.85, 0.16, 85], [0.82, 0.16, 20]],
} as const;

export function eyeRampColour(shading: EyeShading, theme: Theme, hue: number, density: number) {
  const t = Math.max(0, Math.min(1, density));
  if (shading !== 'trace-hue' && shading !== 'grey') {
    const stops = darkRamps[shading];
    const index = t * (stops.length - 1);
    const lower = Math.floor(index);
    const a = stops[lower] ?? stops[0];
    const b = stops[lower + 1] ?? a;
    const mix = index - lower;
    const hueDelta = (b[2] - a[2] + 540) % 360 - 180;
    return {
      l: a[0] + (b[0] - a[0]) * mix,
      c: a[1] + (b[1] - a[1]) * mix,
      h: (a[2] + hueDelta * mix + 360) % 360,
    };
  }
  const [rare, often] = shading === 'grey'
    ? theme === 'dark' ? [[0.35, 0], [0.95, 0]] as const : [[0.90, 0], [0.28, 0]] as const
    : theme === 'dark' ? [[0.36, 0.06], [0.90, 0.14]] as const : [[0.90, 0.035], [0.40, 0.165]] as const;
  // Leave at least 0.12 lightness difference on the light plot, including the print palette.
  // Blend back into the original ramp by the first eighth of the density scale.
  const rareAdjustment = theme === 'light' ? -0.04 * Math.max(0, 1 - 8 * t) : 0;
  return {
    l: rare[0] + (often[0] - rare[0]) * t + rareAdjustment,
    c: rare[1] + (often[1] - rare[1]) * t,
    h: hue,
  };
}

export const EYE_RAMP_SIZE = 256;

export function eyeRamp(shading: EyeShading, theme: Theme, hue: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(EYE_RAMP_SIZE * 4);
  for (let index = 0; index < EYE_RAMP_SIZE; index += 1) {
    const { l, c, h } = eyeRampColour(shading, theme, hue, index / (EYE_RAMP_SIZE - 1));
    rgba.set(oklchToRgb(l, clampChroma(l, c, h), h), index * 4);
    rgba[index * 4 + 3] = 255;
  }
  return rgba;
}

export function eyeRampStops(ramp: Uint8ClampedArray) {
  return Array.from({ length: 9 }, (_, index) => {
    const offset = index / 8;
    const start = Math.round(offset * (EYE_RAMP_SIZE - 1)) * 4;
    return { offset, colour: `rgb(${ramp[start]}, ${ramp[start + 1]}, ${ramp[start + 2]})` };
  });
}

export function eyeRampCss(ramp: Uint8ClampedArray): string {
  return `linear-gradient(90deg, ${eyeRampStops(ramp).map(stop => stop.colour).join(', ')})`;
}

export function eyeShadingOptions(theme: Theme, hue: number) {
  return EYE_SHADINGS.map(map => ({
    ...map,
    swatch: { gradient: eyeRampCss(eyeRamp(map.value, theme, hue)), darkPlot: eyeUsesDarkPlot(map.value) },
  }));
}
