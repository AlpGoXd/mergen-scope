import { createContext, useCallback, useContext, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { PaneView } from './ref-line-store';

export interface PaneViewStore {
  get: (paneId: string) => PaneView | null;
  getAll: () => Readonly<Record<string, PaneView>>;
  subscribe: (listener: () => void) => () => void;
  subscribePane: (paneId: string, listener: () => void) => () => void;
  publish: (paneId: string, view: PaneView | null) => void;
}

function sameRange(
  a: readonly [number, number] | null | undefined,
  b: readonly [number, number] | null | undefined,
): boolean {
  return (a ?? null) === (b ?? null) || (!!a && !!b && a[0] === b[0] && a[1] === b[1]);
}

function sameView(a: PaneView | null | undefined, b: PaneView | null | undefined): boolean {
  return (a ?? null) === (b ?? null) || (!!a && !!b && sameRange(a.x, b.x) && sameRange(a.y, b.y));
}

const emptyViews: Readonly<Record<string, PaneView>> = {};
const emptyStore: PaneViewStore = {
  get: () => null,
  getAll: () => emptyViews,
  subscribe: () => () => {},
  subscribePane: () => () => {},
  publish: () => {},
};

const PaneViewContext = createContext<PaneViewStore | null>(null);

export function PaneViewProvider({ children }: { children: ReactNode }) {
  const store = useRef<PaneViewStore | null>(null);
  if (!store.current) {
    let views: Record<string, PaneView> = {};
    const listeners = new Set<() => void>();
    const paneListeners = new Map<string, Set<() => void>>();

    store.current = {
      get: (paneId) => views[paneId] ?? null,
      getAll: () => views,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      subscribePane: (paneId, listener) => {
        let set = paneListeners.get(paneId);
        if (!set) {
          set = new Set<() => void>();
          paneListeners.set(paneId, set);
        }
        set.add(listener);
        return () => {
          set.delete(listener);
          if (set.size === 0) paneListeners.delete(paneId);
        };
      },
      publish: (paneId, view) => {
        const prev = views[paneId];
        if (view === null) {
          if (!prev) return;
          const { [paneId]: _removed, ...rest } = views;
          views = rest;
        } else {
          if (prev && sameView(prev, view)) return;
          views = { ...views, [paneId]: view };
        }
        paneListeners.get(paneId)?.forEach(listener => listener());
        listeners.forEach(listener => listener());
      },
    };
  }
  return <PaneViewContext.Provider value={store.current}>{children}</PaneViewContext.Provider>;
}

export function useOptionalPaneViewStore(): PaneViewStore | null {
  return useContext(PaneViewContext);
}

export function usePaneViewPublisher(): (paneId: string, view: PaneView | null) => void {
  return (useContext(PaneViewContext) ?? emptyStore).publish;
}

export function usePaneView(paneId: string): PaneView | null {
  const store = useContext(PaneViewContext) ?? emptyStore;
  const subscribe = useCallback((listener: () => void) => store.subscribePane(paneId, listener), [store, paneId]);
  const get = useCallback(() => store.get(paneId), [store, paneId]);
  return useSyncExternalStore(subscribe, get, () => null);
}

export function usePaneViews(): Readonly<Record<string, PaneView>> {
  const store = useContext(PaneViewContext) ?? emptyStore;
  return useSyncExternalStore(store.subscribe, store.getAll, () => emptyViews);
}
