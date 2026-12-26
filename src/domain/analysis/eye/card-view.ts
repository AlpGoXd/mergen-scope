import { formatCount, formatScalarWithUnit } from '../../format';
import type { EyeResultGroupId } from '../../../types/analysis-instance';
import { DEFAULT_PLL_DIVISOR, EYE_PLL_PRESETS, MIN_EDGES, resolveEyePll } from './clock';
import { eyeMaskName, eyeMaskReference } from './masks';
import { eyeModulation, fixedEyeLevelCount, MAX_EYE_SAMPLES, parseCustomEyeLevels } from './signal';
import { DEFAULT_EYE_BER, eyeBerLabel, TOO_FEW_TAIL_CROSSINGS } from './statistics';
import type { EyeMessage, EyeResult, EyeTiming } from './types';

const DASH = '—';
const CLOSED_TJ = '≥ 1 UI';
const UNFINISHED = {
  note: 'may read low: some edges turn back',
  title: 'Some edges turn back before the far threshold. This is the mean of the others; the slow ones are missing.',
};
const NEVER_FINISHED = { note: 'no edge reaches the far level', title: 'No edge could be timed between the thresholds.' };
const UNSETTLED_LEVELS = {
  note: 'no long runs: may be off',
  title: 'The capture has few runs of 4 or more equal symbols, so the settled levels are estimated from shorter runs.',
};
const SETTLING_PARTLY = {
  note: 'may read low: some edges unsettled',
  title: 'Some edges are not settled before the next edge. This is the mean of the others.',
};
const SETTLING_FLOOR = {
  note: 'at least: no edge settles',
  title: 'No edge settled before the next one. This is the longest time an edge was followed.',
};
const FEW_EDGES = {
  note: 'under 20 edges: noise may add',
  title: 'Fewer than 20 edges are averaged, so noise can read as overshoot.',
};
const PS_PER_SECOND = 1e12;
const HEIGHT_3_SIGMA_NOTE = 'Assumes Gaussian noise. Smaller than the opening when ISI dominates.';

interface EyeCardRow {
  label: string;
  value: string;
  detail?: string;
  title?: string;
  tone?: 'warning' | 'success' | 'danger';
  badge?: string;
}

export interface EyeCardGroup {
  id: EyeResultGroupId;
  label: string;
  summary: string;
  rows: EyeCardRow[];
  badge?: string;
  note?: string;
}

function scalar(value: number | null | undefined, unit = '', digits = 2): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  // Times and ratios round first, so float noise reads 0. Amplitudes keep small values.
  const shown = /^(UI|ps|%|dB|MHz|Gb\/s)$/.test(unit) ? Number(value.toFixed(digits)) : value;
  return formatScalarWithUnit(shown, unit, { digits, disableEngineering: true }).replace('-', '−');
}

function voltageList(values: readonly (number | null)[], unit: string): string {
  const text = values.map(value => scalar(value, '', 3));
  return text.every(value => value === DASH) ? DASH : [text.join(' / '), unit].filter(Boolean).join(' ');
}

function timeRow(label: string, seconds: number | null | undefined, period: number | undefined, ui?: number | null): EyeCardRow {
  if (seconds == null || !Number.isFinite(seconds)) return { label, value: DASH };
  const ps = scalar(seconds * PS_PER_SECOND, 'ps');
  return period ? { label, value: scalar(ui ?? seconds / period, 'UI'), detail: ps } : { label, value: ps };
}

/** The row with a warning beside its value, when there is one. */
function caution(row: EyeCardRow, warning: { note: string; title: string } | false | undefined): EyeCardRow {
  if (!warning) return row;
  return { ...row, tone: 'warning', title: warning.title, detail: [row.detail, warning.note].filter(Boolean).join(' · ') };
}

function missingEyes(found: number, count: number): { warning: string } | undefined {
  return found < count - 1 ? { warning: `Worst of ${found} of ${count - 1} eyes: the others could not be measured.` } : undefined;
}

/** TJ of the worst eye that has an estimate, with a warning when some eye has none. */
function worstTj(result: EyeResult | undefined, count: number): { value: string; warning?: string } {
  const eyes = result?.statistics?.eyes ?? [];
  const present = eyes.flatMap(eye => eye ? [eye] : []);
  if (present.some(eye => eye.closed)) return { value: CLOSED_TJ };
  if (!present.length) return { value: DASH };
  return { value: scalar(Math.max(...present.map(eye => eye.tjS)) * PS_PER_SECOND, 'ps'), ...missingEyes(present.length, count) };
}

