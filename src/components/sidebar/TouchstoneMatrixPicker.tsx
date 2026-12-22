import { Fragment, useEffect, useState } from 'react';
import type { MixedModePort, TouchstoneFamily, TouchstoneView } from '../../types/touchstone';
import { PopoverAt, Tooltip } from '../shared/Controls';
import { CloseIcon } from '../shared/Icons';
import type { MatrixTrace } from '../../domain/matrix-add';
import { matrixCellTraces, planMatrixAdd } from '../../domain/matrix-add';
import {
  mixedModeCellCompactLabel,
  mixedModeCellLabel,
  mixedModePortLabel,
} from '../../domain/touchstone/mixed-mode';

type MixedModeBlock = 'ALL' | 'DD' | 'DC' | 'CD' | 'CC' | 'SE';

export interface TouchstoneMatrixPickerProps {
  portCount: number;
  family: TouchstoneFamily;
  mixedModePorts?: readonly MixedModePort[];
  onToggle: (row: number, col: number, view: TouchstoneView) => void;
  view: TouchstoneView;
  disabledReason?: (row: number, col: number) => string | undefined;
  traces?: readonly MatrixTrace[];
  targetPaneId?: string;
  targetPaneType?: string;
  targetPaneTitle?: string;
  paneTitle?: (id: string) => string;
}

