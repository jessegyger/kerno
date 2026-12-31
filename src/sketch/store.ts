import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { fromPlaneUv, toPlaneUv, type SnapTargetWorld } from '../viewport/planes';
import { DocumentModel } from '../core/document/types';
import { mintId } from '../core/document/edit';
import { placementOnFace, projectWorldOriginToPlane, SketchPlacement, type PlaneId } from './placement';

export type { PlaneId };
import { signatureFromOrigin, topoFaceRef } from '../core/naming/topoRef';
import { curvesOf, featureIdOf, PickedFace, pickedFaceOf, useSelectionStore } from '../session/selection';
import { applyLineLock, clearSketchInference, formatSketchMm, SnapKind, TrackRef } from './snaps';
import {
  DIMENSION_KINDS,
  AXIS_U_ID,
  AXIS_V_ID,
  ORIGIN_POINT_ID,
  type ConstraintKind,
  type ConstraintSense,
  type DimensionKind,
} from './constraints';
import {
  lineCommandParams,
  isParametricExpr,
  lineUv,
  lineWorld,
  readSketch,
  samePoint,
  SketchHost,
  sketchById,
  type SketchFilletContinuity,
  type SketchFilletType,
  SketchParams,
  SketchRecord,
  solveSketchParams,
} from './model';
import {
  prepareCornerDrag,
  regenerateCornerRelations,
  shiftDragTargetsForRestore,
  sketchForCornerTool,
} from './cornerRelation';
import { prepareMirrorDrag, withRegeneratedMirrors } from './mirrorRelation';
import { offsetDragSource, prepareOffsetDrag, regenerateOffsets } from './offsetRelation';
import {
  linkedPatternDragTarget,
  preparePatternDrag,
  prepareSketchForSolve,
  regeneratePatterns,
  solvePreparedSketch,
  stampPatternCopiesOfOffsets,
} from './patternRelation';
import { toast } from '../ui/Toast';
import {
  rectangleCorners,
  rectangleHasArea,
  RectMode,
  threePointRectangleCorners,
  threePointRectangleHasArea,
} from './rectangle';
import { CircleMode, fitCircle, fitThreeTangentCircle, fitTwoTangentCircle, type TangentCurve2D } from './circle';
import { ArcMode, arcPeakPoint, fitArc } from './arc';
import { ellipseMinorAt } from './ellipse';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import type { DragTarget } from './solver';
import { blockingConstraintId, DRAG_BLOCKED_MM, dragTravel } from './dragLock';
import { translateDimensionsOnMove } from './commands';
import { buildProjectSolidEdgeCommand, projectSolidEdgeToSketch } from './projectEdge';
import { withVirtualSolidEdges, type PickedSketchSolidEdge } from './hostEdgePick';
import { findExternalSnapRef } from './externalRefs';
import { useKernelStore } from '../kernel/client';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { saveSketchViewState } from '../session/viewPersistence';
import {
  extendSketchAt,
  previewExtendSketchAt,
  previewTrimSketchAt,
  trimSketchAt,
  type TrimExtendPreview,
} from './trimExtend';
import type { OffsetMode, OffsetTarget } from './offset';
import {
  computeChamferGeometry,
  previewFilletCorners,
  resolveCornerCandidate,
  sameCornerPick,
  type ChamferMode,
  type CornerPick,
  type SketchFilletOptions,
} from './filletChamfer';
import { nearestSplineInsert, splineCloseTolerance } from './spline';
import { clampPolygonSides, DEFAULT_POLYGON_SIDES, findPolygonForDrag, polygonHasArea, type PolygonMode } from './polygon';
import { computeSketchMovePivot } from './sketchMove';
import {
  activePatternDistanceDirs,
  computePatternAxisOffsets,
  resolveBetweenAxisPair,
  resolveTwoPickSpan,
  type PatternMode,
  type PatternPickMode,
  type PatternPointPick,
  type PatternStepType,
} from './patternRect';
import {
  computePatternCircAngles,
  type PatternCircPick,
  type PatternCircType,
} from './patternCirc';
import * as THREE from 'three';

export type Pt = [number, number, number];
export type LineMode = 'normal' | 'symmetric';

export interface DragPreviewConstraint {
  kind: ConstraintKind;
  refs: string[];
  uv: [number, number];
}

export type SlideCurve =
  | { kind: 'line'; a: [number, number]; b: [number, number] }
  | { kind: 'circle'; center: [number, number]; radius: number };

export interface PolygonDragSession {
  circleId: string;
  centerId: string;
  centerUv: [number, number];
  startRadius: number;
  startDist: number;
  refVertexId: string;
  refDir: [number, number];
  vertexIds: string[];
  mode: PolygonMode;
  sides: number;
}

export interface SketchDragSession {
  sketchId: string;
  plane: PlaneId;
  placement: SketchPlacement | null;
  startUv: [number, number];
  baseDocument: DocumentModel;
  baseParams: SketchParams;
  targets: Array<{
    pointId: string;
    startX: number;
    startY: number;
    slideCurve?: SlideCurve | null;
    /** Per-unit-normal-offset displacement vector along a direction-constrained adjacent line. */
    normalSlideVec?: [number, number] | null;
    /** Forwarded to the solver drag target; partners of H/V collinear lines use one axis. */
    lockAxes?: 'xy' | 'x' | 'y';
  }>;
  isPointDrag: boolean;
  lineNormal?: [number, number] | null;
  pinnedArcEnds?: Array<{ pointId: string; x: number; y: number }>;
  polygonDrag?: PolygonDragSession | null;
  lastDragTargets: DragTarget[];
  lastSnapKind: SnapKind | null;
  lastSnapUv: [number, number] | null;
  previewConstraints?: DragPreviewConstraint[];
  lastSolved?: Record<string, number[]>;
  hasMoved: boolean;
  /** Set once a stuck drag has been checked, so the blocker is not solved again every frame. */
  blockingChecked?: boolean;
  blockingId?: string | null;
}

export interface ConstraintFlash {
  sketchId: string;
  constraintId: string;
  nonce: number;
}

export interface EditingDimensionState {
  sketchId: string;
  dimensionId: string;
}

export interface DimensionPreviewState {
  sketchId: string;
  kind: DimensionKind;
  refs: string[];
  cursorUv: [number, number];
  valueExpr: string;
  sense?: ConstraintSense;
}

export interface OverconstrainedPromptState {
  sketchId: string;
  dimensionId?: string;
  kind: DimensionKind;
  refs: string[];
  expr: string;
  sense?: ConstraintSense;
  textPos?: [number, number];
}

export type CornerHoverState =
  | { kind: 'line'; lineId: string; chainCorner?: CornerPick; chainAlreadyPicked?: boolean }
  | { kind: 'node'; pointUv: [number, number]; corner: CornerPick; alreadyPicked: boolean }
  | { kind: 'corner'; pointUv: [number, number]; corner: CornerPick }
  | null;

export interface QuickLineReturn {
  /** Human-readable name of the tool to return to (e.g. "Mirror", "Rectangular Pattern"). */
  label: string;
  /** Called with the new construction line ID on commit, or `null` if cancelled. */
  onComplete: (lineId: string | null) => void;
}

interface SketchState {
  /** `sketch` is an open sketch. `draw` is a draw tool inside that sketch. */
  mode: 'idle' | 'pick-plane' | 'pick-sketch' | 'sketch' | 'draw';
  /** Which draw tool is armed. */
  tool:
    | 'line'
    | 'rectangle'
    | 'circle'
    | 'arc'
    | 'ellipse'
    | 'spline'
    | 'polygon'
    | 'point'
    | 'trim'
    | 'extend'
    | 'mirror'
    | 'offset'
    | 'sketchFillet'
    | 'chamfer'
    | 'sketchMove'
    | 'patternRect'
    | 'patternCirc';
  /** When true, newly drawn sketch geometry (lines, arcs, circles, etc.) is created as construction geometry. */
  drawConstruction: boolean;
  /** Normal draws from point to point; symmetric grows equally in both directions from center. */
  lineMode: LineMode;
  /** Corner is two opposite corners. Center grows both ways from the first click. */
  rectMode: RectMode;
  /** Center is center-and-rim, twoPoint is diameter ends, threePoint is perimeter points, twoTangent/threeTangent pick curves. */
  circleMode: CircleMode;
  /** Picked tangent curves for 2-Tangent and 3-Tangent circle modes. */
  circleTangentPicks: { curveId: string; uv: [number, number]; solidEdge?: PickedSketchSolidEdge }[];
  /** Hovered curve ID while picking tangent curves for 2-Tangent / 3-Tangent circle. */
  circleTangentHoverCurveId: string | null;
  /** Hovered on-plane 3D solid edge while picking tangent curves for 2-Tangent / 3-Tangent circle. */
  circleTangentHoverSolidEdge: PickedSketchSolidEdge | null;
  arcMode: ArcMode;
  /** Inscribed puts vertices on the circle; circumscribed puts edges tangent to it. */
  polygonMode: PolygonMode;
  /** Regular polygon side count (3..64, default 6). */
  polygonSides: number;
  plane: PlaneId | null;
  /** Set when the sketch sits on a face. Null means the origin datum. */
  placement: SketchPlacement | null;
  /** Origin triad. Only when a new sketch has no solid to land on. */
  showOrigin: boolean;
  /** The sketch feature this drawing session is adding lines to. */
  sketchId: string | null;
  /** Whether snapping to the sketch grid/axes is enabled. Off by default. */
  gridSnap: boolean;
  draft: Pt[];
  draftSnaps?: (SnapKind | null)[];
  cursor: Pt | null;
  rawCursor: Pt | null;
  snapKind: SnapKind | null;
  lockLength: number | null;
  lockAngle: number | null;
  /** The typed length or angle, kept when it names a variable so the dimension follows. */
  typedLengthExpr: string | null;
  typedAngleExpr: string | null;
  tracked: TrackRef[];
  guides: [Pt, Pt][];
  snapTargets: SnapTargetWorld[];
  /** Active inferred perpendicular/parallel angle relation, kept even when an X crossing wins. */
  snapInferredAngle: { kind: 'parallel' | 'perpendicular'; target: SnapTargetWorld } | null;
  /** Bumps when a sketch should be looked at flat, such as a double click in the browser. */
  focusPlane: number;
  /** Active explicit constraint or dimension tool waiting for entity picks. */
  constraintTool: ConstraintKind | DimensionKind | null;
  constraintSketchId: string | null;
  constraintPicks: string[];
  /** Live Fusion-style dimension placement preview (after picking entity, before clicking placement). */
  dimensionPreview: DimensionPreviewState | null;
  /** Prompt shown when adding/editing a driving dimension would over-constrain the sketch. */
  overconstrainedPrompt: OverconstrainedPromptState | null;
  /** Hovered sketch point entity in the viewport. */
  hoveredPoint: { sketchId: string; pointId: string } | null;
  /** Currently selected fit point on an existing spline (for highlight and Delete key). */
  selectedSplinePoint: { sketchId: string; splineId: string; pointId: string } | null;
  /** Active live drag session for moving sketch geometry under constraints. */
  dragSession: SketchDragSession | null;
  /** True while dragging a spline tangent handle (defers 3D kernel regen until release). */
  splineHandleDragging: boolean;
  setSplineHandleDragging: (active: boolean) => void;
  /** The one constraint that stopped a drag. Cleared when a later drag actually moves. */
  constraintFlash: ConstraintFlash | null;
  /** PlaneGCS is loaded. Fully-constrained checks wait for this. */
  solverReady: boolean;
  /** Currently inline-edited driving dimension badge. */
  editingDimension: EditingDimensionState | null;
  /** Live hover preview for Trim and Extend tools. */
  trimExtendPreview: TrimExtendPreview | null;
  /** Mirror tool state: whether picking objects or the mirror axis line. */
  mirrorPick: 'objects' | 'line';
  /** Selected sketch entity IDs (lines, circles, arcs) to mirror. */
  mirrorObjectIds: string[];
  /** Selected straight line ID to mirror across. */
  mirrorAxisLineId: string | null;
  /** Ephemeral solid edges picked as Mirror objects (projected atomically on OK, zero mutations on Cancel). */
  mirrorSolidEdges: PickedSketchSolidEdge[];
  /** Ephemeral straight solid edge picked as Mirror axis (projected atomically on OK, zero mutations on Cancel). */
  mirrorSolidAxis: PickedSketchSolidEdge | null;
  /** Offset tool state: selected curve/chain/loop or face outline target. */
  offsetTarget: OffsetTarget | null;
  /**
   * UV of the click that picked `offsetTarget`. The offset drag arrow sits here
   * so it appears at the interaction point instead of the longest-edge midpoint.
   */
  offsetAnchorUv: [number, number] | null;
  /** Offset tool state: hovered curve/chain/loop or face outline target. */
  offsetHovered: OffsetTarget | null;
  /** Offset tool mode: oneSide, symmetric, or twoSides. */
  offsetMode: OffsetMode;
  /** Signed offset distance string in mm (+ outward / - inward). */
  offsetDistance: string;
  /** Whether the user typed or dragged the offset distance explicitly. */
  offsetDistanceTyped: boolean;
  /** Second side offset distance string in mm for twoSides mode. */
  offsetDistance2: string;
  /** Whether the user typed or dragged the second offset distance explicitly. */
  offsetDistance2Typed: boolean;
  /** Sketch Fillet & Chamfer queued corners. */
  cornerPicks: CornerPick[];
  /** Current chain anchor curve ID while picking consecutive connected curves. */
  cornerActiveLineId: string | null;
  /** Last click UV on the active curve for intersection disambiguation. */
  cornerActiveUv: [number, number] | null;
  /** Hovered line or node-of-2-lines for Fillet/Chamfer preview. */
  cornerHover: CornerHoverState;
  /** Sketch Fillet radius string in mm (or Dist 1 / Chord depending on sketchFilletType). */
  sketchFilletRadius: string;
  /** Whether fillet radius was explicitly typed or dragged. */
  sketchFilletRadiusTyped: boolean;
  /** Sketch Fillet type: constant radius, two distances, or chord length. */
  sketchFilletType: SketchFilletType;
  /** Second distance string in mm for twoDistances fillet mode. */
  sketchFilletDist2: string;
  /** Sketch Fillet profile continuity (circular, G2, G3, print, custom). */
  sketchFilletContinuity: SketchFilletContinuity;
  /** Custom profile fullness (0.25–1.65, default 1.0). */
  sketchFilletFullness: number;
  /** Custom profile skew (-0.75–0.75, default 0). */
  sketchFilletSkew: number;
  /** Printable profile: flip which leg gets the angled chamfer. */
  sketchFilletPrintFlip: boolean;
  /** Printable profile chamfer angle in degrees (15–75, default 45). */
  sketchFilletPrintAngle: number;
  /** Sketch Chamfer mode. */
  chamferMode: ChamferMode;
  /** Sketch Chamfer distance 1 (or equal distance) in mm. */
  chamferDist1: string;
  /** Sketch Chamfer distance 2 in mm (used in twoDistance mode). */
  chamferDist2: string;
  /** Whether chamfer distances were explicitly typed or dragged. */
  chamferDistTyped: boolean;
  /** Sketch Move / Copy state. */
  sketchMoveIds: string[];
  sketchMovePivot: [number, number] | null;
  sketchMovePickPivot: boolean;
  sketchMoveTx: number;
  sketchMoveTy: number;
  sketchMoveAngle: number;
  sketchMoveCopy: boolean;
  sketchMoveActiveEdit: {
    kind: 'translate' | 'rotate';
    axis: 0 | 1 | 2 | null;
    value: number;
    dragging: boolean;
  } | null;
  sketchMoveEditText: string;
  sketchMoveDragSeq: number;
  /** Rectangular Pattern state. */
  patternObjectIds: string[];
  /** Ephemeral solid edges picked as Rectangular Pattern objects (projected atomically on OK). */
  patternSolidEdges: PickedSketchSolidEdge[];
  patternMode: PatternMode;
  patternStepType: PatternStepType;
  patternPick: PatternPickMode;
  patternCount1: number;
  patternDist1: string;
  patternCount2: number;
  patternDist2: string;
  patternDistTyped: boolean;
  patternAxis1Start: PatternPointPick | null;
  patternAxis1End: PatternPointPick | null;
  patternAxis2Start: PatternPointPick | null;
  patternAxis2End: PatternPointPick | null;
  /** First Point unit direction per axis. Survives a zero spacing so typing recovers. */
  patternAxis1Dir: [number, number] | null;
  patternAxis2Dir: [number, number] | null;
  /** Distance mode: the first arrow dragged made its direction Axis 1. */
  patternAxisSwap: boolean;
  patternArrowOrdered: boolean;
  /** Circular Pattern state. */
  patternCircObjectIds: string[];
  /** Ephemeral solid edges picked as Circular Pattern objects (projected atomically on OK). */
  patternCircSolidEdges: PickedSketchSolidEdge[];
  patternCircCenter: [number, number] | null;
  patternCircCount: number;
  patternCircType: PatternCircType;
  patternCircAngle: string;
  patternCircFlip: boolean;
  patternCircPick: PatternCircPick;
  /** Center dot under the pointer, in sketch UV. Null when the pointer is elsewhere. */
  patternCircCenterHover: [number, number] | null;
  /** Set while the pattern tool is editing an existing pattern instead of creating one. */
  editingPatternId: string | null;
  /** Set while the fillet or chamfer tool is editing an existing recipe. */
  editingCornerId: string | null;
  /** Set while the mirror tool is editing an existing recipe. */
  editingMirrorId: string | null;
  /** Set while the offset tool is editing an existing recipe. */
  editingOffsetId: string | null;
  /** Browser row under the pointer. Its generated curves are highlighted. */
  hoveredOffsetId: string | null;
  /** Directions kept from the pattern being edited, until the user changes axis. */
  patternEditDirs: { dir1: [number, number]; dir2: [number, number] } | null;
  /** Non-null when drawing a one-shot quick construction line to return to a caller tool. */
  quickLineReturn: QuickLineReturn | null;
  openQuickConstructionLine: (returnTo: QuickLineReturn, options?: { lineMode?: LineMode }) => void;
  startLine: () => void;
  setLineMode: (mode: LineMode) => void;
  startRectangle: () => void;
  setRectMode: (mode: RectMode) => void;
  startCircle: () => void;
  setCircleMode: (mode: CircleMode) => void;
  addCircleTangentPick: (curveId: string, uv: [number, number], solidEdge?: PickedSketchSolidEdge) => boolean;
  commitTwoTangentCircle: (cursorUv: [number, number]) => boolean;
  setCircleTangentHoverCurveId: (curveId: string | null) => void;
  setCircleTangentHoverSolidEdge: (edge: PickedSketchSolidEdge | null) => void;
  clearCircleTangentPicks: () => void;
  startArc: () => void;
  setArcMode: (mode: ArcMode) => void;
  startEllipse: () => void;
  startSpline: () => void;
  finishSpline: () => boolean;
  setSelectedSplinePoint: (selected: { sketchId: string; splineId: string; pointId: string } | null) => void;
  insertSplinePoint: (sketchId: string, splineId: string, uv: [number, number]) => boolean;
  deleteSplinePoint: (sketchId: string, splineId: string, pointId: string) => boolean;
  startPolygon: () => void;
  setPolygonMode: (mode: PolygonMode) => void;
  setPolygonSides: (sides: number) => void;
  startPoint: () => void;
  setDrawConstruction: (on: boolean) => void;
  toggleDrawConstruction: () => void;
  startTrim: () => void;
  startExtend: () => void;
  startMirror: () => void;
  setMirrorPick: (pick: 'objects' | 'line') => void;
  toggleMirrorObject: (id: string, deselectOnly?: boolean) => void;
  toggleMirrorSolidEdge: (edge: PickedSketchSolidEdge, deselectOnly?: boolean) => void;
  setMirrorObjectIds: (ids: string[], additive?: boolean) => void;
  clearMirrorObjects: () => void;
  setMirrorAxisLine: (lineId: string) => void;
  setMirrorSolidAxis: (edge: PickedSketchSolidEdge | null) => void;
  clearMirrorAxis: () => void;
  confirmMirror: () => void;
  editMirror: (sketchId: string, mirrorId: string) => boolean;
  startOffset: () => void;
  setOffsetMode: (mode: OffsetMode) => void;
  setOffsetTarget: (target: OffsetTarget | null, anchorUv?: [number, number] | null) => void;
  setOffsetHovered: (target: OffsetTarget | null) => void;
  setOffsetDistance: (value: string, source?: 'drag' | 'type' | 'flip') => void;
  setOffsetDistance2: (value: string, source?: 'drag' | 'type' | 'flip') => void;
  flipOffset: () => void;
  confirmOffset: () => void;
  editOffset: (sketchId: string, offsetId: string) => boolean;
  setHoveredOffsetId: (id: string | null) => void;
  startSketchFillet: () => void;
  startChamfer: () => void;
  switchCornerTool: (nextTool: 'sketchFillet' | 'chamfer') => void;
  clickCornerLine: (lineId: string, clickUv?: [number, number]) => void;
  toggleNodeCorner: (corner: CornerPick) => void;
  toggleCornerSwap: (index: number) => void;
  clearCornerPicks: () => void;
  setCornerHover: (hover: CornerHoverState) => void;
  setSketchFilletRadius: (value: string, source?: 'drag' | 'type') => void;
  setSketchFilletType: (type: SketchFilletType) => void;
  setSketchFilletDist2: (value: string, source?: 'drag' | 'type') => void;
  swapSketchFilletDistances: () => void;
  setSketchFilletContinuity: (continuity: SketchFilletContinuity) => void;
  setSketchFilletFullness: (fullness: number) => void;
  setSketchFilletSkew: (skew: number) => void;
  toggleSketchFilletPrintFlip: () => void;
  setSketchFilletPrintAngle: (angleDeg: number) => void;
  setChamferMode: (mode: ChamferMode) => void;
  setChamferDist1: (value: string, source?: 'drag' | 'type' | 'swap') => void;
  setChamferDist2: (value: string, source?: 'drag' | 'type' | 'swap') => void;
  swapChamferDistances: () => void;
  confirmSketchFillet: () => boolean;
  confirmChamfer: () => boolean;
  editCorner: (sketchId: string, cornerId: string) => boolean;
  startSketchMove: () => void;
  toggleSketchMoveId: (id: string, deselectOnly?: boolean) => void;
  setSketchMoveIds: (ids: string[], additive?: boolean) => void;
  clearSketchMoveIds: () => void;
  setSketchMovePickPivot: (picking: boolean) => void;
  setSketchMovePivot: (uv: [number, number]) => void;
  setSketchMoveCopy: (copy: boolean) => void;
  setSketchMoveDelta: (patch: Partial<{ tx: number; ty: number; angle: number }>) => void;
  setSketchMoveActiveEdit: (
    edit: {
      kind: 'translate' | 'rotate';
      axis: 0 | 1 | 2 | null;
      value: number;
      dragging: boolean;
    } | null,
  ) => void;
  setSketchMoveEditText: (text: string) => void;
  bumpSketchMoveDragSeq: () => void;
  confirmSketchMove: () => boolean;
  startPatternRect: () => void;
  togglePatternObject: (id: string, deselectOnly?: boolean) => void;
  togglePatternSolidEdge: (edge: PickedSketchSolidEdge, deselectOnly?: boolean) => void;
  setPatternObjectIds: (ids: string[], additive?: boolean) => void;
  clearPatternObjects: () => void;
  setPatternMode: (mode: PatternMode) => void;
  /** The first distance arrow dragged names its direction Axis 1. */
  notePatternArrowAxis: (axis: 1 | 2) => void;
  setPatternStepType: (stepType: PatternStepType) => void;
  setPatternPick: (pick: PatternPickMode) => void;
  setPatternCount1: (count: number) => void;
  setPatternDist1: (value: string, source?: 'drag' | 'type') => void;
  setPatternCount2: (count: number) => void;
  setPatternDist2: (value: string, source?: 'drag' | 'type') => void;
  pickPatternPoint: (pick: PatternPointPick) => void;
  pickPatternDirectionAxis: (slot: 1 | 2, dir: [number, number]) => void;
  clearPatternDirectionAxis: (slot: 1 | 2) => void;
  clearPatternAxis1: () => void;
  clearPatternAxis2: () => void;
  confirmPatternRect: () => boolean;
  startPatternCirc: () => void;
  togglePatternCircObject: (id: string, deselectOnly?: boolean) => void;
  togglePatternCircSolidEdge: (edge: PickedSketchSolidEdge, deselectOnly?: boolean) => void;
  setPatternCircObjectIds: (ids: string[], additive?: boolean) => void;
  clearPatternCircObjects: () => void;
  setPatternCircPick: (pick: PatternCircPick) => void;
  setPatternCircCenterHover: (uv: [number, number] | null) => void;
  setPatternCircCenter: (center: [number, number] | null) => void;
  /** Move the center without changing the angle, flip, count, or which step is open. */
  movePatternCircCenter: (center: [number, number]) => void;
  setPatternCircCount: (count: number) => void;
  setPatternCircType: (type: PatternCircType) => void;
  setPatternCircAngle: (angle: string) => void;
  flipPatternCirc: () => void;
  confirmPatternCirc: () => boolean;
  /** Open the pattern tool that created this pattern, ready to edit its count and spacing. */
  editPattern: (sketchId: string, patternId: string) => boolean;
  trimAtUv: (uv: [number, number], tolMm?: number) => boolean;
  extendAtUv: (uv: [number, number], tolMm?: number) => boolean;
  updateTrimExtendPreview: (uv: [number, number] | null, tolMm?: number) => void;
  setGridSnap: (enabled: boolean) => void;
  restoreSession: (sketchId: string | null, gridSnap: boolean) => void;
  openSketch: (id: string, reveal?: boolean) => void;
  /** Choose an existing sketch while in `pick-sketch` mode and enter the pending modify tool. */
  pickExistingSketch: (id: string) => void;
  pickPlane: (plane: PlaneId) => void;
  pickDatumPlane: (datumId: string) => void;
  /** Start the line tool on the face that was clicked. */
  pickFace: (
    origin: [number, number, number],
    normal: [number, number, number],
    outline?: [number, number][][],
    host?: SketchHost,
  ) => void;
  /** Cancel any active tool and start a new sketch directly on a planar face. */
  createSketchOnFace: (
    origin: [number, number, number],
    normal: [number, number, number],
    outline?: [number, number][][],
    host?: SketchHost,
  ) => void;
  addPoint: (point: Pt) => void;
  /**
   * The line shown while a click-hold tangent is in progress.
   * `start` is the touch on the circle when the stroke begins there.
   * Null leaves the point the stroke already has.
   */
  previewTangentLine: (start: Pt | null, end: Pt, endKind?: SnapKind | null) => void;
  setCursor: (
    point: Pt | null,
    kind?: SnapKind | null,
    guides?: [Pt, Pt][],
    snapTargets?: SnapTargetWorld[],
    inferredAngle?: { kind: 'parallel' | 'perpendicular'; target: SnapTargetWorld } | null,
  ) => void;
  /** Dotted guides for a drag; the drag does not go through the draw cursor. */
  setGuides: (guides: [Pt, Pt][]) => void;
  setTracked: (tracked: TrackRef[]) => void;
  setLockLength: (length: number | null) => void;
  setLockAngle: (angle: number | null) => void;
  setTypedLengthExpr: (expr: string | null) => void;
  setTypedAngleExpr: (expr: string | null) => void;
  commitLockedPoint: () => void;
  finishStroke: () => void;
  /** Start or apply an explicit geometric constraint or driving dimension tool. */
  startConstraintTool: (tool: ConstraintKind | DimensionKind) => void;
  /** Pick a point or curve entity for the active constraint tool. Returns true if consumed. */
  pickConstraintTarget: (sketchId: string, targetId: string, clickUv?: [number, number]) => boolean;
  /** Project an on-plane solid edge into `sketchId` as fixed construction geometry. */
  projectHostEdge: (
    sketchId: string,
    pts: readonly [number, number, number][],
    edgeInfo?: { bodyId: string; edgeName: string },
    options?: { construction?: boolean; fixed?: boolean },
  ) => string | null;
  /** Project an on-plane solid edge and pick it for the active constraint/dimension tool. */
  pickHostEdgeTarget: (
    sketchId: string,
    pts: readonly [number, number, number][],
    clickUv?: [number, number],
    edgeInfo?: { bodyId: string; edgeName: string },
  ) => boolean;
  /** Update the live Fusion-style dimension placement preview as the pointer moves. */
  updateDimensionPreview: (uv: [number, number]) => void;
  /** Place the active dimension preview at `uv` and immediately focus its value editor. */
  placeDimensionAt: (uv: [number, number]) => void;
  /** Accept creating a driven (reference) dimension when a driving dimension would over-constrain. */
  acceptDrivenDimension: () => void;
  /** Cancel the over-constrained dimension prompt without adding/changing the dimension. */
  cancelOverconstrainedPrompt: () => void;
  setOverconstrainedPrompt: (prompt: OverconstrainedPromptState | null) => void;
  cancelConstraintTool: () => void;
  setHoveredPoint: (hovered: { sketchId: string; pointId: string } | null) => void;
  setEditingDimension: (editing: EditingDimensionState | null) => void;
  /** Live interactive dragging of a sketch point or curve. */
  startDragEntity: (sketchId: string, entityOrPointId: string, startUv: [number, number]) => boolean;
  updateDragEntity: (currentUv: [number, number], snapKind?: SnapKind | null, snapTargets?: SnapTargetWorld[]) => void;
  commitDragEntity: () => void;
  cancelDragEntity: () => void;
  /** Leave the line tool. The sketch stays open. */
  cancel: () => void;
  /** Leave the sketch. */
  finishSketch: () => void;
}

let applyingCommand = false;
let detachedSketchId: string | null = null;
/** True while Edit Sketch has the playhead parked on that sketch. Finish returns to the tip. */
let editRolled = false;

function resumeAtTip() {
  editRolled = false;
  if (useDocumentStore.getState().document.rollbackIndex !== null) {
    useDocumentStore.getState().movePlayhead(null);
  }
}

function rollForEdit(id: string) {
  const features = useDocumentStore.getState().document.features;
  const index = features.findIndex((feature) => feature.id === id);
  if (index < 0) return;
  const at = index + 1;
  const next = at >= features.length ? null : at;
  editRolled = true;
  if (useDocumentStore.getState().document.rollbackIndex !== next) {
    useDocumentStore.getState().movePlayhead(next);
  }
}

function currentSketchHosts(face: PickedFace): boolean {
  const id = useSketchStore.getState().sketchId;
  if (!id) return false;
  const host = sketchById(useDocumentStore.getState().document, id)?.host;
  if (!host || host.body !== face.bodyId || host.name !== face.faceName) return false;
  if (host.name) return true;
  const there = face.ref?.signature.centroid;
  if (!there) return false;
  const here = host.signature.centroid;
  return Math.hypot(here[0] - there[0], here[1] - there[1], here[2] - there[2]) <= 1;
}

function hostForPick(face: PickedFace): SketchHost {
  return face.ref ?? topoFaceRef(face.bodyId, face.faceName, signatureFromOrigin(face.origin));
}

function dispatchSketch(cmd: Parameters<ReturnType<typeof useDocumentStore.getState>['dispatch']>[0]) {
  applyingCommand = true;
  try {
    useDocumentStore.getState().dispatch(cmd);
  } finally {
    applyingCommand = false;
  }
}

function dispatchSketchTransaction(
  label: string,
  commands: Parameters<ReturnType<typeof useDocumentStore.getState>['dispatch']>[0][],
) {
  if (commands.length === 0) return;
  if (commands.length === 1) {
    dispatchSketch(commands[0]!);
    return;
  }
  applyingCommand = true;
  try {
    useDocumentStore.getState().dispatchTransaction({ label, commands });
  } finally {
    applyingCommand = false;
  }
}

function sameSolidEdge(a: PickedSketchSolidEdge, b: PickedSketchSolidEdge): boolean {
  return a.bodyId === b.bodyId && a.edgeName === b.edgeName;
}

/**
 * First Point mode: typing or dragging a distance moves the second pick along the
 * direction the two picks gave, so the preview and the stored picks agree.
 * The direction is kept separately, so a zero spacing can still be typed over.
 */
function resizeFirstPointPick(
  start: PatternPointPick | null,
  dir: [number, number] | null,
  raw: string,
): PatternPointPick | null {
  if (!start || !dir) return null;
  let next: number;
  try {
    next = lengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    next = Number(raw);
  }
  if (!Number.isFinite(next)) return null;
  const round = (value: number) => Math.round(value * 1e4) / 1e4;
  return {
    uv: [round(start.uv[0] + dir[0] * next), round(start.uv[1] + dir[1] * next)],
  };
}

let constraintFlashTimer: ReturnType<typeof setTimeout> | null = null;

function armConstraintFlash(flash: ConstraintFlash | null) {
  if (constraintFlashTimer) {
    clearTimeout(constraintFlashTimer);
    constraintFlashTimer = null;
  }
  if (!flash) return;
  constraintFlashTimer = setTimeout(() => {
    const state = useSketchStore.getState();
    const current = state.constraintFlash;
    if (!current || current.nonce !== flash.nonce) return;
    if (state.dragSession?.blockingId === current.constraintId) {
      armConstraintFlash(current);
      return;
    }
    useSketchStore.setState({ constraintFlash: null });
  }, 1600);
}