function compact(...values: (string | false)[]): string {
  return values.filter(Boolean).join(' · ') || DASH;
}

export function eyeTimingParams(timing: EyeTiming) {
  const offsetPs = timing.offsetS * PS_PER_SECOND;
  const bitLengthPs = timing.bitLengthS * PS_PER_SECOND;
  return Number.isFinite(offsetPs) && Number.isFinite(bitLengthPs) ? { offsetPs, bitLengthPs } : undefined;
}

export function eyeOffsetFromStart(offsetPs: number, startS: number): number {
  return offsetPs - startS * PS_PER_SECOND;
}

export function eyeOffsetInTrace(offsetPs: number, startS: number): number {
  return offsetPs + startS * PS_PER_SECOND;
}

export function eyeTimingInput(value: number | undefined): string {
  if (value == null || !Number.isFinite(value)) return '';
  const rounded = Number(formatScalarWithUnit(value, '', { digits: 3 }));
  return String(rounded === 0 && value !== 0 ? Number(value.toPrecision(4)) : rounded);
}

export function eyeBitRateText(bitLengthPs: number | undefined): string | undefined {
  return bitLengthPs && bitLengthPs > 0 ? `= ${scalar(1e3 / bitLengthPs, 'Gb/s', 3)}` : undefined;
}

export function eyeAutoBandwidthText(timing: EyeTiming | null | undefined): string {
  const bandwidthHz = resolveEyePll({ pllPreset: 'default' }, timing?.bitRate ?? NaN).bandwidthHz;
  return Number.isFinite(bandwidthHz) ? scalar(bandwidthHz / 1e6, '', 1) : 'Auto';
}

export function eyeFoundTimingText(timing: EyeTiming, sourcePane?: string): string {
  const count = `Found from ${formatCount(timing.edgeCount)} ${timing.edgeCount === 1 ? 'edge' : 'edges'}.`;
  return sourcePane ? `${count} Drag a line in ${sourcePane} to switch to Manual.` : count;
}

export function eyeFoundLevelsText(levels: EyeResult['levels'] | undefined): string | undefined {
  if (levels?.source === 'auto' && levels.isiSubLevelsIgnored) return 'Found 2 · ISI sub-levels ignored';
  return levels?.source === 'auto' ? `Found ${levels.count} levels → ${levels.modulation.toUpperCase()}` : undefined;
}

export function eyeCardMessage(message: EyeMessage, sourcePane?: string, showStatistics = false): { tone: 'warning' | 'info'; text: string } | undefined {
  switch (message.code) {
    case 'too-little-data':
      return {
        tone: 'warning',
        text: sourcePane
          ? `Only ${formatCount(message.uiCount)} UI in the ${sourcePane} view. An eye needs at least 100 UI: pick Whole trace or zoom ${sourcePane} out.`
          : `Only ${formatCount(message.uiCount)} UI in the trace. An eye needs at least 100 UI: open a longer capture.`,
      };
    case 'rough-statistics':
      return showStatistics ? {
        tone: 'info',
        text: `From ${formatCount(message.uiCount)} UI and ${formatCount(message.edgeCount)} edges. Below ${formatCount(10_000)} UI these are rough; open a longer capture for firmer numbers.`,
      } : undefined;
    case 'no-edges': return { tone: 'warning', text: 'No usable edges were found.' };
    case 'few-edges': return {
      tone: 'info',
      text: `Only ${formatCount(message.edgeCount)} ${message.edgeCount === 1 ? 'edge' : 'edges'} found. Timing results need at least ${MIN_EDGES} edges.`,
    };
    case 'building': return { tone: 'info', text: 'Building eye…' };
    case 'worker-failed': return { tone: 'warning', text: 'The eye could not be built. Try a smaller range.' };
    case 'too-many-samples': return {
      tone: 'warning',
      text: sourcePane
        ? `The eye diagram can use up to ${formatCount(MAX_EYE_SAMPLES)} samples. Zoom ${sourcePane} in to analyse fewer samples.`
        : `The trace exceeds the eye diagram limit of ${formatCount(MAX_EYE_SAMPLES)} samples. Zoom in on the source pane and select its view under Range.`,
    };
    case 'timing-not-found': return { tone: 'warning', text: 'Bit timing could not be found. Check the timing and clock settings.' };
    case 'time-not-increasing': return { tone: 'warning', text: 'Sample times must increase.' };
    case 'invalid-custom-levels': return { tone: 'warning', text: message.reason };
    case 'closed-eye': return undefined; // Shown inline as Opening.
  }
}

