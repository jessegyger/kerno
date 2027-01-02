import React, { useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  Box,
  Check,
  Cloud,
  GitBranch,
  Layers,
  PenTool,
} from 'lucide-react';
import type { LibraryDesignEntry } from '../../fusion/bridge';
import { formatBytes } from '../../cloud/plans';
import { cssVar } from '../theme';
import { formatShortDate, type DesignStatusSummary } from './helpers';

export const StatusBadges: React.FC<{
  status: DesignStatusSummary;
  compact?: boolean;
}> = ({ status, compact = false }) => {
  const pill = (
    bg: string,
    fg: string,
    border: string,
    label: string,
    title: string,
    icon?: React.ReactNode,
  ) => (
    <span
      title={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        padding: compact ? '1px 5px' : '2px 6px',
        borderRadius: 999,
        fontSize: compact ? 9.5 : 10,
        fontWeight: 600,
        letterSpacing: '0.01em',
        background: bg,
        color: fg,
        border: `1px solid ${border}`,
        lineHeight: 1.3,
        whiteSpace: 'nowrap',
      }}
    >
      {icon}
      {label}
    </span>
  );

  if (!status.hasBackup && !status.hasDump && !status.hasCloud && !status.hasError && !status.skippedBackup) {
    return pill(
      cssVar('section-bg'),
      cssVar('text-faint'),
      cssVar('border'),
      'Not backed up',
      'Discovered from Fusion 360 — not backed up locally yet',
    );
  }

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
      {status.hasError &&
        pill(
          cssVar('danger-bg'),
          cssVar('danger'),
          cssVar('danger-border'),
          'Failed',
          status.errorMessage || 'Last export failed — auto-skipped in batch backup (retry individually)',
          <AlertTriangle size={9} />,
        )}
      {status.skippedBackup &&
        pill(
          cssVar('section-bg'),
          cssVar('text-muted'),
          cssVar('border-strong'),
          'Skipped',
          'Excluded from batch backups (right-click to re-include)',
        )}
      {status.hasStep &&
        pill(
          'rgba(34, 197, 94, 0.12)',
          '#22c55e',
          'rgba(34, 197, 94, 0.34)',
          'STEP',
          'Exact 3D CAD geometry (.step) archived',
        )}
      {status.hasF3d &&
        pill(
          'rgba(56, 189, 248, 0.12)',
          '#38bdf8',
          'rgba(56, 189, 248, 0.34)',
          'F3D',
          'Native Fusion 360 backup (.f3d) archived',
        )}
      {!status.hasStep && !status.hasF3d && status.hasStl &&
        pill(
          'rgba(34, 197, 94, 0.12)',
          '#22c55e',
          'rgba(34, 197, 94, 0.34)',
          'STL',
          'Mesh geometry (.stl) archived',
        )}
      {status.hasDump &&
        pill(
          status.dumpOutdated ? 'rgba(245, 158, 11, 0.14)' : 'rgba(168, 85, 247, 0.14)',
          status.dumpOutdated ? '#f59e0b' : '#c084fc',
          status.dumpOutdated ? 'rgba(245, 158, 11, 0.38)' : 'rgba(168, 85, 247, 0.36)',
          status.dumpOutdated ? 'Dump (older)' : 'Dump',
          status.dumpOutdated
            ? 'Parametric timeline & sketches archived (newer Bridge schema available)'
            : 'Full parametric timeline & sketches archived',
          <GitBranch size={9} />,
        )}
      {status.partialBackup &&
        pill(
          'rgba(245, 158, 11, 0.14)',
          '#f59e0b',
          'rgba(245, 158, 11, 0.38)',
          'Partial',
          'Incomplete or interrupted backup (missing STEP, F3D, or failed verification) — automatically healed on resume',
          <AlertTriangle size={9} />,
        )}
      {status.needsUpdate &&
        pill(
          'rgba(245, 158, 11, 0.14)',
          '#f59e0b',
          'rgba(245, 158, 11, 0.38)',
          'Newer in Fusion',
          'A newer version exists in Fusion 360',
        )}
      {status.hasCloud &&
        pill(
          'rgba(99, 102, 241, 0.12)',
          '#818cf8',
          'rgba(99, 102, 241, 0.32)',
          status.cloudOnly ? 'Cloud only' : 'Cloud',
          status.cloudOnly ? 'Stored in Cloud Vault (not downloaded locally yet)' : 'Synced to Cloud Vault',
          <Cloud size={9} />,
        )}
      {status.hasError && (
        <span
          title="Last export reported an error"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            color: cssVar('danger'),
          }}
        >
          <AlertTriangle size={11} />
        </span>
      )}
    </span>
  );
};

