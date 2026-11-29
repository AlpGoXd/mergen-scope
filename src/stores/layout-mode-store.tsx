import { createContext, useContext, useState } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import type { LayoutSession } from './workspace/workspace-state';
import type { PaneGrid } from '../types/pane-grid';

export type GridSize = Pick<PaneGrid, 'cols' | 'rows'>;

const emptySelection: readonly string[] = [];
const LayoutModeContext = createContext<{
  selection: readonly string[];
  setSelection: Dispatch<SetStateAction<readonly string[]>>;
  preview: GridSize | null;
  setPreview: (size: GridSize | null) => void;
}>({ selection: emptySelection, setSelection: () => {}, preview: null, setPreview: () => {} });

export function LayoutModeProvider({ session, children }: { session: LayoutSession | null; children: ReactNode }) {
  const [current, setCurrent] = useState(session);
  const [selection, setSelection] = useState(emptySelection);
  const [preview, setPreview] = useState<GridSize | null>(null);
  if (current !== session) {
    setCurrent(session);
    setSelection(emptySelection);
    setPreview(null);
  }
  return <LayoutModeContext.Provider value={{ selection, setSelection, preview, setPreview }}>{children}</LayoutModeContext.Provider>;
}

export function useLayoutModeView() {
  return useContext(LayoutModeContext);
}
