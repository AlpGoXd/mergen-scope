import { describe, expect, it } from 'vitest';
import { ANALYSIS_TOOL_IDS, listAddableTools } from '../../src/domain/analysis/tool-registry';
import { TOOL_GROUPS, orderToolGroups, toolGroupOf } from '../../src/domain/analysis/tool-groups';

const tool = (id: string, disabledReason?: string) => ({ id, title: id, ...(disabledReason ? { disabledReason } : {}) });
const ALL_IDS = TOOL_GROUPS.flatMap(group => group.toolIds);
const no = 'not for this trace';

/** Every tool enabled except the ones named. */
function items(disabled: readonly string[]) {
  return ALL_IDS.map(id => tool(id, disabled.includes(id) ? no : undefined));
}
const idsOf = (ids: readonly string[], ...groups: string[]) => ids.filter(id => groups.includes(toolGroupOf(id) ?? ''));

describe('tool groups', () => {
  it('gives every addable tool a group', () => {
    const addable = listAddableTools({ trace: null, inputs: { traces: [] }, analyses: [] });
    expect(addable.length).toBeGreaterThan(0);
    for (const item of addable) expect(toolGroupOf(item.id), item.id).toBeDefined();
  });

  it('lists only known tool ids, each in one group', () => {
    for (const id of ALL_IDS) expect(ANALYSIS_TOOL_IDS, id).toContain(id);
    expect(new Set(ALL_IDS).size).toBe(ALL_IDS.length);
  });

  it('leads with Signal integrity for a time trace, then the other specialists, Measure and Math', () => {
    const disabled = [...idsOf(ALL_IDS, 'network-antenna'), 'harmonics', 'noise-psd', 'channel-power', 'occupied-bandwidth', 'ip3'];
    const { groups, unavailable } = orderToolGroups(items(disabled));
    expect(groups.map(group => group.id)).toEqual(['signal-integrity', 'spectrum-rf', 'measure', 'math']);
    expect(groups[1]?.items.map(item => item.id)).toEqual(['fft']);
    expect(unavailable.map(item => item.id).sort()).toEqual([...disabled].sort());
  });

  it('leads with Spectrum & RF for a spectrum trace', () => {
    const disabled = [...idsOf(ALL_IDS, 'network-antenna'), 'eye-diagram', 'equalizer', 'waveform', 'fft'];
    const { groups } = orderToolGroups(items(disabled));
    expect(groups.map(group => group.id)).toEqual(['spectrum-rf', 'signal-integrity', 'measure', 'math']);
    expect(groups[1]?.items.map(item => item.id)).toEqual(['crossings']);
  });

  it('leads with Network & antenna for a Touchstone trace', () => {
    const disabled = [...idsOf(ALL_IDS, 'signal-integrity', 'spectrum-rf')].filter(id => id !== 'crossings');
    const { groups } = orderToolGroups(items(disabled));
    expect(groups.map(group => group.id)).toEqual(['network-antenna', 'signal-integrity', 'measure', 'math']);
  });

  it('keeps the default order when specialist groups tie', () => {
    const { groups } = orderToolGroups([tool('stability'), tool('fft'), tool('crossings')]);
    expect(groups.map(group => group.id)).toEqual(['signal-integrity', 'spectrum-rf', 'network-antenna']);
  });

  it('leaves out groups without an enabled tool and sorts items A to Z', () => {
    const { groups, unavailable } = orderToolGroups([
      { id: 'smooth', title: 'Smooth' }, { id: 'resample', title: 'Resample' }, tool('peak-table', no), tool('ripple', no),
    ]);
    expect(groups.map(group => group.id)).toEqual(['math']);
    expect(groups[0]?.items.map(item => item.id)).toEqual(['resample', 'smooth']);
    expect(unavailable.map(item => item.id)).toEqual(['peak-table', 'ripple']);
  });

  it('puts every tool in the fold when none can run', () => {
    const { groups, unavailable } = orderToolGroups(items(ALL_IDS));
    expect(groups).toEqual([]);
    expect(unavailable).toHaveLength(ALL_IDS.length);
  });

  it('shows an enabled tool without a group in a last Other group', () => {
    const { groups } = orderToolGroups([tool('smooth'), tool('future-tool')]);
    expect(groups.map(group => group.id)).toEqual(['math', 'other']);
  });
});
