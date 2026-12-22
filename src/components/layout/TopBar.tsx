import React from 'react';
import { useUiState, useUiDispatch } from '../../stores/ui-store';
import type { UiState } from '../../stores/ui-store';
import { useWorkspace } from '../../hooks/use-workspace';
import { Btn } from '../shared/Btn';
import { useTraceState } from '../../stores/trace-store';
import { tracesToCSV } from '../../domain/export';
import { BrandMark } from './BrandMark';
import { PopoverAt } from '../shared/Controls';
import { ConnectMenu } from './ConnectMenu';
import { ExportMenu } from './ExportMenu';
import { ToolGroups } from './ToolGroups';
import { useOptionalDevices } from '../../stores/device-store';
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
}

export function TopBar({ embed = false, onOpen, onExport }: TopBarProps = {}) {
  const ui = useUiState();
  const dispatch = useUiDispatch();
  const { downloadWorkspace, loadFromFile } = useWorkspace();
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
  const showConnect = Boolean(deviceHub && deviceHub.devices.length > 0);
  const saveExportLabelClass = showConnect ? 'topbar-action-label is-wide-only' : 'topbar-action-label';
  const connections = deviceHub?.connections ?? [];
  const onlyDevice = connections.length === 1 ? connections[0] : undefined;
  const connectLabel = onlyDevice
    ? (onlyDevice.status.phase === 'connecting' ? 'Connecting…' : onlyDevice.device.name)
    : connections.length ? `${connections.length} devices` : 'Connect';
  const showConnectDot = connections.some(({ status }) => status.phase !== 'connecting');
  const hasDeviceError = connections.some(({ status }) => status.phase === 'error');
  React.useEffect(() => {
    if (!showConnect && connectMenu !== null) {
      setConnectMenu(null);
    }
  }, [showConnect, connectMenu]);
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
  // Text-flow layout, so groups that do not fit go to full-width lines below: the left block (brand, Left, file
  // buttons, divider) floats left and a hidden copy of Analysis floats right, both one row tall; the tool groups are
  // inline boxes that fill the first line between them and wrap onto lines below that use the whole bar width
  // (under the brand and under Analysis). The real Analysis button sits over its hidden copy (absolutely placed), so
  // it stays last in the DOM and in tab order. Words marked is-wide-only show from 2020 px up, so that the four open
  // groups still fit one row at 1920 px. (Clear workspace… lives in the Files ⋯ menu.)
  const brandStyle = { display: 'inline-flex', alignItems: 'center', gap: '0.4em', whiteSpace: 'nowrap', fontSize: 'var(--font-title)', fontWeight: 'var(--fw-semibold)', marginRight: 8, color: 'var(--text)', textDecoration: 'none' } as const;
  const brand = <><BrandMark /><span>Mergen <span className="topbar-brand-scope">Scope</span></span></>;
  const cluster = { display: 'flex', alignItems: 'center', gap: 4, height: 'var(--top-row-height)' } as const;
  const analysisIcon = panelIcon('M3 4h18v16H3zM15 4v16');
  return <div className="topbar" style={{ minHeight: 'var(--top-row-height)', display: 'flow-root', position: 'relative', padding: '0 8px', background: 'var(--panel)', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
    <style>{'@media (max-width: 1279px) { .topbar-action-label { display: none; } } @media (max-width: 2019px) { .topbar-action-label.is-wide-only { display: none; } } .ui-btn.topbar-panel-toggle { height: var(--control-height); min-height: 0; gap: 5px; }'}</style>
    <div className="topbar-left" style={{ ...cluster, float: 'left' }}>
    {embed ? <a className="topbar-brand" href="/" target="_top" data-testid="topbar-brand-link" style={brandStyle}>{brand}</a> : <span className="topbar-brand" style={brandStyle}>{brand}</span>}
    {/* Embed mode keeps the brand and the tool groups only: the panels and file actions do nothing in the landing frame. */}
    {!embed && <>
    <Btn variant="chip" active={ui.showSidebar} className="topbar-panel-toggle" title="Toggle left panel" onClick={() => toggle('showSidebar', ui.showSidebar)}>{panelIcon('M3 4h18v16H3zM9 4v16')}Left</Btn>
    <span aria-hidden="true" style={{ height: 20, borderLeft: '1px solid var(--border)', margin: '0 4px' }} />
    <input data-testid="topbar-workspace-input" type="file" ref={fileInputRef} style={{ display: 'none' }} accept=".json" onChange={e => { if (e.target.files?.[0]) loadFromFile(e.target.files[0]); e.target.value = ''; }} />
    <Btn title={onOpen ? 'Open… (Ctrl+O)' : 'Load Workspace JSON'} aria-label="Open" onClick={onOpen ?? (() => fileInputRef.current?.click())}>{icon(<path d="M3 19V5h7l2 3h9v11z" />)}<span className="topbar-action-label">Open</span></Btn>
    <Btn title="Save Workspace JSON" aria-label="Save" onClick={() => downloadWorkspace()}>{icon(<><path d="M4 3h14l3 3v15H4z"/><path d="M8 3v6h9V3M8 21v-8h9v8"/></>)}<span className={saveExportLabelClass}>Save</span></Btn>
    <Btn ref={exportButton} title={hasTraces || onExport ? `Export… (${shortcutText('export')})` : 'Load a trace to export'} aria-label="Export" aria-haspopup={openExport ? 'dialog' : 'menu'} aria-expanded={openExport ? undefined : exportMenu !== null} active={exportMenu !== null} disabled={!onExport && !hasTraces}
      onClick={event => { if (openExport) openExport(); else setExportMenu(exportMenu ? null : event.currentTarget); }}>{icon(<><path d="M12 3v12m-4-4 4 4 4-4"/><path d="M4 17v4h16v-4"/></>)}<span className={saveExportLabelClass}>Export…</span></Btn>
    {exportMenu && <PopoverAt label="Export" at={exportMenu} onClose={() => setExportMenu(null)}><ExportMenu onClose={() => setExportMenu(null)} onExportCsv={exportVisibleCsv} csvReason={visibleTraces.length ? null : 'Load a trace to export'} /></PopoverAt>}
    {showConnect && (
      <Btn
        ref={connectButton}
        title={connectLabel}
        aria-label={connectLabel}
        aria-haspopup="menu"
        aria-expanded={connectMenu !== null}
        active={connectMenu !== null}
        onClick={(event) => setConnectMenu(connectMenu ? null : event.currentTarget)}
      >
        {icon(<><path d="M9 7H6a5 5 0 0 0 0 10h3" /><path d="M15 7h3a5 5 0 0 1 0 10h-3" /><path d="M8 12h8" /></>)}
        {showConnectDot && (
          <span
            className={`connect-status-dot${hasDeviceError ? ' connect-status-dot--error' : ''}`}
            aria-hidden="true"
          />
        )}
        <span className={`topbar-action-label${connections.length === 0 ? '' : ' is-wide-only'}`}>{connectLabel}</span>
      </Btn>
    )}
    {connectMenu && showConnect && (
      <PopoverAt label="Connect" at={connectMenu} onClose={() => setConnectMenu(null)}>
        <ConnectMenu onClose={() => setConnectMenu(null)} />
      </PopoverAt>
    )}
    </>}
    <span data-testid="topbar-groups-divider" aria-hidden="true" style={{ flex: 'none', height: 20, borderLeft: '1px solid var(--border)', margin: '0 8px 0 4px' }} />
    </div>
    {/* Reserves Analysis's width on the first line only; the copy is invisible, inert and not in the tab order. */}
    {!embed && <div className="topbar-analysis-space" aria-hidden="true" inert style={{ ...cluster, float: 'right', visibility: 'hidden', marginLeft: 8 }}>
      <Btn variant="chip" className="topbar-panel-toggle" tabIndex={-1}>{analysisIcon}Analysis</Btn>
    </div>}
    <ToolGroups />
    {!embed && <div className="topbar-analysis" style={{ ...cluster, position: 'absolute', top: 0, right: 8 }}>
      <Btn variant="chip" active={ui.showRightPanel} className="topbar-panel-toggle" onClick={() => toggle('showRightPanel', ui.showRightPanel)}>{analysisIcon}Analysis</Btn>
    </div>}
  </div>;
}
