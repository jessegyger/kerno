import React, { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { formatSketchMm } from '../sketch/snaps';
import type { PrimitiveOperation, PrimitivePlane } from '../solid/sphere';
import { parseTorusLengthMm, useTorusStore } from '../solid/torusSession';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import {
  HudActions,
  HudField,
  HudPair,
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
import { QuickPlaneButton, launchQuickPlane, resolveQuickPrimitivePlane } from './QuickPlaneButton';
import { VariableOfferInput } from './VariableOfferInput';
import { LengthUnitLabel } from './UnitLabel';

const OPERATIONS: { value: PrimitiveOperation; label: string }[] = [
  { value: 'new_body', label: 'New' },
  { value: 'join', label: 'Join' },
  { value: 'cut', label: 'Cut' },
  { value: 'intersect', label: 'Intersect' },
];

function planeLabel(plane: PrimitivePlane | null): string {
  if (!plane) return 'Pick plane';
  if (plane.kind === 'datum') return `${(plane.datum ?? 'xy').toUpperCase()}`;
  if (plane.kind === 'construction') return 'Plane';
  return 'Face';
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

  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const prevPlane = useTorusStore.getState().plane;
    launchQuickPlane(kind, 'Torus', (planeId) => {
      const store = useTorusStore.getState();
      store.open();
      const nextPlane = resolveQuickPrimitivePlane(planeId) ?? prevPlane;
      if (nextPlane) store.pickPlane(nextPlane, null);
    });
  };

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
        onQuickPlane={!editingId ? handleQuickPlane : null}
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
  onQuickPlane: ((kind: Parameters<typeof launchQuickPlane>[0]) => void) | null;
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
  onQuickPlane,
}: TorusHudBodyProps) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const hasPlane = plane !== null;
  const hasCenter = center !== null;
  const planeActive = step === 'pick-plane' || !hasPlane;
  const centerActive = hasPlane && (step === 'pick-center' || !hasCenter);
  const diamVal = parseTorusLengthMm(diameter) ?? 0;
  const thickVal = parseTorusLengthMm(thickness) ?? 0;
  const canCommit =
    (step === 'pick-diameter' && diamVal > 0) ||
    (step === 'size' && hasCenter && diamVal > 0 && thickVal > 0 && thickVal < diamVal);

  const centerText = centerUv
    ? `${formatSketchMm(centerUv[0])}, ${formatSketchMm(centerUv[1])}`
    : center
      ? `${formatSketchMm(center[0])}, ${formatSketchMm(center[1])}, ${formatSketchMm(center[2])}`
      : 'Pick center';

  const stepsRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel="Torus placement step">
          <span
            data-step-state={hasPlane ? 'done' : 'active'}
            style={hudStepSegmentStateStyle('primitives', planeActive, hasPlane, false, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={repickPlane}
              aria-pressed={planeActive}
              aria-required={!hasPlane ? true : undefined}
              title={
                hasPlane
                  ? 'Step 1 complete — click to choose a different plane or planar face'
                  : 'Required — Step 1: Click a datum plane, construction plane, or flat face'
              }
              style={hudStepHitStateBtnStyle('primitives', planeActive, hasPlane)}
            >
              <HudStepBadge step={1} active={planeActive} done={hasPlane} />
              <span style={hudStepTextStyle}>{planeLabel(plane)}</span>
            </button>
            {hasPlane ? (
              <button
                type="button"
                aria-label="Clear plane"
                title="Choose a different plane"
                onMouseDown={(e) => e.preventDefault()}
                onClick={repickPlane}
                style={clearBtnStyle}
              >
                ×
              </button>
            ) : null}
          </span>

          <span
            data-step-state={hasCenter ? 'done' : centerActive ? 'active' : 'missing'}
            style={hudStepSegmentStateStyle('primitives', centerActive, hasCenter, true, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={hasPlane ? repickCenter : undefined}
              aria-pressed={centerActive}
              aria-required={!hasCenter ? true : undefined}
              title={
                hasCenter
                  ? 'Step 2 complete — click to reposition the torus center'
                  : hasPlane
                    ? 'Required — Step 2: Click or drag the torus circle on the plane'
                    : 'Pick a plane first'
              }
              style={{
                ...hudStepHitStateBtnStyle('primitives', centerActive, hasCenter),
                cursor: hasPlane ? 'pointer' : 'default',
              }}
            >
              <HudStepBadge step={2} active={centerActive} done={hasCenter} />
              <span style={hudStepTextStyle}>{centerText}</span>
            </button>
            {hasCenter ? (
              <button
                type="button"
                aria-label="Clear center"
                title="Reposition torus center"
                onMouseDown={(e) => e.preventDefault()}
                onClick={repickCenter}
                style={clearBtnStyle}
              >
                ×
              </button>
            ) : null}
          </span>
        </HudSteps>
      </div>
      {onQuickPlane ? <QuickPlaneButton toolLabel="Torus" onLaunch={onQuickPlane} /> : null}
    </HudPair>
  );

  return (
    <>
      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsRow}
        </div>
      ) : (
        stepsRow
      )}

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
          <HudSegmented connected ariaLabel="Torus operation">
            {OPERATIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={operation === opt.value}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setOperation(opt.value)}
                style={{
                  ...adaptiveModeBtnStyle('primitives', operation === opt.value, layout),
                  height: isVertical ? 28 : 26,
                  padding: isVertical || isPhoneHorizontal ? '0 5px' : '0 8px',
                  fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
                }}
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
          style={hudCommitBtnStyle('primitives', !canCommit)}
          title={
            !hasPlane
              ? 'Select a plane first'
              : !hasCenter
                ? 'Pick a center point on the plane first'
                : step === 'pick-diameter'
                  ? 'Set diameter (Enter)'
                  : 'Create torus (Enter)'
          }
        >
          {step === 'pick-diameter' ? 'Next' : 'OK'}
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
