import type { EyeFold } from './types';
import { maskTemplateRegions, readEyeMaskCopy, savedMaskReference } from './mask-templates';

export type MaskPoint = readonly [timeUI: number, amplitude: number];
export type MaskPolygon = readonly MaskPoint[];
export type MaskAmplitude = 'normalized' | 'volts';
export type MaskTestPoint = 'tx' | 'rx';
type MaskRule = { type: 'zero-hits' } | { type: 'hit-ratio'; maxRatio: number };
type MaskRegion = { kind: 'polygon'; points: MaskPolygon }
  | { kind: 'upper' | 'lower'; limit: number; rail: number };
type MaskTest = { regions: readonly MaskRegion[]; rule: MaskRule };
interface EyeMask {
  name: string;
  amplitude: MaskAmplitude;
  reference: string;
  test: MaskTest;
}
interface MaskPreset {
  id: string;
  name: string;
  group: string;
  rate: string;
  amplitude: MaskAmplitude;
  reference: string;
  aliases?: readonly string[];
  hint?: string;
  testPoints: Readonly<Partial<Record<MaskTestPoint, MaskTest>>>;
}

const g957 = 'ITU-T G.957 (03/2006), Figure 2/G.957, transmitter at point S.';
const zeroHits: MaskRule = { type: 'zero-hits' };
function opticalTest(points: MaskPolygon, bar: number): MaskTest {
  return {
    rule: zeroHits,
    regions: [
      { kind: 'polygon', points },
      { kind: 'upper', limit: 1 + bar, rail: 1 },
      { kind: 'lower', limit: -bar, rail: 0 },
    ],
  };
}

export const EYE_MASK_PRESETS: readonly MaskPreset[] = [
  {
    id: 'stm-1', name: 'STM-1 / OC-3', group: 'Telecom (SDH/SONET)', rate: '155.52 Mb/s',
    amplitude: 'normalized', reference: g957,
    testPoints: { tx: opticalTest([[0.15, 0.5], [0.35, 0.2], [0.65, 0.2], [0.85, 0.5], [0.65, 0.8], [0.35, 0.8]], 0.2) },
  },
  {
    id: 'stm-4', name: 'STM-4 / OC-12', group: 'Telecom (SDH/SONET)', rate: '622.08 Mb/s',
    amplitude: 'normalized', reference: g957,
    testPoints: { tx: opticalTest([[0.25, 0.5], [0.4, 0.2], [0.6, 0.2], [0.75, 0.5], [0.6, 0.8], [0.4, 0.8]], 0.2) },
  },
  {
    id: 'stm-16', name: 'STM-16 / OC-48', group: 'Telecom (SDH/SONET)', rate: '2,488.32 Mb/s',
    amplitude: 'normalized', reference: g957,
    hint: 'Uses a centred rectangle. The standard allows off-centre positions and notes they may be revised.',
    testPoints: { tx: opticalTest([[0.4, 0.25], [0.6, 0.25], [0.6, 0.75], [0.4, 0.75]], 0.25) },
  },
  {
    id: '10gbase', name: '10GBASE-SR / LR / ER', group: 'Ethernet', rate: '10.3125 GBd',
    aliases: ['10GBASE-LR', '10GBASE-ER'],
    amplitude: 'normalized',
    reference: 'IEEE Std 802.3 Clause 52 (802.3ae-2002), Tables 52-7, 52-12 and 52-16. Values from the public IEEE 802.3ba working-group document chang_01_0109 (Jan 2009), which reproduces the tables.',
    testPoints: { tx: opticalTest([
      [0.25, 0.5], [0.4, 0.28], [0.45, 0.25], [0.55, 0.25], [0.6, 0.28],
      [0.75, 0.5], [0.6, 0.72], [0.55, 0.75], [0.45, 0.75], [0.4, 0.72],
    ], 0.4) },
  },
];

