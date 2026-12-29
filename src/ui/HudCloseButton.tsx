import React from 'react';
import { X } from 'lucide-react';
import { useT } from '../i18n';
import { hudCloseBtnStyle } from './hudStyles';

export function HudCloseButton({
  onClick,
  title,
  ariaLabel,
  style,
}: {
  onClick: () => void;
  title?: string;
  ariaLabel?: string;
  style?: React.CSSProperties;
}) {
  const t = useT();
  const resolvedTitle = title ?? t('hud.closeTitle');
  const resolvedAriaLabel = ariaLabel ?? t('ws.hud.closeTool');
  return (
    <button
      type="button"
      aria-label={resolvedAriaLabel}
      title={resolvedTitle}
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
