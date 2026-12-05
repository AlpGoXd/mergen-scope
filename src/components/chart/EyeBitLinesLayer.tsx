import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { MouseEvent } from 'react';
import { resolveAnalysisComputePlan } from '../../stores/analysis-cache-store';
import { eyeResultOf, useAnalysisCacheStore } from '../../hooks/use-analysis-cache';
import { useAnalysisContext } from '../../hooks/use-analysis-context';
import { useEyeBitTagMeasure } from '../../hooks/use-eye-bit-tag-measure';
import { eyeCardNames } from '../../domain/analysis/instances';
import { eyeDiagramTool } from '../../domain/analysis/tools/eye-diagram';
import {
  EYE_GRIP_HEIGHT, EYE_GRIP_WIDTH, eyeBitGeometry, eyeBitTagPositions, eyeTraceTimeSpan, foundEyeBitParams, hitEyeBitGrip,
} from '../../domain/analysis/eye/bit-lines';
import type { EyeBitDrag, EyeBitGeometry, EyeBitLines } from '../../domain/analysis/eye/bit-lines';
import { eyeTimingInput } from '../../domain/analysis/eye/card-view';
import { eyeFoldWindow } from '../../domain/analysis/eye/signal';
import type { AnalysisInstance } from '../../types/analysis-instance';
import type { Trace } from '../../types/trace';
import { domainOf, firstScale } from './LinesLayer';
import type { ChartScaleProps } from './LinesLayer';
import './eye-bit-lines.css';

export const EYE_BIT_TAG_ROW_HEIGHT = 18;

interface EyeBitLinesProps extends ChartScaleProps {
  cards: readonly AnalysisInstance[];
  sourceTraces: readonly Trace[];
  hideXTicks: boolean;
  onGripDown: (drag: EyeBitDrag) => boolean;
}

export function EyeBitLinesLayer({ cards, sourceTraces, xAxisMap, offset, hideXTicks, onGripDown }: EyeBitLinesProps) {
  const { inputs, traceById } = useAnalysisContext();
  const store = useAnalysisCacheStore();
  const version = useSyncExternalStore(store.subscribeAll, store.getGlobalVersion, store.getGlobalVersion);
  const spans = useMemo(() => new Map(sourceTraces.map(trace => [trace.id, eyeTraceTimeSpan(trace.data)])), [sourceTraces]);
  const { bitLines, settlePlans } = useMemo(() => {
    void version;
    const names = eyeCardNames(cards);
    const counts = new Map<string, number>();
    for (const { source } of cards) {
      if (source.traceId) counts.set(source.traceId, (counts.get(source.traceId) ?? 0) + 1);
    }
    const settlePlans: ReturnType<typeof resolveAnalysisComputePlan>[] = [];
    const bitLines: EyeBitLines[] = [];
    for (const card of cards) {
      const traceId = card.source.traceId;
      const span = traceId && spans.get(traceId);
      if (!traceId || !span) continue;
      let params: EyeBitLines['params'];
      if (card.params['timing'] === 'manual') {
        const offsetPs = card.params['offsetPs'] ?? eyeDiagramTool.params.offsetPs.defaultValue;
        const bitLengthPs = card.params['bitLengthPs'] ?? eyeDiagramTool.params.bitLengthPs.defaultValue;
        if (typeof offsetPs !== 'number' || typeof bitLengthPs !== 'number') continue;
        params = { timing: 'manual', offsetPs, bitLengthPs };
      } else {
        const plan = resolveAnalysisComputePlan(card, inputs, traceById);
        const read = store.readResult(plan);
        if (read.needsSync) settlePlans.push(plan);
        const found = foundEyeBitParams(eyeResultOf(read.result)?.timing);
        if (!found) continue;
        params = found;
      }
      bitLines.push({
        id: card.id, params, span, xSpanUI: eyeFoldWindow(card.params['uiShown']),
        name: (counts.get(traceId) ?? 0) > 1 ? names.get(card.id) : undefined,
      });
    }
    return { bitLines, settlePlans };
  }, [cards, inputs, traceById, spans, store, version]);

  useEffect(() => {
    for (const plan of settlePlans) store.syncSettle(plan);
  }, [store, settlePlans]);

  const scale = firstScale(xAxisMap);
  const domain = domainOf(scale);
  const plot = offset && offset.width > 0 && offset.height > 0 ? offset : null;
  const showTags = !!(plot && scale?.invert && domain && bitLines.length);
  const { ref: tagProbe, measure: measureTag } = useEyeBitTagMeasure(showTags);
  if (!plot || !scale?.invert || !domain) return null;
  const invert = scale.invert;
  const bottom = plot.top + plot.height;
  const geometry = bitLines.flatMap(card => {
    const lines = eyeBitGeometry(card, domain, plot, scale, invert);
    return lines ? [lines] : [];
  });
  const bandTags = geometry.flatMap(({ card, band }) => band ? [{
    key: card.id,
    x: (band[0] + band[1]) / 2,
    label: [card.name, 'Bit 1', timeTag(card.params.bitLengthPs)].filter(Boolean).join(' · '),
  }] : []);
  const axisTags = [...new Map(geometry.flatMap(({ grips }) => grips.map(({ x, timePs }) => {
    const label = timeTag(timePs);
    const key = `${x}:${label}`;
    return [key, { x, label, key }] as const;
  }))).values()];

  const gripDown = (event: MouseEvent<SVGGElement>) => {
    if (event.button !== 0 || event.ctrlKey) return;
    const rect = event.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (!rect) return;
    const x = event.clientX - rect.left;
    const hit = hitEyeBitGrip(geometry, plot.top, x, event.clientY - rect.top);
    if (!hit || !onGripDown({ card: hit.card, side: hit.grip.side, startClientX: event.clientX, grabOffset: x - hit.grip.x })) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <g pointerEvents="none" data-testid="eye-bit-lines">
      {geometry.map(lines => <BitPair key={lines.card.id} lines={lines} top={plot.top} bottom={bottom} />)}
      {showTags && (
        <foreignObject width={1} height={1} visibility="hidden" aria-hidden="true">
          <span ref={tagProbe} className="ln-edge eye-bit-tag-probe">0123456789</span>
        </foreignObject>
      )}
      {measureTag && <BitTags tags={bandTags} measure={measureTag} plot={plot} top={2} direction={1} />}
      {measureTag && <BitTags tags={axisTags} measure={measureTag} plot={plot}
        top={bottom + (hideXTicks ? -EYE_BIT_TAG_ROW_HEIGHT : 1)} direction={-1} />}
      <g onMouseDown={gripDown} onDoubleClick={event => event.stopPropagation()}>
        {geometry.flatMap(({ card, grips }) => grips.map(({ side, x }) => (
          <rect key={`${card.id}-${side}`} data-testid={`eye-bit-grip-${side}`} className="eye-bit-grip"
            x={x - EYE_GRIP_WIDTH / 2} y={plot.top} width={EYE_GRIP_WIDTH} height={EYE_GRIP_HEIGHT} rx={2}>
            <title>{card.name ?? 'Eye diagram'} · {side === 'left' ? 'Offset' : 'Bit length'}</title>
          </rect>
        )))}
      </g>
    </g>
  );
}

