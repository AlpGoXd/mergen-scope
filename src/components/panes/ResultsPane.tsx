import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { ResultsPaneView } from '../../domain/analysis/results-pane-view';
import { Btn } from '../shared/Btn';
import { PopoverAt } from '../shared/Controls';
import { PaneTypeIcon } from './pane-type-icons';
import './pane-results.css';

export interface MeasureCardChoice {
  readonly id: string;
  readonly title: string;
  readonly source: string;
}

export interface ResultsCardListboxProps {
  readonly label: string;
  readonly cards: readonly MeasureCardChoice[];
  readonly onPick: (instanceId: string) => void;
  readonly onCancel?: () => void;
}

/** Keyboard-navigable listbox of Measure cards (shared by SPEC 4.3 picker and 6.3 "Show another card"). */
export function ResultsCardListbox({ label, cards, onPick, onCancel }: ResultsCardListboxProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.focus({ preventScroll: true });
  }, []);

  const clamped = cards.length === 0 ? -1 : Math.min(activeIndex, cards.length - 1);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel?.();
      return;
    }
    if (cards.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(prev => (prev + 1) % cards.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(prev => (prev - 1 + cards.length) % cards.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(cards.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const chosen = cards[clamped];
      if (chosen) onPick(chosen.id);
    }
  };

  if (cards.length === 0) {
    return (
      <div className="rp-card-list" role="listbox" aria-label={label} tabIndex={0} ref={listRef} onKeyDown={onKeyDown}>
        <div className="t-caption" style={{ padding: '6px 8px', color: 'var(--text-muted)' }}>
          Add a Measure analysis first
        </div>
      </div>
    );
  }

  return (
    <div
      className="rp-card-list"
      role="listbox"
      aria-label={label}
      aria-activedescendant={clamped >= 0 ? `rp-card-opt-${cards[clamped]?.id}` : undefined}
      tabIndex={0}
      ref={listRef}
      onKeyDown={onKeyDown}
    >
      {cards.map((card, index) => (
        <button
          key={card.id}
          id={`rp-card-opt-${card.id}`}
          type="button"
          role="option"
          aria-selected={index === clamped}
          className={`rp-card-option${index === clamped ? ' is-active' : ''}`}
          onMouseEnter={() => setActiveIndex(index)}
          onClick={() => onPick(card.id)}
        >
          <span className="rp-card-option__title">{card.title}</span>
          <span className="rp-card-option__source">{card.source}</span>
        </button>
      ))}
    </div>
  );
}

export interface ResultsPaneProps {
  readonly paneId: string;
  readonly view: ResultsPaneView | null;
  readonly sourceCaption: string;
  readonly removedTitle?: string;
  readonly canUndoRemoval?: boolean;
  readonly onUndoRemoval?: () => void;
  readonly otherCards?: readonly MeasureCardChoice[];
  readonly onPickCard?: (instanceId: string) => void;
  readonly onCopyShortcut?: () => void;
  readonly forceNarrow?: boolean;
}

const NARROW_WIDTH_PX = 220;

export function ResultsPane({
  paneId,
  view,
  sourceCaption,
  removedTitle,
  canUndoRemoval = false,
  onUndoRemoval,
  otherCards = [],
  onPickCard,
  onCopyShortcut,
  forceNarrow,
}: ResultsPaneProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    if (el.clientWidth > 0) setMeasuredWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const entry = entries.find(item => item.target === el) ?? entries[0];
      if (!entry) return;
      setMeasuredWidth(entry.contentRect.width || el.clientWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const narrow = forceNarrow ?? (measuredWidth > 0 && measuredWidth < NARROW_WIDTH_PX);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'c' && onCopyShortcut) {
      const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
      if (!selection) {
        event.preventDefault();
        event.stopPropagation();
        onCopyShortcut();
      }
    }
  };

  if (!view) {
    const title = removedTitle || 'Removed card';
    return (
      <div
        ref={rootRef}
        className="rp-root"
        data-testid={`results-pane-${paneId}`}
        data-narrow={narrow ? 'true' : undefined}
        tabIndex={0}
      >
        <div className="rp-removed" data-testid={`results-removed-${paneId}`}>
          <PaneTypeIcon name="results" size={26} />
          <div className="rp-removed__title">{title} was removed</div>
          <div className="rp-removed__actions">
            {canUndoRemoval && onUndoRemoval && (
              <Btn small variant="solid" onClick={onUndoRemoval}>Undo</Btn>
            )}
            <Btn
              small
              onClick={event => setPickerAnchor(pickerAnchor ? null : event.currentTarget)}
              disabled={otherCards.length === 0}
              title={otherCards.length === 0 ? 'Add a Measure analysis first' : undefined}
            >
              Show another card ▾
            </Btn>
          </div>
          {pickerAnchor && onPickCard && (
            <PopoverAt label="Show another card" at={pickerAnchor} onClose={() => setPickerAnchor(null)}>
              <ResultsCardListbox
                label="Measure analysis cards"
                cards={otherCards}
                onPick={id => {
                  onPickCard(id);
                  setPickerAnchor(null);
                }}
                onCancel={() => setPickerAnchor(null)}
              />
            </PopoverAt>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className="rp-root"
      data-testid={`results-pane-${paneId}`}
      data-narrow={narrow ? 'true' : undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className="rp-scroll">
        {view.rows.length > 0 && (
          <dl className="rp-rows">
            {view.rows.map((row, index) => (
              <div
                key={`${row.label}-${index}`}
                className={`rp-row${row.note ? ' rp-row--has-note' : ''}`}
                data-testid={`results-row-${paneId}-${index}`}
                title={row.title}
              >
                <div className="rp-row__main">
                  <dt className="rp-row__label">{row.label}</dt>
                  <dd className={`rp-row__value${row.placeholder ? ' is-placeholder' : ''}`} style={{ margin: 0 }}>
                    {row.value}
                  </dd>
                </div>
                {row.note && <div className="rp-row__note">{row.note}</div>}
              </div>
            ))}
          </dl>
        )}

        {view.table && view.table.rows.length > 0 && (
          <div className="rp-table-wrap">
            <table className="rp-table">
              <thead>
                <tr>
                  {view.table.columns.map(col => (
                    <th key={col.id} className={col.align === 'right' ? 'is-right' : undefined}>{col.title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {view.table.rows.map((cells, rowIndex) => (
                  <tr key={rowIndex} data-testid={`results-row-${paneId}-${view.rows.length + rowIndex}`}>
                    {cells.map((cell, colIndex) => (
                      <td
                        key={colIndex}
                        className={view.table?.columns[colIndex]?.align === 'right' ? 'is-right' : undefined}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {view.message && <div className="rp-message" role="status">{view.message}</div>}
        {view.warnings?.map(text => <div key={text} className="rp-warning" role="status">{text}</div>)}
        {view.facts && <div className="rp-facts">{view.facts}</div>}
        {view.capNote && <div className="rp-facts">{view.capNote}</div>}
      </div>

      <div className="rp-caption">
        <span className="rp-caption__source" title={sourceCaption}>{sourceCaption}</span>
        <span aria-hidden="true">·</span>
        <span className="rp-caption__follows">follows the card</span>
      </div>
    </div>
  );
}
