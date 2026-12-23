import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Section } from '../left-panel/LeftPanel';
import { Menu as KitMenu } from '../left-panel/Menu';
import type { MenuEntry } from '../left-panel/Menu';
import { Popover } from '../shared/Controls';

/** `reason` replaces the generic tooltip of a disabled action; `separatorBefore` draws a line above it. */
export type SidebarAction = { label: string; run: () => void; disabled?: boolean; reason?: string; note?: string; danger?: boolean; separatorBefore?: boolean };

/** The ⋯ menu of a section, file or device. */
export function ActionMenu({ label, title, actions }: { label: string; title?: string; actions: SidebarAction[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  return <span ref={ref} className="lp-action-menu">
    <Popover label={label} title={title ?? label}>
      <KitMenu
        label={label}
        entries={actions.flatMap(
          (action): MenuEntry[] => [
            ...(action.separatorBefore ? ['separator' as const] : []),
            {
              label: action.label,
              note: action.note,
              danger: action.danger,
              disabledReason: action.disabled ? (action.reason ?? 'Unavailable until the required data or integration is present') : undefined,
              onSelect: () => {
                action.run();
                ref.current?.querySelector<HTMLButtonElement>('.ui-menu-root > button')?.click();
              }
            }
          ]
        )}
      />
    </Popover>
  </span>;
}

/** A left panel section that remembers whether it is folded. A new `openSequence` unfolds it. */
export function PanelSection({ title, storageKey = title.toLowerCase(), count, countDetail, children, rightElement, actions = [], menuLabel = `${title} actions`, openSequence = 0 }: {
  title: string; storageKey?: string; count: number; countDetail?: string; children: ReactNode; rightElement?: ReactNode;
  actions?: SidebarAction[]; menuLabel?: string; openSequence?: number;
}) {
  const key = `mergen.sidebar.collapsed.${storageKey}`;
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(key) === 'true'; } catch { return false; }
  });
  const store = (next: boolean) => {
    setCollapsed(next);
    try { localStorage.setItem(key, String(next)); } catch { /* Storage can be unavailable. */ }
  };
  useEffect(() => { if (openSequence > 0) setCollapsed(false); }, [openSequence]);
  return <Section
    title={title}
    count={count}
    countDetail={countDetail}
    collapsed={collapsed}
    onToggle={() => store(!collapsed)}
    action={rightElement}
    menu={<ActionMenu label={menuLabel} actions={actions} />}
    emptyText=""
  >
    {children}
  </Section>;
}
