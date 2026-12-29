import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { formatUserLength } from '../core/expressions/units';
import { pickPipePathUnderPointer } from '../solid/pipeGesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { fromPlaneUv, toPlaneUv } from '../viewport/planes';
import { arrowUnderPointer } from '../viewport/pointerMath';
import { useSelectionStore } from '../session/selection';
import type { ToolGesture, ToolGestureHost, ToolPointer } from './gesture';
import { solidEdgeOnSketchPlane } from './hostEdgePick';
import { sketchById } from './model';
import { pathLength2d, type SketchPathSpec } from './patternPath';
import { useSketchPatternPathStore } from './patternPathSession';
import { registerSketchTool } from './registry';

function SketchPatternPathIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.2 13.0 C4.2 8.2 7.4 7.4 13.6 2.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeDasharray="1.8 1.4"
        opacity="0.7"
      />
      <circle cx="3.3" cy="11.2" r="1.8" fill="currentColor" fillOpacity="0.28" stroke="currentColor" strokeWidth="1.05" />
      <circle cx="8.0" cy="7.2" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.05" />
      <circle cx="12.5" cy="3.4" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.05" />
    </svg>
  );
}

interface SketchPathArrowDrag {
  arrow: ExtrudeArrow;
  worldPts: THREE.Vector3[];
  closed: boolean;
  totalLength: number;
  startS: number;
  flip: boolean;
  lastSpan: number;
}

let arrowDrag: SketchPathArrowDrag | null = null;

function closestArcLengthOnWorldPts(ray: THREE.Ray, pts: THREE.Vector3[], closed: boolean): number | null {
  if (pts.length < 2) return null;
  const count = closed ? pts.length : pts.length - 1;
  const cRay = new THREE.Vector3();
  const cSeg = new THREE.Vector3();
  let bestSq = Infinity;
  let bestS = 0;
  let acc = 0;
  for (let i = 0; i < count; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const segLen = a.distanceTo(b);
    if (segLen < 1e-6) continue;
    const sq = ray.distanceSqToSegment(a, b, cRay, cSeg);
    if (sq < bestSq) {
      bestSq = sq;
      bestS = acc + Math.max(0, Math.min(segLen, cSeg.distanceTo(a)));
    }
    acc += segLen;
  }
  return Number.isFinite(bestSq) ? bestS : null;
}

function snapHalfMm(mm: number): number {
  return Math.round(mm * 2) / 2;
}

