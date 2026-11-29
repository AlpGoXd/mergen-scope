import { linkGroupNumber } from './x-link';
import { displayTraceColor } from './trace-colors';
import { SOURCE_HUES } from './trace-palette';
import type { Theme } from './trace-palette';

export function xLinkGroupColours(group: string, theme: Theme, palette: 'standard' | 'colour-blind') {
  const number = linkGroupNumber(group);
  if (number === undefined) return undefined;
  const index = SOURCE_HUES.length - 1 - ((number - 1) % SOURCE_HUES.length);
  const hue = SOURCE_HUES[index];
  if (hue === undefined) return undefined;
  const source = displayTraceColor({ palette: 'source', index, hue, round: 0 }, theme, palette);
  // The two lightest colour-blind sources in the light palette need more text colour to meet 4.5:1.
  const inkWeight = theme === 'light' && palette === 'colour-blind' && (index === 0 || index === 5) ? 60 : 70;
  return { source, inkWeight };
}
