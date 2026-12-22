// Trigger marks of a connected oscilloscope: a "T" above the plot at time zero and one beside it at the trigger level.
// They stay outside the plot and their lines behind the curves, so they never cover data or a readout.
// Dragging changes the device's setting, so it applies from the next reading.
import { useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { axisValueToPixel, pixelToAxisValue } from '../../domain/chart/plot-coords';
import {
  formatTriggerValue, roundTriggerValue, stepTriggerValue, triggerPercent, triggerTime,
} from '../../domain/trigger-markers';
import type { RecordRange, TriggerSetting } from '../../domain/trigger-markers';
import type { DeviceTrigger } from '../../stores/device-store';
import type { AxisScale } from '../../types/pane';
import type { PlotView } from './LinesLayer';
import './trigger-markers.css';

/** How far the time mark reaches above the plot; its tip touches the plot edge. */
const MARK_DEPTH = 11;

/** A device's trigger settings with what its reading covers in this pane. */
export interface PaneTrigger {
  readonly trigger: DeviceTrigger;
  readonly record: RecordRange;
  readonly yUnits: readonly string[];
}

interface TriggerMarkersProps {
  readonly triggers: readonly PaneTrigger[];
  readonly plotView: PlotView;
  readonly xScale: AxisScale;
  readonly yScale: AxisScale;
}

export function TriggerMarkers({ triggers, plotView, xScale, yScale }: TriggerMarkersProps) {
  return triggers.flatMap(({ trigger, record, yUnits }) => trigger.settings
    .filter((setting) => setting.kind === 'trigger-position' || yUnits.includes(setting.unit))
    .map((setting) => (
      <TriggerMarker key={`${trigger.fileId}-${setting.fieldId}`} setting={setting} deviceName={trigger.deviceName} record={record}
        plotView={plotView} scale={setting.kind === 'trigger-position' ? xScale : yScale} onSet={(value) => trigger.set(setting.fieldId, value)} />
    )));
}

function TriggerMarker({ setting, deviceName, record, plotView, scale, onSet }: {
  readonly setting: TriggerSetting;
  readonly deviceName: string;
  readonly record: RecordRange;
  readonly plotView: PlotView;
  readonly scale: AxisScale;
  readonly onSet: (value: number) => void;
}) {
  const [drag, setDrag] = useState<{ readonly grab: number; readonly value: number } | null>(null);
  const { plot } = plotView;
  const isPosition = setting.kind === 'trigger-position';
  const domain = isPosition ? plotView.x : plotView.y;
  if (!domain) return null;
  const [origin, length] = isPosition ? [plot.left, plot.width] : [plot.top, plot.height];
  const value = drag?.value ?? setting.value;
  const pixel = axisValueToPixel(isPosition ? triggerTime(record, value) : value, origin, length, domain[0], domain[1], !isPosition, scale);
  if (pixel === null) return null;
  const at = Math.max(origin, Math.min(origin + length, pixel));
  const outside = Math.abs(at - pixel) > 0.5;

  const toValue = (px: number): number | null => {
    const axis = pixelToAxisValue(px, origin, length, domain[0], domain[1], !isPosition, scale);
    return axis === null ? null : isPosition ? triggerPercent(record, axis) : axis;
  };
  const dragTo = (px: number): number | null => {
    const next = toValue(px);
    const beside = toValue(px < origin + length / 2 ? px + 1 : px - 1);
    return next === null || beside === null ? null : roundTriggerValue(setting, next, Math.abs(next - beside));
  };
  const pointer = (event: PointerEvent) => isPosition ? event.clientX : event.clientY;
  const stop = () => setDrag(null);

  const text = formatTriggerValue(setting, value);
  const place = isPosition ? { left: at, top: Math.max(0, plot.top - MARK_DEPTH) } : { left: plot.left + plot.width + 1, top: at };
  return (
    <div className={`tg${drag ? ' is-dragged' : ''}`}>
      {outside && !drag ? null : isPosition
        ? <div className="tg-line tg-line--x" data-testid="trigger-position-line" style={{ left: at, top: plot.top, height: plot.height }} />
        : <div className="tg-line tg-line--y" style={{ left: plot.left, top: at, width: plot.width }} />}
      <div
        className={`tg-mark ${isPosition ? 'tg-mark--x' : 'tg-mark--y'}${outside ? ' is-outside' : ''}`}
        data-testid={`${setting.kind}-marker`} style={place}
        role="slider" tabIndex={0} aria-label={`${setting.title}, ${deviceName}`} aria-orientation={isPosition ? 'horizontal' : 'vertical'}
        aria-valuemin={setting.min} aria-valuemax={setting.max} aria-valuenow={value} aria-valuetext={text}
        title={`${setting.title}: ${text}${outside ? ', outside this view' : ''}. Drag to change it from the next reading.`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({ grab: pointer(event) - at, value: setting.value });
        }}
        onPointerMove={(event) => {
          if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const next = dragTo(pointer(event) - drag.grab);
          if (next !== null && next !== drag.value) setDrag({ ...drag, value: next });
        }}
        onPointerUp={() => {
          if (drag && drag.value !== setting.value) onSet(drag.value);
          stop();
        }}
        onPointerCancel={stop}
        onLostPointerCapture={stop}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === 'Escape' && drag) {
            event.stopPropagation();
            stop();
            return;
          }
          const direction = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : null;
          if (direction === null || drag || event.ctrlKey || event.metaKey || event.altKey) return;
          event.preventDefault();
          event.stopPropagation();
          const next = stepTriggerValue(setting, direction, event.shiftKey, domain[1] - domain[0]);
          if (next !== setting.value) onSet(next);
        }}
      >
        <svg width={isPosition ? 14 : 18} height={isPosition ? 13 : 14} aria-hidden="true">
          <path d={isPosition ? 'M1 1h12v6l-6 5l-6-5z' : 'M17 1h-10l-6 6l6 6h10z'} />
          <text x={isPosition ? 7 : 11.5} y={isPosition ? 5.5 : 7.5}>T</text>
        </svg>
        {drag ? <span className={`tg-value${!isPosition || at > origin + length / 2 ? ' tg-value--before' : ''}`}>{text}</span> : null}
      </div>
    </div>
  );
}
