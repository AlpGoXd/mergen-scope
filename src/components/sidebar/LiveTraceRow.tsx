import type { InterpolationStrategy } from '../../types/interpolation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import type { Trace } from '../../types/trace';
import type { PaneRenderMode } from '../../types/pane';
import { PaneBadgeFace, TraceRow as KitTrace } from '../left-panel/Rows';
import { Popover, PopoverAt } from '../shared/Controls';
import { Menu as KitMenu } from '../left-panel/Menu';
import { TraceSettings } from './TraceSettings';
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
  subtitleFirst?: boolean;
  onAnalyse: () => void;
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
  const [popup, setPopup] = useState<{ kind: 'settings' | 'menu' | 'panes'; at: HTMLElement | { x: number; y: number } } | null>(null);
  const closePopup = useCallback(() => setPopup(null), []);
  const then = (action: () => void) => () => { closePopup(); action(); };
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
  const paneMenu = <KitMenu label="Show in" title="Show in" style={{ width: 220 }} checklist entries={[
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
      ]} />;
  const panesControl = <span className="lp-pane-trigger" title="Show in panes" onClick={event => event.stopPropagation()}>
    <Popover label={paneLabels.join(' ') || '—'} title={paneTooltip}>
      {paneMenu}
    </Popover>
    <PaneBadgeFace numbers={paneNumbers} />
  </span>;
  const menuControl = <button type="button" className="lp-icon-btn lp-icon-btn--more" aria-label={`Settings of ${traceName}`} title="Trace settings" aria-haspopup="dialog"
    aria-expanded={popup?.kind === 'settings'} onClick={event => { event.stopPropagation(); setPopup(popup ? null : { kind: 'settings', at: event.currentTarget }); }}>⋯</button>;
  return <><div {...props.dropTarget} data-trace-list-row={props.rowKey} data-testid={`trace-row-${trace.name}`}
    className={[dragging && 'is-trace-dragging', props.highlighted && 'lp-output-highlight'].filter(Boolean).join(' ')}
    tabIndex={props.tabIndex} aria-level={props.child ? 2 : 1} aria-expanded={props.outputs ? !props.outputs.folded : undefined}
    onKeyDown={event => { if (event.key === 'F2' && !editing) { event.preventDefault(); event.stopPropagation(); setEditing(true); } }} draggable={!editing} onDragStart={startDrag}
    onContextMenu={event => {
      if (event.target instanceof HTMLInputElement && event.target.type === 'text') return; // the name field keeps the browser's menu
      event.preventDefault();
      onSelect();
      setPopup({ kind: 'menu', at: { x: event.clientX, y: event.clientY } });
    }} onDragEnd={() => { clearDragBlock(); setDragging(false); props.onDragEnd(); }}
    onPointerDown={event => {
      clearDragBlock();
      if (event.target instanceof Element && event.target.closest('input, button')) {
        dragBlocked.current = true;
        window.addEventListener('pointerup', clearDragBlock, { capture: true, once: true });
        window.addEventListener('pointercancel', clearDragBlock, { capture: true, once: true });
      }
    }} title={removeLabel}>
    <KitTrace hue={270} color={traceColor} name={displayName} editName={props.editName} removeName={removeName} subline={subtitle} sublineFirst={props.subtitleFirst} tooltip={tooltip} secondaryOutputLink={props.secondaryOutputLink} panes={paneNumbers} visible={isVisible} selected={isSelected} created={trace.kind === 'derived'} child={props.child} draggable={!editing} outputs={props.outputs} onVisible={onToggle} onSelect={onSelect} onPanes={() => {}} onRename={() => setEditing(true)} editingName={editing} onCommitName={value => { setEditing(false); onRename(value); }} onCancelName={() => setEditing(false)} onRemove={onRemove} menuControl={menuControl} panesControl={panesControl}
      swatch={<span className={`lp-swatch lp-color-control${symbol !== null ? ' lp-swatch--symbol' : ''}`} style={symbol === null ? { background: isVisible ? traceColor : 'transparent', border: isVisible ? undefined : `1.5px solid ${traceColor}` } : undefined}>{symbol !== null && <svg width="16" height="12" viewBox="-8 -6 16 12" style={{ overflow: 'visible' }}><line x1="-8" y1="0" x2="8" y2="0" stroke={traceColor} strokeWidth={assignment ? traceWidth(assignment) : 1.5} opacity={isVisible ? 1 : 0.4} /><TraceSymbol kind={symbol} color={traceColor} background="var(--raised)" hollow={forcesHollowTraceSymbol(trace.kind, huePalette)} /></svg>}<input type="color" value={cssColorToHex(traceColor) ?? '#000000'} title="Trace color" onClick={event => event.stopPropagation()} onChange={event => onColorChange(event.target.value)} /></span>} />
  </div>
  {popup && <PopoverAt label={`${props.editName} ${popup.kind === 'settings' ? 'settings' : 'menu'}`} at={popup.at} onClose={closePopup}>
    {popup.kind === 'settings' ? <TraceSettings name={traceName}
      panes={panes.filter(pane => pane.type !== 'eye' && pane.type !== 'results').map(pane => ({ id: pane.id, name: `P${panes.indexOf(pane) + 1}`, shown: paneIds.includes(pane.id), disabledReason: pane.disabledReason }))}
      onTogglePane={onTogglePane} onNewPane={onNewPane} newPaneDisabledReason={newPaneDisabledReason}
      interpolation={interpolation} sincDisabledReason={sincDisabledReason || undefined} onInterpolation={onInterpolationChange} onApplyToFile={() => onApplyInterpolation(interpolation)}
      color={traceColor} onColor={onColorChange} visible={isVisible} onVisible={onToggle}
      onAnalyse={then(props.onAnalyse)} onRename={then(() => setEditing(true))} onRemove={then(onRemove)} />
      : popup.kind === 'panes' ? paneMenu
      : <div className="context-menu"><KitMenu label="Trace menu" entries={[
        { label: 'Show in…', onSelect: () => setPopup({ kind: 'panes', at: popup.at }) },
        { label: 'Colour, interpolation…', onSelect: () => setPopup({ kind: 'settings', at: popup.at }) },
        { label: 'Analyse…', onSelect: then(props.onAnalyse) },
        { label: 'Rename', aside: 'F2', onSelect: then(() => setEditing(true)) },
        'separator',
        { label: isVisible ? 'Hide' : 'Show', onSelect: then(onToggle) },
        { label: 'Remove', danger: true, onSelect: then(onRemove) },
      ]} /></div>}
  </PopoverAt>}
  </>;
}
