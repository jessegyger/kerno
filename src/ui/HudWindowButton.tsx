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
  keepInputFocus,
  children,
  style,
}: {
  onClick: () => void;
  title: string;
  ariaLabel: string;
  pressed?: boolean;
  keepInputFocus?: boolean;
  children: React.ReactNode;
  style?: React.CSSProperties;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={pressed}
      title={title}
      data-keep-input-focus={keepInputFocus ? '' : undefined}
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
