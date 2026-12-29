import React, { useEffect, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import type { PatternObjectType, PatternOperation } from '../solid/patternRect';
import {
  usePatternRectStore,
  type PatternRectMode,
  type PatternRectStepType,
} from '../solid/patternRectSession';
import { bindDraggedInput } from './dragInput';
import {
  HudActions,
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
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { LengthUnitLabel } from './UnitLabel';
import { useT } from '../i18n';

export function PatternRectHud() {
  const t = useT();
  const typeTabs = [
    { id: 'bodies', label: t('hudB.pattern.bodies'), title: t('hudB.pattern.bodiesTip') },
    { id: 'faces', label: t('hudB.pattern.faces'), title: t('hudB.pattern.facesTip') },
  ] as const;
  const active = usePatternRectStore((s) => s.active);
  const mode = usePatternRectStore((s) => s.mode);
  const stepType = usePatternRectStore((s) => s.stepType);
  const type = usePatternRectStore((s) => s.type);
  const pick = usePatternRectStore((s) => s.pick);
  const operation = usePatternRectStore((s) => s.operation);
  const bodyIds = usePatternRectStore((s) => s.bodyIds);
  const faces = usePatternRectStore((s) => s.faces);
  const count1 = usePatternRectStore((s) => s.count1);
  const distance1 = usePatternRectStore((s) => s.distance1);
  const count2 = usePatternRectStore((s) => s.count2);
  const distance2 = usePatternRectStore((s) => s.distance2);
  const axis1Start = usePatternRectStore((s) => s.axis1Start);
  const axis1End = usePatternRectStore((s) => s.axis1End);
  const axis2Start = usePatternRectStore((s) => s.axis2Start);
  const axis2End = usePatternRectStore((s) => s.axis2End);
  const error = usePatternRectStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);

  const setMode = usePatternRectStore((s) => s.setMode);
  const setStepType = usePatternRectStore((s) => s.setStepType);
  const setType = usePatternRectStore((s) => s.setType);
  const setPick = usePatternRectStore((s) => s.setPick);
  const setOperation = usePatternRectStore((s) => s.setOperation);
  const setCount1 = usePatternRectStore((s) => s.setCount1);
  const setDistance1 = usePatternRectStore((s) => s.setDistance1);
  const setCount2 = usePatternRectStore((s) => s.setCount2);
  const setDistance2 = usePatternRectStore((s) => s.setDistance2);
  const clearAxis1Points = usePatternRectStore((s) => s.clearAxis1Points);
  const clearAxis2Points = usePatternRectStore((s) => s.clearAxis2Points);
  const clearObjects = usePatternRectStore((s) => s.clearObjects);
  const commit = usePatternRectStore((s) => s.commit);
  const close = usePatternRectStore((s) => s.close);

  const d1Ref = useRef<HTMLInputElement>(null);
  const d2Ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!active) return;
    const r1 = bindDraggedInput('solid-pattern-rect-d1', () => d1Ref.current);
    const r2 = bindDraggedInput('solid-pattern-rect-d2', () => d2Ref.current);
    return () => {
      r1();
      r2();
    };
  }, [active, mode]);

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

  const canCommit = objectCount > 0;
  const displayError = error ?? previewError;

  return (
    <ToolHudShell
      category="solid"
      toolId="patternRect3d"
      title={t('hudB.patternRect.title')}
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
      closeLabel={t('hudB.patternRect.cancel')}
      error={displayError}
    >
      <PatternRectHudBody
        mode={mode}
        stepType={stepType}
        type={type}
        pick={pick}
        operation={operation}
        objectCount={objectCount}
        objectLabel={objectLabel}
        count1={count1}
        distance1={distance1}
        count2={count2}
        distance2={distance2}
        axis1Start={axis1Start}
        axis1End={axis1End}
        axis2Start={axis2Start}
        axis2End={axis2End}
        canCommit={canCommit}
        d1Ref={d1Ref}
        d2Ref={d2Ref}
        setMode={setMode}
        setStepType={setStepType}
        setType={setType}
        setPick={setPick}
        setOperation={setOperation}
        setCount1={setCount1}
        setDistance1={setDistance1}
        setCount2={setCount2}
        setDistance2={setDistance2}
        clearAxis1Points={clearAxis1Points}
        clearAxis2Points={clearAxis2Points}
        clearObjects={clearObjects}
      />
    </ToolHudShell>
  );
}

