import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import type { TopoRef } from '../core/naming/topoRef';
import { useSelectionStore } from '../session/selection';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { placementOnFace } from '../sketch/placement';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { isPlanarFace } from '../viewport/facePullMesh';
import { arrowUnderPointer, faceFromHit, outlineOnFace, solidFaceUserData } from '../viewport/pointerMath';
import { loopUnderPointer } from '../viewport/regionPointer';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { pickPipePathUnderPointer } from './pipeGesture';
import type { Vec3 } from './sphere';
import { datumSweepFrame, resolveSweepProfileFrame } from './sweep';
import { alignSweepPolylinePoints } from './sweepAlign';
import { useSweepStore } from './sweepSession';

let draggingDistance = false;

function closestRatioOnPath(ray: THREE.Ray, points: Vec3[], closed: boolean): number | null {
  if (points.length < 2) return null;
  const count = closed ? points.length : points.length - 1;
  let total = 0;
  const segLens: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    segLens.push(l);
    total += l;
  }
  if (total < 1e-6) return 1;
  let bestSq = Infinity;
  let bestDist = total;
  let acc = 0;
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const cRay = new THREE.Vector3();
  const cSeg = new THREE.Vector3();
  for (let i = 0; i < count; i += 1) {
    const l = segLens[i];
    if (l < 1e-6) continue;
    const a = points[i];
    const b = points[(i + 1) % points.length];
    va.set(a[0], a[1], a[2]);
    vb.set(b[0], b[1], b[2]);
    const sq = ray.distanceSqToSegment(va, vb, cRay, cSeg);
    if (sq < bestSq) {
      bestSq = sq;
      bestDist = acc + Math.max(0, Math.min(l, cSeg.distanceTo(va)));
    }
    acc += l;
  }
  return Math.max(0.05, Math.min(1, bestDist / total));
}

function isHitPlanarFace(hit: THREE.Intersection, host: ToolGestureHost): boolean {
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  const geomType = hit.object.userData?.geomType as string | undefined;
  if (geomType === 'plane') return true;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
  });
  if (!face) return geomType === 'plane' || geomType === undefined;
  return isPlanarFace(face as Parameters<typeof isPlanarFace>[0]);
}

function faceTopoRef(host: ToolGestureHost, bodyId: string, faceName: string): TopoRef | undefined {
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const entry = solid?.nameTable?.faces.get(faceName);
  if (!entry) return undefined;
  return { kind: 'topo', body: bodyId, name: entry.name, signature: entry.signature, policy: 'best' };
}

