import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import {
  type ConcentricWallInfo,
  detectConcentricWallPairs,
  estimateEdgeFaceSetbackLimitMm,
  estimateTwoDistanceFaceLimitsMm,
  filletCornerAvailability,
} from '../solid/filletGizmo';
import { useFilletStore } from '../solid/filletSession';
import type {
  ConcentricWallRef,
  FilletContinuity,
  FilletCornerFlavor,
  FilletType,
  VertexTargetRef,
} from '../solid/fillet';
import { switchFilletToChamfer } from '../solid/filletChamferSwitch';
import { VertexSetbacksHud } from './VertexSetbacksHud';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudField,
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
import { formatLength } from '../core/expressions/units';
import { useDisplayLengthUnit } from './UnitLabel';
import { useToolDockStore } from './toolDockStore';
import { useT } from '../i18n';

export function FilletHud() {
  const active = useFilletStore((s) => s.active);
  if (!active) return null;
  return <FilletHudInner />;
}

function FilletHudInner() {
  const t = useT();
  const active = useFilletStore((s) => s.active);
  const radius = useFilletStore((s) => s.radius);
  const filletType = useFilletStore((s) => s.filletType);
  const radiusEnd = useFilletStore((s) => s.radiusEnd);
  const continuity = useFilletStore((s) => s.continuity);
  const cornerFlavor = useFilletStore((s) => s.cornerFlavor);
  const concentricWall = useFilletStore((s) => s.concentricWall);
  const concentricWallRef = useFilletStore((s) => s.concentricWallRef);
  const edges = useFilletStore((s) => s.edges);
  const vertices = useFilletStore((s) => s.vertices);
  const error = useFilletStore((s) => s.error);
  const limitWarning = useFilletStore((s) => s.limitWarning);
  const maxRadiusMm = useFilletStore((s) => s.maxRadiusMm);
  const atMaxLimit = useFilletStore((s) => s.atMaxLimit);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const solids = useKernelStore((s) => s.solids);
  const { canMitre, canSetback } = useMemo(() => filletCornerAvailability(edges, solids), [edges, solids]);
  const wallInfo = useMemo(() => detectConcentricWallPairs(edges, solids), [edges, solids]);
  const faceSetbackLimitMm = useMemo(
    () => (edges.length > 0 ? estimateEdgeFaceSetbackLimitMm(edges, solids) : null),
    [edges, solids],
  );
  const twoDistLimits = useMemo(
    () =>
      edges.length > 0 && filletType === 'twoDistances'
        ? estimateTwoDistanceFaceLimitsMm(edges, solids)
        : { limitA: null, limitB: null },
    [edges, solids, filletType],
  );
  const setRadius = useFilletStore((s) => s.setRadius);
  const setFilletType = useFilletStore((s) => s.setFilletType);
  const setRadiusEnd = useFilletStore((s) => s.setRadiusEnd);
  const setContinuity = useFilletStore((s) => s.setContinuity);
  const setCornerFlavor = useFilletStore((s) => s.setCornerFlavor);
  const setConcentricWall = useFilletStore((s) => s.setConcentricWall);
  const swapConcentricWallRef = useFilletStore((s) => s.swapConcentricWallRef);
  const setVertexEdgeDistances = useFilletStore((s) => s.setVertexEdgeDistances);
  const vertexSnapEnabled = useFilletStore((s) => s.vertexSnapEnabled);
  const toggleVertexSnap = useFilletStore((s) => s.toggleVertexSnap);
  const commit = useFilletStore((s) => s.commit);
  const close = useFilletStore((s) => s.close);
  const shownError = error || limitWarning || previewError;
  const isVertexMode = vertices.length > 0 && edges.length === 0;

  const radiusRef = useRef<HTMLInputElement>(null);
  const radiusEndRef = useRef<HTMLInputElement>(null);
  const radiusTyped = useFilletStore((s) => s.radiusTyped);
  const [radiusHot, setRadiusHot] = useState(false);

  useEffect(() => {
    if (!active) return;
    useToolDockStore.getState().clearToolSize('fillet');
    const unbindStart = bindDraggedInput('fillet-radius', () => radiusRef.current);
    const unbindEnd = bindDraggedInput('fillet-radius-end', () => radiusEndRef.current);
    return () => {
      unbindStart();
      unbindEnd();
    };
  }, [active]);

  useEffect(() => {
    if (!active || solids.length === 0) return;
    if (cornerFlavor === 'mitre' && !canMitre) setCornerFlavor('patch');
    else if (cornerFlavor === 'setback' && !canSetback) setCornerFlavor('patch');
  }, [active, solids.length, cornerFlavor, canMitre, canSetback, setCornerFlavor]);

  useEffect(() => {
    if (!active || solids.length === 0) return;
    if (concentricWall && wallInfo.pairCount === 0) setConcentricWall(false);
  }, [active, solids.length, concentricWall, wallInfo.pairCount, setConcentricWall]);

  useLayoutEffect(() => {
    const hasSelection = edges.length > 0 || vertices.length > 0;
    if (!active || radiusTyped || !hasSelection) return;
    autoFocusSelect(radiusRef.current);
  }, [active, radius, radiusTyped, edges.length, vertices.length]);

  const opTabs = [
    { id: 'fillet', label: t('hud.fillet.title'), title: t('hud.fillet.tabFilletTitle') },
    { id: 'chamfer', label: t('hud.chamfer.title'), title: t('hud.fillet.tabChamferTitle') },
  ] as const;

  return (
    <ToolHudShell
      category="solid"
      toolId="fillet"
      title={isVertexMode ? t('hud.fillet.titleVertex') : t('hud.fillet.title')}
      verticalWidth={268}
      autoHeight
      phoneHeaderSlot={
        <HudTabs
          ariaLabel={t('hud.common.edgeOperationAria')}
          activeId="fillet"
          onChange={(id) => {
            if (id === 'chamfer') switchFilletToChamfer();
          }}
          tabs={opTabs}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.fillet.cancel')}
      error={shownError}
    >
      <FilletHudBody
        edgesCount={edges.length}
        vertices={vertices}
        radius={radius}
        filletType={filletType}
        radiusEnd={radiusEnd}
        continuity={continuity}
        cornerFlavor={cornerFlavor}
        concentricWall={concentricWall}
        concentricWallRef={concentricWallRef}
        wallInfo={wallInfo}
        canMitre={canMitre}
        canSetback={canSetback}
        maxRadiusMm={maxRadiusMm}
        faceSetbackLimitMm={faceSetbackLimitMm}
        twoDistLimits={twoDistLimits}
        atMaxLimit={atMaxLimit}
        radiusHot={radiusHot}
        radiusRef={radiusRef}
        radiusEndRef={radiusEndRef}
        snapEnabled={vertexSnapEnabled}
        setRadiusHot={setRadiusHot}
        setRadius={setRadius}
        setFilletType={setFilletType}
        setRadiusEnd={setRadiusEnd}
        setContinuity={setContinuity}
        setCornerFlavor={setCornerFlavor}
        setConcentricWall={setConcentricWall}
        swapConcentricWallRef={swapConcentricWallRef}
        setVertexEdgeDistances={setVertexEdgeDistances}
        toggleVertexSnap={toggleVertexSnap}
      />
    </ToolHudShell>
  );
}

function FilletHudBody({
  edgesCount,
  vertices,
  radius,
  filletType,
  radiusEnd,
  continuity,
  cornerFlavor,
  concentricWall,
  concentricWallRef,
  wallInfo,
  canMitre,
  canSetback,
  maxRadiusMm,
  faceSetbackLimitMm,
  twoDistLimits,
  atMaxLimit,
  radiusHot,
  radiusRef,
  radiusEndRef,
  snapEnabled,
  setRadiusHot,
  setRadius,
  setFilletType,
  setRadiusEnd,
  setContinuity,
  setCornerFlavor,
  setConcentricWall,
  swapConcentricWallRef,
  setVertexEdgeDistances,
  toggleVertexSnap,
}: {
  edgesCount: number;
  vertices: VertexTargetRef[];
  radius: string;
  filletType: FilletType;
  radiusEnd: string;
  continuity: FilletContinuity;
  cornerFlavor: FilletCornerFlavor;
  concentricWall: boolean;
  concentricWallRef: ConcentricWallRef;
  wallInfo: ConcentricWallInfo;
  canMitre: boolean;
  canSetback: boolean;
  maxRadiusMm: number | null;
  faceSetbackLimitMm: number | null;
  twoDistLimits: { limitA: number | null; limitB: number | null };
  atMaxLimit: boolean;
  radiusHot: boolean;
  radiusRef: React.RefObject<HTMLInputElement | null>;
  radiusEndRef: React.RefObject<HTMLInputElement | null>;
  snapEnabled: boolean;
  setRadiusHot: (hot: boolean) => void;
  setRadius: (value: string, source: 'type' | 'drag') => void;
  setFilletType: (filletType: FilletType) => void;
  setRadiusEnd: (value: string, source?: 'type' | 'drag') => void;
  setContinuity: (continuity: FilletContinuity) => void;
  setCornerFlavor: (cornerFlavor: FilletCornerFlavor) => void;
  setConcentricWall: (on: boolean) => void;
  swapConcentricWallRef: () => void;
  setVertexEdgeDistances: (index: number, distances: number[] | undefined) => void;
  toggleVertexSnap: () => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const tangentChain = useFilletStore((s) => s.tangentChain);
  const setTangentChain = useFilletStore((s) => s.setTangentChain);
  const fullness = useFilletStore((s) => s.fullness);
  const setFullness = useFilletStore((s) => s.setFullness);
  const skew = useFilletStore((s) => s.skew);
  const setSkew = useFilletStore((s) => s.setSkew);
  const distance2 = useFilletStore((s) => s.distance2);
  const setDistance2 = useFilletStore((s) => s.setDistance2);
  const swapped = useFilletStore((s) => s.swapped);
  const swapDistances = useFilletStore((s) => s.swapDistances);
  const printFlip = useFilletStore((s) => s.printFlip);
  const togglePrintFlip = useFilletStore((s) => s.togglePrintFlip);
  const printAngle = useFilletStore((s) => s.printAngle);
  const setPrintAngle = useFilletStore((s) => s.setPrintAngle);
  const clearEdges = useFilletStore((s) => s.clearEdges);
  const clearVertices = useFilletStore((s) => s.clearVertices);
  const displayUnit = useDisplayLengthUnit();
  const [radiusEndHot, setRadiusEndHot] = useState(false);
  const isVertexMode = vertices.length > 0 && edgesCount === 0;
  const verticesCount = vertices.length;
  const parseInputMm = (raw: string): number => {
    const parsed = Number.parseFloat(raw.replace(/(mm|cm|in)$/i, '').trim());
    const scale = /mm$/i.test(raw.trim())
      ? 1
      : /cm$/i.test(raw.trim())
        ? 10
        : /in$/i.test(raw.trim())
          ? 25.4
          : displayUnit === 'cm'
            ? 10
            : displayUnit === 'in'
              ? 25.4
              : 1;
    return Number.isFinite(parsed) && parsed > 0 ? parsed * scale : 0;
  };
  const baseRadiusMm = parseInputMm(radius);
  const baseDistance2Mm = parseInputMm(distance2);
  const twoDistLimit1Mm = swapped ? twoDistLimits.limitB : twoDistLimits.limitA;
  const twoDistLimit2Mm = swapped ? twoDistLimits.limitA : twoDistLimits.limitB;
  const totalSelected = edgesCount + verticesCount;
  const edgeText = edgesCount === 1 ? t('hud.fillet.edgeOne', { count: edgesCount }) : t('hud.fillet.edgeMany', { count: edgesCount });
  const cornerText = verticesCount === 1 ? t('hud.fillet.cornerOne', { count: verticesCount }) : t('hud.fillet.cornerMany', { count: verticesCount });
  const selectionLabel =
    totalSelected === 0
      ? t('hud.fillet.selectEdgesOrCorners')
      : atMaxLimit && maxRadiusMm && maxRadiusMm > 0
        ? t('hud.fillet.maxPrefix', { max: formatLength(maxRadiusMm, displayUnit) })
        : edgesCount > 0 && verticesCount > 0
          ? `${edgeText}, ${cornerText}`
          : verticesCount > 0
            ? cornerText
            : edgeText;

  const selectionRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={t('hud.fillet.selectionStepAria')}>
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
                : t('hud.fillet.stepReqTip')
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
              aria-label={t('hud.fillet.clearEdgesAria')}
              title={t('hud.common.clearSelection')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearEdges();
                clearVertices();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          ) : null}
        </span>
      </HudSteps>
    </div>
  );

  const opTabs = [
    { id: 'fillet', label: t('hud.fillet.title'), title: t('hud.fillet.tabFilletTitle') },
    { id: 'chamfer', label: t('hud.chamfer.title'), title: t('hud.fillet.tabChamferTitle') },
  ] as const;

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel={t('hud.common.edgeOperationAria')}
          activeId="fillet"
          onChange={(id) => {
            if (id === 'chamfer') switchFilletToChamfer();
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

      {!isVertexMode && (
        <HudSection title={t('hud.common.type')} divided={isVertical}>
          <HudSegmented connected ariaLabel={t('hud.fillet.typeAria')}>
            {(
              [
                ['constant', t('hud.fillet.typeConstant'), t('hud.fillet.typeConstantTip')],
                ['twoDistances', t('hud.fillet.typeTwoDist'), t('hud.fillet.typeTwoDistTip')],
                ['chordLength', t('hud.fillet.typeChord'), t('hud.fillet.typeChordTip')],
                ['variable', t('hud.fillet.typeVariable'), t('hud.fillet.typeVariableTip')],
              ] as const
            ).map(([id, label, tooltip]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filletType === id}
                title={tooltip}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setFilletType(id)}
                style={{
                  ...adaptiveModeBtnStyle('solid', filletType === id, layout, {
                    height: 26,
                    padding: isVertical ? '0 4px' : isPhoneHorizontal ? '0 5px' : '0 7px',
                    fontSize: isVertical || isPhoneHorizontal ? 10.5 : 11.5,
                  }),
                  whiteSpace: 'nowrap',
                }}
              >
                {label}
              </button>
            ))}
          </HudSegmented>
        </HudSection>
      )}

      <HudField
        label={
          filletType === 'twoDistances'
            ? t('hud.common.dist1')
            : filletType === 'chordLength'
              ? t('hud.fillet.typeChord')
              : filletType === 'variable'
                ? t('hud.fillet.startR')
                : concentricWall && wallInfo.pairCount > 0
                  ? concentricWallRef === 'inner'
                    ? t('hud.fillet.innerR')
                    : t('hud.fillet.outerR')
                  : t('hud.common.radius')
        }
        hideLabelInHorizontal
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: layout === 'vertical' ? '1 1 auto' : '0 0 auto' }}>
          <label style={{ ...adaptiveFieldBoxStyle('solid', radiusHot, layout), flex: '1 1 auto', minWidth: 0 }}>
            <VariableOfferInput
              ref={radiusRef}
              value={radius.replace(/mm$/i, '')}
              placeholder="0"
              aria-label={filletType === 'chordLength' ? t('hud.fillet.chordAria') : t('hud.fillet.radiusAria')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setRadiusHot(true)}
              onBlur={() => setRadiusHot(false)}
              onChange={(event) => setRadius(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 52, radius.replace(/mm$/i, ''))}
            />
            <span style={{ ...unitStyle, flexShrink: 0 }}>
              {displayUnit} {filletType === 'chordLength' ? 'C' : filletType === 'twoDistances' ? 'D1' : 'R'}
            </span>
          </label>
          {(() => {
            if (isVertexMode) return null;
            const limitMm =
              filletType === 'twoDistances'
                ? twoDistLimit1Mm !== null && twoDistLimit1Mm > 0
                  ? twoDistLimit1Mm
                  : null
                : maxRadiusMm !== null && maxRadiusMm > 0
                  ? maxRadiusMm
                  : faceSetbackLimitMm !== null && faceSetbackLimitMm > 0
                    ? faceSetbackLimitMm
                    : null;
            const atLimitFlag = filletType === 'twoDistances' ? false : atMaxLimit;
            if (limitMm === null && !atLimitFlag) return null;
            const isAtLimit =
              atLimitFlag || (limitMm !== null && baseRadiusMm > 0 && Math.abs(baseRadiusMm - limitMm) < 0.015);
            const limitNum = limitMm !== null ? formatLength(limitMm, displayUnit).replace(/\s*(mm|cm|in)$/i, '') : null;
            return (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (limitMm !== null && limitMm > 0) {
                    setRadius(String(Math.round(limitMm * 100) / 100), 'type');
                  }
                }}
                title={
                  limitMm !== null
                    ? isAtLimit
                      ? filletType === 'twoDistances'
                        ? t('hud.fillet.atMaxDist1', { max: formatLength(limitMm, displayUnit) })
                        : t('hud.fillet.atMaxRadius', { max: formatLength(limitMm, displayUnit) })
                      : t('hud.common.clickSnapMax', { max: formatLength(limitMm, displayUnit) })
                    : t('hud.fillet.atMaxRadiusPlain')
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
                  cursor: limitMm !== null && !isAtLimit ? 'pointer' : 'default',
                  lineHeight: 1.05,
                }}
              >
                {limitNum ? (
                  <span style={{ fontSize: 9.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{limitNum}</span>
                ) : null}
                <span style={{ fontSize: 7.5, fontWeight: 700, letterSpacing: '0.06em' }}>{t('hud.common.maxBadge')}</span>
              </button>
            );
          })()}
        </div>
      </HudField>

      {!isVertexMode && filletType === 'twoDistances' && (
        <>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-start',
              margin: layout === 'vertical' ? '-4px 0' : 0,
              width: layout === 'vertical' ? '100%' : 'auto',
            }}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => swapDistances()}
              title={t('hud.fillet.swapDistTip')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                height: 20,
                padding: '0 6px',
                borderRadius: 4,
                border: `1px solid ${cssVar('border-strong')}`,
                background: cssVar('section-bg'),
                color: cssVar('text-muted'),
                fontSize: 10.5,
                fontWeight: 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              <span aria-hidden="true" style={{ fontSize: 11, lineHeight: 1 }}>⇅</span>
              {t('hud.common.swap')}
            </button>
          </div>
          <HudField label={t('hud.common.dist2')} hideLabelInHorizontal>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: layout === 'vertical' ? '1 1 auto' : '0 0 auto' }}>
              <label style={{ ...adaptiveFieldBoxStyle('solid', radiusEndHot, layout), flex: '1 1 auto', minWidth: 0 }}>
                <VariableOfferInput
                  ref={radiusEndRef}
                  value={distance2.replace(/mm$/i, '')}
                  placeholder="2"
                  aria-label={t('hud.fillet.dist2Aria')}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => setRadiusEndHot(true)}
                  onBlur={() => setRadiusEndHot(false)}
                  onChange={(event) => setDistance2(event.target.value, 'type')}
                  style={adaptiveInputStyle(layout, 52, distance2.replace(/mm$/i, ''))}
                />
                <span style={{ ...unitStyle, flexShrink: 0 }}>{displayUnit} D2</span>
              </label>
              {(() => {
                const limitMm = twoDistLimit2Mm !== null && twoDistLimit2Mm > 0 ? twoDistLimit2Mm : null;
                if (limitMm === null) return null;
                const isAtLimit = baseDistance2Mm > 0 && Math.abs(baseDistance2Mm - limitMm) < 0.015;
                const limitNum = formatLength(limitMm, displayUnit).replace(/\s*(mm|cm|in)$/i, '');
                return (
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setDistance2(String(Math.round(limitMm * 100) / 100), 'type');
                    }}
                    title={
                      isAtLimit
                        ? t('hud.fillet.atMaxDist2', { max: formatLength(limitMm, displayUnit) })
                        : t('hud.common.clickSnapMax', { max: formatLength(limitMm, displayUnit) })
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
                      cursor: !isAtLimit ? 'pointer' : 'default',
                      lineHeight: 1.05,
                    }}
                  >
                    <span style={{ fontSize: 9.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{limitNum}</span>
                    <span style={{ fontSize: 7.5, fontWeight: 700, letterSpacing: '0.06em' }}>{t('hud.common.maxBadge')}</span>
                  </button>
                );
              })()}
            </div>
          </HudField>
        </>
      )}

      {!isVertexMode && filletType === 'variable' && (
        <HudField label={t('hud.fillet.endR')} hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', radiusEndHot, layout)}>
            <VariableOfferInput
              ref={radiusEndRef}
              value={radiusEnd.replace(/mm$/i, '')}
              placeholder="2"
              aria-label={t('hud.fillet.endRadiusAria')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setRadiusEndHot(true)}
              onBlur={() => setRadiusEndHot(false)}
              onChange={(event) => setRadiusEnd(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 52, radiusEnd.replace(/mm$/i, ''))}
            />
            <span style={unitStyle}>{displayUnit} R2</span>
          </label>
        </HudField>
      )}

      {!isVertexMode && (
        <>
          <HudSection title={t('hud.fillet.profile')} divided={isVertical}>
            <HudSegmented connected ariaLabel={t('hud.fillet.profileAria')}>
              {(
                [
                  ['circular', t('hud.fillet.profileCirc')],
                  ['G2', 'G2'],
                  ['G3', 'G3'],
                  ['print', t('hud.fillet.profilePrintable')],
                  ['custom', t('hud.fillet.profileCustom')],
                ] as const
              ).map(([id, label]) => {
                const disabled = filletType === 'variable' && id !== 'circular';
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={continuity === id}
                    title={
                      disabled
                        ? t('hud.fillet.profileVarOnlyTip')
                        : id === 'circular'
                          ? t('hud.fillet.profileCircTip')
                          : id === 'G2'
                            ? t('hud.fillet.profileG2Tip')
                            : id === 'G3'
                              ? t('hud.fillet.profileG3Tip')
                              : id === 'print'
                                ? t('hud.fillet.profilePrintTip')
                                : t('hud.fillet.profileCustomTip')
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setContinuity(id)}
                    style={{
                      ...adaptiveModeBtnStyle('solid', continuity === id, layout, {
                        height: 26,
                        padding: isPhoneHorizontal ? '0 6px' : '0 7px',
                        fontSize: isPhoneHorizontal ? 11 : 11.5,
                      }),
                      whiteSpace: 'nowrap',
                      opacity: disabled ? 0.4 : 1,
                      cursor: disabled ? 'default' : 'pointer',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </HudSegmented>
          </HudSection>

          {continuity === 'print' && filletType !== 'variable' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                width: layout === 'vertical' ? '100%' : 'auto',
              }}
            >
              <button
                type="button"
                aria-pressed={printFlip}
                title={t('hud.fillet.printFlipTip')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => togglePrintFlip()}
                style={{
                  ...adaptiveModeBtnStyle('solid', printFlip, layout),
                  padding: '0 10px',
                  fontSize: layout === 'vertical' ? 11.5 : undefined,
                  whiteSpace: 'nowrap',
                  flex: '0 0 auto',
                }}
              >
                {t('hud.common.flip')}
              </button>
              <label
                style={{
                  ...adaptiveFieldBoxStyle('solid', false, layout),
                  width: 'auto',
                  flex: '0 0 auto',
                  gap: 2,
                }}
                title={t('hud.fillet.printAngleTitle')}
              >
                <span style={{ fontSize: 10.5, color: cssVar('text-muted'), paddingLeft: 4 }}>{t('hud.common.angle')}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={printAngle}
                  aria-label={t('hud.fillet.printAngleAria')}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) setPrintAngle(v);
                  }}
                  style={{
                    ...adaptiveInputStyle(layout, 28, String(printAngle)),
                    width: 30,
                    textAlign: 'right',
                    paddingRight: 0,
                  }}
                />
                <span style={unitStyle}>°</span>
                <span style={angleStepperWrapStyle}>
                  <button
                    type="button"
                    aria-label={t('hud.fillet.incAngleAria')}
                    title={t('hud.fillet.incAngleTitle')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => setPrintAngle(printAngle + (e.shiftKey ? 5 : 1))}
                    style={angleStepperBtnStyle}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    aria-label={t('hud.fillet.decAngleAria')}
                    title={t('hud.fillet.decAngleTitle')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => setPrintAngle(printAngle - (e.shiftKey ? 5 : 1))}
                    style={angleStepperBtnStyle}
                  >
                    ▼
                  </button>
                </span>
              </label>
            </div>
          )}

          {continuity === 'custom' && filletType !== 'variable' && (
            <>
              <HudField label={t('hud.fillet.weight')} hideLabelInHorizontal>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    width: layout === 'vertical' ? '100%' : 168,
                    minWidth: 132,
                  }}
                >
                  <input
                    type="range"
                    min={0.25}
                    max={1.65}
                    step={0.05}
                    value={Math.min(1.65, fullness)}
                    aria-label={t('hud.fillet.weightAria')}
                    title={t('hud.fillet.weightTitle')}
                    onChange={(e) => setFullness(Number(e.target.value))}
                    style={{
                      flex: 1,
                      minWidth: 70,
                      margin: 0,
                      cursor: 'pointer',
                      accentColor: cssVar('accent'),
                    }}
                  />
                  <span
                    onDoubleClick={() => setFullness(1.0)}
                    title={t('hud.fillet.weightResetDbl')}
                    style={{
                      fontSize: 11,
                      fontVariantNumeric: 'tabular-nums',
                      color: Math.abs(fullness - 1.0) > 1e-3 ? cssVar('text') : cssVar('text-muted'),
                      width: 32,
                      textAlign: 'right',
                      cursor: 'pointer',
                      userSelect: 'none',
                      flexShrink: 0,
                    }}
                  >
                    {fullness.toFixed(2)}
                  </span>
                  <button
                    type="button"
                    disabled={Math.abs(fullness - 1.0) < 1e-3}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setFullness(1.0)}
                    title={t('hud.fillet.weightResetTitle')}
                    aria-label={t('hud.fillet.weightResetAria')}
                    style={{
                      width: 22,
                      height: 22,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 11,
                      fontWeight: 600,
                      lineHeight: 1,
                      padding: 0,
                      borderRadius: 4,
                      background: Math.abs(fullness - 1.0) > 1e-3 ? cssVar('section-bg') : 'transparent',
                      border: `1px solid ${Math.abs(fullness - 1.0) > 1e-3 ? cssVar('border-strong') : cssVar('border')}`,
                      color: Math.abs(fullness - 1.0) > 1e-3 ? cssVar('text') : cssVar('text-muted'),
                      opacity: Math.abs(fullness - 1.0) > 1e-3 ? 1 : 0.4,
                      cursor: Math.abs(fullness - 1.0) > 1e-3 ? 'pointer' : 'default',
                      flexShrink: 0,
                    }}
                  >
                    ↺
                  </button>
                </div>
              </HudField>

              <HudField label={t('hud.fillet.skew')} hideLabelInHorizontal>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    width: layout === 'vertical' ? '100%' : 168,
                    minWidth: 132,
                  }}
                >
                  <input
                    type="range"
                    min={-0.85}
                    max={0.85}
                    step={0.02}
                    value={skew}
                    aria-label={t('hud.fillet.skewAria')}
                    title={t('hud.fillet.skewTitle')}
                    onChange={(e) => setSkew(Number(e.target.value))}
                    style={{
                      flex: 1,
                      minWidth: 70,
                      margin: 0,
                      cursor: 'pointer',
                      accentColor: cssVar('accent'),
                    }}
                  />
                  <span
                    onDoubleClick={() => setSkew(0)}
                    title={t('hud.fillet.skewResetTitle')}
                    style={{
                      fontSize: 11,
                      fontVariantNumeric: 'tabular-nums',
                      color: Math.abs(skew) > 1e-3 ? cssVar('text') : cssVar('text-muted'),
                      width: 32,
                      textAlign: 'right',
                      cursor: 'pointer',
                      userSelect: 'none',
                      flexShrink: 0,
                    }}
                  >
                    {skew > 0 ? `+${Math.round(skew * 100)}` : `${Math.round(skew * 100)}`}
                  </span>
                  <button
                    type="button"
                    disabled={Math.abs(skew) < 1e-3}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setSkew(0)}
                    title={t('hud.fillet.skewResetTitle')}
                    aria-label={t('hud.fillet.skewResetAria')}
                    style={{
                      width: 22,
                      height: 22,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 11,
                      fontWeight: 600,
                      lineHeight: 1,
                      padding: 0,
                      borderRadius: 4,
                      background: Math.abs(skew) > 1e-3 ? cssVar('section-bg') : 'transparent',
                      border: `1px solid ${Math.abs(skew) > 1e-3 ? cssVar('border-strong') : cssVar('border')}`,
                      color: Math.abs(skew) > 1e-3 ? cssVar('text') : cssVar('text-muted'),
                      opacity: Math.abs(skew) > 1e-3 ? 1 : 0.4,
                      cursor: Math.abs(skew) > 1e-3 ? 'pointer' : 'default',
                      flexShrink: 0,
                    }}
                  >
                    ↺
                  </button>
                </div>
              </HudField>
            </>
          )}

          <HudSection title={t('hud.common.corner')} divided={isVertical}>
            <HudSegmented connected ariaLabel={t('hud.fillet.cornerAria')}>
              {(
                [
                  ['patch', t('hud.common.patch')],
                  ['mitre', t('hud.common.mitre')],
                  ['setback', t('hud.fillet.setback')],
                ] as const
              ).map(([id, label]) => {
                const disabled =
                  (id === 'mitre' && !canMitre) ||
                  (id === 'setback' && (filletType === 'variable' || !canSetback));
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={cornerFlavor === id}
                    title={
                      id === 'patch'
                        ? t('hud.fillet.cornerPatchTip')
                        : id === 'mitre'
                          ? canMitre
                            ? t('hud.fillet.cornerMitreTip')
                            : t('hud.fillet.cornerMitreDisabled')
                          : filletType === 'variable'
                            ? t('hud.fillet.cornerSetbackVarDisabled')
                            : canSetback
                              ? t('hud.fillet.cornerSetbackTip')
                              : t('hud.fillet.cornerSetbackDisabled')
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

          {filletType === 'constant' && wallInfo.pairCount > 0 && (
            <HudSection title={t('hud.common.wall')} divided={isVertical}>
              <HudSegmented connected ariaLabel={t('hud.fillet.wallAria')}>
                {concentricWall && (
                  <button
                    type="button"
                    title={
                      concentricWallRef === 'outer'
                        ? t('hud.fillet.wallSwapOuterTip')
                        : t('hud.fillet.wallSwapInnerTip')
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
                  title={t('hud.fillet.wallUniformTip')}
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
                  {wallInfo.wallThicknessMm !== null && baseRadiusMm > 0 ? (
                    concentricWallRef === 'outer' ? (
                      baseRadiusMm - wallInfo.wallThicknessMm >= 0.05 ? (
                        <>
                          {t('hud.fillet.wallOutIn', {
                            out: formatLength(baseRadiusMm, displayUnit),
                            inVal: formatLength(baseRadiusMm - wallInfo.wallThicknessMm, displayUnit),
                          })}
                        </>
                      ) : (
                        <>{t('hud.fillet.wallOutSharp', { out: formatLength(baseRadiusMm, displayUnit) })}</>
                      )
                    ) : (
                      <>
                        {t('hud.fillet.wallOutIn', {
                          out: formatLength(baseRadiusMm + wallInfo.wallThicknessMm, displayUnit),
                          inVal: formatLength(baseRadiusMm, displayUnit),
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

          <HudCheckbox
            checked={tangentChain}
            onChange={setTangentChain}
            label={t('hud.common.tangentChain')}
            title={t('hud.fillet.tangentChainTip')}
          />
        </>
      )}

      {edgesCount === 0 && vertices.length === 1 && (
        <VertexSetbacksHud
          vertex={vertices[0]!}
          baseValueMm={baseRadiusMm}
          snapEnabled={snapEnabled}
          onToggleSnap={toggleVertexSnap}
          onChangeDistances={(dists) => setVertexEdgeDistances(0, dists)}
        />
      )}

      <HudActions>
        <button
          type="submit"
          disabled={totalSelected === 0}
          style={{ ...hudCommitBtnStyle('solid', totalSelected === 0), height: 26, padding: '0 11px' }}
          title={totalSelected === 0 ? t('hud.fillet.selectFirst') : t('hud.fillet.applyEnter')}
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

const unitStyle: React.CSSProperties = hudUnitStyle;

const angleStepperWrapStyle: React.CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  marginLeft: 2,
  lineHeight: 1,
};

const angleStepperBtnStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 7,
  lineHeight: '8px',
  padding: '1px 3px',
  cursor: 'pointer',
};
