import { useEffect, useState } from 'react';
import type { VertexTargetRef } from '../solid/fillet';
import { VERTEX_EDGE_HEX } from '../solid/vertexPick';
import { formatSketchMm } from '../sketch/snaps';
import {
  HudField,
  HudSegmented,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';
import { useT } from '../i18n';

interface VertexSetbacksHudProps {
  vertex: VertexTargetRef;
  baseValueMm: number;
  snapEnabled: boolean;
  onToggleSnap: () => void;
  onChangeDistances: (distances: number[] | undefined) => void;
}

/**
 * Compact `Equal | Custom` differential setback controls (`Edge 1`, `Edge 2`, `Edge 3`)
 * plus a compact icon-only target button for endpoint snapping. Stays bidirectionally synced
 * with the 3D steering ball and Red/Green/Blue edge dots in the viewport.
 */
export function VertexSetbacksHud({
  vertex,
  baseValueMm,
  snapEnabled,
  onToggleSnap,
  onChangeDistances,
}: VertexSetbacksHudProps) {
  const t = useT();
  const layout = useHudLayout();
  const isCustom = Boolean(vertex.edgeDistances || vertex.cutAxis);
  const [expanded, setExpanded] = useState(isCustom);
  const [hotIdx, setHotIdx] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<[string, string, string]>(() => {
    const d = vertex.edgeDistances;
    const fb = baseValueMm > 0 ? formatSketchMm(baseValueMm) : '';
    return [
      d?.[0] != null ? formatSketchMm(d[0]) : fb,
      d?.[1] != null ? formatSketchMm(d[1]) : fb,
      d?.[2] != null ? formatSketchMm(d[2]) : fb,
    ];
  });

  useEffect(() => {
    if (isCustom) setExpanded(true);
  }, [isCustom]);

  useEffect(() => {
    if (hotIdx !== null) return;
    const d = vertex.edgeDistances;
    const fb = baseValueMm > 0 ? formatSketchMm(baseValueMm) : '';
    setDrafts([
      d?.[0] != null ? formatSketchMm(d[0]) : fb,
      d?.[1] != null ? formatSketchMm(d[1]) : fb,
      d?.[2] != null ? formatSketchMm(d[2]) : fb,
    ]);
  }, [vertex.edgeDistances, baseValueMm, hotIdx]);

  if (!vertex.edgeDirs || vertex.edgeDirs.length !== 3) return null;

  const commitDraft = (idx: number, raw: string) => {
    const nextDrafts: [string, string, string] = [...drafts] as [string, string, string];
    nextDrafts[idx] = raw;
    setDrafts(nextDrafts);
    const parsed = nextDrafts.map((s) => Number.parseFloat(s.trim()));
    if (parsed.every((n) => Number.isFinite(n) && n > 0)) {
      onChangeDistances(parsed);
    }
  };

  const snapTargetBtn = (
    <button
      type="button"
      aria-label={t('hudB.vertexSetback.snapAria')}
      aria-pressed={snapEnabled}
      title={snapEnabled ? t('hudB.vertexSetback.snapOnTip') : t('hudB.vertexSetback.snapOffTip')}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggleSnap}
      style={{
        width: 26,
        height: 26,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        borderRadius: 6,
        border: `1px solid ${snapEnabled ? '#22c55e' : cssVar('border')}`,
        background: snapEnabled ? 'rgba(34, 197, 94, 0.14)' : cssVar('section-bg'),
        color: snapEnabled ? '#22c55e' : cssVar('text-muted'),
        cursor: 'pointer',
        outline: 'none',
      }}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path
          d="M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <circle cx="8" cy="8" r="1.2" fill="currentColor" />
      </svg>
    </button>
  );

  return (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          width: layout === 'vertical' ? '100%' : 'auto',
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <HudSegmented ariaLabel={t('hudB.vertexSetback.symmetryAria')}>
            <button
              type="button"
              aria-pressed={!expanded}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setExpanded(false);
                onChangeDistances(undefined);
              }}
              style={adaptiveModeBtnStyle('solid', !expanded, layout)}
              title={t('hudB.vertexSetback.equalTip')}
            >
              {t('hudB.sketch.equal')}
            </button>
            <button
              type="button"
              aria-pressed={expanded}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setExpanded(true);
                const v = baseValueMm > 0 ? baseValueMm : 5;
                if (!vertex.edgeDistances) {
                  onChangeDistances([v, v, v]);
                }
              }}
              style={adaptiveModeBtnStyle('solid', expanded, layout)}
              title={t('hudB.vertexSetback.customTip')}
            >
              {t('hudB.sketch.custom')}
            </button>
          </HudSegmented>
        </div>
        {snapTargetBtn}
      </div>

      {expanded &&
        (layout === 'vertical' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%' }}>
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  width: '100%',
                  flexWrap: 'nowrap',
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    color: cssVar('text-muted'),
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  {t('hudB.vertexSetback.edgeN', { index: idx + 1 })}
                </span>
                <label
                  style={{
                    ...adaptiveFieldBoxStyle('solid', hotIdx === idx, layout),
                    height: 26,
                    flex: '0 1 138px',
                    minWidth: 0,
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: VERTEX_EDGE_HEX[idx],
                      flexShrink: 0,
                      marginLeft: 6,
                      marginRight: 5,
                    }}
                  />
                  <input
                    type="text"
                    value={drafts[idx]}
                    placeholder="0"
                    aria-label={t('hudB.vertexSetback.edgeDistAria', { index: idx + 1 })}
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    onFocus={() => setHotIdx(idx)}
                    onBlur={() => setHotIdx(null)}
                    onChange={(event) => commitDraft(idx, event.target.value)}
                    style={{ ...adaptiveInputStyle(layout, 48, drafts[idx]), minWidth: 0 }}
                  />
                  <LengthUnitLabel style={hudUnitStyle} />
                </label>
              </div>
            ))}
          </div>
        ) : (
          [0, 1, 2].map((idx) => (
            <HudField key={idx} label={t('hudB.vertexSetback.edgeN', { index: idx + 1 })} hideLabelInHorizontal>
              <label style={adaptiveFieldBoxStyle('solid', hotIdx === idx, layout)}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: VERTEX_EDGE_HEX[idx],
                    flexShrink: 0,
                    marginLeft: 6,
                    marginRight: 5,
                  }}
                />
                <input
                  type="text"
                  value={drafts[idx]}
                  placeholder="0"
                  aria-label={t('hudB.vertexSetback.edgeDistAria', { index: idx + 1 })}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => setHotIdx(idx)}
                  onBlur={() => setHotIdx(null)}
                  onChange={(event) => commitDraft(idx, event.target.value)}
                  style={adaptiveInputStyle(layout, 48, drafts[idx])}
                />
                <LengthUnitLabel style={hudUnitStyle} />
              </label>
            </HudField>
          ))
        ))}
    </>
  );
}
