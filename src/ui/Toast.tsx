import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { recordBugLog } from '../core/diagnostics/bugLogs';
import { TOAST_BOTTOM } from './chromeLayout';
import { cssVar } from './theme';

interface ToastState {
  message: string | null;
  kind: 'info' | 'error';
  show: (message: string, ms?: number, kind?: 'info' | 'error') => void;
  clear: () => void;
}

let hideTimer: number | undefined;

export const useToastStore = create<ToastState>((set) => ({
  message: null,
  kind: 'info',
  show: (message, ms = 2200, kind = 'info') => {
    recordBugLog('toast', kind === 'error' ? `[error] ${message}` : message);
    if (hideTimer !== undefined) window.clearTimeout(hideTimer);
    set({ message, kind });
    hideTimer = window.setTimeout(() => {
      set({ message: null });
      hideTimer = undefined;
    }, ms);
  },
  clear: () => {
    if (hideTimer !== undefined) window.clearTimeout(hideTimer);
    hideTimer = undefined;
    set({ message: null });
  },
}));

export function toast(message: string, opts?: { kind?: 'info' | 'error'; ms?: number }): void {
  useToastStore.getState().show(message, opts?.ms ?? (opts?.kind === 'error' ? 3600 : 2200), opts?.kind ?? 'info');
}

export function ToastHost() {
  const message = useToastStore((s) => s.message);
  const kind = useToastStore((s) => s.kind);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!message) {
      setVisible(false);
      return;
    }
    const id = window.requestAnimationFrame(() => setVisible(true));
    return () => window.cancelAnimationFrame(id);
  }, [message]);

  if (!message) return null;

  const isError = kind === 'error';

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        bottom: TOAST_BOTTOM,
        left: '50%',
        zIndex: 320,
        width: 'max-content',
        maxWidth: 'min(420px, calc(100vw - 24px))',
        transform: `translateX(-50%) translateY(${visible ? 0 : 8}px)`,
        opacity: visible ? 1 : 0,
        transition: 'opacity 160ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        padding: '8px 14px',
        borderRadius: 999,
        background: cssVar('surface'),
        border: `1px solid ${cssVar(isError ? 'danger-border' : 'accent-border')}`,
        color: cssVar(isError ? 'danger' : 'accent'),
        fontSize: 13,
        fontWeight: 600,
        letterSpacing: '0.02em',
        lineHeight: 1.35,
        textAlign: 'center',
        boxShadow: cssVar('shadow'),
        pointerEvents: 'none',
      }}
    >
      {message}
    </div>
  );
}
