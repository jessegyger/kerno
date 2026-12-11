import { useEffect, useRef, type CSSProperties } from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';

export interface ViewCubeAdjustAnchor {
  x: number;
  y: number;
  radius: number;
  size: number;
  isMobile: boolean;
  resizing: boolean;
}

interface ViewCubeAdjusterProps {
  menu: { x: number; y: number } | null;
  adjustOpen: boolean;
  anchor: ViewCubeAdjustAnchor | null;
  isMobile: boolean;
  onCloseMenu: () => void;
  onOpenAdjust: () => void;
  onCloseAdjust: () => void;
}

export function ViewCubeAdjuster({
  menu,
  adjustOpen,
  anchor,
  isMobile,
  onCloseMenu,
  onOpenAdjust,
  onCloseAdjust,
}: ViewCubeAdjusterProps) {
  const viewCube = useSettingsStore((s) => s.viewCube);
  const resetViewCube = useSettingsStore((s) => s.resetViewCube);
  const menuRef = useRef<HTMLDivElement>(null);

  const activeMobile = anchor?.isMobile ?? isMobile;
  const isCustomized = activeMobile
    ? viewCube.mobileSize !== undefined || viewCube.mobileRight !== undefined || viewCube.mobileTop !== undefined
    : viewCube.size !== undefined || viewCube.right !== undefined || viewCube.top !== undefined;

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onCloseMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseMenu();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menu, onCloseMenu]);

  useEffect(() => {
    if (!adjustOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseAdjust();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [adjustOpen, onCloseAdjust]);

  const menuLeft = menu ? Math.min(Math.max(8, menu.x), Math.max(8, window.innerWidth - 176)) : 0;
  const menuTop = menu ? Math.min(Math.max(8, menu.y), Math.max(8, window.innerHeight - 90)) : 0;

  let pillLeft = 0;
  let pillTop = 0;
  if (adjustOpen && anchor) {
    const pillHalfW = 72;
    pillLeft = Math.min(Math.max(pillHalfW + 8, anchor.x), Math.max(pillHalfW + 8, window.innerWidth - pillHalfW - 8));
    const belowTop = anchor.y + anchor.radius + 8;
    const maxBottom = window.innerHeight - 68;
    pillTop = belowTop <= maxBottom ? belowTop : Math.max(8, anchor.y - anchor.radius - 36);
  }

  return (
    <>
      {menu && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="ViewCube menu"
          style={{ ...menuBox, left: menuLeft, top: menuTop }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              onOpenAdjust();
            }}
            style={menuItemBtn}
          >
            <SlidersHorizontal size={13} style={{ color: cssVar('accent'), flexShrink: 0 }} />
            <span>Adjust Cube…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!isCustomized}
            onClick={() => {
              resetViewCube(activeMobile ? 'mobile' : 'desktop');
              onCloseMenu();
            }}
            style={{ ...menuItemBtn, opacity: isCustomized ? 1 : 0.42, cursor: isCustomized ? 'pointer' : 'default' }}
          >
            <RotateCcw size={13} style={{ color: cssVar('text-muted'), flexShrink: 0 }} />
            <span>Reset Cube</span>
          </button>
        </div>
      )}
      {adjustOpen && anchor && (
        <div
          role="toolbar"
          aria-label="Adjust ViewCube"
          style={{ ...attachedBar, left: pillLeft, top: pillTop }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {anchor.resizing && <span style={sizeBadge}>{anchor.size}px</span>}
          <button
            type="button"
            disabled={!isCustomized}
            title="Reset size and position"
            onClick={() => resetViewCube(activeMobile ? 'mobile' : 'desktop')}
            style={{ ...secondaryBtn, opacity: isCustomized ? 1 : 0.45, cursor: isCustomized ? 'pointer' : 'default' }}
          >
            <RotateCcw size={11} />
            Reset
          </button>
          <button type="button" onClick={onCloseAdjust} style={primaryBtn}>
            Done
          </button>
        </div>
      )}
    </>
  );
}

const menuBox: CSSProperties = {
  position: 'fixed',
  minWidth: 164,
  padding: 4,
  borderRadius: 8,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('chrome'),
  boxShadow: cssVar('shadow'),
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  zIndex: 215,
};

const menuItemBtn: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  height: 28,
  padding: '0 8px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 12,
  cursor: 'pointer',
  textAlign: 'left',
};

const attachedBar: CSSProperties = {
  position: 'fixed',
  transform: 'translateX(-50%)',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '3px 4px',
  borderRadius: 8,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('chrome'),
  boxShadow: cssVar('shadow'),
  zIndex: 210,
  userSelect: 'none',
  whiteSpace: 'nowrap',
};

const sizeBadge: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
  color: cssVar('accent'),
  padding: '0 4px',
};

const secondaryBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  height: 22,
  padding: '0 7px',
  borderRadius: 5,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 11,
  fontWeight: 500,
  cursor: 'pointer',
};

const primaryBtn: CSSProperties = {
  height: 22,
  padding: '0 9px',
  borderRadius: 5,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('accent'),
  color: cssVar('accent-text'),
  font: 'inherit',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
};
