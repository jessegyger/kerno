import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { fitArc } from '../sketch/arc';
import { curvesOnPlane, faceEdgesOnPlane, wireEdgesOnPlane, type UvSeg } from '../sketch/hostEdges';
import { lineUv, sketchById } from '../sketch/model';
import { snapSketchUv, type ArcSeg, type Seg, type SnapKind, type Uv } from '../sketch/snaps';
import { sketchShownAtPlayhead } from '../sketch/visibility';
import { fromPlaneUv, worldUnitsPerPixel } from '../viewport/planes';
import type { PrimitivePlane, Vec3 } from './sphere';

interface CachedPlaneSnaps {
  key: string;
  ends: Uv[];
  mids: Uv[];
  segments: Seg[];
  arcs: ArcSeg[];
}

export interface PrimitiveSnapIndicator {
  kind: SnapKind;
  point: Vec3;
}

let cachedSnaps: CachedPlaneSnaps | null = null;
let currentSnapIndicator: PrimitiveSnapIndicator | null = null;

export function getPrimitiveSnapIndicator(): PrimitiveSnapIndicator | null {
  return currentSnapIndicator;
}

export function clearPrimitiveSnapIndicator(): void {
  currentSnapIndicator = null;
}

function planeCacheKey(plane: PrimitivePlane, generation: number, docFeatures: unknown, bodyVisKey: string): string {
  const o = plane.origin;
  const x = plane.x;
  const y = plane.y;
  const n = plane.normal;
  return [
    generation,
    bodyVisKey,
    o[0].toFixed(4), o[1].toFixed(4), o[2].toFixed(4),
    x[0].toFixed(4), x[1].toFixed(4), x[2].toFixed(4),
    y[0].toFixed(4), y[1].toFixed(4), y[2].toFixed(4),
    n[0].toFixed(4), n[1].toFixed(4), n[2].toFixed(4),
    Array.isArray(docFeatures) ? docFeatures.length : 0,
  ].join('|');
}

function projectToPlaneUv(
  pt: THREE.Vector3,
  origin: THREE.Vector3,
  xAxis: THREE.Vector3,
  yAxis: THREE.Vector3,
  normal: THREE.Vector3,
  tol = 0.25,
): Uv | null {
  const d = pt.clone().sub(origin);
  if (Math.abs(d.dot(normal)) > tol) return null;
  return [d.dot(xAxis), d.dot(yAxis)];
}

