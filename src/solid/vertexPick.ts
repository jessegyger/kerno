import * as THREE from 'three';
import type { TessellatedSolid } from '../kernel/adapter';
import { faceNormalNear } from './filletGizmo';
import type { VertexTargetRef } from './fillet';

export interface SolidCornerVertex extends VertexTargetRef {
  key: string;
  edgeCount: number;
}

export type BodyVisibilityMap = Record<string, { visible?: boolean } | undefined>;

export interface PickSolidCornerVertexOptions {
  bodies?: BodyVisibilityMap;
  clipPlanes?: readonly THREE.Plane[];
}

export function isSolidBodyVisible(bodyId: string, bodies?: BodyVisibilityMap): boolean {
  if (!bodies) return true;
  if (bodies[bodyId]?.visible === false) return false;
  const hash = bodyId.indexOf('#');
  if (hash > 0 && bodies[bodyId.slice(0, hash)]?.visible === false) return false;
  return true;
}

export function filterVisibleSolids(
  solids: readonly TessellatedSolid[],
  bodies?: BodyVisibilityMap,
): TessellatedSolid[] {
  if (!bodies) return [...solids];
  return solids.filter((s) => isSolidBodyVisible(s.bodyId, bodies));
}

function quantKey(body: string, x: number, y: number, z: number): string {
  return `${body}:${Math.round(x * 100)}:${Math.round(y * 100)}:${Math.round(z * 100)}`;
}

function compareDirCanonical(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const ax = Math.round(a[0] * 100);
  const bx = Math.round(b[0] * 100);
  if (ax !== bx) return bx - ax;
  const ay = Math.round(a[1] * 100);
  const by = Math.round(b[1] * 100);
  if (ay !== by) return by - ay;
  const az = Math.round(a[2] * 100);
  const bz = Math.round(b[2] * 100);
  return bz - az;
}

/**
 * Extract all 3D solid corner vertices where 3 or more sharp edges meet, along with
 * each corner's tip/cavity axis, whether it is an inner (concave) corner, and its
 * canonically sorted outgoing edge directions.
 */
