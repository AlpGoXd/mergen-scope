import { useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import './eye-card.css';
import type { EyeKeyNumber } from '../../domain/analysis/eye/card-view';

export type EyeCardTab = 'results' | 'setup' | 'traces';

export function EyeKeyStrip({ numbers }: { numbers: readonly EyeKeyNumber[] }) {
  return <dl className="an-eye-keys" aria-label="Key numbers">
    {numbers.map(({ label, value }) => <div className="an-eye-keys__cell" key={label}>
      <dt>{label}</dt>
      <dd title={value}>{value}</dd>
    </div>)}
  </dl>;
}

/** Results, Setup and Traces of one Eye card. The selected tab is not saved; only the selected panel is mounted. */
export function EyeCardTabs({ cardId, hasSource, traceCount, results, setup, traces }: {
  cardId: string;
  hasSource: boolean;
  traceCount: number;
  results: ReactNode;
  setup: ReactNode;
  traces: ReactNode;
}) {
  const [tab, setTab] = useState<EyeCardTab>(hasSource ? 'results' : 'setup');
  const buttons = useRef<Partial<Record<EyeCardTab, HTMLButtonElement | null>>>({});
  const tabs: { id: EyeCardTab; label: string; content: ReactNode }[] = [
    { id: 'results', label: 'Results', content: results },
    { id: 'setup', label: 'Setup', content: setup },
    { id: 'traces', label: `Traces · ${traceCount}`, content: traces },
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
        id={`${cardId}-eye-tab-${item.id}`} aria-selected={tab === item.id} aria-controls={`${cardId}-eye-panel-${item.id}`}
        tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)} onKeyDown={event => move(event, index)}>
        {item.label}
      </button>)}
    </div>
    {tabs.map(item => <div key={item.id} role="tabpanel" className="an-eye-tabs__panel" data-panel={item.id} id={`${cardId}-eye-panel-${item.id}`}
      aria-labelledby={`${cardId}-eye-tab-${item.id}`} hidden={tab !== item.id}>
      {tab === item.id && item.content}
    </div>)}
  </div>;
}
