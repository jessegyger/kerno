import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { useSelectionStore } from '../session/selection';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { readSketch } from '../sketch/model';
import { featureReached, sketchSuppressedAtPlayhead } from '../sketch/visibility';
import { fromPlaneUv, toPlaneUv } from '../viewport/planes';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { toScreen } from '../viewport/sketchSnapOverlay';
import { pointInCanvasUv, type Vec2, type Vec3 } from './calibrateMath';
import { useCalibrateStore, type CalibratePoint, type CalibrateTarget } from './calibrateSession';

const SNAP_PX = 12;

function localPointerCoords(
  event: ToolPointer,
  host: ToolGestureHost,
): { x: number; y: number } | null {
  if (!host.dom) return null;
  const rect = host.dom.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function rayIntersectSketchPlane(
  raycaster: THREE.Raycaster,
  plane: Parameters<typeof fromPlaneUv>[1],
  placement: Parameters<typeof fromPlaneUv>[2],
): { world: Vec3; uv: Vec2 } | null {
  const origin = fromPlaneUv([0, 0], plane, placement);
  const u = fromPlaneUv([1, 0], plane, placement).sub(origin).normalize();
  const v = fromPlaneUv([0, 1], plane, placement).sub(origin).normalize();
  const normal = new THREE.Vector3().crossVectors(u, v).normalize();
  const threePlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(threePlane, hit)) return null;
  const uv = toPlaneUv(hit, plane, placement);
  return {
    world: [hit.x, hit.y, hit.z],
    uv: [uv[0], uv[1]],
  };
}

function pickSketchPoint(
  sketchId: string,
  restrictLineIds: ReadonlySet<string> | null,
  allowSnap: boolean,
  host: ToolGestureHost,
  local: { x: number; y: number },
): CalibratePoint | null {
  const doc = useDocumentStore.getState().document;
  const feat = doc.features.find((f) => f.id === sketchId && f.type === 'sketch');
  const sk = feat ? readSketch(feat) : null;
  if (!sk) return null;

  if (allowSnap) {
    type SnapCand = { uv: Vec2; label: string };
    const cands: SnapCand[] = [];
    for (const line of sk.lines) {
      if (restrictLineIds && !restrictLineIds.has(line.id)) continue;
      const s = sk.solved[line.id];
      if (Array.isArray(s) && s.length >= 4) {
        cands.push({ uv: [s[0]!, s[1]!], label: 'endpoint' });
        cands.push({ uv: [s[2]!, s[3]!], label: 'endpoint' });
        cands.push({ uv: [(s[0]! + s[2]!) * 0.5, (s[1]! + s[3]!) * 0.5], label: 'midpoint' });
      }
    }
    if (!restrictLineIds) {
      for (const cir of sk.circles) {
        const s = sk.solved[cir.id];
        if (Array.isArray(s) && s.length >= 3) {
          cands.push({ uv: [s[0]!, s[1]!], label: 'center' });
        }
      }
      for (const arc of sk.arcs) {
        const s = sk.solved[arc.id];
        if (Array.isArray(s) && s.length >= 4) {
          cands.push({ uv: [s[0]!, s[1]!], label: 'endpoint' });
          cands.push({ uv: [s[2]!, s[3]!], label: 'endpoint' });
        }
      }
      for (const sp of sk.splines) {
        for (const pt of sp.points) {
          cands.push({ uv: [pt[0], pt[1]], label: 'point' });
        }
      }
    }

    let best: { world: Vec3; uv: Vec2; label: string; dist: number } | null = null;
    for (const cand of cands) {
      const w = fromPlaneUv(cand.uv, sk.plane, sk.placement);
      const scr = toScreen(w, host.camera, host.viewWidth, host.viewHeight);
      if (scr.behind) continue;
      const d = Math.hypot(local.x - scr.x, local.y - scr.y);
      if (d <= SNAP_PX && (!best || d < best.dist)) {
        best = { world: [w.x, w.y, w.z], uv: cand.uv, label: cand.label, dist: d };
      }
    }
    if (best) {
      return { world: best.world, uv: best.uv, snapped: best.label };
    }
  }

  const planeHit = rayIntersectSketchPlane(host.raycaster, sk.plane, sk.placement);
  if (!planeHit) return null;
  return { world: planeHit.world, uv: planeHit.uv, snapped: 'plane' };
}