interface CardProps {
  entry: LibraryDesignEntry;
  status: DesignStatusSummary;
  thumbUrl?: string;
  active: boolean;
  selected: boolean;
  anySelected: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  onToggleSelect: (e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  cardRef?: (el: HTMLDivElement | null) => void;
}

export const DesignGalleryCard: React.FC<CardProps> = React.memo(({
  entry,
  status,
  thumbUrl,
  active,
  selected,
  anySelected,
  onClick,
  onDoubleClick,
  onToggleSelect,
  onContextMenu,
  cardRef,
}) => {
  const [hovered, setHovered] = useState(false);
  const showCheckbox = selected || anySelected || hovered;
  const isUnbacked = !status.hasBackup && !status.hasDump;

  const borderColor = active
    ? cssVar('accent')
    : selected
      ? cssVar('accent-border-strong')
      : hovered
        ? cssVar('border-strong')
        : cssVar('border');

  const cardBg = active
    ? `color-mix(in srgb, ${cssVar('accent')} 8%, ${cssVar('surface')})`
    : selected
      ? cssVar('accent-soft')
      : cssVar('surface');

  return (
    <div
      ref={cardRef}
      role="option"
      aria-selected={active}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 10,
        border: `1px solid ${borderColor}`,
        background: cardBg,
        overflow: 'hidden',
        cursor: 'pointer',
        transition: 'border-color 0.12s ease, transform 0.12s ease, box-shadow 0.12s ease',
        boxShadow: active
          ? `0 0 0 1px ${cssVar('accent')}, 0 6px 18px rgba(0,0,0,0.22)`
          : hovered
            ? '0 4px 14px rgba(0,0,0,0.16)'
            : 'none',
        opacity: isUnbacked && !hovered && !active && !selected ? 0.78 : 1,
        contentVisibility: 'auto',
        containIntrinsicSize: '215px 220px',
      }}
    >
      {/* Thumbnail area */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '16 / 10',
          background: cssVar('app-bg'),
          borderBottom: `1px solid ${cssVar('border')}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt={entry.name}
            loading="lazy"
            draggable={false}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
            }}
          />
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 5,
              color: cssVar('text-faint'),
              fontSize: 10.5,
            }}
          >
            <Box size={24} style={{ opacity: 0.42 }} />
            <span>{isUnbacked ? 'Not backed up' : 'No thumbnail'}</span>
          </div>
        )}

        {/* Top-left selection checkbox */}
        {showCheckbox && (
          <button
            type="button"
            aria-label={selected ? `Deselect ${entry.name}` : `Select ${entry.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(e);
            }}
            style={{
              position: 'absolute',
              top: 7,
              left: 7,
              width: 22,
              height: 22,
              borderRadius: 6,
              border: `1px solid ${selected ? cssVar('accent') : 'rgba(255,255,255,0.28)'}`,
              background: selected ? cssVar('accent') : 'rgba(16, 17, 20, 0.72)',
              color: selected ? cssVar('accent-text') : '#fff',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              padding: 0,
              backdropFilter: 'blur(4px)',
            }}
          >
            {selected && <Check size={13} strokeWidth={3} />}
          </button>
        )}

        {/* Top-right Open in Fusion indicator */}
        {entry.isOpen && (
          <span
            title="Currently open in Fusion 360"
            style={{
              position: 'absolute',
              top: 7,
              right: 7,
              padding: '2px 6px',
              borderRadius: 999,
              fontSize: 9.5,
              fontWeight: 700,
              background: 'rgba(34, 197, 94, 0.88)',
              color: '#07130c',
            }}
          >
            OPEN
          </span>
        )}

        {/* Bottom-right body/sketch count chip */}
        {(entry.bodyCount > 0 || entry.sketchCount > 0) && (
          <div
            style={{
              position: 'absolute',
              right: 7,
              bottom: 6,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '2px 6px',
              borderRadius: 6,
              background: 'rgba(16, 17, 20, 0.76)',
              color: '#e5e7eb',
              fontSize: 10,
              fontWeight: 600,
              backdropFilter: 'blur(4px)',
            }}
          >
            {entry.bodyCount > 0 && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <Layers size={10} />
                {entry.bodyCount}
              </span>
            )}
            {entry.sketchCount > 0 && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <PenTool size={10} />
                {entry.sketchCount}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Text & badges body */}
      <div style={{ padding: '8px 10px 9px', display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
        <div
          title={entry.name}
          style={{
            fontSize: 12.5,
            fontWeight: 650,
            color: cssVar('text'),
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            lineHeight: 1.25,
          }}
        >
          {entry.name}
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            fontSize: 10.5,
            color: cssVar('text-muted'),
            minWidth: 0,
          }}
        >
          <span
            title={entry.folderPath || entry.project || ''}
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
            }}
          >
            {entry.project || 'Fusion'}
          </span>
          <span style={{ flex: 'none', color: cssVar('text-faint') }}>
            {entry.totalBytes > 0
              ? formatBytes(entry.totalBytes)
              : formatShortDate(entry.updated || entry.created)}
          </span>
        </div>
        <div style={{ marginTop: 1 }}>
          <StatusBadges status={status} compact />
        </div>
      </div>
    </div>
  );
});

