import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus } from 'lucide-react';
import {
  useConstructionPlaneStore,
  type QuickPlaneKind,
} from '../construction/constructionPlaneSession';
import { MenuItem, menuPanelStyle } from './Menu';
import { cssVar } from './theme';

const QUICK_PLANE_OPTIONS: { kind: QuickPlaneKind; label: string; hint: string }[] = [
  { kind: 'midplane', label: 'Midplane', hint: 'Between 2 faces' },
  { kind: 'offset', label: 'Offset Plane', hint: 'Face + distance' },
  { kind: 'angle', label: 'Plane at Angle', hint: 'Edge/axis + angle' },
  { kind: 'threePoints', label: '3 Points', hint: 'Through 3 points' },
  { kind: 'twoEdges', label: '2 Edges', hint: 'Through 2 edges' },
  { kind: 'alongPath', label: 'Along Path', hint: 'Normal to curve' },
  { kind: 'tangent', label: 'Tangent Plane', hint: 'To cylinder face' },
];

export function QuickPlaneButton({
  toolLabel,
  onLaunch,
  title = 'Create a new construction plane and jump right back here with it selected',
}: {
  toolLabel: string;
  onLaunch: (kind: QuickPlaneKind) => void;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 12, top: 64 });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const toggle = () => {
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const menuW = 212;
      const menuH = 260;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuW - 8));
      const preferBelow = rect.bottom + 6 + menuH <= window.innerHeight - 8;
      const top = preferBelow ? rect.bottom + 6 : Math.max(8, rect.top - menuH - 6);
      setPos({ left, top });
    }
    setOpen((v) => !v);
  };

  const menu =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`New plane for ${toolLabel}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={{
              ...menuPanelStyle,
              position: 'fixed',
              left: pos.left,
              top: pos.top,
              width: 212,
              maxHeight: 'calc(100dvh - 24px)',
              overflowY: 'auto',
              scrollbarWidth: 'thin',
              scrollbarColor: 'var(--gcad-border-strong) transparent',
              zIndex: 420,
            }}
          >
            <div
              style={{
                padding: '3px 8px 4px',
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.05em',
                textTransform: 'uppercase',
                color: cssVar('text-faint'),
              }}
            >
              Quick Plane → {toolLabel}
            </div>
            {QUICK_PLANE_OPTIONS.map((opt) => (
              <MenuItem
                key={opt.kind}
                onClick={() => {
                  setOpen(false);
                  onLaunch(opt.kind);
                }}
              >
                <span style={{ flex: 1, fontWeight: 600 }}>{opt.label}</span>
                <span style={{ fontSize: 10, color: cssVar('text-faint') }}>{opt.hint}</span>
              </MenuItem>
            ))}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggle}
        style={{
          height: 26,
          padding: '0 7px',
          borderRadius: 6,
          border: `1px solid ${open ? cssVar('accent') : cssVar('border')}`,
          background: open ? cssVar('accent-soft') : cssVar('section-bg'),
          color: open ? cssVar('accent') : cssVar('text'),
          fontSize: 11,
          fontWeight: 600,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <Plus size={12} strokeWidth={2.5} />
        <span>Plane</span>
      </button>
      {menu}
    </>
  );
}

/**
 * Helper to launch any construction plane tool in nested mode and hop straight back
 * to the caller via `onComplete(newPlaneId | null)`.
 */
export function launchQuickPlane(
  kind: QuickPlaneKind,
  label: string,
  onComplete: (planeId: string | null) => void,
): void {
  useConstructionPlaneStore.getState().openQuickPlane(kind, { label, onComplete });
}
