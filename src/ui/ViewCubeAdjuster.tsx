import { useEffect, useRef, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { BookmarkCheck, Check, Home, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import { Z_MENU } from './windowFocus';
import { useT } from '../i18n';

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
  designId: string;
  onCloseMenu: () => void;
  onOpenAdjust: () => void;
  onCloseAdjust: () => void;
  onGoHome: () => void;
  onSetHome: () => void;
  onResetHome: () => void;
}

export function ViewCubeAdjuster({
  menu,
  adjustOpen,
  anchor,
  isMobile,
  designId,
  onCloseMenu,
  onOpenAdjust,
  onCloseAdjust,
  onGoHome,
  onSetHome,
  onResetHome,
}: ViewCubeAdjusterProps) {
  const t = useT();
  const viewCube = useSettingsStore((s) => s.viewCube);
  const resetViewCube = useSettingsStore((s) => s.resetViewCube);
  const homeView = useSettingsStore((s) => (designId ? s.homeViewsByDesign[designId] ?? null : null));
  const showViewCubeHome = useSettingsStore((s) => s.showViewCubeHome);
  const setShowViewCubeHome = useSettingsStore((s) => s.setShowViewCubeHome);
  const projection = useSettingsStore((s) => s.projection);
  const setProjection = useSettingsStore((s) => s.setProjection);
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

  const menuLeft = menu ? Math.min(Math.max(8, menu.x), Math.max(8, window.innerWidth - 236)) : 0;
  const menuTop = menu ? Math.min(Math.max(8, menu.y), Math.max(8, window.innerHeight - 320)) : 0;

  let pillLeft = 0;
  let pillTop = 0;
  if (adjustOpen && anchor) {
    const pillHalfW = 72;
    pillLeft = Math.min(Math.max(pillHalfW + 8, anchor.x), Math.max(pillHalfW + 8, window.innerWidth - pillHalfW - 8));
    const belowTop = anchor.y + anchor.radius + 8;
    const maxBottom = window.innerHeight - 68;
    pillTop = belowTop <= maxBottom ? belowTop : Math.max(8, anchor.y - anchor.radius - 36);
  }

  const menuNode = menu ? (
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('hudB.viewCube.menuAria')}
      style={{ ...menuBox, left: menuLeft, top: menuTop, zIndex: Z_MENU }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              onGoHome();
            }}
            style={menuItemBtn}
          >
            <Home size={13} style={{ color: cssVar('accent'), flexShrink: 0 }} />
            <span>{t('hudB.viewCube.goHome')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              onSetHome();
            }}
            style={menuItemBtn}
          >
            <BookmarkCheck size={13} style={{ color: cssVar('text-muted'), flexShrink: 0 }} />
            <span>{t('hudB.viewCube.setHome')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!homeView}
            onClick={() => {
              onCloseMenu();
              onResetHome();
            }}
            style={{ ...menuItemBtn, opacity: homeView ? 1 : 0.42, cursor: homeView ? 'pointer' : 'default' }}
          >
            <RotateCcw size={13} style={{ color: cssVar('text-muted'), flexShrink: 0 }} />
            <span>{t('hudB.viewCube.resetHome')}</span>
          </button>
          <div style={menuDivider} />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={showViewCubeHome}
            onClick={() => {
              setShowViewCubeHome(!showViewCubeHome);
              onCloseMenu();
            }}
            style={menuItemBtn}
          >
            <Check
              size={13}
              style={{
                color: showViewCubeHome ? cssVar('accent') : 'transparent',
                flexShrink: 0,
              }}
            />
            <span>{t('hudB.viewCube.showHomeOnHover')}</span>
          </button>
          <div style={menuDivider} />
          {(
            [
              ['isometric', t('hudB.viewCube.orthographic')],
              ['perspective', t('hudB.viewCube.perspective')],
              ['perspective-ortho', t('hudB.viewCube.perspectiveOrtho')],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="menuitemradio"
              aria-checked={projection === mode}
              onClick={() => {
                setProjection(mode);
                onCloseMenu();
              }}
              style={menuItemBtn}
            >
              <Check
                size={13}
                style={{
                  color: projection === mode ? cssVar('accent') : 'transparent',
                  flexShrink: 0,
                }}
              />
              <span>{label}</span>
            </button>
          ))}
          <div style={menuDivider} />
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
            <span>{t('hudB.viewCube.adjustCube')}</span>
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
            <span>{t('hudB.viewCube.resetCube')}</span>
          </button>
    </div>
  ) : null;

  return (
    <>
      {menuNode ? (typeof document !== 'undefined' ? createPortal(menuNode, document.body) : menuNode) : null}
      {adjustOpen && anchor && (
        <div
          role="toolbar"
          aria-label={t('hudB.viewCube.adjustAria')}
          style={{ ...attachedBar, left: pillLeft, top: pillTop }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {anchor.resizing && <span style={sizeBadge}>{anchor.size}px</span>}
          <button
            type="button"
            disabled={!isCustomized}
            title={t('hudB.viewCube.resetTip')}
            onClick={() => resetViewCube(activeMobile ? 'mobile' : 'desktop')}
            style={{ ...secondaryBtn, opacity: isCustomized ? 1 : 0.45, cursor: isCustomized ? 'pointer' : 'default' }}
          >
            <RotateCcw size={11} />
            {t('common.reset')}
          </button>
          <button type="button" onClick={onCloseAdjust} style={primaryBtn}>
            {t('common.done')}
          </button>
        </div>
      )}
    </>
  );
}

const menuBox: CSSProperties = {
  position: 'fixed',
  minWidth: 204,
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

const menuDivider: CSSProperties = {
  height: 1,
  margin: '3px 4px',
  background: cssVar('border'),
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
