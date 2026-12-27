import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { Btn } from '../components/shared/Btn';
import { Icon } from '../components/shared/Controls';

/** The only changes that may raise a toast: delete, closing a file, Apply to all, moved traces, opened files, and layout changes. */
export type ToastKind = 'delete' | 'close' | 'apply-all' | 'moved' | 'opened' | 'layout';
export interface ToastInput { message: string; kind?: 'info' | 'error'; undo?: () => void; /** A follow-up such as "Options…"; it receives its button. */ action?: { label: string; run: (anchor: HTMLElement) => void; /** Close the toast once it ran. */ once?: boolean } }
interface Toast extends ToastInput { id: number }
interface ToastContextValue { show: (toast: ToastInput) => void }
const ToastContext = createContext<ToastContextValue | null>(null);
const ToastHostContext = createContext<HTMLElement | null>(null);
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  const next = useRef(0);
  // One toast at a time: a new one replaces the current one, never a stack.
  const show = useCallback((toast: ToastInput) => setToasts([{ ...toast, id: ++next.current }]), []);
  const dismiss = useCallback((id: number) => setToasts(current => current.filter(t => t.id !== id)), []);
  const value = useMemo<ToastContextValue>(() => ({ show }), [show]);
  return (
    <ToastContext.Provider value={value}>
      <ToastHostContext.Provider value={hostEl}>
        {children}
      </ToastHostContext.Provider>
      <div className="ui-toast-host" ref={setHostEl}>
        <div className="ui-toast-slot" aria-live="polite" aria-relevant="additions">
          {toasts.map(toast => <ToastItem key={toast.id} toast={toast} dismiss={dismiss} />)}
        </div>
      </div>
    </ToastContext.Provider>
  );
}
function ToastItem({ toast, dismiss }: { toast: Toast; dismiss: (id: number) => void }) {
  const [hovered, setHovered] = useState(false); const [focused, setFocused] = useState(false); const paused = hovered || focused; const remaining = useRef(5000);
  React.useEffect(() => { if (paused || toast.kind === 'error') return; const start = Date.now(); const timer = window.setTimeout(() => dismiss(toast.id), remaining.current); return () => { window.clearTimeout(timer); remaining.current = Math.max(0, remaining.current - (Date.now() - start)); }; }, [paused, toast.id, toast.kind, dismiss]);
  return <div className="ui-toast" role={toast.kind === 'error' ? 'alert' : undefined} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocus={() => setFocused(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}><span>{toast.message}</span>{toast.undo && <Btn data-testid="toast-undo" onClick={() => { toast.undo?.(); dismiss(toast.id); }}>Undo</Btn>}{toast.action && <Btn onClick={event => { toast.action?.run(event.currentTarget); if (toast.action?.once) dismiss(toast.id); }}>{toast.action.label}</Btn>}<button type="button" className="ui-toast-close" aria-label="Dismiss notification" onClick={() => dismiss(toast.id)}><Icon name="close" /></button></div>;
}
export function useOptionalToast() { return useContext(ToastContext); }
export function useOptionalToastHost() { return useContext(ToastHostContext); }
export function useToast() { const context = useContext(ToastContext); if (!context) throw new Error('useToast must be used within ToastProvider'); return context; }