function PatternRectHudBody(props: {
  mode: PatternRectMode;
  stepType: PatternRectStepType;
  type: PatternObjectType;
  pick: string;
  operation: PatternOperation;
  objectCount: number;
  objectLabel: string;
  count1: string;
  distance1: string;
  count2: string;
  distance2: string;
  axis1Start: [number, number, number] | null;
  axis1End: [number, number, number] | null;
  axis2Start: [number, number, number] | null;
  axis2End: [number, number, number] | null;
  canCommit: boolean;
  d1Ref: React.RefObject<HTMLInputElement | null>;
  d2Ref: React.RefObject<HTMLInputElement | null>;
  setMode: (mode: PatternRectMode) => void;
  setStepType: (stepType: PatternRectStepType) => void;
  setType: (type: PatternObjectType) => void;
  setPick: (
    pick: 'objects' | 'axis1' | 'axis2' | 'axis1Start' | 'axis1End' | 'axis2Start' | 'axis2End',
  ) => void;
  setOperation: (op: PatternOperation) => void;
  setCount1: (v: string) => void;
  setDistance1: (v: string) => void;
  setCount2: (v: string) => void;
  setDistance2: (v: string) => void;
  clearAxis1Points: () => void;
  clearAxis2Points: () => void;
  clearObjects: () => void;
}) {
  const t = useT();
  const typeTabs = [
    { id: 'bodies', label: t('hudB.pattern.bodies'), title: t('hudB.pattern.bodiesTip') },
    { id: 'faces', label: t('hudB.pattern.faces'), title: t('hudB.pattern.facesTip') },
  ] as const;
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const [hotField, setHotField] = useState<string | null>(null);

  const axis1Done = Boolean(props.axis1Start && props.axis1End);
  const axis1Active = props.pick === 'axis1Start' || props.pick === 'axis1End';
  const axis1PtLabel =
    props.pick === 'axis1Start'
      ? t('hudB.pattern.pickStart')
      : props.pick === 'axis1End'
        ? props.mode === 'first'
          ? t('hudB.pattern.pickCopy2')
          : t('hudB.pattern.pickEnd')
        : axis1Done
          ? t('hudB.pattern.axis1Set')
          : t('hudB.pattern.pickAxis1');

  const axis2Done = Boolean(props.axis2Start && props.axis2End);
  const axis2Active = props.pick === 'axis2Start' || props.pick === 'axis2End';
  const axis2PtLabel =
    props.pick === 'axis2Start'
      ? t('hudB.pattern.pickStart')
      : props.pick === 'axis2End'
        ? props.mode === 'first'
          ? t('hudB.pattern.pickCopy2')
          : t('hudB.pattern.pickEnd')
        : axis2Done
          ? t('hudB.pattern.axis2Set')
          : t('hudB.pattern.pickAxis2');

  const d2Num = Number(props.distance2.replace(/mm$/i, ''));
  const showAxis2Qty =
    props.mode === 'distance'
      ? (Number.isFinite(d2Num) && Math.abs(d2Num) > 1e-6) || Number(props.count2) > 1
      : axis2Done || Number(props.count2) > 1;

  const axisRowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    width: isVertical ? '100%' : 'auto',
    minWidth: 0,
  };

  const selectionRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={t('hudB.patternRect.objectsAria')}>
        <span
          data-step-state={props.objectCount > 0 ? 'done' : props.pick === 'objects' ? 'active' : 'missing'}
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
                ? t('hudB.patternRect.selectionDone', { count: props.objectCount })
                : props.type === 'bodies'
                  ? t('hudB.patternRect.selectBodiesReq')
                  : t('hudB.patternRect.selectFacesReq')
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
      </HudSteps>
    </div>
  );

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
          {selectionRow}
        </div>
      ) : (
        selectionRow
      )}

      <HudSection title={t('hudB.pattern.mode')} divided={isVertical}>
        <HudSegmented connected ariaLabel={t('hudB.pattern.modeAria')}>
          {(
            [
              ['distance', t('hudB.pattern.distance')],
              ['points', t('hudB.pattern.betweenPoints')],
              ['first', t('hudB.pattern.firstPoint')],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={props.mode === id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setMode(id)}
              style={adaptiveModeBtnStyle('solid', props.mode === id, layout, {
                height: 26,
                padding: '0 7px',
                fontSize: 11.5,
              })}
            >
              {label}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      {props.mode === 'distance' ? (
        <>
          <HudSection title={t('hudB.pattern.axis1')}>
            <div style={axisRowStyle}>
              <HudQtyStepper
                value={props.count1}
                min={1}
                max={100}
                ariaLabel={t('hudB.pattern.axis1Qty')}
                title={t('hudB.pattern.axis1Qty')}
                onChange={props.setCount1}
              />
              <label
                style={{
                  ...adaptiveFieldBoxStyle('solid', hotField === 'd1', layout),
                  flex: 1,
                  minWidth: 0,
                }}
              >
                <VariableOfferInput
                  ref={props.d1Ref}
                  value={props.distance1.replace(/mm$/i, '')}
                  placeholder="0"
                  aria-label={t('hudB.pattern.axis1DistAria')}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => setHotField('d1')}
                  onBlur={() => setHotField((f) => (f === 'd1' ? null : f))}
                  onChange={(e) => props.setDistance1(e.target.value)}
                  style={adaptiveInputStyle(layout, 64)}
                />
                <LengthUnitLabel style={hudUnitStyle} />
              </label>
            </div>
          </HudSection>

          <HudSection title={t('hudB.pattern.axis2')}>
            <div style={axisRowStyle}>
              {showAxis2Qty && (
                <HudQtyStepper
                  value={props.count2}
                  min={1}
                  max={100}
                  ariaLabel={t('hudB.pattern.axis2Qty')}
                  title={t('hudB.pattern.axis2Qty')}
                  onChange={props.setCount2}
                />
              )}
              <label
                style={{
                  ...adaptiveFieldBoxStyle('solid', hotField === 'd2', layout),
                  flex: 1,
                  minWidth: 0,
                }}
              >
                <VariableOfferInput
                  ref={props.d2Ref}
                  value={props.distance2.replace(/mm$/i, '')}
                  placeholder="0"
                  aria-label={t('hudB.pattern.axis2DistAria')}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => setHotField('d2')}
                  onBlur={() => setHotField((f) => (f === 'd2' ? null : f))}
                  onChange={(e) => props.setDistance2(e.target.value)}
                  style={adaptiveInputStyle(layout, 64)}
                />
                <LengthUnitLabel style={hudUnitStyle} />
              </label>
            </div>
          </HudSection>

          <HudSection title={t('hudB.pattern.step')}>
            <HudSegmented connected ariaLabel={t('hudB.pattern.stepTypeAria')}>
              {(
                [
                  ['total', t('hudB.pattern.total')],
                  ['spacing', t('hudB.pattern.spacing')],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={props.stepType === id}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => props.setStepType(id)}
                  style={adaptiveModeBtnStyle('solid', props.stepType === id, layout, { height: 26 })}
                >
                  {label}
                </button>
              ))}
            </HudSegmented>
          </HudSection>
        </>
      ) : (
        <>
          <HudSection title={t('hudB.pattern.axis1')}>
            <HudSteps ariaLabel={t('hudB.pattern.axis1PointsAria')}>
              <span
                data-step-state={axis1Done ? 'done' : axis1Active ? 'active' : 'missing'}
                style={hudStepSegmentStateStyle('solid', axis1Active, axis1Done, false, isVertical)}
              >
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    props.setPick(props.axis1Start && !props.axis1End ? 'axis1End' : 'axis1Start')
                  }
                  aria-required={!axis1Done ? true : undefined}
                  style={hudStepHitStateBtnStyle('solid', axis1Active, axis1Done)}
                >
                  <HudStepBadge step={2} active={axis1Active} done={axis1Done} />
                  <span style={hudStepTextStyle}>{axis1PtLabel}</span>
                </button>
                {(props.axis1Start || props.axis1End) && (
                  <button
                    type="button"
                    aria-label={t('hudB.pattern.clearAxis1')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      props.clearAxis1Points();
                    }}
                    style={clearBtnStyle}
                  >
                    ×
                  </button>
                )}
              </span>
            </HudSteps>

            <div style={axisRowStyle}>
              <HudQtyStepper
                value={props.count1}
                min={1}
                max={100}
                ariaLabel={t('hudB.pattern.axis1Qty')}
                title={t('hudB.pattern.axis1Qty')}
                onChange={props.setCount1}
              />
              {props.mode === 'first' && (
                <label
                  style={{
                    ...adaptiveFieldBoxStyle('solid', hotField === 'd1', layout),
                    flex: 1,
                    minWidth: 0,
                    opacity: axis1Done ? 1 : 0.45,
                  }}
                >
                  <VariableOfferInput
                    ref={props.d1Ref}
                    value={props.distance1.replace(/mm$/i, '')}
                    placeholder="0"
                    aria-label={t('hudB.pattern.axis1SpacingAria')}
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!axis1Done}
                    onFocus={() => setHotField('d1')}
                    onBlur={() => setHotField((f) => (f === 'd1' ? null : f))}
                    onChange={(e) => props.setDistance1(e.target.value)}
                    style={adaptiveInputStyle(layout, 60)}
                  />
                  <LengthUnitLabel style={hudUnitStyle} />
                </label>
              )}
            </div>
          </HudSection>

          <HudSection title={t('hudB.pattern.axis2')}>
            <HudSteps ariaLabel={t('hudB.pattern.axis2PointsAria')}>
              <span
                data-step-state={axis2Done ? 'done' : axis2Active ? 'active' : 'missing'}
                style={hudStepSegmentStateStyle('solid', axis2Active, axis2Done, false, isVertical)}
              >
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    props.setPick(props.axis2Start && !props.axis2End ? 'axis2End' : 'axis2Start')
                  }
                  style={hudStepHitStateBtnStyle('solid', axis2Active, axis2Done)}
                >
                  <HudStepBadge step={3} active={axis2Active} done={axis2Done} />
                  <span style={hudStepTextStyle}>{axis2PtLabel}</span>
                </button>
                {(props.axis2Start || props.axis2End) && (
                  <button
                    type="button"
                    aria-label={t('hudB.pattern.clearAxis2')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      props.clearAxis2Points();
                    }}
                    style={clearBtnStyle}
                  >
                    ×
                  </button>
                )}
              </span>
            </HudSteps>

            <div style={axisRowStyle}>
              {showAxis2Qty && (
                <HudQtyStepper
                  value={props.count2}
                  min={1}
                  max={100}
                  ariaLabel={t('hudB.pattern.axis2Qty')}
                  title={t('hudB.pattern.axis2Qty')}
                  onChange={props.setCount2}
                />
              )}
              {props.mode === 'first' && (
                <label
                  style={{
                    ...adaptiveFieldBoxStyle('solid', hotField === 'd2', layout),
                    flex: 1,
                    minWidth: 0,
                    opacity: axis2Done ? 1 : 0.45,
                  }}
                >
                  <VariableOfferInput
                    ref={props.d2Ref}
                    value={props.distance2.replace(/mm$/i, '')}
                    placeholder="0"
                    aria-label={t('hudB.pattern.axis2SpacingAria')}
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!axis2Done}
                    onFocus={() => setHotField('d2')}
                    onBlur={() => setHotField((f) => (f === 'd2' ? null : f))}
                    onChange={(e) => props.setDistance2(e.target.value)}
                    style={adaptiveInputStyle(layout, 60)}
                  />
                  <LengthUnitLabel style={hudUnitStyle} />
                </label>
              )}
            </div>
          </HudSection>
        </>
      )}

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
          title={
            props.canCommit
              ? t('hudB.patternRect.applyTip')
              : props.type === 'bodies'
                ? t('hudB.patternRect.selectBodiesFirst')
                : t('hudB.patternRect.selectFacesFirst')
          }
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
