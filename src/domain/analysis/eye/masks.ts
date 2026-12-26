import type { EyeFold } from './types';
import { maskTemplateRegions, readEyeMaskCopy, savedMaskReference } from './mask-templates';

export type MaskPoint = readonly [timeUI: number, amplitude: number];
export type MaskPolygon = readonly MaskPoint[];
export type MaskAmplitude = 'normalized' | 'volts';
export type MaskTestPoint = 'tx' | 'rx';
type MaskRule = { type: 'zero-hits' } | { type: 'hit-ratio'; maxRatio: number };
type MaskRegion = { kind: 'polygon'; points: MaskPolygon }
  | { kind: 'upper' | 'lower'; limit: number; rail: number };
type MaskTest = { regions: readonly MaskRegion[]; rule: MaskRule; allowPolygonBoundary?: boolean };
type RateMaskTest = { test: MaskTest; limits: string } | { reason: string };
interface EyeMask {
  name: string;
  amplitude: MaskAmplitude;
  reference: string;
  test: MaskTest;
  limits?: string;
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
  menuNote?: string;
  limits?: string;
  testPoints: Readonly<Partial<Record<MaskTestPoint, MaskTest>>>;
  testAt?: (bitRate: number) => RateMaskTest;
}

const g957 = 'ITU-T G.957 (03/2006), Figure 2/G.957, transmitter at point S.';
const zeroHits: MaskRule = { type: 'zero-hits' };
const equalizedHint = 'Checks an already-equalized signal (TP2_EQ). Mergen Scope does not apply the reference equalizer.';
const usb2Reference = 'Universal Serial Bus Specification Revision 2.0, §7.1.2.2';
const usb3Reference = 'Universal Serial Bus 3.2 Specification Revision 1.1 (June 2022), §6.6.1 Figure 6-17 and §6.7.3 Table 6-20.';
const usb2Aliases = ['USB 2.0', 'High-speed', 'HS'];
const usb3Aliases = ['USB 3.0', 'USB 3.1', 'SuperSpeed', 'SuperSpeed+', '5 Gb/s', '10 Gb/s'];
const usb2TxHint = 'The 475 mV limit for UIs that do not follow a transition is not checked.';
const usb2RxHint = 'The eye a receiver must accept at this point.';
const usb3WidthHint = 'Eye width is 1 − TJ (Table 6-20).';
const heightFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const widthFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const frlLimits = [
  [3, 150, 0.5], [6, 150, 0.4], [8, 135, 0.385], [10, 120, 0.37], [12, 100, 0.35],
] as const;

function equalizedTest(rate: number, heightMv: number, widthUI: number): RateMaskTest {
  const halfHeight = heightMv / 2000;
  const halfWidth = widthUI / 2;
  const heightText = Number.isInteger(heightMv) ? String(heightMv) : heightFormat.format(heightMv);
  return {
    test: {
      rule: zeroHits,
      allowPolygonBoundary: true,
      regions: [{ kind: 'polygon', points: [
        [0.5 - halfWidth, 0], [0.5, -halfHeight], [0.5 + halfWidth, 0], [0.5, halfHeight],
      ] }],
    },
    limits: `At ${rate.toFixed(2)} Gb/s: ≥ ${heightText} mV, ≥ ${widthFormat.format(widthUI)} UI`,
  };
}

function tmdsTestAt(bitRate: number): RateMaskTest {
  const rate = bitRate / 1e9;
  if (!(rate > 3.4 && rate <= 6)) {
    return { reason: `HDMI 2.0 TP2_EQ applies to 3.4–6.0 Gb/s; this eye is ${rate.toFixed(1)} Gb/s.` };
  }
  // Figure 5 uses strict table bounds. Use the higher-rate band at 3.712 and
  // 5.94 Gb/s, include 6.0, and leave 3.4 Gb/s to the TP1 preset.
  if (rate < 3.712) return equalizedTest(rate, 335, 0.6);
  if (rate >= 5.94) return equalizedTest(rate, 150, 0.4);
  const heightMv = ((-1966 * rate + 10674) * rate + 20958) / 100;
  const widthUI = (-0.0332 * rate + 0.2312) * rate + 0.1998;
  return equalizedTest(rate, heightMv, widthUI);
}

