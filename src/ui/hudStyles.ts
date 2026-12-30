/**
 * Unified theme-driven HUD primitives.
 * Every tool HUD shares the same chrome surface, inputs, buttons, and borders,
 * while its accent color comes from its category palette token (solid, sketch,
 * constraints, construction, or analysis).
 */
import type { CSSProperties } from 'react';
import { cssVar } from './theme';
import { HUD_BOTTOM } from './chromeLayout';

export type HudCategory = 'solid' | 'primitives' | 'plugins' | 'sketch' | 'constraints' | 'construction' | 'analysis';

export function hudAccent(category: HudCategory): string {
  return cssVar(`palette-${category}`);
}

export const hudPanelStyle: CSSProperties = {
  position: 'absolute',
  left: '50%',
  bottom: HUD_BOTTOM,
  transform: 'translateX(-50%)',
  zIndex: 70,
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  justifyContent: 'center',
  gap: 8,
  maxWidth: 'calc(100vw - 24px)',
  padding: '8px 8px 8px 12px',
  background: cssVar('chrome-inset'),
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 10,
  boxShadow: cssVar('shadow'),
  color: cssVar('text'),
};

export const hudCompactPanelStyle: CSSProperties = {
  ...hudPanelStyle,
  flexDirection: 'column',
  alignItems: 'center',
  gap: 4,
  width: 'max-content',
  padding: '7px 9px 7px 12px',
};

export function hudTitleStyle(category: HudCategory, bold = false): CSSProperties {
  return {
    fontSize: 12,
    fontWeight: bold ? 600 : 500,
    color: hudAccent(category),
    letterSpacing: '0.02em',
    whiteSpace: 'nowrap',
  };
}

export function hudFieldBoxStyle(category: HudCategory, hot: boolean): CSSProperties {
  const accent = hudAccent(category);
  return {
    display: 'inline-flex',
    alignItems: 'center',
    height: 28,
    background: cssVar('input-bg'),
    border: `1px solid ${hot ? accent : cssVar('border')}`,
    boxShadow: hot ? `0 0 0 1px ${accent}` : 'none',
    borderRadius: 6,
    overflow: 'hidden',
  };
}

export const hudInputStyle: CSSProperties = {
  width: 64,
  height: '100%',
  background: 'transparent',
  border: 'none',
  padding: '0 4px 0 8px',
  outline: 'none',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 13,
  fontWeight: 500,
  color: cssVar('text'),
  textAlign: 'right',
};

export const hudUnitStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: cssVar('text-muted'),
  paddingRight: 7,
  userSelect: 'none',
};

export function hudModeBtnStyle(category: HudCategory, active: boolean): CSSProperties {
  const accent = hudAccent(category);
  return {
    height: 28,
    padding: '0 8px',
    borderRadius: 6,
    border: `1px solid ${active ? accent : cssVar('border')}`,
    background: active ? `color-mix(in srgb, ${accent} 16%, transparent)` : cssVar('section-bg'),
    color: active ? accent : cssVar('text'),
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

export function hudCommitBtnStyle(category: HudCategory, disabled = false): CSSProperties {
  const accent = hudAccent(category);
  return {
    height: 28,
    padding: '0 10px',
    borderRadius: 6,
    border: `1px solid ${accent}`,
    background: accent,
    color: cssVar('accent-text'),
    fontSize: 12,
    fontWeight: 600,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.45 : 1,
    whiteSpace: 'nowrap',
  };
}

export const hudCancelBtnStyle: CSSProperties = {
  height: 28,
  padding: '0 9px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

export const hudCloseBtnStyle: CSSProperties = {
  width: 26,
  height: 26,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  cursor: 'pointer',
  flexShrink: 0,
};

export function hudStatusPillStyle(category: HudCategory, active: boolean, filled = active): CSSProperties {
  const accent = hudAccent(category);
  return {
    display: 'inline-flex',
    alignItems: 'center',
    height: 28,
    padding: '0 2px',
    borderRadius: 6,
    background: active
      ? `color-mix(in srgb, ${accent} 16%, transparent)`
      : filled
        ? `color-mix(in srgb, ${accent} 9%, transparent)`
        : cssVar('section-bg'),
    border: `1px solid ${
      active
        ? accent
        : filled
          ? `color-mix(in srgb, ${accent} 38%, transparent)`
          : cssVar('border')
    }`,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
  };
}

export const hudStepsGroupStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'stretch',
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 7,
  overflow: 'hidden',
  flexShrink: 0,
};

export function hudStepSegmentStyle(category: HudCategory, on: boolean, borderLeft: boolean): CSSProperties {
  const accent = hudAccent(category);
  return {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '4px 9px',
    borderLeft: borderLeft ? `1px solid ${cssVar('border')}` : 'none',
    background: on ? `color-mix(in srgb, ${accent} 16%, transparent)` : cssVar('section-bg'),
    color: on ? accent : cssVar('text-muted'),
    fontSize: 11,
    fontWeight: 500,
    letterSpacing: '0.02em',
    whiteSpace: 'nowrap',
  };
}

export function hudStepHitBtnStyle(category: HudCategory, on: boolean): CSSProperties {
  return {
    border: 'none',
    background: 'transparent',
    color: on ? hudAccent(category) : cssVar('text-faint'),
    font: 'inherit',
    fontSize: 11,
    fontWeight: on ? 600 : 500,
    padding: 0,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

export const hudCheckboxLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontSize: 12,
  color: cssVar('text-faint'),
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  userSelect: 'none',
  flexShrink: 0,
};

export function hudCheckboxInputStyle(category: HudCategory): CSSProperties {
  return {
    margin: 0,
    cursor: 'pointer',
    accentColor: hudAccent(category),
  };
}

export const hudErrorStyle: CSSProperties = {
  fontSize: 11,
  color: cssVar('danger'),
  textAlign: 'center',
};
