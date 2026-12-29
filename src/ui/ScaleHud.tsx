import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { useScaleStore } from '../solid/scaleSession';
import { useKernelStore } from '../kernel/client';
import { checkBedFit, orientedSolidSpans, resolveToolPrintContext, type BedFitCheck } from '../print/printToolMath';
import { BedOverflowBanner } from './BedOverflowBanner';
import { bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudSection,
  HudSegmented,
  HudStatusPill,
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
import { hudAccent, hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { useDisplayLengthUnit } from './UnitLabel';
import { useT } from '../i18n';

export function ScaleHud() {
  const active = useScaleStore((s) => s.active);
  if (!active) return null;
  return <ScaleHudInner />;
}

function ScaleHudInner() {
  const t = useT();
  const active = useScaleStore((s) => s.active);
  const editingId = useScaleStore((s) => s.editingId);
  const pickStep = useScaleStore((s) => s.pickStep);
  const bodies = useScaleStore((s) => s.bodies);
  const mode = useScaleStore((s) => s.mode);
  const factor = useScaleStore((s) => s.factor);
  const sx = useScaleStore((s) => s.sx);
  const sy = useScaleStore((s) => s.sy);
  const sz = useScaleStore((s) => s.sz);
  const anchor = useScaleStore((s) => s.anchor);
  const anchorPoint = useScaleStore((s) => s.anchorPoint);
  const refFace = useScaleStore((s) => s.refFace);
  const deltaDistance = useScaleStore((s) => s.deltaDistance);
  const error = useScaleStore((s) => s.error);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const solids = useKernelStore((s) => s.solids);
  const doc = useDocumentStore((s) => s.document);

  const setPickStep = useScaleStore((s) => s.setPickStep);
  const clearBodies = useScaleStore((s) => s.clearBodies);
  const setMode = useScaleStore((s) => s.setMode);
  const setFactor = useScaleStore((s) => s.setFactor);
  const setAxisFactor = useScaleStore((s) => s.setAxisFactor);
  const setAnchor = useScaleStore((s) => s.setAnchor);
  const clearAnchorPoint = useScaleStore((s) => s.clearAnchorPoint);
  const clearRefFace = useScaleStore((s) => s.clearRefFace);
  const setDeltaDistance = useScaleStore((s) => s.setDeltaDistance);
  const commit = useScaleStore((s) => s.commit);
  const close = useScaleStore((s) => s.close);

  const factorRef = useRef<HTMLInputElement>(null);
  const distRef = useRef<HTMLInputElement>(null);
  const sxRef = useRef<HTMLInputElement>(null);
  const syRef = useRef<HTMLInputElement>(null);
  const szRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!active) return;
    const unbindFactor = bindDraggedInput('scale-factor', () => factorRef.current);
    const unbindDist = bindDraggedInput('scale-distance', () => distRef.current);
    const unbindSx = bindDraggedInput('scale-sx', () => sxRef.current);
    const unbindSy = bindDraggedInput('scale-sy', () => syRef.current);
    const unbindSz = bindDraggedInput('scale-sz', () => szRef.current);
    return () => {
      unbindFactor();
      unbindDist();
      unbindSx();
      unbindSy();
      unbindSz();
    };
  }, [active]);

  const shownError = error || previewError;

  const bedCheck = useMemo(() => {
    const bodyId = bodies[0] ?? null;
    if (!bodyId) return null;
    const ctx = resolveToolPrintContext(doc, bodyId);
    if (!ctx) return null;
    const baseSolid = solids.find((s) => s.bodyId === bodyId);
    if (!baseSolid) return null;
    const spans = orientedSolidSpans(baseSolid.faces, ctx.upAxis);
    if (!spans) return null;
    let mulX = 1;
    let mulY = 1;
    let mulZ = 1;
    if (mode === 'uniform') {
      const f = Math.abs(Number.parseFloat(factor));
      if (!Number.isFinite(f) || f <= 0) return null;
      mulX = f;
      mulY = f;
      mulZ = f;
    } else {
      const fx = Math.abs(Number.parseFloat(sx));
      const fy = Math.abs(Number.parseFloat(sy));
      const fz = Math.abs(Number.parseFloat(sz));
      mulX = Number.isFinite(fx) && fx > 0 ? fx : 1;
      mulY = Number.isFinite(fy) && fy > 0 ? fy : 1;
      mulZ = Number.isFinite(fz) && fz > 0 ? fz : 1;
    }
    const check = checkBedFit(spans.spanX * mulX, spans.spanY * mulY, spans.spanZ * mulZ, ctx.profile);
    return check.fits ? null : check;
  }, [bodies, doc, solids, mode, factor, sx, sy, sz]);

  const handleSetBedMax = () => {
    if (!bedCheck) return;
    if (mode === 'uniform') {
      const cur = Number.parseFloat(factor) || 1;
      const next = Math.max(0.01, Math.floor(cur * bedCheck.maxUniformScale * 1000) / 1000);
      setFactor(String(next), 'type');
    } else {
      const curX = Number.parseFloat(sx) || 1;
      const curY = Number.parseFloat(sy) || 1;
      const curZ = Number.parseFloat(sz) || 1;
      if (bedCheck.overflowX > 0.05 && bedCheck.spanX > 1e-6) {
        setAxisFactor('sx', String(Math.max(0.01, Math.floor(curX * (bedCheck.matchedBedX / bedCheck.spanX) * 1000) / 1000)), 'type');
      }
      if (bedCheck.overflowY > 0.05 && bedCheck.spanY > 1e-6) {
        setAxisFactor('sy', String(Math.max(0.01, Math.floor(curY * (bedCheck.matchedBedY / bedCheck.spanY) * 1000) / 1000)), 'type');
      }
      if (bedCheck.overflowZ > 0.05 && bedCheck.spanZ > 1e-6) {
        setAxisFactor('sz', String(Math.max(0.01, Math.floor(curZ * (bedCheck.bedZ / bedCheck.spanZ) * 1000) / 1000)), 'type');
      }
    }
  };

  return (
    <ToolHudShell
      category="solid"
      toolId="scale"
      title={editingId ? t('hud.scale.titleEdit') : t('hud.scale.title')}
      verticalWidth={262}
      autoHeight
      onSubmit={() => {
        void commit();
      }}
      onClose={() => close()}
      closeLabel={t('hud.scale.cancel')}
      error={shownError}
    >
      <ScaleHudBody
        pickStep={pickStep}
        bodiesCount={bodies.length}
        mode={mode}
        factor={factor}
        sx={sx}
        sy={sy}
        sz={sz}
        anchor={anchor}
        anchorPoint={anchorPoint}
        refFace={refFace}
        deltaDistance={deltaDistance}
        factorRef={factorRef}
        distRef={distRef}
        sxRef={sxRef}
        syRef={syRef}
        szRef={szRef}
        setPickStep={setPickStep}
        clearBodies={clearBodies}
        setMode={setMode}
        setFactor={setFactor}
        setAxisFactor={setAxisFactor}
        setAnchor={setAnchor}
        clearAnchorPoint={clearAnchorPoint}
        clearRefFace={clearRefFace}
        setDeltaDistance={setDeltaDistance}
        bedCheck={bedCheck}
        onSetBedMax={bedCheck ? handleSetBedMax : null}
      />
    </ToolHudShell>
  );
}

