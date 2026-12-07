import type { Trace } from '../types/trace';

import { allocateTraceColors, clampChroma, oklchToLinearSrgb, symbolFor, traceColor } from './trace-palette';
import type { PaletteTrace, SymbolSetting, TraceColorAssignment, Theme } from './trace-palette';

export type ColourBlindAssignment = TraceColorAssignment & { readonly cbIndex?: number };

// Palette A. Each entry contains the source and its matching created colour.
export const COLOUR_BLIND_PALETTE = {
  light: [
    ['oklch(0.655 0.160 244)', 'oklch(0.495 0.122 244)'],
    ['oklch(0.379 0.102 48)', 'oklch(0.539 0.102 48)'],
    ['oklch(0.571 0.120 105)', 'oklch(0.411 0.086 105)'],
    ['oklch(0.456 0.098 236)', 'oklch(0.316 0.068 236)'],
    ['oklch(0.470 0.098 77)', 'oklch(0.650 0.098 77)'],
    ['oklch(0.656 0 0)', 'oklch(0.456 0 0)'],
    ['oklch(0.539 0.112 165)', 'oklch(0.379 0.078 165)'],
    ['oklch(0.479 0.170 346)', 'oklch(0.339 0.142 346)'],
  ],
  dark: [
    ['oklch(0.695 0.170 244)', 'oklch(0.495 0.122 244)'],
    ['oklch(0.888 0.098 77)', 'oklch(0.648 0.098 77)'],
    ['oklch(0.745 0.158 105)', 'oklch(0.505 0.106 105)'],
    ['oklch(0.839 0.092 236)', 'oklch(0.679 0.092 236)'],
    ['oklch(0.726 0.170 346)', 'oklch(0.526 0.170 346)'],
    ['oklch(0.822 0 0)', 'oklch(0.622 0 0)'],
    ['oklch(0.807 0.118 48)', 'oklch(0.587 0.118 48)'],
    ['oklch(0.920 0.122 165)', 'oklch(0.760 0.122 165)'],
  ],
} as const;

export const COLOUR_BLIND_PALETTES = {
  'colour-blind': COLOUR_BLIND_PALETTE,
  'cb-protan': {
    light: [
      ['oklch(0.660 0.180 264)', 'oklch(0.510 0.144 264)'],
      ['oklch(0.400 0.100 42)', 'oklch(0.550 0.100 42)'],
      ['oklch(0.620 0.200 144)', 'oklch(0.470 0.152 144)'],
      ['oklch(0.400 0.180 324)', 'oklch(0.550 0.180 324)'],
      ['oklch(0.520 0.200 288)', 'oklch(0.370 0.160 288)'],
      ['oklch(0.580 0.100 210)', 'oklch(0.430 0.074 210)'],
      ['oklch(0.520 0.100 108)', 'oklch(0.370 0.078 108)'],
      ['oklch(0.540 0.160 0)', 'oklch(0.390 0.128 0)'],
    ],
    dark: [
      ['oklch(0.600 0.200 348)', 'oklch(0.720 0.200 348)'],
      ['oklch(0.920 0.200 114)', 'oklch(0.720 0.160 114)'],
      ['oklch(0.800 0.160 324)', 'oklch(0.600 0.160 324)'],
      ['oklch(0.640 0.180 42)', 'oklch(0.760 0.148 42)'],
      ['oklch(0.700 0.200 144)', 'oklch(0.500 0.162 144)'],
      ['oklch(0.860 0.140 198)', 'oklch(0.660 0.112 198)'],
      ['oklch(0.640 0.200 294)', 'oklch(0.760 0.136 294)'],
      ['oklch(0.660 0.000 0)', 'oklch(0.500 0.000 0)'],
    ],
  },
  'cb-deutan': {
    light: [
      ['oklch(0.400 0.160 264)', 'oklch(0.550 0.160 264)'],
      ['oklch(0.660 0.200 30)', 'oklch(0.510 0.160 30)'],
      ['oklch(0.680 0.200 312)', 'oklch(0.530 0.160 312)'],
      ['oklch(0.400 0.100 126)', 'oklch(0.550 0.100 126)'],
      ['oklch(0.460 0.180 342)', 'oklch(0.310 0.132 342)'],
      ['oklch(0.640 0.060 192)', 'oklch(0.490 0.048 192)'],
      ['oklch(0.540 0.100 66)', 'oklch(0.390 0.080 66)'],
      ['oklch(0.540 0.180 288)', 'oklch(0.390 0.144 288)'],
    ],
    dark: [
      ['oklch(0.600 0.200 264)', 'oklch(0.720 0.144 264)'],
      ['oklch(0.920 0.200 114)', 'oklch(0.720 0.160 114)'],
      ['oklch(0.600 0.140 54)', 'oklch(0.720 0.140 54)'],
      ['oklch(0.760 0.140 228)', 'oklch(0.560 0.108 228)'],
      ['oklch(0.880 0.120 168)', 'oklch(0.680 0.120 168)'],
      ['oklch(0.600 0.100 318)', 'oklch(0.720 0.100 318)'],
      ['oklch(0.780 0.140 78)', 'oklch(0.580 0.120 78)'],
      ['oklch(0.700 0.200 0)', 'oklch(0.520 0.200 0)'],
    ],
  },
  'cb-tritan': {
    light: [
      ['oklch(0.400 0.120 0)', 'oklch(0.550 0.120 0)'],
      ['oklch(0.660 0.180 264)', 'oklch(0.510 0.144 264)'],
      ['oklch(0.640 0.180 330)', 'oklch(0.490 0.144 330)'],
      ['oklch(0.400 0.100 150)', 'oklch(0.550 0.100 150)'],
      ['oklch(0.540 0.200 30)', 'oklch(0.390 0.156 30)'],
      ['oklch(0.520 0.100 228)', 'oklch(0.370 0.072 228)'],
      ['oklch(0.640 0.080 114)', 'oklch(0.490 0.064 114)'],
      ['oklch(0.480 0.180 300)', 'oklch(0.330 0.144 300)'],
    ],
    dark: [
      ['oklch(0.600 0.160 30)', 'oklch(0.720 0.160 30)'],
      ['oklch(0.860 0.160 174)', 'oklch(0.660 0.124 174)'],
      ['oklch(0.600 0.160 138)', 'oklch(0.720 0.160 138)'],
      ['oklch(0.920 0.100 90)', 'oklch(0.720 0.100 90)'],
      ['oklch(0.760 0.140 0)', 'oklch(0.560 0.140 0)'],
      ['oklch(0.760 0.140 114)', 'oklch(0.560 0.124 114)'],
      ['oklch(0.620 0.140 318)', 'oklch(0.740 0.140 318)'],
      ['oklch(0.740 0.100 234)', 'oklch(0.540 0.100 234)'],
    ],
  },
} as const;

