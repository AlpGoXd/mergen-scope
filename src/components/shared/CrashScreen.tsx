// The last boundary: the app itself failed. It saves the workspace from the guard, not from the failed tree.
import { useState } from 'react';
import type { ReactNode } from 'react';
import { downloadWorkspaceState } from '../../hooks/use-workspace-v5';
import { useOptionalWorkGuard } from '../../stores/work-guard-store';
import { Btn } from './Btn';
import { ErrorBoundary, errorText } from './ErrorBoundary';

export function RootBoundary({ children }: { children: ReactNode }) {
  return <ErrorBoundary fallback={error => <CrashScreen error={error} />}>{children}</ErrorBoundary>;
}

function CrashScreen({ error }: { error: unknown }) {
  const guard = useOptionalWorkGuard();
  const [result, setResult] = useState('');
  const save = () => {
    let failure: unknown = new Error('no workspace was loaded.');
    // The newest state first; if it cannot be written, the last one that was on screen.
    for (const state of [guard?.current, guard?.committed]) {
      if (!state) continue;
      try {
        downloadWorkspaceState(state);
        guard?.markSaved(state);
        setResult('Workspace saved to your downloads. Reload, then open that file.');
        return;
      } catch (caught) { failure = caught; }
    }
    setResult(`Workspace NOT saved: ${errorText(failure)}`);
  };
  return <div role="alert" data-testid="crash-screen" style={{ minHeight: '100vh', boxSizing: 'border-box', padding: 32, background: 'var(--bg, Canvas)', color: 'var(--text, CanvasText)', fontFamily: 'var(--font-sans, sans-serif)' }}>
    <h1 style={{ fontSize: 'var(--font-title, 1.25rem)' }}>Mergen Scope stopped working</h1>
    <p>{errorText(error)}</p>
    <p>Save the workspace to keep your work, then reload the page.</p>
    <div style={{ display: 'flex', gap: 8 }}>
      <Btn variant="solid" onClick={save}>Save workspace</Btn>
      <Btn onClick={() => window.location.reload()}>Reload</Btn>
    </div>
    <p role="status">{result}</p>
  </div>;
}