export function extractSolidCornerVertices(solids: readonly TessellatedSolid[]): SolidCornerVertex[] {
  const out: SolidCornerVertex[] = [];

  for (const solid of solids) {
    const buckets = new Map<
      string,
      {
        sumX: number;
        sumY: number;
        sumZ: number;
        count: number;
        edgeNames: Set<string>;
        edgeEntries: Map<string, { dir: [number, number, number]; length: number }>;
      }
    >();

    const addEndpoint = (
      x: number,
      y: number,
      z: number,
      dx: number,
      dy: number,
      dz: number,
      edgeLen: number,
      edgeName: string,
    ) => {
      const key = quantKey(solid.bodyId, x, y, z);
      let b = buckets.get(key);
      if (!b) {
        b = { sumX: 0, sumY: 0, sumZ: 0, count: 0, edgeNames: new Set(), edgeEntries: new Map() };
        buckets.set(key, b);
      }
      b.sumX += x;
      b.sumY += y;
      b.sumZ += z;
      b.count += 1;
      b.edgeNames.add(edgeName);
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-5 && !b.edgeEntries.has(edgeName)) {
        b.edgeEntries.set(edgeName, { dir: [dx / len, dy / len, dz / len], length: edgeLen });
      }
    };

    for (const edge of solid.edges) {
      if (edge.isSeam || edge.splitsCoplanar || edge.points.length < 6) continue;
      const pts = edge.points;
      const x0 = pts[0]!;
      const y0 = pts[1]!;
      const z0 = pts[2]!;
      const last = pts.length - 3;
      const x1 = pts[last]!;
      const y1 = pts[last + 1]!;
      const z1 = pts[last + 2]!;
      // Skip closed circular loops (no corner endpoints)
      const chordLen = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
      if (chordLen < 1e-2) continue;
      const nx0 = pts[3]!;
      const ny0 = pts[4]!;
      const nz0 = pts[5]!;
      const px1 = pts[last - 3]!;
      const py1 = pts[last - 2]!;
      const pz1 = pts[last - 1]!;
      addEndpoint(x0, y0, z0, nx0 - x0, ny0 - y0, nz0 - z0, chordLen, edge.edgeName);
      addEndpoint(x1, y1, z1, px1 - x1, py1 - y1, pz1 - z1, chordLen, edge.edgeName);
    }

    for (const [key, b] of buckets) {
      if (b.edgeNames.size < 3) continue;
      const pt = new THREE.Vector3(b.sumX / b.count, b.sumY / b.count, b.sumZ / b.count);
      const sumN = new THREE.Vector3();
      let faceHits = 0;
      for (const face of solid.faces) {
        const pos = face.positions;
        let near = false;
        for (let i = 0; i + 2 < pos.length; i += 3) {
          const dx = pos[i]! - pt.x;
          const dy = pos[i + 1]! - pt.y;
          const dz = pos[i + 2]! - pt.z;
          if (dx * dx + dy * dy + dz * dz < 0.25) {
            near = true;
            break;
          }
        }
        if (!near) continue;
        const n = faceNormalNear(face, pt);
        if (n) {
          sumN.add(n);
          faceHits += 1;
        }
      }
      if (faceHits < 3 || sumN.lengthSq() < 1e-5) continue;
      sumN.normalize();
      const entries = [...b.edgeEntries.values()];
      entries.sort((a, c) => compareDirCanonical(a.dir, c.dir));
      const dirs = entries.map((e) => e.dir);
      const lengths = entries.map((e) => e.length);
      const allPos = dirs.length >= 3 && dirs.every((d) => d[0] * sumN.x + d[1] * sumN.y + d[2] * sumN.z > 1e-3);
      const allNeg = dirs.length >= 3 && dirs.every((d) => d[0] * sumN.x + d[1] * sumN.y + d[2] * sumN.z < -1e-3);
      // Only include clean convex (outer) or concave (inner) 3D corners
      if (!allPos && !allNeg) continue;
      out.push({
        key,
        body: solid.bodyId,
        point: [pt.x, pt.y, pt.z],
        tipAxis: [sumN.x, sumN.y, sumN.z],
        concave: allPos,
        edgeDirs: dirs,
        edgeLengths: lengths,
        edgeCount: b.edgeNames.size,
      });
    }
  }

  return out;
}

/**
 * Pick the nearest visible 3D solid corner vertex within `maxPx` screen pixels of the pointer.
 */