export type HuePalette = 'standard' | keyof typeof COLOUR_BLIND_PALETTES;

export function isColourBlindPalette(palette: unknown): palette is keyof typeof COLOUR_BLIND_PALETTES {
  return typeof palette === 'string' && Object.hasOwn(COLOUR_BLIND_PALETTES, palette);
}

export function allocateColourBlindCreated(traces: readonly PaletteTrace[], previous: ReadonlyMap<string, ColourBlindAssignment>): Map<string, ColourBlindAssignment> {
  const assignments: Map<string, ColourBlindAssignment> = allocateTraceColors(traces, previous);
  const byId = new Map(traces.map(trace => [trace.id, trace]));
  const resolved = new Map<string, number>();

  const sourceIndex = (trace: PaletteTrace, visiting: Set<string>): number | undefined => {
    const slot = assignments.get(trace.id);
    if (!slot || visiting.has(trace.id)) return undefined;
    if (trace.kind === 'raw') return slot.index;
    const cached = resolved.get(trace.id);
    if (cached !== undefined) return cached;
    visiting.add(trace.id);
    for (const id of trace.sourceTraceIds ?? []) {
      const parent = byId.get(id);
      const saved = previous.get(id);
      const index = parent ? sourceIndex(parent, visiting) : saved?.cbIndex ?? saved?.index;
      if (index !== undefined) {
        visiting.delete(trace.id);
        resolved.set(trace.id, index);
        return index;
      }
    }
    visiting.delete(trace.id);
    return undefined;
  };

  for (const trace of traces) {
    const slot = assignments.get(trace.id);
    if (slot?.palette === 'created') {
      const cbIndex = sourceIndex(trace, new Set()) ?? slot.cbIndex ?? slot.index;
      assignments.set(trace.id, { ...slot, cbIndex });
    }
  }
  return assignments;
}

const HIGH_SOURCE_CHROMA = {
  light: [0.220, 0.194, 0.098, 0.086, 0.220, 0.136, 0.140, 0.090],
  dark: [0.088, 0.108, 0.166, 0.148, 0.132, 0.108, 0.180, 0.120],
} as const;

