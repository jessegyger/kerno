import React, { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PrimitiveOperation } from '../solid/sphere';
import { useSweepStore } from '../solid/sweepSession';
import { bindDraggedInput } from './dragInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import {
  HudActions,
  HudField,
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
import { useT, type I18nKey } from '../i18n';

const OPERATIONS: { value: PrimitiveOperation; labelKey: I18nKey }[] = [
  { value: 'new_body', labelKey: 'hud.common.new' },
  { value: 'join', labelKey: 'hud.common.join' },
  { value: 'cut', labelKey: 'hud.common.cut' },
  { value: 'intersect', labelKey: 'hud.common.intersect' },
];

export function SweepHud() {
  const t = useT();
  const active = useSweepStore((s) => s.active);
  const editingId = useSweepStore((s) => s.editingId);
  const pick = useSweepStore((s) => s.pick);
  const profile = useSweepStore((s) => s.profile);
  const path = useSweepStore((s) => s.path);
  const distance = useSweepStore((s) => s.distance);
  const twist = useSweepStore((s) => s.twist);
  const taperAngle = useSweepStore((s) => s.taperAngle);
  const operation = useSweepStore((s) => s.operation);
  const error = useSweepStore((s) => s.error);
  const setPick = useSweepStore((s) => s.setPick);
  const setProfile = useSweepStore((s) => s.setProfile);
  const setPath = useSweepStore((s) => s.setPath);
  const setDistance = useSweepStore((s) => s.setDistance);
  const setTwist = useSweepStore((s) => s.setTwist);
  const setTaperAngle = useSweepStore((s) => s.setTaperAngle);
  const setOperation = useSweepStore((s) => s.setOperation);
  const commit = useSweepStore((s) => s.commit);
  const close = useSweepStore((s) => s.close);

  const distRef = useRef<HTMLInputElement>(null);
  const [hotField, setHotField] = useState<'distance' | 'twist' | 'taper' | null>(null);

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('sweep-distance', () => distRef.current);
  }, [active]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="sweep"
      title={editingId ? t('hud.sweep.titleEdit') : t('hud.sweep.title')}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.sweep.cancel')}
      error={error}
    >
      <SweepHudBody
        pick={pick}
        profile={profile}
        path={path}
        distance={distance}
        twist={twist}
        taperAngle={taperAngle}
        operation={operation}
        hotField={hotField}
        distRef={distRef}
        setHotField={setHotField}
        setPick={setPick}
        clearProfile={() => {
          setProfile(null);
          setPick('profile');
        }}
        clearPath={() => {
          setPath(null);
          setPick('path');
        }}
        setDistance={setDistance}
        setTwist={setTwist}
        setTaperAngle={setTaperAngle}
        setOperation={setOperation}
      />
    </ToolHudShell>
  );
}

