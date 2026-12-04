import { oklchToRgb } from '../../color-hue';
import { clampChroma } from '../../trace-palette';
import type { Theme } from '../../trace-palette';

export type EyeShading = 'trace-hue' | 'grey';

export function eyeRampColour(shading: EyeShading, theme: Theme, hue: number, density: number) {
  const [rare, often] = shading === 'grey'
    ? theme === 'dark' ? [[0.35, 0], [0.95, 0]] as const : [[0.90, 0], [0.28, 0]] as const
    : theme === 'dark' ? [[0.36, 0.06], [0.90, 0.14]] as const : [[0.90, 0.035], [0.40, 0.165]] as const;
  return {
    l: rare[0] + (often[0] - rare[0]) * density,
    c: rare[1] + (often[1] - rare[1]) * density,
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
