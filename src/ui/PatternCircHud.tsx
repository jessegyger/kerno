import React, { useEffect, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import type {
  CircPatternType,
  PatternAxisRef,
  PatternObjectType,
  PatternOperation,
} from '../solid/patternCirc';
import { usePatternCircStore, type PatternCircPickStep } from '../solid/patternCircSession';
import { bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudPair,
  HudQtyStepper,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudSteps,
  HudTabs,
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
import { hudAccent, hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { useT } from '../i18n';

export function PatternCircHud() {
  const t = useT();
  const typeTabs = [
    { id: 'bodies', label: t('hudB.pattern.bodies'), title: t('hudB.pattern.bodiesTip') },
    { id: 'faces', label: t('hudB.pattern.faces'), title: t('hudB.pattern.facesTip') },
  ] as const;
  const active = usePatternCircStore((s) => s.active);
  const type = usePatternCircStore((s) => s.type);
  const pick = usePatternCircStore((s) => s.pick);
  const operation = usePatternCircStore((s) => s.operation);
  const bodyIds = usePatternCircStore((s) => s.bodyIds);
  const faces = usePatternCircStore((s) => s.faces);
  const axis = usePatternCircStore((s) => s.axis);
  const count = usePatternCircStore((s) => s.count);
  const patternType = usePatternCircStore((s) => s.patternType);
  const angle = usePatternCircStore((s) => s.angle);
  const flip = usePatternCircStore((s) => s.flip);
  const showOriginAxes = usePatternCircStore((s) => s.showOriginAxes);
  const error = usePatternCircStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);

  const setType = usePatternCircStore((s) => s.setType);
  const setPick = usePatternCircStore((s) => s.setPick);
  const setOperation = usePatternCircStore((s) => s.setOperation);
  const setCount = usePatternCircStore((s) => s.setCount);
  const setPatternType = usePatternCircStore((s) => s.setPatternType);
  const setAngle = usePatternCircStore((s) => s.setAngle);
  const toggleFlip = usePatternCircStore((s) => s.toggleFlip);
  const toggleOriginAxes = usePatternCircStore((s) => s.toggleOriginAxes);
  const clearObjects = usePatternCircStore((s) => s.clearObjects);
  const clearAxis = usePatternCircStore((s) => s.clearAxis);
  const commit = usePatternCircStore((s) => s.commit);
  const close = usePatternCircStore((s) => s.close);

  const angleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!active || patternType === 'full') return;
    return bindDraggedInput('solid-pattern-circ-angle', () => angleRef.current);
  }, [active, patternType]);

  if (!active) return null;

  const objectCount = type === 'bodies' ? bodyIds.length : faces.length;
  const objectLabel =
    type === 'bodies'
      ? objectCount > 0
        ? t('hudB.pattern.bodiesCount', { count: objectCount })
        : t('hudB.pattern.selectBodies')
      : objectCount > 0
        ? t('hudB.pattern.facesCount', { count: objectCount })
        : t('hudB.pattern.selectFaces');

  const canCommit = objectCount > 0 && axis !== null;
  const displayError = error ?? previewError;

  return (
    <ToolHudShell
      category="solid"
      toolId="patternCirc3d"
      title={t('hudB.patternCirc.title')}
      phoneHeaderSlot={
        <HudTabs
          ariaLabel={t('hudB.pattern.objectTypeAria')}
          activeId={type}
          onChange={(id) => setType(id as PatternObjectType)}
          tabs={typeTabs}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hudB.patternCirc.cancel')}
      error={displayError}
    >
      <PatternCircHudBody
        type={type}
        pick={pick}
        operation={operation}
        objectCount={objectCount}
        objectLabel={objectLabel}
        axis={axis}
        count={count}
        patternType={patternType}
        angle={angle}
        flip={flip}
        showOriginAxes={showOriginAxes}
        canCommit={canCommit}
        angleRef={angleRef}
        setType={setType}
        setPick={setPick}
        setOperation={setOperation}
        setCount={setCount}
        setPatternType={setPatternType}
        setAngle={setAngle}
        toggleFlip={toggleFlip}
        toggleOriginAxes={toggleOriginAxes}
        clearObjects={clearObjects}
        clearAxis={clearAxis}
      />
    </ToolHudShell>
  );
}

