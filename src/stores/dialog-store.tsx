import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { Dialog, TrustLine } from '../components/shared/Controls';

export interface AskFactGroup {
  readonly title: string;
  readonly rows: readonly { readonly label: string; readonly values: readonly string[]; readonly reviewed?: boolean }[];
}
/**
 * The app's own confirmation dialog, in place of window.confirm / window.prompt: centred, one solid confirm,
 * an optional secondary choice, Esc or Cancel cancels. `ask` resolves with what the user picked.
 */
export interface AskOptions {
  readonly title: string;
  /** What happens, in one or two sentences: say what will be lost. */
  readonly message: string;
  /** Optional list under the message (traces that move, what gets removed). */
  readonly details?: readonly string[];
  /** Whether Mergen Scope reviewed it, under the title: the same mark and words as in the Plugins list. */
  readonly trust?: { readonly reviewed: boolean; readonly text: string };
  /** Label and value rows under the message, in named groups. */
  readonly facts?: readonly AskFactGroup[];
  readonly confirmLabel: string;
  readonly secondaryLabel?: string;
  readonly danger?: boolean;
}
export type AskResult = 'confirm' | 'secondary' | 'cancel';
export type Ask = (options: AskOptions) => Promise<AskResult>;

const DialogContext = createContext<Ask | null>(null);
interface Pending { readonly id: number; readonly options: AskOptions; readonly resolve: (result: AskResult) => void }

export function DialogProvider({ children }: { children: React.ReactNode }) {
  // A queue, so two questions asked back to back are shown one after the other.
  const [queue, setQueue] = useState<readonly Pending[]>([]);
  const nextId = useRef(0);
  const ask = useCallback<Ask>(options => new Promise<AskResult>(resolve => { const id = ++nextId.current; setQueue(current => [...current, { id, options, resolve }]); }), []);
  const current = queue[0];
  const settle = (result: AskResult) => {
    if (!current) return;
    setQueue(items => items.slice(1));
    current.resolve(result);
  };
  const options = current?.options;
  return <DialogContext.Provider value={ask}>
    {children}
    {current && options && <Dialog key={current.id} open title={options.title} confirmLabel={options.confirmLabel} danger={options.danger ?? false}
      onConfirm={() => settle('confirm')} onClose={() => settle('cancel')}
      {...(options.secondaryLabel ? { secondary: { label: options.secondaryLabel, onClick: () => settle('secondary') } } : {})}>
      <div className="app-dialog__body" data-testid="app-dialog-body">
        {options.trust ? <TrustLine reviewed={options.trust.reviewed} className="t-label">{options.trust.text}</TrustLine> : null}
        <p className="t-label">{options.message}</p>
        {options.facts?.map(group => <React.Fragment key={group.title}>
          <h3 className="t-section">{group.title}</h3>
          <dl className="app-dialog__facts t-caption">{group.rows.map(row => <React.Fragment key={row.label}>
            <dt>{row.reviewed === undefined ? row.label : <TrustLine reviewed={row.reviewed}>{row.label}</TrustLine>}</dt>
            {row.values.map(value => <dd key={value}>{value}</dd>)}
          </React.Fragment>)}</dl>
        </React.Fragment>)}
        {options.details?.length ? <ul className="app-dialog__details t-caption">{options.details.map(item => <li key={item}>{item}</li>)}</ul> : null}
      </div>
    </Dialog>}
  </DialogContext.Provider>;
}

/** `ask` from the nearest DialogProvider. Without one (isolated component tests) every question is cancelled. */
export function useAsk(): Ask {
  return useContext(DialogContext) ?? cancelAll;
}
const cancelAll: Ask = () => Promise.resolve('cancel');