function knownLevelCount(result: EyeResult | undefined, levels: string, customLevels: string): number | undefined {
  return levels === 'custom' ? parseCustomEyeLevels(customLevels).levels?.length ?? result?.levels?.count
    : fixedEyeLevelCount(levels) ?? result?.levels?.count;
}

export interface EyeKeyNumber {
  label: string;
  value: string;
  /** Why the value may be wrong. */
  warning?: string;
}

/** The four numbers the Eye card keeps in view: NRZ shows the one eye, PAM the worst of its eyes. */
export function eyeKeyNumbers(
  result: EyeResult | undefined, unit = 'V', targetBer: string = DEFAULT_EYE_BER, levels = 'auto', customLevels = '',
): EyeKeyNumber[] {
  const count = knownLevelCount(result, levels, customLevels) ?? 2;
  const measured = result?.measurements;
  const period = result?.timing?.bitLengthS;
  const closed = result?.messages.some(message => message.code === 'closed-eye') ?? false;
  const ber = eyeBerLabel(result?.statistics?.ber ?? Number(targetBer));
  const tj: EyeKeyNumber = { label: `TJ@${ber}`, ...worstTj(result, count) };
  if (count <= 2) {
    return [
      { label: 'Height', value: measured?.eyes[0]?.overlapping ? 'closed' : closed ? DASH : scalar(measured?.amplitude?.eyeHeightV, unit) },
      { label: 'Width', value: measured?.eyes[0]?.overlapping ? 'closed'
        : timeRow('', closed ? null : measured?.timing?.eyeWidthS, period, measured?.timing?.eyeWidthUI).value },
      { label: 'Q', value: scalar(measured?.amplitude?.qFactor, '', 1) },
      tj,
    ];
  }
  const eyes = Array.from({ length: count - 1 }, (_, index) => measured?.eyes[index]);
  const closedEye = closed && eyes.some(eye => eye && eye.heightV === null && eye.widthUI === null);
  const heights = eyes.flatMap(eye => eye?.heightV != null ? [eye.heightV] : []);
  const widths = eyes.flatMap(eye => eye?.widthUI != null ? [eye.widthUI] : []);
  const worst = (values: number[], suffix: string) => closedEye ? { value: 'closed' }
    : values.length ? { value: scalar(Math.min(...values), suffix), ...missingEyes(values.length, count) } : { value: DASH };
  return [
    { label: 'Worst H', ...worst(heights, unit) },
    { label: 'Worst W', ...worst(widths, 'UI') },
    { label: 'Eyes', value: String(count - 1) },
    tj,
  ];
}

const KEY_NUMBER_SHORT: Record<string, string> = { Height: 'H', Width: 'W', Q: 'Q', 'Worst H': 'worst H', 'Worst W': 'worst W' };

/** The collapsed card's one line: the key numbers that have a value, e.g. `H 0.66 V · W 0.80 UI · Q 17.4`. */
export function eyeKeySummary(numbers: readonly EyeKeyNumber[]): string | undefined {
  const parts = numbers.flatMap(({ label, value }) => {
    const short = KEY_NUMBER_SHORT[label];
    return short && value !== DASH ? [`${short} ${value}`] : [];
  });
  return parts.length ? parts.join(' · ') : undefined;
}

export function eyeSignalSummary(result: EyeResult | undefined, levels = 'auto', customLevels = ''): string {
  const count = knownLevelCount(result, levels, customLevels);
  return compact(count !== undefined && eyeModulation(count).toUpperCase(),
    !!result?.timing && scalar(result.timing.bitRate / 1e9, 'Gb/s', 3));
}

export const eyePllPresetLabels = {
  default: 'Standard',
  'usb-gen1': 'USB 3.2 Gen 1',
  'usb-gen2': 'USB 3.2 Gen 2',
  custom: 'Custom',
} as const;

