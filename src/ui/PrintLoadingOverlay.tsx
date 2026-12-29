import { useT } from '../i18n';
import { usePrintStore } from '../print/printStore';
import { cssVar } from './theme';

export function PrintLoadingOverlay() {
  const t = useT();
  const loadProgress = usePrintStore((s) => s.loadProgress);
  const loadDetail = usePrintStore((s) => s.loadDetail);
  const selectedCount = usePrintStore((s) => s.bodies.filter((b) => b.selected).length);

  const pct = Math.max(4, Math.min(100, Math.round((loadProgress ?? 0.08) * 100)));
  const heading =
    selectedCount > 1
      ? t('paf.print.preparingMany', { count: selectedCount })
      : selectedCount === 1
        ? t('paf.print.preparingOne')
        : t('paf.print.preparingMeshes');

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 2,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        background: 'rgba(0,0,0,0.32)',
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          minWidth: 250,
          maxWidth: 360,
          padding: '14px 18px',
          borderRadius: 10,
          background: cssVar('surface-solid'),
          border: `1px solid ${cssVar('border')}`,
          boxShadow: cssVar('shadow'),
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              width: 18,
              height: 18,
              flex: 'none',
              borderRadius: '50%',
              border: `2.5px solid ${cssVar('border')}`,
              borderTopColor: cssVar('accent'),
              animation: 'gcad-print-spin 0.9s linear infinite',
            }}
          />
          <span style={{ fontSize: 12, fontWeight: 600, color: cssVar('text'), flex: 1 }}>
            {heading}
          </span>
          <span style={{ fontSize: 11, color: cssVar('text-faint'), fontVariantNumeric: 'tabular-nums' }}>
            {pct}%
          </span>
        </div>
        <div
          style={{
            height: 5,
            borderRadius: 99,
            background: cssVar('chrome-inset'),
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${pct}%`,
              height: '100%',
              borderRadius: 99,
              background: cssVar('accent'),
              transition: 'width 180ms ease-out',
            }}
          />
        </div>
        <span
          style={{
            fontSize: 11,
            color: cssVar('text-muted'),
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {loadDetail || t('paf.print.preparingMeshesShort')}
        </span>
      </div>
    </div>
  );
}
