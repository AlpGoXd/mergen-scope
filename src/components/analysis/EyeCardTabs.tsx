import { useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import './eye-card.css';
import type { EyeKeyNumber } from '../../domain/analysis/eye/card-view';
import { CardMsg } from './kit/Analysis';

export type EyeCardTab = 'setup' | 'results' | 'plots';

export function EyeKeyStrip({ numbers }: { numbers: readonly EyeKeyNumber[] }) {
  // The same reason can apply to several numbers: say it once.
  const warnings = [...new Set(numbers.flatMap(number => number.warning ?? []))];
  return <><dl className="an-eye-keys" aria-label="Key numbers">
    {numbers.map(({ label, value, warning }) => <div className="an-eye-keys__cell" key={label} data-warning={warning ? '' : undefined}>
      <dt title={warning}>{warning && <span aria-hidden="true">⚠ </span>}{label}</dt>
      <dd title={warning ?? value}>{value}</dd>
    </div>)}
  </dl>
  {warnings.map(text => <CardMsg key={text} tone="warning" text={text} />)}
  </>;
}

/** Setup, Results and Plots of one Eye card. Only the selected panel renders its content. */
export function EyeCardTabs({ cardId, hasSource, plotCount, setup, results, plots }: {
  cardId: string;
  hasSource: boolean;
  plotCount: number;
  setup: ReactNode;
  results: ReactNode;
  plots: ReactNode;
}) {
  const [tab, setTab] = useState<EyeCardTab>(hasSource ? 'results' : 'setup');
  const buttons = useRef<Partial<Record<EyeCardTab, HTMLButtonElement | null>>>({});
  const tabs: { id: EyeCardTab; label: string; content: ReactNode }[] = [
    { id: 'setup', label: 'Setup', content: setup },
    { id: 'results', label: 'Results', content: results },
    { id: 'plots', label: plotCount > 0 ? `Plots · ${plotCount}` : 'Plots', content: plots },
  ];
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    if (!target) return;
    setTab(target.id);
    buttons.current[target.id]?.focus();
  };
  return <div className="an-eye-tabs">
    <div className="an-eye-tabs__list" role="tablist" aria-label="Eye card sections">
      {tabs.map((item, index) => <button key={item.id} type="button" role="tab" className="an-eye-tabs__tab"
        ref={element => { buttons.current[item.id] = element; }}
        data-testid={`eye-tab-${item.id}`}
        id={`${cardId}-eye-tab-${item.id}`} aria-selected={tab === item.id} aria-controls={`${cardId}-eye-panel-${item.id}`}
        tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)} onKeyDown={event => move(event, index)}>
        {item.label}
      </button>)}
    </div>
    {tabs.map(item => <div key={item.id} role="tabpanel" className="an-eye-tabs__panel" data-panel={item.id} id={`${cardId}-eye-panel-${item.id}`}
      data-testid={`eye-panel-${item.id}`} aria-labelledby={`${cardId}-eye-tab-${item.id}`} hidden={tab !== item.id}>
      {tab === item.id && item.content}
    </div>)}
  </div>;
}