export const MASK_MAX_BYTES = 1_000_000;
export const MASK_MAX_POLYGONS = 64;
export const MASK_MAX_POINTS = 256;
const MASK_AMPLITUDE_BOUND = { normalized: 10, volts: 1_000 };
const columns = 'polygon,time_ui,amplitude';
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
type MaskFile = { amplitude: MaskAmplitude; polygons: readonly MaskPolygon[] };
type ParsedMask = { mask: MaskFile; error?: never } | { mask?: never; error: string };

/** Unquoted CSV with a numeric time/level pair and a short polygon identifier per row. */
export function parseEyeMaskCsv(text: string): ParsedMask {
  if (text.length > MASK_MAX_BYTES || new TextEncoder().encode(text).length > MASK_MAX_BYTES) {
    return { error: 'Mask CSV must be 1 MB or smaller.' };
  }
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  let amplitude: MaskAmplitude = 'normalized';
  let first = 0;
  if (lines[0]?.trim().startsWith('#')) {
    const mode = /^#\s*amplitude:\s*(normalized|volts)\s*$/.exec(lines[0].trim())?.[1];
    if (mode !== 'normalized' && mode !== 'volts') return { error: 'Use normalized or volts in the amplitude header.' };
    amplitude = mode;
    first++;
  }
  if (lines[first]?.trim() !== columns) return { error: 'Use the columns polygon,time_ui,amplitude.' };
  const groups = new Map<string, MaskPoint[]>();
  for (let i = first + 1; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    const parts = line.split(',').map(part => part.trim());
    const [id, time, level] = parts;
    if (parts.length !== 3 || !id || !/^[\w .-]{1,64}$/.test(id) || !time || !level || !decimal.test(time) || !decimal.test(level)) {
      return { error: `Mask CSV row ${i + 1} needs a polygon name, time and amplitude.` };
    }
    const x = Number(time);
    const y = Number(level);
    const limit = MASK_AMPLITUDE_BOUND[amplitude];
    if (!Number.isFinite(x) || x < 0 || x > 1 || !Number.isFinite(y) || Math.abs(y) > limit) {
      return { error: `Mask CSV row ${i + 1} needs time from 0 to 1 UI and amplitude from ${-limit} to ${limit}.` };
    }
    if (!groups.has(id)) {
      if (groups.size === MASK_MAX_POLYGONS) return { error: `Use at most ${MASK_MAX_POLYGONS} polygons.` };
      groups.set(id, []);
    }
    const points = groups.get(id);
    if (!points) continue;
    if (points.length === MASK_MAX_POINTS) return { error: `Use at most ${MASK_MAX_POINTS} points per polygon.` };
    points.push([x, y]);
  }
  if (!groups.size) return { error: 'Add at least one mask polygon.' };
  for (const [id, points] of groups) {
    const firstPoint = points[0];
    const last = points.at(-1);
    if (points.length > 3 && firstPoint?.[0] === last?.[0] && firstPoint?.[1] === last?.[1]) points.pop();
    if (new Set(points.map(point => point.join(','))).size < 3) return { error: `Polygon ${id} needs at least 3 different points.` };
    const area = points.reduce((sum, [x, y], i) => {
      const [nextX, nextY] = points[(i + 1) % points.length] ?? [x, y];
      return sum + x * nextY - nextX * y;
    }, 0);
    if (area === 0) return { error: `Polygon ${id} needs a nonzero area.` };
  }
  return { mask: { amplitude, polygons: [...groups.values()] } };
}

export function eyeMaskCsv({ amplitude, polygons }: MaskFile): string {
  return [`# amplitude: ${amplitude}`, columns,
    ...polygons.flatMap((points, i) => points.map(([x, y]) => `${i + 1},${x},${y}`))].join('\n');
}

