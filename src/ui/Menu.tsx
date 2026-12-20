/**
 * Unified theme-driven dropdown and context menu primitives.
 * Shared across the toolbar menus, Browser context menus, and Timeline / Viewport menus.
 */
import { useState, type CSSProperties, type PointerEventHandler, type ReactNode } from 'react';
import { cssVar } from './theme';

export const menuPanelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  width: 'max-content',
  minWidth: 152,
  padding: 6,
  borderRadius: 10,
  background: cssVar('chrome-inset'),
  border: `1px solid ${cssVar('border')}`,
  boxShadow: cssVar('shadow'),
  color: cssVar('text'),
  pointerEvents: 'auto',
};

export const menuDividerStyle: CSSProperties = {
  height: 1,
  background: cssVar('divider'),
  margin: '4px 6px',
};

export function menuItemStyle({
  active = false,
  danger = false,
  disabled = false,
  hovered = false,
  compact = false,
}: {
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  hovered?: boolean;
  compact?: boolean;
} = {}): CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: compact ? 8 : 10,
    width: '100%',
    minHeight: compact ? 28 : 36,
    padding: compact ? '4px 10px' : '7px 10px',
    border: 'none',
    borderRadius: 6,
    background: active
      ? cssVar('accent-soft')
      : hovered && !disabled
        ? danger
          ? cssVar('danger-soft')
          : cssVar('hover-fill')
        : 'transparent',
    color: disabled
      ? cssVar('text-disabled')
      : danger
        ? cssVar('danger')
        : active
          ? cssVar('accent')
          : cssVar('text'),
    fontSize: 13,
    fontWeight: 500,
    textAlign: 'left',
    cursor: disabled ? 'not-allowed' : 'pointer',
    whiteSpace: 'nowrap',
  };
}

export function MenuItem({
  children,
  onClick,
  onPointerDown,
  onMouseEnter,
  onMouseLeave,
  danger = false,
  active = false,
  disabled = false,
  compact = true,
  role = 'menuitem',
  style,
}: {
  children: ReactNode;
  onClick: () => void;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  danger?: boolean;
  active?: boolean;
  disabled?: boolean;
  compact?: boolean;
  role?: 'menuitem' | 'menuitemcheckbox';
  style?: CSSProperties;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      role={role}
      disabled={disabled}
      onMouseEnter={() => {
        setHovered(true);
        onMouseEnter?.();
      }}
      onMouseLeave={() => {
        setHovered(false);
        onMouseLeave?.();
      }}
      onPointerDown={onPointerDown}
      onClick={onClick}
      style={{
        ...menuItemStyle({ active, danger, disabled, hovered, compact }),
        ...style,
      }}
    >
      {children}
    </button>
  );
}