function PatternCircHudBody(props: {
  type: PatternObjectType;
  pick: PatternCircPickStep;
  operation: PatternOperation;
  objectCount: number;
  objectLabel: string;
  axis: PatternAxisRef | null;
  count: string;
  patternType: CircPatternType;
  angle: string;
  flip: boolean;
  showOriginAxes: boolean;
  canCommit: boolean;
  angleRef: React.RefObject<HTMLInputElement | null>;
  setType: (type: PatternObjectType) => void;
  setPick: (pick: PatternCircPickStep) => void;
  setOperation: (op: PatternOperation) => void;
  setCount: (v: string) => void;
  setPatternType: (t: CircPatternType) => void;
  setAngle: (v: string) => void;
  toggleFlip: () => void;
  toggleOriginAxes: () => void;
  clearObjects: () => void;
  clearAxis: () => void;
}) {
  const t = useT();
  const typeTabs = [
    { id: 'bodies', label: t('hudB.pattern.bodies'), title: t('hudB.pattern.bodiesTip') },
    { id: 'faces', label: t('hudB.pattern.faces'), title: t('hudB.pattern.facesTip') },
  ] as const;
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const accent = hudAccent('solid');
  const originBtnSize = isVertical ? 30 : 26;
  const [angleHot, setAngleHot] = useState(false);

  const axisText = props.axis ? t('hudB.patternCirc.axisSet') : t('hudB.patternCirc.pickAxis');

  const stepsRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel={t('hudB.patternCirc.stepsAria')}>
          <span
            data-step-state={
              props.objectCount > 0 ? 'done' : props.pick === 'objects' ? 'active' : 'missing'
            }
            style={hudStepSegmentStateStyle(
              'solid',
              props.pick === 'objects',
              props.objectCount > 0,
              false,
              isVertical,
            )}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setPick('objects')}
              aria-pressed={props.pick === 'objects'}
              aria-required={props.objectCount === 0 ? true : undefined}
              style={hudStepHitStateBtnStyle('solid', props.pick === 'objects', props.objectCount > 0)}
              title={
                props.objectCount > 0
                  ? t('hudB.patternCirc.step1Done', { count: props.objectCount })
                  : props.type === 'bodies'
                    ? t('hudB.patternCirc.step1BodiesReq')
                    : t('hudB.patternCirc.step1FacesReq')
              }
            >
              <HudStepBadge step={1} active={props.pick === 'objects'} done={props.objectCount > 0} />
              <span style={hudStepTextStyle}>{props.objectLabel}</span>
            </button>
            {props.objectCount > 0 && (
              <button
                type="button"
                aria-label={t('hudB.pattern.clearSelectedObjects')}
                title={t('hudB.pattern.clearSelectedObjects')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  props.clearObjects();
                }}
                style={clearBtnStyle}
              >
                ×
              </button>
            )}
          </span>

          <span
            data-step-state={props.axis !== null ? 'done' : props.pick === 'axis' ? 'active' : 'missing'}
            style={hudStepSegmentStateStyle(
              'solid',
              props.pick === 'axis',
              props.axis !== null,
              true,
              isVertical,
            )}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setPick('axis')}
              aria-pressed={props.pick === 'axis'}
              aria-required={props.axis === null ? true : undefined}
              style={hudStepHitStateBtnStyle('solid', props.pick === 'axis', props.axis !== null)}
              title={
                props.axis !== null
                  ? t('hudB.patternCirc.step2Done')
                  : t('hudB.patternCirc.step2Req')
              }
            >
              <HudStepBadge step={2} active={props.pick === 'axis'} done={props.axis !== null} />
              <span style={hudStepTextStyle}>{axisText}</span>
            </button>
            {props.axis && (
              <button
                type="button"
                aria-label={t('hudB.patternCirc.clearAxis')}
                title={t('hudB.patternCirc.clearAxis')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  props.clearAxis();
                }}
                style={clearBtnStyle}
              >
                ×
              </button>
            )}
          </span>
        </HudSteps>
      </div>

      <button
        type="button"
        aria-label={t('hudB.patternCirc.toggleOriginAxes')}
        aria-pressed={props.showOriginAxes}
        onMouseDown={(e) => e.preventDefault()}
        onClick={props.toggleOriginAxes}
        title={
          props.showOriginAxes
            ? t('hudB.patternCirc.hideOriginAxes')
            : t('hudB.patternCirc.showOriginAxes')
        }
        style={{
          width: originBtnSize,
          height: originBtnSize,
          boxSizing: 'border-box',
          padding: 0,
          borderRadius: 6,
          border: `1px solid ${props.showOriginAxes ? accent : cssVar('border')}`,
          background: props.showOriginAxes
            ? `color-mix(in srgb, ${accent} 18%, transparent)`
            : cssVar('section-bg'),
          color: props.showOriginAxes ? accent : cssVar('text-muted'),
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

  const commitTitle = props.canCommit
    ? t('hudB.patternCirc.applyTip')
    : props.objectCount === 0 && props.axis === null
      ? props.type === 'bodies'
        ? t('hudB.patternCirc.selectBodiesAndAxisFirst')
        : t('hudB.patternCirc.selectFacesAndAxisFirst')
      : props.objectCount === 0
        ? props.type === 'bodies'
          ? t('hudB.patternRect.selectBodiesFirst')
          : t('hudB.patternRect.selectFacesFirst')
        : t('hudB.patternCirc.pickAxisFirst');

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel={t('hudB.pattern.objectTypeAria')}
          activeId={props.type}
          onChange={(id) => props.setType(id as PatternObjectType)}
          tabs={typeTabs}
        />
      )}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsRow}
        </div>
      ) : (
        stepsRow
      )}

      <HudSection title={t('hudB.pattern.extent')} divided={isVertical}>
        <HudSegmented connected ariaLabel={t('hudB.pattern.circTypeAria')}>
          {(
            [
              ['full', t('hudB.pattern.full')],
              ['partial', t('hudB.pattern.angle')],
              ['symmetric', t('hudB.pattern.symmetric')],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={props.patternType === id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setPatternType(id)}
              style={adaptiveModeBtnStyle('solid', props.patternType === id, layout, { height: 26 })}
            >
              {label}
            </button>
          ))}
        </HudSegmented>

        <HudField label={t('hudB.pattern.qty')}>
          <HudQtyStepper
            value={props.count}
            min={2}
            max={100}
            ariaLabel={t('hudB.pattern.circQtyAria')}
            title={t('hudB.pattern.quantity')}
            onChange={props.setCount}
          />
        </HudField>

        {props.patternType !== 'full' && (
          <HudField label={t('hudB.pattern.angle')}>
            <HudPair gap={5} fullWidthInVertical>
              <label
                style={{ ...adaptiveFieldBoxStyle('solid', angleHot, layout), flex: 1, minWidth: 0 }}
                title={t('hudB.pattern.angleDegTip')}
              >
                <VariableOfferInput
                  ref={props.angleRef}
                  value={props.angle.replace(/deg|°$/i, '')}
                  placeholder="180"
                  aria-label={t('hudB.pattern.circAngleAria')}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => setAngleHot(true)}
                  onBlur={() => setAngleHot(false)}
                  onChange={(e) => props.setAngle(e.target.value)}
                  style={adaptiveInputStyle(layout, 56)}
                />
                <span style={hudUnitStyle}>°</span>
              </label>
              {props.patternType === 'partial' && (
                <button
                  type="button"
                  aria-label={t('hudB.pattern.flipCircAria')}
                  title={props.flip ? t('hudB.pattern.cwTip') : t('hudB.pattern.ccwTip')}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={props.toggleFlip}
                  style={{
                    ...hudModeBtnStyle('solid', props.flip),
                    height: isVertical ? 30 : 26,
                    padding: '0 8px',
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {props.flip ? t('hudB.pattern.cw') : t('hudB.pattern.ccw')}
                </button>
              )}
            </HudPair>
          </HudField>
        )}
      </HudSection>

      <HudSection title={t('hudB.prim.operation')}>
        <HudSegmented connected ariaLabel={t('hudB.pattern.opAria')}>
          {(
            [
              ['newBody', t('hudB.pattern.newBody')],
              ['join', t('hudB.prim.op.join')],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={props.operation === id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setOperation(id)}
              style={adaptiveModeBtnStyle('solid', props.operation === id, layout, { height: 26 })}
            >
              {label}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudActions>
        <button
          type="submit"
          disabled={!props.canCommit}
          style={{ ...hudCommitBtnStyle('solid', !props.canCommit), height: 26, padding: '0 11px' }}
          title={commitTitle}
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const clearBtnStyle: React.CSSProperties = {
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