function frlTestAt(bitRate: number): RateMaskTest {
  const match = frlLimits.find(([rate]) => Math.abs(bitRate - rate * 1e9) <= rate * 1e7);
  if (!match) {
    return { reason: `FRL rates are 3, 6, 8, 10 and 12 Gb/s; this eye is ${(bitRate / 1e9).toFixed(1)} Gb/s.` };
  }
  const [rate, heightMv, widthUI] = match;
  return equalizedTest(rate, heightMv, widthUI);
}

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

function usbHighSpeedTest(points: MaskPolygon, bar: number): MaskTest {
  return {
    rule: zeroHits,
    regions: [
      { kind: 'polygon', points },
      { kind: 'upper', limit: bar, rail: 0 },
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
  {
    id: 'hdmi-tmds-tp1', name: 'HDMI 1.4 TMDS (TP1)', group: 'HDMI', rate: '≤ 3.4 Gb/s',
    aliases: ['HDMI 1.4', 'TMDS'],
    amplitude: 'volts',
    reference: 'ST AN5121 Rev 3, Figure 4 and its table (HDMI source eye mask at TP1, Rbit ≤ 3.4 Gb/s: eye height ≥ 400 mV, eye width ≥ 0.700 UI, maximum 1560 mV), which reproduces the HDMI specification.',
    hint: "Corners at 0.25 / 0.75 UI are read from the note's figure; height, width and maximum swing are its stated values.",
    testPoints: {
      tx: {
        rule: zeroHits,
        allowPolygonBoundary: true,
        regions: [
          { kind: 'polygon', points: [[0.15, 0], [0.25, -0.200], [0.75, -0.200], [0.85, 0], [0.75, 0.200], [0.25, 0.200]] },
          { kind: 'upper', limit: 0.780, rail: 0 },
          { kind: 'lower', limit: -0.780, rail: 0 },
        ],
      },
    },
  },
  {
    id: 'hdmi-tmds-tp2eq', name: 'HDMI 2.0 TMDS (TP2_EQ)', group: 'HDMI', rate: '3.4–6.0 Gb/s',
    aliases: ['HDMI 2.0', 'TMDS'],
    amplitude: 'volts',
    reference: 'ST AN5121 Rev 3, Figure 5 and its table (TMDS at TP2_EQ, 3.4 < Rbit ≤ 6.0 Gb/s).',
    hint: equalizedHint, menuNote: 'after equalizer',
    testPoints: {}, testAt: tmdsTestAt,
  },
  {
    id: 'hdmi-frl-tp2eq', name: 'HDMI 2.1 FRL (TP2_EQ)', group: 'HDMI', rate: '3–12 Gb/s per lane',
    aliases: ['HDMI 2.1', 'FRL'],
    amplitude: 'volts',
    reference: 'ST AN5121 Rev 3, Figure 6 and its table (FRL at TP2_EQ).',
    hint: equalizedHint, menuNote: 'after equalizer',
    testPoints: {}, testAt: frlTestAt,
  },
  {
    id: 'pcie-1', name: 'PCIe 1.x', group: 'PCI Express', rate: '2.5 GT/s',
    aliases: ['PCIe Gen1', 'PCI Express 1.1'],
    amplitude: 'volts',
    reference: "PCI Express Base Specification 1.1 values (TX eye ≥ 0.75 UI and ≥ 800 mV p-p; RX eye ≥ 0.4 UI and ≥ 175 mV p-p) as given in the Tektronix DPOJET PCI Express MOI, NXP/Freescale AN307 and Samtec PCIE Gen1 application note; template shape after Samtec's Figure 4.",
    hint: "Diamond between the minimum width and height: the spec's flat-top width and limit bars are not in public sources. TX checks the transition-bit eye; the de-emphasized non-transition eye (≥ 505 mV) is not separated yet.",
    testPoints: {
      tx: {
        rule: zeroHits,
        allowPolygonBoundary: true,
        regions: [{ kind: 'polygon', points: [[0.125, 0], [0.5, -0.400], [0.875, 0], [0.5, 0.400]] }],
      },
      rx: {
        rule: zeroHits,
        allowPolygonBoundary: true,
        regions: [{ kind: 'polygon', points: [[0.30, 0], [0.5, -0.0875], [0.70, 0], [0.5, 0.0875]] }],
      },
    },
  },
  {
    id: 'usb2-hs-template-1', name: 'USB 2.0 HS Template 1', group: 'USB', rate: '480 Mb/s',
    aliases: usb2Aliases, amplitude: 'volts',
    reference: `${usb2Reference}, Figure 7-13. Transmit eye for a hub at TP2 or a device without a captive cable at TP3.`,
    hint: usb2TxHint,
    testPoints: { tx: usbHighSpeedTest([[0.075, 0], [0.375, 0.300], [0.625, 0.300], [0.925, 0], [0.625, -0.300], [0.375, -0.300]], 0.525) },
  },
  {
    id: 'usb2-hs-template-2', name: 'USB 2.0 HS Template 2', group: 'USB', rate: '480 Mb/s',
    aliases: usb2Aliases, amplitude: 'volts',
    reference: `${usb2Reference}, Figure 7-14. Transmit eye for a device with a captive cable at TP2.`,
    hint: usb2TxHint,
    testPoints: { tx: usbHighSpeedTest([[0.125, 0], [0.35, 0.175], [0.65, 0.175], [0.875, 0], [0.65, -0.175], [0.35, -0.175]], 0.525) },
  },
  {
    id: 'usb2-hs-template-3', name: 'USB 2.0 HS Template 3', group: 'USB', rate: '480 Mb/s',
    aliases: usb2Aliases, amplitude: 'volts',
    reference: `${usb2Reference}, Figure 7-15. Receiver sensitivity for a device with a captive cable, measured at TP2.`,
    hint: usb2RxHint,
    testPoints: { rx: usbHighSpeedTest([[0.10, 0], [0.40, 0.275], [0.60, 0.275], [0.90, 0], [0.60, -0.275], [0.40, -0.275]], 0.575) },
  },
  {
    id: 'usb2-hs-template-4', name: 'USB 2.0 HS Template 4', group: 'USB', rate: '480 Mb/s',
    aliases: usb2Aliases, amplitude: 'volts',
    reference: `${usb2Reference}, Figure 7-16. Receiver sensitivity for a device without a captive cable at TP3 or a hub at TP2.`,
    hint: usb2RxHint,
    testPoints: { rx: usbHighSpeedTest([[0.15, 0], [0.35, 0.150], [0.65, 0.150], [0.85, 0], [0.65, -0.150], [0.35, -0.150]], 0.575) },
  },
  {
    id: 'usb2-hs-template-5', name: 'USB 2.0 HS Template 5', group: 'USB', rate: '480 Mb/s',
    aliases: usb2Aliases, amplitude: 'volts',
    reference: `${usb2Reference}, Figure 7-17. Transmit eye for a hub transceiver at TP1 or a device transceiver at TP4.`,
    hint: usb2TxHint,
    testPoints: { tx: usbHighSpeedTest([[0.05, 0], [0.35, 0.300], [0.65, 0.300], [0.95, 0], [0.65, -0.300], [0.35, -0.300]], 0.525) },
  },
  {
    id: 'usb2-hs-template-6', name: 'USB 2.0 HS Template 6', group: 'USB', rate: '480 Mb/s',
    aliases: usb2Aliases, amplitude: 'volts',
    reference: `${usb2Reference}, Figure 7-18. Receiver sensitivity for a device transceiver at TP4 or a hub transceiver at TP1.`,
    hint: usb2RxHint,
    testPoints: { rx: usbHighSpeedTest([[0.20, 0], [0.40, 0.150], [0.60, 0.150], [0.80, 0], [0.60, -0.150], [0.40, -0.150]], 0.575) },
  },
  {
    id: 'usb3-gen1-tp4', name: 'USB 3.2 Gen 1 (TP4, after EQ)', group: 'USB', rate: '5 GT/s',
    aliases: usb3Aliases, amplitude: 'volts', reference: usb3Reference,
    hint: `Checks an already-equalized transmitter signal at TP4. Mergen Scope does not apply the reference CTLE. ${usb3WidthHint}`,
    limits: '≥ 100 mV, ≥ 0.34 UI',
    testPoints: {
      tx: {
        rule: zeroHits,
        allowPolygonBoundary: true,
        regions: [{ kind: 'polygon', points: [[0.33, 0], [0.45, -0.05], [0.55, -0.05], [0.67, 0], [0.55, 0.05], [0.45, 0.05]] }],
      },
    },
  },
  {
    id: 'usb3-gen2-tp4', name: 'USB 3.2 Gen 2 (TP4, after EQ)', group: 'USB', rate: '10 GT/s',
    aliases: usb3Aliases, amplitude: 'volts', reference: usb3Reference,
    hint: `Checks an already-equalized transmitter signal at TP4. Mergen Scope does not apply the reference CTLE or 1-tap DFE. ${usb3WidthHint}`,
    limits: '≥ 70 mV, ≥ 0.329 UI',
    testPoints: {
      tx: {
        rule: zeroHits,
        allowPolygonBoundary: true,
        regions: [{ kind: 'polygon', points: [[0.3355, 0], [0.45, -0.035], [0.55, -0.035], [0.6645, 0], [0.55, 0.035], [0.45, 0.035]] }],
      },
    },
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

export function eyeMaskName(id: unknown, copy?: unknown): string | undefined {
  if (typeof id === 'string' && id.startsWith('user:')) return readEyeMaskCopy(id, copy)?.name;
  if (id === 'imported') return 'Imported mask';
  return EYE_MASK_PRESETS.find(preset => preset.id === id)?.name;
}

export function eyeMaskReference(id: unknown, copy?: unknown): string | undefined {
  const saved = readEyeMaskCopy(id, copy);
  if (saved) return savedMaskReference(saved);
  if (id === 'imported') return 'Imported CSV';
  return EYE_MASK_PRESETS.find(preset => preset.id === id)?.reference;
}

export function resolveEyeMask(
  id: string, point: MaskTestPoint, csv: string, bitRate?: number, copy?: string,
): EyeMask | { reason: string } | undefined {
  const saved = readEyeMaskCopy(id, copy);
  if (saved) return {
    name: saved.name, amplitude: saved.amplitude, reference: savedMaskReference(saved),
    test: { rule: zeroHits, regions: maskTemplateRegions(saved) },
  };
  const preset = EYE_MASK_PRESETS.find(preset => preset.id === id);
  if (preset) {
    if (preset.testAt && bitRate !== undefined) {
      const resolved = preset.testAt(bitRate);
      return 'reason' in resolved ? resolved : { ...preset, ...resolved };
    }
    const test = preset.testPoints[point] ?? preset.testPoints.tx ?? preset.testPoints.rx;
    if (test) return { ...preset, test };
  }
  if (id !== 'imported') return undefined;
  const { mask } = parseEyeMaskCsv(csv);
  if (!mask) return undefined;
  return {
    name: 'Imported mask', amplitude: mask.amplitude,
    reference: 'Imported CSV',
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
  const gauge = (x: number, y: number) => {
    let scale = 0;
    for (const [a, b] of planes) scale = Math.max(scale, a * (x - 0.5) + b * (y - centreY));
    return scale;
  };
  return { planes, gauge };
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

type Gauge = (x: number, y: number, best: number) => number;
/** Smallest gauge on a line segment within one UI: the scale and where along the segment. */
type SegmentGauge = (x0: number, y0: number, x1: number, y1: number, below: number) => { scale: number; t: number } | null;

function searchMinimum(at: (t: number) => number, from: number, to: number) {
  let lo = from, hi = to;
  for (let i = 0; i < 48; i++) {
    const a = lo + (hi - lo) / 3;
    const b = hi - (hi - lo) / 3;
    if (at(a) <= at(b)) hi = b;
    else lo = a;
  }
  const t = (lo + hi) / 2;
  return { scale: at(t), t };
}

/** The convex gauge is the largest of a few linear functions, so it is convex along a segment.
 * The smaller end of each function bounds it from below and skips most segments. */
function convexSegment(planes: readonly (readonly [number, number])[], centreY: number, gauge: Gauge): SegmentGauge {
  return (x0, y0, x1, y1, below) => {
    let bound = 0;
    for (const [a, b] of planes) {
      bound = Math.max(bound, Math.min(a * (x0 - 0.5) + b * (y0 - centreY), a * (x1 - 0.5) + b * (y1 - centreY)));
    }
    if (!(bound < below)) return null;
    return searchMinimum(t => gauge(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, Infinity), 0, 1);
  };
}

/** Any polygon: the signed distance can only turn where the segment crosses an edge or passes a
 * vertex, so test those points and search each piece between two of them that lies inside. */
function distanceSegment(points: MaskPolygon, yScale: number, gauge: Gauge): SegmentGauge {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y * yScale);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const radius = Math.min(maxX - minX, maxY - minY) / 2;
  return (x0, y0, x1, y1, below) => {
    const sy0 = y0 * yScale, sy1 = y1 * yScale;
    const gap = Math.max(minX - Math.max(x0, x1), Math.min(x0, x1) - maxX,
      minY - Math.max(sy0, sy1), Math.min(sy0, sy1) - maxY);
    if (gap > 0 && 1 + gap / radius >= below) return null;
    const dx = x1 - x0, dy = sy1 - sy0;
    const lengthSquared = dx * dx + dy * dy;
    if (!(lengthSquared > 0)) return null;
    const stops = [0, 1];
    for (const [i, [px, rawY]] of points.entries()) {
      const py = rawY * yScale;
      const [nextX, nextY] = points[(i + 1) % points.length] ?? [px, rawY];
      const ex = nextX - px, ey = nextY * yScale - py;
      const along = ((px - x0) * dx + (py - sy0) * dy) / lengthSquared;
      if (along > 0 && along < 1) stops.push(along);
      const cross = dx * ey - dy * ex;
      if (cross === 0) continue;
      const t = ((px - x0) * ey - (py - sy0) * ex) / cross;
      const u = ((px - x0) * dy - (py - sy0) * dx) / cross;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) stops.push(t);
    }
    stops.sort((a, b) => a - b);
    const at = (t: number) => gauge(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, Infinity);
    let best = { scale: Infinity, t: 0 };
    let previous = 0;
    for (const stop of stops) {
      const scale = at(stop);
      if (scale < best.scale) best = { scale, t: stop };
      const middle = (previous + stop) / 2;
      if (stop > previous && at(middle) < 1) {
        const inner = searchMinimum(at, previous, stop);
        if (inner.scale < best.scale) best = inner;
        const scaleMiddle = at(middle);
        if (scaleMiddle < best.scale) best = { scale: scaleMiddle, t: middle };
      }
      previous = stop;
    }
    return best;
  };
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
  const centreY = mask.amplitude === 'normalized' ? 0.5 : 0;
  const shapes = mask.test.regions.flatMap(region => {
    if (region.kind !== 'polygon') return [];
    const convex = polygonGauge(region.points, centreY);
    if (convex) return [{ gauge: convex.gauge, segment: convexSegment(convex.planes, centreY, convex.gauge) }];
    const gauge = polygonDistance(region.points, distanceYScale);
    return [{ gauge, segment: distanceSegment(region.points, distanceYScale, gauge) }];
  });
  const bars = mask.test.regions.filter(region => region.kind !== 'polygon');
  const counts = new Uint32Array(GROWTH_BINS + 1);
  const minima = new Float64Array(counts.length).fill(Infinity);
  const ratio = mask.test.rule.type === 'zero-hits' ? 0 : mask.test.rule.maxRatio;
  const allowPolygonBoundary = mask.test.allowPolygonBoundary;
  const size = Math.min(fold.phaseUI.length, fold.value.length);
  const scales = ratio > 0 ? new Float64Array(size) : undefined;
  let hits = 0;
  let samples = 0;
  // Presets with inclusive minimum openings allow contact within rounding error.
  const isHit = (scale: number) => allowPolygonBoundary ? scale < 1 - 8 * Number.EPSILON : scale <= 1;
  // The end of the line drawn so far, and the smallest scale anywhere on the trace.
  let previousTime = NaN;
  let previousY = NaN;
  let previousScale = Infinity;
  let previousHit = false;
  let deepest = Infinity;
  const addMark = (ui: number, volts: number) => {
    const shownX = ui - Math.floor((ui - minX) / wrap) * wrap;
    const bx = Math.min(511, Math.max(0, Math.floor(512 * (shownX - minX) / wrap)));
    const by = Math.min(127, Math.max(0, Math.floor(128 * ((volts - minV) / (maxV - minV) || 0))));
    const markBin = by * 512 + bx;
    if (!hitBins[markBin]) {
      hitBins[markBin] = 1;
      marks.push([shownX, volts]);
    }
  };
  for (let i = 0; i < size; i++) {
    const ui = fold.phaseUI[i] ?? NaN;
    const volts = fold.value[i] ?? NaN;
    if (!Number.isFinite(ui) || !Number.isFinite(volts)) {
      previousTime = NaN;
      continue;
    }
    const time = ui - phaseUI;
    const x = time - Math.floor(time);
    const y = (volts - origin) / step;
    if (Number.isNaN(y)) continue;
    let scale = Infinity;
    if (Number.isFinite(y)) {
      for (const shape of shapes) scale = Math.min(scale, shape.gauge(x, y, scale));
    }
    let hit = isHit(scale);
    for (const bar of bars) {
      const distance = bar.kind === 'upper' ? y - bar.rail : bar.rail - y;
      if (distance > 0) {
        const threshold = Math.abs(bar.limit - bar.rail) / distance;
        scale = Math.min(scale, threshold);
        // The standard's bars extend strictly above or below the stated levels.
        if (threshold < 1) hit = true;
      }
    }
    // The plot joins neighbouring samples, so the line into this sample is tested too. Bars need
    // no such test: a straight line is furthest from its rail at an end.
    const pointScale = scale;
    const span = time - previousTime;
    let crossed: { scale: number; ui: number; volts: number } | undefined;
    if (span >= 0 && span <= 1 && Number.isFinite(y) && Number.isFinite(previousY)) {
      const seam = Math.floor(previousTime) + 1;
      const split = time > seam ? (seam - previousTime) / span : 1;
      for (let part = 0; part < (split < 1 ? 2 : 1); part++) {
        const from = part ? split : 0;
        const to = part ? 1 : split;
        const cycle = Math.floor(previousTime) + part;
        const x0 = previousTime + span * from - cycle;
        const x1 = previousTime + span * to - cycle;
        const y0 = previousY + (y - previousY) * from;
        const y1 = previousY + (y - previousY) * to;
        const ends = Math.min(previousScale, pointScale, crossed?.scale ?? Infinity);
        for (const shape of shapes) {
          const found = shape.segment(x0, y0, x1, y1, ends);
          if (!found || !(found.scale < (crossed?.scale ?? ends))) continue;
          const fraction = from + (to - from) * found.t;
          crossed = {
            scale: found.scale,
            ui: ui - span * (1 - fraction),
            volts: origin + (previousY + (y - previousY) * fraction) * step,
          };
        }
      }
    }
    if (crossed) {
      deepest = Math.min(deepest, crossed.scale);
      // A line from a sample already inside the mask is counted by that sample.
      if (!previousHit) {
        scale = Math.min(scale, crossed.scale);
        if (isHit(crossed.scale)) {
          if (!hit) addMark(crossed.ui, crossed.volts);
          hit = true;
        }
      }
    }
    previousTime = time;
    previousY = y;
    previousScale = pointScale;
    previousHit = isHit(pointScale);
    deepest = Math.min(deepest, scale);
    const bin = growthBin(scale);
    counts[bin] = (counts[bin] ?? 0) + 1;
    minima[bin] = Math.min(minima[bin] ?? Infinity, scale);
    if (scales) scales[samples] = scale;
    samples++;
    if (!hit) continue;
    hits++;
    if (isHit(pointScale) || !crossed) addMark(ui, volts);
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
  const limit = allowed === 0 ? deepest : marginScale(counts, minima, allowed, scales?.subarray(0, samples));
  const marginPercent = (limit - 1) * 100;
  return {
    name: mask.name, hits, hitRatio, passes,
    marginPercent: passes ? Math.max(0, marginPercent) : Math.min(-0, marginPercent),
    phaseUI, regions, marks,
  };
}
