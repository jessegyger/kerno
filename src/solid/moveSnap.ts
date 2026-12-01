import * as THREE from 'three';
import type { SnapKind } from '../sketch/snaps';

export interface MoveSnapSolid {
  bodyId?: string;
  faces: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[];
  edges?: { edgeName?: string; points: Float32Array }[];
}

export interface MoveSnapPoint {
  point: [number, number, number];
  kind: Extract<SnapKind, 'endpoint' | 'midpoint' | 'center'>;
  bodyId: string | null;
  label?: string;
  edge?: Float32Array;
}

export interface MoveBodyBounds {
  bodyId: string;
  min: [number, number, number];
  center: [number, number, number];
  max: [number, number, number];
}

export interface MoveSnapTargets {
  points: MoveSnapPoint[];
  bounds: MoveBodyBounds[];
}

export interface AxisSnapResult {
  delta: number;
  snapped: boolean;
  snapPoint: [number, number, number] | null;
  snapKind: Extract<SnapKind, 'endpoint' | 'midpoint' | 'center'> | null;
  label?: string;
}

export interface PointSnapResult {
  point: [number, number, number];
  kind: Extract<SnapKind, 'endpoint' | 'midpoint' | 'center'> | null;
  bodyId: string | null;
  label?: string;
  snapped: boolean;
  edge?: Float32Array;
}

function dedupePush(
  list: MoveSnapPoint[],
  seen: Map<string, MoveSnapPoint>,
  candidate: MoveSnapPoint,
): void {
  const key = `${candidate.bodyId ?? '_'}|${candidate.kind}|${candidate.point[0].toFixed(2)},${candidate.point[1].toFixed(2)},${candidate.point[2].toFixed(2)}`;
  if (!seen.has(key)) {
    seen.set(key, candidate);
    list.push(candidate);
  }
}

function circumcenter3D(
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
): { center: THREE.Vector3; radius: number } | null {
  const ab = b.clone().sub(a);
  const ac = c.clone().sub(a);
  const cross = new THREE.Vector3().crossVectors(ab, ac);
  const denom = 2 * cross.lengthSq();
  if (denom < 1e-8) return null;
  const term1 = new THREE.Vector3().crossVectors(cross, ab).multiplyScalar(ac.lengthSq());
  const term2 = new THREE.Vector3().crossVectors(ac, cross).multiplyScalar(ab.lengthSq());
  const offset = term1.add(term2).divideScalar(denom);
  const center = a.clone().add(offset);
  return { center, radius: offset.length() };
}

