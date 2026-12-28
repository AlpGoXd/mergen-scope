import React from 'react';
import { useUiState, useUiDispatch } from '../../stores/ui-store';
import type { UiState } from '../../stores/ui-store';
import { useWorkspace } from '../../hooks/use-workspace';
import { Btn } from '../shared/Btn';
import { useTraceState } from '../../stores/trace-store';
import { tracesToCSV } from '../../domain/export';
import { BrandMark } from './BrandMark';
import { Menu, PopoverAt } from '../shared/Controls';
import type { MenuItem } from '../shared/Controls';
import type { ModeToolbarGroup } from '../../types/plugin';
import { ConnectMenu } from './ConnectMenu';
import { DevicesButton } from './DevicesButton';
import { ExportMenu } from './ExportMenu';
import { SaveSplitButton } from './SaveSplitButton';
import { ToolGroups } from './ToolGroups';
import { useOptionalDevices } from '../../stores/device-store';
import { useOptionalPlugins } from '../../stores/plugin-store';
import { PluginsWindow } from '../settings/PluginsWindow';
import { useShortcut } from '../../stores/shortcut-store';
import { shortcutText } from '../../domain/shortcuts';
import { usePaneImageExport } from '../chart/export/export-context';
import './connect-menu.css';

function downloadTextFile(fileName: string, text: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url; a.download = fileName; a.click();
  URL.revokeObjectURL(url);
}

interface TopBarProps {
  /** Embed mode (landing page frame): the brand links back to the site, out of the frame. */
  embed?: boolean;
  onOpen?: () => void;
  onExport?: () => void;
  modeTools?: readonly ModeToolbarGroup[];
  modeMenu?: readonly MenuItem[];
  onFullWorkspace?: () => void;
  modeSidebarOpen?: boolean;
  modeSidebarDeclared?: boolean;
  onModeSidebar?: (open: boolean) => void;
}

