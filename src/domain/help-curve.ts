export interface CurveBox { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }

const GAP = 8;
const HEAD = 6;
const STEP = 1;
/** The loops: where along the way, and how big. They hang below the line, where the pane is empty. */
const LOOPS = [{ at: 0.28, radius: 19 }, { at: 0.47, radius: 27 }, { at: 0.66, radius: 21 }] as const;
/** Way travelled during a loop, in radii: under 2π it crosses itself. */
const LOOP_WIDTH = 1.5;

type Point = readonly [number, number];

/**
 * SVG path from the end of a line of text to the top of a button below and to the right of it: it leaves sideways,
 * curls a few times and lands from above, with an open arrowhead. null when the button is not there, so nothing points
 * backwards. A short way has fewer loops.
 */
export function helpCurve(from: CurveBox, to: CurveBox): { readonly line: string; readonly head: string } | null {
  const x0 = from.right + GAP;
  const y0 = (from.top + from.bottom) / 2;
  const x1 = (to.left + to.right) / 2;
  const y1 = to.top - GAP;
  const dx = x1 - x0;
  const dy = y1 - y0;
  if (!(dx >= 60) || !(dy >= 40)) return null;

  const xs = [x0, x0 + dx * 0.65, x1, x1] as const;
  const ys = [y0, y0, y0 + dy * 0.25, y1] as const;
  const bezier = ([a, b, c, d]: readonly [number, number, number, number], t: number) =>
    (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d;
  // Even steps along the way, so the loops keep their shape.
  const fine: Point[] = Array.from({ length: 801 }, (_, i) => [bezier(xs, i / 800), bezier(ys, i / 800)]);
  const base: { x: number; y: number; at: number }[] = [];
  let length = 0;
  let previous = fine[0] ?? [x0, y0];
  for (const point of fine) {
    length += Math.hypot(point[0] - previous[0], point[1] - previous[1]);
    previous = point;
    if (length >= base.length * STEP) base.push({ x: point[0], y: point[1], at: length });
  }
  const loops = length < 260 ? [] : length < 480 ? LOOPS.slice(1, 2) : LOOPS;
  const n = (value: number) => Math.round(value * 10) / 10;
  const points = base.map(({ x, y, at }, i) => {
    const loop = loops.find(item => Math.abs(at - item.at * length) < item.radius * LOOP_WIDTH / 2);
    if (!loop) return `${n(x)} ${n(y)}`;
    const before = base[i - 1] ?? { x, y };
    const after = base[i + 1] ?? { x, y };
    const size = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    const [tx, ty] = [(after.x - before.x) / size, (after.y - before.y) / size];
    const angle = ((at - loop.at * length) / (loop.radius * LOOP_WIDTH) + 0.5) * 2 * Math.PI;
    const along = loop.radius * Math.sin(angle);
    const side = loop.radius * (1 - Math.cos(angle));
    return `${n(x + along * tx - side * ty)} ${n(y + along * ty + side * tx)}`;
  });
  return {
    line: `M${points.join('L')}L${n(x1)} ${n(y1)}`,
    head: `M${n(x1 - HEAD)} ${n(y1 - HEAD)}L${n(x1)} ${n(y1)}L${n(x1 + HEAD)} ${n(y1 - HEAD)}`,
  };
}
