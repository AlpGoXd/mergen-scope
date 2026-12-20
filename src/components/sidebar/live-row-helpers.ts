import type { CSSProperties } from 'react';
import { formatAdaptiveXAxisValue, formatEngineeringValue, formatWithUnit, traceXAxisFormat } from '../../domain/format';
import { parseAxisValue } from '../../domain/chart/axis-range';
import { parseEngInput } from '../../domain/units';
import type { RefLine } from '../../types/ref-line';
import type { Trace } from '../../types/trace';

export { formatWithUnit };

export const badgeStyle: CSSProperties = {
  fontSize: 'var(--font-caption)',
  color: 'var(--dim)',
  border: '1px solid color-mix(in srgb, var(--accent) 8%, var(--border))',
  borderRadius: '999px',
  padding: '0.08rem 0.42rem',
  lineHeight: 'var(--lh-caption)',
  background: 'var(--panel)',
};

const smallButtonBaseStyle: CSSProperties = {
  background: 'var(--raised)',
  border: '1px solid var(--border)',
  borderRadius: '6px',
  padding: '0.22rem 0.58rem',
  fontSize: 'var(--font-label)',
  cursor: 'pointer',
  color: 'var(--text)',
  fontWeight: 'var(--fw-regular)',
  lineHeight: 'var(--lh-label)',
  transition: 'all 0.15s ease-in-out',
};

export function sidebarButtonStyle(color: string, active = false, compact = false): CSSProperties {
  return {
    ...smallButtonBaseStyle,
    border: `1px solid ${active ? color : 'var(--border)'}`,
    background: active ? `color-mix(in srgb, ${color} 12%, var(--raised))` : 'var(--raised)',
    color: active ? color : 'var(--text-muted)',
    padding: compact ? '0.18rem 0.5rem' : '0.24rem 0.58rem',
    fontSize: 'var(--font-label)',
  };
}

export function formatTraceXValue(value: number, trace: Trace | null, visibleSpan?: number, uiPsFactor?: number): string {
  const hasVisibleSpan = Number.isFinite(visibleSpan) && (visibleSpan ?? 0) > 0;
  const xFormat = traceXAxisFormat(trace, uiPsFactor);
  if (xFormat.psFactor || xFormat.unit === 'UI') return formatAdaptiveXAxisValue(value, visibleSpan ?? (Math.abs(value) || 1), xFormat);
  if (!trace) {
    return hasVisibleSpan
      ? formatAdaptiveXAxisValue(value, visibleSpan!, { domain: 'frequency', unit: 'Hz' })
      : formatEngineeringValue(value, 'Hz', 3);
  }
  if (!hasVisibleSpan) {
    if (trace.domain === 'frequency') {
      return formatEngineeringValue(value, 'Hz', 3);
    }
    return formatWithUnit(value, trace.units.x ?? 's');
  }
  return formatAdaptiveXAxisValue(value, visibleSpan!, {
    domain: trace.domain,
    unit: trace.units.x ?? (trace.domain === 'time' ? 's' : 'Hz'),
  });
}

export function formatTraceYValue(value: number, trace: Trace | null): string {
  return formatWithUnit(value, trace?.units.y ?? null);
}

export function formatRefLineValue(refLine: RefLine, selectedTrace: Trace | null, visibleSpan?: number): string {
  if (refLine.type === 'v') {
    return formatTraceXValue(refLine.value, selectedTrace, visibleSpan);
  }
  return formatWithUnit(refLine.value, selectedTrace?.units.y ?? null);
}

export function parseEngineeringInput(text: string, trace: Trace | null, uiPsFactor?: number): number | null {
  const { unit, psFactor } = traceXAxisFormat(trace, uiPsFactor);
  if (psFactor) {
    if (unit === 'UI' && /ui\s*$/i.test(text)) {
      const result = parseEngInput(text, { baseUnit: 'UI' });
      return result.ok ? result.value : null;
    }
    const result = parseAxisValue(text, 'ps');
    return result.ok && Number.isFinite(result.value * psFactor) ? result.value * psFactor : null;
  }
  const baseUnit = trace?.domain === 'time'
    ? 's'
    : trace?.domain === 'frequency'
      ? 'Hz'
      : undefined;
  const result = parseEngInput(text, { baseUnit: unit === 'UI' ? unit : baseUnit });
  return result.ok ? result.value : null;
}
