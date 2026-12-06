import { describe, expect, it } from 'vitest';
import {
  describeEyeCard, eyeAutoBandwidthText, eyeBitRateText, eyeCardMessage, eyeClockSummary, eyeKeyNumbers, eyeKeySummary, eyePllPresetNote,
  eyeResultsText, eyeSignalSummary, eyeViewSummary,
} from '../../src/domain/analysis/eye/card-view';
import type { EyeResult } from '../../src/domain/analysis/eye/types';

const result: EyeResult = {
  timing: { source: 'auto', offsetS: 70e-12, bitLengthS: 100e-12, bitRate: 10e9, edgeCount: 642, uiCount: 1284, skippedSamples: 0 },
  levels: { source: 'auto', modulation: 'nrz', count: 2, voltages: [0, 0.8] },
  fold: null,
  overlay: null,
  messages: [],
  measurements: {
    amplitude: {
      eyeHeightV: 0.64, eyeHeight3SigmaV: 0.654, eyeAmplitudeV: 0.8, oneLevelV: 0.8, zeroLevelV: 0, railNoiseRmsV: [0.02, 0.0288],
      qFactor: 16.4, snrDb: 21.3, crossingPercent: null, overshootPercent: null, undershootPercent: null, settlingTimeS: 20e-12,
    },
    timing: {
      eyeWidthUI: 0.79, eyeWidthS: 79e-12, jitterRmsS: 94.08e-18, jitterPeakToPeakS: null,
      dcdS: null, riseTimeS: null, fallTimeS: null, slewRateVPerS: null,
    },
    equalization: { transitionMeanV: 0.352, runMeanV: 0.388, ratioDb: -0.9, verdict: 'under', ddjS: 1e-12 },
    eyes: [{ heightV: 0.64, height3SigmaV: 0.654, widthUI: 0.79, widthS: 79e-12, qFactor: 16.4, centreUI: 0.5 }],
    levelSpacing: null, eyeSkewS: null,
  },
};

