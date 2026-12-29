import React, { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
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
import { t as translate, useT, type I18nKey } from '../i18n';

const OPERATIONS: { value: PrimitiveOperation; labelKey: I18nKey }[] = [
  { value: 'new_body', labelKey: 'hud.common.new' },
  { value: 'join', labelKey: 'hud.common.join' },
  { value: 'cut', labelKey: 'hud.common.cut' },
  { value: 'intersect', labelKey: 'hud.common.intersect' },
];

const SECTIONS: { value: CoilSection; labelKey: I18nKey }[] = [
  { value: 'circular', labelKey: 'hud.common.round' },
  { value: 'square', labelKey: 'hud.common.square' },
  { value: 'triangular', labelKey: 'hud.common.tri' },
];

function planeLabel(plane: PrimitivePlane | null): string {
  if (!plane) return translate('hud.common.pickPlane');
  if (plane.kind === 'datum') return `${(plane.datum ?? 'xy').toUpperCase()}`;
  if (plane.kind === 'construction') return translate('hud.coil.plane');
  return translate('hud.common.face');
}

export function CoilHud() {
  const t = useT();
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

  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const prevPlane = useCoilStore.getState().plane;
    launchQuickPlane(kind, t('hud.coil.title'), (planeId) => {
      const store = useCoilStore.getState();
      store.open();
      const nextPlane = resolveQuickPrimitivePlane(planeId) ?? prevPlane;
      if (nextPlane) store.pickPlane(nextPlane, null);
    });
  };

  return (
    <ToolHudShell
      category="primitives"
      toolId="coil"
      title={editingId ? t('hud.coil.titleEdit') : t('hud.coil.title')}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.coil.cancel')}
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
        onQuickPlane={!editingId ? handleQuickPlane : null}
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
  onQuickPlane: ((kind: Parameters<typeof launchQuickPlane>[0]) => void) | null;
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
  onQuickPlane,
}: CoilHudBodyProps) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const hasPlane = plane !== null;
  const hasCenter = center !== null;
  const planeActive = step === 'pick-plane' || !hasPlane;
  const centerActive = hasPlane && (step === 'pick-center' || !hasCenter);
  const dVal = parseCoilPositiveMm(diameter);
  const hVal = parseCoilSignedMm(height);
  const revVal = parseCoilRevolutions(revolutions);
  const secVal = parseCoilPositiveMm(sectionSize);
  const angVal = parseCoilAngleDeg(angle);
  const canCommit =
    (step === 'pick-diameter' && dVal !== null) ||
    (step === 'size' &&
      hasCenter &&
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
      : t('hud.coil.pickCenter');

  const stepsRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel={t('hud.coil.placementStepAria')}>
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
                  ? t('hud.coil.step1Done')
                  : t('hud.coil.step1Req')
              }
              style={hudStepHitStateBtnStyle('primitives', planeActive, hasPlane)}
            >
              <HudStepBadge step={1} active={planeActive} done={hasPlane} />
              <span style={hudStepTextStyle}>{planeLabel(plane)}</span>
            </button>
            {hasPlane ? (
              <button
                type="button"
                aria-label={t('hud.coil.clearPlaneAria')}
                title={t('hud.coil.clearPlaneTitle')}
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
                  ? t('hud.coil.step2Done')
                  : hasPlane
                    ? t('hud.coil.step2Req')
                    : t('hud.coil.pickPlaneFirst')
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
                aria-label={t('hud.coil.clearCenterAria')}
                title={t('hud.coil.clearCenterTitle')}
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
      {onQuickPlane ? <QuickPlaneButton toolLabel={t('hud.coil.title')} onLaunch={onQuickPlane} /> : null}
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
        <HudSection title={t('hud.common.size')}>
          <HudField label={t('hud.common.diameter')}>
            <label style={adaptiveFieldBoxStyle('primitives', hotField === 'diameter', layout)}>
              <VariableOfferInput
                ref={diameterRef}
                aria-label={t('hud.coil.diameterAria')}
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
              <HudField label={t('hud.common.height')}>
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'height', layout)}>
                  <VariableOfferInput
                    ref={heightRef}
                    aria-label={t('hud.coil.heightAria')}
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
              <HudField label={t('hud.coil.turns')}>
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'rev', layout)}>
                  <input
                    aria-label={t('hud.coil.turnsAria')}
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
                      aria-label={t('hud.coil.incTurns')}
                      title={t('hud.coil.incTurns')}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => stepTurns(e.shiftKey ? 0.5 : 1)}
                      style={turnsStepperBtnStyle}
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      aria-label={t('hud.coil.decTurns')}
                      title={t('hud.coil.decTurns')}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => stepTurns(e.shiftKey ? -0.5 : -1)}
                      style={turnsStepperBtnStyle}
                    >
                      ▼
                    </button>
                  </span>
                </label>
              </HudField>
              <HudField label={t('hud.coil.wire')}>
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'section', layout)}>
                  <VariableOfferInput
                    ref={sectionRef}
                    aria-label={t('hud.coil.sectionSizeAria')}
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
              <HudField label={t('hud.common.angle')}>
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'angle', layout)}>
                  <input
                    ref={angleRef}
                    aria-label={t('hud.coil.taperAria')}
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
          <HudSection title={t('hud.common.section')}>
            <HudSegmented connected ariaLabel={t('hud.coil.sectionShapeAria')}>
              {SECTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={section === opt.value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setSection(opt.value)}
                  style={{
                    ...adaptiveModeBtnStyle('primitives', section === opt.value, layout),
                    height: isVertical ? 28 : 26,
                    padding: isVertical || isPhoneHorizontal ? '0 6px' : '0 8px',
                    fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
                  }}
                >
                  {t(opt.labelKey)}
                </button>
              ))}
            </HudSegmented>
          </HudSection>

          <HudSection title={t('hud.common.operation')}>
            <HudSegmented connected ariaLabel={t('hud.coil.opAria')}>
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

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={hudCommitBtnStyle('primitives', !canCommit)}
          title={
            !hasPlane
              ? t('hud.coil.selectPlaneFirst')
              : !hasCenter
                ? t('hud.coil.pickCenterFirst')
                : step === 'pick-diameter'
                  ? t('hud.coil.setDiameterEnter')
                  : t('hud.coil.createEnter')
          }
        >
          {step === 'pick-diameter' ? t('hud.common.next') : t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const turnsStepperWrapStyle: CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  marginLeft: 2,
  lineHeight: 1,
};

const turnsStepperBtnStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 7,
  lineHeight: '8px',
  padding: '1px 3px',
  cursor: 'pointer',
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