export function parseEyeMaskEditor(amplitude: MaskAmplitude, polygons: readonly string[]): ParsedMask {
  if (polygons.reduce((size, points) => size + points.length, 0) > MASK_MAX_BYTES) {
    return { error: 'Mask points must be 1 MB or smaller.' };
  }
  const rows = polygons.flatMap((polygon, i) => polygon.trim()
    ? polygon.trim().split(/\r?\n/).map(point => `${i + 1},${point}`)
    : [`${i + 1},,`]);
  return parseEyeMaskCsv([`# amplitude: ${amplitude}`, columns, ...rows].join('\n'));
}

export function eyeMaskName(id: unknown, copy?: unknown): string | undefined {
  if (typeof id === 'string' && id.startsWith('user:')) return readEyeMaskCopy(id, copy)?.name;
  if (id === 'custom') return 'Custom';
  if (id === 'imported') return 'Imported mask';
  return EYE_MASK_PRESETS.find(preset => preset.id === id)?.name;
}

export function eyeMaskReference(id: unknown, copy?: unknown): string | undefined {
  const saved = readEyeMaskCopy(id, copy);
  if (saved) return savedMaskReference(saved);
  if (id === 'custom') return 'Custom points';
  if (id === 'imported') return 'Imported CSV';
  return EYE_MASK_PRESETS.find(preset => preset.id === id)?.reference;
}

export function resolveEyeMask(id: string, point: MaskTestPoint, csv: string, copy?: string, originVolts = 0): EyeMask | undefined {
  const saved = readEyeMaskCopy(id, copy);
  if (saved) return {
    name: saved.name, amplitude: saved.amplitude, reference: savedMaskReference(saved),
    test: { rule: zeroHits, regions: maskTemplateRegions(saved, originVolts) },
  };
  const preset = EYE_MASK_PRESETS.find(preset => preset.id === id);
  if (preset) {
    const test = preset.testPoints[point] ?? preset.testPoints.tx ?? preset.testPoints.rx;
    if (test) return { ...preset, test };
  }
  if (id !== 'custom' && id !== 'imported') return undefined;
  const { mask } = parseEyeMaskCsv(csv);
  if (!mask) return undefined;
  return {
    name: id === 'custom' ? 'Custom' : 'Imported mask', amplitude: mask.amplitude,
    reference: id === 'custom' ? 'Custom points' : 'Imported CSV',
    test: { rule: zeroHits, regions: mask.polygons.map(points => ({ kind: 'polygon', points })) },
  };
}

export interface EyeMaskResult {
  readonly name: string;
  readonly hits: number;
  readonly hitRatio: number;
  readonly marginPercent: number;
  readonly passes: boolean;
  readonly phaseUI: number;
  readonly regions: readonly MaskRegion[];
  /** Actual hit coordinates in the display fold, at most one mark per display bin. */
  readonly marks: readonly MaskPoint[];
}

/** The gauge of a convex polygon about an interior centre: the largest normalized edge distance. */
function polygonGauge(points: MaskPolygon, centreY: number) {
  const planes: [number, number][] = [];
  let orientation = 0;
  for (const [i, [x, y]] of points.entries()) {
    const next = points[(i + 1) % points.length];
    const after = points[(i + 2) % points.length];
    if (!next || !after) return null;
    const [nextX, nextY] = next;
    const dx = nextX - x;
    const dy = nextY - y;
    const d = dy * (x - 0.5) - dx * (y - centreY);
    orientation ||= Math.sign(d);
    const corner = dx * (after[1] - nextY) - dy * (after[0] - nextX);
    // A single half-plane test per edge requires a convex polygon that
    // strictly contains the eye centre.
    if (d * orientation <= 0 || corner * orientation < 0) return null;
    planes.push([dy / d, -dx / d]);
  }
  return (x: number, y: number) => {
    let scale = 0;
    for (const [a, b] of planes) scale = Math.max(scale, a * (x - 0.5) + b * (y - centreY));
    return scale;
  };
}