function ScaleHudBody({
  pickStep,
  bodiesCount,
  mode,
  factor,
  sx,
  sy,
  sz,
  anchor,
  anchorPoint,
  refFace,
  deltaDistance,
  factorRef,
  distRef,
  sxRef,
  syRef,
  szRef,
  setPickStep,
  clearBodies,
  setMode,
  setFactor,
  setAxisFactor,
  setAnchor,
  clearAnchorPoint,
  clearRefFace,
  setDeltaDistance,
  bedCheck,
  onSetBedMax,
}: {
  pickStep: 'bodies' | 'anchorPoint' | 'refFace' | 'snapTarget';
  bodiesCount: number;
  mode: 'uniform' | 'nonUniform';
  factor: string;
  sx: string;
  sy: string;
  sz: string;
  anchor: 'center' | 'origin' | 'point';
  anchorPoint: [number, number, number] | null;
  refFace: { bodyId: string; faceName: string; baseDist: number } | null;
  deltaDistance: string;
  factorRef: React.RefObject<HTMLInputElement | null>;
  distRef: React.RefObject<HTMLInputElement | null>;
  sxRef: React.RefObject<HTMLInputElement | null>;
  syRef: React.RefObject<HTMLInputElement | null>;
  szRef: React.RefObject<HTMLInputElement | null>;
  setPickStep: (step: 'bodies' | 'anchorPoint' | 'refFace' | 'snapTarget') => void;
  clearBodies: () => void;
  setMode: (mode: 'uniform' | 'nonUniform') => void;
  setFactor: (val: string, source?: 'type' | 'drag') => void;
  setAxisFactor: (axis: 'sx' | 'sy' | 'sz', val: string, source?: 'type' | 'drag') => void;
  setAnchor: (anchor: 'center' | 'origin' | 'point') => void;
  clearAnchorPoint: () => void;
  clearRefFace: () => void;
  setDeltaDistance: (val: string, source?: 'type' | 'drag') => void;
  bedCheck: BedFitCheck | null;
  onSetBedMax: (() => void) | null;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const displayUnit = useDisplayLengthUnit();
  const [hotField, setHotField] = useState<'factor' | 'dist' | 'sx' | 'sy' | 'sz' | null>(null);

  const selectionRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={t('hud.scale.selectionStepAria')}>
        <span
          data-step-state={bodiesCount > 0 ? 'done' : pickStep === 'bodies' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', pickStep === 'bodies', bodiesCount > 0, false, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPickStep('bodies')}
            aria-pressed={pickStep === 'bodies'}
            aria-required={bodiesCount === 0 ? true : undefined}
            style={hudStepHitStateBtnStyle('solid', pickStep === 'bodies', bodiesCount > 0)}
            title={
              bodiesCount > 0
                ? t('hud.scale.selectionComplete', { count: bodiesCount })
                : t('hud.scale.reqBodies')
            }
          >
            <HudStepBadge step={1} active={pickStep === 'bodies'} done={bodiesCount > 0} />
            <span style={hudStepTextStyle}>
              {bodiesCount > 0
                ? t('hud.common.bodiesCount', { count: bodiesCount })
                : t('hud.common.selectBodies')}
            </span>
          </button>
          {bodiesCount > 0 && (
            <button
              type="button"
              aria-label={t('hud.common.clearSelectedBodies')}
              title={t('hud.common.clearSelectedBodies')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                clearBodies();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>
      </HudSteps>
    </div>
  );

  return (
    <>
      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {selectionRow}
        </div>
      ) : (
        selectionRow
      )}

      <HudSection title={t('hud.common.type')} divided={isVertical}>
        <HudSegmented connected ariaLabel={t('hud.scale.typeAria')}>
          <button
            type="button"
            aria-pressed={mode === 'uniform'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setMode('uniform')}
            style={adaptiveModeBtnStyle('solid', mode === 'uniform', layout, { height: 26 })}
          >
            {t('hud.common.uniform')}
          </button>
          <button
            type="button"
            aria-pressed={mode === 'nonUniform'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setMode('nonUniform')}
            style={adaptiveModeBtnStyle('solid', mode === 'nonUniform', layout, { height: 26 })}
          >
            {t('hud.scale.xyz')}
          </button>
        </HudSegmented>
      </HudSection>

      <HudSection title={t('hud.common.origin')}>
        <HudSegmented connected ariaLabel={t('hud.scale.originAria')}>
          <button
            type="button"
            aria-pressed={anchor === 'center' && pickStep !== 'anchorPoint'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAnchor('center')}
            style={adaptiveModeBtnStyle('solid', anchor === 'center' && pickStep !== 'anchorPoint', layout, { height: 26 })}
          >
            {t('hud.scale.center')}
          </button>
          <button
            type="button"
            aria-pressed={anchor === 'point' || pickStep === 'anchorPoint'}
            title={t('hud.scale.pointTitle')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAnchor('point')}
            style={adaptiveModeBtnStyle('solid', anchor === 'point' || pickStep === 'anchorPoint', layout, { height: 26 })}
          >
            {t('hud.scale.point')}
          </button>
          <button
            type="button"
            aria-pressed={anchor === 'origin' && pickStep !== 'anchorPoint'}
            title={t('hud.scale.worldOriginTitle')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAnchor('origin')}
            style={adaptiveModeBtnStyle('solid', anchor === 'origin' && pickStep !== 'anchorPoint', layout, { height: 26 })}
          >
            {t('hud.common.origin')}
          </button>
        </HudSegmented>

        {(anchor === 'point' || pickStep === 'anchorPoint') && (
          <HudStatusPill filled={!!anchorPoint} active={pickStep === 'anchorPoint'}>
            <button
              type="button"
              title={
                anchorPoint
                  ? t('hud.scale.startPointCoords', { x: anchorPoint[0], y: anchorPoint[1], z: anchorPoint[2] })
                  : t('hud.scale.clickCornerTip')
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPickStep('anchorPoint')}
              style={{
                flex: 1,
                minWidth: 0,
                height: '100%',
                padding: '0 4px',
                border: 'none',
                background: 'transparent',
                color: anchorPoint ? cssVar('text') : hudAccent('solid'),
                fontSize: 11.5,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                overflow: 'hidden',
                textAlign: 'left',
              }}
            >
              <HudStepBadge step={2} active={pickStep === 'anchorPoint'} done={!!anchorPoint} />
              <span style={hudStepTextStyle}>
                {anchorPoint
                  ? t('hud.scale.pointCoords', { x: anchorPoint[0], y: anchorPoint[1], z: anchorPoint[2] })
                  : t('hud.scale.clickPoint')}
              </span>
            </button>
            {anchorPoint && (
              <button
                type="button"
                aria-label={t('hud.scale.resetStartPoint')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={clearAnchorPoint}
                style={clearBtnStyle}
              >
                ×
              </button>
            )}
          </HudStatusPill>
        )}
      </HudSection>

      <HudSection title={t('hud.common.reference')}>
        <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
          <HudSteps ariaLabel={t('hud.scale.refFaceAria')}>
            <span
              data-step-state={refFace ? 'done' : pickStep === 'refFace' ? 'active' : 'missing'}
              style={hudStepSegmentStateStyle(
                'solid',
                pickStep === 'refFace' || pickStep === 'snapTarget',
                !!refFace,
                false,
                isVertical,
              )}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setPickStep(refFace ? 'snapTarget' : pickStep === 'refFace' ? 'bodies' : 'refFace')}
                aria-pressed={pickStep === 'refFace' || pickStep === 'snapTarget'}
                title={
                  refFace
                    ? t('hud.scale.refFacePickedTip')
                    : t('hud.scale.refFaceOptTip')
                }
                style={hudStepHitStateBtnStyle(
                  'solid',
                  pickStep === 'refFace' || pickStep === 'snapTarget',
                  !!refFace,
                )}
              >
                <span style={hudStepTextStyle}>
                  {refFace
                    ? t('hud.scale.facePicked')
                    : pickStep === 'refFace'
                      ? t('hud.scale.clickFace')
                      : t('hud.scale.pickFaceOpt')}
                </span>
              </button>
              {refFace && (
                <button
                  type="button"
                  aria-label={t('hud.scale.clearRefFace')}
                  title={t('hud.scale.clearRefFace')}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    clearRefFace();
                  }}
                  style={clearBtnStyle}
                >
                  ×
                </button>
              )}
            </span>
          </HudSteps>
        </div>

        {refFace && (
          <HudField label={t('hud.common.distance')} hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle('solid', hotField === 'dist', layout)}>
              <input
                ref={distRef}
                value={deltaDistance}
                placeholder="0"
                aria-label={t('hud.scale.faceOffsetAria')}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHotField('dist')}
                onBlur={() => setHotField(null)}
                onChange={(e) => setDeltaDistance(e.target.value, 'type')}
                style={adaptiveInputStyle(layout, 64, deltaDistance)}
              />
              <span style={hudUnitStyle}>{displayUnit}</span>
            </label>
          </HudField>
        )}
      </HudSection>

      <HudSection title={t('hud.scale.title')}>
        {mode === 'uniform' ? (
          <HudField label={t('hud.scale.factor')} hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle('solid', hotField === 'factor', layout)}>
              <input
                ref={factorRef}
                value={factor}
                placeholder="1"
                aria-label={t('hud.scale.factorAria')}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHotField('factor')}
                onBlur={() => setHotField(null)}
                onChange={(e) => setFactor(e.target.value, 'type')}
                style={adaptiveInputStyle(layout, 58, factor)}
              />
              <span style={hudUnitStyle}>×</span>
            </label>
          </HudField>
        ) : (
          <>
            {(
              [
                ['sx', t('hud.scale.scaleX'), sx, sxRef, '#ef4444'],
                ['sy', t('hud.scale.scaleY'), sy, syRef, '#22c55e'],
                ['sz', t('hud.scale.scaleZ'), sz, szRef, '#3b82f6'],
              ] as const
            ).map(([axis, label, val, refObj, axisColor]) => (
              <HudField key={axis} label={label} hideLabelInHorizontal>
                <label style={adaptiveFieldBoxStyle('solid', hotField === axis, layout)}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: axisColor,
                      flexShrink: 0,
                    }}
                  />
                  <input
                    ref={refObj}
                    value={val}
                    placeholder="1"
                    aria-label={label}
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    onFocus={() => setHotField(axis)}
                    onBlur={() => setHotField(null)}
                    onChange={(e) => setAxisFactor(axis, e.target.value, 'type')}
                    style={adaptiveInputStyle(layout, 52, val)}
                  />
                  <span style={hudUnitStyle}>×</span>
                </label>
              </HudField>
            ))}
          </>
        )}
      </HudSection>

      <BedOverflowBanner check={bedCheck} onSetMax={onSetBedMax} />

      <HudActions>
        <button
          type="submit"
          disabled={bodiesCount === 0}
          style={{ ...hudCommitBtnStyle('solid', bodiesCount === 0), height: 26, padding: '0 11px' }}
          title={bodiesCount === 0 ? t('hud.scale.selectFirst') : t('hud.scale.applyEnter')}
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const clearBtnStyle: React.CSSProperties = {
  marginLeft: 6,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  opacity: 0.7,
  font: 'inherit',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  cursor: 'pointer',
  flexShrink: 0,
};
