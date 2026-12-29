import { AlertTriangle } from 'lucide-react';
import { useT } from '../i18n';
import type { BedFitCheck } from '../print/printToolMath';

export function BedOverflowBanner({
  check,
  onSetMax,
}: {
  check: BedFitCheck | null;
  onSetMax?: (() => void) | null;
}) {
  const t = useT();
  if (!check || check.fits) return null;
  return (
    <div
      role="status"
      title={t('ws.bed.exceedsTitle', {
        printer: check.printerName,
        x: check.matchedBedX,
        y: check.matchedBedY,
        z: check.bedZ,
      })}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
        padding: '4px 7px',
        borderRadius: 6,
        border: '1px solid rgba(245, 158, 11, 0.55)',
        background: 'rgba(245, 158, 11, 0.12)',
        color: '#fbbf24',
        fontSize: 10.5,
        lineHeight: 1.25,
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
        <AlertTriangle size={12} style={{ flexShrink: 0 }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {t('ws.bed.overBed', { detail: check.detail })}
        </span>
      </span>
      {onSetMax ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onSetMax}
          style={{
            flexShrink: 0,
            border: '1px solid rgba(245, 158, 11, 0.65)',
            borderRadius: 4,
            background: 'rgba(245, 158, 11, 0.22)',
            color: '#fef08a',
            fontSize: 10,
            fontWeight: 700,
            padding: '2px 6px',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          {t('ws.bed.setMax')}
        </button>
      ) : null}
    </div>
  );
}
