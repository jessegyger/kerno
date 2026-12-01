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
  HudSegmented,
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import {
  hudCommitBtnStyle,
  hudModeBtnStyle,
  hudStepHitBtnStyle,
  hudStepSegmentStyle,
  hudUnitStyle,
} from './hudStyles';
import { cssVar } from './theme';

function QtyStepper({
  value,
  min = 2,
  max = 100,
  ariaLabel,
  title,
  onChange,
}: {
  value: string;
  min?: number;
  max?: number;
  ariaLabel: string;
  title: string;
  onChange: (next: string) => void;
}) {
  const num = Number(value);
  const current = Number.isFinite(num) ? Math.round(num) : min;
  const step = (delta: number) => {
    const next = Math.max(min, Math.min(max, current + delta));
    onChange(String(next));
  };
  return (
    <div
      title={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        borderRadius: 6,
        border: `1px solid ${cssVar('border')}`,
        background: cssVar('input-bg'),
        overflow: 'hidden',
        height: 28,
        minWidth: 92,
      }}
    >
      <button
        type="button"
        aria-label={`Decrease ${ariaLabel}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => step(-1)}
        style={qtyBtnStyle}
      >
        −
      </button>
      <input
        type="text"
        inputMode="numeric"
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          flex: 1,
          minWidth: 36,
          width: 38,
          textAlign: 'center',
          border: 'none',
          outline: 'none',
          background: 'transparent',
          color: cssVar('text'),
          fontSize: 12,
          fontVariantNumeric: 'tabular-nums',
          padding: '0 2px',
        }}
      />
      <button
        type="button"
        aria-label={`Increase ${ariaLabel}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => step(1)}
        style={qtyBtnStyle}
      >
        +
      </button>
    </div>
  );
}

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
        : 'Bodies'
      : objectCount > 0
        ? `Faces (${objectCount})`
        : 'Faces';

  const canCommit = objectCount > 0 && axis !== null;
  const displayError = error ?? previewError;

  return (
    <ToolHudShell
      category="solid"
      toolId="patternCirc3d"
      title="Circular Pattern"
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
  const [angleHot, setAngleHot] = useState(false);

  const axisText = props.axis
    ? 'Axis (1)'
    : props.pick === 'axis'
      ? 'Pick Axis…'
      : 'Axis';

  return (
    <>
      <HudSegmented ariaLabel="Pattern object type">
        {(
          [
            ['bodies', 'Bodies'],
            ['faces', 'Faces'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={props.type === id}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setType(id)}
            style={adaptiveModeBtnStyle('solid', props.type === id, layout, { height: 26 })}
          >
            {label}
          </button>
        ))}
      </HudSegmented>

      <HudSteps ariaLabel="Circular pattern selection step">
        <span style={stepSegmentStyle(props.pick === 'objects', false, isVertical)}>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setPick('objects')}
            aria-pressed={props.pick === 'objects'}
            style={hudStepHitBtnStyle('solid', props.pick === 'objects')}
            title="Step 1: Select bodies or faces to pattern (Tab to switch)"
          >
            {props.objectLabel}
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

        <span style={stepSegmentStyle(props.pick === 'axis', true, isVertical)}>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setPick('axis')}
            aria-pressed={props.pick === 'axis'}
            style={hudStepHitBtnStyle('solid', props.pick === 'axis')}
            title="Step 2: Pick a circular edge, linear edge, cylinder face, or origin axis (Tab to switch)"
          >
            {axisText}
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

      <HudSegmented ariaLabel="Circular pattern type">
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
        <QtyStepper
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', minWidth: 0 }}>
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
                style={{ ...hudModeBtnStyle('solid', props.flip), height: 28, flexShrink: 0 }}
              >
                {props.flip ? 'CW ↻' : 'CCW ↺'}
              </button>
            )}
          </div>
        </HudField>
      )}

      <HudSegmented ariaLabel="Origin axes visibility">
        <button
          type="button"
          aria-pressed={props.showOriginAxes}
          onMouseDown={(e) => e.preventDefault()}
          onClick={props.toggleOriginAxes}
          style={adaptiveModeBtnStyle('solid', props.showOriginAxes, layout, { height: 24 })}
          title="Show or hide 3D Origin X / Y / Z axes for picking"
        >
          {props.showOriginAxes ? 'Origin Axes: On' : 'Show Origin Axes'}
        </button>
      </HudSegmented>

      <HudSegmented ariaLabel="Pattern operation">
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

      <HudActions>
        <button
          type="submit"
          disabled={!props.canCommit}
          style={{ ...hudCommitBtnStyle('solid', !props.canCommit), height: 26, padding: '0 11px' }}
        >
          OK
        </button>
      </HudActions>
    </>
  );
}

function stepSegmentStyle(
  on: boolean,
  borderLeft: boolean,
  isVertical: boolean,
): React.CSSProperties {
  const base = hudStepSegmentStyle('solid', on, borderLeft);
  if (isVertical) {
    return { ...base, flex: '1 1 0', justifyContent: 'space-between', minWidth: 0 };
  }
  return base;
}

const qtyBtnStyle: React.CSSProperties = {
  width: 26,
  height: '100%',
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  cursor: 'pointer',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  flexShrink: 0,
};

const clearBtnStyle: React.CSSProperties = {
  marginLeft: 4,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  cursor: 'pointer',
  flexShrink: 0,
};
