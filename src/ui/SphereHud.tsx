import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { checkBedFit, resolveToolPrintContext, type BedFitCheck } from '../print/printToolMath';
import { formatSketchMm } from '../sketch/snaps';
import { BedOverflowBanner } from './BedOverflowBanner';
import type { PrimitiveOperation, PrimitivePlane } from '../solid/sphere';
import { parseSphereDiameterMm, useSphereStore } from '../solid/sphereSession';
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

export function SphereHud() {
  const active = useSphereStore((s) => s.active);
  const editingId = useSphereStore((s) => s.editingId);
  const step = useSphereStore((s) => s.step);
  const plane = useSphereStore((s) => s.plane);
  const center = useSphereStore((s) => s.center);
  const centerUv = useSphereStore((s) => s.centerUv);
  const diameter = useSphereStore((s) => s.diameter);
  const diameterTyped = useSphereStore((s) => s.diameterTyped);
  const operation = useSphereStore((s) => s.operation);
  const error = useSphereStore((s) => s.error);
  const repickPlane = useSphereStore((s) => s.repickPlane);
  const repickCenter = useSphereStore((s) => s.repickCenter);
  const setDiameter = useSphereStore((s) => s.setDiameter);
  const setOperation = useSphereStore((s) => s.setOperation);
  const commit = useSphereStore((s) => s.commit);
  const close = useSphereStore((s) => s.close);

  const diameterRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState(false);
  const doc = useDocumentStore((s) => s.document);

  const bedCheck = useMemo(() => {
    if (!active) return null;
    const ctx = resolveToolPrintContext(doc, null);
    if (!ctx) return null;
    const d = Math.abs(parseSphereDiameterMm(diameter) ?? 0);
    if (d <= 0) return null;
    const check = checkBedFit(d, d, d, ctx.profile);
    return check.fits ? null : check;
  }, [active, doc, diameter]);

  const handleSetBedMax = () => {
    if (!bedCheck) return;
    const maxDia = Math.min(bedCheck.matchedBedX, bedCheck.matchedBedY, bedCheck.bedZ);
    setDiameter(String(maxDia), 'type');
  };

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('sphere-diameter', () => diameterRef.current);
  }, [active]);

  useLayoutEffect(() => {
    if (!active || step !== 'size' || diameterTyped) return;
    autoFocusSelect(diameterRef.current);
  }, [active, step, diameter, diameterTyped]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="primitives"
      toolId="sphere"
      title={editingId ? 'Edit Sphere' : 'Sphere'}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel sphere"
      error={error}
    >
      <SphereHudBody
        step={step}
        plane={plane}
        center={center}
        centerUv={centerUv}
        diameter={diameter}
        operation={operation}
        hot={hot}
        diameterRef={diameterRef}
        setHot={setHot}
        repickPlane={repickPlane}
        repickCenter={repickCenter}
        setDiameter={setDiameter}
        setOperation={setOperation}
        bedCheck={bedCheck}
        onSetBedMax={bedCheck ? handleSetBedMax : null}
      />
    </ToolHudShell>
  );
}

interface SphereHudBodyProps {
  step: 'pick-plane' | 'pick-center' | 'size';
  plane: PrimitivePlane | null;
  center: [number, number, number] | null;
  centerUv: [number, number] | null;
  diameter: string;
  operation: PrimitiveOperation;
  hot: boolean;
  diameterRef: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: boolean) => void;
  repickPlane: () => void;
  repickCenter: () => void;
  setDiameter: (value: string, source?: 'type' | 'drag') => void;
  setOperation: (op: PrimitiveOperation) => void;
  bedCheck: BedFitCheck | null;
  onSetBedMax: (() => void) | null;
}

function SphereHudBody({
  step,
  plane,
  center,
  centerUv,
  diameter,
  operation,
  hot,
  diameterRef,
  setHot,
  repickPlane,
  repickCenter,
  setDiameter,
  setOperation,
  bedCheck,
  onSetBedMax,
}: SphereHudBodyProps) {
  const layout = useHudLayout();
  const canCommit = step === 'size' && center !== null && (parseSphereDiameterMm(diameter) ?? 0) > 0;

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
                title="Click to reposition the sphere center on the plane"
                style={pillBtnStyle(center !== null)}
              >
                {centerText}
              </button>
            </HudStatusPill>
          </HudField>
        ) : null}
      </HudSection>

      {step === 'size' ? (
        <>
          <HudSection title="Size">
            <HudField label="Diameter">
              <label style={adaptiveFieldBoxStyle('primitives', hot, layout)}>
                <VariableOfferInput
                  ref={diameterRef}
                  aria-label="Sphere diameter"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={diameter.replace(/mm$/i, '')}
                  onChange={(e) => setDiameter(e.target.value, 'type')}
                  onFocus={() => setHot(true)}
                  onBlur={() => setHot(false)}
                  placeholder="40"
                  style={adaptiveInputStyle(layout, 56, diameter.replace(/mm$/i, ''))}
                />
                <LengthUnitLabel style={hudUnitStyle} />
              </label>
            </HudField>
          </HudSection>

          <HudSection title="Operation">
            <HudSegmented ariaLabel="Sphere operation" columns={2}>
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

      <BedOverflowBanner check={bedCheck} onSetMax={onSetBedMax} />

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={{
            ...hudCommitBtnStyle('primitives'),
            opacity: canCommit ? 1 : 0.45,
            cursor: canCommit ? 'pointer' : 'not-allowed',
          }}
          title="Create sphere (Enter)"
        >
          OK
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
