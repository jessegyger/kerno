import type * as THREE from 'three';
import type { NameTable } from '../core/naming/names';
import type { CurveRef, PickedFace } from '../session/selection';
import type { ExtrudeArrow } from '../viewport/loopFill';
import type { SketchLoop } from './loops';
import type { PlaneId, SketchPlacement } from './placement';
import type { Seg, SnapKind } from './snaps';
import type { AngleGizmoHandle } from '../construction/angleGizmo';
import type { MoveGizmoHandle } from '../solid/moveGizmo';
import type { VertexTargetRef } from '../solid/fillet';
import { sketchTools } from './registry';

/** What the viewport knows about a pointer. Tools do not read the React event. */
export interface ToolPointer {
  clientX: number;
  clientY: number;
  shiftKey: boolean;
  /** True when the tablet/touch Shift key is held or locked. */
  touchShift?: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey?: boolean;
  buttons?: number;
  pointerId?: number;
  pointerType?: string;
}

/** A construction-plane quad the viewport is already drawing. Edge resize reads this picture. */
export interface ConstructionQuadPicture {
  id: string;
  isPreview: boolean;
  origin: THREE.Vector3;
  x: THREE.Vector3;
  y: THREE.Vector3;
  normal: THREE.Vector3;
  bounds: [number, number, number, number];
}

/**
 * The picture a tool needs to drag or click.
 * The viewport fills this in. It does not decide what an extrude drag means.
 */
