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
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudModeBtnStyle, hudStatusPillStyle, hudUnitStyle } from './hudStyles';

function axisLabel(axis: RevolveAxisRef | null): string {
  if (!axis) return 'Select axis';
  if (axis.kind === 'datum') {
    if (axis.id === 'dat_axis_x') return 'X Axis';
    if (axis.id === 'dat_axis_y') return 'Y Axis';
    if (axis.id === 'dat_axis_z') return 'Z Axis';
    return 'Axis';
  }
  if (axis.kind === 'edge') return 'Edge';
  if (axis.kind === 'sketchLine') return 'Sketch Line';
  if (axis.kind === 'cylinderFace') return 'Cyl Axis';
  return 'Axis';
}

export function RevolveHud() {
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
    ? 'Face'
    : selectedCount > 0
      ? `${selectedCount} ${selectedCount === 1 ? 'profile' : 'profiles'}`
      : 'Select profile';

  return (
    <ToolHudShell
      category="solid"
      toolId="revolve"
      title="Revolve"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel revolve"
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
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';

  return (
    <>
      <HudPair>
        <HudSteps>
          <div
            style={{
              ...hudStatusPillStyle('solid', pick === 'profiles', hasProfile),
              ...(isVertical ? { flex: '1 0 auto', justifyContent: 'space-between', borderRadius: '6px 0 0 6px' } : { borderRadius: '6px 0 0 6px' }),
            }}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPick('profiles')}
              style={pillBtnStyle}
              title="Click sketch loops or a planar solid face"
            >
              {isVertical ? profileText : `Profile: ${profileText}`}
            </button>
            {hasProfile ? (
              <button
                type="button"
                aria-label="Clear profiles"
                title="Clear selected profiles"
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
          </div>

          <div
            style={{
              ...hudStatusPillStyle('solid', pick === 'axis', !!axis),
              ...(isVertical ? { flex: '1 0 auto', justifyContent: 'space-between', borderLeft: 'none', borderRadius: '0 6px 6px 0' } : { borderLeft: 'none', borderRadius: '0 6px 6px 0' }),
            }}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPick('axis')}
              style={pillBtnStyle}
              title="Pick a sketch line, solid edge, cylindrical face, or X/Y/Z axis"
            >
              {isVertical ? axisLabel(axis) : `Axis: ${axisLabel(axis)}`}
            </button>
            {axis ? (
              <button
                type="button"
                aria-label="Clear axis"
                title="Clear selected axis"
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
          </div>
        </HudSteps>

        <button
          type="button"
          aria-pressed={showOriginAxes}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleOriginAxes}
          style={{ ...hudModeBtnStyle('solid', showOriginAxes), flexShrink: 0 }}
          title="Show or hide origin X / Y / Z axes for picking"
        >
          Origin
        </button>
      </HudPair>

      <HudSegmented ariaLabel="Revolve sides">
        {([
          ['one', '1 Side'],
          ['two', '2 Sides'],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={span === id}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpan(id as RevolveSpan)}
            style={adaptiveModeBtnStyle('solid', span === id, layout)}
          >
            {label}
          </button>
        ))}
      </HudSegmented>

      <HudField label={span === 'two' ? 'Angle 1' : 'Angle'} hideLabelInHorizontal>
        <HudPair>
          <label style={adaptiveFieldBoxStyle('solid', angle1Hot, layout)}>
            <VariableOfferInput
              ref={angle1Ref}
              value={angle}
              placeholder="360"
              aria-label={span === 'two' ? 'Side 1 revolve angle in degrees' : 'Revolve angle in degrees'}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setAngle1Hot(true)}
              onBlur={() => setAngle1Hot(false)}
              onChange={(event) => setAngle(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 54, angle)}
            />
            <span style={hudUnitStyle}>deg</span>
          </label>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={flip}
            style={{ ...hudModeBtnStyle('solid', false), flexShrink: 0 }}
            title={span === 'two' ? 'Swap Side 1 and Side 2 angles' : 'Flip revolve direction'}
          >
            Flip
          </button>
        </HudPair>
      </HudField>

      {span === 'two' ? (
        <HudField label="Angle 2" hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', angle2Hot, layout)}>
            <VariableOfferInput
              ref={angle2Ref}
              value={angle2}
              placeholder="90"
              aria-label="Side 2 revolve angle in degrees"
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

      <HudSection title="Operation" divided={false}>
        <HudSegmented ariaLabel="Revolve operation">
          {([
            ['join', 'Join'],
            ['cut', 'Cut'],
            ['intersect', 'Intersect'],
            ['new', 'New body'],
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
                  ...adaptiveModeBtnStyle('solid', operation === id, layout),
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
          disabled={!hasProfile || !axis}
          style={hudCommitBtnStyle('solid', !hasProfile || !axis)}
        >
          OK
        </button>
      </HudActions>
    </>
  );
}

const pillBtnStyle: CSSProperties = {
  height: '100%',
  padding: '0 7px',
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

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