/** Signed distance supports arbitrary polygon shapes, including concave ones. */
function polygonDistance(points: MaskPolygon, yScale: number) {
  const edges = points.map(([x, rawY], i) => {
    const [nextX, nextY] = points[(i + 1) % points.length] ?? [x, rawY];
    const y = rawY * yScale;
    const dx = nextX - x;
    const dy = nextY * yScale - y;
    return { x, y, dx, dy, lengthSquared: dx * dx + dy * dy };
  }).filter(edge => edge.lengthSquared > 0);
  const xs = edges.map(edge => edge.x);
  const ys = edges.map(edge => edge.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const radius = Math.min(maxX - minX, maxY - minY) / 2;
  return (x: number, rawY: number, best: number) => {
    const y = rawY * yScale;
    const gap = Math.max(minX - x, x - maxX, minY - y, y - maxY);
    if (gap > 0 && 1 + gap / radius >= best) return Infinity;
    let inside = false;
    let squared = Infinity;
    for (const edge of edges) {
      const px = x - edge.x;
      const py = y - edge.y;
      if ((py < 0) !== (py < edge.dy) && px < edge.dx * py / edge.dy) inside = !inside;
      const t = Math.max(0, Math.min(1, (px * edge.dx + py * edge.dy) / edge.lengthSquared));
      const dx = px - edge.dx * t;
      const dy = py - edge.dy * t;
      squared = Math.min(squared, dx * dx + dy * dy);
    }
    return 1 + (inside ? -1 : 1) * Math.sqrt(squared) / radius;
  };
}

const GROWTH_BINS = 8192;
const growthBin = (scale: number) => Number.isFinite(scale) ? Math.min(GROWTH_BINS - 1, Math.floor(GROWTH_BINS * (1 - 1 / (1 + scale)))) : GROWTH_BINS;

/** Find the first failing scale. The histogram bounds the binary search, then
 * the populated bin supplies the exact threshold, even for boundary samples. */
function marginScale(counts: Uint32Array, minima: Float64Array, allowed: number, scales?: Float64Array): number {
  let total = 0;
  for (let i = 0; i < counts.length; i++) {
    total += counts[i] ?? 0;
    counts[i] = total;
  }
  if (allowed >= total) return Infinity;
  let lo = 0;
  let hi = counts.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((counts[mid] ?? 0) > allowed) hi = mid;
    else lo = mid + 1;
  }
  const rank = allowed - (counts[lo - 1] ?? 0);
  if (!scales || rank === 0 || lo === GROWTH_BINS) return minima[lo] ?? Infinity;
  // Compact the selected bin in place. Every other threshold is irrelevant.
  let selected = 0;
  for (const scale of scales) {
    if (growthBin(scale) === lo) scales[selected++] = scale;
  }
  return scales.subarray(0, selected).sort()[rank] ?? Infinity;
}

/** At scale 1 use the nominal mask. Convex polygons containing the eye centre
 * grow uniformly about it. Bar offsets from their rails are divided by scale,
 * so growing a mask brings the bars inward and shrinking it moves them outward.
 * For off-centre or concave polygons, apply a signed offset of (scale - 1)
 * times half their short bounding-box side, in UI and rail-swing units. That
 * keeps the growth nested for any polygon shape. Scale 0 is the empty mask.
 * Margin is the supremum of passing scales relative to 1, expressed in percent. */
