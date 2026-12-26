import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { checkBedFit, resolveToolPrintContext, type BedFitCheck } from '../print/printToolMath';
import { formatSketchMm } from '../sketch/snaps';
import { BedOverflowBanner } from './BedOverflowBanner';
import type { PrimitiveOperation, PrimitivePlane } from '../solid/sphere';
import { parseBoxDimMm, useBoxStore } from '../solid/boxSession';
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

export function BoxHud() {
  const active = useBoxStore((s) => s.active);
  const editingId = useBoxStore((s) => s.editingId);
  const step = useBoxStore((s) => s.step);
  const plane = useBoxStore((s) => s.plane);
  const corner = useBoxStore((s) => s.corner);
  const cornerUv = useBoxStore((s) => s.cornerUv);
  const length = useBoxStore((s) => s.length);
  const lengthTyped = useBoxStore((s) => s.lengthTyped);
  const width = useBoxStore((s) => s.width);
  const height = useBoxStore((s) => s.height);
  const heightTyped = useBoxStore((s) => s.heightTyped);
  const operation = useBoxStore((s) => s.operation);
  const error = useBoxStore((s) => s.error);
  const repickPlane = useBoxStore((s) => s.repickPlane);
  const repickCorner = useBoxStore((s) => s.repickCorner);
  const setLength = useBoxStore((s) => s.setLength);
  const setWidth = useBoxStore((s) => s.setWidth);
  const setHeight = useBoxStore((s) => s.setHeight);
  const setOperation = useBoxStore((s) => s.setOperation);
  const commit = useBoxStore((s) => s.commit);
  const close = useBoxStore((s) => s.close);

  const lengthRef = useRef<HTMLInputElement>(null);
  const widthRef = useRef<HTMLInputElement>(null);
  const heightRef = useRef<HTMLInputElement>(null);
  const [hotField, setHotField] = useState<'length' | 'width' | 'height' | null>(null);
  const doc = useDocumentStore((s) => s.document);

  const bedCheck = useMemo(() => {
    if (!active) return null;
    const ctx = resolveToolPrintContext(doc, null);
    if (!ctx) return null;
    const l = Math.abs(parseBoxDimMm(length) ?? 0);
    const w = Math.abs(parseBoxDimMm(width) ?? 0);
    const h = Math.abs(parseBoxDimMm(height) ?? 0);
    if (l <= 0 && w <= 0 && h <= 0) return null;
    const check = checkBedFit(l, w, h, ctx.profile);
    return check.fits ? null : check;
  }, [active, doc, length, width, height]);

  const handleSetBedMax = () => {
    if (!bedCheck) return;
    const rawL = parseBoxDimMm(length) ?? 0;
    const rawW = parseBoxDimMm(width) ?? 0;
    const rawH = parseBoxDimMm(height) ?? 0;
    if (Math.abs(rawL) > bedCheck.matchedBedX) {
      setLength(String((rawL < 0 ? -1 : 1) * bedCheck.matchedBedX), 'type');
    }
    if (Math.abs(rawW) > bedCheck.matchedBedY) {
      setWidth(String((rawW < 0 ? -1 : 1) * bedCheck.matchedBedY), 'type');
    }
    if (Math.abs(rawH) > bedCheck.bedZ) {
      setHeight(String((rawH < 0 ? -1 : 1) * bedCheck.bedZ), 'type');
    }
  };

  useEffect(() => {
    if (!active) return;
    const u1 = bindDraggedInput('box-length', () => lengthRef.current);
    const u2 = bindDraggedInput('box-width', () => widthRef.current);
    const u3 = bindDraggedInput('box-height', () => heightRef.current);
    return () => {
      u1();
      u2();
      u3();
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active) return;
    if (step === 'pick-corner2' && !lengthTyped) {
      autoFocusSelect(lengthRef.current);
    } else if (step === 'size' && !heightTyped) {
      autoFocusSelect(heightRef.current);
    }
  }, [active, step, lengthTyped, heightTyped]);

  if (!active) return null;

  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const prevPlane = useBoxStore.getState().plane;
    launchQuickPlane(kind, 'Box', (planeId) => {
      const store = useBoxStore.getState();
      store.open();
      const nextPlane = resolveQuickPrimitivePlane(planeId) ?? prevPlane;
      if (nextPlane) store.pickPlane(nextPlane, null);
    });
  };

  return (
    <ToolHudShell
      category="primitives"
      toolId="box"
      title={editingId ? 'Edit Box' : 'Box'}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel box"
      error={error}
    >
      <BoxHudBody
        step={step}
        plane={plane}
        corner={corner}
        cornerUv={cornerUv}
        length={length}
        width={width}
        height={height}
        operation={operation}
        hotField={hotField}
        lengthRef={lengthRef}
        widthRef={widthRef}
        heightRef={heightRef}
        setHotField={setHotField}
        repickPlane={repickPlane}
        repickCorner={repickCorner}
        setLength={setLength}
        setWidth={setWidth}
        setHeight={setHeight}
        setOperation={setOperation}
        bedCheck={bedCheck}
        onSetBedMax={bedCheck ? handleSetBedMax : null}
        onQuickPlane={!editingId ? handleQuickPlane : null}
      />
    </ToolHudShell>
  );
}

