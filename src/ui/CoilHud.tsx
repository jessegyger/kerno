import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatSketchMm } from '../sketch/snaps';
import type { CoilSection } from '../solid/coil';
import type { PrimitiveOperation, PrimitivePlane } from '../solid/sphere';
import {
  parseCoilAngleDeg,
  parseCoilPositiveMm,
  parseCoilRevolutions,
  parseCoilSignedMm,
  useCoilStore,
} from '../solid/coilSession';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import {
  HudActions,
  HudField,
  HudSection,
  HudSegmented,
  HudStatusPill,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { LengthUnitLabel } from './UnitLabel';

const OPERATIONS: { value: PrimitiveOperation; label: string }[] = [
  { value: 'new_body', label: 'New' },
  { value: 'join', label: 'Join' },
  { value: 'cut', label: 'Cut' },
  { value: 'intersect', label: 'Intersect' },
];

const SECTIONS: { value: CoilSection; label: string }[] = [
  { value: 'circular', label: 'Round' },
  { value: 'square', label: 'Square' },
  { value: 'triangular', label: 'Tri' },
];

function planeLabel(plane: PrimitivePlane | null): string {
  if (!plane) return 'Select plane or face';
  if (plane.kind === 'datum') return `${(plane.datum ?? 'xy').toUpperCase()} Plane`;
  if (plane.kind === 'construction') return 'Construction Plane';
  return 'Planar Face';
}

export function CoilHud() {
  const active = useCoilStore((s) => s.active);
  const editingId = useCoilStore((s) => s.editingId);
  const step = useCoilStore((s) => s.step);
  const plane = useCoilStore((s) => s.plane);
  const center = useCoilStore((s) => s.center);
  const centerUv = useCoilStore((s) => s.centerUv);
  const diameter = useCoilStore((s) => s.diameter);
  const diameterTyped = useCoilStore((s) => s.diameterTyped);
  const height = useCoilStore((s) => s.height);
  const heightTyped = useCoilStore((s) => s.heightTyped);
  const revolutions = useCoilStore((s) => s.revolutions);
  const sectionSize = useCoilStore((s) => s.sectionSize);
  const section = useCoilStore((s) => s.section);
  const angle = useCoilStore((s) => s.angle);
  const operation = useCoilStore((s) => s.operation);
  const error = useCoilStore((s) => s.error);
  const repickPlane = useCoilStore((s) => s.repickPlane);
  const repickCenter = useCoilStore((s) => s.repickCenter);
  const setDiameter = useCoilStore((s) => s.setDiameter);
  const setHeight = useCoilStore((s) => s.setHeight);
  const setRevolutions = useCoilStore((s) => s.setRevolutions);
  const setSectionSize = useCoilStore((s) => s.setSectionSize);
  const setSection = useCoilStore((s) => s.setSection);
  const setAngle = useCoilStore((s) => s.setAngle);
  const setOperation = useCoilStore((s) => s.setOperation);
  const commit = useCoilStore((s) => s.commit);
  const close = useCoilStore((s) => s.close);

  const diameterRef = useRef<HTMLInputElement>(null);
  const heightRef = useRef<HTMLInputElement>(null);
  const sectionRef = useRef<HTMLInputElement>(null);
  const angleRef = useRef<HTMLInputElement>(null);
  const [hotField, setHotField] = useState<'diameter' | 'height' | 'rev' | 'section' | 'angle' | null>(null);

  useEffect(() => {
    if (!active) return;
    const u1 = bindDraggedInput('coil-diameter', () => diameterRef.current);
    const u2 = bindDraggedInput('coil-height', () => heightRef.current);
    const u3 = bindDraggedInput('coil-section', () => sectionRef.current);
    const u4 = bindDraggedInput('coil-angle', () => angleRef.current);
    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active) return;
    if (step === 'pick-diameter' && !diameterTyped) {
      autoFocusSelect(diameterRef.current);
    } else if (step === 'size' && !heightTyped) {
      autoFocusSelect(heightRef.current);
    }
  }, [active, step, diameterTyped, heightTyped]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="primitives"
      toolId="coil"
      title={editingId ? 'Edit Coil' : 'Coil'}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel coil"
      error={error}
    >
      <CoilHudBody
        step={step}
        plane={plane}
        center={center}
        centerUv={centerUv}
        diameter={diameter}
        height={height}
        revolutions={revolutions}
        sectionSize={sectionSize}
        section={section}
        angle={angle}
        operation={operation}
        hotField={hotField}
        diameterRef={diameterRef}
        heightRef={heightRef}
        sectionRef={sectionRef}
        angleRef={angleRef}
        setHotField={setHotField}
        repickPlane={repickPlane}
        repickCenter={repickCenter}
        setDiameter={setDiameter}
        setHeight={setHeight}
        setRevolutions={setRevolutions}
        setSectionSize={setSectionSize}
        setSection={setSection}
        setAngle={setAngle}
        setOperation={setOperation}
      />
    </ToolHudShell>
  );
}

