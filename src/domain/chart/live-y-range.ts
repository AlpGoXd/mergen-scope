// ============================================================================
// Mergen Scope — Non-Jumping Live Y-Axis Range
// ============================================================================
// Pure, React-free monotonic Y-domain accumulator for live device panes.
// ============================================================================

import type { AxisScale, YDomain } from '../../types/pane';

export interface LiveYRangeState {
  readonly key: string;
  readonly domain: YDomain | null;
}

export interface LiveYRangeInput {
  readonly active: boolean;
  readonly key: string;
  readonly current: YDomain | null;
  readonly scale: AxisScale;
}

export function buildLiveYRangeKey(params: {
  readonly traceIds: readonly string[];
  readonly yUnit: string;
  readonly yScale: AxisScale;
  readonly phaseMode: string;
  readonly xZoom: { readonly left: number; readonly right: number } | null;
  readonly fitEpoch: number;
}): string {
  const xPart = params.xZoom ? `${params.xZoom.left}:${params.xZoom.right}` : 'full';
  return JSON.stringify([
    params.traceIds,
    params.yUnit,
    params.yScale,
    params.phaseMode,
    xPart,
    params.fitEpoch,
  ]);
}

function isValidDomain(domain: YDomain | null, scale: AxisScale): domain is YDomain {
  if (!domain) return false;
  if (!Number.isFinite(domain.min) || !Number.isFinite(domain.max)) return false;
  if (domain.max < domain.min) return false;
  if (scale === 'log' && !(domain.min > 0)) return false;
  return true;
}

export function nextLiveYRange(
  prev: LiveYRangeState | null,
  input: LiveYRangeInput,
): LiveYRangeState | null {
  if (!input.active) {
    return null;
  }

  const validCurrent = isValidDomain(input.current, input.scale) ? input.current : null;

  if (prev === null || prev.key !== input.key) {
    return { key: input.key, domain: validCurrent };
  }

  if (validCurrent === null) {
    return prev;
  }

  if (prev.domain === null) {
    return { key: input.key, domain: validCurrent };
  }

  const min = Math.min(prev.domain.min, validCurrent.min);
  const max = Math.max(prev.domain.max, validCurrent.max);
  if (min === prev.domain.min && max === prev.domain.max) {
    return prev;
  }

  return { key: input.key, domain: { min, max } };
}