export function pickSolidCornerVertex(
  clientX: number,
  clientY: number,
  viewportRect: { left: number; top: number; width: number; height: number },
  camera: THREE.Camera,
  raycaster: THREE.Raycaster,
  solidGroup: THREE.Object3D,
  solids: readonly TessellatedSolid[],
  maxPx = 14,
  options?: PickSolidCornerVertexOptions,
): SolidCornerVertex | null {
  if (solids.length === 0 || viewportRect.width <= 0 || viewportRect.height <= 0) return null;
  const visibleSolids = filterVisibleSolids(solids, options?.bodies);
  if (visibleSolids.length === 0) return null;
  const corners = extractSolidCornerVertices(visibleSolids);
  if (corners.length === 0) return null;

  const px = clientX - viewportRect.left;
  const py = clientY - viewportRect.top;
  const maxSq = maxPx * maxPx;
  const proj = new THREE.Vector3();
  const camPos = camera.position;
  const clipPlanes = options?.clipPlanes;
  const isClipped = (p: THREE.Vector3): boolean =>
    Boolean(clipPlanes && clipPlanes.some((plane) => plane.distanceToPoint(p) < -1e-4));

  let best: SolidCornerVertex | null = null;
  let bestScore = Infinity;

  // Check front-most visible, unclipped solid hit distance along cursor ray so back-facing occluded vertices don't win.
  const solidHits = raycaster.intersectObjects(solidGroup.children, true).filter((hit) => {
    if (!hit.object.visible) return false;
    const hitBodyId = (hit.object.userData as { bodyId?: string } | undefined)?.bodyId;
    if (hitBodyId && !isSolidBodyVisible(hitBodyId, options?.bodies)) return false;
    return !isClipped(hit.point);
  });
  const frontHitDist = solidHits.length > 0 ? solidHits[0]!.distance : Infinity;

  for (const c of corners) {
    proj.set(c.point[0], c.point[1], c.point[2]);
    if (isClipped(proj)) continue;
    const distToCam = proj.distanceTo(camPos);
    // Reject vertices clearly behind the front solid surface
    if (distToCam > frontHitDist + 4.0) continue;

    proj.project(camera);
    if (proj.z < -1 || proj.z > 1) continue;
    const sx = ((proj.x + 1) * 0.5) * viewportRect.width;
    const sy = ((1 - proj.y) * 0.5) * viewportRect.height;
    const dSq = (sx - px) * (sx - px) + (sy - py) * (sy - py);
    if (dSq <= maxSq) {
      // Prefer closer in screen space, tie-break by closer to camera
      const score = dSq + distToCam * 1e-4;
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
  }

  return best;
}

export function sameVertexTarget(a: VertexTargetRef, b: VertexTargetRef): boolean {
  return (
    a.body === b.body &&
    Math.hypot(a.point[0] - b.point[0], a.point[1] - b.point[1], a.point[2] - b.point[2]) < 0.05
  );
}

/** Screen-space offset in pixels of the steering ball along the active cut axis from the corner tip. */
export const VERTEX_BALL_STEM_PX = 20;

/** Distinct colors for the 3 differential edge-setback indicators (D1, D2, D3). */
export const VERTEX_EDGE_COLORS = [0xef4444, 0x22c55e, 0x3b82f6] as const;
export const VERTEX_EDGE_HEX = ['#ef4444', '#22c55e', '#3b82f6'] as const;

/**
 * Compute the 3D world position of a selected vertex's steering ball.
 * For convex corners the ball floats outward (+axis, clear of the inward -axis arrow);
 * for concave corners the ball floats inward (-axis, clear of the outward +axis arrow).
 */
export function vertexBallWorldPosition(
  vertex: VertexTargetRef,
  wpp: number,
): THREE.Vector3 {
  const axis = vertex.cutAxis ?? vertex.tipAxis;
  const dir = new THREE.Vector3(axis[0], axis[1], axis[2]);
  if (dir.lengthSq() > 1e-8) dir.normalize();
  const sign = vertex.concave ? -1 : 1;
  return new THREE.Vector3(vertex.point[0], vertex.point[1], vertex.point[2]).addScaledVector(
    dir,
    sign * wpp * VERTEX_BALL_STEM_PX,
  );
}

/**
 * Compute the 3 per-edge setback distances `[d1, d2, d3]` implied by a tilted `cutAxis`
 * at nominal radius/distance `baseDistance`.
 */
export function edgeDistancesFromAxis(
  vertex: VertexTargetRef,
  baseDistance: number,
  cutAxis: readonly [number, number, number] | undefined,
): number[] | undefined {
  const dirs = vertex.edgeDirs;
  if (!dirs || dirs.length !== 3 || !(baseDistance > 1e-4)) return undefined;
  if (!cutAxis) return [baseDistance, baseDistance, baseDistance];

  const nat = new THREE.Vector3(vertex.tipAxis[0], vertex.tipAxis[1], vertex.tipAxis[2]).normalize();
  const e0 = new THREE.Vector3(...dirs[0]!).normalize();
  const e1 = new THREE.Vector3(...dirs[1]!).normalize();
  const e2 = new THREE.Vector3(...dirs[2]!).normalize();

  // Compute default plane depth from equal-setback triangle
  const p0 = e0.clone().multiplyScalar(baseDistance);
  const p1 = e1.clone().multiplyScalar(baseDistance);
  const p2 = e2.clone().multiplyScalar(baseDistance);
  const baseN = p1.clone().sub(p0).cross(p2.clone().sub(p0));
  if (baseN.lengthSq() < 1e-10) return [baseDistance, baseDistance, baseDistance];
  baseN.normalize();
  if (baseN.dot(nat) < 0) baseN.negate();
  const baseDepth = Math.abs(p0.dot(baseN));

  const n = new THREE.Vector3(cutAxis[0], cutAxis[1], cutAxis[2]).normalize();
  if (n.dot(nat) < 0) n.negate();

  const out: number[] = [];
  for (const e of [e0, e1, e2]) {
    const denom = Math.abs(e.dot(n));
    if (denom < 0.12) return undefined;
    out.push(Number((baseDepth / denom).toFixed(2)));
  }
  return out;
}

/**
 * Compute the unit cut plane normal `cutAxis` defined by 3 explicit per-edge setbacks `[d1, d2, d3]`.
 */
export function cutAxisFromEdgeDistances(
  vertex: VertexTargetRef,
  distances: readonly number[],
): [number, number, number] | undefined {
  const dirs = vertex.edgeDirs;
  if (!dirs || dirs.length !== 3 || distances.length !== 3) return undefined;
  if (!distances.every((d) => Number.isFinite(d) && d > 1e-4)) return undefined;
  const nat = new THREE.Vector3(vertex.tipAxis[0], vertex.tipAxis[1], vertex.tipAxis[2]).normalize();
  const p0 = new THREE.Vector3(...dirs[0]!).normalize().multiplyScalar(distances[0]!);
  const p1 = new THREE.Vector3(...dirs[1]!).normalize().multiplyScalar(distances[1]!);
  const p2 = new THREE.Vector3(...dirs[2]!).normalize().multiplyScalar(distances[2]!);
  const n = p1.clone().sub(p0).cross(p2.clone().sub(p0));
  if (n.lengthSq() < 1e-10) return undefined;
  n.normalize();
  if (n.dot(nat) < 0) n.negate();
  return [n.x, n.y, n.z];
}

/**
 * Resolve the active 3 per-edge setback distances `[d0, d1, d2]` for a 3-edge corner vertex,
 * falling back to `[baseDistance, baseDistance, baseDistance]` when in Equal mode.
 */
export function activeVertexEdgeDistances(
  vertex: VertexTargetRef,
  baseDistance: number,
): [number, number, number] | null {
  if (!vertex.edgeDirs || vertex.edgeDirs.length !== 3) return null;
  if (vertex.edgeDistances && vertex.edgeDistances.length === 3 && vertex.edgeDistances.every((d) => d > 0)) {
    return [vertex.edgeDistances[0]!, vertex.edgeDistances[1]!, vertex.edgeDistances[2]!];
  }
  if (baseDistance > 1e-4) {
    return [baseDistance, baseDistance, baseDistance];
  }
  return null;
}

/**
 * Hit-test the 3 color-coded edge setback dots (`D1`, `D2`, `D3`) of selected 3-edge vertices.
 */
export function pickSelectedVertexEdgeDot(
  clientX: number,
  clientY: number,
  viewportRect: { left: number; top: number; width: number; height: number },
  camera: THREE.Camera,
  vertices: readonly VertexTargetRef[],
  baseDistance: number,
  maxPx = 12,
): { vertexIndex: number; edgeIndex: number; vertex: VertexTargetRef; distances: [number, number, number] } | null {
  if (vertices.length === 0 || viewportRect.width <= 0 || viewportRect.height <= 0) return null;
  const px = clientX - viewportRect.left;
  const py = clientY - viewportRect.top;
  const maxSq = maxPx * maxPx;
  let best: { vertexIndex: number; edgeIndex: number; vertex: VertexTargetRef; distances: [number, number, number] } | null = null;
  let bestD = Infinity;
  const pt = new THREE.Vector3();

  for (let vi = 0; vi < vertices.length; vi += 1) {
    const v = vertices[vi]!;
    const dists = activeVertexEdgeDistances(v, baseDistance);
    if (!dists || !v.edgeDirs) continue;
    for (let ei = 0; ei < 3; ei += 1) {
      const dir = v.edgeDirs[ei]!;
      const d = dists[ei]!;
      pt.set(
        v.point[0] + dir[0] * d,
        v.point[1] + dir[1] * d,
        v.point[2] + dir[2] * d,
      ).project(camera);
      if (pt.z < -1 || pt.z > 1) continue;
      const sx = ((pt.x + 1) * 0.5) * viewportRect.width;
      const sy = ((1 - pt.y) * 0.5) * viewportRect.height;
      const dSq = (sx - px) * (sx - px) + (sy - py) * (sy - py);
      if (dSq <= maxSq && dSq < bestD) {
        bestD = dSq;
        best = { vertexIndex: vi, edgeIndex: ei, vertex: v, distances: dists };
      }
    }
  }
  return best;
}

/**
 * Hit-test the steering balls of currently selected vertices in screen space.
 */
export function pickSelectedVertexBall(
  clientX: number,
  clientY: number,
  viewportRect: { left: number; top: number; width: number; height: number },
  camera: THREE.Camera,
  vertices: readonly VertexTargetRef[],
  wppAt: (pos: THREE.Vector3) => number,
  maxPx = 14,
): { index: number; vertex: VertexTargetRef } | null {
  if (vertices.length === 0 || viewportRect.width <= 0 || viewportRect.height <= 0) return null;
  const px = clientX - viewportRect.left;
  const py = clientY - viewportRect.top;
  const maxSq = maxPx * maxPx;
  let best: { index: number; vertex: VertexTargetRef } | null = null;
  let bestD = Infinity;
  for (let i = 0; i < vertices.length; i += 1) {
    const v = vertices[i]!;
    const origin = new THREE.Vector3(v.point[0], v.point[1], v.point[2]);
    const ballPos = vertexBallWorldPosition(v, wppAt(origin));
    const proj = ballPos.clone().project(camera);
    if (proj.z < -1 || proj.z > 1) continue;
    const sx = ((proj.x + 1) * 0.5) * viewportRect.width;
    const sy = ((1 - proj.y) * 0.5) * viewportRect.height;
    const dSq = (sx - px) * (sx - px) + (sy - py) * (sy - py);
    if (dSq <= maxSq && dSq < bestD) {
      bestD = dSq;
      best = { index: i, vertex: v };
    }
  }
  return best;
}

/**
 * Steer a vertex's cut axis from a 2D screen drag delta `(dx, dy)` relative to the camera.
 * Clamps tilt to `maxAngleRad` (~48°) from the natural `tipAxis`, and magnetically snaps back
 * to `undefined` (exact symmetrical default) when steered within `3°` of `tipAxis`.
 */
export function steerVertexCutAxis(
  tipAxis: readonly [number, number, number],
  baseAxis: readonly [number, number, number],
  dx: number,
  dy: number,
  camera: THREE.Camera,
  maxAngleRad = (48 * Math.PI) / 180,
  concave = false,
): [number, number, number] | undefined {
  const nat = new THREE.Vector3(tipAxis[0], tipAxis[1], tipAxis[2]).normalize();
  const base = new THREE.Vector3(baseAxis[0], baseAxis[1], baseAxis[2]).normalize();
  const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
  const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();

  // Keep the ball tracking directly with the cursor (for concave corners the ball sits on -axis).
  const dirSign = concave ? -1 : 1;
  const sensitivity = 0.008 * dirSign;
  const next = base
    .clone()
    .addScaledVector(camRight, dx * sensitivity)
    .addScaledVector(camUp, -dy * sensitivity)
    .normalize();

  // Clamp angle relative to natural tipAxis
  const dot = Math.max(-1, Math.min(1, next.dot(nat)));
  const angle = Math.acos(dot);
  if (angle < (3 * Math.PI) / 180) {
    return undefined; // Magnetic snap to exact symmetrical default
  }
  if (angle > maxAngleRad) {
    const tangent = next.clone().addScaledVector(nat, -dot);
    if (tangent.lengthSq() > 1e-8) {
      tangent.normalize();
      next
        .copy(nat)
        .multiplyScalar(Math.cos(maxAngleRad))
        .addScaledVector(tangent, Math.sin(maxAngleRad))
        .normalize();
    } else {
      return undefined;
    }
  }
  return [next.x, next.y, next.z];
}
