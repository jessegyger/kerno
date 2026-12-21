import React from 'react';
import { Flame, RotateCcw } from 'lucide-react';
import { registerSketchTool } from '../sketch/registry';
import { useOverhangStore } from '../print/overhangAnalysis';
import {
  HudActions,
  HudField,
  HudPair,
  HudStatusPill,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  useHudLayout,
} from './ToolHudShell';
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';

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
  const active = useOverhangStore((s) => s.active);
  const thresholdOverrideDeg = useOverhangStore((s) => s.thresholdOverrideDeg);
  const stats = useOverhangStore((s) => s.stats);
  const setThresholdOverrideDeg = useOverhangStore((s) => s.setThresholdOverrideDeg);
  const close = useOverhangStore((s) => s.close);

  if (!active) return null;

  return (
    <ToolHudShell
      category="analysis"
      toolId="overhangAnalysis"
      title="Overhang Analysis"
      onSubmit={close}
      onClose={close}
      closeLabel="Close Overhang Analysis"
      verticalWidth={268}
    >
      <OverhangHudBody
        thresholdOverrideDeg={thresholdOverrideDeg}
        stats={stats}
        setThresholdOverrideDeg={setThresholdOverrideDeg}
        onDone={close}
      />
    </ToolHudShell>
  );
}

function OverhangHudBody({
  thresholdOverrideDeg,
  stats,
  setThresholdOverrideDeg,
  onDone,
}: {
  thresholdOverrideDeg: number | null;
  stats: ReturnType<typeof useOverhangStore.getState>['stats'];
  setThresholdOverrideDeg: (deg: number | null) => void;
  onDone: () => void;
}) {
  const layout = useHudLayout();
  const effectiveDeg = thresholdOverrideDeg ?? stats?.effectiveThresholdDeg ?? 45;
  const totalArea = (stats?.marginalAreaMm2 ?? 0) + (stats?.criticalAreaMm2 ?? 0);
  const hasOverhangs = totalArea > 0.05;

  return (
    <>
      <HudStatusPill filled={hasOverhangs}>
        <span
          style={{
            padding: layout === 'vertical' ? 0 : '0 6px',
            fontSize: 12,
            color: hasOverhangs ? cssVar('text') : '#4ade80',
          }}
        >
          {hasOverhangs
            ? `${totalArea.toFixed(1)} mm² overhangs (max ${Math.round(stats?.maxAngleDeg ?? 0)}°)`
            : '✓ No unsupported overhangs detected'}
        </span>
      </HudStatusPill>

      <HudField label="Limit" hideLabelInHorizontal>
        <HudPair>
          <label
            style={{ ...adaptiveFieldBoxStyle('analysis', false, layout), gap: 2, paddingRight: 3 }}
            title="Maximum support-free overhang angle from vertical"
          >
            <input
              type="text"
              inputMode="decimal"
              aria-label="Overhang angle limit in degrees"
              value={String(effectiveDeg)}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 15 && n <= 80) {
                  setThresholdOverrideDeg(n);
                }
              }}
              style={adaptiveInputStyle(layout, 36, String(effectiveDeg))}
            />
            <span style={hudUnitStyle}>°</span>
            <span style={stepperColStyle}>
              <button
                type="button"
                tabIndex={-1}
                aria-label="Increase overhang limit by 1 degree"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setThresholdOverrideDeg(effectiveDeg + 1)}
                style={stepperBtnStyle}
              >
                ▲
              </button>
              <button
                type="button"
                tabIndex={-1}
                aria-label="Decrease overhang limit by 1 degree"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setThresholdOverrideDeg(effectiveDeg - 1)}
                style={stepperBtnStyle}
              >
                ▼
              </button>
            </span>
          </label>
          {thresholdOverrideDeg !== null ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setThresholdOverrideDeg(null)}
              style={{ ...hudModeBtnStyle('analysis', false), display: 'inline-flex', alignItems: 'center', gap: 4 }}
              title="Reset to printer profile overhang limit"
            >
              <RotateCcw size={11} />
              <span>Auto</span>
            </button>
          ) : (
            <span style={{ fontSize: 10.5, color: cssVar('text-muted'), whiteSpace: 'nowrap' }}>Printer auto</span>
          )}
        </HudPair>
      </HudField>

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
          Marginal ({effectiveDeg}°–{Math.min(85, effectiveDeg + 10)}°)
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span style={{ width: 8, height: 8, borderRadius: 2, background: '#ef4444' }} />
          Needs supports (&gt;{Math.min(85, effectiveDeg + 10)}°)
        </span>
      </div>

      <HudActions>
        <button type="button" onClick={onDone} style={hudCommitBtnStyle('analysis')}>
          Done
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