function pickBodyPoint(
  bodyId: string,
  host: ToolGestureHost,
  local: { x: number; y: number },
): CalibratePoint | null {
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  // 1. Snap to B-Rep edge vertices & edge midpoints on this body
  if (solid?.edges && solid.edges.length > 0) {
    let best: { world: Vec3; label: string; dist: number } | null = null;
    const testPt = (x: number, y: number, z: number, label: string) => {
      const v = new THREE.Vector3(x, y, z);
      const scr = toScreen(v, host.camera, host.viewWidth, host.viewHeight);
      if (scr.behind) return;
      const d = Math.hypot(local.x - scr.x, local.y - scr.y);
      if (d <= SNAP_PX && (!best || d < best.dist)) {
        best = { world: [x, y, z], label, dist: d };
      }
    };
    for (const edge of solid.edges) {
      const pts = edge.points;
      if (pts.length < 6) continue;
      const last = pts.length - 3;
      testPt(pts[0]!, pts[1]!, pts[2]!, 'vertex');
      testPt(pts[last]!, pts[last + 1]!, pts[last + 2]!, 'vertex');
      const midIdx = Math.floor(pts.length / 6) * 3;
      if (midIdx > 0 && midIdx < last) {
        testPt(pts[midIdx]!, pts[midIdx + 1]!, pts[midIdx + 2]!, 'midpoint');
      }
    }
    if (best) {
      const hitBest = best as { world: Vec3; label: string; dist: number };
      return { world: hitBest.world, snapped: hitBest.label };
    }
  }

  // 2. Fall back to exact raycast point on the body's mesh surface (great for STL/OBJ/3MF scans!)
  if (host.solidGroup) {
    const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes ?? [], true);
    for (const hit of hits) {
      if (!solidFaceUserData(hit.object.userData)) continue;
      const picked = faceFromHit(hit);
      if (picked?.bodyId === bodyId) {
        return {
          world: [hit.point.x, hit.point.y, hit.point.z],
          snapped: 'surface',
        };
      }
    }
  }

  return null;
}

function pickTargetAtPointer(
  host: ToolGestureHost,
  local: { x: number; y: number },
): CalibrateTarget | null {
  const doc = useDocumentStore.getState().document;

  // 1. Check reference image canvases first
  for (let i = doc.features.length - 1; i >= 0; i -= 1) {
    const f = doc.features[i];
    if (!f || f.type !== 'sketch') continue;
    if (!featureReached(doc, i) || sketchSuppressedAtPlayhead(doc, i)) continue;
    const sk = readSketch(f);
    if (!sk?.canvases || sk.canvases.length === 0) continue;
    const hit = rayIntersectSketchPlane(host.raycaster, sk.plane, sk.placement);
    if (!hit) continue;
    for (const canvas of sk.canvases) {
      if (pointInCanvasUv(hit.uv, canvas, 0)) {
        return { kind: 'canvas', sketchId: f.id, canvasId: canvas.id, label: canvas.name };
      }
    }
  }

  // 2. Check solid / mesh bodies
  if (host.solidGroup) {
    const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes ?? [], true);
    for (const hit of hits) {
      if (!solidFaceUserData(hit.object.userData)) continue;
      const picked = faceFromHit(hit);
      if (picked?.bodyId) {
        const label = doc.bodies[picked.bodyId]?.name || picked.bodyId;
        return { kind: 'body', bodyId: picked.bodyId, label };
      }
    }
  }

  // 3. Check sketch / SVG curves near pointer
  for (let i = doc.features.length - 1; i >= 0; i -= 1) {
    const f = doc.features[i];
    if (!f || f.type !== 'sketch' || f.visible === false) continue;
    if (!featureReached(doc, i) || sketchSuppressedAtPlayhead(doc, i)) continue;
    const sk = readSketch(f);
    if (!sk) continue;
    for (const line of sk.lines) {
      const s = sk.solved[line.id];
      if (!Array.isArray(s) || s.length < 4) continue;
      const a = toScreen(fromPlaneUv([s[0]!, s[1]!], sk.plane, sk.placement), host.camera, host.viewWidth, host.viewHeight);
      const b = toScreen(fromPlaneUv([s[2]!, s[3]!], sk.plane, sk.placement), host.camera, host.viewWidth, host.viewHeight);
      if (a.behind || b.behind) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((local.x - a.x) * dx + (local.y - a.y) * dy) / len2)) : 0;
      const d = Math.hypot(local.x - (a.x + dx * t), local.y - (a.y + dy * t));
      if (d <= SNAP_PX) {
        const svg = sk.svgs?.find((g) => g.lineIds.includes(line.id));
        if (svg) {
          return { kind: 'svgGroup', sketchId: f.id, groupId: svg.id, label: svg.name };
        }
        return { kind: 'sketch', sketchId: f.id, label: f.name };
      }
    }
  }

  return null;
}