export const useSketchStore = create<SketchState>((set, get) => ({
  mode: 'idle',
  tool: 'line',
  drawConstruction: false,
  lineMode: 'normal',
  rectMode: 'corner',
  circleMode: 'center',
  circleTangentPicks: [],
  circleTangentHoverCurveId: null,
  circleTangentHoverSolidEdge: null,
  arcMode: 'threePoint',
  polygonMode: 'inscribed',
  polygonSides: DEFAULT_POLYGON_SIDES,
  plane: null,
  placement: null,
  showOrigin: false,
  sketchId: null,
  gridSnap: false,
  draft: [],
  draftSnaps: [],
  cursor: null,
  rawCursor: null,
  snapKind: null,
  lockLength: null,
  lockAngle: null,
  typedLengthExpr: null,
  typedAngleExpr: null,
  tracked: [],
  guides: [],
  snapTargets: [],
  snapInferredAngle: null,
  focusPlane: 0,
  constraintTool: null,
  constraintSketchId: null,
  constraintPicks: [],
  dimensionPreview: null,
  overconstrainedPrompt: null,
  hoveredPoint: null,
  selectedSplinePoint: null,
  dragSession: null,
  splineHandleDragging: false,
  setSplineHandleDragging: (active) => set({ splineHandleDragging: active }),
  constraintFlash: null,
  solverReady: false,
  editingDimension: null,
  trimExtendPreview: null,
  mirrorPick: 'objects',
  mirrorObjectIds: [],
  mirrorAxisLineId: null,
  mirrorSolidEdges: [],
  mirrorSolidAxis: null,
  offsetTarget: null,
  offsetAnchorUv: null,
  offsetHovered: null,
  offsetMode: 'oneSide',
  offsetDistance: '5',
  offsetDistanceTyped: false,
  offsetDistance2: '5',
  offsetDistance2Typed: false,
  cornerPicks: [],
  cornerActiveLineId: null,
  cornerActiveUv: null,
  cornerHover: null,
  sketchFilletRadius: '2',
  sketchFilletRadiusTyped: false,
  sketchFilletType: 'constant',
  sketchFilletDist2: '2',
  sketchFilletContinuity: 'circular',
  sketchFilletFullness: 1,
  sketchFilletSkew: 0,
  sketchFilletPrintFlip: false,
  sketchFilletPrintAngle: 45,
  chamferMode: 'equal',
  chamferDist1: '2',
  chamferDist2: '4',
  chamferDistTyped: false,
  sketchMoveIds: [],
  sketchMovePivot: null,
  sketchMovePickPivot: false,
  sketchMoveTx: 0,
  sketchMoveTy: 0,
  sketchMoveAngle: 0,
  sketchMoveCopy: false,
  sketchMoveActiveEdit: null,
  sketchMoveEditText: '0',
  sketchMoveDragSeq: 0,
  patternObjectIds: [],
  patternSolidEdges: [],
  patternMode: 'distance',
  patternStepType: 'total',
  patternPick: 'objects',
  patternCount1: 3,
  patternDist1: '0',
  patternCount2: 3,
  patternDist2: '0',
  patternDistTyped: false,
  patternAxis1Start: null,
  patternAxis1End: null,
  patternAxis2Start: null,
  patternAxis2End: null,
  patternAxis1Dir: null,
  patternAxis2Dir: null,
  patternAxisSwap: false,
  patternArrowOrdered: false,
  patternCircObjectIds: [],
  patternCircSolidEdges: [],
  patternCircCenter: null,
  patternCircCount: 3,
  patternCircType: 'full',
  patternCircAngle: '180',
  patternCircFlip: false,
  patternCircPick: 'objects',
  patternCircCenterHover: null,
  editingPatternId: null,
  editingCornerId: null,
  editingMirrorId: null,
  editingOffsetId: null,
  hoveredOffsetId: null,
  patternEditDirs: null,
  quickLineReturn: null,

  setGridSnap: (gridSnap) => set({ gridSnap }),

  restoreSession: (sketchId, gridSnap) => {
    if (!sketchId) {
      set({ gridSnap });
      return;
    }
    const sketch = sketchById(useDocumentStore.getState().document, sketchId);
    if (!sketch) {
      set({ gridSnap });
      return;
    }
    activateTool('sketch', 'Sketch');
    clearSketchInference();
    detachedSketchId = null;
    set({
      mode: 'sketch',
      plane: sketch.plane,
      placement: sketch.placement,
      showOrigin: false,
      sketchId: sketch.id,
      gridSnap,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
      trimExtendPreview: null,
      selectedSplinePoint: null,
    });
  },

  openSketch: (id, reveal = false) => {
    const prevState = get();
    const resumeTool =
      prevState.mode === 'pick-sketch' && isModifyExistingTool(prevState.tool) ? prevState.tool : null;
    activateTool('sketch', 'Sketch');
    useSelectionStore.getState().clearRegions();
    useSelectionStore.getState().hoverRegion(null);
    useSelectionStore.getState().setFace(null);
    const feature = useDocumentStore.getState().document.features.find((item) => item.id === id);
    if (reveal && feature?.visible === false) {
      // Entering a hidden sketch is an undo step. Undo hides it and leaves the editor.
      dispatchSketch({
        type: 'sketch.reveal',
        version: 1,
        params: { id },
        meta: { source: 'ui', label: 'Show Sketch' },
      });
    }
    const sketch = sketchById(useDocumentStore.getState().document, id);
    if (!sketch) return;
    clearSketchInference();
    detachedSketchId = null;
    if (reveal) rollForEdit(id);
    set({
      mode: 'sketch',
      plane: sketch.plane,
      placement: sketch.placement,
      showOrigin: false,
      sketchId: sketch.id,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
      constraintTool: null,
      constraintSketchId: null,
      constraintPicks: [],
      selectedSplinePoint: null,
      focusPlane: get().focusPlane + 1,
    });
    if (resumeTool && get().sketchId === sketch.id) {
      startModifyToolById(get(), resumeTool);
    }
  },
  pickExistingSketch: (id) => {
    get().openSketch(id, true);
  },

  openQuickConstructionLine: (returnTo, options) => {
    const state = get();
    if (!state.sketchId || !state.plane) return;
    armDraw(set, get, 'line');
    set({
      quickLineReturn: returnTo,
      drawConstruction: true,
      lineMode: options?.lineMode ?? 'normal',
      circleTangentPicks: [],
      circleTangentHoverCurveId: null,
      circleTangentHoverSolidEdge: null,
    });
  },

  startLine: () => {
    set({ lineMode: 'normal', quickLineReturn: null, circleTangentPicks: [], circleTangentHoverCurveId: null });
    armDraw(set, get, 'line');
  },
  startPoint: () => armDraw(set, get, 'point'),
  setDrawConstruction: (drawConstruction) => set({ drawConstruction }),
  toggleDrawConstruction: () => set((s) => ({ drawConstruction: !s.drawConstruction })),
  setLineMode: (lineMode) => {
    clearSketchInference();
    set({
      lineMode,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
    });
  },
  startRectangle: () => {
    set({ rectMode: 'corner', circleTangentPicks: [], circleTangentHoverCurveId: null });
    armDraw(set, get, 'rectangle');
  },
  setRectMode: (rectMode) => {
    clearSketchInference();
    set({
      rectMode,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
    });
  },
  startCircle: () => {
    set({ circleMode: 'center', circleTangentPicks: [], circleTangentHoverCurveId: null });
    armDraw(set, get, 'circle');
  },
  setCircleMode: (circleMode) => {
    clearSketchInference();
    set({
      circleMode,
      circleTangentPicks: [],
      circleTangentHoverCurveId: null,
      circleTangentHoverSolidEdge: null,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
    });
  },
  setCircleTangentHoverCurveId: (circleTangentHoverCurveId) => set({ circleTangentHoverCurveId }),
  setCircleTangentHoverSolidEdge: (circleTangentHoverSolidEdge) => set({ circleTangentHoverSolidEdge }),
  clearCircleTangentPicks: () => set({ circleTangentPicks: [], circleTangentHoverCurveId: null }),
  addCircleTangentPick: (curveId, uv, solidEdge) => {
    const { mode, tool, circleMode, sketchId, plane, circleTangentPicks, drawConstruction } = get();
    if (mode !== 'draw' || tool !== 'circle' || !sketchId || !plane) return false;
    if (circleMode !== 'twoTangent' && circleMode !== 'threeTangent') return false;
    if (circleTangentPicks.some((p) => p.curveId === curveId)) {
      set({
        circleTangentPicks: circleTangentPicks.filter((p) => p.curveId !== curveId),
      });
      return true;
    }
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, sketchId);
    if (!sketch) return false;
    const ctx = parameterContext(doc);
    const pickEntry = { curveId, uv, ...(solidEdge ? { solidEdge } : {}) };
    if (!resolveTangentPickCurve(sketch, pickEntry, ctx)) return false;

    const nextPicks = [...circleTangentPicks, pickEntry];
    if (circleMode === 'twoTangent') {
      set({
        circleTangentPicks: nextPicks.slice(0, 2),
        circleTangentHoverCurveId: null,
        circleTangentHoverSolidEdge: null,
        lockLength: null,
        lockAngle: null,
      });
      return true;
    }

    // threeTangent
    if (nextPicks.length < 3) {
      set({
        circleTangentPicks: nextPicks,
        circleTangentHoverCurveId: null,
        circleTangentHoverSolidEdge: null,
      });
      return true;
    }
    const c1 = resolveTangentPickCurve(sketch, nextPicks[0], ctx);
    const c2 = resolveTangentPickCurve(sketch, nextPicks[1], ctx);
    const c3 = resolveTangentPickCurve(sketch, nextPicks[2], ctx);
    if (!c1 || !c2 || !c3) return false;
    const hintUv: [number, number] = [
      (nextPicks[0].uv[0] + nextPicks[1].uv[0] + nextPicks[2].uv[0]) / 3,
      (nextPicks[0].uv[1] + nextPicks[1].uv[1] + nextPicks[2].uv[1]) / 3,
    ];
    const fitted = fitThreeTangentCircle(c1, c2, c3, hintUv);
    if (!fitted || fitted.radius < 1e-4) return false;
    const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
    const circleId = mintId('cir_');
    const constraints: InferredCon[] = nextPicks
      .filter((p) => !p.solidEdge)
      .map((p) => ({ kind: 'tangent' as const, refs: [circleId, p.curveId], inferred: true }));
    dispatchSketch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: sketchId,
        id: circleId,
        plane,
        center: [round6(fitted.center[0]), round6(fitted.center[1])],
        radius: `${round6(fitted.radius)} mm`,
        ...(drawConstruction ? { construction: true } : {}),
        ...(constraints.length > 0 ? { constraints } : {}),
      },
      meta: { source: 'ui', label: '3-Tangent Circle' },
    });
    clearSketchInference();
    set({
      circleTangentPicks: [],
      circleTangentHoverCurveId: null,
      circleTangentHoverSolidEdge: null,
      draft: [],
      draftSnaps: [],
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
    });
    return true;
  },
  commitTwoTangentCircle: (cursorUv) => {
    const { mode, tool, circleMode, sketchId, plane, circleTangentPicks, lockLength, typedLengthExpr, drawConstruction } =
      get();
    if (mode !== 'draw' || tool !== 'circle' || circleMode !== 'twoTangent' || !sketchId || !plane) return false;
    if (circleTangentPicks.length < 2) return false;
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, sketchId);
    if (!sketch) return false;
    const ctx = parameterContext(doc);
    const c1 = resolveTangentPickCurve(sketch, circleTangentPicks[0], ctx);
    const c2 = resolveTangentPickCurve(sketch, circleTangentPicks[1], ctx);
    if (!c1 || !c2) return false;
    const fixedRadius = lockLength != null ? Math.abs(lockLength) / 2 : null;
    const fitted = fitTwoTangentCircle(c1, c2, cursorUv, fixedRadius);
    if (!fitted || fitted.radius < 1e-4) return false;
    const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
    const circleId = mintId('cir_');
    const constraints: InferredCon[] = circleTangentPicks
      .slice(0, 2)
      .filter((p) => !p.solidEdge)
      .map((p) => ({ kind: 'tangent' as const, refs: [circleId, p.curveId], inferred: true }));
    const dimensions =
      lockLength != null
        ? [
            {
              kind: 'diameter' as const,
              refs: [circleId],
              expr: drivingExpr(typedLengthExpr, fitted.radius * 2),
              driving: true,
            },
          ]
        : undefined;
    dispatchSketch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: sketchId,
        id: circleId,
        plane,
        center: [round6(fitted.center[0]), round6(fitted.center[1])],
        radius: `${round6(fitted.radius)} mm`,
        ...(drawConstruction ? { construction: true } : {}),
        constraints,
        ...(dimensions ? { dimensions } : {}),
      },
      meta: { source: 'ui', label: '2-Tangent Circle' },
    });
    clearSketchInference();
    set({
      circleTangentPicks: [],
      circleTangentHoverCurveId: null,
      circleTangentHoverSolidEdge: null,
      draft: [],
      draftSnaps: [],
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
    });
    return true;
  },
  startArc: () => armDraw(set, get, 'arc'),
  startEllipse: () => armDraw(set, get, 'ellipse'),
  setArcMode: (arcMode) => {
    clearSketchInference();
    set({
      arcMode,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
    });
  },
  startSpline: () => armDraw(set, get, 'spline'),
  finishSpline: () => {
    const { mode, tool, plane, sketchId, draft, draftSnaps = [] } = get();
    if (mode !== 'draw' || tool !== 'spline' || !plane || !sketchId || draft.length < 2) {
      return false;
    }
    if (!saveSpline(sketchId, plane, draft, draftSnaps, false)) return false;
    clearSketchInference();
    set({
      draft: [],
      draftSnaps: [],
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
      cursor: null,
      rawCursor: null,
      snapKind: null,
    });
    return true;
  },
  setSelectedSplinePoint: (selectedSplinePoint) => set({ selectedSplinePoint }),
  insertSplinePoint: (sketchId, splineId, uv) => {
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, sketchId);
    if (!sketch) return false;
    const spline = sketch.splines.find((s) => s.id === splineId);
    if (!spline) return false;
    const ent = sketch.entities[spline.id];
    const ptIds =
      ent?.kind === 'spline'
        ? ent.ptIds
        : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
    const livePts: [number, number][] = ptIds.map((pid, idx) => {
      const s = sketch.solved[pid];
      if (s && s.length >= 2) return [s[0], s[1]];
      const pEnt = sketch.entities[pid];
      if (pEnt?.kind === 'point') return [pEnt.x, pEnt.y];
      return spline.points[idx] ?? [0, 0];
    });
    const ins = nearestSplineInsert(livePts, uv, Boolean(spline.closed));
    if (!ins) return false;
    const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
    const newPtId = mintId(`${spline.id}_pt_`);
    dispatchSketch({
      type: 'sketch.insertSplinePoint',
      version: 1,
      params: {
        sketch: sketchId,
        splineId: spline.id,
        index: ins.insertIndex,
        point: [round6(ins.point[0]), round6(ins.point[1])],
        pointId: newPtId,
      },
      meta: { source: 'ui', label: 'Insert Spline Point' },
    });
    set({ selectedSplinePoint: { sketchId, splineId: spline.id, pointId: newPtId } });
    return true;
  },
  deleteSplinePoint: (sketchId, splineId, pointId) => {
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, sketchId);
    if (!sketch) return false;
    const spline = sketch.splines.find((s) => s.id === splineId);
    if (!spline) return false;
    const minPts = spline.closed ? 3 : 2;
    if (spline.points.length <= minPts) return false;
    const ent = sketch.entities[spline.id];
    const ptIds =
      ent?.kind === 'spline'
        ? ent.ptIds
        : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
    if (!ptIds.includes(pointId)) return false;
    dispatchSketch({
      type: 'sketch.deleteSplinePoint',
      version: 1,
      params: {
        sketch: sketchId,
        splineId: spline.id,
        pointId,
      },
      meta: { source: 'ui', label: 'Delete Spline Point' },
    });
    set({ selectedSplinePoint: null });
    return true;
  },
  startPolygon: () => armDraw(set, get, 'polygon'),
  setPolygonMode: (polygonMode) => {
    set({ polygonMode });
  },
  setPolygonSides: (sides) => {
    set({ polygonSides: clampPolygonSides(sides) });
  },
  startTrim: () => {
    if (!ensureSketchForModifyTool(set, get, 'trim')) return;
    armDraw(set, get, 'trim');
  },
  startExtend: () => {
    if (!ensureSketchForModifyTool(set, get, 'extend')) return;
    armDraw(set, get, 'extend');
  },
  startMirror: () => {
    const sketchId = ensureSketchForModifyTool(set, get, 'mirror');
    if (!sketchId) {
      set({
        editingMirrorId: null,
        mirrorPick: 'objects',
        mirrorObjectIds: [],
        mirrorAxisLineId: null,
        mirrorSolidEdges: [],
        mirrorSolidAxis: null,
      });
      return;
    }
    const selectedIds = curvesOf(useSelectionStore.getState().items).flatMap((c) =>
      c.kind === 'line' && c.sketchId === sketchId ? [c.lineId] : [],
    );
    armDraw(set, get, 'mirror');
    set({
      editingMirrorId: null,
      mirrorPick: 'objects',
      mirrorObjectIds: [...new Set(selectedIds)],
      mirrorAxisLineId: null,
      mirrorSolidEdges: [],
      mirrorSolidAxis: null,
    });
  },
  setMirrorPick: (mirrorPick) => set({ mirrorPick }),
  toggleMirrorObject: (id, deselectOnly = false) => {
    const prev = get().mirrorObjectIds;
    const has = prev.includes(id);
    if (deselectOnly) {
      if (has) set({ mirrorObjectIds: prev.filter((item) => item !== id) });
      return;
    }
    set({
      mirrorObjectIds: has ? prev.filter((item) => item !== id) : [...prev, id],
    });
  },
  toggleMirrorSolidEdge: (edge, deselectOnly = false) => {
    const prev = get().mirrorSolidEdges;
    const has = prev.some((item) => sameSolidEdge(item, edge));
    if (deselectOnly) {
      if (has) set({ mirrorSolidEdges: prev.filter((item) => !sameSolidEdge(item, edge)) });
      return;
    }
    set({
      mirrorSolidEdges: has
        ? prev.filter((item) => !sameSolidEdge(item, edge))
        : [...prev, edge],
    });
  },
  setMirrorObjectIds: (ids, additive = false) => {
    const prev = get().mirrorObjectIds;
    set({ mirrorObjectIds: additive ? [...new Set([...prev, ...ids])] : [...new Set(ids)] });
  },
  clearMirrorObjects: () => set({ mirrorObjectIds: [], mirrorSolidEdges: [], mirrorPick: 'objects' }),
  setMirrorAxisLine: (lineId) => set({ mirrorAxisLineId: lineId, mirrorSolidAxis: null, mirrorPick: 'line' }),
  setMirrorSolidAxis: (edge) => set({ mirrorSolidAxis: edge, mirrorAxisLineId: null, mirrorPick: 'line' }),
  clearMirrorAxis: () => set({ mirrorAxisLineId: null, mirrorSolidAxis: null }),
  confirmMirror: () => {
    const {
      sketchId,
      mirrorObjectIds,
      mirrorAxisLineId,
      mirrorSolidEdges,
      mirrorSolidAxis,
      editingMirrorId,
    } = get();
    if (!sketchId) return;
    const drawnObjects = mirrorObjectIds.filter((id) => id !== mirrorAxisLineId);
    const solidObjects = mirrorSolidAxis
      ? mirrorSolidEdges.filter((e) => !sameSolidEdge(e, mirrorSolidAxis))
      : mirrorSolidEdges;
    if (drawnObjects.length === 0 && solidObjects.length === 0) return;
    if (!mirrorAxisLineId && !mirrorSolidAxis) {
      set({ mirrorPick: 'line' });
      return;
    }
    const doc = useDocumentStore.getState().document;
    const commands: Parameters<ReturnType<typeof useDocumentStore.getState>['dispatch']>[0][] = [];
    const allEntityIds = [...drawnObjects];

    for (const edge of solidObjects) {
      const built = buildProjectSolidEdgeCommand(
        doc,
        sketchId,
        edge.pts,
        { bodyId: edge.bodyId, edgeName: edge.edgeName },
        { construction: false, fixed: true, implicitHost: true },
      );
      if (built) {
        if (built.command) commands.push(built.command as typeof commands[number]);
        if (!allEntityIds.includes(built.id)) allEntityIds.push(built.id);
      }
    }

    let resolvedAxisId = mirrorAxisLineId;
    if (!resolvedAxisId && mirrorSolidAxis) {
      const builtAxis = buildProjectSolidEdgeCommand(
        doc,
        sketchId,
        mirrorSolidAxis.pts,
        { bodyId: mirrorSolidAxis.bodyId, edgeName: mirrorSolidAxis.edgeName },
        { construction: true, fixed: true, implicitHost: true },
      );
      if (builtAxis) {
        if (builtAxis.command) commands.push(builtAxis.command as typeof commands[number]);
        resolvedAxisId = builtAxis.id;
      }
    }
    if (!resolvedAxisId || allEntityIds.length === 0) return;

    commands.push({
      type: 'sketch.mirror',
      version: 1,
      params: {
        sketch: sketchId,
        entities: allEntityIds.filter((id) => id !== resolvedAxisId),
        axisLineId: resolvedAxisId,
        ...(editingMirrorId ? { mirrorId: editingMirrorId } : {}),
      },
      meta: { source: 'ui', label: 'Mirror' },
    });

    try {
      dispatchSketchTransaction('Mirror', commands);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not mirror those curves.', { kind: 'error' });
      return;
    }
    useSelectionStore.getState().hoverCurve(null);
    useSelectionStore.getState().clearCurves();
    get().cancel();
  },
  editMirror: (sketchId, mirrorId) => {
    const sketch = sketchById(useDocumentStore.getState().document, sketchId);
    const relation = sketch?.mirrors?.find((item) => item.id === mirrorId);
    if (!sketch || !relation) return false;
    if (
      get().sketchId !== sketchId ||
      get().mode === 'idle' ||
      get().mode === 'pick-plane' ||
      get().mode === 'pick-sketch'
    ) {
      get().openSketch(sketchId, true);
    }
    armDraw(set, get, 'mirror');
    set({
      editingMirrorId: relation.id,
      mirrorPick: 'objects',
      mirrorObjectIds: [...relation.curveIds],
      mirrorAxisLineId: relation.axisLineId,
    });
    return get().mode === 'draw' && get().tool === 'mirror';
  },
  startOffset: () => {
    const sketchId = ensureSketchForModifyTool(set, get, 'offset');
    if (!sketchId) {
      set({
        editingOffsetId: null,
        hoveredOffsetId: null,
        offsetTarget: null,
        offsetAnchorUv: null,
        offsetHovered: null,
      });
      return;
    }
    const selectedIds = curvesOf(useSelectionStore.getState().items).flatMap((c) =>
      c.kind === 'line' && c.sketchId === sketchId ? [c.lineId] : [],
    );
    armDraw(set, get, 'offset');
    set({
      editingOffsetId: null,
      hoveredOffsetId: null,
      offsetTarget: selectedIds.length > 0 ? { kind: 'curves', ids: [...new Set(selectedIds)] } : null,
      offsetAnchorUv: null,
      offsetHovered: null,
      offsetMode: 'oneSide',
      offsetDistance: '5',
      offsetDistanceTyped: false,
      offsetDistance2: '5',
      offsetDistance2Typed: false,
    });
  },
  setOffsetMode: (offsetMode) => set({ offsetMode }),
  setOffsetTarget: (offsetTarget, anchorUv) =>
    set({
      offsetTarget,
      offsetAnchorUv: offsetTarget ? (anchorUv ?? null) : null,
    }),
  setOffsetHovered: (offsetHovered) => set({ offsetHovered }),
  setOffsetDistance: (value, source = 'type') =>
    set({
      offsetDistance: value,
      offsetDistanceTyped: source === 'drag' ? false : source === 'type' ? true : get().offsetDistanceTyped,
    }),
  setOffsetDistance2: (value, source = 'type') =>
    set({
      offsetDistance2: value,
      offsetDistance2Typed: source === 'drag' ? false : source === 'type' ? true : get().offsetDistance2Typed,
    }),
  flipOffset: () => {
    const raw = get().offsetDistance.trim();
    const num = Number(raw);
    if (!Number.isFinite(num) || num === 0) {
      set({ offsetDistance: raw.startsWith('-') ? raw.slice(1) || '5' : `-${raw || '5'}` });
      return;
    }
    set({ offsetDistance: formatSketchMm(-num) });
  },
  confirmOffset: () => {
    const { sketchId, offsetTarget, offsetMode, offsetDistance, offsetDistance2 } = get();
    if (!sketchId || !offsetTarget) return;
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    const parseDist = (raw: string) => {
      try {
        return lengthMm(raw || '0', ctx);
      } catch {
        return Number(raw);
      }
    };
    const dist1 = parseDist(offsetDistance);
    const dist2 = offsetMode === 'twoSides' ? parseDist(offsetDistance2) : dist1;
    const valid1 = Number.isFinite(dist1) && Math.abs(dist1) >= 0.05;
    const valid2 = Number.isFinite(dist2) && Math.abs(dist2) >= 0.05;
    if (offsetMode === 'twoSides' ? !valid1 && !valid2 : !valid1) return;
    const editingOffsetId = get().editingOffsetId;
    dispatchSketch({
      type: 'sketch.offset',
      version: 1,
      params: {
        sketch: sketchId,
        target: offsetTarget,
        mode: offsetMode,
        distance: Number.isFinite(dist1) ? dist1 : 0,
        ...(offsetMode === 'twoSides' ? { distance2: Number.isFinite(dist2) ? dist2 : 0 } : {}),
        ...(isParametricExpr(offsetDistance) ? { distanceExpr: offsetDistance.trim() } : {}),
        ...(offsetMode === 'twoSides' && isParametricExpr(offsetDistance2) ? { distanceExpr2: offsetDistance2.trim() } : {}),
        dimensioned: true,
        ...(editingOffsetId ? { offsetId: editingOffsetId } : {}),
      },
      meta: { source: 'ui', label: 'Offset' },
    });
    useSelectionStore.getState().hoverCurve(null);
    useSelectionStore.getState().clearCurves();
    get().cancel();
  },
  editOffset: (sketchId, offsetId) => {
    const sketch = sketchById(useDocumentStore.getState().document, sketchId);
    const relation = sketch?.offsets?.find((item) => item.id === offsetId);
    if (!sketch || !relation) return false;
    if (
      get().sketchId !== sketchId ||
      get().mode === 'idle' ||
      get().mode === 'pick-plane' ||
      get().mode === 'pick-sketch'
    ) {
      get().openSketch(sketchId, true);
    }
    const ctx = parameterContext(useDocumentStore.getState().document);
    const signedText = (dimensionId: string | undefined, sense: 1 | -1 | undefined, stored?: number) => {
      const dim = dimensionId ? sketch.dimensions[dimensionId] : undefined;
      if (dim) {
        try {
          const mm = lengthMm(dim.expr, ctx);
          return formatSketchMm((sense === -1 ? -1 : 1) * Math.abs(mm));
        } catch {
          // The expression did not read. The stored offset distance is the fallback.
        }
      }
      if (typeof stored === 'number' && Number.isFinite(stored)) {
        return formatSketchMm((sense === -1 ? -1 : 1) * Math.abs(stored));
      }
      return '5';
    };
    armDraw(set, get, 'offset');
    set({
      editingOffsetId: relation.id,
      hoveredOffsetId: null,
      offsetTarget:
        relation.outlineIndex != null
          ? { kind: 'outline', index: relation.outlineIndex }
          : { kind: 'curves', ids: [...relation.sourceIds] },
      offsetAnchorUv: null,
      offsetHovered: null,
      offsetMode: relation.mode,
      offsetDistance: signedText(relation.dimensionId, relation.sense1, relation.distance),
      offsetDistanceTyped: true,
      offsetDistance2: relation.dimension2Id
        ? signedText(relation.dimension2Id, relation.sense2, relation.distance2 ?? relation.distance)
        : signedText(relation.dimensionId, relation.sense1, relation.distance),
      offsetDistance2Typed: true,
    });
    return get().mode === 'draw' && get().tool === 'offset';
  },
  setHoveredOffsetId: (hoveredOffsetId) => set({ hoveredOffsetId }),
  startSketchFillet: () => {
    const sketchId = ensureSketchForModifyTool(set, get, 'sketchFillet');
    if (!sketchId) {
      set({
        editingCornerId: null,
        cornerPicks: [],
        cornerActiveLineId: null,
        cornerActiveUv: null,
        cornerHover: null,
      });
      return;
    }
    const selectedIds = curvesOf(useSelectionStore.getState().items).flatMap((c) =>
      c.kind === 'line' && c.sketchId === sketchId ? [c.lineId] : [],
    );
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId);
    const ctx = parameterContext(doc);
    const { corners, activeLineId } = seedCornersFromSelection(sk, [...new Set(selectedIds)], ctx);
    useSelectionStore.getState().clearCurves();
    armDraw(set, get, 'sketchFillet');
    set({
      editingCornerId: null,
      cornerPicks: corners,
      cornerActiveLineId: activeLineId,
      cornerActiveUv: null,
      cornerHover: null,
      sketchFilletRadius: '2',
      sketchFilletRadiusTyped: false,
      sketchFilletType: 'constant',
      sketchFilletDist2: '2',
      sketchFilletContinuity: 'circular',
      sketchFilletFullness: 1,
      sketchFilletSkew: 0,
      sketchFilletPrintFlip: false,
      sketchFilletPrintAngle: 45,
    });
  },
  startChamfer: () => {
    const sketchId = ensureSketchForModifyTool(set, get, 'chamfer');
    if (!sketchId) {
      set({
        editingCornerId: null,
        cornerPicks: [],
        cornerActiveLineId: null,
        cornerActiveUv: null,
        cornerHover: null,
      });
      return;
    }
    const selectedIds = curvesOf(useSelectionStore.getState().items).flatMap((c) =>
      c.kind === 'line' && c.sketchId === sketchId ? [c.lineId] : [],
    );
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId);
    const ctx = parameterContext(doc);
    const { corners, activeLineId } = seedCornersFromSelection(sk, [...new Set(selectedIds)], ctx);
    useSelectionStore.getState().clearCurves();
    armDraw(set, get, 'chamfer');
    set({
      editingCornerId: null,
      cornerPicks: corners,
      cornerActiveLineId: activeLineId,
      cornerActiveUv: null,
      cornerHover: null,
      chamferMode: 'equal',
      chamferDist1: '2',
      chamferDist2: '4',
      chamferDistTyped: false,
    });
  },
  switchCornerTool: (nextTool) => {
    const s = get();
    if (s.mode !== 'draw' || s.tool === nextTool) return;
    if (s.tool !== 'sketchFillet' && s.tool !== 'chamfer') return;
    if (nextTool === 'chamfer') {
      const carried = s.sketchFilletRadius.trim() ? s.sketchFilletRadius : s.chamferDist1;
      set({
        tool: 'chamfer',
        cornerHover: null,
        chamferDist1: carried,
      });
    } else {
      const carried = s.chamferDist1.trim() ? s.chamferDist1 : s.sketchFilletRadius;
      set({
        tool: 'sketchFillet',
        cornerHover: null,
        sketchFilletRadius: carried,
      });
    }
  },
  clickCornerLine: (lineId, clickUv) => {
    const { sketchId, cornerActiveLineId, cornerActiveUv, cornerPicks } = get();
    if (!sketchId) return;
    const doc = useDocumentStore.getState().document;
    const raw = sketchById(doc, sketchId);
    if (!raw) return;
    const ctx = parameterContext(doc);
    const sk = sketchForCornerTool(raw, get().editingCornerId, ctx);
    const ent = sk.entities[lineId];
    const curve =
      sk.lines.find((l) => l.id === lineId) ??
      sk.arcs.find((a) => a.id === lineId) ??
      sk.circles.find((c) => c.id === lineId) ??
      sk.splines.find((sp) => sp.id === lineId);
    if (!curve || curve.construction || ent?.construction) return;

    if (!cornerActiveLineId) {
      set({ cornerActiveLineId: lineId, cornerActiveUv: clickUv ?? null });
      return;
    }
    if (cornerActiveLineId === lineId) {
      set({ cornerActiveLineId: null, cornerActiveUv: null });
      return;
    }
    const candidate = resolveCornerCandidate(
      sk,
      cornerActiveLineId,
      lineId,
      ctx,
      cornerActiveUv ?? undefined,
      clickUv,
    );
    if (candidate) {
      const already = cornerPicks.some((c) => sameCornerPick(c, candidate));
      if (already) {
        set({
          cornerPicks: cornerPicks.filter((c) => !sameCornerPick(c, candidate)),
          cornerActiveLineId: null,
          cornerActiveUv: null,
        });
      } else {
        set({
          cornerPicks: [...cornerPicks, candidate],
          cornerActiveLineId: lineId,
          cornerActiveUv: clickUv ?? null,
        });
      }
      return;
    }
    // Curve does not hook up to current active curve; start a new corner from this curve
    set({ cornerActiveLineId: lineId, cornerActiveUv: clickUv ?? null });
  },
  toggleNodeCorner: (corner) => {
    const { cornerPicks } = get();
    const exists = cornerPicks.some((c) => sameCornerPick(c, corner));
    set({
      cornerPicks: exists ? cornerPicks.filter((c) => !sameCornerPick(c, corner)) : [...cornerPicks, corner],
      cornerActiveLineId: null,
      cornerActiveUv: null,
    });
  },
  toggleCornerSwap: (index) => {
    const { cornerPicks } = get();
    if (index < 0 || index >= cornerPicks.length) return;
    set({
      cornerPicks: cornerPicks.map((pick, i) =>
        i === index ? { ...pick, swapped: !pick.swapped } : pick,
      ),
    });
  },
  clearCornerPicks: () => set({ cornerPicks: [], cornerActiveLineId: null, cornerActiveUv: null }),
  setCornerHover: (cornerHover) => set({ cornerHover }),
  setSketchFilletRadius: (value, source = 'type') =>
    set({
      sketchFilletRadius: value,
      sketchFilletRadiusTyped: source === 'type' ? true : get().sketchFilletRadiusTyped,
    }),
  setSketchFilletType: (sketchFilletType) =>
    set((s) => ({
      sketchFilletType,
      ...(sketchFilletType === 'twoDistances' && s.sketchFilletType !== 'twoDistances'
        ? { sketchFilletDist2: s.sketchFilletRadius }
        : {}),
    })),
  setSketchFilletDist2: (value, source = 'type') =>
    set({
      sketchFilletDist2: value,
      sketchFilletRadiusTyped: source === 'type' ? true : get().sketchFilletRadiusTyped,
    }),
  swapSketchFilletDistances: () => {
    const { sketchFilletRadius, sketchFilletDist2 } = get();
    set({
      sketchFilletRadius: sketchFilletDist2,
      sketchFilletDist2: sketchFilletRadius,
      sketchFilletRadiusTyped: true,
    });
  },
  setSketchFilletContinuity: (sketchFilletContinuity) => set({ sketchFilletContinuity }),
  setSketchFilletFullness: (fullness) =>
    set({ sketchFilletFullness: Math.max(0.25, Math.min(1.65, fullness)) }),
  setSketchFilletSkew: (skew) =>
    set({ sketchFilletSkew: Math.max(-0.75, Math.min(0.75, skew)) }),
  toggleSketchFilletPrintFlip: () => set((s) => ({ sketchFilletPrintFlip: !s.sketchFilletPrintFlip })),
  setSketchFilletPrintAngle: (angleDeg) =>
    set({ sketchFilletPrintAngle: Math.max(15, Math.min(75, Math.round(angleDeg))) }),
  setChamferMode: (chamferMode) => set({ chamferMode }),
  setChamferDist1: (value, source = 'type') =>
    set({
      chamferDist1: value,
      chamferDistTyped: source === 'type' ? true : get().chamferDistTyped,
    }),
  setChamferDist2: (value, source = 'type') =>
    set({
      chamferDist2: value,
      chamferDistTyped: source === 'type' ? true : get().chamferDistTyped,
    }),
  swapChamferDistances: () => {
    const { chamferDist1, chamferDist2 } = get();
    set({
      chamferDist1: chamferDist2,
      chamferDist2: chamferDist1,
      chamferDistTyped: true,
    });
  },
  confirmSketchFillet: () => {
    const {
      sketchId,
      cornerPicks,
      sketchFilletRadius,
      sketchFilletType,
      sketchFilletDist2,
      sketchFilletContinuity,
      sketchFilletFullness,
      sketchFilletSkew,
      sketchFilletPrintFlip,
      sketchFilletPrintAngle,
    } = get();
    if (!sketchId || cornerPicks.length === 0) return false;
    const doc = useDocumentStore.getState().document;
    const rawSketch = sketchById(doc, sketchId);
    if (!rawSketch) return false;
    const ctx = parameterContext(doc);
    const sk = sketchForCornerTool(rawSketch, get().editingCornerId, ctx);
    const parseLen = (raw: string) => {
      try {
        return lengthMm(raw || '0', ctx);
      } catch {
        return Number(raw);
      }
    };
    const r = parseLen(sketchFilletRadius);
    const d2 = sketchFilletType === 'twoDistances' ? parseLen(sketchFilletDist2) : r;
    if (!Number.isFinite(r) || r <= 0.02) return false;
    if (sketchFilletType === 'twoDistances' && (!Number.isFinite(d2) || d2 <= 0.02)) return false;
    const filletOpts: SketchFilletOptions = {
      filletType: sketchFilletType,
      distance2: d2,
      continuity: sketchFilletContinuity,
      fullness: sketchFilletFullness,
      skew: sketchFilletSkew,
      printFlip: sketchFilletPrintFlip,
      printAngle: sketchFilletPrintAngle,
    };
    if (!previewFilletCorners(sk, cornerPicks, r, ctx, filletOpts).valid) return false;
    dispatchSketch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        corners: cornerPicks,
        radius: r,
        ...(sketchFilletType !== 'constant' ? { filletType: sketchFilletType } : {}),
        ...(sketchFilletType === 'twoDistances' ? { distance2: d2 } : {}),
        ...(sketchFilletContinuity !== 'circular' ? { continuity: sketchFilletContinuity } : {}),
        ...(sketchFilletContinuity === 'custom' ? { fullness: sketchFilletFullness } : {}),
        ...(sketchFilletContinuity === 'custom' && Math.abs(sketchFilletSkew) > 1e-3 ? { skew: sketchFilletSkew } : {}),
        ...(sketchFilletContinuity === 'print' && sketchFilletPrintFlip ? { printFlip: true } : {}),
        ...(sketchFilletContinuity === 'print' && Math.abs(sketchFilletPrintAngle - 45) > 0.05
          ? { printAngle: sketchFilletPrintAngle }
          : {}),
        ...(get().editingCornerId ? { cornerId: get().editingCornerId } : {}),
      },
      meta: { source: 'ui', label: 'Sketch Fillet' },
    });
    useSelectionStore.getState().hoverCurve(null);
    useSelectionStore.getState().clearCurves();
    get().cancel();
    return true;
  },
  confirmChamfer: () => {
    const { sketchId, cornerPicks, chamferMode, chamferDist1, chamferDist2 } = get();
    if (!sketchId || cornerPicks.length === 0) return false;
    const doc = useDocumentStore.getState().document;
    const rawSketch = sketchById(doc, sketchId);
    if (!rawSketch) return false;
    const ctx = parameterContext(doc);
    const sk = sketchForCornerTool(rawSketch, get().editingCornerId, ctx);
    const parseLen = (raw: string) => {
      try {
        return lengthMm(raw || '0', ctx);
      } catch {
        return Number(raw);
      }
    };
    const d1 = parseLen(chamferDist1);
    const d2 = chamferMode === 'equal' ? d1 : parseLen(chamferDist2);
    if (!Number.isFinite(d1) || d1 <= 0.02) return false;
    if (chamferMode === 'twoDistance' && (!Number.isFinite(d2) || d2 <= 0.02)) return false;
    if (!computeChamferGeometry(sk, cornerPicks, chamferMode, d1, d2, ctx)) return false;
    dispatchSketch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: cornerPicks,
        mode: chamferMode,
        distance1: d1,
        ...(chamferMode === 'twoDistance' ? { distance2: d2 } : {}),
        ...(get().editingCornerId ? { cornerId: get().editingCornerId } : {}),
      },
      meta: { source: 'ui', label: 'Sketch Chamfer' },
    });
    useSelectionStore.getState().hoverCurve(null);
    useSelectionStore.getState().clearCurves();
    get().cancel();
    return true;
  },
  editCorner: (sketchId, cornerId) => {
    const sketch = sketchById(useDocumentStore.getState().document, sketchId);
    const relation = sketch?.cornerRelations?.find((item) => item.id === cornerId);
    if (!sketch || !relation) return false;
    if (
      get().sketchId !== sketchId ||
      get().mode === 'idle' ||
      get().mode === 'pick-plane' ||
      get().mode === 'pick-sketch'
    ) {
      get().openSketch(sketchId, true);
    }
    const spacingText = (value: number | undefined) => {
      const n = value ?? 0;
      const rounded = Math.round(n * 1000) / 1000;
      return String(rounded);
    };
    const picks = relation.corners.map((corner) => ({ ...corner }));
    if (relation.kind === 'chamfer') {
      armDraw(set, get, 'chamfer');
      set({
        editingCornerId: relation.id,
        cornerPicks: picks,
        cornerActiveLineId: null,
        cornerActiveUv: null,
        cornerHover: null,
        chamferMode: relation.mode ?? 'equal',
        chamferDist1: spacingText(relation.distance1),
        chamferDist2: spacingText(relation.distance2 ?? relation.distance1),
        chamferDistTyped: true,
      });
      return get().mode === 'draw' && get().tool === 'chamfer';
    }
    armDraw(set, get, 'sketchFillet');
    set({
      editingCornerId: relation.id,
      cornerPicks: picks,
      cornerActiveLineId: null,
      cornerActiveUv: null,
      cornerHover: null,
      sketchFilletRadius: spacingText(relation.radius),
      sketchFilletRadiusTyped: true,
      sketchFilletType: relation.filletType ?? 'constant',
      sketchFilletDist2: spacingText(relation.distance2 ?? relation.radius),
      sketchFilletContinuity: relation.continuity ?? 'circular',
      sketchFilletFullness: relation.fullness ?? 1,
      sketchFilletSkew: relation.skew ?? 0,
      sketchFilletPrintFlip: Boolean(relation.printFlip),
      sketchFilletPrintAngle: relation.printAngle ?? 45,
    });
    return get().mode === 'draw' && get().tool === 'sketchFillet';
  },
  startSketchMove: () => {
    const sketchId = ensureSketchForModifyTool(set, get, 'sketchMove');
    if (!sketchId) {
      set({
        sketchMoveIds: [],
        sketchMovePivot: null,
        sketchMovePickPivot: false,
        sketchMoveTx: 0,
        sketchMoveTy: 0,
        sketchMoveAngle: 0,
        sketchMoveCopy: false,
        sketchMoveActiveEdit: null,
        sketchMoveEditText: '0',
      });
      return;
    }
    const selectedIds = curvesOf(useSelectionStore.getState().items).flatMap((c) =>
      c.kind === 'line' && c.sketchId === sketchId ? [c.lineId] : [],
    );
    const uniqueIds = [...new Set(selectedIds)];
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId);
    const pivot =
      sk && uniqueIds.length > 0
        ? computeSketchMovePivot(sk, uniqueIds, parameterContext(doc))
        : null;
    useSelectionStore.getState().clearCurves();
    armDraw(set, get, 'sketchMove');
    set({
      sketchMoveIds: uniqueIds,
      sketchMovePivot: pivot,
      sketchMovePickPivot: false,
      sketchMoveTx: 0,
      sketchMoveTy: 0,
      sketchMoveAngle: 0,
      sketchMoveCopy: false,
      sketchMoveActiveEdit: null,
      sketchMoveEditText: '0',
    });
  },
  toggleSketchMoveId: (id, deselectOnly = false) => {
    const { sketchId, sketchMoveIds } = get();
    if (!sketchId) return;
    const exists = sketchMoveIds.includes(id);
    if (deselectOnly && !exists) return;
    const nextIds = exists ? sketchMoveIds.filter((item) => item !== id) : [...sketchMoveIds, id];
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId);
    const pivot =
      sk && nextIds.length > 0
        ? computeSketchMovePivot(sk, nextIds, parameterContext(doc))
        : null;
    set({
      sketchMoveIds: nextIds,
      sketchMovePivot: pivot,
      sketchMovePickPivot: false,
    });
  },
  setSketchMoveIds: (ids, additive = false) => {
    const { sketchId, sketchMoveIds } = get();
    if (!sketchId) return;
    const nextIds = additive
      ? [...new Set([...sketchMoveIds, ...ids])]
      : [...new Set(ids)];
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId);
    const pivot =
      sk && nextIds.length > 0
        ? computeSketchMovePivot(sk, nextIds, parameterContext(doc))
        : null;
    set({
      sketchMoveIds: nextIds,
      sketchMovePivot: pivot,
      sketchMovePickPivot: false,
    });
  },
  clearSketchMoveIds: () => {
    set({
      sketchMoveIds: [],
      sketchMovePivot: null,
      sketchMovePickPivot: false,
      sketchMoveTx: 0,
      sketchMoveTy: 0,
      sketchMoveAngle: 0,
      sketchMoveActiveEdit: null,
      sketchMoveEditText: '0',
    });
  },
  setSketchMovePickPivot: (sketchMovePickPivot) => set({ sketchMovePickPivot }),
  setSketchMovePivot: (uv) => set({ sketchMovePivot: uv, sketchMovePickPivot: false }),
  setSketchMoveCopy: (sketchMoveCopy) => set({ sketchMoveCopy }),
  setSketchMoveDelta: (patch) =>
    set((state) => ({
      sketchMoveTx: patch.tx !== undefined ? patch.tx : state.sketchMoveTx,
      sketchMoveTy: patch.ty !== undefined ? patch.ty : state.sketchMoveTy,
      sketchMoveAngle: patch.angle !== undefined ? patch.angle : state.sketchMoveAngle,
    })),
  setSketchMoveActiveEdit: (edit) =>
    set({
      sketchMoveActiveEdit: edit,
      ...(edit
        ? {
            sketchMoveEditText: String(
              Math.round(edit.value * (edit.kind === 'rotate' ? 100 : 1000)) /
                (edit.kind === 'rotate' ? 100 : 1000),
            ),
          }
        : {}),
    }),
  setSketchMoveEditText: (text) => {
    const { sketchMoveActiveEdit } = get();
    set({ sketchMoveEditText: text });
    if (!sketchMoveActiveEdit) return;
    const doc = useDocumentStore.getState().document;
    let parsed = Number(text);
    if (!Number.isFinite(parsed)) {
      try {
        parsed =
          sketchMoveActiveEdit.kind === 'rotate'
            ? Number(text.trim())
            : lengthMm(text.trim(), parameterContext(doc));
      } catch {
        return;
      }
    }
    if (!Number.isFinite(parsed)) return;
    if (sketchMoveActiveEdit.kind === 'rotate') {
      set({
        sketchMoveAngle: parsed,
        sketchMoveActiveEdit: { ...sketchMoveActiveEdit, value: parsed },
      });
    } else if (sketchMoveActiveEdit.axis === 0) {
      set({
        sketchMoveTx: parsed,
        sketchMoveActiveEdit: { ...sketchMoveActiveEdit, value: parsed },
      });
    } else if (sketchMoveActiveEdit.axis === 1) {
      set({
        sketchMoveTy: parsed,
        sketchMoveActiveEdit: { ...sketchMoveActiveEdit, value: parsed },
      });
    }
  },
  bumpSketchMoveDragSeq: () => set((s) => ({ sketchMoveDragSeq: s.sketchMoveDragSeq + 1 })),
  confirmSketchMove: () => {
    const {
      sketchId,
      sketchMoveIds,
      sketchMovePivot,
      sketchMoveTx,
      sketchMoveTy,
      sketchMoveAngle,
      sketchMoveCopy,
    } = get();
    if (!sketchId || sketchMoveIds.length === 0) return false;
    const hasDelta =
      Math.abs(sketchMoveTx) > 1e-6 ||
      Math.abs(sketchMoveTy) > 1e-6 ||
      Math.abs(sketchMoveAngle) > 1e-4;
    if (!hasDelta) {
      get().cancel();
      return false;
    }
    const pivot = sketchMovePivot ?? [0, 0];
    dispatchSketch({
      type: 'sketch.moveCopy',
      version: 1,
      params: {
        sketch: sketchId,
        entityIds: sketchMoveIds,
        pivot,
        tx: sketchMoveTx,
        ty: sketchMoveTy,
        angle: sketchMoveAngle,
        copy: sketchMoveCopy,
      },
      meta: { source: 'ui', label: sketchMoveCopy ? 'Copy Sketch' : 'Move Sketch' },
    });
    useSelectionStore.getState().hoverCurve(null);
    useSelectionStore.getState().clearCurves();
    get().cancel();
    return true;
  },
  startPatternRect: () => {
    const sketchId = ensureSketchForModifyTool(set, get, 'patternRect');
    if (!sketchId) {
      set({
        editingPatternId: null,
        patternEditDirs: null,
        patternObjectIds: [],
        patternMode: 'distance',
        patternStepType: 'total',
        patternPick: 'objects',
        patternCount1: 3,
        patternDist1: '0',
        patternCount2: 3,
        patternDist2: '0',
        patternDistTyped: false,
        patternAxis1Start: null,
        patternAxis1End: null,
        patternAxis2Start: null,
        patternAxis2End: null,
        patternAxis1Dir: null,
        patternAxis2Dir: null,
        patternAxisSwap: false,
        patternArrowOrdered: false,
      });
      return;
    }
    const selectedIds = curvesOf(useSelectionStore.getState().items).flatMap((c) =>
      c.kind === 'line' && c.sketchId === sketchId ? [c.lineId] : [],
    );
    const uniqueIds = [...new Set(selectedIds)];
    useSelectionStore.getState().clearCurves();
    armDraw(set, get, 'patternRect');
    set({
      editingPatternId: null,
      patternEditDirs: null,
      patternObjectIds: uniqueIds,
      patternSolidEdges: [],
      patternMode: 'distance',
      patternStepType: 'total',
      patternPick: 'objects',
      patternCount1: 3,
      patternDist1: '0',
      patternCount2: 3,
      patternDist2: '0',
      patternDistTyped: false,
      patternAxis1Start: null,
      patternAxis1End: null,
      patternAxis2Start: null,
      patternAxis2End: null,
      patternAxis1Dir: null,
      patternAxis2Dir: null,
      patternAxisSwap: false,
      patternArrowOrdered: false,
    });
  },
  togglePatternSolidEdge: (edge, deselectOnly = false) => {
    const prev = get().patternSolidEdges;
    const has = prev.some((item) => sameSolidEdge(item, edge));
    if (deselectOnly) {
      if (has) set({ patternSolidEdges: prev.filter((item) => !sameSolidEdge(item, edge)) });
      return;
    }
    set({
      patternSolidEdges: has
        ? prev.filter((item) => !sameSolidEdge(item, edge))
        : [...prev, edge],
    });
  },
  togglePatternObject: (id, deselectOnly = false) => {
    const prev = get().patternObjectIds;
    const has = prev.includes(id);
    if (deselectOnly) {
      if (has) set({ patternObjectIds: prev.filter((item) => item !== id) });
      return;
    }
    set({
      patternObjectIds: has ? prev.filter((item) => item !== id) : [...prev, id],
    });
  },
  setPatternObjectIds: (ids, additive = false) => {
    const prev = get().patternObjectIds;
    const nextIds = additive ? [...new Set([...prev, ...ids])] : [...new Set(ids)];
    set({ patternObjectIds: nextIds });
  },
  clearPatternObjects: () =>
    set({
      patternObjectIds: [],
      patternSolidEdges: [],
      patternPick: 'objects',
    }),
  setPatternMode: (patternMode) => {
    const state = get();
    const leavingFirst = state.patternMode === 'first';
    // Distance fields and axis picks mean something different in First Point mode
    // (one translation per axis), so switching in or out of it starts clean.
    const clears =
      patternMode === 'first' || leavingFirst
        ? {
            patternAxis1Start: null,
            patternAxis1End: null,
            patternAxis2Start: null,
            patternAxis2End: null,
            patternAxis1Dir: null,
            patternAxis2Dir: null,
            patternDist1: '0',
            patternDist2: '0',
            patternDistTyped: false,
          }
        : {};
    // A fresh mode gets a fresh arrow order; the first drag names Axis 1 again.
    const order = { patternAxisSwap: false, patternArrowOrdered: false, patternEditDirs: null };
    const hasObjects = state.patternObjectIds.length > 0 || state.patternSolidEdges.length > 0;
    if (patternMode === 'first') {
      set({
        ...clears,
        ...order,
        patternMode,
        patternPick: !hasObjects ? 'objects' : 'axis1Start',
      });
      return;
    }
    if (patternMode === 'points') {
      const nextPick: PatternPickMode =
        !hasObjects
          ? 'objects'
          : leavingFirst
            ? 'axis1Start'
            : !state.patternAxis1Start
              ? 'axis1Start'
              : !state.patternAxis1End
                ? 'axis1End'
                : !state.patternAxis2Start
                  ? 'axis2Start'
                  : !state.patternAxis2End
                    ? 'axis2End'
                    : 'objects';
      set({ ...clears, ...order, patternMode, patternPick: nextPick });
      return;
    }
    if (patternMode === 'distance' && state.patternMode === 'points') {
      const hasPoints =
        Boolean(state.patternAxis1Start && state.patternAxis1End) ||
        Boolean(state.patternAxis2Start && state.patternAxis2End);
      if (hasPoints && state.sketchId && hasObjects) {
        const doc = useDocumentStore.getState().document;
        const sk = sketchById(doc, state.sketchId);
        if (sk) {
          const ctx = parameterContext(doc);
          const virt = withVirtualSolidEdges(sk, state.patternSolidEdges);
          const { axes } = computePatternAxisOffsets(
            virt.sketch,
            [...state.patternObjectIds, ...virt.solidIds],
            {
              mode: 'points',
              count1: state.patternCount1,
              distance1: 0,
              count2: state.patternCount2,
              distance2: 0,
              axis1Start: state.patternAxis1Start?.uv ?? null,
              axis1End: state.patternAxis1End?.uv ?? null,
              axis2Start: state.patternAxis2Start?.uv ?? null,
              axis2End: state.patternAxis2End?.uv ?? null,
            },
            ctx,
          );
          const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
          set({
            patternMode,
            patternPick: 'objects',
            patternStepType: 'spacing',
            patternCount1: axes.count1,
            patternDist1: fmt(axes.spacing1),
            patternCount2: axes.count2,
            patternDist2: fmt(axes.spacing2),
            patternDistTyped: true,
            patternEditDirs: { dir1: axes.dir1, dir2: axes.dir2 },
            patternAxisSwap: false,
            patternArrowOrdered: true,
          });
          return;
        }
      }
    }
    set({ ...clears, ...order, patternMode, patternPick: 'objects' });
  },
  notePatternArrowAxis: (axis) => {
    const state = get();
    if (state.patternMode !== 'distance' || state.patternArrowOrdered) return;
    if (axis === 1) {
      set({ patternArrowOrdered: true, patternEditDirs: null });
      return;
    }
    // The vertical arrow was grabbed first: it becomes Axis 1, and its count and
    // distance travel with it so the first field row stays its own direction.
    set({
      patternArrowOrdered: true,
      patternAxisSwap: true,
      patternEditDirs: null,
      patternCount1: state.patternCount2,
      patternCount2: state.patternCount1,
      patternDist1: state.patternDist2,
      patternDist2: state.patternDist1,
    });
  },
  setPatternStepType: (patternStepType) => set({ patternStepType }),
  setPatternPick: (patternPick) => set({ patternPick }),
  setPatternCount1: (count) =>
    set({ patternCount1: Math.max(1, Math.min(100, Math.round(count || 1))) }),
  setPatternDist1: (value, source = 'type') => {
    const state = get();
    const patch: Partial<SketchState> = {
      patternDist1: value,
      patternDistTyped: source === 'type' ? true : state.patternDistTyped,
    };
    if (state.patternMode === 'first') {
      const end = resizeFirstPointPick(state.patternAxis1Start, state.patternAxis1Dir, value);
      if (end) patch.patternAxis1End = end;
    }
    set(patch);
  },
  setPatternCount2: (count) =>
    set({ patternCount2: Math.max(1, Math.min(100, Math.round(count || 1))) }),
  setPatternDist2: (value, source = 'type') => {
    const state = get();
    const patch: Partial<SketchState> = {
      patternDist2: value,
      patternDistTyped: source === 'type' ? true : state.patternDistTyped,
    };
    if (state.patternMode === 'first') {
      const end = resizeFirstPointPick(state.patternAxis2Start, state.patternAxis2Dir, value);
      if (end) patch.patternAxis2End = end;
    }
    set(patch);
  },
  pickPatternPoint: (pick) => {
    const state = get();
    const doc = useDocumentStore.getState().document;
    const sk = state.sketchId ? sketchById(doc, state.sketchId) : null;
    const ctx = parameterContext(doc);

    if (state.patternMode === 'first') {
      const distance = (from: PatternPointPick, to: PatternPointPick) =>
        formatSketchMm(Math.hypot(to.uv[0] - from.uv[0], to.uv[1] - from.uv[1]));
      if (state.patternPick === 'axis1Start') {
        set({
          patternAxis1Start: pick,
          patternAxis1End: null,
          patternAxis1Dir: null,
          patternPick: 'axis1End',
        });
      } else if (state.patternPick === 'axis1End' && state.patternAxis1Start) {
        const from = state.patternAxis1Start;
        const dx = pick.uv[0] - from.uv[0];
        const dy = pick.uv[1] - from.uv[1];
        const length = Math.hypot(dx, dy);
        set({
          patternAxis1End: pick,
          patternAxis1Dir: length > 1e-9 ? [dx / length, dy / length] : null,
          patternPick: 'axis2Start',
          patternDist1: distance(from, pick),
        });
      } else if (state.patternPick === 'axis2Start') {
        set({
          patternAxis2Start: pick,
          patternAxis2End: null,
          patternAxis2Dir: null,
          patternPick: 'axis2End',
        });
      } else if (state.patternPick === 'axis2End' && state.patternAxis2Start) {
        const from = state.patternAxis2Start;
        const dx = pick.uv[0] - from.uv[0];
        const dy = pick.uv[1] - from.uv[1];
        const length = Math.hypot(dx, dy);
        set({
          patternAxis2End: pick,
          patternAxis2Dir: length > 1e-9 ? [dx / length, dy / length] : null,
          patternPick: 'objects',
          patternDist2: distance(from, pick),
        });
      }
      return;
    }

    if (state.patternPick === 'axis1Start' || (!state.patternAxis1Start && state.patternPick !== 'axis1End' && state.patternPick !== 'axis2Start' && state.patternPick !== 'axis2End')) {
      set({
        patternAxis1Start: pick,
        patternAxis1End: null,
        patternPick: 'axis1End',
      });
      return;
    }
    if (state.patternPick === 'axis1End' && state.patternAxis1Start) {
      const resolved = resolveTwoPickSpan(sk, state.patternAxis1Start, pick, ctx);
      set({
        patternAxis1Start: {
          uv: resolved.start,
          lineId: state.patternAxis1Start.lineId,
          anchor: state.patternAxis1Start.anchor,
        },
        patternAxis1End: {
          uv: resolved.end,
          lineId: pick.lineId,
          anchor: pick.anchor,
        },
        patternPick: 'axis2Start',
      });
      return;
    }
    if (state.patternPick === 'axis2Start') {
      set({
        patternAxis2Start: pick,
        patternAxis2End: null,
        patternPick: 'axis2End',
      });
      return;
    }
    if (state.patternPick === 'axis2End' && state.patternAxis2Start) {
      const resolved = resolveTwoPickSpan(sk, state.patternAxis2Start, pick, ctx);
      set({
        patternAxis2Start: {
          uv: resolved.start,
          lineId: state.patternAxis2Start.lineId,
          anchor: state.patternAxis2Start.anchor,
        },
        patternAxis2End: {
          uv: resolved.end,
          lineId: pick.lineId,
          anchor: pick.anchor,
        },
        patternPick: 'objects',
      });
    }
  },
  pickPatternDirectionAxis: (slot, dir) => {
    const state = get();
    const len = Math.hypot(dir[0], dir[1]);
    if (len < 1e-6) return;
    let u: [number, number] = [dir[0] / len, dir[1] / len];
    const currentDirs = activePatternDistanceDirs(state.patternEditDirs, state.patternAxisSwap);
    const prevBase = slot === 1 ? currentDirs.dir1 : currentDirs.dir2;
    const rawDist = slot === 1 ? state.patternDist1 : state.patternDist2;
    const distNum = Number.parseFloat(String(rawDist || '0').replace(/mm$/i, ''));
    // Preserve half-space if this axis is already dragged so adjusting angle never flips copies 180°
    if (Number.isFinite(distNum) && Math.abs(distNum) > 1e-4) {
      const dot = u[0] * prevBase[0] + u[1] * prevBase[1];
      if (dot < -0.1) u = [-u[0], -u[1]];
    }
    if (slot === 1) {
      const dir2: [number, number] = state.patternAxis2Dir ?? [-u[1], u[0]];
      set({
        patternAxis1Dir: u,
        patternEditDirs: { dir1: u, dir2 },
        patternArrowOrdered: true,
        patternPick: 'objects',
      });
    } else {
      const dir1: [number, number] = state.patternAxis1Dir ?? currentDirs.dir1;
      set({
        patternAxis2Dir: u,
        patternEditDirs: { dir1, dir2: u },
        patternArrowOrdered: true,
        patternPick: 'objects',
      });
    }
  },
  clearPatternDirectionAxis: (slot) => {
    const state = get();
    if (slot === 1) {
      if (state.patternAxis2Dir) {
        const base = activePatternDistanceDirs(null, state.patternAxisSwap);
        set({
          patternAxis1Dir: null,
          patternEditDirs: { dir1: base.dir1, dir2: state.patternAxis2Dir },
          patternPick: 'objects',
        });
      } else {
        set({
          patternAxis1Dir: null,
          patternEditDirs: null,
          patternPick: 'objects',
        });
      }
    } else {
      if (state.patternAxis1Dir) {
        const d1 = state.patternAxis1Dir;
        set({
          patternAxis2Dir: null,
          patternEditDirs: { dir1: d1, dir2: [-d1[1], d1[0]] },
          patternPick: 'objects',
        });
      } else {
        set({
          patternAxis2Dir: null,
          patternEditDirs: null,
          patternPick: 'objects',
        });
      }
    }
  },
  clearPatternAxis1: () =>
    set({
      patternAxis1Start: null,
      patternAxis1End: null,
      patternAxis1Dir: null,
      patternPick: 'axis1Start',
    }),
  clearPatternAxis2: () =>
    set({
      patternAxis2Start: null,
      patternAxis2End: null,
      patternAxis2Dir: null,
      patternPick: 'axis2Start',
    }),
  confirmPatternRect: () => {
    const {
      sketchId,
      patternObjectIds,
      patternSolidEdges,
      patternMode,
      patternStepType,
      patternCount1,
      patternDist1,
      patternCount2,
      patternDist2,
      patternAxis1Start,
      patternAxis1End,
      patternAxis2Start,
      patternAxis2End,
    } = get();
    if (!sketchId || (patternObjectIds.length === 0 && patternSolidEdges.length === 0)) return false;
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId);
    if (!sk) return false;
    const ctx = parameterContext(doc);
    let d1 = 0;
    let d2 = 0;
    try {
      d1 = lengthMm(patternDist1 || '0', ctx);
    } catch {
      const n = Number(patternDist1);
      d1 = Number.isFinite(n) ? n : 0;
    }
    try {
      d2 = lengthMm(patternDist2 || '0', ctx);
    } catch {
      const n = Number(patternDist2);
      d2 = Number.isFinite(n) ? n : 0;
    }
    const { dir1, dir2 } = activePatternDistanceDirs(get().patternEditDirs, get().patternAxisSwap);
    const { offsets } = computePatternAxisOffsets(
      sk,
      patternObjectIds,
      {
        mode: patternMode,
        count1: patternCount1,
        distance1: d1,
        dir1,
        count2: patternCount2,
        distance2: d2,
        dir2,
        stepType: patternStepType,
        axis1Start: patternAxis1Start?.uv ?? null,
        axis1End: patternAxis1End?.uv ?? null,
        axis2Start: patternAxis2Start?.uv ?? null,
        axis2End: patternAxis2End?.uv ?? null,
      },
      ctx,
    );
    if (offsets.length === 0) return false;
    const commands: Parameters<ReturnType<typeof useDocumentStore.getState>['dispatch']>[0][] = [];
    const allEntityIds = [...patternObjectIds];
    for (const edge of patternSolidEdges) {
      const built = buildProjectSolidEdgeCommand(
        doc,
        sketchId,
        edge.pts,
        { bodyId: edge.bodyId, edgeName: edge.edgeName },
        { construction: false, fixed: true, implicitHost: true },
      );
      if (built) {
        if (built.command) commands.push(built.command as typeof commands[number]);
        if (!allEntityIds.includes(built.id)) allEntityIds.push(built.id);
      }
    }
    if (allEntityIds.length === 0) return false;
    commands.push({
      type: 'sketch.patternRect',
      version: 1,
      params: {
        sketch: sketchId,
        entityIds: allEntityIds,
        mode: patternMode,
        count1: patternCount1,
        distance1: d1,
        dir1,
        count2: patternCount2,
        distance2: d2,
        dir2,
        stepType: patternStepType,
        axis1Start: patternAxis1Start?.uv ?? null,
        axis1End: patternAxis1End?.uv ?? null,
        axis2Start: patternAxis2Start?.uv ?? null,
        axis2End: patternAxis2End?.uv ?? null,
        axis1StartRef: patternAxis1Start?.anchor ?? (patternAxis1Start?.lineId ? { kind: 'line', lineId: patternAxis1Start.lineId } : null),
        axis1EndRef: patternAxis1End?.anchor ?? (patternAxis1End?.lineId ? { kind: 'line', lineId: patternAxis1End.lineId } : null),
        axis2StartRef: patternAxis2Start?.anchor ?? (patternAxis2Start?.lineId ? { kind: 'line', lineId: patternAxis2Start.lineId } : null),
        axis2EndRef: patternAxis2End?.anchor ?? (patternAxis2End?.lineId ? { kind: 'line', lineId: patternAxis2End.lineId } : null),
        ...(get().editingPatternId ? { patternId: get().editingPatternId } : {}),
      },
      meta: { source: 'ui', label: 'Rectangular Pattern' },
    });
    dispatchSketchTransaction('Rectangular Pattern', commands);
    useSelectionStore.getState().hoverCurve(null);
    useSelectionStore.getState().clearCurves();
    get().cancel();
    return true;
  },
  startPatternCirc: () => {
    const sketchId = ensureSketchForModifyTool(set, get, 'patternCirc');
    if (!sketchId) {
      set({
        editingPatternId: null,
        patternEditDirs: null,
        patternCircObjectIds: [],
        patternCircSolidEdges: [],
        patternCircCenter: null,
        patternCircCount: 3,
        patternCircType: 'full',
        patternCircAngle: '180',
        patternCircFlip: false,
        patternCircPick: 'objects',
        patternCircCenterHover: null,
      });
      return;
    }
    const selectedIds = curvesOf(useSelectionStore.getState().items).flatMap((c) =>
      c.kind === 'line' && c.sketchId === sketchId ? [c.lineId] : [],
    );
    const uniqueIds = [...new Set(selectedIds)];
    useSelectionStore.getState().clearCurves();
    armDraw(set, get, 'patternCirc');
    set({
      editingPatternId: null,
      patternEditDirs: null,
      patternCircObjectIds: uniqueIds,
      patternCircCenter: null,
      patternCircCount: 3,
      patternCircType: 'full',
      patternCircAngle: '180',
      patternCircFlip: false,
      patternCircPick: uniqueIds.length > 0 ? 'center' : 'objects',
      patternCircCenterHover: null,
    });
  },
  togglePatternCircSolidEdge: (edge, deselectOnly = false) => {
    const prev = get().patternCircSolidEdges;
    const has = prev.some((item) => sameSolidEdge(item, edge));
    if (deselectOnly) {
      if (has) set({ patternCircSolidEdges: prev.filter((item) => !sameSolidEdge(item, edge)) });
      return;
    }
    set({
      patternCircSolidEdges: has
        ? prev.filter((item) => !sameSolidEdge(item, edge))
        : [...prev, edge],
    });
  },
  togglePatternCircObject: (id, deselectOnly = false) => {
    const prev = get().patternCircObjectIds;
    const has = prev.includes(id);
    if (deselectOnly) {
      if (has) set({ patternCircObjectIds: prev.filter((item) => item !== id) });
      return;
    }
    set({
      patternCircObjectIds: has ? prev.filter((item) => item !== id) : [...prev, id],
    });
  },
  setPatternCircObjectIds: (ids, additive = false) => {
    const prev = get().patternCircObjectIds;
    const nextIds = additive ? [...new Set([...prev, ...ids])] : [...new Set(ids)];
    set({ patternCircObjectIds: nextIds });
  },
  clearPatternCircObjects: () =>
    set({
      patternCircObjectIds: [],
      patternCircSolidEdges: [],
      patternCircPick: 'objects',
    }),
  setPatternCircPick: (patternCircPick) => set({ patternCircPick }),
  setPatternCircCenterHover: (patternCircCenterHover) => {
    const cur = get().patternCircCenterHover;
    if (cur === patternCircCenterHover) return;
    if (
      cur &&
      patternCircCenterHover &&
      cur[0] === patternCircCenterHover[0] &&
      cur[1] === patternCircCenterHover[1]
    ) {
      return;
    }
    set({ patternCircCenterHover });
  },
  setPatternCircCenter: (patternCircCenter) =>
    set({
      patternCircCenter,
      patternCircPick: patternCircCenter ? 'objects' : 'center',
    }),
  movePatternCircCenter: (patternCircCenter) => set({ patternCircCenter }),
  setPatternCircCount: (count) =>
    set({ patternCircCount: Math.max(1, Math.min(100, Math.round(count || 1))) }),
  setPatternCircType: (patternCircType) => set({ patternCircType }),
  setPatternCircAngle: (patternCircAngle) => set({ patternCircAngle }),
  flipPatternCirc: () => set({ patternCircFlip: !get().patternCircFlip }),
  confirmPatternCirc: () => {
    const {
      sketchId,
      patternCircObjectIds,
      patternCircSolidEdges,
      patternCircCenter,
      patternCircCount,
      patternCircType,
      patternCircAngle,
      patternCircFlip,
    } = get();
    if (!sketchId || (patternCircObjectIds.length === 0 && patternCircSolidEdges.length === 0) || !patternCircCenter) return false;
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId);
    if (!sk) return false;
    const n = Number(patternCircAngle);
    const angleDeg = Number.isFinite(n) ? n : 180;
    const angles = computePatternCircAngles(
      patternCircCount,
      patternCircType,
      angleDeg,
      patternCircFlip,
    );
    if (angles.length === 0) return false;
    const commands: Parameters<ReturnType<typeof useDocumentStore.getState>['dispatch']>[0][] = [];
    const allEntityIds = [...patternCircObjectIds];
    for (const edge of patternCircSolidEdges) {
      const built = buildProjectSolidEdgeCommand(
        doc,
        sketchId,
        edge.pts,
        { bodyId: edge.bodyId, edgeName: edge.edgeName },
        { construction: false, fixed: true, implicitHost: true },
      );
      if (built) {
        if (built.command) commands.push(built.command as typeof commands[number]);
        if (!allEntityIds.includes(built.id)) allEntityIds.push(built.id);
      }
    }
    if (allEntityIds.length === 0) return false;
    commands.push({
      type: 'sketch.patternCirc',
      version: 1,
      params: {
        sketch: sketchId,
        entityIds: allEntityIds,
        center: patternCircCenter,
        count: patternCircCount,
        type: patternCircType,
        angle: angleDeg,
        flip: patternCircFlip,
        ...(get().editingPatternId ? { patternId: get().editingPatternId } : {}),
      },
      meta: { source: 'ui', label: 'Circular Pattern' },
    });
    dispatchSketchTransaction('Circular Pattern', commands);
    useSelectionStore.getState().hoverCurve(null);
    useSelectionStore.getState().clearCurves();
    get().cancel();
    return true;
  },
  editPattern: (sketchId, patternId) => {
    const sketch = sketchById(useDocumentStore.getState().document, sketchId);
    const pattern = sketch?.patterns?.find((item) => item.id === patternId);
    if (!sketch || !pattern) return false;
    if (
      get().sketchId !== sketchId ||
      get().mode === 'idle' ||
      get().mode === 'pick-plane' ||
      get().mode === 'pick-sketch'
    ) {
      get().openSketch(sketchId, true);
    }
    const spacingText = (value: number | undefined) => {
      const n = value ?? 0;
      const rounded = Math.round(n * 1000) / 1000;
      return String(rounded);
    };
    if (pattern.kind === 'circ') {
      armDraw(set, get, 'patternCirc');
      set({
        editingPatternId: pattern.id,
        patternEditDirs: null,
        patternCircObjectIds: [...pattern.sourceIds],
        patternCircCenter: pattern.center ?? null,
        patternCircCount: pattern.count ?? 1,
        patternCircType: pattern.circType ?? 'full',
        patternCircAngle: spacingText(pattern.angle),
        patternCircFlip: Boolean(pattern.flip),
        patternCircPick: 'objects',
      });
      return get().mode === 'draw' && get().tool === 'patternCirc';
    }
    armDraw(set, get, 'patternRect');
    const isPoints =
      pattern.rectMode === 'points' &&
      Boolean(
        (pattern.axis1Start && pattern.axis1End) ||
        (pattern.axis2Start && pattern.axis2End),
      );
    const editCtx = parameterContext(useDocumentStore.getState().document);
    const liveA1 = isPoints
      ? resolveBetweenAxisPair(
          sketch,
          pattern.axis1Start,
          pattern.axis1End,
          pattern.axis1StartRef,
          pattern.axis1EndRef,
          editCtx,
        )
      : { start: null, end: null };
    const liveA2 = isPoints
      ? resolveBetweenAxisPair(
          sketch,
          pattern.axis2Start,
          pattern.axis2End,
          pattern.axis2StartRef,
          pattern.axis2EndRef,
          editCtx,
        )
      : { start: null, end: null };
    const liveAxes = isPoints
      ? computePatternAxisOffsets(
          sketch,
          pattern.sourceIds,
          {
            mode: 'points',
            count1: pattern.count1 ?? 1,
            distance1: 0,
            count2: pattern.count2 ?? 1,
            distance2: 0,
            axis1Start: liveA1.start,
            axis1End: liveA1.end,
            axis2Start: liveA2.start,
            axis2End: liveA2.end,
          },
          editCtx,
        ).axes
      : {
          count1: pattern.count1 ?? 1,
          spacing1: pattern.spacing1 ?? 0,
          dir1: pattern.dir1 ?? ([1, 0] as [number, number]),
          count2: pattern.count2 ?? 1,
          spacing2: pattern.spacing2 ?? 0,
          dir2: pattern.dir2 ?? ([0, 1] as [number, number]),
        };
    const toPick = (
      uv: [number, number] | null,
      anchor: PatternPointPick['anchor'],
    ): PatternPointPick | null =>
      uv
        ? {
            uv,
            ...(anchor?.kind === 'line' ? { lineId: anchor.lineId } : {}),
            ...(anchor ? { anchor } : {}),
          }
        : null;
    set({
      editingPatternId: pattern.id,
      patternEditDirs: {
        dir1: liveAxes.dir1,
        dir2: liveAxes.dir2,
      },
      patternObjectIds: [...pattern.sourceIds],
      patternMode: isPoints ? 'points' : 'distance',
      patternStepType: 'spacing',
      patternPick: 'objects',
      patternCount1: pattern.count1 ?? 1,
      patternDist1: spacingText(liveAxes.spacing1),
      patternCount2: pattern.count2 ?? 1,
      patternDist2: spacingText(liveAxes.spacing2),
      patternDistTyped: true,
      patternAxis1Start: isPoints ? toPick(liveA1.start, pattern.axis1StartRef) : null,
      patternAxis1End: isPoints ? toPick(liveA1.end, pattern.axis1EndRef) : null,
      patternAxis2Start: isPoints ? toPick(liveA2.start, pattern.axis2StartRef) : null,
      patternAxis2End: isPoints ? toPick(liveA2.end, pattern.axis2EndRef) : null,
      patternAxis1Dir: null,
      patternAxis2Dir: null,
      patternAxisSwap: false,
      // Axes are already assigned. A later arrow drag changes distance only.
      patternArrowOrdered: true,
    });
    return get().mode === 'draw' && get().tool === 'patternRect';
  },
  trimAtUv: (uv, tolMm) => {
    const { sketchId } = get();
    if (!sketchId) return false;
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, sketchId);
    if (!sketch) return false;
    const result = trimSketchAt(sketch, uv, parameterContext(doc), tolMm);
    if (!result) return false;
    dispatchSketch({
      type: 'sketch.replaceGeometry',
      version: 1,
      params: { sketch: sketchId, ...result },
      meta: { source: 'ui', label: 'Trim' },
    });
    return true;
  },
  extendAtUv: (uv, tolMm) => {
    const { sketchId } = get();
    if (!sketchId) return false;
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, sketchId);
    if (!sketch) return false;
    const result = extendSketchAt(sketch, uv, parameterContext(doc), tolMm);
    if (!result) return false;
    dispatchSketch({
      type: 'sketch.replaceGeometry',
      version: 1,
      params: { sketch: sketchId, ...result },
      meta: { source: 'ui', label: 'Extend' },
    });
    return true;
  },
  updateTrimExtendPreview: (uv, tolMm) => {
    const { mode, tool, sketchId } = get();
    if (mode !== 'draw' || (tool !== 'trim' && tool !== 'extend') || !uv || !sketchId) {
      if (get().trimExtendPreview !== null) set({ trimExtendPreview: null });
      return;
    }
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, sketchId);
    if (!sketch) {
      if (get().trimExtendPreview !== null) set({ trimExtendPreview: null });
      return;
    }
    const ctx = parameterContext(doc);
    const next =
      tool === 'trim' ? previewTrimSketchAt(sketch, uv, ctx, tolMm) : previewExtendSketchAt(sketch, uv, ctx, tolMm);
    set({ trimExtendPreview: next });
  },

  pickPlane: (plane) => {
    detachedSketchId = null;
    resumeAtTip();
    useSelectionStore.getState().setFace(null);
    useSelectionStore.getState().clearRegions();
    useSelectionStore.getState().hoverRegion(null);
    const id = mintId('feat_');
    dispatchSketch({
      type: 'sketch.create',
      version: 1,
      params: { id, plane },
      meta: { source: 'ui', label: 'Sketch' },
    });
    set({
      mode: 'draw',
      plane,
      placement: null,
      showOrigin: false,
      sketchId: id,
      draft: [],
      draftSnaps: [],
      cursor: null,
      snapTargets: [],
  snapInferredAngle: null,
      constraintTool: null,
      constraintSketchId: null,
      constraintPicks: [],
      focusPlane: get().focusPlane + 1,
    });
  },

  pickDatumPlane: (datumId) => {
    const datum = useDocumentStore.getState().document.datums[datumId];
    if (!datum || datum.kind !== 'plane') return;
    detachedSketchId = null;
    resumeAtTip();
    useSelectionStore.getState().setFace(null);
    useSelectionStore.getState().clearRegions();
    useSelectionStore.getState().hoverRegion(null);
    const built = placementOnFace(datum.origin, datum.direction);
    const id = mintId('feat_');
    dispatchSketch({
      type: 'sketch.create',
      version: 1,
      params: {
        id,
        plane: built.plane,
        planeDatumId: datumId,
        placement: built.placement,
      },
      meta: { source: 'ui', label: 'Sketch' },
    });
    set({
      mode: 'draw',
      plane: built.plane,
      placement: built.placement,
      showOrigin: false,
      sketchId: id,
      draft: [],
      draftSnaps: [],
      cursor: null,
      snapTargets: [],
  snapInferredAngle: null,
      constraintTool: null,
      constraintSketchId: null,
      constraintPicks: [],
      focusPlane: get().focusPlane + 1,
    });
  },

  pickFace: (origin, normal, outline = [], host) => {
    detachedSketchId = null;
    resumeAtTip();
    const planeOrigin = projectWorldOriginToPlane(origin, normal);
    const built = placementOnFace(planeOrigin, normal);
    const dx = origin[0] - planeOrigin[0];
    const dy = origin[1] - planeOrigin[1];
    const dz = origin[2] - planeOrigin[2];
    const shiftU = dx * built.placement.x[0] + dy * built.placement.x[1] + dz * built.placement.x[2];
    const shiftV = dx * built.placement.y[0] + dy * built.placement.y[1] + dz * built.placement.y[2];
    const shiftedOutline =
      outline.length > 0 && (Math.abs(shiftU) > 1e-6 || Math.abs(shiftV) > 1e-6)
        ? outline.map((loop) => loop.map(([u, v]) => [u + shiftU, v + shiftV] as [number, number]))
        : outline;
    const id = mintId('feat_');
    dispatchSketch({
      type: 'sketch.create',
      version: 1,
      params: {
        id,
        plane: built.plane,
        placement: built.placement,
        ...(shiftedOutline.length ? { outline: shiftedOutline } : {}),
        ...(host ? { host } : {}),
      },
      meta: { source: 'ui', label: 'Sketch' },
    });
    set({
      mode: 'draw',
      plane: built.plane,
      placement: built.placement,
      showOrigin: false,
      sketchId: id,
      draft: [],
      draftSnaps: [],
      cursor: null,
      snapTargets: [],
  snapInferredAngle: null,
      constraintTool: null,
      constraintSketchId: null,
      constraintPicks: [],
      focusPlane: get().focusPlane + 1,
    });
    useSelectionStore.getState().setFace(null);
    useSelectionStore.getState().clearRegions();
    useSelectionStore.getState().hoverRegion(null);
  },

  createSketchOnFace: (origin, normal, outline = [], host) => {
    activateTool('sketch', 'Sketch');
    clearSketchInference();
    const sel = useSelectionStore.getState();
    sel.clearRegions();
    sel.hoverRegion(null);
    sel.clearCurves();
    sel.clearConstraints();
    sel.hoverCurve(null);
    sel.selectFeature(null);
    set({
      tool: 'line',
      lineMode: 'normal',
      circleTangentPicks: [],
      circleTangentHoverCurveId: null,
      circleTangentHoverSolidEdge: null,
      editingDimension: null,
      trimExtendPreview: null,
      selectedSplinePoint: null,
    });
    get().pickFace(origin, normal, outline, host);
  },

  addPoint: (point) => {
    const { mode, draft, draftSnaps = [], plane, sketchId, tool, snapKind } = get();
    if (mode !== 'draw' || !plane || !sketchId) return;
    const last = draft[draft.length - 1];
    if (tool === 'point') {
      saveStandalonePoint(sketchId, plane, point, snapKind);
      clearSketchInference();
      set({
        draft: [],
        draftSnaps: [],
        lockLength: null,
        lockAngle: null,
        tracked: [],
        guides: [],
      });
      return;
    }
    if (tool === 'circle') {
      const { circleMode } = get();
      if (circleMode === 'center' || circleMode === 'twoPoint') {
        if (!last) {
          const seedRaw = get().rawCursor ?? point;
          set({
            draft: [point],
            draftSnaps: [snapKind],
            lockLength: null,
            lockAngle: null,
            rawCursor: seedRaw,
            cursor: lockedCursor({ ...get(), draft: [point], lockLength: null, lockAngle: null }, seedRaw),
          });
          return;
        }
        if (!saveCircle(sketchId, plane, circleMode, [draftSnaps[0] ?? null, snapKind], draft[0], point)) return;
        clearSketchInference();
        set({
          draft: [],
          draftSnaps: [],
          lockLength: null,
          lockAngle: null,
          tracked: [],
          guides: [],
          cursor: null,
          rawCursor: null,
          snapKind: null,
        });
        return;
      }
      if (circleMode === 'threePoint') {
        if (draft.length === 0) {
          set({
            draft: [point],
            draftSnaps: [snapKind],
            lockLength: null,
            lockAngle: null,
            cursor: lockedCursor({ ...get(), draft: [point], lockLength: null, lockAngle: null }, get().rawCursor),
          });
          return;
        }
        if (draft.length === 1) {
          const nextDraft = [draft[0], point];
          set({
            draft: nextDraft,
            draftSnaps: [draftSnaps[0] ?? null, snapKind],
            lockLength: null,
            lockAngle: null,
            cursor: lockedCursor({ ...get(), draft: nextDraft, lockLength: null, lockAngle: null }, get().rawCursor),
          });
          return;
        }
        if (!saveCircle(sketchId, plane, circleMode, [draftSnaps[0] ?? null, draftSnaps[1] ?? null, snapKind], draft[0], draft[1], point)) return;
        clearSketchInference();
        set({
          draft: [],
          draftSnaps: [],
          lockLength: null,
          lockAngle: null,
          tracked: [],
          guides: [],
          cursor: null,
          rawCursor: null,
          snapKind: null,
        });
        return;
      }
    }
    if (tool === 'arc') {
      if (draft.length === 0) {
        set({
          draft: [point],
          draftSnaps: [snapKind],
          lockLength: null,
          lockAngle: null,
          cursor: lockedCursor({ ...get(), draft: [point], lockLength: null, lockAngle: null }, get().rawCursor),
        });
        return;
      }
      if (draft.length === 1) {
        const nextDraft = [draft[0], point];
        set({
          draft: nextDraft,
          draftSnaps: [draftSnaps[0] ?? null, snapKind],
          lockLength: null,
          lockAngle: null,
          cursor: lockedCursor({ ...get(), draft: nextDraft, lockLength: null, lockAngle: null }, get().rawCursor),
        });
        return;
      }
      if (!saveArc(sketchId, plane, draft[0], draft[1], point, [draftSnaps[0] ?? null, draftSnaps[1] ?? null, snapKind])) return;
      clearSketchInference();
      set({
        draft: [],
        draftSnaps: [],
        lockLength: null,
        lockAngle: null,
        tracked: [],
        guides: [],
        cursor: null,
        rawCursor: null,
        snapKind: null,
      });
      return;
    }
    if (tool === 'ellipse') {
      if (draft.length === 0) {
        set({
          draft: [point],
          draftSnaps: [snapKind],
          lockLength: null,
          lockAngle: null,
          cursor: lockedCursor({ ...get(), draft: [point], lockLength: null, lockAngle: null }, get().rawCursor),
        });
        return;
      }
      if (draft.length === 1) {
        const nextDraft = [draft[0], point];
        set({
          draft: nextDraft,
          draftSnaps: [draftSnaps[0] ?? null, snapKind],
          lockLength: null,
          lockAngle: null,
          cursor: lockedCursor({ ...get(), draft: nextDraft, lockLength: null, lockAngle: null }, get().rawCursor),
        });
        return;
      }
      if (!saveEllipse(sketchId, plane, draft[0], draft[1], point, [draftSnaps[0] ?? null, draftSnaps[1] ?? null, snapKind])) return;
      clearSketchInference();
      set({
        draft: [],
        draftSnaps: [],
        lockLength: null,
        lockAngle: null,
        tracked: [],
        guides: [],
        cursor: null,
        rawCursor: null,
        snapKind: null,
      });
      return;
    }
    if (tool === 'spline') {
      if (draft.length === 0) {
        set({
          draft: [point],
          draftSnaps: [snapKind],
          lockLength: null,
          lockAngle: null,
          cursor: lockedCursor({ ...get(), draft: [point], lockLength: null, lockAngle: null }, get().rawCursor),
        });
        return;
      }
      if (last && Math.hypot(point[0] - last[0], point[1] - last[1], point[2] - last[2]) < 1e-4) {
        return;
      }
      const start = draft[0];
      if (draft.length >= 3 && start) {
        const { placement } = get();
        const draftUvs = draft.map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
        const ptUv = toPlaneUv(new THREE.Vector3(...point), plane, placement);
        const closeTol = splineCloseTolerance(draftUvs);
        const distToStartUv = Math.hypot(ptUv[0] - draftUvs[0][0], ptUv[1] - draftUvs[0][1]);
        const isClosing = distToStartUv <= closeTol || (snapKind === 'endpoint' && distToStartUv <= 0.5);
        if (isClosing) {
          if (!saveSpline(sketchId, plane, draft, draftSnaps, true)) return;
          clearSketchInference();
          set({
            draft: [],
            draftSnaps: [],
            lockLength: null,
            lockAngle: null,
            tracked: [],
            guides: [],
            cursor: null,
            rawCursor: null,
            snapKind: null,
          });
          return;
        }
      }
      const nextDraft = [...draft, point];
      const nextSnaps = [...draftSnaps, snapKind];
      set({
        draft: nextDraft,
        draftSnaps: nextSnaps,
        lockLength: null,
        lockAngle: null,
        cursor: lockedCursor({ ...get(), draft: nextDraft, lockLength: null, lockAngle: null }, get().rawCursor),
      });
      return;
    }
    if (tool === 'polygon') {
      if (!last) {
        set({
          draft: [point],
          draftSnaps: [snapKind],
          lockLength: null,
          lockAngle: null,
          cursor: lockedCursor({ ...get(), draft: [point], lockLength: null, lockAngle: null }, get().rawCursor),
        });
        return;
      }
      if (!savePolygon(sketchId, plane, draft[0], point, draftSnaps[0] ?? null)) return;
      clearSketchInference();
      set({
        draft: [],
        draftSnaps: [],
        lockLength: null,
        lockAngle: null,
        tracked: [],
        guides: [],
        cursor: null,
        rawCursor: null,
        snapKind: null,
      });
      return;
    }
    if (tool === 'rectangle') {
      const { rectMode } = get();
      if (rectMode === 'threePoint') {
        if (draft.length === 0) {
          set({
            draft: [point],
            draftSnaps: [snapKind],
            lockLength: null,
            lockAngle: null,
            cursor: lockedCursor({ ...get(), draft: [point], lockLength: null, lockAngle: null }, get().rawCursor),
          });
          return;
        }
        if (draft.length === 1) {
          if (Math.hypot(point[0] - draft[0][0], point[1] - draft[0][1], point[2] - draft[0][2]) < 1e-4) {
            return;
          }
          const nextDraft = [draft[0], point];
          set({
            draft: nextDraft,
            draftSnaps: [draftSnaps[0] ?? null, snapKind],
            lockLength: null,
            lockAngle: null,
            cursor: lockedCursor({ ...get(), draft: nextDraft, lockLength: null, lockAngle: null }, get().rawCursor),
          });
          return;
        }
        if (
          !saveThreePointRectangle(
            sketchId,
            plane,
            draft[0],
            draft[1],
            point,
            [draftSnaps[0] ?? null, draftSnaps[1] ?? null, snapKind],
          )
        ) {
          return;
        }
        clearSketchInference();
        set({
          draft: [],
          draftSnaps: [],
          lockLength: null,
          lockAngle: null,
          tracked: [],
          guides: [],
          cursor: null,
          rawCursor: null,
          snapKind: null,
        });
        return;
      }
      if (!last) {
        set({
          draft: [point],
          draftSnaps: [snapKind],
          lockLength: null,
          lockAngle: null,
          cursor: lockedCursor({ ...get(), draft: [point], lockLength: null, lockAngle: null }, get().rawCursor),
        });
        return;
      }
      if (!saveRectangle(sketchId, plane, last, point, draftSnaps[0] ?? null, snapKind)) return;
      clearSketchInference();
      set({
        draft: [],
        draftSnaps: [],
        lockLength: null,
        lockAngle: null,
        tracked: [],
        guides: [],
        cursor: null,
        rawCursor: null,
        snapKind: null,
      });
      return;
    }
    if (last && Math.hypot(point[0] - last[0], point[1] - last[1], point[2] - last[2]) < 1e-4) {
      return;
    }
    if (tool === 'line' && get().lineMode === 'symmetric') {
      if (!last) {
        set({
          draft: [point],
          draftSnaps: [snapKind],
          lockLength: null,
          lockAngle: null,
          cursor: lockedCursor({ ...get(), draft: [point], lockLength: null, lockAngle: null }, get().rawCursor),
        });
        return;
      }
      const opposite: Pt = [2 * last[0] - point[0], 2 * last[1] - point[1], 2 * last[2] - point[2]];
      const createdId = saveLine(sketchId, plane, opposite, point, null, snapKind);
      clearSketchInference();
      const quickReturn = get().quickLineReturn;
      if (quickReturn && createdId) {
        set({
          mode: 'sketch',
          quickLineReturn: null,
          drawConstruction: false,
          lineMode: 'normal',
          draft: [],
          draftSnaps: [],
          lockLength: null,
          lockAngle: null,
          tracked: [],
          guides: [],
          cursor: null,
          rawCursor: null,
          snapKind: null,
        });
        quickReturn.onComplete(createdId);
        return;
      }
      set({
        draft: [],
        draftSnaps: [],
        lockLength: null,
        lockAngle: null,
        tracked: [],
        guides: [],
        cursor: null,
        rawCursor: null,
        snapKind: null,
      });
      return;
    }
    const start = draft[0];
    const closing =
      draft.length >= 2 &&
      !!start &&
      !!last &&
      Math.hypot(point[0] - start[0], point[1] - start[1], point[2] - start[2]) < 1e-3;
    if (closing) {
      const createdId = saveLine(sketchId, plane, last, start, draftSnaps[draftSnaps.length - 1] ?? null, 'endpoint');
      clearSketchInference();
      const quickReturn = get().quickLineReturn;
      if (quickReturn && createdId) {
        set({
          mode: 'sketch',
          quickLineReturn: null,
          drawConstruction: false,
          lineMode: 'normal',
          draft: [],
          draftSnaps: [],
          lockLength: null,
          lockAngle: null,
          tracked: [],
          guides: [],
          cursor: null,
          rawCursor: null,
          snapKind: null,
        });
        quickReturn.onComplete(createdId);
        return;
      }
      set({
        draft: [],
        draftSnaps: [],
        lockLength: null,
        lockAngle: null,
        tracked: [],
        guides: [],
        cursor: null,
        rawCursor: null,
        snapKind: null,
      });
      return;
    }
    if (last) {
      const createdId = saveLine(sketchId, plane, last, point, draftSnaps[draftSnaps.length - 1] ?? null, snapKind);
      const quickReturn = get().quickLineReturn;
      if (quickReturn && createdId) {
        clearSketchInference();
        set({
          mode: 'sketch',
          quickLineReturn: null,
          drawConstruction: false,
          lineMode: 'normal',
          draft: [],
          draftSnaps: [],
          lockLength: null,
          lockAngle: null,
          tracked: [],
          guides: [],
          cursor: null,
          rawCursor: null,
          snapKind: null,
        });
        quickReturn.onComplete(createdId);
        return;
      }
    }
    const nextDraft = [...draft, point];
    const nextSnaps = [...draftSnaps, snapKind];
    set({
      draft: nextDraft,
      draftSnaps: nextSnaps,
      lockLength: null,
      lockAngle: null,
      cursor: lockedCursor({ plane, draft: nextDraft, lockLength: null, lockAngle: null }, get().rawCursor),
    });
  },

  previewTangentLine: (start, end, endKind = 'free') => {
    const state = get();
    if (state.mode !== 'draw' || state.tool !== 'line') return;
    if (start) {
      set({
        draft: [start],
        draftSnaps: ['tangent'],
        lockLength: null,
        lockAngle: null,
        rawCursor: end,
        cursor: end,
        snapKind: endKind,
        guides: [],
        snapTargets: [],
  snapInferredAngle: null,
      });
      return;
    }
    set({
      lockLength: null,
      lockAngle: null,
      rawCursor: end,
      cursor: end,
      snapKind: endKind,
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
    });
  },

  setCursor: (raw, snapKind = null, guides, snapTargets, inferredAngle = null) => {
    const state = get();
    const nextTargets = raw ? (snapTargets ?? []) : [];
    const nextInferredAngle = raw ? (inferredAngle ?? null) : null;
    set({
      rawCursor: raw,
      snapKind,
      guides: raw ? (guides ?? state.guides) : [],
      snapTargets: state.snapTargets.length === 0 && nextTargets.length === 0 ? state.snapTargets : nextTargets,
      snapInferredAngle: nextInferredAngle,
      cursor: lockedCursor(state, raw),
    });
  },

  setGuides: (guides) => set({ guides }),

  setTracked: (tracked) => set({ tracked }),

  setLockLength: (lockLength) => {
    const state = get();
    set({ lockLength, cursor: lockedCursor({ ...state, lockLength }, state.rawCursor) });
  },

  setLockAngle: (lockAngle) => {
    const state = get();
    set({ lockAngle, cursor: lockedCursor({ ...state, lockAngle }, state.rawCursor) });
  },

  setTypedLengthExpr: (typedLengthExpr) => set({ typedLengthExpr }),
  setTypedAngleExpr: (typedAngleExpr) => set({ typedAngleExpr }),

  commitLockedPoint: () => {
    const { cursor, draft, mode, tool, circleMode, circleTangentPicks, plane, placement } = get();
    if (mode !== 'draw') return;
    if (tool === 'circle' && circleMode === 'twoTangent' && circleTangentPicks.length >= 2 && plane) {
      const fallbackUv: [number, number] = [
        (circleTangentPicks[0].uv[0] + circleTangentPicks[1].uv[0]) / 2,
        (circleTangentPicks[0].uv[1] + circleTangentPicks[1].uv[1]) / 2,
      ];
      const uv = cursor ? toPlaneUv(new THREE.Vector3(...cursor), plane, placement) : fallbackUv;
      get().commitTwoTangentCircle([uv[0], uv[1]]);
      return;
    }
    if (!cursor || draft.length === 0) return;
    get().addPoint(cursor);
  },

  finishStroke: () => {
    const { mode } = get();
    if (mode === 'pick-plane' || mode === 'pick-sketch') {
      set({ mode: 'idle', cursor: null, snapTargets: [] });
      return;
    }
    clearSketchInference();
    set({
      draft: [],
      draftSnaps: [],
      lockLength: null,
      lockAngle: null,
      typedLengthExpr: null,
      typedAngleExpr: null,
      tracked: [],
      guides: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      snapTargets: [],
      snapInferredAngle: null,
    });
  },

  startConstraintTool: (tool) => {
    clearSketchInference();
    useSelectionStore.getState().hoverRegion(null);
    const doc = useDocumentStore.getState().document;
    const allSelCurves = curvesOf(useSelectionStore.getState().items);
    const selCurves = allSelCurves.filter(
      (c): c is Extract<typeof c, { kind: 'line' }> => c.kind === 'line',
    );
    const selEdges = allSelCurves.filter(
      (c): c is Extract<typeof c, { kind: 'edge' }> => c.kind === 'edge',
    );
    const activeSketchId =
      get().sketchId ??
      selCurves[0]?.sketchId ??
      doc.features.filter((f) => f.type === 'sketch' && !f.suppressed).at(-1)?.id ??
      null;

    const nextMode = get().mode === 'draw' ? 'sketch' : get().mode;

    // If compatible entities are already selected in a sketch:
    // - For dimensions: enter live mouse-attached placement preview (just like clicking after D)
    // - For geometric constraints: apply immediately
    if (activeSketchId) {
      const sameSketchCurves = selCurves.filter((c) => c.sketchId === activeSketchId).map((c) => c.lineId);
      if (selEdges.length > 0) {
        const solids = useKernelStore.getState().solids;
        for (const edgeRef of selEdges) {
          if (!edgeRef.edgeName) continue;
          const solid = solids.find((s) => s.bodyId === edgeRef.bodyId);
          const edge = solid?.edges.find((e) => e.edgeName === edgeRef.edgeName);
          if (!edge || edge.points.length < 6) continue;
          const pts: [number, number, number][] = [];
          for (let i = 0; i + 2 < edge.points.length; i += 3) {
            pts.push([edge.points[i], edge.points[i + 1], edge.points[i + 2]]);
          }
          const projectedId = get().projectHostEdge(activeSketchId, pts);
          if (projectedId && !sameSketchCurves.includes(projectedId)) {
            sameSketchCurves.push(projectedId);
          }
        }
      }
      const latestDoc = useDocumentStore.getState().document;
      const sketch = sketchById(latestDoc, activeSketchId);
      if (sketch && sameSketchCurves.length > 0 && canApplyConstraintImmediately(tool, sameSketchCurves, sketch)) {
        if (isDimensionKind(tool)) {
          const refs = sameSketchCurves.slice(0, 2);
          const defaultUv = getEntityDefaultUv(sketch, refs[0]) ?? [0, 0];
          const spec = computeSmartDimensionSpec(sketch, tool, refs, defaultUv);
          useSelectionStore.getState().clearCurves();
          set({
            mode: nextMode,
            draft: [],
            draftSnaps: [],
            cursor: null,
            rawCursor: null,
            snapKind: null,
            snapTargets: [],
  snapInferredAngle: null,
            constraintTool: tool,
            constraintSketchId: activeSketchId,
            constraintPicks: spec.refs,
            dimensionPreview: {
              sketchId: activeSketchId,
              kind: spec.kind,
              refs: spec.refs,
              cursorUv: defaultUv,
              valueExpr: spec.valueExpr,
              sense: spec.sense,
            },
          });
          return;
        }
        applyConstraintOrDimension(activeSketchId, tool, sameSketchCurves, sketch, set);
        useSelectionStore.getState().clearCurves();
        return;
      }
    }

    set({
      mode: nextMode,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      snapTargets: [],
  snapInferredAngle: null,
      constraintTool: tool,
      constraintSketchId: activeSketchId,
      constraintPicks: [],
      dimensionPreview: null,
    });
  },

  pickConstraintTarget: (sketchId, targetId, clickUv) => {
    const { constraintTool, constraintSketchId, constraintPicks, dimensionPreview } = get();
    if (!constraintTool) return false;
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, sketchId);
    if (!sketch) return false;

    const currentSketchId = constraintSketchId && constraintSketchId === sketchId ? constraintSketchId : sketchId;
    const basePicks = constraintSketchId === sketchId ? constraintPicks : [];

    // Fusion 360-style Dimension workflow (preview -> click second entity OR click placement)
    if (isDimensionKind(constraintTool)) {
      const targetEnt = sketch.entities[targetId];
      const fallbackUv = clickUv ?? getEntityDefaultUv(sketch, targetId) ?? [0, 0];

      // Upgrade 1-entity preview (line or circle) when user clicks a 2nd line, point, or circle.
      // Rim (circle entity) picks stay as circle refs so the solver can use edge-to-edge /
      // edge-to-line distance. Center-node picks stay as points for center-based dims.
      const firstRefId = dimensionPreview?.refs[0];
      const firstEnt = firstRefId ? sketch.entities[firstRefId] : undefined;
      const canUpgradeFirst =
        dimensionPreview &&
        dimensionPreview.sketchId === currentSketchId &&
        dimensionPreview.refs.length === 1 &&
        (firstEnt?.kind === 'line' || firstEnt?.kind === 'circle');
      const canUpgradeSecond =
        targetId !== firstRefId &&
        (targetEnt?.kind === 'line' ||
          targetEnt?.kind === 'point' ||
          targetEnt?.kind === 'circle' ||
          targetId === ORIGIN_POINT_ID);
      if (canUpgradeFirst && canUpgradeSecond && firstRefId && firstEnt) {
        const secondIsPoint =
          targetEnt?.kind === 'point' || targetId === ORIGIN_POINT_ID;
        // Rim → rim / rim → line: keep circle entity ids (tangent/edge distance).
        // Rim → point (center node): fall back to center-based distance.
        // Line → circle rim: keep the circle entity id.
        const refA =
          firstEnt.kind === 'circle' && secondIsPoint ? firstEnt.center : firstRefId;
        const refB = targetId;
        if (refA !== refB) {
          const isALine = sketch.entities[refA]?.kind === 'line';
          const isBLine = sketch.entities[refB]?.kind === 'line';
          const nextRefs = isALine && !isBLine ? [refB, refA] : [refA, refB];
          const spec = computeSmartDimensionSpec(sketch, constraintTool, nextRefs, fallbackUv);
          set({
            constraintSketchId: currentSketchId,
            constraintPicks: [],
            dimensionPreview: {
              sketchId: currentSketchId,
              kind: spec.kind,
              refs: spec.refs,
              cursorUv: fallbackUv,
              valueExpr: spec.valueExpr,
              sense: spec.sense,
            },
          });
          return true;
        }
      }

      if (basePicks.includes(targetId)) return true;
      const nextPicks = [...basePicks, targetId];

      const entersPreview =
        (nextPicks.length === 1 &&
          (targetEnt?.kind === 'circle' ||
            targetEnt?.kind === 'arc' ||
            (targetEnt?.kind === 'line' && constraintTool !== 'angle'))) ||
        nextPicks.length >= 2;

      if (entersPreview) {
        const spec = computeSmartDimensionSpec(sketch, constraintTool, nextPicks, fallbackUv);
        set({
          constraintSketchId: currentSketchId,
          constraintPicks: [],
          dimensionPreview: {
            sketchId: currentSketchId,
            kind: spec.kind,
            refs: spec.refs,
            cursorUv: fallbackUv,
            valueExpr: spec.valueExpr,
            sense: spec.sense,
          },
        });
        return true;
      }

      set({
        constraintSketchId: currentSketchId,
        constraintPicks: nextPicks,
        dimensionPreview: null,
      });
      return true;
    }

    if (basePicks.includes(targetId)) return true;

    const nextPicks = [...basePicks, targetId];
    if (isConstraintPickComplete(constraintTool, nextPicks, sketch)) {
      applyConstraintOrDimension(currentSketchId, constraintTool, nextPicks, sketch, set);
      set({
        constraintSketchId: currentSketchId,
        constraintPicks: [],
        dimensionPreview: null,
      });
      return true;
    }

    set({
      constraintSketchId: currentSketchId,
      constraintPicks: nextPicks,
      dimensionPreview: null,
    });
    return true;
  },

  projectHostEdge: (sketchId, pts, edgeInfo, options) => {
    const doc = useDocumentStore.getState().document;
    return projectSolidEdgeToSketch(doc, sketchId, pts, (cmd) => dispatchSketch(cmd as any), edgeInfo, options);
  },

  pickHostEdgeTarget: (sketchId, pts, clickUv, edgeInfo) => {
    if (!get().constraintTool) return false;
    const entityId = get().projectHostEdge(sketchId, pts, edgeInfo);
    if (!entityId) return false;
    return get().pickConstraintTarget(sketchId, entityId, clickUv);
  },

  updateDimensionPreview: (uv) => {
    const { constraintTool, dimensionPreview } = get();
    if (!constraintTool || !isDimensionKind(constraintTool) || !dimensionPreview) return;
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, dimensionPreview.sketchId);
    if (!sketch) return;
    const spec = computeSmartDimensionSpec(sketch, constraintTool, dimensionPreview.refs, uv);
    set({
      dimensionPreview: {
        ...dimensionPreview,
        kind: spec.kind,
        refs: spec.refs,
        cursorUv: uv,
        valueExpr: spec.valueExpr,
        sense: spec.sense,
      },
    });
  },

  placeDimensionAt: (uv) => {
    const { constraintTool, dimensionPreview } = get();
    if (!constraintTool || !isDimensionKind(constraintTool) || !dimensionPreview) return;
    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, dimensionPreview.sketchId);
    if (!sketch) return;

    const spec = computeSmartDimensionSpec(sketch, constraintTool, dimensionPreview.refs, uv);
    const dimId = mintId('dim_');
    const round4 = (n: number) => Math.round(n * 1e4) / 1e4;
    const textPos: [number, number] = [round4(uv[0]), round4(uv[1])];

    const cons = Object.values(sketch.constraints);
    const bothHorizontal =
      spec.refs.length === 2 &&
      cons.some((c) => c.kind === 'horizontal' && c.refs.includes(spec.refs[0])) &&
      cons.some((c) => c.kind === 'horizontal' && c.refs.includes(spec.refs[1]));
    const bothVertical =
      spec.refs.length === 2 &&
      cons.some((c) => c.kind === 'vertical' && c.refs.includes(spec.refs[0])) &&
      cons.some((c) => c.kind === 'vertical' && c.refs.includes(spec.refs[1]));

    // For 2-line parallel distance, ensure a parallel constraint exists so distance stays well-defined
    const needsParallel =
      spec.kind === 'distance' &&
      spec.refs.length === 2 &&
      sketch.entities[spec.refs[0]]?.kind === 'line' &&
      sketch.entities[spec.refs[1]]?.kind === 'line' &&
      !bothHorizontal &&
      !bothVertical &&
      !cons.some(
        (c) =>
          c.kind === 'parallel' &&
          c.refs.includes(spec.refs[0]) &&
          c.refs.includes(spec.refs[1]),
      );

    if (
      wouldDimensionOverconstrain(
        doc,
        dimensionPreview.sketchId,
        {
          id: dimId,
          kind: spec.kind,
          refs: spec.refs,
          expr: spec.valueExpr,
          sense: spec.sense,
        },
        needsParallel,
      )
    ) {
      set({
        dimensionPreview: null,
        constraintPicks: [],
        overconstrainedPrompt: {
          sketchId: dimensionPreview.sketchId,
          kind: spec.kind,
          refs: spec.refs,
          expr: spec.valueExpr,
          sense: spec.sense,
          textPos,
        },
      });
      return;
    }

    if (needsParallel) {
      applyingCommand = true;
      try {
        useDocumentStore.getState().dispatchTransaction({
          label: `Add ${spec.kind} Dimension`,
          commands: [
            {
              type: 'sketch.addConstraint',
              version: 1,
              params: {
                sketch: dimensionPreview.sketchId,
                kind: 'parallel',
                refs: [spec.refs[0], spec.refs[1]],
                inferred: true,
              },
              meta: { source: 'ui' as const, label: 'Parallel' },
            },
            {
              type: 'sketch.addDimension',
              version: 1,
              params: {
                sketch: dimensionPreview.sketchId,
                id: dimId,
                kind: spec.kind,
                refs: spec.refs,
                expr: spec.valueExpr,
                driving: true,
                ...(spec.sense ? { sense: spec.sense } : {}),
                ...(dimensionMeasuresTrimmedLine(sketch, spec.kind, spec.refs) ? { trimmedLine: true } : {}),
                textPos,
              },
              meta: { source: 'ui' as const, label: `Add ${spec.kind} Dimension` },
            },
          ],
        });
      } finally {
        applyingCommand = false;
      }
    } else {
      dispatchSketch({
        type: 'sketch.addDimension',
        version: 1,
        params: {
          sketch: dimensionPreview.sketchId,
          id: dimId,
          kind: spec.kind,
          refs: spec.refs,
          expr: spec.valueExpr,
          driving: true,
          ...(spec.sense ? { sense: spec.sense } : {}),
          ...(dimensionMeasuresTrimmedLine(sketch, spec.kind, spec.refs) ? { trimmedLine: true } : {}),
          textPos,
        },
        meta: { source: 'ui', label: `Add ${spec.kind} Dimension` },
      });
    }

    set({
      dimensionPreview: null,
      constraintPicks: [],
      editingDimension: { sketchId: dimensionPreview.sketchId, dimensionId: dimId },
    });
  },

  acceptDrivenDimension: () => {
    const prompt = get().overconstrainedPrompt;
    if (!prompt) return;
    set({ overconstrainedPrompt: null });
    dispatchSketch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: prompt.sketchId,
        ...(prompt.dimensionId ? { id: prompt.dimensionId } : { id: mintId('dim_') }),
        kind: prompt.kind,
        refs: prompt.refs,
        expr: prompt.expr,
        driving: false,
        ...(prompt.sense ? { sense: prompt.sense } : {}),
        ...(prompt.textPos ? { textPos: prompt.textPos } : {}),
      },
      meta: { source: 'ui', label: 'Add Driven Dimension' },
    });
  },

  cancelOverconstrainedPrompt: () => {
    set({ overconstrainedPrompt: null });
  },

  setOverconstrainedPrompt: (overconstrainedPrompt) => set({ overconstrainedPrompt }),

  cancelConstraintTool: () => {
    set({
      constraintTool: null,
      constraintSketchId: null,
      constraintPicks: [],
      dimensionPreview: null,
    });
  },

  setHoveredPoint: (hoveredPoint) => {
    const cur = get().hoveredPoint;
    if (cur?.sketchId === hoveredPoint?.sketchId && cur?.pointId === hoveredPoint?.pointId) return;
    set({ hoveredPoint });
  },

  setEditingDimension: (editingDimension) => set({ editingDimension }),

  startDragEntity: (sketchId, entityOrPointId, startUv) => {
    const state = get();
    if (
      state.mode === 'draw' ||
      state.mode === 'pick-plane' ||
      state.mode === 'pick-sketch' ||
      state.constraintTool
    ) {
      return false;
    }
    const doc = useDocumentStore.getState().document;
    const feature = doc.features.find((f) => f.id === sketchId && f.type === 'sketch');
    if (!feature) return false;
    const sketch = readSketch(feature);
    if (!sketch) return false;

    const targets: SketchDragSession['targets'] = [];
    const seenTargetIds = new Set<string>();
    const addPointTarget = (pointId: string) => {
      if (seenTargetIds.has(pointId)) return;
      const ptEnt = sketch.entities[pointId];
      if (ptEnt?.kind === 'point' && ptEnt.fixed) return;
      const pt = sketch.solved[pointId] ?? (ptEnt?.kind === 'point' ? [ptEnt.x, ptEnt.y] : null);
      if (!pt || pt.length < 2) return;
      seenTargetIds.add(pointId);
      targets.push({ pointId, startX: pt[0], startY: pt[1] });
    };

    let isPointDrag = false;
    let effectiveStartUv = startUv;
    let lineNormal: [number, number] | null = null;
    let pinnedArcEnds: SketchDragSession['pinnedArcEnds'] = undefined;

    const slideCurveForPoint = (ptId: string): SlideCurve | null => {
      const pocCons = Object.values(sketch.constraints).filter(
        (c) => c.kind === 'pointOnCurve' && c.refs.includes(ptId),
      );
      if (pocCons.length !== 1) return null;
      const hostId = pocCons[0].refs.find((r) => r !== ptId);
      const hostEnt = hostId ? sketch.entities[hostId] : undefined;
      if (hostEnt?.kind === 'line') {
        const ha = sketch.solved[hostEnt.p1];
        const hb = sketch.solved[hostEnt.p2];
        if (ha && hb && Math.hypot(hb[0] - ha[0], hb[1] - ha[1]) > 1e-6) {
          return { kind: 'line', a: [ha[0], ha[1]], b: [hb[0], hb[1]] };
        }
      } else if (hostEnt?.kind === 'circle' || hostEnt?.kind === 'arc') {
        const hc = sketch.solved[hostEnt.center];
        const hr = sketch.solved[hostEnt.id]?.[2];
        if (hc && hr != null && hr > 1e-6) {
          return { kind: 'circle', center: [hc[0], hc[1]], radius: hr };
        }
      } else if (hostId === AXIS_U_ID) {
        return { kind: 'line', a: [0, 0], b: [1, 0] };
      } else if (hostId === AXIS_V_ID) {
        return { kind: 'line', a: [0, 0], b: [0, 1] };
      }
      return null;
    };

    const selectedCurveIds = curvesOf(useSelectionStore.getState().items)
      .filter((c) => c.kind === 'line' && c.sketchId === sketchId)
      .map((c) => (c as { kind: 'line'; sketchId: string; lineId: string }).lineId);

    const curveOwnsPoint = (curveId: string, ptId: string): boolean => {
      const ce = sketch.entities[curveId];
      if (!ce) return false;
      if (ce.kind === 'line') return ce.p1 === ptId || ce.p2 === ptId;
      if (ce.kind === 'circle') return ce.center === ptId;
      if (ce.kind === 'arc') return ce.p1 === ptId || ce.p2 === ptId || ce.center === ptId;
      if (ce.kind === 'spline') return ce.ptIds.includes(ptId);
      return false;
    };

    const isEntityInGroup =
      selectedCurveIds.length > 1 &&
      (selectedCurveIds.includes(entityOrPointId) ||
        selectedCurveIds.some((cid) => curveOwnsPoint(cid, entityOrPointId)));

    // A single edge of an offset child or a pattern copy resizes the source.
    // The recipe rebuilds the child, so the corners stay and the distance holds.
    // A whole selected profile still translates, parent and child together.
    const retargetLinkedDrag = (id: string): string => {
      let current = id;
      for (let hop = 0; hop < 6; hop += 1) {
        const next = linkedPatternDragTarget(sketch, current) ?? offsetDragSource(sketch, current);
        if (!next || next === current) return current;
        current = next;
      }
      return current;
    };
    const dragId = isEntityInGroup ? entityOrPointId : retargetLinkedDrag(entityOrPointId);
    const ent = sketch.entities[dragId];

    let pickedSplinePoint: { sketchId: string; splineId: string; pointId: string } | null = null;

    let polygonDrag: PolygonDragSession | null = null;
    let polygonTranslate = false;
    if (ent && !isEntityInGroup) {
      const polyInfo = findPolygonForDrag(sketch.entities, sketch.constraints, dragId);
      if (polyInfo?.motion === 'translate') {
        // Center drag: co-translate center + all vertices so orientation stays fixed.
        // Moving only the center leaves rotational DOF under equal-sides + pointOnCurve.
        addPointTarget(polyInfo.centerId);
        for (const vid of polyInfo.vertexIds) addPointTarget(vid);
        if (targets.length > 0) polygonTranslate = true;
      } else if (polyInfo) {
        const cPt = sketch.solved[polyInfo.centerId];
        const vPt = sketch.solved[polyInfo.refVertexId];
        const cirR = sketch.solved[polyInfo.circleId]?.[2];
        if (cPt && vPt && cirR && cirR > 1e-4) {
          const vx = vPt[0] - cPt[0];
          const vy = vPt[1] - cPt[1];
          const vLen = Math.hypot(vx, vy);
          if (vLen > 1e-4) {
            polygonDrag = {
              circleId: polyInfo.circleId,
              centerId: polyInfo.centerId,
              centerUv: [cPt[0], cPt[1]],
              startRadius: cirR,
              startDist: Math.max(1e-3, Math.hypot(startUv[0] - cPt[0], startUv[1] - cPt[1])),
              refVertexId: polyInfo.refVertexId,
              refDir: [vx / vLen, vy / vLen],
              vertexIds: polyInfo.vertexIds,
              mode: polyInfo.mode,
              sides: polyInfo.sides,
            };
            targets.push({ pointId: polyInfo.refVertexId, startX: vPt[0], startY: vPt[1] });
          }
        }
      }
    }

    if (polygonDrag) {
      // Handled via radial polygonDrag targets below.
    } else if (polygonTranslate) {
      // Targets already populated: center + vertices translate together.
      if (targets.length === 0) return false;
    } else if (ent && isEntityInGroup) {
      if (ent.kind === 'point') {
        addPointTarget(ent.id);
        if (targets.length > 0) {
          isPointDrag = true;
          effectiveStartUv = [targets[0].startX, targets[0].startY];
        }
      }
      for (const id of selectedCurveIds) {
        const selEnt = sketch.entities[retargetLinkedDrag(id)] ?? sketch.entities[id];
        if (!selEnt) continue;
        if (selEnt.kind === 'line') {
          addPointTarget(selEnt.p1);
          addPointTarget(selEnt.p2);
        } else if (selEnt.kind === 'circle') {
          addPointTarget(selEnt.center);
        } else if (selEnt.kind === 'arc') {
          addPointTarget(selEnt.p1);
          addPointTarget(selEnt.p2);
          addPointTarget(selEnt.center);
        } else if (selEnt.kind === 'spline') {
          for (const pid of selEnt.ptIds) addPointTarget(pid);
        }
      }
      if (targets.length === 0) return false;
    } else if (ent?.kind === 'point') {
      if (ent.fixed) return false;

      // Arc radius handle (center id, shown at curve mid): same solver path as dragging the arc curve.
      let arcRadiusHandle: string | null = null;
      for (const sketchEnt of Object.values(sketch.entities)) {
        if (sketchEnt.kind === 'arc' && sketchEnt.center === ent.id) {
          arcRadiusHandle = sketchEnt.id;
          break;
        }
      }
      if (arcRadiusHandle) {
        targets.push({ pointId: arcRadiusHandle, startX: startUv[0], startY: startUv[1] });
      } else {
        const symCons = !ent.ownerId
          ? Object.values(sketch.constraints).filter(
              (c) => c.kind === 'symmetric' && c.refs.length >= 3 && c.refs[2] === ent.id,
            )
          : [];
        const isAnchoredFixed = Object.values(sketch.constraints).some((c) => {
          if (c.kind !== 'coincident' || !c.refs.includes(ent.id)) return false;
          return c.refs.some(
            (r) => r === ORIGIN_POINT_ID || (sketch.entities[r]?.kind === 'point' && sketch.entities[r]?.fixed),
          );
        });
        if (symCons.length > 0 && !isAnchoredFixed) {
          const centerPt = sketch.solved[ent.id] ?? [ent.x, ent.y];
          seenTargetIds.add(ent.id);
          targets.push({
            pointId: ent.id,
            startX: centerPt[0],
            startY: centerPt[1],
            slideCurve: slideCurveForPoint(ent.id),
          });
          isPointDrag = true;
          const visitedPts = new Set<string>();
          const queue: string[] = [];
          for (const sc of symCons) {
            if (sketch.entities[sc.refs[0]]?.kind === 'point') queue.push(sc.refs[0]);
            if (sketch.entities[sc.refs[1]]?.kind === 'point') queue.push(sc.refs[1]);
          }
          while (queue.length > 0) {
            const pid = queue.shift()!;
            if (visitedPts.has(pid)) continue;
            visitedPts.add(pid);
            addPointTarget(pid);
            for (const c of Object.values(sketch.constraints)) {
              if (c.kind === 'coincident' && c.refs.includes(pid)) {
                for (const r of c.refs) {
                  if (!visitedPts.has(r) && sketch.entities[r]?.kind === 'point') queue.push(r);
                }
              }
            }
            for (const se of Object.values(sketch.entities)) {
              if (se.kind === 'line' && (se.p1 === pid || se.p2 === pid)) {
                if (!visitedPts.has(se.p1)) queue.push(se.p1);
                if (!visitedPts.has(se.p2)) queue.push(se.p2);
              }
            }
          }
        } else {
          const pt = sketch.solved[ent.id] ?? [ent.x, ent.y];
          targets.push({
            pointId: ent.id,
            startX: pt[0],
            startY: pt[1],
            slideCurve: slideCurveForPoint(ent.id),
          });
          isPointDrag = true;
          if (ent.ownerId && sketch.entities[ent.ownerId]?.kind === 'spline') {
            pickedSplinePoint = { sketchId, splineId: ent.ownerId, pointId: ent.id };
          }
        }

        // If dragging one endpoint of an arc, keep the other endpoint steady so the arc adapts smoothly.
        for (const sketchEnt of Object.values(sketch.entities)) {
          if (sketchEnt.kind !== 'arc') continue;
          if (sketchEnt.p1 !== ent.id && sketchEnt.p2 !== ent.id) continue;
          const otherId = sketchEnt.p1 === ent.id ? sketchEnt.p2 : sketchEnt.p1;
          const otherEnt = sketch.entities[otherId];
          if (otherEnt?.kind === 'point' && !otherEnt.fixed) {
            const otherPt = sketch.solved[otherId] ?? [otherEnt.x, otherEnt.y];
            pinnedArcEnds = [{ pointId: otherId, x: otherPt[0], y: otherPt[1] }];
          }
          break;
        }
      }
    } else if (ent?.kind === 'line') {
      const p1 = sketch.solved[ent.p1];
      const p2 = sketch.solved[ent.p2];
      if (!p1 || !p2) return false;
      const isConnected = Object.values(sketch.constraints).some(
        (c) =>
          (c.kind === 'coincident' || c.kind === 'midpoint' || c.kind === 'pointOnCurve') &&
          (c.refs.includes(ent.p1) || c.refs.includes(ent.p2)) &&
          c.refs.some((r) => r !== ent.p1 && r !== ent.p2 && r !== ent.id),
      );
      if (isConnected) {
        const ldx = p2[0] - p1[0];
        const ldy = p2[1] - p1[1];
        const len = Math.hypot(ldx, ldy);
        if (len > 1e-6) {
          lineNormal = [-ldy / len, ldx / len];
        }
      }

      const isDirConstrainedLine = (lineId: string): boolean => {
        for (const c of Object.values(sketch.constraints)) {
          if (
            (c.kind === 'horizontal' ||
              c.kind === 'vertical' ||
              c.kind === 'collinear' ||
              c.kind === 'parallel' ||
              c.kind === 'perpendicular') &&
            c.refs.includes(lineId)
          ) {
            return true;
          }
        }
        for (const d of Object.values(sketch.dimensions)) {
          if (d.driving !== false && d.kind === 'angle' && d.refs.includes(lineId)) {
            return true;
          }
        }
        return false;
      };

      // When a connected line (e.g. a diagonal edge) is dragged perpendicular to itself,
      // an endpoint coincident with a direction-constrained adjacent line (vertical, horizontal,
      // collinear, parallel, perpendicular, or angled) should slide along that adjacent line to
      // intersect the shifted line instead of rigidly translating off it and fighting the solver.
      const normalSlideVecForEndpoint = (endpointId: string): [number, number] | null => {
        if (!lineNormal) return null;
        const [nx, ny] = lineNormal;
        const coincPts = new Set<string>([endpointId]);
        let changed = true;
        while (changed) {
          changed = false;
          for (const c of Object.values(sketch.constraints)) {
            if (c.kind !== 'coincident' || c.refs.length < 2) continue;
            if (c.refs.some((r) => coincPts.has(r))) {
              for (const r of c.refs) {
                if (!coincPts.has(r)) {
                  coincPts.add(r);
                  changed = true;
                }
              }
            }
          }
        }
        let uniqueDir: [number, number] | null = null;
        for (const other of Object.values(sketch.entities)) {
          if (other.kind !== 'line' || other.id === ent.id) continue;
          if (!coincPts.has(other.p1) && !coincPts.has(other.p2)) continue;
          if (!isDirConstrainedLine(other.id)) continue;
          const a = sketch.solved[other.p1];
          const b = sketch.solved[other.p2];
          if (!a || !b) continue;
          const ux = b[0] - a[0];
          const uy = b[1] - a[1];
          const uLen = Math.hypot(ux, uy);
          if (uLen < 1e-6) continue;
          const dir: [number, number] = [ux / uLen, uy / uLen];
          if (!uniqueDir) {
            uniqueDir = dir;
          } else {
            // If two non-collinear constrained lines meet at this corner, do not guess
            const cross = Math.abs(uniqueDir[0] * dir[1] - uniqueDir[1] * dir[0]);
            if (cross > 0.05) return null;
          }
        }
        if (!uniqueDir) return null;
        const denom = uniqueDir[0] * nx + uniqueDir[1] * ny;
        if (Math.abs(denom) <= 0.15) return null;
        return [uniqueDir[0] / denom, uniqueDir[1] / denom];
      };

      const p1SlideVec = normalSlideVecForEndpoint(ent.p1);
      const p2SlideVec = normalSlideVecForEndpoint(ent.p2);
      const isLineDirConstrained = isDirConstrainedLine(ent.id);

      const isEndpointFixed = (epId: string): boolean => {
        const epEnt = sketch.entities[epId];
        if (epEnt?.kind === 'point' && epEnt.fixed) return true;
        return Object.values(sketch.constraints).some(
          (c) =>
            c.kind === 'coincident' &&
            c.refs.includes(epId) &&
            c.refs.some((r) => r === ORIGIN_POINT_ID || (sketch.entities[r]?.kind === 'point' && sketch.entities[r]?.fixed)),
        );
      };

      // Horizontal / vertical lines translate along their normal. Adjacent diagonals must not
      // redirect that motion along a slide, or the drag asks for a conflicting tangent move and
      // the line (or its collinear partner) appears stuck / wiggly.
      const isAxisAlignedLine = Object.values(sketch.constraints).some(
        (c) => (c.kind === 'horizontal' || c.kind === 'vertical') && c.refs.includes(ent.id),
      );
      // A direction-constrained line at a non-orthogonal junction (e.g. a diagonal chamfer or
      // angled leg meeting a vertical/horizontal/angled wall) has only 1 translational DOF
      // perpendicular to itself. Locking BOTH endpoints over-constrains the solver with
      // redundant equations and causes frame-to-frame vibration; driving a single free endpoint
      // along its adjacent slide line moves the whole line 1:1 smoothly, identical to dragging
      // its node. Orthogonal H/V rectangles keep both targets so symmetric center-rectangles
      // continue expanding symmetrically around their center. Axis-aligned lines with diagonal
      // neighbors also keep both targets: their free motion is pure normal translation.
      const isNonOrthogonalSlide = (sv: [number, number] | null): boolean => {
        if (!sv || !lineNormal) return false;
        const dx = sv[0] - lineNormal[0];
        const dy = sv[1] - lineNormal[1];
        return Math.hypot(dx, dy) > 0.05;
      };

      // Hold only the normal axis at ends that meet diagonals; keep full XY where an orthogonal
      // wall already anchors the tangent (otherwise the sketch can drift sideways and wiggle).
      const normalAxisLock: 'x' | 'y' | undefined =
        isAxisAlignedLine && lineNormal
          ? Math.abs(lineNormal[0]) >= Math.abs(lineNormal[1])
            ? 'x'
            : 'y'
          : undefined;
      const lockForEnd = (slide: [number, number] | null): 'xy' | 'x' | 'y' | undefined => {
        if (!normalAxisLock) return undefined;
        return isNonOrthogonalSlide(slide) ? normalAxisLock : 'xy';
      };

      const p1Target = {
        pointId: ent.p1,
        startX: p1[0],
        startY: p1[1],
        slideCurve: slideCurveForPoint(ent.p1),
        normalSlideVec: isAxisAlignedLine ? lineNormal : p1SlideVec,
        ...(lockForEnd(p1SlideVec) ? { lockAxes: lockForEnd(p1SlideVec)! } : {}),
      };
      const p2Target = {
        pointId: ent.p2,
        startX: p2[0],
        startY: p2[1],
        slideCurve: slideCurveForPoint(ent.p2),
        normalSlideVec: isAxisAlignedLine ? lineNormal : p2SlideVec,
        ...(lockForEnd(p2SlideVec) ? { lockAxes: lockForEnd(p2SlideVec)! } : {}),
      };

      if (
        !isAxisAlignedLine &&
        isLineDirConstrained &&
        (isNonOrthogonalSlide(p1SlideVec) || isNonOrthogonalSlide(p2SlideVec))
      ) {
        const p1Free = !isEndpointFixed(ent.p1);
        const p2Free = !isEndpointFixed(ent.p2);
        const p1Candidate = p1Free && p1SlideVec ? p1Target : null;
        const p2Candidate = p2Free && p2SlideVec ? p2Target : null;
        if (p1Candidate && p2Candidate) {
          const d1 = Math.hypot(startUv[0] - p1[0], startUv[1] - p1[1]);
          const d2 = Math.hypot(startUv[0] - p2[0], startUv[1] - p2[1]);
          targets.push(d1 <= d2 ? p1Candidate : p2Candidate);
        } else if (p1Candidate) {
          targets.push(p1Candidate);
        } else if (p2Candidate) {
          targets.push(p2Candidate);
        } else {
          targets.push(p1Target, p2Target);
        }
      } else {
        targets.push(p1Target, p2Target);
      }

      // When the primary H/V segment is fully XY-anchored (orthogonal walls), also hold the
      // collinear partner's normal axis so free tangent chatter cannot reverse frame-to-frame.
      // Skip when the primary itself only locks the normal axis — those ends need free partners.
      if (
        isAxisAlignedLine &&
        normalAxisLock &&
        targets.length >= 2 &&
        targets.every((t) => (t.lockAxes ?? 'xy') === 'xy')
      ) {
        const partnerLineIds = new Set<string>();
        for (const c of Object.values(sketch.constraints)) {
          if (c.kind !== 'collinear' || !c.refs.includes(ent.id)) continue;
          for (const ref of c.refs) {
            if (ref !== ent.id) partnerLineIds.add(ref);
          }
        }
        for (const partnerId of partnerLineIds) {
          const partner = sketch.entities[partnerId];
          if (partner?.kind !== 'line') continue;
          for (const epId of [partner.p1, partner.p2]) {
            if (seenTargetIds.has(epId) || targets.some((t) => t.pointId === epId)) continue;
            if (isEndpointFixed(epId)) continue;
            const ep = sketch.solved[epId];
            if (!ep || ep.length < 2) continue;
            seenTargetIds.add(epId);
            targets.push({
              pointId: epId,
              startX: ep[0],
              startY: ep[1],
              slideCurve: null,
              normalSlideVec: lineNormal,
              lockAxes: normalAxisLock,
            });
          }
        }
      }
    } else if (ent?.kind === 'circle' || ent?.kind === 'arc') {
      targets.push({ pointId: ent.id, startX: startUv[0], startY: startUv[1] });
    } else if (ent?.kind === 'spline') {
      for (const pid of ent.ptIds) addPointTarget(pid);
      if (targets.length === 0) return false;
    } else {
      return false;
    }

    set({
      selectedSplinePoint: pickedSplinePoint,
      dragSession: {
        sketchId,
        plane: sketch.plane,
        placement: sketch.placement,
        startUv: effectiveStartUv,
        baseDocument: doc,
        baseParams: structuredClone(feature.params as unknown as SketchParams),
        targets,
        isPointDrag,
        lineNormal,
        pinnedArcEnds,
        polygonDrag,
        lastDragTargets: [],
        lastSnapKind: null,
        lastSnapUv: null,
        hasMoved: false,
      },
    });
    return true;
  },

  updateDragEntity: (currentUv, snapKind = null, snapTargets) => {
    const session = get().dragSession;
    if (!session) return;
    const du = currentUv[0] - session.startUv[0];
    const dv = currentUv[1] - session.startUv[1];
    if (!session.hasMoved && Math.hypot(du, dv) < 1e-4) return;

    let dragTargets: DragTarget[];
    let warmSolvedOverride: Record<string, number[]> | null = null;
    if (session.polygonDrag) {
      const pd = session.polygonDrag;
      const curDist = Math.hypot(currentUv[0] - pd.centerUv[0], currentUv[1] - pd.centerUv[1]);
      const scale = Math.max(0.05, pd.startRadius * (curDist / pd.startDist)) / pd.startRadius;
      const targetR = pd.startRadius * scale;
      const vertexR = pd.mode === 'circumscribed' ? targetR / Math.cos(Math.PI / pd.sides) : targetR;
      dragTargets = [
        { pointId: pd.centerId, x: pd.centerUv[0], y: pd.centerUv[1] },
        {
          pointId: pd.refVertexId,
          x: pd.centerUv[0] + pd.refDir[0] * vertexR,
          y: pd.centerUv[1] + pd.refDir[1] * vertexR,
        },
      ];
      const baseSolved = session.baseParams.solved;
      if (baseSolved) {
        warmSolvedOverride = { ...baseSolved };
        warmSolvedOverride[pd.centerId] = [pd.centerUv[0], pd.centerUv[1]];
        warmSolvedOverride[pd.circleId] = [pd.centerUv[0], pd.centerUv[1], targetR];
        for (const vid of pd.vertexIds) {
          const vp = baseSolved[vid];
          if (vp && vp.length >= 2) {
            warmSolvedOverride[vid] = [
              pd.centerUv[0] + (vp[0] - pd.centerUv[0]) * scale,
              pd.centerUv[1] + (vp[1] - pd.centerUv[1]) * scale,
            ];
          }
        }
      }
    } else {
      let effectiveDu = du;
      let effectiveDv = dv;
      let normalProj = 0;
      if (session.lineNormal) {
        const [nx, ny] = session.lineNormal;
        normalProj = du * nx + dv * ny;
        effectiveDu = normalProj * nx;
        effectiveDv = normalProj * ny;
      }

      const projectOntoSlideCurve = (uv: [number, number], curve?: SlideCurve | null): [number, number] => {
        if (!curve) return uv;
        if (curve.kind === 'line') {
          const [ax, ay] = curve.a;
          const [bx, by] = curve.b;
          const dx = bx - ax;
          const dy = by - ay;
          const lenSq = dx * dx + dy * dy;
          if (lenSq > 1e-12) {
            const t = ((uv[0] - ax) * dx + (uv[1] - ay) * dy) / lenSq;
            return [ax + t * dx, ay + t * dy];
          }
        } else {
          const [cx, cy] = curve.center;
          const r = curve.radius;
          const d = Math.hypot(uv[0] - cx, uv[1] - cy);
          if (d > 1e-6) {
            return [cx + ((uv[0] - cx) / d) * r, cy + ((uv[1] - cy) / d) * r];
          }
        }
        return uv;
      };

      dragTargets = session.isPointDrag
        ? (() => {
            const lead = session.targets[0];
            const pt = projectOntoSlideCurve([currentUv[0], currentUv[1]], lead.slideCurve);
            if (session.targets.length <= 1) {
              return [{ pointId: lead.pointId, x: pt[0], y: pt[1] }];
            }
            const shiftX = pt[0] - lead.startX;
            const shiftY = pt[1] - lead.startY;
            return [
              { pointId: lead.pointId, x: pt[0], y: pt[1] },
              ...session.targets.slice(1).map((t) => ({
                pointId: t.pointId,
                x: t.startX + shiftX,
                y: t.startY + shiftY,
              })),
            ];
          })()
        : session.targets.map((t) => {
            const rawX =
              session.lineNormal && t.normalSlideVec
                ? t.startX + normalProj * t.normalSlideVec[0]
                : t.startX + effectiveDu;
            const rawY =
              session.lineNormal && t.normalSlideVec
                ? t.startY + normalProj * t.normalSlideVec[1]
                : t.startY + effectiveDv;
            const pt = projectOntoSlideCurve([rawX, rawY], t.slideCurve);
            return {
              pointId: t.pointId,
              x: pt[0],
              y: pt[1],
              ...(t.lockAxes ? { lockAxes: t.lockAxes } : {}),
            };
          });
      if (session.pinnedArcEnds) {
        for (const pin of session.pinnedArcEnds) {
          dragTargets.push({
            pointId: pin.pointId,
            x: pin.x,
            y: pin.y,
          });
        }
      }
    }

    const ctx = parameterContext(session.baseDocument);
    // lastSolved is the sharp corner, before the fillet or chamfer is cut.
    // The drag targets are still on the trimmed lines. Overlaying that sharp
    // solve makes the next sample skip the restore, so the edge jumps and the
    // gesture dies. A sketch with a fillet or chamfer solves from the trimmed
    // lines on every sample, the same way the first sample already does.
    const warmParams: SketchParams = warmSolvedOverride
      ? { ...session.baseParams, solved: warmSolvedOverride }
      : session.lastSolved && !(session.baseParams.cornerRelations?.length)
        ? { ...session.baseParams, solved: session.lastSolved }
        : session.baseParams;
    const mirrorPrepared = prepareMirrorDrag(
      warmParams,
      dragTargets.map((target) => target.pointId),
    );
    const cornerPrepared = prepareCornerDrag(
      mirrorPrepared,
      dragTargets.map((target) => target.pointId),
    );
    const detached = preparePatternDrag(cornerPrepared, dragTargets);
    const prepared = prepareSketchForSolve(detached.params);
    const solveTargets = shiftDragTargetsForRestore(
      cornerPrepared.solved,
      prepared.solved,
      dragTargets.map((target) => ({
        ...target,
        pointId: detached.pointMap.get(target.pointId) ?? target.pointId,
      })),
    ).filter((target) => {
      if (!prepared.entities) return true;
      const kind = prepared.entities[target.pointId]?.kind;
      return kind === 'point' || kind === 'circle' || kind === 'arc';
    });
    const { params: solvedParams } = solvePreparedSketch(prepared, ctx, solveTargets);
    const feature = session.baseDocument.features.find((item) => item.id === session.sketchId);
    const patterns = prepared.patterns;
    const rebuilt =
      feature && patterns?.length
        ? regeneratePatterns(feature, { ...solvedParams, patterns }, ctx)
        : solvedParams;
    const cornerRelations = prepared.cornerRelations ?? rebuilt.cornerRelations;
    const withCorners =
      feature && cornerRelations?.length
        ? regenerateCornerRelations(feature, { ...rebuilt, cornerRelations }, ctx)
        : rebuilt;
    const mirrors = prepared.mirrors ?? withCorners.mirrors;
    const withMirrors = withRegeneratedMirrors(withCorners, mirrors, ctx);
    const dragged = prepareOffsetDrag(
      withMirrors,
      dragTargets.map((target) => target.pointId),
    );
    const withOffsets = stampPatternCopiesOfOffsets(
      feature ? regenerateOffsets(feature, dragged, ctx) : dragged,
      ctx,
    );
    const nextDimensions = translateDimensionsOnMove(
      session.baseParams.entities,
      session.baseParams.solved,
      solvedParams.solved,
      session.baseParams.dimensions,
    );
    const nextFeatures = session.baseDocument.features.map((f) =>
      f.id === session.sketchId
        ? {
            ...f,
            params: {
              ...f.params,
              ...withOffsets,
              ...(nextDimensions ? { dimensions: nextDimensions } : {}),
            },
          }
        : f,
    );

    const nextDoc: DocumentModel = {
      ...session.baseDocument,
      features: nextFeatures,
    };

    applyingCommand = true;
    try {
      useDocumentStore.setState({ document: nextDoc });
    } finally {
      applyingCommand = false;
    }

    const leadPt: [number, number] | null =
      session.isPointDrag && dragTargets[0] ? [dragTargets[0].x, dragTargets[0].y] : null;
    const snapReachedTarget =
      leadPt !== null && Math.hypot(leadPt[0] - currentUv[0], leadPt[1] - currentUv[1]) <= 0.05;
    const activeSnapKind = snapReachedTarget ? snapKind : null;

    let previewConstraints: DragPreviewConstraint[] = [];
    if (session.isPointDrag && activeSnapKind && activeSnapKind !== 'free') {
      const baseSketch = sketchById(session.baseDocument, session.sketchId);
      const liveSketch = sketchById(nextDoc, session.sketchId);
      const ptId = session.targets[0].pointId;
      if (baseSketch && liveSketch) {
        const inferred = inferPointConstraints(baseSketch, ptId, currentUv, activeSnapKind, ctx);
        if (activeSnapKind === 'ortho' || activeSnapKind === 'infer') {
          for (const line of liveSketch.lines) {
            const p1Id = `${line.id}_p1`;
            const p2Id = `${line.id}_p2`;
            if (p1Id !== ptId && p2Id !== ptId) continue;
            const otherId = p1Id === ptId ? p2Id : p1Id;
            const otherSolved = liveSketch.solved[otherId];
            if (!otherSolved) continue;
            const ldx = currentUv[0] - otherSolved[0];
            const ldy = currentUv[1] - otherSolved[1];
            const llen = Math.hypot(ldx, ldy);
            if (llen > 1e-4) {
              if (Math.abs(ldy) <= 1e-3 * llen) {
                inferred.push({ kind: 'horizontal', refs: [line.id], inferred: true });
              } else if (Math.abs(ldx) <= 1e-3 * llen) {
                inferred.push({ kind: 'vertical', refs: [line.id], inferred: true });
              }
            }
          }
        }
        const existingCons = Object.values(baseSketch.constraints);
        for (const con of inferred) {
          if (con.refs.length >= 2 && con.refs[0] === con.refs[1]) continue;
          const alreadyExists = existingCons.some(
            (ex) =>
              ex.kind === con.kind &&
              ex.refs.length === con.refs.length &&
              con.refs.every((r) => ex.refs.includes(r)),
          );
          if (alreadyExists) continue;
          let uv: [number, number] = currentUv;
          if ((con.kind === 'horizontal' || con.kind === 'vertical') && con.refs[0]) {
            const ls = liveSketch.solved[con.refs[0]];
            if (ls && ls.length >= 4) {
              uv = [(ls[0] + ls[2]) / 2, (ls[1] + ls[3]) / 2];
            }
          }
          previewConstraints.push({ kind: con.kind, refs: con.refs, uv });
        }
      }
    }

    const dragWorld = session.isPointDrag
      ? fromPlaneUv(leadPt ?? currentUv, session.plane, session.placement)
      : null;

    const prevTargets = get().snapTargets;
    const nextTargets = snapTargets ?? [];
    const baseSketch = sketchById(session.baseDocument, session.sketchId);
    let blockingChecked = session.blockingChecked ?? false;
    let blockingId = session.blockingId ?? null;
    let constraintFlash = get().constraintFlash;
    if (baseSketch && dragTargets.length > 0 && !session.polygonDrag) {
      const requested = dragTargets.reduce((max, target) => {
        const start = session.targets.find((item) => item.pointId === target.pointId);
        if (!start) return max;
        return Math.max(max, Math.hypot(target.x - start.startX, target.y - start.startY));
      }, 0);
      const achieved = dragTravel(baseSketch, baseSketch.solved, solvedParams.solved, dragTargets);
      if (achieved >= 0.45) {
        constraintFlash = null;
      } else if (!blockingChecked && requested >= DRAG_BLOCKED_MM) {
        blockingChecked = true;
        blockingId = blockingConstraintId(baseSketch, dragTargets);
        constraintFlash = blockingId
          ? { sketchId: session.sketchId, constraintId: blockingId, nonce: Date.now() }
          : null;
      }
    }
    set({
      ...(dragWorld
        ? {
            cursor: [dragWorld.x, dragWorld.y, dragWorld.z] as Pt,
            snapKind: activeSnapKind ?? null,
            snapTargets: prevTargets.length === 0 && nextTargets.length === 0 ? prevTargets : nextTargets,
          }
        : {}),
      constraintFlash,
      dragSession: {
        ...session,
        lastDragTargets: dragTargets,
        lastSnapKind: activeSnapKind,
        lastSnapUv: activeSnapKind && activeSnapKind !== 'free' ? currentUv : null,
        previewConstraints,
        lastSolved: solvedParams.solved,
        hasMoved: true,
        blockingChecked,
        blockingId,
      },
    });
    armConstraintFlash(constraintFlash);
  },

  commitDragEntity: () => {
    const session = get().dragSession;
    if (!session) return;
    clearSketchInference();
    set({
      dragSession: null,
      guides: [],
      tracked: [],
      snapTargets: [],
  snapInferredAngle: null,
      ...(session.isPointDrag ? { cursor: null, snapKind: null } : {}),
    });
    applyingCommand = true;
    try {
      useDocumentStore.setState({ document: session.baseDocument });
      if (session.hasMoved && session.lastDragTargets.length > 0) {
        const moveCmd = {
          type: 'sketch.moveEntities',
          version: 1,
          params: {
            sketch: session.sketchId,
            targets: session.lastDragTargets,
            ...(session.lastSolved && !(session.baseParams.cornerRelations?.length)
              ? { warmSolved: session.lastSolved }
              : {}),
          },
          meta: { source: 'ui' as const, label: 'Move Sketch Geometry' },
        };

        const extraConstraints: Array<{
          type: string;
          version: number;
          params: Record<string, unknown>;
          meta: { source: 'ui'; label: string };
        }> = [];

        if (session.isPointDrag && session.lastSnapKind && session.lastSnapKind !== 'free' && session.lastSnapUv) {
          const sketch = sketchById(session.baseDocument, session.sketchId);
          const ctx = parameterContext(session.baseDocument);
          const ptId = session.targets[0].pointId;
          const droppedUv = session.lastSnapUv;
          if (sketch) {
            const inferred = inferPointConstraints(sketch, ptId, droppedUv, session.lastSnapKind, ctx);
            if (session.lastSnapKind === 'ortho' || session.lastSnapKind === 'infer') {
              for (const line of sketch.lines) {
                const p1Id = `${line.id}_p1`;
                const p2Id = `${line.id}_p2`;
                if (p1Id !== ptId && p2Id !== ptId) continue;
                const otherId = p1Id === ptId ? p2Id : p1Id;
                const otherSolved = sketch.solved[otherId];
                if (!otherSolved) continue;
                const ldx = droppedUv[0] - otherSolved[0];
                const ldy = droppedUv[1] - otherSolved[1];
                const llen = Math.hypot(ldx, ldy);
                if (llen > 1e-4) {
                  if (Math.abs(ldy) <= 1e-3 * llen) {
                    inferred.push({ kind: 'horizontal', refs: [line.id], inferred: true });
                  } else if (Math.abs(ldx) <= 1e-3 * llen) {
                    inferred.push({ kind: 'vertical', refs: [line.id], inferred: true });
                  }
                }
              }
            }

            const existingCons = Object.values(sketch.constraints);
            for (const con of inferred) {
              // Avoid snapping a point to itself or duplicating an existing constraint
              if (con.refs.length >= 2 && con.refs[0] === con.refs[1]) continue;
              const alreadyExists = existingCons.some(
                (ex) =>
                  ex.kind === con.kind &&
                  ex.refs.length === con.refs.length &&
                  con.refs.every((r) => ex.refs.includes(r)) &&
                  JSON.stringify(ex.sense?.externalRef ?? null) ===
                    JSON.stringify(con.sense?.externalRef ?? null),
              );
              if (!alreadyExists) {
                extraConstraints.push({
                  type: 'sketch.addConstraint',
                  version: 1,
                  params: {
                    sketch: session.sketchId,
                    kind: con.kind,
                    refs: con.refs,
                    inferred: true,
                    ...(con.sense ? { sense: con.sense } : {}),
                  },
                  meta: { source: 'ui', label: `Snap ${con.kind}` },
                });
              }
            }
          }
        }

        if (extraConstraints.length > 0) {
          useDocumentStore.getState().dispatchTransaction({
            label: 'Move & Snap Sketch Geometry',
            commands: [moveCmd, ...extraConstraints],
          });
        } else {
          useDocumentStore.getState().dispatch(moveCmd);
        }
      }
    } finally {
      applyingCommand = false;
    }
  },

  cancelDragEntity: () => {
    const session = get().dragSession;
    if (!session) return;
    clearSketchInference();
    set({
      dragSession: null,
      guides: [],
      tracked: [],
      snapTargets: [],
  snapInferredAngle: null,
      ...(session.isPointDrag ? { cursor: null, snapKind: null } : {}),
    });
    applyingCommand = true;
    try {
      useDocumentStore.setState({ document: session.baseDocument });
    } finally {
      applyingCommand = false;
    }
  },

  cancel: () => {
    clearSketchInference();
    if (get().dragSession) {
      get().cancelDragEntity();
      return;
    }
    if (get().editingDimension) {
      set({ editingDimension: null });
      return;
    }
    if (get().constraintTool) {
      set({
        constraintTool: null,
        constraintSketchId: null,
        constraintPicks: [],
        dimensionPreview: null,
      });
      return;
    }
    const quickReturn = get().quickLineReturn;
    if (quickReturn) {
      set({
        mode: 'sketch',
        quickLineReturn: null,
        drawConstruction: false,
        lineMode: 'normal',
        draft: [],
        draftSnaps: [],
        cursor: null,
        rawCursor: null,
        snapKind: null,
        lockLength: null,
        lockAngle: null,
        tracked: [],
        guides: [],
        snapTargets: [],
        snapInferredAngle: null,
      });
      quickReturn.onComplete(null);
      return;
    }
    deactivateTool('sketch');
    const { mode, plane, sketchId } = get();
    if (mode === 'pick-plane' || mode === 'pick-sketch' || !plane || !sketchId) {
      set(blankSession());
      return;
    }
    set({
      mode: 'sketch',
      lineMode: 'normal',
      rectMode: 'corner',
      circleMode: 'center',
      drawConstruction: false,
      circleTangentPicks: [],
      circleTangentHoverCurveId: null,
      circleTangentHoverSolidEdge: null,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
      trimExtendPreview: null,
      selectedSplinePoint: null,
      mirrorPick: 'objects',
      mirrorObjectIds: [],
      mirrorAxisLineId: null,
      mirrorSolidEdges: [],
      mirrorSolidAxis: null,
      patternSolidEdges: [],
      patternCircSolidEdges: [],
      sketchMoveIds: [],
      sketchMovePivot: null,
      sketchMovePickPivot: false,
      sketchMoveTx: 0,
      sketchMoveTy: 0,
      sketchMoveAngle: 0,
      sketchMoveCopy: false,
      sketchMoveActiveEdit: null,
      sketchMoveEditText: '0',
      patternObjectIds: [],
      patternMode: 'distance',
      patternStepType: 'total',
      patternPick: 'objects',
      patternCount1: 3,
      patternDist1: '0',
      patternCount2: 3,
      patternDist2: '0',
      patternDistTyped: false,
      patternAxis1Start: null,
      patternAxis1End: null,
      patternAxis2Start: null,
      patternAxis2End: null,
      patternAxis1Dir: null,
      patternAxis2Dir: null,
      patternAxisSwap: false,
      patternArrowOrdered: false,
      patternCircObjectIds: [],
      patternCircCenter: null,
      patternCircCount: 3,
      patternCircType: 'full',
      patternCircAngle: '180',
      patternCircFlip: false,
      patternCircPick: 'objects',
      patternCircCenterHover: null,
      editingPatternId: null,
      editingCornerId: null,
      editingMirrorId: null,
      editingOffsetId: null,
      hoveredOffsetId: null,
      offsetTarget: null,
      offsetAnchorUv: null,
      offsetHovered: null,
      patternEditDirs: null,
    });
  },

  finishSketch: () => {
    clearSketchInference();
    if (get().dragSession) {
      get().cancelDragEntity();
    }
    const closingSketchId = get().sketchId;
    deactivateTool('sketch');
    const rolled = editRolled;
    editRolled = false;
    set(blankSession());
    if (closingSketchId) {
      const sel = useSelectionStore.getState();
      if (featureIdOf(sel.items) === closingSketchId) {
        sel.selectFeature(null);
      }
      if (sel.hoveredFeature === closingSketchId) {
        sel.hoverFeature(null);
      }
    }
    if (rolled && useDocumentStore.getState().document.rollbackIndex !== null) {
      useDocumentStore.getState().movePlayhead(null);
    }
    if (!preserveEmptyOnFinish && closingSketchId) {
      const docState = useDocumentStore.getState();
      const closing = sketchById(docState.document, closingSketchId);
      const hasLaterReference = docState.document.features.some(
        (f) => f.id !== closingSketchId && JSON.stringify(f.refs).includes(closingSketchId),
      );
      if (closing && isSketchRecordEmpty(closing) && !hasLaterReference) {
        const top = docState.undoStack[docState.undoStack.length - 1];
        const cmds = top?.journalEntry?.commands;
        const createdId =
          cmds?.length === 1 && cmds[0].type === 'sketch.create'
            ? (cmds[0].params as { id?: unknown } | undefined)?.id
            : undefined;
        if (createdId === closingSketchId) {
          docState.discardUndoSince(docState.undoStack.length - 1);
        } else {
          docState.dispatch({
            type: 'feature.delete',
            version: 1,
            params: { id: closingSketchId },
            meta: { source: 'ui', label: 'Discard Empty Sketch' },
          });
        }
      }
    }
  },
}));

