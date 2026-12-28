import { useCallback, useEffect, useRef, useState } from 'react';
import { TopBar } from './components/layout/TopBar';
import { Sidebar } from './components/layout/Sidebar';
import { ChartWorkspace } from './components/chart/ChartWorkspace';
import { LineCrossingsContext } from './components/analysis/line-crossings-context';
import { useAnalysisDispatch, useAnalysisState } from './stores/analysis-store';
import { RightPanelStack } from './components/layout/RightPanelStack';
import { FooterBar } from './components/layout/FooterBar';
import { ImportWizardModal } from './components/wizard/ImportWizardModal';
import { SpectreImportModal } from './components/spectre/SpectreImportDialog';
import { useKeyboard } from './hooks/use-keyboard';
import { useTheme } from './hooks/use-theme';
import { useUiState } from './stores/ui-store';
import { useUiDispatch } from './stores/ui-store';
import { useDataFileAccept, useFileImport } from './hooks/use-file-import';
import { captureDropTransfer } from './hooks/drop-transfer';
import { useOptionalSpectreImportActions } from './stores/spectre-import-store';
import { usePaneState } from './stores/pane-store';
import { useAggregateWorkspace } from './stores/aggregate-workspace-store';
import { loadDemoRecipeJson } from './demo/demo-loader';
import { DEMO_RECIPES, getDemoRecipe, type DemoId } from './demo/recipes';
import { DemoChooser, type DemoLoadError } from './components/demo/DemoChooser';
import { ExportImageProvider } from './components/chart/export/ExportImageProvider';
import { useShortcut } from './stores/shortcut-store';
import { useWorkspace } from './hooks/use-workspace';
import { useOptionalWorkGuard } from './stores/work-guard-store';
import { DialogBoundary, PartBoundary } from './components/shared/ErrorBoundary';
import { ModeGuide, PresetDialog } from './components/layout/PluginWorkspaceControls';
import { usePluginWorkspaceMode } from './hooks/use-plugin-workspace-mode';
import type { BundledMode } from './plugins/bundled-plugins';
import { MessageBar } from './components/shared/Controls';


function clampLeftPanelWidth(width: number, viewportWidth: number) {
  return Math.max(200, Math.min(width, Math.min(560, viewportWidth * 0.45)));
}

function clampRightPanelWidth(width: number, viewportWidth: number) {
  return Math.max(220, Math.min(width, Math.min(600, viewportWidth * 0.45)));
}

/**
 * Main application shell.
 * Store providers are mounted in main.tsx.
 */