interface CoilHudBodyProps {
  step: 'pick-plane' | 'pick-center' | 'pick-diameter' | 'size';
  plane: PrimitivePlane | null;
  center: [number, number, number] | null;
  centerUv: [number, number] | null;
  diameter: string;
  height: string;
  revolutions: string;
  sectionSize: string;
  section: CoilSection;
  angle: string;
  operation: PrimitiveOperation;
  hotField: 'diameter' | 'height' | 'rev' | 'section' | 'angle' | null;
  diameterRef: React.RefObject<HTMLInputElement | null>;
  heightRef: React.RefObject<HTMLInputElement | null>;
  sectionRef: React.RefObject<HTMLInputElement | null>;
  angleRef: React.RefObject<HTMLInputElement | null>;
  setHotField: (field: 'diameter' | 'height' | 'rev' | 'section' | 'angle' | null) => void;
  repickPlane: () => void;
  repickCenter: () => void;
  setDiameter: (value: string, source?: 'type' | 'drag') => void;
  setHeight: (value: string, source?: 'type' | 'drag') => void;
  setRevolutions: (value: string) => void;
  setSectionSize: (value: string, source?: 'type' | 'drag') => void;
  setSection: (section: CoilSection) => void;
  setAngle: (value: string, source?: 'type' | 'drag') => void;
  setOperation: (op: PrimitiveOperation) => void;
}