function isSketchRecordEmpty(sketch: SketchRecord): boolean {
  return (
    sketch.lines.length === 0 &&
    sketch.circles.length === 0 &&
    sketch.arcs.length === 0 &&
    sketch.splines.length === 0 &&
    sketch.ellipses.length === 0 &&
    (sketch.texts?.length ?? 0) === 0 &&
    (sketch.canvases?.length ?? 0) === 0 &&
    (sketch.svgs?.length ?? 0) === 0 &&
    Object.keys(sketch.entities).length === 0 &&
    Object.keys(sketch.constraints).length === 0 &&
    Object.keys(sketch.dimensions).length === 0
  );
}

registerToolSession({
  id: 'sketch',
  section: 'Sketch',
  isActive: () => {
    const s = useSketchStore.getState();
    return s.mode === 'draw' || s.mode === 'pick-plane' || s.mode === 'pick-sketch' || s.constraintTool !== null;
  },
  close: () => useSketchStore.getState().cancel(),
});

function isDimensionKind(tool: ConstraintKind | DimensionKind): tool is DimensionKind {
  return (DIMENSION_KINDS as readonly string[]).includes(tool);
}

function canApplyConstraintImmediately(
  tool: ConstraintKind | DimensionKind,
  selectedIds: string[],
  sketch: SketchRecord,
): boolean {
  if (tool === 'fix') return selectedIds.length >= 1;
  if (tool === 'horizontal' || tool === 'vertical') {
    return selectedIds.length >= 1 && selectedIds.every((id) => sketch.entities[id]?.kind === 'line');
  }
  if (tool === 'radius' || tool === 'diameter') {
    return (
      selectedIds.length === 1 &&
      (sketch.entities[selectedIds[0]]?.kind === 'circle' || sketch.entities[selectedIds[0]]?.kind === 'arc')
    );
  }
  if (tool === 'distance' || tool === 'horizontalDistance' || tool === 'verticalDistance') {
    if (selectedIds.length === 1 && sketch.entities[selectedIds[0]]?.kind === 'line') return true;
    return selectedIds.length === 2;
  }
  if (tool === 'angle') {
    if (selectedIds.length === 1 && sketch.entities[selectedIds[0]]?.kind === 'arc') return true;
    return selectedIds.length === 2 && selectedIds.every((id) => sketch.entities[id]?.kind === 'line');
  }
  if (tool === 'symmetric') {
    return selectedIds.length === 3;
  }
  return selectedIds.length === 2;
}

