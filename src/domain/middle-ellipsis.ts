export function middleEllipsis(text: string, maxWidth: number, measure: (text: string) => number): string {
  if (!text || (maxWidth > 0 && measure(text) <= maxWidth)) return text;

  const characters = Array.from(text);
  if (characters.length < 3) return '…';

  const shorten = (kept: number) => {
    const start = Math.round(kept * 0.55);
    return `${characters.slice(0, start).join('')}…${characters.slice(start - kept).join('')}`;
  };
  let best = shorten(2);
  let low = 3;
  let high = characters.length - 1;
  while (low <= high) {
    const kept = Math.floor((low + high) / 2);
    const candidate = shorten(kept);
    if (measure(candidate) <= maxWidth) {
      best = candidate;
      low = kept + 1;
    } else {
      high = kept - 1;
    }
  }
  return best;
}
