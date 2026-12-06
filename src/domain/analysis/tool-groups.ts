// How the "+ Add analysis" menu groups tools by task, and in which order it shows the groups for the selected trace.
// Pure: no React. Tools are keyed by `meta.id`; a test fails when an addable tool has no group.

export type ToolGroupId = 'signal-integrity' | 'spectrum-rf' | 'network-antenna' | 'measure' | 'math';

export interface ToolGroup {
  readonly id: ToolGroupId;
  readonly label: string;
  /** Tool ids in this group (the menu sorts them A–Z by title). */
  readonly toolIds: readonly string[];
}

/** Default order. The first three are the specialist groups, whose order follows the selected trace. */
export const TOOL_GROUPS: readonly ToolGroup[] = [
  { id: 'signal-integrity', label: 'Signal integrity', toolIds: ['eye-diagram', 'equalizer', 'crossings', 'waveform'] },
  { id: 'spectrum-rf', label: 'Spectrum & RF', toolIds: ['fft', 'harmonics', 'noise-psd', 'channel-power', 'occupied-bandwidth', 'ip3'] },
  { id: 'network-antenna', label: 'Network & antenna', toolIds: ['reciprocity-isolation', 'stability', 'antenna-far-field'] },
  { id: 'measure', label: 'Measure', toolIds: ['peak-table', 'range-stats', 'bandwidth', 'ripple'] },
  { id: 'math', label: 'Math', toolIds: ['trace-math', 'offset-scale', 'resample', 'smooth'] },
];

const SPECIALIST_COUNT = 3;

export function toolGroupOf(toolId: string): ToolGroupId | undefined {
  return TOOL_GROUPS.find(group => group.toolIds.includes(toolId))?.id;
}

export function toolGroupLabel(id: ToolGroupId): string {
  return TOOL_GROUPS.find(group => group.id === id)?.label ?? id;
}

export interface GroupableTool {
  readonly id: string;
  readonly title: string;
  readonly disabledReason?: string | undefined;
}

export interface OrderedToolGroup<T extends GroupableTool> {
  readonly id: ToolGroupId | 'other';
  readonly label: string;
  readonly items: T[];
}

export interface OrderedTools<T extends GroupableTool> {
  /** Groups with at least one enabled tool, in the order to show them. */
  readonly groups: OrderedToolGroup<T>[];
  /** Every disabled tool, A–Z: the "Not for this trace" fold. */
  readonly unavailable: T[];
}

const byTitle = (a: GroupableTool, b: GroupableTool): number => a.title.localeCompare(b.title);

/**
 * Splits tools into task groups for the selected trace. The specialist group with the most enabled tools comes first
 * (ties keep the default order), the other specialist groups follow in default order, then Measure, then Math.
 * Groups without an enabled tool are left out; disabled tools all go to `unavailable`. An enabled tool that has no
 * group (a test keeps that from happening) lands in a last "Other" group instead of vanishing.
 */
export function orderToolGroups<T extends GroupableTool>(tools: readonly T[]): OrderedTools<T> {
  const built = TOOL_GROUPS.map(group => ({
    id: group.id,
    label: group.label,
    items: tools.filter(tool => !tool.disabledReason && toolGroupOf(tool.id) === group.id).sort(byTitle),
  }));
  const specialists = built.slice(0, SPECIALIST_COUNT);
  const rest = built.slice(SPECIALIST_COUNT);
  let lead = 0;
  specialists.forEach((group, index) => { if (group.items.length > (specialists[lead]?.items.length ?? 0)) lead = index; });
  const ordered = [...specialists.filter((_, index) => index === lead), ...specialists.filter((_, index) => index !== lead), ...rest];
  const other = tools.filter(tool => !tool.disabledReason && toolGroupOf(tool.id) === undefined).sort(byTitle);
  const groups: OrderedToolGroup<T>[] = ordered.filter(group => group.items.length > 0);
  if (other.length > 0) groups.push({ id: 'other', label: 'Other', items: other });
  return { groups, unavailable: tools.filter(tool => tool.disabledReason).sort(byTitle) };
}