function collectPlaneSnaps(plane: PrimitivePlane): CachedPlaneSnaps {
  const doc = useDocumentStore.getState().document;
  const kernel = useKernelStore.getState();
  const solids = kernel.solids;
  const bodyVisKey = solids
    .map((s) => `${s.bodyId}:${doc.bodies[s.bodyId]?.visible === false ? 0 : 1}`)
    .join('|');
  const key = planeCacheKey(plane, kernel.generation, doc.features, bodyVisKey);

  if (cachedSnaps && cachedSnaps.key === key) {
    return cachedSnaps;
  }

  const origin = new THREE.Vector3(...plane.origin);
  const xAxis = new THREE.Vector3(...plane.x).normalize();
  const yAxis = new THREE.Vector3(...plane.y).normalize();
  const normal = new THREE.Vector3(...plane.normal).normalize();

  const ends: Uv[] = [[0, 0]];
  const mids: Uv[] = [];
  const segments: Seg[] = [];
  const arcs: ArcSeg[] = [];

  // 1. Solid edges & arc/circle centers lying on the placement plane
  const planeFrame = {
    origin: [origin.x, origin.y, origin.z] as [number, number, number],
    x: [xAxis.x, xAxis.y, xAxis.z] as [number, number, number],
    y: [yAxis.x, yAxis.y, yAxis.z] as [number, number, number],
    normal: [normal.x, normal.y, normal.z] as [number, number, number],
  };
  const uvSegs: UvSeg[] = [];
  for (const solid of solids) {
    const body = doc.bodies[solid.bodyId];
    if (body && body.visible === false) continue;
    if (solid.edges.length > 0) {
      uvSegs.push(...wireEdgesOnPlane(solid.edges, planeFrame));
    } else {
      for (const face of solid.faces) {
        uvSegs.push(...faceEdgesOnPlane(face.positions, face.indices, planeFrame));
      }
    }
  }

  const curves = curvesOnPlane(uvSegs);
  for (const seg of curves.lines) {
    ends.push(seg.a, seg.b);
    mids.push([(seg.a[0] + seg.b[0]) * 0.5, (seg.a[1] + seg.b[1]) * 0.5]);
    segments.push({ a: seg.a, b: seg.b, host: true });
  }
  for (const arc of curves.arcs) {
    ends.push(arc.center);
    if (!arc.closed) {
      ends.push(arc.a, arc.b);
      mids.push(arc.mid);
    }
    arcs.push({
      center: arc.center,
      radius: arc.radius,
      a: arc.a,
      b: arc.b,
      mid: arc.mid,
      closed: arc.closed,
      host: true,
    });
  }

  // 2. Coplanar visible sketch geometry (lines, midpoints, circles, arcs, points, splines)
  const ctx = parameterContext(doc);
  for (let index = 0; index < doc.features.length; index += 1) {
    const feature = doc.features[index];
    if (!feature || feature.type !== 'sketch' || feature.suppressed) continue;
    if (!sketchShownAtPlayhead(doc, index)) continue;
    const sk = sketchById(doc, feature.id);
    if (!sk) continue;

    // Quick coplanarity check using sketch origin & normal
    const skOrigin = fromPlaneUv([0, 0], sk.plane, sk.placement);
    const skX = fromPlaneUv([1, 0], sk.plane, sk.placement).sub(skOrigin).normalize();
    const skY = fromPlaneUv([0, 1], sk.plane, sk.placement).sub(skOrigin).normalize();
    const skN = new THREE.Vector3().crossVectors(skX, skY).normalize();
    if (Math.abs(skN.dot(normal)) < 0.995) continue;
    if (Math.abs(skOrigin.clone().sub(origin).dot(normal)) > 0.25) continue;

    const toUv = (uv: [number, number]): Uv | null => {
      const w = fromPlaneUv(uv, sk.plane, sk.placement);
      return projectToPlaneUv(w, origin, xAxis, yAxis, normal);
    };

    for (const line of sk.lines) {
      const p1Id = `${line.id}_p1`;
      const p2Id = `${line.id}_p2`;
      let aUv: [number, number] | null = null;
      let bUv: [number, number] | null = null;
      if (sk.solved[p1Id]?.length >= 2 && sk.solved[p2Id]?.length >= 2) {
        aUv = [sk.solved[p1Id][0], sk.solved[p1Id][1]];
        bUv = [sk.solved[p2Id][0], sk.solved[p2Id][1]];
      } else {
        try {
          const uv = lineUv(line, ctx);
          aUv = uv.start;
          bUv = uv.end;
        } catch {
          continue;
        }
      }
      const a = toUv(aUv);
      const b = toUv(bUv);
      if (!a || !b) continue;
      ends.push(a, b);
      mids.push([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]);
      segments.push({ a, b });
    }

    for (const circle of sk.circles) {
      const cId = `${circle.id}_c`;
      const cUv: [number, number] =
        sk.solved[cId]?.length >= 2 ? [sk.solved[cId][0], sk.solved[cId][1]] : circle.center;
      const r =
        sk.solved[circle.id]?.[2] ??
        (() => {
          try {
            return lengthMm(circle.radius, ctx);
          } catch {
            return 0;
          }
        })();
      if (!(r > 1e-6)) continue;
      const c = toUv(cUv);
      const rim = toUv([cUv[0] + r, cUv[1]]);
      const mid = toUv([cUv[0] - r, cUv[1]]);
      if (!c || !rim || !mid) continue;
      ends.push(c);
      arcs.push({ center: c, radius: r, a: rim, b: rim, mid, closed: true });
    }

    for (const arc of sk.arcs) {
      const p1Id = `${arc.id}_p1`;
      const p2Id = `${arc.id}_p2`;
      const aUv: [number, number] =
        sk.solved[p1Id]?.length >= 2 ? [sk.solved[p1Id][0], sk.solved[p1Id][1]] : arc.start;
      const bUv: [number, number] =
        sk.solved[p2Id]?.length >= 2 ? [sk.solved[p2Id][0], sk.solved[p2Id][1]] : arc.end;
      const fitted = fitArc(aUv, bUv, arc.mid);
      if (!fitted) continue;
      const a = toUv(aUv);
      const b = toUv(bUv);
      const mid = toUv(arc.mid);
      const c = toUv(fitted.center);
      if (!a || !b || !mid || !c) continue;
      ends.push(a, b, c);
      mids.push(mid);
      arcs.push({ center: c, radius: fitted.radius, a, b, mid });
    }

    for (const sp of sk.splines) {
      for (const pt of sp.points) {
        const uv = toUv(pt);
        if (uv) ends.push(uv);
      }
    }

    for (const ent of Object.values(sk.entities)) {
      if (ent.kind !== 'point' || ent.ownerId || ent.virtual) continue;
      const pUv: [number, number] =
        sk.solved[ent.id]?.length >= 2 ? [sk.solved[ent.id][0], sk.solved[ent.id][1]] : [ent.x, ent.y];
      const uv = toUv(pUv);
      if (uv) ends.push(uv);
    }
  }

  cachedSnaps = { key, ends, mids, segments, arcs };
  return cachedSnaps;
}

export function snapPrimitivePointOnPlane(
  hit: THREE.Vector3,
  plane: PrimitivePlane,
  camera: THREE.Camera,
  viewHeight: number,
): { point: Vec3; uv: [number, number]; snappedOrigin: boolean; snapKind: SnapKind } {
  const origin = new THREE.Vector3(...plane.origin);
  const xAxis = new THREE.Vector3(...plane.x).normalize();
  const yAxis = new THREE.Vector3(...plane.y).normalize();
  const delta = hit.clone().sub(origin);
  const raw: Uv = [delta.dot(xAxis), delta.dot(yAxis)];

  const distToCam = Math.max(camera.position.distanceTo(hit), 0.5);
  const wpp = worldUnitsPerPixel(camera, viewHeight, distToCam);

  const snaps = collectPlaneSnaps(plane);
  const result = snapSketchUv(
    raw,
    snaps.ends,
    wpp,
    null,
    snaps.mids,
    snaps.segments,
    [],
    snaps.arcs,
    true,
    false,
  );

  let u = result.uv[0];
  let v = result.uv[1];
  if (result.kind === 'free') {
    u = Math.round(u * 100) / 100;
    v = Math.round(v * 100) / 100;
  }

  const world = origin.clone().addScaledVector(xAxis, u).addScaledVector(yAxis, v);
  const point: Vec3 = [world.x, world.y, world.z];
  if (result.kind !== 'free') {
    currentSnapIndicator = { kind: result.kind, point };
  } else {
    currentSnapIndicator = null;
  }
  return {
    point,
    uv: [u, v],
    snappedOrigin: result.kind !== 'free',
    snapKind: result.kind,
  };
}
