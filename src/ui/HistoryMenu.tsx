/**
 * Compact Undo / Redo history dropdown.
 * Shows redoable steps above a "Current" divider and undoable steps below.
 * Hovering highlights the exact range of steps that will be undone or redone in one click.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Redo2, Undo2 } from 'lucide-react';
import type { UndoRedoStep } from '../core/commands/store';
import { useT } from '../i18n';
import { menuDividerStyle, menuPanelStyle } from './Menu';
import { cssVar } from './theme';
import { Z_MENU } from './windowFocus';

export interface HistoryMenuProps {
  x: number;
  y: number;
  undoStack: UndoRedoStep[];
  redoStack: UndoRedoStep[];
  onUndoSteps: (count: number) => void;
  onRedoSteps: (count: number) => void;
  onClose: () => void;
}

type HoverTarget = { dir: 'undo' | 'redo'; count: number } | null;

export function HistoryMenu({
  x,
  y,
  undoStack,
  redoStack,
  onUndoSteps,
  onRedoSteps,
  onClose,
}: HistoryMenuProps) {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverTarget>(null);

  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  if (undoStack.length === 0 && redoStack.length === 0) return null;

  // Redo steps displayed furthest-future at top down to next-redo (redoStack[0]) just above Current.
  const redoItems = redoStack
    .map((step, idx) => ({ step, count: idx + 1 }))
    .reverse();

  // Undo steps displayed most-recent (undoStack[length - 1]) at top down to oldest.
  const undoItems = undoStack
    .map((step, idx) => ({ step, count: undoStack.length - idx }))
    .reverse();

  const maxLeft = typeof window !== 'undefined' ? window.innerWidth - 268 : x;
  const maxTop = typeof window !== 'undefined' ? window.innerHeight - 340 : y;

  const statusText = hover
    ? hover.dir === 'undo'
      ? t(hover.count === 1 ? 'ws.history.undoStep' : 'ws.history.undoSteps', { count: hover.count })
      : t(hover.count === 1 ? 'ws.history.redoStep' : 'ws.history.redoSteps', { count: hover.count })
    : t('ws.history.summary', { undo: undoStack.length, redo: redoStack.length });

  const panel = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('ws.history.ariaLabel')}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onMouseLeave={() => setHover(null)}
      style={{
        ...menuPanelStyle,
        background: cssVar('surface-solid'),
        position: 'fixed',
        left: Math.max(8, Math.min(x, maxLeft)),
        top: Math.max(8, Math.min(y, maxTop)),
        width: 'max-content',
        minWidth: 168,
        maxWidth: 260,
        padding: 4,
        zIndex: Z_MENU,
      }}
    >
      <div
        className="gcad-chrome-scroll"
        style={{
          maxHeight: 268,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
        }}
      >
        {redoItems.map(({ step, count }) => {
          const highlighted = hover?.dir === 'redo' && count <= hover.count;
          const isTarget = hover?.dir === 'redo' && count === hover.count;
          return (
            <button
              key={`redo-${count}`}
              type="button"
              role="menuitem"
              onMouseEnter={() => setHover({ dir: 'redo', count })}
              onClick={() => {
                onRedoSteps(count);
                onClose();
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                width: '100%',
                border: 'none',
                borderRadius: 5,
                padding: '5px 8px',
                background: isTarget
                  ? cssVar('accent-soft')
                  : highlighted
                    ? cssVar('hover-fill')
                    : 'transparent',
                color: highlighted ? cssVar('accent') : cssVar('text-muted'),
                fontFamily: 'inherit',
                fontSize: 12,
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              <Redo2 size={11} style={{ flex: 'none', opacity: highlighted ? 1 : 0.65 }} />
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {step.label || t('ws.history.action')}
              </span>
              {isTarget && (
                <span style={{ flex: 'none', fontSize: 10, opacity: 0.85 }}>+{count}</span>
              )}
            </button>
          );
        })}

        {redoItems.length > 0 && undoItems.length > 0 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '3px 6px',
              userSelect: 'none',
            }}
          >
            <div style={{ flex: 1, height: 1, background: cssVar('border') }} />
            <span style={{ fontSize: 10, color: cssVar('text-faint'), letterSpacing: '0.04em' }}>
              {t('ws.history.current')}
            </span>
            <div style={{ flex: 1, height: 1, background: cssVar('border') }} />
          </div>
        )}

        {undoItems.map(({ step, count }) => {
          const highlighted = hover?.dir === 'undo' && count <= hover.count;
          const isTarget = hover?.dir === 'undo' && count === hover.count;
          return (
            <button
              key={`undo-${count}`}
              type="button"
              role="menuitem"
              onMouseEnter={() => setHover({ dir: 'undo', count })}
              onClick={() => {
                onUndoSteps(count);
                onClose();
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                width: '100%',
                border: 'none',
                borderRadius: 5,
                padding: '5px 8px',
                background: isTarget
                  ? cssVar('accent-soft')
                  : highlighted
                    ? cssVar('hover-fill')
                    : 'transparent',
                color: isTarget ? cssVar('accent') : cssVar('text'),
                fontFamily: 'inherit',
                fontSize: 12,
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              <Undo2 size={11} style={{ flex: 'none', opacity: highlighted ? 1 : 0.6 }} />
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {step.label || t('ws.history.action')}
              </span>
              {isTarget && (
                <span style={{ flex: 'none', fontSize: 10, opacity: 0.85 }}>-{count}</span>
              )}
            </button>
          );
        })}
      </div>

      <div style={menuDividerStyle} />
      <div
        style={{
          padding: '2px 8px 3px',
          fontSize: 11,
          color: hover ? cssVar('accent') : cssVar('text-faint'),
          fontWeight: hover ? 500 : 400,
          userSelect: 'none',
          whiteSpace: 'nowrap',
        }}
      >
        {statusText}
      </div>
    </div>
  );

  if (typeof document === 'undefined') return panel;
  return createPortal(panel, document.body);
}
