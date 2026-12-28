import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { defaultFormValues, validateFormValues } from '../../domain/plugin-form';
import type { FormSchema, FormValues } from '../../types/plugin';
import { Btn } from '../shared/Btn';
import { Icon, tabbables } from '../shared/Controls';
import { PluginForm } from '../shared/PluginForm';
import '../wizard/import-wizard.css';
import './settings-sheet.css';

export interface PluginSettingsWindowProps {
  readonly pluginName: string;
  readonly schema: FormSchema;
  readonly initialValues: FormValues;
  readonly returnFocusTo?: HTMLElement | null;
  readonly onSave: (values: FormValues) => void;
  readonly onClose: () => void;
}

/** Enter already means something here (a button, a select, a popup, or an inline EditableValue field). */
function enterIsTaken(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('.ui-popover')) return true;
  if (target instanceof HTMLInputElement && target.classList.contains('ev-input')) return true;
  return target instanceof HTMLButtonElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement;
}

/**
 * Window for editing a plugin's top-level `settings` schema. Uses the app's standard
 * import-window frame, opens above the Plugins window and App settings, closes on Escape
 * without closing the window behind it, and traps/returns focus.
 */
export function PluginSettingsWindow({
  pluginName,
  schema,
  initialValues,
  returnFocusTo = null,
  onSave,
  onClose,
}: PluginSettingsWindowProps) {
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<FormValues>(() => ({ ...defaultFormValues(schema), ...initialValues }));

  const validation = useMemo(() => validateFormValues(schema, draft), [schema, draft]);
  const blocker = validation.ok ? null : (Object.values(validation.errors)[0] ?? 'Fix invalid settings before saving.');

  const save = () => {
    if (!validation.ok) return;
    onSave(validation.values);
  };

  const resetToDefaults = () => {
    setDraft(defaultFormValues(schema));
  };

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const sheet = dialog.current;
    const trigger = document.activeElement;
    sheet?.focus({ preventScroll: true });
    return () => {
      if (!sheet?.contains(document.activeElement)) return;
      if (trigger instanceof HTMLElement && trigger !== document.body && trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      } else if (returnFocusTo && returnFocusTo.isConnected) {
        returnFocusTo.focus({ preventScroll: true });
      }
    };
  }, [returnFocusTo]);

  // Capture on document so Escape closes this window before PluginsWindow or App settings behind it.
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof HTMLInputElement && event.target.classList.contains('ev-input')) return;
      if (event.target instanceof Element
        && (event.target.closest('.ui-popover') || event.target.closest('.ui-dialog-backdrop:not(.plugin-settings-backdrop):not(.plugins-backdrop)'))) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener('keydown', onEscape, true);
    return () => document.removeEventListener('keydown', onEscape, true);
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      const items = tabbables(event.currentTarget);
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const edge = event.shiftKey ? items[0] : items.at(-1);
      if (document.activeElement !== edge && document.activeElement !== event.currentTarget) return;
      event.preventDefault();
      (event.shiftKey ? items.at(-1) : items[0])?.focus();
      return;
    }
    if (event.key === 'Enter' && !event.defaultPrevented && !event.nativeEvent.isComposing && !enterIsTaken(event.target)) {
      event.preventDefault();
      save();
    }
  };

  const portalHost = (typeof document !== 'undefined'
    ? (document.querySelector('[data-testid="app-root"]') ?? document.body)
    : null);

  const windowNode = (
    <div className="ui-dialog-backdrop plugin-settings-backdrop">
      <div
        ref={dialog}
        className="ui-dialog iw-dialog plugin-settings-window"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        data-testid="plugin-settings-window"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="iw-head">
          <h2 id={`${id}-title`} className="iw-title t-title">{pluginName} settings</h2>
          <button type="button" className="iw-close" aria-label="Close settings" title="Cancel (Esc)" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>

        <div className="plugin-settings-body">
          <PluginForm
            schema={schema}
            values={draft}
            errors={validation.ok ? undefined : validation.errors}
            onChange={setDraft}
          />
        </div>

        <footer className="iw-foot">
          <Btn onClick={resetToDefaults} title="Restore every setting to its default value">
            Reset to defaults
          </Btn>
          <span className="iw-spacer" />
          {blocker && (
            <span id={`${id}-blocker`} className="iw-blocker t-caption" data-testid="plugin-settings-blocker">
              {blocker}
            </span>
          )}
          <Btn onClick={onClose} title="Close without saving (Esc)">Cancel</Btn>
          <Btn
            variant="solid"
            disabled={Boolean(blocker)}
            aria-describedby={blocker ? `${id}-blocker` : undefined}
            title={blocker ?? 'Save settings (Enter)'}
            onClick={save}
            data-testid="plugin-settings-save"
          >
            Save
          </Btn>
        </footer>
      </div>
    </div>
  );

  return portalHost ? createPortal(windowNode, portalHost) : windowNode;
}
