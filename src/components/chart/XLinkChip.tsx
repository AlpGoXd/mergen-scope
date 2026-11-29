import { useState } from 'react';
import type { CSSProperties } from 'react';
import { usePaneDispatch, usePaneState } from '../../stores/pane-store';
import { useLayoutModeView } from '../../stores/layout-mode-store';
import { useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useUiState } from '../../stores/ui-store';
import { linkGroupLetter, linkGroupOf, linkedPeers } from '../../domain/x-link';
import { xLinkGroupColours } from '../../domain/x-link-colours';
import { paneName } from '../../domain/line-view';
import { Btn } from '../shared/Btn';
import { PopoverAt } from '../shared/Controls';
import { Menu as KitMenu } from '../left-panel/Menu';
import type { MenuEntry } from '../left-panel/Menu';
import './pane-chrome.css';

export function ChainIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
      <path d="M6 8a2.5 2.5 0 0 0 3.5 0l2-2a2.5 2.5 0 0 0-3.5-3.5l-.75.75" />
      <path d="M8 6a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 6 11.5l.75-.75" />
    </svg>
  );
}

export function useXLinkGroupStyle(group: string | null): CSSProperties | undefined {
  const { theme, huePalette } = useUiState();
  const colours = group ? xLinkGroupColours(group, theme === 'light' ? 'light' : 'dark', huePalette) : undefined;
  return colours ? { '--x-link-colour': colours.source, '--x-link-ink-weight': `${colours.inkWeight}%` } as CSSProperties : undefined;
}

function linkTitle(group: string | null, unit: string | null, peers: readonly string[]) {
  const axis = unit ? `in ${unit}` : 'unit unknown';
  return group
    ? `Group ${linkGroupLetter(group)} · X linked ${axis}${peers.length ? ` · With ${peers.join(', ')}` : ''}`
    : `Not linked · X ${axis}`;
}

export function XLinkBadge({ group, unit, peers }: { group: string | null; unit: string | null; peers: readonly string[] }) {
  const style = useXLinkGroupStyle(group);
  return <span className={`layout-pane-link t-caption${style ? ' x-link-tinted' : ''}`} style={style} title={linkTitle(group, unit, peers)}>
    <ChainLabel group={group} unit={unit} />
  </span>;
}

function ChainLabel({ group, unit }: { group: string | null; unit: string | null }) {
  return <><ChainIcon /><span>{group ? `${linkGroupLetter(group)} ` : ''}{unit ?? '—'}</span></>;
}

export function XLinkChip({ paneId }: { paneId: string; iconOnly: boolean }) {
  const { panes } = usePaneState();
  const { units } = useLayoutModeView();
  const workspace = useOptionalAggregateWorkspace();
  const dispatch = usePaneDispatch();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const unit = units[paneId] ?? null;
  const group = linkGroupOf(panes, paneId);
  const style = useXLinkGroupStyle(group);
  if (!unit && !group) return null;
  const peerIds = linkedPeers(panes, paneId);
  const peers = peerIds.map(id => paneName(panes, id));
  const title = linkTitle(group, unit, peers);
  const menuTitle = linkTitle(group, unit, []);
  const menuAnchor = workspace?.layoutSession || workspace?.linkSession ? null : anchor;
  const closeAndFocus = () => { setAnchor(null); anchor?.focus({ preventScroll: true }); };
  const startLink = (ids: readonly string[]) => {
    setAnchor(null);
    workspace?.historyDispatch({ type: 'begin-link-x', selection: { ids, anchor: paneId } });
  };
  const entries: MenuEntry[] = group ? [
    { heading: `With ${peers.join(', ')}` },
    { label: 'Unlink this pane', testId: 'x-link-chip-unlink', onSelect: () => {
      dispatch({ type: 'UNLINK_X_PANE', payload: { paneId } });
      closeAndFocus();
    } },
    { label: `Edit group ${linkGroupLetter(group)}`, testId: 'x-link-chip-edit', onSelect: () => startLink([paneId, ...peerIds]) },
  ] : [{ label: 'Link this pane…', testId: 'x-link-chip-start', onSelect: () => startLink([paneId]) }];
  return <>
    <Btn small className={`ph-link${style ? ' x-link-tinted' : ''}`} style={style} data-testid={`x-link-chip-${paneId}`}
      aria-label={title} aria-haspopup="menu" aria-expanded={menuAnchor !== null} title={title}
      onClick={event => { event.stopPropagation(); setAnchor(anchor ? null : event.currentTarget); }}>
      <ChainLabel group={group} unit={unit} />
    </Btn>
    {menuAnchor && <PopoverAt label={menuTitle} at={menuAnchor} onClose={() => setAnchor(null)} onEscape={closeAndFocus}>
      <KitMenu label={menuTitle} title={menuTitle} style={{ width: 240 }} entries={entries} />
    </PopoverAt>}
  </>;
}