interface BoxHudBodyProps {
  step: 'pick-plane' | 'pick-corner1' | 'pick-corner2' | 'size';
  plane: PrimitivePlane | null;
  corner: [number, number, number] | null;
  cornerUv: [number, number] | null;
  length: string;
  width: string;
  height: string;
  operation: PrimitiveOperation;
  hotField: 'length' | 'width' | 'height' | null;
  lengthRef: React.RefObject<HTMLInputElement | null>;
  widthRef: React.RefObject<HTMLInputElement | null>;
  heightRef: React.RefObject<HTMLInputElement | null>;
  setHotField: (field: 'length' | 'width' | 'height' | null) => void;
  repickPlane: () => void;
  repickCorner: () => void;
  setLength: (value: string, source?: 'type' | 'drag') => void;
  setWidth: (value: string, source?: 'type' | 'drag') => void;
  setHeight: (value: string, source?: 'type' | 'drag') => void;
  setOperation: (op: PrimitiveOperation) => void;
  bedCheck: BedFitCheck | null;
  onSetBedMax: (() => void) | null;
  onQuickPlane: ((kind: Parameters<typeof launchQuickPlane>[0]) => void) | null;
}

function BoxHudBody({
  step,
  plane,
  corner,
  cornerUv,
  length,
  width,
  height,
  operation,
  hotField,
  lengthRef,
  widthRef,
  heightRef,
  setHotField,
  repickPlane,
  repickCorner,
  setLength,
  setWidth,
  setHeight,
  setOperation,
  bedCheck,
  onSetBedMax,
  onQuickPlane,
}: BoxHudBodyProps) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const hasPlane = plane !== null;
  const hasCorner = corner !== null;
  const planeActive = step === 'pick-plane' || !hasPlane;
  const cornerActive = hasPlane && (step === 'pick-corner1' || !hasCorner);
  const canCommit =
    (step === 'pick-corner2' && parseBoxDimMm(length) !== null && parseBoxDimMm(width) !== null) ||
    (step === 'size' &&
      hasCorner &&
      parseBoxDimMm(length) !== null &&
      parseBoxDimMm(width) !== null &&
      parseBoxDimMm(height) !== null);

  const cornerText = cornerUv
    ? `${formatSketchMm(cornerUv[0])}, ${formatSketchMm(cornerUv[1])}`
    : corner
      ? `${formatSketchMm(corner[0])}, ${formatSketchMm(corner[1])}, ${formatSketchMm(corner[2])}`
      : 'Pick corner';

  const stepsRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel="Box placement step">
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
            data-step-state={hasCorner ? 'done' : cornerActive ? 'active' : 'missing'}
            style={hudStepSegmentStateStyle('primitives', cornerActive, hasCorner, true, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={hasPlane ? repickCorner : undefined}
              aria-pressed={cornerActive}
              aria-required={!hasCorner ? true : undefined}
              title={
                hasCorner
                  ? 'Step 2 complete — click to reposition the first corner'
                  : hasPlane
                    ? 'Required — Step 2: Click or drag the box base rectangle on the plane'
                    : 'Pick a plane first'
              }
              style={{
                ...hudStepHitStateBtnStyle('primitives', cornerActive, hasCorner),
                cursor: hasPlane ? 'pointer' : 'default',
              }}
            >
              <HudStepBadge step={2} active={cornerActive} done={hasCorner} />
              <span style={hudStepTextStyle}>{cornerText}</span>
            </button>
            {hasCorner ? (
              <button
                type="button"
                aria-label="Clear corner"
                title="Reposition box corner"
                onMouseDown={(e) => e.preventDefault()}
                onClick={repickCorner}
                style={clearBtnStyle}
              >
                ×
              </button>
            ) : null}
          </span>
        </HudSteps>
      </div>
      {onQuickPlane ? <QuickPlaneButton toolLabel="Box" onLaunch={onQuickPlane} /> : null}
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

      {step === 'pick-corner2' || step === 'size' ? (
        <HudSection title="Size">
          <HudField label="Length">
            <label style={adaptiveFieldBoxStyle('primitives', hotField === 'length', layout)}>
              <VariableOfferInput
                ref={lengthRef}
                aria-label="Box length"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={length.replace(/mm$/i, '')}
                onChange={(e) => setLength(e.target.value, 'type')}
                onFocus={() => setHotField('length')}
                onBlur={() => setHotField(null)}
                placeholder="40"
                style={adaptiveInputStyle(layout, 52, length.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </label>
          </HudField>
          <HudField label="Width">
            <label style={adaptiveFieldBoxStyle('primitives', hotField === 'width', layout)}>
              <VariableOfferInput
                ref={widthRef}
                aria-label="Box width"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={width.replace(/mm$/i, '')}
                onChange={(e) => setWidth(e.target.value, 'type')}
                onFocus={() => setHotField('width')}
                onBlur={() => setHotField(null)}
                placeholder="40"
                style={adaptiveInputStyle(layout, 52, width.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </label>
          </HudField>
          {step === 'size' ? (
            <HudField label="Height">
              <label style={adaptiveFieldBoxStyle('primitives', hotField === 'height', layout)}>
                <VariableOfferInput
                  ref={heightRef}
                  aria-label="Box height"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={height.replace(/mm$/i, '')}
                  onChange={(e) => setHeight(e.target.value, 'type')}
                  onFocus={() => setHotField('height')}
                  onBlur={() => setHotField(null)}
                  placeholder="40"
                  style={adaptiveInputStyle(layout, 52, height.replace(/mm$/i, ''))}
                />
                <LengthUnitLabel style={hudUnitStyle} />
              </label>
            </HudField>
          ) : null}
        </HudSection>
      ) : null}

      {step === 'size' ? (
        <HudSection title="Operation">
          <HudSegmented connected ariaLabel="Box operation">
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

      <BedOverflowBanner check={bedCheck} onSetMax={onSetBedMax} />

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={hudCommitBtnStyle('primitives', !canCommit)}
          title={
            !hasPlane
              ? 'Select a plane first'
              : !hasCorner
                ? 'Pick a corner on the plane first'
                : step === 'pick-corner2'
                  ? 'Set footprint (Enter)'
                  : 'Create box (Enter)'
          }
        >
          {step === 'pick-corner2' ? 'Next' : 'OK'}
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
