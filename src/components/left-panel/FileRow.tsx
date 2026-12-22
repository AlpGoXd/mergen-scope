// File card (C03) with the Touchstone matrix (C04) and Info (C05) opening under the row.
import type { ReactElement } from 'react';
import type { FileRowProps, InfoProps, MatrixFamily, MatrixProps, MatrixView } from './types';
import { Tooltip } from '../shared/Controls';
import { LiveMark } from '../shared/LiveMark';
import { CaretDownIcon, CaretUpIcon, CloseIcon } from '../shared/Icons';

const BASE_VIEWS: Record<MatrixFamily, MatrixView[]> = {
  S: ['dB', 'Mag', 'Phase', 'Re', 'Im'],
  MM: ['dB', 'Mag', 'Phase', 'Re', 'Im'],
  Y: ['Mag', 'Phase', 'Re', 'Im'],
  Z: ['Mag', 'Phase', 'Re', 'Im'],
  ABCD: ['Mag', 'Phase', 'Re', 'Im'],
};
const VIEW_HINTS: Partial<Record<MatrixView, string>> = {
  dB: 'Plot magnitude in dB',
  Mag: 'Plot linear magnitude',
  Phase: 'Plot phase in degrees',
  Re: 'Plot the real part',
  Im: 'Plot the imaginary part',
};
const FAMILY_HINTS: Record<MatrixFamily, string> = {
  S: 'Scattering parameters',
  MM: 'Mixed-mode S-parameters (SDD, SDC, SCD, SCC)',
  Y: 'Admittance parameters',
  Z: 'Impedance parameters',
  ABCD: 'Chain (ABCD) parameters',
};
const FAMILIES: MatrixFamily[] = ['S', 'MM', 'Y', 'Z', 'ABCD'];

export function Matrix(p: MatrixProps): ReactElement {
  const views = BASE_VIEWS[p.family];
  const moreAllowed = p.moreViews.some((m) => m.allowed);
  const prefix = p.family === 'ABCD' ? '' : p.family;
  const label = (r: number, c: number): string =>
    p.family === 'ABCD' ? (['A', 'B', 'C', 'D'][(r - 1) * 2 + (c - 1)] ?? '?') : `${prefix}${r}${r >= 10 || c >= 10 ? ',' : ''}${c}`;
  const small = p.ports > 4;
  return (
    <div className="lp-matrix">
      <div className="lp-matrix__line">
        <span className="lp-matrix__label">Family</span>
        <span className="lp-seg" role="group" aria-label="Parameter family">
          {FAMILIES.filter((f) => (f !== 'ABCD' || p.abcdAllowed) && (f !== 'MM' || p.mmAllowed !== false)).map((f) => {
            const notAllS = f !== 'S' && p.allSMeasured === false;
            const seBlocked = f !== 'MM' && p.seAllowed === false;
            const disabled = seBlocked || notAllS;
            const title = notAllS
              ? 'Needs all S-parameters'
              : seBlocked
                ? 'Single-ended conversion unavailable for this mixed-mode order'
                : FAMILY_HINTS[f];
            const button = (
              <button key={f} type="button" className="lp-seg__item" aria-pressed={p.family === f}
                disabled={disabled} title={title}
                onClick={() => p.onFamily(f)}>{f === 'MM' ? 'Mixed' : f}</button>
            );
            return notAllS ? <Tooltip key={f} text="Needs all S-parameters">{button}</Tooltip> : button;
          })}
        </span>
      </div>
      {p.pairsControl}
      <div className="lp-matrix__line">
        <span className="lp-matrix__label">Plot as</span>
        <span className="lp-seg" role="group" aria-label="Plot as" title={p.plotAsDisabled ? 'Smith panes ignore Plot as' : undefined}>
          {views.map((v) => (
            <button key={v} type="button" className="lp-seg__item" title={VIEW_HINTS[v]} aria-pressed={p.view === v} disabled={p.plotAsDisabled} onClick={() => p.onView(v)}>{v}</button>
          ))}
        </span>
        {p.plotAsDisabled ? null : p.moreControl ?? <button type="button" className="lp-toggle" disabled={!moreAllowed}
          title={moreAllowed ? 'VSWR, Return loss, Group delay' : 'S-parameter views only'}
          style={moreAllowed ? undefined : { opacity: 0.6, cursor: 'not-allowed' }}
          aria-pressed={!BASE_VIEWS[p.family].includes(p.view)}
          onClick={(e) => p.onMore(e.currentTarget)}>
          {BASE_VIEWS[p.family].includes(p.view) ? 'More' : p.view} <CaretDownIcon />
        </button>}
      </div>
      {p.quickControl ?? (p.ports >= 3 && p.onQuickPick ? (
        <div className="lp-picks">
          <button type="button" className="lp-chip" onClick={() => p.onQuickPick?.('allSii')}>All Sii</button>
          <button type="button" className="lp-chip" onClick={() => p.onQuickPick?.('allSij')}>All Sij</button>
          <button type="button" className="lp-chip" onClick={() => p.onQuickPick?.('lower')}>Lower ◣</button>
        </div>
      ) : null)}
      {p.grid ?? (p.list ? (
        <div className="lp-list" style={{ paddingLeft: 50 }}>
          <div className="lp-matrix__line">
            <button type="button" className="lp-toggle" onClick={p.list.onAdd}>+ Add</button>
            <span style={{ flex: 1 }} />
            <button type="button" className="lp-link" onClick={p.list.onOpenGrid}>Grid…</button>
          </div>
        </div>
      ) : (
        <div className="lp-grid" role="grid" aria-label="Parameters"
          style={{ gridTemplateColumns: `14px repeat(${p.ports}, minmax(0, 1fr))`, paddingLeft: 36 }}>
          <span />
          {Array.from({ length: p.ports }, (_, c) => <span key={`c${c}`} className="lp-grid__index">{c + 1}</span>)}
          {Array.from({ length: p.ports }, (_, r) => (
            <RowCells key={`r${r}`} row={r + 1} p={p} label={label} small={small} />
          ))}
        </div>
      ))}
    </div>
  );
}

