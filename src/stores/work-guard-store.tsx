// Sits above the app's error boundary, so the workspace stays reachable when the tree below it fails.
import { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useOptionalAggregateWorkspace } from './aggregate-workspace-store';
import { createWorkGuard } from './workspace/unsaved-work';
import type { WorkGuard } from './workspace/unsaved-work';

const WorkGuardContext = createContext<WorkGuard | null>(null);

export function useOptionalWorkGuard() {
  return useContext(WorkGuardContext);
}

/** `embed` (the landing page frame) never asks before leaving. */
export function WorkGuardProvider({ embed = false, children }: { embed?: boolean; children: ReactNode }) {
  const [guard] = useState(createWorkGuard);
  useEffect(() => {
    const touch = () => guard.touch();
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (embed || !guard.unsaved()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const inputs = ['pointerdown', 'keydown', 'drop'] as const;
    for (const type of inputs) window.addEventListener(type, touch, true);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      for (const type of inputs) window.removeEventListener(type, touch, true);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [embed, guard]);
  return <WorkGuardContext.Provider value={guard}>{children}</WorkGuardContext.Provider>;
}

/** Must be the first child of the workspace provider: it then sees a state before anything that may fail on it. */
export function WorkGuardRecorder() {
  const guard = useOptionalWorkGuard();
  const state = useOptionalAggregateWorkspace()?.portableState;
  // Written during render on purpose; recording the same state twice changes nothing.
  if (guard && state) guard.record(state);
  useLayoutEffect(() => { if (guard && state) guard.committed = state; }, [guard, state]);
  return null;
}
