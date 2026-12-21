import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { checkBedFit, resolveToolPrintContext, type BedFitCheck } from '../print/printToolMath';
import { formatSketchMm } from '../sketch/snaps';
import { BedOverflowBanner } from './BedOverflowBanner';
import type { PrimitiveOperation, PrimitivePlane } from '../solid/sphere';
import {
  parseCylinderDiameterMm,
  parseCylinderHeightMm,
  useCylinderStore,
} from '../solid/cylinderSession';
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

export function CylinderHud() {
  const active = useCylinderStore((s) => s.active);
  const editingId = useCylinderStore((s) => s.editingId);
  const step = useCylinderStore((s) => s.step);
  const plane = useCylinderStore((s) => s.plane);
  const center = useCylinderStore((s) => s.center);
  const centerUv = useCylinderStore((s) => s.centerUv);
  const diameter = useCylinderStore((s) => s.diameter);
  const diameterTyped = useCylinderStore((s) => s.diameterTyped);
  const height = useCylinderStore((s) => s.height);
  const heightTyped = useCylinderStore((s) => s.heightTyped);
  const operation = useCylinderStore((s) => s.operation);
  const error = useCylinderStore((s) => s.error);
  const repickPlane = useCylinderStore((s) => s.repickPlane);
  const repickCenter = useCylinderStore((s) => s.repickCenter);
  const setDiameter = useCylinderStore((s) => s.setDiameter);
  const setHeight = useCylinderStore((s) => s.setHeight);
  const setOperation = useCylinderStore((s) => s.setOperation);
  const commit = useCylinderStore((s) => s.commit);
  const close = useCylinderStore((s) => s.close);

  const diameterRef = useRef<HTMLInputElement>(null);
  const heightRef = useRef<HTMLInputElement>(null);
  const [hotField, setHotField] = useState<'diameter' | 'height' | null>(null);
  const doc = useDocumentStore((s) => s.document);

  const bedCheck = useMemo(() => {
    if (!active) return null;
    const ctx = resolveToolPrintContext(doc, null);
    if (!ctx) return null;
    const d = Math.abs(parseCylinderDiameterMm(diameter) ?? 0);
    const h = Math.abs(parseCylinderHeightMm(height) ?? 0);
    if (d <= 0 && h <= 0) return null;
    const check = checkBedFit(d, d, h, ctx.profile);
    return check.fits ? null : check;
  }, [active, doc, diameter, height]);

  const handleSetBedMax = () => {
    if (!bedCheck) return;
    const maxDia = Math.min(bedCheck.matchedBedX, bedCheck.matchedBedY);
    const rawD = parseCylinderDiameterMm(diameter) ?? 0;
    const rawH = parseCylinderHeightMm(height) ?? 0;
    if (rawD > maxDia) setDiameter(String(maxDia), 'type');
    if (Math.abs(rawH) > bedCheck.bedZ) {
      setHeight(String((rawH < 0 ? -1 : 1) * bedCheck.bedZ), 'type');
    }
  };

  useEffect(() => {
    if (!active) return;
    const unbindDiam = bindDraggedInput('cylinder-diameter', () => diameterRef.current);
    const unbindHeight = bindDraggedInput('cylinder-height', () => heightRef.current);
    return () => {
      unbindDiam();
      unbindHeight();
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
      toolId="cylinder"
      title={editingId ? 'Edit Cylinder' : 'Cylinder'}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel cylinder"
      error={error}
    >
      <CylinderHudBody
        step={step}
        plane={plane}
        center={center}
        centerUv={centerUv}
        diameter={diameter}
        height={height}
        operation={operation}
        hotField={hotField}
        diameterRef={diameterRef}
        heightRef={heightRef}
        setHotField={setHotField}
        repickPlane={repickPlane}
        repickCenter={repickCenter}
        setDiameter={setDiameter}
        setHeight={setHeight}
        setOperation={setOperation}
        bedCheck={bedCheck}
        onSetBedMax={bedCheck ? handleSetBedMax : null}
      />
    </ToolHudShell>
  );
}

interface CylinderHudBodyProps {
  step: 'pick-plane' | 'pick-center' | 'pick-diameter' | 'size';
  plane: PrimitivePlane | null;
  center: [number, number, number] | null;
  centerUv: [number, number] | null;
  diameter: string;
  height: string;
  operation: PrimitiveOperation;
  hotField: 'diameter' | 'height' | null;
  diameterRef: React.RefObject<HTMLInputElement | null>;
  heightRef: React.RefObject<HTMLInputElement | null>;
  setHotField: (field: 'diameter' | 'height' | null) => void;
  repickPlane: () => void;
  repickCenter: () => void;
  setDiameter: (value: string, source?: 'type' | 'drag') => void;
  setHeight: (value: string, source?: 'type' | 'drag') => void;
  setOperation: (op: PrimitiveOperation) => void;
  bedCheck: BedFitCheck | null;
  onSetBedMax: (() => void) | null;
}

function CylinderHudBody({
  step,
  plane,
  center,
  centerUv,
  diameter,
  height,
  operation,
  hotField,
  diameterRef,
  heightRef,
  setHotField,
  repickPlane,
  repickCenter,
  setDiameter,
  setHeight,
  setOperation,
  bedCheck,
  onSetBedMax,
}: CylinderHudBodyProps) {
  const layout = useHudLayout();
  const canCommit =
    (step === 'pick-diameter' && (parseCylinderDiameterMm(diameter) ?? 0) > 0) ||
    (step === 'size' &&
      center !== null &&
      (parseCylinderDiameterMm(diameter) ?? 0) > 0 &&
      parseCylinderHeightMm(height) !== null);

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
                title="Click to reposition the cylinder center on the plane"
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
                aria-label="Cylinder diameter"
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
            <HudField label="Height">
              <label style={adaptiveFieldBoxStyle('primitives', hotField === 'height', layout)}>
                <VariableOfferInput
                  ref={heightRef}
                  aria-label="Cylinder height"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={height.replace(/mm$/i, '')}
                  onChange={(e) => setHeight(e.target.value, 'type')}
                  onFocus={() => setHotField('height')}
                  onBlur={() => setHotField(null)}
                  placeholder="40"
                  style={adaptiveInputStyle(layout, 56, height.replace(/mm$/i, ''))}
                />
                <LengthUnitLabel style={hudUnitStyle} />
              </label>
            </HudField>
          ) : null}
        </HudSection>
      ) : null}

      {step === 'size' ? (
        <HudSection title="Operation">
          <HudSegmented ariaLabel="Cylinder operation" columns={2}>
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
          title={step === 'pick-diameter' ? 'Set diameter (Enter)' : 'Create cylinder (Enter)'}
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
