import { linkGroupNumber } from './x-link';
import { displayTraceColor } from './trace-colors';
import type { HuePalette } from './trace-colors';
import { SOURCE_HUES } from './trace-palette';
import type { Theme } from './trace-palette';

// Slots that need a 60% source mix to reach 4.5:1 on every tint.
const LOWER_INK_WEIGHT: Partial<Record<Theme, Partial<Record<HuePalette, readonly number[]>>>> = {
  light: {
    'colour-blind': [0, 5],
    'cb-protan': [0, 2],
    'cb-deutan': [1, 2, 5],
    'cb-tritan': [1, 6],
  },
};

export function xLinkGroupColours(group: string, theme: Theme, palette: HuePalette) {
  const number = linkGroupNumber(group);
  if (number === undefined) return undefined;
  const index = SOURCE_HUES.length - 1 - ((number - 1) % SOURCE_HUES.length);
  const hue = SOURCE_HUES[index];
  if (hue === undefined) return undefined;
  const source = displayTraceColor({ palette: 'source', index, hue, round: 0 }, theme, palette);
  const inkWeight = LOWER_INK_WEIGHT[theme]?.[palette]?.includes(index) ? 60 : 70;
  return { source, inkWeight };
}