function isConstraintPickComplete(
  tool: ConstraintKind | DimensionKind,
  picks: string[],
  sketch: SketchRecord,
): boolean {
  if (tool === 'fix') return picks.length >= 1;
  if (tool === 'horizontal' || tool === 'vertical') {
    if (picks.length === 1 && sketch.entities[picks[0]]?.kind === 'line') return true;
    return picks.length >= 2;
  }
  if (tool === 'radius' || tool === 'diameter') {
    return picks.length >= 1;
  }
  if (tool === 'distance' || tool === 'horizontalDistance' || tool === 'verticalDistance') {
    if (picks.length === 1 && sketch.entities[picks[0]]?.kind === 'line') return true;
    return picks.length >= 2;
  }
  if (tool === 'angle') {
    if (picks.length === 1 && sketch.entities[picks[0]]?.kind === 'arc') return true;
    return picks.length >= 2;
  }
  if (tool === 'symmetric') {
    return picks.length >= 3;
  }
  return picks.length >= 2;
}

function getSolvedPtUv(sketch: SketchRecord, id: string): [number, number] | null {
  if (id === ORIGIN_POINT_ID) return [0, 0];
  const s = sketch.solved[id];
  if (s && s.length >= 2) return [s[0], s[1]];
  const ent = sketch.entities[id];
  if (ent?.kind === 'point') return [ent.x, ent.y];
  if (ent?.kind === 'circle' || ent?.kind === 'arc') {
    const c = sketch.solved[ent.center];
    return c ? [c[0], c[1]] : [0, 0];
  }
  return null;
}