export const DesignListRow: React.FC<CardProps> = React.memo(({
  entry,
  status,
  thumbUrl,
  active,
  selected,
  anySelected,
  onClick,
  onToggleSelect,
  onContextMenu,
  cardRef,
}) => {
  const [hovered, setHovered] = useState(false);
  const showCheckbox = selected || anySelected || hovered;
  const isUnbacked = !status.hasBackup && !status.hasDump;

  const rowStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '5px 6px',
    borderRadius: 7,
    border: `1px solid ${
      active
        ? cssVar('accent')
        : selected
          ? cssVar('accent-border-strong')
          : hovered
            ? cssVar('border')
            : 'transparent'
    }`,
    background: active
      ? cssVar('accent-soft')
      : selected
        ? `color-mix(in srgb, ${cssVar('accent')} 6%, ${cssVar('surface')})`
        : hovered
          ? cssVar('section-bg')
          : 'transparent',
    cursor: 'pointer',
    transition: 'background 0.1s ease, border-color 0.1s ease',
    opacity: isUnbacked && !hovered && !active && !selected ? 0.74 : 1,
  };

  return (
    <div
      ref={cardRef}
      role="option"
      aria-selected={active}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={rowStyle}
    >
      {/* Mini thumbnail with overlaid hover/active selection checkbox (zero wasted left gutter!) */}
      <div
        style={{
          position: 'relative',
          width: 60,
          height: 42,
          borderRadius: 6,
          border: `1px solid ${selected ? cssVar('accent') : cssVar('border')}`,
          background: '#14161b',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flex: 'none',
        }}
      >
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt=""
            loading="lazy"
            draggable={false}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        ) : (
          <Box size={16} style={{ color: cssVar('text-faint'), opacity: 0.5 }} />
        )}
        {showCheckbox && (
          <button
            type="button"
            aria-label={selected ? `Deselect ${entry.name}` : `Select ${entry.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(e);
            }}
            style={{
              position: 'absolute',
              top: 3,
              left: 3,
              width: 17,
              height: 17,
              borderRadius: 4,
              border: `1px solid ${selected ? cssVar('accent') : 'rgba(255,255,255,0.4)'}`,
              background: selected ? cssVar('accent') : 'rgba(16, 17, 20, 0.78)',
              color: selected ? cssVar('accent-text') : '#fff',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              padding: 0,
              backdropFilter: 'blur(3px)',
            }}
          >
            {selected && <Check size={10} strokeWidth={3} />}
          </button>
        )}
      </div>

      {/* Text + badges */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span
            title={entry.name}
            style={{
              fontSize: 12.5,
              fontWeight: active ? 700 : 600,
              color: active ? cssVar('accent') : cssVar('text'),
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              minWidth: 0,
              flex: 1,
            }}
          >
            {entry.name}
          </span>
          {entry.bodyCount > 0 && (
            <span
              title={`${entry.bodyCount} solid(s)`}
              style={{
                fontSize: 10,
                color: cssVar('text-faint'),
                flex: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
              }}
            >
              <Layers size={10} />
              {entry.bodyCount}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <StatusBadges status={status} compact />
          {entry.project && (
            <span
              style={{
                fontSize: 10,
                color: cssVar('text-faint'),
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                marginLeft: 'auto',
              }}
            >
              {entry.project}
            </span>
          )}
        </div>
      </div>
    </div>
  );
});
