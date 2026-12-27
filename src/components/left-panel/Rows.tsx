// Trace row (C02), marker item (C01) and line row (L1).
import type { CSSProperties, MouseEventHandler, ReactElement, ReactNode } from 'react';
import type { MarkerItemProps, TraceRowProps } from './types';
import { useMiddleEllipsis } from '../../hooks/use-middle-ellipsis';
import { EditableValue } from '../shared/EditableValue';
import { CaretDownIcon, CloseIcon } from '../shared/Icons';
import { splitPaneBadges } from '../../domain/trace-order';
import type { TraceSort } from '../../domain/trace-order';

const hueStyle = (hue: number): CSSProperties => ({ ['--h' as string]: hue }) as CSSProperties;

const SORT_MARK = { up: '\u25b4', down: '\u25be' } as const;

export function TraceColumnsHeader({ sort, onSort }: { sort: TraceSort | null; onSort: (by: TraceSort['by']) => void }): ReactElement {
  const column = (by: TraceSort['by'], label: string) => {
    const active = sort?.by === by;
    const next = !active ? `Sort by ${label.toLowerCase()}` : sort.descending ? 'Back to your own order' : 'Reverse the order';
    return <button type="button" className={`lp-colhead__${by}${active ? ' is-active' : ''}`} title={next}
      aria-label={`Sort by ${label.toLowerCase()}${active ? `, sorted ${sort.descending ? 'down' : 'up'}` : ''}`} aria-pressed={active} onClick={() => onSort(by)}>
      {label}{active && <span aria-hidden="true">{sort.descending ? SORT_MARK.down : SORT_MARK.up}</span>}
    </button>;
  };
  return (
    <div className="lp-colhead lp-trace-grid">
      <span />
      <span />
      {column('name', 'Name')}
      {column('pane', 'Pane')}
      <span />
      <span className="lp-colhead__end" />
    </div>
  );
}

function TraceNameLabel({ name, tooltip = name, onDoubleClick, onRename }: {
  name: string;
  tooltip?: string;
  onDoubleClick?: MouseEventHandler<HTMLSpanElement>;
  onRename?: () => void;
}): ReactElement {
  const [ref, shown] = useMiddleEllipsis(name);
  if (!onRename) return <span ref={ref} className="lp-name" onDoubleClick={onDoubleClick}>{shown}</span>;

  return <span ref={ref} className="lp-name lp-name--editable is-strong" role="button" tabIndex={-1}
    title={`${tooltip} · Click to rename`} onClick={event => { event.stopPropagation(); onRename(); }}>
    <span className="lp-name__text">{shown}</span>
    <svg className="lp-name__pencil" width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M11.5 1.8 14.2 4.5 5.4 13.3 2 14l.7-3.4z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  </span>;
}

export function TraceSecondaryOutputLink({ outputName, count, title, onSelect }: {
  outputName?: string;
  count: number;
  title: string;
  onSelect: () => void;
}): ReactElement {
  const label = outputName === undefined ? `↳ ${count} outputs` : `↳ ƒ ${outputName}`;
  const [ref, shown] = useMiddleEllipsis(outputName ?? '');
  return <button type="button" className="lp-trace__secondary-link" title={title} aria-label={label}
    onClick={event => { event.stopPropagation(); onSelect(); }}>
    {outputName === undefined ? label : <>
      <span className="lp-trace__secondary-full" aria-hidden="true">{label}</span>
      <span className="lp-trace__secondary-label">
        <span>↳ ƒ&nbsp;</span>
        <span className="lp-trace__secondary-name" ref={ref}>{shown}</span>
      </span>
    </>}
  </button>;
}

export function TraceNameCell({ name, icon, label, subtitle, outputs, tooltip, secondaryOutputLink, subtitleFirst = false }: {
  name: string;
  /** The subtitle says more than the name (a network parameter against its file): show it first. */
  subtitleFirst?: boolean;
  icon?: ReactNode;
  label?: ReactNode;
  subtitle?: string;
  outputs?: TraceRowProps['outputs'];
  tooltip?: string;
  secondaryOutputLink?: ReactNode;
}): ReactElement {
  const inlineLink = !subtitle && secondaryOutputLink;
  return <div className={`lp-trace__name${subtitleFirst && subtitle ? ' is-sub-first' : ''}`} title={tooltip}>
    <div className="lp-trace__title" title={tooltip ? undefined : name}>
      {icon}
      <span className="lp-trace__label" data-fit-name={outputs || secondaryOutputLink || subtitle ? name : undefined}>
        {label ?? <TraceNameLabel name={name} />}
      </span>
      {outputs && <button type="button" className="lp-trace__fold" aria-expanded={!outputs.folded}
        aria-label={`${outputs.folded ? 'Unfold' : 'Fold'} ${outputs.count} output${outputs.count === 1 ? '' : 's'}`}
        onClick={event => { event.stopPropagation(); outputs.onToggle(); }}>
        {outputs.folded ? '▸' : '▾'} {outputs.count}
      </button>}
      {inlineLink}
    </div>
    {subtitle && <div className="lp-sub">
      <span className="lp-sub__text" title={tooltip ? undefined : subtitle}>{subtitle}</span>
      {secondaryOutputLink}
    </div>}
  </div>;
}