function getEntityDefaultUv(sketch: SketchRecord, id: string): [number, number] | null {
  const pt = getSolvedPtUv(sketch, id);
  if (pt) return pt;
  const ent = sketch.entities[id];
  if (ent?.kind === 'line') {
    const a = getSolvedPtUv(sketch, ent.p1);
    const b = getSolvedPtUv(sketch, ent.p2);
    if (a && b) return [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
  }
  return null;
}

function computeAngleDimensionSpec(
  sketch: SketchRecord,
  l1Id: string,
  l2Id: string,
  cursorUv: [number, number],
): {
  angleDeg: number;
  sense: ConstraintSense;
} | null {
  const e0 = sketch.entities[l1Id];
  const e1 = sketch.entities[l2Id];
  if (e0?.kind !== 'line' || e1?.kind !== 'line') return null;
  const a1 = getSolvedPtUv(sketch, e0.p1);
  const a2 = getSolvedPtUv(sketch, e0.p2);
  const b1 = getSolvedPtUv(sketch, e1.p1);
  const b2 = getSolvedPtUv(sketch, e1.p2);
  if (!a1 || !a2 || !b1 || !b2) return null;

  const d1x = a2[0] - a1[0];
  const d1y = a2[1] - a1[1];
  const l1 = Math.hypot(d1x, d1y);
  const d2x = b2[0] - b1[0];
  const d2y = b2[1] - b1[1];
  const l2 = Math.hypot(d2x, d2y);
  if (l1 < 1e-6 || l2 < 1e-6) return null;

  const u1x = d1x / l1;
  const u1y = d1y / l1;
  const u2x = d2x / l2;
  const u2y = d2y / l2;
  const denom = u1x * u2y - u1y * u2x;
  if (Math.abs(denom) < 1e-4) return null;

  // Intersection of infinite lines a1 + t*u1 and b1 + s*u2
  const dx = b1[0] - a1[0];
  const dy = b1[1] - a1[1];
  const t = (dx * u2y - dy * u2x) / denom;
  const vx = a1[0] + t * u1x;
  const vy = a1[1] + t * u1y;

  // Pick which of the 4 sectors around V the cursor is in
  const cx = cursorUv[0] - vx;
  const cy = cursorUv[1] - vy;
  const cLen = Math.hypot(cx, cy);

  // Express cursor vector in the (u1, u2) basis: c = alpha * u1 + beta * u2
  // If cursor is right at V, default to the direction of the line midpoints from V
  let s1: 1 | -1 = 1;
  let s2: 1 | -1 = 1;
  if (cLen > 1e-4) {
    const alpha = (cx * u2y - cy * u2x) / denom;
    const beta = (u1x * cy - u1y * cx) / denom;
    s1 = alpha >= 0 ? 1 : -1;
    s2 = beta >= 0 ? 1 : -1;
  } else {
    const m1x = (a1[0] + a2[0]) * 0.5 - vx;
    const m1y = (a1[1] + a2[1]) * 0.5 - vy;
    const m2x = (b1[0] + b2[0]) * 0.5 - vx;
    const m2y = (b1[1] + b2[1]) * 0.5 - vy;
    s1 = m1x * u1x + m1y * u1y >= 0 ? 1 : -1;
    s2 = m2x * u2x + m2y * u2y >= 0 ? 1 : -1;
  }

  const r1x = s1 * u1x;
  const r1y = s1 * u1y;
  const r2x = s2 * u2x;
  const r2y = s2 * u2y;
  const dot = Math.max(-1, Math.min(1, r1x * r2x + r1y * r2y));
  const cross = r1x * r2y - r1y * r2x;
  const angleRad = Math.acos(dot);
  const angleDeg = Math.round(((angleRad * 180) / Math.PI) * 100) / 100;

  return {
    angleDeg,
    sense: {
      rev1: s1 === -1,
      rev2: s2 === -1,
      angleSense: cross >= 0 ? 1 : -1,
    },
  };
}

function computeSmartDimensionSpec(
  sketch: SketchRecord,
  tool: DimensionKind,
  refs: string[],
  cursorUv: [number, number],
): {
  kind: DimensionKind;
  refs: string[];
  valueExpr: string;
  sense?: ConstraintSense;
} {
  let kind: DimensionKind = tool;
  let sense: ConstraintSense | undefined;

  if (refs.length === 1) {
    const ent = sketch.entities[refs[0]];
    if (ent?.kind === 'circle') {
      kind = tool === 'radius' ? 'radius' : 'diameter';
    } else if (ent?.kind === 'arc') {
      kind = tool === 'diameter' ? 'diameter' : tool === 'angle' ? 'angle' : 'radius';
    } else if (ent?.kind === 'line' && tool === 'distance') {
      const a = getSolvedPtUv(sketch, ent.p1);
      const b = getSolvedPtUv(sketch, ent.p2);
      if (a && b) {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len > 1e-4 && Math.abs(dx) > 1e-3 * len && Math.abs(dy) > 1e-3 * len) {
          const minX = Math.min(a[0], b[0]);
          const maxX = Math.max(a[0], b[0]);
          const minY = Math.min(a[1], b[1]);
          const maxY = Math.max(a[1], b[1]);
          const t = ((cursorUv[0] - a[0]) * dx + (cursorUv[1] - a[1]) * dy) / (len * len);
          if (t >= -0.15 && t <= 1.15) {
            kind = 'distance';
          } else if (cursorUv[0] >= minX && cursorUv[0] <= maxX) {
            kind = 'horizontalDistance';
          } else if (cursorUv[1] >= minY && cursorUv[1] <= maxY) {
            kind = 'verticalDistance';
          } else {
            kind = 'distance';
          }
        }
      }
    }
  } else if (refs.length >= 2) {
    const e0 = sketch.entities[refs[0]];
    const e1 = sketch.entities[refs[1]];
    // Circle rim → rim / rim → line always uses edge (tangent) distance.
    if (
      (e0?.kind === 'circle' && e1?.kind === 'circle') ||
      (e0?.kind === 'circle' && e1?.kind === 'line') ||
      (e0?.kind === 'line' && e1?.kind === 'circle')
    ) {
      kind = 'distance';
    } else if (e0?.kind === 'line' && e1?.kind === 'line') {
      const a1 = getSolvedPtUv(sketch, e0.p1);
      const a2 = getSolvedPtUv(sketch, e0.p2);
      const b1 = getSolvedPtUv(sketch, e1.p1);
      const b2 = getSolvedPtUv(sketch, e1.p2);
      if (a1 && a2 && b1 && b2) {
        const d1x = a2[0] - a1[0];
        const d1y = a2[1] - a1[1];
        const l1 = Math.hypot(d1x, d1y) || 1;
        const d2x = b2[0] - b1[0];
        const d2y = b2[1] - b1[1];
        const l2 = Math.hypot(d2x, d2y) || 1;
        const cross = Math.abs((d1x * d2y - d1y * d2x) / (l1 * l2));
        if (cross < 0.035 && tool !== 'angle') {
          kind = 'distance';
        } else {
          kind = 'angle';
          const angSpec = computeAngleDimensionSpec(sketch, refs[0], refs[1], cursorUv);
          if (angSpec) {
            sense = angSpec.sense;
            return {
              kind: 'angle',
              refs,
              valueExpr: `${Math.max(0.01, angSpec.angleDeg)} deg`,
              sense,
            };
          }
        }
      }
    } else if (e0?.kind !== 'line' && e1?.kind !== 'line') {
      const p1 = getSolvedPtUv(sketch, refs[0]);
      const p2 = getSolvedPtUv(sketch, refs[1]);
      if (p1 && p2 && tool === 'distance') {
        const minX = Math.min(p1[0], p2[0]);
        const maxX = Math.max(p1[0], p2[0]);
        const minY = Math.min(p1[1], p2[1]);
        const maxY = Math.max(p1[1], p2[1]);
        if (
          Math.abs(p2[0] - p1[0]) > 1e-3 &&
          Math.abs(p2[1] - p1[1]) > 1e-3
        ) {
          if (cursorUv[0] >= minX && cursorUv[0] <= maxX && (cursorUv[1] < minY || cursorUv[1] > maxY)) {
            kind = 'horizontalDistance';
          } else if (cursorUv[1] >= minY && cursorUv[1] <= maxY && (cursorUv[0] < minX || cursorUv[0] > maxX)) {
            kind = 'verticalDistance';
          } else {
            kind = 'distance';
          }
        }
      }
    }
  }

  return {
    kind,
    refs,
    valueExpr: measureDimensionDefaultExpr(kind, refs, sketch),
    ...(sense ? { sense } : {}),
  };
}

