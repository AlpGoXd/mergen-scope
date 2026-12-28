import type { ParameterValue } from './registry-contract';
import type { NormalizedAnalysisResult } from '../domain/plugin-results';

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
  /** Added by a plugin mode for its own screen; dropped on leaving it and never saved. */
  modeCard?: boolean;
  /** Groups start open. Retain collapsed groups even while their modulation is inactive. */
  closedEyeGroups?: readonly EyeResultGroupId[];
  /** Plugin card metadata and the most recent successful, validated result. */
  plugin?: {
    readonly name: string;
    readonly title: string;
    readonly result?: NormalizedAnalysisResult;
  };
}
