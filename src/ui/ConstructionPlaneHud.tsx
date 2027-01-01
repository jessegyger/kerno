import React, { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { useConstructionPlaneStore } from '../construction/constructionPlaneSession';
import type {
  AlongPathRef,
  AnglePlaneAxisRef,
  OffsetPlaneBaseRef,
  PlanePointRef,
  TangentFaceRef,
} from '../construction/planes';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudPair,
  HudSegmented,
  HudStepBadge,
  HudStepLabelValue,
  HudSteps,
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
import {
  hudAccent,
  hudCommitBtnStyle,
  hudModeBtnStyle,
  hudUnitStyle,
} from './hudStyles';
import { OriginPickerMark } from './marks';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';
import { useT } from '../i18n';

function describeOffsetBase(
  base: OffsetPlaneBaseRef | null,
  docDatums: Record<string, { name: string }>,
  t: ReturnType<typeof useT>,
): string {
  if (!base) return t('hudB.cplane.pickPlaneOrFace');
  if (base.kind === 'face') return t('hudB.prim.face');
  if (base.kind === 'construction') return docDatums[base.planeId]?.name ?? t('hudB.prim.plane');
  if (base.id === 'dat_plane_xy') return t('hudB.cplane.xyPlane');
  if (base.id === 'dat_plane_xz') return t('hudB.cplane.xzPlane');
  if (base.id === 'dat_plane_yz') return t('hudB.cplane.yzPlane');
  return docDatums[base.id]?.name ?? t('hudB.prim.plane');
}

function describeMidplaneSide(
  slot: 1 | 2,
  side: OffsetPlaneBaseRef | null,
  docDatums: Record<string, { name: string }>,
  t: ReturnType<typeof useT>,
): string {
  if (!side) return t('hudB.cplane.planeSlot', { slot });
  if (side.kind === 'face') return t('hudB.prim.face');
  if (side.kind === 'construction') return docDatums[side.planeId]?.name ?? t('hudB.prim.plane');
  if (side.id === 'dat_plane_xy') return 'XY';
  if (side.id === 'dat_plane_xz') return 'XZ';
  if (side.id === 'dat_plane_yz') return 'YZ';
  return docDatums[side.id]?.name ?? t('hudB.prim.plane');
}

function describeAngleAxis(axis: AnglePlaneAxisRef | null, t: ReturnType<typeof useT>): string {
  if (!axis) return t('hudB.cplane.pickEdgeOrAxis');
  if (axis.kind === 'datumAxis') {
    if (axis.id === 'dat_axis_x') return t('hudB.cplane.xAxis');
    if (axis.id === 'dat_axis_y') return t('hudB.cplane.yAxis');
    return t('hudB.cplane.zAxis');
  }
  if (axis.kind === 'edge') return t('hudB.cplane.solidEdge');
  return t('hudB.cplane.sketchLine');
}

function describeTwoEdgeSlot(slot: 1 | 2, edge: AnglePlaneAxisRef | null, t: ReturnType<typeof useT>): string {
  if (!edge) return t('hudB.cplane.edgeSlot', { slot });
  if (edge.kind === 'datumAxis') {
    return edge.id === 'dat_axis_x'
      ? t('hudB.cplane.xAxis')
      : edge.id === 'dat_axis_y'
        ? t('hudB.cplane.yAxis')
        : t('hudB.cplane.zAxis');
  }
  return edge.kind === 'edge' ? t('hudB.patternPath.edge') : t('hudB.cplane.line');
}

function describePointSlot(slot: 1 | 2 | 3, pt: PlanePointRef | null, t: ReturnType<typeof useT>): string {
  if (!pt) return t('hudB.cplane.ptSlot', { slot });
  if (pt.kind === 'origin') return t('hudB.cplane.origin');
  if (pt.kind === 'vertex') return t('hudB.cplane.vertex');
  if (pt.kind === 'sketchPoint') return t('hudB.patternPath.sketch');
  return t('hudB.patternPath.edge');
}

export function ConstructionPlaneHud() {
  const t = useT();
  const active = useConstructionPlaneStore((s) => s.active);
  const tool = useConstructionPlaneStore((s) => s.tool);
  const editingId = useConstructionPlaneStore((s) => s.editingId);
  const returnTo = useConstructionPlaneStore((s) => s.returnTo);

  const offsetBase = useConstructionPlaneStore((s) => s.offsetBase);
  const offsetDistance = useConstructionPlaneStore((s) => s.offsetDistance);
  const offsetDistanceTyped = useConstructionPlaneStore((s) => s.offsetDistanceTyped);
  const offsetFlipped = useConstructionPlaneStore((s) => s.offsetFlipped);

  const angleAxis = useConstructionPlaneStore((s) => s.angleAxis);
  const angleValue = useConstructionPlaneStore((s) => s.angleValue);
  const angleTyped = useConstructionPlaneStore((s) => s.angleTyped);
  const angleRefPicking = useConstructionPlaneStore((s) => s.angleRefPicking);
  const midplane1 = useConstructionPlaneStore((s) => s.midplane1);
  const midplane2 = useConstructionPlaneStore((s) => s.midplane2);
  const midplanePick = useConstructionPlaneStore((s) => s.midplanePick);
  const pathRef = useConstructionPlaneStore((s) => s.pathRef);
  const pathDistance = useConstructionPlaneStore((s) => s.pathDistance);
  const pathDistanceTyped = useConstructionPlaneStore((s) => s.pathDistanceTyped);
  const twoEdge1 = useConstructionPlaneStore((s) => s.twoEdge1);
  const twoEdge2 = useConstructionPlaneStore((s) => s.twoEdge2);
  const twoEdgePick = useConstructionPlaneStore((s) => s.twoEdgePick);
  const point1 = useConstructionPlaneStore((s) => s.point1);
  const point2 = useConstructionPlaneStore((s) => s.point2);
  const point3 = useConstructionPlaneStore((s) => s.point3);
  const pointPick = useConstructionPlaneStore((s) => s.pointPick);
  const tangentFace = useConstructionPlaneStore((s) => s.tangentFace);
  const tangentAngle = useConstructionPlaneStore((s) => s.tangentAngle);
  const tangentAngleTyped = useConstructionPlaneStore((s) => s.tangentAngleTyped);
  const showOriginPicker = useConstructionPlaneStore((s) => s.showOriginPicker);
  const error = useConstructionPlaneStore((s) => s.error);

  const toggleOriginPicker = useConstructionPlaneStore((s) => s.toggleOriginPicker);
  const setOffsetBase = useConstructionPlaneStore((s) => s.setOffsetBase);
  const setOffsetDistance = useConstructionPlaneStore((s) => s.setOffsetDistance);
  const flipOffset = useConstructionPlaneStore((s) => s.flipOffset);
  const setAngleAxis = useConstructionPlaneStore((s) => s.setAngleAxis);
  const setAngleRefPicking = useConstructionPlaneStore((s) => s.setAngleRefPicking);
  const setAngleValue = useConstructionPlaneStore((s) => s.setAngleValue);
  const setMidplaneSide = useConstructionPlaneStore((s) => s.setMidplaneSide);
  const setMidplanePick = useConstructionPlaneStore((s) => s.setMidplanePick);
  const setPathRef = useConstructionPlaneStore((s) => s.setPathRef);
  const setPathDistance = useConstructionPlaneStore((s) => s.setPathDistance);
  const setTwoEdge = useConstructionPlaneStore((s) => s.setTwoEdge);
  const setTwoEdgePick = useConstructionPlaneStore((s) => s.setTwoEdgePick);
  const setThreePoint = useConstructionPlaneStore((s) => s.setThreePoint);
  const setPointPick = useConstructionPlaneStore((s) => s.setPointPick);
  const setTangentFace = useConstructionPlaneStore((s) => s.setTangentFace);
  const setTangentAngle = useConstructionPlaneStore((s) => s.setTangentAngle);
  const rotateTangent90 = useConstructionPlaneStore((s) => s.rotateTangent90);
  const flipTangentAngle = useConstructionPlaneStore((s) => s.flipTangentAngle);
  const commit = useConstructionPlaneStore((s) => s.commit);
  const close = useConstructionPlaneStore((s) => s.close);

  const datums = useDocumentStore((s) => s.document.datums);

  const distRef = useRef<HTMLInputElement>(null);
  const angleRef = useRef<HTMLInputElement>(null);
  const pathDistRef = useRef<HTMLInputElement>(null);
  const tangentAngleRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState(false);

  useEffect(() => {
    if (!active) return;
    if (tool === 'offset') {
      return bindDraggedInput('construction-offset-distance', () => distRef.current);
    }
    if (tool === 'alongPath') {
      return bindDraggedInput('construction-path-distance', () => pathDistRef.current);
    }
    if (tool === 'tangent') {
      return bindDraggedInput('construction-tangent-angle', () => tangentAngleRef.current);
    }
    return bindDraggedInput('construction-angle-deg', () => angleRef.current);
  }, [active, tool]);

  useLayoutEffect(() => {
    if (!active) return;
    if (tool === 'offset') {
      if (!offsetBase || offsetDistanceTyped) return;
      autoFocusSelect(distRef.current);
    } else if (tool === 'alongPath') {
      if (!pathRef || pathDistanceTyped) return;
      autoFocusSelect(pathDistRef.current);
    } else if (tool === 'angle') {
      if (!angleAxis || angleTyped) return;
      autoFocusSelect(angleRef.current);
    } else if (tool === 'tangent') {
      if (!tangentFace || tangentAngleTyped) return;
      autoFocusSelect(tangentAngleRef.current);
    }
  }, [
    active,
    tool,
    offsetBase,
    offsetDistance,
    offsetDistanceTyped,
    angleAxis,
    angleValue,
    angleTyped,
    pathRef,
    pathDistance,
    pathDistanceTyped,
    tangentFace,
    tangentAngle,
    tangentAngleTyped,
  ]);

  if (!active) return null;

  const ready =
    tool === 'offset'
      ? Boolean(offsetBase)
      : tool === 'midplane'
        ? Boolean(midplane1 && midplane2)
        : tool === 'alongPath'
          ? Boolean(pathRef)
          : tool === 'twoEdges'
            ? Boolean(twoEdge1 && twoEdge2)
            : tool === 'threePoints'
              ? Boolean(point1 && point2 && point3)
              : tool === 'tangent'
                ? Boolean(tangentFace)
                : Boolean(angleAxis);

  const title =
    tool === 'offset'
      ? editingId
        ? t('hudB.cplane.title.editOffset')
        : t('hudB.cplane.title.offset')
      : tool === 'midplane'
        ? editingId
          ? t('hudB.cplane.title.editMidplane')
          : t('hudB.cplane.title.midplane')
        : tool === 'alongPath'
          ? editingId
            ? t('hudB.cplane.title.editAlongPath')
            : t('hudB.cplane.title.alongPath')
          : tool === 'twoEdges'
            ? editingId
              ? t('hudB.cplane.title.editTwoEdges')
              : t('hudB.cplane.title.twoEdges')
            : tool === 'threePoints'
              ? editingId
                ? t('hudB.cplane.title.editThreePoints')
                : t('hudB.cplane.title.threePoints')
              : tool === 'tangent'
                ? editingId
                  ? t('hudB.cplane.title.editTangent')
                  : t('hudB.cplane.title.tangent')
                : editingId
                  ? t('hudB.cplane.title.editAngle')
                  : t('hudB.cplane.title.angle');

  const toolId =
    tool === 'offset'
      ? 'offsetPlane'
      : tool === 'midplane'
        ? 'midplane'
        : tool === 'alongPath'
          ? 'planeAlongPath'
          : tool === 'twoEdges'
            ? 'planeTwoEdges'
            : tool === 'threePoints'
              ? 'planeThreePoints'
              : tool === 'tangent'
                ? 'planeTangent'
                : 'planeAtAngle';

  const displayTitle = returnTo ? t('hudB.cplane.title.quick', { title }) : title;

  return (
    <ToolHudShell
      category="construction"
      toolId={toolId}
      title={displayTitle}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hudB.cplane.cancel')}
      error={error}
      verticalWidth={292}
    >
      <ConstructionPlaneHudBody
        tool={tool}
        editingId={editingId}
        returnToLabel={returnTo?.label ?? null}
        onClose={close}
        ready={ready}
        datums={datums}
        offsetBase={offsetBase}
        offsetDistance={offsetDistance}
        offsetFlipped={offsetFlipped}
        angleAxis={angleAxis}
        angleValue={angleValue}
        angleRefPicking={angleRefPicking}
        midplane1={midplane1}
        midplane2={midplane2}
        midplanePick={midplanePick}
        pathRef={pathRef}
        pathDistance={pathDistance}
        twoEdge1={twoEdge1}
        twoEdge2={twoEdge2}
        twoEdgePick={twoEdgePick}
        point1={point1}
        point2={point2}
        point3={point3}
        pointPick={pointPick}
        tangentFace={tangentFace}
        tangentAngle={tangentAngle}
        showOriginPicker={showOriginPicker}
        hot={hot}
        distRef={distRef}
        angleRef={angleRef}
        pathDistRef={pathDistRef}
        tangentAngleRef={tangentAngleRef}
        setHot={setHot}
        toggleOriginPicker={toggleOriginPicker}
        setOffsetBase={setOffsetBase}
        setOffsetDistance={setOffsetDistance}
        flipOffset={flipOffset}
        setAngleAxis={setAngleAxis}
        setAngleRefPicking={setAngleRefPicking}
        setAngleValue={setAngleValue}
        setMidplaneSide={setMidplaneSide}
        setMidplanePick={setMidplanePick}
        setPathRef={setPathRef}
        setPathDistance={setPathDistance}
        setTwoEdge={setTwoEdge}
        setTwoEdgePick={setTwoEdgePick}
        setThreePoint={setThreePoint}
        setPointPick={setPointPick}
        setTangentFace={setTangentFace}
        setTangentAngle={setTangentAngle}
        rotateTangent90={rotateTangent90}
        flipTangentAngle={flipTangentAngle}
      />
    </ToolHudShell>
  );
}

function ConstructionPlaneHudBody({
  tool,
  editingId,
  returnToLabel,
  onClose,
  ready,
  datums,
  offsetBase,
  offsetDistance,
  offsetFlipped,
  angleAxis,
  angleValue,
  angleRefPicking,
  midplane1,
  midplane2,
  midplanePick,
  pathRef,
  pathDistance,
  twoEdge1,
  twoEdge2,
  twoEdgePick,
  point1,
  point2,
  point3,
  pointPick,
  tangentFace,
  tangentAngle,
  showOriginPicker,
  hot,
  distRef,
  angleRef,
  pathDistRef,
  tangentAngleRef,
  setHot,
  toggleOriginPicker,
  setOffsetBase,
  setOffsetDistance,
  flipOffset,
  setAngleAxis,
  setAngleRefPicking,
  setAngleValue,
  setMidplaneSide,
  setMidplanePick,
  setPathRef,
  setPathDistance,
  setTwoEdge,
  setTwoEdgePick,
  setThreePoint,
  setPointPick,
  setTangentFace,
  setTangentAngle,
  rotateTangent90,
  flipTangentAngle,
}: {
  tool: 'offset' | 'midplane' | 'angle' | 'alongPath' | 'twoEdges' | 'threePoints' | 'tangent';
  editingId: string | null;
  returnToLabel: string | null;
  onClose: () => void;
  ready: boolean;
  datums: Record<string, { name: string }>;
  offsetBase: OffsetPlaneBaseRef | null;
  offsetDistance: string;
  offsetFlipped: boolean;
  angleAxis: AnglePlaneAxisRef | null;
  angleValue: string;
  angleRefPicking: boolean;
  midplane1: OffsetPlaneBaseRef | null;
  midplane2: OffsetPlaneBaseRef | null;
  midplanePick: 1 | 2;
  pathRef: AlongPathRef | null;
  pathDistance: string;
  twoEdge1: AnglePlaneAxisRef | null;
  twoEdge2: AnglePlaneAxisRef | null;
  twoEdgePick: 1 | 2;
  point1: PlanePointRef | null;
  point2: PlanePointRef | null;
  point3: PlanePointRef | null;
  pointPick: 1 | 2 | 3;
  tangentFace: TangentFaceRef | null;
  tangentAngle: string;
  showOriginPicker: boolean;
  hot: boolean;
  distRef: React.RefObject<HTMLInputElement | null>;
  angleRef: React.RefObject<HTMLInputElement | null>;
  pathDistRef: React.RefObject<HTMLInputElement | null>;
  tangentAngleRef: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: boolean) => void;
  toggleOriginPicker: () => void;
  setOffsetBase: (base: OffsetPlaneBaseRef | null) => void;
  setOffsetDistance: (value: string, source: 'type' | 'drag') => void;
  flipOffset: () => void;
  setAngleAxis: (axis: AnglePlaneAxisRef | null) => void;
  setAngleRefPicking: (picking: boolean) => void;
  setAngleValue: (value: string, source: 'type' | 'drag') => void;
  setMidplaneSide: (slot: 1 | 2, side: OffsetPlaneBaseRef | null) => void;
  setMidplanePick: (slot: 1 | 2) => void;
  setPathRef: (path: AlongPathRef | null) => void;
  setPathDistance: (value: string, source: 'type' | 'drag' | 'snap') => void;
  setTwoEdge: (slot: 1 | 2, ref: AnglePlaneAxisRef | null) => void;
  setTwoEdgePick: (slot: 1 | 2) => void;
  setThreePoint: (slot: 1 | 2 | 3, ref: PlanePointRef | null) => void;
  setPointPick: (slot: 1 | 2 | 3) => void;
  setTangentFace: (face: TangentFaceRef | null) => void;
  setTangentAngle: (value: string, source: 'type' | 'drag' | 'snap') => void;
  rotateTangent90: () => void;
  flipTangentAngle: () => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const controlHeight = isVertical ? 30 : 26;

  const originBtn = (
    <button
      type="button"
      aria-label={tool === 'angle' && !angleRefPicking ? t('hudB.cplane.toggleOriginAxis') : t('hudB.cplane.toggleOriginPlane')}
      aria-pressed={showOriginPicker}
      onMouseDown={(event) => event.preventDefault()}
      onClick={toggleOriginPicker}
      style={{ ...originPickerBtn(showOriginPicker, controlHeight), flexShrink: 0 }}
      title={
        showOriginPicker
          ? t('hudB.cplane.hideOriginPicker')
          : tool === 'angle' && !angleRefPicking
            ? t('hudB.cplane.showOriginAxes')
            : t('hudB.cplane.showOriginPlanes')
      }
    >
      <OriginPickerMark size={16} />
    </button>
  );

  const inlineActionStyle = (active: boolean): CSSProperties => ({
    ...modeBtn(active),
    height: controlHeight,
    padding: '0 9px',
    flex: '0 0 auto',
    fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
  });

  const singleStepLabel =
    tool === 'offset'
      ? describeOffsetBase(offsetBase, datums, t)
      : tool === 'alongPath'
        ? pathRef
          ? pathRef.kind === 'edge'
            ? t('hudB.cplane.solidEdge')
            : t('hudB.cplane.sketchPath')
          : t('hudB.cplane.pickCurveOrEdge')
        : tool === 'tangent'
          ? tangentFace
            ? t('hudB.cplane.cylinderRadius', { radius: tangentFace.radius.toFixed(1) })
            : t('hudB.cplane.pickCylinderFace')
          : describeAngleAxis(angleAxis, t);

  const singleStepAriaLabel =
    tool === 'offset'
      ? t('hudB.cplane.stepAria.offset')
      : tool === 'alongPath'
        ? t('hudB.cplane.stepAria.alongPath')
        : tool === 'tangent'
          ? t('hudB.cplane.stepAria.tangent')
          : t('hudB.cplane.stepAria.angle');

  const singleStepTitle =
    tool === 'offset'
      ? offsetBase
        ? t('hudB.cplane.tip.offsetDone')
        : t('hudB.cplane.tip.offsetReq')
      : tool === 'alongPath'
        ? pathRef
          ? t('hudB.cplane.tip.alongPathDone')
          : t('hudB.cplane.tip.alongPathReq')
        : tool === 'tangent'
          ? tangentFace
            ? t('hudB.cplane.tip.tangentDone')
            : t('hudB.cplane.tip.tangentReq')
          : angleAxis
            ? t('hudB.cplane.tip.angleDone')
            : t('hudB.cplane.tip.angleReq');

  const clearSingleStep = () => {
    if (tool === 'offset') setOffsetBase(null);
    else if (tool === 'alongPath') setPathRef(null);
    else if (tool === 'tangent') setTangentFace(null);
    else setAngleAxis(null);
  };

  const singleStepClearLabel =
    tool === 'offset'
      ? t('hudB.cplane.clearBasePlane')
      : tool === 'alongPath'
        ? t('hudB.patternPath.clearPath')
        : tool === 'tangent'
          ? t('hudB.cplane.clearCylinderFace')
          : t('hudB.cplane.clearAxis');

  const stepsRow =
    tool === 'midplane' ? (
      <HudPair gap={5} fullWidthInVertical>
        <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
          <HudSteps ariaLabel={t('hudB.cplane.stepAria.midplane')}>
            {([1, 2] as const).map((slot) => {
              const side = slot === 1 ? midplane1 : midplane2;
              const isDone = Boolean(side);
              const isActive = midplanePick === slot;
              return (
                <span
                  key={slot}
                  data-step-state={isDone ? 'done' : isActive ? 'active' : 'missing'}
                  style={hudStepSegmentStateStyle('construction', isActive, isDone, slot > 1, isVertical)}
                >
                  <button
                    type="button"
                    aria-pressed={isActive}
                    aria-required={!isDone ? true : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setMidplanePick(slot)}
                    style={hudStepHitStateBtnStyle('construction', isActive, isDone)}
                    title={
                      isDone
                        ? t('hudB.cplane.midplaneSlotDone', { slot })
                        : t('hudB.cplane.midplaneSlotReq', { slot })
                    }
                  >
                    <HudStepBadge step={slot} active={isActive} done={isDone} />
                    <HudStepLabelValue
                      label={`Plane ${slot}`}
                      value={isDone ? describeMidplaneSide(slot, side, datums, t) : null}
                      emptyText={describeMidplaneSide(slot, side, datums, t)}
                      isVertical={isVertical}
                    />
                  </button>
                  {isDone ? (
                    <button
                      type="button"
                      aria-label={t('hudB.cplane.clearPlaneSlot', { slot })}
                      title={t('hudB.cplane.clearPlaneSlot', { slot })}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setMidplaneSide(slot, null);
                      }}
                      style={clearSlotBtnStyle}
                    >
                      ×
                    </button>
                  ) : null}
                </span>
              );
            })}
          </HudSteps>
        </div>
        {originBtn}
      </HudPair>
    ) : tool === 'twoEdges' ? (
      <HudPair gap={5} fullWidthInVertical>
        <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
          <HudSteps ariaLabel={t('hudB.cplane.stepAria.twoEdges')}>
            {([1, 2] as const).map((slot) => {
              const edge = slot === 1 ? twoEdge1 : twoEdge2;
              const isDone = Boolean(edge);
              const isActive = twoEdgePick === slot;
              return (
                <span
                  key={slot}
                  data-step-state={isDone ? 'done' : isActive ? 'active' : 'missing'}
                  style={hudStepSegmentStateStyle('construction', isActive, isDone, slot > 1, isVertical)}
                >
                  <button
                    type="button"
                    aria-pressed={isActive}
                    aria-required={!isDone ? true : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setTwoEdgePick(slot)}
                    style={hudStepHitStateBtnStyle('construction', isActive, isDone)}
                    title={
                      isDone
                        ? t('hudB.cplane.twoEdgeSlotDone', { slot })
                        : t('hudB.cplane.twoEdgeSlotReq', { slot })
                    }
                  >
                    <HudStepBadge step={slot} active={isActive} done={isDone} />
                    <HudStepLabelValue
                      label={`Edge ${slot}`}
                      value={isDone ? describeTwoEdgeSlot(slot, edge, t) : null}
                      emptyText={describeTwoEdgeSlot(slot, edge, t)}
                      isVertical={isVertical}
                    />
                  </button>
                  {isDone ? (
                    <button
                      type="button"
                      aria-label={t('hudB.cplane.clearEdgeSlot', { slot })}
                      title={t('hudB.cplane.clearEdgeSlot', { slot })}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setTwoEdge(slot, null);
                      }}
                      style={clearSlotBtnStyle}
                    >
                      ×
                    </button>
                  ) : null}
                </span>
              );
            })}
          </HudSteps>
        </div>
        {originBtn}
      </HudPair>
    ) : tool === 'threePoints' ? (
      <HudSteps ariaLabel={t('hudB.cplane.stepAria.threePoints')}>
        {([1, 2, 3] as const).map((slot) => {
          const pt = slot === 1 ? point1 : slot === 2 ? point2 : point3;
          const isDone = Boolean(pt);
          const isActive = pointPick === slot;
          return (
            <span
              key={slot}
              data-step-state={isDone ? 'done' : isActive ? 'active' : 'missing'}
              style={hudStepSegmentStateStyle('construction', isActive, isDone, slot > 1, isVertical)}
            >
              <button
                type="button"
                aria-pressed={isActive}
                aria-required={!isDone ? true : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setPointPick(slot)}
                style={hudStepHitStateBtnStyle('construction', isActive, isDone)}
                title={
                  isDone
                    ? t('hudB.cplane.pointSlotDone', { slot })
                    : t('hudB.cplane.pointSlotReq', { slot })
                }
              >
                <HudStepBadge step={slot} active={isActive} done={isDone} />
                <HudStepLabelValue
                  label={`Point ${slot}`}
                  value={isDone ? describePointSlot(slot, pt, t) : null}
                  emptyText={describePointSlot(slot, pt, t)}
                  isVertical={isVertical}
                />
              </button>
              {isDone ? (
                <button
                  type="button"
                  aria-label={t('hudB.cplane.clearPointSlot', { slot })}
                  title={t('hudB.cplane.clearPointSlot', { slot })}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setThreePoint(slot, null);
                  }}
                  style={clearSlotBtnStyle}
                >
                  ×
                </button>
              ) : null}
            </span>
          );
        })}
      </HudSteps>
    ) : (
      <HudPair gap={5} fullWidthInVertical>
        <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
          <HudSteps ariaLabel={singleStepAriaLabel}>
            <span
              data-step-state={ready ? 'done' : 'active'}
              style={hudStepSegmentStateStyle('construction', !ready, ready, false, isVertical)}
            >
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={ready ? clearSingleStep : undefined}
                aria-pressed={!ready}
                aria-required={!ready ? true : undefined}
                title={singleStepTitle}
                style={{
                  ...hudStepHitStateBtnStyle('construction', !ready, ready),
                  cursor: ready ? 'pointer' : 'default',
                }}
              >
                <HudStepBadge step={1} active={!ready} done={ready} />
                <HudStepLabelValue
                  label="Reference"
                  value={ready ? singleStepLabel : null}
                  emptyText={singleStepLabel}
                  isVertical={isVertical}
                />
              </button>
              {ready ? (
                <button
                  type="button"
                  aria-label={singleStepClearLabel}
                  title={singleStepClearLabel}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={clearSingleStep}
                  style={clearSlotBtnStyle}
                >
                  ×
                </button>
              ) : null}
            </span>
          </HudSteps>
        </div>
        {tool === 'offset' || tool === 'angle' ? originBtn : null}
      </HudPair>
    );

  const missingTip =
    tool === 'offset'
      ? t('hudB.cplane.missing.offset')
      : tool === 'midplane'
        ? t('hudB.cplane.missing.midplane')
        : tool === 'alongPath'
          ? t('hudB.cplane.missing.alongPath')
          : tool === 'twoEdges'
            ? t('hudB.cplane.missing.twoEdges')
            : tool === 'threePoints'
              ? t('hudB.cplane.missing.threePoints')
              : tool === 'tangent'
                ? t('hudB.cplane.missing.tangent')
                : t('hudB.cplane.missing.angle');

  return (
    <>
      {returnToLabel ? (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClose}
          title={t('hudB.cplane.cancelQuickReturn', { tool: returnToLabel })}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            alignSelf: isVertical ? 'stretch' : 'center',
            justifyContent: isVertical ? 'flex-start' : 'center',
            height: isVertical ? 26 : 24,
            padding: '0 8px',
            borderRadius: 6,
            border: `1px solid color-mix(in srgb, ${hudAccent('construction')} 45%, transparent)`,
            background: `color-mix(in srgb, ${hudAccent('construction')} 14%, transparent)`,
            color: hudAccent('construction'),
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          <span aria-hidden="true">←</span>
          <span>{t('hudB.cplane.backTo', { tool: returnToLabel })}</span>
        </button>
      ) : null}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsRow}
        </div>
      ) : (
        stepsRow
      )}

      {tool === 'alongPath' && pathRef ? (
        <HudField label={t('hudB.pattern.distance')} hideLabelInHorizontal>
          <HudPair gap={5} fullWidthInVertical>
            <label style={adaptiveFieldBoxStyle('construction', hot, layout)}>
              <input
                ref={pathDistRef}
                value={pathDistance}
                placeholder="0.5"
                aria-label={t('hudB.cplane.pathDistAria')}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot(true)}
                onBlur={() => setHot(false)}
                onChange={(event) => setPathDistance(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 48, pathDistance)}
              />
            </label>
            <HudSegmented connected ariaLabel={t('hudB.cplane.pathSnapAria')}>
              {(['0', '0.5', '1'] as const).map((snap) => (
                <button
                  key={snap}
                  type="button"
                  aria-pressed={pathDistance === snap}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setPathDistance(snap, 'snap')}
                  style={{
                    ...adaptiveModeBtnStyle('construction', pathDistance === snap, layout),
                    height: controlHeight,
                    padding: '0 7px',
                    fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
                  }}
                  title={
                    snap === '0'
                      ? t('hudB.cplane.pathSnap0')
                      : snap === '0.5'
                        ? t('hudB.cplane.pathSnap05')
                        : t('hudB.cplane.pathSnap1')
                  }
                >
                  {snap}
                </button>
              ))}
            </HudSegmented>
          </HudPair>
        </HudField>
      ) : null}

      {tool === 'offset' && offsetBase ? (
        <HudField label={t('hudB.pattern.distance')} hideLabelInHorizontal>
          <HudPair gap={5} fullWidthInVertical>
            <label style={adaptiveFieldBoxStyle('construction', hot, layout)}>
              <VariableOfferInput
                ref={distRef}
                value={offsetDistance.replace(/mm$/i, '')}
                placeholder="0"
                aria-label={t('hudB.cplane.offsetDistAria')}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot(true)}
                onBlur={() => setHot(false)}
                onChange={(event) => setOffsetDistance(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 58, offsetDistance.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={unitStyle} />
            </label>

            <button
              type="button"
              aria-pressed={offsetFlipped}
              onMouseDown={(event) => event.preventDefault()}
              onClick={flipOffset}
              style={inlineActionStyle(offsetFlipped)}
              title={t('hudB.cplane.flipOffsetTip')}
            >
              {t('hudB.cplane.flip')}
            </button>
          </HudPair>
        </HudField>
      ) : null}

      {tool === 'angle' && angleAxis ? (
        <HudField label={t('hudB.pattern.angle')} hideLabelInHorizontal>
          <HudPair gap={5} fullWidthInVertical>
            <label style={adaptiveFieldBoxStyle('construction', hot, layout)}>
              <VariableOfferInput
                ref={angleRef}
                value={angleValue.replace(/deg$/i, '').replace(/°$/i, '')}
                placeholder="0"
                aria-label={t('hudB.pattern.angleDegTip')}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot(true)}
                onBlur={() => setHot(false)}
                onChange={(event) => setAngleValue(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 54, angleValue.replace(/deg$/i, '').replace(/°$/i, ''))}
              />
              <span style={unitStyle}>°</span>
            </label>
            <button
              type="button"
              aria-pressed={angleRefPicking}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setAngleRefPicking(!angleRefPicking)}
              style={inlineActionStyle(angleRefPicking)}
              title={t('hudB.cplane.refPlaneTip')}
            >
              {angleRefPicking ? t('hudB.cplane.clickPlane') : t('hudB.cplane.refPlane')}
            </button>
          </HudPair>
        </HudField>
      ) : null}

      {tool === 'tangent' && tangentFace ? (
        <HudField label={t('hudB.pattern.angle')} hideLabelInHorizontal>
          <HudPair gap={5} fullWidthInVertical>
            <label style={adaptiveFieldBoxStyle('construction', hot, layout)}>
              <VariableOfferInput
                ref={tangentAngleRef}
                value={tangentAngle.replace(/deg$/i, '').replace(/°$/i, '')}
                placeholder="0"
                aria-label={t('hudB.cplane.tangentAngleAria')}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot(true)}
                onBlur={() => setHot(false)}
                onChange={(event) => setTangentAngle(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 50, tangentAngle.replace(/deg$/i, '').replace(/°$/i, ''))}
              />
              <span style={unitStyle}>°</span>
            </label>
            <HudSegmented connected ariaLabel={t('hudB.cplane.tangentRotateAria')}>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={rotateTangent90}
                style={{
                  ...adaptiveModeBtnStyle('construction', false, layout),
                  height: controlHeight,
                  padding: '0 7px',
                  fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
                }}
                title={t('hudB.cplane.tangentRotate90Tip')}
              >
                +90°
              </button>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={flipTangentAngle}
                style={{
                  ...adaptiveModeBtnStyle('construction', false, layout),
                  height: controlHeight,
                  padding: '0 7px',
                  fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
                }}
                title={t('hudB.cplane.tangentFlipTip')}
              >
                {t('hudB.cplane.flip')}
              </button>
            </HudSegmented>
          </HudPair>
        </HudField>
      ) : null}

      <HudActions>
        <button
          type="submit"
          disabled={!ready}
          style={commitBtn(!ready)}
          title={
            !ready
              ? missingTip
              : returnToLabel
                ? t('hudB.cplane.createQuickReturn', { tool: returnToLabel })
                : t('hudB.cplane.createTip')
          }
        >
          {returnToLabel ? t('hudB.cplane.usePlane') : editingId ? t('common.save') : t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

function originPickerBtn(active: boolean, size: number): CSSProperties {
  const accent = hudAccent('construction');
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: size,
    height: size,
    boxSizing: 'border-box',
    padding: 0,
    borderRadius: 6,
    border: `1px solid ${active ? accent : cssVar('border')}`,
    background: active ? `color-mix(in srgb, ${accent} 18%, transparent)` : cssVar('section-bg'),
    color: active ? accent : cssVar('text-faint'),
    cursor: 'pointer',
  };
}

function modeBtn(active: boolean): CSSProperties {
  return hudModeBtnStyle('construction', active);
}

const unitStyle: CSSProperties = hudUnitStyle;

function commitBtn(disabled: boolean): CSSProperties {
  return hudCommitBtnStyle('construction', disabled);
}

const clearSlotBtnStyle: CSSProperties = {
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