function pickSketchOrEdgePathProjected(
  host: ToolGestureHost,
  sketchId: string,
  tangentChain: boolean,
): SketchPathSpec | null {
  const doc = useDocumentStore.getState().document;
  const sk = sketchById(doc, sketchId);
  if (!sk) return null;
  const picked = pickPipePathUnderPointer(host, { chainMode: tangentChain ? 'tangent' : 'single' });
  if (!picked || picked.points.length < 2) return null;

  const uvPts: [number, number][] = [];
  for (const p3 of picked.points) {
    const uv = toPlaneUv(new THREE.Vector3(p3[0], p3[1], p3[2]), sk.plane, sk.placement);
    const prev = uvPts[uvPts.length - 1];
    if (!prev || Math.hypot(uv[0] - prev[0], uv[1] - prev[1]) > 1e-5) {
      uvPts.push([uv[0], uv[1]]);
    }
  }
  if (uvPts.length < 2) return null;

  return {
    points: uvPts,
    ...(picked.closed ? { closed: true } : {}),
    sourceKind: picked.kind === 'sketch' ? 'sketch' : 'edge',
    ...(picked.sketchId ? { sketchId: picked.sketchId } : {}),
    ...(picked.itemIds ? { itemIds: picked.itemIds } : {}),
    ...(picked.bodyId ? { bodyId: picked.bodyId } : {}),
    ...(picked.edgeNames ? { edgeNames: picked.edgeNames } : {}),
  };
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useSketchPatternPathStore.getState();
  if (!state.active || !state.sketchId || event.shiftKey) return false;

  // 1. 2D/3D drag arrow along path takes priority
  const arrows = host.sketchEditArrows ?? [];
  if (arrows.length > 0 && state.path && state.path.points.length >= 2) {
    const arrow = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (arrow) {
      const doc = useDocumentStore.getState().document;
      const sk = sketchById(doc, state.sketchId);
      const totalLength = pathLength2d(state.path.points, Boolean(state.path.closed));
      if (sk && totalLength > 1e-5) {
        grabDragArrow('sketch-pattern-path-distance');
        const worldPts = state.path.points.map((uv) => fromPlaneUv(uv, sk.plane, sk.placement));
        const initDist = Number(state.distance.replace(/mm$/i, '').trim()) || 0;
        const count = Math.max(1, Math.round(Number(state.count) || 4));
        const initSpan =
          state.spacingType === 'spacing' && count > 1
            ? Math.max(0, initDist) * (count - 1)
            : Math.max(0, initDist);
        arrowDrag = {
          arrow,
          worldPts,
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

  // 2. Objects step: pick sketch curves or on-plane solid edges in the active sketch (empty space lets Viewport marquee-select)
  if (state.pick === 'objects') {
    const hit = host.sketchCurveAt?.(event) ?? null;
    if (hit && hit.sketchId === state.sketchId && hit.lineId) {
      state.toggleObject(hit.lineId);
      return true;
    }
    const solidEdge = solidEdgeOnSketchPlane(event, host, state.sketchId);
    if (solidEdge) {
      state.toggleSolidEdge(solidEdge);
      useSelectionStore.getState().hoverCurve(null);
      return true;
    }
    return false;
  }

  // 3. Path step: pick sketch curve/chain/spline OR 3D body edge projected to sketch plane
  const picked = pickSketchOrEdgePathProjected(host, state.sketchId, state.tangentChain);
  if (picked) {
    state.setPath(picked);
  }
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useSketchPatternPathStore.getState();
  if (!state.active || !state.sketchId) {
    arrowDrag = null;
    return false;
  }

  if (arrowDrag) {
    const s = closestArcLengthOnWorldPts(host.raycaster.ray, arrowDrag.worldPts, arrowDrag.closed);
    if (s !== null) {
      const L = arrowDrag.totalLength;
      let maxSpan: number;
      let span: number;
      if (arrowDrag.closed) {
        maxSpan = L;
        let wrapped = arrowDrag.flip
          ? (((arrowDrag.startS - s) % L) + L) % L
          : (((s - arrowDrag.startS) % L) + L) % L;
        if (arrowDrag.lastSpan > L * 0.7 && wrapped < L * 0.25) wrapped = L;
        else if (arrowDrag.lastSpan < L * 0.25 && wrapped > L * 0.75) wrapped = 0;
        span = wrapped;
      } else {
        maxSpan = arrowDrag.flip ? arrowDrag.startS : Math.max(0, L - arrowDrag.startS);
        const raw = arrowDrag.flip ? arrowDrag.startS - s : s - arrowDrag.startS;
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
      } else if (arrowDrag.closed && Math.abs(span - halfSpan) <= halfSnapTol) {
        snappedSpan = halfSpan;
        exactEnd = true;
      } else {
        snappedSpan = Math.min(maxSpan, snapHalfMm(span));
      }
      arrowDrag.lastSpan = snappedSpan;

      const count = Math.max(1, Math.round(Number(state.count) || 4));
      const rawDist =
        state.spacingType === 'spacing' && count > 1
          ? snappedSpan / (count - 1)
          : snappedSpan;
      const finalDist = exactEnd
        ? Math.round(rawDist * 100) / 100
        : snapHalfMm(Math.max(0, rawDist));
      requestDragFocus('sketch-pattern-path-distance');
      state.setDistance(formatUserLength(finalDist));
    }
    host.setCursor('grabbing');
    return true;
  }

  if (((event.buttons ?? 0) & 1) !== 0 || event.shiftKey) {
    state.clearHovers();
    host.setCursor('');
    return false;
  }

  // Hover drag arrow
  const arrows = host.sketchEditArrows ?? [];
  if (arrows.length > 0) {
    const arrow = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    host.markArrow(arrows, arrow);
    if (arrow) {
      state.clearHovers();
      host.setCursor('grab');
      return true;
    }
  }

  if (state.pick === 'objects') {
    state.setHoveredPath(null);
    const hit = host.sketchCurveAt?.(event) ?? null;
    const matchedId = hit && hit.sketchId === state.sketchId ? hit.lineId : null;
    state.setHoveredObject(matchedId);
    if (matchedId) {
      useSelectionStore.getState().hoverCurve(null);
      host.setCursor('pointer');
      return true;
    }
    const solidEdge = solidEdgeOnSketchPlane(event, host, state.sketchId);
    useSelectionStore.getState().hoverCurve(
      solidEdge ? { kind: 'edge', bodyId: solidEdge.bodyId, edgeName: solidEdge.edgeName } : null,
    );
    host.setCursor(solidEdge ? 'pointer' : '');
    return true;
  }

  // Path hover
  state.setHoveredObject(null);
  const picked = pickSketchOrEdgePathProjected(host, state.sketchId, state.tangentChain);
  state.setHoveredPath(picked);
  host.setCursor(picked ? 'pointer' : '');
  return true;
}

function pointerUp(_event: ToolPointer, host: ToolGestureHost): void {
  if (!arrowDrag) return;
  arrowDrag = null;
  host.setCursor('');
  requestDragFocus('sketch-pattern-path-distance');
}

function fallbackPointerDown(): boolean {
  const state = useSketchPatternPathStore.getState();
  if (!state.active) return false;
  // Allow marquee box selection on empty space while picking objects
  return state.pick !== 'objects';
}

export const sketchPatternPathGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  pointerUp,
  fallbackPointerDown,
};

registerSketchTool({
  id: 'patternPath',
  label: 'Pattern Along Path',
  section: 'Draw',
  family: 'sketch',
  icon: <SketchPatternPathIcon />,
  start: () => useSketchPatternPathStore.getState().open(),
  gesture: sketchPatternPathGesture,
  enterOrder: 185,
  tabOrder: 45,
  dismissOrder: 125,
  enter: () => {
    const store = useSketchPatternPathStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  tab: () => {
    const store = useSketchPatternPathStore.getState();
    if (!store.active) return false;
    store.setPick(store.pick === 'objects' ? 'path' : 'objects');
    return true;
  },
  dismiss: () => {
    const store = useSketchPatternPathStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
