import { useId } from 'react';
import { createPortal } from 'react-dom';
import { useOptionalPluginParseStatus } from '../../stores/plugin-parse-store';
import { useOptionalToastHost } from '../../stores/toast-store';
import { Btn } from './Btn';

/**
 * Progress toast shown while a plugin parser is reading a file.
 * Portals into ToastProvider's single `.ui-toast-host` so it stacks cleanly
 * with normal toasts. Only the start label is a live region (`role="status"`);
 * the progress bar, percentage, and progress text stay outside the live region
 * so screen readers are not flooded with 10 Hz updates.
 */
export function PluginParseToast() {
  const active = useOptionalPluginParseStatus();
  const toastHost = useOptionalToastHost();
  const progressTextId = useId();

  if (!active) return null;

  const progress = active.progress;
  const pct = progress && progress.fraction !== null ? Math.round(progress.fraction * 100) : null;
  const label = active.pluginName
    ? `Reading ${active.fileName} with ${active.pluginName}…`
    : `Reading ${active.fileName}…`;
  const hasProgressText = Boolean(progress?.text);

  const toastNode = (
    <div className="ui-toast ui-toast--progress" data-testid="plugin-parse-progress">
      <div className="ui-toast-progress__body">
        <span className="t-label" role="status">{label}</span>
        <div className="ui-toast-progress__track">
          {pct !== null && progress && progress.fraction !== null ? (
            <>
              <progress
                className="ui-toast-progress__bar"
                value={progress.fraction}
                max={1}
                aria-label={label}
                aria-describedby={hasProgressText ? progressTextId : undefined}
              />
              <span className="t-caption ui-toast-progress__pct">{pct}%</span>
            </>
          ) : (
            <progress
              className="ui-toast-progress__bar"
              aria-label={label}
              aria-describedby={hasProgressText ? progressTextId : undefined}
            />
          )}
          {progress?.text && (
            <span id={progressTextId} className="t-caption ui-toast-progress__text">
              {progress.text}
            </span>
          )}
        </div>
      </div>
      <Btn onClick={active.cancel}>Cancel</Btn>
    </div>
  );

  if (toastHost) {
    return createPortal(toastNode, toastHost);
  }
  return <div className="ui-toast-host">{toastNode}</div>;
}