export function eyeClockSummary(
  settings: { clock: string; pllPreset: string; pllOrder: string; pllDamping: number; pllBandwidthMHz: number },
  bitRate: number | undefined,
): string {
  if (settings.clock !== 'pll') return 'Steady';
  const preset = EYE_PLL_PRESETS.find(value => value === settings.pllPreset) ?? 'default';
  const model = resolveEyePll({
    pllPreset: preset,
    pllOrder: settings.pllOrder === 'first' ? 'first' : 'second',
    pllDamping: settings.pllDamping,
    pllBandwidthHz: settings.pllBandwidthMHz ? settings.pllBandwidthMHz * 1e6 : undefined,
  }, bitRate ?? NaN);
  const digits = preset === 'usb-gen1' || preset === 'usb-gen2' ? 0 : 1;
  return compact('Receiver', eyePllPresetLabels[preset],
    Number.isFinite(model.bandwidthHz) && scalar(model.bandwidthHz / 1e6, 'MHz', digits));
}

/** One-line description of what a PLL preset does, shown under the picker. Undefined for Custom. */
export function eyePllPresetNote(preset: string, timing: EyeTiming | null | undefined): string | undefined {
  const known = EYE_PLL_PRESETS.find(value => value === preset) ?? 'default';
  if (known === 'custom') return undefined;
  const model = resolveEyePll({ pllPreset: known }, timing?.bitRate ?? NaN);
  const bandwidth = Number.isFinite(model.bandwidthHz)
    ? scalar(model.bandwidthHz / 1e6, 'MHz', known === 'default' ? 1 : 0)
    : `the bit rate ÷ ${DEFAULT_PLL_DIVISOR}`;
  return `Follows drift slower than ${bandwidth}.`;
}

export function eyeViewSummary(settings: { uiShown: number; range: string }, sourcePane?: string): string {
  const range = settings.range === 'visible' ? sourcePane ? `${sourcePane} view` : 'Pane view' : 'Whole trace';
  return compact(`${settings.uiShown} UI`, range);
}

