import React, { useEffect, useState } from 'react';
import { ArrowLeftRight, RotateCw } from 'lucide-react';
import { useAlignStore } from '../solid/alignSession';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudSegmented,
  HudStepBadge,
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { useT } from '../i18n';

function roundAngle(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export const AlignHud: React.FC = () => {
  const t = useT();
  const active = useAlignStore((s) => s.active);
  const editingId = useAlignStore((s) => s.editingId);
  const pickSlot = useAlignStore((s) => s.pickSlot);
  const from = useAlignStore((s) => s.from);
  const to = useAlignStore((s) => s.to);
  const flip = useAlignStore((s) => s.flip);
  const angleDeg = useAlignStore((s) => s.angleDeg);
  const capturePosition = useAlignStore((s) => s.capturePosition);
  const error = useAlignStore((s) => s.error);

  const setPickSlot = useAlignStore((s) => s.setPickSlot);
  const clearFrom = useAlignStore((s) => s.clearFrom);
  const clearTo = useAlignStore((s) => s.clearTo);
  const toggleFlip = useAlignStore((s) => s.toggleFlip);
  const rotate90 = useAlignStore((s) => s.rotate90);
  const setAngleDeg = useAlignStore((s) => s.setAngleDeg);
  const setCapturePosition = useAlignStore((s) => s.setCapturePosition);
  const commit = useAlignStore((s) => s.commit);
  const close = useAlignStore((s) => s.close);

  const [hot, setHot] = useState(false);
  const [angleDraft, setAngleDraft] = useState(String(angleDeg));

  useEffect(() => {
    setAngleDraft(String(roundAngle(angleDeg)));
  }, [angleDeg]);

  if (!active) return null;

  const ready = Boolean(from && to);

  const handleReset = () => {
    useAlignStore.setState({
      from: null,
      to: null,
      pickSlot: 'from',
      flip: false,
      angleDeg: 0,
      error: null,
    });
  };

  return (
    <ToolHudShell
      category="solid"
      toolId="align"
      title={editingId ? t('hud.align.titleEdit') : t('hud.align.title')}
      verticalWidth={292}
      onReset={editingId ? () => useAlignStore.setState({ flip: false, angleDeg: 0, error: null }) : handleReset}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.align.cancel')}
      error={error}
    >
      <AlignHudBody
        editingId={editingId}
        pickSlot={pickSlot}
        fromLabel={from?.label ?? null}
        toLabel={to?.label ?? null}
        ready={ready}
        flip={flip}
        angleDeg={angleDeg}
        angleDraft={angleDraft}
        hot={hot}
        capturePosition={capturePosition}
        setHot={setHot}
        setAngleDraft={setAngleDraft}
        setPickSlot={setPickSlot}
        clearFrom={clearFrom}
        clearTo={clearTo}
        toggleFlip={toggleFlip}
        rotate90={rotate90}
        setAngleDeg={setAngleDeg}
        setCapturePosition={setCapturePosition}
      />
    </ToolHudShell>
  );
};

function AlignHudBody({
  editingId,
  pickSlot,
  fromLabel,
  toLabel,
  ready,
  flip,
  angleDeg,
  angleDraft,
  hot,
  capturePosition,
  setHot,
  setAngleDraft,
  setPickSlot,
  clearFrom,
  clearTo,
  toggleFlip,
  rotate90,
  setAngleDeg,
  setCapturePosition,
}: {
  editingId: string | null;
  pickSlot: 'from' | 'to';
  fromLabel: string | null;
  toLabel: string | null;
  ready: boolean;
  flip: boolean;
  angleDeg: number;
  angleDraft: string;
  hot: boolean;
  capturePosition: boolean;
  setHot: (hot: boolean) => void;
  setAngleDraft: (draft: string) => void;
  setPickSlot: (slot: 'from' | 'to') => void;
  clearFrom: () => void;
  clearTo: () => void;
  toggleFlip: () => void;
  rotate90: () => void;
  setAngleDeg: (deg: number) => void;
  setCapturePosition: (capture: boolean) => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();

  const hasFrom = Boolean(fromLabel);
  const hasTo = Boolean(toLabel);

  const stepAngle = (delta: number) => {
    if (!ready) return;
    const next = roundAngle(angleDeg + delta);
    setAngleDeg(next);
    setAngleDraft(String(next));
  };

  const stepsStrip = (
    <HudSteps ariaLabel={t('hud.align.selectionStepAria')}>
      <span
        data-step-state={hasFrom ? 'done' : pickSlot === 'from' ? 'active' : 'missing'}
        style={hudStepSegmentStateStyle('solid', pickSlot === 'from', hasFrom, false, isVertical)}
      >
        <button
          type="button"
          aria-pressed={pickSlot === 'from'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setPickSlot('from')}
          style={hudStepHitStateBtnStyle('solid', pickSlot === 'from', hasFrom)}
          title={fromLabel ? t('hud.align.fromPrefix', { label: fromLabel }) : t('hud.align.fromTip')}
        >
          <HudStepBadge step={1} active={pickSlot === 'from'} done={hasFrom} category="solid" />
          <span style={hudStepTextStyle}>{fromLabel ?? t('hud.align.from')}</span>
        </button>
        {hasFrom ? (
          <button
            type="button"
            aria-label={t('hud.align.clearFrom')}
            title={t('hud.align.clearFrom')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearFrom}
            style={stepClearBtnStyle}
          >
            ×
          </button>
        ) : null}
      </span>

      <span
        data-step-state={hasTo ? 'done' : pickSlot === 'to' ? 'active' : 'missing'}
        style={hudStepSegmentStateStyle('solid', pickSlot === 'to', hasTo, true, isVertical)}
      >
        <button
          type="button"
          aria-pressed={pickSlot === 'to'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setPickSlot('to')}
          style={hudStepHitStateBtnStyle('solid', pickSlot === 'to', hasTo)}
          title={toLabel ? t('hud.align.toPrefix', { label: toLabel }) : t('hud.align.toTip')}
        >
          <HudStepBadge step={2} active={pickSlot === 'to'} done={hasTo} category="solid" />
          <span style={hudStepTextStyle}>{toLabel ?? t('hud.align.to')}</span>
        </button>
        {hasTo ? (
          <button
            type="button"
            aria-label={t('hud.align.clearTo')}
            title={t('hud.align.clearTo')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearTo}
            style={stepClearBtnStyle}
          >
            ×
          </button>
        ) : null}
      </span>
    </HudSteps>
  );

  return (
    <>
      {isVertical || isPhoneHorizontal ? (
        stepsStrip
      ) : (
        <HudField label={t('hud.align.select')} hideLabelInHorizontal>
          {stepsStrip}
        </HudField>
      )}

      <HudField label={t('hud.common.angle')} hideLabelInHorizontal>
        <HudPair gap={5} fullWidthInVertical>
          <label
            style={{
              ...adaptiveFieldBoxStyle('solid', hot, layout),
              gap: 2,
              paddingRight: 3,
              opacity: ready ? 1 : 0.5,
              ...(isVertical ? { flex: '1 1 0%', minWidth: 0 } : null),
            }}
            title={t('hud.align.angleTitle')}
          >
            <input
              type="text"
              inputMode="decimal"
              disabled={!ready}
              aria-label={t('hud.align.angleAria')}
              value={angleDraft}
              onFocus={() => setHot(true)}
              onBlur={() => {
                setHot(false);
                const n = Number(angleDraft.trim());
                if (Number.isFinite(n)) {
                  const clean = roundAngle(n);
                  setAngleDeg(clean);
                  setAngleDraft(String(clean));
                } else {
                  setAngleDraft(String(roundAngle(angleDeg)));
                }
              }}
              onChange={(e) => {
                const raw = e.target.value;
                setAngleDraft(raw);
                const trimmed = raw.trim();
                if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') return;
                const n = Number(trimmed);
                if (Number.isFinite(n)) setAngleDeg(roundAngle(n));
              }}
              style={adaptiveInputStyle(layout, 44, angleDraft)}
            />
            <span style={hudUnitStyle}>°</span>
            <span style={stepperColStyle}>
              <button
                type="button"
                tabIndex={-1}
                disabled={!ready}
                aria-label={t('hud.align.incAngleAria')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => stepAngle(15)}
                style={stepperBtnStyle}
              >
                ▲
              </button>
              <button
                type="button"
                tabIndex={-1}
                disabled={!ready}
                aria-label={t('hud.align.decAngleAria')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => stepAngle(-15)}
                style={stepperBtnStyle}
              >
                ▼
              </button>
            </span>
          </label>

          <HudSegmented connected ariaLabel={t('hud.align.orientationAria')}>
            <button
              type="button"
              disabled={!ready}
              aria-pressed={flip}
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleFlip}
              style={{
                ...hudModeBtnStyle('solid', flip),
                height: isVertical ? 30 : 26,
                padding: '0 8px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                opacity: ready ? 1 : 0.45,
                cursor: ready ? 'pointer' : 'default',
              }}
              title={t('hud.align.flipTitle')}
            >
              <ArrowLeftRight size={13} />
              <span>{t('hud.common.flip')}</span>
            </button>
            <button
              type="button"
              disabled={!ready}
              aria-pressed={angleDeg % 360 !== 0}
              onMouseDown={(e) => e.preventDefault()}
              onClick={rotate90}
              style={{
                ...hudModeBtnStyle('solid', angleDeg % 360 !== 0),
                height: isVertical ? 30 : 26,
                padding: '0 8px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                opacity: ready ? 1 : 0.45,
                cursor: ready ? 'pointer' : 'default',
              }}
              title={t('hud.align.rotate90Title')}
            >
              <RotateCw size={13} />
              <span>+90°</span>
            </button>
          </HudSegmented>
        </HudPair>
      </HudField>

      {!editingId ? (
        <HudCheckbox
          checked={capturePosition}
          onChange={setCapturePosition}
          label={t('hud.align.capturePosition')}
          title={t('hud.align.capturePositionTitle')}
        />
      ) : null}

      <HudActions>
        <button
          type="submit"
          disabled={!ready}
          style={hudCommitBtnStyle('solid', !ready)}
          title={editingId ? t('hud.align.saveEnter') : t('hud.align.applyEnter')}
        >
          {editingId ? t('common.save') : t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const stepClearBtnStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 13,
  lineHeight: 1,
  padding: '0 6px 0 2px',
  cursor: 'pointer',
  flexShrink: 0,
};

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