function detectArcOrCircleCenter(pts: Float32Array): [number, number, number] | null {
  const count = Math.floor(pts.length / 3);
  if (count < 5) return null;
  const i0 = 0;
  const i1 = Math.floor(count / 3);
  const i2 = Math.floor((2 * count) / 3);
  if (i1 === i0 || i2 === i1) return null;
  const p0 = new THREE.Vector3(pts[i0 * 3], pts[i0 * 3 + 1], pts[i0 * 3 + 2]);
  const p1 = new THREE.Vector3(pts[i1 * 3], pts[i1 * 3 + 1], pts[i1 * 3 + 2]);
  const p2 = new THREE.Vector3(pts[i2 * 3], pts[i2 * 3 + 1], pts[i2 * 3 + 2]);
  const fit = circumcenter3D(p0, p1, p2);
  if (!fit || fit.radius < 0.05 || fit.radius > 1e5) return null;
  const tol = Math.max(0.02, fit.radius * 0.025);
  const tmp = new THREE.Vector3();
  const sampleStep = Math.max(1, Math.floor(count / 12));
  for (let i = 0; i < count; i += sampleStep) {
    tmp.set(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
    if (Math.abs(tmp.distanceTo(fit.center) - fit.radius) > tol) return null;
  }
  return [fit.center.x, fit.center.y, fit.center.z];
}

export function collectMoveSnapTargets(
  solids: MoveSnapSolid[],
  includeOrigin = true,
): MoveSnapTargets {
  const points: MoveSnapPoint[] = [];
  const bounds: MoveBodyBounds[] = [];
  const seen = new Map<string, MoveSnapPoint>();

  if (includeOrigin) {
    dedupePush(points, seen, {
      point: [0, 0, 0],
      kind: 'center',
      bodyId: null,
      label: 'Origin',
    });
  }

  for (const solid of solids) {
    const bodyId = solid.bodyId ?? null;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (const face of solid.faces) {
      const pos = face.positions;
      if (!pos || pos.length < 3) continue;
      let sx = 0, sy = 0, sz = 0;
      const vertCount = Math.floor(pos.length / 3);
      for (let i = 0; i < vertCount; i += 1) {
        const x = pos[i * 3];
        const y = pos[i * 3 + 1];
        const z = pos[i * 3 + 2];
        sx += x;
        sy += y;
        sz += z;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      if (vertCount > 0) {
        dedupePush(points, seen, {
          point: [sx / vertCount, sy / vertCount, sz / vertCount],
          kind: 'center',
          bodyId,
          label: 'Face Center',
        });
      }
    }

    if (bodyId && Number.isFinite(minX)) {
      bounds.push({
        bodyId,
        min: [minX, minY, minZ],
        center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
        max: [maxX, maxY, maxZ],
      });
    }

    for (const edge of solid.edges ?? []) {
      const pts = edge.points;
      if (!pts || pts.length < 6) continue;
      const last = pts.length - 3;
      const x0 = pts[0], y0 = pts[1], z0 = pts[2];
      const x1 = pts[last], y1 = pts[last + 1], z1 = pts[last + 2];
      const closed = Math.hypot(x1 - x0, y1 - y0, z1 - z0) < 1e-2;
      if (!closed) {
        dedupePush(points, seen, { point: [x0, y0, z0], kind: 'endpoint', bodyId, label: 'Vertex' });
        dedupePush(points, seen, { point: [x1, y1, z1], kind: 'endpoint', bodyId, label: 'Vertex' });
        const midIdx = Math.floor(pts.length / 6) * 3;
        dedupePush(points, seen, {
          point: [
            pts.length === 6 ? (x0 + x1) / 2 : pts[midIdx],
            pts.length === 6 ? (y0 + y1) / 2 : pts[midIdx + 1],
            pts.length === 6 ? (z0 + z1) / 2 : pts[midIdx + 2],
          ],
          kind: 'midpoint',
          bodyId,
          label: 'Midpoint',
          edge: pts,
        });
      }
      const center = detectArcOrCircleCenter(pts);
      if (center) {
        dedupePush(points, seen, { point: center, kind: 'center', bodyId, label: 'Center', edge: pts });
      }
    }
  }

  return { points, bounds };
}

export function pickBestSnapPoint(
  clientX: number,
  clientY: number,
  camera: THREE.Camera,
  rect: { left: number; top: number; width: number; height: number },
  targets: MoveSnapTargets,
  options: {
    snapEnabled: boolean;
    excludeBodyId?: string | null;
    excludeBodyIds?: readonly string[];
    maxPx?: number;
    fallbackPoint?: [number, number, number] | null;
    fallbackBodyId?: string | null;
  },
): PointSnapResult | null {
  const maxPx = options.maxPx ?? 14;
  const excluded = new Set<string>(options.excludeBodyIds ?? []);
  if (options.excludeBodyId) excluded.add(options.excludeBodyId);
  if (options.snapEnabled && rect.width > 0 && rect.height > 0) {
    const tmp = new THREE.Vector3();
    let best: { item: MoveSnapPoint; score: number } | null = null;
    for (const item of targets.points) {
      if (item.bodyId && excluded.has(item.bodyId)) continue;
      tmp.set(item.point[0], item.point[1], item.point[2]).project(camera);
      if (tmp.z < -1 || tmp.z > 1) continue;
      const sx = rect.left + ((tmp.x + 1) / 2) * rect.width;
      const sy = rect.top + ((1 - tmp.y) / 2) * rect.height;
      const px = Math.hypot(clientX - sx, clientY - sy);
      if (px > maxPx) continue;
      const priorityBias = item.kind === 'endpoint' ? 0 : item.kind === 'center' ? 0.8 : 1.8;
      const score = px + priorityBias + Math.max(0, tmp.z + 1) * 0.25;
      if (!best || score < best.score) {
        best = { item, score };
      }
    }
    if (best) {
      return {
        point: best.item.point,
        kind: best.item.kind,
        bodyId: best.item.bodyId,
        label: best.item.label,
        snapped: true,
        ...(best.item.edge ? { edge: best.item.edge } : {}),
      };
    }
  }

  if (options.fallbackPoint) {
    return {
      point: options.fallbackPoint,
      kind: null,
      bodyId: options.fallbackBodyId ?? null,
      snapped: false,
    };
  }
  return null;
}

export function snapAxisTranslation(params: {
  axis: 0 | 1 | 2;
  rawDelta: number;
  pivotOrigin: [number, number, number];
  targets: MoveSnapTargets;
  snapEnabled: boolean;
  worldUnitsPerPixel: number;
  movingBodyId: string | null;
  movingBodyIds?: readonly string[];
  isCopy: boolean;
}): AxisSnapResult {
  const { axis, rawDelta, pivotOrigin, targets, snapEnabled, worldUnitsPerPixel, movingBodyId, movingBodyIds, isCopy } = params;
  const movingSet = new Set<string>(movingBodyIds ?? []);
  if (movingBodyId) movingSet.add(movingBodyId);
  if (!snapEnabled) {
    const rounded = Math.round(rawDelta * 10) / 10;
    return { delta: Object.is(rounded, -0) ? 0 : rounded, snapped: false, snapPoint: null, snapKind: null };
  }

  const snapMm = Math.max(0.5, Math.min(8, worldUnitsPerPixel * 12));
  const rawCoord = pivotOrigin[axis] + rawDelta;

  let bestDist = Infinity;
  let bestDelta = rawDelta;
  let bestPoint: [number, number, number] | null = null;
  let bestKind: Extract<SnapKind, 'endpoint' | 'midpoint' | 'center'> | null = null;
  let bestLabel: string | undefined;

  // 1. Snap back to 0 offset
  if (Math.abs(rawDelta) <= snapMm * 0.75) {
    bestDist = Math.abs(rawDelta);
    bestDelta = 0;
    bestPoint = [pivotOrigin[0], pivotOrigin[1], pivotOrigin[2]];
    bestKind = 'center';
    bestLabel = 'Start';
  }

  // 2. Align with point features on other bodies (or original body if copying) and World Origin
  for (const pt of targets.points) {
    if (!isCopy && pt.bodyId && movingSet.has(pt.bodyId)) continue;
    const dist = Math.abs(rawCoord - pt.point[axis]);
    if (dist <= snapMm && dist + 1e-4 < bestDist) {
      bestDist = dist;
      bestDelta = pt.point[axis] - pivotOrigin[axis];
      bestPoint = pt.point;
      bestKind = pt.kind;
      bestLabel = pt.label;
    }
  }

  // 3. Align with bounding planes (min / center / max) of other bodies
  for (const bound of targets.bounds) {
    if (!isCopy && movingSet.has(bound.bodyId)) continue;
    for (const [edgePoint, edgeLabel] of [
      [bound.min, 'Face'],
      [bound.center, 'Center'],
      [bound.max, 'Face'],
    ] as const) {
      const dist = Math.abs(rawCoord - edgePoint[axis]);
      if (dist <= snapMm && dist + 0.05 < bestDist) {
        bestDist = dist;
        bestDelta = edgePoint[axis] - pivotOrigin[axis];
        const alignPt: [number, number, number] = [pivotOrigin[0], pivotOrigin[1], pivotOrigin[2]];
        alignPt[axis] = edgePoint[axis];
        bestPoint = alignPt;
        bestKind = 'center';
        bestLabel = edgeLabel;
      }
    }
  }

  if (bestDist <= snapMm) {
    const clean = Math.round(bestDelta * 1000) / 1000;
    return {
      delta: Object.is(clean, -0) ? 0 : clean,
      snapped: true,
      snapPoint: bestPoint,
      snapKind: bestKind,
      label: bestLabel,
    };
  }

  const rounded = Math.round(rawDelta * 10) / 10;
  return {
    delta: Object.is(rounded, -0) ? 0 : rounded,
    snapped: false,
    snapPoint: null,
    snapKind: null,
  };
}

export function snapRotationAngle(
  rawDeltaDeg: number,
  snapEnabled: boolean,
): { angleDeg: number; snapped: boolean } {
  if (!snapEnabled) {
    const rounded = Math.round(rawDeltaDeg * 10) / 10;
    return { angleDeg: Object.is(rounded, -0) ? 0 : rounded, snapped: false };
  }
  const nearest90 = Math.round(rawDeltaDeg / 90) * 90;
  if (Math.abs(rawDeltaDeg - nearest90) <= 4) {
    return { angleDeg: Object.is(nearest90, -0) ? 0 : nearest90, snapped: true };
  }
  const nearest45 = Math.round(rawDeltaDeg / 45) * 45;
  if (Math.abs(rawDeltaDeg - nearest45) <= 2.5) {
    return { angleDeg: Object.is(nearest45, -0) ? 0 : nearest45, snapped: true };
  }
  const nearest15 = Math.round(rawDeltaDeg / 15) * 15;
  if (Math.abs(rawDeltaDeg - nearest15) <= 1.5) {
    return { angleDeg: Object.is(nearest15, -0) ? 0 : nearest15, snapped: true };
  }
  const rounded = Math.round(rawDeltaDeg * 10) / 10;
  return { angleDeg: Object.is(rounded, -0) ? 0 : rounded, snapped: false };
}

export type Vec3 = [number, number, number];

export interface FacePlaneInfo {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  origin: Vec3;
  normal: Vec3;
}

export interface EdgeLineInfo {
  bodyId: string;
  edgeName: string;
  a: Vec3;
  b: Vec3;
  mid: Vec3;
  direction: Vec3;
  points: Float32Array;
}

function vSub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vScale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function vDot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vCross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function vNorm(v: Vec3): Vec3 | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-10) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function faceCentroidFromPositions(positions: ArrayLike<number>): Vec3 | null {
  if (!positions || positions.length < 3) return null;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    sx += positions[i];
    sy += positions[i + 1];
    sz += positions[i + 2];
    count += 1;
  }
  if (count === 0) return null;
  return [sx / count, sy / count, sz / count];
}