export function wouldDimensionOverconstrain(
  doc: DocumentModel,
  sketchId: string,
  dim: { id?: string; kind: DimensionKind; refs: string[]; expr: string; sense?: ConstraintSense; offset?: boolean },
  extraParallel = false,
): boolean {
  const sketch = sketchById(doc, sketchId);
  if (!sketch) return false;
  const ctx = parameterContext(doc);
  const unit: 'length' | 'angle' = dim.kind === 'angle' ? 'angle' : 'length';
  const dimId = dim.id ?? '__probe_dim__';
  if (dim.offset || (dim.id && sketch.dimensions[dim.id]?.offset)) {
    try {
      const mm = lengthMm(dim.expr, ctx);
      return !Number.isFinite(mm);
    } catch {
      return false;
    }
  }

  const baseDimensions = { ...sketch.dimensions };
  delete baseDimensions[dimId];

  const baseParams: SketchParams = {
    plane: sketch.plane,
    lines: sketch.lines,
    circles: sketch.circles,
    arcs: sketch.arcs,
    splines: sketch.splines,
    entities: sketch.entities,
    constraints: sketch.constraints,
    dimensions: baseDimensions,
    solved: sketch.solved,
    ...(sketch.placement ? { placement: sketch.placement } : {}),
    ...(sketch.outline.length ? { outline: sketch.outline } : {}),
    ...(sketch.outlineCurves?.length ? { outlineCurves: sketch.outlineCurves } : {}),
  };

  const { result: baseResult } = solveSketchParams(baseParams, ctx);

  const nextConstraints = { ...sketch.constraints };
  if (extraParallel && dim.refs.length >= 2) {
    nextConstraints['__probe_parallel__'] = {
      id: '__probe_parallel__',
      kind: 'parallel',
      refs: [dim.refs[0], dim.refs[1]],
      inferred: true,
    };
  }

  const nextDimensions = {
    ...baseDimensions,
    [dimId]: {
      id: dimId,
      kind: dim.kind,
      refs: dim.refs,
      expr: { expr: dim.expr, unit },
      driving: true,
      ...(dim.sense ? { sense: dim.sense } : {}),
    },
  };

  const probeParams: SketchParams = {
    plane: sketch.plane,
    lines: sketch.lines,
    circles: sketch.circles,
    arcs: sketch.arcs,
    splines: sketch.splines,
    entities: sketch.entities,
    constraints: nextConstraints,
    dimensions: nextDimensions,
    solved: sketch.solved,
    ...(sketch.placement ? { placement: sketch.placement } : {}),
    ...(sketch.outline.length ? { outline: sketch.outline } : {}),
    ...(sketch.outlineCurves?.length ? { outlineCurves: sketch.outlineCurves } : {}),
  };

  const { result } = solveSketchParams(probeParams, ctx);
  if (result.status === 'failed') return true;

  const baseHasConflict = baseResult.status === 'conflict' || baseResult.conflicting.length > 0;
  const probeHasConflict = result.status === 'conflict' || result.conflicting.length > 0;
  if (
    probeHasConflict &&
    (!baseHasConflict ||
      result.conflicting.length > baseResult.conflicting.length ||
      result.conflicting.includes(dimId) ||
      (extraParallel && result.conflicting.includes('__probe_parallel__')))
  ) {
    return true;
  }

  const baseRedundant = new Set(baseResult.redundant);
  const newRedundantCount = result.redundant.filter((id) => !baseRedundant.has(id)).length;
  return (
    result.redundant.includes(dimId) ||
    (extraParallel && result.redundant.includes('__probe_parallel__')) ||
    result.redundant.length > baseResult.redundant.length ||
    (newRedundantCount > 0 && result.dof >= baseResult.dof)
  );
}

function dimensionMeasuresTrimmedLine(sketch: SketchRecord, kind: DimensionKind, refs: string[]): boolean {
  if (refs.length !== 1) return false;
  if (kind !== 'distance' && kind !== 'horizontalDistance' && kind !== 'verticalDistance') return false;
  const lineId = refs[0];
  return (sketch.cornerRelations ?? []).some((relation) =>
    relation.corners.some(
      (corner) =>
        lineId === corner.line1Id ||
        lineId === corner.line2Id ||
        lineId.endsWith(`::${corner.line1Id}`) ||
        lineId.endsWith(`::${corner.line2Id}`),
    ),
  );
}

