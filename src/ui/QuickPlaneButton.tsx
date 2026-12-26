import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  useConstructionPlaneStore,
  type QuickPlaneKind,
} from '../construction/constructionPlaneSession';
import { resolveDocumentConstructionPlanes } from '../construction/planes';
import { useDocumentStore } from '../core/commands/store';
import type { PrimitivePlane } from '../solid/sphere';
import { MenuItem, menuPanelStyle } from './Menu';
import { useHudLayout } from './ToolHudShell';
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

function PlanePlusIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      style={{ display: 'block' }}
    >
      {/* Tilted construction plane diamond */}
      <path
        d="M9 3.2L15.2 7.2L9 11.2L2.8 7.2L9 3.2Z"
        fill="currentColor"
        fillOpacity={0.18}
        stroke="currentColor"
        strokeWidth={1.35}
        strokeLinejoin="round"
      />
      {/* Corner + badge */}
      <path
        d="M13.5 11.2V16.2M11 13.7H16"
        stroke="currentColor"
        strokeWidth={1.7}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function QuickPlaneButton({
  toolLabel,
  onLaunch,
  title = 'New construction plane (returns here with it selected)',
}: {
  toolLabel: string;
  onLaunch: (kind: QuickPlaneKind) => void;
  title?: string;
}) {
  const layout = useHudLayout();
  const size = layout === 'vertical' ? 30 : 26;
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
        aria-label="New construction plane"
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggle}
        style={{
          width: size,
          height: size,
          boxSizing: 'border-box',
          padding: 0,
          borderRadius: 6,
          border: `1px solid ${open ? cssVar('palette-construction') : cssVar('border')}`,
          background: open
            ? `color-mix(in srgb, ${cssVar('palette-construction')} 18%, transparent)`
            : cssVar('section-bg'),
          color: open ? cssVar('palette-construction') : cssVar('text-muted'),
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <PlanePlusIcon size={layout === 'vertical' ? 16 : 15} />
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

/** Resolve a newly created construction plane ID into a PrimitivePlane frame for primitive tools. */
export function resolveQuickPrimitivePlane(planeId: string | null): PrimitivePlane | null {
  if (!planeId) return null;
  const resolved = resolveDocumentConstructionPlanes(useDocumentStore.getState().document).find(
    (p) => p.id === planeId,
  );
  if (!resolved) return null;
  return {
    kind: 'construction',
    constructionId: resolved.id,
    origin: resolved.origin,
    x: resolved.x,
    y: resolved.y,
    normal: resolved.normal,
  };
}
