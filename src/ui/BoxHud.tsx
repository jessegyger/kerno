import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { checkBedFit, resolveToolPrintContext, type BedFitCheck } from '../print/printToolMath';
import { formatSketchMm } from '../sketch/snaps';
import { BedOverflowBanner } from './BedOverflowBanner';
import type { PrimitiveOperation, PrimitivePlane } from '../solid/sphere';
import { parseBoxDimMm, useBoxStore } from '../solid/boxSession';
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
}: BoxHudBodyProps) {
  const layout = useHudLayout();
  const canCommit =
    (step === 'pick-corner2' && parseBoxDimMm(length) !== null && parseBoxDimMm(width) !== null) ||
    (step === 'size' &&
      corner !== null &&
      parseBoxDimMm(length) !== null &&
      parseBoxDimMm(width) !== null &&
      parseBoxDimMm(height) !== null);

  const cornerText = cornerUv
    ? `${formatSketchMm(cornerUv[0])}, ${formatSketchMm(cornerUv[1])}`
    : corner
      ? `${formatSketchMm(corner[0])}, ${formatSketchMm(corner[1])}, ${formatSketchMm(corner[2])}`
      : 'Click first corner';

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
          <HudField label="Corner">
            <HudStatusPill category="primitives" active={step === 'pick-corner1'} filled={corner !== null}>
              <button
                type="button"
                onClick={repickCorner}
                title="Click to reposition the first corner on the plane"
                style={pillBtnStyle(corner !== null)}
              >
                {cornerText}
              </button>
            </HudStatusPill>
          </HudField>
        ) : null}
      </HudSection>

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
          <HudSegmented ariaLabel="Box operation" columns={2}>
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
          title={step === 'pick-corner2' ? 'Set footprint (Enter)' : 'Create box (Enter)'}
        >
          {step === 'pick-corner2' ? 'Next' : 'OK'}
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
