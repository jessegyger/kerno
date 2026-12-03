import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatSketchMm } from '../sketch/snaps';
import type { PrimitiveOperation, PrimitivePlane } from '../solid/sphere';
import { parseTorusLengthMm, useTorusStore } from '../solid/torusSession';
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

function planeLabel(plane: PrimitivePlane | null): string {
  if (!plane) return 'Select plane or face';
  if (plane.kind === 'datum') return `${(plane.datum ?? 'xy').toUpperCase()} Plane`;
  if (plane.kind === 'construction') return 'Construction Plane';
  return 'Planar Face';
}

export function TorusHud() {
  const active = useTorusStore((s) => s.active);
  const editingId = useTorusStore((s) => s.editingId);
  const step = useTorusStore((s) => s.step);
  const plane = useTorusStore((s) => s.plane);
  const center = useTorusStore((s) => s.center);
  const centerUv = useTorusStore((s) => s.centerUv);
  const diameter = useTorusStore((s) => s.diameter);
  const diameterTyped = useTorusStore((s) => s.diameterTyped);
  const thickness = useTorusStore((s) => s.thickness);
  const thicknessTyped = useTorusStore((s) => s.thicknessTyped);
  const operation = useTorusStore((s) => s.operation);
  const error = useTorusStore((s) => s.error);
  const repickPlane = useTorusStore((s) => s.repickPlane);
  const repickCenter = useTorusStore((s) => s.repickCenter);
  const setDiameter = useTorusStore((s) => s.setDiameter);
  const setThickness = useTorusStore((s) => s.setThickness);
  const setOperation = useTorusStore((s) => s.setOperation);
  const commit = useTorusStore((s) => s.commit);
  const close = useTorusStore((s) => s.close);

  const diameterRef = useRef<HTMLInputElement>(null);
  const thicknessRef = useRef<HTMLInputElement>(null);
  const [hotField, setHotField] = useState<'diameter' | 'thickness' | null>(null);

  useEffect(() => {
    if (!active) return;
    const unbindDiam = bindDraggedInput('torus-diameter', () => diameterRef.current);
    const unbindThick = bindDraggedInput('torus-thickness', () => thicknessRef.current);
    return () => {
      unbindDiam();
      unbindThick();
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active) return;
    if (step === 'pick-diameter' && !diameterTyped) {
      autoFocusSelect(diameterRef.current);
    } else if (step === 'size' && !thicknessTyped) {
      autoFocusSelect(thicknessRef.current);
    }
  }, [active, step, diameterTyped, thicknessTyped]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="primitives"
      toolId="torus"
      title={editingId ? 'Edit Torus' : 'Torus'}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel torus"
      error={error}
    >
      <TorusHudBody
        step={step}
        plane={plane}
        center={center}
        centerUv={centerUv}
        diameter={diameter}
        thickness={thickness}
        operation={operation}
        hotField={hotField}
        diameterRef={diameterRef}
        thicknessRef={thicknessRef}
        setHotField={setHotField}
        repickPlane={repickPlane}
        repickCenter={repickCenter}
        setDiameter={setDiameter}
        setThickness={setThickness}
        setOperation={setOperation}
      />
    </ToolHudShell>
  );
}

interface TorusHudBodyProps {
  step: 'pick-plane' | 'pick-center' | 'pick-diameter' | 'size';
  plane: PrimitivePlane | null;
  center: [number, number, number] | null;
  centerUv: [number, number] | null;
  diameter: string;
  thickness: string;
  operation: PrimitiveOperation;
  hotField: 'diameter' | 'thickness' | null;
  diameterRef: React.RefObject<HTMLInputElement | null>;
  thicknessRef: React.RefObject<HTMLInputElement | null>;
  setHotField: (field: 'diameter' | 'thickness' | null) => void;
  repickPlane: () => void;
  repickCenter: () => void;
  setDiameter: (value: string, source?: 'type' | 'drag') => void;
  setThickness: (value: string, source?: 'type' | 'drag') => void;
  setOperation: (op: PrimitiveOperation) => void;
}

function TorusHudBody({
  step,
  plane,
  center,
  centerUv,
  diameter,
  thickness,
  operation,
  hotField,
  diameterRef,
  thicknessRef,
  setHotField,
  repickPlane,
  repickCenter,
  setDiameter,
  setThickness,
  setOperation,
}: TorusHudBodyProps) {
  const layout = useHudLayout();
  const diamVal = parseTorusLengthMm(diameter) ?? 0;
  const thickVal = parseTorusLengthMm(thickness) ?? 0;
  const canCommit =
    (step === 'pick-diameter' && diamVal > 0) ||
    (step === 'size' && center !== null && diamVal > 0 && thickVal > 0 && thickVal < diamVal);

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
                title="Click to reposition the torus center on the plane"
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
                aria-label="Torus diameter"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={diameter.replace(/mm$/i, '')}
                onChange={(e) => setDiameter(e.target.value, 'type')}
                onFocus={() => setHotField('diameter')}
                onBlur={() => setHotField(null)}
                placeholder="40"
                style={adaptiveInputStyle(layout, 56, diameter.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </label>
          </HudField>
          {step === 'size' ? (
            <HudField label="Thickness">
              <label style={adaptiveFieldBoxStyle('primitives', hotField === 'thickness', layout)}>
                <VariableOfferInput
                  ref={thicknessRef}
                  aria-label="Torus thickness"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={thickness.replace(/mm$/i, '')}
                  onChange={(e) => setThickness(e.target.value, 'type')}
                  onFocus={() => setHotField('thickness')}
                  onBlur={() => setHotField(null)}
                  placeholder="10"
                  style={adaptiveInputStyle(layout, 56, thickness.replace(/mm$/i, ''))}
                />
                <LengthUnitLabel style={hudUnitStyle} />
              </label>
            </HudField>
          ) : null}
        </HudSection>
      ) : null}

      {step === 'size' ? (
        <HudSection title="Operation">
          <HudSegmented ariaLabel="Torus operation" columns={2}>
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
          title={step === 'pick-diameter' ? 'Set diameter (Enter)' : 'Create torus (Enter)'}
        >
          {step === 'pick-diameter' ? 'Next' : 'OK'}
        </button>
      </HudActions>
    </>
  );
}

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
