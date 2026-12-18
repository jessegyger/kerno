import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { formatUserLength } from '../core/expressions/units';
import { pathPolylineLength, type Vec3 } from '../kernel/pattern';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { arrowUnderPointer, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { hitPatternBodyId } from './patternAxisPick';
import type { PatternPathRef } from './patternPath';
import { usePatternPathStore } from './patternPathSession';
import { evalPatternCount } from './patternShared';
import { pickPipePathUnderPointer } from './pipeGesture';

interface PathArrowDrag {
  arrow: ExtrudeArrow;
  points: Vec3[];
  closed: boolean;
  totalLength: number;
  startS: number;
  flip: boolean;
  lastSpan: number;
}

let pathDrag: PathArrowDrag | null = null;

function toPatternPathRef(picked: ReturnType<typeof pickPipePathUnderPointer>): PatternPathRef | null {
  if (!picked || picked.points.length < 2) return null;
  return {
    kind: picked.kind,
    ...(picked.sketchId ? { sketchId: picked.sketchId } : {}),
    ...(picked.itemIds ? { itemIds: picked.itemIds } : {}),
    ...(picked.bodyId ? { bodyId: picked.bodyId } : {}),
    ...(picked.edgeName ? { edgeName: picked.edgeName } : {}),
    ...(picked.edgeNames ? { edgeNames: picked.edgeNames } : {}),
    ...(picked.edgeRef ? { edgeRef: picked.edgeRef } : {}),
    points: picked.points,
    ...(picked.closed ? { closed: true } : {}),
  };
}

/**
 * Projects a 3D ray onto the path polyline and returns the closest arc length `s` in [0, totalLength].
 */
function closestArcLengthOnPath(ray: THREE.Ray, points: Vec3[], closed: boolean): number | null {
  if (points.length < 2) return null;
  const count = closed ? points.length : points.length - 1;
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const cRay = new THREE.Vector3();
  const cSeg = new THREE.Vector3();
  let bestSq = Infinity;
  let bestS = 0;
  let acc = 0;
  for (let i = 0; i < count; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (segLen < 1e-6) continue;
    va.set(a[0], a[1], a[2]);
    vb.set(b[0], b[1], b[2]);
    const sq = ray.distanceSqToSegment(va, vb, cRay, cSeg);
    if (sq < bestSq) {
      bestSq = sq;
      bestS = acc + Math.max(0, Math.min(segLen, cSeg.distanceTo(va)));
    }
    acc += segLen;
  }
  return Number.isFinite(bestSq) ? bestS : null;
}

function snapHalfMm(mm: number): number {
  return Math.round(mm * 2) / 2;
}

function hitLiveSolidFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  return hits.find((h) => h.object.visible && solidFaceUserData(h.object.userData)) ?? null;
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = usePatternPathStore.getState();
  if (!state.active || event.shiftKey) return false;

  // 1. 3D path drag arrow takes priority
  const arrows = host.solidPatternRectArrows ?? [];
  if (arrows.length > 0 && state.path && state.path.points.length >= 2) {
    const arrow = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (arrow) {
      const totalLength = pathPolylineLength(state.path.points, Boolean(state.path.closed));
      if (totalLength > 1e-5) {
        grabDragArrow('solid-pattern-path-distance');
        const initDist = Number(state.distance.replace(/mm$/i, '').trim()) || 0;
        const doc = useDocumentStore.getState().document;
        const ctx = parameterContext(doc);
        const count = evalPatternCount(state.count, ctx, 4);
        const initSpan =
          state.spacingType === 'spacing' && count > 1
            ? Math.max(0, initDist) * (count - 1)
            : Math.max(0, initDist);
        pathDrag = {
          arrow,
          points: state.path.points,
          closed: Boolean(state.path.closed),
          totalLength,
          startS: state.startPoint * totalLength,
          flip: state.flip,
          lastSpan: initSpan,
        };
        host.setCursor('grabbing');
        return true;
      }
    }
  }

  // 2. Object picking (bodies or faces)
  if (state.pick === 'objects') {
    if (state.type === 'bodies') {
      const bodyId = hitPatternBodyId(host);
      if (!bodyId) return false;
      state.toggleBodyPick(bodyId);
      return true;
    }
    const faceHit = hitLiveSolidFace(host);
    if (!faceHit) return false;
    const face = faceFromHit(faceHit);
    if (!face) return false;
    state.toggleFacePick({
      bodyId: face.bodyId,
      faceName: face.faceName,
      at: [face.origin[0], face.origin[1], face.origin[2]],
      normal: [face.normal[0], face.normal[1], face.normal[2]],
      ...(face.pickToken ? { pickToken: face.pickToken } : {}),
      ...(face.ref?.signature ? { signature: face.ref.signature } : {}),
    });
    return true;
  }

  // 3. Path picking: sketch curve/chain/spline or 3D solid edge/chain
  const picked = toPatternPathRef(
    pickPipePathUnderPointer(host, { chainMode: state.tangentChain ? 'tangent' : 'single' }),
  );
  if (picked) {
    state.setPath(picked);
  }
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = usePatternPathStore.getState();
  if (!state.active) {
    pathDrag = null;
    return false;
  }

  if (pathDrag) {
    const s = closestArcLengthOnPath(host.raycaster.ray, pathDrag.points, pathDrag.closed);
    if (s !== null) {
      const L = pathDrag.totalLength;
      let maxSpan: number;
      let span: number;
      if (pathDrag.closed) {
        maxSpan = L;
        let wrapped = pathDrag.flip
          ? (((pathDrag.startS - s) % L) + L) % L
          : (((s - pathDrag.startS) % L) + L) % L;
        // Prevent wrap-around jump when dragging past the full loop end (stay clamped at L)
        // or past 0 in the reverse direction (stay clamped at 0).
        if (pathDrag.lastSpan > L * 0.7 && wrapped < L * 0.25) {
          wrapped = L;
        } else if (pathDrag.lastSpan < L * 0.25 && wrapped > L * 0.75) {
          wrapped = 0;
        }
        span = wrapped;
      } else {
        maxSpan = pathDrag.flip ? pathDrag.startS : Math.max(0, L - pathDrag.startS);
        const raw = pathDrag.flip ? pathDrag.startS - s : s - pathDrag.startS;
        span = Math.max(0, Math.min(maxSpan, raw));
      }

      const endSnapTol = Math.min(1.2, maxSpan * 0.005);
      const halfSpan = maxSpan * 0.5;
      const halfSnapTol = Math.min(1.0, maxSpan * 0.005);
      let snappedSpan: number;
      let exactEnd = false;
      if (maxSpan > 1e-4 && Math.abs(span - maxSpan) <= endSnapTol) {
        snappedSpan = maxSpan;
        exactEnd = true;
      } else if (span <= Math.min(0.6, endSnapTol)) {
        snappedSpan = 0;
        exactEnd = true;
      } else if (pathDrag.closed && Math.abs(span - halfSpan) <= halfSnapTol) {
        snappedSpan = halfSpan;
        exactEnd = true;
      } else {
        snappedSpan = Math.min(maxSpan, snapHalfMm(span));
      }
      pathDrag.lastSpan = snappedSpan;

      const doc = useDocumentStore.getState().document;
      const ctx = parameterContext(doc);
      const count = evalPatternCount(state.count, ctx, 4);
      const rawDist =
        state.spacingType === 'spacing' && count > 1
          ? snappedSpan / (count - 1)
          : snappedSpan;
      const finalDist = exactEnd
        ? Math.round(rawDist * 100) / 100
        : snapHalfMm(Math.max(0, rawDist));
      requestDragFocus('solid-pattern-path-distance');
      state.setDistance(formatUserLength(finalDist), 'drag');
    }
    host.setCursor('grabbing');
    return true;
  }

  if (((event.buttons ?? 0) & 1) !== 0 || event.shiftKey) {
    state.clearHovers();
    host.setCursor('');
    return false;
  }

  // Hover 3D path drag arrow first
  const arrows = host.solidPatternRectArrows ?? [];
  if (arrows.length > 0) {
    const arrow = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    host.markArrow(arrows, arrow);
    if (arrow) {
      state.clearHovers();
      host.setCursor('grab');
      return true;
    }
  }

  // Hover objects (bodies or faces)
  if (state.pick === 'objects') {
    state.setHoveredPath(null);
    if (state.type === 'bodies') {
      const bodyId = hitPatternBodyId(host);
      state.setHoveredFace(null);
      state.setHoveredBody(bodyId);
      host.setCursor(bodyId ? 'pointer' : '');
      return true;
    }
    const faceHit = hitLiveSolidFace(host);
    const face = faceHit ? faceFromHit(faceHit) : null;
    state.setHoveredBody(null);
    state.setHoveredFace(
      face
        ? {
            bodyId: face.bodyId,
            faceName: face.faceName,
            ...(face.pickToken ? { pickToken: face.pickToken } : {}),
            at: [face.origin[0], face.origin[1], face.origin[2]],
          }
        : null,
    );
    host.setCursor(face ? 'pointer' : '');
    return true;
  }

  // Hover path (sketch curve/spline or 3D edge/chain)
  state.setHoveredBody(null);
  state.setHoveredFace(null);
  const picked = toPatternPathRef(
    pickPipePathUnderPointer(host, { chainMode: state.tangentChain ? 'tangent' : 'single' }),
  );
  state.setHoveredPath(picked);
  host.setCursor(picked ? 'pointer' : '');
  return true;
}

function pointerUp(_event: ToolPointer, host: ToolGestureHost): void {
  if (!pathDrag) return;
  pathDrag = null;
  host.setCursor('');
  requestDragFocus('solid-pattern-path-distance');
}

function fallbackPointerDown(): boolean {
  const state = usePatternPathStore.getState();
  if (!state.active) return false;
  // Allow marquee box selection on empty space while picking bodies
  return !(state.pick === 'objects' && state.type === 'bodies');
}

export const patternPathGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  pointerUp,
  fallbackPointerDown,
};