function SweepHudBody({
  pick,
  profile,
  path,
  distance,
  twist,
  taperAngle,
  operation,
  hotField,
  distRef,
  setHotField,
  setPick,
  clearProfile,
  clearPath,
  setDistance,
  setTwist,
  setTaperAngle,
  setOperation,
}: {
  pick: 'profile' | 'path';
  profile: { label?: string; kind: string } | null;
  path: { kind: string; itemIds?: string[]; edgeNames?: string[] } | null;
  distance: string;
  twist: string;
  taperAngle: string;
  operation: PrimitiveOperation;
  hotField: 'distance' | 'twist' | 'taper' | null;
  distRef: React.RefObject<HTMLInputElement | null>;
  setHotField: (field: 'distance' | 'twist' | 'taper' | null) => void;
  setPick: (pick: 'profile' | 'path') => void;
  clearProfile: () => void;
  clearPath: () => void;
  setDistance: (v: string, source?: 'type' | 'drag') => void;
  setTwist: (v: string) => void;
  setTaperAngle: (v: string) => void;
  setOperation: (op: PrimitiveOperation) => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const hasProfile = Boolean(profile);
  const hasPath = Boolean(path);
  const canCommit = hasProfile && hasPath;

  const pathLabel = !path
    ? t('hud.common.selectPath')
    : path.kind === 'edge'
      ? (path.edgeNames?.length ?? 1) > 1
        ? t('hud.sweep.edgeChain', { count: path.edgeNames!.length })
        : t('hud.common.solidEdge')
      : (path.itemIds?.length ?? 1) > 1
        ? t('hud.common.sketchChain', { count: path.itemIds!.length })
        : t('hud.sweep.sketchPath');

  const stepsControl = (
    <HudSteps ariaLabel={t('hud.sweep.selectionStepAria')}>
      <span
        data-step-state={hasProfile ? 'done' : pick === 'profile' ? 'active' : 'missing'}
        style={hudStepSegmentStateStyle('solid', pick === 'profile', hasProfile, false, isVertical)}
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setPick('profile')}
          aria-pressed={pick === 'profile'}
          aria-required={!hasProfile ? true : undefined}
          style={hudStepHitStateBtnStyle('solid', pick === 'profile', hasProfile)}
          title={
            hasProfile
              ? t('hud.sweep.step1Done')
              : t('hud.sweep.step1Req')
          }
        >
          <HudStepBadge step={1} active={pick === 'profile'} done={hasProfile} />
          <span style={hudStepTextStyle}>{profile ? (profile.label ?? t('hud.sweep.profileOne')) : t('hud.common.selectProfile')}</span>
        </button>
        {hasProfile ? (
          <button
            type="button"
            aria-label={t('hud.sweep.clearProfileAria')}
            title={t('hud.sweep.clearProfileTitle')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearProfile}
            style={clearBtnStyle}
          >
            ×
          </button>
        ) : null}
      </span>

      <span
        data-step-state={hasPath ? 'done' : pick === 'path' ? 'active' : 'missing'}
        style={hudStepSegmentStateStyle('solid', pick === 'path', hasPath, true, isVertical)}
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setPick('path')}
          aria-pressed={pick === 'path'}
          aria-required={!hasPath ? true : undefined}
          style={hudStepHitStateBtnStyle('solid', pick === 'path', hasPath)}
          title={
            hasPath
              ? t('hud.sweep.step2Done')
              : t('hud.sweep.step2Req')
          }
        >
          <HudStepBadge step={2} active={pick === 'path'} done={hasPath} />
          <span style={hudStepTextStyle}>{pathLabel}</span>
        </button>
        {hasPath ? (
          <button
            type="button"
            aria-label={t('hud.common.clearPath')}
            title={t('hud.common.clearSelectedPath')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearPath}
            style={clearBtnStyle}
          >
            ×
          </button>
        ) : null}
      </span>
    </HudSteps>
  );

  return (
    <>
      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsControl}
        </div>
      ) : (
        stepsControl
      )}

      {profile && path ? (
        <>
          <HudSection title={t('hud.common.options')}>
            <HudField label={t('hud.common.distance')}>
              <label style={adaptiveFieldBoxStyle('solid', hotField === 'distance', layout)}>
                <input
                  ref={distRef}
                  aria-label={t('hud.sweep.distRatioAria')}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={distance}
                  onChange={(e) => setDistance(e.target.value, 'type')}
                  onFocus={() => setHotField('distance')}
                  onBlur={() => setHotField(null)}
                  placeholder="1"
                  style={adaptiveInputStyle(layout, 48, distance)}
                />
              </label>
            </HudField>
            <HudField label={t('hud.common.twist')}>
              <label style={adaptiveFieldBoxStyle('solid', hotField === 'twist', layout)}>
                <input
                  aria-label={t('hud.sweep.twistAria')}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={twist.replace(/°$/, '')}
                  onChange={(e) => setTwist(e.target.value)}
                  onFocus={() => setHotField('twist')}
                  onBlur={() => setHotField(null)}
                  placeholder="0"
                  style={adaptiveInputStyle(layout, 42, twist.replace(/°$/, ''))}
                />
                <span style={hudUnitStyle}>°</span>
              </label>
            </HudField>
            <HudField label={t('hud.common.taper')}>
              <label style={adaptiveFieldBoxStyle('solid', hotField === 'taper', layout)}>
                <input
                  aria-label={t('hud.sweep.taperAria')}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={taperAngle.replace(/°$/, '')}
                  onChange={(e) => setTaperAngle(e.target.value)}
                  onFocus={() => setHotField('taper')}
                  onBlur={() => setHotField(null)}
                  placeholder="0"
                  style={adaptiveInputStyle(layout, 42, taperAngle.replace(/°$/, ''))}
                />
                <span style={hudUnitStyle}>°</span>
              </label>
            </HudField>
          </HudSection>

          <HudSection title={t('hud.common.operation')}>
            <HudSegmented connected ariaLabel={t('hud.sweep.opAria')}>
              {OPERATIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={operation === opt.value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setOperation(opt.value)}
                  style={{
                    ...adaptiveModeBtnStyle('solid', operation === opt.value, layout),
                    height: isVertical ? 28 : 26,
                    padding: isVertical || isPhoneHorizontal ? '0 5px' : '0 8px',
                    fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
                  }}
                >
                  {t(opt.labelKey)}
                </button>
              ))}
            </HudSegmented>
          </HudSection>
        </>
      ) : null}

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={hudCommitBtnStyle('solid', !canCommit)}
          title={
            !hasProfile
              ? t('hud.sweep.selectProfileFirst')
              : !hasPath
                ? t('hud.sweep.selectPathFirst')
                : t('hud.sweep.createEnter')
          }
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const clearBtnStyle: CSSProperties = {
  height: '100%',
  padding: '0 6px 0 2px',
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  opacity: 0.7,
  font: 'inherit',
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
};