describe('Eye card results', () => {
  it('formats summaries, both time units, unmeasurable results, and bit rate', () => {
    const [amplitude, timing, equalization] = describeEyeCard(result);
    expect(amplitude?.summary).toBe('H 0.64 V · Q 16.4');
    expect(amplitude?.rows.slice(0, 2)).toEqual([
      { label: 'Eye height', value: '0.64 V' },
      { label: 'Eye height (3σ)', value: '0.65 V', title: 'Assumes Gaussian noise. Smaller than the opening when ISI dominates.' },
    ]);
    expect(timing?.summary).toBe('W 0.79 UI');
    expect(timing?.rows).toContainEqual({ label: 'Eye width', value: '0.79 UI', detail: '79.00 ps' });
    expect(timing?.rows).toContainEqual({ label: 'RMS jitter', value: '0.00 UI', detail: '0.00 ps' });
    expect(timing?.rows).toContainEqual({ label: 'Peak-to-peak jitter', value: '—' });
    expect(equalization?.summary).toBe('Under · −0.9 dB');
    expect(equalization?.rows).toContainEqual({ label: 'Transition / run', value: '0.352 / 0.388 V' });
    expect(equalization?.rows).toContainEqual({ label: 'Equalization check', value: 'Under', tone: 'warning', detail: '−0.9 dB' });
    expect(eyeBitRateText(100)).toBe('= 10.000 Gb/s');
    expect(eyeAutoBandwidthText(result.timing)).toBe('6.0');
    expect(eyeAutoBandwidthText(undefined)).toBe('Auto');
  });

  it('lists three eyes and replaces NRZ-specific rows for PAM4', () => {
    const groups = describeEyeCard(result, 'V', 'pam4');
    expect(groups.map(group => group.id)).toEqual(['amplitude', 'timing', 'equalization', 'eyes', 'pam', 'mask', 'statistics']);
    expect(groups[0]?.rows.some(row => row.label === 'Eye height')).toBe(false);
    expect(groups[1]?.rows.some(row => row.label === 'Eye width')).toBe(false);
    expect(groups[3]?.rows.map(row => row.label)).toEqual([
      'Eye 1', 'Eye 1 height (3σ)', 'Eye 2', 'Eye 2 height (3σ)', 'Eye 3', 'Eye 3 height (3σ)',
    ]);
    expect(groups[4]?.label).toBe('PAM4');
    expect(groups[4]?.rows.map(row => row.label)).toEqual(['Levels', 'Level spacing (min / mean)', 'Eye skew']);
  });

  it('renders a closed NRZ eye inline and withholds its height and width', () => {
    const [amplitude, timing] = describeEyeCard({ ...result, messages: [{ code: 'closed-eye', closedEyeCount: 1 }] });
    expect(amplitude?.rows).toContainEqual({ label: 'Opening', value: 'none found', tone: 'danger' });
    expect(amplitude?.rows).toContainEqual({ label: 'Eye height', value: '—' });
    expect(timing?.rows).toContainEqual({ label: 'Eye width', value: '—' });
  });

  it('copies all rows as a plain-text table, including unavailable values', () => {
    const text = eyeResultsText(describeEyeCard(result));
    expect(text).toMatch(/^Eye diagram\nGroup\tMeasurement\tValue\tDetail\n/);
    expect(text).toContain('Amplitude\tCrossing\t—\t');
    expect(text).toContain('Timing\tEye width\t0.79 UI\t79.00 ps');
    expect(text).toContain('ISI and equalization\tTransition / run\t0.352 / 0.388 V');
    expect(text.split('\n')).toHaveLength(2 + describeEyeCard(result).flatMap(group => group.rows).length);
  });

  it('lists the NRZ key numbers and joins them for the collapsed summary', () => {
    expect(eyeKeyNumbers(result)).toEqual([
      { label: 'Height', value: '0.64 V' }, { label: 'Width', value: '0.79 UI' },
      { label: 'Q', value: '16.4' }, { label: 'TJ@1e-12', value: '—' },
    ]);
    expect(eyeKeySummary(eyeKeyNumbers(result))).toBe('H 0.64 V · W 0.79 UI · Q 16.4');
    expect(eyeKeyNumbers(undefined).map(cell => cell.value)).toEqual(['—', '—', '—', '—']);
    expect(eyeKeySummary(eyeKeyNumbers(undefined))).toBeUndefined();
    const closed = eyeKeyNumbers({ ...result, messages: [{ code: 'closed-eye', closedEyeCount: 1 }] });
    expect(closed.slice(0, 2).map(cell => cell.value)).toEqual(['—', '—']);
  });

  it('reads TJ at the result BER and shows the worst eye for PAM', () => {
    const statistics = { ber: 1e-9, contours: [], eyes: [null, { tjS: 12e-12 }, { tjS: 30e-12 }] } as unknown as EyeResult['statistics'];
    const pam: EyeResult = {
      ...result, statistics,
      measurements: result.measurements && {
        ...result.measurements,
        eyes: [
          { heightV: 0.2, height3SigmaV: 0.18, widthUI: 0.5, widthS: 50e-12, qFactor: 9, centreUI: 0.5 },
          { heightV: 0.1, height3SigmaV: 0.09, widthUI: 0.4, widthS: 40e-12, qFactor: 7, centreUI: 0.5 },
          { heightV: 0.3, height3SigmaV: 0.29, widthUI: 0.6, widthS: 60e-12, qFactor: 11, centreUI: 0.5 },
        ],
      },
    };
    expect(eyeKeyNumbers(pam, 'V', '1e-12', 'pam4')).toEqual([
      { label: 'Worst H', value: '0.10 V' }, { label: 'Worst W', value: '0.40 UI' },
      { label: 'Eyes', value: '3' }, { label: 'TJ@1e-9', value: '30.00 ps' },
    ]);
    expect(eyeKeySummary(eyeKeyNumbers(pam, 'V', '1e-12', 'pam4'))).toBe('worst H 0.10 V · worst W 0.40 UI');
    expect(eyeKeyNumbers(undefined, 'V', '1e-9')[3]?.label).toBe('TJ@1e-9');
  });

  it('summarises the Signal, Clock and View sections of the Setup tab', () => {
    expect(eyeSignalSummary(result)).toBe('NRZ · 10.000 Gb/s');
    expect(eyeSignalSummary(result, 'pam4')).toBe('PAM4 · 10.000 Gb/s');
    expect(eyeSignalSummary(result, 'custom', '-0.5, 0, 0.5')).toBe('PAM3 · 10.000 Gb/s');
    expect(eyeSignalSummary(undefined)).toBe('—');
    expect(eyeSignalSummary(undefined, 'nrz')).toBe('NRZ');
    const clock = { clock: 'pll', pllPreset: 'default', pllOrder: 'second', pllDamping: 0.707, pllBandwidthMHz: 0 };
    expect(eyeClockSummary({ ...clock, clock: 'constant' }, 10e9)).toBe('Steady');
    expect(eyeClockSummary(clock, 10e9)).toBe('Receiver · Standard · 6.0 MHz');
    expect(eyeClockSummary({ ...clock, pllPreset: 'usb-gen1' }, undefined)).toBe('Receiver · USB 3.2 Gen 1 · 10 MHz');
    expect(eyeClockSummary({ ...clock, pllPreset: 'custom', pllOrder: 'first', pllBandwidthMHz: 4 }, 10e9)).toBe('Receiver · Custom · 4.0 MHz');
    expect(eyeClockSummary(clock, undefined)).toBe('Receiver · Standard');
    expect(eyeViewSummary({ uiShown: 2, range: 'all', shading: 'trace-hue' })).toBe('2 UI · Whole trace · Trace hue');
    expect(eyeViewSummary({ uiShown: 1, range: 'visible', shading: 'viridis' }, 'Pane 2')).toBe('1 UI · Pane 2 view · Viridis');
    expect(eyeViewSummary({ uiShown: 1, range: 'visible', shading: 'nope' })).toBe('1 UI · Pane view · Trace hue');
  });

  it('describes how much drift each receiver preset follows', () => {
    expect(eyePllPresetNote('default', result.timing)).toBe('Follows drift slower than 6.0 MHz.');
    expect(eyePllPresetNote('default', undefined)).toBe('Follows drift slower than the bit rate ÷ 1667.');
    expect(eyePllPresetNote('usb-gen1', result.timing)).toBe('Follows drift slower than 10 MHz.');
    expect(eyePllPresetNote('usb-gen2', undefined)).toBe('Follows drift slower than 15 MHz.');
    expect(eyePllPresetNote('custom', result.timing)).toBeUndefined();
  });

  it('uses pane-specific guidance and keeps rough statistics out of v1', () => {
    expect(eyeCardMessage({ code: 'too-little-data', uiCount: 38, edgeCount: 19 }, 'Pane 1')).toEqual({
      tone: 'warning', text: 'Only 38 UI in the Pane 1 view. An eye needs at least 100 UI: pick Whole trace or zoom Pane 1 out.',
    });
    const rough = { code: 'rough-statistics', uiCount: 1284, edgeCount: 642 } as const;
    expect(eyeCardMessage(rough)).toBeUndefined();
    expect(eyeCardMessage(rough, undefined, true)?.text).toContain('1\u202f284 UI and 642 edges');
  });
});
