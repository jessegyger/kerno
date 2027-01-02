import React, { useEffect, useMemo, useRef } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { usePluginToolStore } from '../plugins/session';
import { computeCalibrationFactor, formatCalibrateMm } from '../solid/calibrateMath';
import { useCalibrateStore } from '../solid/calibrateSession';
import {
  HudActions,
  HudField,
  HudSection,
  HudStepBadge,
  HudStepLabelValue,
  HudSteps,
  HudTabs,
  ToolHudShell,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import {
  hudAccent,
  hudCancelBtnStyle,
  hudCommitBtnStyle,
  hudFieldBoxStyle,
  hudInputStyle,
  hudUnitStyle,
} from './hudStyles';
import { cssVar } from './theme';

const targetKindLabel: Record<string, string> = {
  canvas: 'Image',
  svgGroup: 'SVG',
  sketch: 'Sketch',
  body: 'Body',
};

const SCALE_CALIBRATE_TABS = [
  { id: 'scale', label: 'Scale' },
  { id: 'calibrate', label: 'Calibrate' },
];

function switchCalibrateToScale() {
  const cal = useCalibrateStore.getState();
  const bodyId = cal.target?.kind === 'body' ? cal.target.bodyId : null;
  cal.close();
  usePluginToolStore.getState().open('scale');
  if (bodyId) {
    usePluginToolStore.getState().setValue('bodies', [bodyId]);
  }
}

export function CalibrateHud() {
  const active = useCalibrateStore((s) => s.active);
  const error = useCalibrateStore((s) => s.error);
  const commit = useCalibrateStore((s) => s.commit);
  const close = useCalibrateStore((s) => s.close);

  if (!active) return null;

  return (
    <ToolHudShell
      as="form"
      category="solid"
      toolId="calibrate"
      title="Calibrate"
      dataTestId="calibrate-hud"
      verticalWidth={256}
      autoHeight
      phoneHeaderSlot={
        <HudTabs
          ariaLabel="Scale or Calibrate"
          activeId="calibrate"
          tabs={SCALE_CALIBRATE_TABS}
          onChange={(id) => {
            if (id === 'scale') switchCalibrateToScale();
          }}
        />
      }
      error={error}
      onSubmit={(e) => {
        e.preventDefault();
        commit();
      }}
      onClose={close}
      closeLabel="Close Calibrate"
    >
      <CalibrateHudBody />
    </ToolHudShell>
  );
}

function CalibrateHudBody() {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const active = useCalibrateStore((s) => s.active);
  const target = useCalibrateStore((s) => s.target);
  const point1 = useCalibrateStore((s) => s.point1);
  const point2 = useCalibrateStore((s) => s.point2);
  const distanceText = useCalibrateStore((s) => s.distanceText);
  const setTarget = useCalibrateStore((s) => s.setTarget);
  const clearPoint = useCalibrateStore((s) => s.clearPoint);
  const setDistanceText = useCalibrateStore((s) => s.setDistanceText);
  const close = useCalibrateStore((s) => s.close);
  const doc = useDocumentStore((s) => s.document);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (active && point1 && point2) {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.select();
      }
    }
  }, [active, point1, point2]);

  const measuredMm = useMemo(() => {
    if (!point1 || !point2) return null;
    return Math.hypot(
      point2.world[0] - point1.world[0],
      point2.world[1] - point1.world[1],
      point2.world[2] - point1.world[2],
    );
  }, [point1, point2]);

  const previewFactor = useMemo(() => {
    if (!point1 || !point2 || !distanceText.trim()) return null;
    try {
      const targetMm = lengthMm(distanceText.trim(), parameterContext(doc));
      const calc = computeCalibrationFactor(point1.world, point2.world, targetMm);
      return calc?.factor ?? null;
    } catch {
      return null;
    }
  }, [point1, point2, distanceText, doc]);

  const stepDistance = (delta: number) => {
    let cur = 0;
    try {
      cur = lengthMm(distanceText.trim() || '0', parameterContext(doc));
    } catch {
      cur = measuredMm ?? 0;
    }
    const next = Math.max(0.1, Math.round((cur + delta) * 1000) / 1000);
    setDistanceText(formatCalibrateMm(next));
  };

  const activeStep = !target ? 'target' : !point1 ? 'p1' : !point2 ? 'p2' : 'dist';
  const canCommit = Boolean(target && point1 && point2 && previewFactor !== null);

  return (
    <>
      {!isPhoneHorizontal ? (
        <HudTabs
          ariaLabel="Scale or Calibrate"
          activeId="calibrate"
          tabs={SCALE_CALIBRATE_TABS}
          onChange={(id) => {
            if (id === 'scale') switchCalibrateToScale();
          }}
        />
      ) : null}

      <HudSteps ariaLabel="Calibration steps">
        <span
          data-step-state={target ? 'done' : activeStep === 'target' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', activeStep === 'target', Boolean(target), false, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={target ? () => setTarget(null) : undefined}
            style={hudStepHitStateBtnStyle('solid', activeStep === 'target', Boolean(target))}
          >
            <HudStepBadge step={1} active={activeStep === 'target'} done={Boolean(target)} category="solid" />
            <HudStepLabelValue
              label={target ? (targetKindLabel[target.kind] ?? 'Target') : 'Target'}
              value={target ? target.label : null}
              emptyText="Select Image, SVG, Sketch, or Body"
              isVertical={isVertical}
            />
          </button>
          {target ? (
            <button
              type="button"
              aria-label="Clear target"
              onClick={() => setTarget(null)}
              style={clearBtnStyle}
            >
              ×
            </button>
          ) : null}
        </span>

        <span
          data-step-state={point1 ? 'done' : activeStep === 'p1' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', activeStep === 'p1', Boolean(point1), true, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={point1 ? () => clearPoint(1) : undefined}
            style={hudStepHitStateBtnStyle('solid', activeStep === 'p1', Boolean(point1))}
          >
            <HudStepBadge step={2} active={activeStep === 'p1'} done={Boolean(point1)} category="solid" />
            <HudStepLabelValue
              label="Point 1"
              value={point1 ? (point1.snapped ?? 'Picked') : null}
              emptyText="Click Point 1"
              isVertical={isVertical}
            />
          </button>
          {point1 ? (
            <button
              type="button"
              aria-label="Clear Point 1"
              onClick={() => clearPoint(1)}
              style={clearBtnStyle}
            >
              ×
            </button>
          ) : null}
        </span>

        <span
          data-step-state={point2 ? 'done' : activeStep === 'p2' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', activeStep === 'p2', Boolean(point2), true, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={point2 ? () => clearPoint(2) : undefined}
            style={hudStepHitStateBtnStyle('solid', activeStep === 'p2', Boolean(point2))}
          >
            <HudStepBadge step={3} active={activeStep === 'p2'} done={Boolean(point2)} category="solid" />
            <HudStepLabelValue
              label="Point 2"
              value={point2 ? (point2.snapped ?? 'Picked') : null}
              emptyText="Click Point 2"
              isVertical={isVertical}
            />
          </button>
          {point2 ? (
            <button
              type="button"
              aria-label="Clear Point 2"
              onClick={() => clearPoint(2)}
              style={clearBtnStyle}
            >
              ×
            </button>
          ) : null}
        </span>
      </HudSteps>

      {point1 && point2 ? (
        <HudSection title={isVertical ? 'Distance' : undefined} divided={isVertical}>
          {isVertical ? (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 11,
                color: cssVar('text-muted'),
                padding: '0 2px',
              }}
            >
              <span>Measured: {measuredMm !== null ? `${formatCalibrateMm(measuredMm)} mm` : '—'}</span>
              {previewFactor !== null ? (
                <span style={{ color: hudAccent('solid'), fontWeight: 600 }}>
                  ×{previewFactor.toFixed(4)}
                </span>
              ) : null}
            </div>
          ) : null}
          <HudField label="Target">
            <div style={hudFieldBoxStyle('solid', activeStep === 'dist')}>
              <input
                ref={inputRef}
                type="text"
                inputMode="decimal"
                value={distanceText}
                onChange={(e) => setDistanceText(e.target.value)}
                placeholder="50"
                aria-label="Target distance"
                style={{ ...hudInputStyle, width: 64 }}
              />
              <span style={hudUnitStyle}>mm</span>
              <div style={stepperColStyle}>
                <button
                  type="button"
                  aria-label="Increase target distance"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepDistance(1)}
                  style={stepperBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  aria-label="Decrease target distance"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepDistance(-1)}
                  style={stepperBtnStyle}
                >
                  ▼
                </button>
              </div>
            </div>
          </HudField>
        </HudSection>
      ) : null}

      <HudActions>
        <button type="button" onClick={close} style={hudCancelBtnStyle}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={!canCommit}
          style={hudCommitBtnStyle('solid', !canCommit)}
        >
          OK
        </button>
      </HudActions>
    </>
  );
}

const clearBtnStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 13,
  lineHeight: 1,
  padding: '0 4px',
  cursor: 'pointer',
  flexShrink: 0,
};

const stepperColStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  borderLeft: `1px solid ${cssVar('border')}`,
  flexShrink: 0,
};

const stepperBtnStyle: React.CSSProperties = {
  border: 'none',
  background: cssVar('section-bg'),
  color: cssVar('text-muted'),
  fontSize: 7,
  lineHeight: 1,
  padding: '0 4px',
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};