export function TouchstoneMatrixPicker({
  portCount,
  family,
  mixedModePorts,
  onToggle,
  view,
  disabledReason,
  traces = [],
  targetPaneId = 'pane-1',
  targetPaneType = 'cartesian',
  targetPaneTitle = 'Pane 1',
  paneTitle = id => id,
}: TouchstoneMatrixPickerProps) {
  const [row, setRow] = useState(1);
  const [col, setCol] = useState(1);
  const [gridAnchor, setGridAnchor] = useState<HTMLElement | null>(null);
  const isMixed = family === 'MM' && Boolean(mixedModePorts && mixedModePorts.length === portCount);
  const defaultBlock: MixedModeBlock = portCount <= 4 ? 'ALL' : 'DD';
  const [block, setBlock] = useState<MixedModeBlock>(defaultBlock);

  useEffect(() => {
    setBlock(portCount <= 4 ? 'ALL' : 'DD');
  }, [portCount, isMixed]);

  const hasDiff = isMixed && Boolean(mixedModePorts?.some(p => p.kind === 'D'));
  const hasSe = isMixed && Boolean(mixedModePorts?.some(p => p.kind === 'S'));

  const fullCellLabel = (r0: number, c0: number): string => {
    if (isMixed && mixedModePorts) {
      const rp = mixedModePorts[r0];
      const cp = mixedModePorts[c0];
      if (rp && cp) return mixedModeCellLabel(rp, cp);
    }
    return `${family}${r0 + 1}${portCount >= 10 ? ',' : ''}${c0 + 1}`;
  };

  const displayCellLabel = (r0: number, c0: number, colCount: number): string => {
    if (isMixed && mixedModePorts) {
      const rp = mixedModePorts[r0];
      const cp = mixedModePorts[c0];
      if (rp && cp) {
        return colCount > 4 ? mixedModeCellCompactLabel(rp, cp) : mixedModeCellLabel(rp, cp);
      }
    }
    return `${family}${r0 + 1}${portCount >= 10 ? ',' : ''}${c0 + 1}`;
  };

  const axisLabel = (idx: number): string => {
    if (isMixed && mixedModePorts) {
      const p = mixedModePorts[idx];
      if (p) return mixedModePortLabel(p);
    }
    return String(idx + 1);
  };

  const allIndices = Array.from({ length: portCount }, (_, i) => i);
  const indicesForKind = (kind: 'D' | 'C' | 'S'): number[] =>
    isMixed && mixedModePorts
      ? allIndices.filter(i => mixedModePorts[i]?.kind === kind)
      : allIndices;

  const visibleRowIndices = !isMixed || block === 'ALL'
    ? allIndices
    : block === 'DD' || block === 'DC'
      ? indicesForKind('D')
      : block === 'CD' || block === 'CC'
        ? indicesForKind('C')
        : indicesForKind('S');

  const visibleColIndices = !isMixed || block === 'ALL'
    ? allIndices
    : block === 'DD' || block === 'CD'
      ? indicesForKind('D')
      : block === 'DC' || block === 'CC'
        ? indicesForKind('C')
        : indicesForKind('S');

  const renderGrid = (rowIndices: readonly number[], colIndices: readonly number[], forceMinWidth = false) => {
    const colCount = colIndices.length;
    const axisWidth = isMixed ? '18px' : '14px';
    return (
      <div
        data-matrix
        className="lp-grid"
        role="grid"
        aria-label="Parameters"
        style={{
          gridTemplateColumns: `${axisWidth} repeat(${colCount}, minmax(0, 1fr))`,
          minWidth: forceMinWidth && colCount > 8 ? colCount * 38 : undefined,
        }}
      >
        <span />
        {colIndices.map((c, ci) => (
          <span key={`c${c}`} className={`lp-grid__index${isMixed && block === 'ALL' && ci > 0 && mixedModePorts?.[c]?.kind !== mixedModePorts?.[colIndices[ci - 1] ?? -1]?.kind ? ' is-mm-col-split' : ''}`}>
            {axisLabel(c)}
          </span>
        ))}
        {rowIndices.map((r, ri) => {
          const rowSplit = isMixed && block === 'ALL' && ri > 0 && mixedModePorts?.[r]?.kind !== mixedModePorts?.[rowIndices[ri - 1] ?? -1]?.kind;
          return (
            <Fragment key={r}>
              <span className={`lp-grid__index${rowSplit ? ' is-mm-row-split' : ''}`}>{axisLabel(r)}</span>
              {colIndices.map((c, ci) => {
                const colSplit = isMixed && block === 'ALL' && ci > 0 && mixedModePorts?.[c]?.kind !== mixedModePorts?.[colIndices[ci - 1] ?? -1]?.kind;
                const key = `${r + 1}:${c + 1}`;
                const reason = disabledReason?.(r, c);
                const cell = matrixCellTraces(traces, family, r, c);
                const plan = planMatrixAdd({ family, row: r, col: c, view, targetPaneId, targetPaneType, traces });
                const cellCode = fullCellLabel(r, c);
                const name = `${cellCode} · ${view}`;
                const action = plan.kind === 'duplicate' ? `${name} is already in ${targetPaneTitle}: click to show it` : `Add ${name} to ${targetPaneTitle}`;
                const tooltip = [reason ?? action, ...cell.map(item => `${cellCode} · ${item.view} · ${item.paneIds.map(paneTitle).join(', ') || 'Not in a pane'}`)].join('\n');
                return (
                  <Tooltip key={key} text={tooltip}>
                    <button
                      data-testid={`touchstone-cell-${cellCode}`}
                      type="button"
                      role="gridcell"
                      onClick={() => onToggle(r, c, view)}
                      aria-label={action}
                      aria-selected={plan.kind === 'duplicate' || undefined}
                      aria-disabled={!!reason || undefined}
                      disabled={!!reason}
                      title={reason ?? action}
                      onKeyDown={event => {
                        const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowDown' ? colCount : event.key === 'ArrowUp' ? -colCount : 0;
                        if (!delta) return;
                        event.preventDefault();
                        const buttons = Array.from(event.currentTarget.closest('[data-matrix]')?.querySelectorAll<HTMLButtonElement>('button[data-testid]') ?? []);
                        buttons[Math.max(0, Math.min(buttons.length - 1, ri * colCount + ci + delta))]?.focus();
                      }}
                      className={`lp-cell${r === c ? ' is-diag' : ''}${cell.some(item => item.paneIds.length > 0) ? ' is-plotted' : ''}${colCount > 4 ? ' is-small' : ''}${rowSplit ? ' is-mm-row-split' : ''}${colSplit ? ' is-mm-col-split' : ''}`}
                    >
                      {displayCellLabel(r, c, colCount)}
                      {cell.length > 0 && <span className="lp-cell__count">{cell.length}</span>}
                    </button>
                  </Tooltip>
                );
              })}
            </Fragment>
          );
        })}
      </div>
    );
  };

  const blockBar = isMixed && hasDiff && portCount > 4 ? (
    <div className="lp-matrix__line" style={{ marginBottom: 4 }}>
      <span className="lp-matrix__label">Block</span>
      <span className="lp-seg" role="group" aria-label="Mixed-mode block">
        {portCount <= 8 && (
          <button type="button" className="lp-seg__item" aria-pressed={block === 'ALL'} onClick={() => setBlock('ALL')}>All</button>
        )}
        <button type="button" className="lp-seg__item" aria-pressed={block === 'DD'} onClick={() => setBlock('DD')}>SDD</button>
        <button type="button" className="lp-seg__item" aria-pressed={block === 'DC'} onClick={() => setBlock('DC')}>SDC</button>
        <button type="button" className="lp-seg__item" aria-pressed={block === 'CD'} onClick={() => setBlock('CD')}>SCD</button>
        <button type="button" className="lp-seg__item" aria-pressed={block === 'CC'} onClick={() => setBlock('CC')}>SCC</button>
        {hasSe && (
          <button type="button" className="lp-seg__item" aria-pressed={block === 'SE'} onClick={() => setBlock('SE')}>SE</button>
        )}
      </span>
    </div>
  ) : null;

  if (visibleColIndices.length <= 8 && visibleRowIndices.length <= 8) {
    return (
      <>
        {blockBar}
        {renderGrid(visibleRowIndices, visibleColIndices)}
      </>
    );
  }

  const reason = disabledReason?.(row - 1, col - 1);
  return (
    <div style={{ position: 'relative', display: 'grid', gap: 4 }}>
      {blockBar}
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
        <label>Row <input type="number" min={1} max={portCount} value={row} onChange={e => setRow(Math.max(1, Math.min(portCount, Number(e.target.value))))} style={{ width: 48 }} /></label>
        <label>Column <input type="number" min={1} max={portCount} value={col} onChange={e => setCol(Math.max(1, Math.min(portCount, Number(e.target.value))))} style={{ width: 48 }} /></label>
        <button type="button" className="lp-toggle" disabled={!!reason} title={reason} onClick={() => onToggle(row - 1, col - 1, view)}>+ Add</button>
        <button type="button" className="lp-toggle" aria-expanded={gridAnchor !== null} onClick={event => setGridAnchor(gridAnchor ? null : event.currentTarget)}>Grid&#8230;</button>
      </div>
      {gridAnchor && (
        <PopoverAt label="Full parameter grid popup" at={gridAnchor} onClose={() => setGridAnchor(null)}>
          <div role="dialog" aria-label="Full parameter grid" style={{ width: 'min(80vw, 600px)', maxHeight: 400, overflow: 'auto', padding: 8 }}>
            <button type="button" onClick={() => setGridAnchor(null)} aria-label="Close grid"><CloseIcon /></button>
            {renderGrid(allIndices, allIndices, true)}
          </div>
        </PopoverAt>
      )}
    </div>
  );
}
