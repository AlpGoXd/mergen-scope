import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appNeutralLabels, appNeutrals } from '../../src/components/settings/app-preferences';
import type { AppPreferences } from '../../src/components/settings/app-preferences';
import { displayTraceColor } from '../../src/domain/trace-colors';
import { CREATED_HUES, oklchToLinearSrgb, SOURCE_HUES } from '../../src/domain/trace-palette';
import { xLinkGroupColours } from '../../src/domain/x-link-colours';

// Normalize line endings: a Windows checkout (core.autocrlf) has CRLF, and the parsing below splits on '\n'.
const css = readFileSync(new URL('../../src/appearance-colours.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const baseCss = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const spec = readFileSync(new URL('../../docs/design/colour-values.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function tokens(rule: string, stylesheet = css): Record<string, string> {
  const bodies = Array.from(stylesheet.matchAll(/^([^\n]+) \{([^}]+)\}/gm))
    .filter(match => match[1] === rule);
  if (!bodies.length) throw new Error(`Missing CSS rule ${rule}`);
  return Object.fromEntries(bodies.flatMap(rule => Array.from((rule[2] ?? '').matchAll(/(--[\w-]+):\s*([^;]+);/g), match => [match[1], match[2]])));
}

function computedToken(name: string, palette: Record<string, string>): string {
  const value = palette[name];
  if (value === undefined) throw new Error(`Missing CSS token ${name}`);
  return value
    .replace(/var\((--[\w-]+)\)/g, (_, token: string) => computedToken(token, palette))
    .replace(/calc\(([\d.]+)\s*\*\s*([\d.]+)\)/g, (_, chroma: string, scale: string) => String(Number((Number(chroma) * Number(scale)).toFixed(6))));
}

function appPalette(theme: 'light' | 'dark', tint: AppPreferences['neutral'], contrast: AppPreferences['contrast']) {
  const themeSelector = theme === 'dark' ? '.theme-dark' : ':not(.theme-dark)';
  const variant = tint === 'slate' ? '' : `[data-neutral="${tint}"]`;
  return {
    ...tokens(':root'),
    ...(theme === 'dark' ? tokens(':root.theme-dark') : {}),
    ...(variant ? tokens(`:root${variant}`) : {}),
    ...(contrast === 'high' ? {
      ...tokens(':root[data-contrast="high"]'),
      ...tokens(`:root${themeSelector}[data-contrast="high"]`),
      ...(variant ? tokens(`:root${themeSelector}${variant}[data-contrast="high"]`) : {}),
    } : {}),
  };
}

function tuple(colour: string): [number, number, number] {
  const parts = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(colour);
  if (!parts) throw new Error(`Expected OKLCH, got ${colour}`);
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])];
}

function luminance(colour: ReturnType<typeof tuple>): number {
  const [red, green, blue] = oklchToLinearSrgb(...colour);
  const clamp = (channel: number) => Math.min(1, Math.max(0, channel));
  return 0.2126 * clamp(red) + 0.7152 * clamp(green) + 0.0722 * clamp(blue);
}

function contrastRatio(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const greyTokens = ['bg', 'panel', 'raised', 'border', 'border-strong', 'text', 'text-muted'] as const;
const selectionTokens = ['accent', 'on-fill', 'on-ink', 'on-line'] as const;
const perTypePalettes = ['cb-protan', 'cb-deutan', 'cb-tritan'] as const;
const huePalettes = ['standard', 'colour-blind', ...perTypePalettes] as const;

it('includes Ember as the eighth tint', () => {
  expect(appNeutrals).toHaveLength(8);
  expect(appNeutrals.at(-1)).toBe('ember');
});

describe.each(['light', 'dark'] as const)('%s appearance', theme => {
  describe.each(['normal', 'high'] as const)('%s contrast', contrast => {
    it.each(appNeutrals)('%s defines each exact colour and meets the contrast thresholds', tint => {
      const palette = appPalette(theme, tint, contrast);
      const title = appNeutralLabels[tint];
      const heading = contrast === 'high' ? 'High' : 'Normal';
      const section = spec.split(`## ${heading} contrast\n`)[1]?.split('\n## ')[0] ?? '';
      const rows = section.split(new RegExp(`\\n${title}(?: \\(hue \\d+\\))?:\\n`))[1]?.split('\n\n')[0] ?? '';
      const required = contrast === 'high' ? [...greyTokens, 'accent'] : [...greyTokens, 'plot', ...selectionTokens];
      for (const token of required) {
        const match = new RegExp(`--${token}: (oklch\\([^)]+\\)) \\| (oklch\\([^)]+\\))`).exec(rows);
        const exact = match?.[theme === 'light' ? 1 : 2];
        if (!exact) throw new Error(`Missing tint value ${tint} ${token}`);
        expect(tuple(computedToken(`--${token}`, palette)), token).toEqual(tuple(exact));
      }
      const luminanceOf = (token: string) => luminance(tuple(computedToken(`--${token}`, palette)));
      expect(contrastRatio(luminanceOf('text'), luminanceOf('bg'))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(luminanceOf('text'), luminanceOf('panel')), 'footer sentence').toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(luminanceOf('text-muted'), luminanceOf('panel'))).toBeGreaterThanOrEqual(4.5);
      if (contrast === 'high') {
        expect(contrastRatio(luminanceOf('border'), luminanceOf('bg'))).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(luminanceOf('accent'), luminanceOf('bg'))).toBeGreaterThanOrEqual(7);
        expect(contrastRatio(luminanceOf('accent'), luminanceOf('panel'))).toBeGreaterThanOrEqual(7);
        expect(computedToken('--plot', palette)).toBe(computedToken('--bg', palette));
        expect(computedToken('--on-fill', palette)).toBe(computedToken('--accent', palette));
        expect(computedToken('--on-ink', palette)).toBe(computedToken('--bg', palette));
      }
    });
  });
});

