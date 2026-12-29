import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, userLengthMm } from '../core/expressions/parameters';
import { formatLengthNumber } from '../core/expressions/units';
import { useKernelStore } from '../kernel/client';
import { computeOverhangOverlay, useOverhangStore } from '../print/overhangAnalysis';
import {
  checkLiveExtrudeBedFit,
  checkSolidBedFit,
  formatCountRatio,
  isAlignedWithPrintUp,
  layersToMm,
  resolveToolPrintContext,
  snapMmToLayerHeight,
  type BedFitCheck,
} from '../print/printToolMath';
import { BedOverflowBanner } from './BedOverflowBanner';
import { documentLoops } from '../sketch/loops';
import { regionKeysOf, useSelectionStore } from '../session/selection';
import { computeFacePinchLimit } from '../solid/facePinchLimit';
import { effectiveFaceBinding, isOpposingThinWallPair, type FaceOffsetType, type FacePullMode, useExtrudeStore } from '../solid/session';
import { ExtrudeOperation, ExtrudeSpan } from '../solid/span';
import { frameVectors } from '../viewport/planes';
import { bindDraggedInput, autoFocusSelect } from './dragInput';
import { cssVar } from './theme';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudSteps,
  HudTabs,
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
import { VariableOfferInput } from './VariableOfferInput';
import { hudAccent, hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { LengthUnitLabel, useDisplayLengthUnit } from './UnitLabel';
import { useT } from '../i18n';

/**
 * Extrude HUD bar.
 * Join, Cut, or New body. 1 Side, Symmetric, or 2 Sides.
 * The distance is signed: negative goes opposite the plane normal.
 */
export function ExtrudeHud() {
  const t = useT();
  const active = useExtrudeStore((s) => s.active);
  const distance = useExtrudeStore((s) => s.distance);
  const distanceTyped = useExtrudeStore((s) => s.distanceTyped);
  const distance2 = useExtrudeStore((s) => s.distance2);
  const taper = useExtrudeStore((s) => s.taper);
  const taper2 = useExtrudeStore((s) => s.taper2);
  const span = useExtrudeStore((s) => s.span);
  const operation = useExtrudeStore((s) => s.operation);
  const meshMode = useExtrudeStore((s) => s.meshMode);
  const layerSnap = useExtrudeStore((s) => s.layerSnap);
  const error = useExtrudeStore((s) => s.error);
  const setDistance = useExtrudeStore((s) => s.setDistance);
  const setDistance2 = useExtrudeStore((s) => s.setDistance2);
  const setTaper = useExtrudeStore((s) => s.setTaper);
  const setTaper2 = useExtrudeStore((s) => s.setTaper2);
  const setSpan = useExtrudeStore((s) => s.setSpan);
  const setOperation = useExtrudeStore((s) => s.setOperation);
  const setMeshMode = useExtrudeStore((s) => s.setMeshMode);
  const setLayerSnap = useExtrudeStore((s) => s.setLayerSnap);
  const pullMode = useExtrudeStore((s) => s.pullMode);
  const offsetType = useExtrudeStore((s) => s.offsetType);
  const faceBinding = useExtrudeStore((s) => s.faceBinding);
  const sketchFreeToMove = useExtrudeStore((s) => s.sketchFreeToMove);
  const bindingAtTip = useExtrudeStore((s) => s.bindingAtTip);
  const editingId = useExtrudeStore((s) => s.editingId);
  const editOriginFace = useExtrudeStore((s) => s.editOriginFace);
  const setPullMode = useExtrudeStore((s) => s.setPullMode);
  const setOffsetType = useExtrudeStore((s) => s.setOffsetType);
  const branchFromEdit = useExtrudeStore((s) => s.branchFromEdit);
  const flip = useExtrudeStore((s) => s.flip);
  const commit = useExtrudeStore((s) => s.commit);
  const close = useExtrudeStore((s) => s.close);
  const selectionItems = useSelectionStore((s) => s.items);
  const selectedKeys = useMemo(() => regionKeysOf(selectionItems), [selectionItems]);
  const selected = selectedKeys.length;
  const face = useExtrudeStore((s) => s.face);
  const faces = useExtrudeStore((s) => s.faces);
  const isFacePull = Boolean(face) && selected === 0;
  const hasBoundFeature =
    faces.length <= 1 && (faceBinding?.kind === 'sketch-curve' || faceBinding?.kind === 'cap');
  const isCapBinding = faces.length <= 1 && faceBinding?.kind === 'cap';
  const autoResolvedOffset: 'constrained' | 'new-offset' = effectiveFaceBinding({
    pullMode,
    offsetType: 'auto',
    faceBinding: faces.length <= 1 ? faceBinding : null,
    sketchFreeToMove,
    bindingAtTip,
  })
    ? 'constrained'
    : 'new-offset';
  const distanceRef = useRef<HTMLInputElement>(null);
  const distance2Ref = useRef<HTMLInputElement>(null);
  const [distanceHot, setDistanceHot] = useState(false);
  const [distance2Hot, setDistance2Hot] = useState(false);
  const [taperHot, setTaperHot] = useState(false);
  const [taper2Hot, setTaper2Hot] = useState(false);
  const pendingFocus = useExtrudeStore((s) => s.pendingFocus);
  const solids = useKernelStore((s) => s.solids);
  const previewSolids = useKernelStore((s) => s.previewSolids);
  const unit = useDisplayLengthUnit();
  const doc = useDocumentStore((s) => s.document);
  const hasBody = doc.features.some(
    (feature) =>
      feature.type === 'solid.box' ||
      feature.type === 'solid.extrude' ||
      feature.type === 'solid.revolve' ||
      feature.type === 'solid.loft' ||
      feature.type === 'solid.import',
  );

  const currentDistanceMm = useMemo(() => {
    if (!active || !distance.trim()) return 0;
    try {
      const val = userLengthMm(distance, parameterContext(doc));
      return Number.isFinite(val) ? val : 0;
    } catch {
      return 0;
    }
  }, [active, distance, doc]);

  const pinchDir: 1 | -1 | null =
    active && isFacePull && pullMode === 'push-pull' && faces.length <= 1 && face && Math.abs(currentDistanceMm) > 1e-4
      ? currentDistanceMm < 0
        ? -1
        : 1
      : null;

  const pinchLimitMm = useMemo(() => {
    if (!pinchDir || !face) return null;
    const solid = solids.find((s) => s.bodyId === face.bodyId);
    return computeFacePinchLimit(solid, face, pinchDir);
  }, [solids, face, pinchDir]);

  const maxSuggestion = useMemo(() => {
    if (pinchLimitMm === null) return null;
    if (Math.abs(currentDistanceMm) < Math.abs(pinchLimitMm) - 0.02) return null;
    const precision = unit === 'mm' ? 3 : 4;
    const valueText = formatLengthNumber(pinchLimitMm, unit, precision);
    const atMax = Math.abs(currentDistanceMm - pinchLimitMm) <= 0.005;
    return {
      valueText,
      label: `${valueText} ${unit}`,
      atMax,
    };
  }, [pinchLimitMm, currentDistanceMm, unit]);

  useEffect(() => {
    if (!active) return;
    const releaseDistance = bindDraggedInput('extrude-distance', () => distanceRef.current);
    const releaseOpposite = bindDraggedInput('extrude-distance-2', () => distance2Ref.current);
    return () => {
      releaseDistance();
      releaseOpposite();
    };
  }, [active]);

  useLayoutEffect(() => {
    const hasSelection = selected > 0 || faces.length > 0;
    if (!active || distanceTyped || pendingFocus === 2 || !hasSelection) return;
    if (distance2Ref.current && document.activeElement === distance2Ref.current) return;
    autoFocusSelect(distanceRef.current);
  }, [active, distance, distanceTyped, pendingFocus, selected, faces.length]);

  useLayoutEffect(() => {
    if (!active || span !== 'two' || pendingFocus !== 2) return;
    autoFocusSelect(distance2Ref.current);
    useExtrudeStore.setState({ pendingFocus: null });
  }, [active, span, pendingFocus]);

  const hasOpposingWallPair = isOpposingThinWallPair(faces, solids);
  const isPushPullMode = !editingId && selected === 0 && (pullMode === 'push-pull' || pullMode === 'slide');

  const printLayerContext = useMemo(() => {
    if (!active) return null;
    const bodyId = face?.bodyId ?? null;
    const ctx = resolveToolPrintContext(doc, bodyId);
    if (!ctx) return null;
    if (face) {
      if (!isAlignedWithPrintUp(face.normal, ctx.upAxis)) return null;
      return ctx;
    }
    if (selectedKeys.length > 0) {
      const loops = documentLoops(doc);
      const first = loops.find((l) => selectedKeys.includes(l.key));
      if (!first) return null;
      const frame = frameVectors(first.plane, first.placement);
      if (!isAlignedWithPrintUp([frame.normal.x, frame.normal.y, frame.normal.z], ctx.upAxis)) return null;
      return ctx;
    }
    return null;
  }, [active, doc, face, selectedKeys]);

  const currentDistance2Mm = useMemo(() => {
    if (!active || span !== 'two' || !distance2.trim()) return 0;
    try {
      const val = userLengthMm(distance2, parameterContext(doc));
      return Number.isFinite(val) ? val : 0;
    } catch {
      return 0;
    }
  }, [active, span, distance2, doc]);

  const bedOverflow = useMemo(() => {
    if (!active) return null;
    const hasPreview = Boolean(previewSolids && previewSolids.length > 0);
    const activeSolids = hasPreview ? previewSolids! : solids;
    const bodyId = face?.bodyId ?? activeSolids[0]?.bodyId ?? null;
    const ctx = resolveToolPrintContext(doc, bodyId);
    if (!ctx) return null;
    const targetSolid = bodyId ? activeSolids.find((s) => s.bodyId === bodyId) : activeSolids[0];

    let dir: [number, number, number] | null = null;
    let sketchPoints: [number, number, number][] | undefined;
    if (face) {
      dir = [face.normal[0], face.normal[1], face.normal[2]];
    } else if (selectedKeys.length > 0) {
      const loops = documentLoops(doc).filter((l) => selectedKeys.includes(l.key));
      const first = loops[0];
      if (first) {
        const frame = frameVectors(first.plane, first.placement);
        dir = [frame.normal.x, frame.normal.y, frame.normal.z];
        if (!hasPreview) {
          sketchPoints = [];
          for (const loop of loops) {
            const lf = frameVectors(loop.plane, loop.placement);
            for (const [u, v] of loop.uv) {
              sketchPoints.push([
                lf.origin.x + lf.x.x * u + lf.y.x * v,
                lf.origin.y + lf.x.y * u + lf.y.y * v,
                lf.origin.z + lf.x.z * u + lf.y.z * v,
              ]);
            }
          }
        }
      }
    }

    const check = hasPreview
      ? checkSolidBedFit(targetSolid, ctx.profile, ctx.upAxis)
      : dir && Math.abs(currentDistanceMm) > 1e-4
        ? checkLiveExtrudeBedFit({
            profile: ctx.profile,
            upAxis: ctx.upAxis,
            baseSolid: targetSolid,
            operation,
            span,
            distance1Mm: currentDistanceMm,
            distance2Mm: currentDistance2Mm,
            sketchPoints,
            normal: dir,
          })
        : checkSolidBedFit(targetSolid, ctx.profile, ctx.upAxis);
    if (!check || check.fits) return null;
    // Compute how much overflow lies along the active extrude/pull direction so Set Max can clamp Distance.
    let setMaxDistMm: number | null = null;
    if (dir && Math.abs(currentDistanceMm) > 1e-4) {
      const dLen = Math.hypot(dir[0], dir[1], dir[2]) || 1;
      const dx = dir[0] / dLen;
      const dy = dir[1] / dLen;
      const dz = dir[2] / dLen;
      const dotU = Math.abs(dx * check.u[0] + dy * check.u[1] + dz * check.u[2]);
      const dotV = Math.abs(dx * check.v[0] + dy * check.v[1] + dz * check.v[2]);
      const dotW = Math.abs(dx * check.up[0] + dy * check.up[1] + dz * check.up[2]);
      const overflowAlong = dotU * check.overflowX + dotV * check.overflowY + dotW * check.overflowZ;
      const divisor = span === 'symmetric' ? 2 : 1;
      const reduction = overflowAlong / divisor;
      if (reduction > 0.05 && Math.abs(currentDistanceMm) > reduction + 0.05) {
        const sign = currentDistanceMm >= 0 ? 1 : -1;
        setMaxDistMm = sign * Math.max(0.1, Number((Math.abs(currentDistanceMm) - reduction).toFixed(3)));
      }
    }
    return { check, setMaxDistMm };
  }, [active, previewSolids, solids, face, doc, selectedKeys, currentDistanceMm, currentDistance2Mm, span, operation]);

  const extrudePreviewWarn = useOverhangStore((s) => s.extrudePreviewWarn);

  const extrudeOverhangWarn = useMemo(() => {
    if (!active || operation === 'new') return null;
    if (previewSolids && previewSolids.length > 0) {
      const bodyId = face?.bodyId ?? previewSolids[0]?.bodyId ?? null;
      const ctx = resolveToolPrintContext(doc, bodyId);
      if (!ctx || ctx.profile.showOverhangWarnings === false) return null;
      const target = bodyId ? previewSolids.filter((s) => s.bodyId === bodyId) : previewSolids;
      if (target.length === 0) return null;
      const res = computeOverhangOverlay(target, doc, null);
      if (res.stats.maxAngleDeg >= ctx.profile.printer.maxOverhangDeg + 0.5) {
        return {
          maxDeg: Math.round(res.stats.maxAngleDeg),
          limitDeg: Math.round(ctx.profile.printer.maxOverhangDeg),
        };
      }
      return null;
    }
    if ((operation === 'join' || operation === 'cut') && extrudePreviewWarn) {
      const bodyId = face?.bodyId ?? null;
      const ctx = resolveToolPrintContext(doc, bodyId);
      if (ctx && ctx.profile.showOverhangWarnings === false) return null;
      return extrudePreviewWarn;
    }
    return null;
  }, [active, operation, previewSolids, extrudePreviewWarn, face, doc]);

  if (!active) return null;

  const canBranchFromEdit = Boolean(editingId && editOriginFace);
  const showPullTabs = !editingId && (isFacePull || isPushPullMode || (selected === 0 && !face));
  const modeTabs = canBranchFromEdit ? (
    <HudTabs
      ariaLabel={t('hud.extrude.branchTabsAria')}
      activeId="edit"
      onChange={(id) => {
        if (id === 'push-pull') branchFromEdit('push-pull');
        else if (id === 'extrude') branchFromEdit('extrude');
      }}
      tabs={[
        { id: 'edit', label: t('hud.extrude.tabEdit'), title: t('hud.extrude.tabEditTitle') },
        { id: 'push-pull', label: t('hud.extrude.tabNewOffset'), title: t('hud.extrude.tabNewOffsetTitle') },
        { id: 'extrude', label: t('hud.extrude.tabNewExtrude'), title: t('hud.extrude.tabNewExtrudeTitle') },
      ]}
    />
  ) : showPullTabs ? (
    <HudTabs
      ariaLabel={t('hud.extrude.pullTabsAria')}
      activeId={pullMode}
      onChange={(id) => setPullMode(id as FacePullMode)}
      tabs={[
        { id: 'push-pull', label: t('hud.extrude.pushPull'), title: t('hud.extrude.pushPullTitle') },
        ...(hasOpposingWallPair || pullMode === 'slide'
          ? [
              {
                id: 'slide',
                label: t('hud.extrude.moveWall'),
                title: t('hud.extrude.moveWallTitle'),
              } as const,
            ]
          : []),
        { id: 'extrude', label: t('hud.extrude.title'), title: t('hud.extrude.extrudeTabTitle') },
      ]}
    />
  ) : null;

  return (
    <ToolHudShell
      category="solid"
      toolId="extrude"
      title={isPushPullMode ? (pullMode === 'slide' ? t('hud.extrude.moveWall') : t('hud.extrude.pushPull')) : t('hud.extrude.title')}
      phoneHeaderSlot={modeTabs}
      onSubmit={commit}
      onClose={close}
      closeLabel={isPushPullMode ? t('hud.extrude.cancelPushPull') : t('hud.extrude.cancelExtrude')}
      error={error}
    >
      <ExtrudeHudBody
        modeTabs={modeTabs}
        selectedCount={selected}
        faceCount={faces.length > 0 ? faces.length : face ? 1 : 0}
        isFacePull={isFacePull}
        isPushPullMode={isPushPullMode}
        hasOpposingWallPair={hasOpposingWallPair}
        pullMode={pullMode}
        offsetType={offsetType}
        hasSketchBinding={hasBoundFeature}
        isCapBinding={isCapBinding}
        sketchFreeToMove={isCapBinding ? true : sketchFreeToMove}
        bindingAtTip={bindingAtTip}
        autoResolvedOffset={autoResolvedOffset}
        isEditing={Boolean(editingId)}
        canBranchFromEdit={Boolean(editingId && editOriginFace)}
        branchFromEdit={branchFromEdit}
        setPullMode={setPullMode}
        setOffsetType={setOffsetType}
        distance={distance}
        distance2={distance2}
        taper={taper}
        taper2={taper2}
        distanceHot={distanceHot}
        distance2Hot={distance2Hot}
        taperHot={taperHot}
        taper2Hot={taper2Hot}
        distanceRef={distanceRef}
        distance2Ref={distance2Ref}
        setDistanceHot={setDistanceHot}
        setDistance2Hot={setDistance2Hot}
        setTaperHot={setTaperHot}
        setTaper2Hot={setTaper2Hot}
        setDistance={setDistance}
        maxSuggestion={maxSuggestion}
        onSnapMax={() => {
          if (!maxSuggestion) return;
          setDistance(maxSuggestion.valueText, 'type');
          autoFocusSelect(distanceRef.current);
        }}
        bedCheck={bedOverflow?.check ?? null}
        onSetBedMax={
          bedOverflow?.setMaxDistMm != null
            ? () => {
                setDistance(formatLengthNumber(bedOverflow.setMaxDistMm!, unit, 3), 'type');
              }
            : null
        }
        overhangWarn={extrudeOverhangWarn}
        setDistance2={setDistance2}
        setTaper={setTaper}
        setTaper2={setTaper2}
        flip={flip}
        operation={operation}
        setOperation={setOperation}
        span={span}
        setSpan={setSpan}
        meshMode={meshMode}
        setMeshMode={setMeshMode}
        layerHeightMm={printLayerContext?.layerHeightMm ?? null}
        currentDistanceMm={currentDistanceMm}
        unit={unit}
        layerSnap={layerSnap}
        onToggleLayerSnap={() => {
          const next = !layerSnap;
          setLayerSnap(next);
          if (next && printLayerContext && Math.abs(currentDistanceMm) > 1e-4) {
            const snapped = snapMmToLayerHeight(currentDistanceMm, printLayerContext.layerHeightMm);
            setDistance(formatLengthNumber(snapped, unit, 4), 'type');
          }
        }}
        hasBody={hasBody}
        disabled={selected === 0 && !face}
      />
    </ToolHudShell>
  );
}

function ExtrudeHudBody({
  modeTabs,
  selectedCount,
  faceCount,
  isFacePull,
  isPushPullMode,
  pullMode,
  offsetType,
  hasSketchBinding,
  isCapBinding,
  sketchFreeToMove,
  bindingAtTip,
  autoResolvedOffset,
  isEditing,
  setOffsetType,
  distance,
  distance2,
  taper,
  taper2,
  distanceHot,
  distance2Hot,
  taperHot,
  taper2Hot,
  distanceRef,
  distance2Ref,
  setDistanceHot,
  setDistance2Hot,
  setTaperHot,
  setTaper2Hot,
  setDistance,
  maxSuggestion,
  onSnapMax,
  bedCheck,
  onSetBedMax,
  overhangWarn,
  setDistance2,
  setTaper,
  setTaper2,
  flip,
  operation,
  setOperation,
  span,
  setSpan,
  meshMode,
  setMeshMode,
  layerHeightMm,
  currentDistanceMm,
  unit,
  layerSnap,
  onToggleLayerSnap,
  hasBody,
  disabled,
}: {
  modeTabs: React.ReactNode;
  selectedCount: number;
  faceCount: number;
  isFacePull: boolean;
  isPushPullMode: boolean;
  hasOpposingWallPair: boolean;
  pullMode: FacePullMode;
  offsetType: FaceOffsetType;
  hasSketchBinding: boolean;
  isCapBinding: boolean;
  sketchFreeToMove: boolean;
  bindingAtTip: boolean;
  autoResolvedOffset: 'constrained' | 'new-offset';
  isEditing: boolean;
  canBranchFromEdit: boolean;
  branchFromEdit: (mode: FacePullMode) => void;
  setPullMode: (mode: FacePullMode) => void;
  setOffsetType: (offsetType: FaceOffsetType) => void;
  distance: string;
  distance2: string;
  taper: string;
  taper2: string;
  distanceHot: boolean;
  distance2Hot: boolean;
  taperHot: boolean;
  taper2Hot: boolean;
  distanceRef: React.RefObject<HTMLInputElement | null>;
  distance2Ref: React.RefObject<HTMLInputElement | null>;
  setDistanceHot: (hot: boolean) => void;
  setDistance2Hot: (hot: boolean) => void;
  setTaperHot: (hot: boolean) => void;
  setTaper2Hot: (hot: boolean) => void;
  setDistance: (value: string, source: 'type' | 'drag') => void;
  maxSuggestion: { valueText: string; label: string; atMax: boolean } | null;
  onSnapMax: () => void;
  bedCheck: BedFitCheck | null;
  onSetBedMax: (() => void) | null;
  overhangWarn: { maxDeg: number; limitDeg: number } | null;
  setDistance2: (value: string) => void;
  setTaper: (value: string) => void;
  setTaper2: (value: string) => void;
  flip: () => void;
  operation: ExtrudeOperation;
  setOperation: (op: ExtrudeOperation) => void;
  span: ExtrudeSpan;
  setSpan: (span: ExtrudeSpan) => void;
  meshMode: boolean;
  setMeshMode: (on: boolean) => void;
  layerHeightMm: number | null;
  currentDistanceMm: number;
  unit: 'mm' | 'cm' | 'in';
  layerSnap: boolean;
  onToggleLayerSnap: () => void;
  hasBody: boolean;
  disabled: boolean;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const [layersHot, setLayersHot] = useState(false);
  const [layersDraft, setLayersDraft] = useState<string | null>(null);
  const displayLayers =
    layersDraft !== null
      ? layersDraft
      : layerHeightMm && layerHeightMm > 0
        ? formatCountRatio(currentDistanceMm / layerHeightMm)
        : '';

  const applyLayerCount = (rawLayers: number) => {
    if (!layerHeightMm || layerHeightMm <= 0 || !Number.isFinite(rawLayers)) return;
    const mm = layersToMm(rawLayers, layerHeightMm);
    setDistance(formatLengthNumber(mm, unit, 4), 'type');
  };

  const stepLayers = (delta: number) => {
    if (!layerHeightMm || layerHeightMm <= 0) return;
    const currentLayers = currentDistanceMm / layerHeightMm;
    const base = Math.abs(currentLayers - Math.round(currentLayers)) < 0.01
      ? Math.round(currentLayers)
      : delta > 0
        ? Math.floor(currentLayers)
        : Math.ceil(currentLayers);
    const next = base + delta;
    setLayersDraft(null);
    applyLayerCount(next);
  };
  const opChoices = isPushPullMode
    ? ([
        ['join', t('hud.common.join')],
        ['cut', t('hud.common.cut')],
      ] as const)
    : ([
        ['join', t('hud.common.join')],
        ['cut', t('hud.common.cut')],
        ['new', t('hud.common.newBodyLower')],
      ] as const);

  const selectionDone = !disabled;
  const selectionLabel = disabled
    ? isPushPullMode
      ? t('hud.extrude.selectFace')
      : t('hud.extrude.selectProfileOrFace')
    : selectedCount > 0
      ? selectedCount === 1
        ? t('hud.extrude.profileOne', { count: selectedCount })
        : t('hud.extrude.profileMany', { count: selectedCount })
      : faceCount > 1
        ? t('hud.extrude.facesMany', { count: faceCount })
        : t('hud.common.face');
  const selectionRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={t('hud.extrude.selectionStepAria')}>
        <span
          data-step-state={selectionDone ? 'done' : 'active'}
          style={hudStepSegmentStateStyle('solid', !selectionDone, selectionDone, false, isVertical)}
        >
          <span
            aria-required={!selectionDone ? true : undefined}
            style={{
              ...hudStepHitStateBtnStyle('solid', !selectionDone, selectionDone),
              cursor: 'default',
            }}
            title={
              selectionDone
                ? isPushPullMode
                  ? t('hud.extrude.stepDonePushPull')
                  : t('hud.extrude.stepDoneExtrude')
                : t('hud.extrude.stepReq')
            }
          >
            <HudStepBadge step={1} active={!selectionDone} done={selectionDone} />
            <span style={hudStepTextStyle}>{selectionLabel}</span>
          </span>
        </span>
      </HudSteps>
    </div>
  );

  return (
    <>
      {!isPhoneHorizontal && modeTabs}

      {selectionRow}

      {isPushPullMode && pullMode === 'push-pull' && !isEditing ? (
        <HudSection title={t('hud.extrude.offsetType')} divided={false}>
          <HudSegmented connected ariaLabel={t('hud.extrude.offsetTypeAria')}>
            {([
              [
                'auto',
                t('common.auto'),
                hasSketchBinding
                  ? !bindingAtTip
                    ? t('hud.extrude.autoTipDownstream')
                    : isCapBinding
                      ? t('hud.extrude.autoTipCap')
                      : sketchFreeToMove
                        ? t('hud.extrude.autoTipConstrained')
                        : t('hud.extrude.autoTipLocked')
                  : t('hud.extrude.autoTipNew'),
              ],
              [
                'constrained',
                t('hud.extrude.constrained'),
                hasSketchBinding
                  ? isCapBinding
                    ? t('hud.extrude.constrainedTipCap')
                    : t('hud.extrude.constrainedTipSketch')
                  : t('hud.extrude.constrainedTipUnlinked'),
              ],
              [
                'new-offset',
                t('hud.extrude.tabNewOffset'),
                t('hud.extrude.newOffsetTip'),
              ],
            ] as const).map(([id, label, tip]) => {
              const isExplicit = offsetType === id;
              const isDisabled = id === 'constrained' && !hasSketchBinding;
              if (isDisabled && isPhoneHorizontal) return null;
              const isAutoChosen = !isDisabled && offsetType === 'auto' && id === autoResolvedOffset;
              const solidAccent = hudAccent('solid');
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={isExplicit}
                  data-auto-chosen={isAutoChosen ? 'true' : undefined}
                  disabled={isDisabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setOffsetType(id)}
                  style={adaptiveModeBtnStyle(
                    'solid',
                    isExplicit,
                    layout,
                    isDisabled
                      ? { opacity: 0.38, cursor: 'not-allowed', height: isVertical ? 28 : 26 }
                      : isAutoChosen
                        ? {
                            height: isVertical ? 28 : 26,
                            boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${solidAccent} 65%, transparent)`,
                            background: `color-mix(in srgb, ${solidAccent} 8%, transparent)`,
                          }
                        : { height: isVertical ? 28 : 26 },
                  )}
                  title={tip}
                >
                  {label}
                </button>
              );
            })}
          </HudSegmented>
        </HudSection>
      ) : null}
      <HudField label={t('hud.common.distance')} hideLabelInHorizontal>
        <HudPair>
          <label style={adaptiveFieldBoxStyle('solid', distanceHot, layout)}>
            <VariableOfferInput
              ref={distanceRef}
              value={distance}
              placeholder="0"
              aria-label={t('hud.extrude.distanceAria')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setDistanceHot(true)}
              onBlur={() => setDistanceHot(false)}
              onChange={(event) => setDistance(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 56, distance)}
            />
            <LengthUnitLabel style={unitStyle} />
          </label>
          <button
            type="button"
            onClick={flip}
            onMouseDown={(e) => e.preventDefault()}
            style={{ ...hudModeBtnStyle('solid', false), height: isVertical ? 30 : 26, padding: '0 9px' }}
            title={t('hud.common.flipDirection')}
          >
            {t('hud.common.flip')}
          </button>
          {layout === 'horizontal' && maxSuggestion ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onSnapMax}
              title={t('hud.extrude.pinchTip', { label: maxSuggestion.label })}
              style={maxSuggestionPillStyle(maxSuggestion.atMax)}
            >
              {maxSuggestion.atMax
                ? t('hud.extrude.atMax', { label: maxSuggestion.label })
                : t('hud.extrude.max', { label: maxSuggestion.label })}
            </button>
          ) : null}
        </HudPair>
      </HudField>

      {layout === 'vertical' && maxSuggestion ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            marginTop: -2,
          }}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onSnapMax}
            title={t('hud.extrude.pinchTip', { label: maxSuggestion.label })}
            style={maxSuggestionPillStyle(maxSuggestion.atMax)}
          >
            {maxSuggestion.atMax
              ? t('hud.extrude.atMaxDot', { label: maxSuggestion.label })
              : t('hud.extrude.maxDot', { label: maxSuggestion.label })}
          </button>
        </div>
      ) : null}

      {layerHeightMm !== null ? (
        <HudField label={t('hud.extrude.layers')} hideLabelInHorizontal>
          <HudPair>
            <label
              style={{ ...adaptiveFieldBoxStyle('solid', layersHot, layout), gap: 2, paddingRight: 3 }}
              title={t('hud.extrude.layersTitle', { layerHeight: layerHeightMm })}
            >
              <input
                type="text"
                inputMode="decimal"
                value={displayLayers}
                placeholder="0"
                aria-label={t('hud.extrude.layersAria')}
                autoComplete="off"
                spellCheck={false}
                onFocus={(e) => {
                  setLayersHot(true);
                  setLayersDraft(formatCountRatio(currentDistanceMm / layerHeightMm));
                  e.currentTarget.select();
                }}
                onBlur={() => {
                  setLayersHot(false);
                  setLayersDraft(null);
                }}
                onChange={(event) => {
                  const txt = event.target.value;
                  setLayersDraft(txt);
                  const trimmed = txt.trim();
                  if (!trimmed || trimmed === '-' || trimmed === '.' || trimmed === '-.') return;
                  const parsed = Number(trimmed);
                  if (Number.isFinite(parsed)) {
                    applyLayerCount(parsed);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    stepLayers(1);
                  } else if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    stepLayers(-1);
                  }
                }}
                style={adaptiveInputStyle(layout, 42, displayLayers)}
              />
              <span style={unitStyle} title={t('hud.extrude.perLayerTitle', { layerHeight: layerHeightMm })}>
                L
              </span>
              <span style={stepperColStyle}>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={t('hud.extrude.incLayersAria')}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepLayers(1)}
                  style={stepperBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={t('hud.extrude.decLayersAria')}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepLayers(-1)}
                  style={stepperBtnStyle}
                >
                  ▼
                </button>
              </span>
            </label>
            <button
              type="button"
              aria-pressed={layerSnap}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onToggleLayerSnap}
              style={{ ...hudModeBtnStyle('solid', layerSnap), height: isVertical ? 30 : 26, padding: '0 9px' }}
              title={t('hud.extrude.snapLayersTitle', { layerHeight: layerHeightMm })}
            >
              {t('hud.common.snap')}
            </button>
          </HudPair>
        </HudField>
      ) : null}

      {!isPushPullMode ? (() => {
        const parsedTaper = Number.parseFloat(taper);
        const sliderTaper = Number.isFinite(parsedTaper)
          ? Math.max(-45, Math.min(45, Math.round(parsedTaper)))
          : 0;
        return (
          <HudField label={t('hud.common.taper')} hideLabelInHorizontal>
            <div
              style={{
                display: 'flex',
                flexDirection: layout === 'vertical' ? 'column' : 'row',
                alignItems: layout === 'vertical' ? 'stretch' : 'center',
                gap: layout === 'vertical' ? 5 : 6,
                width: layout === 'vertical' ? '100%' : 'auto',
              }}
            >
              <label style={adaptiveFieldBoxStyle('solid', taperHot, layout)}>
                <VariableOfferInput
                  value={taper}
                  placeholder="0"
                  aria-label={t('hud.extrude.taperAria')}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => setTaperHot(true)}
                  onBlur={() => setTaperHot(false)}
                  onChange={(event) => setTaper(event.target.value)}
                  style={adaptiveInputStyle(layout, 56, taper)}
                />
                <span style={unitStyle}>°</span>
              </label>
              <input
                type="range"
                aria-label={t('hud.extrude.taperSliderAria')}
                min={-45}
                max={45}
                step={1}
                value={sliderTaper}
                onChange={(event) => setTaper(event.target.value)}
                onDoubleClick={() => setTaper('0')}
                title={t('hud.extrude.taperSliderTitle')}
                style={{
                  width: layout === 'vertical' ? '100%' : 72,
                  margin: 0,
                  accentColor: hudAccent('solid'),
                  cursor: 'pointer',
                  touchAction: 'none',
                }}
              />
            </div>
          </HudField>
        );
      })() : null}

      {!isFacePull && !isPushPullMode && span === 'two' ? (() => {
        const parsedTaper2 = Number.parseFloat(taper2);
        const sliderTaper2 = Number.isFinite(parsedTaper2)
          ? Math.max(-45, Math.min(45, Math.round(parsedTaper2)))
          : 0;
        return (
          <>
            <HudField label={t('hud.common.dist2')} hideLabelInHorizontal>
              <label style={adaptiveFieldBoxStyle('solid', distance2Hot, layout)}>
                <VariableOfferInput
                  ref={distance2Ref}
                  value={distance2}
                  aria-label={t('hud.extrude.dist2Aria')}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => setDistance2Hot(true)}
                  onBlur={() => setDistance2Hot(false)}
                  onChange={(event) => setDistance2(event.target.value)}
                  style={adaptiveInputStyle(layout, 56, distance2)}
                />
                <LengthUnitLabel style={unitStyle} />
              </label>
            </HudField>
            <HudField label={t('hud.extrude.taper2')} hideLabelInHorizontal>
              <div
                style={{
                  display: 'flex',
                  flexDirection: layout === 'vertical' ? 'column' : 'row',
                  alignItems: layout === 'vertical' ? 'stretch' : 'center',
                  gap: layout === 'vertical' ? 5 : 6,
                  width: layout === 'vertical' ? '100%' : 'auto',
                }}
              >
                <label style={adaptiveFieldBoxStyle('solid', taper2Hot, layout)}>
                  <VariableOfferInput
                    value={taper2}
                    placeholder="0"
                    aria-label={t('hud.extrude.taper2Aria')}
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    onFocus={() => setTaper2Hot(true)}
                    onBlur={() => setTaper2Hot(false)}
                    onChange={(event) => setTaper2(event.target.value)}
                    style={adaptiveInputStyle(layout, 56, taper2)}
                  />
                  <span style={unitStyle}>°</span>
                </label>
                <input
                  type="range"
                  aria-label={t('hud.extrude.taper2SliderAria')}
                  min={-45}
                  max={45}
                  step={1}
                  value={sliderTaper2}
                  onChange={(event) => setTaper2(event.target.value)}
                  onDoubleClick={() => setTaper2('0')}
                  title={t('hud.extrude.taper2SliderTitle')}
                  style={{
                    width: layout === 'vertical' ? '100%' : 72,
                    margin: 0,
                    accentColor: hudAccent('solid'),
                    cursor: 'pointer',
                    touchAction: 'none',
                  }}
                />
              </div>
            </HudField>
          </>
        );
      })() : null}

      <HudSection title={t('hud.common.operation')} divided={false}>
        <HudSegmented connected ariaLabel={t('hud.extrude.modeAria')}>
          {opChoices.map(([id, label]) => {
            const isDisabled = id === 'cut' && !hasBody;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={operation === id}
                disabled={isDisabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setOperation(id as ExtrudeOperation)}
                style={adaptiveModeBtnStyle(
                  'solid',
                  operation === id,
                  layout,
                  isDisabled
                    ? { opacity: 0.38, cursor: 'not-allowed', height: isVertical ? 28 : 26 }
                    : { height: isVertical ? 28 : 26 },
                )}
              >
                {label}
              </button>
            );
          })}
        </HudSegmented>
      </HudSection>

      {!isFacePull && !isPushPullMode ? (
        <HudSection title={t('hud.common.direction')} divided={false}>
          <HudSegmented connected ariaLabel={t('hud.extrude.dirAria')}>
            {([
              ['one', t('hud.common.oneSide')],
              ['symmetric', t('hud.common.symmetric')],
              ['two', t('hud.common.twoSides')],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={span === id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setSpan(id as ExtrudeSpan)}
                style={adaptiveModeBtnStyle('solid', span === id, layout, { height: isVertical ? 28 : 26 })}
              >
                {label}
              </button>
            ))}
          </HudSegmented>
        </HudSection>
      ) : null}

      {!isFacePull && !isPushPullMode ? (
        <HudCheckbox
          checked={meshMode}
          onChange={setMeshMode}
          label={t('hud.extrude.meshMode')}
          title={t('hud.extrude.meshModeTitle')}
        />
      ) : null}

      <BedOverflowBanner check={bedCheck} onSetMax={onSetBedMax} />

      {overhangWarn ? (
        <div
          role="status"
          title={t('hud.extrude.overhangTitle', { maxDeg: overhangWarn.maxDeg, limitDeg: overhangWarn.limitDeg })}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            padding: '4px 7px',
            borderRadius: 6,
            border: '1px solid rgba(245, 158, 11, 0.55)',
            background: 'rgba(245, 158, 11, 0.12)',
            color: '#fbbf24',
            fontSize: 10.5,
            fontWeight: 600,
          }}
        >
          <AlertTriangle size={12} style={{ flexShrink: 0 }} />
          <span>
            {t('hud.extrude.overhangText', { maxDeg: overhangWarn.maxDeg, limitDeg: overhangWarn.limitDeg })}
          </span>
        </div>
      ) : null}

      <HudActions>
        <button
          type="submit"
          style={{
            ...commitBtn,
            ...(disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {}),
          }}
          disabled={disabled}
          title={disabled ? t('hud.extrude.selectFirst') : t('hud.common.applyEnter')}
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const unitStyle: React.CSSProperties = hudUnitStyle;

const commitBtn: React.CSSProperties = hudCommitBtnStyle('solid');

const stepperColStyle: React.CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  gap: 1,
  flexShrink: 0,
  marginLeft: 2,
};

const stepperBtnStyle: React.CSSProperties = {
  width: 14,
  height: 11,
  padding: 0,
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 3,
  background: cssVar('section-bg'),
  color: cssVar('text-muted'),
  fontSize: 7,
  lineHeight: 1,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

function maxSuggestionPillStyle(atMax: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px',
    borderRadius: 999,
    border: `1px solid ${atMax ? 'rgba(34, 197, 94, 0.55)' : 'rgba(245, 158, 11, 0.55)'}`,
    background: atMax ? 'rgba(34, 197, 94, 0.14)' : 'rgba(245, 158, 11, 0.14)',
    color: atMax ? '#4ade80' : '#fbbf24',
    fontSize: 11,
    fontWeight: 600,
    lineHeight: 1.35,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
  };
}