export interface ToolGestureHost {
  raycaster: THREE.Raycaster;
  camera: THREE.Camera;
  /** Canvas height used when deciding whether the pointer is on an arrow. */
  pickHeight: number;
  viewWidth: number;
  viewHeight: number;
  arrows: ExtrudeArrow[];
  markArrow: (arrows: ExtrudeArrow[], hot: ExtrudeArrow | null) => void;
  setCursor: (cursor: string) => void;
  cursor: () => string;
  loops: SketchLoop[];
  selectedLoopKeys: string[];
  solids: {
    bodyId?: string;
    faces: { positions: Float32Array; normals: Float32Array; indices: Uint32Array; filletRadius?: number }[];
    edges?: { edgeName: string; points: Float32Array }[];
    nameTable?: NameTable;
  }[];
  solidGroup: THREE.Object3D;
  rememberFace: (face: PickedFace) => void;
  /** Highlight a solid face under the pointer (e.g. while picking a sketch plane). */
  hoverFace?: (faceKey: string | null) => void;
  /** True while the camera is actively orbiting/panning so tools skip hover updates. */
  orbiting?: boolean;
  /** The fillet radius arrow(s), when that tool is open (1 for Constant/Chord/Vertex, 2 for Variable Start/End). */
  filletArrow?: ExtrudeArrow | null;
  filletArrows?: ExtrudeArrow[];
  /** The solid chamfer arrows (1 for equal, 2 for two-distance), when Chamfer is open. */
  chamferArrows?: ExtrudeArrow[];
  /** The section analysis forward/backward arrows, when Section Analysis is open. */
  sectionArrows?: ExtrudeArrow[];
  /** The shell thickness arrow, when Shell is open. */
  shellArrows?: ExtrudeArrow[];
  /** The scale factor / distance arrow, when Scale is open. */
  scaleArrows?: ExtrudeArrow[];
  draftAngleGizmo?: AngleGizmoHandle | null;
  /** The sphere diameter arrow, when Sphere is open. */
  sphereArrows?: ExtrudeArrow[];
  cylinderArrows?: ExtrudeArrow[];
  torusArrows?: ExtrudeArrow[];
  boxArrows?: ExtrudeArrow[];
  coilArrows?: ExtrudeArrow[];
  coilAngleGizmo?: AngleGizmoHandle | null;
  threadArrows?: ExtrudeArrow[];
  textDepthArrows?: ExtrudeArrow[];
  pipeArrows?: ExtrudeArrow[];
  sweepArrows?: ExtrudeArrow[];
  /** The hole depth arrow, when Hole is open and the hole is not through. */
  holeArrows?: ExtrudeArrow[];
  /** The hole diameter arrow, in the face plane. */
  holeDiameterArrows?: ExtrudeArrow[];
  /** The hole move triad. Free, or along the face axes. */
  holeMoveGizmo?: MoveGizmoHandle | null;
  /** The offset construction plane forward/backward arrows, when Offset Plane is open. */
  constructionArrows?: ExtrudeArrow[];
  /** The plane-at-angle rotation ring gizmo, when Plane at Angle is open. */
  constructionAngleGizmo?: AngleGizmoHandle | null;
  /** Generic declarative plugin drag arrow(s), when a plugin tool is active. */
  pluginArrows?: ExtrudeArrow[];
  /** The revolve rotation ring gizmo, when Revolve is open. */
  revolveAngleGizmo?: AngleGizmoHandle | null;
  /** The loft profile twist ring gizmo, when Loft is open. */
  loftAngleGizmo?: AngleGizmoHandle | null;
  /** Existing construction planes group for hover/click picking. */
  constructionPlaneGroup?: THREE.Group | null;
  /** Built-in origin axes (X/Y/Z) group for hover/click picking in Plane at Angle. */
  constructionAxisGroup?: THREE.Group | null;
  /** Active Three.js clipping planes from section analyses, so raycasts ignore clipped-away faces. */
  clipPlanes?: readonly THREE.Plane[];
  /** The sketch offset arrow, when the Offset sketch tool has a target selected. */
  offsetArrow?: ExtrudeArrow | null;
  /** All active sketch offset arrows (1 for oneSide, 2 for symmetric / twoSides). */
  offsetArrows?: ExtrudeArrow[];
  /** Active sketch Fillet/Chamfer arrows (1 for fillet / equal chamfer, 2 for two-distance chamfer). */
  sketchEditArrows?: ExtrudeArrow[];
  poseArrow?: (arrow: ExtrudeArrow) => void;
  /** An edge stroke under the pointer, in screen space. The viewport owns that projection. */
  edgeAt?: (
    event: ToolPointer,
  ) => { bodyId: string; edgeName: string; point?: [number, number, number] } | null;
  /** A 3D solid corner vertex (3+ meeting sharp edges) under the pointer, in screen space. */
  vertexAt?: (event: ToolPointer) => VertexTargetRef | null;
  /** Any visible 3D solid corner vertex (convex, concave, inner/saddle, or angled) for distance snapping. */
  snapVertexAt?: (event: ToolPointer) => { body: string; point: [number, number, number] } | null;
  /** An already-selected corner vertex's steering ball under the pointer, in screen space. */
  vertexBallAt?: (event: ToolPointer) => { index: number; vertex: VertexTargetRef } | null;
  /** One of the 3 colored edge-setback dots on a selected 3-edge corner vertex under the pointer. */
  vertexEdgeDotAt?: (
    event: ToolPointer,
  ) => {
    vertexIndex: number;
    edgeIndex: number;
    vertex: VertexTargetRef;
    distances: [number, number, number];
  } | null;
  /** A sketch curve under the pointer, in screen space. The viewport owns that projection. */
  sketchCurveAt?: (event: ToolPointer) => { sketchId: string; lineId: string } | null;
  /** A sketch endpoint node under the pointer, in screen space. */
  sketchNodeAt?: (event: ToolPointer) => { sketchId: string; pointId: string; uv: [number, number] } | null;
  /**
   * A sketch point, a line midpoint, or a point along a sketch line.
   * The hole tool places on whichever is under the pointer.
   */
  holeSketchAt?: (event: ToolPointer) => {
    kind: 'sketchPoint' | 'midpoint' | 'onSketch';
    sketchId: string;
    pointId?: string;
    lineId?: string;
    t?: number;
    uv?: [number, number];
  } | null;
  /** Origin planes while choosing where a sketch starts. */
  originGroup?: THREE.Group | null;
  /** Preview the sketch grid on the currently hovered plane/face during pick-plane. */
  previewPlaneGrid?: (target: { plane: PlaneId; placement?: SketchPlacement | null } | null) => void;
  /** Point the camera at a datum after the user picks it. */
  alignView?: (normal: THREE.Vector3, up: THREE.Vector3) => void;
  /** Snap a point onto the sketch plane. The viewport still owns the snap geometry. */
  snapOnPlane?: (hit: THREE.Vector3, plane: PlaneId) => {
    point: THREE.Vector3;
    kind: SnapKind | null;
    uv: [number, number];
    wpp: number;
    raw: [number, number];
    showCenter: THREE.Vector3 | null;
    targets?: { kind: 'line'; a: [number, number, number]; b: [number, number, number] }[] | ({ kind: 'line'; a: [number, number, number]; b: [number, number, number] } | { kind: 'polyline'; points: [number, number, number][] })[];
    inferredAngle?: {
      kind: 'parallel' | 'perpendicular';
      target: { kind: 'line'; a: [number, number, number]; b: [number, number, number] } | { kind: 'polyline'; points: [number, number, number][] };
    };
  };
  /** Sketch and host segments on the plane, in plane coordinates. Inference tracking uses these. */
  planeSegments?: (plane: PlaneId) => Seg[];
  /** Arc ends and arc/circle midpoints that can be hovered to arm their guides. */
  planeNodes?: (plane: PlaneId) => [number, number][];
  /** Closed-circle centers. The line tool hovers one to arm its guide. */
  planeCircleCenters?: (plane: PlaneId) => { at: [number, number]; radius: number }[];
  /** The arc center glyph follows the current snap. */
  setArcCenter?: (center: THREE.Vector3 | null) => void;
  /** The 3D move triad gizmo, when Move is open. */
  moveGizmo?: MoveGizmoHandle | null;
  /** The 2D sketch move triad gizmo, when Sketch Move/Copy is open. */
  sketchMoveGizmo?: MoveGizmoHandle | null;
  /** The circular-pattern angle wheel, when Angle or Symmetric mode is open. */
  patternCircAngleGizmo?: AngleGizmoHandle | null;
  /** Live 3D drag arrows for Solid Rectangular Pattern (side 1 and side 2). */
  solidPatternRectArrows?: ExtrudeArrow[];
  /** Live 3D angle wheel for Solid Circular Pattern (Angle / Symmetric modes). */
  solidPatternCircAngleGizmo?: AngleGizmoHandle | null;
  /** Pre-combine solids pick group, when Combine is active. */
  combinePickGroup?: THREE.Group | null;
  /** Pre-split solids pick group, when Split Body is active. */
  splitBodyPickGroup?: THREE.Group | null;
  /** Pre-mirror solids pick group, when Mirror is active. */
  mirrorPickGroup?: THREE.Group | null;
  /** Viewport canvas element for screen-space hit testing. */
  dom?: HTMLElement | null;
  /** The element that received the pointer. Gizmo hit tests use its box. */
  pointerTarget?: HTMLElement | null;
  /** Renderer canvas size. Stroke and edge picks use this, not the outer view. */
  canvasWidth?: number;
  canvasHeight?: number;
  /** Canvas-local pointer, the same origin stroke picks use. */
  localPoint?: (event: ToolPointer) => { x: number; y: number } | null;
  /** A sketch curve or host edge for a constraint or dimension pick. */
  constraintCurveAt?: (
    event: ToolPointer,
    maxDist: number,
  ) => { item: CurveRef; worldPoints: [number, number, number][] } | null;
  /** Sketch point under the pointer. `skipIds` matches the constraint point picker. */
  sketchPointAt?: (
    event: ToolPointer,
    skipIds?: string[],
  ) => { sketchId: string; pointId: string; uv: [number, number] } | null;
  /** Solid edge endpoint on a sketch plane, projected into that sketch. */
  solidVertexAt?: (
    event: ToolPointer,
    sketchId: string,
  ) => { sketchId: string; pointId: string; uv: [number, number] } | null;
  /** Pointer UV on a sketch plane. */
  sketchUvAt?: (sketchId: string) => [number, number] | undefined;
  /** Stroke under the pointer, the same pick double-click uses. */
  pickedStrokeAt?: (event: ToolPointer) => CurveRef | null;
  /** Committed construction planes currently drawn. */
  constructionPlaneQuads?: ConstructionQuadPicture[];
  /** The plane being created, when a construction-plane tool is open. */
  constructionPreviewQuad?: ConstructionQuadPicture | null;
  setConstructionPlaneEdgeHover?: (
    hover: { id: string; isPreview: boolean; edge: 'minU' | 'maxU' | 'minV' | 'maxV' } | null,
  ) => void;
  constructionPlaneEdgeHover?: () => {
    id: string;
    isPreview: boolean;
    edge: 'minU' | 'maxU' | 'minV' | 'maxV';
  } | null;
  setConstructionPlaneEdgeResize?: (
    resize: {
      id: string;
      isPreview: boolean;
      edge: 'minU' | 'maxU' | 'minV' | 'maxV';
      bounds: [number, number, number, number];
    } | null,
  ) => void;
  capturePointer?: (pointerId: number) => void;
  releasePointer?: (pointerId: number) => void;
  preventDefault?: () => void;
  /** Drop the viewport's press so a finished edge drag does not become a marquee. */
  clearPress?: () => void;
  /** A click that selected a construction plane should not leave a face selected. */
  clearPickedFace?: () => void;
  /** Grabbable white handle ball between Section Analysis arrows for sliding along the plane. */
  sectionBall?: THREE.Group | null;
}

