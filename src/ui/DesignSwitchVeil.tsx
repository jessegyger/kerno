/**
 * Compact, non-blocking status pill shown while a design is being downloaded
 * or opened, so the workspace and chrome stay visible instead of blanking out.
 */
import { useT } from '../i18n';
import { useDesignStore } from '../session/designStore';
import { BUSY_BOTTOM } from './chromeLayout';
import { cssVar } from './theme';

export function DesignSwitchVeil() {
  const switching = useDesignStore((s) => s.switching);
  const t = useT();
  if (!switching) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t('ws.switch.openingAria', { name: switching })}
      style={{
        position: 'fixed',
        right: 12,
        bottom: BUSY_BOTTOM,
        zIndex: 52,
        pointerEvents: 'none',
        userSelect: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        maxWidth: 260,
        boxSizing: 'border-box',
        padding: '7px 11px',
        borderRadius: 10,
        background: cssVar('surface'),
        border: `1px solid ${cssVar('border')}`,
        boxShadow: cssVar('shadow'),
        backdropFilter: 'blur(8px)',
        color: cssVar('text'),
        fontSize: 11.5,
        fontWeight: 500,
        lineHeight: 1.2,
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <style>{`@keyframes gcad-switch-spin { to { transform: rotate(360deg); } }`}</style>
      <span
        aria-hidden="true"
        style={{
          width: 11,
          height: 11,
          borderRadius: '50%',
          border: `2px solid ${cssVar('border-strong')}`,
          borderTopColor: cssVar('accent'),
          animation: 'gcad-switch-spin 0.75s linear infinite',
          flexShrink: 0,
        }}
      />
      <span
        style={{
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {t('ws.switch.opening', { name: switching })}
      </span>
    </div>
  );
}