export const sweepGesture: ToolGesture = {
  preemptPointerDown: (_event: ToolPointer, host: ToolGestureHost) => {
    const s = useSweepStore.getState();
    if (!s.active || !s.profile || !s.path) return false;
    const arrows = host.sweepArrows ?? [];
    if (arrows.length === 0) return false;
    const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (!hit) return false;
    draggingDistance = true;
    host.markArrow(arrows, hit);
    host.setCursor('grabbing');
    grabDragArrow('sweep-distance');
    return true;
  },

  preemptPointerMove: (_event: ToolPointer, host: ToolGestureHost) => {
    if (!draggingDistance) return false;
    const s = useSweepStore.getState();
    if (!s.path) return true;
    const frame = s.profile ? resolveSweepProfileFrame(useDocumentStore.getState().document, s.profile) : undefined;
    const aligned =
      frame && s.profile
        ? alignSweepPolylinePoints(s.path.points, Boolean(s.path.closed), s.profile.uv, frame)
        : { points: s.path.points, closed: Boolean(s.path.closed) };
    const ratio = closestRatioOnPath(host.raycaster.ray, aligned.points, aligned.closed);
    if (ratio !== null) {
      const rounded = Math.max(0.05, Math.min(1, Math.round(ratio * 1000) / 1000));
      s.setDistance(String(rounded), 'drag');
    }
    return true;
  },

  preemptPointerUp: (_event: ToolPointer, host: ToolGestureHost) => {
    if (!draggingDistance) return false;
    draggingDistance = false;
    host.setCursor('default');
    requestDragFocus('sweep-distance');
    return true;
  },

  hoverPointerMove: (_event: ToolPointer, host: ToolGestureHost) => {
    const s = useSweepStore.getState();
    if (!s.active) return false;

    const arrows = host.sweepArrows ?? [];
    if (s.profile && s.path && arrows.length > 0) {
      const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
      host.markArrow(arrows, hit);
      if (hit) {
        s.setHoverPath(null);
        host.hoverFace?.(null);
        host.setCursor('grab');
        return true;
      }
    }

    if (s.pick === 'path') {
      host.hoverFace?.(null);
      useSelectionStore.getState().hoverRegion(null);
      const path = pickPipePathUnderPointer(host);
      s.setHoverPath(path);
      host.setCursor(path ? 'pointer' : 'default');
      return true;
    }

    // pick === 'profile'
    s.setHoverPath(null);
    const region = loopUnderPointer(host.raycaster, host.loops);
    if (region) {
      host.hoverFace?.(null);
      useSelectionStore.getState().hoverRegion(region.loop.key);
      host.setCursor('pointer');
      return true;
    }
    useSelectionStore.getState().hoverRegion(null);
    const solidHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const faceHit = solidHits.find((h) => solidFaceUserData(h.object.userData) && isHitPlanarFace(h, host)) ?? null;
    if (faceHit) {
      const ud = faceHit.object.userData as { pickToken?: string; faceName?: string };
      host.hoverFace?.(ud.pickToken || ud.faceName || null);
      host.setCursor('pointer');
      return true;
    }
    host.hoverFace?.(null);
    host.setCursor('default');
    return true;
  },

  pointerDown: (_event: ToolPointer, host: ToolGestureHost) => {
    const s = useSweepStore.getState();
    if (!s.active) return false;

    if (s.pick === 'path') {
      const path = pickPipePathUnderPointer(host);
      if (path) {
        s.setPath(path);
      }
      return true;
    }

    // pick === 'profile'
    const region = loopUnderPointer(host.raycaster, host.loops);
    if (region) {
      host.hoverFace?.(null);
      useSelectionStore.getState().hoverRegion(null);
      useSelectionStore.getState().clickRegion(region.loop.key, false);
      const frame = region.loop.placement
        ? {
            origin: [...region.loop.placement.origin] as Vec3,
            x: [...region.loop.placement.x] as Vec3,
            y: [...region.loop.placement.y] as Vec3,
            normal: [...region.loop.placement.normal] as Vec3,
          }
        : datumSweepFrame(region.loop.plane);
      s.setProfile({
        kind: 'sketch',
        sketchId: region.loop.sketchId,
        loopKey: region.loop.key,
        frame,
        uv: region.loop.uv,
        holes: region.loop.holes,
        label: 'Sketch Profile',
      });
      return true;
    }

    const solidHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const faceHit = solidHits.find((h) => solidFaceUserData(h.object.userData) && isHitPlanarFace(h, host)) ?? null;
    if (faceHit) {
      const picked = faceFromHit(faceHit);
      if (picked) {
        const outline = outlineOnFace(faceHit, picked.origin, picked.normal);
        if (outline && outline.length > 0 && outline[0].length >= 3) {
          const ref = faceTopoRef(host, picked.bodyId, picked.faceName);
          const built = placementOnFace(picked.origin, picked.normal).placement;
          host.hoverFace?.(null);
          s.setProfile({
            kind: 'face',
            bodyId: picked.bodyId,
            faceName: picked.faceName,
            ...(ref ? { faceRef: ref } : {}),
            frame: {
              origin: [...built.origin] as Vec3,
              x: [...built.x] as Vec3,
              y: [...built.y] as Vec3,
              normal: [...built.normal] as Vec3,
            },
            uv: outline[0],
            holes: outline.slice(1),
            label: 'Planar Face',
          });
          return true;
        }
      }
    }

    return true;
  },
};