export function App({ bundledMode, bundledModeError }: { bundledMode?: BundledMode; bundledModeError?: string } = {}) {
  // Activate global keyboard shortcuts
  useKeyboard();

  // Activate theme and color tokens
  useTheme();
  const {
    theme,
    paneAssignmentWarning,
    showSidebar,
    showRightPanel,
  } = useUiState();
  const uiDispatch = useUiDispatch();
  const analysisDispatch = useAnalysisDispatch();
  const { analyses } = useAnalysisState();
  const importFiles = useFileImport();
  const guard = useOptionalWorkGuard();
  const spectreActions = useOptionalSpectreImportActions();
  const { state: workspaceState, dispatch: workspaceDispatch, layoutSession, linkSession } = useAggregateWorkspace();
  const modeControls = usePluginWorkspaceMode(bundledMode);
  const mode = modeControls.active?.choice.mode;
  const modeOnly = !!mode && bundledMode?.fullWorkspace === false;
  const startupError = bundledModeError ?? (modeControls.startupError ? 'The bundled mode could not start. Full workspace is open.' : undefined);
  const modeSidebar = mode ? modeControls.deviceSidebarOpen ?? mode.show.sidebar : undefined;
  const visibleSidebar = modeSidebar ?? showSidebar;
  const visibleRightPanel = mode?.show.rightPanel ?? showRightPanel;
  const workspaceStateRef = useRef(workspaceState);
  workspaceStateRef.current = workspaceState;
  const [showDemoChooser, setShowDemoChooser] = useState(false);
  const [loadingDemoId, setLoadingDemoId] = useState<DemoId | null>(null);
  const [demoLoadError, setDemoLoadError] = useState<DemoLoadError | null>(null);
  const prevFileCountRef = useRef(workspaceState.files.files.length);

  useEffect(() => {
    const count = workspaceState.files.files.length;
    if (count > 0 && prevFileCountRef.current === 0 && showDemoChooser) {
      setShowDemoChooser(false);
      setDemoLoadError(null);
    }
    prevFileCountRef.current = count;
  }, [workspaceState.files.files.length, showDemoChooser]);

  const loadDemo = useCallback(async (id: DemoId, fromChooser = false) => {
    setLoadingDemoId(id);
    setDemoLoadError(null);
    const beforeRevision = workspaceStateRef.current.revision;
    try {
      const text = await loadDemoRecipeJson(id);
      const demo = new File([text], `${id}-demo.json`, { type: 'application/json' });
      guard?.expectDemo(demo);
      await importFiles([demo], undefined, true);
      if (workspaceStateRef.current.revision !== beforeRevision) {
        setShowDemoChooser(false);
        const recipe = getDemoRecipe(id);
        if (recipe?.openAnalysisPanel !== false) {
          uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
        }
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (fromChooser) {
        setDemoLoadError({ id, message: reason });
      } else {
        workspaceDispatch({
          slice: 'files',
          action: {
            type: 'REPORT_IMPORT_ERROR',
            payload: { fileName: 'Demo', message: `The demo could not be loaded. ${reason}` },
          },
        });
      }
    } finally {
      setLoadingDemoId(null);
    }
  }, [guard, importFiles, uiDispatch, workspaceDispatch]);
  // ?embed=1: the landing page frames the app. Read once; it hides the side panels, toasts and Help.
  const [embed] = useState(() => !bundledMode && !bundledModeError
    && typeof window !== 'undefined' && new URL(window.location.href).searchParams.get('embed') === '1');
  useEffect(() => {
    if (!embed) return;
    document.documentElement.classList.add('app-embed');
    return () => document.documentElement.classList.remove('app-embed');
  }, [embed]);
  useEffect(() => {
    const url = new URL(window.location.href);
    const demoParam = url.searchParams.get('demo');
    if (demoParam === null) return;
    url.searchParams.delete('demo');
    window.history.replaceState(window.history.state, '', url.href);
    if (demoParam === '1') {
      if (embed) {
        void loadDemo('vna', false);
      } else {
        setShowDemoChooser(true);
      }
      return;
    }
    const recipe = getDemoRecipe(demoParam);
    if (recipe) {
      void loadDemo(recipe.id, false);
    } else if (embed) {
      void loadDemo('vna', false);
    } else {
      setShowDemoChooser(true);
    }
  }, [embed, loadDemo]);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const sidebarFileInput = useRef<HTMLInputElement>(null);
  const folderFileInput = useRef<HTMLInputElement>(null);
  const setFolderInputRef = useCallback((el: HTMLInputElement | null) => {
    folderFileInput.current = el;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      (el as HTMLInputElement & { webkitdirectory?: boolean }).webkitdirectory = true;
    }
  }, []);
  const { downloadWorkspace } = useWorkspace();
  // In embed mode these actions have no button; the handler still takes the key so the browser does not act on it.
  useShortcut('open', () => { if (!embed) sidebarFileInput.current?.click(); });
  useShortcut('save', () => { if (!embed) downloadWorkspace(); });
  const { activePaneId } = usePaneState();

  const lastActivePaneIdRef = useRef(activePaneId);

  useEffect(() => {
    if (lastActivePaneIdRef.current !== activePaneId && paneAssignmentWarning) {
      uiDispatch({ type: 'SET', payload: { key: 'paneAssignmentWarning', value: null } });
    }
    lastActivePaneIdRef.current = activePaneId;
  }, [activePaneId, paneAssignmentWarning, uiDispatch]);

  const [leftPanelWidth, setLeftPanelWidth] = useState(() => clampLeftPanelWidth(300, typeof window === 'undefined' ? 1440 : window.innerWidth));
  const [rightPanelWidth, setRightPanelWidth] = useState(() => clampRightPanelWidth(280, typeof window === 'undefined' ? 1440 : window.innerWidth));
  const resizingSideRef = useRef<'left' | 'right' | null>(null);

  useEffect(() => {
    const handleResize = () => {
      setLeftPanelWidth((current) => clampLeftPanelWidth(current, window.innerWidth));
      setRightPanelWidth((current) => clampRightPanelWidth(current, window.innerWidth));
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const handlePointerMove = (event: MouseEvent) => {
      if (resizingSideRef.current === 'left') {
        setLeftPanelWidth(clampLeftPanelWidth(event.clientX, window.innerWidth));
      } else if (resizingSideRef.current === 'right') {
        setRightPanelWidth(clampRightPanelWidth(window.innerWidth - event.clientX, window.innerWidth));
      }
    };

    const handlePointerUp = () => {
      resizingSideRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    window.addEventListener('mousemove', handlePointerMove);
    window.addEventListener('mouseup', handlePointerUp);
    return () => {
      window.removeEventListener('mousemove', handlePointerMove);
      window.removeEventListener('mouseup', handlePointerUp);
    };
  }, []);

  const startResize = useCallback((side: 'left' | 'right') => (event: React.MouseEvent) => {
    event.preventDefault();
    resizingSideRef.current = side;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => { e.preventDefault(); }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const captured = captureDropTransfer(e.dataTransfer);
    if (captured.files.length > 0 || captured.directories.length > 0) {
      // The left panel only opens a file; a pane or the rest of the window plots it too.
      const onLeftPanel = e.target instanceof Element && e.target.closest('.lp') !== null;
      void importFiles(captured.files, onLeftPanel || mode ? null : undefined, false, false, captured.directories);
    }
  }, [importFiles, mode]);

  // A line's List... adds its "V1 crossings" card (or shows the existing one) and opens the right panel.
  const listCrossings = (lineId: number) => {
    uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
    const existing = analyses.find(item => item.toolId === 'line-crossings' && item.source.lineId === lineId);
    if (existing) { if (existing.collapsed) analysisDispatch({ type: 'SET_ANALYSIS_COLLAPSED', payload: { id: existing.id, collapsed: false } }); return; }
    analysisDispatch({ type: 'ADD_ANALYSIS', payload: { toolId: 'line-crossings', source: { traceId: null, lineId } } });
  };

  return (
    <div
      data-testid="app-root"
      className={`app-root theme-${theme}`}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        width: '100vw',
        overflow: 'hidden',
        background: 'var(--bg)',
        color: 'var(--text)',
        fontFamily: 'var(--font-sans)'
      }}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <ExportImageProvider shortcutsOff={embed}>
      <PartBoundary what="The toolbar" style={{ flexShrink: 0 }}>
        <TopBar embed={embed} onOpen={() => sidebarFileInput.current?.click()}
          modeTools={mode?.show.toolbar} onFullWorkspace={mode && !modeOnly ? modeControls.leave : undefined}
          modeSidebarOpen={modeSidebar} modeSidebarDeclared={mode?.show.sidebar} onModeSidebar={mode && modeControls.setDeviceSidebarOpen}
          modeMenu={modeControls.choices.map(choice => ({
            label: choice.mode ? `Enter ${choice.mode.name}` : `Apply ${choice.preset.name}`,
            onSelect: () => modeControls.open(choice),
          }))} />
      </PartBoundary>
      {startupError && <MessageBar status="warning">{startupError}</MessageBar>}
      {mode && <PartBoundary what="The mode guide"><ModeGuide controls={modeControls} /></PartBoundary>}

      <LineCrossingsContext.Provider value={{ listCrossings }}>
      <div ref={workspaceRef} style={{ position: 'relative', flex: 1, display: 'flex', overflow: 'hidden', minWidth: 0 }}>
        {/* Always mounted (renders nothing when hidden): it owns the Touchstone trace reconciliation. */}
        <OpenFileInput inputRef={sidebarFileInput} onFiles={files => void importFiles(files, mode ? null : undefined)} />
        <input data-testid="app-open-folder-input" ref={setFolderInputRef} type="file" multiple hidden onChange={event => { if (event.target.files?.length && spectreActions) void spectreActions.openSpectreFolderInput(event.target.files); event.target.value = ''; }} />
        <PartBoundary what="The left panel" hidden={embed || !visibleSidebar} style={{ width: leftPanelWidth, flexShrink: 0 }}>
        <Sidebar hidden={embed} show={modeSidebar} width={leftPanelWidth} onLoadDemo={() => { setDemoLoadError(null); setShowDemoChooser(true); }} onOpenFiles={() => sidebarFileInput.current?.click()} onOpenFolder={() => folderFileInput.current?.click()} onThresholdCrossings={listCrossings} />
        </PartBoundary>
        {visibleSidebar && !embed && <PanelResizeHandle side="left" onMouseDown={startResize('left')} />}
        <div style={{ position: 'relative', flex: 1, display: 'flex', minWidth: 0, overflow: 'hidden' }}>
          <PartBoundary what="The chart area" style={{ flex: 1 }}>
            <ChartWorkspace />
          </PartBoundary>
          <DialogBoundary what="The demo chooser" onClose={() => setShowDemoChooser(false)}>
          {showDemoChooser && !embed && (
            <DemoChooser
              recipes={DEMO_RECIPES}
              busyId={loadingDemoId}
              error={demoLoadError}
              onSelect={(id) => void loadDemo(id, true)}
              onOpenFiles={() => {
                setShowDemoChooser(false);
                setDemoLoadError(null);
                sidebarFileInput.current?.click();
              }}
              onClose={() => {
                setShowDemoChooser(false);
                setDemoLoadError(null);
              }}
            />
          )}
          </DialogBoundary>
        </div>
        {visibleRightPanel && !embed && <PanelResizeHandle side="right" onMouseDown={startResize('right')} />}
        <PartBoundary what="The Analysis panel" hidden={embed || !visibleRightPanel} style={{ width: rightPanelWidth, flexShrink: 0 }}>
          {!embed && <RightPanelStack width={rightPanelWidth} show={mode?.show.rightPanel} />}
        </PartBoundary>
      </div>
      </LineCrossingsContext.Provider>

      {(!mode || mode.show.footer || layoutSession || linkSession) && <PartBoundary what="The footer" style={{ flexShrink: 0 }}>
        <FooterBar workspaceRef={workspaceRef} />
      </PartBoundary>}
      </ExportImageProvider>

      {!embed && modeControls.pending && <DialogBoundary what="The preset dialog" onClose={() => modeControls.setPending(undefined)}>
        <PresetDialog controls={modeControls} />
      </DialogBoundary>}
      <DialogBoundary what="The import wizard" onClose={() => {
        const entry = workspaceStateRef.current.files.wizardQueue[0];
        if (entry) workspaceDispatch({ slice: 'files', action: { type: 'SKIP_WIZARD', payload: { id: entry.id } } });
      }}>
        <ImportWizardModal />
      </DialogBoundary>
      <DialogBoundary what="The Spectre import dialog" onClose={() => spectreActions?.closeSession()}>
        <SpectreImportModal />
      </DialogBoundary>
    </div>
  );
}

function OpenFileInput({
  inputRef,
  onFiles,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  onFiles: (files: FileList) => void;
}) {
  // Workspaces and plugins open here too: the import tells them apart.
  const accept = `${useDataFileAccept()},.json,.js`;
  return (
    <input
      data-testid="app-open-input"
      ref={inputRef}
      type="file"
      accept={accept}
      multiple
      hidden
      onChange={event => {
        if (event.target.files?.length) onFiles(event.target.files);
        event.target.value = '';
      }}
    />
  );
}

function PanelResizeHandle({ side, onMouseDown }: { side: 'left' | 'right'; onMouseDown: (event: React.MouseEvent) => void }) {
  return (
    <div
      onMouseDown={onMouseDown}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${side} panel`}
      style={{
        width: '6px',
        cursor: 'col-resize',
        background: 'linear-gradient(180deg, transparent, color-mix(in srgb, var(--accent) 16%, transparent), transparent)',
        borderLeft: side === 'right' ? '1px solid color-mix(in srgb, var(--accent) 8%, transparent)' : 'none',
        borderRight: side === 'left' ? '1px solid color-mix(in srgb, var(--accent) 8%, transparent)' : 'none',
        flexShrink: 0,
      }}
    />
  );
}
