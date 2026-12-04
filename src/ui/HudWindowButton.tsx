import React from 'react';
import { hudCloseBtnStyle } from './hudStyles';

/**
 * A window-chrome button (minimize / maximize / restore) that matches the close button.
 * Pointer and double-click stay off the drag handle behind it.
 */
export function HudWindowButton({
  onClick,
  title,
  ariaLabel,
  pressed,
  children,
  style,
}: {
  onClick: () => void;
  title: string;
  ariaLabel: string;
  pressed?: boolean;
  children: React.ReactNode;
  style?: React.CSSProperties;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={pressed}
      title={title}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.preventDefault()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      style={style ? { ...hudCloseBtnStyle, ...style } : hudCloseBtnStyle}
    >
      {children}
    </button>
  );
}
