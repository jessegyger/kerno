import React, { useEffect, useState } from 'react';
import { Flame, RotateCcw } from 'lucide-react';
import { registerSketchTool } from '../sketch/registry';
import { useOverhangStore } from '../print/overhangAnalysis';
import {
  HudActions,
  HudField,
  HudPair,
  HudSegmented,
  HudStatusPill,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { useT } from '../i18n';

const OVERHANG_PRESETS = [35, 45, 55, 65] as const;

registerSketchTool({
  id: 'overhangAnalysis',
  section: 'Construction',
  label: 'Overhang Analysis',
  icon: <Flame size={16} />,
  start: () => useOverhangStore.getState().toggle(),
  dismissOrder: 132,
  dismiss: () => {
    const store = useOverhangStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});

export function OverhangHud() {
  const t = useT();
  const active = useOverhangStore((s) => s.active);
  const thresholdOverrideDeg = useOverhangStore((s) => s.thresholdOverrideDeg);
  const stats = useOverhangStore((s) => s.stats);
  const setThresholdOverrideDeg = useOverhangStore((s) => s.setThresholdOverrideDeg);
  const close = useOverhangStore((s) => s.close);

  const effectiveDeg = thresholdOverrideDeg ?? stats?.effectiveThresholdDeg ?? 45;
  const [hot, setHot] = useState(false);
  const [draft, setDraft] = useState(String(effectiveDeg));

  useEffect(() => {
    setDraft(String(effectiveDeg));
  }, [effectiveDeg]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="analysis"
      toolId="overhangAnalysis"
      title={t('hudB.overhang.title')}
      verticalWidth={286}
      onReset={thresholdOverrideDeg !== null ? () => setThresholdOverrideDeg(null) : undefined}
      onSubmit={close}
      onClose={close}
      closeLabel={t('hudB.overhang.close')}
    >
      <OverhangHudBody
        effectiveDeg={effectiveDeg}
        thresholdOverrideDeg={thresholdOverrideDeg}
        stats={stats}
        hot={hot}
        draft={draft}
        setHot={setHot}
        setDraft={setDraft}
        setThresholdOverrideDeg={setThresholdOverrideDeg}
        onDone={close}
      />
    </ToolHudShell>
  );
}

function OverhangHudBody({
  effectiveDeg,
  thresholdOverrideDeg,
  stats,
  hot,
  draft,
  setHot,
  setDraft,
  setThresholdOverrideDeg,
  onDone,
}: {
  effectiveDeg: number;
  thresholdOverrideDeg: number | null;
  stats: ReturnType<typeof useOverhangStore.getState>['stats'];
  hot: boolean;
  draft: string;
  setHot: (hot: boolean) => void;
  setDraft: (draft: string) => void;
  setThresholdOverrideDeg: (deg: number | null) => void;
  onDone: () => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const totalArea = (stats?.marginalAreaMm2 ?? 0) + (stats?.criticalAreaMm2 ?? 0);
  const hasOverhangs = totalArea > 0.05;
  const isAuto = thresholdOverrideDeg === null;

  const commitDraft = () => {
    const n = Number(draft.trim());
    if (Number.isFinite(n)) {
      const clamped = Math.max(15, Math.min(80, Math.round(n)));
      setThresholdOverrideDeg(clamped);
      setDraft(String(clamped));
    } else {
      setDraft(String(effectiveDeg));
    }
  };

  return (
    <>
      <HudStatusPill filled={hasOverhangs}>
        <span
          style={{
            padding: isVertical ? 0 : '0 6px',
            fontSize: 12,
            color: hasOverhangs ? cssVar('text') : '#4ade80',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {hasOverhangs
            ? t('hudB.overhang.summary', { area: totalArea.toFixed(1), max: Math.round(stats?.maxAngleDeg ?? 0) })
            : t('hudB.overhang.none')}
        </span>
      </HudStatusPill>

      <HudField label={t('hudB.overhang.limit')} hideLabelInHorizontal>
        <HudPair gap={5} fullWidthInVertical>
          <label
            style={{
              ...adaptiveFieldBoxStyle('analysis', hot, layout),
              gap: 2,
              paddingRight: 3,
              ...(isVertical ? { flex: '1 1 0%', minWidth: 0 } : null),
            }}
            title={t('hudB.overhang.limitTip')}
          >
            <input
              type="text"
              inputMode="decimal"
              aria-label={t('hudB.overhang.limitAria')}
              value={draft}
              onFocus={() => setHot(true)}
              onBlur={() => {
                setHot(false);
                commitDraft();
              }}
              onChange={(e) => {
                const raw = e.target.value;
                setDraft(raw);
                const n = Number(raw.trim());
                if (Number.isFinite(n) && n >= 15 && n <= 80) {
                  setThresholdOverrideDeg(n);
                }
              }}
              style={adaptiveInputStyle(layout, 40, draft)}
            />
            <span style={hudUnitStyle}>°</span>
            <span style={stepperColStyle}>
              <button
                type="button"
                tabIndex={-1}
                aria-label={t('hudB.overhang.increaseAria')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setThresholdOverrideDeg(effectiveDeg + 1)}
                style={stepperBtnStyle}
              >
                ▲
              </button>
              <button
                type="button"
                tabIndex={-1}
                aria-label={t('hudB.overhang.decreaseAria')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setThresholdOverrideDeg(effectiveDeg - 1)}
                style={stepperBtnStyle}
              >
                ▼
              </button>
            </span>
          </label>

          <button
            type="button"
            aria-pressed={isAuto}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setThresholdOverrideDeg(null)}
            style={{
              ...adaptiveModeBtnStyle('analysis', isAuto, layout),
              flex: '0 0 auto',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
            title={t('hudB.overhang.autoTip')}
          >
            {!isAuto ? <RotateCcw size={11} /> : null}
            <span>{t('common.auto')}</span>
          </button>
        </HudPair>
      </HudField>

      <HudSegmented connected ariaLabel={t('hudB.overhang.presetsAria')}>
        {OVERHANG_PRESETS.map((deg) => {
          const active = !isAuto && effectiveDeg === deg;
          return (
            <button
              key={deg}
              type="button"
              aria-pressed={active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setThresholdOverrideDeg(deg)}
              style={{
                ...hudModeBtnStyle('analysis', active),
                height: isVertical ? 28 : 26,
                padding: '0 7px',
                fontSize: 11,
                fontVariantNumeric: 'tabular-nums',
              }}
              title={t('hudB.overhang.presetTip', { deg })}
            >
              {deg}°
            </button>
          );
        })}
      </HudSegmented>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          fontSize: 10.5,
          color: cssVar('text-muted'),
          flexWrap: 'wrap',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span style={{ width: 8, height: 8, borderRadius: 2, background: '#f59e0b' }} />
          {t('hudB.overhang.marginal', { min: effectiveDeg, max: Math.min(85, effectiveDeg + 10) })}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span style={{ width: 8, height: 8, borderRadius: 2, background: '#ef4444' }} />
          {t('hudB.overhang.supports', { max: Math.min(85, effectiveDeg + 10) })}
        </span>
      </div>

      <HudActions>
        <button type="button" onClick={onDone} style={hudCommitBtnStyle('analysis')}>
          {t('common.done')}
        </button>
      </HudActions>
    </>
  );
}

const stepperColStyle: React.CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  gap: 1,
  flexShrink: 0,
  marginLeft: 2,
};

const stepperBtnStyle: React.CSSProperties = {
  width: 14,
  height: 11,
  padding: 0,
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 3,
  background: cssVar('section-bg'),
  color: cssVar('text-muted'),
  fontSize: 7,
  lineHeight: 1,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};