export function TopBar({
  embed = false, onOpen, onExport, modeTools, modeMenu, onFullWorkspace, modeSidebarOpen, modeSidebarDeclared, onModeSidebar,
}: TopBarProps = {}) {
  const ui = useUiState();
  const dispatch = useUiDispatch();
  const { loadFromFile } = useWorkspace();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const { allTraces, vis } = useTraceState();
  const visibleTraces = allTraces.filter(trace => vis[trace.name] !== false);
  const exportVisibleCsv = () => { if (visibleTraces.length) downloadTextFile('visible-traces.csv', tracesToCSV(visibleTraces, 'Frequency'), 'text/csv;charset=utf-8'); };
  // The menu is the fallback for callers outside the export provider.
  const [exportMenu, setExportMenu] = React.useState<HTMLElement | null>(null);
  const exportButton = React.useRef<HTMLButtonElement | null>(null);
  const [connectMenu, setConnectMenu] = React.useState<HTMLElement | null>(null);
  const connectButton = React.useRef<HTMLButtonElement | null>(null);
  const deviceHub = useOptionalDevices();
  const connections = deviceHub?.connections ?? [];
  const plugins = useOptionalPlugins();
  const showPlugins = !plugins?.modeOnly;
  const [pluginsOpen, setPluginsOpen] = React.useState(false);
  // A plugin file opened or dropped in the app opens the window, which asks before it installs.
  const offered = (plugins?.offeredFiles.length ?? 0) > 0;
  React.useEffect(() => { if (offered) setPluginsOpen(true); }, [offered]);
  const imageExport = usePaneImageExport();
  const hasTraces = imageExport ? allTraces.length > 0 : visibleTraces.length > 0;
  const openExport = onExport ?? imageExport?.openDialog;
  useShortcut('export', () => {
    if (embed) return; // no Export button in the landing frame: take the key, do nothing
    if (!exportButton.current || exportButton.current.disabled) return false;
    if (openExport) openExport();
    else setExportMenu(exportButton.current);
  });
  const toggle = (key: keyof UiState, value: boolean) => {
    dispatch({ type: 'SET', payload: { key, value: !value } });
  };
  const icon = (path: React.ReactNode) => <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{path}</svg>;
  // Panel toggles (Left, Analysis) show their panel: a box with the panel's side marked. They open panels, not tool groups.
  const panelIcon = (path: string) => <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>;
  // The left block and Plugins + Analysis stay on the first line; the tool groups take the room between them and wrap
  // there. Words marked is-wide-only show from 2020 px up.
  const brandStyle = { display: 'inline-flex', alignItems: 'center', gap: '0.4em', whiteSpace: 'nowrap', fontSize: 'var(--font-title)', fontWeight: 'var(--fw-semibold)', marginRight: 8, color: 'var(--text)', textDecoration: 'none' } as const;
  const brand = <><BrandMark /><span className={embed ? undefined : "topbar-brand-name"}>Mergen <span className="topbar-brand-scope">Scope</span></span></>;
  const cluster = { display: 'flex', alignItems: 'center', gap: 4, height: 'var(--top-row-height)', flex: 'none' } as const;
  const analysisIcon = panelIcon('M3 4h18v16H3zM15 4v16');
  return <><div className="topbar" style={{ minHeight: 'var(--top-row-height)', display: 'flex', alignItems: 'flex-start', padding: '0 8px', background: 'var(--panel)', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
    <style>{'@media (max-width: 1399px) { .topbar-action-label, .topbar-brand-name { display: none; } } @media (max-width: 2019px) { .topbar-action-label.is-wide-only { display: none; } } @media (max-width: 1499px) { .topbar-brand-name .topbar-brand-scope { display: none; } } .ui-btn.topbar-panel-toggle { height: var(--control-height); min-height: 0; gap: 5px; }'}</style>
    <div className="topbar-left" style={cluster}>
    {embed ? <a className="topbar-brand" href="/" target="_top" data-testid="topbar-brand-link" style={brandStyle}>{brand}</a> : <span className="topbar-brand" style={brandStyle}>{brand}</span>}
    {/* Embed mode keeps the brand and the tool groups only: the panels and file actions do nothing in the landing frame. */}
    {!embed && <>
    {(!modeTools || modeSidebarOpen || modeSidebarDeclared) && <Btn variant="chip" active={modeSidebarOpen ?? ui.showSidebar} className="topbar-panel-toggle" title="Toggle left panel" onClick={() => {
      if (onModeSidebar) onModeSidebar(!modeSidebarOpen);
      else toggle('showSidebar', ui.showSidebar);
    }}>{panelIcon('M3 4h18v16H3zM9 4v16')}Left</Btn>}
    <span aria-hidden="true" style={{ height: 20, borderLeft: '1px solid var(--border)', margin: '0 4px' }} />
    <input data-testid="topbar-workspace-input" type="file" ref={fileInputRef} style={{ display: 'none' }} accept=".json" onChange={e => { if (e.target.files?.[0]) loadFromFile(e.target.files[0]); e.target.value = ''; }} />
    <Btn title={onOpen ? `Open files, a workspace or a plugin (${shortcutText('open')})` : 'Load Workspace JSON'} aria-label="Open" onClick={onOpen ?? (() => fileInputRef.current?.click())}>{icon(<path d="M3 19V5h7l2 3h9v11z" />)}<span className="topbar-action-label">Open</span></Btn>
    {deviceHub && (!modeTools || modeTools.includes('connect')) && <DevicesButton ref={connectButton} connections={connections} open={connectMenu !== null} onClick={button => setConnectMenu(connectMenu ? null : button)} />}
    {connectMenu && <PopoverAt label="Connect" at={connectMenu} onClose={() => setConnectMenu(null)}>
      <ConnectMenu onClose={() => setConnectMenu(null)} onPlugins={showPlugins ? () => setPluginsOpen(true) : undefined} onShowSidebar={onModeSidebar && (() => onModeSidebar(true))} />
    </PopoverAt>}
    <span aria-hidden="true" style={{ height: 20, borderLeft: '1px solid var(--border)', margin: '0 4px' }} />
    <SaveSplitButton icon={icon(<><path d="M4 3h14l3 3v15H4z"/><path d="M8 3v6h9V3M8 21v-8h9v8"/></>)} onOpenWorkspace={() => fileInputRef.current?.click()} />
    <Btn ref={exportButton} title={hasTraces || onExport ? `Export… (${shortcutText('export')})` : 'Load a trace to export'} aria-label="Export" aria-haspopup={openExport ? 'dialog' : 'menu'} aria-expanded={openExport ? undefined : exportMenu !== null} active={exportMenu !== null} disabled={!onExport && !hasTraces}
      onClick={event => { if (openExport) openExport(); else setExportMenu(exportMenu ? null : event.currentTarget); }}>{icon(<><path d="M12 3v12m-4-4 4 4 4-4"/><path d="M4 17v4h16v-4"/></>)}<span className="topbar-action-label is-wide-only">Export…</span></Btn>
    {exportMenu && <PopoverAt label="Export" at={exportMenu} onClose={() => setExportMenu(null)}><ExportMenu onClose={() => setExportMenu(null)} onExportCsv={exportVisibleCsv} csvReason={visibleTraces.length ? null : 'Load a trace to export'} /></PopoverAt>}
    </>}
    <span data-testid="topbar-groups-divider" aria-hidden="true" style={{ flex: 'none', height: 20, borderLeft: '1px solid var(--border)', margin: '0 8px 0 4px' }} />
    </div>
    <ToolGroups modeTools={modeTools} />
    {!embed && <div className="topbar-analysis" style={{ ...cluster, marginLeft: 8 }}>
      {onFullWorkspace ? <Btn onClick={onFullWorkspace}>Full workspace</Btn>
        : !modeTools && modeMenu?.length ? <Menu label="Presets & modes" items={modeMenu} /> : null}
      {plugins && showPlugins && <Btn title="Install plugins and turn them on or off" aria-label="Plugins" aria-haspopup="dialog" onClick={() => setPluginsOpen(true)}>{icon(<path d="M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3" />)}<span className="topbar-action-label">Plugins</span></Btn>}
      {!modeTools && <Btn variant="chip" active={ui.showRightPanel} className="topbar-panel-toggle" title={ui.showRightPanel ? 'Hide the Analysis panel' : 'Show the Analysis panel'} onClick={() => toggle('showRightPanel', ui.showRightPanel)}>{analysisIcon}Analysis</Btn>}
    </div>}
  </div>
  {!embed && plugins && showPlugins && pluginsOpen && <PluginsWindow store={plugins} onClose={() => setPluginsOpen(false)} />}
  </>;
}