function RowCells({ row, p, label, small }: { row: number; p: MatrixProps; label: (r: number, c: number) => string; small: boolean }): ReactElement {
  return (
    <>
      <span className="lp-grid__index">{row}</span>
      {Array.from({ length: p.ports }, (_, i) => {
        const col = i + 1;
        const cell = p.cells.find((c) => c.row === row && c.col === col);
        return (
          <button key={col} type="button" role="gridcell"
            className={`lp-cell${row === col ? ' is-diag' : ''}${small ? ' is-small' : ''}`}
            title={cell?.title}
            onClick={() => p.onToggleCell(row, col)}>
            {label(row, col)}
          </button>
        );
      })}
    </>
  );
}

export function Info(p: InfoProps): ReactElement {
  return (
    <div className="lp-info">
      <div className="lp-info__head">
        <span className="lp-info__title">Info</span>
        <span className="lp-seg" role="group" aria-label="Info view">
          <button type="button" className="lp-seg__item" aria-pressed={p.mode === 'table'} onClick={() => p.onMode('table')}>Table</button>
          <button type="button" className="lp-seg__item" aria-pressed={p.mode === 'raw'} onClick={() => p.onMode('raw')}>Raw</button>
        </span>
        <span style={{ flex: 1 }} />
        <button type="button" className="lp-link" onClick={p.onCopy}>Copy</button>
        <button type="button" className="lp-icon-btn" aria-label="Close info" onClick={p.onClose}><CloseIcon /></button>
      </div>
      {p.fields.length === 0 ? (
        <span className="lp-empty" style={{ padding: 0 }}>No header fields in this file</span>
      ) : p.mode === 'table' ? (
        <dl className="lp-info__table">
          {p.fields.map((f) => (
            <div key={f.key} style={{ display: 'contents' }}><dt>{f.key}</dt><dd title={f.value}>{f.value}</dd></div>
          ))}
        </dl>
      ) : (
        <pre className="lp-info__raw">{p.raw}</pre>
      )}
    </div>
  );
}

