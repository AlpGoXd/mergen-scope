import type { ParameterValue } from './registry-contract';

export const EYE_RESULT_GROUPS = ['amplitude', 'timing', 'equalization', 'eyes', 'pam', 'mask', 'statistics'] as const;
export type EyeResultGroupId = typeof EYE_RESULT_GROUPS[number];

export interface AnalysisInstance {
  id: string;
  toolId: string;
  params: Record<string, ParameterValue>;
  source: { traceId: string | null; secondTraceId?: string | null; lineId?: number | null };
  collapsed: boolean;
  name?: string;
  autoName?: string;
  overlay?: boolean;
  outputTraceId: string | null;
  /** Trace IDs by declared output key, for cards with individually created outputs. */
  outputTraceIds?: Readonly<Record<string, string>>;
  ownedPaneId?: string | null;
  /** Groups start open. Retain collapsed groups even while their modulation is inactive. */
  closedEyeGroups?: readonly EyeResultGroupId[];
}