export function describeEyeCard(result: EyeResult | undefined, unit = 'V', levels = 'auto', customLevels = '', maskId?: unknown, userMask?: unknown): EyeCardGroup[] {
  const measured = result?.measurements;
  const amplitude = measured?.amplitude;
  const timing = measured?.timing;
  const equalization = measured?.equalization;
  const period = result?.timing?.bitLengthS;
  const count = knownLevelCount(result, levels, customLevels) ?? 2;
  const multiLevel = count > 2;
  const closed = result?.messages.some(message => message.code === 'closed-eye');
  const height = closed ? DASH : scalar(amplitude?.eyeHeightV, unit);
  const width = timeRow('Eye width', closed ? null : timing?.eyeWidthS, period, timing?.eyeWidthUI);
  const q = scalar(amplitude?.qFactor, '', 1);
  const verdict = equalization?.verdict;
  const verdictText = verdict === 'under' ? 'Under' : verdict === 'over' ? 'Over' : verdict === 'balanced' ? 'Balanced' : DASH;
  const ratio = scalar(equalization?.ratioDb, 'dB', 1);
  const opening: EyeCardRow[] = closed ? [{ label: 'Opening', value: 'none found', tone: 'danger' }] : [];
  const groups: EyeCardGroup[] = [
    {
      id: 'amplitude', label: 'Amplitude',
      summary: compact(!multiLevel && height !== DASH && `H ${height}`, !multiLevel && q !== DASH && `Q ${q}`),
      rows: [
        ...(!multiLevel ? [
          ...opening,
          { label: 'Eye height', value: height },
          { label: 'Eye height (3σ)', value: scalar(amplitude?.eyeHeight3SigmaV, unit), title: HEIGHT_3_SIGMA_NOTE },
        ] : []),
        { label: 'Eye amplitude', value: scalar(amplitude?.eyeAmplitudeV, unit) },
        ...(!multiLevel ? [
          { label: 'One / zero levels', value: voltageList([amplitude?.oneLevelV ?? null, amplitude?.zeroLevelV ?? null], unit) },
          { label: 'Q factor', value: q },
          { label: 'SNR', value: scalar(amplitude?.snrDb, 'dB', 1) },
          { label: 'Crossing', value: scalar(amplitude?.crossingPercent, '%', 1) },
        ] : []),
        { label: 'Rail noise (RMS)', value: voltageList(multiLevel ? amplitude?.railNoiseRmsV ?? [] : [...(amplitude?.railNoiseRmsV ?? [])].reverse(), unit) },
        caution({ label: 'Overshoot', value: scalar(amplitude?.overshootPercent, '%', 1) },
          amplitude?.overshootPercent != null && (amplitude.overshootFewEdges ? FEW_EDGES : timing?.levelsUnsettled && UNSETTLED_LEVELS)),
        caution({ label: 'Undershoot', value: scalar(amplitude?.undershootPercent, '%', 1) },
          amplitude?.undershootPercent != null && (amplitude.undershootFewEdges ? FEW_EDGES : timing?.levelsUnsettled && UNSETTLED_LEVELS)),
        caution(timeRow('Settling time', amplitude?.settlingTimeS, period), amplitude?.settlingAtLeast ? SETTLING_FLOOR
          : amplitude?.settlingIncomplete ? SETTLING_PARTLY : amplitude?.settlingTimeS != null && timing?.levelsUnsettled && UNSETTLED_LEVELS),
      ],
    },
    {
      id: 'timing', label: 'Timing', summary: compact(!multiLevel && width.value !== DASH && `W ${width.value}`),
      rows: [
        ...(!multiLevel ? [width] : []),
        timeRow('RMS jitter', timing?.jitterRmsS, period),
        timeRow('Peak-to-peak jitter', timing?.jitterPeakToPeakS, period),
        timeRow('Duty-cycle distortion', timing?.dcdS, period),
        caution(timeRow('Rise time', timing?.riseTimeS, period), timing?.riseIncomplete ? timing.riseTimeS === null ? NEVER_FINISHED : UNFINISHED
          : timing?.riseTimeS != null && timing.levelsUnsettled && UNSETTLED_LEVELS),
        caution(timeRow('Fall time', timing?.fallTimeS, period), timing?.fallIncomplete ? timing.fallTimeS === null ? NEVER_FINISHED : UNFINISHED
          : timing?.fallTimeS != null && timing.levelsUnsettled && UNSETTLED_LEVELS),
        caution({ label: 'Slew rate', value: scalar(timing?.slewRateVPerS == null ? null : timing.slewRateVPerS / 1e9, unit ? `${unit}/ns` : '/ns') },
          timing?.slewRateVPerS != null && (timing.riseIncomplete || timing.fallIncomplete ? UNFINISHED : timing.levelsUnsettled && UNSETTLED_LEVELS)),
      ],
    },
    {
      id: 'equalization', label: 'ISI and equalization', summary: compact(verdictText !== DASH && verdictText, ratio !== DASH && ratio),
      rows: [
        { label: 'Equalization check', value: verdictText, ...(verdict ? { tone: verdict === 'balanced' ? 'success' : 'warning', detail: ratio } : {}) },
        { label: 'Transition / run', value: voltageList([equalization?.transitionMeanV ?? null, equalization?.runMeanV ?? null], unit) },
        timeRow('ISI jitter (DDJ)', equalization?.ddjS, period),
      ],
    },
  ];
  if (multiLevel) {
    let worst: { index: number; height: number | null } | undefined;
    const eyes = Array.from({ length: count - 1 }, (_, index): EyeCardRow => {
      const eye = measured?.eyes[index];
      const eyeWidth = timeRow('', eye?.widthS, period, eye?.widthUI);
      const isClosed = closed && eye && eye.heightV === null && eye.widthUI === null;
      if (isClosed && worst?.height !== null) worst = { index, height: null };
      else if (eye?.heightV != null && (!worst || (worst.height !== null && eye.heightV < worst.height))) {
        worst = { index, height: eye.heightV };
      }
      return {
        label: `Eye ${index + 1}`,
        value: `H ${scalar(eye?.heightV, unit)} · W ${eyeWidth.value} · Q ${scalar(eye?.qFactor, '', 1)}`,
        detail: eyeWidth.detail,
        ...(isClosed ? { badge: 'Opening · none found', tone: 'danger' } : {}),
      };
    });
    const worstText = worst ? `Worst: eye ${worst.index + 1} · ${worst.height === null ? 'closed' : `H ${scalar(worst.height, unit)}`}` : DASH;
    const spacing = measured?.levelSpacing?.toFixed(2) ?? DASH;
    groups.push(
      { id: 'eyes', label: 'Eyes', summary: worstText, rows: eyes.flatMap((eye, index) => [
        eye,
        { label: `${eye.label} height (3σ)`, value: scalar(measured?.eyes[index]?.height3SigmaV, unit), title: HEIGHT_3_SIGMA_NOTE },
      ]) },
      { id: 'pam', label: eyeModulation(count).toUpperCase(), summary: compact(spacing !== DASH && `Spacing ${spacing}`),
        rows: [
          { label: 'Levels', value: voltageList(result?.levels?.voltages ?? [], unit) },
          { label: 'Level spacing (min / mean)', value: spacing },
          timeRow('Eye skew', measured?.eyeSkewS, period),
        ] },
    );
  }
  const name = eyeMaskName(maskId, userMask) ?? result?.mask?.name;
  const mask = result?.mask?.name === name ? result?.mask : undefined;
  const margin = mask?.marginPercent === Infinity ? 'Unlimited'
    : mask && !mask.passes && mask.marginPercent > -0.005 ? '−0.00 %' : scalar(mask?.marginPercent, '%');
  const reference = eyeMaskReference(maskId, userMask);
  const maskInfo = result?.maskInfo?.id === maskId ? result?.maskInfo : undefined;
  groups.push({
    id: 'mask', label: 'Mask',
    summary: mask ? compact(mask.name, eyeMaskHitsText(mask.hits), margin) : name ?? 'no mask',
    rows: name ? [
      { label: 'Hits', value: mask ? formatCount(mask.hits) : DASH },
      { label: 'Hit ratio', value: mask && mask.hitRatio > 0 && mask.hitRatio < 0.00005 ? '<0.005 %' : scalar(mask ? 100 * mask.hitRatio : null, '%', 3) },
      { label: 'Margin', value: margin },
      { label: 'Result', value: mask ? mask.passes ? 'Pass' : 'Fail' : DASH,
        ...(mask ? { tone: mask.passes ? 'success' : 'danger' } : {}) },
      ...(maskInfo ? ['limits' in maskInfo
        ? { label: 'Limits', value: maskInfo.limits }
        : { label: 'Applicability', value: maskInfo.reason }] : []),
      ...(reference ? [{ label: 'Reference', value: reference }] : []),
    ] : [],
  });
  const ber = eyeBerLabel(result?.statistics?.ber ?? Number(DEFAULT_EYE_BER));
  const estimates = result?.statistics?.eyes ?? [];
  const tj = worstTj(result, count);
  const missing = estimates.filter(Boolean).length < count - 1;
  groups.push({
    id: 'statistics', label: 'Statistics', badge: 'estimated',
    summary: tj.value === DASH ? DASH : `TJ ${tj.value}${tj.warning ? ` (${estimates.filter(Boolean).length} of ${count - 1} eyes)` : ''}`,
    rows: Array.from({ length: count - 1 }, (_, index) => {
      const eye = estimates[index];
      const prefix = multiLevel ? `Eye ${index + 1} · ` : '';
      return [
        timeRow(`${prefix}RJ rms`, eye?.rjS, period),
        timeRow(`${prefix}DJ δδ`, eye?.djS, period),
        eye?.closed ? { label: `${prefix}TJ @ ${ber}`, value: CLOSED_TJ } : timeRow(`${prefix}TJ @ ${ber}`, eye?.tjS, period),
        eye?.closed ? { label: `${prefix}Eye width @ ${ber}`, value: 'closed', tone: 'danger' as const }
          : timeRow(`${prefix}Eye width @ ${ber}`, eye?.widthS, period, eye?.widthUI),
      ];
    }).flat(),
    ...(missing ? { note: result?.timing ? TOO_FEW_TAIL_CROSSINGS : 'Bit timing is unavailable.' } : {}),
  });
  return groups;
}

export function eyeMaskHitsText(hits: number): string {
  return `${formatCount(hits)} ${hits === 1 ? 'hit' : 'hits'}`;
}

export function eyeResultsText(groups: readonly EyeCardGroup[]): string {
  return [
    'Eye diagram',
    'Group\tMeasurement\tValue\tDetail',
    ...groups.flatMap(group => group.rows.map(row => [
      group.label, row.label, row.value, [row.detail, row.badge].filter(Boolean).join(' · '),
    ].join('\t'))),
  ].join('\n');
}
