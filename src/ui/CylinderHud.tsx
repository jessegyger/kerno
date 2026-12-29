import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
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
import { useT, type I18nKey } from '../i18n';

const OPERATIONS: { value: PrimitiveOperation; labelKey: I18nKey }[] = [
  { value: 'new_body', labelKey: 'hudB.prim.op.new' },
  { value: 'join', labelKey: 'hudB.prim.op.join' },
  { value: 'cut', labelKey: 'hudB.prim.op.cut' },
  { value: 'intersect', labelKey: 'hudB.prim.op.intersect' },
];

function planeLabel(plane: PrimitivePlane | null, t: ReturnType<typeof useT>): string {
  if (!plane) return t('hudB.prim.pickPlane');
  if (plane.kind === 'datum') return `${(plane.datum ?? 'xy').toUpperCase()}`;
  if (plane.kind === 'construction') return t('hudB.prim.plane');
  return t('hudB.prim.face');
}

export function CylinderHud() {
  const t = useT();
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

  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const prevPlane = useCylinderStore.getState().plane;
    launchQuickPlane(kind, t('hudB.cylinder.title'), (planeId) => {
      const store = useCylinderStore.getState();
      store.open();
      const nextPlane = resolveQuickPrimitivePlane(planeId) ?? prevPlane;
      if (nextPlane) store.pickPlane(nextPlane, null);
    });
  };

  return (
    <ToolHudShell
      category="primitives"
      toolId="cylinder"
      title={editingId ? t('hudB.cylinder.editTitle') : t('hudB.cylinder.title')}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hudB.cylinder.cancel')}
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
        onQuickPlane={!editingId ? handleQuickPlane : null}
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
  onQuickPlane: ((kind: Parameters<typeof launchQuickPlane>[0]) => void) | null;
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
  onQuickPlane,
}: CylinderHudBodyProps) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const hasPlane = plane !== null;
  const hasCenter = center !== null;
  const planeActive = step === 'pick-plane' || !hasPlane;
  const centerActive = hasPlane && (step === 'pick-center' || !hasCenter);
  const canCommit =
    (step === 'pick-diameter' && (parseCylinderDiameterMm(diameter) ?? 0) > 0) ||
    (step === 'size' &&
      hasCenter &&
      (parseCylinderDiameterMm(diameter) ?? 0) > 0 &&
      parseCylinderHeightMm(height) !== null);

  const centerText = centerUv
    ? `${formatSketchMm(centerUv[0])}, ${formatSketchMm(centerUv[1])}`
    : center
      ? `${formatSketchMm(center[0])}, ${formatSketchMm(center[1])}, ${formatSketchMm(center[2])}`
      : t('hudB.prim.pickCenter');

  const stepsRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel={t('hudB.cylinder.stepsAria')}>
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
                  ? t('hudB.prim.step1Done')
                  : t('hudB.prim.step1Required')
              }
              style={hudStepHitStateBtnStyle('primitives', planeActive, hasPlane)}
            >
              <HudStepBadge step={1} active={planeActive} done={hasPlane} />
              <span style={hudStepTextStyle}>{planeLabel(plane, t)}</span>
            </button>
            {hasPlane ? (
              <button
                type="button"
                aria-label={t('hudB.prim.clearPlane')}
                title={t('hudB.prim.chooseDifferentPlane')}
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
                  ? t('hudB.cylinder.step2Done')
                  : hasPlane
                    ? t('hudB.cylinder.step2Required')
                    : t('hudB.prim.pickPlaneFirst')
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
                aria-label={t('hudB.cylinder.clearCenter')}
                title={t('hudB.cylinder.repositionCenter')}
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
      {onQuickPlane ? <QuickPlaneButton toolLabel={t('hudB.cylinder.title')} onLaunch={onQuickPlane} /> : null}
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
        <HudSection title={t('hudB.prim.size')}>
          <HudField label={t('hudB.prim.diameter')}>
            <label style={adaptiveFieldBoxStyle('primitives', hotField === 'diameter', layout)}>
              <VariableOfferInput
                ref={diameterRef}
                aria-label={t('hudB.cylinder.diameterAria')}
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
            <HudField label={t('hudB.prim.height')}>
              <label style={adaptiveFieldBoxStyle('primitives', hotField === 'height', layout)}>
                <VariableOfferInput
                  ref={heightRef}
                  aria-label={t('hudB.cylinder.heightAria')}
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
        <HudSection title={t('hudB.prim.operation')}>
          <HudSegmented connected ariaLabel={t('hudB.cylinder.opAria')}>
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
                {t(opt.labelKey)}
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
              ? t('hudB.prim.selectPlaneFirst')
              : !hasCenter
                ? t('hudB.prim.pickCenterFirst')
                : step === 'pick-diameter'
                  ? t('hudB.cylinder.setDiameter')
                  : t('hudB.cylinder.create')
          }
        >
          {step === 'pick-diameter' ? t('hudB.prim.next') : t('common.ok')}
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