/**
 * Extract planar origin + outward normal from a face hit or tessellated face mesh.
 */
export function planeFromFaceData(params: {
  bodyId: string;
  faceName?: string;
  pickToken?: string;
  geomType?: string;
  normal: Vec3;
  origin: Vec3;
}): FacePlaneInfo | null {
  if (params.geomType && params.geomType !== 'plane' && params.geomType !== 'surface') return null;
  const n = vNorm(params.normal);
  if (!n) return null;
  return {
    bodyId: params.bodyId,
    faceName: params.faceName ?? '',
    pickToken: params.pickToken,
    origin: [params.origin[0], params.origin[1], params.origin[2]],
    normal: n,
  };
}

/**
 * Translate source planar face flush onto target planar face (parallel faces).
 * Returns world translation [tx, ty, tz] from rest pose.
 */
export function faceMateTranslation(
  source: FacePlaneInfo,
  target: FacePlaneInfo,
): Vec3 | null {
  const align = Math.abs(vDot(source.normal, target.normal));
  if (align < 0.995) return null;
  const gap = vDot(vSub(source.origin, target.origin), target.normal);
  return vScale(target.normal, -gap);
}

/**
 * Translate along an explicit axis direction so `pivot` lands flush onto `target` planar face.
 */
export function axisMateToFaceTranslation(
  pivot: Vec3,
  axisDir: Vec3,
  target: FacePlaneInfo,
): Vec3 | null {
  const dir = vNorm(axisDir);
  if (!dir) return null;
  const denom = vDot(dir, target.normal);
  if (Math.abs(denom) < 0.25) return null;
  const gap = vDot(vSub(pivot, target.origin), target.normal);
  return vScale(dir, -gap / denom);
}