function resolvePointForTarget(
  target: CalibrateTarget,
  host: ToolGestureHost,
  local: { x: number; y: number },
): CalibratePoint | null {
  if (target.kind === 'canvas') {
    return pickSketchPoint(target.sketchId, null, false, host, local);
  }
  if (target.kind === 'svgGroup') {
    const doc = useDocumentStore.getState().document;
    const feat = doc.features.find((f) => f.id === target.sketchId && f.type === 'sketch');
    const sk = feat ? readSketch(feat) : null;
    const group = sk?.svgs?.find((g) => g.id === target.groupId);
    const restrict = group ? new Set(group.lineIds) : null;
    return pickSketchPoint(target.sketchId, restrict, true, host, local);
  }
  if (target.kind === 'sketch') {
    return pickSketchPoint(target.sketchId, null, true, host, local);
  }
  return pickBodyPoint(target.bodyId, host, local);
}

let downClient: { x: number; y: number } | null = null;

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useCalibrateStore.getState();
  if (!store.active) return false;
  if (event.shiftKey) return false;
  const local = localPointerCoords(event, host);
  if (!local) return false;
  if (!store.target) {
    const cand = pickTargetAtPointer(host, local);
    host.setCursor(cand ? 'pointer' : 'crosshair');
    if (cand?.kind === 'canvas') {
      useSelectionStore.getState().hoverCanvas({ sketchId: cand.sketchId, canvasId: cand.canvasId });
    } else {
      useSelectionStore.getState().hoverCanvas(null);
    }
    store.setHoverPoint(null);
    return true;
  }
  const pt = resolvePointForTarget(store.target, host, local);
  store.setHoverPoint(pt);
  host.setCursor('crosshair');
  return true;
}

function pointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useCalibrateStore.getState();
  if (!store.active || event.shiftKey) return false;
  downClient = { x: event.clientX, y: event.clientY };
  host.setCursor('crosshair');
  return true;
}

function pointerUp(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useCalibrateStore.getState();
  if (!store.active) return false;
  const start = downClient;
  downClient = null;
  if (!start) return false;
  // Ignore drags (e.g. if user started a pan/orbit)
  if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return true;

  const local = localPointerCoords(event, host);
  if (!local) return true;

  if (!store.target) {
    const picked = pickTargetAtPointer(host, local);
    if (picked) {
      useSelectionStore.getState().hoverCanvas(null);
      store.setTarget(picked);
    }
    return true;
  }

  const pt = resolvePointForTarget(store.target, host, local);
  if (pt) {
    store.pickPoint(pt);
  }
  return true;
}

export const calibrateGesture: ToolGesture = {
  pointerDown,
  pointerMove,
  pointerUp,
};
