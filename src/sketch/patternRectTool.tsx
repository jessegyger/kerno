import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { useSelectionStore } from '../session/selection';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { fromPlaneUv, rayPointOnPlane, toPlaneUv, worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import type { ToolGestureHost, ToolPointer } from './gesture';
import { solidEdgeOnSketchPlane } from './hostEdgePick';
import { lineUv, sketchById } from './model';
import { computePatternSelectionOrigin, findBetweenPointAnchor, type PatternPointPick } from './patternRect';
import { registerSketchTool } from './registry';
import { buildInferenceGuides, formatSketchMm, maybeTrackSketch, type SnapKind, type Uv } from './snaps';
import { type PlaneId, type Pt, useSketchStore } from './store';

interface PatternArrowDrag {
  axisIndex: 1 | 2;
  origin: THREE.Vector3;
  /** Positive (+U for axis 1, +V for axis 2) unit vector in world space. */
  axis: THREE.Vector3;
  x: number;
  y: number;
  startDist: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let drag: PatternArrowDrag | null = null;

function PatternRectIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2" y="2" width="4.5" height="4.5" rx="0.9" fill="currentColor" opacity="0.95" />
      <rect x="9.5" y="2" width="4.5" height="4.5" rx="0.9" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <rect x="2" y="9.5" width="4.5" height="4.5" rx="0.9" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <rect x="9.5" y="9.5" width="4.5" height="4.5" rx="0.9" fill="none" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

const EXACT_POINT_SNAPS = new Set<SnapKind>([
  'endpoint',
  'midpoint',
  'center',
]);

function guideWorld(plane: PlaneId, guides: [Uv, Uv][]): [Pt, Pt][] {
  const placement = useSketchStore.getState().placement;
  return guides.map(([a, b]) => {
    const wa = fromPlaneUv(a, plane, placement);
    const wb = fromPlaneUv(b, plane, placement);
    return [
      [wa.x, wa.y, wa.z],
      [wb.x, wb.y, wb.z],
    ];
  });
}

function screenAlong(origin: THREE.Vector3, axis: THREE.Vector3, host: ToolGestureHost) {
  const head = origin.clone().project(host.camera);
  const tip = origin.clone().add(axis).project(host.camera);
  let screenX = ((tip.x - head.x) * host.viewWidth) / 2;
  let screenY = (-(tip.y - head.y) * host.viewHeight) / 2;
  const screenLength = Math.hypot(screenX, screenY);
  if (screenLength > 6) {
    screenX /= screenLength;
    screenY /= screenLength;
  } else {
    screenX = 0;
    screenY = -1;
  }
  const wpp = worldUnitsPerPixel(
    host.camera,
    host.viewHeight,
    Math.max(host.camera.position.distanceTo(origin), 1),
  );
  return { screenX, screenY, wpp };
}

function parseDist(raw: string): number {
  try {
    return lengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
}

function resolvePointPick(event: ToolPointer, host: ToolGestureHost): PatternPointPick | null {
  const sketchState = useSketchStore.getState();
  if (!sketchState.plane || !sketchState.sketchId) return null;
  const hit = rayPointOnPlane(host.raycaster, sketchState.plane, sketchState.placement);
  if (!hit) return null;
  const snapped = host.snapOnPlane?.(hit, sketchState.plane);
  const uv: [number, number] = snapped
    ? snapped.uv
    : toPlaneUv(hit, sketchState.plane, sketchState.placement);
  const isExactPointSnap = snapped?.kind ? EXACT_POINT_SNAPS.has(snapped.kind) : false;
  const doc = useDocumentStore.getState().document;
  const sk = sketchById(doc, sketchState.sketchId);

  let lineId: string | undefined;
  let anchor: PatternPointPick['anchor'];
  if (isExactPointSnap && sk) {
    anchor = findBetweenPointAnchor(
      sk,
      uv,
      parameterContext(doc),
      sketchState.patternObjectIds,
      snapped?.kind === 'midpoint' ? 'midpoint' : 'point',
      1e-3,
    );
  }
  if (!isExactPointSnap) {
    const curveHit = host.sketchCurveAt?.(event) ?? null;
    if (curveHit && curveHit.sketchId === sketchState.sketchId) {
      if (sk?.lines.some((l) => l.id === curveHit.lineId)) {
        lineId = curveHit.lineId;
        anchor = { kind: 'line', lineId };
      }
    } else {
      const solidEdge = solidEdgeOnSketchPlane(event, host, sketchState.sketchId, { straightOnly: true });
      if (solidEdge && solidEdge.geom.kind === 'line') {
        // Project the clicked point perpendicularly onto the solid edge segment (zero document mutation).
        const { a, b } = solidEdge.geom;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const lenSq = dx * dx + dy * dy;
        if (lenSq > 1e-10) {
          const t = Math.max(0, Math.min(1, ((uv[0] - a[0]) * dx + (uv[1] - a[1]) * dy) / lenSq));
          return { uv: [a[0] + t * dx, a[1] + t * dy] };
        }
      }
    }
  }
  return {
    uv,
    ...(lineId ? { lineId } : {}),
    ...(anchor ? { anchor } : {}),
  };
}

function patternRectPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketchState = useSketchStore.getState();
  if (sketchState.mode !== 'draw' || sketchState.tool !== 'patternRect' || !sketchState.plane) {
    return false;
  }

  // 1. Distance arrows take priority (Distance mode only)
  if (
    sketchState.patternMode === 'distance' &&
    host.sketchEditArrows?.length &&
    !event.shiftKey
  ) {
    const arrow = arrowUnderPointer(host.raycaster, host.sketchEditArrows, host.camera, host.pickHeight);
    if (arrow) {
      const grabbedSide: 1 | 2 = arrow.side === 2 ? 2 : 1;
      // Whatever arrow is dragged first becomes Axis 1 in Distance mode.
      sketchState.notePatternArrowAxis(grabbedSide);
      const after = useSketchStore.getState();
      // A grab that flipped the order is dragging the direction that is Axis 1 now.
      const swappedNow = after.patternAxisSwap !== sketchState.patternAxisSwap;
      const axisIndex: 1 | 2 = swappedNow ? 1 : grabbedSide;
      const raw = axisIndex === 1
        ? parseDist(after.patternDist1)
        : parseDist(after.patternDist2);
      const value = raw;
      const positiveAxis = arrow.direction.clone().multiplyScalar(raw < 0 ? -1 : 1).normalize();
      const screen = screenAlong(arrow.origin, positiveAxis, host);
      grabDragArrow(axisIndex === 1 ? 'sketch-pattern-d1' : 'sketch-pattern-d2');
      drag = {
        axisIndex,
        origin: arrow.origin.clone(),
        axis: positiveAxis,
        x: event.clientX,
        y: event.clientY,
        startDist: value,
        grabAlong: dragDistance(host.raycaster.ray, arrow.origin, positiveAxis, host.camera),
        screenX: screen.screenX,
        screenY: screen.screenY,
        wpp: screen.wpp,
      };
      host.setCursor('grabbing');
      return true;
    }
  }

  // 1b. Direction axis picking in Distance mode (sketch line or straight solid edge)
  if (
    sketchState.patternMode === 'distance' &&
    (sketchState.patternPick === 'axis1Dir' || sketchState.patternPick === 'axis2Dir') &&
    sketchState.sketchId
  ) {
    const slot: 1 | 2 = sketchState.patternPick === 'axis2Dir' ? 2 : 1;
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchState.sketchId);
    const ctx = parameterContext(doc);
    let seg: { a: [number, number]; b: [number, number] } | null = null;
    const curveHit = host.sketchCurveAt?.(event) ?? null;
    if (curveHit && curveHit.sketchId === sketchState.sketchId && sk) {
      const line = sk.lines.find((l) => l.id === curveHit.lineId);
      if (line) {
        const pts = lineUv(line, ctx);
        seg = { a: pts.start, b: pts.end };
      }
    }
    if (!seg) {
      const solidEdge = solidEdgeOnSketchPlane(event, host, sketchState.sketchId, { straightOnly: true });
      if (solidEdge && solidEdge.geom.kind === 'line') {
        seg = { a: solidEdge.geom.a, b: solidEdge.geom.b };
      }
    }
    if (seg) {
      const dx = seg.b[0] - seg.a[0];
      const dy = seg.b[1] - seg.a[1];
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        let ux = dx / len;
        let uy = dy / len;
        // Point along the longer span from the selected objects' origin
        if (sk && sketchState.patternObjectIds.length > 0) {
          const orig = computePatternSelectionOrigin(sk, sketchState.patternObjectIds, ctx);
          const t = (orig[0] - seg.a[0]) * ux + (orig[1] - seg.a[1]) * uy;
          if (t > len - t + 1e-3) {
            ux = -ux;
            uy = -uy;
          }
        }
        sketchState.pickPatternDirectionAxis(slot, [ux, uy]);
        useSelectionStore.getState().hoverCurve(null);
      }
    }
    return true;
  }

  // 2. Point / line picking for Axis 1 & Axis 2 in Between Points and First Point mode
  if (
    (sketchState.patternMode === 'points' || sketchState.patternMode === 'first') &&
    sketchState.patternPick !== 'objects'
  ) {
    const pick = resolvePointPick(event, host);
    if (pick) {
      sketchState.pickPatternPoint(pick);
    }
    return true;
  }

  // 3. Click curve or on-plane solid edge to toggle object selection
  const curveHit = host.sketchCurveAt?.(event) ?? null;
  if (curveHit && curveHit.sketchId === sketchState.sketchId) {
    const deselectOnly = event.shiftKey || event.ctrlKey || event.metaKey;
    sketchState.togglePatternObject(curveHit.lineId, deselectOnly);
    return true;
  }
  if (sketchState.sketchId) {
    const solidEdge = solidEdgeOnSketchPlane(event, host, sketchState.sketchId);
    if (solidEdge) {
      const deselectOnly = event.shiftKey || event.ctrlKey || event.metaKey;
      sketchState.togglePatternSolidEdge(solidEdge, deselectOnly);
      useSelectionStore.getState().hoverCurve(null);
      return true;
    }
  }

  // Empty space in object-picking mode: let Viewport handle marquee drag-select
  return false;
}

function patternRectPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketchState = useSketchStore.getState();
  if (sketchState.mode !== 'draw' || sketchState.tool !== 'patternRect' || !sketchState.plane) {
    return false;
  }

  // Active arrow drag
  if (drag) {
    const along = dragDistance(host.raycaster.ray, drag.origin, drag.axis, host.camera);
    const travel =
      along != null && drag.grabAlong != null
        ? along - drag.grabAlong
        : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) *
          drag.wpp;
    const nextDist = drag.startDist + travel;
    // First Point measures along the picked vector. Crossing zero would move the
    // copy-2 point to the other side of copy 1 and flip the direction every
    // sample, so the drag stops at the start instead.
    const spacing = sketchState.patternMode === 'first' ? Math.max(0, nextDist) : nextDist;
    const inputId = drag.axisIndex === 1 ? 'sketch-pattern-d1' : 'sketch-pattern-d2';
    requestDragFocus(inputId);
    const arrow: ExtrudeArrow | undefined = host.sketchEditArrows?.find(
      (a) => a.side === drag!.axisIndex,
    );
    if (arrow) {
      arrow.direction.copy(drag.axis).multiplyScalar(spacing < 0 ? -1 : 1);
      arrow.travel = Math.abs(spacing);
      host.poseArrow?.(arrow);
    }
    if (drag.axisIndex === 1) {
      sketchState.setPatternDist1(formatSketchMm(spacing), 'drag');
    } else {
      sketchState.setPatternDist2(formatSketchMm(spacing), 'drag');
    }
    return true;
  }

  // Left-button marquee drag in progress
  if (((event.buttons ?? 0) & 1) !== 0) {
    return false;
  }

  useSelectionStore.getState().hoverRegion(null);

  // Distance arrow hover (Distance mode only)
  if (
    sketchState.patternMode === 'distance' &&
    host.sketchEditArrows?.length
  ) {
    const arrow = arrowUnderPointer(host.raycaster, host.sketchEditArrows, host.camera, host.pickHeight);
    host.markArrow(host.sketchEditArrows, arrow);
    if (arrow) {
      useSelectionStore.getState().hoverCurve(null);
      host.setCursor('grab');
      return true;
    }
  }

  // Distance mode: direction axis hover (sketch line or straight solid edge)
  if (
    sketchState.patternMode === 'distance' &&
    (sketchState.patternPick === 'axis1Dir' || sketchState.patternPick === 'axis2Dir') &&
    sketchState.sketchId
  ) {
    const curveHit = host.sketchCurveAt?.(event) ?? null;
    if (curveHit && curveHit.sketchId === sketchState.sketchId) {
      const sk = sketchById(useDocumentStore.getState().document, sketchState.sketchId);
      if (sk?.lines.some((l) => l.id === curveHit.lineId)) {
        useSelectionStore.getState().hoverCurve({
          kind: 'line',
          sketchId: curveHit.sketchId,
          lineId: curveHit.lineId,
        });
        host.setCursor('pointer');
        return true;
      }
    }
    const solidEdge = solidEdgeOnSketchPlane(event, host, sketchState.sketchId, { straightOnly: true });
    if (solidEdge) {
      useSelectionStore.getState().hoverCurve({
        kind: 'edge',
        bodyId: solidEdge.bodyId,
        edgeName: solidEdge.edgeName,
      });
      host.setCursor('pointer');
      return true;
    }
    useSelectionStore.getState().hoverCurve(null);
    host.setCursor('default');
    return true;
  }

  // Between Points / First Point: point / parallel-line hover + live snap cursor & guides
  if (
    (sketchState.patternMode === 'points' || sketchState.patternMode === 'first') &&
    sketchState.patternPick !== 'objects'
  ) {
    const hit = rayPointOnPlane(host.raycaster, sketchState.plane, sketchState.placement);
    if (hit && host.snapOnPlane) {
      const snapped = host.snapOnPlane(hit, sketchState.plane);
      const fromUv =
        sketchState.patternPick === 'axis1End'
          ? sketchState.patternAxis1Start?.uv ?? null
          : sketchState.patternPick === 'axis2End'
            ? sketchState.patternAxis2Start?.uv ?? null
            : null;
      const segments = host.planeSegments?.(sketchState.plane) ?? [];
      const nextTracked = maybeTrackSketch(snapped.raw, fromUv, segments, sketchState.tracked, snapped.wpp);
      if (nextTracked !== sketchState.tracked) sketchState.setTracked(nextTracked);
      const worldGuides = guideWorld(
        sketchState.plane,
        buildInferenceGuides(useSketchStore.getState().tracked, fromUv, snapped.uv, snapped.wpp),
      );
      host.setArcCenter?.(snapped.showCenter);
      sketchState.setCursor(
        [snapped.point.x, snapped.point.y, snapped.point.z],
        snapped.kind,
        worldGuides,
        snapped.targets,
      );
      const isExact = snapped.kind ? EXACT_POINT_SNAPS.has(snapped.kind) : false;
      const curveHit = !isExact ? (host.sketchCurveAt?.(event) ?? null) : null;
      if (curveHit && curveHit.sketchId === sketchState.sketchId) {
        const sk = sketchById(useDocumentStore.getState().document, sketchState.sketchId);
        if (sk?.lines.some((l) => l.id === curveHit.lineId)) {
          useSelectionStore.getState().hoverCurve({
            kind: 'line',
            sketchId: curveHit.sketchId,
            lineId: curveHit.lineId,
          });
        } else {
          useSelectionStore.getState().hoverCurve(null);
        }
      } else if (!isExact && sketchState.sketchId) {
        const solidEdge = solidEdgeOnSketchPlane(event, host, sketchState.sketchId, { straightOnly: true });
        useSelectionStore.getState().hoverCurve(
          solidEdge ? { kind: 'edge', bodyId: solidEdge.bodyId, edgeName: solidEdge.edgeName } : null,
        );
      } else {
        useSelectionStore.getState().hoverCurve(null);
      }
    } else {
      sketchState.setCursor(null);
      useSelectionStore.getState().hoverCurve(null);
    }
    host.setCursor('default');
    return true;
  }

  sketchState.setCursor(null);
  const curveHit = host.sketchCurveAt?.(event) ?? null;
  if (curveHit && curveHit.sketchId === sketchState.sketchId) {
    useSelectionStore.getState().hoverCurve({
      kind: 'line',
      sketchId: curveHit.sketchId,
      lineId: curveHit.lineId,
    });
    host.setCursor('pointer');
    return true;
  }
  if (sketchState.sketchId) {
    const solidEdge = solidEdgeOnSketchPlane(event, host, sketchState.sketchId);
    if (solidEdge) {
      useSelectionStore.getState().hoverCurve({
        kind: 'edge',
        bodyId: solidEdge.bodyId,
        edgeName: solidEdge.edgeName,
      });
      host.setCursor('pointer');
      return true;
    }
  }

  useSelectionStore.getState().hoverCurve(null);
  host.setCursor('default');
  return false;
}

function patternRectPointerUp(_event: ToolPointer, host: ToolGestureHost): void {
  if (!drag) return;
  drag = null;
  host.setCursor('default');
}

registerSketchTool({
  id: 'patternRect',
  label: 'Rectangular Pattern',
  section: 'Draw',
  family: 'sketch',
  icon: <PatternRectIcon />,
  start: () => useSketchStore.getState().startPatternRect(),
  enterOrder: 70,
  enter: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'patternRect')) return false;
    sketch.confirmPatternRect();
    return true;
  },
  gesture: {
    claimPointerDown: patternRectPointerDown,
    claimPointerMove: patternRectPointerMove,
    pointerUp: patternRectPointerUp,
  },
});