export function PaneBadgeFace({ numbers }: { numbers: readonly number[] }): ReactElement {
  const { visible, overflow } = splitPaneBadges(numbers, 2);
  return <span className="lp-pane-trigger__face" aria-hidden="true">
    {visible.map(number => <span className="lp-pane" key={number}>P{number}</span>)}
    {overflow.length > 0 && <span className="lp-pane">+{overflow.length}</span>}
    {numbers.length === 0 && <span className="lp-pane lp-pane--none">—</span>}
  </span>;
}

export function TraceRow(p: TraceRowProps): ReactElement {
  const unplaced = p.panes.length === 0;
  const fullName = p.editName ?? p.name;
  const cls = ['lp-trace', p.child ? 'lp-trace--inset' : '', p.selected ? 'is-selected lp-selected' : '', p.visible ? '' : 'is-hidden', unplaced ? 'is-unplaced' : '', p.created ? 'is-created' : ''].join(' ').replace(/\s+/g, ' ').trim();
  return (
    <div className={cls} style={p.color ? ({ ['--trace' as string]: p.color } as CSSProperties) : hueStyle(p.hue)} onClick={p.onSelect} title={p.tooltip ?? p.name}>
      <div className="lp-trace-grid">
        <span className="lp-trace__show">
          {p.draggable && <span className="lp-trace__handle" aria-hidden="true" title="Drag onto a pane" />}
          <input className="lp-trace__check" type="checkbox" checked={p.visible} aria-label={p.visible ? `Hide ${fullName}` : `Show ${fullName}`}
            onClick={(e) => e.stopPropagation()} onChange={(e) => p.onVisible(e.currentTarget.checked)} />
        </span>
        {p.swatch ?? <span className="lp-swatch" aria-hidden="true" />}
        <TraceNameCell name={p.name} tooltip={p.tooltip} subtitle={p.subline} subtitleFirst={p.sublineFirst} outputs={p.outputs} secondaryOutputLink={p.secondaryOutputLink}
          icon={p.created ? <span className="lp-trace__fx" aria-hidden="true">ƒ</span> : undefined}
          label={p.editingName ? <input className="lp-name" aria-label="Trace name" data-testid="trace-name-input" defaultValue={fullName} ref={el => { if (el && document.activeElement !== el) { el.focus(); el.select(); } }} onClick={e => e.stopPropagation()} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.preventDefault(); p.onCancelName?.(); } }} onBlur={e => p.onCommitName?.(e.currentTarget.value)} style={{ minWidth: 0, font: 'inherit' }} /> : p.selected
            ? <TraceNameLabel name={p.name} tooltip={p.tooltip} onRename={p.onRename} />
            : <TraceNameLabel name={p.name} onDoubleClick={e => { e.stopPropagation(); p.onRename(); }} />} />
        {p.panesControl ?? <button type="button" className="lp-panes" aria-haspopup="menu" aria-label={unplaced ? 'Not in a pane' : `Show in: ${p.panes.map(number => `P${number}`).join(', ')}`}
          title={unplaced ? 'Not in a pane: drag onto one, or choose' : `Show in: ${p.panes.map(number => `P${number}`).join(', ')}`}
          onClick={(e) => { e.stopPropagation(); p.onPanes(e.currentTarget); }}>
          <PaneBadgeFace numbers={p.panes} />
        </button>}
        {p.menuControl ?? <span />}
        <button type="button" className="lp-icon-btn" aria-label={`Remove trace ${p.removeName ?? fullName}`} title="Remove trace" onClick={(e) => { e.stopPropagation(); p.onRemove(); }}><CloseIcon /></button>
      </div>
    </div>
  );
}
export function MarkerItem(p: MarkerItemProps): ReactElement {
  const cls = ['lp-marker', p.delta ? 'is-delta' : '', p.selected ? 'is-selected lp-selected' : '', p.related ? 'is-related' : ''].join(' ').replace(/\s+/g, ' ').trim();
  return (
    <div className={cls} style={p.color ? ({ ['--trace' as string]: p.color, ['--tag-bg' as string]: p.color } as CSSProperties) : hueStyle(p.hue)} onClick={p.onSelect}>
      <div className="lp-row">
        <span className={`lp-tag${p.delta ? ' lp-tag--delta' : ''}`}>{p.label}</span>
        <EditableValue className="lp-ev" label={`${p.label} position`} value={p.delta ? `Δ ${p.x}` : p.x} editValue={p.x} onCommit={(text) => p.onX(text.replace(/^Δs*/, ''))} />
        <span className="lp-value">{p.y}</span>
        <button type="button" className="lp-icon-btn" aria-label={`Remove ${p.label}`} title={`Remove ${p.label}`} onClick={(e) => { e.stopPropagation(); p.onRemove(); }}><CloseIcon /></button>
      </div>
      <div className="lp-sub">
        <span className="lp-sub__text">
          {p.delta ? (
            <>
              from{' '}
              {p.referenceControl ?? <button type="button" className="lp-from" style={hueStyle(p.delta.fromHue)} aria-haspopup="menu"
                onClick={(e) => { e.stopPropagation(); p.delta?.onChangeRef(e.currentTarget); }}>{p.delta.from} <CaretDownIcon size={10} /></button>}
              {' · at '}<span className="lp-mono">{p.delta.at}</span>
            </>
          ) : <>{p.traceName}{p.roleControl ? <> {p.roleControl}</> : null}</>}
        </span>
        {p.panes.map((pn) => <span key={pn} className="lp-pane">{pn}</span>)}
        <span>{p.mode === 'snap' ? '● snap' : '≈ interp'}</span>
      </div>
    </div>
  );
}

