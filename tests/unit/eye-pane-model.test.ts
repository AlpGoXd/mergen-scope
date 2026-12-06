import { describe, expect, it } from 'vitest';
import { EYE_SHADINGS, eyeRamp, eyeRampColour, eyeRampCss, eyeShadingOptions, eyeUsesDarkPlot } from '../../src/domain/analysis/eye/colour-maps';
import { eyeCountAt, eyeDensity, eyeOpeningTagPositions, eyeRasterSize, eyeXTicks, paintEyeDensity, visibleEyeCrossings, zoomEyeRange } from '../../src/domain/analysis/eye/eye-pane-model';

it('keeps only crossing dots whose entire halo fits in the current X and Y view', () => {
  const size = { width: 300, height: 200 };
  const overlay = { openings: [{
    height: { x: 1.5, y1: -0.8, y2: 0.8 }, width: { x1: 1.1, x2: 1.9, y: 0 },
    crossings: [0, 1, 2, 3].map(x => ({ x, y: 0 })),
  }] };
  const y = { min: -1, max: 1 };
  expect(visibleEyeCrossings(overlay, { x: { min: 0, max: 3 }, y }, size)).toEqual([{ x: 1, y: 0 }, { x: 2, y: 0 }]);
  const zoom = { x: { min: 0.98, max: 2.5 }, y };
  expect(visibleEyeCrossings(overlay, zoom, size)).toEqual([{ x: 2, y: 0 }]);
  expect(visibleEyeCrossings(overlay, { ...zoom, y: { min: -0.01, max: 1 } }, size)).toEqual([]);
});
import { footerHints } from '../../src/domain/shortcuts';
import type { EyeHistogram } from '../../src/domain/analysis/eye/types';
import { oklchHue } from '../../src/domain/color-hue';
import { makeTraceColorResolver } from '../../src/domain/trace-colors';
import { makeTestTrace } from './helpers';

