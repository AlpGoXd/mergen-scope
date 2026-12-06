import { describe, expect, it } from 'vitest';
import { describeEyeCard, eyeAutoBandwidthText, eyeBitRateText, eyeCardMessage, eyeResultsText } from '../../src/domain/analysis/eye/card-view';
import type { EyeResult } from '../../src/domain/analysis/eye/types';

const result: EyeResult = {
  timing: { source: 'auto', offsetS: 70e-12, bitLengthS: 100e-12, bitRate: 10e9, edgeCount: 642, uiCount: 1284, skippedSamples: 0 },
  levels: { source: 'auto', modulation: 'nrz', count: 2, voltages: [0, 0.8] },
  fold: null,
  overlay: null,
  messages: [],
  measurements: {
    amplitude: {
      eyeHeightV: 0.64, eyeAmplitudeV: 0.8, oneLevelV: 0.8, zeroLevelV: 0, railNoiseRmsV: [0.02, 0.0288],
      qFactor: 16.4, snrDb: 21.3, crossingPercent: null, overshootPercent: null, undershootPercent: null, settlingTimeS: 20e-12,
    },
    timing: {
      eyeWidthUI: 0.79, eyeWidthS: 79e-12, jitterRmsS: 94.08e-18, jitterPeakToPeakS: null,
      dcdS: null, riseTimeS: null, fallTimeS: null, slewRateVPerS: null,
    },
    equalization: { transitionMeanV: 0.352, runMeanV: 0.388, ratioDb: -0.9, verdict: 'under', ddjS: 1e-12 },
    eyes: [{ heightV: 0.64, widthUI: 0.79, widthS: 79e-12, qFactor: 16.4, centreUI: 0.5 }],
    levelSpacing: null, eyeSkewS: null,
  },
};

describe('Eye card results', () => {
  it('formats summaries, both time units, unmeasurable results, and bit rate', () => {
    const [amplitude, timing, equalization] = describeEyeCard(result);
    expect(amplitude?.summary).toBe('H 0.64 V · Q 16.4');
    expect(timing?.summary).toBe('W 0.79 UI');
    expect(timing?.rows).toContainEqual({ label: 'Eye width', value: '0.79 UI', detail: '79.00 ps' });
    expect(timing?.rows).toContainEqual({ label: 'RMS jitter', value: '0.00 UI', detail: '0.00 ps' });
    expect(timing?.rows).toContainEqual({ label: 'Peak-to-peak jitter', value: '—' });
    expect(equalization?.summary).toBe('Under · −0.9 dB');
    expect(equalization?.rows).toContainEqual({ label: 'Transition / run', value: '0.352 / 0.388 V' });
    expect(equalization?.rows).toContainEqual({ label: 'Equalization check', value: 'Under', tone: 'warning', detail: '−0.9 dB' });
    expect(eyeBitRateText(100)).toBe('= 10.000 Gb/s');
    expect(eyeAutoBandwidthText(result.timing)).toBe('auto · 6.0 MHz');
  });

  it('lists three eyes and replaces NRZ-specific rows for PAM4', () => {
    const groups = describeEyeCard(result, 'V', 'pam4');
    expect(groups.map(group => group.id)).toEqual(['amplitude', 'timing', 'equalization', 'eyes', 'pam', 'mask', 'statistics']);
    expect(groups[0]?.rows.some(row => row.label === 'Eye height')).toBe(false);
    expect(groups[1]?.rows.some(row => row.label === 'Eye width')).toBe(false);
    expect(groups[3]?.rows.map(row => row.label)).toEqual(['Eye 1', 'Eye 2', 'Eye 3']);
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

  it('uses pane-specific guidance and keeps rough statistics out of v1', () => {
    expect(eyeCardMessage({ code: 'too-little-data', uiCount: 38, edgeCount: 19 }, 'Pane 1')).toEqual({
      tone: 'warning', text: 'Only 38 UI in the Pane 1 view. An eye needs at least 100 UI: pick Whole trace or zoom Pane 1 out.',
    });
    const rough = { code: 'rough-statistics', uiCount: 1284, edgeCount: 642 } as const;
    expect(eyeCardMessage(rough)).toBeUndefined();
    expect(eyeCardMessage(rough, undefined, true)?.text).toContain('1\u202f284 UI and 642 edges');
  });
});