export function edgeInfoFromWire(
  edge: { edgeName: string; points: Float32Array },
  bodyId: string,
): EdgeLineInfo | null {
  const pts = edge.points;
  if (!pts || pts.length < 6) return null;
  const a: Vec3 = [pts[0], pts[1], pts[2]];
  const last = pts.length - 3;
  const b: Vec3 = [pts[last], pts[last + 1], pts[last + 2]];
  const direction = vNorm(vSub(b, a));
  if (!direction) return null;
  const midIdx = Math.floor(pts.length / 6) * 3;
  const mid: Vec3 =
    pts.length === 6
      ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
      : [pts[midIdx], pts[midIdx + 1], pts[midIdx + 2]];
  return { bodyId, edgeName: edge.edgeName, a, b, mid, direction, points: pts };
}

/**
 * Put an edge flush on a planar face: edge direction must be perpendicular to face normal.
 */
export function edgeMateToFaceTranslation(
  edge: EdgeLineInfo,
  target: FacePlaneInfo,
  edgeHit?: Vec3 | null,
): Vec3 | null {
  if (Math.abs(vDot(edge.direction, target.normal)) > 0.05) return null;
  const pt: Vec3 = edgeHit && edgeHit.length === 3 ? [edgeHit[0], edgeHit[1], edgeHit[2]] : edge.mid;
  const gap = vDot(vSub(pt, target.origin), target.normal);
  return vScale(target.normal, -gap);
}

/**
 * Translate so source edge meets target edge (point-to-point if pinned snap, flush line otherwise).
 */
export function edgeMateToEdgeTranslation(
  source: EdgeLineInfo,
  target: EdgeLineInfo,
  sourceHit?: Vec3 | null,
  targetHit?: Vec3 | null,
  sourcePinned = false,
  targetPinned = false,
): Vec3 | null {
  const srcPt: Vec3 = sourceHit && sourceHit.length === 3 ? [sourceHit[0], sourceHit[1], sourceHit[2]] : source.mid;
  const tgtPt: Vec3 = targetHit && targetHit.length === 3 ? [targetHit[0], targetHit[1], targetHit[2]] : target.mid;
  const between = vSub(tgtPt, srcPt);
  if (sourcePinned || targetPinned) return between;

  if (Math.abs(vDot(source.direction, target.direction)) >= 0.995) {
    const dir = target.direction;
    return vSub(between, vScale(dir, vDot(between, dir)));
  }

  const common = vNorm(vCross(source.direction, target.direction));
  if (!common) return between;
  return vScale(common, vDot(between, common));
}

export function cleanNumber(n: number, decimals = 3): number {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(n * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}
