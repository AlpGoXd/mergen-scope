// A render error stays inside the part that failed; the rest of the app keeps working.
import { Component } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { shortcutText } from '../../domain/shortcuts';
import { Btn } from './Btn';
import { MessageBar } from './Controls';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback: (error: unknown, retry: () => void) => ReactNode;
  onError?: (error: unknown) => void;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, { failed: { error: unknown } | null }> {
  override state: { failed: { error: unknown } | null } = { failed: null };
  static getDerivedStateFromError(error: unknown) { return { failed: { error } }; }
  override componentDidCatch(error: unknown) { this.props.onError?.(error); }
  retry = () => this.setState({ failed: null });
  override render() {
    return this.state.failed ? this.props.fallback(this.state.failed.error, this.retry) : this.props.children;
  }
}

interface PartProps {
  /** How the message names the part, for example "The left panel". */
  what: string;
  children: ReactNode;
  style?: CSSProperties;
  /** The part is switched off: show nothing for it, failed or not. */
  hidden?: boolean;
}

function Failed({ what, error, actions }: { what: string; error: unknown; actions: ReactNode }) {
  return <MessageBar status="danger" testId="part-error" actions={actions}>
    <strong>{what} could not be shown:</strong> {errorText(error)}. Your data is still loaded. Retry, or undo the last change ({shortcutText('undo')}) and then retry.
  </MessageBar>;
}

/** For a pane, panel or bar: the message takes the part's place. */
export function PartBoundary({ what, children, style, hidden = false }: PartProps) {
  return <ErrorBoundary fallback={(error, retry) => hidden ? null : <div style={{ padding: 8, overflow: 'auto', minWidth: 0, minHeight: 0, ...style }}>
    <Failed what={what} error={error} actions={<Btn small onClick={retry}>Retry</Btn>} />
  </div>}>{children}</ErrorBoundary>;
}

/** For a dialog or menu: the message floats, and Close puts the dialog away. */
export function DialogBoundary({ what, children, onClose }: { what: string; children: ReactNode; onClose: () => void }) {
  return <ErrorBoundary fallback={(error, retry) => createPortal(
    <div style={{ position: 'fixed', zIndex: 10000, left: '50%', top: 80, transform: 'translateX(-50%)', width: 'min(520px, 90vw)', background: 'var(--panel, Canvas)', color: 'var(--text, CanvasText)' }}>
      <Failed what={what} error={error} actions={<>
        <Btn small onClick={retry}>Retry</Btn>
        <Btn small onClick={() => { onClose(); retry(); }}>Close</Btn>
      </>} />
    </div>, document.body)}>{children}</ErrorBoundary>;
}
