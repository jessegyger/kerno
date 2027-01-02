/**
 * Full-Screen Three.js CAD Viewport
 * Strict Z-Up orientation, high-precision face picking, and edge highlights.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { CadCameraController, HOME_VIEW_DIRECTION, HOME_VIEW_DISTANCE, HOME_VIEW_UP, MODIFIER_CLICK_SLOP_PX, notifyCameraFrame, subscribeCameraFrame } from './camera';
import {
  FINGER_LONG_PRESS_MS,
  FINGER_PAN_SLOP_PX,
  fingerMarquee,
  fingerNavigates,
  stepFinger,
  type FingerGesture,
} from './fingerGesture';
import { boundsOfImportFrame, boundsOfSolids, isBoundsWellFramed, nextImportFrame, solidsForImportFrame, type ImportFitWatch } from './frameView';
import { ViewCubeHUD } from './ViewCubeHUD';
import { ViewCubeAdjuster, type ViewCubeAdjustAnchor } from '../ui/ViewCubeAdjuster';
import { useToolbarStore } from '../ui/toolbarStore';
import { getCustomNavBindings } from '../ui/keybindings';
import { drawnModelEdge, type RefinedRegionPatch } from '../kernel/adapter';
import { syncCurveOutlines } from './curveOutline';
import { RightClickDragGuard } from './rightClickGuard';
import {
  evictRefinedLru,
  MAX_REFINED_EDGE_POINTS,
  MAX_REFINED_FACE_VERTICES,
  selectVisibleRefinementTargets,
  zoomLodForView,
} from './zoomRefine';
import { guardModelRaycast, kernelAcceptsModelEdits, refineViewportRegion, useKernelStore, type TessellatedSolid } from '../kernel/client';
import { applyAppearanceToMaterial, createStudioEnvironment, ensureBoxProjectedUvs } from './appearanceTextures';
import {
  attachBvhRaycast,
  BATCHED_EDGE_LINE2_MAX_SEGMENTS,
  BATCHED_SOLID_FACE_THRESHOLD,
  buildBatchedSolidGeometry,
  buildFaceOverlayGeometry,
  buildMegaBatchedAssemblyGeometry,
  COLLINEAR_GROUP_MAX_EDGES,
  COPLANAR_GROUP_MAX_FACES,
  isMegaAssemblyScene,
  packEdgePolylinesToSegments,
  type MegaAssemblySolidInput,
} from './batchedSolid';
import { buildFaceKeyMap, expandFaceSelection, positionsBbox, resolveFaceAppearance } from '../core/appearance/faceSelect';
import { signatureFromOrigin, topoFaceRef } from '../core/naming/topoRef';
import { useAppearanceStore } from '../ui/appearanceSession';
import { computeDocumentRecipeHash } from '../session/meshCache';
import { useDocumentStore } from '../core/commands/store';
import { breakOpenLineChain, cancelTouchDrawDrag, handleLineContextMenu, inferOriginPlaneForView } from '../sketch/drawGesture';
import { resolveTangentPickCurve, sketchTangentCurve, useSketchStore } from '../sketch/store';
import { withVirtualSolidEdges } from '../sketch/hostEdgePick';
import { readSketch, sketchById, sketchInk } from '../sketch/model';
import { featureReached, sketchShownAtPlayhead } from '../sketch/visibility';
import { previewMirrorShapes } from '../sketch/mirrorRelation';
import { computeOffsetForMode, computeOffsetFrame } from '../sketch/offset';
import { OFFSET_CONSTRAINT_PREFIX, offsetMemberIds } from '../sketch/offsetRelation';
import { sketchForCornerTool } from '../sketch/cornerRelation';
import { previewChamferCorners, previewFilletCorners } from '../sketch/filletChamfer';
import { computeSketchMovePreview } from '../sketch/sketchMove';
import {
  activePatternDistanceDirs,
  computePatternAxisOffsets,
  computePatternRectPreview,
  computePatternSelectionOrigin,
  resolveTwoPickSpan,
} from '../sketch/patternRect';
import { computePatternCircPreview } from '../sketch/patternCirc';
import {
  pathLength2d,
  previewSketchPatternPath,
  samplePathFrame2d,
} from '../sketch/patternPath';
import { useSketchPatternPathStore } from '../sketch/patternPathSession';
import {
  applyPatternCircMarquee,
  beginCircularCenterDrag,
  patternCircWheelDegrees,
  syncSelectedCircularCenterHover,
} from '../sketch/patternCircTool';
import {
  circularPatternOutline,
  originalSourceIds,
  patternMemberIds,
  previewFilletedPatternCopies,
  previewLaterPatternCopies,
  previewOffsetOnPatternCopies,
} from '../sketch/patternRelation';
import { parseSketchLength, previewActiveCornerTool } from '../sketch/cornerToolShared';
import { curveIdsInConstraintRefs, ORIGIN_POINT_ID } from '../sketch/constraints';
import { contextConstraintsForSelection } from '../sketch/contextConstraints';
import { placementOnFace, projectWorldOriginToPlane, type PlaneId, type SketchPlacement } from '../sketch/placement';
import { applySketchDoubleClick } from '../sketch/loopSelect';
import { documentLoopsForEdit, findInnerLoops, loopCentroid, pointInRegion, SketchLoop } from '../sketch/loops';
import { lastCommandTool, sketchSections, toolForFeature } from '../sketch/registry';
import { runToolPointer, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { documentRecipeKey } from '../core/document/recipe';
import type { DocumentModel } from '../core/document/types';
import { ConstraintRef, CurveRef, PickedFace, bodyIdsOf, canDeleteFaceTarget, canHealFaceTarget, constraintsOf, curvesOf, deleteSelectedHole, featureIdOf, healSelectedFaces, pickedFaceOf, pickedFacesOf, regionKeysOf, sameCurve, useSelectionStore } from '../session/selection';
import { allBodiesCenter, bodyCenter, bodyOwnsSolid, highlightBody } from '../ui/bodyHighlight';
import { FeatureMenu, featureForFace } from '../ui/featureMenu';
import { TOUCH_SHIFT_AIM_OFFSET_X, TOUCH_SHIFT_AIM_OFFSET_Y, isTouchShiftActive, useTouchShiftStore } from '../ui/touchShiftStore';
import { raiseSurfaceAbove } from '../ui/windowFocus';
import { injectBackfaceEdgeCull, injectEdgeDepthPull, injectOverhangHeatmapShader, matchesFaceTarget, MODEL_EDGE_DEPTH_BIAS, modelEdgeStyle, solidFaceDepthBias, solidFaceStyle } from './faceStyle';
import { buildFaceNormalLookup, type EdgePolylineEntry, packEdgePolylinesWithFaceNormals } from './edgeFaceNormals';
import { depthRangeChanged, fitOrthoDepthRange, visibleContentBounds } from './depthFit';
import { bindShellGhost, closedShellGhostBody, SHELL_GHOST_NEAR_OPACITY, updateShellGhostDepth } from './shellGhost';
import {
  isWorldCurveOnPlane,
  lassoIsCrossing,
  nearestStroke,
  nearestStrokeHit,
  pickBestConstraintCurve,
  screenBoxInLasso,
  strokeInLasso,
  strokeInMarquee,
} from './marquee';
import {
  edgeAllowedOverFace,
  loopUnderPointer,
  pickProfileTarget,
  STROKE_PICK_PX,
} from './regionPointer';
import { rectangleCorners, threePointRectangleCorners } from '../sketch/rectangle';
import { circlePolygonPoints, fitCircle, fitThreeTangentCircle, fitTwoTangentCircle } from '../sketch/circle';
import { arcPeakPoint, arcPolygonFromSolved, arcPolygonPoints, arcRadiusHandleUv } from '../sketch/arc';
import { ellipseMinorAt, ellipsePolygonPoints } from '../sketch/ellipse';
import { xrayFaceKey, xrayFaceKeys } from './xrayFaces';
import { keepOnlyChild } from './narrowFaces';
import { faceSideLabel, stackFaces, stackRowAt, type StackFace } from './faceStack';
import { sampleSplinePoints, splineCloseTolerance, splineHandleEnds } from '../sketch/spline';
import { polygonVertices } from '../sketch/polygon';
import { duplicateSketchText, duplicateSolidText, useTextSession } from '../sketch/textSession';
import { useAssetPlaceStore } from '../sketch/assetPlaceSession';
import { registerActiveCameraViewReader } from '../solid/surfaceText';
import { poseTextOverlayHandles, syncTextOverlay } from './textOverlay';
import { textDepthArrowGeometry } from '../sketch/textGesture';
import { syncAssetPlaceOverlay } from './assetPlaceOverlay';
import { syncSketchCanvasesOverlay } from './sketchCanvasOverlay';
import { syncCalibrateOverlay } from './calibrateOverlay';
import { useCalibrateStore } from '../solid/calibrateSession';
import { effectiveFaceBinding, featureTouchesBody, useExtrudeStore } from '../solid/session';
import { ExtrudeProfile, loopsForProfiles } from '../solid/extrude';
import {
  computeRevolveGizmoFrame,
  resolveRevolveAxisLine,
  revolveHitsSolid,
  revolveSweepRange,
} from '../solid/revolveMath';
import { isLoftGizmoDragging, isRevolveGizmoDragging } from '../plugins/pluginGesture';
import {
  syncRevolvePreview,
  type RevolvePreviewProfile,
} from './revolvePreviewMesh';
import { ExtrudeSpan } from '../solid/span';
import { useFilletStore } from '../solid/filletSession';
import { useChamferStore } from '../solid/chamferSession';
import { activeVertexEdgeDistances, filterVisibleSolids, isSolidBodyVisible, pickSelectedVertexBall, pickSelectedVertexEdgeDot, pickSolidCornerVertex, pickSolidSnapVertex, pointAlongVertexEdge, sameVertexTarget, VERTEX_BALL_STEM_PX, VERTEX_EDGE_COLORS } from '../solid/vertexPick';
import { buildDraftPreviewMesh } from './draftPreviewMesh';
import {
  activePluginGizmoFrame,
  activePluginPlane,
  getActivePluginDef,
  getPluginAngleGizmoInput,
  getPluginDefById,
  getPluginGizmoArrowInputs,
  getPluginSecondAngleGizmoInput,
  hydrateValuesFromFeature,
  isPluginInputVisible,
  parsePluginLengthMm,
  pluginScaleBodiesBoxAndAnchor,
  usePluginToolStore,
} from '../plugins/session';
import {
  syncCommittedPluginMeshes,
  syncPluginFastPreview,
  tryBuildFastPluginPreview,
} from '../plugins/fastPreview';
import {
  committedDeferredThreadSpecs,
  resolveCutBodyHolePicks,
  threadLengthArrowGeometry,
  threadViewportPreviewSpecs,
  useThreadStore,
} from '../solid/threadSession';
import {
  pipeEndFrame,
  pipeMidpointFrame,
  pipeStartFrame,
  totalPathLength,
  trimPipePointsRange,
  trimPolylineByLength,
} from '../solid/pathPick';
import {
  parseSweepDistance,
  parseSweepTaperDeg,
  parseSweepTwistDeg,
  resolveSweepProfileFrame,
} from '../solid/sweep';
import { alignSweepPolylinePoints } from '../solid/sweepAlign';
import { isPrimitivePreviewHeld } from '../solid/primitivePreviewHold';
import { holeFaceAxes, useHoleStore } from '../solid/holeSession';
import { buildHoleDragMesh, warmupHoleDragPreview } from '../kernel/holeDragPreview';
import { HOLE_THROUGH_PAST_MM, drillPointAngleOf, holePreset, holeToolSpec, throughHoleDepth } from '../solid/holePresets';
import { PLUGIN_PREVIEW_ID } from '../solid/filletPreview';
import { solidPatternCircWheelDegrees } from '../plugins/pluginGesture';
import { evalPatternCount, resolvePatternAxis3d } from '../solid/patternShared';
import {
  computeCircPatternAnglesDeg,
  computePathPatternTransforms,
  computeRectPatternTranslations,
  defaultOrthogonalDir,
  defaultThirdOrthogonalDir,
  pathPolylineLength,
  samplePathPointAndTangent,
} from '../kernel/pattern';
import {
  bodiesSelectionCenter,
  clearSolidPatternGroup,
  syncSolidCircPatternPreview,
  syncSolidPathFacePatternPreview,
  syncSolidPathOverlay,
  syncSolidPathPatternPreview,
  syncSolidPatternOverlay,
  syncSolidRectPatternPreview,
} from './solidPatternPreview';
import { createMoveGizmo, type MoveGizmoHandle } from '../solid/moveGizmo';
import { useSectionAnalysisStore, parseSectionOffsetMm } from '../solid/sectionAnalysisSession';
import { usePrintOrientationStore } from '../print/printOrientationSession';
import { computeOverhangOverlay, filterSupportedJoinTriangles, useOverhangStore } from '../print/overhangAnalysis';
import { bodyPrintUpAxis, effectiveLayerHeightMm, resolveBodyPrintProfile } from '../print/printProfiles';
import { usePhysicsStore } from '../physics/physicsSession';
import { releaseActivePhysicsDrag } from '../physics/physicsGesture';
import { usePhysicsViewport } from '../physics/usePhysicsViewport';
import { PhysicsViewportOverlay } from './physicsOverlay';
import { useMeasureStore } from '../measure/measureSession';
import { MeasureOverlay } from './MeasureOverlay';
import {
  useConstructionPlaneStore,
  parseConstructionAngleDeg,
  parseConstructionOffsetMm,
  parseConstructionPathRatio,
} from '../construction/constructionPlaneSession';
import { deriveAppearanceAssignments } from '../core/appearance/assignments';
import { createAngleGizmo, type AngleGizmoHandle } from '../construction/angleGizmo';
import { isAngleGizmoDragging } from '../construction/constructionPlaneGesture';
import {
  BUILTIN_AXIS_LINES,
  computeAnglePlaneFrame,
  computeMidplaneFrame,
  computeOffsetPlaneFrame,
  computePlaneAlongPathFrame,
  computeTangentPlaneFrame,
  computeThreePointsPlaneFrame,
  computeTwoEdgesPlaneFrame,
  cross3,
  defaultConstructionPlaneBounds,
  normalize3,
  orthonormalFrameFromNormal,
  resolveAngleAxisLine,
  resolveAngleRefNormal,
  resolveDocumentConstructionPlanes,
  resolveOffsetBaseFrame,
  sub3,
  dot3,
  addScaled3,
  type ConstructionPlaneBounds,
  type PlaneFrame,
} from '../construction/planes';
import { buildSectionCapAndContour, intersectUnclipped, sectionArrowBase, sectionPlaneFromSpec, type SectionPlaneSpec } from './sectionMesh';
import { useMoveStore } from '../solid/moveSession';
import { computeAlignTransform, type AlignPick } from '../solid/alignMath';
import {
  buildAlignCornerDot,
  buildAlignMidpointTriangle,
  buildAlignReticleObject,
} from './alignGlyph';
import { edgeWireMidpoint, edgeWirePointAtFraction, filletGizmoFrame, FilletGizmoFrame } from '../solid/filletGizmo';
import { chamferGizmoFrame } from '../solid/chamferGizmo';
import { capFacePreviewDocument, FACE_PULL_PREVIEW_ID, screenSolids, sketchFacePreviewDocument } from '../solid/filletPreview';
import { topoEdgeRef } from '../solid/fillet';
import {
  buildSwipeEdgeCandidates,
  collectSwipedEdges,
  collectSwipedFaces,
  collectSwipedLoops,
  SWIPE_START_SLOP_PX,
  type SwipeEdgeCandidate,
  type SwipeLoopPlane,
  type SwipePlane,
} from './swipeSelect';
import { kernelSolidsWhileSolidText } from '../sketch/solidTextPreview';
import { solveSketchForFaceDrag } from '../solid/sketchFaceLink';
import { multiFacePullPreview } from './multiFacePreview';
import { angleDeg, type ExpressionInput, lengthMm, parameterContext, toLengthExpression, userLengthMm } from '../core/expressions/parameters';
import {
  applyOriginPlanesTheme,
  createOriginPlanes,
  frameVectors,
  fromPlaneUv,
  hoverOriginPlane,
  isOrthographicCamera,
  rayPointOnPlane,
  setRaycasterFromCamera,
  toPlaneUv,
  worldUnitsPerPixel,
} from './planes';
import { ExtrudeArrow, FacePull, poseExtrudeArrows, pulseBusyArrows, setExtrudeArrowHot, setExtrudePreviewBusy, syncExtrudePreview, syncFilletArrow, syncFilletArrows, syncLoopFills, syncMultiArrows } from './loopFill';
import { syncHoleCutPreview } from './holeCutPreview';
import { syncHoleSizeGrabber } from './holeSizeGrabber';
import {
  MESH_MODE_TINT_HEX,
  MESH_MODE_TINT_STRENGTH,
  syncThreadPreview,
} from './threadPreview';
import { syncSweepPreview } from './sweepPreview';
import { clearPrimitiveSnapIndicator, getPrimitiveSnapIndicator } from '../solid/primitiveSnap';
import { nextPreviewHold } from './previewHold';
import {
  clearBoxCutMask,
  clearCoilCutMask,
  clearCylinderCutMask,
  clearPipeCutMask,
  clearSphereCutMask,
  clearTorusCutMask,
  injectCutMask,
  injectSphereCutLineMask,
  opposingGaps,
  showBoxCutMask,
  showCoilCutMask,
  showCylinderCutMask,
  showPipeCutMask,
  showSphereCutMask,
  showTorusCutMask,
} from './cutMask';
import {
  chamferMeshSafeDistance,
  clearFilletMask,
  clipPolylineAgainstConvex,
  injectFilletMask,
  type FilletConvexSegment,
} from './filletMesh';
import { usePerfLogStore } from '../session/perfLogStore';
import { buildChamferPreview, type ChamferSwapBadgeAnchor } from './chamferMesh';
import { SolidChamferSwapBadges } from './SolidChamferSwapBadges';
import {
  combineFaceMeshes,
  findPickedFaceIndices,
  isFilletFaceMesh,
  isPlanarFace,
  vertexCoordKey,
} from './facePullMesh';
import { faceSweepHitsOther, sweepHitsSolid } from '../solid/infer';
import { SketchGrid } from './SketchGrid';
import {
  applySpaceMouseFrame,
  getLiveSpaceMouseAxes,
  hasActiveSpaceMouseMotion,
  setSpaceMouseMotionCallback,
  useSpaceMouseStore,
} from './spaceMouse';
import { collinearEdgeGroups } from './collinearEdges';
import { coplanarFaceGroups } from './coplanarFaces';
import { unifiedFaceOutlineUv } from './faceOutline';
import { arrowUnderPointer, faceFromHit, outlineOnFace, solidFaceUserData } from './pointerMath';
import { stableFaceHit } from './stableFaceHit';
import { SnapGlyph } from './SnapGlyph';
import { SketchAngleSnapBadges } from './SketchAngleSnapBadges';
import { EndpointNodes, uniquePoints } from './EndpointNodes';
import { snapMarkColor, snapMarker } from './marker';
import { sketchCurveColor, SKETCH_CURVE_WIDTH, sketchDraftColor, SKETCH_DRAFT_WIDTH, sketchGuideColor, SKETCH_GUIDE_WIDTH, sketchHighlightColor, SKETCH_HIGHLIGHT_WIDTH, sketchLockedColor, sketchSnapHighlightColor } from '../sketch/style';
import { sketchIsFullyConstrained } from '../sketch/dragLock';
import { cssVar, themeColor } from '../ui/theme';
import { subscribeTheme, useThemeStore } from '../ui/themeStore';
import { maybeTrackSketch, setInferenceArmListener } from '../sketch/snaps';
import {
  curveVisible,
  loopEdgeKey,
  perpRotationNow,
  placeOnPlane,
  placeOnPlaneForDrag,
  pointVisible,
  arcNodesOnPlane,
  circleCentersOnPlane,
  segmentsOnPlane,
  toScreen,
} from './sketchSnapOverlay';
import { ConstraintGlyphs } from './ConstraintGlyphs';
import { offsetConstraintAtScreen } from './offsetConstraintPick';
import { loadCameraFor, loadViewState, saveCameraFor, type PersistedCameraState } from '../session/viewPersistence';
import {
  noteCameraMoved,
  registerAiCameraControl,
  registerAiViewportCapture,
  registerLiveViewportCapture,
  type AiCameraRequest,
  type AiCameraResult,
  registerBodyThumbnailCapture,
  registerThumbnailCapture,
  type AiViewportSnapshot,
  type AiViewportView,
  type LiveViewportCaptureOptions,
  type LiveViewportSnapshot,
} from './thumbnailCapture';
import { isOrthoFaceDirection, orthoViewHeight, orthoZoomForDistance, perspectiveReach } from './projection';
import { useSettingsStore, type ProjectionMode } from '../ui/settingsStore';
import { useQuickActionsStore } from '../ui/quickActionsStore';
import { toolSessionActive } from '../session/toolCoordinator';
import { useAiStore } from '../ui/ai/aiStore';
import { marqueeAdds } from '../ui/ai/picker';
import { facesInMarquee } from './aiMarqueeFaces';

function SplineFinishCheckmark({
  anchor,
  cameraController,
  rendererRef,
  onFinish,
  title = 'Finish Spline (Enter)',
  ariaLabel = 'Finish Spline',
}: {
  anchor: [number, number, number];
  cameraController: CadCameraController;
  rendererRef: React.MutableRefObject<THREE.WebGLRenderer | null>;
  onFinish: () => void;
  title?: string;
  ariaLabel?: string;
}) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [hovered, setHovered] = useState(false);

  useLayoutEffect(() => {
    const sync = () => {
      const btn = btnRef.current;
      const renderer = rendererRef.current;
      if (!btn || !renderer) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const scr = toScreen(new THREE.Vector3(anchor[0], anchor[1], anchor[2]), cameraController.camera, rect.width, rect.height);
      if (scr.behind) {
        btn.style.display = 'none';
        return;
      }
      btn.style.display = 'grid';
      btn.style.transform = `translate3d(${Math.round(scr.x + 18)}px, ${Math.round(scr.y - 26)}px, 0)`;
    };
    sync();
    return subscribeCameraFrame(sync);
  }, [anchor[0], anchor[1], anchor[2], cameraController, rendererRef]);

  return (
    <button
      ref={btnRef}
      type="button"
      data-spline-finish-btn="true"
      title={title}
      aria-label={ariaLabel}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onFinish();
      }}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: 28,
        height: 28,
        borderRadius: '50%',
        border: '2px solid rgba(255, 255, 255, 0.92)',
        background: hovered ? '#16a34a' : '#22c55e',
        color: '#ffffff',
        display: 'grid',
        placeItems: 'center',
        padding: 0,
        cursor: 'pointer',
        zIndex: 24,
        boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)',
        transition: 'background 0.1s ease',
        willChange: 'transform',
      }}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <path
          d="M2.5 7.2 L5.6 10.3 L11.5 3.7"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

/**
 * Offset marks win over a line drag and over the loop face, but only while the
 * pointer is choosing. A draw tool, including live offset edit, keeps the pointer.
 */
function offsetHitIfIdle(x: number, y: number): { sketchId: string; constraintId: string } | null {
  const sketchNow = useSketchStore.getState();
  if (
    sketchNow.mode === 'draw' ||
    sketchNow.mode === 'pick-plane' ||
    sketchNow.mode === 'pick-sketch' ||
    sketchNow.constraintTool
  ) {
    return null;
  }
  if (
    useExtrudeStore.getState().active ||
    useFilletStore.getState().active ||
    useSketchPatternPathStore.getState().active ||
    useMoveStore.getState().active ||
    useMeasureStore.getState().active ||
    usePluginToolStore.getState().active ||
    useThreadStore.getState().active ||
    useHoleStore.getState().active
  ) {
    return null;
  }
  return offsetConstraintAtScreen(x, y);
}

/** How long a press on a solid must last before the face stack opens. */
const FACE_STACK_HOLD_MS = 420;
/** Row height of the stack list, in pixels. The pointer maps onto it. */
const FACE_STACK_ROW_H = 26;
/** Width of the stack list. A click inside it takes the row it lands on. */
const FACE_STACK_LIST_W = 188;
/** Close strip at the top of the list, holding the label, menu trigger, and close box. */
const FACE_STACK_HEAD_H = 24;
/**
 * How far a held press must travel before it counts as a drag instead of a hold.
 * A click moves a few pixels; below this the press stays withheld so the stack can open.
 */
const FACE_HOLD_DRAG_SLOP = 20;

/** Field of view a perspective view opens at. The switch keeps the framing, not the angle. */
const PERSPECTIVE_FOV = 45;
/** Height in mm the home view frames, the same in either projection. */
const HOME_FRUSTUM_HEIGHT = 220;

interface ViewportProps {
  onSelectFace?: (faceName: string | null) => void;
}

export const Viewport: React.FC<ViewportProps> = ({ onSelectFace }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [cameraController, setCameraController] = useState<CadCameraController | null>(null);
  const [viewCamera, setViewCamera] = useState<THREE.PerspectiveCamera | THREE.OrthographicCamera | null>(null);
  const applyProjectionRef = useRef<((mode: ProjectionMode) => void) | null>(null);
  const projection = useSettingsStore((s) => s.projection);
  const [hoveredFace, setHoveredFace] = useState<string | null>(null);
  const [solidMenu, setSolidMenu] = useState<{
    bodyId: string | null;
    featureId: string | null;
    x: number;
    y: number;
    /** The exact point under the right click, for "Center here". */
    point: [number, number, number] | null;
    /** Planar face under the right click, for "Create Sketch". */
    sketchFace?: {
      origin: [number, number, number];
      normal: [number, number, number];
      outline: [number, number][][];
      host?: PickedFace['ref'];
    };
    /** Solid face under the right click, for "Heal Coplanar Faces" / "Delete Face". */
    faceTarget?: PickedFace;
    /** Sketch curves targeted by right-click (either selected curves or the curve under pointer). */
    sketchCurves?: { sketchId: string; lineId: string }[];
    /** Closed sketch profile loop under right-click that contains nested inner loops. */
    loopSelection?: {
      outerKey: string;
      innerKeys: string[];
      initialKeys: string[];
    };
    /** Coplanar solid faces on the right-clicked face's plane (outside sketch mode). */
    planeFaces?: {
      faces: PickedFace[];
      initialFaces: PickedFace[];
    };
  } | null>(null);
  /** Set while the orbit cursor is showing, so it is cleared on the first move after. */
  const orbitingCursorRef = useRef(false);
  /** The close box is drawn, not a button, so its hover state comes from the pointer. */
  const [stackCloseHot, setStackCloseHot] = useState(false);
  const [stackMenuHot, setStackMenuHot] = useState(false);
  const stackMenuHotRef = useRef(false);
  /**
   * A press on a solid face while a tool runs. The tool is not told about the press yet:
   * the stack may open, and the tool gets the click on release either way.
   */
  const withheldRef = useRef<{
    pointer: { clientX: number; clientY: number; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey?: boolean; buttons?: number; pointerType?: string };
    el: HTMLDivElement;
  } | null>(null);
  /** Where the open stack came from, so a row click can be delivered to the tool. */
  const stackPressRef = useRef<{
    pointer: { clientX: number; clientY: number; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey?: boolean; buttons?: number };
    el: HTMLDivElement;
    toolClick: boolean;
  } | null>(null);
  /** Faces under a held pointer, and the one the pointer is over. */
  const [faceStack, setFaceStack] = useState<{
    x: number;
    y: number;
    faces: StackFace[];
    index: number;
    additive: boolean;
  } | null>(null);
  const faceStackRef = useRef<typeof faceStack>(null);
  const stackHitsRef = useRef<Map<string, THREE.Intersection> | null>(null);
  const stackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchContextTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressTouchContextUntilRef = useRef<number>(0);
  const pendingStackMenuRef = useRef<{ x: number; y: number } | null>(null);
  const suppressSolidMenuClickUntilRef = useRef<number>(0);
  const openContextAtRef = useRef<((pos: { clientX: number; clientY: number }) => void) | null>(null);
  const rightDragGuard = useRef(new RightClickDragGuard());
  const selectionItems = useSelectionStore((s) => s.items);
  const pickedFace = useMemo(() => pickedFaceOf(selectionItems), [selectionItems]);
  const pickedFaces = useMemo(() => pickedFacesOf(selectionItems), [selectionItems]);
  const selectedFace = pickedFace?.faceName ?? null;
  const selectedToken = pickedFace?.pickToken ?? null;
  const selectedBody = pickedFace?.bodyId ?? null;
  const selectedBodyIds = useMemo(() => bodyIdsOf(selectionItems), [selectionItems]);
  const selectedBodySet = useMemo(() => new Set(selectedBodyIds), [selectedBodyIds]);

  const { solids: rawSolids, previewSolids, previewError, headlessWalkActive } = useKernelStore();
  const solids = useMemo(() => (headlessWalkActive ? [] : rawSolids), [headlessWalkActive, rawSolids]);
  const solidTextActive = useTextSession((s) => s.active);
  const solidTextMode = useTextSession((s) => s.mode);
  const solidTextHasTarget = useTextSession((s) => Boolean(s.solidTarget));
  const solidTextOnFace = solidTextActive && solidTextMode === 'solid' && solidTextHasTarget;
  const solidTextBrepPreview = useTextSession((s) => s.brepPreview);
  const solidTextExisting = useTextSession((s) => s.editingExisting);
  const solidTextDropped = useTextSession((s) => s.droppedSolids);
  const solidTextPlacing = useTextSession(
    (s) => Boolean(s.solidText || s.liveText || s.editingFeatureId || s.boxDraftStart),
  );
  const solidBrepHoldRef = useRef<typeof solids | null>(null);
  const solidTextPicture = kernelSolidsWhileSolidText(
    solids,
    {
      active: solidTextActive,
      mode: solidTextMode,
      brepPreview: solidTextBrepPreview,
      placing: solidTextPlacing,
      existing: solidTextExisting,
    },
    solidBrepHoldRef.current,
    solidTextDropped,
  );
  solidBrepHoldRef.current = solidTextPicture.hold;
  const solidTextShown = solidTextPicture.solids;
  const deferSolidTextBrep = solidTextActive && solidTextMode === 'solid' && !solidTextBrepPreview;
  const kernelStatus = useKernelStore((s) => s.status);
  const kernelHydratedFromCache = useKernelStore((s) => s.hydratedFromCache);
  const kernelDisplayRecipeHash = useKernelStore((s) => s.displayRecipeHash);
  const kernelGeneration = useKernelStore((s) => s.generation);
  const zoomRefinedFaceTiersRef = useRef<Map<string, number>>(new Map());
  const zoomRefinedEdgeTiersRef = useRef<Map<string, number>>(new Map());
  const activeRefinedFacesRef = useRef<Map<string, { bodyId: string; kernelFaceIndex: number }>>(new Map());
  const activeRefinedEdgesRef = useRef<Map<string, { bodyId: string; edgeName: string }>>(new Map());
  const refinedFaceDataRef = useRef<Map<string, { positions: Float32Array; normals: Float32Array; indices: Uint32Array }>>(new Map());
  const refinedEdgeDataRef = useRef<Map<string, Float32Array>>(new Map());
  const [zoomRefineTick, setZoomRefineTick] = useState(0);
  const solidKernelFaceMapRef = useRef<Map<string, { mesh: THREE.Mesh; faceIndex: number }>>(new Map());
  const solidEdgeLineMapRef = useRef<Map<string, Line2>>(new Map());
  const zoomRefineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoomRefineGenerationRef = useRef<number>(-1);
  const zoomRefineVersionRef = useRef<number>(0);
  const activeCameraRef = useRef<THREE.PerspectiveCamera | THREE.OrthographicCamera | null>(null);
  const isPointerDownRef = useRef(false);
  const lastCamMoveMsRef = useRef(0);
  const lastHoverRayMsRef = useRef(0);
  const markSceneDirtyRef = useRef<() => void>(() => {});
  const scheduleZoomRefineRef = useRef<() => void>(() => {});
  const filletActive = useFilletStore((s) => s.active);
  const chamferActive = useChamferStore((s) => s.active);
  const pluginToolActive = usePluginToolStore((s) => s.active);
  const pluginToolId = usePluginToolStore((s) => s.pluginId);
  const pluginToolValues = usePluginToolStore((s) => s.values);
  const pluginToolPickMode = usePluginToolStore((s) => s.pickMode);
  const pluginHoverPlane = usePluginToolStore((s) => s.hoverPlane);
  const pluginHoverPoint = usePluginToolStore((s) => s.hoverPoint);
  const pluginHoverPath = usePluginToolStore((s) => s.hoverPath);
  const pluginHoverBodyId = usePluginToolStore((s) => s.hoverBodyId);
  const pluginHoverEdge = usePluginToolStore((s) => s.hoverEdge);
  const pluginHoverDatumAxis = usePluginToolStore((s) => s.hoverDatumAxis);
  const pluginHoverAxisLine = usePluginToolStore((s) => s.hoverAxisLine);
  const pluginHoverFeatureId = usePluginToolStore((s) => s.hoverFeatureId);
  const pluginHoveredTangent = usePluginToolStore((s) => s.hoveredTangentCurve);
  const pluginHelperLines = usePluginToolStore((s) => s.helperLines);
  const pluginShowOriginPicker = usePluginToolStore((s) => s.showOriginPicker);
  const pluginActiveLoftIdx = usePluginToolStore((s) => s.activeLoftSectionIndex);
  const loftActive = pluginToolActive && pluginToolId === 'loft';
  const loftSections = useMemo(() => {
    if (!loftActive) return [] as Array<{ kind: 'profile'; key: string; twist: string } | { kind: 'face'; face: { origin: [number, number, number]; normal: [number, number, number] }; twist: string }>;
    const raw = Array.isArray(pluginToolValues.sections)
      ? (pluginToolValues.sections as import('../plugins/types').PluginProfileValue[])
      : [];
    return raw.map((p) =>
      p.kind === 'face'
        ? {
            kind: 'face' as const,
            face: {
              origin: p.frame?.origin ?? [0, 0, 0],
              normal: p.frame?.normal ?? [0, 0, 1],
            },
            twist: p.twist ?? '0',
          }
        : {
            kind: 'profile' as const,
            key: p.loopKey ?? '',
            twist: p.twist ?? '0',
          },
    );
  }, [loftActive, pluginToolValues.sections]);
  const loftActiveIndex = loftActive ? pluginActiveLoftIdx : null;
  const revolveActive = pluginToolActive && pluginToolId === 'revolve';
  const revolvePick: 'profiles' | 'axis' =
    revolveActive && pluginToolPickMode?.kind === 'axis' ? 'axis' : 'profiles';
  const revolveFace = useMemo((): import('../session/selection').PickedFace | null => {
    if (!revolveActive) return null;
    const list = Array.isArray(pluginToolValues.profiles)
      ? (pluginToolValues.profiles as import('../plugins/types').PluginProfileValue[])
      : [];
    const f = list.find((p) => p?.kind === 'face' && p.bodyId && p.faceName);
    if (!f) return null;
    return {
      bodyId: f.bodyId!,
      faceName: f.faceName!,
      origin: f.frame?.origin ?? [0, 0, 0],
      normal: f.frame?.normal ?? [0, 0, 1],
      outline: [f.uv, ...(f.holes ?? [])],
      ...(f.faceRef ? { ref: f.faceRef } : {}),
    };
  }, [revolveActive, pluginToolValues.profiles]);
  const revolveAxis = useMemo((): import('../solid/revolveMath').RevolveAxisRef | null => {
    if (!revolveActive) return null;
    const ax = pluginToolValues.axis as import('../plugins/types').PluginAxisValue | null | undefined;
    if (!ax || !Array.isArray(ax.direction)) return null;
    if (ax.kind === 'datum' && ax.datum) {
      return { kind: 'datum', id: ax.datum === 'x' ? 'dat_axis_x' : ax.datum === 'y' ? 'dat_axis_y' : 'dat_axis_z' };
    }
    const o = ax.origin ?? [0, 0, 0];
    const d = ax.direction;
    if (ax.kind === 'sketchLine' && ax.sketchId && ax.lineId) {
      return { kind: 'sketchLine', sketchId: ax.sketchId, lineId: ax.lineId, start: o, end: [o[0] + d[0], o[1] + d[1], o[2] + d[2]] };
    }
    if (ax.kind === 'face' && ax.body && ax.faceName) {
      return { kind: 'cylinderFace', body: ax.body, faceName: ax.faceName, origin: o, dir: d };
    }
    return { kind: 'edge', body: ax.body ?? '', edgeName: ax.edgeName ?? '', start: o, end: [o[0] + d[0], o[1] + d[1], o[2] + d[2]] };
  }, [revolveActive, pluginToolValues.axis]);
  const revolveSpan: import('../solid/revolveMath').RevolveSpan =
    pluginToolValues.span === 'two' ? 'two' : 'one';
  const revolveAngle = String(pluginToolValues.angle ?? '90');
  const revolveAngle2 = String(pluginToolValues.angle2 ?? '90');
  const revolveOperation: import('../solid/revolveMath').RevolveOperation =
    pluginToolValues.operation === 'join' ||
    pluginToolValues.operation === 'cut' ||
    pluginToolValues.operation === 'intersect'
      ? pluginToolValues.operation
      : 'new';
  const revolveHoveredEdge = useMemo(
    () =>
      revolveActive && pluginHoverAxisLine?.kind === 'edge' && pluginHoverAxisLine.bodyId && pluginHoverAxisLine.edgeName
        ? {
            bodyId: pluginHoverAxisLine.bodyId,
            edgeName: pluginHoverAxisLine.edgeName,
            start: pluginHoverAxisLine.start,
            end: pluginHoverAxisLine.end,
          }
        : null,
    [revolveActive, pluginHoverAxisLine],
  );
  const revolveHoveredSketchLine = useMemo(
    () =>
      revolveActive && pluginHoverAxisLine?.kind === 'sketchLine' && pluginHoverAxisLine.sketchId && pluginHoverAxisLine.lineId
        ? {
            sketchId: pluginHoverAxisLine.sketchId,
            lineId: pluginHoverAxisLine.lineId,
            start: pluginHoverAxisLine.start,
            end: pluginHoverAxisLine.end,
          }
        : null,
    [revolveActive, pluginHoverAxisLine],
  );
  const revolveHoveredDatumAxis =
    revolveActive && pluginHoverDatumAxis
      ? (pluginHoverDatumAxis === 'x' ? 'dat_axis_x' : pluginHoverDatumAxis === 'y' ? 'dat_axis_y' : 'dat_axis_z')
      : null;
  const revolveHoveredCylinderFace = null as { bodyId: string; faceName: string; pickToken?: string; origin: [number, number, number]; dir: [number, number, number] } | null;
  const revolveShowOriginAxes = revolveActive && pluginShowOriginPicker;
  const threadActive = useThreadStore((s) => s.active);
  const threadEditingId = useThreadStore((s) => s.editingId);
  const threadFace = useThreadStore((s) => s.face);
  const threadFaces = useThreadStore((s) => s.faces);
  const threadMateFace = useThreadStore((s) => s.mateFace);
  const threadSeries = useThreadStore((s) => s.series);
  const threadSize = useThreadStore((s) => s.size);
  const threadPitchOverride = useThreadStore((s) => s.pitchOverride);
  const threadSide = useThreadStore((s) => s.side);
  const threadHand = useThreadStore((s) => s.hand);
  const threadFit = useThreadStore((s) => s.fit);
  const threadClearance = useThreadStore((s) => s.clearance);
  const threadClearanceBias = useThreadStore((s) => s.clearanceBias);
  const threadDepth = useThreadStore((s) => s.depth);
  const threadProfile = useThreadStore((s) => s.profile);
  const threadModeled = useThreadStore((s) => s.modeled);
  const threadFullLength = useThreadStore((s) => s.fullLength);
  const threadLength = useThreadStore((s) => s.length);
  const threadOffset = useThreadStore((s) => s.offset);
  const threadFlipEnd = useThreadStore((s) => s.flipEnd);
  const threadLeadIn = useThreadStore((s) => s.leadIn);
  const threadLeadOut = useThreadStore((s) => s.leadOut);
  const threadShankClearance = useThreadStore((s) => s.shankClearance);
  const threadPickingMate = useThreadStore((s) => s.pickingMate);
  const threadCutIntoBodies = useThreadStore((s) => s.cutIntoBodies);
  const threadPickingCutBody = useThreadStore((s) => s.pickingCutBody);
  const threadHoveredCutBodyId = useThreadStore((s) => s.hoveredCutBodyId);
  const threadXray = useThreadStore((s) => s.xray);
  const sweepActive = pluginToolActive && pluginToolId === 'sweep';
  const sweepPick: 'profile' | 'path' =
    sweepActive && pluginToolPickMode?.kind === 'path' ? 'path' : 'profile';
  const sweepProfile = sweepActive
    ? ((pluginToolValues.profile as import('../solid/sweep').SweepProfileSpec | null | undefined) ?? null)
    : null;
  const sweepPath = sweepActive
    ? ((pluginToolValues.path as import('../solid/pipe').PipePathSpec | null | undefined) ?? null)
    : null;
  const sweepHoverPath = sweepActive ? pluginHoverPath : null;
  const sweepDistance = String(pluginToolValues.distance ?? '1');
  const sweepTwist = String(pluginToolValues.twist ?? '0');
  const sweepTaperAngle = String(pluginToolValues.taperAngle ?? '0');
  const sweepOperation = (pluginToolValues.operation as import('../solid/sphere').PrimitiveOperation | undefined) ?? 'new_body';
  const holeActive = useHoleStore((s) => s.active);
  const holeArrow = useHoleStore((s) => s.arrow);
  const holeDiameterArrow = useHoleStore((s) => s.diameterArrow);
  const holePreviewDrag = useHoleStore((s) => s.previewDrag);
  const holeDragHandle = useHoleStore((s) => s.dragHandle);
  const holeDiameterText = useHoleStore((s) => s.diameter);
  const holeDepthText = useHoleStore((s) => s.depth);
  const holeDepthMode = useHoleStore((s) => s.depthMode);
  const holeKind = useHoleStore((s) => s.kind);
  const holeSize = useHoleStore((s) => s.size);
  const holeDrillPoint = useHoleStore((s) => s.drillPoint);
  const holeTeardrop = useHoleStore((s) => s.teardrop);
  const holeTeardropPeak = useHoleStore((s) => s.teardropPeak);
  const holeReversed = useHoleStore((s) => s.reversed);
  const holeOffsetMode = useHoleStore((s) => s.offsetMode);
  const holeOffsetText = useHoleStore((s) => s.offset);
  const holeHeadDiameterText = useHoleStore((s) => s.headDiameter);
  const holeHeadDepthText = useHoleStore((s) => s.headDepth);
  const holeCountersinkAngleText = useHoleStore((s) => s.countersinkAngle);
  const holeXray = useHoleStore((s) => s.xray);
  const holeSpots = useHoleStore((s) => s.spots);
  const holePlacement = useHoleStore((s) => s.placement);
  const holeFaceName = useHoleStore((s) => (s.placement?.kind === 'face' ? s.placement.faceName : ''));
  const holeBodyId = useHoleStore((s) => s.placement?.bodyId ?? '');
  const combineActive = pluginToolActive && pluginToolId === 'combine';
  const combinePick: 'target' | 'tool' | 'clearanceFaces' =
    pluginToolPickMode?.kind === 'faces'
      ? 'clearanceFaces'
      : pluginToolPickMode?.kind === 'bodies'
        ? 'tool'
        : 'target';
  const combineOp: 'join' | 'cut' | 'intersect' =
    pluginToolValues.operation === 'cut' || pluginToolValues.operation === 'intersect'
      ? pluginToolValues.operation
      : 'join';
  const combineTargetBodies = useMemo(() => {
    if (!combineActive) return [] as string[];
    const t = pluginToolValues.target as { bodyId?: string } | null | undefined;
    return t?.bodyId ? [t.bodyId] : [];
  }, [combineActive, pluginToolValues.target]);
  const combineToolBodies = useMemo(() => {
    if (!combineActive) return [] as string[];
    const list = Array.isArray(pluginToolValues.tools)
      ? (pluginToolValues.tools as Array<{ bodyId?: string }>)
      : [];
    return list.map((b) => b?.bodyId ?? '').filter(Boolean);
  }, [combineActive, pluginToolValues.tools]);
  const combineClearanceScope: 'all' | 'faces' =
    pluginToolValues.clearanceScope === 'faces' ? 'faces' : 'all';
  const combineClearanceFaces = useMemo(() => {
    if (!combineActive) return [] as { body: string; name: string }[];
    const list = Array.isArray(pluginToolValues.clearanceFaces)
      ? (pluginToolValues.clearanceFaces as Array<{ bodyId?: string; faceName?: string }>)
      : [];
    return list
      .filter((f) => Boolean(f?.bodyId && f?.faceName))
      .map((f) => ({ body: f.bodyId!, name: f.faceName! }));
  }, [combineActive, pluginToolValues.clearanceFaces]);
  const combineHoveredBodyId = combineActive ? pluginHoverBodyId : null;
  const combineHoveredFace = useMemo(() => {
    if (!combineActive || combinePick !== 'clearanceFaces' || !hoveredFace) return null;
    const colon = hoveredFace.indexOf(':');
    if (colon <= 0) return null;
    return { bodyId: hoveredFace.slice(0, colon), faceName: hoveredFace.slice(colon + 1) };
  }, [combineActive, combinePick, hoveredFace]);
  const patRectActive = pluginToolActive && pluginToolId === 'pattern-rect';
  const patRectMode: 'distance' | 'points' | 'first' =
    pluginToolValues.mode === 'points' ? 'points' : pluginToolValues.mode === 'first' ? 'first' : 'distance';
  const patRectType: 'bodies' | 'faces' = pluginToolValues.type === 'faces' ? 'faces' : 'bodies';
  const patRectBodyIds = useMemo(() => {
    if (!patRectActive) return [] as string[];
    const list = Array.isArray(pluginToolValues.bodies)
      ? (pluginToolValues.bodies as Array<{ bodyId?: string }>)
      : [];
    return list.map((b) => b?.bodyId ?? '').filter(Boolean);
  }, [patRectActive, pluginToolValues.bodies]);
  const patRectFaces = useMemo(() => {
    if (!patRectActive) return [] as { bodyId: string; faceName: string; pickToken?: string; at: [number, number, number]; normal: [number, number, number] }[];
    const list = Array.isArray(pluginToolValues.faces)
      ? (pluginToolValues.faces as Array<{ bodyId?: string; faceName?: string; pickToken?: string; origin?: [number, number, number]; normal?: [number, number, number] }>)
      : [];
    return list
      .filter((f) => Boolean(f?.bodyId))
      .map((f) => ({
        bodyId: f.bodyId!,
        faceName: f.faceName ?? '',
        ...(f.pickToken ? { pickToken: f.pickToken } : {}),
        at: f.origin ?? ([0, 0, 0] as [number, number, number]),
        normal: f.normal ?? ([0, 0, 1] as [number, number, number]),
      }));
  }, [patRectActive, pluginToolValues.faces]);
  const patRectAxis1Start = useMemo(() => {
    const p = pluginToolValues.axis1 as { start?: [number, number, number] | null } | null | undefined;
    return patRectActive && p?.start ? p.start : null;
  }, [patRectActive, pluginToolValues.axis1]);
  const patRectAxis1End = useMemo(() => {
    const p = pluginToolValues.axis1 as { end?: [number, number, number] | null } | null | undefined;
    if (!patRectActive) return null;
    if (p?.end) return p.end;
    if (
      patRectMode !== 'distance' &&
      patRectAxis1Start &&
      pluginToolPickMode?.kind === 'pointPair' &&
      pluginToolPickMode.inputId === 'axis1' &&
      pluginToolPickMode.stage === 'end' &&
      pluginHoverPoint?.point
    ) {
      return pluginHoverPoint.point;
    }
    return null;
  }, [patRectActive, patRectMode, patRectAxis1Start, pluginToolValues.axis1, pluginToolPickMode, pluginHoverPoint]);
  const patRectAxis2Start = useMemo(() => {
    const p = pluginToolValues.axis2 as { start?: [number, number, number] | null } | null | undefined;
    return patRectActive && p?.start ? p.start : null;
  }, [patRectActive, pluginToolValues.axis2]);
  const patRectAxis2End = useMemo(() => {
    const p = pluginToolValues.axis2 as { end?: [number, number, number] | null } | null | undefined;
    if (!patRectActive) return null;
    if (p?.end) return p.end;
    if (
      patRectMode !== 'distance' &&
      patRectAxis2Start &&
      pluginToolPickMode?.kind === 'pointPair' &&
      pluginToolPickMode.inputId === 'axis2' &&
      pluginToolPickMode.stage === 'end' &&
      pluginHoverPoint?.point
    ) {
      return pluginHoverPoint.point;
    }
    return null;
  }, [patRectActive, patRectMode, patRectAxis2Start, pluginToolValues.axis2, pluginToolPickMode, pluginHoverPoint]);
  const patRectAxis1 = useMemo((): import('../solid/patternShared').PatternAxisRef => {
    if (patRectMode !== 'distance' && patRectAxis1Start && patRectAxis1End) {
      const dx = patRectAxis1End[0] - patRectAxis1Start[0];
      const dy = patRectAxis1End[1] - patRectAxis1Start[1];
      const dz = patRectAxis1End[2] - patRectAxis1Start[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-6) {
        return { kind: 'edge', body: '', edgeName: '', start: patRectAxis1Start, end: patRectAxis1End };
      }
    }
    const dirVal = pluginToolValues.axis1Dir as {
      kind?: string;
      datum?: 'x' | 'y' | 'z';
      origin?: [number, number, number];
      direction?: [number, number, number];
    } | null | undefined;
    if (dirVal?.kind === 'datum' && dirVal.datum) {
      return { kind: 'datum', axis: dirVal.datum };
    }
    if (dirVal?.direction && dirVal.direction.length >= 3) {
      const o = dirVal.origin ?? [0, 0, 0];
      const d = dirVal.direction;
      return { kind: 'edge', body: '', edgeName: '', start: o, end: [o[0] + d[0], o[1] + d[1], o[2] + d[2]] };
    }
    return { kind: 'datum', axis: 'x' };
  }, [patRectMode, patRectAxis1Start, patRectAxis1End, pluginToolValues.axis1Dir]);
  const patRectAxis2 = useMemo((): import('../solid/patternShared').PatternAxisRef | null => {
    if (patRectMode !== 'distance' && patRectAxis2Start && patRectAxis2End) {
      const dx = patRectAxis2End[0] - patRectAxis2Start[0];
      const dy = patRectAxis2End[1] - patRectAxis2Start[1];
      const dz = patRectAxis2End[2] - patRectAxis2Start[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-6) {
        return { kind: 'edge', body: '', edgeName: '', start: patRectAxis2Start, end: patRectAxis2End };
      }
    }
    const dirVal = pluginToolValues.axis2Dir as {
      kind?: string;
      datum?: 'x' | 'y' | 'z';
      origin?: [number, number, number];
      direction?: [number, number, number];
    } | null | undefined;
    if (dirVal?.kind === 'datum' && dirVal.datum) {
      return { kind: 'datum', axis: dirVal.datum };
    }
    if (dirVal?.direction && dirVal.direction.length >= 3) {
      const o = dirVal.origin ?? [0, 0, 0];
      const d = dirVal.direction;
      return { kind: 'edge', body: '', edgeName: '', start: o, end: [o[0] + d[0], o[1] + d[1], o[2] + d[2]] };
    }
    return null;
  }, [patRectMode, patRectAxis2Start, patRectAxis2End, pluginToolValues.axis2Dir]);
  const patRectLivePointDist = (
    start: [number, number, number] | null,
    end: [number, number, number] | null,
  ): string | null => {
    if (!start || !end) return null;
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const dz = end[2] - start[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return '0';
    if (patRectMode !== 'points') return String(Math.round(len * 100) / 100);
    const u: [number, number, number] = [dx / len, dy / len, dz / len];
    let min = Infinity;
    let max = -Infinity;
    const scan = (positions: Float32Array) => {
      for (let i = 0; i + 2 < positions.length; i += 3) {
        const t =
          (positions[i]! - start[0]) * u[0] +
          (positions[i + 1]! - start[1]) * u[1] +
          (positions[i + 2]! - start[2]) * u[2];
        if (t < min) min = t;
        if (t > max) max = t;
      }
    };
    if (patRectType === 'faces') {
      for (const f of patRectFaces) {
        const solid = solids.find((s) => s.bodyId === f.bodyId);
        const face = solid?.faces.find((sf) => sf.faceName === f.faceName);
        if (face) scan(face.positions);
      }
    } else {
      const picked = new Set(patRectBodyIds);
      for (const solid of solids) {
        if (!picked.has(solid.bodyId)) continue;
        for (const face of solid.faces) scan(face.positions);
      }
    }
    let eff = len;
    if (Number.isFinite(min) && Number.isFinite(max)) {
      const span = Math.max(0, max - min);
      if (min >= -0.5 && max <= len + 0.5) {
        const deltaLast = len - min - max;
        if (Math.abs(deltaLast) > 1e-3) eff = deltaLast;
      } else if (len > span + 1e-3) {
        eff = len - span;
      }
    }
    return String(Math.round(eff * 100) / 100);
  };
  const patRectDraggingAxis1End =
    patRectActive &&
    patRectMode !== 'distance' &&
    pluginToolPickMode?.kind === 'pointPair' &&
    pluginToolPickMode.inputId === 'axis1' &&
    pluginToolPickMode.stage === 'end' &&
    Boolean(patRectAxis1Start && patRectAxis1End);
  const patRectDraggingAxis2End =
    patRectActive &&
    patRectMode !== 'distance' &&
    pluginToolPickMode?.kind === 'pointPair' &&
    pluginToolPickMode.inputId === 'axis2' &&
    pluginToolPickMode.stage === 'end' &&
    Boolean(patRectAxis2Start && patRectAxis2End);
  const patRectCount1 = String(pluginToolValues.count1 ?? '3');
  const patRectDist1 = patRectDraggingAxis1End
    ? (patRectLivePointDist(patRectAxis1Start, patRectAxis1End) ?? String(pluginToolValues.distance1 ?? '30'))
    : patRectMode === 'points' && !patRectAxis1End
      ? '0'
      : String(pluginToolValues.distance1 ?? '30');
  const patRectSp1: 'spacing' | 'extent' =
    patRectMode === 'points' ? 'extent' : patRectMode === 'first' ? 'spacing' : pluginToolValues.stepType === 'spacing' ? 'spacing' : 'extent';
  const patRectDir1 = 'oneSide' as const;
  const patRectCount2 = patRectDraggingAxis2End
    ? String(Math.max(2, Number(pluginToolValues.count2 ?? 1) || 1))
    : String(pluginToolValues.count2 ?? '1');
  const patRectDist2 = patRectDraggingAxis2End
    ? (patRectLivePointDist(patRectAxis2Start, patRectAxis2End) ?? String(pluginToolValues.distance2 ?? '0'))
    : patRectMode === 'points' && !patRectAxis2End
      ? '0'
      : String(pluginToolValues.distance2 ?? '0');
  const patRectShowAxis3 = patRectActive && Boolean(pluginToolValues.showAxis3);
  const patRectAxis3Start = useMemo(() => {
    const p = pluginToolValues.axis3 as { start?: [number, number, number] | null } | null | undefined;
    return patRectShowAxis3 && p?.start ? p.start : null;
  }, [patRectShowAxis3, pluginToolValues.axis3]);
  const patRectAxis3End = useMemo(() => {
    const p = pluginToolValues.axis3 as { end?: [number, number, number] | null } | null | undefined;
    if (!patRectShowAxis3) return null;
    if (p?.end) return p.end;
    if (
      patRectMode !== 'distance' &&
      patRectAxis3Start &&
      pluginToolPickMode?.kind === 'pointPair' &&
      pluginToolPickMode.inputId === 'axis3' &&
      pluginToolPickMode.stage === 'end' &&
      pluginHoverPoint?.point
    ) {
      return pluginHoverPoint.point;
    }
    return null;
  }, [patRectShowAxis3, patRectMode, patRectAxis3Start, pluginToolValues.axis3, pluginToolPickMode, pluginHoverPoint]);
  const patRectAxis3 = useMemo((): import('../solid/patternShared').PatternAxisRef | null => {
    if (!patRectShowAxis3) return null;
    if (patRectMode !== 'distance' && patRectAxis3Start && patRectAxis3End) {
      const dx = patRectAxis3End[0] - patRectAxis3Start[0];
      const dy = patRectAxis3End[1] - patRectAxis3Start[1];
      const dz = patRectAxis3End[2] - patRectAxis3Start[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-6) {
        return { kind: 'edge', body: '', edgeName: '', start: patRectAxis3Start, end: patRectAxis3End };
      }
    }
    const dirVal = pluginToolValues.axis3Dir as {
      kind?: string;
      datum?: 'x' | 'y' | 'z';
      origin?: [number, number, number];
      direction?: [number, number, number];
    } | null | undefined;
    if (dirVal?.kind === 'datum' && dirVal.datum) {
      return { kind: 'datum', axis: dirVal.datum };
    }
    if (dirVal?.direction && dirVal.direction.length >= 3) {
      const o = dirVal.origin ?? [0, 0, 0];
      const d = dirVal.direction;
      return { kind: 'edge', body: '', edgeName: '', start: o, end: [o[0] + d[0], o[1] + d[1], o[2] + d[2]] };
    }
    return null;
  }, [patRectShowAxis3, patRectMode, patRectAxis3Start, patRectAxis3End, pluginToolValues.axis3Dir]);
  const patRectDraggingAxis3End =
    patRectShowAxis3 &&
    patRectMode !== 'distance' &&
    pluginToolPickMode?.kind === 'pointPair' &&
    pluginToolPickMode.inputId === 'axis3' &&
    pluginToolPickMode.stage === 'end' &&
    Boolean(patRectAxis3Start && patRectAxis3End);
  const patRectCount3 = !patRectShowAxis3
    ? '1'
    : patRectDraggingAxis3End
      ? String(Math.max(2, Number(pluginToolValues.count3 ?? 1) || 1))
      : String(pluginToolValues.count3 ?? '1');
  const patRectDist3 = !patRectShowAxis3
    ? '0'
    : patRectDraggingAxis3End
      ? (patRectLivePointDist(patRectAxis3Start, patRectAxis3End) ?? String(pluginToolValues.distance3 ?? '0'))
      : patRectMode === 'points' && !patRectAxis3End
        ? '0'
        : String(pluginToolValues.distance3 ?? '0');
  const patRectSp2: 'spacing' | 'extent' = patRectSp1;
  const patRectDir2 = 'oneSide' as const;
  const patRectHoveredBodyId = patRectActive ? pluginHoverBodyId : null;
  const patRectHoveredFace = null as import('../solid/patternShared').PatternHoveredFace | null;
  const patRectHoveredEdge = useMemo(
    (): import('../solid/patternShared').PatternHoveredEdge | null =>
      patRectActive && pluginHoverEdge ? { bodyId: pluginHoverEdge.body, edgeName: pluginHoverEdge.name } : null,
    [patRectActive, pluginHoverEdge],
  );
  const patCircActive = pluginToolActive && pluginToolId === 'pattern-circ';
  const patCircType: 'bodies' | 'faces' =
    patCircActive && pluginToolValues.type === 'faces' ? 'faces' : 'bodies';
  const patCircBodyIds = useMemo(() => {
    if (!patCircActive) return [] as string[];
    const list = Array.isArray(pluginToolValues.bodies)
      ? (pluginToolValues.bodies as Array<{ bodyId?: string }>)
      : [];
    return list.map((b) => b?.bodyId ?? '').filter(Boolean);
  }, [patCircActive, pluginToolValues.bodies]);
  const patCircFaces = useMemo((): import('../solid/patternShared').PatternFaceSelection[] => {
    if (!patCircActive) return [];
    const list = Array.isArray(pluginToolValues.faces)
      ? (pluginToolValues.faces as Array<{
          bodyId?: string;
          faceName?: string;
          pickToken?: string;
          origin?: [number, number, number];
          normal?: [number, number, number];
        }>)
      : [];
    return list
      .filter((f) => Boolean(f?.bodyId))
      .map((f) => ({
        bodyId: f.bodyId!,
        faceName: f.faceName ?? '',
        ...(f.pickToken ? { pickToken: f.pickToken } : {}),
        at: f.origin ?? ([0, 0, 0] as [number, number, number]),
        normal: f.normal ?? ([0, 0, 1] as [number, number, number]),
      }));
  }, [patCircActive, pluginToolValues.faces]);
  const patCircAxis = useMemo((): import('../solid/patternShared').PatternAxisRef | null => {
    if (!patCircActive) return null;
    const ax = pluginToolValues.axis as {
      kind?: string;
      datum?: 'x' | 'y' | 'z';
      isPlanarFace?: boolean;
      origin?: [number, number, number];
      direction?: [number, number, number];
      body?: string;
      edgeName?: string;
    } | null | undefined;
    if (!ax || !Array.isArray(ax.direction)) return null;
    if (ax.kind === 'datum' && ax.datum) {
      return { kind: 'datum', axis: ax.datum };
    }
    const ctr = pluginToolValues.center as { point?: [number, number, number] } | null | undefined;
    const liveOrigin: [number, number, number] | null = ax.isPlanarFace
      ? ctr?.point ??
        (pluginToolPickMode?.kind === 'point' && pluginToolPickMode.inputId === 'center' && pluginHoverPoint?.point
          ? pluginHoverPoint.point
          : null)
      : (ax.origin ?? [0, 0, 0]);
    if (!liveOrigin) return null;
    const d = ax.direction;
    return {
      kind: 'edge',
      body: ax.body ?? '',
      edgeName: ax.edgeName ?? '',
      start: liveOrigin,
      end: [liveOrigin[0] + d[0], liveOrigin[1] + d[1], liveOrigin[2] + d[2]],
    };
  }, [patCircActive, pluginToolValues.axis, pluginToolValues.center, pluginToolPickMode, pluginHoverPoint]);
  const patCircCount = String(pluginToolValues.count ?? '4');
  const patCircPatternType: 'full' | 'partial' | 'symmetric' =
    pluginToolValues.patternType === 'partial'
      ? 'partial'
      : pluginToolValues.patternType === 'symmetric'
        ? 'symmetric'
        : 'full';
  const patCircAngle = String(pluginToolValues.angle ?? '180');
  const patCircFlip = Boolean(pluginToolValues.flip);
  const patCircShowOriginAxes = patCircActive && pluginShowOriginPicker;
  const patCircHoveredBodyId = patCircActive ? pluginHoverBodyId : null;
  const patCircHoveredFace = null as import('../solid/patternShared').PatternHoveredFace | null;
  const patCircHoveredEdge = useMemo(
    (): import('../solid/patternShared').PatternHoveredEdge | null =>
      patCircActive && pluginHoverEdge ? { bodyId: pluginHoverEdge.body, edgeName: pluginHoverEdge.name } : null,
    [patCircActive, pluginHoverEdge],
  );
  const patCircHoveredCylinderFace = null as import('../solid/patternShared').PatternHoveredFace | null;
  const patPathActive = pluginToolActive && pluginToolId === 'pattern-path';
  const patPathType: 'bodies' | 'faces' = patPathActive && pluginToolValues.type === 'faces' ? 'faces' : 'bodies';
  const patPathBodyIds = useMemo(() => {
    if (!patPathActive) return [] as string[];
    const list = Array.isArray(pluginToolValues.bodies)
      ? (pluginToolValues.bodies as { bodyId?: string }[])
      : [];
    return list.map((b) => b?.bodyId ?? '').filter(Boolean);
  }, [patPathActive, pluginToolValues.bodies]);
  const patPathFaces = useMemo((): import('../solid/patternShared').PatternFaceSelection[] => {
    if (!patPathActive || patPathType !== 'faces') return [];
    const list = Array.isArray(pluginToolValues.faces)
      ? (pluginToolValues.faces as import('../plugins/types').PluginFaceValue[])
      : [];
    return list.map((f) => ({
      bodyId: f.bodyId,
      faceName: f.faceName,
      at: f.origin,
      normal: f.normal,
      ...(f.pickToken ? { pickToken: f.pickToken } : {}),
    }));
  }, [patPathActive, patPathType, pluginToolValues.faces]);
  const patPathPath = useMemo((): import('../solid/patternPath').PatternPathRef | null => {
    if (!patPathActive) return null;
    const raw = pluginToolValues.path as import('../plugins/types').PluginPathValue | null | undefined;
    return raw && Array.isArray(raw.points) && raw.points.length >= 2 ? raw : null;
  }, [patPathActive, pluginToolValues.path]);
  const patPathHoveredPath = useMemo((): import('../solid/patternPath').PatternPathRef | null => {
    if (!patPathActive || !pluginHoverPath || !Array.isArray(pluginHoverPath.points) || pluginHoverPath.points.length < 2) {
      return null;
    }
    return pluginHoverPath;
  }, [patPathActive, pluginHoverPath]);
  const patPathHoveredBodyId = patPathActive ? pluginHoverBodyId : null;
  const patPathHoveredFace = null as import('../solid/patternShared').PatternHoveredFace | null;
  const patPathCount = String(pluginToolValues.count ?? '4');
  const patPathDistance = String(pluginToolValues.distance ?? '0');
  const patPathSpacing: 'extent' | 'spacing' =
    pluginToolValues.spacingType === 'spacing' ? 'spacing' : 'extent';
  const patPathDirection: 'oneSide' | 'symmetric' =
    pluginToolValues.directionType === 'symmetric' ? 'symmetric' : 'oneSide';
  const patPathOrientation: 'pathDirection' | 'keepOrientation' | 'identical' =
    pluginToolValues.orientation === 'pathDirection'
      ? 'pathDirection'
      : pluginToolValues.orientation === 'keepOrientation'
        ? 'keepOrientation'
        : 'identical';
  const patPathStartPoint = (() => {
    const n = Number(pluginToolValues.startPoint ?? 0);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
  })();
  const patPathFlip = Boolean(pluginToolValues.flip);
  const skPatPathActive = useSketchPatternPathStore((s) => s.active);
  const skPatPathSketchId = useSketchPatternPathStore((s) => s.sketchId);
  const skPatPathObjectIds = useSketchPatternPathStore((s) => s.objectIds);
  const skPatPathSolidEdges = useSketchPatternPathStore((s) => s.solidEdges);
  const skPatPathHoveredObjectId = useSketchPatternPathStore((s) => s.hoveredObjectId);
  const skPatPathPath = useSketchPatternPathStore((s) => s.path);
  const skPatPathHoveredPath = useSketchPatternPathStore((s) => s.hoveredPath);
  const skPatPathCount = useSketchPatternPathStore((s) => s.count);
  const skPatPathDistance = useSketchPatternPathStore((s) => s.distance);
  const skPatPathSpacing = useSketchPatternPathStore((s) => s.spacingType);
  const skPatPathDirection = useSketchPatternPathStore((s) => s.directionType);
  const skPatPathOrientation = useSketchPatternPathStore((s) => s.orientation);
  const skPatPathStartPoint = useSketchPatternPathStore((s) => s.startPoint);
  const skPatPathFlip = useSketchPatternPathStore((s) => s.flip);
  const sectionActive = useSectionAnalysisStore((s) => s.active);
  const sectionEditingId = useSectionAnalysisStore((s) => s.editingId);
  const sectionOrigin = useSectionAnalysisStore((s) => s.origin);
  const sectionNormal = useSectionAnalysisStore((s) => s.normal);
  const sectionOffset = useSectionAnalysisStore((s) => s.offset);
  const sectionFlipped = useSectionAnalysisStore((s) => s.flipped);
  const sectionArrowAtClick = useSectionAnalysisStore((s) => s.arrowAtClick);
  const sectionHoveredDatum = useSectionAnalysisStore((s) => s.hoveredDatum);
  const sectionHoveredFace = useSectionAnalysisStore((s) => s.hoveredFace);
  const sectionHoveredConstructionId = useSectionAnalysisStore((s) => s.hoveredConstructionId);
  const printOrientActive = usePrintOrientationStore((s) => s.active);
  const printOrientTargetBodyId = usePrintOrientationStore((s) => s.targetBodyId);
  const printOrientHoveredFace = usePrintOrientationStore((s) => s.hoveredFace);
  const printOrientBrowserHoveredBodyId = usePrintOrientationStore((s) => s.browserHoveredBodyId);
  const printOrientShowOrigin = usePrintOrientationStore((s) => s.showOrigin);
  const printOrientHoveredOriginPlane = usePrintOrientationStore((s) => s.hoveredOriginPlane);
  const overhangActive = useOverhangStore((s) => s.active);
  const overhangThresholdDeg = useOverhangStore((s) => s.thresholdOverrideDeg);
  const physicsActive = usePhysicsStore((s) => s.active);
  const measureActive = useMeasureStore((s) => s.active);
  const measureSelections = useMeasureStore((s) => s.selections);
  const measureHovered = useMeasureStore((s) => s.hovered);
  const constructionActive = useConstructionPlaneStore((s) => s.active);
  const constructionTool = useConstructionPlaneStore((s) => s.tool);
  const constructionEditingId = useConstructionPlaneStore((s) => s.editingId);
  const constructionOffsetBase = useConstructionPlaneStore((s) => s.offsetBase);
  const constructionOffsetDistance = useConstructionPlaneStore((s) => s.offsetDistance);
  const constructionOffsetFlipped = useConstructionPlaneStore((s) => s.offsetFlipped);
  const constructionAngleAxis = useConstructionPlaneStore((s) => s.angleAxis);
  const constructionAngleRefPlane = useConstructionPlaneStore((s) => s.angleRefPlane);
  const constructionAngleValue = useConstructionPlaneStore((s) => s.angleValue);
  const constructionAngleRefPicking = useConstructionPlaneStore((s) => s.angleRefPicking);
  const constructionMidplane1 = useConstructionPlaneStore((s) => s.midplane1);
  const constructionMidplane2 = useConstructionPlaneStore((s) => s.midplane2);
  const constructionPathRef = useConstructionPlaneStore((s) => s.pathRef);
  const constructionPathDistance = useConstructionPlaneStore((s) => s.pathDistance);
  const constructionHoveredPath = useConstructionPlaneStore((s) => s.hoveredPath);
  const constructionTwoEdge1 = useConstructionPlaneStore((s) => s.twoEdge1);
  const constructionTwoEdge2 = useConstructionPlaneStore((s) => s.twoEdge2);
  const constructionPoint1 = useConstructionPlaneStore((s) => s.point1);
  const constructionPoint2 = useConstructionPlaneStore((s) => s.point2);
  const constructionPoint3 = useConstructionPlaneStore((s) => s.point3);
  const constructionHoveredPoint = useConstructionPlaneStore((s) => s.hoveredPoint);
  const constructionTangentFace = useConstructionPlaneStore((s) => s.tangentFace);
  const constructionTangentAngle = useConstructionPlaneStore((s) => s.tangentAngle);
  const constructionHoveredTangentFace = useConstructionPlaneStore((s) => s.hoveredTangentFace);
  const constructionHoveredFace = useConstructionPlaneStore((s) => s.hoveredFace);
  const constructionHoveredDatum = useConstructionPlaneStore((s) => s.hoveredDatum);
  const constructionHoveredDatumAxis = useConstructionPlaneStore((s) => s.hoveredDatumAxis);
  const constructionHoveredEdge = useConstructionPlaneStore((s) => s.hoveredEdge);
  const constructionHoveredSketchLine = useConstructionPlaneStore((s) => s.hoveredSketchLine);
  const constructionHoveredId = useConstructionPlaneStore((s) => s.hoveredConstructionId);
  const constructionPreviewBounds = useConstructionPlaneStore((s) => s.previewBounds);
  const constructionShowOriginPicker = useConstructionPlaneStore((s) => s.showOriginPicker);
  const assetPlaceActive = useAssetPlaceStore((s) => s.active);
  const assetPlaceStep = useAssetPlaceStore((s) => s.step);
  const assetPlaceShowOrigin = useAssetPlaceStore((s) => s.showOrigin);
  const assetPlaceEditingGroupId = useAssetPlaceStore((s) => s.editingGroupId);
  const assetPlaceSketchId = useAssetPlaceStore((s) => s.sketchId);
  const themeMode = useThemeStore((s) => s.mode);
  const themeOverrides = useThemeStore((s) => s.overrides);
  const selectedFeatureId = featureIdOf(selectionItems);
  const displaySolids = screenSolids(
    deferSolidTextBrep ? null : previewSolids,
    solidTextShown,
  );

  useEffect(() => {
    markSceneDirtyRef.current();
  });

  useEffect(() => {
    const swapFaceGeometry = (bodyId: string, kernelFaceIndex: number, positions: Float32Array, normals: Float32Array, indices: Uint32Array) => {
      const entry = solidKernelFaceMapRef.current.get(`${bodyId}|${kernelFaceIndex}`);
      if (!entry) return;
      const oldGeom = entry.mesh.geometry;
      const nextGeom = new THREE.BufferGeometry();
      nextGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      nextGeom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      nextGeom.setIndex(new THREE.BufferAttribute(indices, 1));
      if (!hasKernelNormals(normals, positions.length)) {
        nextGeom.computeVertexNormals();
      }
      ensureBoxProjectedUvs(nextGeom);
      entry.mesh.geometry = nextGeom;
      for (const child of xrayGroupRef.current.children) {
        const overlay = child as THREE.Mesh;
        if (overlay.userData?.sourceMesh === entry.mesh) {
          overlay.geometry = nextGeom;
        }
      }
      oldGeom.dispose();
    };

    const swapEdgeGeometry = (bodyId: string, edgeName: string, points: Float32Array) => {
      const line = solidEdgeLineMapRef.current.get(`${bodyId}|${edgeName}`);
      if (!line || points.length < 6) return;
      const oldGeom = line.geometry;
      const nextGeom = new LineGeometry();
      nextGeom.setPositions(Array.from(points));
      line.geometry = nextGeom;
      line.computeLineDistances();
      oldGeom.dispose();
    };

    const evictOverBudget = (protectedFaces: ReadonlySet<string>, protectedEdges: ReadonlySet<string>) => {
      const evictedFaceKeys = evictRefinedLru(
        refinedFaceDataRef.current,
        (entry) => entry.positions.length / 3,
        MAX_REFINED_FACE_VERTICES,
        protectedFaces,
      );
      const evictedEdgeKeys = evictRefinedLru(
        refinedEdgeDataRef.current,
        (points) => points.length / 3,
        MAX_REFINED_EDGE_POINTS,
        protectedEdges,
      );
      if (evictedFaceKeys.length === 0 && evictedEdgeKeys.length === 0) return;

      const currentSolids = useKernelStore.getState().solids;
      const solidMap = new Map(currentSolids.map((s) => [s.bodyId, s] as const));

      for (const fKey of evictedFaceKeys) {
        const meta = activeRefinedFacesRef.current.get(fKey);
        activeRefinedFacesRef.current.delete(fKey);
        zoomRefinedFaceTiersRef.current.delete(fKey);
        if (!meta) continue;
        const face = solidMap.get(meta.bodyId)?.faces.find((f) => f.kernelFaceIndex === meta.kernelFaceIndex);
        if (face) swapFaceGeometry(meta.bodyId, meta.kernelFaceIndex, face.positions, face.normals, face.indices);
      }
      for (const eKey of evictedEdgeKeys) {
        const meta = activeRefinedEdgesRef.current.get(eKey);
        activeRefinedEdgesRef.current.delete(eKey);
        zoomRefinedEdgeTiersRef.current.delete(eKey);
        if (!meta) continue;
        const edge = solidMap.get(meta.bodyId)?.edges.find((e) => e.edgeName === meta.edgeName);
        if (edge) swapEdgeGeometry(meta.bodyId, meta.edgeName, edge.points);
      }
    };

    if (zoomRefineGenerationRef.current !== kernelGeneration) {
      zoomRefineGenerationRef.current = kernelGeneration;
      zoomRefinedFaceTiersRef.current.clear();
      zoomRefinedEdgeTiersRef.current.clear();
      activeRefinedFacesRef.current.clear();
      activeRefinedEdgesRef.current.clear();
      refinedFaceDataRef.current.clear();
      refinedEdgeDataRef.current.clear();
    }

    const runRefine = () => {
      if (isPointerDownRef.current) return;
      if (kernelStatus !== 'ready' || previewSolids || !kernelAcceptsModelEdits()) return;
      const cam = activeCameraRef.current;
      const ctrl = cameraController;
      if (!cam || !ctrl) return;
      const docSnapshot = useDocumentStore.getState().document;
      const bodiesMap = docSnapshot.bodies;
      const visibleSolids = solids.filter((s) => bodiesMap[s.bodyId]?.visible !== false);
      if (visibleSolids.length === 0) return;

      const bounds = boundsOfSolids(visibleSolids);
      if (!bounds) return;
      const modelSpan = Math.hypot(
        bounds.max[0] - bounds.min[0],
        bounds.max[1] - bounds.min[1],
        bounds.max[2] - bounds.min[2],
      );
      const visibleHeightMm = isOrthographicCamera(cam)
        ? Math.abs(cam.top - cam.bottom) / Math.max(cam.zoom, 1e-4)
        : 2 * Math.max(cam.position.distanceTo(ctrl.target), 1e-3) * Math.tan((cam.fov * Math.PI) / 360);

      const spec = zoomLodForView(visibleHeightMm, modelSpan);
      if (!spec) {
        // Keep already-refined faces and edges smooth when zooming back out;
        // memory stays bounded by the LRU cap in evictOverBudget().
        return;
      }

      const targets = selectVisibleRefinementTargets(
        visibleSolids,
        (bodyId) => bodiesMap[bodyId]?.visible === false,
        cam,
        ctrl.target,
        visibleHeightMm * 0.15,
        spec,
        zoomRefinedFaceTiersRef.current,
        zoomRefinedEdgeTiersRef.current,
      );
      if (targets.length === 0) return;

      const genAtDispatch = kernelGeneration;
      void refineViewportRegion(docSnapshot, genAtDispatch, targets, spec.tolerance, spec.angleDeg).then((patches: RefinedRegionPatch[]) => {
        if (patches.length === 0 || zoomRefineGenerationRef.current !== genAtDispatch) return;
        if (isPointerDownRef.current || performance.now() - lastCamMoveMsRef.current < 220) {
          schedule();
          return;
        }
        const protectedFaces = new Set<string>();
        const protectedEdges = new Set<string>();
        for (const p of patches) {
          for (const f of p.faces) {
            const fKey = `${p.bodyId}|${f.kernelFaceIndex}`;
            protectedFaces.add(fKey);
            zoomRefinedFaceTiersRef.current.set(fKey, spec.tier);
            activeRefinedFacesRef.current.set(fKey, { bodyId: p.bodyId, kernelFaceIndex: f.kernelFaceIndex });
            // Re-insert so this key moves to the most-recently-used end of the Map.
            refinedFaceDataRef.current.delete(fKey);
            refinedFaceDataRef.current.set(fKey, {
              positions: f.positions,
              normals: f.normals,
              indices: f.indices,
            });
            swapFaceGeometry(p.bodyId, f.kernelFaceIndex, f.positions, f.normals, f.indices);
          }
          for (const e of p.edges) {
            const eKey = `${p.bodyId}|${e.edgeName}`;
            protectedEdges.add(eKey);
            zoomRefinedEdgeTiersRef.current.set(eKey, spec.tier);
            activeRefinedEdgesRef.current.set(eKey, { bodyId: p.bodyId, edgeName: e.edgeName });
            refinedEdgeDataRef.current.delete(eKey);
            refinedEdgeDataRef.current.set(eKey, e.points);
            swapEdgeGeometry(p.bodyId, e.edgeName, e.points);
          }
        }
        evictOverBudget(protectedFaces, protectedEdges);
        zoomRefineVersionRef.current += 1;
        setZoomRefineTick((v) => v + 1);
        markSceneDirtyRef.current();
      });
    };

    const schedule = () => {
      if (zoomRefineTimerRef.current) clearTimeout(zoomRefineTimerRef.current);
      zoomRefineTimerRef.current = setTimeout(runRefine, 280);
    };
    scheduleZoomRefineRef.current = schedule;
    schedule();
    return () => {
      if (zoomRefineTimerRef.current) {
        clearTimeout(zoomRefineTimerRef.current);
        zoomRefineTimerRef.current = null;
      }
    };
  }, [solids, kernelGeneration, kernelStatus, previewSolids, cameraController]);

  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const solidGroupRef = useRef<THREE.Group>(new THREE.Group());
  /** Selected faces drawn again with the depth test off, so they read through the solid. */
  const xrayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const faceMeshesMap = useRef<Map<string, THREE.Mesh>>(new Map());
  const originRef = useRef<THREE.Group | null>(null);
  const pickPlanePreviewIsDatumRef = useRef(true);
  const [hoveredSplineHandle, setHoveredSplineHandle] = useState<{
    sketchId: string;
    splineId: string;
    index: number;
    end: 'plus' | 'minus';
  } | null>(null);
  const splineHandleDragRef = useRef<{
    sketchId: string;
    splineId: string;
    index: number;
    end: 'plus' | 'minus';
    plane: PlaneId;
    placement: SketchPlacement | null;
    centerUv: [number, number];
    baseDocument: DocumentModel;
    hasMoved: boolean;
    lastTangent: [number, number] | null;
  } | null>(null);
  const viewCubeHudRef = useRef<ViewCubeHUD | null>(null);
  const viewCubePrefs = useSettingsStore((s) => s.viewCube);
  const [viewCubeMenu, setViewCubeMenu] = useState<{ x: number; y: number } | null>(null);
  const [viewCubeAdjustOpen, setViewCubeAdjustOpen] = useState(false);
  const [viewCubeAnchor, setViewCubeAnchor] = useState<ViewCubeAdjustAnchor | null>(null);

  useEffect(() => {
    viewCubeHudRef.current?.setPrefs(viewCubePrefs);
  }, [viewCubePrefs]);

  useEffect(() => {
    viewCubeHudRef.current?.setAdjustMode(viewCubeAdjustOpen);
    if (!viewCubeAdjustOpen) setViewCubeAnchor(null);
  }, [viewCubeAdjustOpen]);
  const gridRef = useRef<SketchGrid | null>(null);
  const groundGridRef = useRef<SketchGrid | null>(null);
  const inkRef = useRef<THREE.Group>(new THREE.Group());
  const inkOverlayRef = useRef<THREE.Group>(new THREE.Group());
  const committedVerticesRef = useRef<THREE.Vector3[]>([]);
  const edgeRef = useRef<THREE.Group>(new THREE.Group());
  const megaEdgeRef = useRef<THREE.Group>(new THREE.Group());
  const curveOutlineRef = useRef<THREE.Group>(new THREE.Group());
  const displaySolidsRef = useRef(displaySolids);
  const displaySolidsVersionRef = useRef(0);
  if (displaySolidsRef.current !== displaySolids) {
    displaySolidsRef.current = displaySolids;
    displaySolidsVersionRef.current += 1;
  }
  const curvesRef = useRef<{ item: CurveRef; points: THREE.Vector3[]; box: THREE.Box3 }[]>([]);
  const pressRef = useRef<{
    x: number;
    y: number;
    shift: boolean;
    ctrl: boolean;
    meta: boolean;
    moved: boolean;
    orbit: boolean;
    sketchEntity?: boolean;
  } | null>(null);
  const activeTouchesRef = useRef<Set<number>>(new Set());
  const penPointersRef = useRef<Set<number>>(new Set());
  const multiTouchRef = useRef(false);
  const touchGestureRef = useRef<FingerGesture | null>(null);
  const touchAimRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    fingerX: number;
    fingerY: number;
    el: HTMLDivElement;
    target: EventTarget;
  } | null>(null);
  const commitTouchAimRef = useRef<((aim: NonNullable<typeof touchAimRef.current>) => void) | null>(null);
  const replayingAimRef = useRef(false);
  const fingerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return useTouchShiftStore.subscribe((state, prev) => {
      const wasActive = prev.held || prev.locked;
      const isActive = state.held || state.locked;
      if (wasActive && !isActive) {
        const aim = touchAimRef.current;
        if (aim) {
          touchAimRef.current = null;
          commitTouchAimRef.current?.(aim);
        }
      }
    });
  }, []);
  const navigationSettings = useSettingsStore((s) => s.navigation);
  const keybindings = useToolbarStore((s) => s.keybindings);
  useEffect(() => {
    if (!cameraController) return;
    cameraController.setOptions({
      suppressShiftLeftOrbit: () =>
        useFilletStore.getState().active ||
        useChamferStore.getState().active ||
        useExtrudeStore.getState().active,
      navigation: navigationSettings,
      customNavBindings: getCustomNavBindings(keybindings),
    });
  }, [cameraController, navigationSettings, keybindings]);

  const selectionMode = useSelectionStore((s) => s.selectionMode);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [lasso, setLasso] = useState<{ x: number; y: number }[] | null>(null);
  const lassoRef = useRef<{ x: number; y: number }[] | null>(null);
  const [swipeTrail, setSwipeTrail] = useState<{
    points: { x: number; y: number }[];
    throughAll: boolean;
    hitCount: number;
    mode?: 'edge' | 'extrude' | 'face';
  } | null>(null);
  const swipeSelectRef = useRef<{
    pointerId: number;
    tool: 'fillet' | 'chamfer' | 'extrude' | 'face';
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    active: boolean;
    throughAll: boolean;
    lockedPlane: SwipePlane | null;
    candidatePlanes: SwipePlane[] | null;
    candidates: SwipeEdgeCandidate[] | null;
    omittedLoopKey: string | null;
    lockedLoopPlane: SwipeLoopPlane | null;
    swipedKeys: Set<string>;
    points: { x: number; y: number }[];
    hitCount: number;
    clickPointer: ToolPointer;
    clickEl: HTMLDivElement;
  } | null>(null);
  const profileRef = useRef<THREE.Group>(new THREE.Group());
  const previewRef = useRef<THREE.Group>(new THREE.Group());
  const arrowsRef = useRef<ExtrudeArrow[]>([]);
  const previewHold = useRef<number | null>(null);
  const facePullSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const facePullSettleKeyRef = useRef<string | null>(null);
  const facePullReleaseTriggerRef = useRef<(() => void) | null>(null);
  const extrudeWasActive = useRef(false);
  const recipeWhileExtruding = useRef('');
  const filletPreviewRef = useRef<THREE.Group>(new THREE.Group());
  const filletGroupRef = useRef<THREE.Group>(new THREE.Group());
  const vertexMarkersGroupRef = useRef<THREE.Group>(new THREE.Group());
  const filletArrowRef = useRef<{ arrow: ExtrudeArrow; arrows: ExtrudeArrow[]; frame: FilletGizmoFrame } | null>(null);
  const chamferPreviewRef = useRef<THREE.Group>(new THREE.Group());
  const chamferGroupRef = useRef<THREE.Group>(new THREE.Group());
  const chamferArrowsRef = useRef<ExtrudeArrow[]>([]);
  const combineOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const combinePickGroupRef = useRef<THREE.Group>(new THREE.Group());
  const splitBodyOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const mirrorPickGroupRef = useRef<THREE.Group>(new THREE.Group());
  const sectionCapGroupRef = useRef<THREE.Group>(new THREE.Group());
  const rebuildSectionCapsRef = useRef<((transforms?: ReadonlyMap<string, THREE.Matrix4>) => void) | null>(null);
  const sectionTransformsRef = useRef<ReadonlyMap<string, THREE.Matrix4> | undefined>(undefined);
  const lastSectionMatSigRef = useRef<string>('');
  const sectionOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const printOrientOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const overhangOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const refreshOverhangOverlayRef = useRef<() => void>(() => {});
  const sectionArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const sectionArrowsRef = useRef<ExtrudeArrow[]>([]);
  const sectionBallRef = useRef<THREE.Group | null>(null);
  const draftPreviewGroupRef = useRef<THREE.Group>(new THREE.Group());
  const draftPreviewBodyIdRef = useRef<string | null>(null);
  const draftPreviewHoldSolidsRef = useRef<readonly unknown[] | null>(null);
  const pluginPreviewGroupRef = useRef<THREE.Group>(new THREE.Group());
  const pluginCommittedMeshGroupRef = useRef<THREE.Group>(new THREE.Group());
  const pluginArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const pluginArrowsRef = useRef<ExtrudeArrow[]>([]);
  const pluginAngleGizmoGroupRef = useRef<THREE.Group>(new THREE.Group());
  const pluginAngleGizmoRef = useRef<AngleGizmoHandle | null>(null);
  const threadPreviewGroupRef = useRef<THREE.Group>(new THREE.Group());
  const committedThreadsGroupRef = useRef<THREE.Group>(new THREE.Group());
  const [threadSectionTick, setThreadSectionTick] = useState(0);
  const threadArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const threadArrowsRef = useRef<ExtrudeArrow[]>([]);
  const textDepthArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const textDepthArrowsRef = useRef<ExtrudeArrow[]>([]);
  const sweepPreviewGroupRef = useRef<THREE.Group>(new THREE.Group());
  const sweepArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const sweepArrowsRef = useRef<ExtrudeArrow[]>([]);
  const holeArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const holeArrowsRef = useRef<ExtrudeArrow[]>([]);
  const holeDiameterArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const holeCutPreviewGroupRef = useRef<THREE.Group>(new THREE.Group());
  const holeDiameterArrowsRef = useRef<ExtrudeArrow[]>([]);
  const holeMoveGroupRef = useRef<THREE.Group>(new THREE.Group());
  const holeMoveGizmoRef = useRef<MoveGizmoHandle | null>(null);
  const constructionPlanesGroupRef = useRef<THREE.Group>(new THREE.Group());
  const constructionPreviewGroupRef = useRef<THREE.Group>(new THREE.Group());
  const constructionArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const constructionArrowsRef = useRef<ExtrudeArrow[]>([]);
  const constructionAngleGizmoGroupRef = useRef<THREE.Group>(new THREE.Group());
  const constructionAngleGizmoRef = useRef<AngleGizmoHandle | null>(null);
  const constructionAxisGroupRef = useRef<THREE.Group>(new THREE.Group());
  const revolvePreviewRef = useRef<THREE.Group>(new THREE.Group());
  const revolveAngleGizmoGroupRef = useRef<THREE.Group>(new THREE.Group());
  const revolveAngleGizmoRef = useRef<AngleGizmoHandle | null>(null);
  const revolveAnimatedAxisKeyRef = useRef<{
    key: string;
    startTime: number;
    durationMs: number;
    fromStart: number;
    fromSweep: number;
    fromA1: number;
    fromA2: number;
    toStart: number;
    toSweep: number;
    toA1: number;
    toA2: number;
    curStart: number;
    curSweep: number;
    curA1: number;
    curA2: number;
  } | null>(null);
  const revolveAxisGroupRef = useRef<THREE.Group>(new THREE.Group());
  const revolveOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const loftAngleGizmoGroupRef = useRef<THREE.Group>(new THREE.Group());
  const loftAngleGizmoRef = useRef<AngleGizmoHandle | null>(null);
  type ConstructionPlaneEdge = 'minU' | 'maxU' | 'minV' | 'maxV';
  interface RenderedConstructionQuad {
    id: string;
    isPreview: boolean;
    origin: THREE.Vector3;
    x: THREE.Vector3;
    y: THREE.Vector3;
    normal: THREE.Vector3;
    bounds: ConstructionPlaneBounds;
  }
  const constructionPlaneQuadsRef = useRef<RenderedConstructionQuad[]>([]);
  const constructionPreviewQuadRef = useRef<RenderedConstructionQuad | null>(null);
  const [hoveredPlaneEdge, setHoveredPlaneEdge] = useState<{
    id: string;
    isPreview: boolean;
    edge: ConstructionPlaneEdge;
  } | null>(null);
  const [resizingPlaneBounds, setResizingPlaneBounds] = useState<{
    id: string;
    isPreview: boolean;
    edge: ConstructionPlaneEdge;
    bounds: ConstructionPlaneBounds;
  } | null>(null);
  const clipPlanesRef = useRef<THREE.Plane[]>([]);
  const offsetArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const offsetArrowRef = useRef<ExtrudeArrow | null>(null);
  const offsetArrowsRef = useRef<ExtrudeArrow[]>([]);
  const sketchToolArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const sketchToolArrowsRef = useRef<ExtrudeArrow[]>([]);
  const filletHold = useRef<number | null>(null);
  const filletWasActive = useRef(false);
  const recipeWhileFillet = useRef('');
  const chamferHold = useRef<number | null>(null);
  const chamferWasActive = useRef(false);
  const recipeWhileChamfer = useRef('');
  const [chamferSwapBadges, setChamferSwapBadges] = useState<ChamferSwapBadgeAnchor[]>([]);
  const filletHiddenEdgesRef = useRef<Map<string, Set<string>>>(new Map());
  const filletConvexSegsRef = useRef<Map<string, FilletConvexSegment[]>>(new Map());
  const filletMaskVersionRef = useRef(0);
  const filletMaskOwnerRef = useRef<'fillet' | 'chamfer' | null>(null);
  type PullHideState =
    | {
        mode: 'faces';
        bodyId: string;
        faceIndices: Set<number>;
        movedEdgeKeys?: Set<string>;
        hideTouchingEdges?: boolean;
        hiddenEdgeNames?: Set<string>;
        groups?: { bodyId: string; faceIndices: Set<number>; movedEdgeKeys?: Set<string> }[];
      }
    | { mode: 'sketch-body'; bodyId: string; bodyIds?: string[] }
    | null;
  const pullHideRef = useRef<PullHideState>(null);
  const threadHiddenFaceKeysRef = useRef<Set<string>>(new Set());
  const committedThreadHiddenFaceKeysRef = useRef<Set<string>>(new Set());
  const threadGhostBodiesRef = useRef<boolean>(false);
  const printOrientIsolatedBodyIdRef = useRef<string | null>(null);
  const holeGhostBodiesRef = useRef<boolean>(false);
  const holeDragReplaceBodyIdRef = useRef<string | null>(null);
  const holeDragMeshGroupRef = useRef<THREE.Group>(new THREE.Group());
  const holeWasDraggingRef = useRef<boolean>(false);
  const holeHandoffPreviewRef = useRef<typeof previewSolids | undefined>(undefined);
  const holeHandoffActiveRef = useRef<boolean>(false);
  const [holeManifoldReady, setHoleManifoldReady] = useState(false);
  const applyPullHideRef = useRef<() => void>(() => {});
  applyPullHideRef.current = () => {
    const hide = pullHideRef.current;
    const threadHidden = threadHiddenFaceKeysRef.current;
    const committedThreadHidden = committedThreadHiddenFaceKeysRef.current;
    const isThreadMasked = (bodyId?: string, faceName?: string) =>
      !!bodyId &&
      !!faceName &&
      (threadHidden.has(`${bodyId}|${faceName}`) || committedThreadHidden.has(`${bodyId}|${faceName}`));
    const faceGroups =
      hide?.mode === 'faces' ? (hide.groups ?? [{ bodyId: hide.bodyId, faceIndices: hide.faceIndices, movedEdgeKeys: hide.movedEdgeKeys }]) : [];
    const sketchBodies = hide?.mode === 'sketch-body' ? new Set(hide.bodyIds ?? [hide.bodyId]) : null;
    const threadHiddenIndices = new Map<string, Set<number>>();
    if (threadHidden.size > 0 || committedThreadHidden.size > 0) {
      for (const obj of solidGroupRef.current.children) {
        const ud = obj.userData as { bodyId?: string; faceIndex?: number; faceName?: string };
        if (ud.bodyId && ud.faceName && ud.faceIndex != null && isThreadMasked(ud.bodyId, ud.faceName)) {
          let s = threadHiddenIndices.get(ud.bodyId);
          if (!s) {
            s = new Set<number>();
            threadHiddenIndices.set(ud.bodyId, s);
          }
          s.add(ud.faceIndex);
        }
      }
    }
    const faceHidden = (bodyId?: string, faceIndex?: number, faceName?: string) =>
      (!!bodyId && faceIndex != null && faceGroups.some((group) => group.bodyId === bodyId && group.faceIndices.has(faceIndex))) ||
      isThreadMasked(bodyId, faceName) ||
      (!!bodyId && faceIndex != null && !!threadHiddenIndices.get(bodyId)?.has(faceIndex));
    const sketchHidden = (bodyId?: string) => !!bodyId && !!sketchBodies?.has(bodyId);
    for (const obj of solidGroupRef.current.children) {
      const mesh = obj as THREE.Mesh;
      const ud = mesh.userData as {
        bodyId?: string;
        faceIndex?: number;
        faceName?: string;
        origOpacity?: number;
        origTransparent?: boolean;
      };
      const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
      const draftHidden = !!ud.bodyId && draftPreviewBodyIdRef.current === ud.bodyId;
      const holeReplaced = !!ud.bodyId && holeDragReplaceBodyIdRef.current === ud.bodyId;
      if (faceHidden(ud.bodyId, ud.faceIndex, ud.faceName) || holeReplaced) {
        mesh.visible = false;
      } else if (draftHidden) {
        mesh.visible = true;
        if (mat) {
          const changed = mat.colorWrite !== false || mat.depthWrite !== false;
          mat.colorWrite = false;
          mat.depthWrite = false;
          if (changed) mat.needsUpdate = true;
        }
      } else if (
        sketchHidden(ud.bodyId) ||
        threadGhostBodiesRef.current ||
        holeGhostBodiesRef.current ||
        (printOrientIsolatedBodyIdRef.current !== null &&
          ud.bodyId !== undefined &&
          ud.bodyId !== printOrientIsolatedBodyIdRef.current)
      ) {
        mesh.visible = true;
        if (mat) {
          const ghostOpacity = threadGhostBodiesRef.current || holeGhostBodiesRef.current ? 0.28 : 0.18;
          const changed = !mat.transparent || mat.opacity !== ghostOpacity || mat.depthWrite !== false || mat.colorWrite !== true;
          mat.colorWrite = true;
          mat.transparent = true;
          mat.opacity = ghostOpacity;
          mat.depthWrite = false;
          if (changed) mat.needsUpdate = true;
        }
      } else {
        mesh.visible = true;
        if (mat) {
          const targetOpacity = ud.origOpacity ?? 1;
          const targetTransparent = ud.origTransparent ?? false;
          const targetDepthWrite = !targetTransparent;
          const changed =
            mat.colorWrite !== true ||
            mat.transparent !== targetTransparent ||
            mat.opacity !== targetOpacity ||
            mat.depthWrite !== targetDepthWrite;
          mat.colorWrite = true;
          mat.transparent = targetTransparent;
          mat.opacity = targetOpacity;
          mat.depthWrite = targetDepthWrite;
          if (changed) mat.needsUpdate = true;
        }
      }
    }
    const filletHidden = filletHiddenEdgesRef.current;
    for (const obj of edgeRef.current.children) {
      const ud = obj.userData as { bodyId?: string; edgeName?: string; points?: Float32Array; keepHoverVisible?: boolean };
      if (ud.keepHoverVisible) {
        obj.visible = true;
        continue;
      }
      let visible = true;
      if (ud.bodyId && (draftPreviewBodyIdRef.current === ud.bodyId || holeDragReplaceBodyIdRef.current === ud.bodyId)) {
        visible = false;
      }
      if (visible && ud.bodyId && ud.edgeName && filletHidden.get(ud.bodyId)?.has(ud.edgeName)) {
        visible = false;
      }
      if (visible && sketchHidden(ud.bodyId)) {
        visible = false;
      } else if (
        visible &&
        hide?.mode === 'faces' &&
        ud.bodyId === hide.bodyId &&
        ud.edgeName &&
        hide.hiddenEdgeNames?.has(ud.edgeName)
      ) {
        visible = false;
      } else if (visible && hide?.mode === 'faces' && ud.bodyId && ud.points && ud.points.length >= 6) {
        const group = faceGroups.find((item) => item.bodyId === ud.bodyId && item.movedEdgeKeys && item.movedEdgeKeys.size > 0);
        const keys = group?.movedEdgeKeys;
        if (keys) {
          const pts = ud.points;
          const touching = hide.hideTouchingEdges && group?.bodyId === hide.bodyId;
          let match = !touching;
          for (let i = 0; i + 2 < pts.length; i += 3) {
            const hit = keys.has(vertexCoordKey(pts[i], pts[i + 1], pts[i + 2]));
            if (touching) {
              if (hit) {
                match = true;
                break;
              }
            } else if (!hit) {
              match = false;
              break;
            }
          }
          if (match) visible = false;
        }
      }
      obj.visible = visible;
    }
    for (const obj of curveOutlineRef.current.children) {
      const ud = obj.userData as { bodyId?: string; faceIndex?: number };
      const hiddenSketch = sketchHidden(ud.bodyId);
      const hiddenFace = faceHidden(ud.bodyId, ud.faceIndex);
      const hiddenDraft = !!ud.bodyId && draftPreviewBodyIdRef.current === ud.bodyId;
      obj.visible = !(hiddenSketch || hiddenFace || hiddenDraft);
    }
  };
  const moveGroupRef = useRef<THREE.Group>(new THREE.Group());
  const moveCopyGroupRef = useRef<THREE.Group>(new THREE.Group());
  const alignOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const physicsOverlayRef = useRef<PhysicsViewportOverlay | null>(null);
  const applyPhysicsTransformRef = useRef<() => void>(() => {});
  const moveGizmoRef = useRef<MoveGizmoHandle | null>(null);
  const sketchMoveGroupRef = useRef<THREE.Group>(new THREE.Group());
  const textOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const assetPlaceOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const calibrateOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const sketchCanvasGroupRef = useRef<THREE.Group>(new THREE.Group());
  const sketchMoveGizmoRef = useRef<MoveGizmoHandle | null>(null);
  const patternCircAngleGroupRef = useRef<THREE.Group>(new THREE.Group());
  const patternCircAngleGizmoRef = useRef<AngleGizmoHandle | null>(null);
  const solidPatternPreviewGroupRef = useRef<THREE.Group>(new THREE.Group());
  const solidPatternOverlayGroupRef = useRef<THREE.Group>(new THREE.Group());
  const solidPatternRectArrowGroupRef = useRef<THREE.Group>(new THREE.Group());
  const solidPatternRectArrowsRef = useRef<ExtrudeArrow[]>([]);
  const solidPatternCircAngleGroupRef = useRef<THREE.Group>(new THREE.Group());
  const solidPatternCircAngleGizmoRef = useRef<AngleGizmoHandle | null>(null);
  const glyphRef = useRef<SnapGlyph | null>(null);
  const arcCenterRef = useRef<THREE.Vector3 | null>(null);
  const arcCenterGlyphRef = useRef<SnapGlyph | null>(null);
  const nodesRef = useRef<EndpointNodes | null>(null);
  const document = useDocumentStore((s) => s.document);
  const resetNonce = useDocumentStore((s) => s.resetNonce);
  const bodiesRef = useRef(document.bodies);
  bodiesRef.current = document.bodies;
  const editSketchIds = useExtrudeStore((s) => s.editSketchIds);
  const revolveEditSketchIds = useMemo(() => {
    if (!revolveActive) return [] as string[];
    const list = Array.isArray(pluginToolValues.profiles)
      ? (pluginToolValues.profiles as import('../plugins/types').PluginProfileValue[])
      : [];
    return [...new Set(list.map((p) => p?.sketchId).filter((id): id is string => Boolean(id)))];
  }, [revolveActive, pluginToolValues.profiles]);
  const allEditSketchIds = useMemo(
    () => (revolveEditSketchIds.length === 0 ? editSketchIds : [...editSketchIds, ...revolveEditSketchIds]),
    [editSketchIds, revolveEditSketchIds],
  );
  const loops = useMemo(() => documentLoopsForEdit(document, allEditSketchIds), [document, allEditSketchIds]);
  const loopHover = useSelectionStore((s) => s.hoveredRegion);
  const loopSelected = useMemo(() => regionKeysOf(selectionItems), [selectionItems]);
  const extrudeActive = useExtrudeStore((s) => s.active);
  const extrudeEditingId = useExtrudeStore((s) => s.editingId);
  const extrudeDistance = useExtrudeStore((s) => s.distance);
  const kernelCommitProbing = useKernelStore((s) => s.commitProbing);
  const kernelPreviewCommitHeld = useKernelStore((s) => s.previewCommitHeld);
  const editingSolidsPending = useMemo(
    () =>
      Boolean(extrudeEditingId) &&
      !kernelCommitProbing &&
      !kernelPreviewCommitHeld &&
      (kernelStatus === 'loading_model' ||
        (kernelDisplayRecipeHash !== null && kernelDisplayRecipeHash !== computeDocumentRecipeHash(document)) ||
        (kernelDisplayRecipeHash === null && kernelStatus === 'regenerating')),
    [extrudeEditingId, kernelCommitProbing, kernelPreviewCommitHeld, kernelStatus, kernelDisplayRecipeHash, document],
  );
  const extrudeDistance2 = useExtrudeStore((s) => s.distance2);
  const extrudeTaper = useExtrudeStore((s) => s.taper);
  const extrudeTaper2 = useExtrudeStore((s) => s.taper2);
  const extrudeSpan = useExtrudeStore((s) => s.span);
  const extrudeOperation = useExtrudeStore((s) => s.operation);
  const extrudeReversed = useExtrudeStore((s) => s.reversed);
  const extrudeFace = useExtrudeStore((s) => s.face);
  const extrudeFaces = useExtrudeStore((s) => s.faces);
  const extrudeFaceBinding = useExtrudeStore((s) => s.faceBinding);
  const extrudePullMode = useExtrudeStore((s) => s.pullMode);
  const extrudeOffsetType = useExtrudeStore((s) => s.offsetType);
  const extrudeEditHeldUnchanged = useExtrudeStore((s) => s.editHeldUnchanged);
  const extrudeSketchFreeToMove = useExtrudeStore((s) => s.sketchFreeToMove);
  const extrudeBindingAtTip = useExtrudeStore((s) => s.bindingAtTip);
  const filletEdges = useFilletStore((s) => s.edges);
  const filletVertices = useFilletStore((s) => s.vertices);
  const filletHoveredVertex = useFilletStore((s) => s.hoveredVertex);
  const filletSnappedDot = useFilletStore((s) => s.snappedVertexDot);
  const filletAnchor = useFilletStore((s) => s.anchor);
  const filletAnchorEdge = useFilletStore((s) => s.anchorEdge);
  const filletRadius = useFilletStore((s) => s.radius);
  const filletType = useFilletStore((s) => s.filletType);
  const filletDistance2 = useFilletStore((s) => s.distance2);
  const filletSwapped = useFilletStore((s) => s.swapped);
  const filletEdgeSwapped = useFilletStore((s) => s.edgeSwapped);
  const filletRadiusEnd = useFilletStore((s) => s.radiusEnd);
  const filletDragging = useFilletStore((s) => s.dragging);
  const filletPreviewSuppressed = useFilletStore((s) => s.previewSuppressed);
  const solidChamferMode = useChamferStore((s) => s.mode);
  const chamferEdges = useChamferStore((s) => s.edges);
  const chamferVertices = useChamferStore((s) => s.vertices);
  const chamferHoveredVertex = useChamferStore((s) => s.hoveredVertex);
  const chamferSnappedDot = useChamferStore((s) => s.snappedVertexDot);
  const chamferSwapped = useChamferStore((s) => s.swapped);
  const chamferAnchor = useChamferStore((s) => s.anchor);
  const chamferAnchorEdge = useChamferStore((s) => s.anchorEdge);
  const chamferDistance1 = useChamferStore((s) => s.distance1);
  const chamferDistance2 = useChamferStore((s) => s.distance2);
  const chamferDragging = useChamferStore((s) => s.dragging);
  const moveActive = useMoveStore((s) => s.active);
  const moveType = useMoveStore((s) => s.moveType);
  const moveTarget = useMoveStore((s) => s.target);
  const appearanceActive = useAppearanceStore((s) => s.active);
  const appearanceActiveBodyId = useAppearanceStore((s) => s.activeBodyId);
  const appearancePickingBody = useAppearanceStore((s) => s.pickingBody);
  const appearanceTargetMode = useAppearanceStore((s) => s.targetMode);
  const appearanceFaceSelectMode = useAppearanceStore((s) => s.faceSelectMode);
  const appearanceAngleThresholdDeg = useAppearanceStore((s) => s.angleThresholdDeg);
  const appearanceAngleMaxHops = useAppearanceStore((s) => s.angleMaxHops);
  const appearanceAction = useAppearanceStore((s) => s.action);
  const appearanceMaterial = useAppearanceStore((s) => s.material);
  const appearanceColor = useAppearanceStore((s) => s.color);
  const appearanceShininess = useAppearanceStore((s) => s.shininess);
  const appearanceTextureScale = useAppearanceStore((s) => s.textureScale);
  const appearanceHideAll = useAppearanceStore((s) => s.hideAllAppearances);
  const appearanceHiddenGroupIds = useAppearanceStore((s) => s.hiddenGroupIds);
  const appearanceSelectedBodyIds = useAppearanceStore((s) => s.selectedBodyIds);
  const appearanceSelectedFaces = useAppearanceStore((s) => s.selectedFaces);
  const appearanceHoveredGroupId = useAppearanceStore((s) => s.hoveredGroupId);
  const appearanceBrowserSelectedGroupId = useAppearanceStore((s) => s.browserSelectedGroupId);
  const appearanceHasPendingPreview = useAppearanceStore((s) => s.hasPendingPreview);
  const moveBodyId = useMoveStore((s) => s.bodyId);
  const moveBodyIds = useMoveStore((s) => s.bodyIds);
  const moveFaces = useMoveStore((s) => s.faces);
  const movePivot = useMoveStore((s) => s.pivot);
  const moveHoverPivot = useMoveStore((s) => s.hoverPivot);
  const moveTx = useMoveStore((s) => s.tx);
  const moveTy = useMoveStore((s) => s.ty);
  const moveTz = useMoveStore((s) => s.tz);
  const moveRx = useMoveStore((s) => s.rx);
  const moveRy = useMoveStore((s) => s.ry);
  const moveRz = useMoveStore((s) => s.rz);
  const moveCopy = useMoveStore((s) => s.copy);
  const moveDragBadge = useMoveStore((s) => s.dragBadge);
  const moveHoldingTransform = useMoveStore((s) => s.holdingTransform);
  const alignActive = pluginToolActive && pluginToolId === 'align';
  const alignPickSlot: 'from' | 'to' =
    pluginToolPickMode?.kind === 'alignPick' && pluginToolPickMode.inputId === 'to' ? 'to' : 'from';
  const alignFrom = alignActive ? ((pluginToolValues.from as AlignPick | null | undefined) ?? null) : null;
  const alignTo = alignActive ? ((pluginToolValues.to as AlignPick | null | undefined) ?? null) : null;
  const alignHovered = usePluginToolStore((s) => (s.active && s.pluginId === 'align' ? s.hoverAlignPick : null));
  const alignFlip = alignActive ? Boolean(pluginToolValues.flip) : false;
  const alignAngleDeg = alignActive ? Number.parseFloat(String(pluginToolValues.angle ?? '0')) || 0 : 0;
  const moveSnapIndicator = useMoveStore((s) => s.snapIndicator);
  const applyMoveTransformRef = useRef<() => void>(() => {});
  const applyAlignTransformRef = useRef<() => void>(() => {});
  const alignAnimStateRef = useRef<{
    bodyId: string | null;
    currentMat: THREE.Matrix4;
    goalMat: THREE.Matrix4;
    rafId: number | null;
  }>({ bodyId: null, currentMat: new THREE.Matrix4(), goalMat: new THREE.Matrix4(), rafId: null });
  const litLines = useMemo(() => {
    const ids = new Set<string>();
    const chosen = new Set(loopSelected);
    for (const loop of loops) {
      if (loop.key === loopHover || chosen.has(loop.key)) {
        for (const id of loop.lineIds) ids.add(id);
      }
    }
    return ids;
  }, [loops, loopHover, loopSelected]);
  const hoveredId = useSelectionStore((s) => s.hoveredFeature);
  const selectedId = featureIdOf(selectionItems);
  const featureLit = useMemo(() => {
    const faces = new Set<string>();
    const edges = new Set<string>();
    // Hover or an explicit timeline selection. A face pick is not a feature selection.
    const litId = hoveredId || selectedId;
    if (!litId) return { faces, edges };
    const feature = document.features.find((item) => item.id === litId);
    const tool = feature ? toolForFeature(feature.type) : undefined;
    if (!feature || !tool?.highlight) return { faces, edges };
    const owned = tool.highlight(feature, displaySolids);
    for (const name of owned.faces) faces.add(name);
    for (const name of owned.edges) edges.add(name);
    return { faces, edges };
  }, [hoveredId, selectedId, document.features, displaySolids]);
  const bodyLit = useMemo(() => {
    const faces = new Set<string>();
    const edges = new Set<string>();
    if (!hoveredId) return { faces, edges, exactBodyId: null as string | null };
    const exactSolids = displaySolids.filter((solid) => solid.bodyId === hoveredId);
    if (exactSolids.length > 0) {
      for (const solid of exactSolids) {
        for (const face of solid.faces) faces.add(face.faceName);
        for (const edge of solid.edges) edges.add(edge.edgeName);
      }
      return { faces, edges, exactBodyId: hoveredId };
    }
    if (!document.bodies[hoveredId]) return { faces, edges, exactBodyId: null as string | null };
    const owned = highlightBody(hoveredId, displaySolids);
    for (const name of owned.faces) faces.add(name);
    for (const name of owned.edges) edges.add(name);
    return { faces, edges, exactBodyId: null as string | null };
  }, [hoveredId, document.bodies, displaySolids]);
  const shownSketches = useMemo(() => {
    const ids = new Set<string>();
    for (const id of [hoveredId, selectedId, ...revolveEditSketchIds]) {
      if (id && sketchById(document, id)) ids.add(id);
    }
    return ids;
  }, [document, hoveredId, selectedId, revolveEditSketchIds]);
  const rawInkLines = useMemo(() => sketchInk(document, undefined, shownSketches), [document, shownSketches]);
  const editingSvgLineSet = useMemo(() => {
    if (!assetPlaceActive || assetPlaceStep !== 'adjust' || !assetPlaceEditingGroupId || !assetPlaceSketchId) {
      return null;
    }
    const sk = sketchById(document, assetPlaceSketchId);
    const grp = sk?.svgs?.find((g) => g.id === assetPlaceEditingGroupId);
    return grp && grp.lineIds.length > 0 ? new Set(grp.lineIds) : null;
  }, [assetPlaceActive, assetPlaceStep, assetPlaceEditingGroupId, assetPlaceSketchId, document]);
  const editingPatternId = useSketchStore((s) => s.editingPatternId);
  const editingCornerId = useSketchStore((s) => s.editingCornerId);
  const editingMirrorId = useSketchStore((s) => s.editingMirrorId);
  const editingOffsetId = useSketchStore((s) => s.editingOffsetId);
  const editingPatternSketchId = useSketchStore((s) => s.sketchId);
  const liveTextId = useTextSession((s) => (s.mode === 'sketch' && s.liveText ? s.liveText.id : null));
  const liveTextSketchId = useTextSession((s) => (s.mode === 'sketch' && s.liveText ? s.sketchId : null));
  const directTextDragRef = useRef<{
    sketchId: string;
    plane: NonNullable<ReturnType<typeof readSketch>>['plane'];
    placement: NonNullable<ReturnType<typeof readSketch>>['placement'];
    startText: NonNullable<NonNullable<ReturnType<typeof readSketch>>['texts']>[number];
    startUv: [number, number];
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const copiedTextRef = useRef<
    | { kind: 'sketch'; sketchId: string; textId: string; pasteCount: number }
    | { kind: 'solid'; featureId: string; pasteCount: number }
    | null
  >(null);

  // Ctrl+C / Ctrl+V copy & paste for selected Sketch Text and Solid Text entities
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'c' && key !== 'v') return;
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable
      ) {
        return;
      }

      const docNow = useDocumentStore.getState().document;
      if (key === 'c') {
        const textSess = useTextSession.getState();
        if (textSess.active && textSess.mode === 'solid' && textSess.editingFeatureId) {
          copiedTextRef.current = { kind: 'solid', featureId: textSess.editingFeatureId, pasteCount: 0 };
          e.preventDefault();
          return;
        }
        if (textSess.active && textSess.mode === 'sketch' && textSess.sketchId && textSess.activeTextId) {
          copiedTextRef.current = {
            kind: 'sketch',
            sketchId: textSess.sketchId,
            textId: textSess.activeTextId,
            pasteCount: 0,
          };
          e.preventDefault();
          return;
        }
        const selItems = useSelectionStore.getState().items;
        const selectedFeature = featureIdOf(selItems);
        if (selectedFeature) {
          const solidTextFeat = docNow.features.find(
            (f) => f.id === selectedFeature && f.type === 'solid.text' && !f.suppressed,
          );
          if (solidTextFeat) {
            copiedTextRef.current = { kind: 'solid', featureId: solidTextFeat.id, pasteCount: 0 };
            e.preventDefault();
            return;
          }
        }
        const pickedFace = pickedFaceOf(selItems);
        if (pickedFace && pickedFace.faceName) {
          const ownerText = docNow.features.find(
            (f) => f.type === 'solid.text' && !f.suppressed && pickedFace.faceName.includes(`${f.id}/`),
          );
          if (ownerText) {
            copiedTextRef.current = { kind: 'solid', featureId: ownerText.id, pasteCount: 0 };
            e.preventDefault();
            return;
          }
        }
        for (const curve of curvesOf(selItems)) {
          if (curve.kind === 'line') {
            const sk = sketchById(docNow, curve.sketchId);
            if (sk?.texts?.some((t) => t.id === curve.lineId)) {
              copiedTextRef.current = {
                kind: 'sketch',
                sketchId: sk.id,
                textId: curve.lineId,
                pasteCount: 0,
              };
              e.preventDefault();
              return;
            }
          }
        }
        for (const item of selItems) {
          if (item.kind === 'region' && item.key.startsWith('text:')) {
            const parts = item.key.split(':');
            if (parts.length >= 3) {
              const sk = sketchById(docNow, parts[1]);
              if (sk?.texts?.some((t) => t.id === parts[2])) {
                copiedTextRef.current = {
                  kind: 'sketch',
                  sketchId: sk.id,
                  textId: parts[2],
                  pasteCount: 0,
                };
                e.preventDefault();
                return;
              }
            }
          }
        }
        return;
      }

      // Ctrl+V: paste a shifted copy nearby so user can drag & edit it
      const clip = copiedTextRef.current;
      if (!clip || !kernelAcceptsModelEdits()) return;
      if (clip.kind === 'solid') {
        const srcFeat = docNow.features.find((f) => f.id === clip.featureId && f.type === 'solid.text');
        const srcText = srcFeat?.params.text as { bbox?: { min: [number, number]; max: [number, number] }; sizeMm?: number } | undefined;
        if (!srcFeat || !srcText) return;
        clip.pasteCount += 1;
        const width =
          srcText.bbox
            ? Math.max(srcText.bbox.max[0] - srcText.bbox.min[0], srcText.sizeMm ?? 10)
            : srcText.sizeMm ?? 10;
        const dx = (width + 4) * clip.pasteCount;
        const copy = duplicateSolidText(clip.featureId, [dx, 0]);
        if (!copy) return;
        e.preventDefault();
        const textSess = useTextSession.getState();
        if (textSess.active && textSess.mode === 'solid') {
          textSess.editSolidFeature(copy);
        } else {
          useSelectionStore.getState().selectFeature(copy.id);
        }
        return;
      }
      const sk = sketchById(docNow, clip.sketchId);
      const src = sk?.texts?.find((t) => t.id === clip.textId);
      if (!sk || !src) return;
      clip.pasteCount += 1;
      const dx = 4 * clip.pasteCount;
      const dy = -Math.max(4, src.sizeMm * 1.15) * clip.pasteCount;
      const copy = duplicateSketchText(clip.sketchId, clip.textId, [dx, dy]);
      if (!copy) return;
      e.preventDefault();
      useSelectionStore
        .getState()
        .clickCurve({ kind: 'line', sketchId: clip.sketchId, lineId: copy.id }, false);
      const textSess = useTextSession.getState();
      if (textSess.active && textSess.mode === 'sketch') {
        textSess.selectText(clip.sketchId, copy);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const inkLines = useMemo(() => {
    let lines = rawInkLines;
    if (editingSvgLineSet && assetPlaceSketchId) {
      lines = lines.filter(
        (stroke) => !(stroke.featureId === assetPlaceSketchId && editingSvgLineSet.has(stroke.lineId)),
      );
    }
    if (liveTextId && liveTextSketchId) {
      lines = lines.filter(
        (stroke) => !(stroke.featureId === liveTextSketchId && stroke.lineId === liveTextId),
      );
    }
    if (editingPatternId && editingPatternSketchId) {
      const sketch = sketchById(document, editingPatternSketchId);
      const relations = sketch?.patterns ?? [];
      const index = relations.findIndex((pattern) => pattern.id === editingPatternId);
      const hidden = index < 0 ? relations.filter((pattern) => pattern.id === editingPatternId) : relations.slice(index);
      const broken = new Set(hidden.flatMap((pattern) => pattern.brokenIds ?? []));
      lines = lines.filter((stroke) => {
        if (stroke.featureId !== editingPatternSketchId) return true;
        const hiddenCopy = hidden.some((pattern) => stroke.lineId.startsWith(`pcopy_${pattern.id}_`));
        if (!hiddenCopy) return true;
        return broken.has(stroke.lineId);
      });
      lines = lines.filter((stroke) => {
        if (stroke.featureId !== editingPatternSketchId || !stroke.lineId.startsWith('ccopy_')) return true;
        return !hidden.some((pattern) => stroke.lineId.includes(`pcopy_${pattern.id}_`));
      });
    }
    if (editingCornerId && editingPatternSketchId) {
      const prefix = `ccopy_${editingCornerId}::`;
      lines = lines.filter(
        (stroke) => !(stroke.featureId === editingPatternSketchId && stroke.lineId.startsWith(prefix)),
      );
    }
    if (editingMirrorId && editingPatternSketchId) {
      const prefix = `mcopy_${editingMirrorId}::`;
      lines = lines.filter(
        (stroke) => !(stroke.featureId === editingPatternSketchId && stroke.lineId.startsWith(prefix)),
      );
    }
    if (editingOffsetId && editingPatternSketchId) {
      const token = `ofl_${editingOffsetId}_`;
      lines = lines.filter(
        (stroke) => !(stroke.featureId === editingPatternSketchId && stroke.lineId.includes(token)),
      );
    }
    if (extrudeActive && extrudeOperation !== 'cut' && loopSelected.length > 0) {
      const d1 = Number.parseFloat(extrudeDistance);
      const d2 = Number.parseFloat(extrudeDistance2);
      if ((Number.isFinite(d1) && Math.abs(d1) > 1e-4) || (Number.isFinite(d2) && Math.abs(d2) > 1e-4)) {
        const selectedKeys = new Set(loopSelected);
        const hiddenBySketch = new Map<string, Set<string>>();
        for (const loop of loops) {
          if (!selectedKeys.has(loop.key)) continue;
          let set = hiddenBySketch.get(loop.sketchId);
          if (!set) {
            set = new Set<string>();
            hiddenBySketch.set(loop.sketchId, set);
          }
          for (const lid of loop.lineIds) set.add(lid);
        }
        if (hiddenBySketch.size > 0) {
          lines = lines.filter((stroke) => !hiddenBySketch.get(stroke.featureId)?.has(stroke.lineId));
        }
      }
    }
    return lines;
  }, [rawInkLines, editingSvgLineSet, assetPlaceSketchId, liveTextId, liveTextSketchId, editingPatternId, editingCornerId, editingMirrorId, editingOffsetId, editingPatternSketchId, extrudeActive, extrudeOperation, extrudeDistance, extrudeDistance2, loopSelected, loops, document]);
  const solverReady = useSketchStore((s) => s.solverReady);
  const fullyConstrainedSketches = useMemo(() => {
    const ids = new Set<string>();
    if (!solverReady) return ids;
    const seen = new Set<string>();
    for (const stroke of inkLines) {
      if (seen.has(stroke.featureId)) continue;
      seen.add(stroke.featureId);
      const sketch = sketchById(document, stroke.featureId);
      if (sketch && sketchIsFullyConstrained(sketch, parameterContext(document))) ids.add(stroke.featureId);
    }
    return ids;
  }, [inkLines, document, solverReady]);
  const sketchMode = useSketchStore((s) => s.mode);
  const drawTool = useSketchStore((s) => s.tool);
  useEffect(() => {
    if (containerRef.current && containerRef.current.style.cursor === 'crosshair') {
      containerRef.current.style.cursor = '';
    }
  }, [sketchMode, drawTool]);
  const lineMode = useSketchStore((s) => s.lineMode);
  const rectMode = useSketchStore((s) => s.rectMode);
  const drawConstruction = useSketchStore((s) => s.drawConstruction);
  const circleTangentPicks = useSketchStore((s) => s.circleTangentPicks);
  const circleTangentHoverCurveId = useSketchStore((s) => s.circleTangentHoverCurveId);
  const circleTangentHoverSolidEdge = useSketchStore((s) => s.circleTangentHoverSolidEdge);
  const sketchLockLength = useSketchStore((s) => s.lockLength);
  const circleMode = useSketchStore((s) => s.circleMode);
  const polygonMode = useSketchStore((s) => s.polygonMode);
  const polygonSides = useSketchStore((s) => s.polygonSides);
  const sketchPlane = useSketchStore((s) => s.plane);
  const sketchPlacement = useSketchStore((s) => s.placement);
  const hoveredPoint = useSketchStore((s) => s.hoveredPoint);
  const selectedSplinePoint = useSketchStore((s) => s.selectedSplinePoint);
  const curveHover = useSelectionStore((s) => s.hoveredCurve);
  const hoveredConstraint = useSelectionStore((s) => s.hoveredConstraint);
  const curveSelected = useMemo(() => curvesOf(selectionItems), [selectionItems]);
  /** Curves tied to a selected or hovered constraint glyph (e.g. both collinear partners). */
  const constraintRelatedCurves = useMemo(() => {
    const keys = new Set<string>();
    const refs: ConstraintRef[] = [...constraintsOf(selectionItems)];
    if (hoveredConstraint) refs.push(hoveredConstraint);
    for (const ref of refs) {
      const sketch = sketchById(document, ref.sketchId);
      if (!sketch) continue;
      const con =
        sketch.constraints[ref.constraintId] ??
        (sketch.dimensions?.[ref.constraintId]
          ? { refs: sketch.dimensions[ref.constraintId]!.refs }
          : null);
      if (!con) continue;
      for (const curveId of curveIdsInConstraintRefs(con.refs, sketch.entities)) {
        keys.add(`${ref.sketchId}:${curveId}`);
      }
    }
    return keys;
  }, [selectionItems, hoveredConstraint, document]);
  const filletPreviewUp = useMemo(() => {
    if (previewSolids && previewSolids.length > 0 && !previewError) return true;
    if (!filletActive || filletEdges.length === 0 || filletPreviewSuppressed || !!previewError) return false;
    try {
      return userLengthMm(filletRadius || '0', parameterContext(document)) > 0;
    } catch {
      return false;
    }
  }, [previewSolids, previewError, filletActive, filletEdges.length, filletRadius, filletPreviewSuppressed, document]);
  const chamferPreviewUp = useMemo(() => {
    if (previewSolids && previewSolids.length > 0 && !previewError) return true;
    if (!chamferActive || chamferEdges.length === 0 || !!previewError) return false;
    try {
      const ctx = parameterContext(document);
      const d1 = userLengthMm(chamferDistance1 || '0', ctx);
      const d2 = solidChamferMode === 'twoDistance' ? userLengthMm(chamferDistance2 || '0', ctx) : d1;
      return d1 > 0 && d2 > 0;
    } catch {
      return false;
    }
  }, [previewSolids, previewError, chamferActive, chamferEdges.length, chamferDistance1, chamferDistance2, solidChamferMode, document]);
  const coverSolid = useMemo(() => {
    // The fillet/chamfer preview is the solid. Sketch lines and the rectangle fill sit behind it.
    if (filletPreviewUp || chamferPreviewUp) return true;
    if (revolveActive && revolveAxis && (loopSelected.length > 0 || revolveFace != null)) {
      try {
        const ctx = parameterContext(document);
        const a1 = angleDeg((revolveAngle || '360').trim(), ctx);
        const a2 = revolveSpan === 'two' ? angleDeg((revolveAngle2 || '0').trim(), ctx) : 0;
        const { sweepAngleDeg } = revolveSweepRange(revolveSpan, a1, a2);
        if (Math.abs(sweepAngleDeg) >= 1e-3) return true;
      } catch {
        // ignore invalid expressions
      }
    }
    if (!extrudeActive) return false;
    const written = extrudeDistance.trim();
    if (!written) return false;
    try {
      const distance = userLengthMm(written, parameterContext(document));
      const distance2 = extrudeSpan === 'two' ? userLengthMm(extrudeDistance2 || '0', parameterContext(document)) : 0;
      if (Math.abs(distance) < 1e-4 && Math.abs(distance2) < 1e-4) return false;
    } catch {
      return false;
    }
    return loopSelected.length > 0 || extrudeFace != null;
  }, [filletPreviewUp, chamferPreviewUp, revolveActive, revolveAxis, revolveFace, revolveAngle, revolveAngle2, revolveSpan, extrudeActive, extrudeDistance, extrudeDistance2, extrudeSpan, extrudeFace, loopSelected, document]);
  const draft = useSketchStore((s) => s.draft);
  const cursor = useSketchStore((s) => s.cursor);
  const snapKind = useSketchStore((s) => s.snapKind);
  const guides = useSketchStore((s) => s.guides);
  const snapTargets = useSketchStore((s) => s.snapTargets);
  const snapInferredAngle = useSketchStore((s) => s.snapInferredAngle);
  const trimExtendPreview = useSketchStore((s) => s.trimExtendPreview);
  const activeSketchId = useSketchStore((s) => s.sketchId);
  const mirrorObjectIds = useSketchStore((s) => s.mirrorObjectIds);
  const mirrorSolidEdges = useSketchStore((s) => s.mirrorSolidEdges);
  const mirrorAxisLineId = useSketchStore((s) => s.mirrorAxisLineId);
  const mirrorSolidAxis = useSketchStore((s) => s.mirrorSolidAxis);
  const offsetTarget = useSketchStore((s) => s.offsetTarget);
  const offsetAnchorUv = useSketchStore((s) => s.offsetAnchorUv);
  const offsetHovered = useSketchStore((s) => s.offsetHovered);
  const hoveredOffsetId = useSketchStore((s) => s.hoveredOffsetId);
  const offsetMode = useSketchStore((s) => s.offsetMode);
  const offsetDistance = useSketchStore((s) => s.offsetDistance);
  const offsetDistance2 = useSketchStore((s) => s.offsetDistance2);
  const sketchMoveIds = useSketchStore((s) => s.sketchMoveIds);
  const sketchMovePivot = useSketchStore((s) => s.sketchMovePivot);
  const sketchMoveTx = useSketchStore((s) => s.sketchMoveTx);
  const sketchMoveTy = useSketchStore((s) => s.sketchMoveTy);
  const sketchMoveAngle = useSketchStore((s) => s.sketchMoveAngle);
  const cornerPicks = useSketchStore((s) => s.cornerPicks);
  const cornerActiveLineId = useSketchStore((s) => s.cornerActiveLineId);
  const cornerHover = useSketchStore((s) => s.cornerHover);
  const sketchFilletRadius = useSketchStore((s) => s.sketchFilletRadius);
  const sketchFilletType = useSketchStore((s) => s.sketchFilletType);
  const sketchFilletDist2 = useSketchStore((s) => s.sketchFilletDist2);
  const sketchFilletContinuity = useSketchStore((s) => s.sketchFilletContinuity);
  const sketchFilletFullness = useSketchStore((s) => s.sketchFilletFullness);
  const sketchFilletSkew = useSketchStore((s) => s.sketchFilletSkew);
  const sketchFilletPrintFlip = useSketchStore((s) => s.sketchFilletPrintFlip);
  const sketchFilletPrintAngle = useSketchStore((s) => s.sketchFilletPrintAngle);
  const chamferMode = useSketchStore((s) => s.chamferMode);
  const chamferDist1 = useSketchStore((s) => s.chamferDist1);
  const chamferDist2 = useSketchStore((s) => s.chamferDist2);
  const patternObjectIds = useSketchStore((s) => s.patternObjectIds);
  const patternSolidEdges = useSketchStore((s) => s.patternSolidEdges);
  const patternMode = useSketchStore((s) => s.patternMode);
  const patternAxisSwap = useSketchStore((s) => s.patternAxisSwap);
  const patternEditDirs = useSketchStore((s) => s.patternEditDirs);
  const patternStepType = useSketchStore((s) => s.patternStepType);
  const patternPick = useSketchStore((s) => s.patternPick);
  const patternCount1 = useSketchStore((s) => s.patternCount1);
  const patternDist1 = useSketchStore((s) => s.patternDist1);
  const patternCount2 = useSketchStore((s) => s.patternCount2);
  const patternDist2 = useSketchStore((s) => s.patternDist2);
  const patternAxis1Start = useSketchStore((s) => s.patternAxis1Start);
  const patternAxis1End = useSketchStore((s) => s.patternAxis1End);
  const patternAxis2Start = useSketchStore((s) => s.patternAxis2Start);
  const patternAxis2End = useSketchStore((s) => s.patternAxis2End);
  const patternCircObjectIds = useSketchStore((s) => s.patternCircObjectIds);
  const patternCircSolidEdges = useSketchStore((s) => s.patternCircSolidEdges);
  const patternCircCenter = useSketchStore((s) => s.patternCircCenter);
  const patternCircCount = useSketchStore((s) => s.patternCircCount);
  const patternCircType = useSketchStore((s) => s.patternCircType);
  const patternCircAngle = useSketchStore((s) => s.patternCircAngle);
  const patternCircFlip = useSketchStore((s) => s.patternCircFlip);
  const patternCircPick = useSketchStore((s) => s.patternCircPick);
  const patternCircCenterHover = useSketchStore((s) => s.patternCircCenterHover);

  const patternActive = sketchMode === 'draw' && drawTool === 'patternRect';
  const patternCircActive = sketchMode === 'draw' && drawTool === 'patternCirc';
  const cornerToolActive = sketchMode === 'draw' && (drawTool === 'sketchFillet' || drawTool === 'chamfer');
  const documentAnalyses = document.analyses;
  const activeSectionEntries = useMemo(() => {
    const entries: { id: string; spec: SectionPlaneSpec; isLive: boolean }[] = [];
    for (const analysis of documentAnalyses ?? []) {
      if (sectionActive && sectionEditingId === analysis.id) continue;
      if (!analysis.visible) continue;
      entries.push({
        id: analysis.id,
        spec: {
          origin: analysis.origin,
          normal: analysis.normal,
          offset: analysis.offset,
          flipped: analysis.flipped,
        },
        isLive: false,
      });
    }
    if (sectionActive && sectionOrigin && sectionNormal) {
      entries.push({
        id: sectionEditingId ?? '__live__',
        spec: {
          origin: sectionOrigin,
          normal: sectionNormal,
          offset: parseSectionOffsetMm(sectionOffset),
          flipped: sectionFlipped,
        },
        isLive: true,
      });
    }
    return entries;
  }, [documentAnalyses, document.parameters, sectionActive, sectionEditingId, sectionOrigin, sectionNormal, sectionOffset, sectionFlipped]);
  const activeClipPlanes = useMemo(
    () => activeSectionEntries.map((entry) => sectionPlaneFromSpec(entry.spec)),
    [activeSectionEntries],
  );
  clipPlanesRef.current = activeClipPlanes;

  const applyClippingToObject = (root: THREE.Object3D, planes: readonly THREE.Plane[]) => {
    root.traverse((obj) => {
      const mat = (obj as { material?: THREE.Material | THREE.Material[] }).material;
      if (!mat) return;
      const mats = Array.isArray(mat) ? mat : [mat];
      for (const m of mats) {
        const hadLen = m.clippingPlanes?.length ?? 0;
        if (planes.length === 0) {
          if (hadLen > 0 || m.clippingPlanes !== null) {
            m.clippingPlanes = null;
            if (hadLen > 0) m.needsUpdate = true;
          }
        } else {
          m.clippingPlanes = planes as THREE.Plane[];
          if (hadLen !== planes.length) m.needsUpdate = true;
        }
      }
    });
  };
  const cornerPreview = useMemo(() => {
    if (!cornerToolActive || !sketchPlane || !activeSketchId) return null;
    const sk = sketchById(document, activeSketchId);
    if (!sk) return null;
    const ctx = parameterContext(document);
    return previewActiveCornerTool(
      sk,
      editingCornerId,
      drawTool === 'sketchFillet' ? 'sketchFillet' : 'chamfer',
      cornerPicks,
      parseSketchLength(sketchFilletRadius, 0),
      chamferMode,
      parseSketchLength(chamferDist1, 0),
      parseSketchLength(chamferDist2, 0),
      ctx,
      {
        filletType: sketchFilletType,
        distance2: parseSketchLength(sketchFilletDist2, 0),
        continuity: sketchFilletContinuity,
        fullness: sketchFilletFullness,
        skew: sketchFilletSkew,
        printFlip: sketchFilletPrintFlip,
        printAngle: sketchFilletPrintAngle,
      },
    );
  }, [
    cornerToolActive,
    drawTool,
    sketchPlane,
    activeSketchId,
    document,
    cornerPicks,
    sketchFilletRadius,
    sketchFilletType,
    sketchFilletDist2,
    sketchFilletContinuity,
    sketchFilletFullness,
    sketchFilletSkew,
    sketchFilletPrintFlip,
    sketchFilletPrintAngle,
    chamferMode,
    chamferDist1,
    chamferDist2,
    editingCornerId,
  ]);

  const cornerHoverPreview = useMemo(() => {
    if (!cornerToolActive || !sketchPlane || !activeSketchId || !cornerHover) return null;
    const hoverPick =
      cornerHover.kind === 'node'
        ? !cornerHover.alreadyPicked
          ? cornerHover.corner
          : null
        : cornerHover.kind === 'line'
          ? cornerHover.chainCorner ?? null
          : null;
    if (!hoverPick) return null;
    const sk = sketchById(document, activeSketchId);
    if (!sk) return null;
    const ctx = parameterContext(document);
    const toolSketch = sketchForCornerTool(sk, editingCornerId, ctx);
    if (drawTool === 'sketchFillet') {
      return previewFilletCorners(toolSketch, [hoverPick], parseSketchLength(sketchFilletRadius, 0), ctx, {
        filletType: sketchFilletType,
        distance2: parseSketchLength(sketchFilletDist2, 0),
        continuity: sketchFilletContinuity,
        fullness: sketchFilletFullness,
        skew: sketchFilletSkew,
        printFlip: sketchFilletPrintFlip,
        printAngle: sketchFilletPrintAngle,
      });
    }
    return previewChamferCorners(
      toolSketch,
      [hoverPick],
      chamferMode,
      parseSketchLength(chamferDist1, 0),
      parseSketchLength(chamferDist2, 0),
      ctx,
    );
  }, [
    cornerToolActive,
    drawTool,
    sketchPlane,
    activeSketchId,
    document,
    cornerHover,
    sketchFilletRadius,
    sketchFilletType,
    sketchFilletDist2,
    sketchFilletContinuity,
    sketchFilletFullness,
    sketchFilletSkew,
    sketchFilletPrintFlip,
    sketchFilletPrintAngle,
    chamferMode,
    chamferDist1,
    chamferDist2,
    editingCornerId,
  ]);

  useEffect(() => {
    setInferenceArmListener((tracked) => useSketchStore.getState().setTracked(tracked));
    return () => setInferenceArmListener(null);
  }, []);

  // Setup Three.js scene
  useEffect(() => {
    if (!containerRef.current) return;

    const container = containerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(themeColor('viewport-bg'));
    sceneRef.current = scene;

    // Cameras (Z-up matching Isometric Home View). Isometric is the orthographic default;
    // perspective is the same eye point with a field of view, so the switch keeps the framing.
    const frustumHeight = HOME_FRUSTUM_HEIGHT;
    const aspect = width / Math.max(height, 1);
    const orthoCam = new THREE.OrthographicCamera(
      (-frustumHeight * aspect) / 2,
      (frustumHeight * aspect) / 2,
      frustumHeight / 2,
      -frustumHeight / 2,
      -10000,
      10000,
    );
    orthoCam.up.set(0, 0, 1);
    orthoCam.position.copy(HOME_VIEW_DIRECTION).multiplyScalar(HOME_VIEW_DISTANCE);
    orthoCam.up.copy(HOME_VIEW_UP);
    orthoCam.lookAt(0, 0, 0);

    const perspCam = new THREE.PerspectiveCamera(PERSPECTIVE_FOV, aspect, 0.1, 200000);
    perspCam.up.set(0, 0, 1);
    perspCam.position
      .copy(HOME_VIEW_DIRECTION)
      .multiplyScalar(perspectiveReach(HOME_FRUSTUM_HEIGHT, PERSPECTIVE_FOV));
    perspCam.up.copy(orthoCam.up);
    perspCam.lookAt(0, 0, 0);

    const initProjection = useSettingsStore.getState().projection;
    let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera =
      initProjection === 'perspective' || initProjection === 'perspective-ortho' ? perspCam : orthoCam;

    // Renderer with multi-pass HUD support
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, stencil: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.localClippingEnabled = true;
    renderer.autoClear = false;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.style.display = 'block';
    renderer.domElement.setAttribute('data-kerno-webgl-canvas', 'true');
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Calibrated Z-up studio environment map: crisp specular reflections
    // on chrome, glass, glossy paint, and fillets without whitewashing unpainted solids.
    const envRenderTarget = createStudioEnvironment(renderer);
    scene.environment = envRenderTarget.texture;

    // View-relative lighting, like Fusion's default rig: a key above and to the
    // left of the view plus a fill from the other side, both following the camera.
    // A fixed world rig left whichever half the key missed permanently dark.
    const hemiLight = new THREE.HemisphereLight(themeColor('hemi-sky'), themeColor('hemi-ground'), 0.58);
    scene.add(hemiLight);

    const dirLight1 = new THREE.DirectionalLight(themeColor('dir-light-1'), 1.25);
    scene.add(dirLight1);
    scene.add(dirLight1.target);

    const dirLight2 = new THREE.DirectionalLight(themeColor('dir-light-2'), 0.52);
    scene.add(dirLight2);
    scene.add(dirLight2.target);

    // The theme's ground is nearly black, which hid every downward face. Keep its
    // tint but raise it toward the sky so the underside still shows its form.
    hemiLight.groundColor.lerp(hemiLight.color, 0.35);

    scene.add(solidGroupRef.current);
    scene.add(batchedHighlightGroupRef.current);
    xrayGroupRef.current.renderOrder = 12;
    scene.add(xrayGroupRef.current);

    const origin = createOriginPlanes();
    origin.visible = false;
    scene.add(origin);
    originRef.current = origin;

    const grid = new SketchGrid();
    grid.applyTheme();
    grid.group.visible = false;
    scene.add(grid.group);
    gridRef.current = grid;

    const groundGrid = new SketchGrid(0.55);
    groundGrid.setPlane('xy', null);
    groundGrid.setCover(true);
    groundGrid.applyTheme();
    groundGrid.group.visible = false;
    scene.add(groundGrid.group);
    groundGridRef.current = groundGrid;

    scene.add(profileRef.current);
    scene.add(previewRef.current);
    scene.add(filletPreviewRef.current);
    scene.add(filletGroupRef.current);
    scene.add(vertexMarkersGroupRef.current);
    scene.add(chamferPreviewRef.current);
    scene.add(chamferGroupRef.current);
    scene.add(offsetArrowGroupRef.current);
    scene.add(sketchToolArrowGroupRef.current);
    scene.add(moveGroupRef.current);
    scene.add(sketchMoveGroupRef.current);
    scene.add(patternCircAngleGroupRef.current);
    scene.add(solidPatternPreviewGroupRef.current);
    scene.add(solidPatternOverlayGroupRef.current);
    scene.add(solidPatternRectArrowGroupRef.current);
    scene.add(solidPatternCircAngleGroupRef.current);
    scene.add(textOverlayGroupRef.current);
    scene.add(assetPlaceOverlayGroupRef.current);
    scene.add(calibrateOverlayGroupRef.current);
    scene.add(sketchCanvasGroupRef.current);
    scene.add(moveCopyGroupRef.current);
    scene.add(alignOverlayGroupRef.current);
    const physicsOverlay = new PhysicsViewportOverlay();
    physicsOverlayRef.current = physicsOverlay;
    scene.add(physicsOverlay.group);
    scene.add(combineOverlayGroupRef.current);
    scene.add(splitBodyOverlayGroupRef.current);
    scene.add(sectionCapGroupRef.current);
    scene.add(sectionOverlayGroupRef.current);
    scene.add(printOrientOverlayGroupRef.current);
    scene.add(overhangOverlayGroupRef.current);
    scene.add(sectionArrowGroupRef.current);
    scene.add(draftPreviewGroupRef.current);
    scene.add(pluginPreviewGroupRef.current);
    scene.add(pluginCommittedMeshGroupRef.current);
    scene.add(pluginArrowGroupRef.current);
    scene.add(pluginAngleGizmoGroupRef.current);
    scene.add(threadPreviewGroupRef.current);
    scene.add(committedThreadsGroupRef.current);
    scene.add(threadArrowGroupRef.current);
    scene.add(textDepthArrowGroupRef.current);
    scene.add(sweepPreviewGroupRef.current);
    scene.add(sweepArrowGroupRef.current);
    scene.add(holeArrowGroupRef.current);
    scene.add(holeDiameterArrowGroupRef.current);
    scene.add(holeCutPreviewGroupRef.current);
    scene.add(holeDragMeshGroupRef.current);
    scene.add(holeMoveGroupRef.current);
    scene.add(constructionPlanesGroupRef.current);
    scene.add(constructionPreviewGroupRef.current);
    scene.add(constructionArrowGroupRef.current);
    scene.add(constructionAngleGizmoGroupRef.current);
    scene.add(constructionAxisGroupRef.current);
    scene.add(revolvePreviewRef.current);
    scene.add(revolveAngleGizmoGroupRef.current);
    scene.add(revolveAxisGroupRef.current);
    scene.add(revolveOverlayGroupRef.current);
    scene.add(loftAngleGizmoGroupRef.current);
    scene.add(inkRef.current);
    scene.add(inkOverlayRef.current);
    scene.add(edgeRef.current);
    scene.add(megaEdgeRef.current);
    scene.add(curveOutlineRef.current);
    const glyph = new SnapGlyph();
    glyph.applyTheme();
    scene.add(glyph.group);
    glyphRef.current = glyph;
    const arcCenterGlyph = new SnapGlyph();
    arcCenterGlyph.applyTheme();
    scene.add(arcCenterGlyph.group);
    arcCenterGlyphRef.current = arcCenterGlyph;
    const nodes = new EndpointNodes();
    scene.add(nodes.group);
    nodesRef.current = nodes;
    const unsubTheme = subscribeTheme((tokens) => {
      scene.background = new THREE.Color(tokens['viewport-bg']);
      hemiLight.color.set(tokens['hemi-sky']);
      hemiLight.groundColor.set(tokens['hemi-ground']).lerp(hemiLight.color, 0.35);
      dirLight1.color.set(tokens['dir-light-1']);
      dirLight2.color.set(tokens['dir-light-2']);
      if (originRef.current) applyOriginPlanesTheme(originRef.current);
      grid.applyTheme();
      groundGrid.applyTheme();
      glyph.applyTheme();
      arcCenterGlyph.applyTheme();
      markSceneDirtyRef.current();
    });

    // Camera Controller (FreeOrbit)
    const controller = new CadCameraController(camera, container, {
      suppressShiftLeftOrbit: () =>
        useFilletStore.getState().active ||
        useChamferStore.getState().active ||
        useExtrudeStore.getState().active,
      navigation: useSettingsStore.getState().navigation,
    });
    // A design reopens on the view it was left on. The legacy single view state is
    // only a fallback for documents that predate the library.
    const savedCamera =
      loadCameraFor(useDocumentStore.getState().document.id) ?? loadViewState()?.camera;
    if (savedCamera) {
      camera.position.set(...savedCamera.pos);
      camera.quaternion.set(...savedCamera.quat);
      camera.up.set(...savedCamera.up);
      camera.zoom = savedCamera.zoom;
      controller.target.set(...savedCamera.target);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
    }
    setCameraController(controller);
    activeCameraRef.current = camera;
    setViewCamera(camera);

    const applyFrustum = () => {
      const w = containerRef.current?.clientWidth ?? width;
      const h = containerRef.current?.clientHeight ?? height;
      const asp = w / Math.max(h, 1);
      if (isOrthographicCamera(camera)) {
        camera.left = (-frustumHeight * asp) / 2;
        camera.right = (frustumHeight * asp) / 2;
        camera.top = frustumHeight / 2;
        camera.bottom = -frustumHeight / 2;
      } else {
        camera.aspect = asp;
      }
      camera.updateProjectionMatrix();
    };

    const activeSketchOrthoNormal = (): [number, number, number] | null => {
      const sk = useSketchStore.getState();
      if (sk.mode !== 'draw' || !sk.plane) return null;
      const n = frameVectors(sk.plane, sk.placement).normal;
      return [n.x, n.y, n.z];
    };

    const isCurrentViewFaceOn = (): boolean => {
      const dx = camera.position.x - controller.target.x;
      const dy = camera.position.y - controller.target.y;
      const dz = camera.position.z - controller.target.z;
      return isOrthoFaceDirection(dx, dy, dz, activeSketchOrthoNormal());
    };

    /**
     * Distance from `controller.target` toward the camera to the frontmost visible surface
     * (active sketch plane, or front face of visible solids' bounding box). Matching the
     * perspective/ortho frustum at this plane keeps the front face you are looking at the
     * exact same screen size across a perspective <-> orthographic switch (zero shrink/jump).
     */
    const frontSurfaceOffset = (dir: THREE.Vector3): number => {
      const sk = useSketchStore.getState();
      if (sk.mode === 'draw' && sk.plane) {
        const frame = frameVectors(sk.plane, sk.placement);
        const raw =
          (frame.origin.x - controller.target.x) * dir.x +
          (frame.origin.y - controller.target.y) * dir.y +
          (frame.origin.z - controller.target.z) * dir.z;
        return Math.max(0, raw);
      }
      const visible = filterVisibleSolids(
        displaySolidsRef.current,
        useDocumentStore.getState().document.bodies,
      );
      const bounds = visible.length > 0 ? boundsOfSolids(visible) : null;
      if (!bounds) return 0;
      const fx = dir.x >= 0 ? bounds.max[0] : bounds.min[0];
      const fy = dir.y >= 0 ? bounds.max[1] : bounds.min[1];
      const fz = dir.z >= 0 ? bounds.max[2] : bounds.min[2];
      const raw =
        (fx - controller.target.x) * dir.x +
        (fy - controller.target.y) * dir.y +
        (fz - controller.target.z) * dir.z;
      return Math.max(0, raw);
    };

    /**
     * Swap the projection under the same eye. The two views frame the front surface at the
     * exact same height, so a switch does not jump or shrink the face you are looking at.
     */
    const swapCameraType = (usePerspective: boolean, persist = true) => {
      const next = usePerspective ? perspCam : orthoCam;
      if (next === camera) return;
      const dir = new THREE.Vector3().subVectors(camera.position, controller.target);
      const dist = Math.max(dir.length(), 1e-3);
      dir.normalize();
      const frontOff = frontSurfaceOffset(dir);
      if (next === perspCam) {
        const height = orthoViewHeight(orthoCam.top - orthoCam.bottom, orthoCam.zoom);
        const effectiveReach = perspectiveReach(height, PERSPECTIVE_FOV);
        const reach = effectiveReach + frontOff;
        perspCam.position.copy(controller.target).addScaledVector(dir, reach);
        perspCam.zoom = 1;
        perspCam.near = Math.max(0.01, Math.min(reach * 0.005, 50));
        perspCam.far = Math.max(reach * 20, 10000);
        if (controller.anim.active) {
          controller.anim.radius1 = reach;
          controller.anim.radius = reach;
        }
      } else {
        const clampedOff = Math.min(frontOff, dist * 0.85);
        const effectiveDist = Math.max(dist - clampedOff, 1e-3);
        orthoCam.zoom = orthoZoomForDistance(frustumHeight, effectiveDist, PERSPECTIVE_FOV);
        orthoCam.position.copy(controller.target).addScaledVector(dir, dist);
        if (controller.anim.active) {
          controller.anim.radius1 = dist;
          controller.anim.radius = dist;
        }
      }
      next.quaternion.copy(camera.quaternion);
      next.up.copy(camera.up);
      camera = next;
      controller.camera = next;
      activeCameraRef.current = next;
      applyFrustum();
      camera.updateMatrixWorld();
      setViewCamera(next);
      if (persist) persistCameraNow();
      markSceneDirtyRef.current();
    };

    const setProjectionNow = (mode: ProjectionMode) => {
      if (mode === 'perspective') {
        swapCameraType(true);
      } else if (mode === 'isometric') {
        swapCameraType(false);
      } else {
        swapCameraType(!isCurrentViewFaceOn());
      }
    };
    applyProjectionRef.current = setProjectionNow;

    const persistCameraNow = () => {
      const liveDoc = useDocumentStore.getState().document;
      const hasSolidFeatures = liveDoc.features.some(
        (f) => Boolean(f) && !f.suppressed && f.type !== 'sketch',
      );
      if (hasSolidFeatures && useKernelStore.getState().solids.length === 0) {
        // Never overwrite a design's saved camera with the temporary empty/default camera while solids are still loading.
        return;
      }
      saveCameraFor(liveDoc.id, {
        pos: [camera.position.x, camera.position.y, camera.position.z],
        quat: [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w],
        target: [controller.target.x, controller.target.y, controller.target.z],
        up: [camera.up.x, camera.up.y, camera.up.z],
        zoom: camera.zoom,
      });
    };
    window.addEventListener('pagehide', persistCameraNow);
    window.addEventListener('beforeunload', persistCameraNow);

    // ViewCube HUD (Authentic 3D Chamfered ViewCube in Upper Right)
    const viewCubeHUD = new ViewCubeHUD(controller, container, width, height);
    viewCubeHudRef.current = viewCubeHUD;
    viewCubeHUD.setPrefs(useSettingsStore.getState().viewCube);
    viewCubeHUD.setShowHomeButton(useSettingsStore.getState().showViewCubeHome);
    viewCubeHUD.onHomeClick = () => {
      window.dispatchEvent(new CustomEvent('gcad:reset-view'));
    };
    viewCubeHUD.onContextMenu = (pos) => {
      setViewCubeMenu(pos);
    };
    viewCubeHUD.onPositionCommit = ({ right, top, isMobile }) => {
      useSettingsStore
        .getState()
        .setViewCube(isMobile ? { mobileRight: right, mobileTop: top } : { right, top });
    };
    viewCubeHUD.onSizeCommit = ({ size, isMobile }) => {
      useSettingsStore
        .getState()
        .setViewCube(isMobile ? { mobileSize: size } : { size });
    };
    viewCubeHUD.onAdjustLayout = (info) => {
      setViewCubeAnchor(info);
    };

    // Demand-driven render loop: sleeps at 0% CPU/GPU whenever scene, camera, and HUD animations are settled.
    let animId = 0;
    let rafScheduled = false;
    let disposed = false;
    let outlineStamp = '';
    let lastRenderedCamStamp = '';
    let cameraSettleTimer: ReturnType<typeof setTimeout> | null = null;
    let sceneDirty = true;
    let lineResDirty = true;
    const scheduleRender = (markDirty = false, markLinesDirty = false) => {
      if (markDirty) sceneDirty = true;
      if (markLinesDirty) lineResDirty = true;
      if (disposed || rafScheduled) return;
      rafScheduled = true;
      animId = requestAnimationFrame(animate);
    };
    markSceneDirtyRef.current = () => {
      scheduleRender(true, true);
    };
    viewCubeHUD.onDirty = () => {
      scheduleRender(true, false);
    };
    const scheduleCameraSettle = () => {
      if (cameraSettleTimer !== null) clearTimeout(cameraSettleTimer);
      cameraSettleTimer = setTimeout(() => {
        cameraSettleTimer = null;
        if (isPointerDownRef.current) {
          scheduleCameraSettle();
          return;
        }
        persistCameraNow();
        noteCameraMoved();
      }, 380);
    };
    const onViewportPointerDown = () => {
      isPointerDownRef.current = true;
      if (facePullSettleTimerRef.current !== null) {
        clearTimeout(facePullSettleTimerRef.current);
        facePullSettleTimerRef.current = null;
      }
      scheduleRender(true, false);
    };
    const onViewportPointerUp = (e: PointerEvent) => {
      isPointerDownRef.current = false;
      if (e.pointerType === 'pen') penPointersRef.current.delete(e.pointerId);
      if (e.pointerType === 'touch') {
        activeTouchesRef.current.delete(e.pointerId);
        if (activeTouchesRef.current.size === 0) {
          multiTouchRef.current = false;
          touchGestureRef.current = null;
        }
      }
      const pendingRelease = facePullReleaseTriggerRef.current;
      if (pendingRelease) {
        facePullReleaseTriggerRef.current = null;
        pendingRelease();
      }
      scheduleRender(true, false);
      scheduleZoomRefineRef.current();
    };
    const onViewportWheel = () => {
      lastCamMoveMsRef.current = performance.now();
      scheduleRender(true, false);
      scheduleZoomRefineRef.current();
    };
    const onViewportActivity = () => {
      scheduleRender(true, false);
    };
    const onVisibilityChange = () => {
      if (!window.document.hidden) scheduleRender(true, true);
    };
    container.addEventListener('pointerdown', onViewportPointerDown, { passive: true });
    window.addEventListener('pointerup', onViewportPointerUp, { passive: true });
    window.addEventListener('pointercancel', onViewportPointerUp, { passive: true });
    container.addEventListener('pointermove', onViewportActivity, { passive: true });
    container.addEventListener('wheel', onViewportWheel, { passive: true });
    window.addEventListener('keydown', onViewportActivity, { passive: true });
    window.document.addEventListener('visibilitychange', onVisibilityChange);

    const syncLineGroupResolutions = (sizeVec: THREE.Vector2) => {
      for (const group of [
        inkRef.current,
        inkOverlayRef.current,
        edgeRef.current,
        curveOutlineRef.current,
        sectionCapGroupRef.current,
        constructionPlanesGroupRef.current,
        constructionPreviewGroupRef.current,
        revolveOverlayGroupRef.current,
        loftAngleGizmoGroupRef.current,
        moveCopyGroupRef.current,
      ...(physicsOverlayRef.current ? [physicsOverlayRef.current.group] : []),
        previewRef.current,
        filletPreviewRef.current,
        chamferPreviewRef.current,
      ]) {
        group.traverse((child) => {
          const mat = (child as Line2).material as LineMaterial | undefined;
          if (mat && 'resolution' in mat && mat.resolution instanceof THREE.Vector2) {
            mat.resolution.copy(sizeVec);
          }
        });
      }
    };

    const eye = new THREE.Vector3();
    const lightFocus = new THREE.Vector3();
    const lightForward = new THREE.Vector3();
    const lightRight = new THREE.Vector3();
    const lightUp = new THREE.Vector3();
    /**
     * Attach the key and fill to the view, the way Fusion's default rig does: the
     * key sits above and to the left of the screen, the fill opposite and lower.
     * Whatever you orbit to is lit, so no side is permanently in the dark.
     */
    const updateViewLights = () => {
      camera.getWorldDirection(lightForward);
      lightRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      lightUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      lightFocus.copy(controller.target);
      hemiLight.position.copy(lightUp);
      const reach = Math.max(camera.position.distanceTo(controller.target), 1);
      dirLight1.position
        .copy(lightFocus)
        .addScaledVector(lightForward, -reach)
        .addScaledVector(lightRight, -0.55 * reach)
        .addScaledVector(lightUp, 0.7 * reach);
      dirLight1.target.position.copy(lightFocus);
      dirLight2.position
        .copy(lightFocus)
        .addScaledVector(lightForward, -0.6 * reach)
        .addScaledVector(lightRight, 0.85 * reach)
        .addScaledVector(lightUp, -0.3 * reach);
      dirLight2.target.position.copy(lightFocus);
    };
    let lastSpaceMouseMs = 0;
    /**
     * Orthographic near/far follow the content so edge depth bias stays sub-pixel on small
     * parts (depthFit.ts). Content bounds are re-measured at most every 250 ms; the margin in
     * fitOrthoDepthRange covers anything added in between.
     */
    let depthFitBounds: THREE.Box3 | null = null;
    let depthFitMeasuredAt = -Infinity;
    const depthFitExclude = new Set<THREE.Object3D>([grid.group, groundGrid.group]);
    const depthFitEye = new THREE.Vector3();
    const fitOrthoDepth = (ortho: THREE.OrthographicCamera, nowMs: number) => {
      if (nowMs - depthFitMeasuredAt > 250) {
        depthFitMeasuredAt = nowMs;
        const measured = visibleContentBounds(scene, depthFitExclude);
        depthFitBounds = measured.isEmpty() ? null : measured;
      }
      ortho.getWorldDirection(depthFitEye);
      const zoom = Math.max(ortho.zoom, 1e-6);
      const next = fitOrthoDepthRange({
        bounds: depthFitBounds,
        target: controller.target,
        cameraPosition: ortho.position,
        viewDirection: depthFitEye,
        visibleExtent: Math.max(ortho.top - ortho.bottom, ortho.right - ortho.left) / zoom,
      });
      if (depthRangeChanged(ortho, next)) {
        ortho.near = next.near;
        ortho.far = next.far;
        ortho.updateProjectionMatrix();
      }
    };

    const animate = () => {
      rafScheduled = false;
      if (disposed) return;
      const nowMs = performance.now();
      const smAxes = getLiveSpaceMouseAxes();
      const spaceMouseActive = hasActiveSpaceMouseMotion(smAxes);
      if (spaceMouseActive) {
        const dtSec = lastSpaceMouseMs > 0 ? (nowMs - lastSpaceMouseMs) / 1000 : 1 / 60;
        lastSpaceMouseMs = nowMs;
        applySpaceMouseFrame(
          controller,
          smAxes,
          dtSec,
          { width: container.clientWidth, height: container.clientHeight },
          useSettingsStore.getState().navigation,
        );
      } else {
        lastSpaceMouseMs = 0;
      }
      controller.updateAnimation();
      camera.updateMatrixWorld();
      const cameraAnimating = (controller as unknown as { anim?: { active?: boolean } }).anim?.active === true;
      if (useSettingsStore.getState().projection === 'perspective-ortho') {
        const faceOn = isCurrentViewFaceOn();
        if (camera === orthoCam && !faceOn) {
          swapCameraType(true, false);
        } else if (camera === perspCam && faceOn && !cameraAnimating) {
          swapCameraType(false, false);
        }
      }
      const nextCamStamp = `${camera.position.x.toFixed(4)},${camera.position.y.toFixed(4)},${camera.position.z.toFixed(4)},${camera.quaternion.x.toFixed(4)},${camera.quaternion.y.toFixed(4)},${camera.quaternion.z.toFixed(4)},${camera.quaternion.w.toFixed(4)},${controller.target.x.toFixed(4)},${controller.target.y.toFixed(4)},${controller.target.z.toFixed(4)},${camera.zoom.toFixed(4)}`;
      const camMoved = nextCamStamp !== lastRenderedCamStamp;
      if (camMoved) {
        lastCamMoveMsRef.current = nowMs;
        scheduleCameraSettle();
        scheduleZoomRefineRef.current();
      }
      const hudFlashing = viewCubeHUD.isFlashing;
      const kState = useKernelStore.getState();
      const globalPreviewBusy = kState.previewBusy || kState.commitProbing;
      const busyArrowsToPulse: ExtrudeArrow[] = [];
      const idleArrowsToClear: ExtrudeArrow[] = [];
      const classifyArrows = (list: readonly ExtrudeArrow[] | undefined, busy: boolean) => {
        if (!list?.length) return;
        for (const a of list) {
          if (busy) busyArrowsToPulse.push(a);
          else if (a.root.userData.busy) idleArrowsToClear.push(a);
        }
      };
      classifyArrows(arrowsRef.current, globalPreviewBusy || previewHold.current !== null);
      classifyArrows(filletArrowRef.current?.arrows, globalPreviewBusy || filletHold.current !== null);
      classifyArrows(chamferArrowsRef.current, globalPreviewBusy || chamferHold.current !== null);
      classifyArrows(pluginArrowsRef.current, globalPreviewBusy);
        classifyArrows(threadArrowsRef.current, globalPreviewBusy);
      classifyArrows(textDepthArrowsRef.current, globalPreviewBusy);
        classifyArrows(sweepArrowsRef.current, globalPreviewBusy);
      classifyArrows(holeArrowsRef.current, globalPreviewBusy);
      classifyArrows(holeDiameterArrowsRef.current, globalPreviewBusy);
      classifyArrows(solidPatternRectArrowsRef.current, globalPreviewBusy);
      const previewPulsing = busyArrowsToPulse.length > 0;
      const shouldRender =
        sceneDirty ||
        camMoved ||
        cameraAnimating ||
        hudFlashing ||
        previewPulsing ||
        idleArrowsToClear.length > 0 ||
        spaceMouseActive;
      if (!shouldRender) return;

      sceneDirty = false;
      lastRenderedCamStamp = nextCamStamp;
      updateViewLights();
      notifyCameraFrame();
      if (originRef.current?.visible) {
        const viewH = Math.max(container.clientHeight, 1);
        const targetPx = Math.min(150, Math.max(96, viewH * 0.18));
        const isOrtho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
        let wpp: number;
        if (isOrtho) {
          const ortho = camera as THREE.OrthographicCamera;
          wpp = (ortho.top - ortho.bottom) / (Math.max(ortho.zoom, 1e-6) * viewH);
        } else {
          const persp = camera as THREE.PerspectiveCamera;
          const depth = Math.max(camera.position.length(), 1e-4);
          const fovRad = ((persp.fov ?? 45) * Math.PI) / 180;
          wpp = (2 * Math.tan(fovRad / 2) * depth) / (Math.max(persp.zoom, 1e-6) * viewH);
        }
        originRef.current.scale.setScalar(Math.max(wpp * targetPx, 1e-4));
      }
      const sketchNow = useSketchStore.getState();
      if (camMoved && sketchNow.mode === 'pick-plane' && sketchNow.showOrigin && originRef.current?.visible && gridRef.current) {
        const inferred = inferOriginPlaneForView(camera);
        if (pickPlanePreviewIsDatumRef.current || inferred.straightOn) {
          pickPlanePreviewIsDatumRef.current = true;
          gridRef.current.setPlane(inferred.plane, null);
          gridRef.current.group.visible = true;
          hoverOriginPlane(originRef.current, inferred.plane);
        }
      }
      if (constructionAxisGroupRef.current.visible) {
        if (originRef.current?.visible) {
          constructionAxisGroupRef.current.scale.copy(originRef.current.scale);
        } else {
          const dist = Math.max(camera.position.length(), 1);
          const wpp = worldUnitsPerPixel(camera, container.clientHeight, dist);
          constructionAxisGroupRef.current.scale.setScalar(Math.max(wpp * 84, 1e-4));
        }
      }
      if (gridRef.current?.group.visible) {
        gridRef.current.update(camera, controller.target, container.clientHeight);
      }
      const groundGridNow = groundGridRef.current;
      if (groundGridNow) {
        const wantGround = useSettingsStore.getState().showGroundGrid && !gridRef.current?.group.visible;
        groundGridNow.group.visible = wantGround;
        if (wantGround) {
          groundGridNow.update(camera, controller.target, container.clientHeight);
        }
      }
      const size = new THREE.Vector2();
      renderer.getSize(size);
      eye.copy(camera.position).sub(controller.target);
      if (isMegaAssemblyRef.current) {
        if (curveOutlineRef.current.children.length > 0) {
          while (curveOutlineRef.current.children.length > 0) {
            const child = curveOutlineRef.current.children[0];
            curveOutlineRef.current.remove(child);
            disposeThreeObject(child, deferredMaterialDisposeRef.current);
          }
          outlineStamp = '';
        }
      } else if (eye.lengthSq() > 1e-8) {
        eye.normalize();
        const shown = displaySolidsRef.current;
        const hidden = bodiesRef.current;
        const isPersp = !isOrthographicCamera(camera);
        const camPosKey = isPersp
          ? `|p:${camera.position.x.toFixed(1)},${camera.position.y.toFixed(1)},${camera.position.z.toFixed(1)}`
          : '';
        const stamp = `${displaySolidsVersionRef.current}|${zoomRefineVersionRef.current}|${filletMaskVersionRef.current}|${eye.x.toFixed(3)}|${eye.y.toFixed(3)}|${eye.z.toFixed(3)}${camPosKey}|${shown.map((solid) => `${solid.bodyId}:${hidden[solid.bodyId]?.visible === false ? 0 : 1}`).join(',')}`;
        if (stamp !== outlineStamp) {
          outlineStamp = stamp;
          const outlineSolids =
            activeRefinedFacesRef.current.size > 0
              ? shown.map((solid) => ({
                  bodyId: solid.bodyId,
                  faces: solid.faces.map((face) => {
                    if (face.kernelFaceIndex === undefined) return face;
                    const refinedEntry = solidKernelFaceMapRef.current.get(
                      `${solid.bodyId}|${face.kernelFaceIndex}`,
                    );
                    if (!refinedEntry) return face;
                    const posAttr = refinedEntry.mesh.geometry.getAttribute('position') as
                      | THREE.BufferAttribute
                      | undefined;
                    const idxAttr = refinedEntry.mesh.geometry.getIndex();
                    if (!posAttr || !idxAttr) return face;
                    const normAttr = refinedEntry.mesh.geometry.getAttribute('normal') as
                      | THREE.BufferAttribute
                      | undefined;
                    return {
                      geomType: face.geomType,
                      positions: posAttr.array as ArrayLike<number>,
                      indices: idxAttr.array as ArrayLike<number>,
                      ...(normAttr ? { normals: normAttr.array as ArrayLike<number> } : {}),
                    };
                  }),
                }))
              : shown;
          syncCurveOutlines(
            curveOutlineRef.current,
            outlineSolids,
            [eye.x, eye.y, eye.z],
            size,
            (bodyId) => bodiesRef.current[bodyId]?.visible === false,
            (bodyId, points) => {
              const segs = filletConvexSegsRef.current.get(bodyId);
              return segs && segs.length > 0 ? clipPolylineAgainstConvex(points, segs) : [points];
            },
            isPersp ? [camera.position.x, camera.position.y, camera.position.z] : undefined,
          );
          applyClippingToObject(curveOutlineRef.current, clipPlanesRef.current);
          applyClippingToObject(xrayGroupRef.current, clipPlanesRef.current);
          applyMoveTransformRef.current();
          applyPullHideRef.current();
        }
      }
      if (lineResDirty) {
        lineResDirty = false;
        syncLineGroupResolutions(size);
      }
      if (nodesRef.current) nodesRef.current.update(camera, container.clientHeight);
      if (arrowsRef.current.length) {
        poseExtrudeArrows(arrowsRef.current, camera, container.clientHeight);
      }
      if (filletArrowRef.current) poseExtrudeArrows(filletArrowRef.current.arrows, camera, container.clientHeight);
      if (chamferArrowsRef.current.length) poseExtrudeArrows(chamferArrowsRef.current, camera, container.clientHeight);
      if (busyArrowsToPulse.length) {
        const toMark = busyArrowsToPulse.filter((a) => !a.root.userData.busy);
        if (toMark.length) setExtrudePreviewBusy(previewRef.current, toMark, true);
        pulseBusyArrows(busyArrowsToPulse, nowMs);
      }
      if (idleArrowsToClear.length) {
        setExtrudePreviewBusy(previewRef.current, idleArrowsToClear, false);
      }
      if (vertexMarkersGroupRef.current.children.length > 0) {
        for (const child of vertexMarkersGroupRef.current.children) {
          const ud = child.userData as {
            radiusPx?: number;
            stemOrigin?: THREE.Vector3;
            stemDir?: THREE.Vector3;
            isStem?: boolean;
            isSnapX?: boolean;
          };
          if (ud.isSnapX) {
            const dist = Math.max(camera.position.distanceTo(child.position), 1e-3);
            const wpp = worldUnitsPerPixel(camera, container.clientHeight, dist);
            child.quaternion.copy(camera.quaternion);
            child.scale.setScalar(wpp * 14);
          } else if (ud.stemOrigin && ud.stemDir) {
            const dist = Math.max(camera.position.distanceTo(ud.stemOrigin), 1e-3);
            const wpp = worldUnitsPerPixel(camera, container.clientHeight, dist);
            const tipPos = ud.stemOrigin.clone().addScaledVector(ud.stemDir, wpp * VERTEX_BALL_STEM_PX);
            if (ud.isStem && child instanceof THREE.Line) {
              const posAttr = child.geometry.getAttribute('position') as THREE.BufferAttribute;
              posAttr.setXYZ(0, ud.stemOrigin.x, ud.stemOrigin.y, ud.stemOrigin.z);
              posAttr.setXYZ(1, tipPos.x, tipPos.y, tipPos.z);
              posAttr.needsUpdate = true;
            } else {
              child.position.copy(tipPos);
              child.scale.setScalar(wpp * (ud.radiusPx ?? 6));
            }
          } else {
            const dist = Math.max(camera.position.distanceTo(child.position), 1e-3);
            const wpp = worldUnitsPerPixel(camera, container.clientHeight, dist);
            const rPx = typeof ud.radiusPx === 'number' ? ud.radiusPx : 6;
            child.scale.setScalar(wpp * rPx);
          }
        }
      }
      if (offsetArrowsRef.current.length) poseExtrudeArrows(offsetArrowsRef.current, camera, container.clientHeight);
      if (sketchToolArrowsRef.current.length) poseExtrudeArrows(sketchToolArrowsRef.current, camera, container.clientHeight);
      if (sectionArrowsRef.current.length) poseExtrudeArrows(sectionArrowsRef.current, camera, container.clientHeight);
      if (sectionBallRef.current) {
        const anchor = sectionBallRef.current.userData.anchor as THREE.Vector3 | undefined;
        if (anchor) {
          const dist = Math.max(camera.position.distanceTo(anchor), 1);
          const radius = worldUnitsPerPixel(camera, container.clientHeight, dist) * 6;
          sectionBallRef.current.position.copy(anchor);
          sectionBallRef.current.scale.setScalar(radius);
        }
      }
      if (pluginArrowsRef.current.length) poseExtrudeArrows(pluginArrowsRef.current, camera, container.clientHeight);
      if (pluginAngleGizmoRef.current) pluginAngleGizmoRef.current.pose(camera, container.clientHeight);
      if (threadArrowsRef.current.length) poseExtrudeArrows(threadArrowsRef.current, camera, container.clientHeight);
      if (textDepthArrowsRef.current.length) poseExtrudeArrows(textDepthArrowsRef.current, camera, container.clientHeight);
      if (textOverlayGroupRef.current.children.length) poseTextOverlayHandles(textOverlayGroupRef.current, camera, container.clientHeight);
      if (sweepArrowsRef.current.length) poseExtrudeArrows(sweepArrowsRef.current, camera, container.clientHeight);
      if (holeArrowsRef.current.length) poseExtrudeArrows(holeArrowsRef.current, camera, container.clientHeight);
      if (holeDiameterArrowsRef.current.length) poseExtrudeArrows(holeDiameterArrowsRef.current, camera, container.clientHeight);
      if (holeMoveGizmoRef.current) holeMoveGizmoRef.current.pose(camera, container.clientHeight);
      if (constructionArrowsRef.current.length) poseExtrudeArrows(constructionArrowsRef.current, camera, container.clientHeight);
      if (constructionAngleGizmoRef.current) constructionAngleGizmoRef.current.pose(camera, container.clientHeight);
      if (revolveAngleGizmoRef.current) revolveAngleGizmoRef.current.pose(camera, container.clientHeight);
      if (loftAngleGizmoRef.current) loftAngleGizmoRef.current.pose(camera, container.clientHeight);
      if (moveGizmoRef.current) moveGizmoRef.current.pose(camera, container.clientHeight);
      if (sketchMoveGizmoRef.current) sketchMoveGizmoRef.current.pose(camera, container.clientHeight);
      if (patternCircAngleGizmoRef.current) patternCircAngleGizmoRef.current.pose(camera, container.clientHeight);
      if (solidPatternRectArrowsRef.current.length) {
        poseExtrudeArrows(solidPatternRectArrowsRef.current, camera, container.clientHeight);
      }
      if (solidPatternCircAngleGizmoRef.current) {
        solidPatternCircAngleGizmoRef.current.pose(camera, container.clientHeight);
      }
      if (glyphRef.current) {
        const moveNow = useMoveStore.getState();
        const pluginNow = usePluginToolStore.getState();
        const primPicking =
          pluginNow.active && (pluginNow.pickMode?.kind === 'point' || pluginNow.pickMode?.kind === 'pointPair' || pluginNow.pickMode?.kind === 'footprint' || pluginNow.pickMode?.kind === 'circle-footprint' || pluginNow.pickMode?.kind === 'helper-line');
        const primSnap = primPicking ? getPrimitiveSnapIndicator() : null;
        if (!primPicking) clearPrimitiveSnapIndicator();
        if (primSnap) {
          glyphRef.current.show(
            primSnap.kind,
            new THREE.Vector3(...primSnap.point),
            camera,
            container.clientWidth,
            container.clientHeight,
          );
          arcCenterGlyphRef.current?.hide();
        } else if (moveNow.active && moveNow.snapIndicator) {
          glyphRef.current.show(
            moveNow.snapIndicator.kind,
            new THREE.Vector3(...moveNow.snapIndicator.point),
            camera,
            container.clientWidth,
            container.clientHeight,
          );
          arcCenterGlyphRef.current?.hide();
        } else if (useHoleStore.getState().active && useHoleStore.getState().hoverSnap && useHoleStore.getState().hoverSnap!.kind !== 'face') {
          const snap = useHoleStore.getState().hoverSnap!;
          const snapKind =
            snap.kind === 'center'
              ? 'center'
              : snap.kind === 'midpoint'
                ? 'midpoint'
                : snap.kind === 'onSketch'
                  ? 'onCurve'
                  : 'endpoint';
          glyphRef.current.show(
            snapKind,
            new THREE.Vector3(...snap.at),
            camera,
            container.clientWidth,
            container.clientHeight,
          );
          arcCenterGlyphRef.current?.hide();
        } else {
          const marker = snapMarker(sketchNow);
          if (marker) {
            const lockedGuideCross =
              marker.kind === 'infer' &&
              (sketchNow.guides.length >= 2 ||
                (sketchNow.guides.length >= 1 && Boolean(sketchNow.snapInferredAngle)));
            glyphRef.current.show(
              marker.kind,
              marker.point,
              camera,
              container.clientWidth,
              container.clientHeight,
              perpRotationNow(sketchNow, camera),
              snapMarkColor(marker),
              lockedGuideCross,
            );
          } else {
            glyphRef.current.hide();
          }
          const centerMark = arcCenterGlyphRef.current;
          const center = arcCenterRef.current;
          if (centerMark) {
            if (marker && center) {
              centerMark.show('center', center, camera, container.clientWidth, container.clientHeight);
            } else if (!marker && center && useExtrudeStore.getState().active) {
              centerMark.show('endpoint', center, camera, container.clientWidth, container.clientHeight);
            } else if (
              sketchNow.mode === 'draw' &&
              sketchNow.tool === 'line' &&
              sketchNow.draft.length === 1 &&
              sketchNow.draftSnaps?.[0] === 'tangent'
            ) {
              centerMark.show(
                'tangent',
                new THREE.Vector3(...sketchNow.draft[0]),
                camera,
                container.clientWidth,
                container.clientHeight,
              );
            } else {
              centerMark.hide();
            }
          }
        }
      }
      const viewDist = Math.max(camera.position.distanceTo(controller.target), 1e-4);
      const wpp = worldUnitsPerPixel(camera, container.clientHeight, viewDist);
      const dashSize = Math.max(wpp * 10, 1e-5);
      const gapSize = Math.max(wpp * 7, 1e-5);
      for (const group of [inkRef.current, inkOverlayRef.current, pluginPreviewGroupRef.current]) {
        for (const child of group.children) {
          const mat = (child as Line2).material as LineMaterial | undefined;
          if (mat?.dashed) {
            mat.dashSize = dashSize;
            mat.gapSize = gapSize;
          }
          if (mat && 'resolution' in mat && mat.resolution instanceof THREE.Vector2) {
            mat.resolution.set(container.clientWidth, container.clientHeight);
          }
        }
      }
      const pluginNow = usePluginToolStore.getState();
      const pluginGhostBody =
        pluginNow.active &&
        pluginNow.pluginId === 'shell' &&
        pluginNow.values.mode === 'body' &&
        pluginNow.values.body &&
        typeof pluginNow.values.body === 'object' &&
        'bodyId' in pluginNow.values.body
          ? ((pluginNow.values.body as { bodyId: string }).bodyId || null)
          : null;
      updateShellGhostDepth(
        camera,
        solidGroupRef.current,
        edgeRef.current,
        pluginGhostBody,
      );
      if (isOrthographicCamera(camera)) fitOrthoDepth(camera, nowMs);
      renderer.clear();
      renderer.render(scene, camera);
      if (deferredMaterialDisposeRef.current.length > 0) {
        const staleMats = deferredMaterialDisposeRef.current;
        deferredMaterialDisposeRef.current = [];
        for (const mat of staleMats) mat.dispose();
      }
      viewCubeHUD.update(renderer);
      if (cameraAnimating || viewCubeHUD.isFlashing || previewPulsing || spaceMouseActive) {
        scheduleRender(false, false);
      }
    };
    setSpaceMouseMotionCallback(() => scheduleRender(true, true));
    const unsubKernelBusy = useKernelStore.subscribe((state, prev) => {
      if (state.previewBusy !== prev.previewBusy || state.commitProbing !== prev.commitProbing) {
        scheduleRender(true, false);
      }
    });
    void useSpaceMouseStore.getState().autoReconnect();
    scheduleRender(true, true);

    /**
     * Thumbnail for the design library. One extra pass into a small render target:
     * the picture is the design, not the gizmos, and the main drawing buffer is
     * untouched (this renderer does not keep its drawing buffer between frames).
     */
    const THUMBNAIL_WIDTH = 720;
    let capturing = false;
    /**
     * Tool dressing is hidden. The grid is not: a design that is a sketch should
     * photograph as a sketch, grid included, the way it looks while editing.
     */
    const thumbnailOverlays = () => [
      xrayGroupRef.current,
      origin,
      profileRef.current,
      previewRef.current,
      filletPreviewRef.current,
      filletGroupRef.current,
      vertexMarkersGroupRef.current,
      chamferPreviewRef.current,
      chamferGroupRef.current,
      offsetArrowGroupRef.current,
      sketchToolArrowGroupRef.current,
      moveGroupRef.current,
      sketchMoveGroupRef.current,
      patternCircAngleGroupRef.current,
      moveCopyGroupRef.current,
      ...(physicsOverlayRef.current ? [physicsOverlayRef.current.group] : []),
      combineOverlayGroupRef.current,
      splitBodyOverlayGroupRef.current,
      sectionCapGroupRef.current,
      sectionOverlayGroupRef.current,
      printOrientOverlayGroupRef.current,
      overhangOverlayGroupRef.current,
      sectionArrowGroupRef.current,
      draftPreviewGroupRef.current,
      pluginPreviewGroupRef.current,
      pluginCommittedMeshGroupRef.current,
      pluginArrowGroupRef.current,
      pluginAngleGizmoGroupRef.current,
      threadPreviewGroupRef.current,
      committedThreadsGroupRef.current,
      threadArrowGroupRef.current,
      textDepthArrowGroupRef.current,
      sweepPreviewGroupRef.current,
      sweepArrowGroupRef.current,
      holeArrowGroupRef.current,
      holeDiameterArrowGroupRef.current,
      holeMoveGroupRef.current,
      constructionPlanesGroupRef.current,
      constructionPreviewGroupRef.current,
      constructionArrowGroupRef.current,
      constructionAngleGizmoGroupRef.current,
      constructionAxisGroupRef.current,
      revolvePreviewRef.current,
      revolveAngleGizmoGroupRef.current,
      revolveAxisGroupRef.current,
      revolveOverlayGroupRef.current,
      loftAngleGizmoGroupRef.current,
      inkOverlayRef.current,
      glyph.group,
      arcCenterGlyph.group,
      nodes.group,
    ];

    /**
     * Expand a box with the points of a group. Sketch curves are Line2 instances whose
     * positions live in `instanceStart` / `instanceEnd`; Box3.setFromObject cannot see
     * those, which is why a sketch used to measure as empty and photograph unfitted.
     */
    const expandBounds = (box: THREE.Box3, object: THREE.Object3D) => {
      object.updateMatrixWorld(true);
      const point = new THREE.Vector3();
      object.traverse((child) => {
        const mesh = child as THREE.Mesh;
        const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
        if (!geometry) return;
        const starts = geometry.getAttribute('instanceStart') as THREE.BufferAttribute | undefined;
        const ends = geometry.getAttribute('instanceEnd') as THREE.BufferAttribute | undefined;
        const position = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
        const primary = starts ?? position;
        if (!primary) return;
        for (let index = 0; index < primary.count; index += 1) {
          point.fromBufferAttribute(primary, index).applyMatrix4(mesh.matrixWorld);
          box.expandByPoint(point);
          if (ends && index < ends.count) {
            point.fromBufferAttribute(ends, index).applyMatrix4(mesh.matrixWorld);
            box.expandByPoint(point);
          }
        }
      });
    };

    /** The geometry the picture frames: solids, body edges, and sketch curves. */
    const thumbnailBounds = (): THREE.Box3 | null => {
      const box = new THREE.Box3();
      for (const group of [solidGroupRef.current, edgeRef.current, inkRef.current, curveOutlineRef.current]) {
        if (!group || group.children.length === 0) continue;
        expandBounds(box, group);
      }
      return box.isEmpty() ? null : box;
    };

    /**
     * A throw-away camera for the picture. It keeps the orbit direction you left the
     * design on, then frames the geometry, so a 40 mm sketch does not photograph as
     * a speck in the corner. The live camera is never touched.
     */
    const thumbnailCamera = (): { shot: THREE.Camera; center: THREE.Vector3; fitted: boolean } => {
      const shot = camera.clone() as THREE.PerspectiveCamera | THREE.OrthographicCamera;
      const box = thumbnailBounds();
      if (!box) return { shot, center: controller.target.clone(), fitted: false };
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const radius = Math.max(sphere.radius, 1e-3);
      const direction = new THREE.Vector3().subVectors(camera.position, controller.target);
      if (direction.lengthSq() < 1e-9) direction.copy(HOME_VIEW_DIRECTION);
      direction.normalize();
      const padding = 1.25;
      if (isOrthographicCamera(shot)) {
        const distance = Math.max(radius * 4, 10);
        shot.position.copy(sphere.center).addScaledVector(direction, distance);
        shot.zoom = Math.max(shot.top - shot.bottom, 1e-3) / (radius * 2 * padding);
        shot.near = -distance - radius * 4;
        shot.far = distance + radius * 4;
      } else {
        const perspective = shot as THREE.PerspectiveCamera;
        const distance = (radius * padding) / Math.sin((perspective.fov * Math.PI) / 360);
        perspective.position.copy(sphere.center).addScaledVector(direction, distance);
        perspective.near = Math.max(distance * 0.01, 0.01);
        perspective.far = distance + radius * 4;
      }
      shot.up.copy(camera.up);
      shot.lookAt(sphere.center);
      shot.updateProjectionMatrix();
      shot.updateMatrixWorld(true);
      return { shot, center: sphere.center, fitted: true };
    };

    /**
     * Line thickness is expressed in screen pixels through a per-material resolution
     * uniform. It is set for the main canvas, so a 720 px picture would draw those
     * lines at a third of their width and nearly vanish. Point them at the picture
     * for the one render, then put them back.
     */
    interface ScreenSpaceLineMaterial {
      isLineMaterial?: boolean;
      resolution?: THREE.Vector2;
    }
    const collectLineMaterials = (): ScreenSpaceLineMaterial[] => {
      const found: ScreenSpaceLineMaterial[] = [];
      scene.traverse((object) => {
        const raw = (object as THREE.Mesh).material as unknown;
        const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
        for (const material of list) {
          const candidate = material as ScreenSpaceLineMaterial;
          if (candidate?.isLineMaterial && candidate.resolution instanceof THREE.Vector2) {
            found.push(candidate);
          }
        }
      });
      return found;
    };

    const captureForLibrary = async (): Promise<Blob | null> => {
      if (capturing) return null;
      // Avoid synchronous gl.readPixels GPU pipeline stalls while the user is actively moving the camera.
      if (isPointerDownRef.current || performance.now() - lastCamMoveMsRef.current < 450) {
        scheduleCameraSettle();
        return null;
      }
      capturing = true;
      const viewWidth = container.clientWidth || width;
      const viewHeight = container.clientHeight || height;
      const aspect = Math.min(4, Math.max(0.2, viewWidth / Math.max(viewHeight, 1)));
      const outWidth = THUMBNAIL_WIDTH;
      const outHeight = Math.max(1, Math.round(outWidth / aspect));
      const target = new THREE.WebGLRenderTarget(outWidth, outHeight, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        samples: 4,
      });
      // The canvas is sRGB-encoded, but a render target defaults to linear, so the same
      // pixels came out far darker than the viewport. Match the canvas colour space.
      target.texture.colorSpace = THREE.SRGBColorSpace;
      const previousTarget = renderer.getRenderTarget();
      const previousColor = renderer.getClearColor(new THREE.Color());
      const previousAlpha = renderer.getClearAlpha();
      const { shot, center, fitted } = thumbnailCamera();
      const hidden = thumbnailOverlays().map((group) => ({ group, visible: group.visible }));
      const gridWasVisible = grid.group.visible;
      const lineMaterials = collectLineMaterials();
      const lineResolutions = lineMaterials.map((material) => material.resolution!.clone());
      // Render thumbnails with neutral solid/wire colors instead of blue/orange selection highlights.
      const neutralFace = solidFaceStyle({ selected: false, pointer: false, lit: false });
      const savedFaceStyles: {
        mat: THREE.MeshStandardMaterial;
        color: THREE.Color;
        emissive: THREE.Color;
        emissiveIntensity: number;
        opacity: number;
        transparent: boolean;
        depthWrite: boolean;
      }[] = [];
      const savedWireColors: { mat: THREE.LineBasicMaterial; color: THREE.Color }[] = [];
      for (const child of solidGroupRef.current.children) {
        const mesh = child as THREE.Mesh;
        const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
        if (mat?.isMeshStandardMaterial) {
          savedFaceStyles.push({
            mat,
            color: mat.color.clone(),
            emissive: mat.emissive.clone(),
            emissiveIntensity: mat.emissiveIntensity,
            opacity: mat.opacity,
            transparent: mat.transparent,
            depthWrite: mat.depthWrite,
          });
          if (mesh.userData?.hasAppearance) {
            // Preserve applied body/face appearances in the thumbnail; only strip hover glow.
            mat.emissive.set('#000000');
            mat.emissiveIntensity = 0;
          } else {
            mat.color.set(neutralFace.color);
            mat.emissive.set('#000000');
            mat.emissiveIntensity = 0;
            mat.opacity = neutralFace.opacity;
            mat.transparent = neutralFace.transparent;
            mat.depthWrite = !neutralFace.transparent;
            if (savedFaceStyles[savedFaceStyles.length - 1].transparent !== neutralFace.transparent) {
              mat.needsUpdate = true;
            }
          }
        }
        for (const sub of mesh.children) {
          if (sub instanceof THREE.LineSegments) {
            const wireMat = sub.material as THREE.LineBasicMaterial | undefined;
            if (wireMat) {
              savedWireColors.push({ mat: wireMat, color: wireMat.color.clone() });
              wireMat.color.set('#4a463e');
            }
          }
        }
      }
      const pixels = new Uint8Array(outWidth * outHeight * 4);
      try {
        for (const entry of hidden) entry.group.visible = false;
        // The grid is sized from the camera and the view height, so size it for the shot.
        if (gridWasVisible && fitted) grid.update(shot, center, outHeight);
        for (const material of lineMaterials) material.resolution!.set(outWidth, outHeight);
        renderer.setRenderTarget(target);
        renderer.setClearColor(new THREE.Color(themeColor('viewport-bg')), 1);
        renderer.clear(true, true, true);
        shot.updateMatrixWorld();
        renderer.render(scene, shot);
        renderer.readRenderTargetPixels(target, 0, 0, outWidth, outHeight, pixels);
      } catch {
        return null;
      } finally {
        for (const saved of savedFaceStyles) {
          const changed = saved.mat.transparent !== saved.transparent;
          saved.mat.color.copy(saved.color);
          saved.mat.emissive.copy(saved.emissive);
          saved.mat.emissiveIntensity = saved.emissiveIntensity;
          saved.mat.opacity = saved.opacity;
          saved.mat.transparent = saved.transparent;
          saved.mat.depthWrite = saved.depthWrite;
          if (changed) saved.mat.needsUpdate = true;
        }
        for (const saved of savedWireColors) saved.mat.color.copy(saved.color);
        renderer.setRenderTarget(previousTarget);
        renderer.setClearColor(previousColor, previousAlpha);
        for (const entry of hidden) entry.group.visible = entry.visible;
        lineMaterials.forEach((material, index) => material.resolution!.copy(lineResolutions[index]));
        if (gridWasVisible && fitted) grid.update(camera, controller.target, container.clientHeight);
        target.dispose();
        capturing = false;
      }

      const canvas = window.document.createElement('canvas');
      canvas.width = outWidth;
      canvas.height = outHeight;
      const context = canvas.getContext('2d');
      if (!context) return null;
      const image = context.createImageData(outWidth, outHeight);
      const rowBytes = outWidth * 4;
      // WebGL hands back the bottom row first; the image wants the top row first.
      for (let y = 0; y < outHeight; y += 1) {
        const from = (outHeight - 1 - y) * rowBytes;
        image.data.set(pixels.subarray(from, from + rowBytes), y * rowBytes);
      }
      context.putImageData(image, 0, 0);
      return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    };
    registerThumbnailCapture(captureForLibrary);

    const captureForAi = async (view: AiViewportView = 'current'): Promise<AiViewportSnapshot | null> => {
      if (capturing) return null;
      capturing = true;
      const outWidth = 1024;
      const outHeight = 768;
      const aspect = outWidth / outHeight;
      const target = new THREE.WebGLRenderTarget(outWidth, outHeight, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        samples: 4,
      });
      target.texture.colorSpace = THREE.SRGBColorSpace;
      const previousTarget = renderer.getRenderTarget();
      const previousColor = renderer.getClearColor(new THREE.Color());
      const previousAlpha = renderer.getClearAlpha();
      const hidden = thumbnailOverlays().map((group) => ({ group, visible: group.visible }));
      const gridWasVisible = grid.group.visible;
      const lineMaterials = collectLineMaterials();
      const lineResolutions = lineMaterials.map((material) => material.resolution!.clone());

      // Build offscreen camera: either clone user's live camera (`current`) or frame solids from a standard angle.
      let shot: THREE.PerspectiveCamera | THREE.OrthographicCamera;
      let center = controller.target.clone();
      let fitted = false;
      if (view === 'current') {
        shot = camera.clone() as THREE.PerspectiveCamera | THREE.OrthographicCamera;
        if (isOrthographicCamera(shot)) {
          const halfH = Math.max(Math.abs(shot.top - shot.bottom) * 0.5, 1e-3);
          shot.left = -halfH * aspect;
          shot.right = halfH * aspect;
          shot.top = halfH;
          shot.bottom = -halfH;
        } else {
          (shot as THREE.PerspectiveCamera).aspect = aspect;
        }
        shot.updateProjectionMatrix();
        shot.updateMatrixWorld(true);
      } else {
        shot = new THREE.PerspectiveCamera(35, aspect, 0.1, 10000);
        const box = thumbnailBounds();
        const dir = new THREE.Vector3();
        const up = new THREE.Vector3(0, 0, 1);
        if (view === 'front') dir.set(0, -1, 0);
        else if (view === 'back') dir.set(0, 1, 0);
        else if (view === 'right') dir.set(1, 0, 0);
        else if (view === 'left') dir.set(-1, 0, 0);
        else if (view === 'top') {
          dir.set(0, 0, 1);
          up.set(0, 1, 0);
        } else if (view === 'bottom') {
          dir.set(0, 0, -1);
          up.set(0, -1, 0);
        } else {
          dir.copy(HOME_VIEW_DIRECTION);
        }
        dir.normalize();
        if (box) {
          const sphere = box.getBoundingSphere(new THREE.Sphere());
          const radius = Math.max(sphere.radius, 1e-3);
          const distance = (radius * 1.3) / Math.sin((shot.fov * Math.PI) / 360);
          center = sphere.center.clone();
          shot.position.copy(center).addScaledVector(dir, distance);
          shot.near = Math.max(distance * 0.01, 0.01);
          shot.far = distance + radius * 6;
          fitted = true;
        } else {
          center = new THREE.Vector3(0, 0, 0);
          shot.position.copy(dir).multiplyScalar(120);
        }
        shot.up.copy(up);
        shot.lookAt(center);
        shot.updateProjectionMatrix();
        shot.updateMatrixWorld(true);
      }

      const pixels = new Uint8Array(outWidth * outHeight * 4);
      try {
        for (const entry of hidden) entry.group.visible = false;
        if (gridWasVisible) grid.update(shot, center, outHeight);
        for (const material of lineMaterials) material.resolution!.set(outWidth, outHeight);
        renderer.setRenderTarget(target);
        renderer.setClearColor(new THREE.Color(themeColor('viewport-bg')), 1);
        renderer.clear(true, true, true);
        shot.updateMatrixWorld();
        renderer.render(scene, shot);
        renderer.readRenderTargetPixels(target, 0, 0, outWidth, outHeight, pixels);
      } catch {
        return null;
      } finally {
        renderer.setRenderTarget(previousTarget);
        renderer.setClearColor(previousColor, previousAlpha);
        for (const entry of hidden) entry.group.visible = entry.visible;
        lineMaterials.forEach((material, index) => material.resolution!.copy(lineResolutions[index]));
        if (gridWasVisible && fitted) grid.update(camera, controller.target, container.clientHeight);
        target.dispose();
        capturing = false;
      }

      const canvas = window.document.createElement('canvas');
      canvas.width = outWidth;
      canvas.height = outHeight;
      const context = canvas.getContext('2d');
      if (!context) return null;
      const image = context.createImageData(outWidth, outHeight);
      const rowBytes = outWidth * 4;
      for (let y = 0; y < outHeight; y += 1) {
        const from = (outHeight - 1 - y) * rowBytes;
        image.data.set(pixels.subarray(from, from + rowBytes), y * rowBytes);
      }
      context.putImageData(image, 0, 0);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      if (!base64) return null;
      return { mimeType: 'image/jpeg', data: base64, width: outWidth, height: outHeight, view };
    };
    registerAiViewportCapture(captureForAi);

    const captureLiveViewportForBug = async (
      opts?: LiveViewportCaptureOptions,
    ): Promise<LiveViewportSnapshot | null> => {
      if (capturing) return null;
      capturing = true;
      const cssW = Math.max(1, Math.round(container.clientWidth || window.innerWidth || 1024));
      const cssH = Math.max(1, Math.round(container.clientHeight || window.innerHeight || 768));
      const maxDim = Math.max(256, Math.min(2000, opts?.maxDim ?? 1600));
      const scale = Math.min(window.devicePixelRatio || 1, maxDim / Math.max(cssW, cssH), 1.5);
      const outWidth = Math.max(1, Math.round(cssW * scale));
      const outHeight = Math.max(1, Math.round(cssH * scale));
      const includeOverlays = opts?.includeOverlays !== false;

      const target = new THREE.WebGLRenderTarget(outWidth, outHeight, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        samples: 4,
      });
      target.texture.colorSpace = THREE.SRGBColorSpace;
      const previousTarget = renderer.getRenderTarget();
      const previousColor = renderer.getClearColor(new THREE.Color());
      const previousAlpha = renderer.getClearAlpha();
      const hidden = includeOverlays
        ? []
        : thumbnailOverlays().map((group) => ({ group, visible: group.visible }));
      const lineMaterials = collectLineMaterials();
      const lineResolutions = lineMaterials.map((material) => material.resolution!.clone());

      const pixels = new Uint8Array(outWidth * outHeight * 4);
      try {
        for (const entry of hidden) entry.group.visible = false;
        for (const material of lineMaterials) material.resolution!.set(outWidth, outHeight);
        renderer.setRenderTarget(target);
        renderer.setClearColor(new THREE.Color(themeColor('viewport-bg')), 1);
        renderer.clear(true, true, true);
        camera.updateMatrixWorld();
        renderer.render(scene, camera);
        renderer.readRenderTargetPixels(target, 0, 0, outWidth, outHeight, pixels);
      } catch {
        return null;
      } finally {
        renderer.setRenderTarget(previousTarget);
        renderer.setClearColor(previousColor, previousAlpha);
        for (const entry of hidden) entry.group.visible = entry.visible;
        lineMaterials.forEach((material, index) => material.resolution!.copy(lineResolutions[index]));
        target.dispose();
        capturing = false;
      }

      const canvas = window.document.createElement('canvas');
      canvas.width = outWidth;
      canvas.height = outHeight;
      const context = canvas.getContext('2d');
      if (!context) return null;
      const image = context.createImageData(outWidth, outHeight);
      const rowBytes = outWidth * 4;
      for (let y = 0; y < outHeight; y += 1) {
        const from = (outHeight - 1 - y) * rowBytes;
        image.data.set(pixels.subarray(from, from + rowBytes), y * rowBytes);
      }
      context.putImageData(image, 0, 0);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      if (!base64) return null;
      return { mimeType: 'image/jpeg', data: base64, width: outWidth, height: outHeight };
    };
    registerLiveViewportCapture(captureLiveViewportForBug);

    const controlCameraForAi = async (req: AiCameraRequest): Promise<AiCameraResult> => {
      const worldUp = new THREE.Vector3(0, 0, 1);
      const box = thumbnailBounds();
      const shouldFit =
        req.view === 'fit' || req.fit === true || (req.view !== undefined && req.fit !== false);

      // Resolve target orientation direction & up vector.
      const currentDir = new THREE.Vector3().subVectors(camera.position, controller.target);
      if (currentDir.lengthSq() < 1e-9) currentDir.copy(HOME_VIEW_DIRECTION);
      currentDir.normalize();

      const targetDir = currentDir.clone();
      let targetUp: THREE.Vector3 | null = null;
      if (req.view && req.view !== 'fit') {
        if (req.view === 'front') {
          targetDir.set(0, -1, 0);
          targetUp = worldUp.clone();
        } else if (req.view === 'back') {
          targetDir.set(0, 1, 0);
          targetUp = worldUp.clone();
        } else if (req.view === 'right') {
          targetDir.set(1, 0, 0);
          targetUp = worldUp.clone();
        } else if (req.view === 'left') {
          targetDir.set(-1, 0, 0);
          targetUp = worldUp.clone();
        } else if (req.view === 'top') {
          targetDir.set(0, 0, 1);
          targetUp = new THREE.Vector3(0, 1, 0);
        } else if (req.view === 'bottom') {
          targetDir.set(0, 0, -1);
          targetUp = new THREE.Vector3(0, -1, 0);
        } else {
          targetDir.copy(HOME_VIEW_DIRECTION);
          targetUp = HOME_VIEW_UP.clone();
        }
        targetDir.normalize();
      }

      const yawDeg = typeof req.orbitYawDeg === 'number' && Number.isFinite(req.orbitYawDeg) ? req.orbitYawDeg : 0;
      const pitchDeg =
        typeof req.orbitPitchDeg === 'number' && Number.isFinite(req.orbitPitchDeg) ? req.orbitPitchDeg : 0;
      if (Math.abs(yawDeg) > 1e-4) {
        targetDir.applyAxisAngle(worldUp, (yawDeg * Math.PI) / 180).normalize();
      }
      if (Math.abs(pitchDeg) > 1e-4) {
        const horizLen = Math.hypot(targetDir.x, targetDir.y);
        const curElev = Math.atan2(targetDir.z, Math.max(horizLen, 1e-6));
        const maxElev = (82 * Math.PI) / 180;
        const nextElev = Math.max(-maxElev, Math.min(maxElev, curElev + (pitchDeg * Math.PI) / 180));
        const azim = horizLen > 1e-6 ? Math.atan2(targetDir.y, targetDir.x) : -Math.PI / 4;
        targetDir
          .set(Math.cos(nextElev) * Math.cos(azim), Math.cos(nextElev) * Math.sin(azim), Math.sin(nextElev))
          .normalize();
        targetUp = worldUp.clone();
      }

      const hasRotation = Boolean(req.view && req.view !== 'fit') || Math.abs(yawDeg) > 1e-4 || Math.abs(pitchDeg) > 1e-4;
      const prevQuat = camera.quaternion.clone();
      const prevUp = camera.up.clone();

      if (shouldFit && box) {
        controller.frameToBounds(
          {
            min: [box.min.x, box.min.y, box.min.z],
            max: [box.max.x, box.max.y, box.max.z],
          },
          1.2,
        );
        if (hasRotation) {
          // Restore previous orientation at the framed radius so alignCamera glides smoothly with zero jump.
          const framedRadius = Math.max(camera.position.distanceTo(controller.target), 40);
          camera.position.copy(controller.target).addScaledVector(currentDir, framedRadius);
          camera.quaternion.copy(prevQuat);
          camera.up.copy(prevUp);
          camera.updateMatrixWorld(true);
        }
      }

      if (typeof req.zoom === 'number' && Number.isFinite(req.zoom) && req.zoom > 0) {
        const zFactor = Math.max(0.25, Math.min(4, req.zoom));
        if (isOrthographicCamera(camera)) {
          camera.zoom = Math.max(0.00005, Math.min(50000, camera.zoom * zFactor));
          camera.updateProjectionMatrix();
        } else {
          const offset = new THREE.Vector3().subVectors(camera.position, controller.target);
          const dist = Math.max(1, offset.length() / zFactor);
          offset.normalize().multiplyScalar(dist);
          camera.position.copy(controller.target).add(offset);
          camera.updateMatrixWorld(true);
        }
      }

      if (hasRotation) {
        controller.alignCamera(targetDir, targetUp);
      }

      noteCameraMoved();
      const parts: string[] = [];
      if (req.view) parts.push(`view=${req.view}`);
      if (Math.abs(yawDeg) > 1e-4) parts.push(`yaw=${yawDeg.toFixed(1)}°`);
      if (Math.abs(pitchDeg) > 1e-4) parts.push(`pitch=${pitchDeg.toFixed(1)}°`);
      if (typeof req.zoom === 'number' && Number.isFinite(req.zoom)) parts.push(`zoom=${req.zoom.toFixed(2)}x`);
      if (shouldFit && req.view !== 'fit') parts.push('fit=true');
      return {
        ok: true,
        summary: `Smoothly updated live viewport camera (${parts.length > 0 ? parts.join(', ') : 'fit'}).`,
      };
    };
    registerAiCameraControl(controlCameraForAi);

    const captureBodyThumbnails = async (): Promise<Record<string, string>> => {
      if (capturing) return {};
      const solidsNow = displaySolidsRef.current;
      if (solidsNow.length === 0) return {};
      capturing = true;
      const outWidth = 160;
      const outHeight = 120;
      const renderScale = 2;
      const rtWidth = outWidth * renderScale;
      const rtHeight = outHeight * renderScale;
      const aspect = outWidth / outHeight;
      const target = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        samples: 0,
      });
      target.texture.colorSpace = THREE.SRGBColorSpace;
      const previousTarget = renderer.getRenderTarget();
      const previousColor = renderer.getClearColor(new THREE.Color());
      const previousAlpha = renderer.getClearAlpha();
      const hidden = thumbnailOverlays().map((group) => ({ group, visible: group.visible }));
      const gridWasVisible = grid.group.visible;
      const inkWasVisible = inkRef.current.visible;
      const lineMaterials = collectLineMaterials();
      const lineResolutions = lineMaterials.map((material) => material.resolution!.clone());
      const neutralFace = solidFaceStyle({ selected: false, pointer: false, lit: false });
      const savedFaceStyles: {
        mat: THREE.MeshStandardMaterial;
        color: THREE.Color;
        emissive: THREE.Color;
        emissiveIntensity: number;
        opacity: number;
        transparent: boolean;
        depthWrite: boolean;
      }[] = [];
      const savedWireColors: { mat: THREE.LineBasicMaterial; color: THREE.Color }[] = [];
      for (const child of solidGroupRef.current.children) {
        const mesh = child as THREE.Mesh;
        const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
        if (mat?.isMeshStandardMaterial) {
          savedFaceStyles.push({
            mat,
            color: mat.color.clone(),
            emissive: mat.emissive.clone(),
            emissiveIntensity: mat.emissiveIntensity,
            opacity: mat.opacity,
            transparent: mat.transparent,
            depthWrite: mat.depthWrite,
          });
          if (mesh.userData?.hasAppearance) {
            // Preserve applied body/face appearances in the thumbnail; only strip hover glow.
            mat.emissive.set('#000000');
            mat.emissiveIntensity = 0;
          } else {
            mat.color.set(neutralFace.color);
            mat.emissive.set('#000000');
            mat.emissiveIntensity = 0;
            mat.opacity = neutralFace.opacity;
            mat.transparent = neutralFace.transparent;
            mat.depthWrite = !neutralFace.transparent;
            if (savedFaceStyles[savedFaceStyles.length - 1].transparent !== neutralFace.transparent) {
              mat.needsUpdate = true;
            }
          }
        }
        for (const sub of mesh.children) {
          if (sub instanceof THREE.LineSegments) {
            const wireMat = sub.material as THREE.LineBasicMaterial | undefined;
            if (wireMat) {
              savedWireColors.push({ mat: wireMat, color: wireMat.color.clone() });
              wireMat.color.set('#4a463e');
            }
          }
        }
      }
      const savedBodyObjects = [
        ...solidGroupRef.current.children,
        ...edgeRef.current.children,
        ...curveOutlineRef.current.children,
      ].map((obj) => ({ obj, visible: obj.visible }));

      const out: Record<string, string> = {};
      const pixels = new Uint8Array(rtWidth * rtHeight * 4);
      const rawCanvas = window.document.createElement('canvas');
      rawCanvas.width = rtWidth;
      rawCanvas.height = rtHeight;
      const rawCtx = rawCanvas.getContext('2d');
      const canvas = window.document.createElement('canvas');
      canvas.width = outWidth;
      canvas.height = outHeight;
      const context = canvas.getContext('2d');
      if (context) {
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
      }
      const direction = new THREE.Vector3().subVectors(camera.position, controller.target);
      if (direction.lengthSq() < 1e-9) direction.copy(HOME_VIEW_DIRECTION);
      direction.normalize();

      try {
        for (const entry of hidden) entry.group.visible = false;
        grid.group.visible = false;
        inkRef.current.visible = false;
        for (const material of lineMaterials) material.resolution!.set(rtWidth, rtHeight);
        renderer.setClearColor(new THREE.Color(themeColor('viewport-bg')), 1);

        for (const solid of solidsNow) {
          const box = new THREE.Box3();
          for (const { obj } of savedBodyObjects) {
            const match = obj.userData?.bodyId === solid.bodyId;
            obj.visible = match;
            if (match) expandBounds(box, obj);
          }
          if (box.isEmpty()) continue;

          const sphere = box.getBoundingSphere(new THREE.Sphere());
          const radius = Math.max(sphere.radius, 1e-3);
          const shot = camera.clone() as THREE.PerspectiveCamera | THREE.OrthographicCamera;
          const padding = 1.25;
          if (isOrthographicCamera(shot)) {
            shot.left = (shot.bottom * aspect) || (-radius * padding * aspect);
            shot.right = -shot.left;
            const distance = Math.max(radius * 4, 10);
            shot.position.copy(sphere.center).addScaledVector(direction, distance);
            shot.zoom = Math.max(shot.top - shot.bottom, 1e-3) / (radius * 2 * padding);
            shot.near = -distance - radius * 4;
            shot.far = distance + radius * 4;
          } else {
            const perspective = shot as THREE.PerspectiveCamera;
            perspective.aspect = aspect;
            const distance = (radius * padding) / Math.sin((perspective.fov * Math.PI) / 360);
            perspective.position.copy(sphere.center).addScaledVector(direction, distance);
            perspective.near = Math.max(distance * 0.01, 0.01);
            perspective.far = distance + radius * 4;
          }
          shot.up.copy(camera.up);
          shot.lookAt(sphere.center);
          shot.updateProjectionMatrix();
          shot.updateMatrixWorld(true);

          renderer.setRenderTarget(target);
          renderer.clear(true, true, true);
          renderer.render(scene, shot);
          renderer.readRenderTargetPixels(target, 0, 0, rtWidth, rtHeight, pixels);
          if (rawCtx && context) {
            const image = rawCtx.createImageData(rtWidth, rtHeight);
            const rowBytes = rtWidth * 4;
            for (let y = 0; y < rtHeight; y += 1) {
              const from = (rtHeight - 1 - y) * rowBytes;
              image.data.set(pixels.subarray(from, from + rowBytes), y * rowBytes);
            }
            rawCtx.putImageData(image, 0, 0);
            context.clearRect(0, 0, outWidth, outHeight);
            context.drawImage(rawCanvas, 0, 0, outWidth, outHeight);
            out[solid.bodyId] = canvas.toDataURL('image/png');
          }
        }
      } catch {
        // Return any thumbnails captured so far
      } finally {
        for (const { obj, visible } of savedBodyObjects) obj.visible = visible;
        grid.group.visible = gridWasVisible;
        inkRef.current.visible = inkWasVisible;
        for (const entry of hidden) entry.group.visible = entry.visible;
        for (const saved of savedFaceStyles) {
          const changed = saved.mat.transparent !== saved.transparent;
          saved.mat.color.copy(saved.color);
          saved.mat.emissive.copy(saved.emissive);
          saved.mat.emissiveIntensity = saved.emissiveIntensity;
          saved.mat.opacity = saved.opacity;
          saved.mat.transparent = saved.transparent;
          saved.mat.depthWrite = saved.depthWrite;
          if (changed) saved.mat.needsUpdate = true;
        }
        for (const saved of savedWireColors) saved.mat.color.copy(saved.color);
        renderer.setRenderTarget(previousTarget);
        renderer.setClearColor(previousColor, previousAlpha);
        lineMaterials.forEach((material, index) => material.resolution!.copy(lineResolutions[index]));
        target.dispose();
        capturing = false;
      }
      return out;
    };
    registerBodyThumbnailCapture(captureBodyThumbnails);

    /** Put the viewport on the camera a design was saved with. */
    const applyDesignCamera = (state: PersistedCameraState) => {
      camera.position.set(...state.pos);
      camera.quaternion.set(...state.quat);
      camera.up.set(...state.up);
      camera.zoom = state.zoom;
      controller.target.set(...state.target);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      persistCameraNow();
      scheduleRender(true, true);
    };
    const onApplyDesignView = (event: Event) => {
      const detail = (event as CustomEvent<{ camera?: PersistedCameraState | null }>).detail;
      if (detail?.camera) applyDesignCamera(detail.camera);
    };
    window.addEventListener('gcad:apply-design-view', onApplyDesignView);

    // Resize handler
    const handleResize = () => {
      if (!containerRef.current || !rendererRef.current) return;
      const w = containerRef.current.clientWidth;
      const h = containerRef.current.clientHeight;
      applyFrustum();
      rendererRef.current.setSize(w, h);
      viewCubeHUD.updateLayout(w, h);
      scheduleRender(true, true);
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('gcad:chrome', handleResize);
    window.visualViewport?.addEventListener('resize', handleResize);
    window.visualViewport?.addEventListener('scroll', handleResize);

    return () => {
      disposed = true;
      setSpaceMouseMotionCallback(null);
      unsubKernelBusy();
      applyProjectionRef.current = null;
      unsubTheme();
      if (animId) cancelAnimationFrame(animId);
      if (cameraSettleTimer !== null) clearTimeout(cameraSettleTimer);
      container.removeEventListener('pointerdown', onViewportPointerDown);
      window.removeEventListener('pointerup', onViewportPointerUp);
      window.removeEventListener('pointercancel', onViewportPointerUp);
      container.removeEventListener('pointermove', onViewportActivity);
      container.removeEventListener('wheel', onViewportWheel);
      window.removeEventListener('keydown', onViewportActivity);
      window.document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('gcad:chrome', handleResize);
      window.visualViewport?.removeEventListener('resize', handleResize);
      window.visualViewport?.removeEventListener('scroll', handleResize);
      window.removeEventListener('gcad:apply-design-view', onApplyDesignView);
      registerThumbnailCapture(null);
      registerAiViewportCapture(null);
      registerLiveViewportCapture(null);
      registerAiCameraControl(null);
      registerBodyThumbnailCapture(null);
      window.removeEventListener('pagehide', persistCameraNow);
      window.removeEventListener('beforeunload', persistCameraNow);
      viewCubeHUD.dispose();
      controller.dispose();
      scene.environment = null;
      envRenderTarget.dispose();
      if (deferredMaterialDisposeRef.current.length > 0) {
        const staleMats = deferredMaterialDisposeRef.current;
        deferredMaterialDisposeRef.current = [];
        for (const mat of staleMats) mat.dispose();
      }
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  /** Escape puts the face stack away, the same as clicking off it. */
  useEffect(() => {
    if (!faceStack) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      faceStackRef.current = null;
      stackHitsRef.current = null;
      setFaceStack(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [faceStack]);

  // Settings picks the projection; the scene effect built both cameras and hands back the swap.
  useEffect(() => {
    applyProjectionRef.current?.(projection);
  }, [projection]);

function hasKernelNormals(normals: Float32Array | undefined, expectedLength: number): boolean {
  if (!normals || normals.length !== expectedLength || normals.length === 0) return false;
  for (let i = 0; i < normals.length; i += 1) {
    if (Math.abs(normals[i]) > 1e-6) return true;
  }
  return false;
}

function disposeThreeObject(obj: THREE.Object3D, deferMaterials?: THREE.Material[]): void {
  for (const child of [...obj.children]) {
    obj.remove(child);
    disposeThreeObject(child, deferMaterials);
  }
  const withGeo = obj as { geometry?: THREE.BufferGeometry };
  if (withGeo.geometry) {
    (withGeo.geometry as { boundsTree?: unknown }).boundsTree = undefined;
    withGeo.geometry.dispose();
  }
  const withMat = obj as { material?: THREE.Material | THREE.Material[] };
  if (Array.isArray(withMat.material)) {
    for (const m of withMat.material) {
      if (deferMaterials) deferMaterials.push(m);
      else m.dispose();
    }
  } else if (withMat.material) {
    if (deferMaterials) deferMaterials.push(withMat.material);
    else withMat.material.dispose();
  }
}

  // Build 3D solid meshes only when tessellated solids or body visibility change.
  const bodyVisibilityKey = displaySolids
    .map((s) => `${s.bodyId}:${document.bodies[s.bodyId]?.visible === false ? '0' : '1'}`)
    .join('|');
  const solidFaceMeshMapRef = useRef<Map<string, THREE.Mesh>>(new Map());
  const batchedSolidMeshMapRef = useRef<Map<string, THREE.Mesh>>(new Map());
  const megaSolidMeshesRef = useRef<THREE.Mesh[]>([]);
  const batchedHighlightGroupRef = useRef<THREE.Group>(new THREE.Group());

  // Switch large multi-body assemblies (e.g. 400–2,500+ STEP bodies) into Assembly Mega-Batch
  // mode: 1–2 WebGL solid draw calls + 1 static edge draw call + MeshBVH raycasting = 60 FPS orbit.
  const { visibleBodyCount, isMegaAssembly } = useMemo(() => {
    let visBodies = 0;
    let totalFaces = 0;
    for (const s of displaySolids) {
      if (document.bodies[s.bodyId]?.visible === false) continue;
      visBodies += 1;
      totalFaces += s.faces.length;
    }
    return {
      visibleBodyCount: visBodies,
      isMegaAssembly: isMegaAssemblyScene(visBodies, totalFaces),
    };
  }, [displaySolids, bodyVisibilityKey]);
  const isMegaAssemblyRef = useRef(isMegaAssembly);
  isMegaAssemblyRef.current = isMegaAssembly;

  // Only split moving bodies out of the mega-batch when Move targets a strict subset of bodies;
  // moving the entire imported assembly rotates the single mega-batch mesh with zero rebuild!
  const megaMoveSplitKey = useMemo(() => {
    if (!isMegaAssembly || !moveActive || moveTarget !== 'body' || moveCopy) return '';
    if (moveBodyIds.length === 0 || moveBodyIds.length >= visibleBodyCount) return '';
    return [...moveBodyIds].sort().join(',');
  }, [isMegaAssembly, moveActive, moveTarget, moveCopy, moveBodyIds, visibleBodyCount]);

  // O(1) lookup from pickToken -> { bodyId, face } for instant mega-assembly face hover overlays.
  const megaFaceByToken = useMemo(() => {
    const map = new Map<string, { bodyId: string; face: TessellatedSolid['faces'][number] }>();
    if (!isMegaAssembly) return map;
    for (const s of displaySolids) {
      for (const f of s.faces) {
        if (f.pickToken) map.set(f.pickToken, { bodyId: s.bodyId, face: f });
      }
    }
    return map;
  }, [displaySolids, isMegaAssembly]);

  // Key capturing body appearance colors for mega-batch vertex colors so body paint updates immediately.
  const megaBodyAppearanceKey = useMemo(() => {
    if (!isMegaAssembly) return '';
    if (appearanceHideAll) return 'hidden';
    return displaySolids
      .map((s) => {
        const meta = document.bodies[s.bodyId] ?? document.bodies[s.bodyId.split('#')[0]!];
        const app = meta?.appearance;
        return `${s.bodyId}:${app?.color ?? ''}:${meta?.opacity ?? app?.opacity ?? ''}`;
      })
      .join('|');
  }, [isMegaAssembly, appearanceHideAll, displaySolids, document.bodies]);

  /**
   * Materials removed during solid/edge rebuilds are disposed right AFTER the next
   * `renderer.render()` so Three.js WebGLPrograms `usedTimes` never drops to 0 and
   * triggers ~240ms synchronous GLSL shader recompilations on every live preview frame.
   */
  const deferredMaterialDisposeRef = useRef<THREE.Material[]>([]);
  const coplanarGroupsBySolid = useMemo(() => {
    const out = new Map<string, { groups: number[]; tokenGroup: Map<string, number> }>();
    if (isMegaAssembly) return out;
    for (const solid of displaySolids) {
      const groups =
        solid.faces.length > COPLANAR_GROUP_MAX_FACES
          ? solid.faces.map((_, i) => i)
          : coplanarFaceGroups(solid.faces);
      const tokenGroup = new Map<string, number>();
      solid.faces.forEach((face, index) => {
        if (face.pickToken) tokenGroup.set(face.pickToken, groups[index]);
      });
      out.set(solid.bodyId, { groups, tokenGroup });
    }
    return out;
  }, [displaySolids, isMegaAssembly]);

  useEffect(() => {
    const group = solidGroupRef.current;
    const clear = () => {
      while (group.children.length > 0) {
        const obj = group.children[0];
        group.remove(obj);
        disposeThreeObject(obj, deferredMaterialDisposeRef.current);
      }
      faceMeshesMap.current.clear();
      solidFaceMeshMapRef.current.clear();
      batchedSolidMeshMapRef.current.clear();
      megaSolidMeshesRef.current = [];
      solidKernelFaceMapRef.current.clear();
    };
    clear();

    const defaultStyle = solidFaceStyle({ selected: false, pointer: false, lit: false });
    const defaultBias = solidFaceDepthBias({ selected: false, pointer: false, lit: false });

    if (isMegaAssembly) {
      const splitSet = megaMoveSplitKey ? new Set(megaMoveSplitKey.split(',')) : null;
      const staticOpaque: MegaAssemblySolidInput[] = [];
      const staticTrans: MegaAssemblySolidInput[] = [];
      const movingOpaque: MegaAssemblySolidInput[] = [];
      const movingTrans: MegaAssemblySolidInput[] = [];

      for (const solid of displaySolids) {
        if (document.bodies[solid.bodyId]?.visible === false) continue;
        const bodyMeta =
          document.bodies[solid.bodyId] ?? document.bodies[solid.bodyId.split('#')[0]!];
        const app = appearanceHideAll ? undefined : bodyMeta?.appearance;
        const colorHex = app?.color || defaultStyle.color;
        const opacity = bodyMeta?.opacity ?? app?.opacity ?? defaultStyle.opacity;
        const isTrans = opacity < 0.99 || app?.material === 'glass';
        const entry: MegaAssemblySolidInput = {
          bodyId: solid.bodyId,
          faces: solid.faces,
          colorHex,
          getBuffers: (face) => {
            const refFace =
              !previewSolids && face.kernelFaceIndex !== undefined
                ? refinedFaceDataRef.current.get(`${solid.bodyId}|${face.kernelFaceIndex}`)
                : undefined;
            return {
              positions: refFace ? refFace.positions : face.positions,
              normals: refFace ? refFace.normals : face.normals,
              indices: refFace ? refFace.indices : face.indices,
            };
          },
        };
        const isMovingBucket = Boolean(splitSet?.has(solid.bodyId));
        if (isMovingBucket) {
          if (isTrans) movingTrans.push(entry);
          else movingOpaque.push(entry);
        } else {
          if (isTrans) staticTrans.push(entry);
          else staticOpaque.push(entry);
        }
      }

      const addMegaBucket = (entries: MegaAssemblySolidInput[], translucent: boolean) => {
        if (entries.length === 0) return;
        const built = buildMegaBatchedAssemblyGeometry(entries);
        const mat = new THREE.MeshStandardMaterial({
          color: '#ffffff',
          vertexColors: true,
          opacity: translucent ? 0.45 : 1,
          transparent: translucent,
          depthWrite: !translucent,
          roughness: 0.34,
          metalness: 0.12,
          envMapIntensity: 0.22,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: defaultBias.polygonOffsetFactor,
          polygonOffsetUnits: defaultBias.polygonOffsetUnits,
        });
        const mesh = new THREE.Mesh(built.geometry, mat);
        mesh.renderOrder = defaultBias.renderOrder;
        attachBvhRaycast(mesh);
        guardModelRaycast(mesh);
        mesh.userData = {
          batchedSolid: true,
          megaBatchedAssembly: true,
          bodyId: entries[0]!.bodyId,
          bodyIds: built.bodyIds,
          triToFace: built.triToFace,
          batchedFaces: built.batchedFaces,
          origOpacity: translucent ? 0.45 : 1,
          origTransparent: translucent,
        };
        group.add(mesh);
        megaSolidMeshesRef.current.push(mesh);
      };

      addMegaBucket(staticOpaque, false);
      addMegaBucket(staticTrans, true);
      addMegaBucket(movingOpaque, false);
      addMegaBucket(movingTrans, true);
      applyClippingToObject(group, clipPlanesRef.current);
      applyMoveTransformRef.current();
      return clear;
    }

    for (const solid of displaySolids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;

      // Batch large solids (> 250 faces, e.g. imported STEP assemblies) into ONE merged
      // BufferGeometry + ONE MeshStandardMaterial so thousands of faces render in 1 draw call
      // instead of crashing WebGL. Face picking resolves exact B-Rep faces in O(1) via triToFace.
      if (solid.faces.length > BATCHED_SOLID_FACE_THRESHOLD) {
        const built = buildBatchedSolidGeometry(solid.bodyId, solid.faces, (face) => {
          const refFace =
            !previewSolids && face.kernelFaceIndex !== undefined
              ? refinedFaceDataRef.current.get(`${solid.bodyId}|${face.kernelFaceIndex}`)
              : undefined;
          return {
            positions: refFace ? refFace.positions : face.positions,
            normals: refFace ? refFace.normals : face.normals,
            indices: refFace ? refFace.indices : face.indices,
          };
        });
        const mat = new THREE.MeshStandardMaterial({
          color: defaultStyle.color,
          opacity: defaultStyle.opacity,
          transparent: defaultStyle.transparent,
          roughness: 0.34,
          metalness: 0.12,
          envMapIntensity: 0.22,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: defaultBias.polygonOffsetFactor,
          polygonOffsetUnits: defaultBias.polygonOffsetUnits,
        });
        const shellFade = { value: 0 };
        const shellNear = { value: 0 };
        const shellFar = { value: 1 };
        mat.userData.shellFade = shellFade;
        mat.userData.shellNear = shellNear;
        mat.userData.shellFar = shellFar;
        mat.customProgramCacheKey = () => 'gcad-solid-mask-shell';
        mat.onBeforeCompile = (shader) => {
          injectCutMask(shader);
          injectFilletMask(shader);
          bindShellGhost(shader, { fade: shellFade, near: shellNear, far: shellFar });
        };

        const mesh = new THREE.Mesh(built.geometry, mat);
        mesh.renderOrder = defaultBias.renderOrder;
        attachBvhRaycast(mesh);
        guardModelRaycast(mesh);
        mesh.userData = {
          batchedSolid: true,
          bodyId: solid.bodyId,
          triToFace: built.triToFace,
          batchedFaces: built.batchedFaces,
          origOpacity: defaultStyle.opacity,
          origTransparent: defaultStyle.transparent,
        };
        group.add(mesh);
        batchedSolidMeshMapRef.current.set(solid.bodyId, mesh);
        continue;
      }

      solid.faces.forEach((face, index) => {
        const refFace =
          !previewSolids && face.kernelFaceIndex !== undefined
            ? refinedFaceDataRef.current.get(`${solid.bodyId}|${face.kernelFaceIndex}`)
            : undefined;
        const posBuf = refFace ? refFace.positions : face.positions;
        const normBuf = refFace ? refFace.normals : face.normals;
        const idxBuf = refFace ? refFace.indices : face.indices;
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(posBuf, 3));
        geom.setAttribute('normal', new THREE.BufferAttribute(normBuf, 3));
        geom.setIndex(new THREE.BufferAttribute(idxBuf, 1));
        if (!hasKernelNormals(normBuf, posBuf.length)) {
          geom.computeVertexNormals();
        }
        ensureBoxProjectedUvs(geom);

        const mat = new THREE.MeshStandardMaterial({
          color: defaultStyle.color,
          opacity: defaultStyle.opacity,
          transparent: defaultStyle.transparent,
          roughness: 0.34,
          metalness: 0.12,
          envMapIntensity: 0.22,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: defaultBias.polygonOffsetFactor,
          polygonOffsetUnits: defaultBias.polygonOffsetUnits,
        });
        const shellFade = { value: 0 };
        const shellNear = { value: 0 };
        const shellFar = { value: 1 };
        mat.userData.shellFade = shellFade;
        mat.userData.shellNear = shellNear;
        mat.userData.shellFar = shellFar;
        mat.customProgramCacheKey = () => 'gcad-solid-mask-shell';
        mat.onBeforeCompile = (shader) => {
          injectCutMask(shader);
          injectFilletMask(shader);
          bindShellGhost(shader, { fade: shellFade, near: shellNear, far: shellFar });
        };

        const mesh = new THREE.Mesh(geom, mat);
        mesh.renderOrder = defaultBias.renderOrder;
        guardModelRaycast(mesh);
        mesh.userData = {
          faceName: face.faceName,
          pickToken: face.pickToken,
          ...(face.signature ? { signature: face.signature } : {}),
          geomType: face.geomType,
          bodyId: solid.bodyId,
          faceIndex: index,
          origOpacity: defaultStyle.opacity,
          origTransparent: defaultStyle.transparent,
          ...(face.filletRadius != null ? { filletRadius: face.filletRadius } : {}),
        };

        if (solid.edges.length === 0) {
          const wireGeom = new THREE.EdgesGeometry(geom, 25);
          const wireMat = new THREE.LineBasicMaterial({ color: '#4a463e' });
          const wire = new THREE.LineSegments(wireGeom, wireMat);
          guardModelRaycast(wire);
          mesh.add(wire);
        }

        group.add(mesh);
        solidFaceMeshMapRef.current.set(`${solid.bodyId}:${index}`, mesh);
        if (face.kernelFaceIndex !== undefined) {
          solidKernelFaceMapRef.current.set(`${solid.bodyId}|${face.kernelFaceIndex}`, { mesh, faceIndex: index });
        }
        if (face.pickToken) faceMeshesMap.current.set(face.pickToken, mesh);
      });
    }
    applyClippingToObject(group, clipPlanesRef.current);
    applyMoveTransformRef.current();
    return clear;
  }, [displaySolids, bodyVisibilityKey, isMegaAssembly, megaMoveSplitKey, megaBodyAppearanceKey]);

  // Cache resolved per-face appearance lookups so mouse hover never recomputes bboxes or point-in-triangle tests.
  const resolvedFaceAppsBySolid = useMemo(() => {
    const map = new Map<string, ({ key: string; spec: NonNullable<DocumentModel['faceAppearances']>[string][string] } | null)[]>();
    const allApps = document.faceAppearances;
    if (!allApps) return map;
    for (const solid of displaySolids) {
      const bodyFaceApps = allApps[solid.bodyId];
      if (!bodyFaceApps) continue;
      const keys = buildFaceKeyMap(solid);
      const anchors = document.faceAppearanceAnchors?.[solid.bodyId];
      const arr = solid.faces.map((face, idx) => {
        const appFaceKey = keys[idx] || face.faceName || face.pickToken || '';
        const direct = bodyFaceApps[appFaceKey];
        if (direct !== undefined) return { key: appFaceKey, spec: direct };
        const box = positionsBbox(face.positions);
        return resolveFaceAppearance(
          bodyFaceApps,
          appFaceKey,
          box ? { bbox: box, positions: face.positions, indices: face.indices } : null,
          anchors,
        );
      });
      map.set(solid.bodyId, arr);
    }
    return map;
  }, [displaySolids, document.faceAppearances, document.faceAppearanceAnchors]);

  // Update face materials in-place on hover/selection/theme/tool changes without rebuilding geometries.
  useEffect(() => {
    const hlGroup = batchedHighlightGroupRef.current;
    while (hlGroup.children.length > 0) {
      const obj = hlGroup.children[0];
      hlGroup.remove(obj);
      disposeThreeObject(obj, deferredMaterialDisposeRef.current);
    }

    if (isMegaAssembly) {
      // Fast O(1) selection tint & hover overlay for mega-batched assemblies (zero per-body loops).
      for (const megaMesh of megaSolidMeshesRef.current) {
        const mat = megaMesh.material as THREE.MeshStandardMaterial;
        const bIds = megaMesh.userData?.bodyIds as Set<string> | undefined;
        let allSelected = Boolean(bIds && bIds.size > 0 && selectedBodySet.size >= bIds.size);
        if (allSelected && bIds) {
          for (const id of bIds) {
            if (!selectedBodySet.has(id)) {
              allSelected = false;
              break;
            }
          }
        }
        if (allSelected) {
          mat.color.set('#d8ecff');
          mat.emissive.set('#1d4ed8');
          mat.emissiveIntensity = 0.08;
        } else {
          mat.color.set('#ffffff');
          mat.emissive.set('#000000');
          mat.emissiveIntensity = 0;
        }
      }

      const addOverlayFace = (
        face: TessellatedSolid['faces'][number],
        selected: boolean,
        pointer: boolean,
      ) => {
        const hlGeom = buildFaceOverlayGeometry({
          positions: face.positions,
          normals: face.normals,
          indices: face.indices,
        });
        const hlStyle = solidFaceStyle({ selected, pointer, lit: false });
        const hlMat = new THREE.MeshStandardMaterial({
          color: hlStyle.color,
          roughness: 0.34,
          metalness: 0.12,
          envMapIntensity: 0.22,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: selected ? 0.85 : 0.7,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        const hlMesh = new THREE.Mesh(hlGeom, hlMat);
        hlMesh.renderOrder = 5;
        hlMesh.raycast = () => null;
        hlGroup.add(hlMesh);
      };

      const findMegaFace = (bodyId: string | null | undefined, token: string | null | undefined, faceName: string | null | undefined) => {
        if (token) {
          const byTok = megaFaceByToken.get(token);
          if (byTok) return byTok.face;
        }
        if (faceName) {
          for (const s of displaySolids) {
            if (bodyId && s.bodyId !== bodyId) continue;
            const found = s.faces.find((f) => f.faceName === faceName);
            if (found) return found;
          }
        }
        return null;
      };

      if (hoveredFace != null) {
        const hovFace = findMegaFace(null, hoveredFace, hoveredFace);
        if (hovFace) addOverlayFace(hovFace, false, true);
      }
      if (selectedToken || selectedFace) {
        const selFace = findMegaFace(selectedBody, selectedToken, selectedFace);
        if (selFace) addOverlayFace(selFace, true, false);
      }
      for (let i = 0; i < pickedFaces.length && i < 24; i += 1) {
        const pf = pickedFaces[i]!;
        const f = findMegaFace(pf.bodyId, pf.pickToken, pf.faceName);
        if (f) addOverlayFace(f, true, false);
      }
      // If user selected a small subset of individual bodies (e.g. 1–16 screws), render one
      // merged highlight overlay for those bodies without touching the mega-batch mesh.
      if (selectedBodySet.size > 0 && selectedBodySet.size <= 16 && selectedBodySet.size < visibleBodyCount) {
        const selInputs: MegaAssemblySolidInput[] = [];
        for (const s of displaySolids) {
          if (!selectedBodySet.has(s.bodyId) || document.bodies[s.bodyId]?.visible === false) continue;
          selInputs.push({
            bodyId: s.bodyId,
            faces: s.faces,
            colorHex: '#60a5fa',
            getBuffers: (face) => ({
              positions: face.positions,
              normals: face.normals,
              indices: face.indices,
            }),
          });
        }
        if (selInputs.length > 0) {
          const built = buildMegaBatchedAssemblyGeometry(selInputs);
          const hlMat = new THREE.MeshStandardMaterial({
            color: '#60a5fa',
            roughness: 0.34,
            metalness: 0.12,
            envMapIntensity: 0.22,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.42,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          });
          const hlMesh = new THREE.Mesh(built.geometry, hlMat);
          hlMesh.renderOrder = 5;
          hlMesh.raycast = () => null;
          hlMesh.userData = { bodyIds: built.bodyIds };
          hlGroup.add(hlMesh);
        }
      }
      if (hlGroup.children.length > 0) {
        applyClippingToObject(hlGroup, clipPlanesRef.current);
      }
      return;
    }

    for (const solid of displaySolids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;

      const batchedMesh = batchedSolidMeshMapRef.current.get(solid.bodyId);
      if (batchedMesh) {
        const bodyMeta =
          document.bodies[solid.bodyId] ?? document.bodies[solid.bodyId.split('#')[0]!];
        const bodySelected = selectedBodySet.has(solid.bodyId);
        const bodyHovered =
          (!bodyLit.exactBodyId || solid.bodyId === bodyLit.exactBodyId) &&
          bodyLit.faces.size > 0 &&
          solid.faces.some((f) => bodyLit.faces.has(f.faceName));
        const baseStyle = solidFaceStyle({
          selected: bodySelected,
          pointer: bodyHovered,
          lit: false,
        });
        const mat = batchedMesh.material as THREE.MeshStandardMaterial;
        const prevTransparent = mat.transparent;
        const opacity = bodyMeta?.opacity ?? baseStyle.opacity;

        // Resolve stored + live-preview body appearance for batched (high-face-count / STEP) solids.
        const hiddenGroupSet =
          appearanceHiddenGroupIds.length > 0 ? new Set(appearanceHiddenGroupIds) : null;
        const allGroups = hiddenGroupSet ? deriveAppearanceAssignments(document) : null;
        const isAppearanceBodyTarget =
          appearanceActive &&
          !appearancePickingBody &&
          appearanceTargetMode === 'body' &&
          (appearanceSelectedBodyIds.includes(solid.bodyId) ||
            (appearanceSelectedBodyIds.length === 0 && appearanceActiveBodyId === solid.bodyId));
        let storedBodyAppearance = appearanceHideAll ? undefined : bodyMeta?.appearance;
        if (storedBodyAppearance && hiddenGroupSet && allGroups) {
          const ownerBodyGroup = allGroups.find(
            (g) => g.targetMode === 'body' && g.bodyIds.includes(solid.bodyId),
          );
          if (ownerBodyGroup && hiddenGroupSet.has(ownerBodyGroup.id)) {
            storedBodyAppearance = undefined;
          }
        }
        const effectiveBodyAppearance =
          isAppearanceBodyTarget && appearanceHasPendingPreview
            ? appearanceAction === 'clear'
              ? undefined
              : useAppearanceStore.getState().currentSpec()
            : storedBodyAppearance;
        const bodyUpAxis = bodyPrintUpAxis(bodyMeta);
        const bodyUpKey = `${bodyUpAxis[0].toFixed(4)},${bodyUpAxis[1].toFixed(4)},${bodyUpAxis[2].toFixed(4)}`;
        if (
          effectiveBodyAppearance &&
          (!batchedMesh.geometry.getAttribute('uv') || batchedMesh.geometry.userData.uvUpKey !== bodyUpKey)
        ) {
          ensureBoxProjectedUvs(batchedMesh.geometry, 0.025, bodyUpAxis, true);
          batchedMesh.geometry.userData.uvUpKey = bodyUpKey;
        }
        const useBodyAppearance = Boolean(effectiveBodyAppearance && !bodySelected);
        batchedMesh.userData.hasAppearance = useBodyAppearance;
        const resolvedPrint = resolveBodyPrintProfile(document, solid.bodyId);
        const bodyLayerHeightMm = resolvedPrint ? effectiveLayerHeightMm(resolvedPrint.profile) : undefined;
        applyAppearanceToMaterial(
          mat,
          useBodyAppearance ? effectiveBodyAppearance : undefined,
          baseStyle.color,
          0.34,
          0.12,
          opacity,
          bodyLayerHeightMm,
        );
        if (useBodyAppearance && bodyHovered) {
          mat.emissive.set('#ffffff');
          mat.emissiveIntensity = 0.14;
        } else {
          mat.emissive.set('#000000');
          mat.emissiveIntensity = 0;
        }
        mat.transparent = opacity < 0.999 || baseStyle.transparent;
        mat.depthWrite = !mat.transparent;
        if (prevTransparent !== mat.transparent) mat.needsUpdate = true;
        batchedMesh.userData.origOpacity = mat.opacity;
        batchedMesh.userData.origTransparent = mat.transparent;

        // Render lightweight overlay meshes for per-face appearances + hovered/selected faces
        // on this batched solid so STEP/large-mesh bodies support both face painting & 60 FPS picking.
        const selectedPickTokens = new Set<string>();
        const selectedFaceNames = new Set<string>();
        if (solid.bodyId === selectedBody) {
          if (selectedToken) selectedPickTokens.add(selectedToken);
          else if (selectedFace) selectedFaceNames.add(selectedFace);
        }
        for (const p of pickedFaces) {
          if (p.bodyId !== solid.bodyId) continue;
          if (p.pickToken) selectedPickTokens.add(p.pickToken);
          else if (p.faceName) selectedFaceNames.add(p.faceName);
        }

        const batchedFaceKeys = buildFaceKeyMap(solid);
        const resolvedBatchedFaces = appearanceHideAll
          ? undefined
          : resolvedFaceAppsBySolid.get(solid.bodyId);
        const liveFacePreviewSet =
          appearanceActive && !appearancePickingBody && appearanceTargetMode === 'face'
            ? new Set(
                appearanceSelectedFaces
                  .filter((f) => f.bodyId === solid.bodyId)
                  .map((f) => f.faceKey),
              )
            : null;
        const liveFacePreviewSpec =
          liveFacePreviewSet && liveFacePreviewSet.size > 0 && appearanceHasPendingPreview
            ? appearanceAction === 'clear'
              ? null
              : useAppearanceStore.getState().currentSpec()
            : undefined;

        const pluginPickingAxisOrFace =
          pluginToolActive &&
          (pluginToolPickMode?.kind === 'axis' ||
            pluginToolPickMode?.kind === 'face' ||
            pluginToolPickMode?.kind === 'faces' ||
            pluginToolPickMode?.kind === 'plane');
        const toolOwnsFaceHover =
          (constructionActive && constructionTool !== 'tangent') ||
          measureActive ||
          sectionActive ||
          printOrientActive ||
          combineActive ||
          ((patRectActive || patCircActive) && !pluginPickingAxisOrFace) ||
          patPathActive ||
          (appearanceActive && appearanceTargetMode === 'body');
        const hasHover = hoveredFace != null && !toolOwnsFaceHover;
        const batchedHoverByToken =
          hasHover && solid.faces.some((f) => f.pickToken === hoveredFace);
        const hasSel = selectedPickTokens.size > 0 || selectedFaceNames.size > 0;
        const hasPaintedFaces =
          Boolean(resolvedBatchedFaces?.some((r) => r != null)) ||
          Boolean(liveFacePreviewSet && liveFacePreviewSet.size > 0);
        if (hasHover || hasSel || hasPaintedFaces) {
          let overlayCount = 0;
          for (let fIdx = 0; fIdx < solid.faces.length && overlayCount < 400; fIdx += 1) {
            const face = solid.faces[fIdx];
            const appFaceKey = batchedFaceKeys[fIdx] || face.faceName || face.pickToken || '';
            const isSel =
              (face.pickToken ? selectedPickTokens.has(face.pickToken) : false) ||
              (face.faceName ? selectedFaceNames.has(face.faceName) : false);
            const isHov =
              hasHover &&
              (batchedHoverByToken
                ? face.pickToken === hoveredFace
                : face.faceName.length > 0 && face.faceName === hoveredFace);
            const isLiveFaceTarget = Boolean(liveFacePreviewSet?.has(appFaceKey));
            let faceAppSpec = resolvedBatchedFaces?.[fIdx]?.spec;
            if (faceAppSpec && hiddenGroupSet && allGroups) {
              const matchKey = resolvedBatchedFaces?.[fIdx]?.key ?? appFaceKey;
              const ownerFaceGroup = allGroups.find(
                (g) =>
                  g.targetMode === 'face' &&
                  g.faces.some(
                    (f) => f.bodyId === solid.bodyId && (f.faceKey === appFaceKey || f.faceKey === matchKey),
                  ),
              );
              if (ownerFaceGroup && hiddenGroupSet.has(ownerFaceGroup.id)) {
                faceAppSpec = undefined;
              }
            }
            if (isLiveFaceTarget && liveFacePreviewSpec !== undefined) {
              faceAppSpec = liveFacePreviewSpec ?? undefined;
            }
            if (!isSel && !isHov && !faceAppSpec && !isLiveFaceTarget) continue;

            const hlGeom = buildFaceOverlayGeometry({
              positions: face.positions,
              normals: face.normals,
              indices: face.indices,
            });
            let hlMat: THREE.MeshStandardMaterial;
            if (!isSel && faceAppSpec) {
              ensureBoxProjectedUvs(hlGeom);
              hlMat = new THREE.MeshStandardMaterial({
                color: '#cccccc',
                roughness: 0.34,
                metalness: 0.12,
                envMapIntensity: 0.22,
                side: THREE.DoubleSide,
                polygonOffset: true,
                polygonOffsetFactor: -1,
                polygonOffsetUnits: -1,
              });
              applyAppearanceToMaterial(hlMat, faceAppSpec, '#cccccc', 0.34, 0.12, 1);
              if (isHov) {
                hlMat.emissive.set('#60a5fa');
                hlMat.emissiveIntensity = 0.32;
              }
            } else {
              const hlStyle = solidFaceStyle({
                selected: isSel || isLiveFaceTarget,
                pointer: isHov,
                lit: false,
              });
              hlMat = new THREE.MeshStandardMaterial({
                color: hlStyle.color,
                roughness: 0.34,
                metalness: 0.12,
                envMapIntensity: 0.22,
                side: THREE.DoubleSide,
                transparent: true,
                opacity: isSel || isLiveFaceTarget ? 0.88 : 0.72,
                depthWrite: false,
                polygonOffset: true,
                polygonOffsetFactor: -2,
                polygonOffsetUnits: -2,
              });
            }
            const hlMesh = new THREE.Mesh(hlGeom, hlMat);
            hlMesh.renderOrder = 5;
            hlMesh.raycast = () => null;
            hlGroup.add(hlMesh);
            overlayCount += 1;
          }
          if (overlayCount > 0) {
            applyClippingToObject(hlGroup, clipPlanesRef.current);
          }
        }
        continue;
      }

      const groupInfo = coplanarGroupsBySolid.get(solid.bodyId);
      if (!groupInfo) continue;
      const { groups, tokenGroup } = groupInfo;
      const hoveredGroup = hoveredFace != null ? tokenGroup.get(hoveredFace) : undefined;
      const selectedGroup = selectedToken ? tokenGroup.get(selectedToken) : undefined;
      const solidFaceKeys = buildFaceKeyMap(solid);
      let appearanceHoverKeySet: Set<string> | null = null;
      if (
        appearanceActive &&
        !appearancePickingBody &&
        appearanceTargetMode === 'face' &&
        hoveredFace != null
      ) {
        // Prefer exact pickToken match first so distinct faces sharing a kernel faceName never collide!
        let hoveredIdx = solid.faces.findIndex((f) => f.pickToken === hoveredFace);
        if (hoveredIdx < 0) {
          hoveredIdx = solid.faces.findIndex((f) => f.faceName.length > 0 && f.faceName === hoveredFace);
        }
        if (hoveredIdx >= 0) {
          const hoveredKey = solidFaceKeys[hoveredIdx];
          if (hoveredKey) {
            if (appearanceFaceSelectMode === 'single') {
              appearanceHoverKeySet = new Set([hoveredKey]);
            } else {
              appearanceHoverKeySet = new Set(
                expandFaceSelection(
                  solid,
                  hoveredKey,
                  appearanceFaceSelectMode,
                  appearanceAngleThresholdDeg,
                  0.005,
                  appearanceAngleMaxHops,
                ),
              );
            }
          }
        }
      }
      solid.faces.forEach((face, index) => {
        const mesh = solidFaceMeshMapRef.current.get(`${solid.bodyId}:${index}`);
        if (!mesh) return;

        const named = face.faceName.length > 0 && face.faceName === selectedFace;
        const pickedHere = pickedFaces.some((picked) => {
          if (picked.bodyId !== solid.bodyId) return false;
          if (picked.pickToken && face.pickToken) {
            if (picked.pickToken === face.pickToken) return true;
            const pickedGroup = tokenGroup.get(picked.pickToken);
            return pickedGroup !== undefined && groups[index] === pickedGroup;
          }
          return picked.faceName.length > 0 && picked.faceName === face.faceName;
        });
        const moveFacePicked =
          moveActive &&
          moveTarget === 'faces' &&
          moveFaces.some(
            (picked) =>
              picked.bodyId === solid.bodyId &&
              matchesFaceTarget(face, {
                pickToken: picked.pickToken,
                faceName: picked.faceName,
                point: picked.at,
              }),
          );
        const isSelected =
          moveFacePicked ||
          pickedHere ||
          (solid.bodyId === selectedBody &&
            (selectedGroup !== undefined ? groups[index] === selectedGroup : !selectedToken && named));
        const hasCombinePreview = combineActive && !!(previewSolids && previewSolids.length > 0);
        const isCombineTarget =
          combineActive &&
          (!hasCombinePreview || combineOp === 'join') &&
          combineTargetBodies.includes(solid.bodyId);
        const isCombineTool = combineActive && !hasCombinePreview && combineToolBodies.includes(solid.bodyId);
        const isCombineHover = combineActive && !hasCombinePreview && combineHoveredBodyId === solid.bodyId;
        const isCombineClearanceFace =
          combineActive &&
          !hasCombinePreview &&
          combineOp === 'cut' &&
          combineClearanceScope === 'faces' &&
          combineClearanceFaces.some((f) => f.body === solid.bodyId && f.name === face.faceName);
        const isCombineClearanceHover =
          combineActive &&
          !hasCombinePreview &&
          combineOp === 'cut' &&
          combinePick === 'clearanceFaces' &&
          !!combineHoveredFace &&
          combineHoveredFace.bodyId === solid.bodyId &&
          combineHoveredFace.faceName === face.faceName;
        const activePluginDefForHighlight = pluginToolActive
          ? getActivePluginDef({ active: pluginToolActive, pluginId: pluginToolId })
          : null;
        const hasSplitPreview =
          pluginToolActive && pluginToolId === 'split-body' && !!(previewSolids && previewSolids.length > 0);
        const pluginPickedBody =
          pluginToolActive &&
          !hasSplitPreview &&
          Boolean(
            activePluginDefForHighlight?.inputs.some((inp) => {
              if (!isPluginInputVisible(inp, pluginToolValues)) return false;
              const v = pluginToolValues[inp.id];
              if (inp.type === 'bodies' && Array.isArray(v)) {
                return v.some(
                  (item) =>
                    item &&
                    typeof item === 'object' &&
                    'bodyId' in item &&
                    (item as { bodyId: string }).bodyId === solid.bodyId,
                );
              }
              return false;
            }),
          );
        const pluginPickedFace =
          pluginToolActive &&
          !hasSplitPreview &&
          Boolean(
            activePluginDefForHighlight?.inputs.some((inp) => {
              if (!isPluginInputVisible(inp, pluginToolValues)) return false;
              const v = pluginToolValues[inp.id];
              if (inp.type === 'faces' && Array.isArray(v)) {
                return v.some((item) => {
                  if (!item || typeof item !== 'object') return false;
                  const f = item as { bodyId?: string; faceName?: string; pickToken?: string };
                  if (f.bodyId !== solid.bodyId) return false;
                  if (f.pickToken && face.pickToken) return f.pickToken === face.pickToken;
                  return f.faceName === face.faceName;
                });
              }
              if (inp.type === 'face' && v && typeof v === 'object') {
                const f = v as { bodyId?: string; faceName?: string; pickToken?: string };
                if (f.bodyId !== solid.bodyId) return false;
                if (f.pickToken && face.pickToken) return f.pickToken === face.pickToken;
                return f.faceName === face.faceName;
              }
              return false;
            }),
          );
        const pluginOwnerFeatId =
          face.faceName && face.faceName.includes('/') ? face.faceName.split('/')[0]! : '';
        const pluginPickedFeatureFace =
          pluginToolActive &&
          !hasSplitPreview &&
          pluginOwnerFeatId.length > 0 &&
          Boolean(
            activePluginDefForHighlight?.inputs.some((inp) => {
              if (inp.type !== 'features' || !isPluginInputVisible(inp, pluginToolValues)) return false;
              const v = pluginToolValues[inp.id];
              return Array.isArray(v) && v.includes(pluginOwnerFeatId);
            }),
          );
        const pluginHoveredFeatureFace =
          pluginToolActive &&
          !hasSplitPreview &&
          pluginHoverFeatureId !== null &&
          pluginOwnerFeatId === pluginHoverFeatureId;
        const activeCutDefForFace = pluginToolActive
          ? getActivePluginDef({ active: pluginToolActive, pluginId: pluginToolId })
          : null;
        const cutPlaneInpForFace = activeCutDefForFace?.inputs.find(
          (i) => i.type === 'plane' && i.overlay === 'cut',
        );
        const cutPlaneRaw = cutPlaneInpForFace ? pluginToolValues[cutPlaneInpForFace.id] : null;
        const cutPlaneItems = Array.isArray(cutPlaneRaw)
          ? (cutPlaneRaw as Array<{ kind?: string; body?: string; faceName?: string }>)
          : cutPlaneRaw && typeof cutPlaneRaw === 'object'
            ? [cutPlaneRaw as { kind?: string; body?: string; faceName?: string }]
            : [];
        const isPluginCutFace =
          pluginToolActive &&
          Boolean(cutPlaneInpForFace) &&
          cutPlaneItems.some(
            (p) =>
              p?.kind === 'face' &&
              p.body === solid.bodyId &&
              Boolean(p.faceName) &&
              p.faceName === face.faceName,
          );
        const isSplitPreviewCap = hasSplitPreview && face.faceName.includes(PLUGIN_PREVIEW_ID);
        const hasMirrorPreview =
          (patRectActive || patCircActive || patPathActive) && !!(previewSolids && previewSolids.length > 0);
        const isMirrorBody =
          !hasMirrorPreview &&
          ((patRectActive && patRectType === 'bodies' && patRectBodyIds.includes(solid.bodyId)) ||
            (patCircActive && patCircType === 'bodies' && patCircBodyIds.includes(solid.bodyId)) ||
            (patPathActive && patPathType === 'bodies' && patPathBodyIds.includes(solid.bodyId)));
        const activePatternFaces =
          patRectActive && patRectType === 'faces'
            ? patRectFaces
            : patCircActive && patCircType === 'faces'
              ? patCircFaces
              : patPathActive && patPathType === 'faces'
                ? patPathFaces
                : null;
        const isMirrorFace =
          !hasMirrorPreview &&
          activePatternFaces !== null &&
          activePatternFaces.some(
            (picked) =>
              picked.bodyId === solid.bodyId &&
              matchesFaceTarget(face, {
                pickToken: picked.pickToken,
                faceName: picked.faceName,
                point: picked.at,
              }),
          );
        const activeHoveredFace = patRectActive
          ? patRectHoveredFace
          : patCircActive
            ? patCircHoveredFace
            : patPathActive
              ? patPathHoveredFace
              : null;
        const activeHoveredBodyId = patRectActive
          ? patRectHoveredBodyId
          : patCircActive
            ? patCircHoveredBodyId
            : patPathActive
              ? patPathHoveredBodyId
              : null;
        const isMirrorHoveredFace =
          (patRectActive || patCircActive || patPathActive) &&
          !hasMirrorPreview &&
          activeHoveredFace != null &&
          solid.bodyId === activeHoveredFace.bodyId &&
          matchesFaceTarget(face, {
            pickToken: activeHoveredFace.pickToken,
            faceName: activeHoveredFace.faceName,
            point: activeHoveredFace.at,
          });
        const isMirrorHover =
          (patRectActive || patCircActive || patPathActive) &&
          !hasMirrorPreview &&
          (activeHoveredBodyId === solid.bodyId || isMirrorHoveredFace);
        const isPrintOrientHoveredFace =
          printOrientActive &&
          printOrientHoveredFace != null &&
          solid.bodyId === printOrientHoveredFace.bodyId &&
          matchesFaceTarget(face, {
            pickToken: printOrientHoveredFace.pickToken,
            faceName: printOrientHoveredFace.faceName,
            point: printOrientHoveredFace.origin,
            normal: printOrientHoveredFace.normal,
          });
        const isSectionHoveredFace =
          sectionActive &&
          sectionHoveredFace != null &&
          solid.bodyId === sectionHoveredFace.bodyId &&
          matchesFaceTarget(face, {
            pickToken: sectionHoveredFace.pickToken,
            faceName: sectionHoveredFace.faceName,
            point: sectionHoveredFace.origin,
            normal: sectionHoveredFace.normal,
          });
        const isConstructionHoveredFace =
          constructionActive &&
          constructionHoveredFace != null &&
          solid.bodyId === constructionHoveredFace.bodyId &&
          matchesFaceTarget(face, {
            pickToken: constructionHoveredFace.pickToken,
            faceName: constructionHoveredFace.faceName,
            point: constructionHoveredFace.origin,
            normal: constructionHoveredFace.normal,
          });
        const matchesConstructionFace = (
          ref: typeof constructionMidplane1,
        ): boolean => {
          if (!ref || ref.kind !== 'face' || ref.body !== solid.bodyId) return false;
          return matchesFaceTarget(face, {
            pickToken: ref.pickToken,
            faceName: ref.faceName,
            point: ref.origin,
            normal: ref.normal,
          });
        };
        const isConstructionSelectedFace =
          constructionActive &&
          ((constructionTool === 'midplane' &&
            (matchesConstructionFace(constructionMidplane1) ||
              matchesConstructionFace(constructionMidplane2))) ||
            (constructionTool === 'offset' && matchesConstructionFace(constructionOffsetBase)));
        const matchesMeasureFace = (ent: typeof measureHovered): boolean => {
          if (!ent || ent.kind !== 'face' || ent.source !== 'solid' || ent.bodyId !== solid.bodyId) return false;
          return matchesFaceTarget(face, {
            pickToken: ent.pickToken,
            faceName: ent.faceName,
            point: ent.centroid,
            normal: ent.normal,
          });
        };
        const isMeasureSel1Face = measureActive && matchesMeasureFace(measureSelections[0] ?? null);
        const isMeasureSel2Face = measureActive && matchesMeasureFace(measureSelections[1] ?? null);
        const isMeasureHoveredFace = measureActive && !isMeasureSel1Face && !isMeasureSel2Face && matchesMeasureFace(measureHovered);
        const isRevolveSelectedFace =
          revolveActive &&
          revolveFace != null &&
          revolveFace.bodyId === solid.bodyId &&
          (revolveFace.pickToken && face.pickToken
            ? revolveFace.pickToken === face.pickToken
            : revolveFace.faceName === face.faceName);
        const isRevolveAxisCylinder =
          revolveActive &&
          revolveAxis?.kind === 'cylinderFace' &&
          revolveAxis.body === solid.bodyId &&
          revolveAxis.faceName === face.faceName;
        const isRevolveHoveredCylinder =
          (revolveActive &&
            !isRevolveAxisCylinder &&
            revolveHoveredCylinderFace != null &&
            revolveHoveredCylinderFace.bodyId === solid.bodyId &&
            (revolveHoveredCylinderFace.pickToken && face.pickToken
              ? revolveHoveredCylinderFace.pickToken === face.pickToken
              : revolveHoveredCylinderFace.faceName === face.faceName)) ||
          (patCircActive &&
            patCircHoveredCylinderFace != null &&
            patCircHoveredCylinderFace.bodyId === solid.bodyId &&
            (patCircHoveredCylinderFace.pickToken && face.pickToken
              ? patCircHoveredCylinderFace.pickToken === face.pickToken
              : patCircHoveredCylinderFace.faceName === face.faceName));
        const isShellBodyHover =
          (pluginToolActive && pluginHoverBodyId === solid.bodyId) ||
          pluginHoveredFeatureFace ||
          (threadActive && threadPickingCutBody && threadHoveredCutBodyId === solid.bodyId);
        const isAppearanceBodyMode =
          appearanceActive && (appearancePickingBody || appearanceTargetMode === 'body');
        const isAppearanceFaceMode =
          appearanceActive && !appearancePickingBody && appearanceTargetMode === 'face';
        const appFaceKey = solidFaceKeys[index] ?? '';
        const isAppearanceTargetSelected =
          appearanceActive &&
          (appearanceTargetMode === 'body'
            ? appearanceSelectedBodyIds.includes(solid.bodyId)
            : appearanceSelectedFaces.some(
                (f) => f.bodyId === solid.bodyId && f.faceKey === appFaceKey,
              ));
        const activeHighlightGroupId =
          appearanceHoveredGroupId ?? (!appearanceActive ? appearanceBrowserSelectedGroupId : null);
        const highlightedAppearanceGroup = activeHighlightGroupId
          ? deriveAppearanceAssignments(document).find((a) => a.id === activeHighlightGroupId) ?? null
          : null;
        const isAppearanceGroupHighlight =
          highlightedAppearanceGroup !== null &&
          (highlightedAppearanceGroup.targetMode === 'body'
            ? highlightedAppearanceGroup.bodyIds.includes(solid.bodyId)
            : highlightedAppearanceGroup.faces.some(
                (f) => f.bodyId === solid.bodyId && f.faceKey === appFaceKey,
              ));
        const isAppearancePickedBody =
          appearanceActive &&
          appearancePickingBody &&
          appearanceSelectedBodyIds.includes(solid.bodyId);
        // Only fill-highlight the whole body during Step 1 (picking a body).
        // Once a body is chosen and you are applying colors, highlight only its edge lines
        // so the real material/color stays completely clean.
        const curHoveredFaceBody = useSelectionStore.getState().hoveredFaceBody;
        const isAppearanceBodyHover =
          appearanceActive &&
          (appearancePickingBody || appearanceTargetMode === 'body') &&
          ((curHoveredFaceBody != null && curHoveredFaceBody === solid.bodyId) ||
            (hoveredFace != null &&
              solid.faces.some((f) => f.pickToken === hoveredFace || (f.faceName.length > 0 && f.faceName === hoveredFace))));
        const isAppearanceFaceHover =
          isAppearanceFaceMode &&
          appearanceHoverKeySet !== null &&
          appearanceHoverKeySet.has(appFaceKey);
        const pluginPickingAxisOrFace =
          pluginToolActive &&
          (pluginToolPickMode?.kind === 'axis' ||
            pluginToolPickMode?.kind === 'face' ||
            pluginToolPickMode?.kind === 'faces' ||
            pluginToolPickMode?.kind === 'plane');
        const toolOwnsFaceHover =
          (constructionActive && constructionTool !== 'tangent') ||
          measureActive ||
          sectionActive ||
          printOrientActive ||
          combineActive ||
          ((patRectActive || patCircActive) && !pluginPickingAxisOrFace) ||
          patPathActive ||
          (appearanceActive && appearanceTargetMode === 'body');
        const isHovered =
          isShellBodyHover ||
          isAppearanceBodyMode ||
          isAppearanceFaceMode ||
          isAppearanceTargetSelected ||
          toolOwnsFaceHover
            ? false
            : hoveredGroup !== undefined
              ? groups[index] === hoveredGroup
              : hoveredFace != null &&
                ((face.pickToken && face.pickToken === hoveredFace) ||
                  (face.faceName.length > 0 && face.faceName === hoveredFace));
        const lit =
          featureLit.faces.has(face.faceName) ||
          ((!bodyLit.exactBodyId || solid.bodyId === bodyLit.exactBodyId) &&
            bodyLit.faces.has(face.faceName));
        const moveBodyPicked =
          moveActive && moveTarget === 'body' && moveBodyIds.includes(solid.bodyId);
        const threadCutBodyPicked =
          threadActive && threadCutIntoBodies.includes(solid.bodyId);
        const bodyPicked = selectedBodySet.has(solid.bodyId) || moveBodyPicked || threadCutBodyPicked;
        const suppressFacePullSelection =
          extrudeActive &&
          extrudeFace != null &&
          extrudeDistance.trim().length > 0 &&
          extrudeDistance.trim() !== '0' &&
          extrudeDistance.trim() !== '-0';
        const faceSelected = appearanceActive || solidTextOnFace
          ? false
          : ((isSelected && !suppressFacePullSelection) ||
              bodyPicked ||
              isRevolveSelectedFace ||
              isCombineTarget ||
              isCombineClearanceFace ||
              pluginPickedBody ||
              pluginPickedFace ||
              pluginPickedFeatureFace ||
              isMirrorBody ||
              isMirrorFace) &&
            !isMirrorHoveredFace;
        const facePointer = solidTextOnFace
          ? false
          : isHovered ||
            isShellBodyHover ||
            isAppearancePickedBody ||
            isAppearanceBodyHover ||
            isAppearanceFaceHover ||
            isAppearanceGroupHighlight ||
            isCombineHover ||
            isCombineClearanceHover ||
            isMirrorHover;
        const baseStyle = solidFaceStyle({
          selected: faceSelected,
          pointer: facePointer,
          lit: solidTextOnFace ? false : lit,
        });
        const faceStyle =
          isCombineClearanceFace || isCombineClearanceHover
            ? {
                ...baseStyle,
                color: isCombineClearanceHover ? '#fde68a' : '#f3dca2',
              }
            : isCombineTool
          ? {
              ...baseStyle,
              color: combineOp === 'cut' ? '#e8847c' : '#8ec5eb',
            }
          : isRevolveAxisCylinder || isRevolveHoveredCylinder
            ? {
                ...baseStyle,
                color: '#fb923c',
              }
          : isMeasureSel1Face
            ? {
                ...baseStyle,
                color: '#38bdf8',
              }
            : isMeasureSel2Face
              ? {
                  ...baseStyle,
                  color: '#2dd4bf',
                }
              : isSectionHoveredFace || isPrintOrientHoveredFace || isMeasureHoveredFace
            ? {
                ...baseStyle,
                color: '#7dd3fc',
              }
            : isConstructionHoveredFace
              ? {
                  ...baseStyle,
                  color: '#fb923c',
                }
              : isConstructionSelectedFace
                ? {
                    ...baseStyle,
                    color: '#fdba74',
                  }
              : isPluginCutFace
                ? {
                    ...baseStyle,
                    color: isHovered ? '#fecaca' : '#a83c3c',
                  }
              : (pluginPickedBody || isMirrorBody) && isHovered
                ? {
                    ...baseStyle,
                    color: '#93c5fd',
                  }
              : isSplitPreviewCap
              ? {
                  ...baseStyle,
                  color: '#8ec5eb',
                }
              : baseStyle;

        const mat = mesh.material as THREE.MeshStandardMaterial;
        const prevTransparent = mat.transparent;
        const shellBodyVal =
          pluginToolActive &&
          pluginToolId === 'shell' &&
          pluginToolValues.mode === 'body' &&
          pluginToolValues.body &&
          typeof pluginToolValues.body === 'object' &&
          'bodyId' in pluginToolValues.body
            ? (pluginToolValues.body as { bodyId: string }).bodyId
            : null;
        const shellGhost = closedShellGhostBody({
          active: pluginToolActive && pluginToolId === 'shell',
          target: pluginToolValues.mode === 'body' ? 'body' : 'face',
          openingCount: 0,
          selectedBodyId: shellBodyVal,
          bodyId: solid.bodyId,
        });
        const bias = solidFaceDepthBias({
          selected: faceSelected,
          pointer: facePointer,
          lit,
          customColor: faceStyle !== baseStyle,
        });
        const livePreviewActive =
          appearanceActive && appearanceHasPendingPreview && isAppearanceTargetSelected;
        const hiddenGroupSet =
          appearanceHiddenGroupIds.length > 0 ? new Set(appearanceHiddenGroupIds) : null;
        const resolvedStoredAppearance = (() => {
          if (appearanceHideAll) return undefined;
          const allGroups = hiddenGroupSet ? deriveAppearanceAssignments(document) : null;
          const resolvedApp = resolvedFaceAppsBySolid.get(solid.bodyId)?.[index] ?? null;
          let faceSpec = resolvedApp?.spec;
          if (faceSpec && hiddenGroupSet && allGroups) {
            const matchKey = resolvedApp?.key ?? appFaceKey;
            const ownerFaceGroup = allGroups.find(
              (g) =>
                g.targetMode === 'face' &&
                g.faces.some((f) => f.bodyId === solid.bodyId && (f.faceKey === appFaceKey || f.faceKey === matchKey)),
            );
            if (ownerFaceGroup && hiddenGroupSet.has(ownerFaceGroup.id)) {
              faceSpec = undefined;
            }
          }
          if (faceSpec) return faceSpec;
          let bodySpec =
            document.bodies[solid.bodyId]?.appearance ??
            document.bodies[solid.bodyId.split('#')[0]!]?.appearance;
          if (bodySpec && hiddenGroupSet && allGroups) {
            const ownerBodyGroup = allGroups.find(
              (g) => g.targetMode === 'body' && g.bodyIds.includes(solid.bodyId),
            );
            if (ownerBodyGroup && hiddenGroupSet.has(ownerBodyGroup.id)) {
              bodySpec = undefined;
            }
          }
          return bodySpec;
        })();
        const isAppearancePaintHover = isAppearanceFaceHover || isAppearanceBodyHover;
        const hoverPreviewSpec =
          isAppearancePaintHover && appearanceAction === 'paint'
            ? useAppearanceStore.getState().currentSpec()
            : null;
        const faceAppearance = livePreviewActive
          ? appearanceAction === 'clear'
            ? undefined
            : useAppearanceStore.getState().currentSpec()
          : isAppearancePaintHover && appearanceAction === 'clear'
            ? undefined
            : hoverPreviewSpec ?? resolvedStoredAppearance;
        const hoverHighlightOnAppearance =
          (facePointer && !isAppearancePaintHover) || (lit && !solidTextOnFace);
        const useAppearance = !faceSelected && faceStyle === baseStyle && !shellGhost;
        mesh.userData.hasAppearance = Boolean(useAppearance && faceAppearance);
        if (useAppearance && faceAppearance) {
          const faceUpAxis = bodyPrintUpAxis(document.bodies[solid.bodyId]);
          const faceUpKey = `${faceUpAxis[0].toFixed(4)},${faceUpAxis[1].toFixed(4)},${faceUpAxis[2].toFixed(4)}`;
          if (mesh.geometry.userData.uvUpKey !== faceUpKey) {
            ensureBoxProjectedUvs(mesh.geometry, 0.025, faceUpAxis, true);
            mesh.geometry.userData.uvUpKey = faceUpKey;
          }
          const resolvedPrint = resolveBodyPrintProfile(document, solid.bodyId);
          const faceLayerHeightMm = resolvedPrint ? effectiveLayerHeightMm(resolvedPrint.profile) : undefined;
          applyAppearanceToMaterial(
            mat,
            faceAppearance,
            faceStyle.color,
            0.34,
            0.12,
            shellGhost ? SHELL_GHOST_NEAR_OPACITY : faceStyle.opacity,
            faceLayerHeightMm,
          );
          if (hoverHighlightOnAppearance) {
            mat.emissive.set(isAppearanceGroupHighlight ? '#60a5fa' : '#ffffff');
            mat.emissiveIntensity = isAppearanceGroupHighlight ? 0.28 : 0.14;
          } else {
            mat.emissive.set('#000000');
            mat.emissiveIntensity = 0;
          }
          mat.depthWrite = !mat.transparent;
        } else {
          applyAppearanceToMaterial(
            mat,
            undefined,
            faceStyle.color,
            0.34,
            0.12,
            shellGhost ? SHELL_GHOST_NEAR_OPACITY : faceStyle.opacity,
          );
          if (
            !isAppearancePaintHover &&
            !faceSelected &&
            !facePointer &&
            faceStyle === baseStyle &&
            typeof mesh.userData.faceName === 'string' &&
            mesh.userData.faceName.includes('/mesh')
          ) {
            mat.color.lerp(new THREE.Color(MESH_MODE_TINT_HEX), MESH_MODE_TINT_STRENGTH);
          }
          if (isAppearancePaintHover) {
            mat.emissive.set('#3b82f6');
            mat.emissiveIntensity = 0.28;
          } else {
            mat.emissive.set('#000000');
            mat.emissiveIntensity = 0;
          }
          mat.transparent = shellGhost || faceStyle.transparent;
          mat.depthWrite = !(shellGhost || faceStyle.transparent);
        }
        mat.wireframe = false;
        const shellFade = (mat.userData as { shellFade?: { value: number } }).shellFade;
        if (shellFade) shellFade.value = shellGhost ? 1 : 0;
        mat.polygonOffsetFactor = bias.polygonOffsetFactor;
        mat.polygonOffsetUnits = bias.polygonOffsetUnits;
        mesh.renderOrder = bias.renderOrder;
        if (prevTransparent !== mat.transparent) mat.needsUpdate = true;

        mesh.userData.origOpacity = mat.opacity;
        mesh.userData.origTransparent = mat.transparent;

        for (const child of mesh.children) {
          if (child instanceof THREE.LineSegments) {
            const wireMat = child.material as THREE.LineBasicMaterial;
            wireMat.color.set(isSelected ? '#d97706' : '#4a463e');
          }
        }
      });
    }
    applyPullHideRef.current();
  }, [displaySolids, bodyVisibilityKey, isMegaAssembly, megaFaceByToken, visibleBodyCount, coplanarGroupsBySolid, selectedFace, selectedToken, selectedBody, pickedFaces, selectedBodySet, hoveredFace, solidTextOnFace, extrudeActive, extrudeFace, extrudeDistance, document.bodies, document.printProfiles, document.faceAppearances, document.faceAppearanceAnchors, resolvedFaceAppsBySolid, document.appearanceAssignments, appearanceActive, appearanceActiveBodyId, appearancePickingBody, appearanceTargetMode, appearanceFaceSelectMode, appearanceAngleThresholdDeg, appearanceAngleMaxHops, appearanceAction, appearanceMaterial, appearanceColor, appearanceShininess, appearanceTextureScale, appearanceHideAll, appearanceHiddenGroupIds, appearanceSelectedBodyIds, appearanceSelectedFaces, appearanceHoveredGroupId, appearanceBrowserSelectedGroupId, appearanceHasPendingPreview, featureLit, bodyLit, moveActive, moveTarget, moveBodyIds, moveFaces, pluginToolActive, pluginToolId, pluginToolValues, pluginToolPickMode, pluginHoverBodyId, pluginHoverFeatureId, holeActive, holeFaceName, holeBodyId, combineActive, combinePick, combineOp, combineTargetBodies, combineToolBodies, combineClearanceScope, combineClearanceFaces, combineHoveredBodyId, combineHoveredFace, patRectActive, patRectType, patRectBodyIds, patRectFaces, patRectHoveredBodyId, patRectHoveredFace, patCircActive, patCircType, patCircBodyIds, patCircFaces, patCircHoveredBodyId, patCircHoveredFace, patCircHoveredCylinderFace, patPathActive, patPathType, patPathBodyIds, patPathFaces, patPathHoveredBodyId, patPathHoveredFace, sectionActive, sectionHoveredFace, printOrientActive, printOrientHoveredFace, constructionActive, constructionTool, constructionOffsetBase, constructionMidplane1, constructionMidplane2, constructionHoveredFace, revolveActive, revolveFace, revolveAxis, revolveHoveredCylinderFace, threadActive, threadCutIntoBodies, threadPickingCutBody, threadHoveredCutBodyId, measureActive, measureSelections, measureHovered, previewSolids, themeMode, themeOverrides]);

  /**
   * Faces picked on a solid, kept on screen through the body.
   * Choosing a run of faces is hard when half of them are behind the part, so each
   * selected face is drawn again with the depth test off, tinted, over the solid.
   */
  /**
   * A committed move leaves its face in the selection, and the overlay would redraw it from
   * the pre-move geometry for the frame before the model rebuilds — a ghost flash at the old
   * position. Move hands the geometry back on commit, so drop that face with it.
   */
  const wasMoving = useRef(false);
  useEffect(() => {
    if (wasMoving.current && !moveActive) {
      useSelectionStore.getState().setFace(null);
    }
    wasMoving.current = moveActive;
  }, [moveActive]);

  const xrayKeys = useMemo(() => {
    // Move translates the body with a matrix that the overlay's world-space geometry
    // cannot follow, so during Move the overlay carries the stack preview only.
    const keys = moveActive
      ? new Set<string>()
      : xrayFaceKeys(selectionItems, {
          bodyId: selectedBody,
          faceName: selectedToken || selectedFace,
        });
    // Timeline hover / feature selection shines through the solid so features on the
    // far side of a body are immediately visible without orbiting around first.
    if (!moveActive && featureLit.faces.size > 0) {
      for (const s of displaySolids) {
        if (document.bodies[s.bodyId]?.visible === false) continue;
        for (const face of s.faces) {
          if (face.faceName && featureLit.faces.has(face.faceName)) {
            keys.add(xrayFaceKey(s.bodyId, face.pickToken || face.faceName));
          }
        }
      }
    }
    // The row under the pointer previews through the solid too, including faces behind it.
    const preview = faceStack?.faces[faceStack.index];
    if (preview) keys.add(preview.key);
    // The hole's host face must never be drawn through the body: the overlay would
    // cover the bore the tool is placing.
    if (holeActive && holeBodyId && holeFaceName) keys.delete(xrayFaceKey(holeBodyId, holeFaceName));
    return keys;
  }, [selectionItems, selectedBody, selectedFace, selectedToken, faceStack, moveActive, holeActive, holeBodyId, holeFaceName, featureLit, displaySolids, document.bodies]);

  useEffect(() => {
    const group = xrayGroupRef.current;
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      const mesh = child as THREE.Mesh;
      if (mesh.userData?.ownedGeometry && mesh.geometry) {
        mesh.geometry.dispose();
      }
      const mat = mesh.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    }
    if (xrayKeys.size === 0) return;
    const color = themeColor('solid-face-selected');

    // During Push / Pull, draw the starting face highlight from the original `solids`
    // so it stays locked in place shining through the extruding solid — EXCEPT in Move Wall
    // (`slide`) mode once the wall moves away from its starting plane, where leaving stale
    // blue planes behind would float inside the widened cavity.
    if (extrudeActive && extrudeFace) {
      const movedWallAway =
        extrudePullMode === 'slide' &&
        extrudeDistance.trim().length > 0 &&
        extrudeDistance.trim() !== '0' &&
        extrudeDistance.trim() !== '-0';
      if (movedWallAway) return;
      for (const s of solids) {
        if (document.bodies[s.bodyId]?.visible === false) continue;
        for (const face of s.faces) {
          const namedKey = face.faceName ? `${s.bodyId}|${face.faceName}` : '';
          const tokenKey = face.pickToken ? `${s.bodyId}|${face.pickToken}` : '';
          if ((!namedKey || !xrayKeys.has(namedKey)) && (!tokenKey || !xrayKeys.has(tokenKey))) continue;
          const geom = new THREE.BufferGeometry();
          geom.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
          geom.setAttribute('normal', new THREE.BufferAttribute(face.normals, 3));
          geom.setIndex(new THREE.BufferAttribute(face.indices, 1));
          const overlay = new THREE.Mesh(
            geom,
            new THREE.MeshBasicMaterial({
              color,
              transparent: true,
              opacity: 0.42,
              depthTest: false,
              depthWrite: false,
              side: THREE.DoubleSide,
            }),
          );
          overlay.userData = { xray: true, ownedGeometry: true };
          overlay.renderOrder = 12;
          group.add(overlay);
        }
      }
      applyClippingToObject(group, clipPlanesRef.current);
      return;
    }

    const source = solidGroupRef.current;
    for (const child of source.children) {
      const mesh = child as THREE.Mesh;
      const bodyId = mesh.userData?.bodyId as string | undefined;
      const faceName = mesh.userData?.faceName as string | undefined;
      const pickToken = mesh.userData?.pickToken as string | undefined;
      if (!bodyId || !mesh.geometry) continue;
      if (document.bodies[bodyId]?.visible === false) continue;
      const namedKey = faceName ? `${bodyId}|${faceName}` : '';
      const tokenKey = pickToken ? `${bodyId}|${pickToken}` : '';
      if ((!namedKey || !xrayKeys.has(namedKey)) && (!tokenKey || !xrayKeys.has(tokenKey))) continue;
      const overlay = new THREE.Mesh(
        mesh.geometry,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.42,
          depthTest: false,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      // Geometry is shared with the real face, so the overlay never owns it.
      overlay.userData = { xray: true, sourceMesh: mesh };
      overlay.renderOrder = 12;
      group.add(overlay);
    }
    applyClippingToObject(group, clipPlanesRef.current);
  }, [xrayKeys, displaySolids, solids, bodyVisibilityKey, document.bodies, extrudeActive, extrudeFace, extrudePullMode, extrudeDistance, themeMode, themeOverrides, moveActive]);

  useEffect(() => {
    if (!cameraController) return;
    const activeHomeVectors = () => {
      const docId = useDocumentStore.getState().document.id;
      const custom = docId ? useSettingsStore.getState().homeViewsByDesign[docId] : undefined;
      if (custom) {
        return {
          dir: new THREE.Vector3(...custom.dir).normalize(),
          up: new THREE.Vector3(...custom.up).normalize(),
        };
      }
      return { dir: HOME_VIEW_DIRECTION, up: HOME_VIEW_UP };
    };
    const resetOriginView = () => {
      const cam = cameraController.camera;
      if (isOrthographicCamera(cam)) {
        cam.zoom = 1;
      } else {
        // Reset frames the same home height the isometric view shows.
        cam.position.copy(HOME_VIEW_DIRECTION).multiplyScalar(perspectiveReach(HOME_FRUSTUM_HEIGHT, PERSPECTIVE_FOV));
      }
      cam.updateProjectionMatrix();
      cameraController.target.set(0, 0, 0);
      cameraController.alignCamera(HOME_VIEW_DIRECTION, HOME_VIEW_UP);
    };
    const resetHomeView = () => {
      const { dir, up } = activeHomeVectors();
      const cam = cameraController.camera;
      const isOrtho = isOrthographicCamera(cam);
      const bounds =
        displaySolidsRef.current.length > 0 ? boundsOfSolids(displaySolidsRef.current) : null;
      if (bounds) {
        // Compute exact framed goal pose without jumping, then smoothly animate from current pose.
        const startPos = cam.position.clone();
        const startQuat = cam.quaternion.clone();
        const startUp = cam.up.clone();
        const startTarget = cameraController.target.clone();
        const startZoom = cam.zoom;

        cam.up.copy(up);
        cameraController.target.set(0, 0, 0);
        cam.position.copy(dir).multiplyScalar(HOME_VIEW_DISTANCE);
        cam.lookAt(0, 0, 0);
        cameraController.frameToBounds(bounds, 1.18);

        const goalTarget = cameraController.target.clone();
        const goalRadius = Math.max(cam.position.distanceTo(goalTarget), 1e-3);
        const goalZoom = cam.zoom;

        cam.position.copy(startPos);
        cam.quaternion.copy(startQuat);
        cam.up.copy(startUp);
        cameraController.target.copy(startTarget);
        cam.zoom = startZoom;
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld(true);

        cameraController.animateToPose(goalTarget, dir, up, goalRadius, isOrtho ? goalZoom : undefined);
      } else {
        const goalTarget = new THREE.Vector3(0, 0, 0);
        const goalRadius = isOrtho
          ? HOME_VIEW_DISTANCE
          : perspectiveReach(HOME_FRUSTUM_HEIGHT, PERSPECTIVE_FOV);
        cameraController.animateToPose(goalTarget, dir, up, goalRadius, isOrtho ? 1 : undefined);
      }
      markSceneDirtyRef.current();
    };
    const showPicker = (whipCamera: boolean) => {
      const origin = originRef.current;
      const grid = gridRef.current;
      if (!origin || !grid) return;
      origin.visible = true;
      pickPlanePreviewIsDatumRef.current = true;
      if (whipCamera) resetOriginView();
      const inferred = inferOriginPlaneForView(cameraController.camera);
      grid.setPlane(inferred.plane, null);
      grid.group.visible = true;
      hoverOriginPlane(origin, inferred.plane);
      markSceneDirtyRef.current();
    };
    const isEmptyFirstSketch = () => {
      const doc = useDocumentStore.getState().document;
      return doc.features.length === 0 && Object.keys(doc.bodies).length === 0;
    };
    window.addEventListener('gcad:reset-view', resetHomeView);
    if (useSketchStore.getState().mode === 'pick-plane' && useSketchStore.getState().showOrigin) {
      showPicker(isEmptyFirstSketch());
    }
    const unsub = useSketchStore.subscribe((state, prev) => {
      const origin = originRef.current;
      const grid = gridRef.current;
      if (!origin || !grid) return;
      if (useExtrudeStore.getState().active) {
        origin.visible = false;
        grid.group.visible = false;
        return;
      }
      if (state.mode === 'pick-plane' && prev.mode !== 'pick-plane') {
        if (state.showOrigin) showPicker(isEmptyFirstSketch());
        else origin.visible = false;
        return;
      }
      if (state.focusPlane !== prev.focusPlane && (state.mode === 'sketch' || state.mode === 'draw') && state.plane) {
        origin.visible = false;
        grid.group.visible = true;
        grid.setPlane(state.plane, state.placement);
        const autoLook = useSettingsStore.getState().autoLookAtSketch;
        const doc = useDocumentStore.getState().document;
        const isFirstEmptySketch =
          Object.keys(doc.bodies).length === 0 &&
          (doc.features.length === 0 || (doc.features.length === 1 && doc.features[0].id === state.sketchId));
        if (autoLook || isFirstEmptySketch) {
          const frame = frameVectors(state.plane, state.placement);
          const viewDir = new THREE.Vector3(0, 0, -1).applyQuaternion(cameraController.camera.quaternion).normalize();
          const dot = viewDir.dot(frame.normal);
          if (Math.abs(dot) < 0.96) {
            // Rotate from whichever side the user is already viewing so the camera takes the
            // shortest smooth path without jumping the orbit target back to the origin.
            const alignDir = dot > 0 ? frame.normal.clone().negate() : frame.normal.clone();
            cameraController.alignCamera(alignDir, null);
            markSceneDirtyRef.current();
          }
        }
        return;
      }
      if ((state.mode === 'sketch' || state.mode === 'draw') && state.plane && prev.mode !== 'sketch' && prev.mode !== 'draw') {
        origin.visible = false;
        grid.group.visible = true;
        grid.setPlane(state.plane, state.placement);
      }
      if (state.mode === 'idle') {
        origin.visible = false;
        grid.group.visible = state.plane !== null;
        if (prev.mode === 'pick-plane' || prev.mode === 'pick-sketch') {
          setHoveredFace(null);
          useSelectionStore.getState().hoverFaceBody(null);
          useSelectionStore.getState().hoverCurve(null);
          useSelectionStore.getState().hoverRegion(null);
          useSelectionStore.getState().hoverFeature(null);
        }
      }
    });
    registerActiveCameraViewReader(() => {
      const cam = cameraController.camera;
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion).normalize();
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion).normalize();
      const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(cam.quaternion).normalize();
      return {
        uDir: [right.x, right.y, right.z],
        vDir: [up.x, up.y, up.z],
        normal: [normal.x, normal.y, normal.z],
      };
    });
    return () => {
      registerActiveCameraViewReader(null);
      window.removeEventListener('gcad:reset-view', resetHomeView);
      unsub();
    };
  }, [cameraController]);

  const computeBodyOrbitCenter = (bodyId: string): [number, number, number] | null => {
    const group = solidGroupRef.current;
    if (group) {
      group.updateMatrixWorld(true);
      const box = new THREE.Box3();
      const matchesExact = group.children.some((child) => child.userData?.bodyId === bodyId);
      for (const child of group.children) {
        const childBodyId = child.userData?.bodyId;
        if (typeof childBodyId !== 'string') continue;
        if (matchesExact ? childBodyId === bodyId : bodyOwnsSolid(bodyId, childBodyId)) {
          box.expandByObject(child);
        }
      }
      if (!box.isEmpty()) {
        const center = new THREE.Vector3();
        box.getCenter(center);
        return [center.x, center.y, center.z];
      }
    }
    return bodyCenter(bodyId, displaySolidsRef.current);
  };

  const centerOrbitOnBody = (bodyId: string) => {
    if (!cameraController) return;
    const center = computeBodyOrbitCenter(bodyId);
    if (!center) return;
    cameraController.centerOrbit(new THREE.Vector3(center[0], center[1], center[2]));
  };

  /** Put the orbit target exactly where the user right-clicked. */
  const centerOrbitAt = (point: [number, number, number]) => {
    if (!cameraController) return;
    cameraController.centerOrbit(new THREE.Vector3(point[0], point[1], point[2]));
  };

  const computeAllOrbitCenter = (): [number, number, number] => {
    const group = solidGroupRef.current;
    if (group && group.children.length > 0) {
      group.updateMatrixWorld(true);
      const box = new THREE.Box3();
      for (const child of group.children) {
        if (typeof child.userData?.bodyId === 'string') {
          box.expandByObject(child);
        }
      }
      if (!box.isEmpty()) {
        const center = new THREE.Vector3();
        box.getCenter(center);
        return [center.x, center.y, center.z];
      }
    }
    return allBodiesCenter(displaySolidsRef.current, bodiesRef.current) ?? [0, 0, 0];
  };

  const centerOrbitOnAll = () => {
    if (!cameraController) return;
    const center = computeAllOrbitCenter();
    cameraController.centerOrbit(new THREE.Vector3(center[0], center[1], center[2]));
  };

  const prevFeatureStateRef = useRef<{
    docId: string;
    featureIds: string[];
    removeBodyCount: number;
  }>({
    docId: document.id,
    featureIds: document.features.map((f) => f.id),
    removeBodyCount: document.features.filter((f) => f.type === 'solid.removeBody').length,
  });
  const pendingDeleteRecenterRef = useRef(false);
  const prevKernelGenRef = useRef(kernelGeneration);
  const prevSolidBodyIdsRef = useRef<string[] | null>(null);
  const importWatchRef = useRef<ImportFitWatch | null>(null);
  const lastAutoFramedDocIdRef = useRef<string | null>(null);
  const [importFit, setImportFit] = useState<{
    docId: string;
    bodyIds: string[];
    afterGeneration: number;
    hadExistingSolids: boolean;
  } | null>(null);

  useEffect(() => {
    const prev = prevFeatureStateRef.current;
    const nextIds = document.features.map((f) => f.id);
    const nextRemoveBodyCount = document.features.filter((f) => f.type === 'solid.removeBody').length;
    if (prev.docId !== document.id) {
      pendingDeleteRecenterRef.current = false;
      prevSolidBodyIdsRef.current = null;
    } else {
      const nextIdSet = new Set(nextIds);
      const removedFeature = prev.featureIds.some((id) => !nextIdSet.has(id));
      const addedRemoveBody = nextRemoveBodyCount > prev.removeBodyCount;
      if (removedFeature || addedRemoveBody) {
        pendingDeleteRecenterRef.current = true;
      }
    }
    prevFeatureStateRef.current = {
      docId: document.id,
      featureIds: nextIds,
      removeBodyCount: nextRemoveBodyCount,
    };
  }, [document.id, document.features]);

  useEffect(() => {
    if (!cameraController) return;
    const nextBodyIds = solids.map((s) => s.bodyId);
    if (prevSolidBodyIdsRef.current === null) {
      prevSolidBodyIdsRef.current = nextBodyIds;
      prevKernelGenRef.current = kernelGeneration;
      return;
    }
    if (kernelGeneration === prevKernelGenRef.current) return;
    const nextSet = new Set(nextBodyIds);
    const bodyRemoved = prevSolidBodyIdsRef.current.some((id) => !nextSet.has(id));
    prevSolidBodyIdsRef.current = nextBodyIds;
    prevKernelGenRef.current = kernelGeneration;
    if (pendingDeleteRecenterRef.current) {
      pendingDeleteRecenterRef.current = false;
      if (bodyRemoved) {
        const center = !previewSolids
          ? computeAllOrbitCenter()
          : (allBodiesCenter(solids, bodiesRef.current) ?? [0, 0, 0]);
        cameraController.centerOrbit(new THREE.Vector3(center[0], center[1], center[2]));
      }
    }
  }, [solids, kernelGeneration, previewSolids, cameraController]);

  useEffect(() => {
    const prev = importWatchRef.current;
    const nextWatch = { docId: document.id, featureIds: document.features.map((feature) => feature.id) };
    importWatchRef.current = nextWatch;
    const bodyIds = nextImportFrame(prev, document);
    if (!bodyIds) return;
    if (prev && prev.docId !== document.id && loadCameraFor(document.id)) return;
    setImportFit({
      docId: document.id,
      bodyIds,
      afterGeneration: useKernelStore.getState().generation,
      hadExistingSolids: useKernelStore.getState().solids.length > 0,
    });
  }, [document.id, document.features]);

  useLayoutEffect(() => {
    if (!importFit || !cameraController) return;
    const importedSolidsPresent =
      solidsForImportFrame(importFit.bodyIds, solids, document.bodies).length > 0;
    const readyNow = kernelStatus === 'ready' && kernelGeneration > importFit.afterGeneration;
    const hydratedNow =
      kernelHydratedFromCache && importedSolidsPresent && document.id === importFit.docId;
    if (!readyNow && !hydratedNow) {
      if (kernelStatus === 'error') setImportFit(null);
      return;
    }
    const bounds =
      boundsOfImportFrame(importFit.bodyIds, solids, document.bodies) ??
      boundsOfSolids(solids);
    if (!bounds) {
      if (readyNow) setImportFit(null);
      return;
    }
    setImportFit(null);
    lastAutoFramedDocIdRef.current = `${document.id}:${resetNonce}`;
    if (importFit.hadExistingSolids) {
      const center = allBodiesCenter(solids, document.bodies) ?? [
        (bounds.min[0] + bounds.max[0]) * 0.5,
        (bounds.min[1] + bounds.max[1]) * 0.5,
        (bounds.min[2] + bounds.max[2]) * 0.5,
      ];
      cameraController.centerOrbit(new THREE.Vector3(center[0], center[1], center[2]));
    } else {
      cameraController.frameToBounds(bounds, 1.18);
    }
    markSceneDirtyRef.current();
  }, [importFit, cameraController, kernelGeneration, kernelStatus, kernelHydratedFromCache, solids, document.id, document.bodies, resetNonce]);

  // Safety guarantee when opening any design: if no saved camera exists or the saved camera
  // does not comfortably frame the loaded part (way zoomed in, way zoomed out, or off to the side),
  // automatically fit and center the view on the rendered solids.
  useLayoutEffect(() => {
    const frameKey = `${document.id}:${resetNonce}`;
    if (!cameraController || lastAutoFramedDocIdRef.current === frameKey) return;
    if (solids.length === 0) return;
    if (kernelStatus !== 'ready' && !kernelHydratedFromCache) return;
    lastAutoFramedDocIdRef.current = frameKey;
    const visible = solids.filter((s) => document.bodies[s.bodyId]?.visible !== false);
    const bounds = boundsOfSolids(visible.length > 0 ? visible : solids);
    if (!bounds) return;

    const savedCam = loadCameraFor(document.id);
    const wellFramed = Boolean(savedCam) && isBoundsWellFramed(cameraController.camera, bounds);
    if (!wellFramed) {
      if (!savedCam) {
        cameraController.camera.up.copy(HOME_VIEW_UP);
        cameraController.target.set(0, 0, 0);
        cameraController.camera.position.copy(HOME_VIEW_DIRECTION).multiplyScalar(HOME_VIEW_DISTANCE);
        cameraController.camera.lookAt(0, 0, 0);
      }
      cameraController.frameToBounds(bounds, 1.18);
      markSceneDirtyRef.current();
    }
  }, [document.id, document.bodies, resetNonce, solids, kernelStatus, kernelHydratedFromCache, cameraController]);

  useEffect(() => {
    const origin = originRef.current;
    if (!origin) return;
    if (sectionActive && !sectionOrigin) {
      origin.visible = true;
      hoverOriginPlane(origin, sectionHoveredDatum);
      return;
    }
    if (
      constructionActive &&
      constructionShowOriginPicker &&
      (constructionTool === 'offset' ||
        constructionTool === 'midplane' ||
        constructionAngleRefPicking)
    ) {
      origin.visible = true;
      hoverOriginPlane(origin, constructionHoveredDatum);
      return;
    }
    if (patCircActive && patCircShowOriginAxes) {
      origin.visible = true;
      return;
    }
    if (assetPlaceActive && assetPlaceStep === 'pick-plane') {
      origin.visible = assetPlaceShowOrigin;
      return;
    }
    if (pluginToolActive && pluginShowOriginPicker) {
      origin.visible = true;
      hoverOriginPlane(origin, pluginHoverPlane?.kind === 'datum' ? pluginHoverPlane.datum : null);
      return;
    }
    if (printOrientActive && printOrientShowOrigin) {
      origin.visible = true;
      hoverOriginPlane(origin, printOrientHoveredOriginPlane);
      return;
    }
    const sk = useSketchStore.getState();
    origin.visible = sk.mode === 'pick-plane' && sk.showOrigin;
  }, [sectionActive, sectionOrigin, sectionHoveredDatum, constructionActive, constructionTool, constructionAngleRefPicking, constructionHoveredDatum, constructionShowOriginPicker, patCircActive, patCircShowOriginAxes, assetPlaceActive, assetPlaceStep, assetPlaceShowOrigin, pluginToolActive, pluginShowOriginPicker, pluginHoverPlane, printOrientActive, printOrientShowOrigin, printOrientHoveredOriginPlane]);

  useEffect(() => {
    if (!cameraController) return;
    const onCenterOrbit = (event: Event) => {
      const detail = (event as CustomEvent<{ bodyId?: string }>).detail;
      if (!detail?.bodyId) return;
      const center = computeBodyOrbitCenter(detail.bodyId);
      if (!center) return;
      cameraController.centerOrbit(new THREE.Vector3(center[0], center[1], center[2]));
    };
    const onResetOrbit = () => {
      const center = computeAllOrbitCenter();
      cameraController.centerOrbit(new THREE.Vector3(center[0], center[1], center[2]));
    };
    const onLookAtSketch = () => {
      const { mode, plane, placement } = useSketchStore.getState();
      if ((mode !== 'sketch' && mode !== 'draw') || !plane) return;
      const frame = frameVectors(plane, placement);
      const normal = frame.normal.clone().normalize();
      const currentUp = new THREE.Vector3(0, 1, 0).applyQuaternion(cameraController.camera.quaternion).normalize();
      const candidates = [
        frame.up.clone().normalize(),
        frame.up.clone().negate().normalize(),
        frame.x.clone().normalize(),
        frame.x.clone().negate().normalize(),
      ];
      let bestUp = candidates[0];
      let bestDot = -Infinity;
      for (const cand of candidates) {
        const dot = cand.dot(currentUp);
        if (dot > bestDot) {
          bestDot = dot;
          bestUp = cand;
        }
      }
      cameraController.alignCamera(normal, bestUp);
    };
    window.addEventListener('gcad:look-at-sketch', onLookAtSketch);
    window.addEventListener('gcad:center-orbit', onCenterOrbit);
    window.addEventListener('gcad:reset-orbit', onResetOrbit);
    return () => {
      window.removeEventListener('gcad:look-at-sketch', onLookAtSketch);
      window.removeEventListener('gcad:center-orbit', onCenterOrbit);
      window.removeEventListener('gcad:reset-orbit', onResetOrbit);
    };
  }, [cameraController]);

  // Right-click, including a Mac two-finger click, ends an open line chain before the
  // menu handler runs. preventDefault here is what keeps that gesture's menu closed.
  // Also mirror right-button drag moves/releases at window level so drags captured by
  // CadCameraController or ending outside the viewport still suppress the context menu.
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const onWinMove = (event: PointerEvent) => {
      if (rightDragGuard.current.onMove(event.clientX, event.clientY, event.buttons)) {
        setSolidMenu((prev) => (prev ? null : prev));
      }
    };
    const onWinUp = (event: PointerEvent) => {
      if (event.button === 2 || (rightDragGuard.current.hasActivePress() && (event.buttons & 2) === 0)) {
        rightDragGuard.current.onUp(event.clientX, event.clientY);
      }
    };
    const onContext = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.('[role="menu"]')) return;
      const dragged = rightDragGuard.current.isDragContextMenu(event.clientX, event.clientY);
      if (handleLineContextMenu(event, dragged)) {
        rightDragGuard.current.consumeContextMenu(event.clientX, event.clientY, event.buttons);
      }
    };
    window.addEventListener('pointermove', onWinMove, true);
    window.addEventListener('pointerup', onWinUp, true);
    window.addEventListener('pointercancel', onWinUp, true);
    root.addEventListener('contextmenu', onContext, true);
    return () => {
      window.removeEventListener('pointermove', onWinMove, true);
      window.removeEventListener('pointerup', onWinUp, true);
      window.removeEventListener('pointercancel', onWinUp, true);
      root.removeEventListener('contextmenu', onContext, true);
    };
  }, []);

  // Double-click the middle mouse button to fit everything and recenter the orbit.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !cameraController) return;
    let last: { t: number; x: number; y: number } | null = null;
    const fitAll = () => {
      const sketch = useSketchStore.getState();
      const activeSketch =
        sketch.sketchId && (sketch.mode === 'sketch' || sketch.mode === 'draw')
          ? sketch.sketchId
          : null;
      if (activeSketch) {
        const points = curvesRef.current
          .filter((curve) => curve.item.kind === 'line' && curve.item.sketchId === activeSketch)
          .flatMap((curve) => curve.points);
        if (points.length > 0) {
          const box = new THREE.Box3().setFromPoints(points);
          if (
            cameraController.frameToBounds({
              min: [box.min.x, box.min.y, box.min.z],
              max: [box.max.x, box.max.y, box.max.z],
            })
          ) {
            return;
          }
        }
      }
      const visible = displaySolidsRef.current.filter(
        (solid) => document.bodies[solid.bodyId]?.visible !== false,
      );
      const bounds = boundsOfSolids(visible);
      if (bounds && cameraController.frameToBounds(bounds)) return;
      // Nothing to fit: fall back to the home view.
      window.dispatchEvent(new CustomEvent('gcad:reset-view'));
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 1) return;
      event.preventDefault();
      const now = performance.now();
      if (
        last &&
        now - last.t < 400 &&
        Math.hypot(event.clientX - last.x, event.clientY - last.y) < 12
      ) {
        last = null;
        event.stopPropagation();
        fitAll();
        return;
      }
      last = { t: now, x: event.clientX, y: event.clientY };
    };
    el.addEventListener('pointerdown', onPointerDown, true);
    // Stop the browser's middle-click auto-scroll while the wheel is used for fit.
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    };
    el.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('gcad:fit-view', fitAll);
    return () => {
      el.removeEventListener('pointerdown', onPointerDown, true);
      el.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('gcad:fit-view', fitAll);
    };
  }, [cameraController, document]);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    if (extrudeActive || revolveActive) {
      grid.group.visible = false;
      return;
    }
    const sketch = useSketchStore.getState();
    const sketchIndex = sketch.sketchId
      ? document.features.findIndex((feature) => feature.id === sketch.sketchId)
      : -1;
    const openSketchReached = sketchIndex < 0 || featureReached(document, sketchIndex);
    if ((sketch.mode === 'sketch' || sketch.mode === 'draw') && sketch.plane && openSketchReached) {
      grid.setPlane(sketch.plane, sketch.placement);
      grid.group.visible = true;
      return;
    }
    if (sketchMode !== 'idle' && openSketchReached) return;
    const id = [hoveredId, selectedId].find((item) => {
      if (!item) return false;
      const index = document.features.findIndex((feature) => feature.id === item);
      return featureReached(document, index) && Boolean(sketchById(document, item));
    });
    if (!id) {
      if (!useSketchStore.getState().plane) grid.group.visible = false;
      return;
    }
    const found = sketchById(document, id);
    if (!found) return;
    grid.setPlane(found.plane, found.placement);
    grid.group.visible = true;
  }, [extrudeActive, revolveActive, sketchMode, hoveredId, selectedId, document]);

  useEffect(() => {
    gridRef.current?.setCover(coverSolid);
  }, [coverSolid]);

  useEffect(() => {
    return useSettingsStore.subscribe((next, prev) => {
      if (next.showGroundGrid !== prev.showGroundGrid) {
        markSceneDirtyRef.current();
      }
      if (next.showViewCubeHome !== prev.showViewCubeHome) {
        viewCubeHudRef.current?.setShowHomeButton(next.showViewCubeHome);
      }
    });
  }, []);

  useEffect(() => {
    const ink = inkRef.current;
    while (ink.children.length) {
      const child = ink.children[0] as Line2;
      ink.remove(child);
      child.geometry.dispose();
      (child.material as LineMaterial).dispose();
    }
    const resolution = new THREE.Vector2();
    rendererRef.current?.getSize(resolution);
    if (resolution.x < 1) resolution.set(window.innerWidth, window.innerHeight);
    const solidBuckets = new Map<string, { color: string; width: number; positions: number[] }>();
    const addLine = (points: [number, number, number][], color: string, width: number, dashed = false) => {
      if (points.length < 2) return;
      if (!dashed) {
        const key = `${color}|${width}`;
        let bucket = solidBuckets.get(key);
        if (!bucket) {
          bucket = { color, width, positions: [] };
          solidBuckets.set(key, bucket);
        }
        const pos = bucket.positions;
        for (let i = 0; i < points.length - 1; i += 1) {
          const a = points[i];
          const b = points[i + 1];
          pos.push(a[0], a[1], a[2], b[0], b[1], b[2]);
        }
        return;
      }
      const geo = new LineGeometry();
      const flat: number[] = [];
      for (const p of points) flat.push(p[0], p[1], p[2]);
      geo.setPositions(flat);
      const mat = new LineMaterial({
        color,
        linewidth: width,
        depthTest: coverSolid,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        resolution,
        dashed,
        dashSize: 4,
        gapSize: 2.8,
      });
      const line = new Line2(geo, mat);
      line.frustumCulled = false;
      line.renderOrder = coverSolid ? 3 : 64;
      line.computeLineDistances();
      ink.add(line);
    };
    const mirrorActive = sketchMode === 'draw' && drawTool === 'mirror';
    const mirrorObjSet = mirrorActive ? new Set(mirrorObjectIds) : null;
    const offsetActive = sketchMode === 'draw' && drawTool === 'offset';
    const offsetTargetSet =
      offsetActive && offsetTarget?.kind === 'curves' ? new Set(offsetTarget.ids) : null;
    const offsetHoverSet =
      offsetActive && offsetHovered?.kind === 'curves' ? new Set(offsetHovered.ids) : null;
    let browserOffsetHover: Set<string> | null = null;
    if (hoveredOffsetId) {
      for (const feature of document.features) {
        const sketch = readSketch(feature);
        const relation = sketch?.offsets?.find((item) => item.id === hoveredOffsetId);
        if (!sketch || !relation) continue;
        browserOffsetHover = new Set(offsetMemberIds(sketch, relation));
        break;
      }
    }
    const sketchMoveActive = sketchMode === 'draw' && drawTool === 'sketchMove';
    const sketchMoveSet = sketchMoveActive ? new Set(sketchMoveIds) : null;
    const patternObjSet = patternActive ? new Set(patternObjectIds) : null;
    const patternCircObjSet = patternCircActive ? new Set(patternCircObjectIds) : null;
    const patternObjectPicking =
      (patternActive && patternPick === 'objects') || (patternCircActive && patternCircPick === 'objects');
    const cornerPickedLineSet = cornerToolActive
      ? new Set(cornerPicks.flatMap((c) => [c.line1Id, c.line2Id]))
      : null;
    const cornerInvalidLineSet = cornerToolActive && cornerPreview
      ? new Set(cornerPreview.invalidLineIds)
      : null;
    const cornerHoverLineSet = cornerToolActive && cornerHover
      ? new Set(
          cornerHover.kind === 'node' || cornerHover.kind === 'corner'
            ? [cornerHover.corner.line1Id, cornerHover.corner.line2Id]
            : [cornerHover.lineId],
        )
      : null;
    const cornerTrimmedLines = cornerToolActive && cornerPreview ? cornerPreview.trimmedLines : null;
    const cornerTrimmedCurves = cornerToolActive && cornerPreview ? cornerPreview.trimmedCurves : null;
    const strokePointsFor = (stroke: (typeof inkLines)[number]): [number, number, number][] => {
      if (cornerToolActive && sketchPlane && stroke.featureId === activeSketchId) {
        const span = cornerTrimmedLines?.[stroke.lineId];
        if (span) {
          const pa = fromPlaneUv(span.a, sketchPlane, sketchPlacement);
          const pb = fromPlaneUv(span.b, sketchPlane, sketchPlacement);
          return [
            [pa.x, pa.y, pa.z],
            [pb.x, pb.y, pb.z],
          ];
        }
        const poly = cornerTrimmedCurves?.[stroke.lineId];
        if (poly && poly.length >= 2) {
          return poly.map((uv) => {
            const p = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [p.x, p.y, p.z] as [number, number, number];
          });
        }
      }
      return stroke.points;
    };
    for (const stroke of inkLines) {
      const inActiveSketch = stroke.featureId === activeSketchId;
      const isOffsetTarget = Boolean(offsetTargetSet?.has(stroke.lineId) && inActiveSketch);
      const isOffsetHover =
        !isOffsetTarget &&
        Boolean(
          (offsetHoverSet?.has(stroke.lineId) && inActiveSketch) || browserOffsetHover?.has(stroke.lineId),
        );
      const isCornerInvalid = Boolean(cornerInvalidLineSet?.has(stroke.lineId) && inActiveSketch);
      const isCornerActive = Boolean(cornerToolActive && inActiveSketch && stroke.lineId === cornerActiveLineId);
      const isCornerPicked = Boolean(cornerPickedLineSet?.has(stroke.lineId) && inActiveSketch);
      const isCornerHoverRemove = Boolean(
        cornerToolActive &&
          inActiveSketch &&
          cornerHover &&
          ((cornerHover.kind === 'node' && cornerHover.alreadyPicked) ||
            (cornerHover.kind === 'line' && cornerHover.chainAlreadyPicked) ||
            cornerHover.kind === 'corner') &&
          cornerHoverLineSet?.has(stroke.lineId),
      );
      const isCornerHover =
        !isCornerActive &&
        !isCornerHoverRemove &&
        Boolean(cornerHoverLineSet?.has(stroke.lineId) && inActiveSketch);
      const rawPluginPlanes = pluginToolActive ? pluginToolValues.plane : null;
      const pluginPlaneList = Array.isArray(rawPluginPlanes)
        ? (rawPluginPlanes as Array<{ kind?: string; sketchId?: string; lineIds?: string[] }>)
        : rawPluginPlanes && typeof rawPluginPlanes === 'object'
          ? [rawPluginPlanes as { kind?: string; sketchId?: string; lineIds?: string[] }]
          : [];
      const isSplitSketchCurve =
        pluginToolActive &&
        pluginPlaneList.some(
          (p) =>
            p?.kind === 'sketchCurve' &&
            p.sketchId === stroke.featureId &&
            Boolean(p.lineIds?.includes(stroke.lineId)),
        );
      const matchesMeasureSketch = (ent: typeof measureHovered): boolean =>
        Boolean(
          ent &&
            ent.source === 'sketch' &&
            'sketchId' in ent &&
            'lineId' in ent &&
            ent.sketchId === stroke.featureId &&
            ent.lineId === stroke.lineId,
        );
      const isMeasureSketch1 = measureActive && matchesMeasureSketch(measureSelections[0] ?? null);
      const isMeasureSketch2 = measureActive && matchesMeasureSketch(measureSelections[1] ?? null);
      const isMeasureSketchHover =
        measureActive && !isMeasureSketch1 && !isMeasureSketch2 && matchesMeasureSketch(measureHovered);
      const isRevolveSketchHover =
        revolveActive &&
        revolveHoveredSketchLine?.sketchId === stroke.featureId &&
        revolveHoveredSketchLine?.lineId === stroke.lineId;
      const isRevolveSketchAxis =
        revolveActive &&
        revolveAxis?.kind === 'sketchLine' &&
        revolveAxis.sketchId === stroke.featureId &&
        revolveAxis.lineId === stroke.lineId;
      const pluginPathVal =
        pluginToolActive && pluginToolValues.path && typeof pluginToolValues.path === 'object'
          ? (pluginToolValues.path as { kind?: string; sketchId?: string; itemIds?: string[] })
          : null;
      const isPipeSketch =
        pluginToolActive &&
        ((pluginHoverPath?.kind === 'sketch' &&
          pluginHoverPath.sketchId === stroke.featureId &&
          Boolean(pluginHoverPath.itemIds?.includes(stroke.lineId))) ||
          (pluginPathVal?.kind === 'sketch' &&
            pluginPathVal.sketchId === stroke.featureId &&
            Boolean(pluginPathVal.itemIds?.includes(stroke.lineId))));
      const isPatPathSketch =
        (patPathActive &&
          ((patPathHoveredPath?.kind === 'sketch' &&
            patPathHoveredPath.sketchId === stroke.featureId &&
            Boolean(patPathHoveredPath.itemIds?.includes(stroke.lineId))) ||
            (patPathPath?.kind === 'sketch' &&
              patPathPath.sketchId === stroke.featureId &&
              Boolean(patPathPath.itemIds?.includes(stroke.lineId))))) ||
        (skPatPathActive &&
          ((skPatPathSketchId === stroke.featureId &&
            (skPatPathObjectIds.includes(stroke.lineId) || skPatPathHoveredObjectId === stroke.lineId)) ||
            (skPatPathHoveredPath?.sourceKind === 'sketch' &&
              skPatPathHoveredPath.sketchId === stroke.featureId &&
              Boolean(skPatPathHoveredPath.itemIds?.includes(stroke.lineId))) ||
            (skPatPathPath?.sourceKind === 'sketch' &&
              skPatPathPath.sketchId === stroke.featureId &&
              Boolean(skPatPathPath.itemIds?.includes(stroke.lineId)))));
      const isPatternPickHover =
        patternObjectPicking &&
        inActiveSketch &&
        curveHover?.kind === 'line' &&
        curveHover.sketchId === stroke.featureId &&
        curveHover.lineId === stroke.lineId;
      const picked =
        isSplitSketchCurve ||
        isMeasureSketch1 ||
        isMeasureSketch2 ||
        isMeasureSketchHover ||
        isRevolveSketchHover ||
        isRevolveSketchAxis ||
        isPipeSketch ||
        isPatPathSketch ||
        (!cornerToolActive &&
          !skPatPathActive &&
          !patPathActive &&
          ((curveHover?.kind === 'line' && curveHover.sketchId === stroke.featureId && curveHover.lineId === stroke.lineId) ||
            curveSelected.some((item) => item.kind === 'line' && item.sketchId === stroke.featureId && item.lineId === stroke.lineId) ||
            constraintRelatedCurves.has(`${stroke.featureId}:${stroke.lineId}`))) ||
        Boolean(mirrorObjSet?.has(stroke.lineId) && inActiveSketch) ||
        Boolean(sketchMoveSet?.has(stroke.lineId) && inActiveSketch) ||
        Boolean(patternObjSet?.has(stroke.lineId) && inActiveSketch) ||
        Boolean(patternCircObjSet?.has(stroke.lineId) && inActiveSketch) ||
        isOffsetTarget;
      const hoveredThis =
        curveHover?.kind === 'line' &&
        curveHover.sketchId === stroke.featureId &&
        curveHover.lineId === stroke.lineId;
      const isCircleTangentActive =
        sketchMode === 'draw' &&
        drawTool === 'circle' &&
        (circleMode === 'twoTangent' || circleMode === 'threeTangent') &&
        inActiveSketch;
      const isCircleTangentPicked =
        isCircleTangentActive && circleTangentPicks.some((p) => p.curveId === stroke.lineId);
      const isCircleTangentHover =
        isCircleTangentActive && stroke.lineId === circleTangentHoverCurveId;
      const isMirrorAxis = mirrorActive && inActiveSketch && stroke.lineId === mirrorAxisLineId;
      const isMirrorHoverRemove = Boolean(
        mirrorActive &&
          inActiveSketch &&
          hoveredThis &&
          stroke.lineId !== mirrorAxisLineId &&
          mirrorObjSet?.has(stroke.lineId),
      );
      const isMirrorHoverAdd = Boolean(
        mirrorActive &&
          inActiveSketch &&
          hoveredThis &&
          stroke.lineId !== mirrorAxisLineId &&
          !mirrorObjSet?.has(stroke.lineId),
      );
      const featureLit =
        stroke.featureId === hoveredId ||
        (!inActiveSketch && stroke.featureId === selectedId);
      const regionLit = litLines.has(stroke.lineId);
      const isConstruction = Boolean(stroke.construction);
      const lockedSketch = fullyConstrainedSketches.has(stroke.featureId);
      addLine(
        strokePointsFor(stroke),
        isCornerInvalid
          ? '#ef4444'
          : isMirrorAxis
            ? '#7dd3fc'
            : isMirrorHoverRemove
              ? '#f87171'
              : isMirrorHoverAdd
                ? '#bae6fd'
            : isRevolveSketchHover || isRevolveSketchAxis
              ? '#fb923c'
              : isCornerHoverRemove
                ? '#f87171'
              : isMeasureSketch1
                ? '#38bdf8'
                : isMeasureSketch2
                  ? '#2dd4bf'
                  : isMeasureSketchHover
                    ? '#7dd3fc'
                : isCircleTangentPicked
                  ? '#38bdf8'
                  : isCircleTangentHover
                    ? '#bae6fd'
                : isCornerActive
                  ? '#38bdf8'
                : isCornerPicked
                  ? '#7dd3fc'
                  : isPatternPickHover
                    ? '#bae6fd'
                  : picked || (featureLit && !lockedSketch)
                    ? sketchHighlightColor()
                    : isCornerHover
                      ? '#bae6fd'
                      : isOffsetHover
                        ? '#93c5fd'
                        : regionLit
                          ? '#cbd5e1'
                          : isConstruction
                            ? '#d99b52'
                            : lockedSketch
                              ? sketchLockedColor()
                              : sketchCurveColor(),
        isCornerInvalid || isMirrorAxis || isMirrorHoverRemove || isMirrorHoverAdd || isCornerHoverRemove || isCornerPicked || isCircleTangentPicked
          ? SKETCH_HIGHLIGHT_WIDTH
          : isCornerActive
            ? 3.6
            : isCornerHover || isPatternPickHover || isCircleTangentHover
              ? 3.4
              : picked || isOffsetHover || featureLit || regionLit
                ? SKETCH_HIGHLIGHT_WIDTH
                : SKETCH_CURVE_WIDTH,
        isConstruction,
      );
    }
    const solidEdges: { a: [number, number, number]; b: [number, number, number]; hot: boolean }[] = [];
    const seenEdges = new Map<string, number>();
    const chosenLoops = new Set(loopSelected);
    for (const loop of loops) {
      const ids = loop.edgeIds;
      if (!ids) continue;
      const hot = loop.key === loopHover || chosenLoops.has(loop.key);
      for (let i = 0; i < loop.uv.length; i += 1) {
        const id = ids[i];
        if (!id?.startsWith('face:')) continue;
        const next = loop.uv[(i + 1) % loop.uv.length];
        const wa = fromPlaneUv(loop.uv[i], loop.plane, loop.placement);
        const wb = fromPlaneUv(next, loop.plane, loop.placement);
        if (wa.distanceTo(wb) < 1e-4) continue;
        const key = loopEdgeKey(wa, wb);
        const item = {
          a: [wa.x, wa.y, wa.z] as [number, number, number],
          b: [wb.x, wb.y, wb.z] as [number, number, number],
          hot,
        };
        const prev = seenEdges.get(key);
        if (prev == null) {
          seenEdges.set(key, solidEdges.length);
          solidEdges.push(item);
        } else if (hot) solidEdges[prev] = item;
      }
    }
    for (const edge of solidEdges) {
      if (!edge.hot) continue;
      addLine([edge.a, edge.b], '#cbd5e1', SKETCH_HIGHLIGHT_WIDTH);
    }
    for (const bucket of solidBuckets.values()) {
      if (bucket.positions.length < 6) continue;
      const geo = new LineSegmentsGeometry();
      geo.setPositions(bucket.positions);
      const mat = new LineMaterial({
        color: bucket.color,
        linewidth: bucket.width,
        depthTest: coverSolid,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        resolution,
      });
      const segs = new LineSegments2(geo, mat);
      segs.frustumCulled = false;
      segs.renderOrder = coverSolid ? 3 : bucket.width > SKETCH_CURVE_WIDTH ? 67 : 66;
      ink.add(segs);
    }
    const vertices: THREE.Vector3[] = [];
    if (!extrudeActive && !revolveActive && !filletPreviewUp && !chamferPreviewUp) {
      for (const stroke of inkLines) {
        if (stroke.isCircle) {
          if (stroke.points.length >= 2) {
            const p0 = stroke.points[0];
            const pHalf = stroke.points[Math.floor(stroke.points.length / 2)];
            vertices.push(new THREE.Vector3((p0[0] + pHalf[0]) / 2, (p0[1] + pHalf[1]) / 2, (p0[2] + pHalf[2]) / 2));
          }
          continue;
        }
        if (stroke.isArc) {
          if (stroke.points.length > 0) {
            vertices.push(new THREE.Vector3(...stroke.points[0]));
            vertices.push(new THREE.Vector3(...stroke.points[stroke.points.length - 1]));
          }
          const sk = sketchById(document, stroke.featureId);
          if (sk) {
            const mid = arcRadiusHandleUv(sk.solved[stroke.lineId] ?? []);
            if (mid) vertices.push(fromPlaneUv(mid, sk.plane, sk.placement));
          }
          continue;
        }
        if (stroke.isSpline) {
          const sk = sketchById(document, stroke.featureId);
          const spline = sk?.splines.find((s) => s.id === stroke.lineId);
          const spEnt = sk?.entities[stroke.lineId];
          if (sk && spline) {
            const ptIds =
              spEnt?.kind === 'spline'
                ? spEnt.ptIds
                : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
            for (let i = 0; i < spline.points.length; i++) {
              const pid = ptIds[i];
              const s = pid ? sk.solved[pid] : undefined;
              const uv: [number, number] =
                s && s.length >= 2 ? [s[0], s[1]] : spline.points[i];
              vertices.push(fromPlaneUv(uv, sk.plane, sk.placement));
            }
          }
          continue;
        }
        if (stroke.isText) continue;
        for (const point of strokePointsFor(stroke)) vertices.push(new THREE.Vector3(...point));
      }
      const seenSkIds = new Set<string>(shownSketches);
      if (activeSketchId) seenSkIds.add(activeSketchId);
      for (const skId of seenSkIds) {
        const sk = sketchById(document, skId);
        if (!sk) continue;
        for (const ent of Object.values(sk.entities)) {
          if (ent.kind !== 'point' || ent.ownerId || ent.virtual) continue;
          const s = sk.solved[ent.id];
          const uv: [number, number] = s && s.length >= 2 ? [s[0], s[1]] : [ent.x, ent.y];
          vertices.push(fromPlaneUv(uv, sk.plane, sk.placement));
        }
      }
    }
    committedVerticesRef.current = uniquePoints(vertices);
  }, [inkLines, hoveredId, selectedId, litLines, curveHover, curveSelected, constraintRelatedCurves, coverSolid, sketchMode, drawTool, circleMode, circleTangentPicks, circleTangentHoverCurveId, sketchPlane, sketchPlacement, activeSketchId, mirrorObjectIds, mirrorAxisLineId, offsetTarget, offsetHovered, hoveredOffsetId, sketchMoveIds, patternActive, patternObjectIds, patternPick, patternCircActive, patternCircObjectIds, patternCircPick, cornerToolActive, cornerPreview, cornerPicks, cornerActiveLineId, cornerHover, extrudeActive, revolveActive, revolveAxis, revolveHoveredSketchLine, pluginToolActive, pluginToolValues, pluginHoverPath, patPathActive, patPathPath, patPathHoveredPath, skPatPathActive, skPatPathSketchId, skPatPathObjectIds, skPatPathHoveredObjectId, skPatPathPath, skPatPathHoveredPath, filletPreviewUp, chamferPreviewUp, loops, loopHover, loopSelected, document, measureActive, measureSelections, measureHovered]);

  useEffect(() => {
    const ink = inkOverlayRef.current;
    while (ink.children.length) {
      const child = ink.children[0] as Line2;
      ink.remove(child);
      child.geometry.dispose();
      (child.material as LineMaterial).dispose();
    }
    const resolution = new THREE.Vector2();
    rendererRef.current?.getSize(resolution);
    if (resolution.x < 1) resolution.set(window.innerWidth, window.innerHeight);
    const addLine = (
      points: [number, number, number][],
      color: string,
      width: number,
      dashed = false,
      forceOnTop = false,
    ) => {
      if (points.length < 2) return;
      const geo = new LineGeometry();
      const flat: number[] = [];
      for (const p of points) flat.push(p[0], p[1], p[2]);
      geo.setPositions(flat);
      const mat = new LineMaterial({
        color,
        linewidth: width,
        depthTest: forceOnTop ? false : coverSolid,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        resolution,
        dashed,
        dashSize: 4,
        gapSize: 2.8,
      });
      const line = new Line2(geo, mat);
      line.frustumCulled = false;
      line.renderOrder = forceOnTop ? 67 : coverSolid ? 3 : dashed ? 64 : 66;
      line.computeLineDistances();
      ink.add(line);
    };
    const drawUvPreview = (
      preview: {
        lines: { start: [number, number]; end: [number, number]; construction?: boolean }[];
        circles: { center: [number, number]; radius: number; construction?: boolean }[];
        arcs: { start: [number, number]; end: [number, number]; mid: [number, number]; construction?: boolean }[];
        splines: { points: [number, number][]; closed?: boolean; construction?: boolean }[];
        texts?: { contours: [number, number][][]; construction?: boolean }[];
      },
      color: string,
      width: number,
    ) => {
      if (!sketchPlane) return;
      for (const l of preview.lines) {
        const pa = fromPlaneUv(l.start, sketchPlane, sketchPlacement);
        const pb = fromPlaneUv(l.end, sketchPlane, sketchPlacement);
        addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], color, width, Boolean(l.construction));
      }
      for (const c of preview.circles) {
        const poly = circlePolygonPoints(c.center, c.radius, 48);
        const world = poly.map((uv) => {
          const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [pt.x, pt.y, pt.z] as [number, number, number];
        });
        for (let i = 0; i < world.length; i += 1) {
          addLine([world[i], world[(i + 1) % world.length]], color, width, Boolean(c.construction));
        }
      }
      for (const a of preview.arcs) {
        const poly = arcPolygonPoints(a.start, a.end, a.mid, 32);
        const world = poly.map((uv) => {
          const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [pt.x, pt.y, pt.z] as [number, number, number];
        });
        for (let i = 0; i < world.length - 1; i += 1) {
          addLine([world[i], world[i + 1]], color, width, Boolean(a.construction));
        }
      }
      for (const sp of preview.splines) {
        const sampled = sampleSplinePoints(sp.points, Boolean(sp.closed), 20);
        const world = sampled.map((uv) => {
          const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [pt.x, pt.y, pt.z] as [number, number, number];
        });
        for (let i = 0; i < world.length - 1; i += 1) {
          addLine([world[i], world[i + 1]], color, width, Boolean(sp.construction));
        }
      }
      for (const text of preview.texts ?? []) {
        for (const loop of text.contours) {
          if (loop.length < 2) continue;
          const world = loop.map((uv) => {
            const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [pt.x, pt.y, pt.z] as [number, number, number];
          });
          for (let i = 0; i < world.length - 1; i += 1) {
            addLine([world[i], world[i + 1]], color, width, Boolean(text.construction));
          }
          if (world.length > 2) {
            addLine([world[world.length - 1], world[0]], color, width, Boolean(text.construction));
          }
        }
      }
    };
    const mirrorActive = sketchMode === 'draw' && drawTool === 'mirror';
    const offsetActive = sketchMode === 'draw' && drawTool === 'offset';
    const sketchMoveActive = sketchMode === 'draw' && drawTool === 'sketchMove';
    const draftLineColor = drawConstruction ? '#d99b52' : sketchDraftColor();
    const draftDashed = drawConstruction;
    if (drawTool === 'circle' && (circleMode === 'twoTangent' || circleMode === 'threeTangent') && sketchPlane && activeSketchId) {
      for (const pick of circleTangentPicks) {
        if (pick.solidEdge && pick.solidEdge.pts.length >= 2) {
          addLine(pick.solidEdge.pts, '#38bdf8', 3.4, false);
        }
      }
      if (circleTangentHoverSolidEdge && circleTangentHoverSolidEdge.pts.length >= 2) {
        addLine(circleTangentHoverSolidEdge.pts, '#bae6fd', 3.4, false);
      }
      const sk = sketchById(document, activeSketchId);
      if (sk) {
        const ctx = parameterContext(document);
        const hoverCurve = circleTangentHoverCurveId
          ? sketchTangentCurve(sk, circleTangentHoverCurveId, ctx)
          : circleTangentHoverSolidEdge?.geom.kind === 'line'
            ? ({
                kind: 'line' as const,
                id: 'hover_solid_edge',
                a: circleTangentHoverSolidEdge.geom.a,
                b: circleTangentHoverSolidEdge.geom.b,
              })
            : circleTangentHoverSolidEdge?.geom.kind === 'circle'
              ? ({
                  kind: 'circle' as const,
                  id: 'hover_solid_edge',
                  center: circleTangentHoverSolidEdge.geom.center,
                  radius: circleTangentHoverSolidEdge.geom.radius,
                })
              : null;
        let fitted: { center: [number, number]; radius: number } | null = null;
        if (circleMode === 'twoTangent' && circleTangentPicks.length >= 2 && cursor) {
          const c1 = resolveTangentPickCurve(sk, circleTangentPicks[0], ctx);
          const c2 = resolveTangentPickCurve(sk, circleTangentPicks[1], ctx);
          if (c1 && c2) {
            const curUv = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
            fitted = fitTwoTangentCircle(
              c1,
              c2,
              [curUv[0], curUv[1]],
              sketchLockLength != null ? Math.abs(sketchLockLength) / 2 : null,
            );
          }
        } else if (circleMode === 'twoTangent' && circleTangentPicks.length === 1 && hoverCurve && cursor) {
          const c1 = resolveTangentPickCurve(sk, circleTangentPicks[0], ctx);
          if (c1) {
            const curUv = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
            const hintUv: [number, number] = [
              (circleTangentPicks[0].uv[0] + curUv[0]) / 2,
              (circleTangentPicks[0].uv[1] + curUv[1]) / 2,
            ];
            fitted = fitTwoTangentCircle(c1, hoverCurve, hintUv, null);
          }
        } else if (circleMode === 'threeTangent' && circleTangentPicks.length === 2 && hoverCurve && cursor) {
          const c1 = resolveTangentPickCurve(sk, circleTangentPicks[0], ctx);
          const c2 = resolveTangentPickCurve(sk, circleTangentPicks[1], ctx);
          if (c1 && c2) {
            const curUv = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
            const hintUv: [number, number] = [
              (circleTangentPicks[0].uv[0] + circleTangentPicks[1].uv[0] + curUv[0]) / 3,
              (circleTangentPicks[0].uv[1] + circleTangentPicks[1].uv[1] + curUv[1]) / 3,
            ];
            fitted = fitThreeTangentCircle(c1, c2, hoverCurve, hintUv);
          }
        }
        if (fitted && fitted.radius >= 1e-4) {
          const poly = circlePolygonPoints(fitted.center, fitted.radius, 48);
          const world = poly.map((uv) => {
            const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [point.x, point.y, point.z] as [number, number, number];
          });
          for (let i = 0; i < world.length; i += 1) {
            addLine([world[i], world[(i + 1) % world.length]], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
          }
        }
      }
    } else if (drawTool === 'circle' && draft.length && cursor && sketchPlane) {
      const uvs = draft.map((p) => toPlaneUv(new THREE.Vector3(...p), sketchPlane, sketchPlacement));
      const b = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
      const fitted = fitCircle(circleMode, uvs, b);
      if (fitted && fitted.radius >= 1e-4) {
        const poly = circlePolygonPoints(fitted.center, fitted.radius, 48);
        const world = poly.map((uv) => {
          const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [point.x, point.y, point.z] as [number, number, number];
        });
        for (let i = 0; i < world.length; i += 1) {
          addLine([world[i], world[(i + 1) % world.length]], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
        }
        if (circleMode === 'center') {
          const centerWorld = fromPlaneUv(fitted.center, sketchPlane, sketchPlacement);
          addLine([[centerWorld.x, centerWorld.y, centerWorld.z], cursor], sketchGuideColor(), SKETCH_GUIDE_WIDTH, true);
        } else if (circleMode === 'twoPoint') {
          addLine([draft[0], cursor], sketchGuideColor(), SKETCH_GUIDE_WIDTH, true);
        }
      } else if (circleMode === 'threePoint' && draft.length === 1) {
        addLine([draft[0], cursor], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
      }
    } else if (drawTool === 'arc' && draft.length && cursor && sketchPlane) {
      if (draft.length === 1) {
        addLine([draft[0], cursor], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
      } else if (draft.length === 2) {
        const uvs = draft.map((p) => toPlaneUv(new THREE.Vector3(...p), sketchPlane, sketchPlacement));
        const b = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
        const peak = arcPeakPoint(uvs[0], uvs[1], b) ?? b;
        const poly = arcPolygonPoints(uvs[0], uvs[1], peak, 48);
        const world = poly.map((uv) => {
          const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [point.x, point.y, point.z] as [number, number, number];
        });
        for (let i = 0; i < world.length - 1; i += 1) {
          addLine([world[i], world[i + 1]], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
        }
        addLine([draft[0], draft[1]], sketchGuideColor(), SKETCH_GUIDE_WIDTH, true);
        const chordMidUv: [number, number] = [(uvs[0][0] + uvs[1][0]) / 2, (uvs[0][1] + uvs[1][1]) / 2];
        const chordMidWorld = fromPlaneUv(chordMidUv, sketchPlane, sketchPlacement);
        const peakWorld = fromPlaneUv(peak, sketchPlane, sketchPlacement);
        addLine(
          [
            [chordMidWorld.x, chordMidWorld.y, chordMidWorld.z],
            [peakWorld.x, peakWorld.y, peakWorld.z],
          ],
          sketchGuideColor(),
          SKETCH_GUIDE_WIDTH,
          true,
        );
      }
    } else if (drawTool === 'ellipse' && draft.length && cursor && sketchPlane) {
      if (draft.length === 1) {
        addLine([draft[0], cursor], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
      } else if (draft.length === 2) {
        const uvs = draft.map((p) => toPlaneUv(new THREE.Vector3(...p), sketchPlane, sketchPlacement));
        const b = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
        const minor = ellipseMinorAt(uvs[0], uvs[1], b);
        const poly = minor > 1e-4 ? ellipsePolygonPoints(uvs[0], uvs[1], minor, 64) : [];
        const world = poly.map((uv) => {
          const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [point.x, point.y, point.z] as [number, number, number];
        });
        for (let i = 0; i < world.length; i += 1) {
          addLine([world[i], world[(i + 1) % world.length]], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
        }
        // The major axis is a guide while the minor radius is still being picked.
        addLine([draft[0], draft[1]], sketchGuideColor(), SKETCH_GUIDE_WIDTH, true);
        const mid: [number, number] = [(uvs[0][0] + uvs[1][0]) / 2, (uvs[0][1] + uvs[1][1]) / 2];
        const midWorld = fromPlaneUv(mid, sketchPlane, sketchPlacement);
        addLine(
          [
            [midWorld.x, midWorld.y, midWorld.z],
            [cursor[0], cursor[1], cursor[2]],
          ],
          sketchGuideColor(),
          SKETCH_GUIDE_WIDTH,
          true,
        );
      }
    } else if (drawTool === 'spline' && draft.length && sketchPlane) {
      const draftUvs = draft.map((p) => toPlaneUv(new THREE.Vector3(...p), sketchPlane, sketchPlacement));
      if (cursor) {
        const curUv = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
        const closeTol = splineCloseTolerance(draftUvs);
        const distToStart = Math.hypot(curUv[0] - draftUvs[0][0], curUv[1] - draftUvs[0][1]);
        const isClosing =
          draftUvs.length >= 3 &&
          (distToStart <= closeTol || (snapKind === 'endpoint' && distToStart <= 0.5));
        const poly = isClosing
          ? sampleSplinePoints(draftUvs, true, 16)
          : sampleSplinePoints([...draftUvs, curUv], false, 16);
        const world = poly.map((uv) => {
          const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [point.x, point.y, point.z] as [number, number, number];
        });
        for (let i = 0; i < world.length - 1; i += 1) {
          addLine([world[i], world[i + 1]], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
        }
        if (isClosing) {
          const ringRadius = Math.max(0.6, closeTol * 0.8);
          const ring = circlePolygonPoints(draftUvs[0], ringRadius, 24).map((uv) => {
            const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [point.x, point.y, point.z] as [number, number, number];
          });
          for (let i = 0; i < ring.length; i += 1) {
            addLine([ring[i], ring[(i + 1) % ring.length]], sketchHighlightColor(), 1.8);
          }
        }
      } else if (draftUvs.length >= 2) {
        const poly = sampleSplinePoints(draftUvs, false, 16);
        const world = poly.map((uv) => {
          const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [point.x, point.y, point.z] as [number, number, number];
        });
        for (let i = 0; i < world.length - 1; i += 1) {
          addLine([world[i], world[i + 1]], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
        }
      }
    } else if (drawTool === 'polygon' && draft.length && cursor && sketchPlane) {
      const a = toPlaneUv(new THREE.Vector3(...draft[0]), sketchPlane, sketchPlacement);
      const b = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
      const radius = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (radius >= 1e-4) {
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const verts = polygonVertices([a[0], a[1]], radius, polygonSides, angle, polygonMode);
        const world = verts.map((uv) => {
          const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [point.x, point.y, point.z] as [number, number, number];
        });
        for (let i = 0; i < world.length; i += 1) {
          addLine([world[i], world[(i + 1) % world.length]], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
        }
        const cirPoly = circlePolygonPoints([a[0], a[1]], radius, 48).map((uv) => {
          const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [point.x, point.y, point.z] as [number, number, number];
        });
        for (let i = 0; i < cirPoly.length; i += 1) {
          addLine([cirPoly[i], cirPoly[(i + 1) % cirPoly.length]], '#d99b52', 1.5, true);
        }
        addLine([draft[0], cursor], sketchGuideColor(), SKETCH_GUIDE_WIDTH, true);
      }
    } else if (drawTool === 'rectangle' && draft.length && cursor && sketchPlane) {
      if (rectMode === 'threePoint') {
        if (draft.length === 1) {
          addLine([draft[0], cursor], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
        } else if (draft.length >= 2) {
          const u0 = toPlaneUv(new THREE.Vector3(...draft[0]), sketchPlane, sketchPlacement);
          const u1 = toPlaneUv(new THREE.Vector3(...draft[1]), sketchPlane, sketchPlacement);
          const u2 = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
          const corners = threePointRectangleCorners(u0, u1, u2);
          if (corners) {
            const world = corners.map((uv) => {
              const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [point.x, point.y, point.z] as [number, number, number];
            });
            for (let i = 0; i < world.length; i += 1) {
              addLine([world[i], world[(i + 1) % world.length]], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
            }
          }
        }
      } else {
        const a = toPlaneUv(new THREE.Vector3(...draft[0]), sketchPlane, sketchPlacement);
        const b = toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement);
        const corners = rectangleCorners(rectMode, a, b);
        if (corners) {
          const world = corners.map((uv) => {
            const point = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [point.x, point.y, point.z] as [number, number, number];
          });
          for (let i = 0; i < world.length; i += 1) {
            addLine([world[i], world[(i + 1) % world.length]], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
          }
        }
      }
    } else if (drawTool === 'line' && lineMode === 'symmetric' && draft.length && cursor) {
      const center = draft[draft.length - 1];
      const opposite: [number, number, number] = [
        2 * center[0] - cursor[0],
        2 * center[1] - cursor[1],
        2 * center[2] - cursor[2],
      ];
      addLine([opposite, cursor], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
    } else if (draft.length && cursor) addLine([draft[draft.length - 1], cursor], draftLineColor, SKETCH_DRAFT_WIDTH, draftDashed);
    if (trimExtendPreview && sketchPlane) {
      const previewColor = '#ef4444';
      const previewWidth = 4;
      const isDashed = false;
      if (trimExtendPreview.kind === 'line') {
        const pa = fromPlaneUv(trimExtendPreview.a, sketchPlane, sketchPlacement);
        const pb = fromPlaneUv(trimExtendPreview.b, sketchPlane, sketchPlacement);
        addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], previewColor, previewWidth, isDashed, true);
      } else if (trimExtendPreview.kind === 'circle') {
        const poly = circlePolygonPoints(trimExtendPreview.center, trimExtendPreview.radius, 48);
        const world = poly.map((uv) => {
          const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [pt.x, pt.y, pt.z] as [number, number, number];
        });
        for (let i = 0; i < world.length; i += 1) {
          addLine([world[i], world[(i + 1) % world.length]], previewColor, previewWidth, isDashed, true);
        }
      } else if (trimExtendPreview.kind === 'polyline') {
        const world = trimExtendPreview.points.map((uv) => {
          const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
          return [pt.x, pt.y, pt.z] as [number, number, number];
        });
        for (let i = 0; i < world.length - 1; i += 1) {
          addLine([world[i], world[i + 1]], previewColor, previewWidth, isDashed, true);
        }
      } else if (trimExtendPreview.kind === 'arc') {
        const { center, radius, startAng, endAng, ccw } = trimExtendPreview;
        let sweep = ccw ? endAng - startAng : startAng - endAng;
        while (sweep < 0) sweep += Math.PI * 2;
        if (sweep < 1e-4) sweep = Math.PI * 2;
        const steps = 36;
        const world: [number, number, number][] = [];
        for (let i = 0; i <= steps; i += 1) {
          const ang = startAng + (ccw ? 1 : -1) * (sweep * (i / steps));
          const pt = fromPlaneUv(
            [center[0] + radius * Math.cos(ang), center[1] + radius * Math.sin(ang)],
            sketchPlane,
            sketchPlacement,
          );
          world.push([pt.x, pt.y, pt.z]);
        }
        for (let i = 0; i < world.length - 1; i += 1) {
          addLine([world[i], world[i + 1]], previewColor, previewWidth, isDashed, true);
        }
      }
    }
    if (
      mirrorActive &&
      sketchPlane &&
      activeSketchId &&
      (mirrorAxisLineId || mirrorSolidAxis) &&
      (mirrorObjectIds.length > 0 || mirrorSolidEdges.length > 0)
    ) {
      const sk = sketchById(document, activeSketchId);
      if (sk) {
        const virt = withVirtualSolidEdges(sk, mirrorSolidEdges, mirrorSolidAxis);
        const effAxisId = mirrorAxisLineId ?? virt.axisId;
        const effObjectIds = [...mirrorObjectIds, ...virt.solidIds];
        const previewShapes = effAxisId
          ? previewMirrorShapes(virt.sketch, effObjectIds, effAxisId, parameterContext(document))
          : [];
        const mirrorColor = '#38bdf8';
        const mirrorWidth = 2.4;
        for (const shape of previewShapes) {
          if (shape.kind === 'line') {
            const pa = fromPlaneUv(shape.a, sketchPlane, sketchPlacement);
            const pb = fromPlaneUv(shape.b, sketchPlane, sketchPlacement);
            addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], mirrorColor, mirrorWidth, false);
          } else if (shape.kind === 'circle') {
            const poly = circlePolygonPoints(shape.center, shape.radius, 48);
            const world = poly.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < world.length; i += 1) {
              addLine([world[i], world[(i + 1) % world.length]], mirrorColor, mirrorWidth, false);
            }
          } else if (shape.kind === 'arc') {
            const poly = arcPolygonFromSolved(
              [shape.center[0], shape.center[1], shape.radius, shape.startAng, shape.endAng],
              48,
            );
            if (!poly) continue;
            const world = poly.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < world.length - 1; i += 1) {
              addLine([world[i], world[i + 1]], mirrorColor, mirrorWidth, false);
            }
          } else if (shape.kind === 'polyline') {
            const world = shape.points.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < world.length - 1; i += 1) {
              addLine([world[i], world[i + 1]], mirrorColor, mirrorWidth, false);
            }
          }
        }
      }
    }
    if (
      sketchMoveActive &&
      sketchPlane &&
      activeSketchId &&
      sketchMoveIds.length > 0 &&
      (Math.abs(sketchMoveTx) > 1e-6 ||
        Math.abs(sketchMoveTy) > 1e-6 ||
        Math.abs(sketchMoveAngle) > 1e-4)
    ) {
      const sk = sketchById(document, activeSketchId);
      if (sk) {
        const preview = computeSketchMovePreview(
          sk,
          sketchMoveIds,
          sketchMovePivot ?? [0, 0],
          sketchMoveTx,
          sketchMoveTy,
          sketchMoveAngle,
          parameterContext(document),
        );
        const moveColor = '#38bdf8';
        const moveWidth = 2.4;
        for (const l of preview.lines) {
          const pa = fromPlaneUv(l.start, sketchPlane, sketchPlacement);
          const pb = fromPlaneUv(l.end, sketchPlane, sketchPlacement);
          addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], moveColor, moveWidth, false);
        }
        for (const c of preview.circles) {
          const poly = circlePolygonPoints(c.center, c.radius, 48);
          const world = poly.map((uv) => {
            const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [pt.x, pt.y, pt.z] as [number, number, number];
          });
          for (let i = 0; i < world.length; i += 1) {
            addLine([world[i], world[(i + 1) % world.length]], moveColor, moveWidth, false);
          }
        }
        for (const a of preview.arcs) {
          const poly = arcPolygonPoints(a.start, a.end, a.mid, 32);
          const world = poly.map((uv) => {
            const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [pt.x, pt.y, pt.z] as [number, number, number];
          });
          for (let i = 0; i < world.length - 1; i += 1) {
            addLine([world[i], world[i + 1]], moveColor, moveWidth, false);
          }
        }
        for (const sp of preview.splines) {
          const sampled = sampleSplinePoints(sp.points, Boolean(sp.closed), 20);
          const world = sampled.map((uv) => {
            const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [pt.x, pt.y, pt.z] as [number, number, number];
          });
          for (let i = 0; i < world.length - 1; i += 1) {
            addLine([world[i], world[i + 1]], moveColor, moveWidth, false);
          }
        }
      }
    }
    const patternAnchorPoints: [number, number][] = [];
    if (patternActive && sketchPlane && activeSketchId) {
      const sk = sketchById(document, activeSketchId);
      if (sk) {
        const ctx = parameterContext(document);
        const hoveredLineId =
          curveHover?.kind === 'line' && curveHover.sketchId === activeSketchId
            ? curveHover.lineId
            : undefined;
        const cursorUv =
          cursor && (patternMode === 'points' || patternMode === 'first')
            ? toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement)
            : null;
        let a1Start = patternAxis1Start?.uv ?? null;
        let a1End = patternAxis1End?.uv ?? null;
        let a2Start = patternAxis2Start?.uv ?? null;
        let a2End = patternAxis2End?.uv ?? null;

        if (patternMode === 'points' && cursorUv) {
          if (patternPick === 'axis1End' && patternAxis1Start && !a1End) {
            const resolved = resolveTwoPickSpan(
              sk,
              patternAxis1Start,
              { uv: cursorUv, lineId: hoveredLineId },
              ctx,
            );
            a1Start = resolved.start;
            a1End = resolved.end;
          } else if (patternPick === 'axis2End' && patternAxis2Start && !a2End) {
            const resolved = resolveTwoPickSpan(
              sk,
              patternAxis2Start,
              { uv: cursorUv, lineId: hoveredLineId },
              ctx,
            );
            a2Start = resolved.start;
            a2End = resolved.end;
          }
        } else if (patternMode === 'first' && cursorUv) {
          // First Point takes the pointer as the copy-2 point, unfitted.
          if (patternPick === 'axis1End' && patternAxis1Start && !a1End) {
            a1End = cursorUv;
          } else if (patternPick === 'axis2End' && patternAxis2Start && !a2End) {
            a2End = cursorUv;
          }
        }

        if (a1Start) patternAnchorPoints.push(a1Start);
        if (a1End) patternAnchorPoints.push(a1End);
        if (a2Start) patternAnchorPoints.push(a2Start);
        if (a2End) patternAnchorPoints.push(a2End);

        if (patternMode === 'points' || patternMode === 'first') {
          if (a1Start && a1End) {
            const pa = fromPlaneUv(a1Start, sketchPlane, sketchPlacement);
            const pb = fromPlaneUv(a1End, sketchPlane, sketchPlacement);
            addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], '#fbbf24', 1.8, true);
          }
          if (a2Start && a2End) {
            const pa = fromPlaneUv(a2Start, sketchPlane, sketchPlacement);
            const pb = fromPlaneUv(a2End, sketchPlane, sketchPlacement);
            addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], '#34d399', 1.8, true);
          }
        }

        if (patternObjectIds.length > 0 || patternSolidEdges.length > 0) {
          const virtPat = withVirtualSolidEdges(sk, patternSolidEdges);
          const effPatIds = [...patternObjectIds, ...virtPat.solidIds];
          const d1 = parseSketchLength(patternDist1, 0);
          const d2 = parseSketchLength(patternDist2, 0);
          const dirs = activePatternDistanceDirs(patternEditDirs, patternAxisSwap);
          const { preview, origin } = computePatternRectPreview(
            virtPat.sketch,
            effPatIds,
            {
              mode: patternMode,
              count1: patternCount1,
              distance1: d1,
              dir1: dirs.dir1,
              count2:
                (patternMode === 'points' || patternMode === 'first') &&
                patternPick === 'axis2End' &&
                a2Start &&
                a2End
                  ? Math.max(2, patternCount2)
                  : patternCount2,
              distance2: d2,
              dir2: dirs.dir2,
              stepType: patternStepType,
              axis1Start: a1Start,
              axis1End: a1End,
              axis2Start: a2Start,
              axis2End: a2End,
            },
            ctx,
          );
          if (patternMode === 'distance') {
            const off1: [number, number] = [d1 * dirs.dir1[0], d1 * dirs.dir1[1]];
            const off2: [number, number] = [d2 * dirs.dir2[0], d2 * dirs.dir2[1]];
            if (Math.abs(d1) > 1e-4) {
              const pa = fromPlaneUv(origin, sketchPlane, sketchPlacement);
              const pb = fromPlaneUv(
                [origin[0] + off1[0], origin[1] + off1[1]],
                sketchPlane,
                sketchPlacement,
              );
              addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], '#ffd54f', 1.5, true);
            }
            if (Math.abs(d2) > 1e-4) {
              const pa = fromPlaneUv(origin, sketchPlane, sketchPlacement);
              const pb = fromPlaneUv(
                [origin[0] + off2[0], origin[1] + off2[1]],
                sketchPlane,
                sketchPlacement,
              );
              addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], '#ffd54f', 1.5, true);
            }
          }
          const filleted = sk.cornerRelations?.length
            ? previewFilletedPatternCopies(
                sk,
                {
                  id: editingPatternId ?? 'preview',
                  kind: 'rect',
                  sourceIds: originalSourceIds(sk, patternObjectIds),
                  ...computePatternAxisOffsets(
                    sk,
                    patternObjectIds,
                    {
                      mode: patternMode,
                      count1: patternCount1,
                      distance1: d1,
                      dir1: dirs.dir1,
                      count2: patternCount2,
                      distance2: d2,
                      dir2: dirs.dir2,
                      stepType: patternStepType,
                      axis1Start: a1Start,
                      axis1End: a1End,
                      axis2Start: a2Start,
                      axis2End: a2End,
                    },
                    ctx,
                  ).axes,
                },
                ctx,
              )
            : null;
          const copyPreview = filleted?.edited ?? preview;
          const patColor = '#38bdf8';
          const patWidth = 2.4;
          for (const l of copyPreview.lines) {
            const pa = fromPlaneUv(l.start, sketchPlane, sketchPlacement);
            const pb = fromPlaneUv(l.end, sketchPlane, sketchPlacement);
            addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], patColor, patWidth, Boolean(l.construction));
          }
          for (const c of copyPreview.circles) {
            const poly = circlePolygonPoints(c.center, c.radius, 48);
            const world = poly.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < world.length; i += 1) {
              addLine([world[i], world[(i + 1) % world.length]], patColor, patWidth, Boolean(c.construction));
            }
          }
          for (const a of copyPreview.arcs) {
            const poly = arcPolygonPoints(a.start, a.end, a.mid, 32);
            const world = poly.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < world.length - 1; i += 1) {
              addLine([world[i], world[i + 1]], patColor, patWidth, Boolean(a.construction));
            }
          }
          for (const sp of copyPreview.splines) {
            const sampled = sampleSplinePoints(sp.points, Boolean(sp.closed), 20);
            const world = sampled.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < world.length - 1; i += 1) {
              addLine([world[i], world[i + 1]], patColor, patWidth, Boolean(sp.construction));
            }
          }
          for (const text of copyPreview.texts ?? []) {
            for (const loop of text.contours) {
              if (loop.length < 2) continue;
              const world = loop.map((uv) => {
                const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
                return [pt.x, pt.y, pt.z] as [number, number, number];
              });
              for (let i = 0; i < world.length - 1; i += 1) {
                addLine([world[i], world[i + 1]], patColor, patWidth, Boolean(text.construction));
              }
              if (world.length > 2) {
                addLine([world[world.length - 1], world[0]], patColor, patWidth, Boolean(text.construction));
              }
            }
          }
          if (editingPatternId) {
            const stored = sk.patterns?.find((item) => item.id === editingPatternId);
            if (stored?.kind === 'rect') {
              const frame = computePatternAxisOffsets(
                sk,
                patternObjectIds,
                {
                  mode: patternMode,
                  count1: patternCount1,
                  distance1: d1,
                  dir1: dirs.dir1,
                  count2: patternCount2,
                  distance2: d2,
                  dir2: dirs.dir2,
                  stepType: patternStepType,
                  axis1Start: a1Start,
                  axis1End: a1End,
                  axis2Start: a2Start,
                  axis2End: a2End,
                },
                ctx,
              );
              drawUvPreview(
                filleted?.later ??
                  previewLaterPatternCopies(
                  sk,
                  {
                    ...stored,
                    sourceIds: originalSourceIds(sk, patternObjectIds),
                    count1: frame.axes.count1,
                    spacing1: frame.axes.spacing1,
                    dir1: frame.axes.dir1,
                    count2: frame.axes.count2,
                    spacing2: frame.axes.spacing2,
                    dir2: frame.axes.dir2,
                    rectMode: patternMode === 'points' ? 'points' : undefined,
                    axis1Start: patternMode === 'points' && a1Start && a1End ? a1Start : undefined,
                    axis1End: patternMode === 'points' && a1Start && a1End ? a1End : undefined,
                    axis2Start: patternMode === 'points' && a2Start && a2End ? a2Start : undefined,
                    axis2End: patternMode === 'points' && a2Start && a2End ? a2End : undefined,
                  },
                  ctx,
                ),
                sketchCurveColor(),
                SKETCH_CURVE_WIDTH,
              );
            }
          }
        }
      }
    }
    if (patternCircActive && sketchPlane && activeSketchId) {
      const sk = sketchById(document, activeSketchId);
      if (sk) {
        const ctx = parameterContext(document);
        const liveCenterUv =
          patternCircCenter ??
          (patternCircPick === 'center' && cursor
            ? toPlaneUv(new THREE.Vector3(...cursor), sketchPlane, sketchPlacement)
            : null);
        if (liveCenterUv) {
          patternAnchorPoints.push(liveCenterUv);
        }
        if ((patternCircObjectIds.length > 0 || patternCircSolidEdges.length > 0) && liveCenterUv) {
          const virtCirc = withVirtualSolidEdges(sk, patternCircSolidEdges);
          const effCircIds = [...patternCircObjectIds, ...virtCirc.solidIds];
          const angleNum = Number(patternCircAngle);
          const angleDegVal = Number.isFinite(angleNum) ? angleNum : 180;
          const { preview, selectionOrigin } = computePatternCircPreview(
            virtCirc.sketch,
            effCircIds,
            {
              center: liveCenterUv,
              count: patternCircCount,
              type: patternCircType,
              angle: angleDegVal,
              flip: patternCircFlip,
            },
            ctx,
          );
          const refRadius = Math.hypot(
            selectionOrigin[0] - liveCenterUv[0],
            selectionOrigin[1] - liveCenterUv[1],
          );
          if (refRadius > 1e-3) {
            const refCircle = circlePolygonPoints(liveCenterUv, refRadius, 64);
            const worldRef = refCircle.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < worldRef.length; i += 1) {
              addLine([worldRef[i], worldRef[(i + 1) % worldRef.length]], '#fbbf24', 1.4, true);
            }
          }
          const filleted = sk.cornerRelations?.length && liveCenterUv
            ? previewFilletedPatternCopies(
                sk,
                {
                  id: editingPatternId ?? 'preview',
                  kind: 'circ',
                  sourceIds: originalSourceIds(sk, patternCircObjectIds),
                  center: liveCenterUv,
                  count: patternCircCount,
                  circType: patternCircType,
                  angle: angleDegVal,
                  flip: patternCircFlip,
                },
                ctx,
              )
            : null;
          const copyPreview = filleted?.edited ?? preview;
          const patColor = '#38bdf8';
          const patWidth = 2.4;
          for (const l of copyPreview.lines) {
            const pa = fromPlaneUv(l.start, sketchPlane, sketchPlacement);
            const pb = fromPlaneUv(l.end, sketchPlane, sketchPlacement);
            addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], patColor, patWidth, Boolean(l.construction));
          }
          for (const c of copyPreview.circles) {
            const poly = circlePolygonPoints(c.center, c.radius, 48);
            const world = poly.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < world.length; i += 1) {
              addLine([world[i], world[(i + 1) % world.length]], patColor, patWidth, Boolean(c.construction));
            }
          }
          for (const a of copyPreview.arcs) {
            const poly = arcPolygonPoints(a.start, a.end, a.mid, 32);
            const world = poly.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < world.length - 1; i += 1) {
              addLine([world[i], world[i + 1]], patColor, patWidth, Boolean(a.construction));
            }
          }
          for (const sp of copyPreview.splines) {
            const sampled = sampleSplinePoints(sp.points, Boolean(sp.closed), 20);
            const world = sampled.map((uv) => {
              const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
              return [pt.x, pt.y, pt.z] as [number, number, number];
            });
            for (let i = 0; i < world.length - 1; i += 1) {
              addLine([world[i], world[i + 1]], patColor, patWidth, Boolean(sp.construction));
            }
          }
          for (const text of copyPreview.texts ?? []) {
            for (const loop of text.contours) {
              if (loop.length < 2) continue;
              const world = loop.map((uv) => {
                const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
                return [pt.x, pt.y, pt.z] as [number, number, number];
              });
              for (let i = 0; i < world.length - 1; i += 1) {
                addLine([world[i], world[i + 1]], patColor, patWidth, Boolean(text.construction));
              }
              if (world.length > 2) {
                addLine([world[world.length - 1], world[0]], patColor, patWidth, Boolean(text.construction));
              }
            }
          }
          if (editingPatternId) {
            const stored = sk.patterns?.find((item) => item.id === editingPatternId);
            if (stored?.kind === 'circ') {
              drawUvPreview(
                filleted?.later ??
                  previewLaterPatternCopies(
                  sk,
                  {
                    ...stored,
                    sourceIds: originalSourceIds(sk, patternCircObjectIds),
                    center: liveCenterUv,
                    count: patternCircCount,
                    circType: patternCircType,
                    angle: angleDegVal,
                    flip: patternCircFlip,
                  },
                  ctx,
                ),
                sketchCurveColor(),
                SKETCH_CURVE_WIDTH,
              );
            }
          }
        }
      }
    }
    if (skPatPathActive && sketchPlane && activeSketchId) {
      const sk = sketchById(document, activeSketchId);
      if (sk) {
        const ctx = parameterContext(document);
        const drawPath2d = (pts: [number, number][], closed: boolean, color: string, width: number) => {
          if (pts.length < 2) return;
          const world = pts.map((uv) => {
            const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [pt.x, pt.y, pt.z] as [number, number, number];
          });
          for (let i = 0; i < world.length - 1; i += 1) {
            addLine([world[i]!, world[i + 1]!], color, width, false);
          }
          if (closed && world.length > 2) {
            addLine([world[world.length - 1]!, world[0]!], color, width, false);
          }
        };
        if (skPatPathHoveredPath && skPatPathHoveredPath.points.length >= 2) {
          drawPath2d(skPatPathHoveredPath.points, Boolean(skPatPathHoveredPath.closed), '#7dd3fc', 2.0);
        }
        if (skPatPathPath && skPatPathPath.points.length >= 2) {
          drawPath2d(skPatPathPath.points, Boolean(skPatPathPath.closed), '#fbbf24', 2.2);
          if (skPatPathObjectIds.length > 0 || skPatPathSolidEdges.length > 0) {
            const virtPath = withVirtualSolidEdges(sk, skPatPathSolidEdges);
            const effPathIds = [...skPatPathObjectIds, ...virtPath.solidIds];
            const countNum = Math.max(1, Math.min(100, Math.round(Number(skPatPathCount) || 4)));
            let distMm = 0;
            try {
              distMm = userLengthMm(skPatPathDistance || '0', ctx);
            } catch {
              distMm = Number(skPatPathDistance) || 0;
            }
            const copyPreview = previewSketchPatternPath(
              virtPath.sketch,
              effPathIds,
              {
                path: skPatPathPath,
                count: countNum,
                distance: distMm,
                spacingType: skPatPathSpacing,
                directionType: skPatPathDirection,
                orientation: skPatPathOrientation,
                startPoint: skPatPathStartPoint,
                flip: skPatPathFlip,
              },
              ctx,
            );
            const patColor = '#38bdf8';
            const patWidth = 2.4;
            for (const l of copyPreview.lines) {
              const pa = fromPlaneUv(l.start, sketchPlane, sketchPlacement);
              const pb = fromPlaneUv(l.end, sketchPlane, sketchPlacement);
              addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], patColor, patWidth, Boolean(l.construction));
            }
            for (const c of copyPreview.circles) {
              const poly = circlePolygonPoints(c.center, c.radius, 48);
              const world = poly.map((uv) => {
                const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
                return [pt.x, pt.y, pt.z] as [number, number, number];
              });
              for (let i = 0; i < world.length; i += 1) {
                addLine([world[i]!, world[(i + 1) % world.length]!], patColor, patWidth, Boolean(c.construction));
              }
            }
            for (const a of copyPreview.arcs) {
              const poly = arcPolygonPoints(a.start, a.end, a.mid, 32);
              const world = poly.map((uv) => {
                const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
                return [pt.x, pt.y, pt.z] as [number, number, number];
              });
              for (let i = 0; i < world.length - 1; i += 1) {
                addLine([world[i]!, world[i + 1]!], patColor, patWidth, Boolean(a.construction));
              }
            }
            for (const sp of copyPreview.splines) {
              const sampled = sampleSplinePoints(sp.points, Boolean(sp.closed), 20);
              const world = sampled.map((uv) => {
                const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
                return [pt.x, pt.y, pt.z] as [number, number, number];
              });
              for (let i = 0; i < world.length - 1; i += 1) {
                addLine([world[i]!, world[i + 1]!], patColor, patWidth, Boolean(sp.construction));
              }
            }
          }
        }
      }
    }
    if (sketchPlane && activeSketchId && !patternCircActive) {
      const sk = sketchById(document, activeSketchId);
      if (sk) {
        const selectedIds = curveSelected.flatMap((item) =>
          item.kind === 'line' && item.sketchId === activeSketchId ? [item.lineId] : [],
        );
        for (const pattern of sk.patterns ?? []) {
          if (pattern.kind !== 'circ') continue;
          const members = patternMemberIds(sk, pattern);
          if (members.length === 0 || members.length !== selectedIds.length) continue;
          if (!members.every((id) => selectedIds.includes(id))) continue;
          const outline = circularPatternOutline(sk, pattern);
          if (!outline || outline.radius <= 1e-3) continue;
          const ring = circlePolygonPoints(outline.center, outline.radius, 64);
          const world = ring.map((uv) => {
            const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [pt.x, pt.y, pt.z] as [number, number, number];
          });
          for (let i = 0; i < world.length; i += 1) {
            addLine([world[i], world[(i + 1) % world.length]], sketchHighlightColor(), SKETCH_HIGHLIGHT_WIDTH, false);
          }
          patternAnchorPoints.push(outline.center);
        }
      }
    }
    if (offsetActive && sketchPlane && activeSketchId) {
      const sk = sketchById(document, activeSketchId);
      if (sk) {
        const drawOutlineHighlight = (index: number, color: string) => {
          const loop = sk.outline?.[index];
          if (!loop || loop.length < 3) return;
          const world = loop.map((uv) => {
            const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [pt.x, pt.y, pt.z] as [number, number, number];
          });
          for (let i = 0; i < world.length; i += 1) {
            addLine([world[i], world[(i + 1) % world.length]], color, SKETCH_HIGHLIGHT_WIDTH, false);
          }
        };
        if (offsetHovered?.kind === 'outline' && !(offsetTarget?.kind === 'outline' && offsetTarget.index === offsetHovered.index)) {
          drawOutlineHighlight(offsetHovered.index, '#93c5fd');
        }
        if (offsetTarget?.kind === 'outline') {
          drawOutlineHighlight(offsetTarget.index, sketchHighlightColor());
        }
        if (offsetTarget) {
          const ctx = parameterContext(document);
          const parseDist = (raw: string) => {
            try {
              return lengthMm(raw || '0', ctx);
            } catch {
              const n = Number(raw);
              return Number.isFinite(n) ? n : 0;
            }
          };
          const signedDist = parseDist(offsetDistance);
          const signedDist2 = offsetMode === 'twoSides' ? parseDist(offsetDistance2) : signedDist;
          const res = computeOffsetForMode(sk, offsetTarget, offsetMode, signedDist, signedDist2, ctx);
          const offsetColor = '#38bdf8';
          const offsetWidth = 2.4;
          if (res) {
            const copyPreview =
              offsetTarget.kind === 'curves'
                ? previewOffsetOnPatternCopies(sk, offsetTarget.ids, res.preview)
                : [];
            for (const shape of [...res.preview, ...copyPreview]) {
              if (shape.kind === 'line') {
                const pa = fromPlaneUv(shape.a, sketchPlane, sketchPlacement);
                const pb = fromPlaneUv(shape.b, sketchPlane, sketchPlacement);
                addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], offsetColor, offsetWidth, false);
              } else if (shape.kind === 'circle') {
                const poly = circlePolygonPoints(shape.center, shape.radius, 48);
                const world = poly.map((uv: [number, number]) => {
                  const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
                  return [pt.x, pt.y, pt.z] as [number, number, number];
                });
                for (let i = 0; i < world.length; i += 1) {
                  addLine([world[i], world[(i + 1) % world.length]], offsetColor, offsetWidth, false);
                }
              } else if (shape.kind === 'polyline') {
                const world = shape.points.map((uv: [number, number]) => {
                  const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
                  return [pt.x, pt.y, pt.z] as [number, number, number];
                });
                for (let i = 0; i < world.length - 1; i += 1) {
                  addLine([world[i], world[i + 1]], offsetColor, offsetWidth, false);
                }
              }
            }
          }
          const frame = computeOffsetFrame(sk, offsetTarget, ctx, offsetAnchorUv);
          if (frame) {
            const pa = fromPlaneUv(frame.origin, sketchPlane, sketchPlacement);
            if (Math.abs(signedDist) > 1e-4) {
              const pb = fromPlaneUv(
                [frame.origin[0] + frame.axis[0] * signedDist, frame.origin[1] + frame.axis[1] * signedDist],
                sketchPlane,
                sketchPlacement,
              );
              addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], '#ffd54f', 1.5, true);
            }
            if (offsetMode === 'symmetric' && Math.abs(signedDist) > 1e-4) {
              const pb2 = fromPlaneUv(
                [frame.origin[0] - frame.axis[0] * signedDist, frame.origin[1] - frame.axis[1] * signedDist],
                sketchPlane,
                sketchPlacement,
              );
              addLine([[pa.x, pa.y, pa.z], [pb2.x, pb2.y, pb2.z]], '#ffd54f', 1.5, true);
            } else if (offsetMode === 'twoSides' && Math.abs(signedDist2) > 1e-4) {
              const pb2 = fromPlaneUv(
                [frame.origin[0] - frame.axis[0] * signedDist2, frame.origin[1] - frame.axis[1] * signedDist2],
                sketchPlane,
                sketchPlacement,
              );
              addLine([[pa.x, pa.y, pa.z], [pb2.x, pb2.y, pb2.z]], '#ffd54f', 1.5, true);
            }
          }
        }
      }
    }
    if (cornerToolActive && sketchPlane && cornerPreview) {
      const previewColor = '#38bdf8';
      const previewWidth = 2.4;
      for (const shape of cornerPreview.shapes) {
        const col = shape.invalid ? '#ef4444' : previewColor;
        if (shape.kind === 'line') {
          const pa = fromPlaneUv(shape.a, sketchPlane, sketchPlacement);
          const pb = fromPlaneUv(shape.b, sketchPlane, sketchPlacement);
          addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], col, previewWidth, false);
        } else {
          const world = shape.points.map((uv) => {
            const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [pt.x, pt.y, pt.z] as [number, number, number];
          });
          for (let i = 0; i < world.length - 1; i += 1) {
            addLine([world[i], world[i + 1]], col, previewWidth, false);
          }
        }
      }
      for (const [ua, ub] of cornerPreview.guides) {
        const pa = fromPlaneUv(ua, sketchPlane, sketchPlacement);
        const pb = fromPlaneUv(ub, sketchPlane, sketchPlacement);
        addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], '#ffd54f', 1.5, true);
      }
      for (const [ua, ub] of cornerPreview.trimmedEndSegments) {
        const pa = fromPlaneUv(ua, sketchPlane, sketchPlacement);
        const pb = fromPlaneUv(ub, sketchPlane, sketchPlacement);
        addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], '#ef4444', 1.8, true);
      }
    }
    if (cornerToolActive && sketchPlane && cornerHoverPreview) {
      const hoverColor = '#7dd3fc';
      for (const shape of cornerHoverPreview.shapes) {
        if (shape.invalid) continue;
        if (shape.kind === 'line') {
          const pa = fromPlaneUv(shape.a, sketchPlane, sketchPlacement);
          const pb = fromPlaneUv(shape.b, sketchPlane, sketchPlacement);
          addLine([[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z]], hoverColor, 2.0, true);
        } else {
          const world = shape.points.map((uv) => {
            const pt = fromPlaneUv(uv, sketchPlane, sketchPlacement);
            return [pt.x, pt.y, pt.z] as [number, number, number];
          });
          for (let i = 0; i < world.length - 1; i += 1) {
            addLine([world[i], world[i + 1]], hoverColor, 2.0, true);
          }
        }
      }
    }
    const snapHighlightColor = sketchSnapHighlightColor();
    for (const target of snapTargets) {
      if (target.kind === 'line') {
        addLine([target.a, target.b], snapHighlightColor, SKETCH_CURVE_WIDTH, false, true);
      } else if (target.kind === 'polyline' && target.points.length >= 2) {
        addLine(target.points, snapHighlightColor, SKETCH_CURVE_WIDTH, false, true);
      }
    }
    if (moveActive && moveSnapIndicator?.edge && moveSnapIndicator.edge.length >= 6) {
      const pts: [number, number, number][] = [];
      for (let i = 0; i + 2 < moveSnapIndicator.edge.length; i += 3) {
        pts.push([
          moveSnapIndicator.edge[i],
          moveSnapIndicator.edge[i + 1],
          moveSnapIndicator.edge[i + 2],
        ]);
      }
      if (pts.length >= 2) addLine(pts, snapHighlightColor, 2.25, false, true);
    }
    for (const guide of guides) addLine(guide, sketchGuideColor(), SKETCH_GUIDE_WIDTH, true);
    const extraVertices: THREE.Vector3[] = [];
    if (!extrudeActive && !revolveActive && !filletPreviewUp && !chamferPreviewUp) {
      for (const point of draft) extraVertices.push(new THREE.Vector3(...point));
      if (sketchPlane) {
        for (const uv of patternAnchorPoints) {
          extraVertices.push(fromPlaneUv(uv, sketchPlane, sketchPlacement));
        }
      }
    }
    const pointDisplayUv = (
      sk: NonNullable<ReturnType<typeof sketchById>>,
      pointId: string,
    ): [number, number] | null => {
      const ent = sk.entities[pointId];
      if (ent?.kind === 'point' && ent.ownerId) {
        const owner = sk.entities[ent.ownerId];
        if (owner?.kind === 'arc' && owner.center === pointId) {
          const arcSolved = sk.solved[owner.id];
          if (arcSolved) {
            const mid = arcRadiusHandleUv(arcSolved);
            if (mid) return mid;
          }
        }
      }
      const s = sk.solved[pointId];
      if (s && s.length >= 2) return [s[0], s[1]];
      if (ent?.kind === 'point') return [ent.x, ent.y];
      if (pointId === ORIGIN_POINT_ID) return [0, 0];
      return null;
    };

    let hoveredPointWorld: THREE.Vector3 | null = null;

    // Tangent handle bars + two end grab points for currently selected splines.
    if (sketchMode !== 'draw' && sketchMode !== 'pick-plane') {
      const selectedSplineKeys = new Set<string>();
      for (const c of curveSelected) {
        if (c.kind === 'line') selectedSplineKeys.add(`${c.sketchId}|${c.lineId}`);
      }
      if (selectedSplinePoint) {
        selectedSplineKeys.add(`${selectedSplinePoint.sketchId}|${selectedSplinePoint.splineId}`);
      }
      if (splineHandleDragRef.current) {
        selectedSplineKeys.add(`${splineHandleDragRef.current.sketchId}|${splineHandleDragRef.current.splineId}`);
      }
      if (selectedSplineKeys.size > 0) {
        const seenIds = new Set<string>();
        for (const key of selectedSplineKeys) {
          const sep = key.indexOf('|');
          if (sep <= 0) continue;
          const skId = key.slice(0, sep);
          const spId = key.slice(sep + 1);
          if (seenIds.has(key)) continue;
          seenIds.add(key);
          const sk = sketchById(document, skId);
          const spline = sk?.splines.find((s) => s.id === spId);
          if (!sk || !spline || spline.points.length < 2) continue;
          const spEnt = sk.entities[spline.id];
          const ptIds =
            spEnt?.kind === 'spline'
              ? spEnt.ptIds
              : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
          const solvedPts: [number, number][] = spline.points.map((pt, i) => {
            const pid = ptIds[i];
            const s = pid ? sk.solved[pid] : undefined;
            return s && s.length >= 2 ? [s[0], s[1]] : [pt[0], pt[1]];
          });
          for (let i = 0; i < solvedPts.length; i += 1) {
            const ends = splineHandleEnds(solvedPts, i, Boolean(spline.closed), spline.handles);
            const minusW = fromPlaneUv(ends.minus, sk.plane, sk.placement);
            const plusW = fromPlaneUv(ends.plus, sk.plane, sk.placement);
            const isDragged =
              splineHandleDragRef.current?.sketchId === sk.id &&
              splineHandleDragRef.current?.splineId === spline.id &&
              splineHandleDragRef.current?.index === i;
            const isHovered =
              hoveredSplineHandle?.sketchId === sk.id &&
              hoveredSplineHandle?.splineId === spline.id &&
              hoveredSplineHandle?.index === i;
            const isHot = isDragged || isHovered;
            const barColor = isHot ? '#34d399' : ends.active ? '#22c55e' : '#86efac';
            const barWidth = isHot ? 2.4 : ends.active ? 1.8 : 1.3;
            addLine(
              [
                [minusW.x, minusW.y, minusW.z],
                [plusW.x, plusW.y, plusW.z],
              ],
              barColor,
              barWidth,
              !ends.active && !isHot,
              true,
            );
            extraVertices.push(minusW, plusW);
            if (isHovered && hoveredSplineHandle) {
              hoveredPointWorld = hoveredSplineHandle.end === 'plus' ? plusW : minusW;
            } else if (isDragged && splineHandleDragRef.current) {
              hoveredPointWorld = splineHandleDragRef.current.end === 'plus' ? plusW : minusW;
            }
          }
        }
      }
    }

    if (hoveredPointWorld) {
      // Keep hovered spline tangent handle highlighted.
    } else if (patternCircCenterHover && sketchPlane) {
      hoveredPointWorld = fromPlaneUv(patternCircCenterHover, sketchPlane, sketchPlacement);
    } else if (hoveredPoint) {
      const hSk = sketchById(document, hoveredPoint.sketchId);
      if (hSk) {
        const uv = pointDisplayUv(hSk, hoveredPoint.pointId);
        if (uv) hoveredPointWorld = fromPlaneUv(uv, hSk.plane, hSk.placement);
      }
    } else if (cornerToolActive && cornerHover?.kind === 'node' && sketchPlane) {
      hoveredPointWorld = fromPlaneUv(cornerHover.pointUv, sketchPlane, sketchPlacement);
    }
    let selectedPointWorld: THREE.Vector3 | null = null;
    if (pluginToolActive && pluginToolValues.anchor === 'point' && pluginToolValues.point && typeof pluginToolValues.point === 'object' && 'point' in (pluginToolValues.point as Record<string, unknown>)) {
      const pt = (pluginToolValues.point as { point: [number, number, number] }).point;
      selectedPointWorld = new THREE.Vector3(...pt);
      extraVertices.push(selectedPointWorld);
    } else if (pluginToolActive && pluginToolValues.anchor === 'origin') {
      selectedPointWorld = new THREE.Vector3(0, 0, 0);
      extraVertices.push(selectedPointWorld);
    } else if (selectedSplinePoint) {
      const sSk = sketchById(document, selectedSplinePoint.sketchId);
      if (sSk) {
        const s = sSk.solved[selectedSplinePoint.pointId];
        const ent = sSk.entities[selectedSplinePoint.pointId];
        const uv: [number, number] | null =
          s && s.length >= 2 ? [s[0], s[1]] : ent?.kind === 'point' ? [ent.x, ent.y] : null;
        if (uv) selectedPointWorld = fromPlaneUv(uv, sSk.plane, sSk.placement);
      }
    }
    const displayVertices =
      extraVertices.length > 0
        ? uniquePoints([...committedVerticesRef.current, ...extraVertices])
        : committedVerticesRef.current;
    nodesRef.current?.sync(displayVertices, hoveredPointWorld, selectedPointWorld);
    markSceneDirtyRef.current?.();
  }, [inkLines, curveHover, curveSelected, draft, cursor, snapKind, guides, snapTargets, moveActive, moveSnapIndicator, trimExtendPreview, coverSolid, sketchMode, drawTool, lineMode, rectMode, drawConstruction, circleMode, circleTangentPicks, circleTangentHoverCurveId, circleTangentHoverSolidEdge, sketchLockLength, polygonMode, polygonSides, sketchPlane, sketchPlacement, activeSketchId, mirrorObjectIds, mirrorSolidEdges, mirrorAxisLineId, mirrorSolidAxis, offsetTarget, offsetAnchorUv, offsetHovered, offsetMode, offsetDistance, offsetDistance2, sketchMoveIds, sketchMovePivot, sketchMoveTx, sketchMoveTy, sketchMoveAngle, patternActive, patternObjectIds, patternSolidEdges, patternMode, patternAxisSwap, patternEditDirs, patternStepType, patternPick, patternCount1, patternDist1, patternCount2, patternDist2, patternAxis1Start, patternAxis1End, patternAxis2Start, patternAxis2End, patternCircActive, patternCircObjectIds, patternCircSolidEdges, patternCircCenter, patternCircCount, patternCircType, patternCircAngle, patternCircFlip, patternCircPick, patternCircCenterHover, skPatPathActive, skPatPathObjectIds, skPatPathSolidEdges, skPatPathPath, skPatPathHoveredPath, skPatPathCount, skPatPathDistance, skPatPathSpacing, skPatPathDirection, skPatPathOrientation, skPatPathStartPoint, skPatPathFlip, editingPatternId, cornerToolActive, cornerPreview, cornerHoverPreview, cornerHover, extrudeActive, revolveActive, filletPreviewUp, chamferPreviewUp, pluginToolActive, pluginHoverPoint, pluginToolValues, hoveredPoint, hoveredSplineHandle, selectedSplinePoint, document, themeMode, themeOverrides, fullyConstrainedSketches]);

  useEffect(() => {
    const hideActiveCutMouth =
      extrudeActive &&
      extrudeOperation === 'cut' &&
      extrudeDistance.trim().length > 0 &&
      extrudeDistance.trim() !== '0';
    let visibleLoops =
      editingSvgLineSet && assetPlaceSketchId
        ? loops.filter(
            (loop) =>
              !(loop.sketchId === assetPlaceSketchId && loop.lineIds.some((id) => editingSvgLineSet.has(id))),
          )
        : loops;
    if (liveTextId && liveTextSketchId) {
      const prefix = `text:${liveTextSketchId}:${liveTextId}:`;
      visibleLoops = visibleLoops.filter((loop) => !loop.key.startsWith(prefix));
    }
    if (hideActiveCutMouth && loopSelected.length > 0) {
      const selSet = new Set(loopSelected);
      visibleLoops = visibleLoops.filter((loop) => !selSet.has(loop.key));
    }
    syncLoopFills(profileRef.current, visibleLoops, loopHover, loopSelected, coverSolid);
  }, [loops, editingSvgLineSet, assetPlaceSketchId, liveTextId, liveTextSketchId, loopHover, loopSelected, coverSolid, extrudeActive, extrudeOperation, extrudeDistance]);

  useEffect(() => {
    const curves: { item: CurveRef; points: THREE.Vector3[]; box: THREE.Box3 }[] = [];
    for (const stroke of inkLines) {
      const points = stroke.points.map((point) => new THREE.Vector3(...point));
      curves.push({
        item: { kind: 'line', sketchId: stroke.featureId, lineId: stroke.lineId },
        points,
        box: new THREE.Box3().setFromPoints(points),
      });
    }
    for (const solid of solids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;
      for (const edge of solid.edges) {
        if (!drawnModelEdge(edge)) continue;
        const points: THREE.Vector3[] = [];
        for (let i = 0; i + 2 < edge.points.length; i += 3) {
          points.push(new THREE.Vector3(edge.points[i], edge.points[i + 1], edge.points[i + 2]));
        }
        if (points.length >= 2) {
          curves.push({
            item: { kind: 'edge', bodyId: solid.bodyId, edgeName: edge.edgeName },
            points,
            box: new THREE.Box3().setFromPoints(points),
          });
        }
      }
    }
    curvesRef.current = curves;
  }, [inkLines, solids, document.bodies]);

  // Static mega-batched edge wireframes for large assemblies: 1–2 lightweight THREE.LineSegments
  // draw calls built ONCE when solids/visibility/theme change — NEVER rebuilt on mouse hover!
  useEffect(() => {
    const group = megaEdgeRef.current;
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      disposeThreeObject(child, deferredMaterialDisposeRef.current);
    }
    if (!isMegaAssembly) return;

    const splitSet = megaMoveSplitKey ? new Set(megaMoveSplitKey.split(',')) : null;
    const staticPolys: Float32Array[] = [];
    const movingPolys: Float32Array[] = [];
    const staticBodyIds = new Set<string>();
    const movingBodyIds = new Set<string>();

    for (const solid of displaySolids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;
      const isMoving = Boolean(splitSet?.has(solid.bodyId));
      const targetPolys = isMoving ? movingPolys : staticPolys;
      const targetIds = isMoving ? movingBodyIds : staticBodyIds;
      targetIds.add(solid.bodyId);
      for (let i = 0; i < solid.edges.length; i += 1) {
        const edge = solid.edges[i]!;
        if (!drawnModelEdge(edge) || edge.points.length < 6) continue;
        targetPolys.push(edge.points);
      }
    }

    const edgeStyle = modelEdgeStyle({ through: false, hot: false });
    const edgeColor = themeColor('solid-edge');
    const addEdgeBucket = (polys: Float32Array[], bodyIds: Set<string>) => {
      if (polys.length === 0) return;
      const { segments, segmentCount } = packEdgePolylinesToSegments(polys);
      if (segmentCount === 0) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(segments, 3));
      const mat = new THREE.LineBasicMaterial({
        color: edgeColor,
        depthTest: edgeStyle.depthTest,
        depthWrite: false,
        transparent: edgeStyle.opacity < 1,
        opacity: edgeStyle.opacity,
        toneMapped: false,
      });
      const lines = new THREE.LineSegments(geo, mat);
      guardModelRaycast(lines);
      lines.userData = {
        bodyId: bodyIds.values().next().value,
        bodyIds,
        batchedEdges: true,
        megaBatchedAssembly: true,
      };
      lines.frustumCulled = false;
      lines.renderOrder = edgeStyle.renderOrder;
      group.add(lines);
    };

    addEdgeBucket(staticPolys, staticBodyIds);
    addEdgeBucket(movingPolys, movingBodyIds);
    applyClippingToObject(group, clipPlanesRef.current);
    applyMoveTransformRef.current();
  }, [displaySolids, bodyVisibilityKey, isMegaAssembly, megaMoveSplitKey, themeMode, themeOverrides]);

  useEffect(() => {
    const group = edgeRef.current;
    while (group.children.length) {
      const child = group.children[0];
      group.remove(child);
      disposeThreeObject(child, deferredMaterialDisposeRef.current);
    }
    solidEdgeLineMapRef.current.clear();
    // In Mega-Assembly mode, all base edges live in `megaEdgeRef` (1 static draw call).
    // Skip scanning 2,400+ bodies on every mousemove unless an edge is actively hovered/hot.
    if (isMegaAssembly) {
      const anyEdgeHot = Boolean(
        curveHover?.kind === 'edge' ||
          curveSelected.some((c) => c.kind === 'edge') ||
          (filletActive && filletEdges.length > 0) ||
          (chamferActive && chamferEdges.length > 0) ||
          featureLit.edges.size > 0 ||
          measureActive ||
          combineActive,
      );
      if (!anyEdgeHot) return;
    }
    const resolution = new THREE.Vector2();
    rendererRef.current?.getSize(resolution);
    if (resolution.x < 1) resolution.set(window.innerWidth, window.innerHeight);
    // With fillet or chamfer running, edges can be picked through the solid,
    // and only hovered or selected edges glow on top instead of making every hidden edge visible.
    const throughEdges = filletActive || chamferActive;
    const hasLivePreview = Boolean(previewSolids && previewSolids.length > 0 && !previewError);
    const filletEngaged = filletActive && (filletDragging || hasLivePreview);
    const chamferEngaged = chamferActive && (chamferDragging || hasLivePreview);
    const isEngagedEdge = (bodyId: string, edgeName: string): boolean =>
      (filletEngaged && filletEdges.some((item) => item.body === bodyId && item.name === edgeName)) ||
      (chamferEngaged && chamferEdges.some((item) => item.body === bodyId && item.name === edgeName));
    let hoveredEdgeDrawn = false;
    for (const solid of displaySolids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;
      const edgeGroups =
        solid.edges.length > COLLINEAR_GROUP_MAX_EDGES
          ? solid.edges.map((_, i) => i)
          : collinearEdgeGroups(solid.edges);
      const hotGroups = new Set<number>();
      const hoverEdgeGroups = new Set<number>();
      const measureSel1Groups = new Set<number>();
      const measureSel2Groups = new Set<number>();
      const measureHoverGroups = new Set<number>();
      const matchesMeasureEdge = (ent: typeof measureHovered, edgeName: string): boolean =>
        Boolean(
          ent &&
            ent.source === 'edge' &&
            'bodyId' in ent &&
            'edgeName' in ent &&
            ent.bodyId === solid.bodyId &&
            ent.edgeName === edgeName,
        );
      solid.edges.forEach((edge, index) => {
        const engaged = isEngagedEdge(solid.bodyId, edge.edgeName);
        const isFilletEdge =
          filletActive &&
          !filletEngaged &&
          filletEdges.some((item) => item.body === solid.bodyId && item.name === edge.edgeName);
        const isChamferEdge =
          chamferActive &&
          !chamferEngaged &&
          chamferEdges.some((item) => item.body === solid.bodyId && item.name === edge.edgeName);
        const hasCombinePreview = combineActive && !!(previewSolids && previewSolids.length > 0);
        const isCombineEdge =
          combineActive &&
          !hasCombinePreview &&
          (combineTargetBodies.includes(solid.bodyId) ||
            combineToolBodies.includes(solid.bodyId) ||
            combineHoveredBodyId === solid.bodyId);
        const hasSplitPreview =
          pluginToolActive && pluginToolId === 'split-body' && !!(previewSolids && previewSolids.length > 0);
        const activeDefForEdge = pluginToolActive
          ? getActivePluginDef({ active: pluginToolActive, pluginId: pluginToolId })
          : null;
        const bodiesInpVisible = Boolean(
          activeDefForEdge?.inputs.some(
            (inp) => inp.type === 'bodies' && isPluginInputVisible(inp, pluginToolValues),
          ),
        );
        const isSplitBodyEdge =
          pluginToolActive &&
          !hasSplitPreview &&
          bodiesInpVisible &&
          (pluginHoverBodyId === solid.bodyId ||
            (Array.isArray(pluginToolValues.bodies) &&
              (pluginToolValues.bodies as Array<{ bodyId?: string }>).some((b) => b?.bodyId === solid.bodyId)));
        const isSplitPreviewSeamEdge =
          hasSplitPreview && edge.edgeName.includes(PLUGIN_PREVIEW_ID);
        const hasMirrorPreview =
          (patRectActive || patCircActive) && !!(previewSolids && previewSolids.length > 0);
        const isMirrorEdge =
          !hasMirrorPreview &&
          ((patRectActive &&
            patRectType === 'bodies' &&
            (patRectBodyIds.includes(solid.bodyId) || patRectHoveredBodyId === solid.bodyId)) ||
            (patCircActive &&
              patCircType === 'bodies' &&
              (patCircBodyIds.includes(solid.bodyId) || patCircHoveredBodyId === solid.bodyId)));
        const isMeasure1 = measureActive && matchesMeasureEdge(measureSelections[0] ?? null, edge.edgeName);
        const isMeasure2 = measureActive && matchesMeasureEdge(measureSelections[1] ?? null, edge.edgeName);
        const isMeasureHover =
          measureActive && !isMeasure1 && !isMeasure2 && matchesMeasureEdge(measureHovered, edge.edgeName);
        const isRevolveEdge =
          (revolveActive &&
            ((revolveAxis?.kind === 'edge' &&
              revolveAxis.body === solid.bodyId &&
              revolveAxis.edgeName === edge.edgeName) ||
              (revolveHoveredEdge?.bodyId === solid.bodyId &&
                revolveHoveredEdge?.edgeName === edge.edgeName))) ||
          (patCircActive &&
            ((patCircAxis?.kind === 'edge' &&
              patCircAxis.body === solid.bodyId &&
              patCircAxis.edgeName === edge.edgeName) ||
              (patCircHoveredEdge?.bodyId === solid.bodyId &&
                patCircHoveredEdge?.edgeName === edge.edgeName))) ||
          (patRectActive &&
            patRectHoveredEdge?.bodyId === solid.bodyId &&
            patRectHoveredEdge?.edgeName === edge.edgeName) ||
          (patPathActive &&
            ((patPathPath?.kind === 'edge' &&
              patPathPath.bodyId === solid.bodyId &&
              (patPathPath.edgeNames?.includes(edge.edgeName) || patPathPath.edgeName === edge.edgeName)) ||
              (patPathHoveredPath?.kind === 'edge' &&
                patPathHoveredPath.bodyId === solid.bodyId &&
                (patPathHoveredPath.edgeNames?.includes(edge.edgeName) || patPathHoveredPath.edgeName === edge.edgeName)))) ||
          (skPatPathActive &&
            ((skPatPathPath?.sourceKind === 'edge' &&
              skPatPathPath.bodyId === solid.bodyId &&
              Boolean(skPatPathPath.edgeNames?.includes(edge.edgeName))) ||
              (skPatPathHoveredPath?.sourceKind === 'edge' &&
                skPatPathHoveredPath.bodyId === solid.bodyId &&
                Boolean(skPatPathHoveredPath.edgeNames?.includes(edge.edgeName))) ||
              skPatPathSolidEdges.some(
                (e) => e.bodyId === solid.bodyId && e.edgeName === edge.edgeName,
              ))) ||
          (sketchMode === 'draw' &&
            drawTool === 'mirror' &&
            ((mirrorSolidAxis?.bodyId === solid.bodyId &&
              mirrorSolidAxis.edgeName === edge.edgeName) ||
              mirrorSolidEdges.some(
                (e) => e.bodyId === solid.bodyId && e.edgeName === edge.edgeName,
              ))) ||
          (patternActive &&
            patternSolidEdges.some(
              (e) => e.bodyId === solid.bodyId && e.edgeName === edge.edgeName,
            )) ||
          (patternCircActive &&
            patternCircSolidEdges.some(
              (e) => e.bodyId === solid.bodyId && e.edgeName === edge.edgeName,
            ));
        if (isMeasure1) measureSel1Groups.add(edgeGroups[index]);
        if (isMeasure2) measureSel2Groups.add(edgeGroups[index]);
        if (isMeasureHover) measureHoverGroups.add(edgeGroups[index]);
        const pluginPathVal =
          pluginToolActive && pluginToolValues.path && typeof pluginToolValues.path === 'object'
            ? (pluginToolValues.path as { kind?: string; bodyId?: string; edgeName?: string; edgeNames?: string[] })
            : null;
        const isPipeEdge =
          pluginToolActive &&
          ((pluginHoverPath?.kind === 'edge' &&
            pluginHoverPath.bodyId === solid.bodyId &&
            (pluginHoverPath.edgeName === edge.edgeName ||
              Boolean(pluginHoverPath.edgeNames?.includes(edge.edgeName)))) ||
            (pluginPathVal?.kind === 'edge' &&
              pluginPathVal.bodyId === solid.bodyId &&
              (pluginPathVal.edgeName === edge.edgeName ||
                Boolean(pluginPathVal.edgeNames?.includes(edge.edgeName)))));
        const isPatHoveredEdge =
          (patCircActive &&
            patCircHoveredEdge?.bodyId === solid.bodyId &&
            patCircHoveredEdge?.edgeName === edge.edgeName) ||
          (patRectActive &&
            patRectHoveredEdge?.bodyId === solid.bodyId &&
            patRectHoveredEdge?.edgeName === edge.edgeName);
        const isHoveredEdge =
          isPatHoveredEdge ||
          (!engaged &&
            curveHover?.kind === 'edge' &&
            sameCurve(curveHover, { kind: 'edge', bodyId: solid.bodyId, edgeName: edge.edgeName }));
        if (isHoveredEdge) {
          hoveredEdgeDrawn = true;
          hoverEdgeGroups.add(edgeGroups[index]);
        }
        const isAppearanceEdgeHover =
          appearanceActive &&
          !appearancePickingBody &&
          appearanceTargetMode === 'body' &&
          appearanceSelectedBodyIds.includes(solid.bodyId) &&
          hoveredFace != null &&
          solid.faces.some((f) => f.pickToken === hoveredFace || (f.faceName.length > 0 && f.faceName === hoveredFace));
        const directHot =
          isAppearanceEdgeHover ||
          isFilletEdge ||
          isChamferEdge ||
          isRevolveEdge ||
          isPipeEdge ||
          isCombineEdge ||
          isSplitBodyEdge ||
          isSplitPreviewSeamEdge ||
          isMirrorEdge ||
          isMeasure1 ||
          isMeasure2 ||
          isMeasureHover ||
          featureLit.edges.has(edge.edgeName) ||
          ((!bodyLit.exactBodyId || solid.bodyId === bodyLit.exactBodyId) && bodyLit.edges.has(edge.edgeName)) ||
          isHoveredEdge ||
          (!engaged &&
            curveSelected.some((item) => sameCurve(item, { kind: 'edge', bodyId: solid.bodyId, edgeName: edge.edgeName })));
        if (directHot) hotGroups.add(edgeGroups[index]);
      });
      const normalEdgePolylines: EdgePolylineEntry[] = [];
      const maskedThreadCyls: { bodyId: string; cylinder: NonNullable<typeof threadFace>['cylinder'] }[] = [];
      if (threadActive && (threadFaces.length > 0 || threadFace)) {
        const activeThreadFaces =
          threadFaces.length > 0
            ? threadFaces
            : threadFace
              ? [threadFace, ...(threadMateFace ? [threadMateFace] : [])]
              : [];
        for (let pi = 0; pi < activeThreadFaces.length; pi += 1) {
          const p = activeThreadFaces[pi];
          const pSide = pi === 0 ? threadSide : p.suggestedSide;
          // Only mask the oversized outer rim circle on external shafts — internal holes keep their crisp mouth edge!
          if (pSide === 'external' && p.bodyId === solid.bodyId && p.cylinder) {
            maskedThreadCyls.push({ bodyId: p.bodyId, cylinder: p.cylinder });
          }
        }
      }
      // Also mask end-rim halo circles of committed deferred external threads on this body
      const commitLimit = document.rollbackIndex !== null ? document.rollbackIndex : document.features.length;
      for (let fi = 0; fi < commitLimit; fi += 1) {
        const feat = document.features[fi];
        if (feat.type !== 'solid.thread' || feat.suppressed || feat.params.modeled === true || feat.id === threadEditingId) continue;
        const { maskedFaces } = committedDeferredThreadSpecs(
          feat,
          displaySolids,
          document.features.slice(fi + 1, commitLimit),
        );
        for (const mf of maskedFaces) {
          if (mf.side === 'external' && mf.bodyId === solid.bodyId && mf.cylinder) {
            maskedThreadCyls.push({ bodyId: mf.bodyId, cylinder: mf.cylinder });
          }
        }
      }
      solid.edges.forEach((edge, index) => {
        if (edge.points.length < 6 || edge.splitsCoplanar) return;
        // Skip the original un-cut cylinder's circular end-rim halo edges while the instant
        // helical thread preview mesh is replacing that cylinder face.
        if (maskedThreadCyls.length > 0) {
          let isMaskedRim = false;
          for (const pick of maskedThreadCyls) {
            const c = pick.cylinder!;
            const pts = edge.points;
            let allOnRim = true;
            for (let i = 0; i + 2 < pts.length; i += 3) {
              const vx = pts[i] - c.origin[0];
              const vy = pts[i + 1] - c.origin[1];
              const vz = pts[i + 2] - c.origin[2];
              const t = vx * c.axis[0] + vy * c.axis[1] + vz * c.axis[2];
              const px = vx - t * c.axis[0];
              const py = vy - t * c.axis[1];
              const pz = vz - t * c.axis[2];
              const r = Math.hypot(px, py, pz);
              const atCap = Math.abs(t - c.tMin) < 0.08 || Math.abs(t - c.tMax) < 0.08;
              if (!atCap || Math.abs(r - c.radius) > 0.08) {
                allOnRim = false;
                break;
              }
            }
            if (allOnRim) {
              isMaskedRim = true;
              break;
            }
          }
          if (isMaskedRim) return;
        }
        const gIdx = edgeGroups[index];
        const hot = hotGroups.has(gIdx);
        if (!drawnModelEdge(edge) && !hot) return;
        const refEdgePts = !previewSolids
          ? refinedEdgeDataRef.current.get(`${solid.bodyId}|${edge.edgeName}`)
          : undefined;
        const edgePts = refEdgePts && refEdgePts.length >= 6 ? refEdgePts : edge.points;

        // Batch all non-hot edges of the solid into ONE draw call instead of creating
        // thousands of individual Line2 meshes + LineMaterials (which crashes WebGL on large STEPs).
        if (!hot) {
          normalEdgePolylines.push({
            points: edgePts,
            edgeName: edge.edgeName,
            boundsCurve: Boolean(edge.boundsCurve),
          });
          return;
        }

        const isPatHoverEdge = (patCircActive || patRectActive) && hoverEdgeGroups.has(gIdx);
        const edgeColor = measureSel1Groups.has(gIdx)
          ? '#38bdf8'
          : measureSel2Groups.has(gIdx)
            ? '#2dd4bf'
            : measureHoverGroups.has(gIdx)
              ? '#7dd3fc'
              : isPatHoverEdge
                ? '#e0f2fe'
                : sketchHighlightColor();
        const geo = new LineGeometry();
        geo.setPositions(Array.from(edgePts));
        const isFeatureLitEdge = featureLit.edges.has(edge.edgeName);
        const isExtrudeHoverEdge = (extrudeActive || patCircActive || patRectActive) && hoverEdgeGroups.has(gIdx);
        const edgeStyle = modelEdgeStyle({
          through: throughEdges || isFeatureLitEdge || isExtrudeHoverEdge,
          hot: true,
        });
        const mat = new LineMaterial({
          color: edgeColor,
          linewidth: SKETCH_HIGHLIGHT_WIDTH,
          depthTest: edgeStyle.depthTest,
          depthWrite: false,
          transparent: edgeStyle.opacity < 1,
          opacity: edgeStyle.opacity,
          toneMapped: false,
          resolution,
          polygonOffset: true,
          ...MODEL_EDGE_DEPTH_BIAS,
        });
        const hotCurved = Boolean(edge.boundsCurve);
        mat.customProgramCacheKey = () =>
          hotCurved ? 'gcad-edge-sphere-cut-v5-curved' : 'gcad-edge-sphere-cut-v3';
        mat.onBeforeCompile = (shader) => {
          injectSphereCutLineMask(shader);
          injectEdgeDepthPull(shader, hotCurved ? { curved: true } : undefined);
        };
        const line = new Line2(geo, mat);
        guardModelRaycast(line);
        line.userData = {
          bodyId: solid.bodyId,
          edgeName: edge.edgeName,
          points: edge.points,
          ...(isExtrudeHoverEdge ? { keepHoverVisible: true } : {}),
        };
        line.frustumCulled = false;
        line.renderOrder = edgeStyle.renderOrder;
        line.computeLineDistances();
        group.add(line);
        solidEdgeLineMapRef.current.set(`${solid.bodyId}|${edge.edgeName}`, line);
      });

      if (!isMegaAssembly && normalEdgePolylines.length > 0) {
        const bodyMeta =
          document.bodies[solid.bodyId] ?? document.bodies[solid.bodyId.split('#')[0]!];
        const bodyMat = bodyMeta?.appearance?.material;
        const bodyOpacity = bodyMeta?.appearance?.opacity;
        const bodyTranslucent =
          bodyMat === 'glass' || (typeof bodyOpacity === 'number' && bodyOpacity < 0.99);
        const pluginNow = usePluginToolStore.getState();
        const shellBodyId =
          pluginNow.active &&
          pluginNow.pluginId === 'shell' &&
          pluginNow.values.mode === 'body' &&
          pluginNow.values.body &&
          typeof pluginNow.values.body === 'object' &&
          'bodyId' in pluginNow.values.body
            ? (pluginNow.values.body as { bodyId: string }).bodyId
            : null;
        const isShellGhost = closedShellGhostBody({
          active: pluginNow.active && pluginNow.pluginId === 'shell',
          target: pluginNow.values.mode === 'body' ? 'body' : 'face',
          openingCount: 0,
          selectedBodyId: shellBodyId,
          bodyId: solid.bodyId,
        });
        const allowBackfaceCull =
          solid.volume > 0 && !isShellGhost && !bodyTranslucent;
        const faceLookup = allowBackfaceCull ? buildFaceNormalLookup(solid.faces) : null;
        const { segments, normalsA, normalsB, curved, segmentCount } = packEdgePolylinesWithFaceNormals(
          normalEdgePolylines,
          faceLookup,
        );
        if (segmentCount > 0) {
          const edgeStyle = modelEdgeStyle({ through: throughEdges, hot: false });
          const edgeColor = themeColor('solid-edge');
          if (segmentCount <= BATCHED_EDGE_LINE2_MAX_SEGMENTS) {
            const geo = new LineSegmentsGeometry();
            geo.setPositions(segments);
            geo.setAttribute('instanceEdgeCurved', new THREE.InstancedBufferAttribute(curved, 1));
            if (allowBackfaceCull) {
              geo.setAttribute('instanceFaceNormalA', new THREE.InstancedBufferAttribute(normalsA, 3));
              geo.setAttribute('instanceFaceNormalB', new THREE.InstancedBufferAttribute(normalsB, 3));
            }
            const mat = new LineMaterial({
              color: edgeColor,
              linewidth: 2.25,
              depthTest: edgeStyle.depthTest,
              depthWrite: false,
              transparent: edgeStyle.opacity < 1,
              opacity: edgeStyle.opacity,
              toneMapped: false,
              resolution,
              polygonOffset: true,
              ...MODEL_EDGE_DEPTH_BIAS,
            });
            mat.customProgramCacheKey = () =>
              allowBackfaceCull ? 'gcad-edge-sphere-cut-v5-bfc' : 'gcad-edge-sphere-cut-v5';
            mat.onBeforeCompile = (shader) => {
              injectSphereCutLineMask(shader);
              if (allowBackfaceCull) injectBackfaceEdgeCull(shader);
              injectEdgeDepthPull(shader, { perSegmentCurved: true });
            };
            const lines = new LineSegments2(geo, mat);
            guardModelRaycast(lines);
            lines.userData = { bodyId: solid.bodyId, batchedEdges: true };
            lines.frustumCulled = false;
            lines.renderOrder = edgeStyle.renderOrder;
            lines.computeLineDistances();
            group.add(lines);
          } else {
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.BufferAttribute(segments, 3));
            const mat = new THREE.LineBasicMaterial({
              color: edgeColor,
              depthTest: edgeStyle.depthTest,
              depthWrite: false,
              transparent: edgeStyle.opacity < 1,
              opacity: edgeStyle.opacity,
              toneMapped: false,
            });
            const lines = new THREE.LineSegments(geo, mat);
            guardModelRaycast(lines);
            lines.userData = { bodyId: solid.bodyId, batchedEdges: true };
            lines.frustumCulled = false;
            lines.renderOrder = edgeStyle.renderOrder;
            group.add(lines);
          }
        }
      }
    }
    // When a fast drag/settle preview solid is displayed during Fillet/Chamfer, its edges
    // come from `tessellateDragPreview` without nameTable IDs, so `curveHover` (picked from
    // the base `solids`) won't match `displaySolids`. Match the trimmed edge(s) on the live
    // preview solid so the hover highlight stays flush on the filleted body (never sticking out).
    if (
      !hoveredEdgeDrawn &&
      (throughEdges || extrudeActive) &&
      curveHover?.kind === 'edge' &&
      !isEngagedEdge(curveHover.bodyId, curveHover.edgeName) &&
      document.bodies[curveHover.bodyId]?.visible !== false
    ) {
      const baseSolid = solids.find((s) => s.bodyId === curveHover.bodyId);
      if (baseSolid) {
        const baseGroups = collinearEdgeGroups(baseSolid.edges);
        const targetIndex = baseSolid.edges.findIndex((e) => e.edgeName === curveHover.edgeName);
        if (targetIndex >= 0) {
          const targetGroup = baseGroups[targetIndex];
          const baseMatches = baseSolid.edges.filter(
            (edge, idx) => baseGroups[idx] === targetGroup && edge.points.length >= 6 && !edge.splitsCoplanar,
          );
          const distToPolySq = (px: number, py: number, pz: number, pts: Float32Array | number[]): number => {
            let bestSq = Infinity;
            for (let i = 0; i + 5 < pts.length; i += 3) {
              const ax = pts[i]!, ay = pts[i + 1]!, az = pts[i + 2]!;
              const abx = pts[i + 3]! - ax, aby = pts[i + 4]! - ay, abz = pts[i + 5]! - az;
              const lenSq = abx * abx + aby * aby + abz * abz;
              let t = lenSq > 1e-12 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq : 0;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
              const dx = px - (ax + abx * t);
              const dy = py - (ay + aby * t);
              const dz = pz - (az + abz * t);
              const dSq = dx * dx + dy * dy + dz * dz;
              if (dSq < bestSq) bestSq = dSq;
            }
            return bestSq;
          };
          const pointOnBase = (px: number, py: number, pz: number): boolean =>
            baseMatches.some((be) => distToPolySq(px, py, pz, be.points) <= 0.15 * 0.15);

          const previewSolid = displaySolids.find((s) => s.bodyId === curveHover.bodyId);
          const trimmedToDraw: (Float32Array | number[])[] = [];
          if (previewSolid && previewSolid !== baseSolid) {
            for (const pe of previewSolid.edges) {
              const pts = pe.points;
              if (pts.length < 6 || pe.splitsCoplanar) continue;
              const n = pts.length;
              const sx = pts[0]!, sy = pts[1]!, sz = pts[2]!;
              const ex = pts[n - 3]!, ey = pts[n - 2]!, ez = pts[n - 1]!;
              let mx: number, my: number, mz: number;
              if (n === 6) {
                mx = (sx + ex) * 0.5;
                my = (sy + ey) * 0.5;
                mz = (sz + ez) * 0.5;
              } else {
                const m = Math.floor(n / 6) * 3;
                mx = pts[m]!;
                my = pts[m + 1]!;
                mz = pts[m + 2]!;
              }
              if (pointOnBase(sx, sy, sz) && pointOnBase(mx, my, mz) && pointOnBase(ex, ey, ez)) {
                trimmedToDraw.push(pts);
              }
            }
          }

          const polylinesToDraw = trimmedToDraw.length > 0 ? trimmedToDraw : baseMatches.map((e) => e.points);
          const edgeStyle = modelEdgeStyle({ through: true, hot: true });
          const edgeColor = sketchHighlightColor();
          for (const pts of polylinesToDraw) {
            const geo = new LineGeometry();
            geo.setPositions(Array.from(pts));
            const mat = new LineMaterial({
              color: edgeColor,
              linewidth: SKETCH_HIGHLIGHT_WIDTH,
              depthTest: edgeStyle.depthTest,
              depthWrite: false,
              transparent: edgeStyle.opacity < 1,
              opacity: edgeStyle.opacity,
              toneMapped: false,
              resolution,
              polygonOffset: true,
              ...MODEL_EDGE_DEPTH_BIAS,
            });
            mat.customProgramCacheKey = () => 'gcad-edge-sphere-cut-v3';
            mat.onBeforeCompile = (shader) => {
              injectSphereCutLineMask(shader);
              injectEdgeDepthPull(shader);
            };
            const line = new Line2(geo, mat);
            guardModelRaycast(line);
            line.userData = {
              bodyId: baseSolid.bodyId,
              edgeName: curveHover.edgeName,
              points: pts,
              keepHoverVisible: true,
            };
            line.frustumCulled = false;
            line.renderOrder = edgeStyle.renderOrder;
            line.computeLineDistances();
            group.add(line);
          }
        }
      }
    }
    applyClippingToObject(group, clipPlanesRef.current);
    applyMoveTransformRef.current();
    applyPullHideRef.current();
  }, [displaySolids, solids, isMegaAssembly, document.bodies, hoveredFace, curveHover, curveSelected, extrudeActive, filletActive, filletEdges, filletDragging, chamferActive, chamferEdges, chamferDragging, featureLit, bodyLit, combineActive, combineTargetBodies, combineToolBodies, combineHoveredBodyId, patRectActive, patRectType, patRectBodyIds, patRectHoveredBodyId, patRectHoveredEdge, patCircActive, patCircType, patCircBodyIds, patCircAxis, patCircHoveredBodyId, patCircHoveredEdge, patPathActive, patPathType, patPathBodyIds, patPathPath, patPathHoveredPath, patPathHoveredBodyId, skPatPathActive, skPatPathPath, skPatPathHoveredPath, skPatPathSolidEdges, sketchMode, drawTool, mirrorSolidEdges, mirrorSolidAxis, patternActive, patternSolidEdges, patternCircActive, patternCircSolidEdges, appearanceActive, appearanceActiveBodyId, appearancePickingBody, appearanceTargetMode, appearanceSelectedBodyIds, appearanceSelectedFaces, revolveActive, revolveAxis, revolveHoveredEdge, pluginToolActive, pluginToolValues, pluginHoverPath, threadActive, threadFace, threadFaces, threadMateFace, threadSide, previewSolids, previewError, themeMode, themeOverrides, measureActive, measureSelections, measureHovered]);

  const profileFaces = solids.flatMap((solid) => solid.faces);
  const profilesCuts = (regions: SketchLoop[], reach: number) => {
    if (regions.length === 0 || Math.abs(reach) < 1e-6) return false;
    const frame = frameVectors(regions[0].plane, regions[0].placement);
    return sweepHitsSolid(
      profileFaces,
      [frame.origin.x, frame.origin.y, frame.origin.z],
      [frame.x.x, frame.x.y, frame.x.z],
      [frame.y.x, frame.y.y, frame.y.z],
      [frame.normal.x, frame.normal.y, frame.normal.z],
      regions.map((loop) => ({ uv: loop.uv, holes: loop.holes })),
      reach,
    );
  };

  useEffect(() => {
    const recipe = documentRecipeKey(document);
    let justCommitted = false;
    if (extrudeActive) {
      extrudeWasActive.current = true;
      recipeWhileExtruding.current = recipe;
    } else if (extrudeWasActive.current) {
      extrudeWasActive.current = false;
      justCommitted = recipe !== recipeWhileExtruding.current;
      recipeWhileExtruding.current = recipe;
    }
    const decision = nextPreviewHold(extrudeActive, justCommitted, previewHold.current, kernelGeneration, kernelStatus);
    previewHold.current = decision.hold;
    if (!extrudeActive) {
      if (facePullSettleTimerRef.current !== null) {
        clearTimeout(facePullSettleTimerRef.current);
        facePullSettleTimerRef.current = null;
      }
      facePullSettleKeyRef.current = null;
      facePullReleaseTriggerRef.current = null;
      const kernelState = useKernelStore.getState();
      const holdingBrepPreview = Boolean((kernelState.previewCommitHeld || kernelState.previewEditHeld) && kernelState.previewSolids);
      if (!decision.clear && !holdingBrepPreview) {
        setExtrudePreviewBusy(previewRef.current, arrowsRef.current, true);
        return;
      }
      pullHideRef.current = null;
      applyPullHideRef.current();
      arrowsRef.current = syncExtrudePreview(previewRef.current, [], 'one', 0, 0, 'new', 1, null);
      return;
    }
    if (editingSolidsPending) {
      pullHideRef.current = null;
      applyPullHideRef.current();
      arrowsRef.current = syncExtrudePreview(previewRef.current, [], extrudeSpan, 0, 0, extrudeOperation, 1, null);
      return;
    }
    const chosen = new Set(loopSelected);
    const profiles = loops.filter((loop) => chosen.has(loop.key));
    const holdingUnchangedEdit = Boolean(extrudeEditHeldUnchanged && useKernelStore.getState().previewEditHeld);
    let distance = 0;
    let distance2 = 0;
    if (extrudeDistance.trim()) {
      try {
        const ctx = parameterContext(document);
        distance = userLengthMm(extrudeDistance, ctx);
        distance2 = userLengthMm(extrudeDistance2 || '0', ctx);
      } catch {
        distance = 0;
        distance2 = 0;
      }
    }
    const sign: 1 | -1 = distance < 0 || (distance === 0 && extrudeReversed) ? -1 : 1;
    if (!useExtrudeStore.getState().operationLocked && Math.abs(distance) > 1e-6) {
      const pullFaces = profiles.length === 0 ? (extrudeFaces.length > 0 ? extrudeFaces : extrudeFace ? [extrudeFace] : []) : [];
      const cuts =
        (profiles.length > 0 && profilesCuts(profiles, distance)) ||
        (extrudePullMode === 'extrude' && faceSweepHitsOther(solids, pullFaces, distance));
      useExtrudeStore.getState().nudgeOperation(distance, cuts);
    }
    const operationNow = useExtrudeStore.getState().operation;
    let pull: FacePull | null = null;
    pullHideRef.current = null;

    if (profiles.length === 0 && extrudeFaces.length > 1) {
      if ((extrudePullMode === 'push-pull' || extrudePullMode === 'slide') && !(operationNow === 'cut' && distance > 0)) {
        const firstFace = extrudeFaces[0]!;
        const originVec = new THREE.Vector3(...firstFace.origin);
        const normalVec = new THREE.Vector3(...firstFace.normal);
        pull = { origin: originVec, normal: normalVec };
        pullHideRef.current = null;
        if (Math.abs(distance) > 1e-4 && useExtrudeStore.getState().active) {
          const settleKey = `multi|${extrudePullMode}|${extrudeFaces.map((f) => `${f.bodyId}:${f.faceName}`).join(',')}|${distance.toFixed(4)}|${operationNow}`;
          if (facePullSettleKeyRef.current !== settleKey) {
            if (facePullSettleTimerRef.current !== null) {
              clearTimeout(facePullSettleTimerRef.current);
              facePullSettleTimerRef.current = null;
            }
            facePullSettleKeyRef.current = settleKey;
            facePullReleaseTriggerRef.current = null;
            if (!kernelCommitProbing) {
              const baseFeatures =
                document.rollbackIndex !== null ? document.features.slice(0, document.rollbackIndex) : document.features;
              const previewDoc: DocumentModel = {
                ...document,
                rollbackIndex: null,
                features: [
                  ...baseFeatures,
                  {
                    id: FACE_PULL_PREVIEW_ID,
                    type: 'solid.extrude',
                    typeVersion: 1,
                    name: 'Preview Pull',
                    suppressed: false,
                    params: {
                      faces: extrudeFaces.map((f) => ({ body: f.bodyId, face: f.faceName, at: f.origin })),
                      distance: `${distance}mm`,
                      distance2: '0',
                      span: 'one',
                      operation: operationNow,
                      body: firstFace.bodyId,
                      pullMode: extrudePullMode,
                      ...(extrudePullMode === 'slide' ? { faceMode: 'slide' as const } : {}),
                    },
                    refs: {
                      faces: extrudeFaces.map((f) => f.ref).filter((r): r is NonNullable<typeof r> => Boolean(r)),
                    },
                  },
                ],
              };
              if (!holdingUnchangedEdit) {
                useKernelStore.getState().regeneratePreview(previewDoc);
              }
            }
          }
        } else {
          facePullSettleKeyRef.current = null;
          facePullReleaseTriggerRef.current = null;
          const ks = useKernelStore.getState();
          if (ks.previewSolids && !ks.previewCommitHeld && !holdingUnchangedEdit) ks.clearPreview();
        }
      } else {
        const built = multiFacePullPreview(document, solids, extrudeFaces, distance, {
          sketch: false,
        });
        if (built) {
          pull = built.pull;
          if (built.hide?.mode === 'sketch-body') {
            pullHideRef.current = {
              mode: 'sketch-body',
              bodyId: built.hide.bodyIds[0] ?? '',
              bodyIds: built.hide.bodyIds,
            };
          } else if (built.hide?.mode === 'faces' && built.hide.groups.length > 0 && !(operationNow === 'cut' && distance > 0)) {
            const first = built.hide.groups[0];
            pullHideRef.current = {
              mode: 'faces',
              bodyId: first.bodyId,
              faceIndices: first.faceIndices,
              movedEdgeKeys: first.movedEdgeKeys,
              hideTouchingEdges: false,
              groups: built.hide.groups,
            };
          }
        }
      }
    } else if (profiles.length === 0 && extrudeFace) {
      const originVec = new THREE.Vector3(...extrudeFace.origin);
      const normalVec = new THREE.Vector3(...extrudeFace.normal);
      const solid = solids.find((item) => item.bodyId === extrudeFace.bodyId);
      const solidHasNonCylinderBlends = !!solid?.faces.some(
        (f) => isFilletFaceMesh(f) || (f.geomType !== 'plane' && f.geomType !== 'cylinder'),
      );
      const activeFaceBinding = effectiveFaceBinding({
        pullMode: extrudePullMode,
        offsetType: extrudeOffsetType,
        faceBinding: extrudeFaceBinding,
        sketchFreeToMove: extrudeSketchFreeToMove,
        bindingAtTip: extrudeBindingAtTip,
      });
      const featureIdx = activeFaceBinding
        ? document.features.findIndex((f) => f.id === activeFaceBinding.featureId)
        : -1;
      const featuresUpToTip =
        document.rollbackIndex !== null && document.rollbackIndex !== undefined
          ? document.features.slice(0, document.rollbackIndex)
          : document.features;
      const laterBodyFeatures =
        featureIdx >= 0
          ? featuresUpToTip.slice(featureIdx + 1).filter((f) => {
              if (!f || f.suppressed) return false;
              return featureTouchesBody(f, extrudeFace.bodyId);
            })
          : [];
      const hasLaterBodyFeatures = laterBodyFeatures.length > 0;
      const laterSameSketchCuts =
        activeFaceBinding?.kind === 'sketch-curve' &&
        hasLaterBodyFeatures &&
        laterBodyFeatures.every((f) => {
          if (f.type !== 'solid.extrude' || f.params?.operation !== 'cut') return false;
          const cutSpan = (f.params?.span as ExtrudeSpan | undefined) ?? 'one';
          if (cutSpan !== 'one') return false;
          const profs = (f.params?.profiles as ExtrudeProfile[] | undefined) ?? [];
          return profs.length > 0 && profs.every((p) => p.sketch === activeFaceBinding.sketchId);
        });
      let handledSketchSideWall = false;

      if (
        extrudePullMode === 'push-pull' &&
        activeFaceBinding?.kind === 'sketch-curve' &&
        (!hasLaterBodyFeatures || laterSameSketchCuts) &&
        !solidHasNonCylinderBlends
      ) {
        const feat = document.features.find((feature) => feature.id === activeFaceBinding.featureId);
        const featProfiles = (feat?.params.profiles as ExtrudeProfile[] | undefined) ?? [];
        const isCutFeature = feat?.params.operation === 'cut';
        if (feat && !isCutFeature && featProfiles.length > 0 && !(operationNow === 'cut' && distance > 0)) {
          const ks = useKernelStore.getState();
          if ((ks.previewSolids || ks.previewError) && !ks.previewCommitHeld && !holdingUnchangedEdit) ks.clearPreview();
          if (Math.abs(distance) > 1e-4) {
            try {
              const ctx = parameterContext(document);
              const { solvedParams } = solveSketchForFaceDrag(activeFaceBinding, distance, ctx, {
                allowDimensionEdit: extrudeOffsetType === 'constrained',
                slideAlongAdjacent: true,
              });
              const solvedDoc: DocumentModel = {
                ...document,
                rollbackIndex: null,
                features: document.features.map((feature) =>
                  feature.id === activeFaceBinding.sketchId
                    ? { ...feature, params: { ...feature.params, ...(solvedParams as unknown as Record<string, unknown>) } }
                    : feature,
                ),
              };
              let updatedLoops = loopsForProfiles(solvedDoc, featProfiles);
              if (laterSameSketchCuts && updatedLoops.length > 0) {
                const cutHoles: { uv: [number, number][]; center: [number, number] }[] = [];
                for (const cutFeat of laterBodyFeatures) {
                  const cutProfiles = (cutFeat.params?.profiles as ExtrudeProfile[] | undefined) ?? [];
                  for (const cl of loopsForProfiles(solvedDoc, cutProfiles)) {
                    if (cl.uv.length >= 3) {
                      cutHoles.push({ uv: cl.uv, center: loopCentroid(cl.uv) });
                    }
                  }
                }
                if (cutHoles.length > 0) {
                  updatedLoops = updatedLoops.map((loop) => {
                    const enclosing = cutHoles.filter(
                      (h) =>
                        pointInRegion(h.center, { ...loop, holes: [] }) &&
                        !(loop.holes ?? []).some(
                          (existing) =>
                            existing.length === h.uv.length &&
                            Math.hypot(existing[0][0] - h.uv[0][0], existing[0][1] - h.uv[0][1]) < 1e-3,
                        ),
                    );
                    if (enclosing.length === 0) return loop;
                    return {
                      ...loop,
                      holes: [...(loop.holes ?? []), ...enclosing.map((h) => h.uv)],
                    };
                  });
                }
              }
              const featDist = lengthMm((feat.params.distance as ExpressionInput | undefined) ?? '10', ctx);
              const featSpan = (feat.params.span as ExtrudeSpan) || 'one';
              const featDist2 =
                featSpan === 'two'
                  ? lengthMm((feat.params.distance2 as ExpressionInput | undefined) ?? '0', ctx)
                  : 0;
              pull = {
                origin: originVec,
                normal: normalVec,
                sketchLoops: {
                  loops: updatedLoops,
                  span: featSpan,
                  distance: featDist,
                  distance2: featDist2,
                  operation: 'join',
                },
              };
              pullHideRef.current = { mode: 'sketch-body', bodyId: extrudeFace.bodyId };
              handledSketchSideWall = true;
            } catch {
              handledSketchSideWall = false;
            }
          } else {
            pull = { origin: originVec, normal: normalVec };
            pullHideRef.current = null;
            handledSketchSideWall = true;
          }
        }
      }

      if (!handledSketchSideWall) {
        if (solid) {
          const pickedIndices = findPickedFaceIndices(solid, extrudeFace);
          const allowBlendedPreview =
            extrudePullMode === 'push-pull' && !(operationNow === 'cut' && distance > 0);
          if (allowBlendedPreview) {
            const triggerExactBrepPreview = () => {
              if (!useExtrudeStore.getState().active) return;
              if (
                activeFaceBinding?.kind === 'sketch-curve' &&
                !(operationNow === 'cut' && distance > 0)
              ) {
                try {
                  const ctx = parameterContext(document);
                  const { solvedParams } = solveSketchForFaceDrag(activeFaceBinding, distance, ctx, {
                    allowDimensionEdit: extrudeOffsetType === 'constrained',
                    slideAlongAdjacent: true,
                  });
                  useKernelStore
                    .getState()
                    .regeneratePreview(
                      sketchFacePreviewDocument(
                        document,
                        activeFaceBinding.sketchId,
                        solvedParams as unknown as Record<string, unknown>,
                      ),
                    );
                  return;
                } catch {
                  // Fall through to direct tip-level B-Rep preview
                }
              }
              if (
                activeFaceBinding?.kind === 'cap' &&
                activeFaceBinding.span === 'one' &&
                !(operationNow === 'cut' && distance > 0)
              ) {
                const nextDist =
                  activeFaceBinding.initialDistance >= 0
                    ? activeFaceBinding.initialDistance + distance
                    : activeFaceBinding.initialDistance - distance;
                if (Math.abs(nextDist) > 1e-4) {
                  try {
                    const ctx = parameterContext(document);
                    useKernelStore
                      .getState()
                      .regeneratePreview(
                        capFacePreviewDocument(
                          document,
                          activeFaceBinding.featureId,
                          toLengthExpression(`${nextDist.toFixed(4)} mm`, ctx),
                        ),
                      );
                    return;
                  } catch {
                    // Fall through to direct tip-level B-Rep preview
                  }
                }
              }
              useKernelStore
                .getState()
                .previewFacePull(
                  document,
                  solid.bodyId,
                  extrudeFace.faceName,
                  distance,
                  extrudeFace.origin,
                  operationNow,
                );
            };

            // Always stream real B-Rep kernel previews for Face Push/Pull (zero fake procedural mesh).
            // Keep the last valid B-Rep preview solid steady on screen while the next frame streams in.
            pull = { origin: originVec, normal: normalVec };
            pullHideRef.current = null;
            if (Math.abs(distance) > 1e-4 && useExtrudeStore.getState().active) {
              const settleKey = `${solid.bodyId}|${extrudeFace.faceName}|${distance.toFixed(4)}|${operationNow}|${extrudePullMode}|${extrudeOffsetType}`;
              if (facePullSettleKeyRef.current !== settleKey) {
                if (facePullSettleTimerRef.current !== null) {
                  clearTimeout(facePullSettleTimerRef.current);
                  facePullSettleTimerRef.current = null;
                }
                facePullSettleKeyRef.current = settleKey;
                facePullReleaseTriggerRef.current = null;
                if (!kernelCommitProbing && !holdingUnchangedEdit) {
                  triggerExactBrepPreview();
                }
              }
            } else {
              if (facePullSettleTimerRef.current !== null) {
                clearTimeout(facePullSettleTimerRef.current);
                facePullSettleTimerRef.current = null;
              }
              facePullSettleKeyRef.current = null;
              facePullReleaseTriggerRef.current = null;
              const ks = useKernelStore.getState();
              if (ks.previewSolids && !ks.previewCommitHeld && !holdingUnchangedEdit) ks.clearPreview();
            }
          } else {
            const ks = useKernelStore.getState();
            if ((ks.previewSolids || ks.previewError) && !ks.previewCommitHeld && !holdingUnchangedEdit) ks.clearPreview();
            const pickedFaces =
              pickedIndices.length > 0
                ? pickedIndices.map((idx) => solid.faces[idx])
                : (() => {
                    const fallback = extrudeFace.faceName
                      ? solid.faces.find((item) => item.faceName === extrudeFace.faceName)
                      : undefined;
                    return fallback ? [fallback] : [];
                  })();
            if (pickedFaces.length > 0) {
              const combined = combineFaceMeshes(pickedFaces);
              pull = {
                origin: originVec,
                normal: normalVec,
                positions: combined.positions,
                indices: combined.indices,
              };
              if (Math.abs(distance) > 1e-4 && (operationNow !== 'cut' || distance < 0)) {
                const movedKeys = new Set<string>();
                if (operationNow !== 'cut') {
                  for (const face of pickedFaces) {
                    for (let i = 0; i + 2 < face.positions.length; i += 3) {
                      movedKeys.add(vertexCoordKey(face.positions[i], face.positions[i + 1], face.positions[i + 2]));
                    }
                  }
                }
                pullHideRef.current = {
                  mode: 'faces',
                  bodyId: solid.bodyId,
                  faceIndices: new Set(pickedIndices),
                  ...(movedKeys.size > 0 ? { movedEdgeKeys: movedKeys, hideTouchingEdges: false } : {}),
                };
              }
            } else {
              pull = { origin: originVec, normal: normalVec };
            }
          }
        } else {
          pull = { origin: originVec, normal: normalVec };
        }
      }
    }

    let exitGaps: number[] = [];
    if (operationNow === 'cut' && profiles.length > 0) {
      const frame = frameVectors(profiles[0].plane, profiles[0].placement);
      exitGaps = opposingGaps(
        [frame.origin.x, frame.origin.y, frame.origin.z],
        [frame.normal.x, frame.normal.y, frame.normal.z],
        profileFaces,
      );
    }
    let taperDegVal = 0;
    let taper2DegVal = 0;
    if (profiles.length > 0 || extrudePullMode === 'extrude') {
      const ctx = parameterContext(document);
      const parseDeg = (raw: string) => {
        const trimmed = raw.trim();
        if (!trimmed) return 0;
        const expr = /[a-z]/i.test(trimmed) ? trimmed : `${trimmed} deg`;
        try {
          const v = angleDeg(expr, ctx);
          return Number.isFinite(v) ? Math.max(-85, Math.min(85, v)) : 0;
        } catch {
          return 0;
        }
      };
      taperDegVal = parseDeg(extrudeTaper);
      taper2DegVal = extrudeSpan === 'two' ? parseDeg(extrudeTaper2) : taperDegVal;
    }
    if (!holdingUnchangedEdit && profiles.length > 0) {
      const ks = useKernelStore.getState();
      if (ks.previewEditHeld) ks.clearPreview();
    }
    const extrudeMeshT0 = !holdingUnchangedEdit && profiles.length > 0 && Math.abs(distance) > 1e-4 ? performance.now() : 0;
    arrowsRef.current = syncExtrudePreview(
      previewRef.current,
      profiles,
      extrudeSpan,
      distance,
      distance2,
      operationNow,
      sign,
      pull,
      exitGaps,
      taperDegVal,
      taper2DegVal,
    );
    if (holdingUnchangedEdit) {
      // The real committed solid is already held in `previewSolids`; keep only the 3D drag
      // arrows visible and hide the duplicate procedural overlay mesh to prevent z-fighting.
      const arrowRoots = new Set<THREE.Object3D>(arrowsRef.current.map((a) => a.root));
      previewRef.current.traverse((obj) => {
        if (obj === previewRef.current) return;
        let cur: THREE.Object3D | null = obj;
        while (cur && cur !== previewRef.current) {
          if (arrowRoots.has(cur)) return;
          cur = cur.parent;
        }
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
          obj.visible = false;
        }
      });
    } else if (operationNow !== 'cut') {
      const pullBodyId = extrudeFace?.bodyId ?? extrudeFaces[0]?.bodyId;
      const bodyAppearance = pullBodyId ? document.bodies[pullBodyId]?.appearance : undefined;
      if (bodyAppearance) {
        const arrowRoots = new Set<THREE.Object3D>(arrowsRef.current.map((a) => a.root));
        previewRef.current.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          let cur: THREE.Object3D | null = obj;
          while (cur && cur !== previewRef.current) {
            if (arrowRoots.has(cur)) return;
            cur = cur.parent;
          }
          const mat = obj.material;
          if (mat instanceof THREE.MeshStandardMaterial) {
            ensureBoxProjectedUvs(obj.geometry);
            applyAppearanceToMaterial(mat, bodyAppearance, themeColor('solid-face'), 0.34, 0.12, mat.opacity);
          }
        });
      }
    }
    if (extrudeMeshT0 > 0) {
      usePerfLogStore
        .getState()
        .recordThrottled('mesh-sketch-extrude', 'mesh', 'Sketch Extrude', performance.now() - extrudeMeshT0);
    }
    if (kernelCommitProbing) {
      if (facePullSettleTimerRef.current !== null) {
        clearTimeout(facePullSettleTimerRef.current);
        facePullSettleTimerRef.current = null;
      }
      setExtrudePreviewBusy(previewRef.current, arrowsRef.current, true);
    }
    applyPullHideRef.current();
    refreshOverhangOverlayRef.current();
  }, [extrudeActive, extrudeEditingId, extrudeEditHeldUnchanged, editingSolidsPending, kernelCommitProbing, loops, loopSelected, extrudeDistance, extrudeDistance2, extrudeTaper, extrudeTaper2, extrudeSpan, extrudeOperation, extrudeReversed, extrudeFace, extrudeFaces, extrudeFaceBinding, extrudePullMode, extrudeOffsetType, extrudeSketchFreeToMove, extrudeBindingAtTip, solids, previewSolids, previewError, document, kernelStatus, kernelGeneration]);

  useEffect(() => {
    if (!extrudeActive || !extrudeFace || extrudeFaces.length > 1 || editingSolidsPending) return;
    const originMissing = Math.hypot(...extrudeFace.origin) <= 1e-6;
    if (!originMissing && !extrudeEditingId) return;
    if (extrudeFace.faceName.length === 0 && !extrudeFace.ref?.signature) return;
    const solid = solids.find((item) => item.bodyId === extrudeFace.bodyId);
    const sig = extrudeFace.ref?.signature;
    const mesh =
      extrudeFace.faceName.length > 0
        ? solid?.faces.find((item) => item.faceName === extrudeFace.faceName)
        : sig
          ? (() => {
              const fnLen = sig.frame.length >= 6 ? Math.hypot(sig.frame[3], sig.frame[4], sig.frame[5]) : 0;
              const fn: [number, number, number] | null =
                fnLen > 1e-8 ? [sig.frame[3] / fnLen, sig.frame[4] / fnLen, sig.frame[5] / fnLen] : null;
              let best: (NonNullable<typeof solid>['faces'])[number] | undefined;
              let bestScore = Infinity;
              for (const cand of solid?.faces ?? []) {
                const cc = cand.signature?.centroid;
                if (!cc || cand.positions.length < 3) continue;
                if (sig.geomType && cand.geomType && cand.geomType !== sig.geomType) continue;
                const d = Math.hypot(cc[0] - sig.centroid[0], cc[1] - sig.centroid[1], cc[2] - sig.centroid[2]);
                let nDot = 1;
                if (fn) {
                  let cnx = 0;
                  let cny = 0;
                  let cnz = 0;
                  for (let i = 0; i + 2 < cand.normals.length; i += 3) {
                    cnx += cand.normals[i];
                    cny += cand.normals[i + 1];
                    cnz += cand.normals[i + 2];
                  }
                  const cLen = Math.hypot(cnx, cny, cnz);
                  if (cLen > 1e-8) {
                    nDot = (cnx * fn[0] + cny * fn[1] + cnz * fn[2]) / cLen;
                    if (nDot < 0.7) continue;
                  }
                }
                const score = d + (1 - Math.max(-1, Math.min(1, nDot))) * 25;
                if (score < bestScore) {
                  bestScore = score;
                  best = cand;
                }
              }
              return best;
            })()
          : undefined;
    if (!mesh || mesh.positions.length < 3) return;
    let x = 0;
    let y = 0;
    let z = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    const count = mesh.positions.length / 3;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      x += mesh.positions[i];
      y += mesh.positions[i + 1];
      z += mesh.positions[i + 2];
      nx += mesh.normals[i] ?? 0;
      ny += mesh.normals[i + 1] ?? 0;
      nz += mesh.normals[i + 2] ?? 0;
    }
    const length = Math.hypot(nx, ny, nz) || 1;
    const origin: [number, number, number] = [x / count, y / count, z / count];
    const normal: [number, number, number] = [nx / length, ny / length, nz / length];
    if (!originMissing) {
      const planeDrift = Math.abs(
        (extrudeFace.origin[0] - origin[0]) * normal[0] +
          (extrudeFace.origin[1] - origin[1]) * normal[1] +
          (extrudeFace.origin[2] - origin[2]) * normal[2],
      );
      if (planeDrift <= 1e-3) return;
    }
    const same =
      Math.hypot(origin[0] - extrudeFace.origin[0], origin[1] - extrudeFace.origin[1], origin[2] - extrudeFace.origin[2]) < 1e-6 &&
      Math.abs(normal[0] - extrudeFace.normal[0]) + Math.abs(normal[1] - extrudeFace.normal[1]) + Math.abs(normal[2] - extrudeFace.normal[2]) < 1e-6;
    if (same) return;
    useExtrudeStore.getState().setFace({ ...extrudeFace, origin, normal });
  }, [extrudeActive, extrudeEditingId, editingSolidsPending, extrudeFace, extrudeFaces.length, solids]);

  useEffect(() => {
    const group = filletPreviewRef.current;
    const clearFilletGroup = () => {
      while (group.children.length > 0) {
        const child = group.children[0] as THREE.Mesh;
        group.remove(child);
        if (child.geometry) child.geometry.dispose();
        const mat = child.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    };

    const clearOwnedFilletMask = () => {
      if (filletMaskOwnerRef.current !== 'fillet') return;
      filletMaskOwnerRef.current = null;
      clearFilletMask();
      filletHiddenEdgesRef.current.clear();
      if (filletConvexSegsRef.current.size > 0) {
        filletConvexSegsRef.current.clear();
        filletMaskVersionRef.current += 1;
      }
      applyPullHideRef.current();
    };

    const recipe = documentRecipeKey(document);
    let justCommitted = false;
    if (filletActive) {
      filletWasActive.current = true;
      recipeWhileFillet.current = recipe;
    } else if (filletWasActive.current) {
      filletWasActive.current = false;
      justCommitted = recipe !== recipeWhileFillet.current;
      recipeWhileFillet.current = recipe;
    }
    const decision = nextPreviewHold(filletActive, justCommitted, filletHold.current, kernelGeneration, kernelStatus);
    filletHold.current = decision.hold;
    if (!filletActive) {
      if (!decision.clear) {
        setExtrudePreviewBusy(group, [], true);
        return;
      }
      clearFilletGroup();
      clearOwnedFilletMask();
      return;
    }

    clearFilletGroup();
    // Always use real B-Rep kernel previews for Fillet (never render a fake procedural mesh).
    clearOwnedFilletMask();
  }, [filletActive, filletEdges, filletRadius, filletPreviewSuppressed, previewSolids, previewError, solids, document, kernelStatus, kernelGeneration]);

  useEffect(() => {
    const group = vertexMarkersGroupRef.current;
    while (group.children.length > 0) {
      const child = group.children[0]!;
      group.remove(child);
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
    }
    const active = filletActive || chamferActive;
    if (!active) return;

    const selected = filletActive ? filletVertices : chamferVertices;
    const hovered = filletActive ? filletHoveredVertex : chamferHoveredVertex;
    const snappedDot = filletActive ? filletSnappedDot : chamferSnappedDot;

    const addDot = (
      point: [number, number, number],
      color: number,
      radiusPx: number,
      opacity: number,
      stemDir?: THREE.Vector3,
      order = 22,
    ) => {
      const geo = new THREE.SphereGeometry(1, 16, 12);
      // Always transparent: true so Three.js strictly honors renderOrder (22 white halo -> 23 colored core).
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      const origin = new THREE.Vector3(point[0], point[1], point[2]);
      mesh.position.copy(origin);
      mesh.renderOrder = order;
      mesh.frustumCulled = false;
      mesh.raycast = () => null;
      mesh.userData = stemDir ? { radiusPx, stemOrigin: origin, stemDir } : { radiusPx };
      if (cameraController) {
        const dist = Math.max(cameraController.camera.position.distanceTo(origin), 1e-3);
        const wpp = worldUnitsPerPixel(
          cameraController.camera,
          containerRef.current?.clientHeight ?? 720,
          dist,
        );
        if (stemDir) {
          mesh.position.copy(origin).addScaledVector(stemDir, wpp * VERTEX_BALL_STEM_PX);
        }
        mesh.scale.setScalar(wpp * radiusPx);
      }
      group.add(mesh);
    };

    const addStem = (point: [number, number, number], stemDir: THREE.Vector3, color: number) => {
      const origin = new THREE.Vector3(point[0], point[1], point[2]);
      const tip = origin.clone();
      if (cameraController) {
        const dist = Math.max(cameraController.camera.position.distanceTo(origin), 1e-3);
        const wpp = worldUnitsPerPixel(
          cameraController.camera,
          containerRef.current?.clientHeight ?? 720,
          dist,
        );
        tip.addScaledVector(stemDir, wpp * VERTEX_BALL_STEM_PX);
      }
      const geo = new THREE.BufferGeometry().setFromPoints([origin, tip]);
      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.45,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = 21;
      line.frustumCulled = false;
      line.raycast = () => null;
      line.userData = { stemOrigin: origin, stemDir, isStem: true };
      group.add(line);
    };

    let activeBaseDist = 0;
    try {
      const raw = filletActive ? filletRadius : chamferDistance1;
      activeBaseDist = userLengthMm(raw || '0', parameterContext(document));
    } catch {}

    for (const v of selected) {
      const rawAxis = v.cutAxis ?? v.tipAxis;
      const stemDir = new THREE.Vector3(rawAxis[0], rawAxis[1], rawAxis[2]).normalize();
      if (v.concave) stemDir.negate();
      const tilted = Boolean(v.cutAxis || v.edgeDistances);
      // Only show the corner anchor + steering ball after the user starts dragging (activeBaseDist > 0),
      // and keep them translucent so the drag arrow stays clearly visible through them.
      if (activeBaseDist > 1e-4) {
        addDot(v.point, 0xffffff, 3.2, 0.45, undefined, 22);
        addStem(v.point, stemDir, tilted ? 0xf59e0b : 0x60a5fa);
        addDot(v.point, 0xffffff, 7.8, 0.42, stemDir, 22);
        addDot(v.point, tilted ? 0xf59e0b : 0x2563eb, 5.8, 0.55, stemDir, 23);
      } else {
        // Before dragging starts, keep a clear dot directly on every selected vertex
        // so multi-selecting vertices shows exactly which corners are picked.
        addDot(v.point, 0xffffff, 7.0, 0.95, undefined, 22);
        addDot(v.point, 0x2563eb, 5.0, 1.0, undefined, 23);
      }

      // Show grabbable setback dots on the 3 meeting edges:
      // crisp white in Equal mode, vivid Red / Green / Blue in Custom mode matching the HUD inputs 1:1.
      // When a dot is snapped to its edge's far endpoint, highlight its outer ring in bright green.
      const edgeDists = activeVertexEdgeDistances(v, activeBaseDist);
      if (edgeDists && v.edgeDirs && v.edgeDirs.length === 3) {
        const isCustom = Boolean(v.edgeDistances || v.cutAxis);
        for (let i = 0; i < 3; i += 1) {
          const d = edgeDists[i]!;
          const pt = pointAlongVertexEdge(v, i, d);
          const edgeLen = v.edgeLengths?.[i];
          const isSnapped =
            edgeLen != null &&
            (Math.abs(d - edgeLen) < 1e-2 || Math.abs(d - edgeLen * 0.5) < 1e-2);
          if (isCustom) {
            addDot(pt, isSnapped ? 0x22c55e : 0xffffff, isSnapped ? 8.2 : 7.2, 0.98, undefined, 22);
            addDot(pt, VERTEX_EDGE_COLORS[i]!, 5.0, 1.0, undefined, 23);
          } else {
            addDot(pt, isSnapped ? 0x22c55e : 0x0f172a, isSnapped ? 7.6 : 6.2, isSnapped ? 0.98 : 0.75, undefined, 22);
            addDot(pt, 0xffffff, 4.6, 1.0, undefined, 23);
          }
        }
      }
    }
    if (
      hovered &&
      isSolidBodyVisible(hovered.body, document.bodies) &&
      !selected.some((v) => sameVertexTarget(v, hovered))
    ) {
      addDot(hovered.point, 0xffffff, 6.8, 0.85, undefined, 22);
      addDot(hovered.point, 0x38bdf8, 4.8, 0.95, undefined, 23);
    }
    // Bright green CAD snap glyph on top of the snapped dot:
    // triangle for midpoint snap, square for endpoint snap.
    if (snappedDot) {
      const snapPos = new THREE.Vector3(snappedDot.point[0], snappedDot.point[1], snappedDot.point[2]);
      const snapGroup = new THREE.Group();
      snapGroup.position.copy(snapPos);
      snapGroup.userData = { isSnapX: true };
      const addSeg = (
        ax: number,
        ay: number,
        bx: number,
        by: number,
        thick: number,
        color: number,
        order: number,
      ) => {
        const dx = bx - ax;
        const dy = by - ay;
        const len = Math.hypot(dx, dy) + thick * 0.65;
        const geo = new THREE.PlaneGeometry(len, thick);
        const mat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 1,
          side: THREE.DoubleSide,
          depthTest: false,
          depthWrite: false,
          toneMapped: false,
        });
        const bar = new THREE.Mesh(geo, mat);
        bar.position.set((ax + bx) * 0.5, (ay + by) * 0.5, 0);
        bar.rotation.z = Math.atan2(dy, dx);
        bar.renderOrder = order;
        bar.frustumCulled = false;
        bar.raycast = () => null;
        snapGroup.add(bar);
      };
      const pts: Array<[number, number]> =
        snappedDot.kind === 'midpoint'
          ? [
              [0, 0.72],
              [-0.64, -0.44],
              [0.64, -0.44],
            ]
          : [
              [-0.54, -0.54],
              [0.54, -0.54],
              [0.54, 0.54],
              [-0.54, 0.54],
            ];
      for (let i = 0; i < pts.length; i += 1) {
        const [ax, ay] = pts[i]!;
        const [bx, by] = pts[(i + 1) % pts.length]!;
        addSeg(ax, ay, bx, by, 0.28, 0x052e16, 25);
      }
      for (let i = 0; i < pts.length; i += 1) {
        const [ax, ay] = pts[i]!;
        const [bx, by] = pts[(i + 1) % pts.length]!;
        addSeg(ax, ay, bx, by, 0.16, 0x22c55e, 26);
      }
      if (cameraController) {
        const dist = Math.max(cameraController.camera.position.distanceTo(snapPos), 1e-3);
        const wpp = worldUnitsPerPixel(
          cameraController.camera,
          containerRef.current?.clientHeight ?? 720,
          dist,
        );
        snapGroup.quaternion.copy(cameraController.camera.quaternion);
        snapGroup.scale.setScalar(wpp * 14);
      }
      group.add(snapGroup);
    }
  }, [filletActive, chamferActive, filletVertices, filletHoveredVertex, filletSnappedDot, chamferVertices, chamferHoveredVertex, chamferSnappedDot, filletRadius, chamferDistance1, document, cameraController]);

  useEffect(() => {
    const group = filletGroupRef.current;
    if (!filletActive || (filletEdges.length === 0 && filletVertices.length === 0)) {
      while (group.children.length > 0) {
        group.remove(group.children[0]);
      }
      filletArrowRef.current = null;
      return;
    }

    let travelMm = 0;
    try {
      travelMm = userLengthMm(filletRadius || '0', parameterContext(document));
    } catch {}

    if (filletEdges.length === 0 && filletVertices.length > 0) {
      const v = filletVertices[filletVertices.length - 1];
      const origin = new THREE.Vector3(v.point[0], v.point[1], v.point[2]);
      const axis = v.cutAxis ?? v.tipAxis;
      const air = new THREE.Vector3(axis[0], axis[1], axis[2]).normalize();
      // Convex outer corner: drag inward (-air) to shave; Concave inner corner: drag outward (+air) into cavity to fill!
      const direction = v.concave ? air.clone() : air.clone().negate();
      const frame: FilletGizmoFrame = { origin, direction, air, convex: !v.concave };
      const arrow = syncFilletArrow(group, frame.origin, frame.direction, frame.air, frame.convex, travelMm);
      filletArrowRef.current = { arrow, arrows: [arrow], frame };
      if (cameraController) {
        poseExtrudeArrows([arrow], cameraController.camera, containerRef.current?.clientHeight ?? 720);
      }
      return;
    }

    const activeEdge = filletAnchorEdge ?? filletEdges[filletEdges.length - 1];
    const solid = solids.find((s) => s.bodyId === activeEdge.body);
    if (!solid) {
      filletArrowRef.current = null;
      return;
    }
    const edgeWire = solid.edges.find((e) => e.edgeName === activeEdge.name);
    if (!edgeWire) {
      filletArrowRef.current = null;
      return;
    }

    if (filletType === 'variable') {
      let travelEndMm = 0;
      try {
        travelEndMm = userLengthMm(filletRadiusEnd || '0', parameterContext(document));
      } catch {}
      const startPt = edgeWirePointAtFraction(edgeWire.points, 0.18);
      const endPt = edgeWirePointAtFraction(edgeWire.points, 0.82);
      const startFrame = filletGizmoFrame(edgeWire, solid, startPt);
      const endFrame = filletGizmoFrame(edgeWire, solid, endPt);
      if (!startFrame) {
        filletArrowRef.current = null;
        return;
      }
      const specs = [
        { origin: startFrame.origin, direction: startFrame.direction, normal: startFrame.air, convex: startFrame.convex, travel: travelMm, side: 1 as const },
        ...(endFrame
          ? [{ origin: endFrame.origin, direction: endFrame.direction, normal: endFrame.air, convex: endFrame.convex, travel: travelEndMm, side: 2 as const }]
          : []),
      ];
      const arrows = syncFilletArrows(group, specs);
      filletArrowRef.current = { arrow: arrows[0]!, arrows, frame: startFrame };
      if (cameraController) {
        poseExtrudeArrows(arrows, cameraController.camera, containerRef.current?.clientHeight ?? 720);
      }
      return;
    }

    if (filletType === 'twoDistances') {
      let d2Mm = 0;
      try {
        d2Mm = userLengthMm(filletDistance2 || '0', parameterContext(document));
      } catch {}
      const anchorVec = filletAnchor ? new THREE.Vector3(...filletAnchor) : null;
      const cFrame = chamferGizmoFrame(edgeWire, solid, anchorVec);
      if (!cFrame) {
        filletArrowRef.current = null;
        return;
      }
      const edgeIdx = filletEdges.findIndex((e) => e.body === activeEdge.body && e.name === activeEdge.name);
      const isSwapped = edgeIdx >= 0 ? Boolean(filletEdgeSwapped[edgeIdx]) : filletSwapped;
      const dir1 = isSwapped ? cFrame.uB : cFrame.uA;
      const n1 = isSwapped ? cFrame.nB : cFrame.nA;
      const dir2 = isSwapped ? cFrame.uA : cFrame.uB;
      const n2 = isSwapped ? cFrame.nA : cFrame.nB;
      const specs = [
        { origin: cFrame.origin, direction: dir1, normal: n1, convex: cFrame.convex, travel: travelMm, side: 1 as const },
        { origin: cFrame.origin, direction: dir2, normal: n2, convex: cFrame.convex, travel: d2Mm, side: 2 as const },
      ];
      const arrows = syncFilletArrows(group, specs);
      const baseFrame: FilletGizmoFrame = { origin: cFrame.origin, direction: dir1, air: cFrame.air, convex: cFrame.convex };
      filletArrowRef.current = { arrow: arrows[0]!, arrows, frame: baseFrame };
      if (cameraController) {
        poseExtrudeArrows(arrows, cameraController.camera, containerRef.current?.clientHeight ?? 720);
      }
      return;
    }

    const anchorVec = filletAnchor ? new THREE.Vector3(...filletAnchor) : null;
    const frame = filletGizmoFrame(edgeWire, solid, anchorVec);
    if (!frame) {
      filletArrowRef.current = null;
      return;
    }

    const arrow = syncFilletArrow(group, frame.origin, frame.direction, frame.air, frame.convex, travelMm);
    filletArrowRef.current = { arrow, arrows: [arrow], frame };
    if (cameraController) {
      poseExtrudeArrows([arrow], cameraController.camera, containerRef.current?.clientHeight ?? 720);
    }
  }, [filletActive, filletEdges, filletVertices, filletAnchor, filletAnchorEdge, solids, filletRadius, filletType, filletDistance2, filletSwapped, filletEdgeSwapped, filletRadiusEnd, document, cameraController]);

  const filletSwapBadges = useMemo<ChamferSwapBadgeAnchor[]>(() => {
    if (!filletActive || filletType !== 'twoDistances' || filletEdges.length === 0) return [];
    const out: ChamferSwapBadgeAnchor[] = [];
    for (let i = 0; i < filletEdges.length; i += 1) {
      const ref = filletEdges[i]!;
      const solid = solids.find((s) => s.bodyId === ref.body);
      if (!solid) continue;
      const wire = solid.edges.find((e) => e.edgeName === ref.name);
      if (!wire || wire.points.length < 6) continue;
      const mid = edgeWireMidpoint(wire.points);
      if (!mid) continue;
      out.push({
        index: i,
        worldPos: [mid.x, mid.y, mid.z],
        swapped: Boolean(filletEdgeSwapped[i]),
      });
    }
    return out;
  }, [filletActive, filletType, filletEdges, filletEdgeSwapped, solids]);

  useEffect(() => {
    const group = chamferPreviewRef.current;
    const clearChamferGroup = () => {
      while (group.children.length > 0) {
        const child = group.children[0] as THREE.Mesh;
        group.remove(child);
        if (child.geometry) child.geometry.dispose();
        const mat = child.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    };

    const clearOwnedChamferMask = () => {
      if (filletMaskOwnerRef.current !== 'chamfer') return;
      filletMaskOwnerRef.current = null;
      clearFilletMask();
      filletHiddenEdgesRef.current.clear();
      if (filletConvexSegsRef.current.size > 0) {
        filletConvexSegsRef.current.clear();
        filletMaskVersionRef.current += 1;
      }
      applyPullHideRef.current();
    };

    const recipe = documentRecipeKey(document);
    let justCommitted = false;
    if (chamferActive) {
      chamferWasActive.current = true;
      recipeWhileChamfer.current = recipe;
    } else if (chamferWasActive.current) {
      chamferWasActive.current = false;
      justCommitted = recipe !== recipeWhileChamfer.current;
      recipeWhileChamfer.current = recipe;
    }
    const decision = nextPreviewHold(chamferActive, justCommitted, chamferHold.current, kernelGeneration, kernelStatus);
    chamferHold.current = decision.hold;
    if (!chamferActive) {
      if (!decision.clear) {
        setExtrudePreviewBusy(group, [], true);
        return;
      }
      clearChamferGroup();
      setChamferSwapBadges([]);
      clearOwnedChamferMask();
      return;
    }

    clearChamferGroup();
    let d1Mm = 0;
    let d2Mm = 0;
    try {
      const ctx = parameterContext(document);
      d1Mm = userLengthMm(chamferDistance1 || '0', ctx);
      d2Mm = solidChamferMode === 'twoDistance' ? userLengthMm(chamferDistance2 || '0', ctx) : d1Mm;
    } catch {
      d1Mm = 0;
      d2Mm = 0;
    }
    if (!(d1Mm > 0) || !(d2Mm > 0) || chamferEdges.length === 0 || !!previewError) {
      setChamferSwapBadges([]);
      clearOwnedChamferMask();
      return;
    }

    const safeChamferD = chamferMeshSafeDistance(chamferEdges, solids);
    const maxReqD = Math.max(d1Mm, d2Mm);
    const meshScale = maxReqD > safeChamferD && safeChamferD > 0 ? safeChamferD / maxReqD : 1;
    const built = buildChamferPreview(
      chamferEdges,
      solids,
      d1Mm * meshScale,
      d2Mm * meshScale,
      solidChamferMode,
      chamferSwapped,
    );
    setChamferSwapBadges(built.swapBadges);
    // Always use real B-Rep kernel previews for Chamfer (never render a fake procedural mesh).
    built.geometry.dispose();
    clearOwnedChamferMask();
  }, [chamferActive, solidChamferMode, chamferEdges, chamferSwapped, chamferDistance1, chamferDistance2, solids, previewSolids, previewError, document, kernelStatus, kernelGeneration]);

  useEffect(() => {
    const group = chamferGroupRef.current;
    if (!chamferActive || (chamferEdges.length === 0 && chamferVertices.length === 0)) {
      while (group.children.length > 0) {
        group.remove(group.children[0]);
      }
      chamferArrowsRef.current = [];
      return;
    }

    let d1Mm = 0;
    let d2Mm = 0;
    try {
      const ctx = parameterContext(document);
      d1Mm = userLengthMm(chamferDistance1 || '0', ctx);
      d2Mm = solidChamferMode === 'twoDistance' ? userLengthMm(chamferDistance2 || '0', ctx) : d1Mm;
    } catch {}

    if (chamferEdges.length === 0 && chamferVertices.length > 0) {
      const v = chamferVertices[chamferVertices.length - 1];
      const origin = new THREE.Vector3(v.point[0], v.point[1], v.point[2]);
      const axis = v.cutAxis ?? v.tipAxis;
      const normal = new THREE.Vector3(axis[0], axis[1], axis[2]).normalize();
      const direction = v.concave ? normal.clone() : normal.clone().negate();
      chamferArrowsRef.current = syncMultiArrows(group, [
        { id: 1, origin, direction, normal, travel: d1Mm, convex: !v.concave },
      ]);
      if (cameraController && chamferArrowsRef.current.length > 0) {
        poseExtrudeArrows(chamferArrowsRef.current, cameraController.camera, containerRef.current?.clientHeight ?? 720);
      }
      return;
    }

    const activeEdge = chamferAnchorEdge ?? chamferEdges[chamferEdges.length - 1];
    const edgeIdx = chamferEdges.findIndex((e) => e.body === activeEdge.body && e.name === activeEdge.name);
    const isSwapped = solidChamferMode === 'twoDistance' && edgeIdx >= 0 && Boolean(chamferSwapped[edgeIdx]);
    const solid = solids.find((s) => s.bodyId === activeEdge.body);
    if (!solid) {
      while (group.children.length > 0) group.remove(group.children[0]);
      chamferArrowsRef.current = [];
      return;
    }
    const edgeWire = solid.edges.find((e) => e.edgeName === activeEdge.name);
    if (!edgeWire) {
      while (group.children.length > 0) group.remove(group.children[0]);
      chamferArrowsRef.current = [];
      return;
    }

    const anchorVec = chamferAnchor ? new THREE.Vector3(...chamferAnchor) : null;
    const frame = chamferGizmoFrame(edgeWire, solid, anchorVec);
    if (!frame) {
      while (group.children.length > 0) group.remove(group.children[0]);
      chamferArrowsRef.current = [];
      return;
    }

    if (solidChamferMode === 'twoDistance') {
      const dir1 = isSwapped ? frame.uB : frame.uA;
      const n1 = isSwapped ? frame.nB : frame.nA;
      const dir2 = isSwapped ? frame.uA : frame.uB;
      const n2 = isSwapped ? frame.nA : frame.nB;
      chamferArrowsRef.current = syncMultiArrows(group, [
        { id: 1, origin: frame.origin, direction: dir1, normal: n1, travel: d1Mm, convex: frame.convex },
        { id: 2, origin: frame.origin, direction: dir2, normal: n2, travel: d2Mm, convex: frame.convex },
      ]);
    } else {
      chamferArrowsRef.current = syncMultiArrows(group, [
        { id: 1, origin: frame.origin, direction: frame.direction, normal: frame.air, travel: d1Mm, convex: frame.convex },
      ]);
    }
    if (cameraController && chamferArrowsRef.current.length > 0) {
      poseExtrudeArrows(chamferArrowsRef.current, cameraController.camera, containerRef.current?.clientHeight ?? 720);
    }
  }, [chamferActive, solidChamferMode, chamferEdges, chamferVertices, chamferSwapped, chamferAnchor, chamferAnchorEdge, solids, chamferDistance1, chamferDistance2, document, cameraController]);

  useEffect(() => {
    const group = offsetArrowGroupRef.current;
    const clearArrow = () => {
      syncMultiArrows(group, []);
      offsetArrowsRef.current = [];
      offsetArrowRef.current = null;
    };
    if (sketchMode !== 'draw' || drawTool !== 'offset' || !offsetTarget || !sketchPlane || !activeSketchId) {
      clearArrow();
      return;
    }
    const sk = sketchById(document, activeSketchId);
    if (!sk) {
      clearArrow();
      return;
    }
    const ctx = parameterContext(document);
    const frame = computeOffsetFrame(sk, offsetTarget, ctx, offsetAnchorUv);
    if (!frame) {
      clearArrow();
      return;
    }
    const parseDist = (raw: string) => {
      try {
        return lengthMm(raw || '0', ctx);
      } catch {
        const n = Number(raw);
        return Number.isFinite(n) ? n : 0;
      }
    };
    const signedDist = parseDist(offsetDistance);
    const signedDist2 = offsetMode === 'twoSides' ? parseDist(offsetDistance2) : signedDist;
    const originWorld = fromPlaneUv(frame.origin, sketchPlane, sketchPlacement);
    const axisTip = fromPlaneUv(
      [frame.origin[0] + frame.axis[0], frame.origin[1] + frame.axis[1]],
      sketchPlane,
      sketchPlacement,
    );
    const posDir = axisTip.sub(originWorld).normalize();
    const { normal } = frameVectors(sketchPlane, sketchPlacement);
    const specs: {
      id: 1 | 2;
      origin: THREE.Vector3;
      direction: THREE.Vector3;
      normal: THREE.Vector3;
      travel: number;
      convex: boolean;
    }[] = [
      {
        id: 1,
        origin: originWorld,
        direction: posDir.clone().multiplyScalar(signedDist < 0 ? -1 : 1),
        normal,
        travel: Math.abs(signedDist),
        convex: false,
      },
    ];
    if (offsetMode === 'symmetric' || offsetMode === 'twoSides') {
      specs.push({
        id: 2 as const,
        origin: originWorld,
        direction: posDir.clone().multiplyScalar(-(signedDist2 < 0 ? -1 : 1)),
        normal,
        travel: Math.abs(signedDist2),
        convex: false,
      });
    }
    const arrows = syncMultiArrows(group, specs);
    if (cameraController && rendererRef.current && arrows.length > 0) {
      poseExtrudeArrows(arrows, cameraController.camera, rendererRef.current.domElement.clientHeight);
    }
    offsetArrowsRef.current = arrows;
    offsetArrowRef.current = arrows[0] ?? null;
  }, [sketchMode, drawTool, offsetTarget, offsetAnchorUv, offsetMode, offsetDistance, offsetDistance2, sketchPlane, sketchPlacement, activeSketchId, document]);

  useEffect(() => {
    const group = sketchToolArrowGroupRef.current;
    const clearArrows = () => {
      syncMultiArrows(group, []);
      sketchToolArrowsRef.current = [];
    };
    if (skPatPathActive && skPatPathPath && skPatPathPath.points.length >= 2 && sketchPlane) {
      const ctx = parameterContext(document);
      const { normal, x, y } = frameVectors(sketchPlane, sketchPlacement);
      const countNum = Math.max(1, Math.min(100, Math.round(Number(skPatPathCount) || 4)));
      let distMm = 0;
      try {
        distMm = userLengthMm(skPatPathDistance || '0', ctx);
      } catch {
        distMm = Number(skPatPathDistance) || 0;
      }
      const totalLen = pathLength2d(skPatPathPath.points, Boolean(skPatPathPath.closed));
      const startS = skPatPathStartPoint * totalLen;
      const sign = skPatPathFlip ? -1 : 1;
      const span =
        skPatPathSpacing === 'spacing' && countNum > 1
          ? Math.max(0, distMm) * (countNum - 1)
          : Math.max(0, distMm);
      const sample = samplePathFrame2d(skPatPathPath.points, Boolean(skPatPathPath.closed), startS + sign * span);
      if (sample) {
        const origin3 = fromPlaneUv(sample.point, sketchPlane, sketchPlacement);
        const dir3 = x
          .clone()
          .multiplyScalar(sample.tangent[0] * sign)
          .addScaledVector(y, sample.tangent[1] * sign)
          .normalize();
        const arrows = syncMultiArrows(group, [
          {
            id: 1,
            origin: origin3,
            direction: dir3,
            normal,
            travel: 0,
            convex: false,
          },
        ]);
        if (cameraController && rendererRef.current && arrows.length > 0) {
          poseExtrudeArrows(arrows, cameraController.camera, rendererRef.current.domElement.clientHeight);
        }
        sketchToolArrowsRef.current = arrows;
        markSceneDirtyRef.current?.();
        return;
      }
    }
    if (
      patternActive &&
      patternMode === 'distance' &&
      (patternObjectIds.length > 0 || patternSolidEdges.length > 0) &&
      sketchPlane &&
      activeSketchId
    ) {
      const sk = sketchById(document, activeSketchId);
      if (!sk) {
        clearArrows();
        return;
      }
      const virtPat = withVirtualSolidEdges(sk, patternSolidEdges);
      const effPatIds = [...patternObjectIds, ...virtPat.solidIds];
      const ctx = parameterContext(document);
      const { normal } = frameVectors(sketchPlane, sketchPlacement);
      const d1 = parseSketchLength(patternDist1, 0);
      const d2 = parseSketchLength(patternDist2, 0);
      let specs: Array<{
        id: 1 | 2;
        origin: THREE.Vector3;
        direction: THREE.Vector3;
        normal: THREE.Vector3;
        travel: number;
        convex?: boolean;
      }>;
      if (patternMode === 'distance') {
        const originUv = computePatternSelectionOrigin(virtPat.sketch, effPatIds, ctx);
        const originWorld = fromPlaneUv(originUv, sketchPlane, sketchPlacement);
        const uTip = fromPlaneUv([originUv[0] + 1, originUv[1]], sketchPlane, sketchPlacement);
        const vTip = fromPlaneUv([originUv[0], originUv[1] + 1], sketchPlane, sketchPlacement);
        const uDir = uTip.sub(originWorld).normalize();
        const vDir = vTip.sub(originWorld).normalize();
        // The first arrow dragged owns Axis 1, so the arrows follow that order.
        const stored = activePatternDistanceDirs(patternEditDirs, patternAxisSwap);
        const along = (dir: [number, number], fallback: THREE.Vector3) => {
          const tip = fromPlaneUv(
            [originUv[0] + dir[0], originUv[1] + dir[1]],
            sketchPlane,
            sketchPlacement,
          );
          const world = tip.sub(originWorld);
          if (world.lengthSq() < 1e-8) return fallback;
          return world.normalize();
        };
        const axis1Dir = along(stored.dir1, patternAxisSwap ? vDir : uDir);
        const axis2Dir = along(stored.dir2, patternAxisSwap ? uDir : vDir);
        specs = [
          {
            id: 1,
            origin: originWorld,
            direction: axis1Dir.clone().multiplyScalar(d1 < 0 ? -1 : 1),
            normal,
            travel: Math.abs(d1),
            convex: false,
          },
          {
            id: 2,
            origin: originWorld,
            direction: axis2Dir.clone().multiplyScalar(d2 < 0 ? -1 : 1),
            normal,
            travel: Math.abs(d2),
            convex: false,
          },
        ];
      } else {
        // First Point: the arrow rides the picked 1 -> 2 vector. The picks already
        // carry the direction, so the distance sign must not flip it again.
        const pairArrow = (
          id: 1 | 2,
          start: [number, number] | null | undefined,
          end: [number, number] | null | undefined,
        ) => {
          if (!start || !end) return null;
          const from = fromPlaneUv(start, sketchPlane, sketchPlacement);
          const to = fromPlaneUv(end, sketchPlane, sketchPlacement);
          const direction = to.sub(from);
          const travel = direction.length();
          if (travel < 1e-6) return null;
          return {
            id,
            origin: from,
            direction: direction.normalize(),
            normal,
            travel,
            convex: false,
          };
        };
        specs = [];
        const one = pairArrow(1, patternAxis1Start?.uv ?? null, patternAxis1End?.uv ?? null);
        const two = pairArrow(2, patternAxis2Start?.uv ?? null, patternAxis2End?.uv ?? null);
        if (one) specs.push(one);
        if (two) specs.push(two);
        if (specs.length === 0) {
          clearArrows();
          return;
        }
      }
      const arrows = syncMultiArrows(group, specs);
      if (cameraController && rendererRef.current && arrows.length > 0) {
        poseExtrudeArrows(arrows, cameraController.camera, rendererRef.current.domElement.clientHeight);
      }
      sketchToolArrowsRef.current = arrows;
      return;
    }
    if (!cornerToolActive || !cornerPreview || cornerPreview.arrows.length === 0 || !sketchPlane) {
      clearArrows();
      return;
    }
    const { normal } = frameVectors(sketchPlane, sketchPlacement);
    const specs = cornerPreview.arrows.map((frame) => {
      const originWorld = fromPlaneUv(frame.origin, sketchPlane, sketchPlacement);
      const tipWorld = fromPlaneUv(
        [frame.origin[0] + frame.axis[0], frame.origin[1] + frame.axis[1]],
        sketchPlane,
        sketchPlacement,
      );
      const dirWorld = tipWorld.sub(originWorld).normalize();
      return {
        id: frame.id,
        origin: originWorld,
        direction: dirWorld,
        normal,
        travel: frame.travel,
        convex: Boolean(frame.convex),
      };
    });
    const arrows = syncMultiArrows(group, specs);
    if (cameraController && rendererRef.current && arrows.length > 0) {
      poseExtrudeArrows(arrows, cameraController.camera, rendererRef.current.domElement.clientHeight);
    }
    sketchToolArrowsRef.current = arrows;
  }, [
    patternActive,
    patternMode,
    patternAxisSwap,
    patternEditDirs,
    patternObjectIds,
    patternSolidEdges,
    patternDist1,
    patternDist2,
    patternAxis1Start,
    patternAxis1End,
    patternAxis2Start,
    patternAxis2End,
    activeSketchId,
    document,
    cornerToolActive,
    cornerPreview,
    sketchPlane,
    sketchPlacement,
    cameraController,
    skPatPathActive,
    skPatPathPath,
    skPatPathCount,
    skPatPathDistance,
    skPatPathSpacing,
    skPatPathStartPoint,
    skPatPathFlip,
  ]);

  useEffect(() => {
    const group = moveGroupRef.current;
    const hasTargetPick = moveTarget === 'faces' ? moveFaces.length > 0 : moveBodyIds.length > 0;
    const previewOnly = moveActive && moveTarget === 'body' && !hasTargetPick && !!moveHoverPivot;
    const planted = moveActive && hasTargetPick && !!movePivot;
    if (moveType === 'pointToPoint' || (!previewOnly && !planted)) {
      while (group.children.length > 0) group.remove(group.children[0]);
      if (moveGizmoRef.current) {
        moveGizmoRef.current.dispose();
        moveGizmoRef.current = null;
      }
      return;
    }

    const ctx = parameterContext(document);
    let tx = 0, ty = 0, tz = 0, rx = 0, ry = 0, rz = 0;
    if (planted) {
      try { tx = lengthMm(moveTx || '0', ctx); } catch {}
      try { ty = lengthMm(moveTy || '0', ctx); } catch {}
      try { tz = lengthMm(moveTz || '0', ctx); } catch {}
      try { rx = angleDeg(moveRx || '0', ctx); } catch {}
      try { ry = angleDeg(moveRy || '0', ctx); } catch {}
      try { rz = angleDeg(moveRz || '0', ctx); } catch {}
    }

    const basePivot = planted ? movePivot! : moveHoverPivot!;
    const origin: [number, number, number] = [
      basePivot[0] + tx,
      basePivot[1] + ty,
      basePivot[2] + tz,
    ];

    if (!moveGizmoRef.current) {
      const gizmo = createMoveGizmo(origin);
      group.add(gizmo.group);
      moveGizmoRef.current = gizmo;
    } else {
      moveGizmoRef.current.setOrigin(origin);
    }
    moveGizmoRef.current.setAnglesDeg(rx, ry, rz);
    if (cameraController && rendererRef.current) {
      moveGizmoRef.current.pose(cameraController.camera, rendererRef.current.domElement.clientHeight);
    }
    markSceneDirtyRef.current();
  }, [moveActive, moveType, moveTarget, moveBodyId, moveBodyIds, moveFaces, movePivot, moveHoverPivot, moveTx, moveTy, moveTz, moveRx, moveRy, moveRz, document, cameraController]);

  useEffect(() => {
    const sync = () => {
      if (!cameraController || !rendererRef.current) return;
      syncTextOverlay(
        textOverlayGroupRef.current,
        useDocumentStore.getState().document,
        cameraController.camera,
        rendererRef.current.domElement.clientHeight,
      );
      const depthGeom = textDepthArrowGeometry(useTextSession.getState());
      const depthSpecs = depthGeom
        ? [
            {
              id: 0,
              origin: new THREE.Vector3(...depthGeom.origin),
              direction: new THREE.Vector3(...depthGeom.dir).normalize(),
              normal: new THREE.Vector3(...depthGeom.dir).normalize(),
              travel: depthGeom.distance,
            },
          ]
        : [];
      textDepthArrowsRef.current = syncMultiArrows(textDepthArrowGroupRef.current, depthSpecs);
      if (textDepthArrowsRef.current.length) {
        poseExtrudeArrows(
          textDepthArrowsRef.current,
          cameraController.camera,
          rendererRef.current.domElement.clientHeight,
        );
      }
      markSceneDirtyRef.current();
    };
    sync();
    const unsubText = useTextSession.subscribe(sync);
    const unsubDoc = useDocumentStore.subscribe(sync);
    const unsubKernel = useKernelStore.subscribe((k) => {
      const pending = useTextSession.getState().pendingSolidPreview;
      if (
        pending &&
        k.generation > pending.prevGen &&
        k.status !== 'regenerating' &&
        k.status !== 'loading_model'
      ) {
        useTextSession.getState().clearPendingSolidPreview();
      } else {
        sync();
      }
    });
    return () => {
      unsubText();
      unsubDoc();
      unsubKernel();
    };
  }, [cameraController]);

  useEffect(() => {
    const syncCalibrate = () => {
      if (!cameraController || !rendererRef.current) return;
      syncCalibrateOverlay(
        calibrateOverlayGroupRef.current,
        cameraController.camera,
        rendererRef.current.domElement.clientHeight,
      );
    };
    syncCalibrate();
    const unsubCal = useCalibrateStore.subscribe(syncCalibrate);
    return () => {
      unsubCal();
    };
  }, [cameraController]);

  useEffect(() => {
    const syncAssets = () => {
      if (!cameraController || !rendererRef.current) return;
      syncAssetPlaceOverlay(
        assetPlaceOverlayGroupRef.current,
        cameraController.camera,
        rendererRef.current.domElement.clientHeight,
        syncAssets,
      );
      syncSketchCanvasesOverlay(
        sketchCanvasGroupRef.current,
        useDocumentStore.getState().document,
        syncAssets,
      );
    };
    syncAssets();
    const unsubPlace = useAssetPlaceStore.subscribe(syncAssets);
    const unsubDoc = useDocumentStore.subscribe(syncAssets);
    let prevCanvasHover = useSelectionStore.getState().hoveredCanvas;
    let prevCanvasSel = useSelectionStore.getState().items.find((i) => i.kind === 'canvas') ?? null;
    const unsubSel = useSelectionStore.subscribe((state) => {
      const nextHover = state.hoveredCanvas;
      const nextSel = state.items.find((i) => i.kind === 'canvas') ?? null;
      if (nextHover !== prevCanvasHover || nextSel !== prevCanvasSel) {
        prevCanvasHover = nextHover;
        prevCanvasSel = nextSel;
        syncAssets();
      }
    });
    return () => {
      unsubPlace();
      unsubDoc();
      unsubSel();
    };
  }, [cameraController]);

  useEffect(() => {
    const group = sketchMoveGroupRef.current;
    const active =
      sketchMode === 'draw' &&
      drawTool === 'sketchMove' &&
      !!sketchPlane &&
      sketchMoveIds.length > 0 &&
      !!sketchMovePivot;
    if (!active) {
      while (group.children.length > 0) group.remove(group.children[0]);
      if (sketchMoveGizmoRef.current) {
        sketchMoveGizmoRef.current.dispose();
        sketchMoveGizmoRef.current = null;
      }
      return;
    }

    const frame = frameVectors(sketchPlane, sketchPlacement);
    const axes = { u: frame.x, v: frame.y, normal: frame.normal };
    const originVec = fromPlaneUv(
      [sketchMovePivot[0] + sketchMoveTx, sketchMovePivot[1] + sketchMoveTy],
      sketchPlane,
      sketchPlacement,
    );
    const origin: [number, number, number] = [originVec.x, originVec.y, originVec.z];

    if (!sketchMoveGizmoRef.current) {
      const gizmo = createMoveGizmo(origin, { planeAxes: axes });
      group.add(gizmo.group);
      sketchMoveGizmoRef.current = gizmo;
    } else {
      sketchMoveGizmoRef.current.setPlaneAxes(axes);
      sketchMoveGizmoRef.current.setOrigin(origin);
    }
    sketchMoveGizmoRef.current.setRingAngleDeg(2, sketchMoveAngle);
  }, [sketchMode, drawTool, sketchPlane, sketchPlacement, sketchMoveIds, sketchMovePivot, sketchMoveTx, sketchMoveTy, sketchMoveAngle]);

  useEffect(() => {
    const group = patternCircAngleGroupRef.current;
    const disposeWheel = () => {
      if (!patternCircAngleGizmoRef.current) return;
      group.remove(patternCircAngleGizmoRef.current.group);
      patternCircAngleGizmoRef.current.dispose();
      patternCircAngleGizmoRef.current = null;
    };
    const show =
      patternCircActive &&
      patternCircType !== 'full' &&
      !!sketchPlane &&
      !!patternCircCenter;
    if (!show || !sketchPlane || !patternCircCenter) {
      disposeWheel();
      return;
    }
    const frame = frameVectors(sketchPlane, sketchPlacement);
    const originVec = fromPlaneUv(patternCircCenter, sketchPlane, sketchPlacement);
    let gizmo = patternCircAngleGizmoRef.current;
    if (!gizmo) {
      gizmo = createAngleGizmo();
      group.add(gizmo.group);
      patternCircAngleGizmoRef.current = gizmo;
    }
    gizmo.setFrame(
      [originVec.x, originVec.y, originVec.z],
      [frame.x.x, frame.x.y, frame.x.z],
      [frame.y.x, frame.y.y, frame.y.z],
      [frame.normal.x, frame.normal.y, frame.normal.z],
    );
    gizmo.setAngleDeg(patternCircWheelDegrees(patternCircAngle, patternCircType, patternCircFlip));
    if (cameraController && rendererRef.current) {
      gizmo.pose(cameraController.camera, rendererRef.current.domElement.clientHeight);
    }
  }, [
    patternCircActive,
    patternCircType,
    patternCircAngle,
    patternCircFlip,
    patternCircCenter,
    sketchPlane,
    sketchPlacement,
    cameraController,
  ]);

  // Instant 60fps 3D preview, 3D drag arrows, 3D rotation wheel, and axis/point overlays
  // for Solid Rectangular Pattern and Solid Circular Pattern.
  useEffect(() => {
    const previewGroup = solidPatternPreviewGroupRef.current;
    const overlayGroup = solidPatternOverlayGroupRef.current;
    const arrowGroup = solidPatternRectArrowGroupRef.current;
    const wheelGroup = solidPatternCircAngleGroupRef.current;

    const clearArrows = () => {
      syncMultiArrows(arrowGroup, []);
      solidPatternRectArrowsRef.current = [];
    };
    const disposeWheel = () => {
      if (!solidPatternCircAngleGizmoRef.current) return;
      wheelGroup.remove(solidPatternCircAngleGizmoRef.current.group);
      solidPatternCircAngleGizmoRef.current.dispose();
      solidPatternCircAngleGizmoRef.current = null;
    };

    if (!patRectActive && !patCircActive && !patPathActive) {
      clearSolidPatternGroup(previewGroup);
      clearSolidPatternGroup(overlayGroup);
      clearArrows();
      disposeWheel();
      if (!revolveActive) {
        const axisGroup = constructionAxisGroupRef.current;
        while (axisGroup.children.length > 0) {
          const obj = axisGroup.children[0]!;
          axisGroup.remove(obj);
        }
        axisGroup.visible = false;
      }
      return;
    }

    const accentHex = new THREE.Color(themeColor('palette-solid') || '#f3dca2').getHex();
    const ctx = parameterContext(document);

    if (patRectActive) {
      disposeWheel();
      const ax1 = resolvePatternAxis3d(document, patRectAxis1, ctx, 'x');
      const dir2Vec = patRectAxis2
        ? resolvePatternAxis3d(document, patRectAxis2, ctx, 'y').direction
        : defaultOrthogonalDir(ax1.direction);
      const dir3Vec = patRectAxis3
        ? resolvePatternAxis3d(document, patRectAxis3, ctx, 'z').direction
        : defaultThirdOrthogonalDir(ax1.direction, dir2Vec);
      const c1 = evalPatternCount(patRectCount1, ctx, 3);
      const c2 = evalPatternCount(patRectCount2, ctx, 1);
      const c3 = patRectShowAxis3 ? evalPatternCount(patRectCount3, ctx, 1) : 1;
      let d1 = 0;
      let d2 = 0;
      let d3 = 0;
      try {
        d1 = lengthMm(patRectDist1 || '0', ctx);
      } catch {
        d1 = Number(patRectDist1) || 0;
      }
      try {
        d2 = lengthMm(patRectDist2 || '0', ctx);
      } catch {
        d2 = Number(patRectDist2) || 0;
      }
      if (patRectShowAxis3) {
        try {
          d3 = lengthMm(patRectDist3 || '0', ctx);
        } catch {
          d3 = Number(patRectDist3) || 0;
        }
      }

      if (patRectType === 'bodies' && patRectBodyIds.length > 0) {
        const translations = computeRectPatternTranslations({
          dir1: ax1.direction,
          count1: c1,
          distance1: d1,
          spacingType1: patRectSp1,
          directionType1: patRectDir1,
          dir2: dir2Vec,
          count2: c2,
          distance2: d2,
          spacingType2: patRectSp2,
          directionType2: patRectDir2,
          dir3: dir3Vec,
          count3: c3,
          distance3: d3,
          spacingType3: patRectSp2,
          directionType3: patRectDir2,
        });
        syncSolidRectPatternPreview(previewGroup, solids, patRectBodyIds, translations, accentHex);
      } else {
        clearSolidPatternGroup(previewGroup);
      }

      // Overlay picked start/end points & guide lines for Between Points / First Point
      syncSolidPatternOverlay(overlayGroup, {
        points: [
          { start: patRectAxis1Start, end: patRectAxis1End, liveEnd: patRectDraggingAxis1End },
          { start: patRectAxis2Start, end: patRectAxis2End, liveEnd: patRectDraggingAxis2End },
          ...(patRectShowAxis3
            ? [{ start: patRectAxis3Start, end: patRectAxis3End, liveEnd: patRectDraggingAxis3End }]
            : []),
        ],
        accentHex,
      });

      // 3D drag arrows on selected body center in Distance mode
      const hasObjects = patRectType === 'bodies' ? patRectBodyIds.length > 0 : patRectFaces.length > 0;
      const bodyList =
        patRectType === 'bodies'
          ? patRectBodyIds
          : [...new Set(patRectFaces.map((f) => f.bodyId))];
      const center = bodiesSelectionCenter(solids, bodyList);
      const arrowSpecs: Parameters<typeof syncMultiArrows>[1] = [];

      if (hasObjects && patRectMode === 'distance') {
        const u1 = new THREE.Vector3(...ax1.direction).normalize();
        const u2 = new THREE.Vector3(...dir2Vec).normalize();
        const u3 = new THREE.Vector3(...dir3Vec).normalize();
        const normal = u1.clone().cross(u2);
        if (normal.lengthSq() < 1e-6) normal.set(0, 0, 1);
        else normal.normalize();

        arrowSpecs.push({
          id: 1,
          origin: center.clone(),
          direction: u1.clone().multiplyScalar(d1 < 0 ? -1 : 1),
          normal,
          travel: Math.abs(d1),
          convex: false,
        });
        arrowSpecs.push({
          id: 2,
          origin: center.clone(),
          direction: u2.clone().multiplyScalar(d2 < 0 ? -1 : 1),
          normal,
          travel: Math.abs(d2),
          convex: false,
        });
        if (patRectShowAxis3) {
          arrowSpecs.push({
            id: 3,
            origin: center.clone(),
            direction: u3.clone().multiplyScalar(d3 < 0 ? -1 : 1),
            normal: u1,
            travel: Math.abs(d3),
            convex: false,
          });
        }
      }

      if (arrowSpecs.length > 0) {
        const arrows = syncMultiArrows(arrowGroup, arrowSpecs);
        if (cameraController && rendererRef.current && arrows.length > 0) {
          poseExtrudeArrows(arrows, cameraController.camera, rendererRef.current.domElement.clientHeight);
        }
        solidPatternRectArrowsRef.current = arrows;
      } else {
        clearArrows();
      }
      // Show pickable Origin X/Y/Z axes when Origin button is toggled on in Rectangular Pattern
      const axisGroup = constructionAxisGroupRef.current;
      if (pluginShowOriginPicker) {
        while (axisGroup.children.length > 0) {
          const obj = axisGroup.children[0]!;
          axisGroup.remove(obj);
          obj.traverse((child) => {
            const m = child as THREE.Mesh | THREE.Line;
            if (m.geometry) m.geometry.dispose();
            const mat = m.material;
            if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
            else if (mat) mat.dispose();
          });
        }
        axisGroup.visible = true;
        const axisSpecs: {
          id: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z';
          dir: [number, number, number];
          color: string;
          key: 'x' | 'y' | 'z';
        }[] = [
          { id: 'dat_axis_x', dir: [1, 0, 0], color: '#ef4444', key: 'x' },
          { id: 'dat_axis_y', dir: [0, -1, 0], color: '#22c55e', key: 'y' },
          { id: 'dat_axis_z', dir: [0, 0, 1], color: '#3b82f6', key: 'z' },
        ];
        for (const spec of axisSpecs) {
          const isSelected = patRectAxis1.kind === 'datum' && patRectAxis1.axis === spec.key;
          const isHoveredAx = pluginHoverDatumAxis === spec.key;
          const dVec = new THREE.Vector3(...spec.dir);
          // Unit-space geometry aligned with the 3 Origin planes (+X, -Y, +Z)
          const hitGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.2, 8);
          const hitMat = new THREE.MeshBasicMaterial({
            color: isHoveredAx ? '#ffffff' : spec.color,
            transparent: true,
            opacity: isHoveredAx ? 0.5 : isSelected ? 0.35 : 0.1,
            depthWrite: false,
          });
          const hitMesh = new THREE.Mesh(hitGeo, hitMat);
          hitMesh.position.copy(dVec.clone().multiplyScalar(0.6));
          hitMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dVec);
          hitMesh.userData = { datumAxisId: spec.id };
          hitMesh.renderOrder = 60;
          axisGroup.add(hitMesh);

          const lineGeo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(0, 0, 0),
            dVec.clone().multiplyScalar(1.12),
          ]);
          const lineMat = new THREE.LineBasicMaterial({
            color: isHoveredAx ? '#ffffff' : spec.color,
            depthTest: false,
            transparent: true,
            opacity: isHoveredAx || isSelected ? 1 : 0.9,
          });
          const line = new THREE.Line(lineGeo, lineMat);
          line.renderOrder = 61;
          axisGroup.add(line);

          const tipGeo = new THREE.ConeGeometry(0.055, 0.16, 10);
          const tipMat = new THREE.MeshBasicMaterial({
            color: isHoveredAx ? '#ffffff' : spec.color,
            depthTest: false,
          });
          const tip = new THREE.Mesh(tipGeo, tipMat);
          tip.position.copy(dVec.clone().multiplyScalar(1.05));
          tip.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dVec);
          tip.userData = { datumAxisId: spec.id };
          tip.renderOrder = 62;
          axisGroup.add(tip);
        }
      } else if (!revolveActive) {
        while (axisGroup.children.length > 0) {
          const obj = axisGroup.children[0]!;
          axisGroup.remove(obj);
        }
        axisGroup.visible = false;
      }
      return;
    }

    if (patPathActive) {
      disposeWheel();
      syncSolidPathOverlay(overlayGroup, {
        pathPoints: patPathPath?.points ?? null,
        pathClosed: Boolean(patPathPath?.closed),
        hoveredPoints: patPathHoveredPath?.points ?? null,
        hoveredClosed: Boolean(patPathHoveredPath?.closed),
        accentHex,
      });

      const count = evalPatternCount(patPathCount, ctx, 4);
      let distMm = 0;
      try {
        distMm = userLengthMm(patPathDistance || '0', ctx);
      } catch {
        distMm = Number(patPathDistance) || 0;
      }

      if (patPathPath && patPathPath.points.length >= 2) {
        const totalLen = pathPolylineLength(patPathPath.points, Boolean(patPathPath.closed));
        const startS = patPathStartPoint * totalLen;
        const sign = patPathFlip ? -1 : 1;
        const span =
          patPathSpacing === 'spacing' && count > 1
            ? Math.max(0, distMm) * (count - 1)
            : Math.max(0, distMm);
        const arrowS = startS + sign * span;
        const sample = samplePathPointAndTangent(patPathPath.points, Boolean(patPathPath.closed), arrowS);
        if (sample) {
          const dir = new THREE.Vector3(
            sample.tangent[0] * sign,
            sample.tangent[1] * sign,
            sample.tangent[2] * sign,
          ).normalize();
          const norm = new THREE.Vector3(...sample.normal).normalize();
          const arrows = syncMultiArrows(arrowGroup, [
            {
              id: 1,
              origin: new THREE.Vector3(...sample.point),
              direction: dir,
              normal: norm,
              travel: 0,
              convex: false,
            },
          ]);
          if (cameraController && rendererRef.current && arrows.length > 0) {
            poseExtrudeArrows(arrows, cameraController.camera, rendererRef.current.domElement.clientHeight);
          }
          solidPatternRectArrowsRef.current = arrows;
        } else {
          clearArrows();
        }
      } else {
        clearArrows();
      }

      if (patPathType === 'bodies' && patPathBodyIds.length > 0 && patPathPath && patPathPath.points.length >= 2) {
        const selCenter = bodiesSelectionCenter(solids, patPathBodyIds);
        const transforms = computePathPatternTransforms({
          points: patPathPath.points,
          closed: Boolean(patPathPath.closed),
          count,
          distance: distMm,
          spacingType: patPathSpacing,
          directionType: patPathDirection,
          orientation: patPathOrientation,
          objectCenter: [selCenter.x, selCenter.y, selCenter.z],
          startPoint: patPathStartPoint,
          flip: patPathFlip,
        });
        syncSolidPathPatternPreview(previewGroup, solids, patPathBodyIds, transforms, accentHex);
      } else if (patPathType === 'faces' && patPathFaces.length > 0 && patPathPath && patPathPath.points.length >= 2) {
        if (previewSolids && previewSolids.length > 0) {
          clearSolidPatternGroup(previewGroup);
        } else {
          let sx = 0;
          let sy = 0;
          let sz = 0;
          for (const f of patPathFaces) {
            sx += f.at[0];
            sy += f.at[1];
            sz += f.at[2];
          }
          const faceCenter: [number, number, number] = [
            sx / patPathFaces.length,
            sy / patPathFaces.length,
            sz / patPathFaces.length,
          ];
          const transforms = computePathPatternTransforms({
            points: patPathPath.points,
            closed: Boolean(patPathPath.closed),
            count,
            distance: distMm,
            spacingType: patPathSpacing,
            directionType: patPathDirection,
            orientation: patPathOrientation,
            objectCenter: faceCenter,
            startPoint: patPathStartPoint,
            flip: patPathFlip,
          });
          syncSolidPathFacePatternPreview(previewGroup, solids, patPathFaces, transforms, accentHex);
        }
      } else {
        clearSolidPatternGroup(previewGroup);
      }
      markSceneDirtyRef.current?.();
      return;
    }

    // Solid Circular Pattern active
    clearArrows();
    const resolvedAxis = patCircAxis ? resolvePatternAxis3d(document, patCircAxis, ctx, 'z') : null;
    const bodyList =
      patCircType === 'bodies'
        ? patCircBodyIds
        : [...new Set(patCircFaces.map((f) => f.bodyId))];
    const center = bodiesSelectionCenter(solids, bodyList);

    syncSolidPatternOverlay(overlayGroup, {
      axis: resolvedAxis,
      axisCenter: bodyList.length > 0 ? center : undefined,
      accentHex,
    });

    if (patCircType === 'bodies' && patCircBodyIds.length > 0 && resolvedAxis) {
      const count = evalPatternCount(patCircCount, ctx, 4);
      let sweepDeg = 180;
      try {
        sweepDeg = angleDeg(patCircAngle || '180', ctx);
      } catch {
        sweepDeg = Number(patCircAngle) || 180;
      }
      const angles = computeCircPatternAnglesDeg(count, patCircPatternType, sweepDeg, patCircFlip);
      syncSolidCircPatternPreview(previewGroup, solids, patCircBodyIds, resolvedAxis, angles, accentHex);
    } else {
      clearSolidPatternGroup(previewGroup);
    }

    // 3D Rotation Wheel Gizmo for Angle & Symmetric modes
    const hasObjects = patCircType === 'bodies' ? patCircBodyIds.length > 0 : patCircFaces.length > 0;
    if (hasObjects && resolvedAxis && patCircPatternType !== 'full') {
      const axisOrigin = new THREE.Vector3(...resolvedAxis.origin);
      const axisNormal = new THREE.Vector3(...resolvedAxis.direction).normalize();
      // Project body center onto the axis so the wheel sits cleanly next to the patterned part
      const t = center.clone().sub(axisOrigin).dot(axisNormal);
      const wheelOrigin = axisOrigin.clone().addScaledVector(axisNormal, t);
      const radial = center.clone().sub(wheelOrigin);
      let u: THREE.Vector3;
      if (radial.lengthSq() > 1e-4) {
        u = radial.normalize();
      } else {
        const hint = Math.abs(axisNormal.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
        u = hint.clone().cross(axisNormal).normalize();
      }
      const v = axisNormal.clone().cross(u).normalize();

      let gizmo = solidPatternCircAngleGizmoRef.current;
      if (!gizmo) {
        gizmo = createAngleGizmo();
        wheelGroup.add(gizmo.group);
        solidPatternCircAngleGizmoRef.current = gizmo;
      }
      gizmo.setFrame(
        [wheelOrigin.x, wheelOrigin.y, wheelOrigin.z],
        [u.x, u.y, u.z],
        [v.x, v.y, v.z],
        [axisNormal.x, axisNormal.y, axisNormal.z],
      );
      gizmo.setAngleDeg(solidPatternCircWheelDegrees(patCircAngle, patCircPatternType, patCircFlip));
      if (cameraController && rendererRef.current) {
        gizmo.pose(cameraController.camera, rendererRef.current.domElement.clientHeight);
      }
    } else {
      disposeWheel();
    }

    // Show pickable Origin X/Y/Z axes when Origin button is toggled on in Circular Pattern
    const axisGroup = constructionAxisGroupRef.current;
    if (patCircShowOriginAxes) {
      while (axisGroup.children.length > 0) {
        const obj = axisGroup.children[0];
        axisGroup.remove(obj);
        obj.traverse((child) => {
          const m = child as THREE.Mesh | THREE.Line;
          if (m.geometry) m.geometry.dispose();
          const mat = m.material;
          if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
          else if (mat) mat.dispose();
        });
      }
      axisGroup.visible = true;
      const axisSpecs: {
        id: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z';
        dir: [number, number, number];
        color: string;
        key: 'x' | 'y' | 'z';
      }[] = [
        { id: 'dat_axis_x', dir: [1, 0, 0], color: '#ef4444', key: 'x' },
        { id: 'dat_axis_y', dir: [0, -1, 0], color: '#22c55e', key: 'y' },
        { id: 'dat_axis_z', dir: [0, 0, 1], color: '#3b82f6', key: 'z' },
      ];
      for (const spec of axisSpecs) {
        const isSelected = patCircAxis?.kind === 'datum' && patCircAxis.axis === spec.key;
        const isHoveredAx = pluginHoverDatumAxis === spec.key;
        const dVec = new THREE.Vector3(...spec.dir);
        // Unit-space geometry aligned with the 3 Origin planes (+X, -Y, +Z)
        const hitGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.2, 8);
        const hitMat = new THREE.MeshBasicMaterial({
          color: isHoveredAx ? '#ffffff' : spec.color,
          transparent: true,
          opacity: isHoveredAx ? 0.5 : isSelected ? 0.35 : 0.1,
          depthWrite: false,
        });
        const hitMesh = new THREE.Mesh(hitGeo, hitMat);
        hitMesh.position.copy(dVec.clone().multiplyScalar(0.6));
        hitMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dVec);
        hitMesh.userData = { datumAxisId: spec.id };
        hitMesh.renderOrder = 60;
        axisGroup.add(hitMesh);

        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, 0),
          dVec.clone().multiplyScalar(1.12),
        ]);
        const lineMat = new THREE.LineBasicMaterial({
          color: isHoveredAx ? '#ffffff' : spec.color,
          depthTest: false,
          transparent: true,
          opacity: isHoveredAx || isSelected ? 1 : 0.9,
        });
        const line = new THREE.Line(lineGeo, lineMat);
        line.renderOrder = 61;
        axisGroup.add(line);

        const tipGeo = new THREE.ConeGeometry(0.055, 0.16, 10);
        const tipMat = new THREE.MeshBasicMaterial({
          color: isHoveredAx ? '#ffffff' : spec.color,
          depthTest: false,
        });
        const tip = new THREE.Mesh(tipGeo, tipMat);
        tip.position.copy(dVec.clone().multiplyScalar(1.05));
        tip.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dVec);
        tip.userData = { datumAxisId: spec.id };
        tip.renderOrder = 62;
        axisGroup.add(tip);
      }
    } else if (!revolveActive) {
      while (axisGroup.children.length > 0) {
        const obj = axisGroup.children[0];
        axisGroup.remove(obj);
      }
      axisGroup.visible = false;
    }
  }, [
    patRectActive,
    patRectMode,
    patRectType,
    patRectBodyIds,
    patRectFaces,
    patRectAxis1,
    patRectCount1,
    patRectDist1,
    patRectSp1,
    patRectDir1,
    patRectAxis2,
    patRectCount2,
    patRectDist2,
    patRectSp2,
    patRectDir2,
    patRectAxis1Start,
    patRectAxis1End,
    patRectAxis2Start,
    patRectAxis2End,
    patRectShowAxis3,
    patRectAxis3,
    patRectCount3,
    patRectDist3,
    patRectAxis3Start,
    patRectAxis3End,
    pluginShowOriginPicker,
    pluginHoverDatumAxis,
    patCircActive,
    patCircType,
    patCircBodyIds,
    patCircFaces,
    patCircAxis,
    patCircCount,
    patCircPatternType,
    patCircAngle,
    patCircFlip,
    patCircShowOriginAxes,
    patPathActive,
    patPathType,
    patPathBodyIds,
    patPathFaces,
    patPathPath,
    patPathHoveredPath,
    patPathCount,
    patPathDistance,
    patPathSpacing,
    patPathDirection,
    patPathOrientation,
    patPathStartPoint,
    patPathFlip,
    revolveActive,
    solids,
    document,
    cameraController,
    themeMode,
    themeOverrides,
  ]);

  useEffect(() => {
    useMoveStore.getState().clearHoldingTransform();
  }, [solids]);

  const copySourceBodyIds =
    moveActive && moveTarget === 'body' && moveCopy && moveBodyIds.length > 0 && movePivot
      ? moveBodyIds
      : !moveActive && moveHoldingTransform?.copy
        ? moveHoldingTransform.bodyIds
        : [];
  const copySourceKey = copySourceBodyIds.join(',');

  useEffect(() => {
    const group = moveCopyGroupRef.current;
    const clearCopy = () => {
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh | Line2;
        group.remove(obj);
        if ('geometry' in obj && obj.geometry) obj.geometry.dispose();
        if ('material' in obj && obj.material) {
          const mat = obj.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      }
      group.matrixAutoUpdate = true;
      group.position.set(0, 0, 0);
      group.rotation.set(0, 0, 0);
      group.scale.set(1, 1, 1);
      group.updateMatrix();
    };
    clearCopy();
    if (copySourceBodyIds.length === 0) return clearCopy;

    const resolution = new THREE.Vector2();
    rendererRef.current?.getSize(resolution);
    if (resolution.x < 1) resolution.set(window.innerWidth, window.innerHeight);

    const copyFaceStyle = solidFaceStyle({ selected: false, pointer: false, lit: false });
    for (const copyId of copySourceBodyIds) {
      const solid = displaySolids.find((item) => item.bodyId === copyId);
      if (!solid) continue;

      for (const face of solid.faces) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
        geom.setAttribute('normal', new THREE.BufferAttribute(face.normals, 3));
        geom.setIndex(new THREE.BufferAttribute(face.indices, 1));
        if (!hasKernelNormals(face.normals, face.positions.length)) {
          geom.computeVertexNormals();
        }
        ensureBoxProjectedUvs(geom);
        const copyAppearance =
          document.faceAppearances?.[copyId]?.[face.faceName] ??
          document.bodies[copyId]?.appearance;
        const mat = new THREE.MeshStandardMaterial({
          color: copyFaceStyle.color,
          opacity: 0.92,
          transparent: true,
          roughness: 0.34,
          metalness: 0.12,
          envMapIntensity: 0.22,
          side: THREE.DoubleSide,
        });
        if (copyAppearance) {
          applyAppearanceToMaterial(mat, copyAppearance, copyFaceStyle.color, 0.34, 0.12, 0.92);
        }
        group.add(new THREE.Mesh(geom, mat));
      }

      for (const edge of solid.edges) {
        if (edge.points.length < 6 || edge.splitsCoplanar || !drawnModelEdge(edge)) continue;
        const refEdgePts = !previewSolids
          ? refinedEdgeDataRef.current.get(`${solid.bodyId}|${edge.edgeName}`)
          : undefined;
        const edgePts = refEdgePts && refEdgePts.length >= 6 ? refEdgePts : edge.points;
        const geo = new LineGeometry();
        geo.setPositions(Array.from(edgePts));
        const mat = new LineMaterial({
          color: '#4a463e',
          linewidth: 2.25,
          depthTest: true,
          depthWrite: false,
          transparent: true,
          toneMapped: false,
          resolution,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        });
        const line = new Line2(geo, mat);
        line.frustumCulled = false;
        line.renderOrder = 5;
        line.computeLineDistances();
        group.add(line);
      }
    }

    return clearCopy;
  }, [copySourceKey, displaySolids]);

  useEffect(() => {
    const group = combinePickGroupRef.current;
    const clear = () => {
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh;
        group.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        const mat = obj.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    };
    clear();
    if (!combineActive) return clear;
    const pickMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    for (const solid of solids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;
      for (const face of solid.faces) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
        geom.setIndex(new THREE.BufferAttribute(face.indices, 1));
        const mesh = new THREE.Mesh(geom, pickMat);
        mesh.userData = { bodyId: solid.bodyId, faceName: face.faceName };
        group.add(mesh);
      }
    }
    return () => {
      clear();
      pickMat.dispose();
    };
  }, [combineActive, solids, document.bodies]);

  useEffect(() => {
    const group = combineOverlayGroupRef.current;
    const clear = () => {
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh | Line2;
        group.remove(obj);
        if ('geometry' in obj && obj.geometry) obj.geometry.dispose();
        if ('material' in obj && obj.material) {
          const mat = obj.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      }
    };
    clear();
    const hasCombinePreview = combineActive && !!(previewSolids && previewSolids.length > 0);
    if (!hasCombinePreview) return clear;

    const resolution = new THREE.Vector2();
    rendererRef.current?.getSize(resolution);
    if (resolution.x < 1) resolution.set(window.innerWidth, window.innerHeight);

    const drawGhost = (bodyId: string, color: string, edgeColor: string, opacity: number) => {
      const solid = solids.find((item) => item.bodyId === bodyId);
      if (!solid || document.bodies[solid.bodyId]?.visible === false) return;
      for (const face of solid.faces) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
        geom.setAttribute('normal', new THREE.BufferAttribute(face.normals, 3));
        geom.setIndex(new THREE.BufferAttribute(face.indices, 1));
        if (!hasKernelNormals(face.normals, face.positions.length)) {
          geom.computeVertexNormals();
        }
        const isClearancePicked =
          combineOp === 'cut' &&
          combineClearanceScope === 'faces' &&
          combineClearanceFaces.some((f) => f.body === bodyId && f.name === face.faceName);
        const isClearanceHovered =
          combineOp === 'cut' &&
          combinePick === 'clearanceFaces' &&
          !!combineHoveredFace &&
          combineHoveredFace.bodyId === bodyId &&
          combineHoveredFace.faceName === face.faceName;
        const mat = new THREE.MeshStandardMaterial({
          color: isClearanceHovered ? '#fde68a' : isClearancePicked ? '#f3dca2' : color,
          opacity: isClearanceHovered || isClearancePicked ? 0.52 : opacity,
          transparent: true,
          depthWrite: false,
          roughness: 0.35,
          metalness: 0.05,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.renderOrder = 10;
        mesh.raycast = () => null;
        group.add(mesh);
      }
      for (const edge of solid.edges) {
        if (edge.points.length < 6 || edge.splitsCoplanar || !drawnModelEdge(edge)) continue;
        const refEdgePts = !previewSolids
          ? refinedEdgeDataRef.current.get(`${solid.bodyId}|${edge.edgeName}`)
          : undefined;
        const edgePts = refEdgePts && refEdgePts.length >= 6 ? refEdgePts : edge.points;
        const geo = new LineGeometry();
        geo.setPositions(Array.from(edgePts));
        const mat = new LineMaterial({
          color: edgeColor,
          linewidth: 1.75,
          depthTest: true,
          depthWrite: false,
          transparent: true,
          toneMapped: false,
          resolution,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        });
        const line = new Line2(geo, mat);
        line.frustumCulled = false;
        line.renderOrder = 11;
        line.raycast = () => null;
        line.computeLineDistances();
        group.add(line);
      }
    };

    if (combineOp === 'join') {
      for (const toolId of combineToolBodies) {
        drawGhost(toolId, '#5eb5f7', '#7dd3fc', 0.16);
      }
    } else if (combineOp === 'cut') {
      for (const toolId of combineToolBodies) {
        drawGhost(toolId, '#e03e36', '#ff5247', 0.28);
      }
    } else if (combineOp === 'intersect') {
      for (const id of [...combineTargetBodies, ...combineToolBodies]) {
        drawGhost(id, '#ded8ce', '#8f8a80', 0.14);
      }
    }

    if (combineHoveredBodyId) {
      drawGhost(combineHoveredBodyId, '#c2d3e4', '#f3dca2', 0.22);
    }

    applyClippingToObject(group, clipPlanesRef.current);

    return clear;
  }, [combineActive, combinePick, combineOp, combineTargetBodies, combineToolBodies, combineClearanceScope, combineClearanceFaces, combineHoveredBodyId, combineHoveredFace, previewSolids, solids, document.bodies]);

  useEffect(() => {
    const group = splitBodyOverlayGroupRef.current;
    const clear = () => {
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh | THREE.LineSegments | THREE.LineLoop | Line2;
        group.remove(obj);
        if ('geometry' in obj && obj.geometry) obj.geometry.dispose();
        if ('material' in obj && obj.material) {
          const mat = obj.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      }
    };
    clear();
    if (!pluginToolActive) return clear;
    const activeCutPluginDef = getActivePluginDef({ active: pluginToolActive, pluginId: pluginToolId });
    const cutPlaneInput = activeCutPluginDef?.inputs.find(
      (i) => i.type === 'plane' && i.overlay === 'cut',
    );
    if (!cutPlaneInput) return clear;

    type SplitOverlayPlane = {
      kind?: string;
      datum?: 'xy' | 'xz' | 'yz';
      constructionId?: string;
      body?: string;
      faceName?: string;
      origin?: [number, number, number];
      normal?: [number, number, number];
      sketchId?: string;
      lineIds?: string[];
      sketchPlane?: 'xy' | 'xz' | 'yz';
      sketchPlacement?: SketchPlacement | null;
    };
    const rawPlaneVal = pluginToolValues[cutPlaneInput.id];
    const planeList: SplitOverlayPlane[] = Array.isArray(rawPlaneVal)
      ? (rawPlaneVal.filter((p) => p && typeof p === 'object') as SplitOverlayPlane[])
      : rawPlaneVal && typeof rawPlaneVal === 'object'
        ? [rawPlaneVal as SplitOverlayPlane]
        : [];
    if (planeList.length === 0) return clear;

    const box = new THREE.Box3();
    const targetIds = Array.isArray(pluginToolValues.bodies)
      ? (pluginToolValues.bodies as Array<{ bodyId?: string }>).map((b) => b?.bodyId).filter(Boolean)
      : [];
    const targetPool =
      targetIds.length > 0 ? solids.filter((s) => targetIds.includes(s.bodyId)) : solids;
    for (const s of targetPool) {
      if (document.bodies[s.bodyId]?.visible === false) continue;
      for (const face of s.faces) {
        for (let i = 0; i + 2 < face.positions.length; i += 3) {
          box.expandByPoint(
            new THREE.Vector3(face.positions[i], face.positions[i + 1], face.positions[i + 2]),
          );
        }
      }
    }
    const diag = box.isEmpty() ? 40 : box.getSize(new THREE.Vector3()).length();

    const makeCurvedMat = () =>
      new THREE.MeshStandardMaterial({
        color: '#dc2626',
        roughness: 0.48,
        metalness: 0.04,
        opacity: 0.34,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      });

    for (const planeVal of planeList) {
      // Check if the selected face is a curved analytic surface (cylinder, torus/fillet, or sphere)
      // and render a smooth extended curved cutting tool surface (just like Fusion 360!).
      let isNonPlanarFace = false;
      if (planeVal.kind === 'face' && planeVal.body && planeVal.faceName) {
        const hostSolid = solids.find((s) => s.bodyId === planeVal.body);
        const hitFace = hostSolid?.faces.find((f) => f.faceName === planeVal.faceName);
        if (hitFace && hitFace.geomType !== 'plane') isNonPlanarFace = true;
        if (hitFace?.cylinder) {
          const cyl = hitFace.cylinder;
          const axis = new THREE.Vector3(...cyl.axis).normalize();
          const origin = new THREE.Vector3(...cyl.origin);
          const center = box.isEmpty() ? origin.clone() : box.getCenter(new THREE.Vector3());
          const projCenter = center.clone().sub(origin).dot(axis);
          const totalHeight = Math.max(40, diag * 1.45);
          const fullMinT = projCenter - totalHeight * 0.5;
          const fullMaxT = projCenter + totalHeight * 0.5;

          // Measure the exact axial span [faceMinT, faceMaxT] of the clicked cylinder face.
          // The cylinder face itself is tinted cutting-red directly on the live solid mesh
          // (so Zoom-In LOD never causes z-fighting stripes!), and here we draw only the
          // smooth 72-segment extended sleeves above and below the face.
          let faceMinT = Infinity;
          let faceMaxT = -Infinity;
          const fPos = hitFace.positions;
          for (let i = 0; i + 2 < fPos.length; i += 3) {
            const t =
              (fPos[i]! - origin.x) * axis.x +
              (fPos[i + 1]! - origin.y) * axis.y +
              (fPos[i + 2]! - origin.z) * axis.z;
            if (t < faceMinT) faceMinT = t;
            if (t > faceMaxT) faceMaxT = t;
          }

          const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
          const segs = 72;
          const addExtCylinder = (t0: number, t1: number, radius: number, capAt: 'top' | 'bottom' | 'both') => {
            const h = t1 - t0;
            if (h <= 0.05) return;
            const midT = (t0 + t1) * 0.5;
            const cylCenter = origin.clone().addScaledVector(axis, midT);
            const geom = new THREE.CylinderGeometry(radius, radius, h, segs, 1, true);
            const mesh = new THREE.Mesh(geom, makeCurvedMat());
            mesh.position.copy(cylCenter);
            mesh.quaternion.copy(quat);
            mesh.renderOrder = 12;
            mesh.raycast = () => null;
            group.add(mesh);

            const capYs = capAt === 'both' ? [-h * 0.5, h * 0.5] : capAt === 'top' ? [h * 0.5] : [-h * 0.5];
            for (const capY of capYs) {
              const ringPts: THREE.Vector3[] = [];
              for (let i = 0; i < segs; i++) {
                const a = (i / segs) * Math.PI * 2;
                ringPts.push(new THREE.Vector3(Math.cos(a) * radius, capY, Math.sin(a) * radius));
              }
              const ringGeom = new THREE.BufferGeometry().setFromPoints(ringPts);
              const ringMat = new THREE.LineBasicMaterial({
                color: '#ef4444',
                transparent: true,
                opacity: 0.9,
                depthWrite: false,
              });
              const ring = new THREE.LineLoop(ringGeom, ringMat);
              ring.position.copy(cylCenter);
              ring.quaternion.copy(quat);
              ring.renderOrder = 13;
              ring.raycast = () => null;
              group.add(ring);
            }
          };

          if (Number.isFinite(faceMinT) && Number.isFinite(faceMaxT) && faceMaxT > faceMinT + 0.05) {
            // Exact radius above the boss (cleanly flush with the top edge), slight 1.2% inset
            // below faceMinT so the sleeve passing through a concave fillet never pokes out.
            addExtCylinder(faceMaxT, fullMaxT, cyl.radius, 'top');
            addExtCylinder(fullMinT, faceMinT, cyl.radius * 0.988, 'bottom');
          } else {
            addExtCylinder(fullMinT, fullMaxT, cyl.radius, 'both');
          }
          continue;
        }
        if (hitFace?.torus) {
          const tor = hitFace.torus;
          const axis = new THREE.Vector3(...tor.axis).normalize();
          const origin = new THREE.Vector3(...tor.origin);
          const geom = new THREE.TorusGeometry(tor.majorRadius, tor.minorRadius, 32, 72);
          const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis);
          const mesh = new THREE.Mesh(geom, makeCurvedMat());
          mesh.position.copy(origin);
          mesh.quaternion.copy(quat);
          mesh.renderOrder = 12;
          mesh.raycast = () => null;
          group.add(mesh);
          continue;
        }
        if (hitFace?.sphere) {
          const sph = hitFace.sphere;
          const geom = new THREE.SphereGeometry(sph.radius, 48, 32);
          const mesh = new THREE.Mesh(geom, makeCurvedMat());
          mesh.position.set(...sph.origin);
          mesh.renderOrder = 12;
          mesh.raycast = () => null;
          group.add(mesh);
          continue;
        }
      }

      let planeSpec: { origin: [number, number, number]; normal: [number, number, number] } | null = null;
      // Skip drawing a duplicate plane on top of an existing construction plane (which turns cutting-red directly),
      // and never draw a bogus flat angled plane for a non-planar curved face.
      if (planeVal.kind === 'datum' || (planeVal.kind === 'face' && !isNonPlanarFace)) {
        if (planeVal.origin && planeVal.normal) {
          planeSpec = { origin: planeVal.origin, normal: planeVal.normal };
        }
      } else if (planeVal.kind === 'sketchCurve' && pluginToolValues.extendTool !== false && planeVal.sketchId && planeVal.lineIds?.length === 1) {
        const found = document.features.find((f) => f.id === planeVal.sketchId);
        const sp = found?.params as { lines?: { id: string; start: [number, number]; length: string; angle: string }[] } | undefined;
        const line = sp?.lines?.find((l) => l.id === planeVal.lineIds![0]);
        if (line) {
          try {
            const ctx = parameterContext(document);
            const len = lengthMm(line.length, ctx);
            const ang = (angleDeg(line.angle, ctx) * Math.PI) / 180;
            const u0 = line.start[0];
            const v0 = line.start[1];
            const skPlane = planeVal.sketchPlane ?? 'xy';
            const a = fromPlaneUv([u0, v0], skPlane, planeVal.sketchPlacement ?? null);
            const b = fromPlaneUv([u0 + Math.cos(ang) * len, v0 + Math.sin(ang) * len], skPlane, planeVal.sketchPlacement ?? null);
            const dir = b.clone().sub(a);
            if (dir.lengthSq() > 1e-8) {
              const skNormal = frameVectors(skPlane, planeVal.sketchPlacement ?? null).normal;
              const cutN = new THREE.Vector3().crossVectors(dir.normalize(), skNormal).normalize();
              if (cutN.lengthSq() > 0.5) {
                planeSpec = { origin: [a.x, a.y, a.z], normal: [cutN.x, cutN.y, cutN.z] };
              }
            }
          } catch {
            // ignore
          }
        }
      }

      if (planeSpec) {
        const center = box.isEmpty() ? new THREE.Vector3(...planeSpec.origin) : box.getCenter(new THREE.Vector3());
        const nVec = new THREE.Vector3(...planeSpec.normal).normalize();
        const origVec = new THREE.Vector3(...planeSpec.origin);
        const dist = center.clone().sub(origVec).dot(nVec);
        const planeCenter = center.clone().addScaledVector(nVec, -dist);
        const span = Math.max(36, diag * 1.25);

        const geom = new THREE.PlaneGeometry(span, span);
        const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), nVec);
        const mat = new THREE.MeshBasicMaterial({
          color: '#dc2626',
          opacity: 0.24,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
        const planeMesh = new THREE.Mesh(geom, mat);
        planeMesh.position.copy(planeCenter);
        planeMesh.quaternion.copy(quat);
        planeMesh.renderOrder = 12;
        planeMesh.raycast = () => null;
        group.add(planeMesh);

        const borderGeom = new THREE.EdgesGeometry(geom);
        const borderMat = new THREE.LineBasicMaterial({
          color: '#ef4444',
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
        });
        const border = new THREE.LineSegments(borderGeom, borderMat);
        border.position.copy(planeCenter);
        border.quaternion.copy(quat);
        border.renderOrder = 13;
        border.raycast = () => null;
        group.add(border);
      }
    }

    return clear;
  }, [
    pluginToolActive,
    pluginToolId,
    pluginToolValues,
    pluginToolPickMode,
    pluginHoverPlane,
    solids,
    document,
  ]);

  useEffect(() => {
    const group = mirrorPickGroupRef.current;
    const clear = () => {
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh;
        group.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        const mat = obj.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    };
    clear();
    if (!patRectActive && !patCircActive && !patPathActive) return clear;
    const pickMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    for (const solid of solids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;
      for (const face of solid.faces) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
        geom.setIndex(new THREE.BufferAttribute(face.indices, 1));
        const mesh = new THREE.Mesh(geom, pickMat);
        mesh.userData = {
          bodyId: solid.bodyId,
          faceName: face.faceName,
          pickToken: face.pickToken,
          geomType: face.geomType,
          ...(face.signature ? { signature: face.signature } : {}),
        };
        group.add(mesh);
      }
    }
    return () => {
      clear();
      pickMat.dispose();
    };
  }, [patRectActive, patCircActive, patPathActive, solids, document.bodies]);

  useEffect(() => {
    applyClippingToObject(solidGroupRef.current, activeClipPlanes);
    applyClippingToObject(edgeRef.current, activeClipPlanes);
    applyClippingToObject(megaEdgeRef.current, activeClipPlanes);
    applyClippingToObject(curveOutlineRef.current, activeClipPlanes);
    applyClippingToObject(combineOverlayGroupRef.current, activeClipPlanes);
    applyClippingToObject(overhangOverlayGroupRef.current, activeClipPlanes);
    applyClippingToObject(xrayGroupRef.current, activeClipPlanes);
    physicsOverlayRef.current?.setClippingPlanes(activeClipPlanes);
  }, [activeClipPlanes]);

  useEffect(() => {
    const group = sectionCapGroupRef.current;
    const clear = () => {
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh | LineSegments2;
        group.remove(obj);
        if ('geometry' in obj && obj.geometry) obj.geometry.dispose();
        if ('material' in obj && obj.material) {
          const mat = obj.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      }
    };

    if (activeSectionEntries.length === 0 || displaySolids.length === 0) {
      clear();
      lastSectionMatSigRef.current = '';
      rebuildSectionCapsRef.current = (transforms) => {
        sectionTransformsRef.current = transforms;
      };
      return () => {
        clear();
        rebuildSectionCapsRef.current = null;
      };
    }

    const baseCapSolids =
      !previewSolids && refinedFaceDataRef.current.size > 0
        ? displaySolids.map((solid) => {
            let changed = false;
            const faces = solid.faces.map((face) => {
              if (face.kernelFaceIndex === undefined) return face;
              const refFace = refinedFaceDataRef.current.get(`${solid.bodyId}|${face.kernelFaceIndex}`);
              if (!refFace) return face;
              changed = true;
              return {
                ...face,
                positions: refFace.positions,
                normals: refFace.normals,
                indices: refFace.indices,
              };
            });
            return changed ? { ...solid, faces } : solid;
          })
        : displaySolids;

    // When the instant helical thread preview mesh (or committed deferred thread mesh) is active,
    // swap out the masked un-cut cylinder/cap faces for the exact helical mesh triangles so
    // Section Analysis builds a 100% solid, watertight cross-section cap through the teeth!
    const threadPreviewFacesByBody = new Map<string, (typeof displaySolids)[number]['faces']>();
    const collectThreadMeshes = (grp: THREE.Group) => {
      for (const child of grp.children) {
        const mesh = child as THREE.Mesh;
        const ud = mesh.userData as { threadPreviewSolid?: boolean; bodyId?: string } | undefined;
        if (!ud?.threadPreviewSolid || !ud.bodyId || !mesh.geometry) continue;
        const posAttr = mesh.geometry.getAttribute('position');
        const normAttr = mesh.geometry.getAttribute('normal');
        const idxAttr = mesh.geometry.getIndex();
        if (!posAttr || !idxAttr) continue;
        const list = threadPreviewFacesByBody.get(ud.bodyId) ?? [];
        list.push({
          faceName: `thread_preview_${list.length}`,
          geomType: 'nurbs',
          positions: new Float32Array(posAttr.array as ArrayLike<number>),
          normals: normAttr
            ? new Float32Array(normAttr.array as ArrayLike<number>)
            : new Float32Array(posAttr.count * 3),
          indices: new Uint32Array(idxAttr.array as ArrayLike<number>),
        });
        threadPreviewFacesByBody.set(ud.bodyId, list);
      }
    };
    if (threadActive && threadFace) collectThreadMeshes(threadPreviewGroupRef.current);
    collectThreadMeshes(committedThreadsGroupRef.current);
    const threadHiddenKeys = threadHiddenFaceKeysRef.current;
    const committedHiddenKeys = committedThreadHiddenFaceKeysRef.current;
    const capSolids =
      threadPreviewFacesByBody.size > 0
        ? baseCapSolids.map((solid) => {
            const extra = threadPreviewFacesByBody.get(solid.bodyId);
            if (!extra || extra.length === 0) return solid;
            const kept = solid.faces.filter(
              (f) =>
                !threadHiddenKeys.has(`${solid.bodyId}|${f.faceName}`) &&
                !committedHiddenKeys.has(`${solid.bodyId}|${f.faceName}`),
            );
            return { ...solid, faces: [...kept, ...extra] };
          })
        : baseCapSolids;

    const matrixSignature = (transforms?: ReadonlyMap<string, THREE.Matrix4>): string => {
      if (!transforms || transforms.size === 0) return 'rest';
      let sig = '';
      for (const [id, m] of transforms) {
        const e = m.elements;
        sig += `${id}:${e[0].toFixed(3)},${e[1].toFixed(3)},${e[2].toFixed(3)},${e[4].toFixed(3)},${e[5].toFixed(3)},${e[10].toFixed(3)},${e[12].toFixed(2)},${e[13].toFixed(2)},${e[14].toFixed(2)}|`;
      }
      return sig;
    };

    const rebuild = (transforms?: ReadonlyMap<string, THREE.Matrix4>, force = false) => {
      sectionTransformsRef.current = transforms;
      const sig = matrixSignature(transforms);
      if (!force && sig === lastSectionMatSigRef.current) return;
      lastSectionMatSigRef.current = sig;
      clear();

      const size = new THREE.Vector2(window.innerWidth, window.innerHeight);
      rendererRef.current?.getSize(size);
      const edgeColor = themeColor('solid-edge');

      activeSectionEntries.forEach((entry, entryIdx) => {
        const { capGeometry, contourPositions } = buildSectionCapAndContour(
          capSolids,
          document.bodies,
          entry.spec,
          transforms,
        );
        const otherPlanes =
          activeClipPlanes.length > 1
            ? activeClipPlanes.filter((_, idx) => idx !== entryIdx)
            : null;

        if (capGeometry) {
          const capMat = new THREE.MeshStandardMaterial({
            color: themeColor('analysis-section-cap') || '#c9886b',
            roughness: 0.55,
            metalness: 0.04,
            side: THREE.DoubleSide,
            polygonOffset: true,
            polygonOffsetFactor: 1,
            polygonOffsetUnits: 1,
            clippingPlanes: otherPlanes,
          });
          const capMesh = new THREE.Mesh(capGeometry, capMat);
          capMesh.renderOrder = 2;
          capMesh.raycast = () => null;
          group.add(capMesh);
        }

        if (contourPositions.length >= 6) {
          const lineGeom = new LineSegmentsGeometry();
          lineGeom.setPositions(contourPositions);
          const lineMat = new LineMaterial({
            color: edgeColor,
            linewidth: 2.25,
            depthTest: true,
            depthWrite: false,
            transparent: true,
            toneMapped: false,
            resolution: size.clone(),
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
            clippingPlanes: otherPlanes,
          });
          const lines = new LineSegments2(lineGeom, lineMat);
          lines.frustumCulled = false;
          lines.renderOrder = 5;
          lines.raycast = () => null;
          group.add(lines);
        }
      });
    };

    rebuildSectionCapsRef.current = (transforms) => rebuild(transforms, false);
    rebuild(sectionTransformsRef.current, true);

    return () => {
      clear();
      rebuildSectionCapsRef.current = null;
    };
  }, [
    activeSectionEntries,
    activeClipPlanes,
    displaySolids,
    previewSolids,
    zoomRefineTick,
    document.bodies,
    themeMode,
    themeOverrides,
    threadSectionTick,
    threadActive,
    threadFace,
    threadFaces,
    threadMateFace,
    threadSeries,
    threadSize,
    threadPitchOverride,
    threadSide,
    threadHand,
    threadFit,
    threadClearance,
    threadClearanceBias,
    threadDepth,
    threadProfile,
    threadFullLength,
    threadLength,
    threadOffset,
    threadFlipEnd,
    threadLeadIn,
    threadLeadOut,
    threadShankClearance,
  ]);

  useEffect(() => {
    const overlayGroup = sectionOverlayGroupRef.current;
    const arrowGroup = sectionArrowGroupRef.current;
    const clearOverlay = () => {
      while (overlayGroup.children.length > 0) {
        const obj = overlayGroup.children[0] as THREE.Mesh | THREE.LineSegments;
        overlayGroup.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    };
    clearOverlay();

    if (!sectionActive || !sectionOrigin || !sectionNormal) {
      sectionArrowsRef.current = syncMultiArrows(arrowGroup, []);
      sectionBallRef.current = null;
      return clearOverlay;
    }

    const origVec = new THREE.Vector3(...sectionOrigin);
    const normalVec = new THREE.Vector3(...sectionNormal);
    if (normalVec.lengthSq() < 1e-10) {
      sectionArrowsRef.current = syncMultiArrows(arrowGroup, []);
      sectionBallRef.current = null;
      return clearOverlay;
    }
    normalVec.normalize();

    const box = new THREE.Box3();
    for (const solid of displaySolids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;
      for (const face of solid.faces) {
        for (let i = 0; i + 2 < face.positions.length; i += 3) {
          box.expandByPoint(
            new THREE.Vector3(face.positions[i], face.positions[i + 1], face.positions[i + 2]),
          );
        }
      }
    }

    const sizeVec = new THREE.Vector3();
    const centerVec = new THREE.Vector3();
    if (!box.isEmpty()) {
      box.getSize(sizeVec);
      box.getCenter(centerVec);
    }
    const offsetMm = parseSectionOffsetMm(sectionOffset);
    const modelCenter = box.isEmpty() ? null : centerVec;
    // The plane graphic stays centered on the part. The drag arrow stays on the click.
    const planeAnchor = sectionArrowBase(origVec, normalVec, modelCenter, false);
    const arrowBaseOrigin = sectionArrowBase(origVec, normalVec, modelCenter, sectionArrowAtClick);
    const cutCenter = planeAnchor.clone().addScaledVector(normalVec, offsetMm);
    const span = Math.max(40, sizeVec.length() * 1.25);

    const quadGeo = new THREE.PlaneGeometry(span, span);
    const quadMat = new THREE.MeshBasicMaterial({
      color: themeColor('analysis-plane') || '#38bdf8',
      opacity: 0.14,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const quad = new THREE.Mesh(quadGeo, quadMat);
    quad.position.copy(cutCenter);
    quad.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normalVec);
    quad.renderOrder = 12;
    quad.raycast = () => null;
    overlayGroup.add(quad);

    const borderGeo = new THREE.EdgesGeometry(quadGeo);
    const borderMat = new THREE.LineBasicMaterial({
      color: themeColor('analysis-plane-border') || '#7dd3fc',
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const border = new THREE.LineSegments(borderGeo, borderMat);
    border.position.copy(cutCenter);
    border.quaternion.copy(quad.quaternion);
    border.renderOrder = 13;
    border.raycast = () => null;
    overlayGroup.add(border);

    const arrows = syncMultiArrows(arrowGroup, [
      {
        id: 1,
        origin: arrowBaseOrigin,
        direction: normalVec.clone(),
        normal: normalVec.clone(),
        travel: offsetMm,
        convex: false,
        tailGapPx: 11,
      },
      {
        id: 2,
        origin: arrowBaseOrigin,
        direction: normalVec.clone().negate(),
        normal: normalVec.clone(),
        travel: -offsetMm,
        convex: false,
        tailGapPx: 11,
      },
    ]);

    // Grabbable white dot with crisp black outline (matching the arrows) centered between the two arrows.
    const ballAnchor = arrowBaseOrigin.clone().addScaledVector(normalVec, offsetMm);
    const ballGroup = new THREE.Group();
    const ballVisGeo = new THREE.SphereGeometry(1, 24, 16);
    const ballVisMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const ballVis = new THREE.Mesh(ballVisGeo, ballVisMat);
    ballVis.renderOrder = 22;
    ballVis.raycast = () => null;
    ballGroup.add(ballVis);

    const ballRimGeo = new THREE.SphereGeometry(1.28, 24, 16);
    const ballRimMat = new THREE.MeshBasicMaterial({
      color: '#121418',
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.BackSide,
    });
    const ballRim = new THREE.Mesh(ballRimGeo, ballRimMat);
    ballRim.renderOrder = 21;
    ballRim.raycast = () => null;
    ballGroup.add(ballRim);

    const ballHitGeo = new THREE.SphereGeometry(2.2, 12, 8);
    const ballHitMat = new THREE.MeshBasicMaterial({ visible: false });
    const ballHit = new THREE.Mesh(ballHitGeo, ballHitMat);
    ballGroup.add(ballHit);

    ballGroup.userData.anchor = ballAnchor;
    ballGroup.userData.setHot = (hot: boolean) => {
      ballVisMat.color.set(hot ? '#3b82f6' : '#ffffff');
      markSceneDirtyRef.current();
    };
    arrowGroup.add(ballGroup);
    sectionBallRef.current = ballGroup;

    if (cameraController && rendererRef.current && arrows.length > 0) {
      const vh = rendererRef.current.domElement.clientHeight;
      poseExtrudeArrows(arrows, cameraController.camera, vh);
      const dist = Math.max(cameraController.camera.position.distanceTo(ballAnchor), 1);
      const radius = worldUnitsPerPixel(cameraController.camera, vh, dist) * 6;
      ballGroup.position.copy(ballAnchor);
      ballGroup.scale.setScalar(radius);
    }
    sectionArrowsRef.current = arrows;

    return clearOverlay;
  }, [sectionActive, sectionOrigin, sectionNormal, sectionOffset, sectionArrowAtClick, displaySolids, document.bodies, cameraController, themeMode, themeOverrides]);

  useEffect(() => {
    const overlayGroup = printOrientOverlayGroupRef.current;
    const clearOverlay = () => {
      const had = overlayGroup.children.length > 0;
      while (overlayGroup.children.length > 0) {
        const obj = overlayGroup.children[0] as THREE.Mesh | THREE.LineSegments;
        overlayGroup.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
      if (had) markSceneDirtyRef.current();
    };
    clearOverlay();

    // Ghost all other bodies when Print Orientation is locked to a specific body so its faces are easy to see & pick.
    const nextIsolated = printOrientActive && printOrientTargetBodyId ? printOrientTargetBodyId : null;
    if (printOrientIsolatedBodyIdRef.current !== nextIsolated) {
      printOrientIsolatedBodyIdRef.current = nextIsolated;
      applyPullHideRef.current();
    }

    if (!printOrientActive && !printOrientBrowserHoveredBodyId) return clearOverlay;

    const previewBodyId = printOrientBrowserHoveredBodyId ?? printOrientTargetBodyId;
    const previewBodyOrient = previewBodyId
      ? document.bodies[previewBodyId]?.printOrientation
      : undefined;

    let targetOrient: {
      bodyId: string;
      origin: [number, number, number] | null;
      normal: [number, number, number];
      isPreview: boolean;
    } | null = null;

    if (printOrientActive && printOrientHoveredFace) {
      targetOrient = {
        bodyId: printOrientHoveredFace.bodyId,
        origin: printOrientHoveredFace.origin,
        normal: printOrientHoveredFace.normal,
        isPreview: true,
      };
    } else if (previewBodyId && previewBodyOrient) {
      targetOrient = {
        bodyId: previewBodyId,
        origin: previewBodyOrient.bottomPoint ?? null,
        normal: previewBodyOrient.bottomNormal,
        isPreview: false,
      };
    } else if (printOrientBrowserHoveredBodyId) {
      // Hovering the browser Print Orientation button on a body using default World Bottom (-Z)
      targetOrient = {
        bodyId: printOrientBrowserHoveredBodyId,
        origin: null,
        normal: [0, 0, -1],
        isPreview: true,
      };
    }

    if (!targetOrient) return clearOverlay;

    const nVec = new THREE.Vector3(...targetOrient.normal);
    if (nVec.lengthSq() < 1e-10) return clearOverlay;
    nVec.normalize();

    const solid = displaySolids.find((s) => s.bodyId === targetOrient.bodyId);
    const box = new THREE.Box3();
    if (solid) {
      for (const face of solid.faces) {
        for (let i = 0; i + 2 < face.positions.length; i += 3) {
          box.expandByPoint(
            new THREE.Vector3(face.positions[i], face.positions[i + 1], face.positions[i + 2]),
          );
        }
      }
    }
    const sizeVec = new THREE.Vector3();
    const centerVec = new THREE.Vector3(
      ...(targetOrient.origin ?? ([0, 0, 0] as [number, number, number])),
    );
    if (!box.isEmpty()) {
      box.getSize(sizeVec);
      const boxCenter = new THREE.Vector3();
      box.getCenter(boxCenter);
      if (targetOrient.origin) {
        const origPt = new THREE.Vector3(...targetOrient.origin);
        const dist = boxCenter.clone().sub(origPt).dot(nVec);
        centerVec.copy(boxCenter).addScaledVector(nVec, -dist);
      } else {
        // Project to the extreme face along `nVec` (e.g. box.min.z for [0, 0, -1])
        const halfExtent =
          Math.abs(nVec.x) * (sizeVec.x * 0.5) +
          Math.abs(nVec.y) * (sizeVec.y * 0.5) +
          Math.abs(nVec.z) * (sizeVec.z * 0.5);
        centerVec.copy(boxCenter).addScaledVector(nVec, halfExtent);
      }
    }
    const span = Math.max(40, sizeVec.length() * 1.15);
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), nVec);
    const bedColor = targetOrient.isPreview ? 0x38bdf8 : 0x22c55e;

    const planeGeo = new THREE.PlaneGeometry(span, span);
    const planeMat = new THREE.MeshBasicMaterial({
      color: bedColor,
      transparent: true,
      opacity: targetOrient.isPreview ? 0.2 : 0.24,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });
    const planeMesh = new THREE.Mesh(planeGeo, planeMat);
    planeMesh.position.copy(centerVec).addScaledVector(nVec, 0.05);
    planeMesh.quaternion.copy(quat);
    planeMesh.renderOrder = 90;
    overlayGroup.add(planeMesh);

    const edgesGeo = new THREE.EdgesGeometry(planeGeo);
    const edgesMat = new THREE.LineBasicMaterial({
      color: bedColor,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    });
    const edgesLine = new THREE.LineSegments(edgesGeo, edgesMat);
    edgesLine.position.copy(planeMesh.position);
    edgesLine.quaternion.copy(quat);
    edgesLine.renderOrder = 91;
    overlayGroup.add(edgesLine);

    markSceneDirtyRef.current();
    return clearOverlay;
  }, [
    printOrientActive,
    printOrientHoveredFace,
    printOrientTargetBodyId,
    printOrientBrowserHoveredBodyId,
    displaySolids,
    document.bodies,
  ]);

  useEffect(() => {
    const group = overhangOverlayGroupRef.current;
    const clear = () => {
      const had = group.children.length > 0;
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh;
        group.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
      if (had) markSceneDirtyRef.current();
    };

    const rebuild = () => {
      clear();
      const hasPrintProfile = (document.printProfiles?.length ?? 0) > 0;
      const draftHasPreview = Boolean(pluginToolActive && draftPreviewBodyIdRef.current && draftPreviewGroupRef.current.children.length > 0);
      const holeHandoffJustFinished = Boolean(
        holeHandoffActiveRef.current &&
          !holePreviewDrag &&
          previewSolids &&
          previewSolids !== holeHandoffPreviewRef.current &&
          previewSolids.length > 0,
      );
      const holeHasDragMesh = Boolean(
        holeActive &&
          !holeHandoffJustFinished &&
          holeDragReplaceBodyIdRef.current &&
          holeDragMeshGroupRef.current.children.length > 0,
      );
      const extrudeJoinPreviewActive = Boolean(
        extrudeActive &&
          extrudeOperation === 'join' &&
          !extrudeEditHeldUnchanged &&
          (!previewSolids || previewSolids.length === 0) &&
          previewRef.current.children.length > 0,
      );
      const extrudeCutPreviewActive = Boolean(
        extrudeActive &&
          extrudeOperation === 'cut' &&
          !extrudeEditHeldUnchanged &&
          (!previewSolids || previewSolids.length === 0) &&
          previewRef.current.children.length > 0,
      );
      const docProfiles = document.printProfiles ?? [];
      const activeDocProfile = docProfiles.find((p) => p.isDefault) ?? docProfiles[0] ?? null;
      const docOverhangWarningsEnabled = activeDocProfile ? activeDocProfile.showOverhangWarnings !== false : false;
      const docOverhangAlwaysShow = activeDocProfile ? activeDocProfile.alwaysShowOverhangs !== false : false;
      const autoOverhang =
        hasPrintProfile &&
        docOverhangWarningsEnabled &&
        (docOverhangAlwaysShow ||
          Boolean(previewSolids && previewSolids.length > 0) ||
          draftHasPreview ||
          holeHasDragMesh ||
          extrudeJoinPreviewActive ||
          extrudeCutPreviewActive);
      if (physicsActive || (!overhangActive && !autoOverhang)) {
        useOverhangStore.getState().setExtrudePreviewWarn(null);
        return;
      }

      // Include live Draft, Hole, and Sketch Extrude Join fast drag meshes, and always use
      // zoom-refined face meshes when present so overhang triangles match the rendered solid 1:1.
      let solidsForOverhang: {
        bodyId?: string;
        faces: readonly { positions: Float32Array; normals?: Float32Array; indices: Uint32Array }[];
      }[] =
        !previewSolids && refinedFaceDataRef.current.size > 0
          ? displaySolids.map((s) => ({
              ...s,
              faces: s.faces.map((f) => {
                const refFace =
                  f.kernelFaceIndex !== undefined
                    ? refinedFaceDataRef.current.get(`${s.bodyId}|${f.kernelFaceIndex}`)
                    : undefined;
                return refFace
                  ? { ...f, positions: refFace.positions, normals: refFace.normals, indices: refFace.indices }
                  : f;
              }),
            }))
          : displaySolids.slice();

      const extractGroupFaces = (grp: THREE.Group, excludeRoots?: Set<THREE.Object3D>) => {
        const list: { positions: Float32Array; normals?: Float32Array; indices: Uint32Array }[] = [];
        grp.updateWorldMatrix(true, true);
        const tmpV = new THREE.Vector3();
        const tmpN = new THREE.Vector3();
        const normalMat = new THREE.Matrix3();
        const isIdentity = (m: THREE.Matrix4) => {
          const e = m.elements;
          return (
            Math.abs(e[0]! - 1) < 1e-6 &&
            Math.abs(e[5]! - 1) < 1e-6 &&
            Math.abs(e[10]! - 1) < 1e-6 &&
            Math.abs(e[15]! - 1) < 1e-6 &&
            Math.abs(e[1]!) < 1e-6 &&
            Math.abs(e[2]!) < 1e-6 &&
            Math.abs(e[3]!) < 1e-6 &&
            Math.abs(e[4]!) < 1e-6 &&
            Math.abs(e[6]!) < 1e-6 &&
            Math.abs(e[7]!) < 1e-6 &&
            Math.abs(e[8]!) < 1e-6 &&
            Math.abs(e[9]!) < 1e-6 &&
            Math.abs(e[11]!) < 1e-6 &&
            Math.abs(e[12]!) < 1e-6 &&
            Math.abs(e[13]!) < 1e-6 &&
            Math.abs(e[14]!) < 1e-6
          );
        };
        grp.traverse((child) => {
          if (!(child instanceof THREE.Mesh) || !child.visible) return;
          if (excludeRoots && excludeRoots.size > 0) {
            let cur: THREE.Object3D | null = child;
            while (cur && cur !== grp) {
              if (excludeRoots.has(cur)) return;
              cur = cur.parent;
            }
          }
          const geo = child.geometry as THREE.BufferGeometry | undefined;
          const posAttr = geo?.getAttribute('position');
          if (!posAttr || !(posAttr.array instanceof Float32Array) || posAttr.count < 3) return;
          const nrmAttr = geo?.getAttribute('normal');
          const idxAttr = geo?.getIndex();
          let indices: Uint32Array;
          if (idxAttr && idxAttr.array) {
            indices = idxAttr.array instanceof Uint32Array ? idxAttr.array : new Uint32Array(idxAttr.array);
          } else {
            indices = new Uint32Array(posAttr.count);
            for (let k = 0; k < posAttr.count; k += 1) indices[k] = k;
          }
          let positions: Float32Array = posAttr.array;
          let normals: Float32Array | undefined =
            nrmAttr?.array instanceof Float32Array ? nrmAttr.array : undefined;
          if (!isIdentity(child.matrixWorld)) {
            positions = new Float32Array(posAttr.array.length);
            for (let i = 0; i + 2 < posAttr.array.length; i += 3) {
              tmpV.set(posAttr.array[i]!, posAttr.array[i + 1]!, posAttr.array[i + 2]!).applyMatrix4(child.matrixWorld);
              positions[i] = tmpV.x;
              positions[i + 1] = tmpV.y;
              positions[i + 2] = tmpV.z;
            }
            if (normals) {
              normalMat.getNormalMatrix(child.matrixWorld);
              const outN = new Float32Array(normals.length);
              for (let i = 0; i + 2 < normals.length; i += 3) {
                tmpN.set(normals[i]!, normals[i + 1]!, normals[i + 2]!).applyMatrix3(normalMat).normalize();
                outN[i] = tmpN.x;
                outN[i + 1] = tmpN.y;
                outN[i + 2] = tmpN.z;
              }
              normals = outN;
            }
          }
          list.push({ positions, normals, indices });
        });
        return list;
      };

      if (draftHasPreview && draftPreviewBodyIdRef.current) {
        const draftFacesList = extractGroupFaces(draftPreviewGroupRef.current);
        if (draftFacesList.length > 0) {
          const replacedId = draftPreviewBodyIdRef.current;
          solidsForOverhang = [
            ...solidsForOverhang.filter((s) => s.bodyId !== replacedId),
            { bodyId: replacedId, faces: draftFacesList },
          ];
        }
      }

      if (holeHasDragMesh && holeDragReplaceBodyIdRef.current) {
        const holeFacesList = extractGroupFaces(holeDragMeshGroupRef.current);
        if (holeFacesList.length > 0) {
          const replacedId = holeDragReplaceBodyIdRef.current;
          solidsForOverhang = [
            ...solidsForOverhang.filter((s) => s.bodyId !== replacedId),
            { bodyId: replacedId, faces: holeFacesList },
          ];
        }
      }

      // Include live & committed meshed (deferred) thread previews, swapping out the masked
      // un-cut cylinder/cap faces so overhangs on 45°/50°/60° threads show live in the heatmap!
      const threadOverhangByBody = new Map<
        string,
        { positions: Float32Array; normals?: Float32Array; indices: Uint32Array }[]
      >();
      const collectThreadOverhang = (grp: THREE.Group) => {
        for (const child of grp.children) {
          const mesh = child as THREE.Mesh;
          const ud = mesh.userData as { threadPreviewSolid?: boolean; bodyId?: string } | undefined;
          if (!ud?.threadPreviewSolid || !ud.bodyId || !mesh.visible || !mesh.geometry) continue;
          const posAttr = mesh.geometry.getAttribute('position');
          const normAttr = mesh.geometry.getAttribute('normal');
          const idxAttr = mesh.geometry.getIndex();
          if (!posAttr || !(posAttr.array instanceof Float32Array) || posAttr.count < 3 || !idxAttr) continue;
          const list = threadOverhangByBody.get(ud.bodyId) ?? [];
          list.push({
            positions: posAttr.array,
            normals: normAttr?.array instanceof Float32Array ? normAttr.array : undefined,
            indices:
              idxAttr.array instanceof Uint32Array ? idxAttr.array : new Uint32Array(idxAttr.array),
          });
          threadOverhangByBody.set(ud.bodyId, list);
        }
      };
      if (threadActive && threadFace) collectThreadOverhang(threadPreviewGroupRef.current);
      collectThreadOverhang(committedThreadsGroupRef.current);
      if (threadOverhangByBody.size > 0) {
        const threadHiddenKeys = threadHiddenFaceKeysRef.current;
        const committedHiddenKeys = committedThreadHiddenFaceKeysRef.current;
        solidsForOverhang = solidsForOverhang.map((s) => {
          if (!s.bodyId) return s;
          const extra = threadOverhangByBody.get(s.bodyId);
          if (!extra || extra.length === 0) return s;
          const kept = s.faces.filter((f) => {
            const fname = (f as { faceName?: string }).faceName;
            if (!fname) return true;
            return (
              !threadHiddenKeys.has(`${s.bodyId}|${fname}`) &&
              !committedHiddenKeys.has(`${s.bodyId}|${fname}`)
            );
          });
          return { ...s, faces: [...kept, ...extra] };
        });
      }

      let extrudeWarnUpdate: { maxDeg: number; limitDeg: number } | null = null;
      if ((extrudeJoinPreviewActive || extrudeCutPreviewActive) && solidsForOverhang.length > 0) {
        const arrowRoots = new Set<THREE.Object3D>(arrowsRef.current.map((a) => a.root));
        const previewFaces = extractGroupFaces(previewRef.current, arrowRoots);
        if (previewFaces.length > 0) {
          const hostBodyId =
            extrudeFace?.bodyId ??
            extrudeFaces[0]?.bodyId ??
            solidsForOverhang.find((s) => !s.bodyId || document.bodies[s.bodyId]?.visible !== false)?.bodyId;
          const hostIdx = hostBodyId
            ? solidsForOverhang.findIndex((s) => s.bodyId === hostBodyId)
            : 0;
          const targetIdx = hostIdx >= 0 ? hostIdx : 0;
          const hostSolid = solidsForOverhang[targetIdx]!;
          const up = hostSolid.bodyId
            ? bodyPrintUpAxis(document.bodies[hostSolid.bodyId])
            : ([0, 0, 1] as [number, number, number]);
          let hostMinAlongUp = Infinity;
          let hostMaxAlongUp = -Infinity;
          let hMinX = Infinity, hMaxX = -Infinity;
          let hMinY = Infinity, hMaxY = -Infinity;
          let hMinZ = Infinity, hMaxZ = -Infinity;
          for (const f of hostSolid.faces) {
            const p = f.positions;
            for (let i = 0; i + 2 < p.length; i += 3) {
              const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
              if (x < hMinX) hMinX = x;
              if (x > hMaxX) hMaxX = x;
              if (y < hMinY) hMinY = y;
              if (y > hMaxY) hMaxY = y;
              if (z < hMinZ) hMinZ = z;
              if (z > hMaxZ) hMaxZ = z;
              const h = x * up[0] + y * up[1] + z * up[2];
              if (h < hostMinAlongUp) hostMinAlongUp = h;
              if (h > hostMaxAlongUp) hostMaxAlongUp = h;
            }
          }
          if (extrudeJoinPreviewActive) {
            for (const f of previewFaces) {
              const p = f.positions;
              for (let i = 0; i + 2 < p.length; i += 3) {
                const h = p[i]! * up[0] + p[i + 1]! * up[1] + p[i + 2]! * up[2];
                if (h < hostMinAlongUp) hostMinAlongUp = h;
              }
            }
            // Strip downward-facing cap triangles that sit flush against the host body's upward face:
            // once joined, those interface faces disappear inside the solid and are NOT real overhangs.
            const unsupportedJoinFaces = filterSupportedJoinTriangles(previewFaces, hostSolid.faces, up);
            if (unsupportedJoinFaces.length > 0) {
              solidsForOverhang = solidsForOverhang.map((s, idx) =>
                idx === targetIdx ? { ...s, faces: [...s.faces, ...unsupportedJoinFaces] } : s,
              );
              const joinRes = computeOverhangOverlay(
                [{ bodyId: hostSolid.bodyId, minAlongUpOverride: hostMinAlongUp, faces: unsupportedJoinFaces }],
                document,
                null,
              );
              if (joinRes.stats.maxAngleDeg >= joinRes.stats.effectiveThresholdDeg + 0.5) {
                extrudeWarnUpdate = {
                  maxDeg: Math.round(joinRes.stats.maxAngleDeg),
                  limitDeg: Math.round(joinRes.stats.effectiveThresholdDeg),
                };
              }
            }
          } else if (extrudeCutPreviewActive && Number.isFinite(hostMinAlongUp) && Number.isFinite(hostMaxAlongUp)) {
            // A subtracted cut prism leaves cavity walls with INVERTED normals inside the host body.
            // Filter to triangles inside the host body bbox and strictly below the top surface so
            // vertical pocket openings never falsely warn, while horizontal rectangle/circle cuts do!
            const cutCavityFaces: { positions: Float32Array; normals?: Float32Array; indices: Uint32Array }[] = [];
            for (const f of previewFaces) {
              const p = f.positions;
              const idx = f.indices;
              const kept: number[] = [];
              for (let t = 0; t + 2 < idx.length; t += 3) {
                const i0 = idx[t]!, i1 = idx[t + 1]!, i2 = idx[t + 2]!;
                const cx = (p[i0 * 3]! + p[i1 * 3]! + p[i2 * 3]!) / 3;
                const cy = (p[i0 * 3 + 1]! + p[i1 * 3 + 1]! + p[i2 * 3 + 1]!) / 3;
                const cz = (p[i0 * 3 + 2]! + p[i1 * 3 + 2]! + p[i2 * 3 + 2]!) / 3;
                if (
                  cx < hMinX - 0.05 || cx > hMaxX + 0.05 ||
                  cy < hMinY - 0.05 || cy > hMaxY + 0.05 ||
                  cz < hMinZ - 0.05 || cz > hMaxZ + 0.05
                ) {
                  continue;
                }
                const ch = cx * up[0] + cy * up[1] + cz * up[2];
                if (ch >= hostMaxAlongUp - 0.08) continue;
                // Flip winding (i0, i2, i1) so geometric normal points INTO the cut cavity.
                kept.push(i0, i2, i1);
              }
              if (kept.length > 0) {
                let flippedNormals: Float32Array | undefined;
                if (f.normals) {
                  flippedNormals = new Float32Array(f.normals.length);
                  for (let k = 0; k < f.normals.length; k += 1) {
                    flippedNormals[k] = -f.normals[k]!;
                  }
                }
                cutCavityFaces.push({
                  positions: p,
                  normals: flippedNormals,
                  indices: new Uint32Array(kept),
                });
              }
            }
            if (cutCavityFaces.length > 0) {
              solidsForOverhang = solidsForOverhang.map((s, idx) =>
                idx === targetIdx ? { ...s, faces: [...s.faces, ...cutCavityFaces] } : s,
              );
              const cutRes = computeOverhangOverlay(
                [{ bodyId: hostSolid.bodyId, minAlongUpOverride: hostMinAlongUp, faces: cutCavityFaces }],
                document,
                null,
              );
              if (cutRes.stats.maxAngleDeg >= cutRes.stats.effectiveThresholdDeg + 0.5) {
                extrudeWarnUpdate = {
                  maxDeg: Math.round(cutRes.stats.maxAngleDeg),
                  limitDeg: Math.round(cutRes.stats.effectiveThresholdDeg),
                };
              }
            }
          }
        }
      }
      useOverhangStore.getState().setExtrudePreviewWarn(extrudeWarnUpdate);

      const result = computeOverhangOverlay(solidsForOverhang, document, overhangActive ? overhangThresholdDeg : null);
      if (overhangActive) {
        useOverhangStore.getState().setStats(result.stats);
      }
      if (result.byBody.length > 0) {
        for (const entry of result.byBody) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(entry.positions, 3));
          geo.setAttribute('normal', new THREE.BufferAttribute(entry.normals, 3));
          const uniforms = {
            uOverhangUp: { value: new THREE.Vector3(entry.upAxis[0], entry.upAxis[1], entry.upAxis[2]).normalize() },
            uOverhangThresholdDeg: { value: entry.thresholdDeg },
            uOverhangCriticalDeg: { value: entry.criticalDeg },
          };
          const mat = new THREE.MeshBasicMaterial({
            transparent: true,
            opacity: overhangActive ? 0.72 : 0.65,
            side: THREE.FrontSide,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: 0,
            polygonOffsetUnits: -4,
          });
          mat.customProgramCacheKey = () => 'gcad-overhang-heatmap-v2';
          mat.onBeforeCompile = (shader) => {
            injectOverhangHeatmapShader(shader, uniforms);
          };
          const mesh = new THREE.Mesh(geo, mat);
          mesh.renderOrder = 25;
          mesh.raycast = () => null;
          mesh.userData = { bodyId: entry.bodyId };
          group.add(mesh);
        }
        applyClippingToObject(group, clipPlanesRef.current);
        applyMoveTransformRef.current();
        markSceneDirtyRef.current();
      }
    };

    refreshOverhangOverlayRef.current = rebuild;
    rebuild();
    return clear;
  }, [
    overhangActive,
    overhangThresholdDeg,
    physicsActive,
    displaySolids,
    previewSolids,
    pluginToolActive,
    pluginToolId,
    pluginToolValues,
    holeActive,
    holePreviewDrag,
    zoomRefineTick,
    extrudeActive,
    extrudeOperation,
    extrudeFace,
    extrudeFaces,
    extrudeEditHeldUnchanged,
    document,
  ]);

  useEffect(() => {
    const holeGroup = holeArrowGroupRef.current;
    const holeSpec = holeActive && holeArrow
      ? [{
          id: 1 as const,
          origin: new THREE.Vector3(...holeArrow.origin),
          direction: new THREE.Vector3(...holeArrow.direction),
          normal: new THREE.Vector3(...holeArrow.direction),
          travel: holeArrow.travel,
          convex: false,
        }]
      : [];
    holeArrowsRef.current = syncMultiArrows(holeGroup, holeSpec);
    const diameterGroup = holeDiameterArrowGroupRef.current;
    holeDiameterArrowsRef.current = syncHoleSizeGrabber(
      diameterGroup,
      holeActive && holeDiameterArrow
        ? {
            origin: new THREE.Vector3(...holeDiameterArrow.origin),
            direction: new THREE.Vector3(...holeDiameterArrow.direction),
            travel: holeDiameterArrow.travel,
          }
        : null,
    );
    if (cameraController && rendererRef.current) {
      const height = rendererRef.current.domElement.clientHeight;
      if (holeArrowsRef.current.length) poseExtrudeArrows(holeArrowsRef.current, cameraController.camera, height);
      if (holeDiameterArrowsRef.current.length) poseExtrudeArrows(holeDiameterArrowsRef.current, cameraController.camera, height);
    }
    markSceneDirtyRef.current?.();
    return () => {
      holeArrowsRef.current = syncMultiArrows(holeGroup, []);
      holeDiameterArrowsRef.current = syncHoleSizeGrabber(diameterGroup, null);
    };
  }, [holeActive, holeArrow, holeDiameterArrow, cameraController]);

  // Synchronous main-thread GPU 3D mesh preview for plugins emitting `draft-preview` (e.g. Draft).
  useEffect(() => {
    const group = draftPreviewGroupRef.current;
    const clearGroup = () => {
      while (group.children.length > 0) {
        const child = group.children[0] as THREE.Mesh;
        group.remove(child);
        if (child.geometry) child.geometry.dispose();
        const mat = child.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    };

    const activeDef = pluginToolActive ? getActivePluginDef({ active: pluginToolActive, pluginId: pluginToolId }) : null;
    const fastScene = activeDef ? tryBuildFastPluginPreview(activeDef, pluginToolValues, document) : null;
    const draftPrim = fastScene?.primitive.kind === 'draft-preview' ? fastScene.primitive : null;

    const holdingCommit =
      !draftPrim &&
      draftPreviewBodyIdRef.current !== null &&
      draftPreviewHoldSolidsRef.current === solids &&
      (kernelPreviewCommitHeld || useKernelStore.getState().previewCommitHeld);
    if (holdingCommit) {
      return;
    }

    clearGroup();

    if (!draftPrim) {
      draftPreviewHoldSolidsRef.current = null;
      if (draftPreviewBodyIdRef.current !== null) {
        draftPreviewBodyIdRef.current = null;
        applyPullHideRef.current();
      }
      markSceneDirtyRef.current?.();
      return;
    }

    const solid = solids.find((s) => s.bodyId === draftPrim.bodyId);
    if (!solid) {
      draftPreviewHoldSolidsRef.current = null;
      if (draftPreviewBodyIdRef.current !== null) {
        draftPreviewBodyIdRef.current = null;
        applyPullHideRef.current();
      }
      return;
    }

    const deg1 = draftPrim.angleDeg;
    const deg2 = draftPrim.direction === 'twoSides' ? draftPrim.angle2Deg : deg1;

    if (Math.abs(deg1) < 1e-3 && Math.abs(deg2) < 1e-3 && draftPrim.angleMode !== 'absolute') {
      draftPreviewHoldSolidsRef.current = null;
      if (draftPreviewBodyIdRef.current !== null) {
        draftPreviewBodyIdRef.current = null;
        applyPullHideRef.current();
      }
      markSceneDirtyRef.current?.();
      return;
    }

    let neutralOrigin: [number, number, number] =
      draftPrim.draftType === 'partingLine' && draftPrim.partingOrigin
        ? draftPrim.partingOrigin
        : draftPrim.pullOrigin;
    const rawFixedEdges = Array.isArray(pluginToolValues.fixedEdges)
      ? (pluginToolValues.fixedEdges as Array<{ ref?: { signature?: { centroid?: [number, number, number] } } }>)
      : [];
    if (draftPrim.draftType === 'partingLine' && rawFixedEdges.length > 0) {
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let n = 0;
      for (const fe of rawFixedEdges) {
        const c = fe.ref?.signature?.centroid;
        if (c) {
          sx += c[0];
          sy += c[1];
          sz += c[2];
          n += 1;
        }
      }
      if (n > 0) neutralOrigin = [sx / n, sy / n, sz / n];
    }

    const pullDir: [number, number, number] = draftPrim.flipPullDirection
      ? [-draftPrim.pullNormal[0], -draftPrim.pullNormal[1], -draftPrim.pullNormal[2]]
      : [draftPrim.pullNormal[0], draftPrim.pullNormal[1], draftPrim.pullNormal[2]];

    const built = buildDraftPreviewMesh(solid, {
      faceNames: draftPrim.faceNames,
      faceTargets: draftPrim.faceTargets,
      neutralOrigin,
      pullDirection: pullDir,
      angleDeg: deg1,
      angle2Deg: deg2,
      direction: draftPrim.direction,
      angleMode: draftPrim.angleMode,
      tangentChain: draftPrim.tangentChain,
    });

    if (!built) {
      draftPreviewHoldSolidsRef.current = null;
      if (draftPreviewBodyIdRef.current !== null) {
        draftPreviewBodyIdRef.current = null;
        applyPullHideRef.current();
      }
      return;
    }

    const bodyApp = document.bodies[draftPrim.bodyId]?.appearance;
    ensureBoxProjectedUvs(built.geometry);
    const mat = new THREE.MeshStandardMaterial({
      color: themeColor('solid-face'),
      roughness: 0.34,
      metalness: 0.12,
      envMapIntensity: 0.22,
      side: THREE.DoubleSide,
    });
    if (bodyApp) {
      applyAppearanceToMaterial(mat, bodyApp, themeColor('solid-face'), 0.34, 0.12, 1);
    }
    const mesh = new THREE.Mesh(built.geometry, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    mesh.raycast = () => null;
    group.add(mesh);

    if (built.linePositions.length >= 6) {
      const resolution = new THREE.Vector2();
      rendererRef.current?.getSize(resolution);
      if (resolution.x < 1) resolution.set(window.innerWidth, window.innerHeight);
      const lineGeo = new LineSegmentsGeometry();
      lineGeo.setPositions(Array.from(built.linePositions));
      const lineMat = new LineMaterial({
        color: themeColor('solid-edge'),
        linewidth: 1.9,
        depthTest: true,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        resolution,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      });
      const lines = new LineSegments2(lineGeo, lineMat);
      lines.frustumCulled = false;
      lines.renderOrder = 4;
      lines.raycast = () => null;
      group.add(lines);
    }

    draftPreviewBodyIdRef.current = draftPrim.bodyId;
    draftPreviewHoldSolidsRef.current = solids;
    applyPullHideRef.current();
    refreshOverhangOverlayRef.current();
    markSceneDirtyRef.current?.();

    return () => {
      if (useKernelStore.getState().previewCommitHeld && draftPreviewBodyIdRef.current !== null) {
        return;
      }
      clearGroup();
      draftPreviewHoldSolidsRef.current = null;
      if (draftPreviewBodyIdRef.current !== null) {
        draftPreviewBodyIdRef.current = null;
        applyPullHideRef.current();
      }
    };
  }, [
    pluginToolActive,
    pluginToolId,
    pluginToolValues,
    kernelPreviewCommitHeld,
    solids,
    document,
    themeMode,
    themeOverrides,
  ]);

  // Declarative plugin 120 FPS preview (point dot, 2D footprint marquee, fast Three.js solids) + flush 3D drag arrows.
  useEffect(() => {
    const group = pluginCommittedMeshGroupRef.current;
    const limit =
      document.rollbackIndex !== null && document.rollbackIndex !== undefined
        ? Math.min(document.rollbackIndex, document.features.length)
        : document.features.length;
    const scenes: { featureId: string; scene: NonNullable<ReturnType<typeof tryBuildFastPluginPreview>> }[] = [];
    for (let i = 0; i < limit; i += 1) {
      const feat = document.features[i]!;
      if (feat.type !== 'plugin.feature' || feat.suppressed || feat.params.renderMode !== 'mesh') continue;
      if (pluginToolActive && feat.id === usePluginToolStore.getState().editingId) continue;
      // Skip overlay fallback when the worker's manifold-3d mesh pipeline already produced live solid(s).
      const alreadyInSolids = solids.some(
        (s) =>
          s.bodyId === `body_${feat.id}` ||
          s.bodyId.startsWith(`body_${feat.id}_`) ||
          s.faces.some((f) => f.faceName.startsWith(`${feat.id}/`)),
      );
      if (alreadyInSolids) continue;
      const pid = typeof feat.params.pluginId === 'string' ? feat.params.pluginId : '';
      const def = pid ? getPluginDefById(pid) : null;
      if (!def) continue;
      const hydrated = hydrateValuesFromFeature(def, feat);
      const scene = tryBuildFastPluginPreview(def, hydrated, document);
      if (scene) scenes.push({ featureId: feat.id, scene });
    }
    syncCommittedPluginMeshes(group, scenes);
  }, [document, solids, pluginToolActive, themeMode, themeOverrides]);

  useEffect(() => {
    const previewGroup = pluginPreviewGroupRef.current;
    const arrowGroup = pluginArrowGroupRef.current;
    const angleGizmoGroup = pluginAngleGizmoGroupRef.current;
    const clearPluginAngleGizmo = () => {
      if (pluginAngleGizmoRef.current) {
        angleGizmoGroup.remove(pluginAngleGizmoRef.current.group);
        pluginAngleGizmoRef.current.dispose();
        pluginAngleGizmoRef.current = null;
      }
    };
    if (!pluginToolActive) {
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      clearPluginAngleGizmo();
      if (isPrimitivePreviewHeld('plugin', kernelGeneration)) return;
      clearBoxCutMask();
      clearSphereCutMask();
      clearCylinderCutMask();
      clearTorusCutMask();
      clearCoilCutMask();
      clearPipeCutMask();
      syncPluginFastPreview(previewGroup, null);
      return;
    }
    const def = getActivePluginDef({ active: pluginToolActive, pluginId: pluginToolId });
    if (!def) {
      clearBoxCutMask();
      clearSphereCutMask();
      clearCylinderCutMask();
      clearTorusCutMask();
      clearCoilCutMask();
      clearPipeCutMask();
      syncPluginFastPreview(previewGroup, null);
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      clearPluginAngleGizmo();
      return;
    }

    const pickedTangents =
      pluginToolPickMode?.kind === 'circle-footprint' ? pluginToolPickMode.tangentCurves : [];
    const activePlaneForOverlay = activePluginPlane(
      def,
      pluginToolValues,
      pluginToolPickMode && 'planeInputId' in pluginToolPickMode
        ? pluginToolPickMode.planeInputId
        : undefined,
    );
    const helperOverlay =
      pluginHelperLines.length > 0 ||
      pickedTangents.length > 0 ||
      pluginHoveredTangent !== null ||
      (pluginToolPickMode?.kind === 'helper-line' && pluginToolPickMode.startPoint && pluginHoverPoint)
        ? {
            lines: pluginHelperLines,
            draft:
              pluginToolPickMode?.kind === 'helper-line' && pluginToolPickMode.startPoint && pluginHoverPoint
                ? { a: pluginToolPickMode.startPoint, b: pluginHoverPoint.point }
                : null,
            tangentPlane: activePlaneForOverlay,
            pickedTangents,
            hoveredTangent: pluginHoveredTangent,
          }
        : null;

    if (pluginToolPickMode?.kind === 'helper-line') {
      clearBoxCutMask();
      clearSphereCutMask();
      syncPluginFastPreview(previewGroup, null, helperOverlay);
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      return;
    }

    if (pluginToolPickMode?.kind === 'point') {
      clearBoxCutMask();
      clearSphereCutMask();
      const plane = activePluginPlane(def, pluginToolValues, pluginToolPickMode.planeInputId);
      const hoverScene =
        def.kind === 'sketch' && plane && pluginHoverPoint
          ? tryBuildFastPluginPreview(
              def,
              {
                ...pluginToolValues,
                [pluginToolPickMode.inputId]: {
                  point: pluginHoverPoint.point,
                  uv: pluginHoverPoint.uv,
                },
              },
              document,
            )
          : null;
      syncPluginFastPreview(
        previewGroup,
        hoverScene
          ? { mode: 'primitive', scene: hoverScene }
          : plane && pluginHoverPoint
            ? {
                mode: 'point-dot',
                plane,
                point: pluginHoverPoint.point,
                snappedOrigin: pluginHoverPoint.snappedOrigin,
              }
            : null,
        helperOverlay,
      );
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      return;
    }

    if (pluginToolPickMode?.kind === 'circle-footprint') {
      clearBoxCutMask();
      clearSphereCutMask();
      clearCylinderCutMask();
      const plane = activePluginPlane(def, pluginToolValues, pluginToolPickMode.planeInputId);
      const ptVal = pluginToolValues[pluginToolPickMode.pointInputId] as { point?: [number, number, number] } | null;
      const dia = parsePluginLengthMm(pluginToolValues[pluginToolPickMode.diameterInputId]) ?? 0;
      syncPluginFastPreview(
        previewGroup,
        plane && ptVal?.point
          ? {
              mode: 'circle-footprint',
              plane,
              center: ptVal.point,
              diameter: dia,
            }
          : null,
        helperOverlay,
      );
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      return;
    }

    if (pluginToolPickMode?.kind === 'footprint') {
      clearBoxCutMask();
      clearSphereCutMask();
      const plane = activePluginPlane(def, pluginToolValues, pluginToolPickMode.planeInputId);
      const ptVal = pluginToolValues[pluginToolPickMode.pointInputId] as { point?: [number, number, number] } | null;
      const l = parsePluginLengthMm(pluginToolValues[pluginToolPickMode.xInputId]) ?? 0;
      const w = parsePluginLengthMm(pluginToolValues[pluginToolPickMode.yInputId]) ?? 0;
      syncPluginFastPreview(
        previewGroup,
        plane && ptVal?.point
          ? {
              mode: 'footprint',
              plane,
              corner: ptVal.point,
              length: l,
              width: w,
            }
          : null,
        helperOverlay,
      );
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      return;
    }

    if (pluginToolPickMode?.kind === 'path') {
      clearBoxCutMask();
      clearSphereCutMask();
      clearCylinderCutMask();
      clearTorusCutMask();
      clearCoilCutMask();
      clearPipeCutMask();
      const res = rendererRef.current
        ? new THREE.Vector2(
            Math.max(rendererRef.current.domElement.clientWidth, 1),
            Math.max(rendererRef.current.domElement.clientHeight, 1),
          )
        : new THREE.Vector2(1280, 720);
      syncPluginFastPreview(
        previewGroup,
        pluginHoverPath
          ? {
              mode: 'path-hover',
              points: pluginHoverPath.points,
              closed: pluginHoverPath.closed,
            }
          : null,
        helperOverlay,
        res,
      );
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      return;
    }

    const fastScene = tryBuildFastPluginPreview(def, pluginToolValues, document);
    const keepGizmoWhilePicking =
      (pluginToolPickMode?.kind === 'bodies' && fastScene?.primitive.kind === 'scale-transform') ||
      ((pluginToolPickMode?.kind === 'faces' || pluginToolPickMode?.kind === 'edges') &&
        fastScene?.primitive.kind === 'draft-preview') ||
      (pluginToolPickMode?.kind === 'profile' && def.id === 'loft' && Boolean(fastScene));
    if (pluginToolPickMode !== null && !keepGizmoWhilePicking) {
      clearBoxCutMask();
      clearSphereCutMask();
      syncPluginFastPreview(previewGroup, null, helperOverlay);
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      clearPluginAngleGizmo();
      return;
    }
    const useGpuBoxMask =
      fastScene?.primitive.kind === 'box' &&
      (fastScene.operation === 'cut' || fastScene.operation === 'intersect');
    const useGpuSphereMask =
      fastScene?.primitive.kind === 'sphere' &&
      (fastScene.operation === 'cut' || fastScene.operation === 'intersect');
    const useGpuCylinderMask =
      fastScene?.primitive.kind === 'cylinder' &&
      (fastScene.operation === 'cut' || fastScene.operation === 'intersect');
    const useGpuTorusMask =
      fastScene?.primitive.kind === 'torus' &&
      (fastScene.operation === 'cut' || fastScene.operation === 'intersect');
    const useGpuCoilMask =
      fastScene?.primitive.kind === 'coil' &&
      (fastScene.operation === 'cut' || fastScene.operation === 'intersect');
    const useGpuPipeMask =
      fastScene?.primitive.kind === 'pipe' &&
      (fastScene.operation === 'cut' || fastScene.operation === 'intersect');
    if (useGpuBoxMask && fastScene.primitive.kind === 'box') {
      clearSphereCutMask();
      clearCylinderCutMask();
      clearTorusCutMask();
      clearCoilCutMask();
      clearPipeCutMask();
      showBoxCutMask(
        fastScene.primitive.center,
        fastScene.primitive.x,
        fastScene.primitive.y,
        fastScene.primitive.normal,
        [
          fastScene.primitive.length * 0.5,
          fastScene.primitive.width * 0.5,
          fastScene.primitive.height * 0.5,
        ],
        fastScene.operation as 'cut' | 'intersect',
        themeColor('solid-edge') || '#d0cbc2',
      );
    } else if (useGpuSphereMask && fastScene.primitive.kind === 'sphere') {
      clearBoxCutMask();
      clearCylinderCutMask();
      clearTorusCutMask();
      showSphereCutMask(
        fastScene.primitive.center,
        fastScene.primitive.diameter * 0.5,
        fastScene.operation as 'cut' | 'intersect',
        themeColor('solid-edge') || '#d0cbc2',
      );
    } else if (useGpuCylinderMask && fastScene.primitive.kind === 'cylinder') {
      clearBoxCutMask();
      clearSphereCutMask();
      clearTorusCutMask();
      const absH = Math.abs(fastScene.primitive.height);
      const ax = fastScene.primitive.axis;
      const aLen = Math.hypot(ax[0], ax[1], ax[2]) || 1;
      const axisUnit: [number, number, number] = [ax[0] / aLen, ax[1] / aLen, ax[2] / aLen];
      const basePt: [number, number, number] = [
        fastScene.primitive.center[0] - axisUnit[0] * (absH * 0.5),
        fastScene.primitive.center[1] - axisUnit[1] * (absH * 0.5),
        fastScene.primitive.center[2] - axisUnit[2] * (absH * 0.5),
      ];
      showCylinderCutMask(
        basePt,
        axisUnit,
        Math.abs(fastScene.primitive.diameter) * 0.5,
        absH,
        fastScene.operation as 'cut' | 'intersect',
        themeColor('solid-edge') || '#d0cbc2',
      );
    } else if (useGpuTorusMask && fastScene.primitive.kind === 'torus') {
      clearBoxCutMask();
      clearSphereCutMask();
      clearCylinderCutMask();
      clearCoilCutMask();
      showTorusCutMask(
        fastScene.primitive.center,
        fastScene.primitive.axis,
        Math.abs(fastScene.primitive.diameter) * 0.5,
        Math.abs(fastScene.primitive.thickness) * 0.5,
        fastScene.operation as 'cut' | 'intersect',
        themeColor('solid-edge') || '#d0cbc2',
      );
    } else if (useGpuCoilMask && fastScene.primitive.kind === 'coil') {
      clearBoxCutMask();
      clearSphereCutMask();
      clearCylinderCutMask();
      clearTorusCutMask();
      clearPipeCutMask();
      const radius = Math.abs(fastScene.primitive.diameter) * 0.5;
      const absH = Math.abs(fastScene.primitive.height);
      const sec = Math.abs(fastScene.primitive.sectionSize);
      const clamped = Math.max(-60, Math.min(60, fastScene.primitive.angleDeg));
      const endR = Math.max(sec * 0.55 + 0.1, radius + absH * Math.tan((clamped * Math.PI) / 180));
      showCoilCutMask(
        fastScene.primitive.center,
        fastScene.primitive.x,
        fastScene.primitive.y,
        fastScene.primitive.normal,
        radius,
        sec * 0.5,
        fastScene.primitive.height,
        fastScene.primitive.revolutions,
        fastScene.operation as 'cut' | 'intersect',
        themeColor('solid-edge') || '#d0cbc2',
        endR,
      );
    } else if (useGpuPipeMask && fastScene.primitive.kind === 'pipe') {
      clearBoxCutMask();
      clearSphereCutMask();
      clearCylinderCutMask();
      clearTorusCutMask();
      clearCoilCutMask();
      const rawPts = fastScene.primitive.flip
        ? fastScene.primitive.path.points.slice().reverse()
        : fastScene.primitive.path.points;
      const trimmed = trimPipePointsRange(
        rawPts,
        Boolean(fastScene.primitive.path.closed),
        fastScene.primitive.startDistance,
        fastScene.primitive.distance,
      );
      const outerR = Math.abs(fastScene.primitive.sectionSize) * 0.5;
      const innerR =
        fastScene.primitive.hollow && fastScene.primitive.wallThickness > 0
          ? Math.max(0, outerR - fastScene.primitive.wallThickness)
          : 0;
      showPipeCutMask(
        trimmed.points,
        trimmed.closed,
        outerR,
        innerR,
        fastScene.operation as 'cut' | 'intersect',
        themeColor('solid-edge') || '#d0cbc2',
      );
    } else {
      clearBoxCutMask();
      clearSphereCutMask();
      clearCylinderCutMask();
      clearTorusCutMask();
      clearCoilCutMask();
      clearPipeCutMask();
    }
    syncPluginFastPreview(
      previewGroup,
      fastScene
        ? {
            mode: 'primitive',
            scene: fastScene,
            solidMeshes:
              fastScene.operation === 'cut'
                ? Array.from(solidFaceMeshMapRef.current.values())
                : undefined,
          }
        : null,
      helperOverlay,
    );

    const arrowInputs = getPluginGizmoArrowInputs(def, pluginToolValues);
    const angleInput = getPluginAngleGizmoInput(def, pluginToolValues);
    if (arrowInputs.length === 0 && !angleInput) {
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      clearPluginAngleGizmo();
      return;
    }
    const pipeTrimmed =
      fastScene?.primitive.kind === 'pipe'
        ? trimPipePointsRange(
            fastScene.primitive.flip
              ? fastScene.primitive.path.points.slice().reverse()
              : fastScene.primitive.path.points,
            Boolean(fastScene.primitive.path.closed),
            fastScene.primitive.startDistance,
            fastScene.primitive.distance,
          )
        : null;
    const pipeMid = pipeTrimmed ? pipeMidpointFrame(pipeTrimmed.points) : null;
    const pipeStart = pipeTrimmed ? pipeStartFrame(pipeTrimmed.points) : null;
    const pipeEnd = pipeTrimmed ? pipeEndFrame(pipeTrimmed.points) : null;
    const frame = activePluginGizmoFrame(def, pluginToolValues);
    const xDir = new THREE.Vector3(frame.x[0], frame.x[1], frame.x[2]).normalize();
    const yDir = new THREE.Vector3(frame.y[0], frame.y[1], frame.y[2]).normalize();
    const nDir = new THREE.Vector3(frame.normal[0], frame.normal[1], frame.normal[2]).normalize();
    const base = new THREE.Vector3(frame.origin[0], frame.origin[1], frame.origin[2]);

    // Rotate arrow axes by the plugin's active angle gizmo (if any, excluding draft/coil)
    // so length/width/radius arrows track rotated sketch & solid plugins while the angle
    // dial itself remains anchored to the unrotated 0° frame.
    let arrowXDir = xDir.clone();
    let arrowYDir = yDir.clone();
    if (
      angleInput &&
      fastScene?.primitive.kind !== 'draft-preview' &&
      fastScene?.primitive.kind !== 'coil'
    ) {
      const rawAng = Number.parseFloat(
        String(pluginToolValues[angleInput.id] ?? angleInput.default ?? '0').replace(/°$/, ''),
      );
      if (Number.isFinite(rawAng) && Math.abs(rawAng) > 1e-6) {
        const rad = (rawAng * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        arrowXDir = xDir.clone().multiplyScalar(c).addScaledVector(yDir, s).normalize();
        arrowYDir = xDir.clone().multiplyScalar(-s).addScaledVector(yDir, c).normalize();
      }
    }
    const centeredSketchArrows = def.kind === 'sketch';

    let extX = 0;
    let extY = 0;
    let extN = 0;
    for (const inp of arrowInputs) {
      const v = parsePluginLengthMm(pluginToolValues[inp.id]) ?? 40;
      if (inp.gizmo === 'x') extX = v;
      else if (inp.gizmo === 'y') extY = v;
      else extN = v;
    }

    // `syncMultiArrows` offsets each arrow from `origin` along `direction` by `travel`.
    // Flip `direction` when `valMm < 0` and pass `Math.abs(valMm)` so arrows ALWAYS point
    // outward away from the box even when dragged into negative quadrants!
    const scaleBox = pluginScaleBodiesBoxAndAnchor(pluginToolValues, solids);
    const specs = arrowInputs.map((inp, idx) => {
      if (inp.gizmo === 'scale-distance' && scaleBox) {
        const rf = pluginToolValues.refFace as { origin?: [number, number, number]; normal?: [number, number, number] } | null | undefined;
        if (rf && Array.isArray(rf.origin) && Array.isArray(rf.normal)) {
          const delta = parsePluginLengthMm(pluginToolValues[inp.id]) ?? 0;
          const sx = pluginToolValues.mode === 'nonUniform' ? Math.max(0.01, Number(pluginToolValues.sx ?? 1) || 1) : Math.max(0.01, Number(pluginToolValues.factor ?? 1) || 1);
          const sy = pluginToolValues.mode === 'nonUniform' ? Math.max(0.01, Number(pluginToolValues.sy ?? 1) || 1) : sx;
          const sz = pluginToolValues.mode === 'nonUniform' ? Math.max(0.01, Number(pluginToolValues.sz ?? 1) || 1) : sx;
          const scaledPt: [number, number, number] = [
            scaleBox.anchor[0] + sx * (rf.origin[0] - scaleBox.anchor[0]),
            scaleBox.anchor[1] + sy * (rf.origin[1] - scaleBox.anchor[1]),
            scaleBox.anchor[2] + sz * (rf.origin[2] - scaleBox.anchor[2]),
          ];
          const shiftAlongN =
            (scaledPt[0] - rf.origin[0]) * rf.normal[0] +
            (scaledPt[1] - rf.origin[1]) * rf.normal[1] +
            (scaledPt[2] - rf.origin[2]) * rf.normal[2];
          return {
            id: idx,
            origin: new THREE.Vector3(
              scaledPt[0] - shiftAlongN * rf.normal[0],
              scaledPt[1] - shiftAlongN * rf.normal[1],
              scaledPt[2] - shiftAlongN * rf.normal[2],
            ),
            direction: new THREE.Vector3(...rf.normal).normalize(),
            normal: new THREE.Vector3(...rf.normal).normalize(),
            travel: delta,
            convex: false,
          };
        }
      }
      if (
        (inp.gizmo === 'scale-factor' ||
          inp.gizmo === 'scale-sx' ||
          inp.gizmo === 'scale-sy' ||
          inp.gizmo === 'scale-sz') &&
        scaleBox
      ) {
        const axisIdx =
          inp.gizmo === 'scale-sx' ? 0 : inp.gizmo === 'scale-sy' ? 1 : 2;
        const posDist = scaleBox.max[axisIdx] - scaleBox.anchor[axisIdx];
        const negDist = scaleBox.anchor[axisIdx] - scaleBox.min[axisIdx];
        const dirSign = posDist >= negDist ? 1 : -1;
        const baseExtent = Math.max(1, posDist, negDist);
        const factorVal = Math.max(0.01, Number(pluginToolValues[inp.id] ?? 1) || 1);
        const cx = (scaleBox.min[0] + scaleBox.max[0]) * 0.5;
        const cy = (scaleBox.min[1] + scaleBox.max[1]) * 0.5;
        const cz = (scaleBox.min[2] + scaleBox.max[2]) * 0.5;
        const sx = inp.gizmo === 'scale-factor' ? factorVal : Math.max(0.01, Number(pluginToolValues.sx ?? 1) || 1);
        const sy = inp.gizmo === 'scale-factor' ? factorVal : Math.max(0.01, Number(pluginToolValues.sy ?? 1) || 1);
        const sz = inp.gizmo === 'scale-factor' ? factorVal : Math.max(0.01, Number(pluginToolValues.sz ?? 1) || 1);
        const scx = scaleBox.anchor[0] + sx * (cx - scaleBox.anchor[0]);
        const scy = scaleBox.anchor[1] + sy * (cy - scaleBox.anchor[1]);
        const scz = scaleBox.anchor[2] + sz * (cz - scaleBox.anchor[2]);
        const originArr: [number, number, number] = [scx, scy, scz];
        originArr[axisIdx] = scaleBox.anchor[axisIdx] + dirSign * baseExtent;
        const dirArr: [number, number, number] = [0, 0, 0];
        dirArr[axisIdx] = dirSign;
        const normArr: [number, number, number] = axisIdx === 2 ? [1, 0, 0] : [0, 0, 1];
        const color =
          inp.gizmo === 'scale-sx'
            ? '#ef4444'
            : inp.gizmo === 'scale-sy'
              ? '#22c55e'
              : inp.gizmo === 'scale-sz'
                ? '#3b82f6'
                : undefined;
        const hotColor =
          inp.gizmo === 'scale-sx'
            ? '#f87171'
            : inp.gizmo === 'scale-sy'
              ? '#4ade80'
              : inp.gizmo === 'scale-sz'
                ? '#60a5fa'
                : undefined;
        return {
          id: idx,
          origin: new THREE.Vector3(...originArr),
          direction: new THREE.Vector3(...dirArr),
          normal: new THREE.Vector3(...normArr),
          travel: (factorVal - 1) * baseExtent,
          convex: false,
          ...(color ? { color, hotColor } : {}),
        };
      }
      if (inp.gizmo === 'path-radius' && pipeMid) {
        const secMm = parsePluginLengthMm(pluginToolValues[inp.id]) ?? 10;
        return {
          id: idx,
          origin: new THREE.Vector3(...pipeMid.origin),
          direction: new THREE.Vector3(...pipeMid.normal),
          normal: new THREE.Vector3(...pipeMid.tangent),
          travel: Math.max(Math.abs(secMm) * 0.5, 0.5),
          convex: false,
        };
      }
      if (inp.gizmo === 'path-wall' && pipeMid) {
        const secMm = parsePluginLengthMm(pluginToolValues.sectionSize) ?? 10;
        const wallMm = parsePluginLengthMm(pluginToolValues[inp.id]) ?? 2;
        const outerR = Math.max(Math.abs(secMm) * 0.5, 0.5);
        const midN = new THREE.Vector3(...pipeMid.normal).normalize();
        const midT = new THREE.Vector3(...pipeMid.tangent).normalize();
        // Place Wall arrow 90° around the pipe from Section Size, pointing INWARD from outer rim
        const binorm = new THREE.Vector3().crossVectors(midT, midN).normalize();
        const wallOrigin = new THREE.Vector3(...pipeMid.origin).addScaledVector(binorm, outerR);
        return {
          id: idx,
          origin: wallOrigin,
          direction: binorm.clone().negate(),
          normal: midT,
          travel: Math.max(Math.min(Math.abs(wallMm), outerR * 0.9), 0.25),
          convex: false,
        };
      }
      if (inp.gizmo === 'path-start' && pipeStart) {
        return {
          id: idx,
          origin: new THREE.Vector3(...pipeStart.origin),
          direction: new THREE.Vector3(...pipeStart.tangent),
          normal: new THREE.Vector3(...pipeStart.normal),
          travel: 0.5,
          convex: false,
        };
      }
      if (inp.gizmo === 'path-end' && pipeEnd) {
        return {
          id: idx,
          origin: new THREE.Vector3(...pipeEnd.origin),
          direction: new THREE.Vector3(...pipeEnd.tangent),
          normal: new THREE.Vector3(...pipeEnd.normal),
          travel: 0.5,
          convex: false,
        };
      }
      const valMm = parsePluginLengthMm(pluginToolValues[inp.id]) ?? 40;
      const sign = valMm < 0 ? -1 : 1;
      const absTravel = Math.max(Math.abs(valMm), 0.5);
      if (inp.gizmo === 'radius') {
        const radiusOrigin =
          fastScene?.primitive.kind === 'sphere' ||
          fastScene?.primitive.kind === 'cylinder' ||
          fastScene?.primitive.kind === 'torus'
            ? new THREE.Vector3(...fastScene.primitive.center)
            : base.clone();
        return {
          id: idx,
          origin: radiusOrigin,
          direction: arrowXDir.clone(),
          normal: nDir.clone(),
          travel: Math.max(Math.abs(valMm) * 0.5, 1),
          convex: false,
        };
      }
      if (inp.gizmo === 'tube') {
        const majorR =
          fastScene?.primitive.kind === 'torus'
            ? Math.abs(fastScene.primitive.diameter) * 0.5
            : 20;
        const tubeOrigin = base.clone().addScaledVector(xDir, majorR);
        return {
          id: idx,
          origin: tubeOrigin,
          direction: nDir.clone(),
          normal: xDir.clone(),
          travel: Math.max(Math.abs(valMm) * 0.5, 0.5),
          convex: false,
        };
      }
      if (inp.gizmo === 'x') {
        if (centeredSketchArrows) {
          return {
            id: idx,
            origin: base.clone(),
            direction: arrowXDir.clone().multiplyScalar(sign),
            normal: nDir.clone(),
            travel: Math.max(Math.abs(valMm) * 0.5, 0.5),
            convex: false,
          };
        }
        const origin = base
          .clone()
          .addScaledVector(arrowYDir, extY * 0.5)
          .addScaledVector(nDir, extN * 0.5);
        return {
          id: idx,
          origin,
          direction: arrowXDir.clone().multiplyScalar(sign),
          normal: nDir.clone(),
          travel: absTravel,
          convex: false,
        };
      }
      if (inp.gizmo === 'inward') {
        return {
          id: idx,
          origin: base.clone(),
          direction: nDir.clone().negate(),
          normal: arrowXDir.clone(),
          travel: Math.max(Math.abs(valMm), 0.5),
          convex: false,
        };
      }
      if (inp.gizmo === 'y') {
        if (centeredSketchArrows) {
          return {
            id: idx,
            origin: base.clone(),
            direction: arrowYDir.clone().multiplyScalar(sign),
            normal: nDir.clone(),
            travel: Math.max(Math.abs(valMm) * 0.5, 0.5),
            convex: false,
          };
        }
        const origin = base
          .clone()
          .addScaledVector(arrowXDir, extX * 0.5)
          .addScaledVector(nDir, extN * 0.5);
        return {
          id: idx,
          origin,
          direction: arrowYDir.clone().multiplyScalar(sign),
          normal: nDir.clone(),
          travel: absTravel,
          convex: false,
        };
      }
      const origin = base
        .clone()
        .addScaledVector(xDir, extX * 0.5)
        .addScaledVector(yDir, extY * 0.5);
      return {
        id: idx,
        origin,
        direction: nDir.clone().multiplyScalar(sign),
        normal: xDir.clone(),
        travel: absTravel,
        convex: false,
      };
    });

    pluginArrowsRef.current = syncMultiArrows(arrowGroup, specs);
    if (cameraController && rendererRef.current && pluginArrowsRef.current.length) {
      poseExtrudeArrows(
        pluginArrowsRef.current,
        cameraController.camera,
        rendererRef.current.domElement.clientHeight,
      );
    }

    if (angleInput) {
      const rawAng = Number.parseFloat(
        String(pluginToolValues[angleInput.id] ?? angleInput.default ?? '0').replace(/°$/, ''),
      );
      const deg = Number.isFinite(rawAng) ? rawAng : 0;
      const angle2Input = getPluginSecondAngleGizmoInput(def, pluginToolValues);
      let deg2: number | null = null;
      if (angle2Input) {
        const rawAng2 = Number.parseFloat(
          String(pluginToolValues[angle2Input.id] ?? angle2Input.default ?? '0').replace(/°$/, ''),
        );
        deg2 = Number.isFinite(rawAng2) ? rawAng2 : 0;
      }
      let gizmo = pluginAngleGizmoRef.current;
      if (!gizmo) {
        gizmo = createAngleGizmo();
        angleGizmoGroup.add(gizmo.group);
        pluginAngleGizmoRef.current = gizmo;
      }
      if (fastScene?.primitive.kind === 'draft-preview') {
        const dp = fastScene.primitive;
        const pLen = Math.hypot(dp.pullNormal[0], dp.pullNormal[1], dp.pullNormal[2]) || 1;
        const pullDir: [number, number, number] = dp.flipPullDirection
          ? [-dp.pullNormal[0] / pLen, -dp.pullNormal[1] / pLen, -dp.pullNormal[2] / pLen]
          : [dp.pullNormal[0] / pLen, dp.pullNormal[1] / pLen, dp.pullNormal[2] / pLen];
        const fLen = Math.hypot(dp.leadFaceNormal[0], dp.leadFaceNormal[1], dp.leadFaceNormal[2]) || 1;
        const fn: [number, number, number] = [
          dp.leadFaceNormal[0] / fLen,
          dp.leadFaceNormal[1] / fLen,
          dp.leadFaceNormal[2] / fLen,
        ];
        const dot = fn[0] * pullDir[0] + fn[1] * pullDir[1] + fn[2] * pullDir[2];
        const rx = fn[0] - pullDir[0] * dot;
        const ry = fn[1] - pullDir[1] * dot;
        const rz = fn[2] - pullDir[2] * dot;
        const rLen = Math.hypot(rx, ry, rz);
        const radial: [number, number, number] = rLen > 1e-8 ? [rx / rLen, ry / rLen, rz / rLen] : [1, 0, 0];
        const u: [number, number, number] = pullDir;
        const v: [number, number, number] = [-radial[0], -radial[1], -radial[2]];
        const cx = u[1] * v[2] - u[2] * v[1];
        const cy = u[2] * v[0] - u[0] * v[2];
        const cz = u[0] * v[1] - u[1] * v[0];
        const cLen = Math.hypot(cx, cy, cz);
        const normal: [number, number, number] = cLen > 1e-8 ? [cx / cLen, cy / cLen, cz / cLen] : [0, 1, 0];
        gizmo.setFrame(dp.leadFaceOrigin, u, v, normal);
      } else if (fastScene?.primitive.kind === 'coil') {
        const h = fastScene.primitive.height;
        const axisSign = h >= 0 ? 1 : -1;
        const midOrigin = base.clone().addScaledVector(nDir, h * 0.5);
        const axisVec = nDir.clone().multiplyScalar(axisSign);
        gizmo.setFrame(
          [midOrigin.x, midOrigin.y, midOrigin.z],
          [-xDir.x, -xDir.y, -xDir.z],
          [axisVec.x, axisVec.y, axisVec.z],
          [yDir.x, yDir.y, yDir.z],
        );
      } else {
        gizmo.setFrame(
          [base.x, base.y, base.z],
          [xDir.x, xDir.y, xDir.z],
          [yDir.x, yDir.y, yDir.z],
          [nDir.x, nDir.y, nDir.z],
        );
      }
      gizmo.setAngleDeg(deg);
      gizmo.setSecondAngleDeg(deg2 !== null ? -deg2 : null);
      if (cameraController && rendererRef.current) {
        gizmo.pose(cameraController.camera, rendererRef.current.domElement.clientHeight);
      }
    } else {
      clearPluginAngleGizmo();
    }

    return () => {
      pluginArrowsRef.current = syncMultiArrows(arrowGroup, []);
      clearPluginAngleGizmo();
      if (isPrimitivePreviewHeld('plugin', useKernelStore.getState().generation)) return;
      clearBoxCutMask();
      clearSphereCutMask();
      clearCylinderCutMask();
      clearTorusCutMask();
      clearCoilCutMask();
      clearPipeCutMask();
      syncPluginFastPreview(previewGroup, null);
    };
  }, [pluginToolActive, pluginToolId, pluginToolValues, pluginToolPickMode, pluginHoverPoint, pluginHoverPath, pluginHoveredTangent, pluginHelperLines, document, solids, kernelGeneration, cameraController]);

  useEffect(() => {
    const previewGroup = threadPreviewGroupRef.current;
    const arrowGroup = threadArrowGroupRef.current;

    const activeThreadFaces =
      threadFaces.length > 0
        ? threadFaces
        : threadFace
          ? [threadFace, ...(threadMateFace ? [threadMateFace] : [])]
          : [];

    // When editing an existing thread, the edit rollback finishes asynchronously in the worker;
    // re-enrich cylinder frames as soon as the rolled-back solids arrive.
    if (threadActive && activeThreadFaces.some((f) => !f.cylinder)) {
      useThreadStore.getState().refreshFacesFromSolids();
    }

    if (!threadActive || activeThreadFaces.length === 0) {
      if (
        (kernelPreviewCommitHeld || useKernelStore.getState().previewCommitHeld) &&
        previewGroup.children.length > 0
      ) {
        threadArrowsRef.current = syncMultiArrows(arrowGroup, []);
        return;
      }
      threadHiddenFaceKeysRef.current.clear();
      threadGhostBodiesRef.current = Boolean(threadActive && (threadXray || threadPickingMate));
      applyPullHideRef.current();
      syncThreadPreview(previewGroup, null);
      refreshOverhangOverlayRef.current();
      threadArrowsRef.current = syncMultiArrows(arrowGroup, []);
      return;
    }

    // If "Thread into body" is selected, resolve the Combine-Cut mating hole face(s) from
    // `displaySolids` (which already contains the fast preview cut!) and feed them straight
    // into the existing mating-pair preview & masking pipeline!
    const cutHolePicks = resolveCutBodyHolePicks(
      activeThreadFaces,
      threadSide,
      threadCutIntoBodies,
      displaySolids,
    );
    const effectiveThreadFaces =
      cutHolePicks.length > 0 ? [...activeThreadFaces, ...cutHolePicks] : activeThreadFaces;

    // Filter out any thread preview spec whose host body is currently hidden in the Browser!
    const allSpecs = threadViewportPreviewSpecs({
      face: effectiveThreadFaces[0],
      faces: effectiveThreadFaces,
      mateFace: threadMateFace,
      cutIntoBodies: cutHolePicks.length > 0 ? undefined : threadCutIntoBodies,
      series: threadSeries,
      size: threadSize,
      pitchOverride: threadPitchOverride,
      side: threadSide,
      hand: threadHand,
      fit: threadFit,
      clearance: threadClearance,
      clearanceBias: threadClearanceBias,
      depth: threadDepth,
      profile: threadProfile,
      fullLength: threadFullLength,
      length: threadLength,
      offset: threadOffset,
      flipEnd: threadFlipEnd,
      leadIn: threadLeadIn,
      leadOut: threadLeadOut,
      shankClearance: threadShankClearance,
    });
    const specs = allSpecs
      .filter((s) => !s.bodyId || document.bodies[s.bodyId]?.visible !== false)
      .map((s) => ({ ...s, meshTint: !threadModeled }));
    syncThreadPreview(previewGroup, specs);
    applyClippingToObject(previewGroup, clipPlanesRef.current);

    // Mask all original un-cut cylindrical face(s) AND any open-tip cap faces (so their oversized
    // caps & silhouette lines don't cover the chamfered/shaved thread tips!).
    const nextHidden = new Set<string>();
    if (specs.length > 0) {
      for (const tf of effectiveThreadFaces) {
        if (!specs.some((sp) => sp.bodyId === tf.bodyId)) continue;
        nextHidden.add(`${tf.bodyId}|${tf.faceName}`);
        if (!tf.cylinder) continue;
        const cyl = tf.cylinder;
        const matchingSpec = specs.find(
          (sp) =>
            sp.bodyId === tf.bodyId &&
            Math.hypot(
              sp.origin[0] - cyl.origin[0],
              sp.origin[1] - cyl.origin[1],
              sp.origin[2] - cyl.origin[2],
            ) < 50,
        );
        if (matchingSpec && matchingSpec.side === 'external') {
          const solid = displaySolids.find((s) => s.bodyId === tf.bodyId);
          if (solid) {
            for (const f of solid.faces) {
              if (f.geomType !== 'plane') continue;
              const pos = f.positions;
              if (pos.length < 9) continue;
              let tMinF = Infinity, tMaxF = -Infinity, rMaxF = 0;
              for (let i = 0; i + 2 < pos.length; i += 3) {
                const vx = pos[i] - cyl.origin[0];
                const vy = pos[i + 1] - cyl.origin[1];
                const vz = pos[i + 2] - cyl.origin[2];
                const t = vx * cyl.axis[0] + vy * cyl.axis[1] + vz * cyl.axis[2];
                if (t < tMinF) tMinF = t;
                if (t > tMaxF) tMaxF = t;
                const px = vx - t * cyl.axis[0];
                const py = vy - t * cyl.axis[1];
                const pz = vz - t * cyl.axis[2];
                const r = Math.hypot(px, py, pz);
                if (r > rMaxF) rMaxF = r;
              }
              const isOpenTipCap =
                rMaxF <= cyl.radius + 0.08 &&
                tMaxF - tMinF < 0.05 &&
                ((!matchingSpec.runoutStart && Math.abs(tMinF - cyl.tMin) < 0.05) ||
                  (!matchingSpec.runoutEnd && Math.abs(tMaxF - cyl.tMax) < 0.05));
              if (isOpenTipCap) {
                nextHidden.add(`${tf.bodyId}|${f.faceName}`);
              }
            }
          }
        }
      }
    }
    threadHiddenFaceKeysRef.current = nextHidden;
    threadGhostBodiesRef.current = Boolean(threadXray || threadPickingMate);
    applyPullHideRef.current();
    refreshOverhangOverlayRef.current();
    if (activeClipPlanes.length > 0) setThreadSectionTick((t) => t + 1);

    const arrowGeom = threadLengthArrowGeometry({
      face: threadFace,
      fullLength: threadFullLength,
      length: threadLength,
      offset: threadOffset,
      flipEnd: threadFlipEnd,
    });
    const arrowSpecs = arrowGeom
      ? [
          {
            id: 0,
            origin: new THREE.Vector3(...arrowGeom.origin),
            direction: new THREE.Vector3(...arrowGeom.dir).normalize(),
            normal: new THREE.Vector3(...arrowGeom.dir).normalize(),
            travel: arrowGeom.distance,
          },
          {
            id: 1,
            origin: new THREE.Vector3(...arrowGeom.origin),
            direction: new THREE.Vector3(...arrowGeom.dir).normalize().negate(),
            normal: new THREE.Vector3(...arrowGeom.dir).normalize().negate(),
            travel: 0,
            color: '#f5c451',
            hotColor: '#ffd978',
          },
        ]
      : [];
    threadArrowsRef.current = syncMultiArrows(arrowGroup, arrowSpecs);
    if (cameraController && rendererRef.current && threadArrowsRef.current.length) {
      poseExtrudeArrows(
        threadArrowsRef.current,
        cameraController.camera,
        rendererRef.current.domElement.clientHeight,
      );
    }
  }, [
    threadActive,
    threadFace,
    threadFaces,
    threadMateFace,
    threadSeries,
    threadSize,
    threadPitchOverride,
    threadSide,
    threadHand,
    threadFit,
    threadClearance,
    threadClearanceBias,
    threadDepth,
    threadProfile,
    threadModeled,
    threadFullLength,
    threadLength,
    threadOffset,
    threadFlipEnd,
    threadLeadIn,
    threadLeadOut,
    threadShankClearance,
    threadPickingMate,
    threadCutIntoBodies,
    threadXray,
    activeClipPlanes,
    displaySolids,
    solids,
    document.bodies,
    cameraController,
    kernelGeneration,
    kernelPreviewCommitHeld,
    themeMode,
    themeOverrides,
  ]);

  useEffect(() => {
    const previewGroup = threadPreviewGroupRef.current;
    const arrowGroup = threadArrowGroupRef.current;
    return () => {
      threadHiddenFaceKeysRef.current.clear();
      threadGhostBodiesRef.current = false;
      applyPullHideRef.current();
      syncThreadPreview(previewGroup, null);
      refreshOverhangOverlayRef.current();
      threadArrowsRef.current = syncMultiArrows(arrowGroup, []);
    };
  }, []);

  // Render committed deferred (`modeled: false`) threads permanently as exact 3D helical meshes
  // so clicking OK with Modeled helix OFF keeps realistic threads visible in the viewport!
  useEffect(() => {
    const group = committedThreadsGroupRef.current;
    const limit = document.rollbackIndex !== null ? document.rollbackIndex : document.features.length;
    const deferredSpecs: import('./threadPreview').ThreadPreviewSpec[] = [];
    const nextHidden = new Set<string>();

    for (let i = 0; i < limit; i += 1) {
      const feat = document.features[i];
      if (feat.type !== 'solid.thread' || feat.suppressed || feat.params.modeled === true) continue;
      if (threadActive && feat.id === threadEditingId) continue;
      const { specs, maskedFaces } = committedDeferredThreadSpecs(
        feat,
        displaySolids,
        document.features.slice(i + 1, limit),
      );
      for (const spec of specs) {
        if (!spec.bodyId || document.bodies[spec.bodyId]?.visible !== false) {
          deferredSpecs.push({ ...spec, meshTint: true });
        }
      }
      for (const mf of maskedFaces) {
        if (document.bodies[mf.bodyId]?.visible === false) continue;
        nextHidden.add(`${mf.bodyId}|${mf.faceName}`);
        // Also mask open-tip cap face on external bolts
        if (mf.side === 'external' && mf.cylinder) {
          const solid = displaySolids.find((s) => s.bodyId === mf.bodyId);
          const cyl = mf.cylinder;
          if (solid) {
            for (const f of solid.faces) {
              if (f.geomType !== 'plane' || f.positions.length < 9) continue;
              let tMinF = Infinity, tMaxF = -Infinity, rMaxF = 0;
              for (let p = 0; p + 2 < f.positions.length; p += 3) {
                const vx = f.positions[p] - cyl.origin[0];
                const vy = f.positions[p + 1] - cyl.origin[1];
                const vz = f.positions[p + 2] - cyl.origin[2];
                const t = vx * cyl.axis[0] + vy * cyl.axis[1] + vz * cyl.axis[2];
                if (t < tMinF) tMinF = t;
                if (t > tMaxF) tMaxF = t;
                const px = vx - t * cyl.axis[0];
                const py = vy - t * cyl.axis[1];
                const pz = vz - t * cyl.axis[2];
                const r = Math.hypot(px, py, pz);
                if (r > rMaxF) rMaxF = r;
              }
              const isOpenTipCap =
                rMaxF <= cyl.radius + 0.08 &&
                tMaxF - tMinF < 0.05 &&
                ((!mf.runoutStart && Math.abs(tMinF - cyl.tMin) < 0.05) ||
                  (!mf.runoutEnd && Math.abs(tMaxF - cyl.tMax) < 0.05));
              if (isOpenTipCap) nextHidden.add(`${mf.bodyId}|${f.faceName}`);
            }
          }
        }
      }
    }

    syncThreadPreview(group, deferredSpecs.length > 0 ? deferredSpecs : null);
    applyClippingToObject(group, clipPlanesRef.current);
    committedThreadHiddenFaceKeysRef.current = nextHidden;
    applyPullHideRef.current();
    refreshOverhangOverlayRef.current();
    if (activeClipPlanes.length > 0) setThreadSectionTick((t) => t + 1);

    return () => {
      committedThreadHiddenFaceKeysRef.current.clear();
      applyPullHideRef.current();
      syncThreadPreview(group, null);
      refreshOverhangOverlayRef.current();
    };
  }, [
    document.features,
    document.rollbackIndex,
    document.bodies,
    displaySolids,
    threadActive,
    threadEditingId,
    activeClipPlanes,
    themeMode,
    themeOverrides,
  ]);

  useEffect(() => {
    const previewGroup = sweepPreviewGroupRef.current;
    const arrowGroup = sweepArrowGroupRef.current;

    if (!sweepActive) {
      sweepArrowsRef.current = syncMultiArrows(arrowGroup, []);
      if (isPrimitivePreviewHeld('sweep', kernelGeneration)) return;
      syncSweepPreview(previewGroup, null);
      return;
    }

    const res = rendererRef.current
      ? new THREE.Vector2(
          Math.max(rendererRef.current.domElement.clientWidth, 1),
          Math.max(rendererRef.current.domElement.clientHeight, 1),
        )
      : new THREE.Vector2(1280, 720);

    if (sweepPick === 'path' && !sweepPath) {
      syncSweepPreview(
        previewGroup,
        sweepHoverPath
          ? {
              mode: 'pick-path',
              points: sweepHoverPath.points,
              closed: sweepHoverPath.closed,
              resolution: res,
            }
          : null,
      );
      sweepArrowsRef.current = syncMultiArrows(arrowGroup, []);
      return;
    }

    if (sweepProfile && sweepPath) {
      const distRatio = parseSweepDistance(sweepDistance);
      const twistDeg = parseSweepTwistDeg(sweepTwist);
      const taperDeg = parseSweepTaperDeg(sweepTaperAngle);
      const profileFrame = resolveSweepProfileFrame(useDocumentStore.getState().document, sweepProfile);
      syncSweepPreview(previewGroup, {
        mode: 'preview',
        profileUv: sweepProfile.uv,
        profileFrame,
        points: sweepPath.points,
        closed: sweepPath.closed,
        distance: distRatio,
        twistDeg,
        taperDeg,
        operation: sweepOperation,
        resolution: res,
      });

      const alignedForArrow = profileFrame
        ? alignSweepPolylinePoints(sweepPath.points, Boolean(sweepPath.closed), sweepProfile.uv, profileFrame)
        : { points: sweepPath.points, closed: Boolean(sweepPath.closed) };
      const totalLen = totalPathLength(alignedForArrow.points, alignedForArrow.closed);
      const trimmed =
        distRatio < 0.999 && totalLen > 1e-4
          ? trimPolylineByLength(alignedForArrow.points, alignedForArrow.closed, distRatio * totalLen)
          : { points: alignedForArrow.points, closed: alignedForArrow.closed };
      const end = pipeEndFrame(trimmed.points);
      const arrowSpecs = end
        ? [
            {
              id: 1,
              origin: new THREE.Vector3(...end.origin),
              direction: new THREE.Vector3(...end.tangent),
              normal: new THREE.Vector3(...end.normal),
              travel: 0.5,
              convex: false,
            },
          ]
        : [];
      sweepArrowsRef.current = syncMultiArrows(arrowGroup, arrowSpecs);
      if (cameraController && rendererRef.current && sweepArrowsRef.current.length) {
        poseExtrudeArrows(
          sweepArrowsRef.current,
          cameraController.camera,
          rendererRef.current.domElement.clientHeight,
        );
      }

      return () => {
        sweepArrowsRef.current = syncMultiArrows(arrowGroup, []);
        if (isPrimitivePreviewHeld('sweep', useKernelStore.getState().generation)) return;
        syncSweepPreview(previewGroup, null);
      };
    }

    syncSweepPreview(previewGroup, null);
    sweepArrowsRef.current = syncMultiArrows(arrowGroup, []);
  }, [
    sweepActive,
    sweepPick,
    sweepProfile,
    sweepPath,
    sweepHoverPath,
    sweepDistance,
    sweepTwist,
    sweepTaperAngle,
    sweepOperation,
    kernelGeneration,
    cameraController,
    themeMode,
    themeOverrides,
  ]);

  // Warm up manifold-3d WASM immediately when opening Hole so live drags are instant (<3 ms).
  useEffect(() => {
    if (!holeActive || holeManifoldReady) return;
    let cancelled = false;
    void warmupHoleDragPreview()
      .then(() => {
        if (!cancelled) setHoleManifoldReady(true);
      })
      .catch(() => {
        // Fallback preview still works if manifold fails to initialize.
      });
    return () => {
      cancelled = true;
    };
  }, [holeActive, holeManifoldReady]);

  // Ensure drag mesh & handoff state always clear cleanly when Hole tool closes or unmounts.
  useEffect(() => {
    if (holeActive) return;
    holeHandoffActiveRef.current = false;
    holeHandoffPreviewRef.current = undefined;
    holeWasDraggingRef.current = false;
    holeGhostBodiesRef.current = false;
    holeDragReplaceBodyIdRef.current = null;
    const meshGroup = holeDragMeshGroupRef.current;
    while (meshGroup.children.length > 0) {
      const child = meshGroup.children[0];
      meshGroup.remove(child);
      child.traverse((node) => {
        const obj = node as THREE.Mesh | LineSegments2;
        obj.geometry?.dispose();
        const m = obj.material;
        if (Array.isArray(m)) m.forEach((item) => item.dispose());
        else m?.dispose();
      });
    }
    syncHoleCutPreview(holeCutPreviewGroupRef.current, null);
    applyPullHideRef.current();
  }, [holeActive]);

  useEffect(() => {
    const group = holeCutPreviewGroupRef.current;
    const meshGroup = holeDragMeshGroupRef.current;
    const clearDragMesh = () => {
      while (meshGroup.children.length > 0) {
        const child = meshGroup.children[0];
        meshGroup.remove(child);
        child.traverse((node) => {
          const obj = node as THREE.Mesh | LineSegments2;
          obj.geometry?.dispose();
          const m = obj.material;
          if (Array.isArray(m)) m.forEach((item) => item.dispose());
          else m?.dispose();
        });
      }
      holeDragReplaceBodyIdRef.current = null;
    };

    const shouldGhost = Boolean(
      holeActive &&
        (holeXray ||
          (holeOffsetMode === 'offset' && Number(holeOffsetText) > 0) ||
          (holePreviewDrag && holeDragHandle === 'depth')),
    );
    holeGhostBodiesRef.current = shouldGhost;

    // Seamless zero-flash handoff: when dragging ends, KEEP the exact manifold cut mesh
    // visible (and original body hidden) until the fresh B-Rep `previewSolids` arrives!
    if (holeWasDraggingRef.current && !holePreviewDrag && holeDragMeshGroupRef.current.children.length > 0) {
      holeHandoffActiveRef.current = true;
      holeHandoffPreviewRef.current = previewSolids;
    }
    holeWasDraggingRef.current = holePreviewDrag;
    if (holeHandoffActiveRef.current && !holePreviewDrag) {
      if (previewSolids !== holeHandoffPreviewRef.current && previewSolids && previewSolids.length > 0) {
        // Fresh B-Rep hole just arrived — swap cleanly in this exact frame!
        holeHandoffActiveRef.current = false;
        holeHandoffPreviewRef.current = undefined;
        clearDragMesh();
        applyPullHideRef.current();
        refreshOverhangOverlayRef.current();
      } else {
        // Still waiting for the ~20ms worker reply — keep showing our exact cut mesh (zero flash!).
        applyPullHideRef.current();
        return;
      }
    }

    if (!holeActive || (!holePreviewDrag && !holeXray && holeOffsetMode !== 'offset') || !holePlacement) {
      const hadDragMesh = holeDragReplaceBodyIdRef.current !== null || holeDragMeshGroupRef.current.children.length > 0;
      holeHandoffActiveRef.current = false;
      holeHandoffPreviewRef.current = undefined;
      clearDragMesh();
      syncHoleCutPreview(group, null);
      applyPullHideRef.current();
      if (hadDragMesh) refreshOverhangOverlayRef.current();
      return;
    }

    // Measure the real host body bounding box & material so through-hole previews
    // stop flush on the opposite face and carved drag meshes match the part identically.
    const hostBox = new THREE.Box3();
    let sampleMat: THREE.MeshStandardMaterial | null = null;
    let solidColor: string | undefined;
    for (const child of solidGroupRef.current.children) {
      const mesh = child as THREE.Mesh;
      const ud = mesh.userData as { bodyId?: string };
      if (!mesh.isMesh || !mesh.geometry) continue;
      if (holeBodyId && ud.bodyId && ud.bodyId !== holeBodyId) continue;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) {
        hostBox.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
      }
      if (!sampleMat && mesh.material instanceof THREE.MeshStandardMaterial) {
        sampleMat = mesh.material;
        solidColor = `#${sampleMat.color.getHexString()}`;
      }
    }

    const preset = holePreset(holeSize, holeKind);
    const diameter = Number(holeDiameterText);
    const radius = Number.isFinite(diameter) && diameter > 0 ? diameter / 2 : 0;
    const typedDepth = Number(holeDepthText);
    const offsetRaw = holeOffsetMode === 'offset' ? Number(holeOffsetText) : 0;
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0;
    const headDiaRaw = Number(holeHeadDiameterText);
    const headDepRaw = Number(holeHeadDepthText);
    const csAngleRaw = Number(holeCountersinkAngleText);
    const activeSpots = holeSpots.length > 0 ? holeSpots : [holePlacement];
    const specs = activeSpots.map((spot) => {
      const inward = (holeReversed ? spot.normal : spot.normal.map((value) => -value)) as [number, number, number];
      const start: [number, number, number] =
        offset > 0
          ? [spot.at[0] + inward[0] * offset, spot.at[1] + inward[1] * offset, spot.at[2] + inward[2] * offset]
          : spot.at;
      let depth = holeDepthMode === 'blind' && Number.isFinite(typedDepth) && typedDepth > 0 ? typedDepth : 0;
      if (holeDepthMode === 'through') {
        if (!hostBox.isEmpty()) {
          const rawThrough = throughHoleDepth(start, inward, hostBox) - HOLE_THROUGH_PAST_MM;
          depth = rawThrough > 0.1 ? rawThrough : 10;
        } else {
          depth = 20;
        }
      } else if (!(depth > 0)) {
        depth = preset.defaultDepth;
      }
      const tool = holeToolSpec(
        preset,
        depth,
        radius > 0 ? radius * 2 : undefined,
        holeDepthMode === 'blind' ? drillPointAngleOf(holeDrillPoint) : undefined,
        {
          headDiameterMm: Number.isFinite(headDiaRaw) && headDiaRaw > 0 ? headDiaRaw : undefined,
          headDepthMm: Number.isFinite(headDepRaw) && headDepRaw > 0 ? headDepRaw : undefined,
          angleDeg: Number.isFinite(csAngleRaw) && csAngleRaw > 0 && csAngleRaw < 180 ? csAngleRaw : undefined,
        },
      );
      return {
        origin: spot.at,
        inward,
        radius: tool.radius,
        depth: tool.depth,
        offset,
        isThrough: holeDepthMode === 'through',
        xray: shouldGhost,
        solidColor,
        counterBoreRadius: tool.counterBoreRadius,
        counterBoreDepth: tool.counterBoreDepth,
        counterSinkRadius: tool.counterSinkRadius,
        angle: tool.angle,
        drillPointAngle: tool.drillPointAngle,
        ...(holeTeardrop !== 'off' && holeTeardropPeak > 0.005
          ? (() => {
              const targetBodyId = spot.bodyId || holeBodyId || holePlacement.bodyId;
              const bodyPrint = targetBodyId ? resolveBodyPrintProfile(document, targetBodyId) : null;
              return {
                teardrop: {
                  peak: holeTeardropPeak,
                  upAxis: bodyPrintUpAxis(document.bodies[targetBodyId]),
                  angleDeg: bodyPrint
                    ? Math.max(30, Math.min(60, 90 - bodyPrint.profile.printer.maxOverhangDeg))
                    : 45,
                },
              };
            })()
          : {}),
      };
    });

    // During live drag (move / diameter / depth), cut the REAL host body via manifold-3d
    // (~1–3 ms) so it looks 100% identical to the final B-Rep hole (real see-through
    // entry & exit openings, real shadows, real counterbore/countersink, real edges).
    clearDragMesh();
    let usedManifold = false;
    if (holePreviewDrag && holeManifoldReady) {
      const hostSolid =
        solids.find((s) => s.bodyId === (holeBodyId || holePlacement.bodyId)) ??
        (solids.length === 1 ? solids[0] : null);
      if (hostSolid) {
        const cutMesh = buildHoleDragMesh(hostSolid, specs);
        if (cutMesh) {
          usedManifold = true;
          holeDragReplaceBodyIdRef.current = hostSolid.bodyId;

          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(cutMesh.positions, 3));
          geo.setAttribute('normal', new THREE.BufferAttribute(cutMesh.normals, 3));
          geo.computeBoundingSphere();

          const mat = sampleMat
            ? sampleMat.clone()
            : new THREE.MeshStandardMaterial({
                color: solidColor ?? '#9ea6b2',
                roughness: 0.62,
                metalness: 0.08,
              });
          mat.colorWrite = true;
          mat.vertexColors = false;
          mat.flatShading = false;
          if (shouldGhost) {
            mat.transparent = true;
            mat.opacity = 0.28;
            mat.depthWrite = false;
          } else {
            mat.transparent = false;
            mat.opacity = 1;
            mat.depthWrite = true;
          }
          const solidMesh = new THREE.Mesh(geo, mat);
          solidMesh.castShadow = !shouldGhost;
          solidMesh.receiveShadow = !shouldGhost;
          solidMesh.raycast = () => null;
          solidMesh.frustumCulled = false;
          meshGroup.add(solidMesh);

          if (cutMesh.edgePositions.length > 0) {
            const resolution = new THREE.Vector2();
            rendererRef.current?.getSize(resolution);
            if (resolution.x < 1) resolution.set(window.innerWidth, window.innerHeight);
            const edgeStyle = modelEdgeStyle({ through: false, hot: false });
            const edgeGeo = new LineSegmentsGeometry();
            edgeGeo.setPositions(cutMesh.edgePositions);
            const edgeMat = new LineMaterial({
              color: themeColor('solid-edge'),
              linewidth: 2.25,
              depthTest: edgeStyle.depthTest,
              depthWrite: false,
              transparent: shouldGhost || edgeStyle.opacity < 1,
              opacity: shouldGhost ? 0.35 : edgeStyle.opacity,
              toneMapped: false,
              resolution,
              polygonOffset: true,
              ...MODEL_EDGE_DEPTH_BIAS,
            });
            const lines = new LineSegments2(edgeGeo, edgeMat);
            lines.renderOrder = 3;
            lines.raycast = () => null;
            lines.frustumCulled = false;
            meshGroup.add(lines);
          }
        }
      }
    }

    if (usedManifold && sampleMat?.map) {
      ensureBoxProjectedUvs(meshGroup.children[0] instanceof THREE.Mesh ? meshGroup.children[0].geometry : new THREE.BufferGeometry());
    }

    // Show cyan wireframe sleeve/axis/offset leader in X-Ray/offset mode, or if manifold
    // isn't ready yet as a fallback.
    if (shouldGhost || (!usedManifold && holePreviewDrag)) {
      syncHoleCutPreview(group, specs);
    } else {
      syncHoleCutPreview(group, null);
    }
    applyPullHideRef.current();
    refreshOverhangOverlayRef.current();
    markSceneDirtyRef.current?.();
  }, [
    holeActive,
    holeXray,
    holeTeardrop,
    holeTeardropPeak,
    holePreviewDrag,
    holeDragHandle,
    holeManifoldReady,
    holePlacement,
    holeBodyId,
    holeSpots,
    holeDiameterText,
    holeDepthText,
    holeDepthMode,
    holeKind,
    holeSize,
    holeDrillPoint,
    holeReversed,
    holeOffsetMode,
    holeOffsetText,
    holeHeadDiameterText,
    holeHeadDepthText,
    holeCountersinkAngleText,
    solids,
    previewSolids,
    displaySolids,
    themeMode,
    themeOverrides,
  ]);

  useEffect(() => {
    const group = holeMoveGroupRef.current;
    if (!holeActive || !holePlacement) {
      while (group.children.length > 0) group.remove(group.children[0]);
      if (holeMoveGizmoRef.current) {
        holeMoveGizmoRef.current.dispose();
        holeMoveGizmoRef.current = null;
      }
      return;
    }
    const axes = holeFaceAxes(holePlacement.normal);
    const planeAxes = {
      u: new THREE.Vector3(...axes.u),
      v: new THREE.Vector3(...axes.v),
      normal: new THREE.Vector3(...holePlacement.normal),
    };
    if (!holeMoveGizmoRef.current) {
      const gizmo = createMoveGizmo(holePlacement.at, { planeAxes, spin: false });
      group.add(gizmo.group);
      holeMoveGizmoRef.current = gizmo;
    } else {
      holeMoveGizmoRef.current.setPlaneAxes(planeAxes);
      holeMoveGizmoRef.current.setOrigin(holePlacement.at);
    }
  }, [holeActive, holePlacement]);

  // Render committed visible construction planes
  useEffect(() => {
    const group = constructionPlanesGroupRef.current;
    const clearGroup = () => {
      constructionPlaneQuadsRef.current = [];
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh | THREE.LineSegments | Line2;
        group.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    };
    clearGroup();

    const planes = resolveDocumentConstructionPlanes(document);
    if (planes.length === 0) return clearGroup;

    const box = new THREE.Box3();
    for (const solid of displaySolids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;
      for (const face of solid.faces) {
        for (let i = 0; i + 2 < face.positions.length; i += 3) {
          box.expandByPoint(
            new THREE.Vector3(face.positions[i], face.positions[i + 1], face.positions[i + 2]),
          );
        }
      }
    }
    const sizeVec = new THREE.Vector3();
    const centerVec = new THREE.Vector3();
    if (!box.isEmpty()) {
      box.getSize(sizeVec);
      box.getCenter(centerVec);
    }
    const span = Math.max(60, Math.min(220, box.isEmpty() ? 70 : sizeVec.length() * 1.15));
    const centerArr: [number, number, number] = [centerVec.x, centerVec.y, centerVec.z];
    const baseHex = themeColor('construction-plane') || themeColor('palette-construction') || '#fb923c';
    const hotFillHex = themeColor('construction-plane-hover') || '#fdba74';
    const hotBorderHex = themeColor('construction-plane-border') || '#fed7aa';
    const pickHex = themeColor('construction-plane-pick') || '#38bdf8';
    const viewSize = new THREE.Vector2(
      rendererRef.current?.domElement.clientWidth || 1280,
      rendererRef.current?.domElement.clientHeight || 720,
    );
    const disablePick = sketchMode === 'draw' || sketchMode === 'sketch';
    const planePickHighlight =
      (pluginToolActive && pluginToolPickMode?.kind === 'plane') ||
      sectionActive ||
      sketchMode === 'pick-plane';

    for (const cp of planes) {
      if (!cp.visible) continue;
      if (constructionActive && constructionEditingId === cp.id) continue;

      const xVec = new THREE.Vector3(...cp.x).normalize();
      const yVec = new THREE.Vector3(...cp.y).normalize();
      const normalVec = new THREE.Vector3(...cp.normal).normalize();
      const originVec = new THREE.Vector3(...cp.origin);
      const bounds =
        resizingPlaneBounds && !resizingPlaneBounds.isPreview && resizingPlaneBounds.id === cp.id
          ? resizingPlaneBounds.bounds
          : cp.bounds ??
            (cp.type === 'construction.planeAlongPath'
              ? ([-25, 25, -25, 25] as ConstructionPlaneBounds)
              : defaultConstructionPlaneBounds(cp, centerArr, box.isEmpty(), span));
      const [minU, maxU, minV, maxV] = bounds;
      const cu = (minU + maxU) * 0.5;
      const cv = (minV + maxV) * 0.5;
      const width = maxU - minU;
      const height = maxV - minV;
      const quadCenter = originVec
        .clone()
        .addScaledVector(xVec, cu)
        .addScaledVector(yVec, cv);
      const quadQuat = new THREE.Quaternion().setFromRotationMatrix(
        new THREE.Matrix4().makeBasis(xVec, yVec, normalVec),
      );

      constructionPlaneQuadsRef.current.push({
        id: cp.id,
        isPreview: false,
        origin: originVec.clone(),
        x: xVec.clone(),
        y: yVec.clone(),
        normal: normalVec.clone(),
        bounds,
      });

      const activeEdge =
        resizingPlaneBounds && !resizingPlaneBounds.isPreview && resizingPlaneBounds.id === cp.id
          ? resizingPlaneBounds.edge
          : hoveredPlaneEdge && !hoveredPlaneEdge.isPreview && hoveredPlaneEdge.id === cp.id
            ? hoveredPlaneEdge.edge
            : null;
      const isHovered =
        activeEdge !== null ||
        constructionHoveredId === cp.id ||
        (pluginHoverPlane?.kind === 'construction' && pluginHoverPlane.id === cp.id) ||
        sectionHoveredConstructionId === cp.id ||
        hoveredId === cp.id;
      const isToolSelected = false;
      const activePlaneDef = pluginToolActive
        ? getActivePluginDef({ active: pluginToolActive, pluginId: pluginToolId })
        : null;
      const cutPlaneInp = activePlaneDef?.inputs.find(
        (i) => i.type === 'plane' && i.overlay === 'cut',
      );
      const activePlaneField = cutPlaneInp ? pluginToolValues[cutPlaneInp.id] : pluginToolValues.plane;
      const pluginPlaneArr = Array.isArray(activePlaneField)
        ? (activePlaneField as Array<{ kind?: string; constructionId?: string }>)
        : activePlaneField && typeof activePlaneField === 'object'
          ? [activePlaneField as { kind?: string; constructionId?: string }]
          : [];
      const isPluginSelectedPlane =
        pluginToolActive &&
        pluginPlaneArr.some((p) => p?.kind === 'construction' && p.constructionId === cp.id);
      const isSplitToolPlane = isPluginSelectedPlane && Boolean(cutPlaneInp);
      const isHot = isHovered || selectedFeatureId === cp.id || isToolSelected || isPluginSelectedPlane;
      const useSkyHighlight = isToolSelected || (isHovered && planePickHighlight && !isPluginSelectedPlane);
      const fillColor = isSplitToolPlane
        ? '#dc2626'
        : useSkyHighlight
          ? pickHex
          : isHot
            ? hotFillHex
            : baseHex;
      const borderColor = isSplitToolPlane
        ? '#ef4444'
        : useSkyHighlight
          ? pickHex
          : isHot
            ? hotBorderHex
            : baseHex;

      const quadGeo = new THREE.PlaneGeometry(width, height);
      const quadMat = new THREE.MeshBasicMaterial({
        color: fillColor,
        opacity: isHot ? 0.34 : 0.11,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const quad = new THREE.Mesh(quadGeo, quadMat);
      quad.position.copy(quadCenter);
      quad.quaternion.copy(quadQuat);
      quad.renderOrder = isHot ? 11 : 8;
      quad.userData = {
        constructionPlaneId: cp.id,
        origin: cp.origin,
        x: cp.x,
        y: cp.y,
        normal: cp.normal,
        planeOrigin: cp.origin,
        planeNormal: cp.normal,
      };
      if (disablePick) quad.raycast = () => null;
      group.add(quad);

      const borderGeo = new THREE.EdgesGeometry(quadGeo);
      const borderMat = new THREE.LineBasicMaterial({
        color: borderColor,
        transparent: true,
        opacity: isHot ? 1 : 0.65,
        depthWrite: false,
      });
      const border = new THREE.LineSegments(borderGeo, borderMat);
      border.position.copy(quadCenter);
      border.quaternion.copy(quadQuat);
      border.renderOrder = isHot ? 12 : 9;
      border.raycast = () => null;
      group.add(border);

      if (activeEdge) {
        const pt = (u: number, v: number) =>
          originVec.clone().addScaledVector(xVec, u).addScaledVector(yVec, v);
        const [a, b] =
          activeEdge === 'minU'
            ? [pt(minU, minV), pt(minU, maxV)]
            : activeEdge === 'maxU'
              ? [pt(maxU, minV), pt(maxU, maxV)]
              : activeEdge === 'minV'
                ? [pt(minU, minV), pt(maxU, minV)]
                : [pt(minU, maxV), pt(maxU, maxV)];
        const edgeGeo = new LineGeometry();
        edgeGeo.setPositions([a.x, a.y, a.z, b.x, b.y, b.z]);
        const edgeMat = new LineMaterial({
          color: hotBorderHex,
          linewidth: 4,
          resolution: viewSize,
          depthTest: false,
          transparent: true,
          opacity: 1,
        });
        const edgeLine = new Line2(edgeGeo, edgeMat);
        edgeLine.renderOrder = 16;
        edgeLine.raycast = () => null;
        group.add(edgeLine);
      }
    }

    return clearGroup;
  }, [
    document,
    displaySolids,
    sketchMode,
    constructionActive,
    constructionEditingId,
    constructionHoveredId,
    pluginHoverPlane,
    pluginToolActive,
    pluginToolId,
    pluginToolValues,
    pluginToolPickMode,
    sectionActive,
    sectionHoveredConstructionId,
    selectedFeatureId,
    hoveredId,
    hoveredPlaneEdge,
    resizingPlaneBounds,
    themeMode,
    themeOverrides,
  ]);

  // Render active construction plane preview, drag arrows, angle gizmo, and hover cues
  useEffect(() => {
    const previewGroup = constructionPreviewGroupRef.current;
    const arrowGroup = constructionArrowGroupRef.current;
    const gizmoGroup = constructionAngleGizmoGroupRef.current;
    const axisGroup = constructionAxisGroupRef.current;

    const clearChildren = (group: THREE.Group) => {
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh | THREE.LineSegments | Line2;
        group.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    };

    const disposeAngleGizmo = () => {
      if (constructionAngleGizmoRef.current) {
        gizmoGroup.remove(constructionAngleGizmoRef.current.group);
        constructionAngleGizmoRef.current.dispose();
        constructionAngleGizmoRef.current = null;
      }
    };

    const cleanup = () => {
      constructionPreviewQuadRef.current = null;
      clearChildren(previewGroup);
      clearChildren(axisGroup);
      axisGroup.visible = false;
      constructionArrowsRef.current = syncMultiArrows(arrowGroup, []);
    };

    cleanup();
    if (!constructionActive) {
      disposeAngleGizmo();
      return cleanup;
    }

    const accentHex = themeColor('construction-plane') || themeColor('palette-construction') || '#fb923c';
    const hotBorderHex = themeColor('construction-plane-border') || '#fed7aa';
    const box = new THREE.Box3();
    for (const solid of displaySolids) {
      if (document.bodies[solid.bodyId]?.visible === false) continue;
      for (const face of solid.faces) {
        for (let i = 0; i + 2 < face.positions.length; i += 3) {
          box.expandByPoint(
            new THREE.Vector3(face.positions[i], face.positions[i + 1], face.positions[i + 2]),
          );
        }
      }
    }
    const sizeVec = new THREE.Vector3();
    const centerVec = new THREE.Vector3();
    if (!box.isEmpty()) {
      box.getSize(sizeVec);
      box.getCenter(centerVec);
    }
    const span = Math.max(60, Math.min(220, box.isEmpty() ? 70 : sizeVec.length() * 1.15));
    const centerArr: [number, number, number] = [centerVec.x, centerVec.y, centerVec.z];
    const viewSize = new THREE.Vector2(
      rendererRef.current?.domElement.clientWidth || 1280,
      rendererRef.current?.domElement.clientHeight || 720,
    );

    const addLine2 = (pts: [number, number, number][], color: string, width: number, renderOrder = 15) => {
      if (pts.length < 2) return;
      const geo = new LineGeometry();
      geo.setPositions(pts.flat());
      const mat = new LineMaterial({
        color,
        linewidth: width,
        resolution: viewSize,
        depthTest: false,
        transparent: true,
        opacity: 0.95,
      });
      const line = new Line2(geo, mat);
      line.renderOrder = renderOrder;
      line.raycast = () => null;
      previewGroup.add(line);
    };

    const addPreviewPlane = (frame: PlaneFrame, centeredOnOrigin = false) => {
      const xVec = new THREE.Vector3(...frame.x).normalize();
      const yVec = new THREE.Vector3(...frame.y).normalize();
      const normalVec = new THREE.Vector3(...frame.normal).normalize();
      const originVec = new THREE.Vector3(...frame.origin);
      const bounds = resizingPlaneBounds?.isPreview
        ? resizingPlaneBounds.bounds
        : constructionPreviewBounds ??
          (centeredOnOrigin
            ? ([-25, 25, -25, 25] as ConstructionPlaneBounds)
            : defaultConstructionPlaneBounds(frame, centerArr, box.isEmpty(), span));
      const [minU, maxU, minV, maxV] = bounds;
      const cu = (minU + maxU) * 0.5;
      const cv = (minV + maxV) * 0.5;
      const width = maxU - minU;
      const height = maxV - minV;
      const quadCenter = originVec
        .clone()
        .addScaledVector(xVec, cu)
        .addScaledVector(yVec, cv);
      const quadQuat = new THREE.Quaternion().setFromRotationMatrix(
        new THREE.Matrix4().makeBasis(xVec, yVec, normalVec),
      );

      constructionPreviewQuadRef.current = {
        id: '__preview__',
        isPreview: true,
        origin: originVec.clone(),
        x: xVec.clone(),
        y: yVec.clone(),
        normal: normalVec.clone(),
        bounds,
      };

      const quadGeo = new THREE.PlaneGeometry(width, height);
      const quadMat = new THREE.MeshBasicMaterial({
        color: accentHex,
        opacity: 0.2,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const quad = new THREE.Mesh(quadGeo, quadMat);
      quad.position.copy(quadCenter);
      quad.quaternion.copy(quadQuat);
      quad.renderOrder = 12;
      quad.raycast = () => null;
      previewGroup.add(quad);

      const borderGeo = new THREE.EdgesGeometry(quadGeo);
      const borderMat = new THREE.LineBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      });
      const border = new THREE.LineSegments(borderGeo, borderMat);
      border.position.copy(quadCenter);
      border.quaternion.copy(quadQuat);
      border.renderOrder = 13;
      border.raycast = () => null;
      previewGroup.add(border);

      const activeEdge = resizingPlaneBounds?.isPreview
        ? resizingPlaneBounds.edge
        : hoveredPlaneEdge?.isPreview
          ? hoveredPlaneEdge.edge
          : null;
      if (activeEdge) {
        const pt = (u: number, v: number): [number, number, number] => {
          const p = originVec.clone().addScaledVector(xVec, u).addScaledVector(yVec, v);
          return [p.x, p.y, p.z];
        };
        const seg: [number, number, number][] =
          activeEdge === 'minU'
            ? [pt(minU, minV), pt(minU, maxV)]
            : activeEdge === 'maxU'
              ? [pt(maxU, minV), pt(maxU, maxV)]
              : activeEdge === 'minV'
                ? [pt(minU, minV), pt(maxU, minV)]
                : [pt(minU, maxV), pt(maxU, maxV)];
        addLine2(seg, hotBorderHex, 4, 17);
      }

      return { quadCenter, normalVec };
    };

    if (constructionTool === 'offset' && constructionOffsetBase) {
      let baseFrame = resolveOffsetBaseFrame(document, constructionOffsetBase);
      if (!baseFrame && constructionOffsetBase.kind === 'face') {
        const ortho = orthonormalFrameFromNormal(constructionOffsetBase.normal);
        baseFrame = { origin: constructionOffsetBase.origin, ...ortho };
      }
      if (baseFrame) {
        const distMm = parseConstructionOffsetMm(constructionOffsetDistance);
        const frame = computeOffsetPlaneFrame(
          baseFrame.origin,
          baseFrame.normal,
          distMm,
          constructionOffsetFlipped,
          baseFrame.y,
        );
        const { normalVec } = addPreviewPlane(frame);
        const baseOriginVec = new THREE.Vector3(...baseFrame.origin);
        const arrowOrigin = box.isEmpty()
          ? baseOriginVec.clone()
          : centerVec
              .clone()
              .addScaledVector(normalVec, -centerVec.clone().sub(baseOriginVec).dot(normalVec));
        const arrows = syncMultiArrows(arrowGroup, [
          {
            id: 1,
            origin: arrowOrigin,
            direction: normalVec.clone(),
            normal: normalVec.clone(),
            travel: distMm,
            convex: false,
          },
          {
            id: 2,
            origin: arrowOrigin,
            direction: normalVec.clone().negate(),
            normal: normalVec.clone(),
            travel: -distMm,
            convex: false,
          },
        ]);
        if (cameraController && rendererRef.current && arrows.length > 0) {
          poseExtrudeArrows(arrows, cameraController.camera, rendererRef.current.domElement.clientHeight);
        }
        constructionArrowsRef.current = arrows;
      }
    }

    if (constructionTool === 'alongPath') {
      const hoverPts = constructionHoveredPath?.points;
      if (hoverPts && hoverPts.length >= 2) {
        const pts = constructionHoveredPath?.closed && hoverPts.length > 2
          ? [...hoverPts, hoverPts[0]]
          : hoverPts;
        addLine2(pts, sketchHighlightColor(), SKETCH_HIGHLIGHT_WIDTH, 18);
      }
      if (constructionPathRef && constructionPathRef.points.length >= 2) {
        const pts = constructionPathRef.closed && constructionPathRef.points.length > 2
          ? [...constructionPathRef.points, constructionPathRef.points[0]]
          : constructionPathRef.points;
        addLine2(pts, sketchHighlightColor(), 3.2, 16);
        const ratio = parseConstructionPathRatio(constructionPathDistance);
        const frame = computePlaneAlongPathFrame(
          constructionPathRef.points,
          Boolean(constructionPathRef.closed),
          ratio,
        );
        const { normalVec } = addPreviewPlane(frame, true);
        const arrows = syncMultiArrows(arrowGroup, [
          {
            id: 1,
            origin: new THREE.Vector3(...frame.origin),
            direction: normalVec.clone(),
            normal: new THREE.Vector3(...frame.x).normalize(),
            travel: 0.5,
            convex: false,
          },
        ]);
        if (cameraController && rendererRef.current && arrows.length > 0) {
          poseExtrudeArrows(arrows, cameraController.camera, rendererRef.current.domElement.clientHeight);
        }
        constructionArrowsRef.current = arrows;
      }
    }

    if (constructionTool === 'midplane' && constructionMidplane1 && constructionMidplane2) {
      const resolveSide = (side: typeof constructionMidplane1) => {
        if (!side) return null;
        const resolved = resolveOffsetBaseFrame(document, side);
        if (resolved) return resolved;
        if (side.kind === 'face') {
          const ortho = orthonormalFrameFromNormal(side.normal);
          return { origin: side.origin, ...ortho };
        }
        return null;
      };
      const f1 = resolveSide(constructionMidplane1);
      const f2 = resolveSide(constructionMidplane2);
      if (f1 && f2) {
        const frame = computeMidplaneFrame(f1.origin, f1.normal, f2.origin, f2.normal);
        addPreviewPlane(frame);
      }
    }

    let angleGizmoUpdated = false;
    if (constructionTool === 'angle') {
      // Show selectable X / Y / Z origin axes only when the user turns on the origin picker
      if (constructionShowOriginPicker && !constructionAngleRefPicking) {
        axisGroup.visible = true;
        const axisSpecs: {
          id: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z';
          dir: [number, number, number];
          color: string;
        }[] = [
          { id: 'dat_axis_x', dir: BUILTIN_AXIS_LINES.dat_axis_x.dir, color: '#ef4444' },
          { id: 'dat_axis_y', dir: BUILTIN_AXIS_LINES.dat_axis_y.dir, color: '#22c55e' },
          { id: 'dat_axis_z', dir: BUILTIN_AXIS_LINES.dat_axis_z.dir, color: '#3b82f6' },
        ];
        for (const spec of axisSpecs) {
          const isHot =
            constructionHoveredDatumAxis === spec.id ||
            (constructionAngleAxis?.kind === 'datumAxis' && constructionAngleAxis.id === spec.id);
          const dVec = new THREE.Vector3(...spec.dir);
          const hitGeo = new THREE.CylinderGeometry(0.055, 0.055, 2.2, 8);
          const hitMat = new THREE.MeshBasicMaterial({
            color: spec.color,
            transparent: true,
            opacity: isHot ? 0.5 : 0.16,
            depthWrite: false,
          });
          const hitMesh = new THREE.Mesh(hitGeo, hitMat);
          hitMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dVec);
          hitMesh.renderOrder = 10;
          hitMesh.userData = { datumAxisId: spec.id };
          axisGroup.add(hitMesh);

          const lineGeo = new THREE.BufferGeometry().setFromPoints([
            dVec.clone().multiplyScalar(-1.1),
            dVec.clone().multiplyScalar(1.1),
          ]);
          const lineMat = new THREE.LineBasicMaterial({
            color: isHot ? accentHex : spec.color,
            transparent: true,
            opacity: isHot ? 1 : 0.75,
          });
          const axisLine = new THREE.LineSegments(lineGeo, lineMat);
          axisLine.renderOrder = 11;
          axisLine.raycast = () => null;
          axisGroup.add(axisLine);
        }
        if (cameraController) {
          const dist = Math.max(cameraController.camera.position.distanceTo(cameraController.target), 1);
          axisGroup.scale.setScalar(Math.max(30, Math.min(160, dist * 0.22)));
        }
      } else {
        axisGroup.visible = false;
      }

      if (constructionAngleAxis) {
        const ctx = parameterContext(document);
        const line = resolveAngleAxisLine(document, constructionAngleAxis, ctx);
        if (line) {
          const refNormal = resolveAngleRefNormal(
            document,
            constructionAngleRefPlane ?? undefined,
            line.dir,
          );
          const deg = parseConstructionAngleDeg(constructionAngleValue);
          const frame = computeAnglePlaneFrame(line.start, line.end, refNormal, deg);
          addPreviewPlane(frame);
          addLine2([line.start, line.end], accentHex, 3.5, 16);

          const mid: [number, number, number] = [
            (line.start[0] + line.end[0]) / 2,
            (line.start[1] + line.end[1]) / 2,
            (line.start[2] + line.end[2]) / 2,
          ];
          const vAxis = cross3(line.dir, refNormal);
          let gizmo = constructionAngleGizmoRef.current;
          if (!gizmo) {
            gizmo = createAngleGizmo();
            gizmoGroup.add(gizmo.group);
            constructionAngleGizmoRef.current = gizmo;
          }
          gizmo.setFrame(mid, refNormal, vAxis, line.dir);
          gizmo.setAngleDeg(deg);
          if (isAngleGizmoDragging()) {
            gizmo.setHot(true);
          }
          if (cameraController && rendererRef.current) {
            gizmo.pose(cameraController.camera, rendererRef.current.domElement.clientHeight);
          }
          angleGizmoUpdated = true;
        }
      }
    }

    if (constructionTool === 'twoEdges') {
      if (constructionShowOriginPicker) {
        axisGroup.visible = true;
        const axisSpecs: {
          id: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z';
          dir: [number, number, number];
          color: string;
        }[] = [
          { id: 'dat_axis_x', dir: BUILTIN_AXIS_LINES.dat_axis_x.dir, color: '#ef4444' },
          { id: 'dat_axis_y', dir: BUILTIN_AXIS_LINES.dat_axis_y.dir, color: '#22c55e' },
          { id: 'dat_axis_z', dir: BUILTIN_AXIS_LINES.dat_axis_z.dir, color: '#3b82f6' },
        ];
        for (const spec of axisSpecs) {
          const isHot =
            constructionHoveredDatumAxis === spec.id ||
            (constructionTwoEdge1?.kind === 'datumAxis' && constructionTwoEdge1.id === spec.id) ||
            (constructionTwoEdge2?.kind === 'datumAxis' && constructionTwoEdge2.id === spec.id);
          const dVec = new THREE.Vector3(...spec.dir);
          const hitGeo = new THREE.CylinderGeometry(0.055, 0.055, 2.2, 8);
          const hitMat = new THREE.MeshBasicMaterial({
            color: spec.color,
            transparent: true,
            opacity: isHot ? 0.95 : 0.65,
            depthTest: false,
            depthWrite: false,
          });
          const cyl = new THREE.Mesh(hitGeo, hitMat);
          cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dVec);
          cyl.renderOrder = 20;
          cyl.userData = { constructionDatumAxis: spec.id };
          axisGroup.add(cyl);
        }
      } else {
        axisGroup.visible = false;
      }

      const ctx = parameterContext(document);
      const l1 = constructionTwoEdge1 ? resolveAngleAxisLine(document, constructionTwoEdge1, ctx) : null;
      const l2 = constructionTwoEdge2 ? resolveAngleAxisLine(document, constructionTwoEdge2, ctx) : null;
      if (l1) addLine2([l1.start, l1.end], accentHex, 3.8, 17);
      if (l2) addLine2([l2.start, l2.end], accentHex, 3.8, 17);
      if (l1 && l2) {
        const res = computeTwoEdgesPlaneFrame(l1.start, l1.end, l2.start, l2.end);
        if ('frame' in res) {
          addPreviewPlane(res.frame);
        }
      }
    }

    if (constructionTool === 'threePoints') {
      const addPointDot = (pt: [number, number, number], colorHex: string, scalePx: number) => {
        const cam = cameraController?.camera;
        const h = rendererRef.current?.domElement.clientHeight || 800;
        const dist = cam ? Math.max(cam.position.distanceTo(new THREE.Vector3(...pt)), 1) : 100;
        const wpp = cam ? worldUnitsPerPixel(cam, h, dist) : 0.25;
        const dot = buildAlignCornerDot(pt, Math.max(0.5, wpp * scalePx));
        const mat = dot.material as THREE.SpriteMaterial;
        mat.color.set(colorHex);
        previewGroup.add(dot);
      };
      const pickedPts: [number, number, number][] = [];
      if (constructionPoint1) {
        addPointDot(constructionPoint1.point, '#f59e0b', 14);
        pickedPts.push(constructionPoint1.point);
      }
      if (constructionPoint2) {
        addPointDot(constructionPoint2.point, '#f59e0b', 14);
        pickedPts.push(constructionPoint2.point);
      }
      if (constructionPoint3) {
        addPointDot(constructionPoint3.point, '#f59e0b', 14);
        pickedPts.push(constructionPoint3.point);
      }
      if (constructionHoveredPoint) {
        addPointDot(constructionHoveredPoint.point, '#38bdf8', 13);
      }
      if (pickedPts.length >= 2) {
        addLine2([pickedPts[0], pickedPts[1]], accentHex, 2.5, 16);
      }
      if (pickedPts.length === 3) {
        addLine2([pickedPts[1], pickedPts[2]], accentHex, 2.5, 16);
        addLine2([pickedPts[2], pickedPts[0]], accentHex, 2.5, 16);
        const res = computeThreePointsPlaneFrame(pickedPts[0], pickedPts[1], pickedPts[2]);
        if ('frame' in res) {
          addPreviewPlane(res.frame);
        }
      }
    }

    if (constructionTool === 'tangent' && constructionTangentFace) {
      const activeFace = constructionTangentFace;
      const deg = parseConstructionAngleDeg(constructionTangentAngle);
      const frame = computeTangentPlaneFrame(
        activeFace.cylOrigin,
        activeFace.cylAxis,
        activeFace.radius,
        activeFace.refRadial,
        activeFace.axisAnchor,
        deg,
      );
      addPreviewPlane(frame);

      // Tangency line along the cylinder at the tangent contact
      const axisDir = normalize3(activeFace.cylAxis);
      const halfLen = Math.max(activeFace.radius * 1.6, 12);
      addLine2(
        [addScaled3(frame.origin, axisDir, -halfLen), addScaled3(frame.origin, axisDir, halfLen)],
        accentHex,
        3.2,
        17,
      );

      // Interactive 3D angle gizmo
      const t = dot3(sub3(activeFace.axisAnchor, activeFace.cylOrigin), axisDir);
      const centerOnAxis = addScaled3(activeFace.cylOrigin, axisDir, t);
      const refDir = normalize3(activeFace.refRadial);
      const vAxis = normalize3(cross3(axisDir, refDir));
      let gizmo = constructionAngleGizmoRef.current;
      if (!gizmo) {
        gizmo = createAngleGizmo();
        gizmoGroup.add(gizmo.group);
        constructionAngleGizmoRef.current = gizmo;
      }
      gizmo.setFrame(centerOnAxis, refDir, vAxis, axisDir);
      gizmo.setAngleDeg(deg);
      if (cameraController && rendererRef.current) {
        gizmo.pose(cameraController.camera, rendererRef.current.domElement.clientHeight);
      }
      angleGizmoUpdated = true;
    }

    if (!angleGizmoUpdated) {
      disposeAngleGizmo();
    }

    if (constructionHoveredEdge) {
      addLine2(
        [constructionHoveredEdge.start, constructionHoveredEdge.end],
        accentHex,
        4,
        18,
      );
    }
    if (constructionHoveredSketchLine) {
      addLine2(
        [constructionHoveredSketchLine.start, constructionHoveredSketchLine.end],
        accentHex,
        4,
        18,
      );
    }

    return cleanup;
  }, [
    constructionActive,
    constructionTool,
    constructionOffsetBase,
    constructionOffsetDistance,
    constructionOffsetFlipped,
    constructionAngleAxis,
    constructionAngleRefPlane,
    constructionAngleRefPicking,
    constructionAngleValue,
    constructionMidplane1,
    constructionMidplane2,
    constructionPathRef,
    constructionPathDistance,
    constructionHoveredPath,
    constructionTwoEdge1,
    constructionTwoEdge2,
    constructionPoint1,
    constructionPoint2,
    constructionPoint3,
    constructionHoveredPoint,
    constructionTangentFace,
    constructionTangentAngle,
    constructionHoveredTangentFace,
    constructionShowOriginPicker,
    constructionHoveredDatumAxis,
    constructionHoveredEdge,
    constructionHoveredSketchLine,
    constructionPreviewBounds,
    hoveredPlaneEdge,
    resizingPlaneBounds,
    displaySolids,
    document,
    cameraController,
    themeMode,
    themeOverrides,
  ]);

  useEffect(() => {
    const gizmoGroup = constructionAngleGizmoGroupRef.current;
    return () => {
      if (constructionAngleGizmoRef.current) {
        gizmoGroup.remove(constructionAngleGizmoRef.current.group);
        constructionAngleGizmoRef.current.dispose();
        constructionAngleGizmoRef.current = null;
      }
    };
  }, []);

  // Render active revolve preview, axis overlay, origin axis picker, and 1/2-ball angle gizmo
  useEffect(() => {
    const previewGroup = revolvePreviewRef.current;
    const overlayGroup = revolveOverlayGroupRef.current;
    const axisGroup = revolveAxisGroupRef.current;
    const gizmoGroup = revolveAngleGizmoGroupRef.current;

    const clearGroup = (group: THREE.Group) => {
      while (group.children.length > 0) {
        const obj = group.children[0] as THREE.Mesh | THREE.LineSegments | Line2;
        group.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    };

    const disposeGizmo = () => {
      if (revolveAngleGizmoRef.current) {
        gizmoGroup.remove(revolveAngleGizmoRef.current.group);
        revolveAngleGizmoRef.current.dispose();
        revolveAngleGizmoRef.current = null;
      }
    };

    const cleanup = () => {
      clearGroup(overlayGroup);
      clearGroup(axisGroup);
      axisGroup.visible = false;
      syncRevolvePreview(previewGroup, [], null, null, 0, 0, 'new');
    };

    cleanup();
    if (!revolveActive) {
      revolveAnimatedAxisKeyRef.current = null;
      disposeGizmo();
      return cleanup;
    }

    const accentHex = '#fb923c';
    const viewSize = new THREE.Vector2(
      rendererRef.current?.domElement.clientWidth || 1280,
      rendererRef.current?.domElement.clientHeight || 720,
    );
    const addOverlayLine = (
      pts: [number, number, number][],
      color: string,
      width: number,
      renderOrder = 70,
    ) => {
      if (pts.length < 2) return;
      const geo = new LineGeometry();
      geo.setPositions(pts.flat());
      const mat = new LineMaterial({
        color,
        linewidth: width,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        resolution: viewSize,
      });
      const line = new Line2(geo, mat);
      line.renderOrder = renderOrder;
      line.frustumCulled = false;
      line.raycast = () => null;
      overlayGroup.add(line);
    };

    if (revolveShowOriginAxes) {
      axisGroup.visible = true;
      const axisSpecs: {
        id: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z';
        dir: [number, number, number];
        color: string;
      }[] = [
        { id: 'dat_axis_x', dir: BUILTIN_AXIS_LINES.dat_axis_x.dir, color: '#ef4444' },
        { id: 'dat_axis_y', dir: BUILTIN_AXIS_LINES.dat_axis_y.dir, color: '#22c55e' },
        { id: 'dat_axis_z', dir: BUILTIN_AXIS_LINES.dat_axis_z.dir, color: '#3b82f6' },
      ];
      for (const spec of axisSpecs) {
        const isHot =
          revolveHoveredDatumAxis === spec.id ||
          (revolveAxis?.kind === 'datum' && revolveAxis.id === spec.id);
        const dVec = new THREE.Vector3(...spec.dir);
        const hitGeo = new THREE.CylinderGeometry(0.055, 0.055, 2.2, 8);
        const hitMat = new THREE.MeshBasicMaterial({
          color: spec.color,
          transparent: true,
          opacity: isHot ? 0.5 : 0.16,
          depthWrite: false,
        });
        const hitMesh = new THREE.Mesh(hitGeo, hitMat);
        hitMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dVec);
        hitMesh.renderOrder = 10;
        hitMesh.userData = { datumAxisId: spec.id };
        axisGroup.add(hitMesh);

        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          dVec.clone().multiplyScalar(-1.1),
          dVec.clone().multiplyScalar(1.1),
        ]);
        const lineMat = new THREE.LineBasicMaterial({
          color: isHot ? accentHex : spec.color,
          transparent: true,
          opacity: isHot ? 1 : 0.78,
        });
        const axisLine = new THREE.LineSegments(lineGeo, lineMat);
        axisLine.renderOrder = 11;
        axisLine.raycast = () => null;
        axisGroup.add(axisLine);
      }
      if (cameraController) {
        const dist = Math.max(cameraController.camera.position.distanceTo(cameraController.target), 1);
        axisGroup.scale.setScalar(Math.max(30, Math.min(160, dist * 0.22)));
      }
    } else {
      axisGroup.visible = false;
    }

    if (revolveHoveredEdge) {
      addOverlayLine([revolveHoveredEdge.start, revolveHoveredEdge.end], accentHex, 4, 72);
    }
    if (revolveHoveredSketchLine) {
      addOverlayLine([revolveHoveredSketchLine.start, revolveHoveredSketchLine.end], accentHex, 4, 72);
    }

    const ctx = parameterContext(document);
    const axisLine = revolveAxis
      ? resolveRevolveAxisLine(document, revolveAxis, ctx)
      : null;

    if (axisLine) {
      if (
        revolveAxis &&
        (revolveAxis.kind === 'edge' || revolveAxis.kind === 'sketchLine')
      ) {
        addOverlayLine([revolveAxis.start, revolveAxis.end], accentHex, 3.6, 70);
      } else {
        const span = 120;
        const p0: [number, number, number] = [
          axisLine.origin[0] - axisLine.dir[0] * span,
          axisLine.origin[1] - axisLine.dir[1] * span,
          axisLine.origin[2] - axisLine.dir[2] * span,
        ];
        const p1: [number, number, number] = [
          axisLine.origin[0] + axisLine.dir[0] * span,
          axisLine.origin[1] + axisLine.dir[1] * span,
          axisLine.origin[2] + axisLine.dir[2] * span,
        ];
        addOverlayLine([p0, p1], accentHex, 3.2, 70);
      }
    }

    const selectedLoops = loops.filter((loop) => loopSelected.includes(loop.key));
    let previewProfiles: RevolvePreviewProfile[] = [];
    let profileCenter: [number, number, number] | null = null;

    if (selectedLoops.length > 0) {
      previewProfiles = selectedLoops.map((loop) => {
        const frame = frameVectors(loop.plane, loop.placement);
        return {
          origin: [frame.origin.x, frame.origin.y, frame.origin.z],
          xAxis: [frame.x.x, frame.x.y, frame.x.z],
          yAxis: [frame.y.x, frame.y.y, frame.y.z],
          normal: [frame.normal.x, frame.normal.y, frame.normal.z],
          uv: loop.uv,
          holes: loop.holes,
        };
      });
      const first = previewProfiles[0];
      if (first.uv.length > 0) {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const uv of first.uv) {
          sx += first.origin[0] + first.xAxis[0] * uv[0] + first.yAxis[0] * uv[1];
          sy += first.origin[1] + first.xAxis[1] * uv[0] + first.yAxis[1] * uv[1];
          sz += first.origin[2] + first.xAxis[2] * uv[0] + first.yAxis[2] * uv[1];
        }
        const n = first.uv.length;
        profileCenter = [sx / n, sy / n, sz / n];
      }
    } else if (revolveFace) {
      const built = placementOnFace(revolveFace.origin, revolveFace.normal);
      const frame = frameVectors(built.plane, built.placement);
      let faceLoops = revolveFace.outline ?? [];
      if (faceLoops.length === 0) {
        const solid = solids.find((s) => s.bodyId === revolveFace.bodyId);
        if (solid) {
          const pickedIndices = findPickedFaceIndices(solid, revolveFace);
          const groupMeshes = pickedIndices
            .map((idx) => solid.faces[idx])
            .filter((f): f is NonNullable<typeof f> => !!f);
          if (groupMeshes.length > 0) {
            faceLoops = unifiedFaceOutlineUv(groupMeshes, (x, y, z) => {
              const uv = toPlaneUv(new THREE.Vector3(x, y, z), built.plane, built.placement);
              return [uv[0], uv[1]];
            });
          }
        }
      }
      if (faceLoops.length > 0) {
        const ringArea = (ring: [number, number][]) => {
          let twice = 0;
          for (let i = 0; i < ring.length; i += 1) {
            const p = ring[i];
            const q = ring[(i + 1) % ring.length];
            twice += p[0] * q[1] - q[0] * p[1];
          }
          return Math.abs(twice) * 0.5;
        };
        const sorted = [...faceLoops].filter((r) => r.length >= 3).sort((a, b) => ringArea(b) - ringArea(a));
        if (sorted.length > 0) {
          previewProfiles = [
            {
              origin: [frame.origin.x, frame.origin.y, frame.origin.z],
              xAxis: [frame.x.x, frame.x.y, frame.x.z],
              yAxis: [frame.y.x, frame.y.y, frame.y.z],
              normal: [frame.normal.x, frame.normal.y, frame.normal.z],
              uv: sorted[0],
              holes: sorted.slice(1),
            },
          ];
        }
      }
      profileCenter = revolveFace.origin;
    }

    let a1 = 90;
    let a2 = 0;
    try {
      a1 = angleDeg((revolveAngle || '90').trim(), ctx);
      a2 = revolveSpan === 'two' ? angleDeg((revolveAngle2 || '0').trim(), ctx) : 0;
    } catch {
      a1 = 90;
      a2 = 0;
    }
    const { startAngleDeg, sweepAngleDeg } = revolveSweepRange(revolveSpan, a1, a2);

    if (axisLine && previewProfiles.length > 0 && Math.abs(sweepAngleDeg) >= 1e-3) {
      const cutsMaterial = revolveHitsSolid(
        profileFaces,
        axisLine.origin,
        axisLine.dir,
        previewProfiles,
        startAngleDeg,
        sweepAngleDeg,
      );
      usePluginToolStore.getState().nudgeRevolveOperation(cutsMaterial);
    }

    let animRafId: number | null = null;
    const cancelAnim = () => {
      if (animRafId !== null) {
        cancelAnimationFrame(animRafId);
        animRafId = null;
      }
    };

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let animStartTime = performance.now();
    let animDurationMs = 420;
    let fromStart = 0;
    let fromSweep = 0;
    let fromA1 = 0;
    let fromA2 = 0;
    let shouldAnimate = false;

    const sameTarget = (
      a: NonNullable<typeof revolveAnimatedAxisKeyRef.current>,
    ) =>
      Math.abs(a.toStart - startAngleDeg) < 1e-3 &&
      Math.abs(a.toSweep - sweepAngleDeg) < 1e-3 &&
      Math.abs(a.toA1 - a1) < 1e-3 &&
      Math.abs(a.toA2 - a2) < 1e-3;

    if (axisLine && previewProfiles.length > 0 && Math.abs(sweepAngleDeg) >= 1e-3) {
      const axisKey = revolveAxis ? JSON.stringify(revolveAxis) : null;
      if (axisKey && !isRevolveGizmoDragging() && !reducedMotion) {
        const curAnim = revolveAnimatedAxisKeyRef.current;
        if (!curAnim || curAnim.key !== axisKey) {
          animStartTime = performance.now();
          animDurationMs = 420;
          fromStart = 0;
          fromSweep = 0;
          fromA1 = 0;
          fromA2 = 0;
          shouldAnimate = true;
          revolveAnimatedAxisKeyRef.current = {
            key: axisKey,
            startTime: animStartTime,
            durationMs: animDurationMs,
            fromStart,
            fromSweep,
            fromA1,
            fromA2,
            toStart: startAngleDeg,
            toSweep: sweepAngleDeg,
            toA1: a1,
            toA2: a2,
            curStart: 0,
            curSweep: 0,
            curA1: 0,
            curA2: 0,
          };
        } else if (!sameTarget(curAnim)) {
          // Smoothly sweep both ways (180 <-> 360, Flip +90 <-> -90, typed angles, etc.)
          animStartTime = performance.now();
          animDurationMs = 340;
          fromStart = curAnim.curStart;
          fromSweep = curAnim.curSweep;
          fromA1 = curAnim.curA1;
          fromA2 = curAnim.curA2;
          shouldAnimate = true;
          revolveAnimatedAxisKeyRef.current = {
            key: axisKey,
            startTime: animStartTime,
            durationMs: animDurationMs,
            fromStart,
            fromSweep,
            fromA1,
            fromA2,
            toStart: startAngleDeg,
            toSweep: sweepAngleDeg,
            toA1: a1,
            toA2: a2,
            curStart: fromStart,
            curSweep: fromSweep,
            curA1: fromA1,
            curA2: fromA2,
          };
        } else if (performance.now() - curAnim.startTime < curAnim.durationMs) {
          animStartTime = curAnim.startTime;
          animDurationMs = curAnim.durationMs;
          fromStart = curAnim.fromStart;
          fromSweep = curAnim.fromSweep;
          fromA1 = curAnim.fromA1;
          fromA2 = curAnim.fromA2;
          shouldAnimate = true;
        } else {
          curAnim.curStart = startAngleDeg;
          curAnim.curSweep = sweepAngleDeg;
          curAnim.curA1 = a1;
          curAnim.curA2 = a2;
        }
      } else if (axisKey) {
        revolveAnimatedAxisKeyRef.current = {
          key: axisKey,
          startTime: performance.now() - 1000,
          durationMs: 0,
          fromStart: startAngleDeg,
          fromSweep: sweepAngleDeg,
          fromA1: a1,
          fromA2: a2,
          toStart: startAngleDeg,
          toSweep: sweepAngleDeg,
          toA1: a1,
          toA2: a2,
          curStart: startAngleDeg,
          curSweep: sweepAngleDeg,
          curA1: a1,
          curA2: a2,
        };
      }
    } else if (!revolveAxis) {
      revolveAnimatedAxisKeyRef.current = null;
    }

    const lerp = (from: number, to: number, t: number) => from + (to - from) * t;
    const renderSweepAt = (t: number) => {
      const curStart = lerp(fromStart, startAngleDeg, t);
      const curSweep = lerp(fromSweep, sweepAngleDeg, t);
      const curA1 = lerp(fromA1, a1, t);
      const curA2 = lerp(fromA2, a2, t);
      if (revolveAnimatedAxisKeyRef.current) {
        revolveAnimatedAxisKeyRef.current.curStart = curStart;
        revolveAnimatedAxisKeyRef.current.curSweep = curSweep;
        revolveAnimatedAxisKeyRef.current.curA1 = curA1;
        revolveAnimatedAxisKeyRef.current.curA2 = curA2;
      }
      syncRevolvePreview(
        previewGroup,
        previewProfiles,
        axisLine?.origin ?? null,
        axisLine?.dir ?? null,
        curStart,
        curSweep,
        revolveOperation,
      );
      applyClippingToObject(previewGroup, clipPlanesRef.current);
      const liveGizmo = revolveAngleGizmoRef.current;
      if (liveGizmo) {
        liveGizmo.setAngleDeg(curA1);
        liveGizmo.setSecondAngleDeg(revolveSpan === 'two' ? curA2 : null);
      }
      markSceneDirtyRef.current?.();
    };

    const initialT = shouldAnimate
      ? 1 - Math.pow(1 - Math.min(1, Math.max(0, (performance.now() - animStartTime) / animDurationMs)), 3)
      : 1;

    if (axisLine && previewProfiles.length > 0 && profileCenter) {
      const frame = computeRevolveGizmoFrame(profileCenter, axisLine.origin, axisLine.dir);
      let gizmo = revolveAngleGizmoRef.current;
      if (!gizmo) {
        gizmo = createAngleGizmo();
        gizmoGroup.add(gizmo.group);
        revolveAngleGizmoRef.current = gizmo;
      }
      gizmo.setFrame(frame.origin, frame.u, frame.v, frame.normal);
      gizmo.setAngleDeg(shouldAnimate ? lerp(fromA1, a1, initialT) : a1);
      gizmo.setSecondAngleDeg(
        revolveSpan === 'two' ? (shouldAnimate ? lerp(fromA2, a2, initialT) : a2) : null,
      );
      if (isRevolveGizmoDragging()) {
        gizmo.setHot(true);
      }
      if (cameraController && rendererRef.current) {
        gizmo.pose(cameraController.camera, rendererRef.current.domElement.clientHeight);
      }
    } else {
      disposeGizmo();
    }

    if (shouldAnimate) {
      renderSweepAt(initialT);
      const tick = (now: number) => {
        if (isRevolveGizmoDragging()) {
          animRafId = null;
          return;
        }
        const raw = Math.min(1, Math.max(0, (now - animStartTime) / animDurationMs));
        const eased = 1 - Math.pow(1 - raw, 3);
        renderSweepAt(eased);
        if (raw < 1) {
          animRafId = requestAnimationFrame(tick);
        } else {
          animRafId = null;
        }
      };
      animRafId = requestAnimationFrame(tick);
    } else {
      syncRevolvePreview(
        previewGroup,
        previewProfiles,
        axisLine?.origin ?? null,
        axisLine?.dir ?? null,
        startAngleDeg,
        sweepAngleDeg,
        revolveOperation,
      );
      applyClippingToObject(previewGroup, clipPlanesRef.current);
      markSceneDirtyRef.current?.();
    }

    return () => {
      cancelAnim();
      cleanup();
    };
  }, [
    revolveActive,
    revolvePick,
    revolveFace,
    revolveAxis,
    revolveSpan,
    revolveAngle,
    revolveAngle2,
    revolveOperation,
    revolveHoveredEdge,
    revolveHoveredSketchLine,
    revolveHoveredDatumAxis,
    revolveShowOriginAxes,
    loops,
    loopSelected,
    solids,
    displaySolids,
    document,
    cameraController,
    themeMode,
    themeOverrides,
  ]);

  useEffect(() => {
    const gizmoGroup = revolveAngleGizmoGroupRef.current;
    return () => {
      if (revolveAngleGizmoRef.current) {
        gizmoGroup.remove(revolveAngleGizmoRef.current.group);
        revolveAngleGizmoRef.current.dispose();
        revolveAngleGizmoRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const gizmoGroup = loftAngleGizmoGroupRef.current;
    const disposeGizmo = () => {
      if (loftAngleGizmoRef.current) {
        gizmoGroup.remove(loftAngleGizmoRef.current.group);
        loftAngleGizmoRef.current.dispose();
        loftAngleGizmoRef.current = null;
      }
    };
    if (!loftActive || loftActiveIndex === null) {
      disposeGizmo();
      return;
    }
    const pick = loftSections[loftActiveIndex];
    if (!pick) {
      disposeGizmo();
      return;
    }

    let origin: [number, number, number] | null = null;
    let u: [number, number, number] = [1, 0, 0];
    let v: [number, number, number] = [0, 1, 0];
    let normal: [number, number, number] = [0, 0, 1];

    if (pick.kind === 'profile') {
      const loop = loops.find((item) => item.key === pick.key);
      if (loop) {
        const frame = frameVectors(loop.plane, loop.placement);
        const pt = fromPlaneUv(loopCentroid(loop.uv), loop.plane, loop.placement);
        origin = [pt.x, pt.y, pt.z];
        u = [frame.x.x, frame.x.y, frame.x.z];
        v = [frame.y.x, frame.y.y, frame.y.z];
        normal = [frame.normal.x, frame.normal.y, frame.normal.z];
      }
    } else {
      origin = [pick.face.origin[0], pick.face.origin[1], pick.face.origin[2]];
      const nVec = new THREE.Vector3(...pick.face.normal).normalize();
      if (nVec.lengthSq() < 1e-8) nVec.set(0, 0, 1);
      const refAxis = Math.abs(nVec.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
      const uVec = new THREE.Vector3().crossVectors(refAxis, nVec).normalize();
      const vVec = new THREE.Vector3().crossVectors(nVec, uVec).normalize();
      u = [uVec.x, uVec.y, uVec.z];
      v = [vVec.x, vVec.y, vVec.z];
      normal = [nVec.x, nVec.y, nVec.z];
    }

    if (!origin) {
      disposeGizmo();
      return;
    }

    let twistDeg = 0;
    try {
      twistDeg = angleDeg((pick.twist || '0').trim(), parameterContext(document));
    } catch {
      const parsed = parseFloat(pick.twist);
      twistDeg = Number.isFinite(parsed) ? parsed : 0;
    }

    let gizmo = loftAngleGizmoRef.current;
    if (!gizmo) {
      gizmo = createAngleGizmo();
      gizmoGroup.add(gizmo.group);
      loftAngleGizmoRef.current = gizmo;
    }
    gizmo.setFrame(origin, u, v, normal);
    gizmo.setAngleDeg(twistDeg);
    gizmo.setSecondAngleDeg(null);
    if (isLoftGizmoDragging()) gizmo.setHot(true);
    if (cameraController && rendererRef.current) {
      gizmo.pose(cameraController.camera, rendererRef.current.domElement.clientHeight);
    }
  }, [loftActive, loftSections, loftActiveIndex, loops, document, cameraController, themeMode, themeOverrides]);

  useEffect(() => {
    const gizmoGroup = loftAngleGizmoGroupRef.current;
    return () => {
      if (loftAngleGizmoRef.current) {
        gizmoGroup.remove(loftAngleGizmoRef.current.group);
        loftAngleGizmoRef.current.dispose();
        loftAngleGizmoRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const resetObj = (obj: THREE.Object3D) => {
      if (!obj.matrixAutoUpdate) {
        obj.matrixAutoUpdate = true;
        obj.position.set(0, 0, 0);
        obj.rotation.set(0, 0, 0);
        obj.scale.set(1, 1, 1);
        obj.updateMatrix();
      }
    };

    const hasBodySource = moveActive && moveTarget === 'body' && moveBodyIds.length > 0 && movePivot;
    const hasFacesActive = moveActive && moveTarget === 'faces' && moveFaces.length > 0 && movePivot;
    const holdingFacesSource =
      !moveActive && moveHoldingTransform?.target === 'faces' && (moveHoldingTransform.faces?.length ?? 0) > 0
        ? moveHoldingTransform
        : null;
    const facesSource = hasFacesActive
      ? {
          faces: moveFaces,
          pivot: movePivot!,
          tx: moveTx,
          ty: moveTy,
          tz: moveTz,
          rx: moveRx,
          ry: moveRy,
          rz: moveRz,
        }
      : holdingFacesSource
        ? {
            faces: holdingFacesSource.faces!,
            pivot: holdingFacesSource.pivot,
            tx: holdingFacesSource.tx,
            ty: holdingFacesSource.ty,
            tz: holdingFacesSource.tz,
            rx: holdingFacesSource.rx,
            ry: holdingFacesSource.ry,
            rz: holdingFacesSource.rz,
          }
        : null;

    const source = hasBodySource
      ? {
          bodyIds: moveBodyIds,
          copy: moveCopy,
          pivot: movePivot!,
          tx: moveTx,
          ty: moveTy,
          tz: moveTz,
          rx: moveRx,
          ry: moveRy,
          rz: moveRz,
        }
      : !moveActive && moveHoldingTransform?.target !== 'faces'
        ? moveHoldingTransform
        : null;

    const buildMatrix = (
      pivot: [number, number, number],
      txExpr: string,
      tyExpr: string,
      tzExpr: string,
      rxExpr: string,
      ryExpr: string,
      rzExpr: string,
    ): THREE.Matrix4 => {
      const ctx = parameterContext(document);
      let tx = 0, ty = 0, tz = 0, rx = 0, ry = 0, rz = 0;
      try { tx = lengthMm(txExpr || '0', ctx); } catch {}
      try { ty = lengthMm(tyExpr || '0', ctx); } catch {}
      try { tz = lengthMm(tzExpr || '0', ctx); } catch {}
      try { rx = angleDeg(rxExpr || '0', ctx); } catch {}
      try { ry = angleDeg(ryExpr || '0', ctx); } catch {}
      try { rz = angleDeg(rzExpr || '0', ctx); } catch {}
      const pivotVec = new THREE.Vector3(...pivot);
      const euler = new THREE.Euler(
        THREE.MathUtils.degToRad(rx),
        THREE.MathUtils.degToRad(ry),
        THREE.MathUtils.degToRad(rz),
        'ZYX',
      );
      const rot = new THREE.Matrix4().makeRotationFromEuler(euler);
      const toPivot = new THREE.Matrix4().makeTranslation(-pivotVec.x, -pivotVec.y, -pivotVec.z);
      const fromPivot = new THREE.Matrix4().makeTranslation(pivotVec.x + tx, pivotVec.y + ty, pivotVec.z + tz);
      return new THREE.Matrix4().multiplyMatrices(fromPivot, new THREE.Matrix4().multiplyMatrices(rot, toPivot));
    };

    const faceMat = facesSource
      ? buildMatrix(
          facesSource.pivot,
          facesSource.tx,
          facesSource.ty,
          facesSource.tz,
          facesSource.rx,
          facesSource.ry,
          facesSource.rz,
        )
      : null;

    const moveMat = source
      ? buildMatrix(source.pivot, source.tx, source.ty, source.tz, source.rx, source.ry, source.rz)
      : null;

    const matchesPickedFace = (obj: THREE.Object3D): boolean => {
      if (!facesSource) return false;
      const ud = obj.userData as {
        bodyId?: string;
        pickToken?: string;
        faceName?: string;
        signature?: { centroid?: [number, number, number] };
      };
      if (!ud?.bodyId) return false;
      return facesSource.faces.some((picked) => {
        if (picked.bodyId !== ud.bodyId) return false;
        if (picked.pickToken && ud.pickToken && picked.pickToken === ud.pickToken) return true;
        if (picked.faceName && ud.faceName && picked.faceName === ud.faceName) return true;
        const c = ud.signature?.centroid;
        return !!c && Math.hypot(c[0] - picked.at[0], c[1] - picked.at[1], c[2] - picked.at[2]) < 0.25;
      });
    };

    const apply = () => {
      if (facesSource) {
        resetObj(moveCopyGroupRef.current);
        const hasKernelPreview = !!(previewSolids && previewSolids.length > 0);
        if (hasKernelPreview) {
          for (const container of [solidGroupRef.current, edgeRef.current, curveOutlineRef.current, overhangOverlayGroupRef.current]) {
            for (const child of container.children) {
              resetObj(child);
              if (container === overhangOverlayGroupRef.current) child.visible = true;
            }
          }
          return;
        }
        for (const container of [edgeRef.current, curveOutlineRef.current]) {
          for (const child of container.children) resetObj(child);
        }
        const faceMovedBodies = new Set(facesSource.faces.map((f) => f.bodyId));
        for (const child of overhangOverlayGroupRef.current.children) {
          resetObj(child);
          const bId = child.userData?.bodyId as string | undefined;
          child.visible = !(faceMat && bId && faceMovedBodies.has(bId));
        }
        for (const child of solidGroupRef.current.children) {
          if (faceMat && matchesPickedFace(child)) {
            child.matrixAutoUpdate = false;
            child.matrix.copy(faceMat);
            child.matrixWorldNeedsUpdate = true;
          } else {
            resetObj(child);
          }
        }
        return;
      }

      if (source?.copy && moveMat) {
        for (const container of [solidGroupRef.current, edgeRef.current, curveOutlineRef.current, committedThreadsGroupRef.current, overhangOverlayGroupRef.current]) {
          for (const child of container.children) {
            resetObj(child);
            if (container === overhangOverlayGroupRef.current) child.visible = true;
          }
        }
        const copyGroup = moveCopyGroupRef.current;
        copyGroup.matrixAutoUpdate = false;
        copyGroup.matrix.copy(moveMat);
        copyGroup.matrixWorldNeedsUpdate = true;
        rebuildSectionCapsRef.current?.(undefined);
        markSceneDirtyRef.current();
        return;
      }

      resetObj(moveCopyGroupRef.current);
      if (!moveMat && usePhysicsStore.getState().active) {
        applyPhysicsTransformRef.current();
        return;
      }
      const pluginStateNow = usePluginToolStore.getState();
      if (!moveMat && pluginStateNow.active && pluginStateNow.pluginId === 'align') {
        applyAlignTransformRef.current();
        return;
      }
      // Instant GPU affine scale preview for plugins returning `scale-transform` (e.g. Scale)
      const pluginNow = usePluginToolStore.getState();
      if (!moveMat && pluginNow.active) {
        const pDef = getActivePluginDef(pluginNow);
        const pScene = pDef ? tryBuildFastPluginPreview(pDef, pluginNow.values, document) : null;
        if (pScene?.primitive.kind === 'scale-transform') {
          const { bodyIds, sx, sy, sz, anchor } = pScene.primitive;
          const isIdentity = Math.abs(sx - 1) < 1e-5 && Math.abs(sy - 1) < 1e-5 && Math.abs(sz - 1) < 1e-5;
          let scaleMat: THREE.Matrix4 | null = null;
          if (!isIdentity) {
            let anchorPt: [number, number, number];
            if (Array.isArray(anchor)) {
              anchorPt = anchor;
            } else if (anchor === 'origin') {
              anchorPt = [0, 0, 0];
            } else {
              const info = pluginScaleBodiesBoxAndAnchor({ bodies: bodyIds, anchor: 'center' }, displaySolids);
              anchorPt = info ? info.anchor : [0, 0, 0];
            }
            const tTo = new THREE.Matrix4().makeTranslation(-anchorPt[0], -anchorPt[1], -anchorPt[2]);
            const sMat = new THREE.Matrix4().makeScale(sx, sy, sz);
            const tBack = new THREE.Matrix4().makeTranslation(anchorPt[0], anchorPt[1], anchorPt[2]);
            scaleMat = tBack.multiply(sMat).multiply(tTo);
          }
          const scalingSet = new Set(bodyIds);
          for (const container of [solidGroupRef.current, edgeRef.current, curveOutlineRef.current, committedThreadsGroupRef.current, overhangOverlayGroupRef.current]) {
            for (const child of container.children) {
              const bId = child.userData?.bodyId as string | undefined;
              if (scaleMat && bId && scalingSet.has(bId)) {
                child.matrixAutoUpdate = false;
                child.matrix.copy(scaleMat);
                child.matrixWorldNeedsUpdate = true;
              } else {
                resetObj(child);
              }
            }
          }
          if (scaleMat && scalingSet.size > 0) {
            const transforms = new Map<string, THREE.Matrix4>();
            for (const id of scalingSet) transforms.set(id, scaleMat);
            rebuildSectionCapsRef.current?.(transforms);
          } else {
            rebuildSectionCapsRef.current?.(undefined);
          }
          markSceneDirtyRef.current();
          return;
        }
      }
      const movingSet = source ? new Set(source.bodyIds) : null;
      const matchesMovingChild = (child: THREE.Object3D): boolean => {
        if (!moveMat || !movingSet) return false;
        const bIds = child.userData?.bodyIds as Set<string> | undefined;
        if (bIds && bIds.size > 0) {
          for (const id of bIds) {
            if (!movingSet.has(id)) return false;
          }
          return true;
        }
        const bId = child.userData?.bodyId as string | undefined;
        return Boolean(bId && movingSet.has(bId));
      };
      for (const container of [solidGroupRef.current, edgeRef.current, megaEdgeRef.current, batchedHighlightGroupRef.current, curveOutlineRef.current, committedThreadsGroupRef.current, overhangOverlayGroupRef.current]) {
        for (const child of container.children) {
          if (container === overhangOverlayGroupRef.current) child.visible = true;
          if (matchesMovingChild(child)) {
            child.matrixAutoUpdate = false;
            child.matrix.copy(moveMat!);
            child.matrixWorldNeedsUpdate = true;
          } else {
            resetObj(child);
          }
        }
      }
      if (moveMat && movingSet && movingSet.size > 0) {
        const transforms = new Map<string, THREE.Matrix4>();
        for (const id of movingSet) transforms.set(id, moveMat);
        rebuildSectionCapsRef.current?.(transforms);
      } else {
        rebuildSectionCapsRef.current?.(undefined);
      }
      markSceneDirtyRef.current();
    };

    applyMoveTransformRef.current = apply;
    apply();
  }, [moveActive, moveTarget, moveBodyId, moveBodyIds, moveFaces, moveCopy, movePivot, moveTx, moveTy, moveTz, moveRx, moveRy, moveRz, moveHoldingTransform, previewSolids, displaySolids, document, pluginToolActive, pluginToolId, pluginToolValues]);

  // Synchronous 60fps 3D preview & From/To alignment markers for Modify -> Align.
  useEffect(() => {
    const group = alignOverlayGroupRef.current;
    while (group.children.length > 0) {
      const obj = group.children[0];
      group.remove(obj);
      disposeThreeObject(obj);
    }

    const resetObj = (obj: THREE.Object3D) => {
      if (!obj.matrixAutoUpdate) {
        obj.matrixAutoUpdate = true;
        obj.position.set(0, 0, 0);
        obj.rotation.set(0, 0, 0);
        obj.scale.set(1, 1, 1);
        obj.updateMatrix();
        obj.matrixWorldNeedsUpdate = true;
      }
    };

    const applyMatrixForBody = (bodyId: string, mat: THREE.Matrix4) => {
      for (const container of [solidGroupRef.current, edgeRef.current, curveOutlineRef.current, committedThreadsGroupRef.current, overhangOverlayGroupRef.current]) {
        for (const child of container.children) {
          const bId = child.userData?.bodyId as string | undefined;
          if (bId === bodyId) {
            child.matrixAutoUpdate = false;
            child.matrix.copy(mat);
            child.matrixWorldNeedsUpdate = true;
          } else {
            resetObj(child);
          }
        }
      }
      rebuildSectionCapsRef.current?.(new Map([[bodyId, mat]]));
    };

    const anim = alignAnimStateRef.current;

    const applyAlign = (animate = false) => {
      const transform =
        alignActive && alignFrom && alignTo && alignFrom.bodyId && alignFrom.bodyId !== '__origin__'
          ? computeAlignTransform(alignFrom, alignTo, { flip: alignFlip, angleDeg: alignAngleDeg })
          : null;
      if (alignActive && transform) {
        const endMat = transform.matrix.clone();
        const sameAsGoal =
          anim.bodyId === transform.bodyId &&
          anim.goalMat.elements.every((v, idx) => Math.abs(v - endMat.elements[idx]!) < 1e-4);
        // If we are already animating toward this exact target matrix (e.g. pointer hover moved),
        // let the in-flight animation finish uninterrupted!
        if (sameAsGoal && anim.rafId !== null) return;
        if (anim.rafId !== null) {
          cancelAnimationFrame(anim.rafId);
          anim.rafId = null;
        }
        const startMat =
          anim.bodyId === transform.bodyId ? anim.currentMat.clone() : new THREE.Matrix4();
        const sameAsCurrent = startMat.elements.every((v, idx) => Math.abs(v - endMat.elements[idx]!) < 1e-4);
        anim.bodyId = transform.bodyId;
        anim.goalMat.copy(endMat);
        if (!animate || sameAsCurrent) {
          anim.currentMat.copy(endMat);
          applyMatrixForBody(transform.bodyId, endMat);
        } else {
          const p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), s0 = new THREE.Vector3();
          const p1 = new THREE.Vector3(), q1 = new THREE.Quaternion(), s1 = new THREE.Vector3();
          startMat.decompose(p0, q0, s0);
          endMat.decompose(p1, q1, s1);
          const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
          const cur = new THREE.Matrix4();
          const startTime = performance.now();
          const DURATION_MS = 210;
          const step = (now: number) => {
            const raw = Math.min(1, (now - startTime) / DURATION_MS);
            const t = 1 - Math.pow(1 - raw, 3); // snappy easeOutCubic
            p.lerpVectors(p0, p1, t);
            q.slerpQuaternions(q0, q1, t);
            s.lerpVectors(s0, s1, t);
            cur.compose(p, q, s);
            anim.currentMat.copy(cur);
            applyMatrixForBody(transform.bodyId, cur);
            markSceneDirtyRef.current?.();
            if (raw < 1) {
              anim.rafId = requestAnimationFrame(step);
            } else {
              anim.rafId = null;
              anim.currentMat.copy(endMat);
              applyMatrixForBody(transform.bodyId, endMat);
              markSceneDirtyRef.current?.();
            }
          };
          anim.rafId = requestAnimationFrame(step);
        }
      } else if (!moveActive && !usePhysicsStore.getState().active) {
        if (anim.rafId !== null) {
          cancelAnimationFrame(anim.rafId);
          anim.rafId = null;
        }
        anim.bodyId = null;
        anim.currentMat.identity();
        anim.goalMat.identity();
        for (const container of [solidGroupRef.current, edgeRef.current, curveOutlineRef.current, committedThreadsGroupRef.current, overhangOverlayGroupRef.current]) {
          for (const child of container.children) resetObj(child);
        }
        rebuildSectionCapsRef.current?.(undefined);
      }
    };
    applyAlignTransformRef.current = () => applyAlign(false);
    applyAlign(true);

    if (alignActive) {
      const cam = cameraController?.camera;
      const vh = containerRef.current?.clientHeight || window.innerHeight || 800;
      const pxToWorld = (pt: [number, number, number], px: number): number => {
        if (!cam) return px * 0.25;
        const dist = Math.max(cam.position.distanceTo(new THREE.Vector3(pt[0], pt[1], pt[2])), 1);
        return Math.max(0.4, worldUnitsPerPixel(cam, vh, dist) * px);
      };

      // Draw Fusion 360-style flat 4-quadrant reticle + subtle corner dots & midpoint triangles.
      // Once `alignTo` is picked and the body has snapped into place, stop drawing `alignFrom`
      // at its old pre-move location so no ghost marker lingers in empty space.
      if (alignHovered?.faceSnapPoints) {
        for (const c of alignHovered.faceSnapPoints.corners) {
          group.add(buildAlignCornerDot(c, pxToWorld(c, 11)));
        }
        for (const m of alignHovered.faceSnapPoints.midpoints) {
          group.add(buildAlignMidpointTriangle(m, pxToWorld(m, 13)));
        }
      }
      if (alignFrom && !alignTo) {
        group.add(buildAlignReticleObject(alignFrom.origin, alignFrom.axis, 'from', pxToWorld(alignFrom.origin, 54), 1));
      }
      if (alignTo) {
        group.add(buildAlignReticleObject(alignTo.origin, alignTo.axis, 'to', pxToWorld(alignTo.origin, 54), 1));
      }
      if (alignHovered) {
        group.add(
          buildAlignReticleObject(
            alignHovered.origin,
            alignHovered.axis,
            alignPickSlot,
            pxToWorld(alignHovered.origin, 54),
            0.95,
          ),
        );
      }
    }

    markSceneDirtyRef.current?.();
  }, [alignActive, alignPickSlot, alignFrom, alignTo, alignHovered, alignFlip, alignAngleDeg, moveActive, displaySolids, cameraController]);

  usePhysicsViewport({
    displaySolids,
    document,
    solidGroupRef,
    edgeRef,
    curveOutlineRef,
    committedThreadsGroupRef,
    physicsOverlayRef,
    markSceneDirtyRef,
    applyPhysicsTransformRef,
    onPhysicsTransformsRef: rebuildSectionCapsRef,
  });

  // Raycasting for Face Picking
  const toolPointer = (e: {
    clientX: number;
    clientY: number;
    shiftKey: boolean;
    touchShift?: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey?: boolean;
    buttons?: number;
    pointerId?: number;
    pointerType?: string;
  }): ToolPointer => ({
    clientX: e.clientX,
    clientY: e.clientY,
    shiftKey: e.shiftKey,
    touchShift: Boolean(e.touchShift) || isTouchShiftActive(),
    ctrlKey: e.ctrlKey,
    metaKey: e.metaKey,
    altKey: e.altKey,
    buttons: e.buttons,
    pointerId: e.pointerId,
    pointerType: e.pointerType,
  });

  const gestureHost = (
    raycaster: THREE.Raycaster,
    element: HTMLElement,
    source?: { preventDefault?: () => void },
  ): ToolGestureHost => {
    const canvas = cameraController!.domElement;
    const rect = canvas.getBoundingClientRect();
    const rendererRect = rendererRef.current?.domElement.getBoundingClientRect();
    const localPoint = (event: ToolPointer) => {
      const el = rendererRef.current?.domElement;
      if (!el) return null;
      const box = el.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    return {
      raycaster,
      camera: cameraController!.camera,
      pickHeight: canvas.clientHeight,
      viewWidth: rect.width,
      viewHeight: rect.height,
      arrows: arrowsRef.current,
      markArrow: setExtrudeArrowHot,
      setCursor: (cursor) => {
        element.style.cursor = cursor;
      },
      cursor: () => element.style.cursor,
      loops,
      selectedLoopKeys: loopSelected,
      solids: filterVisibleSolids(solids, useDocumentStore.getState().document.bodies),
      solidGroup: solidGroupRef.current,
      rememberFace,
      hoverFace: (face) => {
        setHoveredFace(face);
        if (!face) useSelectionStore.getState().hoverFaceBody(null);
      },
      filletArrow: filletArrowRef.current?.arrow ?? null,
      filletArrows: filletArrowRef.current?.arrows ?? [],
      chamferArrows: chamferArrowsRef.current,
      offsetArrow: offsetArrowRef.current,
      offsetArrows: offsetArrowsRef.current,
      sketchEditArrows: sketchToolArrowsRef.current,
      sectionArrows: sectionArrowsRef.current,
      sectionBall: sectionBallRef.current,
      pluginArrows: pluginArrowsRef.current,
      pluginAngleGizmo: pluginAngleGizmoRef.current,
      threadArrows: threadArrowsRef.current,
      textDepthArrows: textDepthArrowsRef.current,
      sweepArrows: sweepArrowsRef.current,
      holeArrows: holeArrowsRef.current,
      holeDiameterArrows: holeDiameterArrowsRef.current,
      holeMoveGizmo: holeMoveGizmoRef.current,
      constructionArrows: constructionArrowsRef.current,
      constructionAngleGizmo: constructionAngleGizmoRef.current,
      revolveAngleGizmo: revolveAngleGizmoRef.current,
      loftAngleGizmo: loftAngleGizmoRef.current,
      constructionPlaneGroup: constructionPlanesGroupRef.current,
      constructionAxisGroup: revolveActive
        ? revolveAxisGroupRef.current
        : constructionAxisGroupRef.current,
      clipPlanes: clipPlanesRef.current,
      poseArrow: (arrow) => {
        if (!cameraController) return;
        poseExtrudeArrows([arrow], cameraController.camera, cameraController.domElement.clientHeight);
      },
      edgeAt: (event) => {
        if (!rendererRef.current) return null;
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        const lx = event.clientX - rect.left;
        const ly = event.clientY - rect.top;
        // Fillet and chamfer can pick edges buried behind the solid; the edge
        // pass draws them through so the choice is visible.
        const through =
          useFilletStore.getState().active || useChamferStore.getState().active;
        const extruding = useExtrudeStore.getState().active;
        const sketchNow = useSketchStore.getState();
        const sketchEdgePick =
          (sketchNow.mode === 'draw' &&
            (sketchNow.tool === 'mirror' ||
              sketchNow.tool === 'patternRect' ||
              sketchNow.tool === 'patternCirc')) ||
          useSketchPatternPathStore.getState().active;
        const pickPx = extruding || sketchEdgePick ? 13 : STROKE_PICK_PX;
        const visibilitySlack = extruding || sketchEdgePick ? 0.8 : 0.15;
        const strokes = screenStrokesAt(lx, ly, pickPx, 'edge', undefined, through, visibilitySlack);
        const hit = nearestStrokeHit(lx, ly, strokes, pickPx);
        if (!hit || hit.item.kind !== 'edge') return null;
        const bodyId = hit.item.bodyId;
        const edgeName = hit.item.edgeName;
        const world = curvesRef.current.find(
          (curve) =>
            curve.item.kind === 'edge' &&
            curve.item.bodyId === bodyId &&
            curve.item.edgeName === edgeName,
        );
        let point: [number, number, number] | undefined;
        if (world && hit.seg + 1 < world.points.length) {
          const a = world.points[hit.seg];
          const b = world.points[hit.seg + 1];
          point = [
            a.x + (b.x - a.x) * hit.t,
            a.y + (b.y - a.y) * hit.t,
            a.z + (b.z - a.z) * hit.t,
          ];
        }
        return { bodyId, edgeName, ...(point ? { point } : {}) };
      },
      vertexAt: (event) => {
        if (!rendererRef.current || !cameraController) return null;
        const f = useFilletStore.getState();
        const c = useChamferStore.getState();
        if ((f.active && f.edges.length > 0) || (c.active && c.edges.length > 0)) return null;
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        const bodies = useDocumentStore.getState().document.bodies;
        return pickSolidCornerVertex(
          event.clientX,
          event.clientY,
          rect,
          cameraController.camera,
          raycaster,
          solidGroupRef.current,
          solids,
          14,
          { bodies, clipPlanes: clipPlanesRef.current },
        );
      },
      snapVertexAt: (event) => {
        if (!rendererRef.current || !cameraController) return null;
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        const bodies = useDocumentStore.getState().document.bodies;
        return pickSolidSnapVertex(
          event.clientX,
          event.clientY,
          rect,
          cameraController.camera,
          solidGroupRef.current,
          solids,
          12,
          { bodies, clipPlanes: clipPlanesRef.current },
        );
      },
      vertexBallAt: (event) => {
        if (!rendererRef.current || !cameraController) return null;
        const filletState = useFilletStore.getState();
        const chamferState = useChamferStore.getState();
        const verts = filletState.active
          ? filletState.vertices
          : chamferState.active
            ? chamferState.vertices
            : [];
        if (verts.length === 0) return null;
        let activeDist = 0;
        try {
          const raw = filletState.active ? filletState.radius : chamferState.distance1;
          activeDist = userLengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
        } catch {}
        if (activeDist <= 1e-4) return null;
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        const vh = containerRef.current?.clientHeight ?? 720;
        return pickSelectedVertexBall(
          event.clientX,
          event.clientY,
          rect,
          cameraController.camera,
          verts,
          (pos) =>
            worldUnitsPerPixel(
              cameraController.camera,
              vh,
              Math.max(cameraController.camera.position.distanceTo(pos), 1e-3),
            ),
          14,
        );
      },
      vertexEdgeDotAt: (event) => {
        if (!rendererRef.current || !cameraController) return null;
        const filletState = useFilletStore.getState();
        const chamferState = useChamferStore.getState();
        const verts = filletState.active
          ? filletState.vertices
          : chamferState.active
            ? chamferState.vertices
            : [];
        if (verts.length === 0) return null;
        let baseDist = 0;
        try {
          const raw = filletState.active ? filletState.radius : chamferState.distance1;
          baseDist = userLengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
        } catch {}
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        return pickSelectedVertexEdgeDot(
          event.clientX,
          event.clientY,
          rect,
          cameraController.camera,
          verts,
          baseDist,
          12,
        );
      },
      sketchCurveAt: (event) => {
        if (!rendererRef.current) return null;
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        const lx = event.clientX - rect.left;
        const ly = event.clientY - rect.top;
        const strokes = screenStrokesAt(lx, ly, STROKE_PICK_PX, 'line');
        const curve = nearestStroke(lx, ly, strokes, STROKE_PICK_PX);
        if (!curve || curve.kind !== 'line') return null;
        return { sketchId: curve.sketchId, lineId: curve.lineId };
      },
      sketchNodeAt: (event) => {
        if (!rendererRef.current) return null;
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        return hitSketchPoint(event.clientX - rect.left, event.clientY - rect.top);
      },
      holeSketchAt: (event) => {
        if (!rendererRef.current || !cameraController) return null;
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        const lx = event.clientX - rect.left;
        const ly = event.clientY - rect.top;
        const node = hitSketchPoint(lx, ly);
        if (node) return { kind: 'sketchPoint' as const, sketchId: node.sketchId, pointId: node.pointId, uv: node.uv };
        const strokes = screenStrokesAt(lx, ly, 14, 'line');
        const hit = nearestStrokeHit(lx, ly, strokes, 14);
        if (!hit || hit.item.kind !== 'line') return null;
        const sketchId = hit.item.sketchId;
        const lineId = hit.item.lineId;
        const sketch = sketchById(useDocumentStore.getState().document, sketchId);
        const line = sketch?.entities[lineId];
        if (!sketch || !line || line.kind !== 'line') return null;
        const uvAt = (id: string): [number, number] | null => {
          const solved = sketch.solved[id];
          if (solved && solved.length >= 2) return [solved[0], solved[1]];
          const point = sketch.entities[id];
          if (point?.kind === 'point') return [point.x, point.y];
          return null;
        };
        const a = uvAt(line.p1);
        const b = uvAt(line.p2);
        if (!a || !b) return null;
        const worldA = fromPlaneUv(a, sketch.plane, sketch.placement);
        const worldB = fromPlaneUv(b, sketch.plane, sketch.placement);
        const curve = curvesRef.current.find(
          (item) => item.item.kind === 'line' && item.item.sketchId === sketchId && item.item.lineId === lineId,
        );
        let at = new THREE.Vector3(worldA.x, worldA.y, worldA.z);
        if (curve && hit.seg + 1 < curve.points.length) {
          at = curve.points[hit.seg].clone().lerp(curve.points[hit.seg + 1], hit.t);
        }
        const abx = worldB.x - worldA.x;
        const aby = worldB.y - worldA.y;
        const abz = worldB.z - worldA.z;
        const len2 = abx * abx + aby * aby + abz * abz;
        const t = len2 < 1e-12
          ? 0
          : Math.max(0, Math.min(1, ((at.x - worldA.x) * abx + (at.y - worldA.y) * aby + (at.z - worldA.z) * abz) / len2));
        const mid = new THREE.Vector3(
          (worldA.x + worldB.x) / 2,
          (worldA.y + worldB.y) / 2,
          (worldA.z + worldB.z) / 2,
        );
        const midScreen = toScreen(mid, cameraController.camera, rect.width, rect.height);
        const midDist = midScreen.behind ? Infinity : Math.hypot(lx - midScreen.x, ly - midScreen.y);
        if (midDist <= 12) {
          return { kind: 'midpoint' as const, sketchId, lineId, t: 0.5 };
        }
        return { kind: 'onSketch' as const, sketchId, lineId, t };
      },
      originGroup: originRef.current,
      previewPlaneGrid: (target) => {
        const grid = gridRef.current;
        if (!grid) return;
        if (!target) {
          grid.group.visible = false;
        } else {
          pickPlanePreviewIsDatumRef.current = !target.placement;
          grid.setPlane(target.plane, target.placement ?? null);
          grid.group.visible = true;
        }
        markSceneDirtyRef.current?.();
      },
      alignView: (normal, up) => {
        if (!cameraController) return;
        cameraController.target.set(0, 0, 0);
        cameraController.alignCamera(normal, up);
      },
      snapOnPlane: (hit, plane) => placeOnPlane(hit, plane, cameraController!.camera, cameraController!.domElement.clientHeight),
      planeSegments: (plane) => segmentsOnPlane(plane, cameraController?.camera),
      planeNodes: arcNodesOnPlane,
      planeCircleCenters: (plane) => circleCentersOnPlane(plane, cameraController?.camera),
      setArcCenter: (center) => {
        const prev = arcCenterRef.current;
        const changed =
          (prev == null) !== (center == null) ||
          (prev != null && center != null && prev.distanceToSquared(center) > 1e-8);
        arcCenterRef.current = center;
        if (changed) markSceneDirtyRef.current();
      },
      moveGizmo: moveGizmoRef.current,
      sketchMoveGizmo: sketchMoveGizmoRef.current,
      orbiting: cameraController?.isOrbiting() ?? false,
      patternCircAngleGizmo: patternCircAngleGizmoRef.current,
      solidPatternRectArrows: solidPatternRectArrowsRef.current,
      solidPatternCircAngleGizmo: solidPatternCircAngleGizmoRef.current,
      combinePickGroup: combinePickGroupRef.current,
      mirrorPickGroup: mirrorPickGroupRef.current,
      dom: rendererRef.current?.domElement ?? null,
      pointerTarget: element,
      canvasWidth: rendererRect?.width ?? rect.width,
      canvasHeight: rendererRect?.height ?? rect.height,
      localPoint,
      constraintCurveAt: (event, maxDist) => {
        const local = localPoint(event);
        if (!local) return null;
        return constraintStrokeAt(local.x, local.y, maxDist);
      },
      sketchPointAt: (event, skipIds) => {
        const local = localPoint(event);
        if (!local) return null;
        return hitSketchPoint(local.x, local.y, skipIds);
      },
      solidVertexAt: (event, sketchId) => {
        const local = localPoint(event);
        if (!local) return null;
        return solidVertexAt(local.x, local.y, sketchId);
      },
      sketchUvAt: (sketchId) => {
        const sk = sketchById(document, sketchId);
        if (!sk) return undefined;
        const world = rayPointOnPlane(raycaster, sk.plane, sk.placement);
        return world ? toPlaneUv(world, sk.plane, sk.placement) : undefined;
      },
      pickedStrokeAt: (event) => {
        const local = localPoint(event);
        if (!local) return null;
        return pickStroke(local.x, local.y, STROKE_PICK_PX);
      },
      constructionPlaneQuads: constructionPlaneQuadsRef.current,
      constructionPreviewQuad: constructionPreviewQuadRef.current,
      constructionPlaneEdgeHover: () => hoveredPlaneEdge,
      setConstructionPlaneEdgeHover: (hover) => {
        setHoveredPlaneEdge((cur) => {
          if (!hover && !cur) return cur;
          if (
            hover &&
            cur &&
            cur.id === hover.id &&
            cur.edge === hover.edge &&
            cur.isPreview === hover.isPreview
          ) {
            return cur;
          }
          return hover;
        });
      },
      setConstructionPlaneEdgeResize: (resize) => {
        setResizingPlaneBounds(resize);
      },
      capturePointer: (pointerId) => {
        try {
          element.setPointerCapture(pointerId);
        } catch {
          /* synthetic events */
        }
      },
      releasePointer: (pointerId) => {
        try {
          if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
        } catch {
          /* synthetic events */
        }
      },
      preventDefault: () => source?.preventDefault?.(),
      clearPress: () => {
        pressRef.current = null;
      },
      clearPickedFace: () => {
        if (onSelectFace) onSelectFace(null);
      },
    };
  };

  const pointerRay = (e: { clientX: number; clientY: number }) => {
    if (!rendererRef.current || !cameraController) return null;
    const rect = rendererRef.current.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    setRaycasterFromCamera(raycaster, mouse, cameraController.camera);
    return raycaster;
  };

  const hitSketchPoint = (
    localX: number,
    localY: number,
    skipIds?: string[],
  ): { sketchId: string; pointId: string; uv: [number, number] } | null => {
    if (!cameraController || !rendererRef.current) return null;
    const rect = rendererRef.current.domElement.getBoundingClientRect();
    const camera = cameraController.camera;
    const sketchNow = useSketchStore.getState();
    let best: { sketchId: string; pointId: string; uv: [number, number]; dist: number } | null = null;
    const skip = skipIds ? new Set(skipIds) : null;

    const constraintTargetId = sketchNow.constraintTool
      ? (sketchNow.constraintSketchId ?? sketchNow.sketchId)
      : null;

    for (let index = 0; index < document.features.length; index += 1) {
      const feature = document.features[index];
      if (feature.type !== 'sketch') continue;
      if (constraintTargetId && feature.id !== constraintTargetId) continue;
      const force = feature.id === sketchNow.sketchId || shownSketches.has(feature.id);
      if (!sketchShownAtPlayhead(document, index, force)) continue;
      const sketch = readSketch(feature);
      if (!sketch) continue;

      const checkPt = (pointId: string, uv: [number, number]) => {
        if (skip?.has(pointId)) return;
        const world = fromPlaneUv(uv, sketch.plane, sketch.placement);
        const scr = toScreen(world, camera, rect.width, rect.height);
        if (scr.behind) return;
        const dist = Math.hypot(localX - scr.x, localY - scr.y);
        if (dist <= 12 && (!best || dist < best.dist)) {
          best = { sketchId: sketch.id, pointId, uv, dist };
        }
      };

      for (const ent of Object.values(sketch.entities)) {
        if (ent.kind !== 'point' || ent.virtual) continue;
        // Arc radius handle is hit/shown at the curve midpoint, not the circle center.
        if (ent.ownerId) {
          const owner = sketch.entities[ent.ownerId];
          if (owner?.kind === 'arc' && owner.center === ent.id) {
            const arcSolved = sketch.solved[owner.id];
            const mid = arcSolved ? arcRadiusHandleUv(arcSolved) : null;
            if (mid) {
              checkPt(ent.id, mid);
              continue;
            }
          }
        }
        const s = sketch.solved[ent.id];
        const uv: [number, number] = s && s.length >= 2 ? [s[0], s[1]] : [ent.x, ent.y];
        checkPt(ent.id, uv);
      }

      if (sketchNow.constraintTool || useMeasureStore.getState().active) {
        checkPt(ORIGIN_POINT_ID, [0, 0]);
      }
    }
    return best;
  };

  const hitSplineHandle = (
    localX: number,
    localY: number,
  ): {
    sketchId: string;
    splineId: string;
    index: number;
    end: 'plus' | 'minus';
    plane: PlaneId;
    placement: SketchPlacement | null;
    centerUv: [number, number];
    dist: number;
  } | null => {
    if (!cameraController || !rendererRef.current) return null;
    const sketchNow = useSketchStore.getState();
    if (sketchNow.mode === 'draw' || sketchNow.mode === 'pick-plane' || sketchNow.constraintTool) return null;
    const sel = useSelectionStore.getState();
    const selectedSplineKeys = new Set<string>();
    for (const c of curvesOf(sel.items)) {
      if (c.kind === 'line') selectedSplineKeys.add(`${c.sketchId}|${c.lineId}`);
    }
    if (sketchNow.selectedSplinePoint) {
      selectedSplineKeys.add(`${sketchNow.selectedSplinePoint.sketchId}|${sketchNow.selectedSplinePoint.splineId}`);
    }
    if (selectedSplineKeys.size === 0) return null;

    const rect = rendererRef.current.domElement.getBoundingClientRect();
    const camera = cameraController.camera;
    const liveDoc = useDocumentStore.getState().document;
    let best: {
      sketchId: string;
      splineId: string;
      index: number;
      end: 'plus' | 'minus';
      plane: PlaneId;
      placement: SketchPlacement | null;
      centerUv: [number, number];
      dist: number;
    } | null = null;

    for (let index = 0; index < liveDoc.features.length; index += 1) {
      const feature = liveDoc.features[index];
      if (feature.type !== 'sketch') continue;
      const force = feature.id === sketchNow.sketchId || shownSketches.has(feature.id);
      if (!sketchShownAtPlayhead(liveDoc, index, force)) continue;
      const sk = readSketch(feature);
      if (!sk || sk.splines.length === 0) continue;

      for (const spline of sk.splines) {
        if (!selectedSplineKeys.has(`${sk.id}|${spline.id}`)) continue;
        const spEnt = sk.entities[spline.id];
        const ptIds =
          spEnt?.kind === 'spline'
            ? spEnt.ptIds
            : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
        const solvedPts: [number, number][] = spline.points.map((pt, i) => {
          const pid = ptIds[i];
          const s = pid ? sk.solved[pid] : undefined;
          return s && s.length >= 2 ? [s[0], s[1]] : [pt[0], pt[1]];
        });
        for (let i = 0; i < solvedPts.length; i += 1) {
          const ends = splineHandleEnds(solvedPts, i, Boolean(spline.closed), spline.handles);
          for (const end of ['plus', 'minus'] as const) {
            const uv = end === 'plus' ? ends.plus : ends.minus;
            const world = fromPlaneUv(uv, sk.plane, sk.placement);
            const scr = toScreen(world, camera, rect.width, rect.height);
            if (scr.behind) continue;
            const dist = Math.hypot(localX - scr.x, localY - scr.y);
            if (dist <= 13 && (!best || dist < best.dist)) {
              best = {
                sketchId: sk.id,
                splineId: spline.id,
                index: i,
                end,
                plane: sk.plane,
                placement: sk.placement,
                centerUv: ends.center,
                dist,
              };
            }
          }
        }
      }
    }
    return best;
  };

  const constraintStrokeAt = (
    x: number,
    y: number,
    maxDist: number,
  ): { item: CurveRef; worldPoints: [number, number, number][] } | null => {
    if (!cameraController || !rendererRef.current) return null;
    const sketchNow = useSketchStore.getState();
    const targetSketchId =
      sketchNow.dimensionPreview?.sketchId ?? sketchNow.constraintSketchId ?? sketchNow.sketchId;
    const targetSk = targetSketchId ? sketchById(document, targetSketchId) : null;
    const rect = rendererRef.current.domElement.getBoundingClientRect();
    const cam = cameraController.camera;
    const targetFrame = targetSk ? frameVectors(targetSk.plane, targetSk.placement) : null;
    const visible: {
      item: CurveRef;
      worldPoints: THREE.Vector3[];
      screenPoints: { x: number; y: number }[];
    }[] = [];
    for (const curve of curvesRef.current) {
      if (targetSk && curve.item.kind === 'line' && curve.item.sketchId !== targetSk.id) continue;
      if (targetFrame && curve.item.kind === 'edge' && !isWorldCurveOnPlane(curve.points, targetFrame)) continue;
      if (!curveVisible(curve.points, cam, solidGroupRef.current, clipPlanesRef.current)) continue;
      const screenPoints: { x: number; y: number }[] = [];
      let behind = false;
      for (const pt of curve.points) {
        const scr = toScreen(pt, cam, rect.width, rect.height);
        if (scr.behind) {
          behind = true;
          break;
        }
        screenPoints.push(scr);
      }
      if (!behind && screenPoints.length >= 2) {
        visible.push({ item: curve.item, worldPoints: curve.points, screenPoints });
      }
    }
    const picked = pickBestConstraintCurve(x, y, maxDist, visible, targetSk?.id ?? null, targetFrame);
    return picked ? { item: picked.item, worldPoints: picked.worldPoints } : null;
  };

  const solidVertexAt = (
    x: number,
    y: number,
    sketchId: string,
  ): { sketchId: string; pointId: string; uv: [number, number] } | null => {
    if (!cameraController || !rendererRef.current) return null;
    const sk = sketchById(document, sketchId);
    if (!sk) return null;
    const rect = rendererRef.current.domElement.getBoundingClientRect();
    const cam = cameraController.camera;
    const frame = frameVectors(sk.plane, sk.placement);
    let best: {
      worldPoints: [number, number, number][];
      edgeInfo: { bodyId: string; edgeName: string };
      ptWorld: THREE.Vector3;
      dist: number;
    } | null = null;
    for (const curve of curvesRef.current) {
      if (curve.item.kind !== 'edge' || curve.points.length < 2) continue;
      const ends = [curve.points[0], curve.points[curve.points.length - 1]];
      let hitEnd: { pt: THREE.Vector3; dist: number } | null = null;
      for (let ei = 0; ei < 2; ei += 1) {
        const scr = toScreen(ends[ei], cam, rect.width, rect.height);
        if (scr.behind) continue;
        const d = Math.hypot(x - scr.x, y - scr.y);
        if (d <= 12 && (!best || d < best.dist) && (!hitEnd || d < hitEnd.dist)) {
          hitEnd = { pt: ends[ei], dist: d };
        }
      }
      if (!hitEnd) continue;
      const allOnPlane = curve.points.every(
        (pt) => Math.abs(pt.clone().sub(frame.origin).dot(frame.normal)) <= 0.15,
      );
      if (!allOnPlane) continue;
      if (!curveVisible(curve.points, cam, solidGroupRef.current, clipPlanesRef.current)) continue;
      best = {
        worldPoints: curve.points.map((p) => [p.x, p.y, p.z]),
        edgeInfo: { bodyId: curve.item.bodyId, edgeName: curve.item.edgeName },
        ptWorld: hitEnd.pt,
        dist: hitEnd.dist,
      };
    }
    if (!best) return null;
    const entityId = useSketchStore.getState().projectHostEdge(sk.id, best.worldPoints, best.edgeInfo);
    if (!entityId) return null;
    const updatedSk = sketchById(useDocumentStore.getState().document, sk.id);
    const ent = updatedSk?.entities[entityId];
    if (!updatedSk || !ent) return null;
    const targetUv = toPlaneUv(best.ptWorld, sk.plane, sk.placement);
    if (ent.kind === 'line' || ent.kind === 'arc') {
      const p1Uv = updatedSk.solved[ent.p1];
      const p2Uv = updatedSk.solved[ent.p2];
      const d1 = p1Uv ? Math.hypot(p1Uv[0] - targetUv[0], p1Uv[1] - targetUv[1]) : Infinity;
      const d2 = p2Uv ? Math.hypot(p2Uv[0] - targetUv[0], p2Uv[1] - targetUv[1]) : Infinity;
      return { sketchId: sk.id, pointId: d1 <= d2 ? ent.p1 : ent.p2, uv: targetUv };
    }
    if (ent.kind === 'circle') {
      return { sketchId: sk.id, pointId: ent.center, uv: targetUv };
    }
    return null;
  };

  /**
   * The one list of tools that own the pointer. Everything that asks "is a tool running"
   * reads this, so a new tool cannot be missed in one place and remembered in another —
   * which is exactly how Move was left out of the face-stack hold.
   */
  const anyToolRunning = (): boolean =>
    useExtrudeStore.getState().active ||
    useFilletStore.getState().active ||
    useChamferStore.getState().active ||
    useSketchPatternPathStore.getState().active ||
    useMoveStore.getState().active ||
    useMeasureStore.getState().active ||
    useSectionAnalysisStore.getState().active ||
    usePrintOrientationStore.getState().active ||
    usePhysicsStore.getState().active ||
    useTextSession.getState().active ||
    useAssetPlaceStore.getState().active ||
    usePluginToolStore.getState().active ||
    useHoleStore.getState().active;

  const makeAimEvent = (
    el: HTMLDivElement,
    target: EventTarget,
    clientX: number,
    clientY: number,
    kind: 'down' | 'move' | 'up',
  ): React.PointerEvent<HTMLDivElement> => {
    const safeTarget = new Proxy(el, {
      get(obj, prop) {
        if (prop === 'setPointerCapture' || prop === 'releasePointerCapture') return () => {};
        if (prop === 'hasPointerCapture') return () => false;
        const val = Reflect.get(obj, prop, obj);
        return typeof val === 'function' ? val.bind(obj) : val;
      },
      set(obj, prop, value) {
        return Reflect.set(obj, prop, value, obj);
      },
    });
    const skNow = useSketchStore.getState();
    const sketchToolActive =
      skNow.mode === 'draw' ||
      skNow.mode === 'pick-plane' ||
      skNow.mode === 'pick-sketch' ||
      Boolean(skNow.constraintTool);
    const aimAdditive = kind !== 'move' && !anyToolRunning() && !sketchToolActive;
    const toolAimShift =
      useExtrudeStore.getState().active ||
      (usePluginToolStore.getState().active && usePluginToolStore.getState().pluginId === 'revolve');
    return {
      type: kind === 'down' ? 'pointerdown' : kind === 'move' ? 'pointermove' : 'pointerup',
      pointerType: 'mouse',
      pointerId: -1,
      button: 0,
      buttons: kind === 'down' ? 1 : 0,
      shiftKey: aimAdditive,
      touchShift: toolAimShift,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      clientX,
      clientY,
      target,
      currentTarget: safeTarget,
      preventDefault: () => {},
      stopPropagation: () => {},
      nativeEvent: {
        pointerType: 'mouse',
        pointerId: -1,
        button: 0,
        buttons: kind === 'down' ? 1 : 0,
        clientX,
        clientY,
      },
    } as unknown as React.PointerEvent<HTMLDivElement>;
  };

  const syncTouchCrosshairDisplay = (
    aimX: number,
    aimY: number,
    fingerX: number,
    fingerY: number,
  ) => {
    let displayX = aimX;
    let displayY = aimY;
    let snapped = false;
    if (rendererRef.current && cameraController) {
      const sk = useSketchStore.getState();
      let snapWorld: THREE.Vector3 | null = null;
      if (sk.mode === 'draw' && sk.snapKind && sk.cursor) {
        snapWorld = new THREE.Vector3(sk.cursor[0], sk.cursor[1], sk.cursor[2]);
      } else if (sk.hoveredPoint) {
        const hSk = sketchById(useDocumentStore.getState().document, sk.hoveredPoint.sketchId);
        if (hSk) {
          const solved = hSk.solved[sk.hoveredPoint.pointId];
          const ent = hSk.entities[sk.hoveredPoint.pointId];
          const uv: [number, number] | null =
            solved && solved.length >= 2
              ? [solved[0], solved[1]]
              : ent?.kind === 'point'
                ? [ent.x, ent.y]
                : null;
          if (uv) snapWorld = fromPlaneUv(uv, hSk.plane, hSk.placement);
        }
      }
      if (snapWorld) {
        const proj = snapWorld.clone().project(cameraController.camera);
        if (proj.z >= -1 && proj.z <= 1) {
          const rect = rendererRef.current.domElement.getBoundingClientRect();
          displayX = rect.left + (proj.x + 1) * 0.5 * rect.width;
          displayY = rect.top + (1 - proj.y) * 0.5 * rect.height;
          snapped = true;
        }
      }
    }
    useTouchShiftStore.getState().setCrosshair({
      x: displayX,
      y: displayY,
      fingerX,
      fingerY,
      snapped,
    });
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // ViewCube turn/roll buttons and context menus live in this container; do not capture their pointers.
    const el = e.target as Element | null;
    if (
      el?.closest?.('#viewcube-nav-overlay') ||
      el?.closest?.('[role="menu"]') ||
      el?.closest?.('[data-spline-finish-btn]')
    ) {
      return;
    }
    // Focusing the viewport brings toolbars back in front of the browser (while keeping active tool HUDs on top).
    raiseSurfaceAbove('toolbar:compact', 'chrome:browser');
    raiseSurfaceAbove('toolbar:touch-keys', 'chrome:browser');
    raiseSurfaceAbove('toolbar:fusion', 'chrome:browser');
    if (e.pointerType === 'pen') {
      penPointersRef.current.add(e.pointerId);
      // The pen takes the view. A finger that was already down stops navigating.
      if (activeTouchesRef.current.size > 0 || touchGestureRef.current) {
        activeTouchesRef.current.clear();
        multiTouchRef.current = false;
        touchGestureRef.current = null;
        touchAimRef.current = null;
        useTouchShiftStore.getState().setCrosshair(null);
        if (fingerTimerRef.current) {
          clearTimeout(fingerTimerRef.current);
          fingerTimerRef.current = null;
        }
        setMarquee(null);
        pressRef.current = null;
      }
    }
    // A palm beside the pen is not a tap, a pan, or a second finger.
    if (e.pointerType === 'touch' && penPointersRef.current.size > 0) return;
    if (e.pointerType === 'touch') {
      activeTouchesRef.current.add(e.pointerId);
      // A second finger orbits or pinches. It is not a second click.
      if (activeTouchesRef.current.size >= 2) {
        multiTouchRef.current = true;
        touchGestureRef.current = null;
        touchAimRef.current = null;
        cancelTouchDrawDrag();
        useTouchShiftStore.getState().setCrosshair(null);
        withheldRef.current = null;
        releaseActivePhysicsDrag();
        setHoveredFace(null);
        useSelectionStore.getState().hoverFaceBody(null);
        useSelectionStore.getState().hoverCurve(null);
        useSelectionStore.getState().hoverRegion(null);
        usePhysicsStore.getState().setHoveredBodyId(null);
        usePhysicsStore.getState().setHoveredFloorFace(null);
        if (fingerTimerRef.current) {
          clearTimeout(fingerTimerRef.current);
          fingerTimerRef.current = null;
        }
        if (stackTimerRef.current) {
          clearTimeout(stackTimerRef.current);
          stackTimerRef.current = null;
        }
        setMarquee(null);
        const held = pressRef.current;
        if (held) held.orbit = true;
        // The first finger was captured for a one-finger pan or marquee. Holding that
        // capture makes a fast second finger cancel, and the pinch stops zooming.
        for (const id of activeTouchesRef.current) {
          try {
            if (e.currentTarget.hasPointerCapture(id)) e.currentTarget.releasePointerCapture(id);
          } catch {
            /* synthetic events */
          }
        }
        return;
      }
      // Shift (held or locked) + 1 finger: precision crosshair aim without clicking until finger lifts.
      // When Shift is locked, let direct touches on 3D arrow/gizmo handles still grab and drag normally.
      if (!replayingAimRef.current && isTouchShiftActive()) {
        const touchShift = useTouchShiftStore.getState();
        let onActiveHandle = false;
        if (touchShift.locked && !touchShift.held && rendererRef.current && cameraController) {
          const handleRay = pointerRay(e);
          const pickH = rendererRef.current.domElement.clientHeight;
          const handleArrowSets: ExtrudeArrow[][] = [
            arrowsRef.current,
            chamferArrowsRef.current,
            sketchToolArrowsRef.current,
            sectionArrowsRef.current,
            constructionArrowsRef.current,
            pluginArrowsRef.current,
            threadArrowsRef.current,
            textDepthArrowsRef.current,
            sweepArrowsRef.current,
            holeArrowsRef.current,
            holeDiameterArrowsRef.current,
            solidPatternRectArrowsRef.current,
          ];
          if (filletArrowRef.current) handleArrowSets.push(filletArrowRef.current.arrows);
          if (offsetArrowsRef.current.length) handleArrowSets.push(offsetArrowsRef.current);
          const onArrow = Boolean(
            handleRay &&
              handleArrowSets.some(
                (set) => set.length > 0 && Boolean(arrowUnderPointer(handleRay, set, cameraController.camera, pickH)),
              ),
          );
          const gizmo: unknown = moveGizmoRef.current;
          const onMoveGizmo =
            typeof (gizmo as { hitTest?: unknown } | null)?.hitTest === 'function' &&
            Boolean(
              (gizmo as { hitTest: (x: number, y: number, c: THREE.Camera, d: HTMLElement) => unknown }).hitTest(
                e.clientX,
                e.clientY,
                cameraController.camera,
                rendererRef.current.domElement,
              ),
            );
          const gizmoExtraPx = e.pointerType === 'touch' ? 12 : 0;
          const onDraftGizmo = Boolean(
            pluginAngleGizmoRef.current?.hitTestBall(
              e.clientX,
              e.clientY,
              cameraController.camera,
              rendererRef.current.domElement,
              gizmoExtraPx,
            ),
          );
          const onRevolveGizmo = Boolean(
            revolveAngleGizmoRef.current?.hitTestBall(
              e.clientX,
              e.clientY,
              cameraController.camera,
              rendererRef.current.domElement,
              gizmoExtraPx,
            ),
          );
          const onLoftGizmo = Boolean(
            loftAngleGizmoRef.current?.hitTestBall(
              e.clientX,
              e.clientY,
              cameraController.camera,
              rendererRef.current.domElement,
              gizmoExtraPx,
            ),
          );
          const onHoleMoveGizmo = Boolean(
            holeMoveGizmoRef.current?.hitTest(
              e.clientX,
              e.clientY,
              cameraController.camera,
              rendererRef.current.domElement,
            ),
          );
          onActiveHandle =
            onArrow || onMoveGizmo || onDraftGizmo || onRevolveGizmo || onLoftGizmo || onHoleMoveGizmo;
        }
        if (!onActiveHandle) {
          if (touchShift.held) touchShift.markUsedWhileHeld();
          const aimX = Math.max(8, e.clientX + TOUCH_SHIFT_AIM_OFFSET_X);
          const aimY = Math.max(8, e.clientY - TOUCH_SHIFT_AIM_OFFSET_Y);
          touchAimRef.current = {
            pointerId: e.pointerId,
            x: aimX,
            y: aimY,
            fingerX: e.clientX,
            fingerY: e.clientY,
            el: e.currentTarget,
            target: e.target,
          };
          lastHoverRayMsRef.current = 0;
          replayingAimRef.current = true;
          try {
            onPointerMove(makeAimEvent(e.currentTarget, e.target, aimX, aimY, 'move'));
          } finally {
            replayingAimRef.current = false;
          }
          syncTouchCrosshairDisplay(aimX, aimY, e.clientX, e.clientY);
          return;
        }
      }
    }
    // The stack stays up after the hold, so this click either takes a row, hits the close
    // box, or puts the list away. It runs before anything else sees the press.
    const openStack = faceStackRef.current;
    if (openStack && rendererRef.current) {
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      const l = stackLayout(openStack);
      const inClose = overStackClose(openStack, lx, ly);
      const inMenu = overStackMenu(openStack, lx, ly);
      const inList =
        lx >= l.left &&
        lx <= l.left + FACE_STACK_LIST_W &&
        ly >= l.top &&
        ly <= l.rowsTop + openStack.faces.length * FACE_STACK_ROW_H + 4;
      if (inClose) {
        closeFaceStack(false);
        return;
      }
      if (inMenu) {
        e.preventDefault();
        e.stopPropagation();
        pendingStackMenuRef.current = {
          x: rect.left + openStack.x,
          y: rect.top + openStack.y,
        };
        return;
      }
      if (inList) {
        openStack.index = stackRowAt(ly, l.rowsTop, FACE_STACK_ROW_H, openStack.faces.length);
        const from = stackPressRef.current;
        const key = openStack.faces[openStack.index]?.key ?? null;
        // A tool is running: the row names the face the tool gets, and no selection is
        // written. Selecting here as well is what left a face behind in the selected colour.
        if (from || anyToolRunning()) {
          replayClickOnFace(
            key,
            from?.pointer ?? {
              clientX: e.clientX,
              clientY: e.clientY,
              shiftKey: e.shiftKey,
              ctrlKey: e.ctrlKey,
              metaKey: e.metaKey,
            },
            from?.el ?? e.currentTarget,
          );
          closeFaceStack(false);
          // A tool owns the pick, so nothing about this face belongs in the selection or
          // the hover. Either one paints the face in the selected colour and leaves it.
          useSelectionStore.getState().setFace(null);
          setHoveredFace(null);
        } else {
          closeFaceStack(true);
        }
        return;
      }
      closeFaceStack(false);
      return;
    }
    // Record right-button presses BEFORE checking isNavigating(): CadCameraController's native
    // pointerdown runs first and already sets isNavigating()=true when Right-drag orbits.
    if (e.button === 2) {
      rightDragGuard.current.onDown(e.clientX, e.clientY);
      return;
    }
    if (cameraController?.isNavigating()) {
      return;
    }
    if (e.button !== 0) return;
    // Keep the length or distance field's selection. A canvas click would blur it.
    if (
      useSketchStore.getState().mode === 'draw' ||
      useSketchStore.getState().mode === 'pick-sketch' ||
      useSketchStore.getState().constraintTool ||
      useExtrudeStore.getState().active ||
      useFilletStore.getState().active ||
      useChamferStore.getState().active ||
      useSketchPatternPathStore.getState().active ||
      useMoveStore.getState().active ||
      useSectionAnalysisStore.getState().active ||
      usePrintOrientationStore.getState().active ||
      usePhysicsStore.getState().active ||
      useMeasureStore.getState().active ||
    usePluginToolStore.getState().active ||
      useHoleStore.getState().active
    ) {
      e.preventDefault();
    }
    const raycaster = pointerRay(e);
    if (!raycaster || !cameraController) return;

    const sketchNow = useSketchStore.getState();
    if (runToolPointer('preemptPointerDown', toolPointer(e), gestureHost(raycaster, e.currentTarget, e))) {
      return;
    }

    // While a tool runs, a press on a solid face is held back so the stack can open on a
    // hold. The tool still gets a click: on release if the stack never opens, or on the
    // row that is picked. Arrows and gizmos are excluded, since they own the press.
    {
      const toolRunning = anyToolRunning();
      const textNow = useTextSession.getState();
      const assetPlaceNow = useAssetPlaceStore.getState();
      const pluginNow = usePluginToolStore.getState();
      const primitiveFootprintDrawing =
        pluginNow.active && (pluginNow.pickMode?.kind === 'point' || pluginNow.pickMode?.kind === 'footprint' || pluginNow.pickMode?.kind === 'circle-footprint' || pluginNow.pickMode?.kind === 'helper-line');
      // Once Solid Text, Asset Place, or a Primitive has picked its plane, dragging the footprint or handles owns the pointer immediately.
      // Fillet and Chamfer use left-click drag for Swipe-to-Select, so they never withhold presses for face-stack/marquee.
      const holdingAllowed =
        toolRunning &&
        !primitiveFootprintDrawing &&
        !useFilletStore.getState().active &&
        !useChamferStore.getState().active &&
        !(usePhysicsStore.getState().active && usePhysicsStore.getState().mode === 'grab') &&
        !(useExtrudeStore.getState().active && loops.length > 0) &&
        !(textNow.active && (textNow.mode === 'sketch' || Boolean(textNow.solidTarget))) &&
        !(assetPlaceNow.active && assetPlaceNow.step === 'adjust') &&
        !(useSketchPatternPathStore.getState().active && useSketchPatternPathStore.getState().pick === 'objects');
      // On touch, Finger 1 of a 2-finger pan/zoom always lands before Finger 2.
      // Defer any non-handle touch press while a tool is active until pointerup so
      // 2-finger pan/zoom never deselects profiles, snaps distances, or clears previews.
      const touchToolDeferAllowed =
        toolRunning &&
        e.pointerType === 'touch' &&
        !replayingAimRef.current &&
        !(usePhysicsStore.getState().active && usePhysicsStore.getState().mode === 'grab') &&
        !(textNow.active && (textNow.mode === 'sketch' || Boolean(textNow.solidTarget))) &&
        !(assetPlaceNow.active && assetPlaceNow.step === 'adjust') &&
        !(useSketchPatternPathStore.getState().active && useSketchPatternPathStore.getState().pick === 'objects');
      if ((holdingAllowed || touchToolDeferAllowed) && rendererRef.current && cameraController) {
        const height = rendererRef.current.domElement.clientHeight;
        const arrowSets: ExtrudeArrow[][] = [
          arrowsRef.current,
          chamferArrowsRef.current,
          sketchToolArrowsRef.current,
          sectionArrowsRef.current,
          constructionArrowsRef.current,
          pluginArrowsRef.current,
          threadArrowsRef.current,
          textDepthArrowsRef.current,
          sweepArrowsRef.current,
          holeArrowsRef.current,
          holeDiameterArrowsRef.current,
          solidPatternRectArrowsRef.current,
        ];
        if (filletArrowRef.current) arrowSets.push(filletArrowRef.current.arrows);
        if (offsetArrowsRef.current.length) arrowSets.push(offsetArrowsRef.current);
        const onArrow = arrowSets.some(
          (set) => set.length > 0 && Boolean(arrowUnderPointer(raycaster, set, cameraController.camera, height)),
        );
        const gizmo: unknown = moveGizmoRef.current;
        const onMoveGizmo =
          typeof (gizmo as { hitTest?: unknown } | null)?.hitTest === 'function' &&
          Boolean(
            (gizmo as { hitTest: (x: number, y: number, c: THREE.Camera, d: HTMLElement) => unknown }).hitTest(
              e.clientX,
              e.clientY,
              cameraController.camera,
              rendererRef.current.domElement,
            ),
          );
        const gizmoExtraPx = e.pointerType === 'touch' ? 12 : 0;
        const onDraftGizmo = Boolean(
          pluginAngleGizmoRef.current?.hitTestBall(
            e.clientX,
            e.clientY,
            cameraController.camera,
            rendererRef.current.domElement,
            gizmoExtraPx,
          ),
        );
        const onRevolveGizmo = Boolean(
          revolveAngleGizmoRef.current?.hitTestBall(
            e.clientX,
            e.clientY,
            cameraController.camera,
            rendererRef.current.domElement,
            gizmoExtraPx,
          ),
        );
        const onLoftGizmo = Boolean(
          loftAngleGizmoRef.current?.hitTestBall(
            e.clientX,
            e.clientY,
            cameraController.camera,
            rendererRef.current.domElement,
            gizmoExtraPx,
          ),
        );
        const onHoleMoveGizmo = Boolean(
          holeMoveGizmoRef.current?.hitTest(
            e.clientX,
            e.clientY,
            cameraController.camera,
            rendererRef.current.domElement,
          ),
        );
        const onGizmo =
          onMoveGizmo || onDraftGizmo || onRevolveGizmo || onLoftGizmo || onHoleMoveGizmo;
        const onVertex =
          (useFilletStore.getState().active || useChamferStore.getState().active) &&
          (Boolean(
            pickSelectedVertexBall(
              e.clientX,
              e.clientY,
              rendererRef.current.domElement.getBoundingClientRect(),
              cameraController.camera,
              useFilletStore.getState().active
                ? useFilletStore.getState().vertices
                : useChamferStore.getState().vertices,
              (pos) =>
                worldUnitsPerPixel(
                  cameraController.camera,
                  containerRef.current?.clientHeight ?? 720,
                  Math.max(cameraController.camera.position.distanceTo(pos), 1e-3),
                ),
              14,
            ),
          ) ||
            Boolean(
              pickSelectedVertexEdgeDot(
                e.clientX,
                e.clientY,
                rendererRef.current.domElement.getBoundingClientRect(),
                cameraController.camera,
                useFilletStore.getState().active
                  ? useFilletStore.getState().vertices
                  : useChamferStore.getState().vertices,
                (() => {
                  try {
                    const f = useFilletStore.getState();
                    const raw = f.active ? f.radius : useChamferStore.getState().distance1;
                    return userLengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
                  } catch {
                    return 0;
                  }
                })(),
                12,
              ),
            ) ||
            Boolean(
              pickSolidCornerVertex(
                e.clientX,
                e.clientY,
                rendererRef.current.domElement.getBoundingClientRect(),
                cameraController.camera,
                raycaster,
                solidGroupRef.current,
                solids,
                14,
                { bodies: useDocumentStore.getState().document.bodies, clipPlanes: clipPlanesRef.current },
              ),
            ));
        const onFace = Boolean(
          raycaster
            .intersectObjects(solidGroupRef.current.children, true)
            .find((hit) => hit.object.visible && solidFaceUserData(hit.object.userData)),
        );
        if (((holdingAllowed && onFace) || touchToolDeferAllowed) && !onArrow && !onGizmo && !onVertex) {
          if (
            useTouchShiftStore.getState().held &&
            (useExtrudeStore.getState().active ||
              (usePluginToolStore.getState().active && usePluginToolStore.getState().pluginId === 'revolve'))
          ) {
            useTouchShiftStore.getState().markUsedWhileHeld();
          }
          withheldRef.current = { pointer: toolPointer(e), el: e.currentTarget };
          pressRef.current = {
            x: e.clientX,
            y: e.clientY,
            shift: e.shiftKey,
            ctrl: e.ctrlKey,
            meta: e.metaKey,
            moved: false,
            orbit: false,
          };
          if (holdingAllowed && onFace) {
            const pressEvent = {
              clientX: e.clientX,
              clientY: e.clientY,
              shiftKey: e.shiftKey,
              touchShift: Boolean((e as { touchShift?: boolean }).touchShift) || isTouchShiftActive(),
              ctrlKey: e.ctrlKey,
              metaKey: e.metaKey,
            };
            const pressEl = e.currentTarget;
            if (stackTimerRef.current) clearTimeout(stackTimerRef.current);
            stackTimerRef.current = setTimeout(() => {
              stackTimerRef.current = null;
              openFaceStack(pressEvent);
              stackPressRef.current = {
                pointer: { ...pressEvent },
                el: pressEl,
                toolClick: true,
              };
            }, FACE_STACK_HOLD_MS);
          }
          // Never capture a touch pointer here — capturing Finger 1 cancels Finger 2 during fast 2-finger pan/zoom.
          if (e.pointerType !== 'touch') {
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          return;
        }
      }
    }

    // Swipe-to-Select for Fillet and Chamfer:
    // If the user didn't grab a 3D drag arrow or corner vertex ball, defer click vs swipe:
    // - Drag >= 6px: swipe-select edges (first crossed edge locks the plane; hold Shift for Through All).
    // - Release < 6px: replay normal click-to-pick into filletGesture / chamferGesture.
    const filletToolOn = useFilletStore.getState().active;
    const chamferToolOn = useChamferStore.getState().active;
    if (
      (filletToolOn || chamferToolOn) &&
      e.button === 0 &&
      e.pointerType !== 'touch' &&
      rendererRef.current &&
      cameraController
    ) {
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const pickHeight = rendererRef.current.domElement.clientHeight;
      const onFilletArrow =
        filletToolOn &&
        Boolean(
          filletArrowRef.current &&
            arrowUnderPointer(raycaster, filletArrowRef.current.arrows, cameraController.camera, pickHeight),
        );
      const onChamferArrow =
        chamferToolOn &&
        chamferArrowsRef.current.length > 0 &&
        Boolean(arrowUnderPointer(raycaster, chamferArrowsRef.current, cameraController.camera, pickHeight));
      const toolVerts = filletToolOn ? useFilletStore.getState().vertices : useChamferStore.getState().vertices;
      const onVertexHandle =
        toolVerts.length > 0 &&
        (Boolean(
          pickSelectedVertexBall(
            e.clientX,
            e.clientY,
            rect,
            cameraController.camera,
            toolVerts,
            (pos) =>
              worldUnitsPerPixel(
                cameraController.camera,
                containerRef.current?.clientHeight ?? 720,
                Math.max(cameraController.camera.position.distanceTo(pos), 1e-3),
              ),
            14,
          ),
        ) ||
          Boolean(
            pickSelectedVertexEdgeDot(
              e.clientX,
              e.clientY,
              rect,
              cameraController.camera,
              toolVerts,
              (() => {
                try {
                  const raw = filletToolOn ? useFilletStore.getState().radius : useChamferStore.getState().distance1;
                  return userLengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
                } catch {
                  return 0;
                }
              })(),
              12,
            ),
          ));

      if (!onFilletArrow && !onChamferArrow && !onVertexHandle && toolVerts.length === 0) {
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        setMarquee(null);
        pressRef.current = null;
        swipeSelectRef.current = {
          pointerId: e.pointerId,
          tool: filletToolOn ? 'fillet' : 'chamfer',
          startX: localX,
          startY: localY,
          lastX: localX,
          lastY: localY,
          active: false,
          throughAll: e.shiftKey || isTouchShiftActive(),
          lockedPlane: null,
          candidatePlanes: null,
          candidates: null,
          omittedLoopKey: null,
          lockedLoopPlane: null,
          swipedKeys: new Set(),
          points: [{ x: localX, y: localY }],
          hitCount: 0,
          clickPointer: toolPointer(e),
          clickEl: e.currentTarget,
        };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore capture errors on synthetic events
        }
        return;
      }
    }

    // Swipe-to-Select for Extrude (sketch profile loops) or Press/Pull (Q) solid faces:
    // - Sketch loops present under cursor -> loop swipe (omits outer starting loop).
    // - Solid faces (Q / Press-Pull) -> visible face swipe; Shift+drag selects all through behind.
    // Releasing without dragging (< 6px) replays a normal click.
    if (
      useExtrudeStore.getState().active &&
      e.button === 0 &&
      e.pointerType !== 'touch' &&
      rendererRef.current &&
      cameraController
    ) {
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const pickHeight = rendererRef.current.domElement.clientHeight;
      const onExtrudeArrow =
        arrowsRef.current.length > 0 &&
        Boolean(arrowUnderPointer(raycaster, arrowsRef.current, cameraController.camera, pickHeight));
      if (!onExtrudeArrow) {
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        const startLoop = loops.length > 0 ? loopUnderPointer(raycaster, loops) : null;
        const existingRegionKeys = regionKeysOf(useSelectionStore.getState().items);
        const firstSelectedLoop =
          existingRegionKeys.length > 0
            ? loops.find((l) => existingRegionKeys.includes(l.key))
            : undefined;
        const useFaceSwipe = loops.length === 0 || !startLoop;
        if (useTouchShiftStore.getState().held) {
          useTouchShiftStore.getState().markUsedWhileHeld();
        }
        setMarquee(null);
        pressRef.current = null;
        swipeSelectRef.current = {
          pointerId: e.pointerId,
          tool: useFaceSwipe ? 'face' : 'extrude',
          startX: localX,
          startY: localY,
          lastX: localX,
          lastY: localY,
          active: false,
          throughAll: e.shiftKey || isTouchShiftActive(),
          lockedPlane: null,
          candidatePlanes: null,
          candidates: null,
          omittedLoopKey: startLoop?.loop.key ?? null,
          lockedLoopPlane: firstSelectedLoop
            ? { plane: firstSelectedLoop.plane, placement: firstSelectedLoop.placement }
            : null,
          swipedKeys: new Set(),
          points: [{ x: localX, y: localY }],
          hitCount: 0,
          clickPointer: toolPointer(e),
          clickEl: e.currentTarget,
        };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore capture errors on synthetic events
        }
        return;
      }
    }

    if (
      useTouchShiftStore.getState().held &&
      (useExtrudeStore.getState().active ||
        (usePluginToolStore.getState().active && usePluginToolStore.getState().pluginId === 'revolve'))
    ) {
      useTouchShiftStore.getState().markUsedWhileHeld();
    }
    if (runToolPointer('pointerDown', toolPointer(e), gestureHost(raycaster, e.currentTarget))) {
      // The hand closes the moment the arrow is grabbed, not once it starts moving.
      if (e.currentTarget.style.cursor === 'grab') e.currentTarget.style.cursor = 'grabbing';
      return;
    }

    // Holding on a solid opens the stack of faces under the pointer. A plain click on
    // the same spot still picks the nearest face, because the timer dies on pointer up.
    if (rendererRef.current && cameraController && !sketchNow.constraintTool && sketchNow.mode !== 'draw' && !useTextSession.getState().active) {
      const isTouchHold = e.pointerType === 'touch';
      const stackEvent = {
        clientX: e.clientX,
        clientY: e.clientY,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      };
      if (stackTimerRef.current) clearTimeout(stackTimerRef.current);
      if (touchContextTimerRef.current) {
        clearTimeout(touchContextTimerRef.current);
        touchContextTimerRef.current = null;
      }
      stackTimerRef.current = setTimeout(() => {
        stackTimerRef.current = null;
        const now = useSketchStore.getState();
        if (
          now.mode === 'draw' ||
          now.constraintTool ||
          now.dragSession ||
          useTextSession.getState().active ||
          directTextDragRef.current ||
          pressRef.current?.sketchEntity ||
          anyToolRunning()
        ) {
          return;
        }
        // No tool is running on this path, so a row click is the selection itself.
        stackPressRef.current = null;
        openFaceStack(stackEvent);
        if (isTouchHold && faceStackRef.current) {
          // Block the browser's ~500ms native contextmenu so both menus never stack;
          // if the user keeps holding still for 1 more second, replace Select Faces with the right-click menu.
          suppressTouchContextUntilRef.current = performance.now() + 1500;
          touchContextTimerRef.current = setTimeout(() => {
            touchContextTimerRef.current = null;
            if (!faceStackRef.current || activeTouchesRef.current.size !== 1) return;
            closeFaceStack(false);
            openContextAtRef.current?.({ clientX: stackEvent.clientX, clientY: stackEvent.clientY });
          }, 1000);
        }
      }, FACE_STACK_HOLD_MS);
    }

    if (!useExtrudeStore.getState().active && !useFilletStore.getState().active && !usePluginToolStore.getState().active && !useSketchPatternPathStore.getState().active && !useMoveStore.getState().active && !useMeasureStore.getState().active && !useTextSession.getState().active) {
      if (
        sketchNow.mode !== 'draw' &&
        sketchNow.mode !== 'pick-plane' &&
        !sketchNow.constraintTool &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        rendererRef.current
      ) {
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        const cancelFaceStackTimer = () => {
          if (stackTimerRef.current) {
            clearTimeout(stackTimerRef.current);
            stackTimerRef.current = null;
          }
        };
        if (beginCircularCenterDrag(toolPointer(e), gestureHost(raycaster, e.currentTarget))) {
          cancelFaceStackTimer();
          pressRef.current = {
            x: e.clientX,
            y: e.clientY,
            shift: e.shiftKey,
            ctrl: e.ctrlKey,
            meta: e.metaKey,
            moved: false,
            orbit: false,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
        const entityPress = () => {
          cancelFaceStackTimer();
          pressRef.current = {
            x: e.clientX,
            y: e.clientY,
            shift: e.shiftKey,
            ctrl: e.ctrlKey,
            meta: e.metaKey,
            moved: false,
            orbit: false,
            sketchEntity: true,
          };
          if (e.pointerType !== 'touch') e.currentTarget.setPointerCapture(e.pointerId);
        };
        const splineHandleHit = hitSplineHandle(localX, localY);
        if (splineHandleHit) {
          entityPress();
          useSketchStore.getState().setSplineHandleDragging(true);
          splineHandleDragRef.current = {
            sketchId: splineHandleHit.sketchId,
            splineId: splineHandleHit.splineId,
            index: splineHandleHit.index,
            end: splineHandleHit.end,
            plane: splineHandleHit.plane,
            placement: splineHandleHit.placement,
            centerUv: splineHandleHit.centerUv,
            baseDocument: useDocumentStore.getState().document,
            hasMoved: false,
            lastTangent: null,
          };
          e.currentTarget.style.cursor = 'grabbing';
          return;
        }
        // A mark or its link is the offset constraint, not the line underneath it.
        const offsetHit = offsetHitIfIdle(localX, localY);
        if (offsetHit) {
          entityPress();
          return;
        }
        const ptHit = hitSketchPoint(localX, localY);
        if (ptHit) {
          sketchNow.startDragEntity(ptHit.sketchId, ptHit.pointId, ptHit.uv);
          entityPress();
          return;
        }
        const curve = pickStroke(localX, localY, STROKE_PICK_PX);
        if (curve && curve.kind === 'line') {
          const sk = sketchById(document, curve.sketchId);
          const worldPt = sk ? rayPointOnPlane(raycaster, sk.plane, sk.placement) : null;
          if (sk && worldPt) {
            const startUv = toPlaneUv(worldPt, sk.plane, sk.placement);
            const hitText = sk.texts?.find((t) => t.id === curve.lineId);
            if (hitText) {
              directTextDragRef.current = {
                sketchId: sk.id,
                plane: sk.plane,
                placement: sk.placement,
                startText: hitText,
                startUv,
                startClientX: e.clientX,
                startClientY: e.clientY,
                moved: false,
              };
              entityPress();
              return;
            }
            sketchNow.startDragEntity(curve.sketchId, curve.lineId, startUv);
          }
          entityPress();
          return;
        }
        // Allow grabbing inside any visible SketchText's bounding box (in sketch mode OR outside sketch mode!)
        const candidateSketches =
          sketchNow.mode === 'sketch' && sketchNow.sketchId
            ? [sketchById(document, sketchNow.sketchId)].filter((s): s is NonNullable<typeof s> => Boolean(s))
            : document.features
                .filter((f) => f.type === 'sketch' && f.visible !== false && !f.suppressed)
                .map((f) => readSketch(f))
                .filter((s): s is NonNullable<typeof s> => Boolean(s && s.texts && s.texts.length > 0));
        for (const sk of candidateSketches) {
          if (!sk.texts || sk.texts.length === 0) continue;
          const worldPt = rayPointOnPlane(raycaster, sk.plane, sk.placement);
          if (!worldPt) continue;
          const uv = toPlaneUv(worldPt, sk.plane, sk.placement);
          const hitText = sk.texts.find(
            (t) =>
              uv[0] >= t.bbox.min[0] - 0.5 &&
              uv[0] <= t.bbox.max[0] + 0.5 &&
              uv[1] >= t.bbox.min[1] - 0.5 &&
              uv[1] <= t.bbox.max[1] + 0.5,
          );
          if (hitText) {
            directTextDragRef.current = {
              sketchId: sk.id,
              plane: sk.plane,
              placement: sk.placement,
              startText: hitText,
              startUv: uv,
              startClientX: e.clientX,
              startClientY: e.clientY,
              moved: false,
            };
            entityPress();
            return;
          }
        }
      }
      // Idle finger: drag pans, long-press then drag marquees, tap selects.
      // A pen or a mouse, a finger on a sketch entity, and a finger with a tool
      // active keep the click-drag path.
      if (
        !useSketchStore.getState().dragSession &&
        fingerNavigates({
          pointerType: e.pointerType,
          sketchMode: sketchNow.mode,
          constraintTool: !!sketchNow.constraintTool,
          toolRunning: anyToolRunning(),
        })
      ) {
        if (fingerTimerRef.current) clearTimeout(fingerTimerRef.current);
        const gesture: FingerGesture = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          t: performance.now(),
          mode: 'pending',
        };
        touchGestureRef.current = gesture;
        fingerTimerRef.current = setTimeout(() => {
          fingerTimerRef.current = null;
          const current = touchGestureRef.current;
          if (!current || current.mode !== 'pending' || current.id !== gesture.id) return;
          if (faceStackRef.current) return;
          if (Math.hypot(current.lastX - current.x, current.lastY - current.y) <= FINGER_PAN_SLOP_PX) {
            current.mode = 'marquee';
          }
        }, FINGER_LONG_PRESS_MS);
      }
      pressRef.current = {
        x: e.clientX,
        y: e.clientY,
        shift: e.shiftKey,
        ctrl: e.ctrlKey,
        meta: e.metaKey,
        moved: false,
        orbit: false,
      };
      // A finger is not captured here. Capturing the first touch cancels the second
      // when the pinch moves quickly. Mouse and pen still capture for marquee.
      if (e.pointerType !== 'touch') e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    const skPatPathObj =
      useSketchPatternPathStore.getState().active &&
      useSketchPatternPathStore.getState().pick === 'objects';
    const pluginBodiesObj =
      usePluginToolStore.getState().active &&
      usePluginToolStore.getState().pickMode?.kind === 'bodies';
    if (skPatPathObj || pluginBodiesObj) {
      pressRef.current = {
        x: e.clientX,
        y: e.clientY,
        shift: e.shiftKey,
        ctrl: e.ctrlKey,
        meta: e.metaKey,
        moved: false,
        orbit: false,
      };
      if (e.pointerType !== 'touch') e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
  };

  const _boxCorner = new THREE.Vector3();
  const curveBoxNearScreenPoint = (
    box: THREE.Box3,
    camera: THREE.Camera,
    width: number,
    height: number,
    x: number,
    y: number,
    pad: number,
  ): boolean => {
    if (box.isEmpty()) return false;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let allBehind = true;
    let anyClipped = false;
    const { min, max } = box;
    for (let ix = 0; ix < 2; ix += 1) {
      const cx = ix === 0 ? min.x : max.x;
      for (let iy = 0; iy < 2; iy += 1) {
        const cy = iy === 0 ? min.y : max.y;
        for (let iz = 0; iz < 2; iz += 1) {
          _boxCorner.set(cx, cy, iz === 0 ? min.z : max.z).project(camera);
          if (_boxCorner.z <= 1) allBehind = false;
          if (_boxCorner.z > 1 || _boxCorner.z < -1) {
            anyClipped = true;
            continue;
          }
          const sx = (_boxCorner.x * 0.5 + 0.5) * width;
          const sy = (-_boxCorner.y * 0.5 + 0.5) * height;
          if (sx < minX) minX = sx;
          if (sx > maxX) maxX = sx;
          if (sy < minY) minY = sy;
          if (sy > maxY) maxY = sy;
        }
      }
    }
    if (allBehind) return false;
    if (anyClipped) return true;
    return x >= minX - pad && x <= maxX + pad && y >= minY - pad && y <= maxY + pad;
  };

  const overFaceInfo = (
    ray: THREE.Ray,
    hit: THREE.Intersection | undefined,
  ): {
    ray: THREE.Ray;
    centerFaceDistance: number | null;
    centerFacePoint: THREE.Vector3 | null;
    centerFaceNormal: THREE.Vector3 | null;
  } => {
    if (!hit) {
      return { ray, centerFaceDistance: null, centerFacePoint: null, centerFaceNormal: null };
    }
    let normal: THREE.Vector3 | null = null;
    if (hit.face) {
      normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
      if (normal.dot(ray.direction) > 0) normal.negate();
    }
    return {
      ray,
      centerFaceDistance: hit.distance,
      centerFacePoint: hit.point,
      centerFaceNormal: normal,
    };
  };

  const screenStrokesAt = (
    x?: number,
    y?: number,
    maxDist?: number,
    filterKind?: 'line' | 'edge',
    overFace?: {
      ray: THREE.Ray;
      centerFaceDistance: number | null;
      centerFacePoint?: THREE.Vector3 | null;
      centerFaceNormal?: THREE.Vector3 | null;
    },
    through = false,
    visibilitySlack = 0.15,
  ) => {
    if (!cameraController || !rendererRef.current) return [];
    const rect = rendererRef.current.domElement.getBoundingClientRect();
    const camera = cameraController.camera;
    const sketchStateNow = useSketchStore.getState();
    const activeSketchNow = sketchStateNow.sketchId;
    const constraintTargetId = sketchStateNow.constraintTool
      ? (sketchStateNow.constraintSketchId ?? sketchStateNow.sketchId)
      : null;
    const sketchEdgeTargetId =
      constraintTargetId ??
      ((sketchStateNow.mode === 'draw' &&
        (sketchStateNow.tool === 'mirror' ||
          sketchStateNow.tool === 'patternRect' ||
          sketchStateNow.tool === 'patternCirc'))
        ? sketchStateNow.sketchId
        : useSketchPatternPathStore.getState().active
          ? useSketchPatternPathStore.getState().sketchId
          : null);
    const constraintTargetSk = constraintTargetId ? sketchById(document, constraintTargetId) : null;
    const edgePlaneSk = sketchEdgeTargetId ? sketchById(document, sketchEdgeTargetId) : null;
    const edgePlaneFrame = edgePlaneSk
      ? frameVectors(edgePlaneSk.plane, edgePlaneSk.placement)
      : null;
    const out: { item: CurveRef; points: { x: number; y: number }[] }[] = [];
    const cullPoint = x !== undefined && y !== undefined && maxDist !== undefined;
    for (const curve of curvesRef.current) {
      if (filterKind && curve.item.kind !== filterKind) continue;
      if (constraintTargetSk && curve.item.kind === 'line' && curve.item.sketchId !== constraintTargetSk.id) {
        continue;
      }
      if (edgePlaneFrame && curve.item.kind === 'edge' && !isWorldCurveOnPlane(curve.points, edgePlaneFrame)) {
        continue;
      }
      if (
        cullPoint &&
        !curveBoxNearScreenPoint(curve.box, camera, rect.width, rect.height, x, y, maxDist)
      ) {
        continue;
      }
      const points: { x: number; y: number }[] = [];
      let behind = false;
      for (const point of curve.points) {
        const screen = toScreen(point, camera, rect.width, rect.height);
        if (screen.behind) {
          behind = true;
          break;
        }
        points.push(screen);
      }
      if (behind || points.length < 2) continue;
      if (cullPoint) {
        const hit = nearestStrokeHit(x, y, [{ item: curve.item, points }], maxDist);
        if (!hit || hit.seg + 1 >= curve.points.length) continue;
        // Check visibility at the exact point under the cursor, not anywhere on the edge:
        // an edge with one visible corner used to pass curveVisible along its buried half.
        const a = curve.points[hit.seg];
        const b = curve.points[hit.seg + 1];
        const worldPt = new THREE.Vector3().lerpVectors(a, b, hit.t);
        const isEditingThisSketch =
          curve.item.kind === 'line' && activeSketchNow && curve.item.sketchId === activeSketchNow;
        if (
          !through &&
          !isEditingThisSketch &&
          !pointVisible(worldPt, camera, solidGroupRef.current, clipPlanesRef.current, visibilitySlack)
        ) {
          continue;
        }
        if (
          overFace &&
          !through &&
          curve.item.kind === 'edge' &&
          !edgeAllowedOverFace({
            edgeWorld: worldPt,
            edgeDistPx: hit.dist,
            cursorRay: overFace.ray,
            centerFaceDistance: overFace.centerFaceDistance,
            centerFacePoint: overFace.centerFacePoint,
            centerFaceNormal: overFace.centerFaceNormal,
          })
        ) {
          continue;
        }
      } else {
        const isEditingThisSketch =
          curve.item.kind === 'line' && activeSketchNow && curve.item.sketchId === activeSketchNow;
        if (
          !through &&
          !isEditingThisSketch &&
          !curveVisible(curve.points, camera, solidGroupRef.current, clipPlanesRef.current)
        ) {
          continue;
        }
      }
      out.push({ item: curve.item, points });
    }
    return out;
  };

  const screenStrokes = () => screenStrokesAt();

  const pickStroke = (
    x: number,
    y: number,
    maxDist = STROKE_PICK_PX,
    overFace?: {
      ray: THREE.Ray;
      centerFaceDistance: number | null;
      centerFacePoint?: THREE.Vector3 | null;
      centerFaceNormal?: THREE.Vector3 | null;
    },
    through = false,
  ) => {
    const strokes = screenStrokesAt(x, y, maxDist, undefined, overFace, through);
    const sketchHit = nearestStroke(
      x,
      y,
      strokes.filter((s) => s.item.kind === 'line'),
      maxDist,
    );
    return sketchHit ?? nearestStroke(x, y, strokes, maxDist);
  };

  const edgeSignature = (bodyId: string, edgeName: string) =>
    displaySolidsRef.current.find((solid) => solid.bodyId === bodyId)?.nameTable.edges.get(edgeName)?.signature;

  const rememberFace = (picked: PickedFace) => {
    useSelectionStore.getState().setFace(picked);
    if (onSelectFace) onSelectFace(picked.faceName);
  };

  /** Every face under the pointer, nearest first, kept open until the pointer lifts. */
  const openFaceStack = (event: { clientX: number; clientY: number; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    if (!kernelAcceptsModelEdits()) return;
    const raycaster = pointerRay(event);
    if (!raycaster || !rendererRef.current) return;
    const keyOf = (hit: THREE.Intersection) => {
      const data = hit.object.userData ?? {};
      const name = typeof data.faceName === 'string' ? data.faceName : '';
      const token = typeof data.pickToken === 'string' ? data.pickToken : '';
      return `${typeof data.bodyId === 'string' ? data.bodyId : ''}|${name || token}`;
    };
    const hits = raycaster
      .intersectObjects(solidGroupRef.current.children, true)
      .filter((hit) => solidFaceUserData(hit.object.userData));
    const faces = stackFaces(
      hits.map((hit) => ({
        distance: hit.distance,
        userData: hit.object.userData,
        normal: hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).toArray() : null,
      })),
    );
    if (faces.length === 0) return;
    const byKey = new Map<string, THREE.Intersection>();
    for (const hit of hits) byKey.set(keyOf(hit), hit);
    stackHitsRef.current = byKey;
    const rect = rendererRef.current.domElement.getBoundingClientRect();
    const next = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      faces,
      index: 0,
      additive: event.shiftKey || event.ctrlKey || event.metaKey || isTouchShiftActive(),
    };
    faceStackRef.current = next;
    setFaceStack(next);
  };

  /** Where the stack list sits, in canvas-local pixels. Drawing and hit tests share this. */
  const stackLayout = (stack: { x: number; y: number; faces?: readonly unknown[] }) => {
    const canvasW =
      rendererRef.current?.domElement.clientWidth ??
      (typeof window !== 'undefined' ? window.innerWidth : 1024);
    const canvasH =
      rendererRef.current?.domElement.clientHeight ??
      (typeof window !== 'undefined' ? window.innerHeight : 768);
    const faceCount = stack.faces?.length ?? faceStackRef.current?.faces.length ?? 1;
    const boxH = 8 + FACE_STACK_HEAD_H + faceCount * FACE_STACK_ROW_H;
    const pad = 8;

    let left = stack.x + 12;
    if (left + FACE_STACK_LIST_W > canvasW - pad) {
      left = stack.x - FACE_STACK_LIST_W - 12;
    }
    left = Math.max(pad, Math.min(canvasW - FACE_STACK_LIST_W - pad, left));

    let top = stack.y + 10;
    if (top + boxH > canvasH - pad) {
      top = stack.y - boxH - 10;
    }
    top = Math.max(pad, Math.min(canvasH - boxH - pad, top));

    const rowsTop = top + 4 + FACE_STACK_HEAD_H;
    const closeSize = 18;
    const closeLeft = left + FACE_STACK_LIST_W - closeSize - 4;
    const closeTop = top + 3;
    const menuWidth = 44;
    const menuHeight = 18;
    const menuLeft = closeLeft - menuWidth - 4;
    const menuTop = closeTop;
    return {
      left,
      top,
      rowsTop,
      closeSize,
      closeLeft,
      closeTop,
      menuWidth,
      menuHeight,
      menuLeft,
      menuTop,
    };
  };

  /** True when a canvas-local point is inside the close box. */
  const overStackClose = (stack: { x: number; y: number }, lx: number, ly: number): boolean => {
    const l = stackLayout(stack);
    return lx >= l.closeLeft && lx <= l.closeLeft + l.closeSize && ly >= l.closeTop && ly <= l.closeTop + l.closeSize;
  };

  /** True when a canvas-local point is inside the Menu trigger in the header. */
  const overStackMenu = (stack: { x: number; y: number }, lx: number, ly: number): boolean => {
    const l = stackLayout(stack);
    return (
      lx >= l.menuLeft - 2 &&
      lx <= l.menuLeft + l.menuWidth + 2 &&
      ly >= l.menuTop - 2 &&
      ly <= l.menuTop + l.menuHeight + 2
    );
  };

  /**
   * Run a tool click with every face but one hidden. The tool's own raycast then lands on
   * the face that was picked, so no tool has to know the stack exists.
   */
  const replayClickOnFace = (
    key: string | null,
    pointer: NonNullable<typeof withheldRef.current>['pointer'],
    el: HTMLDivElement,
    release = true,
  ) => {
    const raycaster = pointerRay(pointer);
    if (!raycaster) return;
    const host = gestureHost(raycaster, el);
    // The chosen face is taken from the hit that listed it, by identity. A kernel face
    // often has no name, so matching meshes by body+name picks the wrong ones.
    const keep = key ? (stackHitsRef.current?.get(key)?.object ?? null) : null;
    const restore = keepOnlyChild(solidGroupRef.current, keep);
    try {
      runToolPointer('pointerDown', pointer, host);
      if (release) runToolPointer('pointerUp', pointer, host);
    } finally {
      restore();
    }
  };

  const closeFaceStack = (commit: boolean) => {
    if (touchContextTimerRef.current) {
      clearTimeout(touchContextTimerRef.current);
      touchContextTimerRef.current = null;
    }
    const open = faceStackRef.current;
    faceStackRef.current = null;
    setFaceStack(null);
    setStackCloseHot(false);
    stackMenuHotRef.current = false;
    setStackMenuHot(false);
    stackPressRef.current = null;
    if (!commit || !open) {
      stackHitsRef.current = null;
      return;
    }
    const face = open.faces[open.index];
    const hit = face ? (stackHitsRef.current?.get(face.key) ?? null) : null;
    stackHitsRef.current = null;
    if (!hit) return;
    const picked = faceFromHit(hit);
    if (!picked) return;
    picked.outline = outlineOnFace(hit, picked.origin, picked.normal);
    useSelectionStore.getState().clickFace(picked, open.additive);
    if (onSelectFace) onSelectFace(picked.faceName);
  };

  const selectAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const raycaster = pointerRay(e);
    if (!raycaster || !cameraController || !rendererRef.current) return;
    const rect = rendererRef.current.domElement.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const sketch = useSketchStore.getState();
    if (useTouchShiftStore.getState().held) {
      useTouchShiftStore.getState().markUsedWhileHeld();
    }
    const additive = e.shiftKey || e.ctrlKey || e.metaKey || isTouchShiftActive();

    if (
      !useExtrudeStore.getState().active &&
      !useFilletStore.getState().active &&
      !usePluginToolStore.getState().active &&
      !useSketchPatternPathStore.getState().active &&
      !useMoveStore.getState().active &&
      !useMeasureStore.getState().active &&
      sketch.mode !== 'draw' &&
      sketch.mode !== 'pick-plane' &&
      !sketch.constraintTool
    ) {
      const ptHit = hitSketchPoint(localX, localY);
      if (ptHit) {
        const hitSk = sketchById(document, ptHit.sketchId);
        const hitEnt = hitSk?.entities[ptHit.pointId];
        if (hitEnt?.kind === 'point' && hitEnt.ownerId && hitSk?.entities[hitEnt.ownerId]?.kind === 'spline') {
          sketch.setSelectedSplinePoint({ sketchId: ptHit.sketchId, splineId: hitEnt.ownerId, pointId: ptHit.pointId });
          useSelectionStore.getState().clear();
          if (onSelectFace) onSelectFace(null);
          return;
        }
      }
    }
    if (sketch.selectedSplinePoint) {
      sketch.setSelectedSplinePoint(null);
    }

    const offsetHit = offsetHitIfIdle(localX, localY);
    if (offsetHit) {
      if (!additive) useSelectionStore.getState().clearRegions();
      useSelectionStore.getState().clickConstraint(offsetHit, additive);
      useSelectionStore.getState().hoverCurve(null);
      useSelectionStore.getState().hoverRegion(null);
      if (onSelectFace) onSelectFace(null);
      return;
    }

    const region = loopUnderPointer(raycaster, loops);
    const faceHits = intersectUnclipped(raycaster, solidGroupRef.current.children, clipPlanesRef.current, true);
    const faceHit = faceHits.find((hit) => solidFaceUserData(hit.object.userData));
    const stroke = pickStroke(localX, localY, STROKE_PICK_PX, overFaceInfo(raycaster.ray, faceHit));
    if (useAppearanceStore.getState().active && kernelAcceptsModelEdits()) {
      const pickRect = rendererRef.current.domElement.getBoundingClientRect();
      const appHit = stableFaceHit(
        cameraController.camera,
        e.clientX,
        e.clientY,
        pickRect,
        solidGroupRef.current.children,
        clipPlanesRef.current,
      );
      if (appHit) {
        const picked = faceFromHit(appHit);
        if (picked) {
          const appState = useAppearanceStore.getState();
          const solid = useKernelStore.getState().solids.find((s) => s.bodyId === picked.bodyId);
          let clickedKey = picked.faceName || picked.pickToken || '';
          if (solid) {
            const faceKeys = buildFaceKeyMap(solid);
            let matchedIdx = picked.pickToken
              ? solid.faces.findIndex((f) => f.pickToken === picked.pickToken)
              : -1;
            if (matchedIdx < 0 && picked.faceName) {
              matchedIdx = solid.faces.findIndex((f) => f.faceName === picked.faceName);
            }
            if (matchedIdx >= 0 && faceKeys[matchedIdx]) {
              clickedKey = faceKeys[matchedIdx];
            }
          }
          if (appState.pickingBody && appState.targetMode === 'body') {
            appState.toggleBodyInSelection(picked.bodyId, clickedKey ?? undefined);
          } else if (appState.targetMode === 'face' && clickedKey) {
            const expandedKeys = solid
              ? expandFaceSelection(
                  solid,
                  clickedKey,
                  appState.faceSelectMode,
                  appState.angleThresholdDeg,
                  0.005,
                  appState.angleMaxHops,
                )
              : [clickedKey];
            appState.selectHit(picked.bodyId, expandedKeys, additive);
          } else {
            appState.selectHit(picked.bodyId, clickedKey ? [clickedKey] : undefined, additive);
          }
        }
      }
      return;
    }

    const preferLoop = sketch.mode === 'sketch';
    const faceCloser = !!faceHit && !!region && faceHit.distance + 0.5 < region.dist;
    const target =
      !useExtrudeStore.getState().active && stroke?.kind === 'line'
        ? ({ kind: 'stroke', stroke } as const)
        : pickProfileTarget({ region, stroke, faceCloser, preferLoop });
    if (target?.kind === 'region') {
      if (!additive) {
        useSelectionStore.getState().clearCurves();
        useSelectionStore.getState().selectFeature(null);
      }
      if (target.loop.key.startsWith('text:')) {
        const parts = target.loop.key.split(':');
        const prefix = parts.length >= 3 ? `text:${parts[1]}:${parts[2]}:` : target.loop.key;
        const groupKeys = loops.filter((l) => l.key.startsWith(prefix)).map((l) => l.key);
        if (additive) {
          const existing = regionKeysOf(useSelectionStore.getState().items);
          const allSelected = groupKeys.every((k) => existing.includes(k));
          const next = allSelected
            ? existing.filter((k) => !groupKeys.includes(k))
            : [...new Set([...existing, ...groupKeys])];
          useSelectionStore.getState().setRegions(next);
        } else {
          useSelectionStore.getState().setRegions(groupKeys);
        }
      } else {
        useSelectionStore.getState().clickRegion(target.loop.key, additive);
      }
      useQuickActionsStore.getState().show(e.clientX, e.clientY, 'region');
      return;
    }
    if (target?.kind === 'stroke' && (kernelAcceptsModelEdits() || target.stroke.kind !== 'edge')) {
      const curveHit = target.stroke;
      const signature = curveHit.kind === 'edge' ? edgeSignature(curveHit.bodyId, curveHit.edgeName) : undefined;
      let pick: [number, number, number] | undefined;
      if (curveHit.kind === 'edge') {
        const world = curvesRef.current.find(
          (curve) =>
            curve.item.kind === 'edge' &&
            curve.item.bodyId === curveHit.bodyId &&
            curve.item.edgeName === curveHit.edgeName,
        );
        if (world && world.points.length >= 2) {
          const screenPts = world.points.map((p) => toScreen(p, cameraController.camera, rect.width, rect.height));
          const hit = nearestStrokeHit(localX, localY, [{ item: true, points: screenPts }], STROKE_PICK_PX * 4);
          if (hit && hit.seg + 1 < world.points.length) {
            const a = world.points[hit.seg];
            const b = world.points[hit.seg + 1];
            pick = [
              a.x + (b.x - a.x) * hit.t,
              a.y + (b.y - a.y) * hit.t,
              a.z + (b.z - a.z) * hit.t,
            ];
          }
        }
      }
      useSelectionStore.getState().clickCurve(curveHit, additive, signature, pick);
      if (!additive) {
        useSelectionStore.getState().setFace(null);
        if (onSelectFace) onSelectFace(null);
        useSelectionStore.getState().clearRegions();
        useSelectionStore.getState().selectFeature(null);
      }
      useQuickActionsStore
        .getState()
        .show(e.clientX, e.clientY, curveHit.kind === 'edge' ? 'edge' : 'sketchLine');
      return;
    }
    const pickRect = rendererRef.current.domElement.getBoundingClientRect();
    const topHit = stableFaceHit(
      cameraController.camera,
      e.clientX,
      e.clientY,
      pickRect,
      solidGroupRef.current.children,
      clipPlanesRef.current,
    );
    if (topHit && kernelAcceptsModelEdits()) {
      const picked = faceFromHit(topHit);
      if (picked) {
        picked.outline = outlineOnFace(topHit, picked.origin, picked.normal);
        // Shift or Ctrl keeps the faces already picked, so a run of them can be
        // chosen in one go; a plain click still replaces the pick.
        useSelectionStore.getState().clickFace(picked, additive);
        const stillPicked = useSelectionStore
          .getState()
          .items.some(
            (item) =>
              item.kind === 'topo' &&
              item.ref.body === picked.bodyId &&
              item.ref.name === picked.faceName,
          );
        if (onSelectFace) {
          onSelectFace(stillPicked ? picked.faceName : null);
        }
        if (!additive) {
          useSelectionStore.getState().clearRegions();
          useSelectionStore.getState().clearCurves();
          useSelectionStore.getState().selectFeature(null);
        }
        if (stillPicked) {
          useQuickActionsStore.getState().show(e.clientX, e.clientY, 'face');
        } else if (pickedFacesOf(useSelectionStore.getState().items).length === 0) {
          useQuickActionsStore.getState().hide();
        }
      }
      return;
    }
    const cpHits = raycaster.intersectObjects(constructionPlanesGroupRef.current.children, true);
    const cpId = cpHits.find((h) => h.object.userData?.constructionPlaneId)?.object.userData
      ?.constructionPlaneId as string | undefined;
    if (cpId) {
      useSelectionStore.getState().clear();
      useSelectionStore.getState().selectFeature(cpId);
      useQuickActionsStore.getState().hide();
      if (onSelectFace) onSelectFace(null);
      return;
    }
    useSelectionStore.getState().clear();
    const docNow = useDocumentStore.getState().document;
    const isBrandNewBlank =
      docNow.features.length === 0 &&
      Object.keys(docNow.bodies).length === 0 &&
      useSketchStore.getState().mode === 'idle' &&
      !toolSessionActive();
    if (isBrandNewBlank) {
      if (useQuickActionsStore.getState().anchor?.kind === 'blank') {
        useQuickActionsStore.getState().hide();
      } else {
        useQuickActionsStore.getState().show(e.clientX, e.clientY, 'blank');
      }
    } else {
      useQuickActionsStore.getState().hide();
    }
    if (onSelectFace) onSelectFace(null);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.type === 'pointercancel') {
      cancelTouchDrawDrag();
    }
    if (e.button === 2) {
      rightDragGuard.current.onUp(e.clientX, e.clientY);
    }
    if (e.pointerType === 'pen') penPointersRef.current.delete(e.pointerId);
    const el = e.target as Element | null;
    if (el?.closest?.('#viewcube-nav-overlay') || el?.closest?.('[role="menu"]')) {
      if (e.pointerType === 'touch') {
        activeTouchesRef.current.delete(e.pointerId);
        if (activeTouchesRef.current.size === 0) {
          multiTouchRef.current = false;
          touchGestureRef.current = null;
        }
      }
      return;
    }
    if (e.pointerType === 'touch') {
      const tracked = activeTouchesRef.current.has(e.pointerId);
      activeTouchesRef.current.delete(e.pointerId);
      // A palm, or a finger the pen cancelled, must not select or finish a tool drag.
      if (!tracked) {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        return;
      }
      if (!replayingAimRef.current && touchAimRef.current?.pointerId === e.pointerId) {
        const aim = touchAimRef.current;
        touchAimRef.current = null;
        useTouchShiftStore.getState().setCrosshair(null);
        suppressTouchContextUntilRef.current = performance.now() + 800;
        if (e.type !== 'pointercancel') {
          commitTouchAimRef.current?.(aim);
        }
        return;
      }
    }
    if (multiTouchRef.current) {
      if (activeTouchesRef.current.size === 0) {
        multiTouchRef.current = false;
        touchGestureRef.current = null;
        if (fingerTimerRef.current) {
          clearTimeout(fingerTimerRef.current);
          fingerTimerRef.current = null;
        }
        pressRef.current = null;
        withheldRef.current = null;
        setMarquee(null);
        lassoRef.current = null;
        setLasso(null);
        if (cameraController) {
          const raycaster = pointerRay(e) ?? new THREE.Raycaster();
          runToolPointer('pointerUp', toolPointer(e), gestureHost(raycaster, e.currentTarget));
        }
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      }
      return;
    }
    if (touchGestureRef.current?.id === e.pointerId) {
      touchGestureRef.current = null;
      if (fingerTimerRef.current) {
        clearTimeout(fingerTimerRef.current);
        fingerTimerRef.current = null;
      }
    }
    if (stackTimerRef.current) {
      clearTimeout(stackTimerRef.current);
      stackTimerRef.current = null;
    }
    if (touchContextTimerRef.current) {
      clearTimeout(touchContextTimerRef.current);
      touchContextTimerRef.current = null;
    }
    const swipeEnded = swipeSelectRef.current;
    if (swipeEnded && swipeEnded.pointerId === e.pointerId) {
      swipeSelectRef.current = null;
      setSwipeTrail(null);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      if (!swipeEnded.active && cameraController) {
        // Released without dragging -> replay as a normal edge/face/vertex click for Fillet/Chamfer.
        const ray = pointerRay({ clientX: swipeEnded.clickPointer.clientX, clientY: swipeEnded.clickPointer.clientY } as React.PointerEvent<HTMLDivElement>);
        if (ray) {
          runToolPointer('pointerDown', swipeEnded.clickPointer, gestureHost(ray, swipeEnded.clickEl));
          runToolPointer('pointerUp', toolPointer(e), gestureHost(ray, swipeEnded.clickEl));
        }
      }
      return;
    }
    const withheld = withheldRef.current;
    if (withheld) {
      withheldRef.current = null;
      if (faceStackRef.current) {
        // The stack stays up, so the tool gets its click when a row is picked.
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        return;
      }
      // No stack: this was an ordinary click, so the tool gets it now, on release.
      if (e.type !== 'pointercancel') {
        replayClickOnFace(null, withheld.pointer, withheld.el);
      }
      pressRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      return;
    }
    if (pendingStackMenuRef.current) {
      const pending = pendingStackMenuRef.current;
      pendingStackMenuRef.current = null;
      e.preventDefault();
      pressRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      closeFaceStack(false);
      suppressSolidMenuClickUntilRef.current = performance.now() + 350;
      window.setTimeout(() => {
        openContextAtRef.current?.({ clientX: pending.x, clientY: pending.y });
      }, 30);
      return;
    }
    if (faceStackRef.current) {
      const openStack = faceStackRef.current;
      if (rendererRef.current) {
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        const lx = e.clientX - rect.left;
        const ly = e.clientY - rect.top;
        if (overStackMenu(openStack, lx, ly) || stackMenuHotRef.current) {
          const cx = rect.left + openStack.x;
          const cy = rect.top + openStack.y;
          e.preventDefault();
          pressRef.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
          closeFaceStack(false);
          suppressSolidMenuClickUntilRef.current = performance.now() + 350;
          window.setTimeout(() => {
            openContextAtRef.current?.({ clientX: cx, clientY: cy });
          }, 30);
          return;
        }
        if (overStackClose(openStack, lx, ly)) {
          pressRef.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
          closeFaceStack(false);
          return;
        }
      }
      // The stack stays up after the hold. The click that picks a row comes next, and
      // Escape, a click off the list, or the close box put it away.
      pressRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      return;
    }
    if (cameraController) {
      const upRay = pointerRay(e) ?? new THREE.Raycaster();
      if (runToolPointer('preemptPointerUp', toolPointer(e), gestureHost(upRay, e.currentTarget, e))) {
        setMarquee(null);
        lassoRef.current = null;
        setLasso(null);
        pressRef.current = null;
        return;
      }
    }
    const directText = directTextDragRef.current;
    if (directText) {
      directTextDragRef.current = null;
      const live = useTextSession.getState().liveText;
      if (directText.moved && live && live.id === directText.startText.id) {
        if (useTextSession.getState().active) {
          useTextSession.setState({ liveText: null });
        } else {
          useTextSession.setState({ liveText: null, sketchId: null });
        }
        useDocumentStore.getState().dispatch({
          type: 'sketch.updateText',
          version: 1,
          params: {
            sketch: directText.sketchId,
            textId: directText.startText.id,
            patch: {
              origin: live.origin,
              contours: live.contours,
              bbox: live.bbox,
            },
          },
          meta: { source: 'ui', label: 'Move Sketch Text' },
        });
        pressRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (e.currentTarget.style.cursor === 'grabbing') e.currentTarget.style.cursor = '';
        return;
      }
      if (live && !useTextSession.getState().active) {
        useTextSession.setState({ liveText: null, sketchId: null });
      }
    }
    const splineHandleDrag = splineHandleDragRef.current;
    if (splineHandleDrag) {
      splineHandleDragRef.current = null;
      pressRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      if (e.currentTarget.style.cursor === 'grabbing' || e.currentTarget.style.cursor === 'grab') {
        e.currentTarget.style.cursor = '';
      }
      if (splineHandleDrag.hasMoved && splineHandleDrag.lastTangent) {
        useDocumentStore.setState({ document: splineHandleDrag.baseDocument });
        useDocumentStore.getState().dispatch({
          type: 'sketch.setSplineHandle',
          version: 1,
          params: {
            sketch: splineHandleDrag.sketchId,
            splineId: splineHandleDrag.splineId,
            index: splineHandleDrag.index,
            tangent: splineHandleDrag.lastTangent,
          },
        });
      }
      useSketchStore.getState().setSplineHandleDragging(false);
      return;
    }
    const dragSession = useSketchStore.getState().dragSession;
    if (dragSession) {
      if (dragSession.hasMoved) {
        useSketchStore.getState().commitDragEntity();
        pressRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (e.currentTarget.style.cursor === 'grabbing') e.currentTarget.style.cursor = '';
        return;
      }
      useSketchStore.getState().cancelDragEntity();
    }
    if (cameraController) {
      const raycaster = pointerRay(e) ?? new THREE.Raycaster();
      runToolPointer('pointerUp', toolPointer(e), gestureHost(raycaster, e.currentTarget));
    }
    const press = pressRef.current;
    pressRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setMarquee(null);
    const activeLasso = lassoRef.current;
    lassoRef.current = null;
    setLasso(null);
    if (!press) return;
    const pressTravel = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    const modifierClick = (press.shift || press.ctrl || press.meta) && pressTravel <= MODIFIER_CLICK_SLOP_PX;
    const mirrorOwnsPointer =
      (useSketchStore.getState().mode === 'draw' && useSketchStore.getState().tool === 'mirror') ||
      useSketchPatternPathStore.getState().active;
    if (press.orbit && !modifierClick) return;
    if (modifierClick) {
      if (!mirrorOwnsPointer) selectAt(e);
      return;
    }
    if (press.moved && rendererRef.current) {
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const useFreeform = Boolean(activeLasso && activeLasso.length >= 3);
      const lassoPoly = useFreeform ? activeLasso! : null;
      const lassoCrossing = lassoPoly ? lassoIsCrossing(lassoPoly) : false;
      const box = lassoPoly
        ? (() => {
            let minX = Infinity;
            let maxX = -Infinity;
            let minY = Infinity;
            let maxY = -Infinity;
            for (const p of lassoPoly) {
              if (p.x < minX) minX = p.x;
              if (p.x > maxX) maxX = p.x;
              if (p.y < minY) minY = p.y;
              if (p.y > maxY) maxY = p.y;
            }
            return {
              x0: lassoCrossing ? maxX : minX,
              y0: minY,
              x1: lassoCrossing ? minX : maxX,
              y1: maxY,
            };
          })()
        : {
            x0: press.x - rect.left,
            y0: press.y - rect.top,
            x1: e.clientX - rect.left,
            y1: e.clientY - rect.top,
          };
      const pressSnap = { ...press };
      window.requestAnimationFrame(() => {
        const hits = screenStrokes()
          .filter((stroke) =>
            lassoPoly
              ? strokeInLasso(stroke.points, lassoPoly, lassoCrossing)
              : strokeInMarquee(stroke.points, box),
          )
          .map((stroke) => stroke.item);
        // A marquee over a solid selects the solid itself, not only its edges.
        const bodyHits: string[] = [];
        const camera = cameraController?.camera ?? null;
        const boxMinX = Math.min(box.x0, box.x1);
        const boxMaxX = Math.max(box.x0, box.x1);
        const boxMinY = Math.min(box.y0, box.y1);
        const boxMaxY = Math.max(box.y0, box.y1);
        const boxCrossing = box.x1 < box.x0;
        const acceptModel = kernelAcceptsModelEdits();
        if (acceptModel && camera) {
          for (const solid of displaySolidsRef.current) {
            if (document.bodies[solid.bodyId]?.visible === false) continue;
            const bounds = boundsOfSolids([solid]);
            if (!bounds) continue;
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const x of [bounds.min[0], bounds.max[0]]) {
              for (const y of [bounds.min[1], bounds.max[1]]) {
                for (const z of [bounds.min[2], bounds.max[2]]) {
                  const screen = toScreen(new THREE.Vector3(x, y, z), camera, rect.width, rect.height);
                  if (screen.behind) continue;
                  minX = Math.min(minX, screen.x);
                  maxX = Math.max(maxX, screen.x);
                  minY = Math.min(minY, screen.y);
                  maxY = Math.max(maxY, screen.y);
                }
              }
            }
            if (!Number.isFinite(minX)) continue;
            const bodyHit = lassoPoly
              ? screenBoxInLasso(minX, minY, maxX, maxY, lassoPoly, lassoCrossing)
              : boxCrossing
                ? maxX >= boxMinX && minX <= boxMaxX && maxY >= boxMinY && minY <= boxMaxY
                : minX >= boxMinX && maxX <= boxMaxX && minY >= boxMinY && maxY <= boxMaxY;
            if (bodyHit) {
              bodyHits.push(solid.bodyId);
            }
          }
        }
        const bodyAdditive = pressSnap.ctrl || pressSnap.meta || pressSnap.shift;
        const sketchNow = useSketchStore.getState();
        if (sketchNow.mode === 'draw' && sketchNow.tool === 'sketchMove' && sketchNow.sketchId) {
          const ids = hits.flatMap((item) =>
            item.kind === 'line' && item.sketchId === sketchNow.sketchId ? [item.lineId] : [],
          );
          sketchNow.setSketchMoveIds(ids, pressSnap.ctrl || pressSnap.meta);
          return;
        }
        if (sketchNow.mode === 'draw' && sketchNow.tool === 'patternRect' && sketchNow.sketchId) {
          if (sketchNow.patternMode === 'distance' || sketchNow.patternPick === 'objects') {
            const ids = hits.flatMap((item) =>
              item.kind === 'line' && item.sketchId === sketchNow.sketchId ? [item.lineId] : [],
            );
            sketchNow.setPatternObjectIds(ids, pressSnap.ctrl || pressSnap.meta);
          }
          return;
        }
        if (sketchNow.mode === 'draw' && sketchNow.tool === 'patternCirc' && sketchNow.sketchId) {
          if (sketchNow.patternCircPick === 'objects') {
            const ids = hits.flatMap((item) =>
              item.kind === 'line' && item.sketchId === sketchNow.sketchId ? [item.lineId] : [],
            );
            // Marquee/multi-select only updates the object set. Advance to center pick
            // via the bottom toolbox "Center Point" control, not on selection complete.
            applyPatternCircMarquee(ids, pressSnap.ctrl || pressSnap.meta);
          }
          return;
        }
        if (sketchNow.mode === 'draw' && sketchNow.tool === 'mirror' && sketchNow.sketchId) {
          if (sketchNow.mirrorPick === 'objects') {
            const ids = hits.flatMap((item) =>
              item.kind === 'line' && item.sketchId === sketchNow.sketchId ? [item.lineId] : [],
            );
            sketchNow.setMirrorObjectIds(ids, pressSnap.ctrl || pressSnap.meta || pressSnap.shift);
          }
          return;
        }
        const skPatPathNow = useSketchPatternPathStore.getState();
        if (skPatPathNow.active && skPatPathNow.sketchId) {
          if (skPatPathNow.pick === 'objects') {
            const ids = hits.flatMap((item) =>
              item.kind === 'line' && item.sketchId === skPatPathNow.sketchId ? [item.lineId] : [],
            );
            skPatPathNow.setObjectIds(ids, pressSnap.ctrl || pressSnap.meta || pressSnap.shift);
          }
          return;
        }
        const pluginNow = usePluginToolStore.getState();
        if (pluginNow.active && pluginNow.pickMode?.kind === 'bodies') {
          pluginNow.setBodies(pluginNow.pickMode.inputId, bodyHits, bodyAdditive);
          return;
        }
        if (acceptModel && bodyHits.length > 0) {
          useSelectionStore.getState().setBodies(bodyHits, bodyAdditive);
        } else if (acceptModel && !bodyAdditive) {
          useSelectionStore.getState().clearBodies();
        }
        const pickedHits = acceptModel ? hits : hits.filter((item) => item.kind !== 'edge');
        const ai = useAiStore.getState();
        const aiPicking = ai.open && ai.settings.picking;
        const curveAdditive = marqueeAdds(aiPicking, pressSnap.shift, pressSnap.ctrl, pressSnap.meta);
        useSelectionStore.getState().boxCurves(pickedHits, curveAdditive, (item) =>
          item.kind === 'edge' ? edgeSignature(item.bodyId, item.edgeName) : undefined,
        );
        if (!aiPicking || !curveAdditive) useSelectionStore.getState().setFace(null);
        if (aiPicking && cameraController && rendererRef.current) {
          const viewRect = rendererRef.current.domElement.getBoundingClientRect();
          const faces = facesInMarquee(
            box,
            cameraController.camera,
            viewRect.width,
            viewRect.height,
            solidGroupRef.current.children,
            clipPlanesRef.current,
          );
          for (const face of faces) useSelectionStore.getState().clickFace(face, true);
        }
        if (onSelectFace) onSelectFace(null);
        useSelectionStore.getState().clearRegions();
        useSelectionStore.getState().selectFeature(null);
      });
      return;
    }
    const sketchNow = useSketchStore.getState();
    if (
      useSketchPatternPathStore.getState().active ||
      (sketchNow.mode === 'draw' &&
        (sketchNow.tool === 'sketchMove' ||
          sketchNow.tool === 'patternRect' ||
          sketchNow.tool === 'patternCirc' ||
          sketchNow.tool === 'mirror'))
    )
      return;
    selectAt(e);
  };

  const openViewportContextAt = (pos: { clientX: number; clientY: number }) => {
    const raycaster = pointerRay(pos);
    if (!raycaster) {
      setSolidMenu(null);
      return;
    }
    closeFaceStack(false);
    const faceHit = intersectUnclipped(
      raycaster,
      solidGroupRef.current.children,
      clipPlanesRef.current,
      true,
    ).find((hit) => solidFaceUserData(hit.object.userData));
    const bodyId = (faceHit?.object.userData?.bodyId as string | undefined) ?? null;
    const faceName = faceHit?.object.userData?.faceName as string | undefined;
    const feature = bodyId && faceName ? featureForFace(faceName, document.features, displaySolids) : undefined;
    let sketchFace:
      | {
          origin: [number, number, number];
          normal: [number, number, number];
          outline: [number, number][][];
          host?: PickedFace['ref'];
        }
      | undefined;
    let planeFaces: { faces: PickedFace[]; initialFaces: PickedFace[] } | undefined;
    let menuFaceTarget: PickedFace | undefined;
    if (faceHit && useSketchStore.getState().mode !== 'draw') {
      const pickToken = faceHit.object.userData?.pickToken as string | undefined;
      const geomType = faceHit.object.userData?.geomType as string | undefined;
      const solid = displaySolids.find((s) => s.bodyId === bodyId);
      const faceMeshIdx = solid
        ? solid.faces.findIndex((f) => {
            const tf = f as { pickToken?: string; faceName?: string };
            return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
          })
        : -1;
      const faceMesh = solid && faceMeshIdx >= 0 ? solid.faces[faceMeshIdx] : undefined;
      const pickedTarget = faceFromHit(faceHit);
      if (pickedTarget) menuFaceTarget = pickedTarget;
      const planar =
        geomType === 'plane' ||
        (faceMesh ? isPlanarFace(faceMesh as Parameters<typeof isPlanarFace>[0]) : geomType === undefined);
      if (planar && pickedTarget) {
        const picked = pickedTarget;
          const planeOrigin = projectWorldOriginToPlane(picked.origin, picked.normal);
          sketchFace = {
            origin: planeOrigin,
            normal: picked.normal,
            outline: outlineOnFace(faceHit, planeOrigin, picked.normal),
            host: picked.ref,
          };
          if (solid && faceMeshIdx >= 0) {
            const keys = buildFaceKeyMap(solid);
            const startKey = keys[faceMeshIdx];
            if (startKey) {
              const matched = new Set(expandFaceSelection(solid, startKey, 'plane'));
              if (matched.size > 1) {
                const facesOnPlane: PickedFace[] = [];
                for (let i = 0; i < solid.faces.length; i += 1) {
                  if (!matched.has(keys[i])) continue;
                  const f = solid.faces[i];
                  const origin: [number, number, number] = f.signature?.centroid
                    ? [f.signature.centroid[0], f.signature.centroid[1], f.signature.centroid[2]]
                    : picked.origin;
                  const n = picked.normal;
                  const ref = topoFaceRef(
                    solid.bodyId,
                    f.faceName,
                    f.signature ?? signatureFromOrigin(origin),
                  );
                  facesOnPlane.push({
                    bodyId: solid.bodyId,
                    faceName: f.faceName,
                    ...(f.pickToken ? { pickToken: f.pickToken } : {}),
                    origin,
                    normal: [n[0], n[1], n[2]],
                    ref,
                  });
                }
                if (facesOnPlane.length > 1) {
                  planeFaces = {
                    faces: facesOnPlane,
                    initialFaces: pickedFacesOf(useSelectionStore.getState().items),
                  };
                }
              }
            }
          }
      }
    }
    // Detect selected sketch curves or a sketch curve directly under the right-click pointer
    let menuSketchCurves: { sketchId: string; lineId: string }[] = curvesOf(
      useSelectionStore.getState().items,
    )
      .filter((c): c is Extract<typeof c, { kind: 'line' }> => c.kind === 'line')
      .map((c) => ({ sketchId: c.sketchId, lineId: c.lineId }));
    if (rendererRef.current) {
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const lx = pos.clientX - rect.left;
      const ly = pos.clientY - rect.top;
      const strokes = screenStrokesAt(lx, ly, STROKE_PICK_PX, 'line');
      const hitCurve = nearestStroke(lx, ly, strokes, STROKE_PICK_PX);
      if (hitCurve && hitCurve.kind === 'line') {
        const alreadyInSel = menuSketchCurves.some(
          (c) => c.sketchId === hitCurve.sketchId && c.lineId === hitCurve.lineId,
        );
        if (!alreadyInSel) {
          menuSketchCurves = [{ sketchId: hitCurve.sketchId, lineId: hitCurve.lineId }];
        }
      }
    }
    // Detect a closed sketch loop under the right-click pointer that contains inner loops
    let loopSelection:
      | { outerKey: string; innerKeys: string[]; initialKeys: string[] }
      | undefined;
    if (loops.length > 0) {
      const hit = loopUnderPointer(raycaster, loops);
      if (hit) {
        const innerLoops = findInnerLoops(hit.loop, loops);
        if (innerLoops.length > 0) {
          loopSelection = {
            outerKey: hit.loop.key,
            innerKeys: innerLoops.map((l) => l.key),
            initialKeys: regionKeysOf(useSelectionStore.getState().items),
          };
        }
      }
    }
    // Right-clicking a face opens its menu without selecting/highlighting the entire feature on the body.
    setSolidMenu({
      bodyId,
      featureId: feature?.id ?? null,
      x: pos.clientX,
      y: pos.clientY,
      point: faceHit
        ? [faceHit.point.x, faceHit.point.y, faceHit.point.z]
        : null,
      ...(sketchFace ? { sketchFace } : {}),
      ...(menuFaceTarget ? { faceTarget: menuFaceTarget } : {}),
      ...(menuSketchCurves.length > 0 ? { sketchCurves: menuSketchCurves } : {}),
      ...(loopSelection ? { loopSelection } : {}),
      ...(planeFaces ? { planeFaces } : {}),
    });
  };
  openContextAtRef.current = openViewportContextAt;

  const onContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!kernelAcceptsModelEdits()) {
      setSolidMenu(null);
      return;
    }
    if ((e.target as Element | null)?.closest?.('[role="menu"]')) return;
    // Never pop up the right-click menu from a touch/pen long-press while a tool is active
    // or while Select Faces is open / upgrading from a touch hold (the 1s timer handles that cleanly).
    const isTouchOrPenContext =
      !rightDragGuard.current.hasActivePress() &&
      (activeTouchesRef.current.size > 0 ||
        penPointersRef.current.size > 0 ||
        e.button === 0);
    if (
      isTouchOrPenContext &&
      (anyToolRunning() ||
        faceStackRef.current ||
        touchAimRef.current ||
        isTouchShiftActive() ||
        performance.now() < suppressTouchContextUntilRef.current)
    ) {
      setSolidMenu(null);
      return;
    }
    if (rightDragGuard.current.consumeContextMenu(e.clientX, e.clientY, e.buttons)) {
      setSolidMenu(null);
      return;
    }
    // The chain was still open, or the capture listener just ended it. Either way
    // this click does not open the menu. A Mac two-finger click arrives here too.
    if (handleLineContextMenu(e, false)) {
      setSolidMenu(null);
      return;
    }
    openViewportContextAt({ clientX: e.clientX, clientY: e.clientY });
  };

  commitTouchAimRef.current = (aim) => {
    replayingAimRef.current = true;
    try {
      onPointerDown(makeAimEvent(aim.el, aim.target, aim.x, aim.y, 'down'));
      onPointerUp(makeAimEvent(aim.el, aim.target, aim.x, aim.y, 'up'));
    } finally {
      replayingAimRef.current = false;
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (rightDragGuard.current.onMove(e.clientX, e.clientY, e.buttons)) {
      setSolidMenu((prev) => (prev ? null : prev));
    }
    if (e.pointerType === 'touch' && penPointersRef.current.size > 0) return;
    if (e.pointerType === 'touch' && (activeTouchesRef.current.size >= 2 || multiTouchRef.current)) {
      touchGestureRef.current = null;
      touchAimRef.current = null;
      useTouchShiftStore.getState().setCrosshair(null);
      withheldRef.current = null;
      setHoveredFace(null);
      useSelectionStore.getState().hoverFaceBody(null);
      useSelectionStore.getState().hoverCurve(null);
      useSelectionStore.getState().hoverRegion(null);
      usePhysicsStore.getState().setHoveredBodyId(null);
      usePhysicsStore.getState().setHoveredFloorFace(null);
      if (fingerTimerRef.current) {
        clearTimeout(fingerTimerRef.current);
        fingerTimerRef.current = null;
      }
      setMarquee(null);
      const held = pressRef.current;
      if (held) held.orbit = true;
      return;
    }
    if (!replayingAimRef.current && touchAimRef.current?.pointerId === e.pointerId) {
      if (!isTouchShiftActive()) {
        const aim = touchAimRef.current;
        touchAimRef.current = null;
        useTouchShiftStore.getState().setCrosshair(null);
        commitTouchAimRef.current?.(aim);
        return;
      }
      const aimX = Math.max(8, e.clientX + TOUCH_SHIFT_AIM_OFFSET_X);
      const aimY = Math.max(8, e.clientY - TOUCH_SHIFT_AIM_OFFSET_Y);
      touchAimRef.current = {
        pointerId: e.pointerId,
        x: aimX,
        y: aimY,
        fingerX: e.clientX,
        fingerY: e.clientY,
        el: e.currentTarget,
        target: e.target,
      };
      replayingAimRef.current = true;
      try {
        onPointerMove(makeAimEvent(e.currentTarget, e.target, aimX, aimY, 'move'));
      } finally {
        replayingAimRef.current = false;
      }
      syncTouchCrosshairDisplay(aimX, aimY, e.clientX, e.clientY);
      return;
    }
    const finger = touchGestureRef.current;
    if (finger && finger.id === e.pointerId && !faceStackRef.current) {
      if (stackTimerRef.current && Math.hypot(e.clientX - finger.x, e.clientY - finger.y) > 8) {
        clearTimeout(stackTimerRef.current);
        stackTimerRef.current = null;
      }
      const stepped = stepFinger(finger, e.clientX, e.clientY, performance.now(), false);
      touchGestureRef.current = stepped.gesture;
      if (stepped.gesture.mode === 'pan' && cameraController) {
        cameraController.pan(stepped.panDx, stepped.panDy);
        withheldRef.current = null;
        setHoveredFace(null);
        useSelectionStore.getState().hoverFaceBody(null);
        usePhysicsStore.getState().setHoveredBodyId(null);
        usePhysicsStore.getState().setHoveredFloorFace(null);
        const held = pressRef.current;
        if (held) {
          held.orbit = true;
          held.moved = false;
        }
        e.preventDefault();
        return;
      }
      if (stepped.marquee && rendererRef.current) {
        const travel = Math.hypot(e.clientX - finger.x, e.clientY - finger.y);
        const held = pressRef.current;
        if (held && travel > 4) {
          held.moved = true;
          held.orbit = false;
        }
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        setMarquee(fingerMarquee(stepped.gesture, rect));
        e.preventDefault();
        return;
      }
      return;
    }
    const raycaster = pointerRay(e);
    if (!raycaster) return;

    const orbitingNow = cameraController?.isOrbiting() ?? false;

    // A pointer still held on the solid walks the stack; the row under it is the preview.
    const stack = faceStackRef.current;
    if (stack && rendererRef.current) {
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      if (touchContextTimerRef.current && Math.hypot(lx - stack.x, ly - stack.y) > 10) {
        clearTimeout(touchContextTimerRef.current);
        touchContextTimerRef.current = null;
      }
      const hot = overStackClose(stack, lx, ly);
      if (hot !== stackCloseHot) setStackCloseHot(hot);
      const menuHot = overStackMenu(stack, lx, ly);
      stackMenuHotRef.current = menuHot;
      if (menuHot !== stackMenuHot) setStackMenuHot(menuHot);
      if (!menuHot && !hot) {
        const index = stackRowAt(ly, stackLayout(stack).rowsTop, FACE_STACK_ROW_H, stack.faces.length);
        if (index !== stack.index) {
          const next = { ...stack, index };
          faceStackRef.current = next;
          setFaceStack(next);
        }
      }
      return;
    }
    // A held press only becomes a drag once it has clearly travelled. A stiff click moves
    // a few pixels, and handing that to the tool would skip the stack entirely.
    // On touch, dragging is panning/orbiting/zooming — never replay a held tool click on drag.
    const heldForTool = withheldRef.current;
    if (
      heldForTool &&
      heldForTool.pointer.pointerType !== 'touch' &&
      !orbitingNow &&
      Math.hypot(e.clientX - heldForTool.pointer.clientX, e.clientY - heldForTool.pointer.clientY) >
        FACE_HOLD_DRAG_SLOP
    ) {
      withheldRef.current = null;
      if (stackTimerRef.current) {
        clearTimeout(stackTimerRef.current);
        stackTimerRef.current = null;
      }
      replayClickOnFace(null, heldForTool.pointer, heldForTool.el, false);
      pressRef.current = null;
    } else if (
      heldForTool &&
      (heldForTool.pointer.pointerType === 'touch' || orbitingNow) &&
      Math.hypot(e.clientX - heldForTool.pointer.clientX, e.clientY - heldForTool.pointer.clientY) > 10
    ) {
      withheldRef.current = null;
    }
    // Moving off the spot before the hold lands means this was a click or an orbit, not a stack.
    const heldPress = pressRef.current;
    if (stackTimerRef.current && heldPress && Math.hypot(e.clientX - heldPress.x, e.clientY - heldPress.y) > 8) {
      clearTimeout(stackTimerRef.current);
      stackTimerRef.current = null;
    }

    if (runToolPointer('preemptPointerMove', toolPointer(e), gestureHost(raycaster, e.currentTarget, e))) {
      return;
    }

    const swipe = swipeSelectRef.current;
    if (swipe && swipe.pointerId === e.pointerId && rendererRef.current && cameraController) {
      if ((e.buttons & 1) === 0) {
        swipeSelectRef.current = null;
        setSwipeTrail(null);
      } else {
        const rect = rendererRef.current.domElement.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        swipe.throughAll = e.shiftKey || isTouchShiftActive();
        if (
          !swipe.active &&
          Math.hypot(localX - swipe.startX, localY - swipe.startY) >= SWIPE_START_SLOP_PX
        ) {
          swipe.active = true;
          if (swipe.throughAll && useTouchShiftStore.getState().held) {
            useTouchShiftStore.getState().markUsedWhileHeld();
          }
          pressRef.current = null;
          if (stackTimerRef.current) {
            clearTimeout(stackTimerRef.current);
            stackTimerRef.current = null;
          }
          if (swipe.tool !== 'extrude' && swipe.tool !== 'face') {
            const hiddenBodyIds = new Set(
              Object.values(useDocumentStore.getState().document.bodies)
                .filter((b) => b.visible === false)
                .map((b) => b.id),
            );
            const currentSolids = useKernelStore.getState().solids;
            const visibleIds = new Set(
              currentSolids.map((s) => s.bodyId).filter((id) => !hiddenBodyIds.has(id)),
            );
            swipe.candidates = buildSwipeEdgeCandidates(
              currentSolids,
              cameraController.camera,
              rect.width,
              rect.height,
              visibleIds,
            );
          }
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore capture errors on synthetic events
          }
        }
        if (swipe.active && swipe.tool === 'face') {
          const from = { x: swipe.lastX, y: swipe.lastY };
          const to = { x: localX, y: localY };
          swipe.lastX = localX;
          swipe.lastY = localY;
          const prevPt = swipe.points[swipe.points.length - 1];
          if (!prevPt || Math.hypot(to.x - prevPt.x, to.y - prevPt.y) >= 3) {
            swipe.points.push(to);
            if (swipe.points.length > 240) swipe.points.shift();
          }
          const { hits } = collectSwipedFaces({
            from,
            to,
            width: rect.width,
            height: rect.height,
            camera: cameraController.camera,
            objects: solidGroupRef.current.children,
            throughAll: swipe.throughAll,
            acceptHit: (hit) => Boolean(solidFaceUserData(hit.object.userData)),
            keyOfHit: (hit) => {
              const ud = hit.object.userData;
              if (!ud?.bodyId) return null;
              const token = ud.pickToken ?? ud.faceName;
              return token ? `${ud.bodyId}|${token}` : null;
            },
          });
          if (hits.length > 0) {
            const extrudeStore = useExtrudeStore.getState();
            const existingFaces = extrudeStore.faces;
            for (const { key, hit } of hits) {
              if (swipe.swipedKeys.has(key)) continue;
              swipe.swipedKeys.add(key);
              const picked = faceFromHit(hit);
              if (!picked) continue;
              picked.outline = outlineOnFace(hit, picked.origin, picked.normal);
              const already = existingFaces.some(
                (f) =>
                  f.bodyId === picked.bodyId &&
                  ((picked.pickToken && f.pickToken === picked.pickToken) ||
                    (picked.faceName && f.faceName === picked.faceName)),
              );
              if (!already) {
                swipe.hitCount += 1;
                extrudeStore.toggleFace(picked);
              }
            }
          }
          setSwipeTrail({
            points: [...swipe.points],
            throughAll: swipe.throughAll,
            hitCount: swipe.hitCount,
            mode: 'face',
          });
          return;
        }
        if (swipe.active && swipe.tool === 'extrude') {
          const from = { x: swipe.lastX, y: swipe.lastY };
          const to = { x: localX, y: localY };
          swipe.lastX = localX;
          swipe.lastY = localY;
          const prevPt = swipe.points[swipe.points.length - 1];
          if (!prevPt || Math.hypot(to.x - prevPt.x, to.y - prevPt.y) >= 3) {
            swipe.points.push(to);
            if (swipe.points.length > 240) swipe.points.shift();
          }
          const { hitKeys, lockedLoopPlane } = collectSwipedLoops({
            from,
            to,
            width: rect.width,
            height: rect.height,
            camera: cameraController.camera,
            loops,
            omittedKey: swipe.omittedLoopKey,
            lockedLoopPlane: swipe.lockedLoopPlane,
          });
          swipe.lockedLoopPlane = lockedLoopPlane;
          if (hitKeys.length > 0) {
            const expandedKeys: string[] = [];
            for (const rawKey of hitKeys) {
              if (rawKey.startsWith('text:')) {
                const parts = rawKey.split(':');
                const prefix = parts.length >= 3 ? `text:${parts[1]}:${parts[2]}:` : rawKey;
                for (const l of loops) {
                  if (l.key.startsWith(prefix)) expandedKeys.push(l.key);
                }
              } else {
                expandedKeys.push(rawKey);
              }
            }
            const selStore = useSelectionStore.getState();
            const existing = regionKeysOf(selStore.items);
            if (swipe.throughAll) {
              const removeSet = new Set(expandedKeys);
              const next = existing.filter((k) => !removeSet.has(k));
              if (next.length !== existing.length) {
                swipe.hitCount += existing.length - next.length;
                selStore.setRegions(next);
              }
            } else {
              const toAdd = expandedKeys.filter((k) => !existing.includes(k));
              if (toAdd.length > 0) {
                const uniqueAdd = [...new Set(toAdd)];
                swipe.hitCount += uniqueAdd.length;
                selStore.selectFeature(null);
                selStore.clearCurves();
                selStore.setRegions([...existing, ...uniqueAdd]);
                useExtrudeStore.getState().setFace(null);
              }
            }
          }
          setSwipeTrail({
            points: [...swipe.points],
            throughAll: swipe.throughAll,
            hitCount: swipe.hitCount,
            mode: 'extrude',
          });
          return;
        }
        if (swipe.active && swipe.candidates) {
          const from = { x: swipe.lastX, y: swipe.lastY };
          const to = { x: localX, y: localY };
          swipe.lastX = localX;
          swipe.lastY = localY;
          const prevPt = swipe.points[swipe.points.length - 1];
          if (!prevPt || Math.hypot(to.x - prevPt.x, to.y - prevPt.y) >= 3) {
            swipe.points.push(to);
            if (swipe.points.length > 240) swipe.points.shift();
          }
          const camDir = new THREE.Vector3();
          cameraController.camera.getWorldDirection(camDir);
          const currentSolids = useKernelStore.getState().solids;
          const { hits, lockedPlane, candidatePlanes } = collectSwipedEdges({
            from,
            to,
            candidates: swipe.candidates,
            solids: currentSolids,
            cameraViewDir: camDir,
            throughAll: swipe.throughAll,
            lockedPlane: swipe.lockedPlane,
            candidatePlanes: swipe.candidatePlanes,
          });
          swipe.lockedPlane = lockedPlane;
          swipe.candidatePlanes = candidatePlanes;
          if (hits.length > 0) {
            const newRefs: ReturnType<typeof topoEdgeRef>[] = [];
            for (const h of hits) {
              const key = `${h.bodyId}|${h.edgeName}`;
              if (swipe.swipedKeys.has(key)) continue;
              swipe.swipedKeys.add(key);
              const hitSolid = currentSolids.find((s) => s.bodyId === h.bodyId);
              const sig = hitSolid?.nameTable?.edges?.get(h.edgeName)?.signature ?? {
                entity: 'edge' as const,
                geomType: 'line' as const,
                centroid: h.anchor3D,
                frame: [0, 0, 1] as [number, number, number],
                size: 0,
                bbox: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number],
                neighborNames: [],
              };
              newRefs.push(topoEdgeRef(h.bodyId, h.edgeName, sig));
            }
            if (newRefs.length > 0) {
              swipe.hitCount += newRefs.length;
              if (swipe.tool === 'fillet') {
                const st = useFilletStore.getState();
                const merged = [...st.edges];
                for (const ref of newRefs) {
                  if (!merged.some((existing) => existing.body === ref.body && existing.name === ref.name)) {
                    merged.push(ref);
                  }
                }
                st.setEdges(merged);
              } else {
                const st = useChamferStore.getState();
                const merged = [...st.edges];
                for (const ref of newRefs) {
                  if (!merged.some((existing) => existing.body === ref.body && existing.name === ref.name)) {
                    merged.push(ref);
                  }
                }
                st.setEdges(merged);
              }
            }
          }
          setSwipeTrail({
            points: [...swipe.points],
            throughAll: swipe.throughAll,
            hitCount: swipe.hitCount,
          });
          return;
        }
      }
    }

    const directText = directTextDragRef.current;
    if (directText) {
      if (directText.moved || Math.hypot(e.clientX - directText.startClientX, e.clientY - directText.startClientY) > 1) {
        const worldPt = rayPointOnPlane(raycaster, directText.plane, directText.placement);
        if (worldPt) {
          directText.moved = true;
          const uv = toPlaneUv(worldPt, directText.plane, directText.placement);
          const dx = uv[0] - directText.startUv[0];
          const dy = uv[1] - directText.startUv[1];
          const shift = (p: [number, number]): [number, number] => [p[0] + dx, p[1] + dy];
          const base = directText.startText;
          useTextSession.setState({
            mode: 'sketch',
            sketchId: directText.sketchId,
            liveText: {
              ...base,
              origin: shift(base.origin),
              contours: base.contours.map((loop) => loop.map(shift)),
              bbox: { min: shift(base.bbox.min), max: shift(base.bbox.max) },
            },
          });
          e.currentTarget.style.cursor = 'grabbing';
        }
      }
      return;
    }

    const splineHandleDrag = splineHandleDragRef.current;
    if (splineHandleDrag) {
      const worldPt = rayPointOnPlane(raycaster, splineHandleDrag.plane, splineHandleDrag.placement);
      if (worldPt) {
        const uv = toPlaneUv(worldPt, splineHandleDrag.plane, splineHandleDrag.placement);
        const dx = uv[0] - splineHandleDrag.centerUv[0];
        const dy = uv[1] - splineHandleDrag.centerUv[1];
        const tangent: [number, number] =
          splineHandleDrag.end === 'plus' ? [dx * 3, dy * 3] : [-dx * 3, -dy * 3];
        splineHandleDrag.hasMoved = true;
        splineHandleDrag.lastTangent = tangent;
        const nextFeatures = splineHandleDrag.baseDocument.features.map((f) => {
          if (f.id !== splineHandleDrag.sketchId || f.type !== 'sketch') return f;
          const sk = readSketch(f);
          if (!sk) return f;
          const nextSplines = sk.splines.map((sp) => {
            if (sp.id !== splineHandleDrag.splineId) return sp;
            const nextHandles: ([number, number] | null)[] = sp.handles
              ? sp.handles.slice()
              : sp.points.map(() => null);
            while (nextHandles.length < sp.points.length) nextHandles.push(null);
            nextHandles[splineHandleDrag.index] = tangent;
            return { ...sp, handles: nextHandles };
          });
          return {
            ...f,
            params: {
              ...f.params,
              splines: nextSplines,
            },
          };
        });
        useDocumentStore.setState({
          document: { ...splineHandleDrag.baseDocument, features: nextFeatures },
        });
        e.currentTarget.style.cursor = 'grabbing';
      }
      return;
    }

    const dragSession = useSketchStore.getState().dragSession;
    if (dragSession) {
      const press = pressRef.current;
      // Only cancel into Shift+drag orbit when Shift was already held at pointerdown
      // before the sketch drag began moving. Holding Shift mid-drag disables snapping instead.
      if (press && press.shift && !dragSession.hasMoved) {
        useSketchStore.getState().cancelDragEntity();
      } else {
        const dx = press ? e.clientX - press.x : 10;
        const dy = press ? e.clientY - press.y : 10;
        if (dragSession.hasMoved || Math.hypot(dx, dy) > 3) {
          const worldPt = rayPointOnPlane(raycaster, dragSession.plane, dragSession.placement);
          if (worldPt) {
            if (dragSession.isPointDrag && !e.shiftKey && cameraController && rendererRef.current) {
              const sketchNow = useSketchStore.getState();
              const snapped = placeOnPlaneForDrag(
                worldPt,
                dragSession.plane,
                cameraController.camera,
                rendererRef.current.domElement.clientHeight,
                dragSession.baseDocument,
                dragSession.sketchId,
                dragSession.targets[0].pointId,
                dragSession.placement,
                dragSession.targets.map((t) => t.pointId),
                sketchNow.tracked,
              );
              const nextTracked = maybeTrackSketch(
                snapped.raw,
                null,
                snapped.trackableSegments,
                sketchNow.tracked,
                snapped.wpp,
                undefined,
                snapped.trackableNodes,
              );
              if (nextTracked !== sketchNow.tracked) sketchNow.setTracked(nextTracked);
              arcCenterRef.current = snapped.showCenter;
              sketchNow.updateDragEntity(snapped.uv, snapped.kind, snapped.targets);
              sketchNow.setGuides(snapped.guides);
            } else {
              const currentUv = toPlaneUv(worldPt, dragSession.plane, dragSession.placement);
              const sketchNow = useSketchStore.getState();
              arcCenterRef.current = null;
              sketchNow.updateDragEntity(currentUv, null);
              if (sketchNow.guides.length > 0) sketchNow.setGuides([]);
            }
            e.currentTarget.style.cursor = 'grabbing';
          }
        }
        return;
      }
    }

    runToolPointer('previewPointerMove', toolPointer(e), gestureHost(raycaster, e.currentTarget, e));

    if (runToolPointer('pointerMove', toolPointer(e), gestureHost(raycaster, e.currentTarget, e))) {
      // Open hand over an arrow, closed hand only while a button is held on it.
      if (e.buttons !== 0 && e.currentTarget.style.cursor === 'grab') e.currentTarget.style.cursor = 'grabbing';
      useSelectionStore.getState().hoverFaceBody(null);
      const sketchNow = useSketchStore.getState();
      const toolManagesHover =
        sketchNow.mode === 'draw' &&
        (sketchNow.tool === 'patternRect' ||
          sketchNow.tool === 'patternCirc' ||
          sketchNow.tool === 'sketchMove' ||
          sketchNow.tool === 'mirror');
      if (sketchNow.mode === 'draw' || usePhysicsStore.getState().active) {
        if (!toolManagesHover) useSelectionStore.getState().hoverCurve(null);
        useSelectionStore.getState().hoverRegion(null);
        useSelectionStore.getState().hoverFeature(null);
        setHoveredFace((cur) => (cur === null ? cur : null));
      }
      runToolPointer('overlayPointerMove', toolPointer(e), gestureHost(raycaster, e.currentTarget, e));
      return;
    }
    if (
      !useExtrudeStore.getState().active &&
      !(usePluginToolStore.getState().active && usePluginToolStore.getState().pluginId === 'revolve') &&
      (e.currentTarget.style.cursor === 'grab' ||
        e.currentTarget.style.cursor === 'grabbing' ||
        e.currentTarget.style.cursor === 'crosshair')
    ) {
      e.currentTarget.style.cursor = '';
    }

    // Turning the view is not a pick. This sits after the tools have had their turn, so a
    // tool drag is never affected, and before the picking below, which would otherwise
    // highlight whatever the pointer crossed and overwrite the cursor.
    if (orbitingNow) {
      const held = pressRef.current;
      const travelled = held ? Math.hypot(e.clientX - held.x, e.clientY - held.y) : Infinity;
      // A shift-click adds a face. Only a press that has travelled is a turn.
      if (!held || travelled > MODIFIER_CLICK_SLOP_PX) {
        if (held) held.orbit = true;
      }
      if (!held || held.orbit) {
        useSelectionStore.getState().hoverCurve(null);
        useSelectionStore.getState().hoverRegion(null);
        useSelectionStore.getState().hoverFeature(null);
        useSelectionStore.getState().hoverFaceBody(null);
        setHoveredFace(null);
        if (e.currentTarget.style.cursor !== 'grabbing') e.currentTarget.style.cursor = 'grabbing';
        orbitingCursorRef.current = true;
        return;
      }
    }
    if (orbitingCursorRef.current) {
      orbitingCursorRef.current = false;
      if (e.currentTarget.style.cursor === 'grabbing') e.currentTarget.style.cursor = '';
    }

    if (syncSelectedCircularCenterHover(toolPointer(e), gestureHost(raycaster, e.currentTarget))) {
      e.currentTarget.style.cursor = 'grab';
      useSelectionStore.getState().hoverCurve(null);
      useSelectionStore.getState().hoverRegion(null);
      return;
    }

    const press = pressRef.current;
    if (!press && (e.buttons & 1) === 0 && marquee !== null) {
      setMarquee(null);
    }
    if (press && rendererRef.current) {
      if ((e.buttons & 1) === 0) {
        pressRef.current = null;
        setMarquee(null);
        lassoRef.current = null;
        setLasso(null);
      } else {
        const dx = e.clientX - press.x;
        const dy = e.clientY - press.y;
        const modifier = e.shiftKey || e.ctrlKey || e.metaKey || press.shift || press.ctrl || press.meta;
        // Shift and Ctrl clicks add a face. A few pixels of jitter is still that click.
        const slop = modifier ? MODIFIER_CLICK_SLOP_PX : 8;
        if (Math.hypot(dx, dy) > slop || press.moved) {
          const pluginBodiesMarquee =
            usePluginToolStore.getState().active &&
            usePluginToolStore.getState().pickMode?.kind === 'bodies';
          const mirrorMarquee =
            (useSketchStore.getState().mode === 'draw' &&
              useSketchStore.getState().tool === 'mirror' &&
              useSketchStore.getState().mirrorPick === 'objects') ||
            (useSketchPatternPathStore.getState().active &&
              useSketchPatternPathStore.getState().pick === 'objects') ||
            pluginBodiesMarquee;
          if ((e.shiftKey || press.shift) && !mirrorMarquee && !press.moved) press.orbit = true;
          else if (!press.orbit && !press.sketchEntity && !useFilletStore.getState().active && !useChamferStore.getState().active && (!usePluginToolStore.getState().active || pluginBodiesMarquee)) {
            // A press that began on a line or a node never becomes a marquee.
            press.moved = true;
            const rect = rendererRef.current.domElement.getBoundingClientRect();
            const curX = e.clientX - rect.left;
            const curY = e.clientY - rect.top;
            if (useSelectionStore.getState().selectionMode === 'freeform') {
              const prev = lassoRef.current;
              if (!prev) {
                const startPt = { x: press.x - rect.left, y: press.y - rect.top };
                const init = [startPt, { x: curX, y: curY }];
                lassoRef.current = init;
                setLasso(init);
              } else {
                const last = prev[prev.length - 1]!;
                if (Math.hypot(curX - last.x, curY - last.y) >= 4) {
                  prev.push({ x: curX, y: curY });
                  setLasso(prev.slice());
                }
              }
              setMarquee(null);
            } else {
              lassoRef.current = null;
              setLasso(null);
              setMarquee({
                x0: press.x - rect.left,
                y0: press.y - rect.top,
                x1: curX,
                y1: curY,
              });
            }
          }
        }
        if (press.moved || press.orbit) {
          useSelectionStore.getState().hoverCurve(null);
          useSelectionStore.getState().hoverRegion(null);
          setHoveredFace(null);
          return;
        }
      }
    }

    if (useSketchPatternPathStore.getState().active) {
      useSelectionStore.getState().hoverCurve(null);
      useSelectionStore.getState().hoverRegion(null);
      setHoveredFace(null);
      return;
    }

    if (runToolPointer('hoverPointerMove', toolPointer(e), gestureHost(raycaster, e.currentTarget, e))) {
      return;
    }

    const vertexModeActive =
      (useFilletStore.getState().active && useFilletStore.getState().vertices.length > 0) ||
      (useChamferStore.getState().active && useChamferStore.getState().vertices.length > 0);
    if (vertexModeActive) {
      const sel = useSelectionStore.getState();
      sel.hoverCurve(null);
      sel.hoverRegion(null);
      sel.hoverFeature(null);
      sel.hoverFaceBody(null);
      setHoveredFace((cur) => (cur === null ? cur : null));
      return;
    }

    if (rendererRef.current && !orbitingNow) {
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const offsetHit = offsetHitIfIdle(e.clientX - rect.left, e.clientY - rect.top);
      const selection = useSelectionStore.getState();
      if (offsetHit) {
        selection.hoverConstraint(offsetHit);
        selection.hoverCurve(null);
        selection.hoverRegion(null);
        selection.hoverFaceBody(null);
        setHoveredFace(null);
        e.currentTarget.style.cursor = 'pointer';
        return;
      }
      if (selection.hoveredConstraint?.constraintId.startsWith(OFFSET_CONSTRAINT_PREFIX)) {
        selection.hoverConstraint(null);
      }
    }

    const sketch = useSketchStore.getState();
    // Inside active sketch draw/edit tools or Simulate, generic CAD edge/face/region hover is suppressed;
    // leave hover strictly to the active tool overlay.
    if (sketch.mode === 'draw' || usePhysicsStore.getState().active) {
      const sel = useSelectionStore.getState();
      sel.hoverCurve(null);
      sel.hoverRegion(null);
      sel.hoverFeature(null);
      sel.hoverFaceBody(null);
      setHoveredFace((cur) => (cur === null ? cur : null));
      return;
    }

    const nowHoverMs = performance.now();
    // Skip expensive full-solid hover raycasts while actively wheel-panning/zooming or between 30 Hz hover ticks.
    if (nowHoverMs - lastCamMoveMsRef.current < 90 || nowHoverMs - lastHoverRayMsRef.current < 28) {
      return;
    }
    lastHoverRayMsRef.current = nowHoverMs;
    const moveNow = useMoveStore.getState();
    const moveStarted =
      moveNow.lastDragKind != null ||
      moveNow.activeEdit != null ||
      Math.abs(parseFloat(moveNow.tx) || 0) > 1e-6 ||
      Math.abs(parseFloat(moveNow.ty) || 0) > 1e-6 ||
      Math.abs(parseFloat(moveNow.tz) || 0) > 1e-6;
    const skipMoveBodyIds =
      moveNow.active && moveNow.target === 'body' && !moveNow.copy && moveStarted && moveNow.bodyIds.length > 0
        ? new Set(moveNow.bodyIds)
        : null;
    const appearanceNow = useAppearanceStore.getState().active;
    const region = sketch.constraintTool || moveNow.active || appearanceNow ? null : loopUnderPointer(raycaster, loops);
    const hoverRect = rendererRef.current?.domElement.getBoundingClientRect();
    const hitBodyIdOf = (hit: THREE.Intersection): string | undefined => {
      if (hit.object.userData?.megaBatchedAssembly === true) {
        return faceFromHit(hit)?.bodyId;
      }
      return hit.object.userData?.bodyId as string | undefined;
    };
    const centerFaceHit = intersectUnclipped(
      raycaster,
      solidGroupRef.current.children,
      clipPlanesRef.current,
      true,
    ).find((hit) => {
      if (!solidFaceUserData(hit.object.userData)) return false;
      const bId = skipMoveBodyIds ? hitBodyIdOf(hit) : undefined;
      return !skipMoveBodyIds || !bId || !skipMoveBodyIds.has(bId);
    });
    const faceHit =
      hoverRect && cameraController
        ? stableFaceHit(
            cameraController.camera,
            e.clientX,
            e.clientY,
            hoverRect,
            solidGroupRef.current.children,
            clipPlanesRef.current,
            (hit) => {
              const bId = skipMoveBodyIds ? hitBodyIdOf(hit) : undefined;
              return !skipMoveBodyIds || !bId || !skipMoveBodyIds.has(bId);
            },
          )
        : centerFaceHit;
    const preferLoop = (sketch.mode === 'sketch' && !sketch.constraintTool) || useExtrudeStore.getState().active;
    const faceCloser = !!faceHit && !!region && faceHit.distance + 0.5 < region.dist;
    const allowStroke = !useExtrudeStore.getState().active && !moveNow.active && !appearanceNow && !!rendererRef.current;
    let hoveredPt = false;
    if (allowStroke && rendererRef.current) {
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      const handleHit = hitSplineHandle(lx, ly);
      setHoveredSplineHandle((cur) => {
        if (!handleHit) return cur ? null : cur;
        if (
          cur &&
          cur.sketchId === handleHit.sketchId &&
          cur.splineId === handleHit.splineId &&
          cur.index === handleHit.index &&
          cur.end === handleHit.end
        ) {
          return cur;
        }
        return {
          sketchId: handleHit.sketchId,
          splineId: handleHit.splineId,
          index: handleHit.index,
          end: handleHit.end,
        };
      });
      if (handleHit) {
        sketch.setHoveredPoint(null);
        useSelectionStore.getState().hoverCurve(null);
        useSelectionStore.getState().hoverRegion(null);
        setHoveredFace(null);
        useSelectionStore.getState().hoverFaceBody(null);
        e.currentTarget.style.cursor = 'grab';
        return;
      }
      if (e.currentTarget.style.cursor === 'grab') e.currentTarget.style.cursor = '';
      const ptHit = hitSketchPoint(lx, ly);
      hoveredPt = !!ptHit;
      sketch.setHoveredPoint(ptHit ? { sketchId: ptHit.sketchId, pointId: ptHit.pointId } : null);
    } else {
      setHoveredSplineHandle((cur) => (cur ? null : cur));
      if (e.currentTarget.style.cursor === 'grab') e.currentTarget.style.cursor = '';
      sketch.setHoveredPoint(null);
    }
    const strokeRect = rendererRef.current?.domElement.getBoundingClientRect();
    const strokeLocalX = strokeRect ? e.clientX - strokeRect.left : 0;
    const strokeLocalY = strokeRect ? e.clientY - strokeRect.top : 0;
    const filletNow = useFilletStore.getState();
    const chamferNow = useChamferStore.getState();
    const strokeThrough = filletNow.active || chamferNow.active;
    const rawStroke =
      allowStroke && !hoveredPt && strokeRect
        ? pickStroke(
            strokeLocalX,
            strokeLocalY,
            STROKE_PICK_PX,
            overFaceInfo(raycaster.ray, centerFaceHit),
            strokeThrough,
          )
        : null;
    const ksNow = useKernelStore.getState();
    const livePreviewNow = Boolean(ksNow.previewSolids && ksNow.previewSolids.length > 0 && !ksNow.previewError);
    const strokeIsEngaged =
      rawStroke?.kind === 'edge' &&
      ((filletNow.active &&
        (filletNow.dragging || livePreviewNow) &&
        filletNow.edges.some((item) => item.body === rawStroke.bodyId && item.name === rawStroke.edgeName)) ||
        (chamferNow.active &&
          (chamferNow.dragging || livePreviewNow) &&
          chamferNow.edges.some((item) => item.body === rawStroke.bodyId && item.name === rawStroke.edgeName)));
    const stroke = strokeIsEngaged ? null : rawStroke;
    const target =
      !useExtrudeStore.getState().active &&
      (stroke?.kind === 'line' || (strokeThrough && stroke?.kind === 'edge'))
        ? ({ kind: 'stroke', stroke } as const)
        : pickProfileTarget({ region, stroke, faceCloser, preferLoop });
    if (target?.kind === 'region') {
      if (allowStroke) useSelectionStore.getState().hoverCurve(null);
      useSelectionStore.getState().hoverRegion(target.loop.key);
      setHoveredFace(null);
      useSelectionStore.getState().hoverFaceBody(null);
      if (e.currentTarget.style.cursor === 'pointer') e.currentTarget.style.cursor = '';
      return;
    }
    if (target?.kind === 'stroke' && (kernelAcceptsModelEdits() || target.stroke.kind !== 'edge')) {
      useSelectionStore.getState().hoverCurve(target.stroke);
      useSelectionStore.getState().hoverRegion(null);
      setHoveredFace(null);
      useSelectionStore.getState().hoverFaceBody(null);
      // Keep the arrow: the CSS hand hotspot sits off the tip and made line picks feel offset.
      if (e.currentTarget.style.cursor === 'pointer') e.currentTarget.style.cursor = '';
      return;
    }
    if (allowStroke && e.currentTarget.style.cursor === 'pointer') e.currentTarget.style.cursor = '';
    useSelectionStore.getState().hoverCurve(null);
    useSelectionStore.getState().hoverRegion(null);
    const cpHits = raycaster.intersectObjects(constructionPlanesGroupRef.current.children, true);
    const cpId = cpHits.find((h) => h.object.userData?.constructionPlaneId)?.object.userData
      ?.constructionPlaneId as string | undefined;
    useSelectionStore.getState().hoverFeature(cpId ?? null);
    if (cpId) e.currentTarget.style.cursor = 'pointer';
    const resolvedHover = faceHit ? faceFromHit(faceHit) : null;
    const token = resolvedHover?.pickToken;
    const named = resolvedHover?.faceName;
    const nextHoveredFace = kernelAcceptsModelEdits()
      ? typeof token === 'string' && token
        ? token
        : typeof named === 'string' && named
          ? named
          : null
      : null;
    const faceBodyId =
      nextHoveredFace && typeof resolvedHover?.bodyId === 'string' && resolvedHover.bodyId
        ? resolvedHover.bodyId
        : null;
    const suppressHover = orbitingNow || e.pointerType === 'touch';
    setHoveredFace(suppressHover ? null : nextHoveredFace);
    useSelectionStore.getState().hoverFaceBody(suppressHover ? null : faceBodyId);
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const sketchNow = useSketchStore.getState();
    if (sketchNow.mode === 'draw' && sketchNow.tool === 'spline') {
      if (sketchNow.draft.length >= 2) {
        sketchNow.finishSpline();
      }
      return;
    }
    if (
      rendererRef.current &&
      sketchNow.mode !== 'draw' &&
      sketchNow.mode !== 'pick-plane' &&
      !sketchNow.constraintTool
    ) {
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const handleHit = hitSplineHandle(e.clientX - rect.left, e.clientY - rect.top);
      if (handleHit) {
        useDocumentStore.getState().dispatch({
          type: 'sketch.setSplineHandle',
          version: 1,
          params: {
            sketch: handleHit.sketchId,
            splineId: handleHit.splineId,
            index: handleHit.index,
            tangent: null,
          },
        });
        return;
      }
    }
    if (
      !useExtrudeStore.getState().active &&
      !useFilletStore.getState().active &&
      !usePluginToolStore.getState().active &&
      !useSketchPatternPathStore.getState().active &&
      !useMoveStore.getState().active &&
      sketchNow.sketchId &&
      sketchNow.mode !== 'draw' &&
      sketchNow.mode !== 'pick-plane' &&
      !sketchNow.constraintTool &&
      rendererRef.current &&
      cameraController
    ) {
      const sk = sketchById(document, sketchNow.sketchId);
      if (!sk) return;
      const texts = sk.texts ?? [];
      const svgs = sk.svgs ?? [];
      const canvases = sk.canvases ?? [];
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      if (hitSketchPoint(localX, localY)) return;
      const curve = pickStroke(localX, localY, STROKE_PICK_PX);
      if (curve?.kind === 'line' && curve.sketchId === sk.id) {
        const hitTextLine = texts.some((text) => text.id === curve.lineId);
        const hitSvgLine = svgs.some((group) => group.lineIds.includes(curve.lineId));
        const hitSpline = sk.splines.some((spline) => spline.id === curve.lineId);
        if (!hitTextLine && !hitSvgLine && !hitSpline) {
          applySketchDoubleClick(sk.id, curve.lineId);
          return;
        }
      }
      if (sk.splines.length === 0 && texts.length === 0 && svgs.length === 0 && canvases.length === 0) return;
      const raycaster = pointerRay(e);
      if (!raycaster) return;
      const worldPt = rayPointOnPlane(raycaster, sk.plane, sk.placement);
      if (!worldPt) return;
      const uv = toPlaneUv(worldPt, sk.plane, sk.placement);

      if (runToolPointer('doubleClick', toolPointer(e), gestureHost(raycaster, e.currentTarget, e))) return;

      if (canvases.length > 0) {
        const hitCanvas = canvases.find((c) => {
          const rad = (c.angleDeg * Math.PI) / 180;
          const cs = Math.cos(rad);
          const sn = Math.sin(rad);
          const dx = uv[0] - c.center[0];
          const dy = uv[1] - c.center[1];
          const lx = dx * cs + dy * sn;
          const ly = -dx * sn + dy * cs;
          return Math.abs(lx) <= c.widthMm * 0.5 && Math.abs(ly) <= c.heightMm * 0.5;
        });
        if (hitCanvas) {
          useAssetPlaceStore.getState().editExistingCanvas(sk.id, hitCanvas);
        }
      }
      return;
    }

    // Outside sketch & tools: double-clicking a face selects its entire body.
    if (
      !sketchNow.sketchId &&
      sketchNow.mode !== 'draw' &&
      sketchNow.mode !== 'pick-plane' &&
      !anyToolRunning() &&
      !useAppearanceStore.getState().active &&
      kernelAcceptsModelEdits() &&
      rendererRef.current
    ) {
      const raycaster = pointerRay(e);
      if (!raycaster) return;
      const hits = intersectUnclipped(
        raycaster,
        solidGroupRef.current.children,
        clipPlanesRef.current,
        true,
      );
      const faceHit = hits.find((h) => solidFaceUserData(h.object.userData));
      const resolved = faceHit ? faceFromHit(faceHit) : null;
      if (resolved?.bodyId) {
        const sel = useSelectionStore.getState();
        sel.setFace(null);
        sel.setBodies([resolved.bodyId], e.shiftKey || e.ctrlKey || e.metaKey || isTouchShiftActive());
      }
    }
  };

  const solidMenuFeature = solidMenu?.featureId
    ? document.features.find((feature) => feature.id === solidMenu.featureId)
    : undefined;
  const activeMenuSketch =
    (sketchMode === 'sketch' || sketchMode === 'draw') && activeSketchId
      ? sketchById(document, activeSketchId)
      : undefined;

  return (
    <div
      ref={containerRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => {
        setHoveredFace(null);
        useSelectionStore.getState().hoverFaceBody(null);
      }}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        overflow: 'hidden',
        touchAction: 'none',
        background: cssVar('viewport-bg'),
      }}
    >
      <ConstraintGlyphs
        camera={viewCamera}
        containerRef={containerRef}
        shownSketches={shownSketches}
        hidden={extrudeActive || filletPreviewUp || chamferPreviewUp}
      />
      <SolidChamferSwapBadges
        camera={viewCamera}
        containerRef={containerRef}
        badges={chamferSwapBadges}
        active={chamferActive && solidChamferMode === 'twoDistance'}
        onSwap={(idx) => useChamferStore.getState().toggleEdgeSwap(idx)}
      />
      <SolidChamferSwapBadges
        camera={viewCamera}
        containerRef={containerRef}
        badges={filletSwapBadges}
        active={filletActive && filletType === 'twoDistances'}
        onSwap={(idx) => useFilletStore.getState().toggleEdgeSwap(idx)}
      />
      <MeasureOverlay
        camera={viewCamera}
        containerRef={containerRef}
      />
      {marquee ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: Math.min(marquee.x0, marquee.x1),
            top: Math.min(marquee.y0, marquee.y1),
            width: Math.abs(marquee.x1 - marquee.x0),
            height: Math.abs(marquee.y1 - marquee.y0),
            border: `1px ${marquee.x1 < marquee.x0 ? 'dashed' : 'solid'} ${marquee.x1 < marquee.x0 ? cssVar('palette-sketch') : cssVar('accent')}`,
            background: marquee.x1 < marquee.x0 ? 'rgba(126, 182, 255, 0.16)' : cssVar('accent-soft'),
            pointerEvents: 'none',
            zIndex: 4,
          }}
        />
      ) : null}
      {lasso && lasso.length >= 2 ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 4,
          }}
        >
          {(() => {
            const crossing = lassoIsCrossing(lasso);
            const strokeColor = crossing ? cssVar('palette-sketch') : cssVar('accent');
            const fillColor = crossing ? 'rgba(126, 182, 255, 0.16)' : cssVar('accent-soft');
            const ptsAttr = lasso.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
            const tip = lasso[lasso.length - 1]!;
            return (
              <>
                <svg
                  width="100%"
                  height="100%"
                  style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
                >
                  <polygon
                    points={ptsAttr}
                    fill={fillColor}
                    stroke={strokeColor}
                    strokeWidth={1.25}
                    strokeDasharray={crossing ? '5 3' : undefined}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </svg>
                <div
                  style={{
                    position: 'absolute',
                    left: tip.x + 12,
                    top: tip.y - 10,
                    background: cssVar('surface'),
                    border: `1px solid ${cssVar('border')}`,
                    borderRadius: 5,
                    padding: '2px 6px',
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: strokeColor,
                    boxShadow: cssVar('shadow'),
                    whiteSpace: 'nowrap',
                  }}
                >
                  {crossing ? 'Freeform · Crossing' : 'Freeform'}
                </div>
              </>
            );
          })()}
        </div>
      ) : null}
      {swipeTrail && swipeTrail.points.length >= 2 ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 6,
          }}
        >
          {(() => {
            const tip = swipeTrail.points[swipeTrail.points.length - 1]!;
            return (
              <div
                style={{
                  position: 'absolute',
                  left: tip.x + 14,
                  top: tip.y - 12,
                  background: cssVar('surface'),
                  border: `1px solid ${swipeTrail.throughAll ? 'rgba(56, 189, 248, 0.55)' : cssVar('accent-border')}`,
                  borderRadius: 6,
                  padding: '3px 8px',
                  fontSize: 11,
                  fontWeight: 600,
                  color: swipeTrail.throughAll ? '#38bdf8' : cssVar('accent'),
                  boxShadow: cssVar('shadow'),
                  whiteSpace: 'nowrap',
                }}
              >
                {swipeTrail.mode === 'extrude'
                  ? swipeTrail.throughAll
                    ? 'Swipe Deselect (Shift)'
                    : 'Swipe Select'
                  : swipeTrail.mode === 'face'
                    ? swipeTrail.throughAll
                      ? 'Through All (Shift)'
                      : 'Visible Faces'
                    : swipeTrail.throughAll
                      ? 'Through All (Shift)'
                      : 'Plane Lock'}
                {swipeTrail.hitCount > 0
                  ? ` · ${swipeTrail.mode === 'extrude' && swipeTrail.throughAll ? '-' : '+'}${swipeTrail.hitCount}`
                  : ''}
              </div>
            );
          })()}
        </div>
      ) : null}
      {sketchMode === 'draw' &&
      (snapInferredAngle != null || snapKind === 'parallel' || snapKind === 'perpendicular') &&
      draft.length > 0 &&
      cursor &&
      viewCamera &&
      rendererRef.current ? (
        <SketchAngleSnapBadges
          kind={snapInferredAngle?.kind ?? (snapKind === 'parallel' ? 'parallel' : 'perpendicular')}
          fromPt={draft[draft.length - 1]!}
          cursor={cursor}
          snapTargets={snapInferredAngle ? [snapInferredAngle.target] : snapTargets}
          camera={viewCamera}
          domElement={rendererRef.current.domElement}
        />
      ) : null}
      {moveDragBadge ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: moveDragBadge.x,
            top: moveDragBadge.y,
            transform: 'translate(-50%, -100%) translateY(-16px)',
            background: cssVar('surface'),
            border: `1px solid ${cssVar('border')}`,
            borderRadius: 6,
            padding: '4px 9px',
            fontSize: 12,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            color: cssVar('text'),
            boxShadow: cssVar('shadow'),
            pointerEvents: 'none',
            zIndex: 90,
            whiteSpace: 'nowrap',
          }}
        >
          <strong style={{ color: cssVar('accent'), marginRight: 6 }}>{moveDragBadge.label}</strong>
          <span>{moveDragBadge.value}</span>
        </div>
      ) : null}
      {solidMenu ? (
        <div
          onClickCapture={(ev) => {
            if (performance.now() < suppressSolidMenuClickUntilRef.current) {
              ev.preventDefault();
              ev.stopPropagation();
            }
          }}
        >
          <FeatureMenu
            feature={solidMenuFeature}
          ariaLabel={
            solidMenu.bodyId
              ? (document.bodies[solidMenu.bodyId]?.name ?? solidMenu.bodyId)
              : 'Viewport'
          }
          x={solidMenu.x}
          y={solidMenu.y}
          placement="down"
          loopSelectionActions={
            solidMenu.loopSelection
              ? (() => {
                  const { outerKey, innerKeys, initialKeys } = solidMenu.loopSelection!;
                  const allKeys = [outerKey, ...innerKeys];
                  const applyKeys = (keys: string[]) =>
                    useSelectionStore.getState().setRegions(keys);
                  const restore = () =>
                    useSelectionStore.getState().setRegions(initialKeys);
                  return [
                    {
                      label: 'Select all loops inside',
                      count: allKeys.length,
                      onPreview: () => applyKeys(allKeys),
                      onPreviewEnd: restore,
                      onSelect: () => applyKeys(allKeys),
                    },
                    {
                      label: 'Select inner loops only',
                      count: innerKeys.length,
                      onPreview: () => applyKeys(innerKeys),
                      onPreviewEnd: restore,
                      onSelect: () => applyKeys(innerKeys),
                    },
                  ];
                })()
              : solidMenu.planeFaces
                ? (() => {
                    const { faces, initialFaces } = solidMenu.planeFaces!;
                    const applyFaces = (next: PickedFace[]) =>
                      useSelectionStore.getState().setFaces(next);
                    const restore = () =>
                      useSelectionStore.getState().setFaces(initialFaces);
                    return [
                      {
                        label: 'Select all on this plane',
                        count: faces.length,
                        onPreview: () => applyFaces(faces),
                        onPreviewEnd: restore,
                        onSelect: () => applyFaces(faces),
                      },
                    ];
                  })()
                : undefined
          }
          repeatAction={(() => {
            const last = lastCommandTool();
            if (!last) return undefined;
            return {
              label: last.label,
              onClick: () => last.start(),
            };
          })()}
          sketchQuickTools={
            (sketchMode === 'sketch' || sketchMode === 'draw') &&
            !(solidMenu.sketchCurves && solidMenu.sketchCurves.length > 0)
              ? (() => {
                  const drawTools = sketchSections().flatMap((s) => s.tools);
                  const quickIds = ['line', 'rectangle', 'circle', 'arc'] as const;
                  return quickIds
                    .map((id) => drawTools.find((t) => t.id === id))
                    .filter((t): t is NonNullable<typeof t> => Boolean(t))
                    .map((t) => ({
                      id: t.id,
                      label: t.label,
                      icon: t.icon,
                      onClick: () => t.start(),
                    }));
                })()
              : undefined
          }
          selectionMode={
            !solidMenu.bodyId && !(solidMenu.sketchCurves && solidMenu.sketchCurves.length > 0)
              ? {
                  mode: selectionMode,
                  onChange: (next) => useSelectionStore.getState().setSelectionMode(next),
                }
              : undefined
          }
          gridToggle={
            !solidMenu.bodyId && !(solidMenu.sketchCurves && solidMenu.sketchCurves.length > 0)
              ? {
                  visible: useSettingsStore.getState().showGroundGrid,
                  onToggle: () => {
                    const s = useSettingsStore.getState();
                    s.setShowGroundGrid(!s.showGroundGrid);
                  },
                }
              : undefined
          }
          onCreateSketch={
            solidMenu.sketchFace && sketchMode !== 'draw'
              ? () => {
                  const sf = solidMenu.sketchFace!;
                  useSketchStore.getState().createSketchOnFace(sf.origin, sf.normal, sf.outline, sf.host);
                }
              : undefined
          }
          onSetPrintBottom={
            solidMenu.sketchFace && solidMenu.bodyId && sketchMode !== 'draw'
              ? () => {
                  const sf = solidMenu.sketchFace!;
                  usePrintOrientationStore
                    .getState()
                    .pickFace(solidMenu.bodyId!, sf.origin, sf.normal);
                }
              : undefined
          }
          onHealFaces={
            solidMenu.faceTarget &&
            sketchMode !== 'draw' &&
            canHealFaceTarget(solids, solidMenu.faceTarget)
              ? () => {
                  healSelectedFaces(solids, [solidMenu.faceTarget!]);
                }
              : undefined
          }
          onDeleteFace={
            solidMenu.faceTarget &&
            sketchMode !== 'draw' &&
            canDeleteFaceTarget(solids, solidMenu.faceTarget)
              ? () => {
                  deleteSelectedHole(solids, [solidMenu.faceTarget!]);
                }
              : undefined
          }
          sketchConstructionAction={(() => {
            const targets = solidMenu.sketchCurves;
            if (!targets || targets.length === 0) return undefined;
            const isTargetConst = (t: { sketchId: string; lineId: string }) => {
              const sk = sketchById(document, t.sketchId);
              if (!sk) return false;
              const l = sk.lines.find((x) => x.id === t.lineId);
              if (l) return Boolean(l.construction || sk.entities[t.lineId]?.construction);
              const c = sk.circles.find((x) => x.id === t.lineId);
              if (c) return Boolean(c.construction || sk.entities[t.lineId]?.construction);
              const a = sk.arcs.find((x) => x.id === t.lineId);
              if (a) return Boolean(a.construction || sk.entities[t.lineId]?.construction);
              const sp = sk.splines.find((x) => x.id === t.lineId);
              if (sp) return Boolean(sp.construction || sk.entities[t.lineId]?.construction);
              return Boolean(sk.entities[t.lineId]?.construction);
            };
            const allConst = targets.every(isTargetConst);
            const nextConst = !allConst;
            return {
              label: nextConst ? 'Make Construction' : 'Make Normal',
              onClick: () => {
                const bySketch = new Map<string, string[]>();
                for (const t of targets) {
                  const arr = bySketch.get(t.sketchId) ?? [];
                  arr.push(t.lineId);
                  bySketch.set(t.sketchId, arr);
                }
                useDocumentStore.getState().dispatchTransaction({
                  label: nextConst ? 'Make Construction' : 'Make Normal',
                  commands: [...bySketch].map(([sketch, entities]) => ({
                    type: 'sketch.toggleConstruction',
                    version: 1,
                    params: { sketch, entities, construction: nextConst },
                    meta: { source: 'ui' as const, label: nextConst ? 'Make Construction' : 'Make Normal' },
                  })),
                });
              },
            };
          })()}
          sketchConstraintActions={(() => {
            const targets = solidMenu.sketchCurves;
            if (!targets || targets.length === 0) return undefined;
            const sketchId = targets[0]!.sketchId;
            if (!targets.every((t) => t.sketchId === sketchId)) return undefined;
            const sk = sketchById(document, sketchId);
            if (!sk) return undefined;
            const options = contextConstraintsForSelection(
              sk,
              targets.map((t) => t.lineId),
            );
            if (options.length === 0) return undefined;
            return options.map((opt) => ({
              kind: opt.kind,
              label: opt.label,
              onClick: () => {
                if (opt.refPairs.length === 1) {
                  useDocumentStore.getState().dispatch({
                    type: 'sketch.addConstraint',
                    version: 1,
                    params: {
                      sketch: sketchId,
                      kind: opt.kind,
                      refs: opt.refPairs[0],
                    },
                    meta: { source: 'ui', label: `Add ${opt.label} Constraint` },
                  });
                } else {
                  useDocumentStore.getState().dispatchTransaction({
                    label: `Add ${opt.label} Constraint`,
                    commands: opt.refPairs.map((refs) => ({
                      type: 'sketch.addConstraint',
                      version: 1,
                      params: {
                        sketch: sketchId,
                        kind: opt.kind,
                        refs,
                      },
                      meta: { source: 'ui' as const, label: `Add ${opt.label} Constraint` },
                    })),
                  });
                }
              },
            }));
          })()}
          onSelectThrough={
            solidMenu.bodyId
              ? () =>
                  openFaceStack({
                    clientX: solidMenu.x,
                    clientY: solidMenu.y,
                    shiftKey: false,
                    ctrlKey: false,
                    metaKey: false,
                  })
              : undefined
          }
          onCenterOrbit={
            solidMenu.bodyId ? () => centerOrbitOnBody(solidMenu.bodyId!) : undefined
          }
          onCenterHere={
            solidMenu.point ? () => centerOrbitAt(solidMenu.point!) : undefined
          }
          onResetOrbit={centerOrbitOnAll}
          onExport={
            solidMenu.bodyId
              ? () => useSettingsStore.getState().openSettings('import-export', 'export', solidMenu.bodyId)
              : undefined
          }
          onGenerateOutlines={
            activeMenuSketch && activeMenuSketch.outline.length > 0
              ? () => {
                  useDocumentStore.getState().dispatch({
                    type: 'sketch.generateOutlines',
                    version: 1,
                    params: { sketch: activeMenuSketch.id },
                    meta: { source: 'ui', label: 'Generate Outlines' },
                  });
                }
              : undefined
          }
          onClose={() => setSolidMenu(null)}
        />
        </div>
      ) : null}
      {faceStack ? (() => {
        const l = stackLayout(faceStack);
        return (
        <div
          role="listbox"
          aria-label="Faces under the pointer"
          style={{
            position: 'absolute',
            left: l.left,
            top: l.top,
            zIndex: 30,
            width: FACE_STACK_LIST_W,
            padding: 4,
            borderRadius: 8,
            border: `1px solid ${cssVar('border')}`,
            background: cssVar('surface'),
            boxShadow: cssVar('shadow'),
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 4,
              height: FACE_STACK_HEAD_H,
              padding: '0 2px 0 6px',
              fontSize: 10.5,
              fontWeight: 600,
              letterSpacing: 0.2,
              color: cssVar('text-faint'),
            }}
          >
            <span>FACES</span>
            {/* Drag-release or tap handled by rectangles in onPointerDown/onPointerUp: canvas owns the pointer. */}
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span
                aria-hidden
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 44,
                  height: 18,
                  borderRadius: 4,
                  fontSize: 10,
                  fontWeight: 600,
                  letterSpacing: 0,
                  border: `1px solid ${stackMenuHot ? cssVar('accent-border-strong') : cssVar('border')}`,
                  background: stackMenuHot ? cssVar('accent-soft') : 'rgba(255,255,255,0.03)',
                  color: stackMenuHot ? cssVar('accent') : cssVar('text-muted'),
                }}
              >
                Menu
              </span>
              <span
                aria-hidden
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 18,
                  height: 18,
                  borderRadius: 4,
                  border: `1px solid ${stackCloseHot ? cssVar('accent-border-strong') : cssVar('border')}`,
                  background: stackCloseHot ? cssVar('accent-soft') : 'transparent',
                  color: stackCloseHot ? cssVar('accent') : cssVar('text-muted'),
                }}
              >
                <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                  <path d="M1 1 L7 7 M7 1 L1 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              </span>
            </div>
          </div>
          {faceStack.faces.map((face, i) => {
            const on = i === faceStack.index;
            return (
              <div
                key={face.key}
                role="option"
                aria-selected={on}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  height: FACE_STACK_ROW_H,
                  padding: '0 8px',
                  borderRadius: 5,
                  fontSize: 12,
                  whiteSpace: 'nowrap',
                  color: on ? cssVar('accent') : cssVar('text'),
                  background: on ? cssVar('accent-soft') : 'transparent',
                }}
              >
                <span style={{ fontWeight: 600 }}>{i + 1}</span>
                <span style={{ flex: 1 }}>{faceSideLabel(face.normal)}</span>
                {i > 0 ? (
                  <span style={{ fontSize: 10.5, color: cssVar('text-faint') }}>
                    +{Math.max(1, Math.round(face.distance - faceStack.faces[0].distance))} mm
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
        );
      })() : null}

      {solids.length === 0 && (kernelStatus === 'loading_model' || kernelStatus === 'loading_worker') ? (
        <div
          aria-live="polite"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 18,
          }}
        >
          <style>{`@keyframes gcad-vp-spin { to { transform: rotate(360deg); } }`}</style>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              padding: '9px 16px',
              borderRadius: 999,
              background: cssVar('surface'),
              border: `1px solid ${cssVar('border-strong')}`,
              boxShadow: cssVar('shadow'),
              color: cssVar('text'),
              fontSize: 12.5,
              fontWeight: 500,
              backdropFilter: 'blur(8px)',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 14,
                height: 14,
                borderRadius: '50%',
                border: `2px solid ${cssVar('border-strong')}`,
                borderTopColor: cssVar('accent'),
                animation: 'gcad-vp-spin 0.8s linear infinite',
              }}
            />
            <span>{kernelStatus === 'loading_worker' ? 'Starting geometry kernel…' : 'Loading model…'}</span>
          </div>
        </div>
      ) : null}

      {sketchMode === 'draw' && (drawTool === 'spline' || drawTool === 'line') && draft.length >= 2 && cameraController ? (
        <SplineFinishCheckmark
          anchor={draft[draft.length - 1]!}
          cameraController={cameraController}
          rendererRef={rendererRef}
          onFinish={() => {
            if (drawTool === 'spline') {
              useSketchStore.getState().finishSpline();
            } else {
              breakOpenLineChain();
            }
          }}
          title={drawTool === 'spline' ? 'Finish Spline (Enter)' : 'End Line Chain (Right-Click)'}
          ariaLabel={drawTool === 'spline' ? 'Finish Spline' : 'End Line Chain'}
        />
      ) : null}

      <ViewCubeAdjuster
        menu={viewCubeMenu}
        adjustOpen={viewCubeAdjustOpen}
        anchor={viewCubeAnchor}
        isMobile={viewCubeHudRef.current?.getCenterScreen().isMobile ?? (typeof window !== 'undefined' && window.innerWidth <= 640)}
        designId={document.id}
        onCloseMenu={() => setViewCubeMenu(null)}
        onOpenAdjust={() => setViewCubeAdjustOpen(true)}
        onCloseAdjust={() => setViewCubeAdjustOpen(false)}
        onGoHome={() => window.dispatchEvent(new CustomEvent('gcad:reset-view'))}
        onSetHome={() => {
          if (!cameraController) return;
          const docId = useDocumentStore.getState().document.id;
          if (!docId) return;
          const dir = new THREE.Vector3().subVectors(cameraController.camera.position, cameraController.target);
          if (dir.lengthSq() < 1e-8) return;
          dir.normalize();
          const up = cameraController.camera.up.clone().normalize();
          useSettingsStore.getState().setHomeViewForDesign(docId, {
            dir: [dir.x, dir.y, dir.z],
            up: [up.x, up.y, up.z],
          });
        }}
        onResetHome={() => {
          const docId = useDocumentStore.getState().document.id;
          if (docId) useSettingsStore.getState().setHomeViewForDesign(docId, null);
          window.dispatchEvent(new CustomEvent('gcad:reset-view'));
        }}
      />
    </div>
  );
};