export interface ToolGesture {
  /** An arrow grab. Every tool gets this chance before any tool's click. */
  claimPointerDown?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  /** A drag already in progress, or a hover that owns the cursor. Runs before clicks and hovers. */
  claimPointerMove?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  pointerDown?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  /** A click that no earlier tool took. Fillet edge picking uses this, so an open extrude still wins. */
  fallbackPointerDown?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  pointerMove?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  pointerUp?: (event: ToolPointer, host: ToolGestureHost) => void;
  /**
   * Before face-stack hold and before every other tool.
   * Constraint picks and construction-plane edge grabs keep the priority they had in the viewport.
   */
  preemptPointerDown?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  /** A drag that must run before sketch-entity drags and before other tools. Return true to consume. */
  preemptPointerMove?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  /** Pointer-up for a preempted drag. Return true to skip the shared pointer-up. */
  preemptPointerUp?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  /** Side effect before the shared move, such as a dimension preview following the cursor. */
  previewPointerMove?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  /** After another tool claimed the move. Construction-plane edge hover uses this. */
  overlayPointerMove?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  /** Idle hover after marquee. Return true when this hover owns the pointer. */
  hoverPointerMove?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  /** Double-click. First true wins, ordered by `doubleClickOrder` then registration. */
  doubleClick?: (event: ToolPointer, host: ToolGestureHost) => boolean;
  doubleClickOrder?: number;
}

