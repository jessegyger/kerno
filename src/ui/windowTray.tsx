/**
 * Bottom tray for minimized panel windows (Variables, Performance, Appearance,
 * Sketch Walker). A minimized window becomes a pill here; clicking the pill restores it.
 * The tray can be dragged anywhere on screen and remembers where it was left.
 */
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, GripVertical, X } from 'lucide-react';
import { create } from 'zustand';
import { useT } from '../i18n';
import { TIMELINE_HEIGHT_PX } from './chromeLayout';
import { cssVar } from './theme';

const TRAY_STORAGE_KEY = 'gcad.minimizedTray.v1';

interface TrayPosition {
  left: number;
  top: number;
}

function readTrayPosition(): TrayPosition | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(TRAY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TrayPosition>;
    if (
      typeof parsed.left !== 'number' ||
      typeof parsed.top !== 'number' ||
      !Number.isFinite(parsed.left) ||
      !Number.isFinite(parsed.top)
    ) {
      return null;
    }
    return { left: Math.round(parsed.left), top: Math.round(parsed.top) };
  } catch {
    return null;
  }
}

function saveTrayPosition(position: TrayPosition): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TRAY_STORAGE_KEY, JSON.stringify(position));
  } catch {
    // Private mode or a full quota: the tray still moves for this session.
  }
}

interface WindowTrayState {
  host: HTMLElement | null;
  count: number;
  setHost: (host: HTMLElement | null) => void;
  addPill: () => void;
  removePill: () => void;
}

export const useWindowTrayStore = create<WindowTrayState>((set) => ({
  host: null,
  count: 0,
  setHost: (host) => set({ host }),
  addPill: () => set((state) => ({ count: state.count + 1 })),
  removePill: () => set((state) => ({ count: Math.max(0, state.count - 1) })),
}));

/** Renders a minimized-window pill into the shared bottom tray. */
export function WindowTrayPortal({ children }: { children: React.ReactNode }) {
  const host = useWindowTrayStore((state) => state.host);
  const addPill = useWindowTrayStore((state) => state.addPill);
  const removePill = useWindowTrayStore((state) => state.removePill);

  useEffect(() => {
    addPill();
    return () => removePill();
  }, [addPill, removePill]);

  return host ? createPortal(children, host) : null;
}

export function TrayPill({
  title,
  detail,
  icon,
  accent,
  done = false,
  error = false,
  onRestore,
  onClose,
  restoreLabel,
  pillTitle,
}: {
  title?: string;
  detail?: React.ReactNode;
  icon?: React.ReactNode;
  accent?: string;
  done?: boolean;
  error?: boolean;
  onRestore: () => void;
  onClose?: () => void;
  restoreLabel?: string;
  pillTitle?: string;
}) {
  const t = useT();
  const label = restoreLabel ?? title ?? t('ws.tray.panel');
  return (
    <div
      role="button"
      tabIndex={0}
      data-window-tray-pill="true"
      aria-label={t('ws.tray.restore', { label })}
      title={pillTitle ?? t('ws.tray.restore', { label })}
      onClick={(event) => {
        event.stopPropagation();
        onRestore();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          onRestore();
        }
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 30,
        maxWidth: 360,
        padding: onClose ? '0 5px 0 10px' : '0 10px',
        borderRadius: 999,
        border: `1px solid ${error ? cssVar('danger-border') : cssVar('border-strong')}`,
        background: error ? cssVar('danger-soft') : cssVar('chrome-inset'),
        color: cssVar('text'),
        cursor: 'pointer',
        flexShrink: 0,
        boxSizing: 'border-box',
      }}
    >
      {icon ? (
        <span
          aria-hidden="true"
          style={{ display: 'inline-flex', alignItems: 'center', color: error ? cssVar('danger') : accent, flexShrink: 0 }}
        >
          {icon}
        </span>
      ) : null}
      {title ? (
        <span
          style={{
            minWidth: 0,
            maxWidth: 170,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: 11.5,
            fontWeight: 600,
          }}
        >
          {title}
        </span>
      ) : null}
      {detail ? (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: 10.5,
            color: error ? cssVar('danger') : cssVar('text-muted'),
            fontWeight: error ? 600 : 400,
            flexShrink: 1,
          }}
        >
          {detail}
        </span>
      ) : null}
      {error ? (
        <AlertCircle size={13} style={{ color: cssVar('danger'), flexShrink: 0 }} />
      ) : done ? (
        <CheckCircle2 size={12} style={{ color: '#22c55e', flexShrink: 0 }} />
      ) : null}
      {onClose ? (
        <button
          type="button"
          aria-label={t('ws.tray.close', { label })}
          title={t('ws.tray.close', { label })}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 18,
            height: 18,
            padding: 0,
            marginLeft: 2,
            borderRadius: 999,
            border: 'none',
            background: 'transparent',
            color: cssVar('text-muted'),
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <X size={12} strokeWidth={2.2} />
        </button>
      ) : null}
    </div>
  );
}