export function measureDimensionDefaultExpr(
  kind: DimensionKind,
  refs: string[],
  sketch: SketchRecord,
): string {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const getPt = (id: string) => getSolvedPtUv(sketch, id);

  if (kind === 'radius' || kind === 'diameter') {
    const ent = sketch.entities[refs[0]];
    const r = sketch.solved[refs[0]]?.[2] ?? (ent?.kind === 'circle' || ent?.kind === 'arc' ? ent.radius : 10);
    const val = kind === 'diameter' ? r * 2 : r;
    return `${round2(Math.max(0.1, val))} mm`;
  }

  if (kind === 'angle') {
    if (refs.length === 1) {
      const s = sketch.solved[refs[0]];
      if (s && s.length >= 5) {
        const deg = (Math.abs(s[4] - s[3]) * 180) / Math.PI;
        return `${round2(deg)} deg`;
      }
      return '90 deg';
    }
    const e0 = sketch.entities[refs[0]];
    const e1 = sketch.entities[refs[1]];
    if (e0?.kind === 'line' && e1?.kind === 'line') {
      const a1 = getPt(e0.p1) ?? [0, 0];
      const a2 = getPt(e0.p2) ?? [1, 0];
      const b1 = getPt(e1.p1) ?? [0, 0];
      const b2 = getPt(e1.p2) ?? [0, 1];
      const u1 = [a2[0] - a1[0], a2[1] - a1[1]];
      const u2 = [b2[0] - b1[0], b2[1] - b1[1]];
      const l1 = Math.hypot(u1[0], u1[1]);
      const l2 = Math.hypot(u2[0], u2[1]);
      if (l1 > 1e-6 && l2 > 1e-6) {
        const cos = Math.max(-1, Math.min(1, (u1[0] * u2[0] + u1[1] * u2[1]) / (l1 * l2)));
        const deg = (Math.acos(Math.abs(cos)) * 180) / Math.PI;
        return `${round2(deg)} deg`;
      }
    }
    return '90 deg';
  }

  if (refs.length === 1) {
    const ent = sketch.entities[refs[0]];
    if (ent?.kind === 'line') {
      const p1 = getPt(ent.p1) ?? [0, 0];
      const p2 = getPt(ent.p2) ?? [10, 0];
      if (kind === 'horizontalDistance') return `${round2(Math.max(0.1, Math.abs(p2[0] - p1[0])))} mm`;
      if (kind === 'verticalDistance') return `${round2(Math.max(0.1, Math.abs(p2[1] - p1[1])))} mm`;
      return `${round2(Math.max(0.1, Math.hypot(p2[0] - p1[0], p2[1] - p1[1])))} mm`;
    }
  }

  if (refs.length >= 2) {
    const e0 = sketch.entities[refs[0]];
    const e1 = sketch.entities[refs[1]];

    // Circle rim → circle rim: gap between nearest edges (external) or nested edges
    if (e0?.kind === 'circle' && e1?.kind === 'circle') {
      const c0 = getPt(e0.center) ?? [0, 0];
      const c1 = getPt(e1.center) ?? [0, 0];
      const r0 = sketch.solved[refs[0]]?.[2] ?? e0.radius;
      const r1 = sketch.solved[refs[1]]?.[2] ?? e1.radius;
      const centerDist = Math.hypot(c1[0] - c0[0], c1[1] - c0[1]);
      const external = centerDist - r0 - r1;
      const nested = Math.abs(r0 - r1) - centerDist;
      const edge =
        centerDist >= Math.max(r0, r1) - Math.min(r0, r1) - 1e-6
          ? Math.max(0, external)
          : Math.max(0, nested);
      return `${round2(Math.max(0.1, edge))} mm`;
    }

    // Circle rim → line: perpendicular gap from rim to line
    if (
      (e0?.kind === 'circle' && e1?.kind === 'line') ||
      (e0?.kind === 'line' && e1?.kind === 'circle')
    ) {
      const cir = e0?.kind === 'circle' ? e0 : e1;
      const cirId = e0?.kind === 'circle' ? refs[0] : refs[1];
      const lineEnt = e0?.kind === 'line' ? e0 : e1;
      if (cir?.kind === 'circle' && lineEnt?.kind === 'line') {
        const c = getPt(cir.center) ?? [0, 0];
        const r = sketch.solved[cirId]?.[2] ?? cir.radius;
        const a = getPt(lineEnt.p1) ?? [0, 0];
        const b = getPt(lineEnt.p2) ?? [10, 0];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len > 1e-6) {
          const centerToLine = Math.abs((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / len;
          return `${round2(Math.max(0.1, Math.abs(centerToLine - r)))} mm`;
        }
      }
    }

    if (e0?.kind === 'line' && e1?.kind === 'line') {
      const a1 = getPt(e0.p1) ?? [0, 0];
      const b1 = getPt(e1.p1) ?? [0, 0];
      const b2 = getPt(e1.p2) ?? [10, 0];
      const dx = b2[0] - b1[0];
      const dy = b2[1] - b1[1];
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        const d = Math.abs((a1[0] - b1[0]) * dy - (a1[1] - b1[1]) * dx) / len;
        return `${round2(Math.max(0.1, d))} mm`;
      }
    }

    // Point to line distance (must run before p1 && p2 because getSolvedPtUv returns a midpoint for lines)
    if ((e0?.kind === 'line') !== (e1?.kind === 'line')) {
      const lineEnt = e0?.kind === 'line' ? e0 : e1;
      const ptId = e0?.kind === 'line' ? refs[1] : refs[0];
      const pt = getPt(ptId);
      if (pt && lineEnt?.kind === 'line') {
        const a = getPt(lineEnt.p1) ?? [0, 0];
        const b = getPt(lineEnt.p2) ?? [10, 0];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len > 1e-6) {
          const d = Math.abs((pt[0] - a[0]) * dy - (pt[1] - a[1]) * dx) / len;
          return `${round2(Math.max(0.1, d))} mm`;
        }
      }
    }

    const p1 = getPt(refs[0]);
    const p2 = getPt(refs[1]);
    if (p1 && p2) {
      if (kind === 'horizontalDistance') return `${round2(Math.max(0.1, Math.abs(p2[0] - p1[0])))} mm`;
      if (kind === 'verticalDistance') return `${round2(Math.max(0.1, Math.abs(p2[1] - p1[1])))} mm`;
      return `${round2(Math.max(0.1, Math.hypot(p2[0] - p1[0], p2[1] - p1[1])))} mm`;
    }
  }

  return '10 mm';
}

function applyConstraintOrDimension(
  sketchId: string,
  tool: ConstraintKind | DimensionKind,
  refs: string[],
  sketch: SketchRecord,
  set: (partial: Partial<SketchState>) => void,
) {
  if (isDimensionKind(tool)) {
    const dimId = mintId('dim_');
    const expr = measureDimensionDefaultExpr(tool, refs, sketch);
    dispatchSketch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: dimId,
        kind: tool,
        refs,
        expr,
        driving: true,
        ...(dimensionMeasuresTrimmedLine(sketch, tool, refs) ? { trimmedLine: true } : {}),
      },
      meta: { source: 'ui', label: `Add ${tool} Dimension` },
    });
    set({
      editingDimension: { sketchId, dimensionId: dimId },
    });
    return;
  }

  if ((tool === 'horizontal' || tool === 'vertical' || tool === 'fix') && refs.length > 1 && refs.every((r) => sketch.entities[r]?.kind === 'line')) {
    const commands = refs.map((ref) => ({
      type: 'sketch.addConstraint',
      version: 1,
      params: {
        sketch: sketchId,
        kind: tool,
        refs: [ref],
      },
      meta: { source: 'ui' as const, label: `Add ${tool} Constraint` },
    }));
    applyingCommand = true;
    try {
      useDocumentStore.getState().dispatchTransaction({ label: `Add ${tool} Constraint`, commands });
    } finally {
      applyingCommand = false;
    }
    return;
  }

  dispatchSketch({
    type: 'sketch.addConstraint',
    version: 1,
    params: {
      sketch: sketchId,
      kind: tool,
      refs,
    },
    meta: { source: 'ui', label: `Add ${tool} Constraint` },
  });
}

function seedCornersFromSelection(
  sketch: SketchRecord | null,
  selectedLineIds: string[],
  ctx: ReturnType<typeof parameterContext>,
): { corners: CornerPick[]; activeLineId: string | null } {
  if (!sketch || selectedLineIds.length === 0) return { corners: [], activeLineId: null };
  const validIds = selectedLineIds.filter((id) => {
    const curve =
      sketch.lines.find((l) => l.id === id) ??
      sketch.arcs.find((a) => a.id === id) ??
      sketch.circles.find((c) => c.id === id) ??
      sketch.splines.find((sp) => sp.id === id);
    const ent = sketch.entities[id];
    return curve && !curve.construction && !ent?.construction;
  });
  if (validIds.length === 0) return { corners: [], activeLineId: null };
  if (validIds.length === 1) return { corners: [], activeLineId: validIds[0] };
  const corners: CornerPick[] = [];
  for (let i = 0; i < validIds.length; i += 1) {
    for (let j = i + 1; j < validIds.length; j += 1) {
      const pair = resolveCornerCandidate(sketch, validIds[i], validIds[j], ctx);
      if (pair && !corners.some((c) => sameCornerPick(c, pair))) {
        corners.push(pair);
      }
    }
  }
  return { corners, activeLineId: validIds[validIds.length - 1] };
}

const ORIGIN_DATUM_PLANE: Record<string, PlaneId> = {
  dat_plane_xy: 'xy',
  dat_plane_xz: 'xz',
  dat_plane_yz: 'yz',
};

/** A plane the user already clicked, before a new sketch asks for one. */
function selectedSketchPlane(): { kind: 'origin'; plane: PlaneId } | { kind: 'datum'; id: string } | null {
  const id = featureIdOf(useSelectionStore.getState().items);
  if (!id) return null;
  const origin = ORIGIN_DATUM_PLANE[id];
  if (origin) return { kind: 'origin', plane: origin };
  const doc = useDocumentStore.getState().document;
  const feature = doc.features.find((item) => item.id === id);
  if (
    feature &&
    (feature.type === 'construction.offsetPlane' ||
      feature.type === 'construction.anglePlane' ||
      feature.type === 'construction.midplane' ||
      feature.type === 'construction.planeAlongPath' ||
      feature.type === 'construction.planeTwoEdges' ||
      feature.type === 'construction.planeThreePoints' ||
      feature.type === 'construction.planeTangent')
  ) {
    return { kind: 'datum', id };
  }
  const datum = doc.datums[id];
  if (datum?.kind === 'plane' && !datum.builtIn) return { kind: 'datum', id };
  return null;
}

type SketchModifyTool =
  | 'trim'
  | 'extend'
  | 'mirror'
  | 'offset'
  | 'sketchFillet'
  | 'chamfer'
  | 'sketchMove'
  | 'patternRect'
  | 'patternCirc';

function isModifyExistingTool(tool: SketchState['tool']): tool is SketchModifyTool {
  return (
    tool === 'trim' ||
    tool === 'extend' ||
    tool === 'mirror' ||
    tool === 'offset' ||
    tool === 'sketchFillet' ||
    tool === 'chamfer' ||
    tool === 'sketchMove' ||
    tool === 'patternRect' ||
    tool === 'patternCirc'
  );
}

function startModifyToolById(state: SketchState, tool: SketchModifyTool): void {
  const starters: Record<SketchModifyTool, () => void> = {
    trim: state.startTrim,
    extend: state.startExtend,
    mirror: state.startMirror,
    offset: state.startOffset,
    sketchFillet: state.startSketchFillet,
    chamfer: state.startChamfer,
    sketchMove: state.startSketchMove,
    patternRect: state.startPatternRect,
    patternCirc: state.startPatternCirc,
  };
  starters[tool]();
}

function selectedExistingSketchId(): string | null {
  const doc = useDocumentStore.getState().document;
  const items = useSelectionStore.getState().items;
  const curveSketchId = curvesOf(items).find(
    (c): c is Extract<typeof c, { kind: 'line' }> =>
      c.kind === 'line' && Boolean(sketchById(doc, c.sketchId)),
  )?.sketchId;
  if (curveSketchId) return curveSketchId;
  const featId = featureIdOf(items);
  return featId && sketchById(doc, featId) ? featId : null;
}

function ensureSketchForModifyTool(
  set: (partial: Partial<SketchState>) => void,
  get: () => SketchState,
  tool: SketchModifyTool,
): string | null {
  const cur = get();
  if (
    cur.sketchId &&
    cur.plane &&
    cur.mode !== 'idle' &&
    cur.mode !== 'pick-plane' &&
    cur.mode !== 'pick-sketch'
  ) {
    return cur.sketchId;
  }
  const targetId = selectedExistingSketchId();
  if (targetId) {
    get().openSketch(targetId, true);
    return get().sketchId;
  }
  activateTool('sketch', 'Sketch');
  clearSketchInference();
  const sel = useSelectionStore.getState();
  sel.clearRegions();
  sel.hoverRegion(null);
  sel.setFace(null);
  set({
    mode: 'pick-sketch',
    tool,
    showOrigin: false,
    plane: null,
    placement: null,
    sketchId: null,
    draft: [],
    draftSnaps: [],
    circleTangentPicks: [],
    circleTangentHoverCurveId: null,
    cursor: null,
    rawCursor: null,
    snapKind: null,
    lockLength: null,
    lockAngle: null,
    tracked: [],
    guides: [],
    snapTargets: [],
    snapInferredAngle: null,
    constraintTool: null,
    constraintSketchId: null,
    constraintPicks: [],
    editingDimension: null,
    trimExtendPreview: null,
    selectedSplinePoint: null,
  });
  return null;
}

function armDraw(
  set: (partial: Partial<SketchState>) => void,
  get: () => SketchState,
  tool:
    | 'line'
    | 'rectangle'
    | 'circle'
    | 'arc'
    | 'ellipse'
    | 'spline'
    | 'polygon'
    | 'point'
    | 'trim'
    | 'extend'
    | 'mirror'
    | 'offset'
    | 'sketchFillet'
    | 'chamfer'
    | 'sketchMove'
    | 'patternRect'
    | 'patternCirc',
) {
  const chosenPlane = selectedSketchPlane();
  activateTool('sketch', 'Sketch');
  clearSketchInference();
  const sel = useSelectionStore.getState();
  sel.clearRegions();
  sel.hoverRegion(null);
  if (
    tool === 'line' ||
    tool === 'rectangle' ||
    tool === 'circle' ||
    tool === 'arc' ||
    tool === 'ellipse' ||
    tool === 'spline' ||
    tool === 'polygon' ||
    tool === 'trim' ||
    tool === 'extend'
  ) {
    sel.clearCurves();
    sel.clearConstraints();
    sel.hoverCurve(null);
    sel.selectFeature(null);
  }
  set({
    tool,
    snapTargets: [],
  snapInferredAngle: null,
    constraintTool: null,
    constraintSketchId: null,
    constraintPicks: [],
    editingDimension: null,
    trimExtendPreview: null,
    selectedSplinePoint: null,
    ...(tool !== 'mirror'
      ? {
          mirrorPick: 'objects' as const,
          mirrorObjectIds: [],
          mirrorAxisLineId: null,
          mirrorSolidEdges: [],
          mirrorSolidAxis: null,
          editingMirrorId: null,
        }
      : {}),
    ...(tool !== 'offset' ? { offsetTarget: null, offsetAnchorUv: null, offsetHovered: null } : {}),
    ...(tool !== 'sketchFillet' && tool !== 'chamfer'
      ? { cornerPicks: [], cornerActiveLineId: null, cornerActiveUv: null, cornerHover: null }
      : {}),
    ...(tool !== 'sketchMove'
      ? {
          sketchMoveIds: [],
          sketchMovePivot: null,
          sketchMovePickPivot: false,
          sketchMoveTx: 0,
          sketchMoveTy: 0,
          sketchMoveAngle: 0,
          sketchMoveCopy: false,
          sketchMoveActiveEdit: null,
          sketchMoveEditText: '0',
        }
      : {}),
    ...(tool !== 'patternRect'
      ? {
          patternObjectIds: [],
          patternMode: 'distance',
          patternStepType: 'total',
          patternPick: 'objects',
          patternCount1: 3,
          patternDist1: '0',
          patternCount2: 3,
          patternDist2: '0',
          patternDistTyped: false,
          patternAxis1Start: null,
          patternAxis1End: null,
          patternAxis2Start: null,
          patternAxis2End: null,
          patternAxis1Dir: null,
          patternAxis2Dir: null,
          patternAxisSwap: false,
          patternArrowOrdered: false,
        }
      : {}),
    ...(tool !== 'patternCirc'
      ? {
          patternCircObjectIds: [],
          patternCircCenter: null,
          patternCircCount: 3,
          patternCircType: 'full',
          patternCircAngle: '180',
          patternCircFlip: false,
          patternCircPick: 'objects',
          patternCircCenterHover: null,
        }
      : {}),
  });
  if (!isModifyExistingTool(tool)) {
    const face = pickedFaceOf(useSelectionStore.getState().items);
    if (face && !currentSketchHosts(face)) {
      get().pickFace(face.origin, face.normal, face.outline ?? [], hostForPick(face));
      return;
    }
    if (!face && chosenPlane) {
      useSelectionStore.getState().selectFeature(null);
      if (chosenPlane.kind === 'origin') {
        get().pickPlane(chosenPlane.plane);
        return;
      }
      get().pickDatumPlane(chosenPlane.id);
      if (get().mode === 'draw') return;
    }
  }
  useSelectionStore.getState().setFace(null);
  const { plane } = get();
  if (plane) {
    set({
      mode: 'draw',
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
    });
    return;
  }
  if (isModifyExistingTool(tool)) {
    set({
      mode: 'pick-sketch',
      showOrigin: false,
      placement: null,
      sketchId: null,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      guides: [],
      snapTargets: [],
  snapInferredAngle: null,
    });
    return;
  }
  set({
    mode: 'pick-plane',
    showOrigin: true,
    placement: null,
    draft: [],
    draftSnaps: [],
    circleTangentPicks: [],
    circleTangentHoverCurveId: null,
    cursor: null,
    rawCursor: null,
    snapKind: null,
    guides: [],
    snapTargets: [],
  snapInferredAngle: null,
  });
}

type InferredCon = {
  id?: string;
  kind: ConstraintKind;
  refs: string[];
  inferred?: boolean;
  sense?: ConstraintSense;
};

function pointToSegDist(p: [number, number], a: [number, number], b: [number, number]): { dist: number; t: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return { dist: Math.hypot(p[0] - a[0], p[1] - a[1]), t: 0 };
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return {
    dist: Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t)),
    t,
  };
}

function inferPointConstraints(
  sketch: SketchRecord | null,
  ptId: string,
  uv: [number, number],
  snapKind: SnapKind | null,
  ctx: ReturnType<typeof parameterContext>,
): InferredCon[] {
  const out: InferredCon[] = [];
  const tol = 0.025;

  // Build transitive closure of points already coincident with ptId so we never
  // infer self-referential or redundant constraints (e.g. pointOnCurve on own line
  // or on a line whose endpoint is already coincident with ptId).
  const coincidentPts = new Set<string>([ptId]);
  if (sketch) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const con of Object.values(sketch.constraints)) {
        if (con.kind !== 'coincident' || con.refs.length < 2) continue;
        const [r0, r1] = con.refs;
        if (coincidentPts.has(r0) && !coincidentPts.has(r1)) {
          coincidentPts.add(r1);
          changed = true;
        } else if (coincidentPts.has(r1) && !coincidentPts.has(r0)) {
          coincidentPts.add(r0);
          changed = true;
        }
      }
    }
  }

  const hasCurveConstraint = (curveId: string, kinds: ReadonlyArray<ConstraintKind>) => {
    if (!sketch) return false;
    return Object.values(sketch.constraints).some(
      (c) =>
        kinds.includes(c.kind) &&
        c.refs.includes(curveId) &&
        c.refs.some((r) => coincidentPts.has(r)),
    );
  };

  // 1. Check existing point entities in this sketch (endpoints, centers)
  if (sketch) {
    for (const ent of Object.values(sketch.entities)) {
      if (ent.kind !== 'point' || coincidentPts.has(ent.id)) continue;
      const coords = sketch.solved[ent.id] ?? [ent.x, ent.y];
      if (Math.hypot(uv[0] - coords[0], uv[1] - coords[1]) <= tol) {
        out.push({ kind: 'coincident', refs: [ptId, ent.id], inferred: true });
        return out;
      }
    }
  }

  // 2. Check origin coincidence when snapped to center/origin or endpoint at (0,0)
  if (
    !coincidentPts.has(ORIGIN_POINT_ID) &&
    (snapKind === 'center' || snapKind === 'endpoint') &&
    Math.hypot(uv[0], uv[1]) <= 0.05
  ) {
    out.push({ kind: 'coincident', refs: [ptId, ORIGIN_POINT_ID], inferred: true });
    return out;
  }

  if (!sketch) return out;

  // 3. Check midpoint of existing lines
  for (const line of sketch.lines) {
    if (coincidentPts.has(`${line.id}_p1`) || coincidentPts.has(`${line.id}_p2`)) continue;
    if (hasCurveConstraint(line.id, ['midpoint'])) continue;
    try {
      const ends = lineUv(line, ctx);
      const mid: [number, number] = [(ends.start[0] + ends.end[0]) / 2, (ends.start[1] + ends.end[1]) / 2];
      const len = Math.hypot(ends.end[0] - ends.start[0], ends.end[1] - ends.start[1]);
      if (len > 1e-3 && Math.hypot(uv[0] - mid[0], uv[1] - mid[1]) <= tol) {
        out.push({ kind: 'midpoint', refs: [ptId, line.id], inferred: true });
        return out;
      }
    } catch {}
  }

  // 4. Check midpoint of existing arcs
  if (snapKind === 'midpoint') {
    for (const arc of sketch.arcs) {
      if (
        coincidentPts.has(`${arc.id}_p1`) ||
        coincidentPts.has(`${arc.id}_p2`) ||
        coincidentPts.has(`${arc.id}_c`)
      ) {
        continue;
      }
      if (hasCurveConstraint(arc.id, ['midpoint'])) continue;
      if (Math.hypot(uv[0] - arc.mid[0], uv[1] - arc.mid[1]) <= 0.05) {
        out.push({ kind: 'midpoint', refs: [ptId, arc.id], inferred: true });
        return out;
      }
    }
  }

  // 4.5. Check earlier coplanar sketches and solid body edges for parametric cross-feature links
  if (snapKind === 'center' || snapKind === 'endpoint' || snapKind === 'midpoint') {
    const extRef = findExternalSnapRef(
      useDocumentStore.getState().document,
      useKernelStore.getState().solids,
      sketch,
      sketch.plane,
      sketch.placement,
      uv,
      snapKind,
    );
    if (extRef) {
      out.push({
        kind: 'fix',
        refs: [ptId],
        inferred: true,
        sense: {
          fixedCoords: { [ptId]: [uv[0], uv[1]] },
          externalRef: extRef,
        },
      });
      return out;
    }
  }

  // 5. Check pointOnCurve for lines, circles, and arcs even when another snap (e.g. ortho/infer) also fired
  for (const line of sketch.lines) {
    if (coincidentPts.has(`${line.id}_p1`) || coincidentPts.has(`${line.id}_p2`)) continue;
    if (hasCurveConstraint(line.id, ['pointOnCurve', 'midpoint'])) continue;
    try {
      const ends = lineUv(line, ctx);
      const hit = pointToSegDist(uv, ends.start, ends.end);
      if (hit.dist <= 0.04 && hit.t > 0.02 && hit.t < 0.98) {
        out.push({ kind: 'pointOnCurve', refs: [ptId, line.id], inferred: true });
        return out;
      }
    } catch {}
  }
  for (const circle of sketch.circles) {
    if (coincidentPts.has(`${circle.id}_c`)) continue;
    if (hasCurveConstraint(circle.id, ['pointOnCurve'])) continue;
    try {
      const r = lengthMm(circle.radius, ctx);
      const d = Math.abs(Math.hypot(uv[0] - circle.center[0], uv[1] - circle.center[1]) - r);
      if (d <= 0.04) {
        out.push({ kind: 'pointOnCurve', refs: [ptId, circle.id], inferred: true });
        return out;
      }
    } catch {}
  }
  for (const arc of sketch.arcs) {
    if (
      coincidentPts.has(`${arc.id}_p1`) ||
      coincidentPts.has(`${arc.id}_p2`) ||
      coincidentPts.has(`${arc.id}_c`)
    ) {
      continue;
    }
    if (hasCurveConstraint(arc.id, ['pointOnCurve', 'midpoint'])) continue;
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (fitted) {
      const d = Math.abs(Math.hypot(uv[0] - fitted.center[0], uv[1] - fitted.center[1]) - fitted.radius);
      if (d <= 0.04) {
        out.push({ kind: 'pointOnCurve', refs: [ptId, arc.id], inferred: true });
        return out;
      }
    }
  }
  if (snapKind === 'onCurve' || snapKind === 'infer' || snapKind === 'tangent') {
    if (!coincidentPts.has(ORIGIN_POINT_ID)) {
      if (Math.abs(uv[1]) <= 0.02 && !hasCurveConstraint(AXIS_U_ID, ['pointOnCurve'])) {
        out.push({ kind: 'pointOnCurve', refs: [ptId, AXIS_U_ID], inferred: true });
        return out;
      }
      if (Math.abs(uv[0]) <= 0.02 && !hasCurveConstraint(AXIS_V_ID, ['pointOnCurve'])) {
        out.push({ kind: 'pointOnCurve', refs: [ptId, AXIS_V_ID], inferred: true });
        return out;
      }
    }
  }

  return out;
}

function matchesTargetLineUv(
  ends: { start: [number, number]; end: [number, number] },
  targetLines: readonly [[number, number], [number, number]][],
): boolean {
  for (const [ta, tb] of targetLines) {
    const fwd =
      Math.hypot(ends.start[0] - ta[0], ends.start[1] - ta[1]) <= 0.05 &&
      Math.hypot(ends.end[0] - tb[0], ends.end[1] - tb[1]) <= 0.05;
    const rev =
      Math.hypot(ends.start[0] - tb[0], ends.start[1] - tb[1]) <= 0.05 &&
      Math.hypot(ends.end[0] - ta[0], ends.end[1] - ta[1]) <= 0.05;
    if (fwd || rev) return true;
  }
  return false;
}

function inferLineConstraints(
  sketch: SketchRecord | null,
  lineId: string,
  a: [number, number],
  b: [number, number],
  startSnap: SnapKind | null,
  endSnap: SnapKind | null,
  ctx: ReturnType<typeof parameterContext>,
  snapTargetLines: readonly [[number, number], [number, number]][] = [],
  inferredAngleKind: 'parallel' | 'perpendicular' | null = null,
): InferredCon[] {
  const out: InferredCon[] = [
    ...inferPointConstraints(sketch, `${lineId}_p1`, a, startSnap, ctx),
    ...inferPointConstraints(sketch, `${lineId}_p2`, b, endSnap, ctx),
  ];

  const du = b[0] - a[0];
  const dv = b[1] - a[1];
  const len = Math.hypot(du, dv);
  if (len < 1e-4) return out;

  // Horizontal / Vertical when snapped ortho or infer
  if (endSnap === 'ortho' || endSnap === 'infer') {
    if (Math.abs(dv) <= 1e-4 * len) {
      out.push({ kind: 'horizontal', refs: [lineId], inferred: true });
    } else if (Math.abs(du) <= 1e-4 * len) {
      out.push({ kind: 'vertical', refs: [lineId], inferred: true });
    }
  }

  if (!sketch) return out;

  // Perpendicular snap to an existing line (connected or armed reference line)
  if (endSnap === 'perpendicular' || inferredAngleKind === 'perpendicular') {
    let connectedMatch: string | null = null;
    let targetMatch: string | null = null;
    for (const other of sketch.lines) {
      try {
        const ends = lineUv(other, ctx);
        const odx = ends.end[0] - ends.start[0];
        const ody = ends.end[1] - ends.start[1];
        const olen = Math.hypot(odx, ody);
        const isPerpAngle = olen > 1e-4 && Math.abs((du * odx + dv * ody) / (len * olen)) <= 0.05;
        if (!isPerpAngle) continue;
        const isTarget = snapTargetLines.length > 0 && matchesTargetLineUv(ends, snapTargetLines);
        const hitA = pointToSegDist(a, ends.start, ends.end);
        const hitB = pointToSegDist(b, ends.start, ends.end);
        if (isTarget) {
          targetMatch = other.id;
          if (Math.min(hitA.dist, hitB.dist) <= 0.05) {
            connectedMatch = other.id;
            break;
          }
        } else if (Math.min(hitA.dist, hitB.dist) <= 0.05 && !connectedMatch) {
          connectedMatch = other.id;
        }
      } catch {}
    }
    const chosenPerp = connectedMatch ?? targetMatch;
    if (chosenPerp) {
      out.push({ kind: 'perpendicular', refs: [lineId, chosenPerp], inferred: true });
    }
  }

  // Live parallel angle-inference snap to an existing angled sketch line
  if (endSnap === 'parallel' || inferredAngleKind === 'parallel') {
    let targetMatch: string | null = null;
    let fallbackMatch: string | null = null;
    let fallbackDist = Infinity;
    const mid: [number, number] = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    const axisSkipSin = Math.sin((1.0 * Math.PI) / 180);
    for (const other of sketch.lines) {
      try {
        const ends = lineUv(other, ctx);
        const odx = ends.end[0] - ends.start[0];
        const ody = ends.end[1] - ends.start[1];
        const olen = Math.hypot(odx, ody);
        if (olen <= 1e-4) continue;
        const dot = Math.abs((du * odx + dv * ody) / (len * olen));
        if (dot < 0.995) continue;
        if (snapTargetLines.length > 0 && matchesTargetLineUv(ends, snapTargetLines)) {
          targetMatch = other.id;
          break;
        }
        const oux = odx / olen;
        const ouy = ody / olen;
        if (Math.abs(oux) <= axisSkipSin || Math.abs(ouy) <= axisSkipSin) continue;
        const d = pointToSegDist(mid, ends.start, ends.end).dist;
        if (d < fallbackDist) {
          fallbackDist = d;
          fallbackMatch = other.id;
        }
      } catch {}
    }
    const chosenPar = targetMatch ?? fallbackMatch;
    if (chosenPar) {
      out.push({ kind: 'parallel', refs: [lineId, chosenPar], inferred: true });
    }
  }

  // Tangent inference when starting or ending on a circle/arc at a tangent angle
  for (const circle of sketch.circles) {
    try {
      const r = lengthMm(circle.radius, ctx);
      for (const endPt of [a, b]) {
        const distToRim = Math.abs(Math.hypot(endPt[0] - circle.center[0], endPt[1] - circle.center[1]) - r);
        if (distToRim <= 0.04 && r > 1e-3) {
          const rx = (endPt[0] - circle.center[0]) / r;
          const ry = (endPt[1] - circle.center[1]) / r;
          const dot = Math.abs((du / len) * rx + (dv / len) * ry);
          if (dot <= Math.sin((1.8 * Math.PI) / 180)) {
            out.push({ kind: 'tangent', refs: [lineId, circle.id], inferred: true });
            break;
          }
        }
      }
    } catch {}
  }
  for (const arc of sketch.arcs) {
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (!fitted || fitted.radius <= 1e-3) continue;
    for (const endPt of [a, b]) {
      const distToRim = Math.abs(Math.hypot(endPt[0] - fitted.center[0], endPt[1] - fitted.center[1]) - fitted.radius);
      if (distToRim <= 0.04) {
        const rx = (endPt[0] - fitted.center[0]) / fitted.radius;
        const ry = (endPt[1] - fitted.center[1]) / fitted.radius;
        const dot = Math.abs((du / len) * rx + (dv / len) * ry);
        if (dot <= Math.sin((1.8 * Math.PI) / 180)) {
          out.push({ kind: 'tangent', refs: [lineId, arc.id], inferred: true });
          break;
        }
      }
    }
  }

  return out;
}

function drivingExpr(typed: string | null, fallbackMm: number): string {
  if (typed && isParametricExpr(typed)) return typed.trim();
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  return `${round6(Math.abs(fallbackMm))} mm`;
}

function saveRectangle(
  sketchId: string,
  plane: PlaneId,
  from: Pt,
  to: Pt,
  startSnap: SnapKind | null = null,
  endSnap: SnapKind | null = null,
): boolean {
  const { placement, rectMode, lockLength, lockAngle, typedLengthExpr, typedAngleExpr } = useSketchStore.getState();
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  const ctx = parameterContext(doc);
  const a = toPlaneUv(new THREE.Vector3(...from), plane, placement);
  const b = toPlaneUv(new THREE.Vector3(...to), plane, placement);
  const corners = rectangleCorners(rectMode, [a[0], a[1]], [b[0], b[1]]);
  if (!corners || !rectangleHasArea(rectMode, [a[0], a[1]], [b[0], b[1]])) return false;

  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const lineIds = [mintId('ln_'), mintId('ln_'), mintId('ln_'), mintId('ln_')];
  const centerPtId = rectMode === 'center' ? mintId('pt_') : null;
  const findCornerIdx = (pt: [number, number]) =>
    corners.findIndex((c) => Math.hypot(c[0] - pt[0], c[1] - pt[1]) <= 1e-3);
  const startCornerIdx = rectMode === 'corner' ? Math.max(0, findCornerIdx([a[0], a[1]])) : -1;
  const endCornerIdx = findCornerIdx([b[0], b[1]]);

  const commands = [];
  if (centerPtId) {
    const centerConstraints = inferPointConstraints(sketch, centerPtId, [a[0], a[1]], startSnap, ctx);
    commands.push({
      type: 'sketch.addPoint',
      version: 1,
      params: {
        sketch: sketchId,
        id: centerPtId,
        plane,
        uv: [round6(a[0]), round6(a[1])] as [number, number],
        construction: true,
        ...(centerConstraints.length ? { constraints: centerConstraints } : {}),
      },
      meta: { source: 'ui' as const, label: 'Point' },
    });
  }

  for (let i = 0; i < corners.length; i += 1) {
    const start = fromPlaneUv(corners[i], plane, placement);
    const end = fromPlaneUv(corners[(i + 1) % corners.length], plane, placement);
    const params = lineCommandParams(plane, [start.x, start.y, start.z], [end.x, end.y, end.z], placement);
    if (!params) return false;

    const constraints: InferredCon[] = [
      {
        kind: i % 2 === 0 ? 'horizontal' : 'vertical',
        refs: [lineIds[i]],
        inferred: true,
      },
    ];
    // Connect previous rectangle side's p2 to this side's p1
    if (i > 0) {
      constraints.push({
        kind: 'coincident',
        refs: [`${lineIds[i - 1]}_p2`, `${lineIds[i]}_p1`],
        inferred: true,
      });
    }
    if (i === 3) {
      constraints.push({
        kind: 'coincident',
        refs: [`${lineIds[3]}_p2`, `${lineIds[0]}_p1`],
        inferred: true,
      });
      if (centerPtId) {
        constraints.push({
          kind: 'symmetric',
          refs: [`${lineIds[0]}_p1`, `${lineIds[2]}_p1`, centerPtId],
          inferred: true,
        });
      }
    }
    if (i === startCornerIdx) {
      constraints.push(...inferPointConstraints(sketch, `${lineIds[i]}_p1`, corners[i], startSnap, ctx));
    }
    if (i === endCornerIdx) {
      constraints.push(...inferPointConstraints(sketch, `${lineIds[i]}_p1`, corners[i], endSnap, ctx));
    }

    const dimensions =
      i === 0 && lockLength != null
        ? [{ kind: 'distance' as const, refs: [lineIds[0]], expr: drivingExpr(typedLengthExpr, lockLength), driving: true }]
        : i === 1 && lockAngle != null
          ? [{ kind: 'distance' as const, refs: [lineIds[1]], expr: drivingExpr(typedAngleExpr, lockAngle), driving: true }]
          : undefined;

    commands.push({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: lineIds[i],
        plane,
        ...params,
        ...(useSketchStore.getState().drawConstruction ? { construction: true } : {}),
        constraints,
        ...(dimensions ? { dimensions } : {}),
      },
      meta: { source: 'ui' as const, label: 'Line' },
    });
  }
  applyingCommand = true;
  try {
    useDocumentStore.getState().dispatchTransaction({ label: 'Rectangle', commands });
  } finally {
    applyingCommand = false;
  }
  return true;
}

