import { describe, expect, it } from 'vitest';
import { ANALYSIS_TOOLS, ANALYSIS_TOOL_IDS, getAnalysisTool, listAddableTools } from '../../src/domain/analysis/tool-registry';
import { makeTestTrace } from './helpers';

describe('analysis registry', () => {
  it('has unique tool IDs and excludes matrix views', () => {
    expect(new Set(ANALYSIS_TOOL_IDS).size).toBe(ANALYSIS_TOOL_IDS.length);
    expect(getAnalysisTool('eye-diagram')?.meta.aliases).toEqual(expect.arrayContaining([
      'eye analysis', 'jitter', 'mask', 'bathtub', 'level histogram', 'jitter histogram', 'pulse response', 'tie', 'jitter spectrum',
    ]));
    expect(ANALYSIS_TOOL_IDS).not.toContain('vswr');
    expect(ANALYSIS_TOOL_IDS).not.toContain('return-loss');
    expect(ANALYSIS_TOOL_IDS).not.toContain('group-delay');
    expect(ANALYSIS_TOOLS.filter(tool => tool.kind === 'math')).toHaveLength(6);
    expect(getAnalysisTool('stability')?.kind).toBe('measure');
  });
  it('sorts addable tools and reports open and disabled states', () => {
    const trace = makeTestTrace({ units: { x: 'Hz', y: 'V' } });
    const items = listAddableTools({ trace, inputs: { traces: [trace] }, analyses: [{ toolId: 'ripple' }] });
    expect(items.map(item => item.title)).toEqual(items.map(item => item.title).slice().sort((a, b) => a.localeCompare(b)));
    expect(items.some(item => item.id === 'line-crossings')).toBe(false);
    expect(items.find(item => item.id === 'ripple')?.open).toBe(true);
    expect(items.find(item => item.id === 'occupied-bandwidth')?.disabledReason).toBe('Select a trace with power units (dBm or dBW).');
    // IP3 can be added without role markers: its card explains the missing markers and offers Auto-place markers.
    const dbm = makeTestTrace();
    expect(listAddableTools({ trace: dbm, inputs: { traces: [dbm] }, analyses: [] }).find(item => item.id === 'ip3')?.disabledReason).toBeUndefined();
    // Volts are not tone levels in dB, so OIP3 = P + ΔP / 2 does not hold.
    expect(items.find(item => item.id === 'ip3')?.disabledReason).toContain('dBm');
    expect(items.find(item => item.id === 'trace-math')?.disabledReason).toBeUndefined();
  });
  it('allows defining a Math card before a source is available', () => {
    const items = listAddableTools({ trace: null, inputs: { traces: [] }, analyses: [] });
    expect(items.filter(item => item.kind === 'math').every(item => !item.disabledReason)).toBe(true);
  });
});