it.each(['normal', 'high'] as const)('matches the dark theme for every light-theme dark Eye plot in %s contrast', contrast => {
  const eyeOverrides = tokens(':root:not(.theme-dark) .eye-dark-plot:not(.export-tokens *)');
  for (const tint of appNeutrals) {
    const eye = { ...appPalette('light', tint, contrast), ...eyeOverrides };
    const dark = appPalette('dark', tint, contrast);
    for (const name of ['--plot', '--grid', '--text', '--text-muted']) {
      expect(computedToken(name, eye), `${tint} ${name}`).toBe(computedToken(name, dark));
    }
  }
});

describe.each(['light', 'dark'] as const)('%s Edit layout pane headers', theme => {
  it.each(['normal', 'high'] as const)('keep at least 4.5:1 contrast in %s contrast', contrast => {
    const themeClass = theme === 'dark' ? '.theme-dark' : '';
    const palette = {
      ...tokens(':root, .export-tokens', baseCss),
      ...(themeClass ? tokens(themeClass, baseCss) : {}),
      ...(contrast === 'high' ? tokens(`:root${themeClass}[data-contrast="high"] .app-root`) : {}),
    };
    const ink = luminance(tuple(computedToken('--pane-ink', palette)));
    const fill = luminance(tuple(computedToken('--pane-fill', palette)));
    expect(contrastRatio(ink, fill)).toBeGreaterThanOrEqual(4.5);
  });
});

it.each(['light', 'dark'] as const)('every sharpened trace has at least 4.5:1 contrast on every %s plot', theme => {
  for (const tint of appNeutrals) {
    const plot = computedToken('--plot', appPalette(theme, tint, 'high'));
    const background = luminance(tuple(plot));
    for (const [index, hue] of SOURCE_HUES.entries()) {
      for (const palette of huePalettes) {
        const source = displayTraceColor({ palette: 'source', index, hue, round: 0 }, theme, palette, true);
        expect(contrastRatio(luminance(tuple(source)), background), `${tint} ${palette} ${source}`).toBeGreaterThanOrEqual(4.5);
        for (const createdHue of CREATED_HUES) {
          const created = displayTraceColor({ palette: 'created', index, cbIndex: index, hue: createdHue, round: 0 }, theme, palette, true);
          expect(contrastRatio(luminance(tuple(created)), background), `${tint} ${palette} ${created}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  }
});

describe.each(['light', 'dark'] as const)('%s normal-contrast plots', theme => {
  it.each(perTypePalettes)('keep at least 3:1 contrast for every %s source and created trace', palette => {
    for (const tint of appNeutrals) {
      const background = luminance(tuple(computedToken('--plot', appPalette(theme, tint, 'normal'))));
      for (const [index, hue] of SOURCE_HUES.entries()) {
        for (const kind of ['source', 'created'] as const) {
          const colour = displayTraceColor({ palette: kind, index, hue, round: 0 }, theme, palette);
          expect(contrastRatio(luminance(tuple(colour)), background), `${tint} ${palette} ${kind} slot ${index + 1} ${colour}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });
});

function mixOklch(
  [aL, aC, aH]: ReturnType<typeof tuple>, [bL, bC, bH]: ReturnType<typeof tuple>, weight: number,
): ReturnType<typeof tuple> {
  // CSS color-mix defaults to the shorter hue arc. A neutral takes the other colour's hue.
  const start = aC === 0 ? bH : aH;
  const end = bC === 0 ? start : bH;
  const arc = (end - start + 540) % 360 - 180;
  return [weight * aL + (1 - weight) * bL, weight * aC + (1 - weight) * bC, start + (1 - weight) * arc];
}

describe.each(['light', 'dark'] as const)('%s X-link chips', theme => {
  it.each(huePalettes)('keep at least 4.5:1 ink contrast with the %s palette', palette => {
    for (const tint of appNeutrals) {
      const normal = appPalette(theme, tint, 'normal');
      const high = appPalette(theme, tint, 'high');
      const raised = tuple(computedToken('--raised', normal));
      const text = tuple(computedToken('--text', normal));
      const highRaised = tuple(computedToken('--raised', high));
      const highText = luminance(tuple(computedToken('--text', high)));
      for (const [index, hue] of SOURCE_HUES.entries()) {
        const group = `x${SOURCE_HUES.length - index}`;
        const colours = xLinkGroupColours(group, theme, palette);
        if (!colours) throw new Error(`Missing colour for ${group}`);
        expect(colours.source).toBe(displayTraceColor({ palette: 'source', index, hue, round: 0 }, theme, palette));
        expect(xLinkGroupColours(`x${2 * SOURCE_HUES.length - index}`, theme, palette)).toEqual(colours);
        const source = tuple(colours.source);
        const fill = luminance(mixOklch(source, raised, 0.16));
        const ink = luminance(mixOklch(source, text, colours.inkWeight / 100));
        expect(contrastRatio(ink, fill), `${tint}, ${group}, normal`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(highText, luminance(mixOklch(source, highRaised, 0.16))), `${tint}, ${group}, high`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
