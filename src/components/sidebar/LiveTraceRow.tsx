import type { InterpolationStrategy } from '../../types/interpolation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import type { Trace } from '../../types/trace';
import type { PaneRenderMode } from '../../types/pane';
import { PaneBadgeFace, TraceRow as KitTrace } from '../left-panel/Rows';
import type { Interp } from '../left-panel/types';
import { Popover } from '../shared/Controls';
import { Menu as KitMenu } from '../left-panel/Menu';
import type { MenuHeading } from '../left-panel/Menu';
import { TraceSymbol } from '../shared/TraceSymbol';
import { useTraceSymbols } from '../../hooks/use-trace-symbols';
import type { ListDropTarget } from '../../hooks/use-list-reorder';
import { useTraceState } from '../../stores/trace-store';
import { useUiState } from '../../stores/ui-store';
import { forcesHollowTraceSymbol } from '../../domain/trace-colors';
import { allocateTraceColors, traceWidth } from '../../domain/trace-palette';
import { cssColorToHex } from '../../domain/color-hue';

export function TraceRow(props: {
  trace: Trace;
  rowKey: string;
  tabIndex: number;
  highlighted: boolean;
  dropTarget?: ListDropTarget;
  onReorderStart?: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  displayName: string;
  editName: string;
  subtitle?: string;
  secondaryOutputLink?: ReactNode;
  child: boolean;
  outputs?: { count: number; folded: boolean; onToggle: () => void };
  isVisible: boolean;
  isSelected: boolean;
  paneIds: string[];
  panes: { id: string; title: string; type: PaneRenderMode; disabledReason?: string }[];
  onNewPane: () => void;
  newPaneDisabledReason?: string;
  onTogglePane: (paneId: string) => void;
  traceColor: string;
  onSelect: () => void;
  onRemove: () => void;
  onRename: (name: string) => void;
  onToggle: () => void;
  onColorChange: (color: string) => void;
  interpolation: InterpolationStrategy;
  sincDisabledReason: string;
  onInterpolationChange: (interpolation: InterpolationStrategy) => void;
  onApplyInterpolation: (interpolation: InterpolationStrategy) => void;
  compact?: boolean;
  removeLabel: string;
}) {
  const { trace, displayName, subtitle, isVisible, isSelected, paneIds, panes, onTogglePane, onNewPane, newPaneDisabledReason, traceColor, onSelect, onRemove, onRename, onToggle, onColorChange, interpolation, sincDisabledReason, onInterpolationChange, onApplyInterpolation, removeLabel } = props;
  const [editing, setEditing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragBlocked = useRef(false);
  const clearDragBlock = useCallback(function clearDragBlock() {
    dragBlocked.current = false;
    window.removeEventListener('pointerup', clearDragBlock, true);
    window.removeEventListener('pointercancel', clearDragBlock, true);
  }, []);
  useEffect(() => clearDragBlock, [clearDragBlock]);
  const startDrag = (event: DragEvent<HTMLDivElement>) => {
    if (editing || dragBlocked.current) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData('application/x-mergen-trace', trace.name);
    props.onReorderStart?.(event);
    event.dataTransfer.setData('text/plain', trace.name);
    event.dataTransfer.effectAllowed = 'copyMove';
    const preview = document.createElement('div');
    preview.className = 'lp-trace-preview';
    preview.setAttribute('aria-hidden', 'true');
    const swatch = document.createElement('span');
    swatch.className = 'lp-swatch';
    swatch.style.background = traceColor;
    const name = document.createElement('span');
    name.className = 'lp-name';
    name.textContent = props.editName;
    preview.append(swatch, name);
    event.currentTarget.append(preview);
    event.dataTransfer.setDragImage(preview, 8, 10);
    requestAnimationFrame(() => preview.remove());
    setDragging(true);
  };
  useEffect(() => { const start = () => { if (isSelected) setEditing(true); }; window.addEventListener('mergen-rename-trace', start); return () => window.removeEventListener('mergen-rename-trace', start); }, [isSelected]);
  const symbol = useTraceSymbols()(trace.id);
  const { allKnownTraces } = useTraceState();
  const { traceHueSlots, huePalette } = useUiState();
  const assignment = allocateTraceColors(allKnownTraces, new Map(Object.entries(traceHueSlots))).get(trace.id);
  const labels: Record<InterpolationStrategy, Interp> = { auto: 'Lin', exact: 'Snap', snap: 'Snap', linear: 'Lin', nearest: 'Near', previous: 'Prev', next: 'Next', cubic: 'Cub', sinc: 'Sinc' };
  const choices: ({ value: InterpolationStrategy; label: string; hint: string } | MenuHeading | 'separator')[] = [
    { value: 'exact', label: 'Snap to samples', hint: 'Only real samples; markers always snap' },
    { value: 'linear', label: 'Linear', hint: 'Straight line between samples' },
    { value: 'cubic', label: 'Cubic spline', hint: 'Smooth curve through samples' },
    { value: 'sinc', label: 'Sinc', hint: 'Band-limited interpolation on uniform samples' },
    'separator',
    { heading: 'Step / nearest' },
    { value: 'nearest', label: 'Nearest', hint: 'Value of the closest sample' },
    { value: 'previous', label: 'Previous', hint: 'Holds the sample to the left' },
    { value: 'next', label: 'Next', hint: 'Holds the sample to the right' },
  ];
  const selectedInterpolation = interpolation === 'snap' ? 'exact' : interpolation === 'auto' ? 'linear' : interpolation;
  const interpControl = (
    <span className="lp-trace__interp" onClick={event => event.stopPropagation()}>
      <Popover label={labels[interpolation]}>
        <KitMenu
          label="Interpolation"
          title="Interpolation"
          checklist
          entries={choices.map(choice => {
            if (choice === 'separator' || 'heading' in choice) return choice;
            return {
              label: choice.label,
              hint: choice.hint,
              checked: selectedInterpolation === choice.value,
              disabledReason: choice.value === 'sinc' ? sincDisabledReason || undefined : undefined,
              onSelect: () => onInterpolationChange(choice.value),
            };
          })}
          footer={<button type="button" className="lp-link" onClick={() => onApplyInterpolation(interpolation)}>Apply to all traces from this file</button>}
        />
      </Popover>
    </span>
  );
  const paneNumbers = panes.flatMap((pane, index) => pane.type !== 'eye' && pane.type !== 'results' && paneIds.includes(pane.id) ? [index + 1] : []);
  const paneLabels = paneNumbers.map(number => `P${number}`);
  const fullList = paneNumbers.length > 1 ? `${paneNumbers.slice(0, -1).join(', ')} and ${paneNumbers.at(-1)}` : paneNumbers[0];
  const paneTooltip = fullList ? `Shown in Pane ${fullList}` : 'Not in a pane: drag onto one, or choose';
  const tooltip = trace.parameters?.['analysisFrozen'] === true ? `${props.editName} · Frozen copy`
    : displayName !== props.editName ? props.editName : undefined;
  const traceName = trace.dn || props.editName;
  const removeName = trace.file && !traceName.toLowerCase().includes(trace.file.toLowerCase())
    ? `${traceName} (from ${trace.file})`
    : traceName;
  const panesControl = <span className="lp-pane-trigger" title="Show in panes" onClick={event => event.stopPropagation()}>
    <Popover label={paneLabels.join(' ') || '—'} title={paneTooltip}>
      <KitMenu label="Show in" title="Show in" style={{ width: 220 }} checklist entries={[
        ...panes.map(pane => ({
          id: pane.id,
          label: `${pane.title} · ${{ cartesian: 'Chart', smith: 'Smith', 'smith-inverted': 'Smith', table: 'Table', polar: 'Polar', eye: 'Eye', results: 'Results' }[pane.type]}`,
          note: pane.disabledReason,
          checked: pane.type !== 'eye' && pane.type !== 'results' && paneIds.includes(pane.id),
          disabledReason: pane.disabledReason,
          noteBelow: true,
          onSelect: () => onTogglePane(pane.id),
        })),
        { id: 'new-pane', label: 'New pane', command: true, disabledReason: newPaneDisabledReason, onSelect: onNewPane },
      ]} />
    </Popover>
    <PaneBadgeFace numbers={paneNumbers} />
  </span>;
  return <div {...props.dropTarget} data-trace-list-row={props.rowKey} data-testid={`trace-row-${trace.name}`}
    className={[dragging && 'is-trace-dragging', props.highlighted && 'lp-output-highlight'].filter(Boolean).join(' ')}
    tabIndex={props.tabIndex} aria-level={props.child ? 2 : 1} aria-expanded={props.outputs ? !props.outputs.folded : undefined}
    onKeyDown={event => { if (event.key === 'F2' && !editing) { event.preventDefault(); event.stopPropagation(); setEditing(true); } }} draggable={!editing} onDragStart={startDrag} onDragEnd={() => { clearDragBlock(); setDragging(false); props.onDragEnd(); }}
    onPointerDown={event => {
      clearDragBlock();
      if (event.target instanceof Element && event.target.closest('input, button')) {
        dragBlocked.current = true;
        window.addEventListener('pointerup', clearDragBlock, { capture: true, once: true });
        window.addEventListener('pointercancel', clearDragBlock, { capture: true, once: true });
      }
    }} title={removeLabel}>
    <KitTrace hue={270} color={traceColor} name={displayName} editName={props.editName} removeName={removeName} subline={subtitle} tooltip={tooltip} secondaryOutputLink={props.secondaryOutputLink} interp={labels[interpolation]} panes={paneNumbers} visible={isVisible} selected={isSelected} created={trace.kind === 'derived'} child={props.child} draggable={!editing} outputs={props.outputs} onVisible={onToggle} onSelect={onSelect} onInterp={() => {}} onPanes={() => {}} onRename={() => setEditing(true)} editingName={editing} onCommitName={value => { setEditing(false); onRename(value); }} onCancelName={() => setEditing(false)} onRemove={onRemove} interpControl={interpControl} panesControl={panesControl}
      swatch={<span className={`lp-swatch lp-color-control${symbol !== null ? ' lp-swatch--symbol' : ''}`} style={symbol === null ? { background: isVisible ? traceColor : 'transparent', border: isVisible ? undefined : `1.5px solid ${traceColor}` } : undefined}>{symbol !== null && <svg width="16" height="12" viewBox="-8 -6 16 12" style={{ overflow: 'visible' }}><line x1="-8" y1="0" x2="8" y2="0" stroke={traceColor} strokeWidth={assignment ? traceWidth(assignment) : 1.5} opacity={isVisible ? 1 : 0.4} /><TraceSymbol kind={symbol} color={traceColor} background="var(--raised)" hollow={forcesHollowTraceSymbol(trace.kind, huePalette)} /></svg>}<input type="color" value={cssColorToHex(traceColor) ?? '#000000'} title="Trace color" onClick={event => event.stopPropagation()} onChange={event => onColorChange(event.target.value)} /></span>} />
  </div>;
}
