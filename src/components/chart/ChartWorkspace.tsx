import { useMemo, useRef } from 'react';
import { useFileDispatch, useFileState } from '../../stores/file-store';
import { usePaneState } from '../../stores/pane-store';
import { showPaneWarningBanner, useUiDispatch, useUiState } from '../../stores/ui-store';
import { Btn } from '../shared/Btn';
import { MessageBar } from '../shared/Controls';
import { PaneLayoutGrid } from './PaneLayoutGrid';
import { usePaneImageExport } from './export/export-context';

/**
 * ChartWorkspace component for rendering multiple stacked chart panes.
 * Ported from legacy in app-shell-components.js.
 */
export function ChartWorkspace() {
  const { panes } = usePaneState();
  const { paneAssignmentWarning } = useUiState();
  const { importErrors } = useFileState();
  const uiDispatch = useUiDispatch();
  const fileDispatch = useFileDispatch();
  const imageExport = usePaneImageExport();
  const exportNotice = imageExport?.notice ?? null;
  const prevPaneIdsRef = useRef<string[]>([]);
  const paneIds = useMemo(() => {
    const next = panes.map(pane => pane.id);
    const prev = prevPaneIdsRef.current;
    if (prev.length === next.length && prev.every((id, index) => id === next[index])) {
      return prev;
    }
    prevPaneIdsRef.current = next;
    return next;
  }, [panes]);

  return (
    <div style={{
      flex: 1,
      display: 'flex',
      flexDirection: 'column',
      background: 'var(--bg)',
      overflow: 'hidden',
      minHeight: 0
    }}>
      {importErrors.map((error) => (
        <Notice
          key={error.id}
          testId="import-error"
          message={<><strong>Could not import {error.fileName}:</strong> {error.message}</>}
          action={error.wizardFallback ? {
            label: 'Import wizard…',
            run: () => fileDispatch({ type: 'OPEN_IMPORT_ERROR_WIZARD', payload: { id: error.id } }),
          } : undefined}
          onDismiss={() => fileDispatch({ type: 'DISMISS_IMPORT_ERROR', payload: { id: error.id } })}
        />
      ))}
      {paneAssignmentWarning && showPaneWarningBanner(paneAssignmentWarning, paneIds) && (
        <Notice
          message={paneAssignmentWarning.message}
          onDismiss={() => uiDispatch({ type: 'SET', payload: { key: 'paneAssignmentWarning', value: null } })}
        />
      )}
      {exportNotice && imageExport && (
        <Notice
          testId="export-notice"
          message={exportNotice.message}
          action={exportNotice.paneId ? { label: exportNotice.fallback === 'tex' ? 'Download .tex' : 'Download image', run: () => { const { paneId, fallback } = exportNotice; imageExport.dismissNotice(); if (!paneId) return; if (fallback === 'tex') imageExport.downloadLatex(paneId); else imageExport.downloadImage(paneId); } } : undefined}
          onDismiss={imageExport.dismissNotice}
        />
      )}
      <PaneLayoutGrid paneIds={paneIds} />
    </div>
  );
}

function Notice({ message, onDismiss, testId, action }: { message: React.ReactNode; onDismiss: () => void; testId?: string; action?: { label: string; run: () => void } | undefined }) {
  return (
    <div style={{ margin: '10px 10px 0', flexShrink: 0 }}>
      <MessageBar status="warning" role="alert" testId={testId} actions={<>
        {action && <Btn small onClick={action.run}>{action.label}</Btn>}
        <Btn small title="Hide this message" onClick={onDismiss}>Dismiss</Btn>
      </>}>{message}</MessageBar>
    </div>
  );
}