function saveThreePointRectangle(
  sketchId: string,
  plane: PlaneId,
  p0: Pt,
  p1: Pt,
  p2: Pt,
  snaps: (SnapKind | null)[] = [],
): boolean {
  const { placement, lockLength, typedLengthExpr, drawConstruction } = useSketchStore.getState();
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  const ctx = parameterContext(doc);
  const u0 = toPlaneUv(new THREE.Vector3(...p0), plane, placement);
  const u1 = toPlaneUv(new THREE.Vector3(...p1), plane, placement);
  const u2 = toPlaneUv(new THREE.Vector3(...p2), plane, placement);
  const corners = threePointRectangleCorners([u0[0], u0[1]], [u1[0], u1[1]], [u2[0], u2[1]]);
  if (!corners || !threePointRectangleHasArea([u0[0], u0[1]], [u1[0], u1[1]], [u2[0], u2[1]])) {
    return false;
  }
  const lineIds = [mintId('ln_'), mintId('ln_'), mintId('ln_'), mintId('ln_')];
  const commands = [];
  for (let i = 0; i < 4; i += 1) {
    const start = fromPlaneUv(corners[i], plane, placement);
    const end = fromPlaneUv(corners[(i + 1) % 4], plane, placement);
    const params = lineCommandParams(plane, [start.x, start.y, start.z], [end.x, end.y, end.z], placement);
    if (!params) return false;
    const constraints: InferredCon[] = [];
    if (i > 0) {
      constraints.push({
        kind: 'coincident',
        refs: [`${lineIds[i - 1]}_p2`, `${lineIds[i]}_p1`],
        inferred: true,
      });
    }
    if (i === 1) {
      constraints.push({ kind: 'perpendicular', refs: [lineIds[0], lineIds[1]], inferred: true });
    } else if (i === 2) {
      constraints.push({ kind: 'parallel', refs: [lineIds[0], lineIds[2]], inferred: true });
    } else if (i === 3) {
      constraints.push({
        kind: 'coincident',
        refs: [`${lineIds[3]}_p2`, `${lineIds[0]}_p1`],
        inferred: true,
      });
      constraints.push({ kind: 'parallel', refs: [lineIds[1], lineIds[3]], inferred: true });
    }
    if (i === 0) {
      constraints.push(...inferPointConstraints(sketch, `${lineIds[0]}_p1`, corners[0], snaps[0] ?? null, ctx));
    } else if (i === 1) {
      constraints.push(...inferPointConstraints(sketch, `${lineIds[1]}_p1`, corners[1], snaps[1] ?? null, ctx));
    } else if (i === 2) {
      constraints.push(...inferPointConstraints(sketch, `${lineIds[2]}_p1`, corners[2], snaps[2] ?? null, ctx));
    }
    const dimensions =
      i === 1 && lockLength != null
        ? [{ kind: 'distance' as const, refs: [lineIds[1]], expr: drivingExpr(typedLengthExpr, lockLength), driving: true }]
        : undefined;
    commands.push({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: lineIds[i],
        plane,
        ...params,
        ...(drawConstruction ? { construction: true } : {}),
        constraints,
        ...(dimensions ? { dimensions } : {}),
      },
      meta: { source: 'ui' as const, label: 'Line' },
    });
  }
  applyingCommand = true;
  try {
    useDocumentStore.getState().dispatchTransaction({ label: '3-Point Rectangle', commands });
  } finally {
    applyingCommand = false;
  }
  return true;
}

/** Resolve a sketch line, circle, or arc into a 2D tangent primitive for 2/3-tangent circle solving. */
export function resolveTangentPickCurve(
  sketch: SketchRecord,
  pick: { curveId: string; solidEdge?: PickedSketchSolidEdge },
  ctx: ReturnType<typeof parameterContext>,
): TangentCurve2D | null {
  if (pick.solidEdge) {
    const g = pick.solidEdge.geom;
    if (g.kind === 'line') {
      return { kind: 'line', id: pick.curveId, a: g.a, b: g.b };
    }
    if (g.kind === 'circle') {
      return { kind: 'circle', id: pick.curveId, center: g.center, radius: g.radius };
    }
    return null;
  }
  return sketchTangentCurve(sketch, pick.curveId, ctx);
}

export function sketchTangentCurve(
  sketch: SketchRecord,
  curveId: string,
  ctx: ReturnType<typeof parameterContext>,
): TangentCurve2D | null {
  const line = sketch.lines.find((l) => l.id === curveId);
  if (line) {
    try {
      const uv = lineUv(line, ctx);
      return { kind: 'line', id: line.id, a: uv.start, b: uv.end };
    } catch {
      return null;
    }
  }
  const circle = sketch.circles.find((c) => c.id === curveId);
  if (circle) {
    try {
      const r = lengthMm(circle.radius, ctx);
      if (r >= 1e-4) return { kind: 'circle', id: circle.id, center: circle.center, radius: r };
    } catch {}
    return null;
  }
  const arc = sketch.arcs.find((a) => a.id === curveId);
  if (arc) {
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (fitted && fitted.radius >= 1e-4) {
      return { kind: 'circle', id: arc.id, center: fitted.center, radius: fitted.radius };
    }
    return null;
  }
  return null;
}

function saveCircle(
  sketchId: string,
  plane: PlaneId,
  mode: CircleMode,
  snaps: (SnapKind | null)[],
  ...pts: Pt[]
): boolean {
  const { placement, lockLength, typedLengthExpr } = useSketchStore.getState();
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  const ctx = parameterContext(doc);
  const uvs = pts.map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
  let fitted: { center: [number, number]; radius: number } | null = null;
  if (mode === 'center' && uvs.length >= 2) {
    fitted = fitCircle('center', [uvs[0]], uvs[1]);
  } else if (mode === 'twoPoint' && uvs.length >= 2) {
    fitted = fitCircle('twoPoint', [uvs[0]], uvs[1]);
  } else if (mode === 'threePoint' && uvs.length >= 3) {
    fitted = fitCircle('threePoint', [uvs[0], uvs[1]], uvs[2]);
  }
  if (!fitted || fitted.radius < 1e-4) return false;
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const circleId = mintId('cir_');
  const constraints: InferredCon[] = [];
  if (mode === 'center') {
    constraints.push(...inferPointConstraints(sketch, `${circleId}_c`, fitted.center, snaps[0] ?? null, ctx));
    if (snaps[1] === 'tangent' && sketch) {
      const tanTol = 1e-2;
      const seen = new Set<string>();
      for (const line of sketch.lines) {
        let uv: { start: [number, number]; end: [number, number] };
        try {
          uv = lineUv(line, ctx);
        } catch {
          continue;
        }
        const ldx = uv.end[0] - uv.start[0];
        const ldy = uv.end[1] - uv.start[1];
        const lLen = Math.hypot(ldx, ldy);
        if (lLen < 1e-5) continue;
        const perpDist =
          Math.abs((fitted.center[0] - uv.start[0]) * ldy - (fitted.center[1] - uv.start[1]) * ldx) / lLen;
        if (Math.abs(perpDist - fitted.radius) > tanTol) continue;
        const rimDistToLine =
          Math.abs((uvs[1][0] - uv.start[0]) * ldy - (uvs[1][1] - uv.start[1]) * ldx) / lLen;
        if (rimDistToLine > tanTol) continue;
        if (!seen.has(line.id)) {
          seen.add(line.id);
          constraints.push({ kind: 'tangent', refs: [circleId, line.id] });
        }
      }
      for (const other of sketch.circles) {
        let otherR: number;
        try {
          otherR = lengthMm(other.radius, ctx);
        } catch {
          continue;
        }
        const d = Math.hypot(fitted.center[0] - other.center[0], fitted.center[1] - other.center[1]);
        if (
          Math.abs(d - (fitted.radius + otherR)) <= tanTol ||
          Math.abs(d - Math.abs(fitted.radius - otherR)) <= tanTol
        ) {
          if (!seen.has(other.id)) {
            seen.add(other.id);
            constraints.push({ kind: 'tangent', refs: [circleId, other.id] });
          }
        }
      }
      for (const arc of sketch.arcs) {
        const fittedArc = fitArc(arc.start, arc.end, arc.mid);
        if (!fittedArc || fittedArc.radius < 1e-4) continue;
        const d = Math.hypot(
          fitted.center[0] - fittedArc.center[0],
          fitted.center[1] - fittedArc.center[1],
        );
        if (
          Math.abs(d - (fitted.radius + fittedArc.radius)) <= tanTol ||
          Math.abs(d - Math.abs(fitted.radius - fittedArc.radius)) <= tanTol
        ) {
          if (!seen.has(arc.id)) {
            seen.add(arc.id);
            constraints.push({ kind: 'tangent', refs: [circleId, arc.id] });
          }
        }
      }
    }
  }
  const dimensions =
    lockLength != null
      ? [
          {
            kind: 'diameter' as const,
            refs: [circleId],
            expr: drivingExpr(typedLengthExpr, fitted.radius * 2),
            driving: true,
          },
        ]
      : undefined;

  dispatchSketch({
    type: 'sketch.addCircle',
    version: 1,
    params: {
      sketch: sketchId,
      id: circleId,
      plane,
      center: [round6(fitted.center[0]), round6(fitted.center[1])],
      radius: `${round6(fitted.radius)} mm`,
      ...(useSketchStore.getState().drawConstruction ? { construction: true } : {}),
      ...(constraints.length ? { constraints } : {}),
      ...(dimensions ? { dimensions } : {}),
    },
    meta: { source: 'ui', label: 'Circle' },
  });
  return true;
}

function saveArc(
  sketchId: string,
  plane: PlaneId,
  p0: Pt,
  p1: Pt,
  p2: Pt,
  snaps: (SnapKind | null)[] = [],
): boolean {
  const { placement, lockLength } = useSketchStore.getState();
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  const ctx = parameterContext(doc);
  const uvs = [p0, p1, p2].map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
  const peak = arcPeakPoint(uvs[0], uvs[1], uvs[2]) ?? uvs[2];
  const fitted = fitArc(uvs[0], uvs[1], peak);
  if (!fitted || fitted.radius < 1e-4) return false;
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const arcId = mintId('arc_');
  const constraints: InferredCon[] = [
    ...inferPointConstraints(sketch, `${arcId}_p1`, uvs[0], snaps[0] ?? null, ctx),
    ...inferPointConstraints(sketch, `${arcId}_p2`, uvs[1], snaps[1] ?? null, ctx),
  ];
  if (snaps[2] === 'tangent' && sketch) {
    const endTol = 1e-2;
    const isNear = (p: [number, number], q: [number, number]) =>
      Math.hypot(p[0] - q[0], p[1] - q[1]) <= endTol;
    for (const line of sketch.lines) {
      let uv: { start: [number, number]; end: [number, number] };
      try {
        uv = lineUv(line, ctx);
      } catch {
        continue;
      }
      const ldx = uv.end[0] - uv.start[0];
      const ldy = uv.end[1] - uv.start[1];
      const lLen = Math.hypot(ldx, ldy);
      if (lLen < 1e-5) continue;
      if (
        (isNear(uv.start, uvs[0]) && isNear(uv.end, uvs[1])) ||
        (isNear(uv.start, uvs[1]) && isNear(uv.end, uvs[0]))
      ) {
        continue;
      }
      const endPt =
        isNear(uv.start, uvs[0]) || isNear(uv.end, uvs[0])
          ? uvs[0]
          : isNear(uv.start, uvs[1]) || isNear(uv.end, uvs[1])
            ? uvs[1]
            : null;
      if (!endPt) continue;
      const rx = fitted.center[0] - endPt[0];
      const ry = fitted.center[1] - endPt[1];
      const rLen = Math.hypot(rx, ry);
      if (rLen < 1e-5) continue;
      const dotCos = Math.abs((rx * ldx + ry * ldy) / (rLen * lLen));
      if (dotCos <= 5e-3) {
        constraints.push({ kind: 'tangent', refs: [arcId, line.id] });
        break;
      }
    }
  }
  const dimensions =
    lockLength != null
      ? [
          {
            kind: 'radius' as const,
            refs: [arcId],
            expr: `${round6(fitted.radius)} mm`,
            driving: true,
          },
        ]
      : undefined;

  dispatchSketch({
    type: 'sketch.addArc',
    version: 1,
    params: {
      sketch: sketchId,
      id: arcId,
      plane,
      start: [round6(uvs[0][0]), round6(uvs[0][1])],
      end: [round6(uvs[1][0]), round6(uvs[1][1])],
      mid: [round6(peak[0]), round6(peak[1])],
      ...(useSketchStore.getState().drawConstruction ? { construction: true } : {}),
      ...(constraints.length ? { constraints } : {}),
      ...(dimensions ? { dimensions } : {}),
    },
    meta: { source: 'ui', label: 'Arc' },
  });
  return true;
}

function saveEllipse(
  sketchId: string,
  plane: PlaneId,
  p0: Pt,
  p1: Pt,
  p2: Pt,
  snaps: (SnapKind | null)[] = [],
): boolean {
  const { placement, lockLength } = useSketchStore.getState();
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  const ctx = parameterContext(doc);
  const uvs = [p0, p1, p2].map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
  const axis = Math.hypot(uvs[1][0] - uvs[0][0], uvs[1][1] - uvs[0][1]);
  if (axis < 1e-4) return false;
  const minor = lockLength != null ? Math.abs(lockLength) : ellipseMinorAt(uvs[0], uvs[1], uvs[2]);
  if (minor < 1e-4) return false;
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const ellipseId = mintId('ell_');
  const constraints: InferredCon[] = [
    ...inferPointConstraints(sketch, `${ellipseId}_p1`, uvs[0], snaps[0] ?? null, ctx),
    ...inferPointConstraints(sketch, `${ellipseId}_p2`, uvs[1], snaps[1] ?? null, ctx),
  ];

  dispatchSketch({
    type: 'sketch.addEllipse',
    version: 1,
    params: {
      sketch: sketchId,
      id: ellipseId,
      plane,
      start: [round6(uvs[0][0]), round6(uvs[0][1])],
      end: [round6(uvs[1][0]), round6(uvs[1][1])],
      minor: `${round6(minor)} mm`,
      ...(useSketchStore.getState().drawConstruction ? { construction: true } : {}),
      ...(constraints.length ? { constraints } : {}),
    },
    meta: { source: 'ui', label: 'Ellipse' },
  });
  return true;
}

function saveSpline(
  sketchId: string,
  plane: PlaneId,
  pts: Pt[],
  snaps: (SnapKind | null)[] = [],
  closed = false,
): boolean {
  const minPts = closed ? 3 : 2;
  if (pts.length < minPts) return false;
  const { placement } = useSketchStore.getState();
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  const ctx = parameterContext(doc);
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const uvs: [number, number][] = pts.map((p) => {
    const uv = toPlaneUv(new THREE.Vector3(...p), plane, placement);
    return [round6(uv[0]), round6(uv[1])];
  });
  const splineId = mintId('sp_');
  const ptIds = uvs.map((_, i) => `${splineId}_pt_${i}`);
  const constraints: InferredCon[] = [];
  for (let i = 0; i < uvs.length; i++) {
    constraints.push(...inferPointConstraints(sketch, ptIds[i], uvs[i], snaps[i] ?? null, ctx));
  }
  dispatchSketch({
    type: 'sketch.addSpline',
    version: 1,
    params: {
      sketch: sketchId,
      id: splineId,
      plane,
      points: uvs,
      ptIds,
      ...(closed ? { closed: true } : {}),
      ...(useSketchStore.getState().drawConstruction ? { construction: true } : {}),
      ...(constraints.length ? { constraints } : {}),
    },
    meta: { source: 'ui', label: 'Spline' },
  });
  return true;
}

function savePolygon(
  sketchId: string,
  plane: PlaneId,
  centerPt: Pt,
  rimPt: Pt,
  centerSnap: SnapKind | null = null,
): boolean {
  const { placement, polygonMode, polygonSides, lockLength, typedLengthExpr } = useSketchStore.getState();
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  const ctx = parameterContext(doc);
  const a = toPlaneUv(new THREE.Vector3(...centerPt), plane, placement);
  const b = toPlaneUv(new THREE.Vector3(...rimPt), plane, placement);
  if (!polygonHasArea([a[0], a[1]], [b[0], b[1]])) return false;
  const radius = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const angleDeg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  const sides = clampPolygonSides(polygonSides);
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const circleId = mintId('cir_');
  const constraints = inferPointConstraints(sketch, `${circleId}_c`, [a[0], a[1]], centerSnap, ctx);
  const dimensions =
    lockLength != null
      ? [
          {
            kind: 'diameter' as const,
            refs: [circleId],
            expr: drivingExpr(typedLengthExpr, radius * 2),
            driving: true,
          },
        ]
      : undefined;

  dispatchSketch({
    type: 'sketch.addPolygon',
    version: 1,
    params: {
      sketch: sketchId,
      plane,
      center: [round6(a[0]), round6(a[1])],
      radius: `${round6(radius)} mm`,
      sides,
      angle: `${round6(angleDeg)} deg`,
      mode: polygonMode,
      ...(useSketchStore.getState().drawConstruction ? { construction: true } : {}),
      circleId,
      ...(constraints.length ? { constraints } : {}),
      ...(dimensions ? { dimensions } : {}),
    },
    meta: { source: 'ui', label: 'Polygon' },
  });
  return true;
}

function saveStandalonePoint(
  sketchId: string,
  plane: PlaneId,
  point: Pt,
  snapKind: SnapKind | null = null,
): boolean {
  const { placement, drawConstruction } = useSketchStore.getState();
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  const ctx = parameterContext(doc);
  const uv = toPlaneUv(new THREE.Vector3(...point), plane, placement);
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const ptId = mintId('pt_');
  const constraints = inferPointConstraints(sketch, ptId, [uv[0], uv[1]], snapKind, ctx);
  dispatchSketch({
    type: 'sketch.addPoint',
    version: 1,
    params: {
      sketch: sketchId,
      id: ptId,
      plane,
      uv: [round6(uv[0]), round6(uv[1])],
      ...(drawConstruction ? { construction: true } : {}),
      ...(constraints.length ? { constraints } : {}),
    },
    meta: { source: 'ui', label: 'Point' },
  });
  return true;
}

function saveLine(
  sketchId: string,
  plane: PlaneId,
  from: Pt,
  to: Pt,
  startSnap: SnapKind | null = null,
  endSnap: SnapKind | null = null,
): string | null {
  const state = useSketchStore.getState();
  const params = lineCommandParams(plane, from, to, state.placement);
  if (!params) return null;
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  const ctx = parameterContext(doc);
  const lineId = mintId('ln_');
  const a = toPlaneUv(new THREE.Vector3(...from), plane, state.placement);
  const b = toPlaneUv(new THREE.Vector3(...to), plane, state.placement);
  const snapTargetLines: [[number, number], [number, number]][] = [];
  for (const target of state.snapTargets) {
    if (target.kind !== 'line') continue;
    snapTargetLines.push([
      toPlaneUv(new THREE.Vector3(...target.a), plane, state.placement),
      toPlaneUv(new THREE.Vector3(...target.b), plane, state.placement),
    ]);
  }
  if (state.snapInferredAngle?.target.kind === 'line') {
    snapTargetLines.push([
      toPlaneUv(new THREE.Vector3(...state.snapInferredAngle.target.a), plane, state.placement),
      toPlaneUv(new THREE.Vector3(...state.snapInferredAngle.target.b), plane, state.placement),
    ]);
  }
  const constraints = inferLineConstraints(
    sketch,
    lineId,
    a,
    b,
    startSnap,
    endSnap,
    ctx,
    snapTargetLines,
    state.snapInferredAngle?.kind ?? null,
  );
  const dimensions = [];
  if (state.lockLength != null) {
    dimensions.push({
      kind: 'distance' as const,
      refs: [lineId],
      expr: drivingExpr(state.typedLengthExpr, state.lockLength),
      driving: true,
    });
  }
  dispatchSketch({
    type: 'sketch.addLine',
    version: 1,
    params: {
      sketch: sketchId,
      id: lineId,
      plane,
      ...params,
      ...(state.drawConstruction ? { construction: true } : {}),
      ...(constraints.length ? { constraints } : {}),
      ...(dimensions.length ? { dimensions } : {}),
    },
    meta: { source: 'ui', label: 'Line' },
  });
  return lineId;
}

function blankSession(): Pick<
  SketchState,
  | 'mode'
  | 'plane'
  | 'placement'
  | 'showOrigin'
  | 'sketchId'
  | 'draft'
  | 'draftSnaps'
  | 'circleTangentPicks'
  | 'circleTangentHoverCurveId'
  | 'cursor'
  | 'rawCursor'
  | 'snapKind'
  | 'lockLength'
  | 'lockAngle'
  | 'typedLengthExpr'
  | 'typedAngleExpr'
  | 'tracked'
  | 'guides'
  | 'snapTargets'
  | 'snapInferredAngle'
  | 'constraintTool'
  | 'constraintSketchId'
  | 'constraintPicks'
  | 'dimensionPreview'
  | 'hoveredPoint'
  | 'patternCircCenterHover'
  | 'selectedSplinePoint'
  | 'dragSession'
  | 'editingDimension'
  | 'trimExtendPreview'
  | 'mirrorPick'
  | 'mirrorObjectIds'
  | 'mirrorAxisLineId'
  | 'offsetTarget'
  | 'offsetAnchorUv'
  | 'offsetHovered'
  | 'editingOffsetId'
  | 'hoveredOffsetId'
  | 'cornerPicks'
  | 'cornerActiveLineId'
  | 'cornerActiveUv'
  | 'cornerHover'
  | 'quickLineReturn'
> {
  return {
    mode: 'idle',
    quickLineReturn: null,
    plane: null,
    placement: null,
    showOrigin: false,
    sketchId: null,
    draft: [],
    draftSnaps: [],
    circleTangentPicks: [],
    circleTangentHoverCurveId: null,
    cursor: null,
    rawCursor: null,
    snapKind: null,
    lockLength: null,
    lockAngle: null,
    typedLengthExpr: null,
    typedAngleExpr: null,
    tracked: [],
    guides: [],
    snapTargets: [],
    snapInferredAngle: null,
    constraintTool: null,
    constraintSketchId: null,
    constraintPicks: [],
    dimensionPreview: null,
    hoveredPoint: null,
    patternCircCenterHover: null,
    selectedSplinePoint: null,
    dragSession: null,
    editingDimension: null,
    trimExtendPreview: null,
    mirrorPick: 'objects',
    mirrorObjectIds: [],
    mirrorAxisLineId: null,
    offsetTarget: null,
    offsetAnchorUv: null,
    offsetHovered: null,
    editingOffsetId: null,
    hoveredOffsetId: null,
    cornerPicks: [],
    cornerActiveLineId: null,
    cornerActiveUv: null,
    cornerHover: null,
  };
}

function extrudeSketchId(feature: { type: string; params: Record<string, unknown> }): string | null {
  if (feature.type !== 'solid.extrude') return null;
  const profiles = feature.params.profiles;
  if (!Array.isArray(profiles) || profiles.length === 0) return null;
  const sketch = (profiles[0] as { sketch?: unknown }).sketch;
  return typeof sketch === 'string' ? sketch : null;
}

/** Undo/redo reconciliation sets this briefly so closing a sketch never dispatches a new delete step. */
let preserveEmptyOnFinish = false;

function finishSketchPreservingEmpty() {
  preserveEmptyOnFinish = true;
  try {
    useSketchStore.getState().finishSketch();
  } finally {
    preserveEmptyOnFinish = false;
  }
}

/** Undo and redo change the file. The open chain follows the line that came or went. */
function reconcileSketchSession(
  before: DocumentModel,
  after: DocumentModel,
  action: 'dispatch' | 'undo' | 'redo' | 'reset',
) {
  const session = useSketchStore.getState();
  if (action === 'undo' || action === 'redo') {
    for (const feature of before.features) {
      if (after.features.some((item) => item.id === feature.id)) continue;
      const sketchId = extrudeSketchId(feature);
      const sketch = sketchId ? sketchById(after, sketchId) : null;
      if (sketch) {
        useSketchStore.getState().openSketch(sketch.id);
        return;
      }
    }
    for (const feature of after.features) {
      if (before.features.some((item) => item.id === feature.id)) continue;
      const sketchId = extrudeSketchId(feature);
      if (sketchId && session.sketchId === sketchId) {
        finishSketchPreservingEmpty();
        return;
      }
    }
  }
  const id = session.sketchId;
  if (id) {
    const prevFeature = before.features.find((feature) => feature.id === id);
    const nextFeature = after.features.find((feature) => feature.id === id);
    if (prevFeature && nextFeature && prevFeature.visible !== false && nextFeature.visible === false) {
      finishSketchPreservingEmpty();
      return;
    }
  }
  if (!id) {
    if (!detachedSketchId) return;
    const restored = sketchById(after, detachedSketchId);
    if (restored) {
      detachedSketchId = null;
      useSketchStore.setState({ mode: 'sketch', sketchId: restored.id, plane: restored.plane });
      return;
    }
    if (!sketchById(before, detachedSketchId)) detachedSketchId = null;
    return;
  }

  const prev = sketchById(before, id);
  const next = sketchById(after, id);
  if (prev && !next) {
    detachedSketchId = id;
    useSketchStore.setState(blankSession());
    return;
  }
  if (
    session.selectedSplinePoint &&
    session.selectedSplinePoint.sketchId === id &&
    (!next || !next.entities[session.selectedSplinePoint.pointId])
  ) {
    useSketchStore.setState({ selectedSplinePoint: null });
  }
  if (!prev || !next || !session.plane) return;

  const removed = prev.lines.filter((line) => !next.lines.some((item) => item.id === line.id));
  const added = next.lines.filter((line) => !prev.lines.some((item) => item.id === line.id));
  const ctx = parameterContext(after);
  if (removed.length === 1 && added.length === 0 && session.draft.length >= 2) {
    const ends = lineWorld(session.plane, removed[0], parameterContext(before), session.placement);
    const tail = session.draft.slice(-2);
    if (samePoint(tail[0], ends.start) && samePoint(tail[1], ends.end)) {
      const draft = session.draft.slice(0, -1);
      useSketchStore.setState({
        draft,
        cursor: lockedCursor(
          { plane: session.plane, placement: session.placement, draft, lockLength: null, lockAngle: null },
          session.rawCursor,
        ),
        snapKind: null,
        lockLength: null,
        lockAngle: null,
      });
    }
    return;
  }
  if (added.length === 1 && removed.length === 0 && session.draft.length >= 1) {
    const ends = lineWorld(session.plane, added[0], ctx, session.placement);
    const last = session.draft[session.draft.length - 1];
    if (samePoint(last, ends.end)) return;
    if (samePoint(last, ends.start)) {
      const draft = [...session.draft, ends.end];
      useSketchStore.setState({
        draft,
        cursor: lockedCursor(
          {
            plane: session.plane,
            placement: session.placement,
            draft,
            lockLength: session.lockLength,
            lockAngle: session.lockAngle,
          },
          session.rawCursor,
        ),
      });
    }
  }
}

useDocumentStore.subscribe((state, prev) => {
  if (applyingCommand || state.document === prev.document) return;
  reconcileSketchSession(prev.document, state.document, state.lastAction);
});

function lockedCursor(
  state: {
    plane: PlaneId | null;
    placement?: SketchPlacement | null;
    draft: Pt[];
    lockLength: number | null;
    lockAngle: number | null;
    tool?:
      | 'line'
      | 'rectangle'
      | 'circle'
      | 'arc'
      | 'ellipse'
      | 'spline'
      | 'polygon'
      | 'point'
      | 'trim'
      | 'extend'
      | 'mirror'
      | 'offset'
      | 'sketchFillet'
      | 'chamfer'
      | 'sketchMove'
      | 'patternRect'
      | 'patternCirc';
    lineMode?: LineMode;
    rectMode?: RectMode;
    circleMode?: CircleMode;
    arcMode?: ArcMode;
  },
  raw: Pt | null,
): Pt | null {
  if (!raw || !state.plane || state.draft.length === 0) return raw;
  if (state.lockLength == null && state.lockAngle == null) return raw;
  const from = state.draft[state.draft.length - 1];
  const placement = state.placement;
  const a = toPlaneUv(new THREE.Vector3(...from), state.plane, placement);
  const b = toPlaneUv(new THREE.Vector3(...raw), state.plane, placement);
  if (state.tool === 'polygon') {
    if (state.lockLength == null) return raw;
    const radius = Math.abs(state.lockLength) / 2;
    const du = b[0] - a[0];
    const dv = b[1] - a[1];
    const dist = Math.hypot(du, dv);
    const dir = dist > 1e-6 ? [du / dist, dv / dist] : [1, 0];
    const nextU = a[0] + dir[0] * radius;
    const nextV = a[1] + dir[1] * radius;
    const point = fromPlaneUv([nextU, nextV], state.plane, placement);
    return [point.x, point.y, point.z];
  }
  if (state.tool === 'circle') {
    if (state.lockLength == null) return raw;
    const mode = state.circleMode ?? 'center';
    if (mode === 'center') {
      const radius = Math.abs(state.lockLength) / 2;
      const du = b[0] - a[0];
      const dv = b[1] - a[1];
      const dist = Math.hypot(du, dv);
      const dir = dist > 1e-6 ? [du / dist, dv / dist] : [1, 0];
      const nextU = a[0] + dir[0] * radius;
      const nextV = a[1] + dir[1] * radius;
      const point = fromPlaneUv([nextU, nextV], state.plane, placement);
      return [point.x, point.y, point.z];
    }
    if (mode === 'twoPoint') {
      const diameter = Math.abs(state.lockLength);
      const du = b[0] - a[0];
      const dv = b[1] - a[1];
      const dist = Math.hypot(du, dv);
      const dir = dist > 1e-6 ? [du / dist, dv / dist] : [1, 0];
      const nextU = a[0] + dir[0] * diameter;
      const nextV = a[1] + dir[1] * diameter;
      const point = fromPlaneUv([nextU, nextV], state.plane, placement);
      return [point.x, point.y, point.z];
    }
    return raw;
  }
  if (state.tool === 'rectangle') {
    if (state.rectMode === 'threePoint') {
      if (state.draft.length >= 2) {
        if (state.lockLength == null) return raw;
        const u0 = toPlaneUv(new THREE.Vector3(...state.draft[0]), state.plane, placement);
        const u1 = toPlaneUv(new THREE.Vector3(...state.draft[1]), state.plane, placement);
        const du = u1[0] - u0[0];
        const dv = u1[1] - u0[1];
        const width = Math.hypot(du, dv);
        if (width < 1e-6) return raw;
        const nx = -dv / width;
        const ny = du / width;
        const currentH = (b[0] - u1[0]) * nx + (b[1] - u1[1]) * ny;
        const side = currentH >= 0 ? 1 : -1;
        const nextUv: [number, number] = [
          u1[0] + nx * side * Math.abs(state.lockLength),
          u1[1] + ny * side * Math.abs(state.lockLength),
        ];
        const point = fromPlaneUv(nextUv, state.plane, placement);
        return [point.x, point.y, point.z];
      }
      // First edge of 3-point rectangle: fall through to applyLineLock (width + angle)
    } else {
      const scale = state.rectMode === 'center' ? 0.5 : 1;
      const signU = b[0] >= a[0] ? 1 : -1;
      const signV = b[1] >= a[1] ? 1 : -1;
      const u = state.lockLength != null ? a[0] + signU * Math.abs(state.lockLength) * scale : b[0];
      const v = state.lockAngle != null ? a[1] + signV * Math.abs(state.lockAngle) * scale : b[1];
      if (u === b[0] && v === b[1]) return raw;
      const point = fromPlaneUv([u, v], state.plane, placement);
      return [point.x, point.y, point.z];
    }
  }
  if (state.tool === 'arc' && state.draft.length >= 2) {
    if (state.lockLength == null) return raw;
    const p0 = state.draft[0];
    const p1 = state.draft[1];
    const u0 = toPlaneUv(new THREE.Vector3(...p0), state.plane, placement);
    const u1 = toPlaneUv(new THREE.Vector3(...p1), state.plane, placement);
    const dx = u1[0] - u0[0];
    const dy = u1[1] - u0[1];
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-6) return raw;
    const nx = -dy / chord;
    const ny = dx / chord;
    const mx = (u0[0] + u1[0]) / 2;
    const my = (u0[1] + u1[1]) / 2;
    const currentH = (b[0] - mx) * nx + (b[1] - my) * ny;
    const signH = currentH >= 0 ? 1 : -1;
    const targetH = signH * Math.abs(state.lockLength);
    const peakUv: [number, number] = [mx + nx * targetH, my + ny * targetH];
    const point = fromPlaneUv(peakUv, state.plane, placement);
    return [point.x, point.y, point.z];
  }
  if (state.tool === 'ellipse' && state.draft.length >= 2) {
    // The third pick is the minor radius, held as a distance off the major line.
    if (state.lockLength == null) return raw;
    const p0 = state.draft[0];
    const p1 = state.draft[1];
    const u0 = toPlaneUv(new THREE.Vector3(...p0), state.plane, placement);
    const u1 = toPlaneUv(new THREE.Vector3(...p1), state.plane, placement);
    const du = u1[0] - u0[0];
    const dv = u1[1] - u0[1];
    const axis = Math.hypot(du, dv);
    if (axis < 1e-6) return raw;
    const v: [number, number] = [-dv / axis, du / axis];
    const mx = (u0[0] + u1[0]) / 2;
    const my = (u0[1] + u1[1]) / 2;
    const current = (b[0] - mx) * v[0] + (b[1] - my) * v[1];
    const side = current >= 0 ? 1 : -1;
    const handle: [number, number] = [mx + v[0] * side * Math.abs(state.lockLength), my + v[1] * side * Math.abs(state.lockLength)];
    const point = fromPlaneUv(handle, state.plane, placement);
    return [point.x, point.y, point.z];
  }
  const effectiveLength =
    state.tool === 'line' && state.lineMode === 'symmetric' && state.lockLength != null
      ? state.lockLength / 2
      : state.lockLength;
  const next = applyLineLock(a, b, effectiveLength, state.lockAngle);
  if (next[0] === b[0] && next[1] === b[1]) return raw;
  const point = fromPlaneUv(next, state.plane, placement);
  return [point.x, point.y, point.z];
}

if (typeof window !== 'undefined') {
  let prevInSketch: boolean | null = null;
  let prevSketchId: string | null | undefined = undefined;
  let prevGridSnap: boolean | null = null;
  useSketchStore.subscribe((state) => {
    const inSketch = state.mode === 'sketch' || state.mode === 'draw';
    if (
      inSketch !== prevInSketch ||
      state.sketchId !== prevSketchId ||
      state.gridSnap !== prevGridSnap
    ) {
      prevInSketch = inSketch;
      prevSketchId = state.sketchId;
      prevGridSnap = state.gridSnap;
      saveSketchViewState({
        inSketch,
        sketchId: state.sketchId,
        gridSnap: state.gridSnap,
      });
    }
  });
}


