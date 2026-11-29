import { createContext, useContext, useMemo, useState } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import type { PaneGrid } from '../types/pane-grid';
import { paneXUnits } from '../domain/x-link';
import type { PaneXUnits } from '../domain/x-link';
import { usePaneState } from './pane-store';
import { useTraceState } from './trace-store';
import type { WorkspaceEngine } from './workspace/workspace-engine';

export type GridSize = Pick<PaneGrid, 'cols' | 'rows'>;

const emptySelection: readonly string[] = [];
const emptyLinkSelection: { ids: readonly string[]; anchor: string | null } = { ids: emptySelection, anchor: null };
const LayoutModeContext = createContext<{
  selection: readonly string[];
  setSelection: Dispatch<SetStateAction<readonly string[]>>;
  preview: GridSize | null;
  setPreview: (size: GridSize | null) => void;
  units: PaneXUnits;
  linkIds: readonly string[];
  linkUnit: string | null;
  linkAnchor: string | null;
  toggleLinkPane: (id: string) => void;
  clearLinkSelection: () => void;
  focused: boolean;
  setFocused: Dispatch<SetStateAction<boolean>>;
}>({
  selection: emptySelection, setSelection: () => {}, preview: null, setPreview: () => {},
  units: {}, linkIds: emptySelection, linkUnit: null, linkAnchor: null, toggleLinkPane: () => {}, clearLinkSelection: () => {},
  focused: false, setFocused: () => {},
});

export function LayoutModeProvider({ session, children }: { session: WorkspaceEngine['paneSession']; children: ReactNode }) {
  const [current, setCurrent] = useState(session);
  const [selection, setSelection] = useState(emptySelection);
  const [preview, setPreview] = useState<GridSize | null>(null);
  const [linkSelection, setLinkSelection] = useState(session?.selection ?? emptyLinkSelection);
  const [focused, setFocused] = useState(false);
  const { panes, tracePaneMap } = usePaneState();
  const { allKnownTraces } = useTraceState();
  const units = useMemo(() => paneXUnits(panes, allKnownTraces, tracePaneMap), [panes, allKnownTraces, tracePaneMap]);
  if (current !== session) {
    setCurrent(session);
    setSelection(emptySelection);
    setPreview(null);
    setLinkSelection(session?.selection ?? emptyLinkSelection);
    if (session) setFocused(false);
  }
  const linkUnit = linkSelection.ids.map(id => units[id]).find(Boolean) ?? null;
  // Edit group can preselect existing members with no data so the whole group can be unlinked.
  const linkIds = linkSelection.ids.filter(id => {
    const unit = units[id];
    if (unit) return unit === linkUnit;
    return unit === null && session?.selection?.ids.includes(id) && panes.some(pane => pane.id === id && pane.xLinkGroup);
  });
  const toggleLinkPane = (id: string) => {
    const unit = units[id];
    const picked = linkIds.includes(id);
    if (session?.kind !== 'link-x' || (!picked && (!unit || (linkIds.length > 0 && unit !== linkUnit)))) return;
    const ids = picked ? linkIds.filter(item => item !== id) : [...linkIds, id];
    setLinkSelection({ ids, anchor: id });
  };
  return <LayoutModeContext.Provider value={{
    selection, setSelection, preview, setPreview, units, linkIds, linkUnit, linkAnchor: linkSelection.anchor,
    toggleLinkPane, clearLinkSelection: () => setLinkSelection(emptyLinkSelection), focused, setFocused,
  }}>{children}</LayoutModeContext.Provider>;
}

export function useLayoutModeView() {
  return useContext(LayoutModeContext);
}
