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
    type OrientedEdgeSeg = {
      edgeName: string;
      pts: [number, number, number][];
      startDir: [number, number, number];
      endDir: [number, number, number];
      arcLen: number;
      farKey: string;
      isCurved: boolean;
    };
    const vertexAdjacency = new Map<string, OrientedEdgeSeg[]>();
    const pushAdj = (vKey: string, seg: OrientedEdgeSeg) => {
      let arr = vertexAdjacency.get(vKey);
      if (!arr) {
        arr = [];
        vertexAdjacency.set(vKey, arr);
      }
      arr.push(seg);
    };

    const buckets = new Map<
      string,
      {
        sumX: number;
        sumY: number;
        sumZ: number;
        count: number;
        edgeNames: Set<string>;
        edgeEntries: Map<
          string,
          { dir: [number, number, number]; length: number; seg: OrientedEdgeSeg }
        >;
      }
    >();

    const addEndpoint = (
      x: number,
      y: number,
      z: number,
      seg: OrientedEdgeSeg,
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
      b.edgeNames.add(seg.edgeName);
      if (!b.edgeEntries.has(seg.edgeName)) {
        b.edgeEntries.set(seg.edgeName, { dir: seg.startDir, length: seg.arcLen, seg });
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
      // Compute true polyline arc length (critical for curved arcs / splines)
      let arcLen = 0;
      const fwdPts: [number, number, number][] = [];
      for (let i = 0; i + 2 < pts.length; i += 3) {
        fwdPts.push([pts[i]!, pts[i + 1]!, pts[i + 2]!]);
        if (i + 5 < pts.length) {
          arcLen += Math.hypot(
            pts[i + 3]! - pts[i]!,
            pts[i + 4]! - pts[i + 1]!,
            pts[i + 5]! - pts[i + 2]!,
          );
        }
      }
      if (arcLen < 1e-2) arcLen = chordLen;
      const isCurved = pts.length > 6 && arcLen > chordLen * 1.0005;
      const d0x = pts[3]! - x0;
      const d0y = pts[4]! - y0;
      const d0z = pts[5]! - z0;
      const d0Len = Math.hypot(d0x, d0y, d0z);
      const d1x = x1 - pts[last - 3]!;
      const d1y = y1 - pts[last - 2]!;
      const d1z = z1 - pts[last - 1]!;
      const d1Len = Math.hypot(d1x, d1y, d1z);
      if (d0Len < 1e-5 || d1Len < 1e-5) continue;

      const fwdStartDir: [number, number, number] = [d0x / d0Len, d0y / d0Len, d0z / d0Len];
      const fwdEndDir: [number, number, number] = [d1x / d1Len, d1y / d1Len, d1z / d1Len];
      const revStartDir: [number, number, number] = [-fwdEndDir[0], -fwdEndDir[1], -fwdEndDir[2]];
      const revEndDir: [number, number, number] = [-fwdStartDir[0], -fwdStartDir[1], -fwdStartDir[2]];
      const k0 = quantKey(solid.bodyId, x0, y0, z0);
      const k1 = quantKey(solid.bodyId, x1, y1, z1);
      const revPts = [...fwdPts].reverse();

      const fwdSeg: OrientedEdgeSeg = {
        edgeName: edge.edgeName,
        pts: fwdPts,
        startDir: fwdStartDir,
        endDir: fwdEndDir,
        arcLen,
        farKey: k1,
        isCurved,
      };
      const revSeg: OrientedEdgeSeg = {
        edgeName: edge.edgeName,
        pts: revPts,
        startDir: revStartDir,
        endDir: revEndDir,
        arcLen,
        farKey: k0,
        isCurved,
      };
      pushAdj(k0, fwdSeg);
      pushAdj(k1, revSeg);
      addEndpoint(x0, y0, z0, fwdSeg);
      addEndpoint(x1, y1, z1, revSeg);
    }

    const buildChainedPolyline = (
      startKey: string,
      seg: OrientedEdgeSeg,
    ): [number, number, number][] | null => {
      const chain: [number, number, number][] = [...seg.pts];
      const visited = new Set<string>([startKey, seg.farKey]);
      let currKey = seg.farKey;
      let currEndDir = seg.endDir;
      let chained = false;
      for (let hop = 0; hop < 5; hop += 1) {
        const cands = vertexAdjacency.get(currKey);
        if (!cands) break;
        let best: OrientedEdgeSeg | null = null;
        let bestDot = 0.25; // Match kernel: chain obtuse bends (< ~75° turn), skip 90° box corners
        let secondBestDot = -1;
        for (const cand of cands) {
          if (visited.has(cand.farKey)) continue;
          const dot =
            cand.startDir[0] * currEndDir[0] +
            cand.startDir[1] * currEndDir[1] +
            cand.startDir[2] * currEndDir[2];
          if (dot > bestDot) {
            secondBestDot = bestDot;
            bestDot = dot;
            best = cand;
          } else if (dot > secondBestDot) {
            secondBestDot = dot;
          }
        }
        if (secondBestDot > 0.25 && bestDot - secondBestDot < 0.1) {
          best = null;
        }
        if (!best) break;
        for (let i = 1; i < best.pts.length; i += 1) {
          chain.push(best.pts[i]!);
        }
        visited.add(best.farKey);
        currKey = best.farKey;
        currEndDir = best.endDir;
        chained = true;
      }
      return seg.isCurved || chained ? chain : null;
    };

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
      const polylines = entries.map((e) => buildChainedPolyline(key, e.seg));
      const hasCurved = polylines.some((p) => p !== null);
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
        ...(hasCurved ? { edgePolylines: polylines } : {}),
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

export interface SolidSnapVertex {
  key: string;
  body: string;
  point: [number, number, number];
  edgeCount: number;
}

/**
 * Extract all genuine 3D solid corner vertices for distance/point snapping — including
 * convex outer corners, concave inner cavity corners, mixed/saddle L-bracket inner corners,
 * and 2-edge angled wall corners (filtering out only collinear 180° edge splits).
 */
export function extractSolidSnapVertices(solids: readonly TessellatedSolid[]): SolidSnapVertex[] {
  const out: SolidSnapVertex[] = [];

  for (const solid of solids) {
    const buckets = new Map<
      string,
      {
        sumX: number;
        sumY: number;
        sumZ: number;
        count: number;
        edgeNames: Set<string>;
        dirs: [number, number, number][];
      }
    >();

    const addEnd = (x: number, y: number, z: number, edgeName: string, dir: [number, number, number]) => {
      const key = quantKey(solid.bodyId, x, y, z);
      let b = buckets.get(key);
      if (!b) {
        b = { sumX: 0, sumY: 0, sumZ: 0, count: 0, edgeNames: new Set(), dirs: [] };
        buckets.set(key, b);
      }
      b.sumX += x;
      b.sumY += y;
      b.sumZ += z;
      b.count += 1;
      if (!b.edgeNames.has(edgeName)) {
        b.edgeNames.add(edgeName);
        b.dirs.push(dir);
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
      if (Math.hypot(x1 - x0, y1 - y0, z1 - z0) < 1e-2) continue;

      const d0x = pts[3]! - x0;
      const d0y = pts[4]! - y0;
      const d0z = pts[5]! - z0;
      const d0Len = Math.hypot(d0x, d0y, d0z);
      const d1x = pts[last - 3]! - x1;
      const d1y = pts[last - 2]! - y1;
      const d1z = pts[last - 1]! - z1;
      const d1Len = Math.hypot(d1x, d1y, d1z);
      if (d0Len < 1e-5 || d1Len < 1e-5) continue;

      addEnd(x0, y0, z0, edge.edgeName, [d0x / d0Len, d0y / d0Len, d0z / d0Len]);
      addEnd(x1, y1, z1, edge.edgeName, [d1x / d1Len, d1y / d1Len, d1z / d1Len]);
    }

    for (const [key, b] of buckets) {
      if (b.edgeNames.size < 2) continue;
      // Skip collinear 180° mid-edge splits where only 2 edges meet straight across
      if (b.dirs.length === 2) {
        const a = b.dirs[0]!;
        const c = b.dirs[1]!;
        const dot = a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
        if (dot < -0.995) continue;
      }
      out.push({
        key,
        body: solid.bodyId,
        point: [b.sumX / b.count, b.sumY / b.count, b.sumZ / b.count],
        edgeCount: b.edgeNames.size,
      });
    }
  }

  return out;
}

/**
 * Pick the nearest visible 3D snap vertex (convex, concave, saddle/inner L-corner, or angled corner)
 * within `maxPx` screen pixels of the pointer, using direct camera-to-vertex line-of-sight
 * occlusion so inner corners on angled walls remain pickable while hidden back corners stay rejected.
 */
export function pickSolidSnapVertex(
  clientX: number,
  clientY: number,
  viewportRect: { left: number; top: number; width: number; height: number },
  camera: THREE.Camera,
  solidGroup: THREE.Object3D,
  solids: readonly TessellatedSolid[],
  maxPx = 14,
  options?: PickSolidCornerVertexOptions,
): SolidSnapVertex | null {
  if (solids.length === 0 || viewportRect.width <= 0 || viewportRect.height <= 0) return null;
  const visibleSolids = filterVisibleSolids(solids, options?.bodies);
  if (visibleSolids.length === 0) return null;
  const vertices = extractSolidSnapVertices(visibleSolids);
  if (vertices.length === 0) return null;

  const px = clientX - viewportRect.left;
  const py = clientY - viewportRect.top;
  const maxSq = maxPx * maxPx;
  const proj = new THREE.Vector3();
  const worldPt = new THREE.Vector3();
  const ndc = new THREE.Vector2();
  const clipPlanes = options?.clipPlanes;
  const isClipped = (p: THREE.Vector3): boolean =>
    Boolean(clipPlanes && clipPlanes.some((plane) => plane.distanceToPoint(p) < -1e-4));

  const candidates: { v: SolidSnapVertex; dSq: number; ndcX: number; ndcY: number }[] = [];
  for (const v of vertices) {
    worldPt.set(v.point[0], v.point[1], v.point[2]);
    if (isClipped(worldPt)) continue;
    proj.copy(worldPt).project(camera);
    if (proj.z < -1 || proj.z > 1) continue;
    const sx = ((proj.x + 1) * 0.5) * viewportRect.width;
    const sy = ((1 - proj.y) * 0.5) * viewportRect.height;
    const dSq = (sx - px) * (sx - px) + (sy - py) * (sy - py);
    if (dSq <= maxSq) {
      candidates.push({ v, dSq, ndcX: proj.x, ndcY: proj.y });
    }
  }
  if (candidates.length === 0) return null;

  const directRay = new THREE.Raycaster();
  let best: SolidSnapVertex | null = null;
  let bestScore = Infinity;

  for (const cand of candidates) {
    worldPt.set(cand.v.point[0], cand.v.point[1], cand.v.point[2]);
    ndc.set(cand.ndcX, cand.ndcY);
    directRay.setFromCamera(ndc, camera);
    const vertDist = worldPt.distanceTo(directRay.ray.origin);
    const directHits = directRay.intersectObjects(solidGroup.children, true).filter((hit) => {
      if (!hit.object.visible) return false;
      const hitBodyId = (hit.object.userData as { bodyId?: string } | undefined)?.bodyId;
      if (hitBodyId && !isSolidBodyVisible(hitBodyId, options?.bodies)) return false;
      return !isClipped(hit.point);
    });
    // Reject only when another solid surface clearly blocks line-of-sight strictly in front of the vertex
    if (directHits.length > 0 && directHits[0]!.distance < vertDist - 1.5) continue;

    const score = cand.dSq + vertDist * 1e-4;
    if (score < bestScore) {
      bestScore = score;
      best = cand.v;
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
 * Sample a 3D point at arc-length `distance` along edge `edgeIndex` departing from `vertex.point`.
 * Walks the curved polyline when available so setback handles sit directly on curved arcs/splines
 * instead of floating off along the straight tangent ray.
 */
export function pointAlongVertexEdge(
  vertex: VertexTargetRef,
  edgeIndex: number,
  distance: number,
): [number, number, number] {
  const poly = vertex.edgePolylines?.[edgeIndex];
  if (poly && poly.length >= 2 && distance >= 0) {
    let rem = distance;
    for (let i = 0; i + 1 < poly.length; i += 1) {
      const a = poly[i]!;
      const b = poly[i + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const segLen = Math.hypot(dx, dy, dz);
      if (segLen < 1e-8) continue;
      if (rem <= segLen || i + 2 === poly.length) {
        const t = rem / segLen;
        return [a[0] + dx * t, a[1] + dy * t, a[2] + dz * t];
      }
      rem -= segLen;
    }
  }
  const dir = vertex.edgeDirs?.[edgeIndex];
  if (!dir) return [vertex.point[0], vertex.point[1], vertex.point[2]];
  return [
    vertex.point[0] + dir[0] * distance,
    vertex.point[1] + dir[1] * distance,
    vertex.point[2] + dir[2] * distance,
  ];
}

/**
 * Project a pointer ray onto a curved edge polyline and return the arc-length distance
 * along the polyline to the closest point on any segment.
 */
export function closestArcLengthOnPolyline(
  ray: THREE.Ray,
  polyline: readonly [number, number, number][],
): number | null {
  if (polyline.length < 2) return null;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const ptOnRay = new THREE.Vector3();
  const ptOnSeg = new THREE.Vector3();
  let bestDistSq = Infinity;
  let bestArc: number | null = null;
  let cumArc = 0;
  for (let i = 0; i + 1 < polyline.length; i += 1) {
    const pa = polyline[i]!;
    const pb = polyline[i + 1]!;
    a.set(pa[0], pa[1], pa[2]);
    b.set(pb[0], pb[1], pb[2]);
    const segLen = a.distanceTo(b);
    if (segLen < 1e-8) continue;
    const dSq = ray.distanceSqToSegment(a, b, ptOnRay, ptOnSeg);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestArc = cumArc + a.distanceTo(ptOnSeg);
    }
    cumArc += segLen;
  }
  return bestArc;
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
  const p0 = new THREE.Vector3(...pointAlongVertexEdge(vertex, 0, distances[0]!));
  const p1 = new THREE.Vector3(...pointAlongVertexEdge(vertex, 1, distances[1]!));
  const p2 = new THREE.Vector3(...pointAlongVertexEdge(vertex, 2, distances[2]!));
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
      const d = dists[ei]!;
      const p = pointAlongVertexEdge(v, ei, d);
      pt.set(p[0], p[1], p[2]).project(camera);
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
