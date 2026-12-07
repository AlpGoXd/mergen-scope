// Menu surface used by the file ⋯ menu, the interpolation menu, the "Show in" checklist and the delta reference menu.
// Positioning, focus trapping and Escape are the app's shared popover (Phase 2); this is the presentation.
import { useId } from 'react';
import type { CSSProperties, ReactElement, ReactNode } from 'react';
import { RampSwatch } from '../shared/Controls';
import type { RampSwatchStyle } from '../shared/Controls';
import { CheckIcon } from '../shared/Icons';

export interface MenuItem {
  /** Stable identity when labels can repeat or change. */
  id?: string;
  testId?: string;
  label: string;
  /** Tooltip shown on hover. */
  hint?: string;
  /** Small muted text after the label (e.g. "(2 traces)") or under it when `noteBelow`. */
  note?: string;
  noteBelow?: boolean;
  /** Colour map preview beside the label. */
  swatch?: RampSwatchStyle;
  /** Right-aligned text (shortcut, "Hz ≠ s"). */
  aside?: string;
  checked?: boolean;
  /** A command inside a checklist, with the same alignment but no checkbox role. */
  command?: boolean;
  danger?: boolean;
  /** Disabled items stay visible with the reason as tooltip. */
  disabledReason?: string;
  onSelect?: () => void;
}
/** A small muted line that names the rows below it. It is text, not a command. */
export interface MenuHeading { heading: string }
export type MenuEntry = MenuItem | MenuHeading | 'separator';

export interface MenuProps {
  title?: string;
  /** Optional pinned top control (e.g. a search box) inside the menu surface. */
  header?: ReactNode;
  entries: MenuEntry[];
  /** Shows the checkmark column (checklists such as "Show in"). */
  checklist?: boolean;
  footer?: ReactNode;
  style?: CSSProperties;
  label: string;
}

export function Menu({ title, header, entries, checklist, footer, style, label }: MenuProps): ReactElement {
  const id = useId();
  return (
    <div className="lp-menu" role="menu" aria-label={label} style={style}>
      {title ? <div className="lp-menu__title">{title}</div> : null}
      {header ? <div className="lp-menu__header">{header}</div> : null}
      {entries.map((e, i) =>
        e === 'separator' ? (
          <div key={`sep-${i}`} className="lp-menu__sep" role="separator" />
        ) : 'heading' in e ? (
          <div key={`heading-${i}`} className="lp-menu__heading" role="presentation">{e.heading}</div>
        ) : (
          <button
            key={e.id ?? e.label}
            type="button"
            data-testid={e.testId}
            style={e.command && checklist ? { display: 'flex' } : undefined}
            role={checklist && !e.command ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={checklist && !e.command ? Boolean(e.checked) : undefined}
            aria-disabled={e.disabledReason ? true : undefined}
            aria-label={e.swatch ? e.label : undefined}
            aria-describedby={e.swatch && e.note ? `${id}-note-${i}` : undefined}
            title={e.disabledReason ?? e.hint ?? (e.swatch ? e.label : undefined)}
            className={`lp-menu__item${e.danger ? ' lp-menu__item--danger' : ''}${e.swatch && e.checked ? ' lp-menu__item--selected' : ''}`}
            onClick={e.disabledReason ? undefined : e.onSelect}
          >
            {checklist ? <span className="lp-menu__check">{e.checked ? <CheckIcon /> : null}</span> : null}
            <span className="lp-menu__body">
              <span className={e.swatch ? 'lp-menu__swatch-label' : undefined}>
                {e.swatch ? <RampSwatch {...e.swatch} /> : null}
                {e.label}
                {e.note && !e.noteBelow ? <span className="lp-menu__note" id={`${id}-note-${i}`}> {e.note}</span> : null}
              </span>
              {e.note && e.noteBelow ? <span className="lp-menu__note" id={`${id}-note-${i}`}>{e.note}</span> : null}
            </span>
            {e.aside ? <span className="lp-menu__aside">{e.aside}</span> : null}
          </button>
        ),
      )}
      {footer ? <div className="lp-menu__foot">{footer}</div> : null}
    </div>
  );
}

/** Ready-made entries for the file ⋯ menu (C03). */
export function fileMenuEntries(opts: {
  /** The file was read as a table (any extension), so its import settings can be changed. */
  isTable: boolean; multiTrace: boolean;
  onInfo: () => void; onReplace: () => void; onImportSettings: () => void; onRename: () => void;
  onShowAll: () => void; onRemove: () => void;
}): MenuEntry[] {
  const entries: MenuEntry[] = [
    { label: 'Info', onSelect: opts.onInfo },
    { label: 'Replace file…', onSelect: opts.onReplace },
  ];
  if (opts.isTable) entries.push({ label: 'Import settings…', onSelect: opts.onImportSettings });
  entries.push({ label: 'Rename', onSelect: opts.onRename });
  if (opts.multiTrace) entries.push({ label: 'Show all · Hide all', onSelect: opts.onShowAll });
  entries.push('separator', { label: 'Remove file…', danger: true, onSelect: opts.onRemove });
  return entries;
}