// Recover OKLab L from the quantized display colours, including out-of-gamut stops.
function rampLightness(ramp: Uint8ClampedArray, index: number) {
  const [r = 0, g = 0, b = 0] = Array.from(ramp.slice(index * 4, index * 4 + 3), byte => {
    const v = byte / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2104542553 * Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    + 0.793617785 * Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    - 0.0040720468 * Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
}

describe('Eye shading', () => {
  it.each([
    ['trace-hue', 'light', 0.86, 0.40, 0.035, 0.165, 244, 244],
    ['trace-hue', 'dark', 0.36, 0.90, 0.06, 0.14, 244, 244],
    ['grey', 'light', 0.86, 0.28, 0, 0, 244, 244],
    ['grey', 'dark', 0.35, 0.95, 0, 0, 244, 244],
    ['viridis', 'light', 0.30, 0.92, 0.09, 0.17, 295, 100],
    ['inferno', 'light', 0.30, 0.96, 0.06, 0.13, 300, 100],
    ['cividis', 'light', 0.30, 0.90, 0.08, 0.14, 255, 95],
  ] as const)('%s in %s keeps the specified endpoints and monotonic lightness', (shading, theme, lowL, highL, lowC, highC, lowHue, highHue) => {
    const hue = 244;
    const rare = eyeRampColour(shading, theme, hue, 0);
    const often = eyeRampColour(shading, theme, hue, 1);
    expect(rare).toEqual({ l: lowL, c: lowC, h: lowHue });
    expect(often.l).toBeCloseTo(highL);
    expect(often.c).toBeCloseTo(highC);
    expect(often.h).toBe(highHue);
    const ramp = eyeRamp(shading, theme, hue);
    expect(rampLightness(ramp, 0)).toBeCloseTo(lowL, 2);
    expect(rampLightness(ramp, 255)).toBeCloseTo(highL, 2);
    const sign = highL > lowL ? 1 : -1;
    for (let i = 1; i < 256; i++) {
      const previous = eyeRampColour(shading, theme, hue, (i - 1) / 255);
      const next = eyeRampColour(shading, theme, hue, i / 255);
      expect(sign * (next.l - previous.l)).toBeGreaterThan(0);
    }
    for (let i = 8; i < 256; i += 8) {
      expect(sign * (rampLightness(ramp, i) - rampLightness(ramp, i - 8))).toBeGreaterThan(0);
    }
  });

  it('uses the same ramps in both themes for the four dark maps', () => {
    const maps = ['viridis', 'inferno', 'cividis', 'scope'] as const;
    for (const map of maps) {
      expect(eyeUsesDarkPlot(map)).toBe(true);
      expect(eyeRamp(map, 'light', 0)).toEqual(eyeRamp(map, 'dark', 0));
    }
    expect(eyeUsesDarkPlot('trace-hue')).toBe(false);
    expect(eyeUsesDarkPlot('grey')).toBe(false);
    expect(eyeRampColour('scope', 'dark', 0, 0)).toEqual({ l: 0.50, c: 0.16, h: 265 });
    expect(eyeRampColour('scope', 'dark', 0, 1)).toEqual({ l: 0.82, c: 0.16, h: 20 });
    expect(eyeRampColour('scope', 'dark', 0, 0.5).l).toBeLessThan(eyeRampColour('scope', 'dark', 0, 0.25).l);
  });

  it.each(EYE_SHADINGS)('$label keeps its first displayed colour at least 0.12 from the plot', ({ value }) => {
    for (const [theme, lightPlot, darkPlot] of [
      ['light', 0.996, 0.150],
      ['light', 0.990, 0.100],
      ['dark', 0.996, 0.150],
      ['dark', 0.990, 0.100],
      ['light', 0.985, 0.170], // Print export
      ['dark', 0.985, 0.170], // Dark export
    ] as const) {
      const dark = theme === 'dark' || eyeUsesDarkPlot(value);
      for (const hue of [0, 45, 90, 135, 180, 225, 270, 315]) {
        const rare = rampLightness(eyeRamp(value, theme, hue), 0);
        expect(dark ? rare - darkPlot : lightPlot - rare).toBeGreaterThanOrEqual(0.12);
      }
    }
  });

  it('supplies each shading option with its accessible name, hint and live swatch', () => {
    const maps = eyeShadingOptions('light', 244);
    expect(maps.map(({ label, note }) => [label, note])).toEqual([
      ['Trace hue', 'Uses the trace colour.'],
      ['Viridis', 'Even steps, colour-blind safe.'],
      ['Inferno', 'High contrast for rare paths.'],
      ['Cividis', 'Designed for colour-blind viewers.'],
      ['Grey', 'For print and reports.'],
      ['Scope', 'Classic rainbow. Not colour-blind safe.'],
    ]);
    for (const { value, swatch } of maps) {
      expect(swatch).toEqual({
        gradient: eyeRampCss(eyeRamp(value, 'light', 244)),
        darkPlot: eyeUsesDarkPlot(value),
      });
    }
    expect(eyeShadingOptions('light', 30)[0]?.swatch.gradient).not.toBe(maps[0]?.swatch.gradient);
  });

  it('maps counts with the requested density scale and clamps both ends', () => {
    expect(eyeDensity(9, 99, 'log')).toBeCloseTo(0.5);
    expect(eyeDensity(9, 99, 'linear')).toBeCloseTo(9 / 99);
    expect(eyeDensity(0, 99, 'log')).toBe(0);
    expect(eyeDensity(10, 0, 'linear')).toBe(0);
    expect(eyeDensity(200, 99, 'linear')).toBe(1);
  });

  it('uses the Palette A hue for shading even when the trace has a custom colour', () => {
    const trace = makeTestTrace({ id: 'scope', name: 'scope' });
    const overrides = { scope: '#ff0000' };
    const standard = makeTraceColorResolver([trace], overrides, 'light', {}, 'standard');
    const accessible = makeTraceColorResolver([trace], overrides, 'light', {}, 'colour-blind');
    expect(standard(trace, 'palette-a')).toBe('#ff0000');
    expect(accessible(trace)).toBe('#ff0000');
    expect(oklchHue(accessible(trace, 'palette-a'))).toBe(244);
  });
});

const histogram: EyeHistogram = {
  xBins: 2, yBins: 2, counts: new Uint32Array([3, 0, 1, 12]),
  xSpanUI: [-0.5, 1.5], ySpanV: [-1, 1], pointCount: 16, maxCount: 12,
};

describe('Eye plot', () => {
  it('looks up bins in physical coordinates, including the outer edges', () => {
    expect(eyeCountAt(histogram, 0, -0.5)).toBe(3);
    expect(eyeCountAt(histogram, 0.5, 0)).toBe(12);
    expect(eyeCountAt(histogram, 1.5, 1)).toBe(12);
    expect(eyeCountAt(histogram, 1, -1)).toBe(0);
    expect(eyeCountAt(histogram, 1.51, 0)).toBe(0);
    expect(eyeCountAt(histogram, 0, Number.NaN)).toBe(0);
  });

  it('draws high voltage at the top and leaves empty bins clear', () => {
    const ramp = eyeRamp('grey', 'light', 0);
    const data = new Uint8ClampedArray(2 * 2 * 4);
    paintEyeDensity(data, histogram, ramp, 'linear');
    expect([data[3], data[7], data[11], data[15]]).toEqual([255, 255, 255, 0]);
    expect(data.slice(4, 8)).toEqual(ramp.slice(-4));
  });

  it('uses device pixels and caps very large backing allocations', () => {
    expect(eyeRasterSize(640, 200, 2)).toEqual({ xBins: 1280, yBins: 400 });
    const { xBins, yBins } = eyeRasterSize(10_000, 10_000, 3);
    expect(xBins * yBins).toBeLessThanOrEqual(16_777_216);
  });

  it('zooms around the cursor and clamps the span at each limit', () => {
    const min = zoomEyeRange({ min: 0, max: 0.105 }, -1, 0.0525, 0.1, 2);
    expect(min.max - min.min).toBeCloseTo(0.1);
    expect((min.max + min.min) / 2).toBeCloseTo(0.0525);
    const max = zoomEyeRange({ min: -1, max: 2.9 }, 1, -1, 0.01, 4);
    expect(max).toEqual({ min: -1, max: 3 });
    expect(zoomEyeRange({ min: 0, max: 2e-12 }, -1, 1e-12, 1e-14, 4e-12).max).toBeLessThan(2e-12);
  });

  it('shows the Eye navigation gestures in the footer', () => {
    expect(footerHints('eye').map(({ action, effect }) => `${action} ${effect}`).join(' · '))
      .toBe('Scroll Y scale · Ctrl+scroll UI zoom · Ctrl+drag pan · Double-click fit');
  });

  it('uses half-UI ticks and shows the same positions in picoseconds', () => {
    const range = { min: -0.5, max: 1.5 };
    expect(eyeXTicks(range, 'ui', 100e-12)).toEqual({
      step: 0.5, unit: 'UI',
      ticks: [
        { value: -0.5, label: '−0.5' }, { value: 0, label: '0' }, { value: 0.5, label: '0.5' },
        { value: 1, label: '1' }, { value: 1.5, label: '1.5' },
      ],
    });
    const ps = eyeXTicks(range, 'time', 100e-12);
    expect(ps.unit).toBe('ps');
    expect(ps.step).toBeCloseTo(50);
    expect(ps.ticks.map(tick => tick.label)).toEqual(['−50', '0', '50', '100', '150']);
  });

  it('adds subdivisions when zoomed and rejects a non-finite range', () => {
    expect(eyeXTicks({ min: 0.24, max: 0.42 }, 'ui', 100e-12).ticks.map(tick => tick.value)).toEqual([0.25, 0.3125, 0.375]);
    expect(eyeXTicks({ min: -Infinity, max: 1 }, 'ui', 0).ticks).toEqual([]);
  });
});

describe('Eye opening tags', () => {
  const plot = { left: 0, top: 0, right: 240, bottom: 160 };
  const sizes = [{ height: { width: 44, height: 13 }, width: { width: 52, height: 13 } }];

  it('places W below the left half of a clean NRZ opening with a rail-to-rail height bar', () => {
    const nrzPlot = { left: 0, top: 0, right: 1000, bottom: 250 };
    const opening = { height: { x: 500, top: 10, bottom: 240 }, width: { left: 250, right: 750, y: 125 } };
    expect(eyeOpeningTagPositions([opening], sizes, nrzPlot).openingTags).toEqual([
      { height: { x: 508, y: 14 }, width: { x: 442, y: 133 } },
    ]);
  });

  it('places W below the right half when the left half is too narrow', () => {
    const opening = { height: { x: 50, top: 20, bottom: 100 }, width: { left: 30, right: 170, y: 60 } };
    expect(eyeOpeningTagPositions([opening], sizes, plot).openingTags).toEqual([
      { height: { x: 58, y: 24 }, width: { x: 56, y: 68 } },
    ]);
  });

  it('drops each tag when its opening is smaller than the text plus clearance', () => {
    const opening = { height: { x: 105, top: 20, bottom: 36 }, width: { left: 75, right: 130, y: 30 } };
    expect(eyeOpeningTagPositions([opening], sizes, plot).openingTags).toEqual([{ height: null, width: null }]);
  });

  it('drops W when neither half fits even though the full width would', () => {
    const opening = { height: { x: 100, top: 20, bottom: 100 }, width: { left: 45, right: 155, y: 60 } };
    expect(eyeOpeningTagPositions([opening], sizes, plot).openingTags).toEqual([
      { height: { x: 108, y: 24 }, width: null },
    ]);
  });

  it('drops W when placing it below the width bar would clip its halo', () => {
    const opening = { height: { x: 105, top: 20, bottom: 155 }, width: { left: 30, right: 170, y: 138 } };
    expect(eyeOpeningTagPositions([opening], sizes, plot).openingTags).toEqual([
      { height: { x: 113, y: 24 }, width: null },
    ]);
  });

  it('places each BER tag clear of opening tags, crossing dots and other BER tags', () => {
    const opening = { height: { x: 100, top: 20, bottom: 112 }, width: { left: 30, right: 190, y: 80 } };
    const tag = { width: 30, height: 13 };
    const contours = [{ left: 40, right: 165, top: 20, bottom: 115, tag }, { left: 45, right: 160, top: 20, bottom: 115, tag }];
    const { openingTags, contourTags } = eyeOpeningTagPositions([opening], sizes, plot, contours, [{ x: 54, y: 32 }]);
    expect(openingTags).toEqual([{ height: { x: 108, y: 24 }, width: { x: 42, y: 88 } }]);
    expect(contourTags).toEqual([{ x: 129, y: 96 }, null]);
  });
});