function CoilHudBody({
  step,
  plane,
  center,
  centerUv,
  diameter,
  height,
  revolutions,
  sectionSize,
  section,
  angle,
  operation,
  hotField,
  diameterRef,
  heightRef,
  sectionRef,
  angleRef,
  setHotField,
  repickPlane,
  repickCenter,
  setDiameter,
  setHeight,
  setRevolutions,
  setSectionSize,
  setSection,
  setAngle,
  setOperation,
}: CoilHudBodyProps) {
  const layout = useHudLayout();
  const dVal = parseCoilPositiveMm(diameter);
  const hVal = parseCoilSignedMm(height);
  const revVal = parseCoilRevolutions(revolutions);
  const secVal = parseCoilPositiveMm(sectionSize);
  const angVal = parseCoilAngleDeg(angle);
  const canCommit =
    (step === 'pick-diameter' && dVal !== null) ||
    (step === 'size' &&
      center !== null &&
      dVal !== null &&
      hVal !== null &&
      revVal !== null &&
      secVal !== null &&
      angVal !== null);

  const stepTurns = (delta: number) => {
    const cur = parseCoilRevolutions(revolutions) ?? 3;
    const next = Math.max(0.25, Math.min(100, Math.round((cur + delta) * 4) / 4));
    setRevolutions(String(next));
  };

  const centerText = centerUv
    ? `${formatSketchMm(centerUv[0])}, ${formatSketchMm(centerUv[1])}`
    : center
      ? `${formatSketchMm(center[0])}, ${formatSketchMm(center[1])}, ${formatSketchMm(center[2])}`
      : 'Click center point';

  return (
    <>
      <HudSection title="Placement">
        <HudField label="Plane">
          <HudStatusPill category="primitives" active={step === 'pick-plane'} filled={plane !== null}>
            <button
              type="button"
              onClick={repickPlane}
              title="Click to choose a different plane or planar face"
              style={pillBtnStyle(plane !== null)}
            >
              {planeLabel(plane)}
            </button>
          </HudStatusPill>
        </HudField>
        {plane ? (
          <HudField label="Center">
            <HudStatusPill category="primitives" active={step === 'pick-center'} filled={center !== null}>
              <button
                type="button"
                onClick={repickCenter}
                title="Click to reposition the coil center on the plane"
                style={pillBtnStyle(center !== null)}
              >
                {centerText}
              </button>
            </HudStatusPill>
          </HudField>
        ) : null}
      </HudSection>

      {step === 'pick-diameter' || step === 'size' ? (
        <HudSection title="Size">
          <HudField label="Diameter">
            <label style={adaptiveFieldBoxStyle('primitives', hotField === 'diameter', layout)}>
              <VariableOfferInput
                ref={diameterRef}
                aria-label="Coil diameter"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={diameter.replace(/mm$/i, '')}
                onChange={(e) => setDiameter(e.target.value, 'type')}
                onFocus={() => setHotField('diameter')}
                onBlur={() => setHotField(null)}
                placeholder="40"
                style={adaptiveInputStyle(layout, 48, diameter.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </label>
          </HudField>
          {step === 'size' ? (
            <>
              <HudField label="Height">
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'height', layout)}>
                  <VariableOfferInput
                    ref={heightRef}
                    aria-label="Coil height"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    value={height.replace(/mm$/i, '')}
                    onChange={(e) => setHeight(e.target.value, 'type')}
                    onFocus={() => setHotField('height')}
                    onBlur={() => setHotField(null)}
                    placeholder="40"
                    style={adaptiveInputStyle(layout, 48, height.replace(/mm$/i, ''))}
                  />
                  <LengthUnitLabel style={hudUnitStyle} />
                </label>
              </HudField>
              <HudField label="Turns">
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'rev', layout)}>
                  <input
                    aria-label="Coil revolutions"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    value={revolutions}
                    onChange={(e) => setRevolutions(e.target.value)}
                    onFocus={() => setHotField('rev')}
                    onBlur={() => setHotField(null)}
                    placeholder="3"
                    style={adaptiveInputStyle(layout, 34, revolutions)}
                  />
                  <span style={turnsStepperWrapStyle}>
                    <button
                      type="button"
                      aria-label="Increase turns"
                      title="Increase turns"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => stepTurns(e.shiftKey ? 0.5 : 1)}
                      style={turnsStepperBtnStyle}
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      aria-label="Decrease turns"
                      title="Decrease turns"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => stepTurns(e.shiftKey ? -0.5 : -1)}
                      style={turnsStepperBtnStyle}
                    >
                      ▼
                    </button>
                  </span>
                </label>
              </HudField>
              <HudField label="Wire">
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'section', layout)}>
                  <VariableOfferInput
                    ref={sectionRef}
                    aria-label="Coil section size"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    value={sectionSize.replace(/mm$/i, '')}
                    onChange={(e) => setSectionSize(e.target.value, 'type')}
                    onFocus={() => setHotField('section')}
                    onBlur={() => setHotField(null)}
                    placeholder="5"
                    style={adaptiveInputStyle(layout, 42, sectionSize.replace(/mm$/i, ''))}
                  />
                  <LengthUnitLabel style={hudUnitStyle} />
                </label>
              </HudField>
              <HudField label="Angle">
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'angle', layout)}>
                  <input
                    ref={angleRef}
                    aria-label="Coil taper angle"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    value={angle.replace(/°$/, '')}
                    onChange={(e) => setAngle(e.target.value, 'type')}
                    onFocus={() => setHotField('angle')}
                    onBlur={() => setHotField(null)}
                    placeholder="0"
                    style={adaptiveInputStyle(layout, 38, angle.replace(/°$/, ''))}
                  />
                  <span style={hudUnitStyle}>°</span>
                </label>
              </HudField>
            </>
          ) : null}
        </HudSection>
      ) : null}

      {step === 'size' ? (
        <>
          <HudSection title="Section">
            <HudSegmented ariaLabel="Coil section shape" columns={3}>
              {SECTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={section === opt.value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setSection(opt.value)}
                  style={adaptiveModeBtnStyle('primitives', section === opt.value, layout)}
                >
                  {opt.label}
                </button>
              ))}
            </HudSegmented>
          </HudSection>

          <HudSection title="Operation">
            <HudSegmented ariaLabel="Coil operation" columns={2}>
              {OPERATIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={operation === opt.value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setOperation(opt.value)}
                  style={adaptiveModeBtnStyle('primitives', operation === opt.value, layout)}
                >
                  {opt.label}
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
          style={{
            ...hudCommitBtnStyle('primitives'),
            opacity: canCommit ? 1 : 0.45,
            cursor: canCommit ? 'pointer' : 'not-allowed',
          }}
          title={step === 'pick-diameter' ? 'Set diameter (Enter)' : 'Create coil (Enter)'}
        >
          {step === 'pick-diameter' ? 'Next' : 'OK'}
        </button>
      </HudActions>
    </>
  );
}

const turnsStepperWrapStyle: React.CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  marginLeft: 2,
  lineHeight: 1,
};

const turnsStepperBtnStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 7,
  lineHeight: '8px',
  padding: '1px 3px',
  cursor: 'pointer',
};

function pillBtnStyle(filled: boolean): React.CSSProperties {
  return {
    padding: '0 6px',
    border: 'none',
    background: 'transparent',
    color: filled ? cssVar('text') : cssVar('text-muted'),
    fontSize: 12,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}
