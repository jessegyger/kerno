import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { regionKeysOf, useSelectionStore } from '../session/selection';
import type { RevolveAxisRef, RevolveOperation, RevolveSpan } from '../solid/revolveMath';
import { useRevolveStore } from '../solid/revolveSession';
import { bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudPair,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { OriginPickerMark } from './marks';
import { cssVar } from './theme';
import { hudAccent, hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { t as translate, useT } from '../i18n';

function axisLabel(axis: RevolveAxisRef | null): string {
  if (!axis) return translate('hud.revolve.pickAxis');
  if (axis.kind === 'datum') {
    if (axis.id === 'dat_axis_x') return translate('hud.revolve.xAxis');
    if (axis.id === 'dat_axis_y') return translate('hud.revolve.yAxis');
    if (axis.id === 'dat_axis_z') return translate('hud.revolve.zAxis');
    return translate('hud.revolve.axis');
  }
  if (axis.kind === 'edge') return translate('hud.revolve.edge');
  if (axis.kind === 'sketchLine') return translate('hud.revolve.line');
  if (axis.kind === 'cylinderFace') return translate('hud.revolve.cylAxis');
  return translate('hud.revolve.axis');
}

export function RevolveHud() {
  const t = useT();
  const active = useRevolveStore((s) => s.active);
  const pick = useRevolveStore((s) => s.pick);
  const face = useRevolveStore((s) => s.face);
  const axis = useRevolveStore((s) => s.axis);
  const span = useRevolveStore((s) => s.span);
  const angle = useRevolveStore((s) => s.angle);
  const angle2 = useRevolveStore((s) => s.angle2);
  const operation = useRevolveStore((s) => s.operation);
  const showOriginAxes = useRevolveStore((s) => s.showOriginAxes);
  const error = useRevolveStore((s) => s.error);

  const setPick = useRevolveStore((s) => s.setPick);
  const setFace = useRevolveStore((s) => s.setFace);
  const setAxis = useRevolveStore((s) => s.setAxis);
  const toggleOriginAxes = useRevolveStore((s) => s.toggleOriginAxes);
  const setSpan = useRevolveStore((s) => s.setSpan);
  const setAngle = useRevolveStore((s) => s.setAngle);
  const setAngle2 = useRevolveStore((s) => s.setAngle2);
  const flip = useRevolveStore((s) => s.flip);
  const setOperation = useRevolveStore((s) => s.setOperation);
  const commit = useRevolveStore((s) => s.commit);
  const close = useRevolveStore((s) => s.close);

  const selectedCount = useSelectionStore((s) => regionKeysOf(s.items).length);
  const clearRegions = useSelectionStore((s) => s.clearRegions);

  const angle1Ref = useRef<HTMLInputElement>(null);
  const angle2Ref = useRef<HTMLInputElement>(null);
  const [angle1Hot, setAngle1Hot] = useState(false);
  const [angle2Hot, setAngle2Hot] = useState(false);

  const hasBody = useDocumentStore((s) =>
    s.document.features.some(
      (feature) =>
        !feature.suppressed &&
        (feature.type === 'solid.box' ||
          feature.type === 'solid.extrude' ||
          feature.type === 'solid.revolve' ||
          feature.type === 'solid.import'),
    ),
  );

  useEffect(() => {
    if (!active) return;
    const release1 = bindDraggedInput('revolve-angle-1', () => angle1Ref.current);
    const release2 = bindDraggedInput('revolve-angle-2', () => angle2Ref.current);
    return () => {
      release1();
      release2();
    };
  }, [active]);

  if (!active) return null;

  const hasProfile = selectedCount > 0 || !!face;
  const profileText = face
    ? t('hud.common.face')
    : selectedCount > 0
      ? selectedCount === 1
        ? t('hud.extrude.profileOne', { count: selectedCount })
        : t('hud.extrude.profileMany', { count: selectedCount })
      : t('hud.common.selectProfile');

  return (
    <ToolHudShell
      category="solid"
      toolId="revolve"
      title={t('hud.revolve.title')}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.revolve.cancel')}
      error={error}
    >
      <RevolveHudBody
        pick={pick}
        hasProfile={hasProfile}
        profileText={profileText}
        axis={axis}
        showOriginAxes={showOriginAxes}
        span={span}
        angle={angle}
        angle2={angle2}
        operation={operation}
        hasBody={hasBody}
        angle1Hot={angle1Hot}
        angle2Hot={angle2Hot}
        angle1Ref={angle1Ref}
        angle2Ref={angle2Ref}
        setPick={setPick}
        setFace={setFace}
        clearRegions={clearRegions}
        setAxis={setAxis}
        toggleOriginAxes={toggleOriginAxes}
        setSpan={setSpan}
        setAngle1Hot={setAngle1Hot}
        setAngle2Hot={setAngle2Hot}
        setAngle={setAngle}
        setAngle2={setAngle2}
        flip={flip}
        setOperation={setOperation}
      />
    </ToolHudShell>
  );
}

function RevolveHudBody({
  pick,
  hasProfile,
  profileText,
  axis,
  showOriginAxes,
  span,
  angle,
  angle2,
  operation,
  hasBody,
  angle1Hot,
  angle2Hot,
  angle1Ref,
  angle2Ref,
  setPick,
  setFace,
  clearRegions,
  setAxis,
  toggleOriginAxes,
  setSpan,
  setAngle1Hot,
  setAngle2Hot,
  setAngle,
  setAngle2,
  flip,
  setOperation,
}: {
  pick: 'profiles' | 'axis';
  hasProfile: boolean;
  profileText: string;
  axis: RevolveAxisRef | null;
  showOriginAxes: boolean;
  span: RevolveSpan;
  angle: string;
  angle2: string;
  operation: RevolveOperation;
  hasBody: boolean;
  angle1Hot: boolean;
  angle2Hot: boolean;
  angle1Ref: React.RefObject<HTMLInputElement | null>;
  angle2Ref: React.RefObject<HTMLInputElement | null>;
  setPick: (pick: 'profiles' | 'axis') => void;
  setFace: (face: null) => void;
  clearRegions: () => void;
  setAxis: (axis: RevolveAxisRef | null) => void;
  toggleOriginAxes: () => void;
  setSpan: (span: RevolveSpan) => void;
  setAngle1Hot: (hot: boolean) => void;
  setAngle2Hot: (hot: boolean) => void;
  setAngle: (value: string, source: 'type' | 'drag') => void;
  setAngle2: (value: string, source: 'type' | 'drag') => void;
  flip: () => void;
  setOperation: (op: RevolveOperation) => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const accent = hudAccent('solid');
  const originBtnSize = isVertical ? 30 : 26;
  const canCommit = hasProfile && !!axis;

  const stepsRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel={t('hud.revolve.selectionStepAria')}>
          <span
            data-step-state={hasProfile ? 'done' : pick === 'profiles' ? 'active' : 'missing'}
            style={hudStepSegmentStateStyle('solid', pick === 'profiles', hasProfile, false, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPick('profiles')}
              aria-pressed={pick === 'profiles'}
              aria-required={!hasProfile ? true : undefined}
              style={hudStepHitStateBtnStyle('solid', pick === 'profiles', hasProfile)}
              title={
                hasProfile
                  ? t('hud.revolve.step1Done')
                  : t('hud.revolve.step1Req')
              }
            >
              <HudStepBadge step={1} active={pick === 'profiles'} done={hasProfile} />
              <span style={hudStepTextStyle}>{profileText}</span>
            </button>
            {hasProfile ? (
              <button
                type="button"
                aria-label={t('hud.revolve.clearProfilesAria')}
                title={t('hud.revolve.clearProfilesTitle')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  clearRegions();
                  setFace(null);
                  setPick('profiles');
                }}
                style={clearBtnStyle}
              >
                ×
              </button>
            ) : null}
          </span>

          <span
            data-step-state={axis ? 'done' : pick === 'axis' ? 'active' : 'missing'}
            style={hudStepSegmentStateStyle('solid', pick === 'axis', !!axis, true, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPick('axis')}
              aria-pressed={pick === 'axis'}
              aria-required={!axis ? true : undefined}
              style={hudStepHitStateBtnStyle('solid', pick === 'axis', !!axis)}
              title={
                axis
                  ? t('hud.revolve.step2Done')
                  : t('hud.revolve.step2Req')
              }
            >
              <HudStepBadge step={2} active={pick === 'axis'} done={!!axis} />
              <span style={hudStepTextStyle}>{axisLabel(axis)}</span>
            </button>
            {axis ? (
              <button
                type="button"
                aria-label={t('hud.revolve.clearAxisAria')}
                title={t('hud.revolve.clearAxisTitle')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setAxis(null);
                  setPick('axis');
                }}
                style={clearBtnStyle}
              >
                ×
              </button>
            ) : null}
          </span>
        </HudSteps>
      </div>

      <button
        type="button"
        aria-label={t('hud.revolve.toggleOriginAxesAria')}
        aria-pressed={showOriginAxes}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggleOriginAxes}
        title={
          showOriginAxes
            ? t('hud.revolve.hideOriginAxesTitle')
            : t('hud.revolve.showOriginAxesTitle')
        }
        style={{
          width: originBtnSize,
          height: originBtnSize,
          boxSizing: 'border-box',
          padding: 0,
          borderRadius: 6,
          border: `1px solid ${showOriginAxes ? accent : cssVar('border')}`,
          background: showOriginAxes
            ? `color-mix(in srgb, ${accent} 18%, transparent)`
            : cssVar('section-bg'),
          color: showOriginAxes ? accent : cssVar('text-muted'),
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <OriginPickerMark size={isVertical ? 16 : 15} />
      </button>
    </HudPair>
  );

  return (
    <>
      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsRow}
        </div>
      ) : (
        stepsRow
      )}

      <HudSection title={t('hud.revolve.extent')} divided={isVertical}>
        <HudSegmented connected ariaLabel={t('hud.revolve.sidesAria')}>
          {([
            ['one', t('hud.common.oneSide')],
            ['two', t('hud.common.twoSides')],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={span === id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setSpan(id as RevolveSpan)}
              style={adaptiveModeBtnStyle('solid', span === id, layout, { height: 26 })}
            >
              {label}
            </button>
          ))}
        </HudSegmented>

        <HudField label={span === 'two' ? t('hud.common.angle1') : t('hud.common.angle')} hideLabelInHorizontal>
          <HudPair gap={4}>
            <label style={adaptiveFieldBoxStyle('solid', angle1Hot, layout)}>
              <VariableOfferInput
                ref={angle1Ref}
                value={angle}
                placeholder="90"
                aria-label={span === 'two' ? t('hud.revolve.angle1Aria') : t('hud.revolve.angleAria')}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setAngle1Hot(true)}
                onBlur={() => setAngle1Hot(false)}
                onChange={(event) => setAngle(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 48, angle)}
              />
              <span style={hudUnitStyle}>deg</span>
            </label>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={flip}
              style={{
                ...hudModeBtnStyle('solid', false),
                height: isVertical ? 30 : 26,
                padding: '0 7px',
                flexShrink: 0,
              }}
              title={span === 'two' ? t('hud.revolve.swapAnglesTitle') : t('hud.revolve.flipDirTitle')}
            >
              {t('hud.common.flip')}
            </button>
            {span === 'one' ? (
              <>
                {([180, 360] as const).map((preset) => {
                  const trimmed = angle.trim();
                  const numeric = parseFloat(trimmed);
                  const active = Number.isFinite(numeric) && Math.abs(Math.abs(numeric) - preset) < 0.01;
                  const size = isVertical ? 30 : 26;
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-label={t('hud.revolve.setAngleAria', { deg: preset })}
                      aria-pressed={active}
                      title={preset === 180 ? t('hud.revolve.halfRevolveTitle') : t('hud.revolve.fullRevolveTitle')}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const neg = trimmed.startsWith('-');
                        setAngle(neg ? `-${preset}` : String(preset), 'type');
                      }}
                      style={{
                        width: size,
                        height: size,
                        boxSizing: 'border-box',
                        padding: 0,
                        borderRadius: 6,
                        border: `1px solid ${active ? accent : cssVar('border')}`,
                        background: active
                          ? `color-mix(in srgb, ${accent} 18%, transparent)`
                          : cssVar('section-bg'),
                        color: active ? accent : cssVar('text-muted'),
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      {preset === 180 ? (
                        <svg width={15} height={15} viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M2.5 10.5A5.5 5.5 0 0 1 13.5 10.5Z"
                            fill="currentColor"
                            fillOpacity={0.22}
                            stroke="currentColor"
                            strokeWidth={1.4}
                            strokeLinejoin="round"
                          />
                        </svg>
                      ) : (
                        <svg width={15} height={15} viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <circle
                            cx="8"
                            cy="8"
                            r="5.2"
                            fill="currentColor"
                            fillOpacity={0.22}
                            stroke="currentColor"
                            strokeWidth={1.4}
                          />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </>
            ) : null}
          </HudPair>
        </HudField>

        {span === 'two' ? (
          <HudField label={t('hud.common.angle2')} hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle('solid', angle2Hot, layout)}>
              <VariableOfferInput
                ref={angle2Ref}
                value={angle2}
                placeholder="90"
                aria-label={t('hud.revolve.angle2Aria')}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setAngle2Hot(true)}
                onBlur={() => setAngle2Hot(false)}
                onChange={(event) => setAngle2(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 54, angle2)}
              />
              <span style={hudUnitStyle}>deg</span>
            </label>
          </HudField>
        ) : null}
      </HudSection>

      <HudSection title={t('hud.common.operation')}>
        <HudSegmented connected ariaLabel={t('hud.revolve.opAria')}>
          {([
            ['join', t('hud.common.join')],
            ['cut', t('hud.common.cut')],
            ['intersect', t('hud.common.intersect')],
            ['new', t('hud.common.newBody')],
          ] as const).map(([id, label]) => {
            const disabled = (id === 'cut' || id === 'intersect') && !hasBody;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={operation === id}
                disabled={disabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setOperation(id as RevolveOperation)}
                style={{
                  ...adaptiveModeBtnStyle('solid', operation === id, layout, {
                    height: 26,
                    padding: '0 7px',
                    fontSize: 11.5,
                  }),
                  opacity: disabled ? 0.42 : 1,
                  cursor: disabled ? 'default' : 'pointer',
                }}
              >
                {label}
              </button>
            );
          })}
        </HudSegmented>
      </HudSection>

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={{ ...hudCommitBtnStyle('solid', !canCommit), height: 26, padding: '0 11px' }}
          title={
            canCommit
              ? t('hud.revolve.applyEnter')
              : !hasProfile && !axis
                ? t('hud.revolve.selectBothFirst')
                : !hasProfile
                  ? t('hud.revolve.selectProfileFirst')
                  : t('hud.revolve.pickAxisFirst')
          }
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const clearBtnStyle: CSSProperties = {
  marginLeft: 6,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  opacity: 0.7,
  font: 'inherit',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  cursor: 'pointer',
  flexShrink: 0,
};