function parseOklch(value: string): [number, number, number] {
  const [lightness = 0, chroma = 0, hue = 0] = value.slice(6, -1).split(' ').map(Number);
  return [lightness, chroma, hue];
}

/** Conservative luminance bounds for the lightest/darkest high-contrast plot across all tints. */
const PLOT_LUMINANCE = { light: 0.96, dark: 0.002 } as const;

function accessibleCreatedColour(lightness: number, chroma: number, hue: number, theme: Theme): string {
  const fits = (l: number) => {
    const [r, g, b] = oklchToLinearSrgb(l, clampChroma(l, chroma, hue), hue);
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const plot = PLOT_LUMINANCE[theme];
    return (Math.max(plot, luminance) + 0.05) / (Math.min(plot, luminance) + 0.05) >= 4.5;
  };
  // Some prescribed parent-relative steps need a small lightness correction to meet 4.5:1.
  if (!fits(lightness)) {
    let passing = theme === 'light' ? 0.30 : 0.90;
    let failing = lightness;
    for (let i = 0; i < 18; i++) {
      const middle = (passing + failing) / 2;
      if (fits(middle)) passing = middle;
      else failing = middle;
    }
    lightness = passing;
  }
  return `oklch(${lightness} ${clampChroma(lightness, chroma, hue)} ${hue})`;
}

function highContrastTraceColor(assignment: ColourBlindAssignment, theme: Theme, palette: HuePalette): string {
  if (palette === 'standard') {
    if (assignment.palette === 'source') {
      const chroma = HIGH_SOURCE_CHROMA[theme][assignment.index] ?? 0;
      const lightness = theme === 'light' ? 0.480 : 0.820;
      return `oklch(${lightness} ${chroma} ${assignment.hue})`;
    }
    const [normalLightness, chroma, hue] = parseOklch(traceColor(assignment, theme));
    const parentShift = theme === 'light' ? -0.10 : 0.07;
    return accessibleCreatedColour(normalLightness + parentShift, chroma, hue, theme);
  }

  const pair = COLOUR_BLIND_PALETTES[palette][theme][assignment.cbIndex ?? assignment.index];
  if (!pair) return highContrastTraceColor(assignment, theme, 'standard');
  const [sourceLightness, sourceChroma, hue] = parseOklch(pair[0]);
  const lightness = theme === 'light' ? Math.max(0.30, Math.min(0.52, sourceLightness - 0.06))
    : Math.max(0.72, Math.min(0.92, sourceLightness + 0.05));
  if (assignment.palette === 'source') return `oklch(${lightness} ${clampChroma(lightness, sourceChroma * 1.15, hue)} ${hue})`;

  const [createdLightness, createdChroma] = parseOklch(pair[1]);
  return accessibleCreatedColour(lightness + createdLightness - sourceLightness, createdChroma * 1.15, hue, theme);
}

export function displayTraceColor(assignment: ColourBlindAssignment, theme: Theme, palette: HuePalette, highContrast = false): string {
  if (highContrast) return highContrastTraceColor(assignment, theme, palette);
  if (palette === 'standard') return traceColor(assignment, theme);
  const pair = COLOUR_BLIND_PALETTES[palette][theme][assignment.cbIndex ?? assignment.index];
  return pair?.[assignment.palette === 'created' ? 1 : 0] ?? traceColor(assignment, theme);
}

export function forcesHollowTraceSymbol(kind: 'raw' | 'derived', palette: HuePalette): boolean {
  return kind === 'derived' && isColourBlindPalette(palette);
}

export function traceDisplaySymbol(assignment: TraceColorAssignment, setting: SymbolSetting, palette: HuePalette) {
  const force = forcesHollowTraceSymbol(assignment.palette === 'created' ? 'derived' : 'raw', palette);
  return symbolFor(assignment, force ? 'always' : setting);
}

export function makeTraceColorResolver(traces: readonly Trace[], overrides: Readonly<Record<string, string>>, theme: Theme, slots: Readonly<Record<string, TraceColorAssignment>>, palette: HuePalette, highContrast = false) {
  const assignments = allocateColourBlindCreated(traces, new Map(Object.entries(slots)));
  return (trace: Trace, prefer?: 'palette-a'): string => {
    const assignment = assignments.get(trace.id);
    const useOverride = prefer !== 'palette-a' || !isColourBlindPalette(palette);
    return (useOverride && overrides[trace.name]) || (assignment ? displayTraceColor(assignment, theme, palette, highContrast) : 'var(--accent)');
  };
}