export function FileRow(p: FileRowProps): ReactElement {
  const cls = ['lp-file', p.state === 'traceRemoved' ? 'is-dashed' : '', p.state === 'error' ? 'is-error' : '', p.state === 'parsing' ? 'is-parsing' : '', p.headerOnly ? 'lp-file--header' : ''].join(' ').trim();
  const open = Boolean(p.matrix?.open);
  return (
    <div className={cls}>
      <div className="lp-row" title={p.state === 'error' ? p.errorReason : p.title}>
        {p.format ? <span className="lp-badge">{p.format}</span> : null}
        {p.editingName ? <input className="lp-name" aria-label="File name" defaultValue={p.name} ref={el => { if (el && document.activeElement !== el) { el.focus(); el.select(); } }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.preventDefault(); p.onCancelName?.(); } }} onBlur={e => p.onCommitName?.(e.currentTarget.value)} style={{ minWidth: 0, font: 'inherit' }} /> : <span title={p.title} className={`lp-name${open ? ' is-strong' : ''}`} style={p.state === 'traceRemoved' ? { color: 'var(--text-muted)' } : undefined}>{p.name}</span>}
        {p.liveStatus ? <LiveMark state={p.liveStatus} /> : null}
        {p.state === 'parsing' ? <span className="lp-file__pct">{p.progressPct ?? 0}%</span> : null}
        {p.state === 'error' && p.onFix ? <button type="button" className="lp-file__fix" onClick={p.onFix}>Fix…</button> : null}
        {p.state === 'traceRemoved' && p.onPlot ? <button type="button" className="lp-toggle" style={{ fontWeight: 'var(--fw-semibold)', borderColor: 'var(--border-strong)' }} onClick={p.onPlot}>Plot</button> : null}
        {p.matrix && p.state === 'ready' ? (
          <button type="button" className="lp-toggle" aria-label="Matrix" title={open ? 'Hide the parameter grid' : 'Choose which parameters to plot'} aria-pressed={open} aria-expanded={open} onClick={p.matrix.onToggle}>Matrix {open ? <CaretUpIcon /> : <CaretDownIcon />}</button>
        ) : null}
        {p.columns && p.state === 'ready' ? (
          <button type="button" className="lp-toggle" aria-label={p.columns.label ?? 'Columns'} title={`Choose which ${(p.columns.label ?? 'Columns').toLowerCase()} to plot`} aria-pressed={p.columns.open} aria-expanded={p.columns.open} onClick={p.columns.onToggle}>{p.columns.label ?? 'Columns'} {p.columns.open ? <CaretUpIcon /> : <CaretDownIcon />}</button>
        ) : null}
        {p.state !== 'parsing' && p.state !== 'error' ? (
          p.menuControl ?? <button type="button" className="lp-icon-btn lp-icon-btn--more" aria-label={`More actions for ${p.name}`} aria-haspopup="menu" aria-expanded={Boolean(p.menuOpen)}
            onClick={(e) => p.onMenu(e.currentTarget)}>⋯</button>
        ) : null}
        {p.onRemove ? <button type="button" className="lp-icon-btn" aria-label={`Remove ${p.name}`} title="Remove file" onClick={p.onRemove}><CloseIcon /></button> : null}
      </div>
      {p.state === 'parsing' ? <div className="lp-file__progress" style={{ width: `${p.progressPct ?? 0}%` }} /> : null}
      {open && p.summary ? <div className="lp-file__summary">{p.summary}</div> : null}
      {open && p.matrix?.props ? <Matrix {...p.matrix.props} /> : null}
      {p.columns?.open ? (
        <div className="lp-columns">
          {p.columns.items.map((c) => (
            <label key={c.name} className={c.plotted ? undefined : 'is-off'}>
              <input type="checkbox" checked={c.plotted} onChange={c.onToggle} />
              {c.name}{c.plotted ? '' : ' · not plotted'}
            </label>
          ))}
        </div>
      ) : null}
      {p.info ? <Info {...p.info} /> : null}
    </div>
  );
}
