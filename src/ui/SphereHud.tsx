import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { checkBedFit, resolveToolPrintContext, type BedFitCheck } from '../print/printToolMath';
import { formatSketchMm } from '../sketch/snaps';
import { BedOverflowBanner } from './BedOverflowBanner';
import type { PrimitiveOperation, PrimitivePlane } from '../solid/sphere';
import { parseSphereDiameterMm, useSphereStore } from '../solid/sphereSession';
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

export function SphereHud() {
  const t = useT();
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

  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const prevPlane = useSphereStore.getState().plane;
    launchQuickPlane(kind, t('hudB.sphere.title'), (planeId) => {
      const store = useSphereStore.getState();
      store.open();
      const nextPlane = resolveQuickPrimitivePlane(planeId) ?? prevPlane;
      if (nextPlane) store.pickPlane(nextPlane, null);
    });
  };

  return (
    <ToolHudShell
      category="primitives"
      toolId="sphere"
      title={editingId ? t('hudB.sphere.editTitle') : t('hudB.sphere.title')}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hudB.sphere.cancel')}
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
        onQuickPlane={!editingId ? handleQuickPlane : null}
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
  onQuickPlane: ((kind: Parameters<typeof launchQuickPlane>[0]) => void) | null;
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
  onQuickPlane,
}: SphereHudBodyProps) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const hasPlane = plane !== null;
  const hasCenter = center !== null;
  const planeActive = step === 'pick-plane' || !hasPlane;
  const centerActive = hasPlane && (step === 'pick-center' || !hasCenter);
  const canCommit = step === 'size' && hasCenter && (parseSphereDiameterMm(diameter) ?? 0) > 0;

  const centerText = centerUv
    ? `${formatSketchMm(centerUv[0])}, ${formatSketchMm(centerUv[1])}`
    : center
      ? `${formatSketchMm(center[0])}, ${formatSketchMm(center[1])}, ${formatSketchMm(center[2])}`
      : t('hudB.prim.pickCenter');

  const stepsRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel={t('hudB.sphere.stepsAria')}>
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
                  ? t('hudB.sphere.step2Done')
                  : hasPlane
                    ? t('hudB.sphere.step2Required')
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
                title={t('hudB.sphere.repositionCenter')}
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
      {onQuickPlane ? <QuickPlaneButton toolLabel={t('hudB.sphere.title')} onLaunch={onQuickPlane} /> : null}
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

      {step === 'size' ? (
        <>
          <HudSection title={t('hudB.prim.size')}>
            <HudField label={t('hudB.prim.diameter')}>
              <label style={adaptiveFieldBoxStyle('primitives', hot, layout)}>
                <VariableOfferInput
                  ref={diameterRef}
                  aria-label={t('hudB.sphere.diameterAria')}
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

          <HudSection title={t('hudB.prim.operation')}>
            <HudSegmented connected ariaLabel={t('hudB.sphere.opAria')}>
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
        </>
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
                : t('hudB.sphere.create')
          }
        >
          {t('common.ok')}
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
