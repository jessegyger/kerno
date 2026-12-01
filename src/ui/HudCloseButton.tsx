import React from 'react';
import { X } from 'lucide-react';
import { hudCloseBtnStyle } from './hudStyles';

export function HudCloseButton({
  onClick,
  title = 'Close (Esc)',
  ariaLabel = 'Close tool',
  style,
}: {
  onClick: () => void;
  title?: string;
  ariaLabel?: string;
  style?: React.CSSProperties;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      title={title}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      style={style ? { ...hudCloseBtnStyle, ...style } : hudCloseBtnStyle}
    >
      <X size={14} />
    </button>
  );
}
