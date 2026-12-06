import type { MaskAmplitude, MaskPolygon } from './masks';

export const MASK_SHAPES = {
  hexagon: { label: 'Hexagon', hint: 'Six corners, pointed at the crossings.' },
  rectangle: { label: 'Rectangle', hint: 'Straight sides and flat edges.' },
  octagon: { label: 'Octagon', hint: 'IEEE 802.3 style, with angled shoulders.' },
} as const;

export type MaskShape = keyof typeof MASK_SHAPES;
export type MaskSizeField = 'x1' | 'x2' | 'y1' | 'y2' | 'upper' | 'lower';
export interface MaskTemplate {
  shape: MaskShape;
  amplitude: MaskAmplitude;
  params: { x1: number; x2?: number; y1: number; y2?: number };
  bars: { upper: number; lower: number } | null;
}
export interface SavedEyeMask extends MaskTemplate {
  id: string;
  name: string;
  note?: string;
}

export const MASK_NAME_LIMIT = 40;
export const MASK_NOTE_LIMIT = 200;
const COPY_LIMIT = 2048;
const maskIdPattern = /^[\w-]{1,64}$/;

export function isUserMaskId(value: string): boolean {
  return value.startsWith('user:') && maskIdPattern.test(value.slice(5));
}

export function maskSizeFields(shape: MaskShape): readonly (keyof MaskTemplate['params'])[] {
  if (shape === 'rectangle') return ['x1', 'y1'];
  return shape === 'hexagon' ? ['x1', 'x2', 'y1'] : ['x1', 'x2', 'y1', 'y2'];
}

export function defaultMaskTemplate(shape: MaskShape, amplitude: MaskAmplitude): MaskTemplate {
  const normalized = amplitude === 'normalized';
  const params = shape === 'hexagon' ? { x1: 0.15, x2: 0.35, y1: 0.3 }
    : shape === 'rectangle' ? { x1: 0.4, y1: 0.25 }
    : { x1: 0.25, x2: 0.4, y1: normalized ? 0.25 : -0.25, y2: normalized ? 0.28 : -0.22 };
  const margin = shape === 'hexagon' ? 0.2 : shape === 'rectangle' ? 0.25 : 0.4;
  return { shape, amplitude, params, bars: normalized ? { upper: margin, lower: margin } : null };
}

export function validateMaskSize(
  shape: MaskShape, amplitude: MaskAmplitude, params: Readonly<Record<string, unknown>>,
  bars: Readonly<Record<string, unknown>> | null,
): { template?: MaskTemplate; errors: Partial<Record<MaskSizeField, string>> } {
  const fields = maskSizeFields(shape);
  const errors: Partial<Record<MaskSizeField, string>> = {};
  const limit = amplitude === 'normalized' ? 10 : 1000;
  const read = (field: MaskSizeField, value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit) return value;
    errors[field] = `Enter a number from −${limit} to ${limit}.`;
    return NaN;
  };
  const x1 = read('x1', params.x1);
  const x2 = fields.includes('x2') ? read('x2', params.x2) : undefined;
  const y1 = read('y1', params.y1);
  const y2 = fields.includes('y2') ? read('y2', params.y2) : undefined;
  const middle = amplitude === 'normalized' ? 0.5 : 0;
  const bottom = shape === 'octagon' ? y1 : middle - y1;
  const top = shape === 'octagon' ? 2 * middle - y1 : middle + y1;
  if (x1 < 0 || !(x1 < 1 - x1)) errors.x1 ??= 'Use 0 to less than 0.5 UI.';
  const x3 = x2 === undefined ? undefined : (x2 + 0.5) / 2;
  if (x2 !== undefined && (x2 >= 1 - x2 || (!errors.x1 && x2 <= x1)
    || (shape === 'octagon' && x3 !== undefined && (x3 <= x2 || x3 >= 1 - x3)))) {
    errors.x2 ??= 'Use a time greater than X1 and below 0.5 UI.';
  }
  if (shape === 'octagon') {
    if (!(y1 < middle)) errors.y1 ??= amplitude === 'normalized' ? 'Use a level below 0.5.' : 'Use a level below 0 V.';
    if (y2 !== undefined && (y2 >= middle || (!errors.y1 && y2 <= y1))) errors.y2 ??= 'Use a level between Y1 and the middle.';
  } else if (!(bottom < middle && middle < top)) {
    errors.y1 ??= 'Use a distance greater than zero.';
  }
  let barValues: MaskTemplate['bars'] = null;
  if (bars) {
    const upper = read('upper', bars.upper);
    const lower = read('lower', bars.lower);
    if (amplitude === 'normalized') {
      if (1 + upper <= 1 || (!errors.y1 && 1 + upper <= top)) errors.upper ??= 'Use a margin above the high level and inner mask.';
      if (lower <= 0 || (!errors.y1 && -lower >= bottom)) errors.lower ??= 'Use a margin below the low level and inner mask.';
    } else {
      if (upper <= 0 || (!errors.y1 && upper <= top)) errors.upper ??= 'Use a voltage above the inner mask.';
      if (lower >= 0 || (!errors.y1 && lower >= bottom)) errors.lower ??= 'Use a voltage below the inner mask.';
    }
    barValues = { upper, lower };
  }
  return Object.keys(errors).length ? { errors } : {
    errors, template: { shape, amplitude, params: {
      x1, ...(x2 === undefined ? {} : { x2 }), y1, ...(y2 === undefined ? {} : { y2 }),
    }, bars: barValues },
  };
}