export function measureEyeMask(fold: EyeFold, mask: EyeMask, crossingUI: number, zero: number, one: number, voltsToTrace: number | null = 1): EyeMaskResult | null {
  const swing = one - zero;
  const origin = mask.amplitude === 'normalized' ? zero : zero + swing / 2;
  const step = mask.amplitude === 'normalized' ? swing : voltsToTrace ?? 0;
  const distanceYScale = step / swing;
  if (!(swing > 0) || !Number.isFinite(swing) || !(distanceYScale > 0) || !Number.isFinite(distanceYScale)
    || !Number.isFinite(origin) || !Number.isFinite(crossingUI)) return null;
  const phaseUI = crossingUI - Math.round(crossingUI);
  const wrap = fold.xSpanUI[1] - fold.xSpanUI[0];
  if (!(wrap > 0) || !Number.isFinite(wrap)) return null;
  const minX = fold.xSpanUI[0];
  const [minV, maxV] = fold.ySpanV;
  const hitBins = new Uint8Array(512 * 128);
  const marks: MaskPoint[] = [];
  const gauges = mask.test.regions.flatMap(region => region.kind !== 'polygon' ? [] : [
    polygonGauge(region.points, mask.amplitude === 'normalized' ? 0.5 : 0) ?? polygonDistance(region.points, distanceYScale),
  ]);
  const bars = mask.test.regions.filter(region => region.kind !== 'polygon');
  const counts = new Uint32Array(GROWTH_BINS + 1);
  const minima = new Float64Array(counts.length).fill(Infinity);
  const ratio = mask.test.rule.type === 'zero-hits' ? 0 : mask.test.rule.maxRatio;
  const size = Math.min(fold.phaseUI.length, fold.value.length);
  const scales = ratio > 0 ? new Float64Array(size) : undefined;
  let hits = 0;
  let samples = 0;
  for (let i = 0; i < size; i++) {
    const ui = fold.phaseUI[i] ?? NaN;
    const volts = fold.value[i] ?? NaN;
    if (!Number.isFinite(ui) || !Number.isFinite(volts)) continue;
    const time = ui - phaseUI;
    const x = time - Math.floor(time);
    const y = (volts - origin) / step;
    if (Number.isNaN(y)) continue;
    let scale = Infinity;
    if (Number.isFinite(y)) {
      for (const gauge of gauges) scale = Math.min(scale, gauge(x, y, scale));
    }
    let hit = scale <= 1;
    for (const bar of bars) {
      const distance = bar.kind === 'upper' ? y - bar.rail : bar.rail - y;
      if (distance > 0) {
        const threshold = Math.abs(bar.limit - bar.rail) / distance;
        scale = Math.min(scale, threshold);
        // The standard's bars extend strictly above or below the stated levels.
        if (threshold < 1) hit = true;
      }
    }
    const bin = growthBin(scale);
    counts[bin] = (counts[bin] ?? 0) + 1;
    minima[bin] = Math.min(minima[bin] ?? Infinity, scale);
    if (scales) scales[samples] = scale;
    samples++;
    if (!hit) continue;
    hits++;
    const shownX = ui - Math.floor((ui - minX) / wrap) * wrap;
    const bx = Math.min(511, Math.max(0, Math.floor(512 * (shownX - minX) / wrap)));
    const by = Math.min(127, Math.max(0, Math.floor(128 * ((volts - minV) / (maxV - minV) || 0))));
    const markBin = by * 512 + bx;
    if (!hitBins[markBin]) {
      hitBins[markBin] = 1;
      marks.push([shownX, volts]);
    }
  }
  if (!samples) return null;
  const regions = mask.test.regions.map(region => region.kind === 'polygon'
    ? { ...region, points: region.points.map(([x, y]) => [x, origin + y * step] as const) }
    : { ...region, limit: origin + region.limit * step });
  const hitRatio = hits / samples;
  const passes = hitRatio <= ratio;
  // Use the same ratio comparison for the rank and verdict, even when a
  // product such as ratio * samples rounds just across an integer.
  let allowed = Math.floor(ratio * samples);
  if ((allowed + 1) / samples <= ratio) allowed++;
  if (allowed / samples > ratio) allowed--;
  const marginPercent = (marginScale(counts, minima, allowed, scales?.subarray(0, samples)) - 1) * 100;
  return {
    name: mask.name, hits, hitRatio, passes,
    marginPercent: passes ? Math.max(0, marginPercent) : Math.min(-0, marginPercent),
    phaseUI, regions, marks,
  };
}