/** Draw tools claim the pointer before a solid tool, then the rest keep registration order. */
function toolsForClaim() {
  const tools = sketchTools();
  return [...tools.filter((tool) => tool.section === 'Draw'), ...tools.filter((tool) => tool.section !== 'Draw')];
}

/** Arrow grabs first, then the first tool click, then a fallback click. Every tool hears pointer-up. */
export function runToolPointer(
  phase:
    | 'pointerDown'
    | 'pointerMove'
    | 'pointerUp'
    | 'preemptPointerDown'
    | 'preemptPointerMove'
    | 'preemptPointerUp'
    | 'previewPointerMove'
    | 'overlayPointerMove'
    | 'hoverPointerMove'
    | 'doubleClick',
  event: ToolPointer,
  host: ToolGestureHost,
): boolean {
  if (
    phase === 'preemptPointerDown' ||
    phase === 'preemptPointerMove' ||
    phase === 'preemptPointerUp' ||
    phase === 'previewPointerMove' ||
    phase === 'overlayPointerMove' ||
    phase === 'hoverPointerMove'
  ) {
    for (const tool of sketchTools()) {
      const step = tool.gesture?.[phase];
      if (!step) continue;
      if (step(event, host)) return true;
    }
    return false;
  }
  if (phase === 'doubleClick') {
    const ranked = sketchTools()
      .map((tool, index) => ({ tool, index }))
      .filter(({ tool }) => typeof tool.gesture?.doubleClick === 'function')
      .sort((a, b) => {
        const ao = a.tool.gesture?.doubleClickOrder ?? Number.MAX_SAFE_INTEGER;
        const bo = b.tool.gesture?.doubleClickOrder ?? Number.MAX_SAFE_INTEGER;
        if (ao !== bo) return ao - bo;
        return a.index - b.index;
      });
    for (const { tool } of ranked) {
      if (tool.gesture!.doubleClick!(event, host)) return true;
    }
    return false;
  }
  const tools = sketchTools();
  if (phase === 'pointerDown') {
    for (const tool of toolsForClaim()) {
      if (tool.gesture?.claimPointerDown?.(event, host)) return true;
    }
  }
  if (phase === 'pointerMove') {
    for (const tool of toolsForClaim()) {
      if (tool.gesture?.claimPointerMove?.(event, host)) return true;
    }
  }
  let claimed = false;
  for (const tool of tools) {
    const step = tool.gesture?.[phase];
    if (!step) continue;
    if (phase === 'pointerUp') {
      step(event, host);
      continue;
    }
    if (step(event, host)) {
      claimed = true;
      break;
    }
  }
  if (!claimed && phase === 'pointerDown') {
    for (const tool of tools) {
      if (tool.gesture?.fallbackPointerDown?.(event, host)) return true;
    }
  }
  return claimed;
}