export function MinimizedWindowTray() {
  const t = useT();
  const setHost = useWindowTrayStore((state) => state.setHost);
  const count = useWindowTrayStore((state) => state.count);
  const outerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<TrayPosition | null>(readTrayPosition);
  const positionRef = useRef<TrayPosition | null>(position);
  positionRef.current = position;
  const suppressClickUntil = useRef(0);

  useEffect(() => {
    setHost(hostRef.current);
    return () => setHost(null);
  }, [setHost]);

  // Keep a dragged tray on screen after a window resize.
  useEffect(() => {
    const clamp = () => {
      const el = outerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setPosition((current) => {
        if (!current) return current;
        const left = Math.min(
          Math.max(8, current.left),
          Math.max(8, window.innerWidth - rect.width - 8),
        );
        const top = Math.min(
          Math.max(8, current.top),
          Math.max(8, window.innerHeight - rect.height - 8),
        );
        return left === current.left && top === current.top ? current : { left, top };
      });
    };
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, []);

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const el = outerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;

    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true;
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
      const next: TrayPosition = {
        left: Math.round(Math.min(maxLeft, Math.max(8, rect.left + dx))),
        top: Math.round(Math.min(maxTop, Math.max(8, rect.top + dy))),
      };
      positionRef.current = next;
      setPosition(next);
      moveEvent.preventDefault();
    };

    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!moved) return;
      // A drag across a pill must not also restore that window.
      suppressClickUntil.current = performance.now() + 350;
      if (positionRef.current) saveTrayPosition(positionRef.current);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const outerStyle: React.CSSProperties = {
    position: 'fixed',
    zIndex: 205,
    display: count > 0 ? 'flex' : 'none',
    alignItems: 'center',
    gap: 4,
    padding: '4px 6px 4px 4px',
    maxWidth: 'calc(100vw - 16px)',
    borderRadius: 999,
    background: cssVar('chrome'),
    border: `1px solid ${cssVar('border-strong')}`,
    boxShadow: cssVar('shadow'),
    cursor: 'grab',
    touchAction: 'none',
    userSelect: 'none',
    ...(position
      ? { left: position.left, top: position.top }
      : {
          left: '50%',
          transform: 'translateX(-50%)',
          bottom: TIMELINE_HEIGHT_PX + 10,
        }),
  };

  return (
    <div
      ref={outerRef}
      data-window-tray="true"
      onPointerDown={beginDrag}
      onClickCapture={(event) => {
        if (performance.now() < suppressClickUntil.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      style={outerStyle}
    >
      <span
        aria-hidden="true"
        title={t('ws.tray.dragToMove')}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          color: cssVar('text-muted'),
          cursor: 'grab',
          flexShrink: 0,
          padding: '0 2px',
        }}
      >
        <GripVertical size={12} />
      </span>
      <div
        ref={hostRef}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flexWrap: 'wrap',
          justifyContent: 'flex-end',
          minWidth: 0,
        }}
      />
    </div>
  );
}