function timeTag(ps: number): string {
  return `${eyeTimingInput(ps).replace('-', '−')} ps`;
}

function BitPair({ lines, top, bottom }: { lines: EyeBitGeometry; top: number; bottom: number }) {
  const { card, band, foldSpan, grips, ticks } = lines;
  const auto = card.params.timing === 'auto';
  return (
    <g data-eye-card={card.id}>
      {band && <rect x={band[0]} y={top} width={band[1] - band[0]} height={bottom - top}
        fill="var(--analysis-tint)" fillOpacity={0.45} />}
      {ticks.length > 0 && <path d={ticks.map(x => `M${x},${top}v4 M${x},${bottom}v-4`).join(' ')}
        stroke="var(--analysis-ink)" strokeOpacity={0.5} fill="none" />}
      {foldSpan && <line data-testid="eye-bit-fold-span" x1={foldSpan[0]} x2={foldSpan[1]} y1={top + 4} y2={top + 4}
        stroke="var(--analysis-ink)" strokeOpacity={0.5} />}
      {grips.map(({ side, x }) => <line key={side} data-testid={`eye-bit-line-${side}`}
        x1={x} x2={x} y1={top} y2={bottom} stroke="var(--analysis-ink)" strokeWidth={auto ? 1 : 1.5} strokeOpacity={auto ? 0.7 : 1} />)}
    </g>
  );
}

function BitTags({ tags, measure, plot, top, direction }: {
  tags: readonly { key: string; x: number; label: string }[];
  measure: (label: string) => number;
  plot: { left: number; width: number };
  top: number;
  direction: 1 | -1;
}) {
  const positions = eyeBitTagPositions(tags.map(tag => ({ x: tag.x, width: measure(tag.label) })), plot);
  return tags.map(({ key, label }, index) => {
    const position = positions[index];
    return position && (
      <foreignObject key={key} x={position.left} y={top + position.row * EYE_BIT_TAG_ROW_HEIGHT * direction}
        width={position.width} height={EYE_BIT_TAG_ROW_HEIGHT - 1}>
        <span className="ln-edge eye-bit-tag">{label}</span>
      </foreignObject>
    );
  });
}
