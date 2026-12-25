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

const PATTERN_CIRC_TYPE_TABS = [
  { id: 'bodies', label: 'Bodies', title: 'Pattern whole bodies' },
  { id: 'faces', label: 'Faces', title: 'Pattern selected faces' },
] as const;

export function PatternCircHud() {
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
        ? `Bodies (${objectCount})`
        : 'Select bodies'
      : objectCount > 0
        ? `Faces (${objectCount})`
        : 'Select faces';

  const canCommit = objectCount > 0 && axis !== null;
  const displayError = error ?? previewError;

  return (
    <ToolHudShell
      category="solid"
      toolId="patternCirc3d"
      title="Circular Pattern"
      phoneHeaderSlot={
        <HudTabs
          ariaLabel="Pattern object type"
          activeId={type}
          onChange={(id) => setType(id as PatternObjectType)}
          tabs={PATTERN_CIRC_TYPE_TABS}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel circular pattern"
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
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const accent = hudAccent('solid');
  const originBtnSize = isVertical ? 30 : 26;
  const [angleHot, setAngleHot] = useState(false);

  const axisText = props.axis ? 'Axis set' : 'Pick axis';

  const stepsRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel="Circular pattern selection step">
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
                  ? `Step 1 complete (${props.objectCount} selected) — click to add/change`
                  : `Required — Step 1: Select ${props.type} to pattern (Tab to switch)`
              }
            >
              <HudStepBadge step={1} active={props.pick === 'objects'} done={props.objectCount > 0} />
              <span style={hudStepTextStyle}>{props.objectLabel}</span>
            </button>
            {props.objectCount > 0 && (
              <button
                type="button"
                aria-label="Clear selected objects"
                title="Clear selected objects"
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
                  ? 'Step 2 complete — click to change pattern axis'
                  : 'Required — Step 2: Pick a circular edge, linear edge, cylinder face, or origin axis (Tab to switch)'
              }
            >
              <HudStepBadge step={2} active={props.pick === 'axis'} done={props.axis !== null} />
              <span style={hudStepTextStyle}>{axisText}</span>
            </button>
            {props.axis && (
              <button
                type="button"
                aria-label="Clear selected axis"
                title="Clear selected axis"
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
        aria-label="Toggle origin axes picker"
        aria-pressed={props.showOriginAxes}
        onMouseDown={(e) => e.preventDefault()}
        onClick={props.toggleOriginAxes}
        title={
          props.showOriginAxes
            ? 'Hide origin X / Y / Z axes'
            : 'Show origin X / Y / Z axes for picking'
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
    ? 'Apply circular pattern (Enter)'
    : props.objectCount === 0 && props.axis === null
      ? `Select ${props.type} and pick an axis first`
      : props.objectCount === 0
        ? `Select ${props.type} to pattern first`
        : 'Pick a pattern axis first';

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel="Pattern object type"
          activeId={props.type}
          onChange={(id) => props.setType(id as PatternObjectType)}
          tabs={PATTERN_CIRC_TYPE_TABS}
        />
      )}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsRow}
        </div>
      ) : (
        stepsRow
      )}

      <HudSection title="Extent" divided={isVertical}>
        <HudSegmented connected ariaLabel="Circular pattern type">
          {(
            [
              ['full', 'Full'],
              ['partial', 'Angle'],
              ['symmetric', 'Symmetric'],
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

        <HudField label="Qty">
          <HudQtyStepper
            value={props.count}
            min={2}
            max={100}
            ariaLabel="Circular pattern quantity"
            title="Quantity"
            onChange={props.setCount}
          />
        </HudField>

        {props.patternType !== 'full' && (
          <HudField label="Angle">
            <HudPair gap={5} fullWidthInVertical>
              <label
                style={{ ...adaptiveFieldBoxStyle('solid', angleHot, layout), flex: 1, minWidth: 0 }}
                title="Angle in degrees"
              >
                <VariableOfferInput
                  ref={props.angleRef}
                  value={props.angle.replace(/deg|°$/i, '')}
                  placeholder="180"
                  aria-label="Circular pattern angle in degrees"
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
                  aria-label="Flip circular pattern direction"
                  title={props.flip ? 'Clockwise (click to flip)' : 'Counter-clockwise (click to flip)'}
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
                  {props.flip ? 'CW ↻' : 'CCW ↺'}
                </button>
              )}
            </HudPair>
          </HudField>
        )}
      </HudSection>

      <HudSection title="Operation">
        <HudSegmented connected ariaLabel="Pattern operation">
          {(
            [
              ['newBody', 'New Body'],
              ['join', 'Join'],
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
          OK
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
