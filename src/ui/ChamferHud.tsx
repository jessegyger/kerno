import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { formatLength } from '../core/expressions/units';
import { useKernelStore } from '../kernel/client';
import { computeIntroducedOverhangWarning } from '../print/overhangAnalysis';
import { resolveToolPrintContext } from '../print/printToolMath';
import type { ChamferCornerFlavor } from '../solid/chamfer';
import { useChamferStore } from '../solid/chamferSession';
import type { ConcentricWallRef, VertexTargetRef } from '../solid/fillet';
import {
  type ConcentricWallInfo,
  detectConcentricWallPairs,
  estimateEdgeFaceSetbackLimitMm,
  filletCornerAvailability,
} from '../solid/filletGizmo';
import { switchChamferToFillet } from '../solid/filletChamferSwitch';
import { VertexSetbacksHud } from './VertexSetbacksHud';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudStepLabelValue,
  HudSteps,
  HudTabs,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel, useDisplayLengthUnit } from './UnitLabel';
import { useToolDockStore } from './toolDockStore';
import { useT } from '../i18n';

export function ChamferHud() {
  const t = useT();
  const active = useChamferStore((s) => s.active);
  const mode = useChamferStore((s) => s.mode);
  const distance1 = useChamferStore((s) => s.distance1);
  const distance2 = useChamferStore((s) => s.distance2);
  const d1Typed = useChamferStore((s) => s.d1Typed);
  const edges = useChamferStore((s) => s.edges);
  const vertices = useChamferStore((s) => s.vertices);
  const cornerFlavor = useChamferStore((s) => s.cornerFlavor);
  const setCornerFlavor = useChamferStore((s) => s.setCornerFlavor);
  const concentricWall = useChamferStore((s) => s.concentricWall);
  const concentricWallRef = useChamferStore((s) => s.concentricWallRef);
  const setConcentricWall = useChamferStore((s) => s.setConcentricWall);
  const swapConcentricWallRef = useChamferStore((s) => s.swapConcentricWallRef);
  const solids = useKernelStore((s) => s.solids);
  const previewSolids = useKernelStore((s) => s.previewSolids);
  const doc = useDocumentStore((s) => s.document);
  const { canMitre, canSetback } = useMemo(() => filletCornerAvailability(edges, solids), [edges, solids]);
  const wallInfo = useMemo(() => detectConcentricWallPairs(edges, solids), [edges, solids]);
  const faceSetbackLimitMm = useMemo(
    () => (edges.length > 0 ? estimateEdgeFaceSetbackLimitMm(edges, solids) : null),
    [edges, solids],
  );
  const error = useChamferStore((s) => s.error);
  const setMode = useChamferStore((s) => s.setMode);
  const setDistance1 = useChamferStore((s) => s.setDistance1);
  const setDistance2 = useChamferStore((s) => s.setDistance2);
  const swapDistances = useChamferStore((s) => s.swapDistances);
  const clearEdges = useChamferStore((s) => s.clearEdges);
  const clearVertices = useChamferStore((s) => s.clearVertices);
  const setVertexEdgeDistances = useChamferStore((s) => s.setVertexEdgeDistances);
  const vertexSnapEnabled = useChamferStore((s) => s.vertexSnapEnabled);
  const toggleVertexSnap = useChamferStore((s) => s.toggleVertexSnap);
  const commit = useChamferStore((s) => s.commit);
  const close = useChamferStore((s) => s.close);
  const isVertexMode = vertices.length > 0 && edges.length === 0;

  const d1Ref = useRef<HTMLInputElement>(null);
  const d2Ref = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState<'d1' | 'd2' | null>(null);

  useEffect(() => {
    if (!active) return;
    useToolDockStore.getState().clearToolSize('chamfer3d');
    const u1 = bindDraggedInput('chamfer-d1', () => d1Ref.current);
    const u2 = bindDraggedInput('chamfer-d2', () => d2Ref.current);
    return () => {
      u1();
      u2();
    };
  }, [active]);

  useLayoutEffect(() => {
    const hasSelection = edges.length > 0 || vertices.length > 0;
    if (!active || d1Typed || !hasSelection) return;
    autoFocusSelect(d1Ref.current);
  }, [active, distance1, d1Typed, edges.length, vertices.length]);

  useEffect(() => {
    if (!active || solids.length === 0) return;
    if (cornerFlavor === 'mitre' && !canMitre) setCornerFlavor('patch');
    else if (cornerFlavor === 'setback' && (!canSetback || mode === 'twoDistance')) setCornerFlavor('patch');
    if (concentricWall && wallInfo.pairCount === 0) setConcentricWall(false);
  }, [active, solids.length, cornerFlavor, canMitre, canSetback, mode, setCornerFlavor, concentricWall, wallInfo.pairCount, setConcentricWall]);

  const chamferPrintInfo = useMemo(() => {
    if (!active || isVertexMode) return null;
    const d1 = Math.abs(Number.parseFloat(distance1) || 0);
    const d2 = mode === 'twoDistance' ? Math.abs(Number.parseFloat(distance2) || 0) : d1;
    let angleLabel = '45°';
    if (mode === 'twoDistance' && d1 > 1e-4 && d2 > 1e-4) {
      const a1 = (Math.atan2(d2, d1) * 180) / Math.PI;
      const a2 = 90 - a1;
      angleLabel = Math.abs(a1 - a2) < 0.2 ? '45°' : `${a1.toFixed(1)}° / ${a2.toFixed(1)}°`;
    }
    const bodyId = edges[0]?.body ?? null;
    const ctx = resolveToolPrintContext(doc, bodyId);
    let overhangWarn: { maxDeg: number; limitDeg: number } | null = null;
    if (ctx && ctx.profile.showOverhangWarnings !== false && previewSolids && previewSolids.length > 0) {
      const target = bodyId ? previewSolids.filter((s) => s.bodyId === bodyId) : previewSolids;
      if (target.length > 0) {
        const baseline = bodyId ? solids.filter((s) => s.bodyId === bodyId) : solids;
        overhangWarn = computeIntroducedOverhangWarning(
          target,
          baseline,
          doc,
          ctx.profile.printer.maxOverhangDeg,
        );
      }
    }
    return { angleLabel, overhangWarn };
  }, [active, isVertexMode, mode, distance1, distance2, edges, doc, previewSolids, solids]);

  if (!active) return null;

  const opTabs = [
    { id: 'fillet', label: t('hud.fillet.title'), title: t('hud.chamfer.tabFilletTitle') },
    { id: 'chamfer', label: t('hud.chamfer.title'), title: t('hud.chamfer.tabChamferTitle') },
  ] as const;

  return (
    <ToolHudShell
      category="solid"
      toolId="chamfer3d"
      title={isVertexMode ? t('hud.chamfer.titleVertex') : t('hud.chamfer.title')}
      verticalWidth={isVertexMode ? 248 : undefined}
      phoneHeaderSlot={
        <HudTabs
          ariaLabel={t('hud.common.edgeOperationAria')}
          activeId="chamfer"
          onChange={(id) => {
            if (id === 'fillet') switchChamferToFillet();
          }}
          tabs={opTabs}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.chamfer.cancel')}
      error={error}
    >
      <ChamferHudBody
        mode={mode}
        cornerFlavor={cornerFlavor}
        concentricWall={concentricWall}
        concentricWallRef={concentricWallRef}
        wallInfo={wallInfo}
        faceSetbackLimitMm={faceSetbackLimitMm}
        canMitre={canMitre}
        canSetback={canSetback}
        distance1={distance1}
        distance2={distance2}
        edgesCount={edges.length}
        vertices={vertices}
        hot={hot}
        d1Ref={d1Ref}
        d2Ref={d2Ref}
        snapEnabled={vertexSnapEnabled}
        chamferAngleLabel={chamferPrintInfo?.angleLabel ?? null}
        overhangWarn={chamferPrintInfo?.overhangWarn ?? null}
        setHot={setHot}
        setMode={setMode}
        setCornerFlavor={setCornerFlavor}
        setConcentricWall={setConcentricWall}
        swapConcentricWallRef={swapConcentricWallRef}
        setDistance1={setDistance1}
        setDistance2={setDistance2}
        swapDistances={swapDistances}
        setVertexEdgeDistances={setVertexEdgeDistances}
        toggleVertexSnap={toggleVertexSnap}
        clearSelection={() => {
          clearEdges();
          clearVertices();
        }}
      />
    </ToolHudShell>
  );
}

function ChamferHudBody({
  mode,
  cornerFlavor,
  concentricWall,
  concentricWallRef,
  wallInfo,
  faceSetbackLimitMm,
  canMitre,
  canSetback,
  distance1,
  distance2,
  edgesCount,
  vertices,
  hot,
  d1Ref,
  d2Ref,
  snapEnabled,
  chamferAngleLabel,
  overhangWarn,
  setHot,
  setMode,
  setCornerFlavor,
  setConcentricWall,
  swapConcentricWallRef,
  setDistance1,
  setDistance2,
  swapDistances,
  setVertexEdgeDistances,
  toggleVertexSnap,
  clearSelection,
}: {
  mode: 'equal' | 'twoDistance';
  cornerFlavor: ChamferCornerFlavor;
  concentricWall: boolean;
  concentricWallRef: ConcentricWallRef;
  wallInfo: ConcentricWallInfo;
  faceSetbackLimitMm: number | null;
  canMitre: boolean;
  canSetback: boolean;
  distance1: string;
  distance2: string;
  edgesCount: number;
  vertices: VertexTargetRef[];
  hot: 'd1' | 'd2' | null;
  d1Ref: React.RefObject<HTMLInputElement | null>;
  d2Ref: React.RefObject<HTMLInputElement | null>;
  snapEnabled: boolean;
  chamferAngleLabel: string | null;
  overhangWarn: { maxDeg: number; limitDeg: number } | null;
  setHot: (hot: 'd1' | 'd2' | null) => void;
  setMode: (mode: 'equal' | 'twoDistance') => void;
  setCornerFlavor: (cornerFlavor: ChamferCornerFlavor) => void;
  setConcentricWall: (on: boolean) => void;
  swapConcentricWallRef: () => void;
  setDistance1: (v: string, source: 'type' | 'drag') => void;
  setDistance2: (v: string, source: 'type' | 'drag') => void;
  swapDistances: () => void;
  setVertexEdgeDistances: (index: number, distances: number[] | undefined) => void;
  toggleVertexSnap: () => void;
  clearSelection: () => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const displayUnit = useDisplayLengthUnit();
  const tangentChain = useChamferStore((s) => s.tangentChain);
  const setTangentChain = useChamferStore((s) => s.setTangentChain);
  const kUniform = 2 - Math.SQRT2;
  const verticesCount = vertices.length;
  const totalSelected = edgesCount + verticesCount;
  const vertexOnly = verticesCount > 0 && edgesCount === 0;
  const effectiveMode = vertexOnly ? 'equal' : mode;
  const parsedD1 = Number.parseFloat(distance1.replace(/mm$/i, '').trim());
  const baseD1Mm = Number.isFinite(parsedD1) && parsedD1 > 0 ? parsedD1 : 0;
  const parsedD2 = Number.parseFloat(distance2.replace(/mm$/i, '').trim());
  const baseD2Mm = effectiveMode === 'twoDistance' ? (Number.isFinite(parsedD2) && parsedD2 > 0 ? parsedD2 : 0) : baseD1Mm;
  const edgeText = edgesCount === 1 ? t('hud.fillet.edgeOne', { count: edgesCount }) : t('hud.fillet.edgeMany', { count: edgesCount });
  const cornerText = verticesCount === 1 ? t('hud.fillet.cornerOne', { count: verticesCount }) : t('hud.fillet.cornerMany', { count: verticesCount });
  const selectionLabel =
    totalSelected === 0
      ? t('hud.fillet.selectEdgesOrCorners')
      : edgesCount > 0 && verticesCount > 0
        ? `${edgeText}, ${cornerText}`
        : verticesCount > 0
          ? cornerText
          : edgeText;

  const swapButton = (
    <button
      type="button"
      aria-label={t('hud.chamfer.swapAria')}
      title={t('hud.chamfer.swapTitle')}
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.currentTarget.blur();
        swapDistances();
      }}
      style={swapBtn}
    >
      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M2.5 5.2h10.2M10 2.5l2.8 2.7L10 7.9M13.5 10.8H3.3M6 8.1 3.2 10.8 6 13.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );

  const selectionRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={t('hud.chamfer.selectionStepAria')}>
        <span
          data-step-state={totalSelected > 0 ? 'done' : 'active'}
          style={hudStepSegmentStateStyle('solid', totalSelected === 0, totalSelected > 0, false, isVertical)}
        >
          <span
            aria-required={totalSelected === 0 ? true : undefined}
            style={{
              ...hudStepHitStateBtnStyle('solid', totalSelected === 0, totalSelected > 0),
              cursor: 'default',
            }}
            title={
              totalSelected > 0
                ? t('hud.fillet.stepDoneTip')
                : t('hud.chamfer.stepReqTip')
            }
          >
            <HudStepBadge step={1} active={totalSelected === 0} done={totalSelected > 0} />
            <HudStepLabelValue
              label="Edges"
              value={totalSelected > 0 ? selectionLabel : null}
              emptyText={selectionLabel}
              isVertical={isVertical}
            />
          </span>
          {totalSelected > 0 ? (
            <button
              type="button"
              aria-label={t('hud.common.clearSelection')}
              title={t('hud.common.clearSelection')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearSelection();
              }}
              style={clearBtn}
            >
              ×
            </button>
          ) : null}
        </span>
      </HudSteps>
    </div>
  );

  const opTabs = [
    { id: 'fillet', label: t('hud.fillet.title'), title: t('hud.chamfer.tabFilletTitle') },
    { id: 'chamfer', label: t('hud.chamfer.title'), title: t('hud.chamfer.tabChamferTitle') },
  ] as const;

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel={t('hud.common.edgeOperationAria')}
          activeId="chamfer"
          onChange={(id) => {
            if (id === 'fillet') switchChamferToFillet();
          }}
          tabs={opTabs}
        />
      )}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {selectionRow}
        </div>
      ) : (
        selectionRow
      )}

      {!vertexOnly && (
        <HudSection title={t('hud.common.type')} divided={isVertical}>
          <HudSegmented connected ariaLabel={t('hud.chamfer.modeAria')}>
            <button
              type="button"
              aria-pressed={mode === 'equal'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setMode('equal')}
              style={adaptiveModeBtnStyle('solid', mode === 'equal', layout, { height: 26 })}
            >
              {t('hud.chamfer.equal')}
            </button>
            <button
              type="button"
              aria-pressed={mode === 'twoDistance'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setMode('twoDistance')}
              style={adaptiveModeBtnStyle('solid', mode === 'twoDistance', layout, { height: 26 })}
            >
              {t('hud.chamfer.twoDistances')}
            </button>
          </HudSegmented>
        </HudSection>
      )}

      <HudField label={effectiveMode === 'equal' ? t('hud.common.distance') : t('hud.common.dist1')} hideLabelInHorizontal>
        <HudPair>
          <label style={adaptiveFieldBoxStyle('solid', hot === 'd1', layout)}>
            <VariableOfferInput
              ref={d1Ref}
              value={distance1.replace(/mm$/i, '')}
              placeholder="0"
              aria-label={effectiveMode === 'equal' ? t('hud.chamfer.distAria') : t('hud.chamfer.dist1Aria')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setHot('d1')}
              onBlur={() => setHot(null)}
              onChange={(event) => setDistance1(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 52, distance1.replace(/mm$/i, ''))}
            />
            <LengthUnitLabel style={unitStyle} />
          </label>
          {effectiveMode === 'twoDistance' ? swapButton : null}
          {!vertexOnly && faceSetbackLimitMm !== null && faceSetbackLimitMm > 0 ? (() => {
            const isAtLimit = baseD1Mm > 0 && Math.abs(baseD1Mm - faceSetbackLimitMm) < 0.015;
            const limitNum = formatLength(faceSetbackLimitMm, displayUnit).replace(/\s*(mm|cm|in)$/i, '');
            return (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setDistance1(String(Math.round(faceSetbackLimitMm * 100) / 100), 'type')}
                title={
                  isAtLimit
                    ? t('hud.chamfer.atFaceLimit', { max: formatLength(faceSetbackLimitMm, displayUnit) })
                    : t('hud.common.clickSnapMax', { max: formatLength(faceSetbackLimitMm, displayUnit) })
                }
                style={{
                  display: 'inline-flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 0,
                  padding: '2px 6px',
                  minHeight: 26,
                  borderRadius: 5,
                  background: isAtLimit ? 'rgba(245, 158, 11, 0.2)' : cssVar('section-bg'),
                  border: isAtLimit
                    ? '1px solid rgba(245, 158, 11, 0.5)'
                    : `1px solid ${cssVar('border-strong')}`,
                  color: isAtLimit ? '#f59e0b' : cssVar('text-muted'),
                  flexShrink: 0,
                  cursor: isAtLimit ? 'default' : 'pointer',
                  lineHeight: 1.05,
                }}
              >
                <span style={{ fontSize: 9.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{limitNum}</span>
                <span style={{ fontSize: 7.5, fontWeight: 700, letterSpacing: '0.06em' }}>{t('hud.common.maxBadge')}</span>
              </button>
            );
          })() : null}
        </HudPair>
      </HudField>

      {effectiveMode === 'twoDistance' ? (
        <HudField label={t('hud.common.dist2')} hideLabelInHorizontal>
          <HudPair>
            <label style={adaptiveFieldBoxStyle('solid', hot === 'd2', layout)}>
              <VariableOfferInput
                ref={d2Ref}
                value={distance2.replace(/mm$/i, '')}
                placeholder="0"
                aria-label={t('hud.chamfer.dist2Aria')}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot('d2')}
                onBlur={() => setHot(null)}
                onChange={(event) => setDistance2(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 52, distance2.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={unitStyle} />
            </label>
            {layout === 'vertical' ? (
              <span aria-hidden="true" style={swapSpacer} />
            ) : null}
          </HudPair>
        </HudField>
      ) : null}

      {!(edgesCount === 0 && vertices.length > 0) && (
        <HudSection title={t('hud.common.corner')} divided={isVertical}>
          <HudSegmented connected ariaLabel={t('hud.chamfer.cornerAria')}>
            {(
              [
                ['patch', t('hud.common.patch')],
                ['mitre', t('hud.common.mitre')],
                ['setback', t('hud.chamfer.blend')],
              ] as const
            ).map(([id, label]) => {
              const disabled =
                (id === 'mitre' && !canMitre) ||
                (id === 'setback' && (effectiveMode === 'twoDistance' || !canSetback));
              return (
                <button
                  key={id}
                  type="button"
                  disabled={disabled}
                  aria-pressed={cornerFlavor === id}
                  title={
                    id === 'patch'
                      ? t('hud.chamfer.cornerPatchTip')
                      : id === 'mitre'
                        ? canMitre
                          ? t('hud.chamfer.cornerMitreTip')
                          : t('hud.fillet.cornerMitreDisabled')
                        : effectiveMode === 'twoDistance'
                          ? t('hud.chamfer.cornerBlendTwoDistDisabled')
                          : canSetback
                            ? t('hud.chamfer.cornerBlendTip')
                            : t('hud.chamfer.cornerBlendDisabled')
                  }
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setCornerFlavor(id)}
                  style={{
                    ...adaptiveModeBtnStyle('solid', cornerFlavor === id, layout, { height: 26 }),
                    opacity: disabled ? 0.38 : 1,
                    cursor: disabled ? 'not-allowed' : 'pointer',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </HudSegmented>
        </HudSection>
      )}

      {!(edgesCount === 0 && vertices.length > 0) && wallInfo.pairCount > 0 && (
        <HudSection title={t('hud.common.wall')} divided={isVertical}>
          <HudSegmented connected ariaLabel={t('hud.chamfer.wallAria')}>
            {concentricWall && (
              <button
                type="button"
                title={
                  concentricWallRef === 'outer'
                    ? t('hud.chamfer.wallSwapOuterTip')
                    : t('hud.chamfer.wallSwapInnerTip')
                }
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => swapConcentricWallRef()}
                style={adaptiveModeBtnStyle('solid', false, layout, { height: 26 })}
              >
                {concentricWallRef === 'outer' ? t('hud.common.outerSwap') : t('hud.common.innerSwap')}
              </button>
            )}
            <button
              type="button"
              aria-pressed={concentricWall}
              title={t('hud.chamfer.wallUniformTip')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setConcentricWall(!concentricWall)}
              style={adaptiveModeBtnStyle('solid', concentricWall, layout, { height: 26 })}
            >
              {t('hud.common.uniform')}
            </button>
          </HudSegmented>
          {concentricWall && layout === 'vertical' && (
            <div
              style={{
                fontSize: 10.5,
                color: cssVar('text-muted'),
                marginTop: -2,
                textAlign: 'right',
                lineHeight: 1.35,
              }}
            >
              {wallInfo.wallThicknessMm !== null && baseD1Mm > 0 && baseD2Mm > 0 ? (
                effectiveMode === 'twoDistance' ? (
                  (() => {
                    const r12 = baseD1Mm / baseD2Mm;
                    const r21 = baseD2Mm / baseD1Mm;
                    const d1Delta = wallInfo.wallThicknessMm * (1 + r12 - Math.hypot(1, r12));
                    const d2Delta = wallInfo.wallThicknessMm * (1 + r21 - Math.hypot(1, r21));
                    if (concentricWallRef === 'outer') {
                      const in1 = baseD1Mm - d1Delta;
                      const in2 = baseD2Mm - d2Delta;
                      return in1 >= 0.05 && in2 >= 0.05 ? (
                        <>
                          {t('hud.chamfer.wallOutIn2d', {
                            out1: formatLength(baseD1Mm, displayUnit),
                            out2: formatLength(baseD2Mm, displayUnit),
                            in1: formatLength(in1, displayUnit),
                            in2: formatLength(in2, displayUnit),
                          })}
                        </>
                      ) : (
                        <>
                          {t('hud.chamfer.wallOutSharp2d', {
                            out1: formatLength(baseD1Mm, displayUnit),
                            out2: formatLength(baseD2Mm, displayUnit),
                          })}
                        </>
                      );
                    }
                    return (
                      <>
                        {t('hud.chamfer.wallOutIn2d', {
                          out1: formatLength(baseD1Mm + d1Delta, displayUnit),
                          out2: formatLength(baseD2Mm + d2Delta, displayUnit),
                          in1: formatLength(baseD1Mm, displayUnit),
                          in2: formatLength(baseD2Mm, displayUnit),
                        })}
                      </>
                    );
                  })()
                ) : concentricWallRef === 'outer' ? (
                  baseD1Mm - kUniform * wallInfo.wallThicknessMm >= 0.05 ? (
                    <>
                      {t('hud.fillet.wallOutIn', {
                        out: formatLength(baseD1Mm, displayUnit),
                        inVal: formatLength(baseD1Mm - kUniform * wallInfo.wallThicknessMm, displayUnit),
                      })}
                    </>
                  ) : (
                    <>{t('hud.fillet.wallOutSharp', { out: formatLength(baseD1Mm, displayUnit) })}</>
                  )
                ) : (
                  <>
                    {t('hud.fillet.wallOutIn', {
                      out: formatLength(baseD1Mm + kUniform * wallInfo.wallThicknessMm, displayUnit),
                      inVal: formatLength(baseD1Mm, displayUnit),
                    })}
                  </>
                )
              ) : wallInfo.wallThicknessMm !== null ? (
                <>
                  {wallInfo.pairCount === 1
                    ? t('hud.common.wallPairsSingle', {
                        thickness: formatLength(wallInfo.wallThicknessMm, displayUnit),
                        count: wallInfo.pairCount,
                      })
                    : t('hud.common.wallPairsPlural', {
                        thickness: formatLength(wallInfo.wallThicknessMm, displayUnit),
                        count: wallInfo.pairCount,
                      })}
                </>
              ) : (
                <>
                  {t('hud.common.wallPairsRange', {
                    count: wallInfo.pairCount,
                    min: formatLength(wallInfo.minWallThicknessMm ?? 0, displayUnit),
                    max: formatLength(wallInfo.maxWallThicknessMm ?? 0, displayUnit),
                  })}
                </>
              )}
            </div>
          )}
        </HudSection>
      )}

      {!(edgesCount === 0 && vertices.length > 0) && (
        <HudCheckbox
          checked={tangentChain}
          onChange={setTangentChain}
          label={t('hud.common.tangentChain')}
          title={t('hud.fillet.tangentChainTip')}
        />
      )}

      {edgesCount === 0 && vertices.length === 1 && (
        <VertexSetbacksHud
          vertex={vertices[0]!}
          baseValueMm={baseD1Mm}
          snapEnabled={snapEnabled}
          onToggleSnap={toggleVertexSnap}
          onChangeDistances={(dists) => setVertexEdgeDistances(0, dists)}
        />
      )}

      {chamferAngleLabel && !(edgesCount === 0 && vertices.length > 0) ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            fontSize: 11,
            color: cssVar('text-muted'),
            padding: '0 2px',
          }}
        >
          <span>{t('hud.chamfer.anglePrefix')} <strong style={{ color: cssVar('text'), fontVariantNumeric: 'tabular-nums' }}>{chamferAngleLabel}</strong></span>
          {overhangWarn ? (
            <span
              role="status"
              title={t('hud.chamfer.overhangTitle', { maxDeg: overhangWarn.maxDeg, limitDeg: overhangWarn.limitDeg })}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '1px 6px',
                borderRadius: 999,
                border: '1px solid rgba(245, 158, 11, 0.6)',
                background: 'rgba(245, 158, 11, 0.16)',
                color: '#fbbf24',
                fontSize: 10.5,
                fontWeight: 600,
                whiteSpace: 'nowrap',
              }}
            >
              <AlertTriangle size={11} />
              <span>{t('hud.common.overhangShort', { deg: overhangWarn.maxDeg })}</span>
            </span>
          ) : null}
        </div>
      ) : null}

      <HudActions>
        <button
          type="submit"
          disabled={totalSelected === 0}
          style={{ ...hudCommitBtnStyle('solid', totalSelected === 0), height: 26, padding: '0 11px' }}
          title={totalSelected === 0 ? t('hud.fillet.selectFirst') : t('hud.chamfer.applyEnter')}
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const clearBtn: React.CSSProperties = {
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

const swapBtn: React.CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  cursor: 'pointer',
  outline: 'none',
};

const swapSpacer: React.CSSProperties = {
  width: 28,
  height: 28,
  flexShrink: 0,
};

const unitStyle: React.CSSProperties = hudUnitStyle;