export function maskTemplateRegions({ shape, amplitude, params, bars }: MaskTemplate, originVolts = 0) {
  const middle = amplitude === 'normalized' ? 0.5 : 0;
  const { x1, x2, y1, y2 } = params;
  let points: MaskPolygon;
  if (shape === 'octagon' && x2 !== undefined && y2 !== undefined) {
    // Clause 52 has another pair of shoulders. Derive X3 so the
    // four-field template reproduces the 10GBASE shape at its defaults.
    const x3 = (x2 + 0.5) / 2;
    const shoulder = 2 * middle - y2;
    const top = 2 * middle - y1;
    points = [
      [x1, middle], [x2, y2], [x3, y1], [1 - x3, y1], [1 - x2, y2],
      [1 - x1, middle], [1 - x2, shoulder], [1 - x3, top], [x3, top], [x2, shoulder],
    ];
  } else {
    const bottom = middle - y1;
    const top = middle + y1;
    points = shape === 'hexagon' && x2 !== undefined
      ? [[x1, middle], [x2, bottom], [1 - x2, bottom], [1 - x1, middle], [1 - x2, top], [x2, top]]
      : [[x1, bottom], [1 - x1, bottom], [1 - x1, top], [x1, top]];
  }
  const polygon = { kind: 'polygon' as const, points };
  if (!bars) return [polygon];
  return amplitude === 'normalized' ? [
    polygon, { kind: 'upper' as const, limit: 1 + bars.upper, rail: 1 },
    { kind: 'lower' as const, limit: -bars.lower, rail: 0 },
  ] : [
    polygon, { kind: 'upper' as const, limit: bars.upper - originVolts, rail: -originVolts },
    { kind: 'lower' as const, limit: bars.lower - originVolts, rail: -originVolts },
  ];
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseSavedEyeMask(value: unknown): SavedEyeMask | undefined {
  if (!record(value)) return undefined;
  const { id, name, note, shape, amplitude, params, bars } = value;
  if (typeof id !== 'string' || !maskIdPattern.test(id)
    || typeof name !== 'string' || !name.trim() || name.trim().length > MASK_NAME_LIMIT
    || (note !== undefined && (typeof note !== 'string' || note.length > MASK_NOTE_LIMIT))
    || (shape !== 'hexagon' && shape !== 'rectangle' && shape !== 'octagon')
    || (amplitude !== 'normalized' && amplitude !== 'volts') || !record(params)
    || (bars !== null && !record(bars))) return undefined;
  const { template } = validateMaskSize(shape, amplitude, params, bars);
  return template && { id, name: name.trim(), ...(note?.trim() ? { note: note.trim() } : {}), ...template };
}

export function readEyeMaskCopy(id: unknown, copy: unknown): SavedEyeMask | undefined {
  if (typeof id !== 'string' || !isUserMaskId(id) || typeof copy !== 'string' || copy.length > COPY_LIMIT) return undefined;
  try {
    const mask = parseSavedEyeMask(JSON.parse(copy));
    return mask?.id === id.slice(5) ? mask : undefined;
  } catch {
    return undefined;
  }
}

export function savedMaskReference(mask: SavedEyeMask): string {
  return mask.note ?? 'Made with New mask';
}

export function summarizeMask({ shape, amplitude, params, bars }: MaskTemplate): string {
  const yUnit = amplitude === 'normalized' ? '' : ' V';
  const sizes = maskSizeFields(shape).map(field => {
    const value = params[field];
    return `${field.toUpperCase()} ${value}${field.startsWith('x') ? ' UI' : yUnit}`;
  });
  if (bars) sizes.push(amplitude === 'normalized' ? `Bars +${bars.upper} / −${bars.lower}` : `Bars ${bars.upper} / ${bars.lower} V`);
  return sizes.join(' · ');
}

export function maskSizeDimension(template: MaskTemplate, field: MaskSizeField): readonly [number, number, number, number] {
  const { shape, amplitude, params, bars } = template;
  const normalized = amplitude === 'normalized';
  const middle = normalized ? 0.5 : 0;
  const bottom = shape === 'octagon' ? params.y1 : middle - params.y1;
  const shoulder = params.y2 ?? bottom;
  switch (field) {
    case 'x1': {
      const y = shape === 'rectangle' ? bottom : middle;
      return [0, y, params.x1, y];
    }
    case 'x2': return [0, shoulder, params.x2 ?? params.x1, shoulder];
    case 'y1': return [0.5, shape === 'octagon' ? 0 : middle, 0.5, bottom];
    case 'y2': return [params.x2 ?? 0.5, 0, params.x2 ?? 0.5, shoulder];
    case 'upper': return [0.85, normalized ? 1 : 0, 0.85, normalized ? 1 + (bars?.upper ?? 0) : bars?.upper ?? 0];
    case 'lower': return [0.85, 0, 0.85, normalized ? -(bars?.lower ?? 0) : bars?.lower ?? 0];
  }
}
