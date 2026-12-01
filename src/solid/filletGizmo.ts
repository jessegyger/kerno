/**
 * Fillet arrow framing. The command module does not own mesh math.
 * Outer angle: arrow points inward at the corner. Inner angle: arrow points into the cavity.
 */
import * as THREE from 'three';
import { TessellatedEdgeWire, TessellatedSolid } from '../kernel/adapter';
import { FilletEdgeRef, topoEdgeRef } from './fillet';

export interface FilletGizmoFrame {
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  air: THREE.Vector3;
  convex: boolean;
}

export function edgeWireMidpoint(points: Float32Array): THREE.Vector3 {
  if (points.length < 6) {
    if (points.length >= 3) return new THREE.Vector3(points[0], points[1], points[2]);
    return new THREE.Vector3();
  }
  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i + 5 < points.length; i += 3) {
    const len = Math.hypot(
      points[i + 3] - points[i],
      points[i + 4] - points[i + 1],
      points[i + 5] - points[i + 2],
    );
    segLens.push(len);
    totalLen += len;
  }
  if (totalLen < 1e-9) return new THREE.Vector3(points[0], points[1], points[2]);
  let at = totalLen * 0.5;
  for (let i = 0, s = 0; i + 5 < points.length; i += 3, s++) {
    const seg = segLens[s];
    if (at <= seg || s === segLens.length - 1) {
      const t = seg > 1e-12 ? Math.min(1, at / seg) : 0;
      return new THREE.Vector3(
        points[i] + (points[i + 3] - points[i]) * t,
        points[i + 1] + (points[i + 4] - points[i + 1]) * t,
        points[i + 2] + (points[i + 5] - points[i + 2]) * t,
      );
    }
    at -= seg;
  }
  const last = points.length - 3;
  return new THREE.Vector3(points[last], points[last + 1], points[last + 2]);
}

export function projectPointToEdgeWire(p: THREE.Vector3, points: Float32Array): THREE.Vector3 {
  if (points.length < 6) return edgeWireMidpoint(points);
  let best = new THREE.Vector3(points[0], points[1], points[2]);
  let bestDistSq = Infinity;
  for (let i = 0; i + 5 < points.length; i += 3) {
    const a = new THREE.Vector3(points[i], points[i + 1], points[i + 2]);
    const b = new THREE.Vector3(points[i + 3], points[i + 4], points[i + 5]);
    const ab = b.clone().sub(a);
    const abLenSq = ab.lengthSq();
    const t = abLenSq > 1e-12 ? Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / abLenSq)) : 0;
    const proj = a.clone().addScaledVector(ab, t);
    const dSq = proj.distanceToSquared(p);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = proj;
    }
  }
  return best;
}

export function polylineMidpointAndTangent(pts: readonly THREE.Vector3[]): {
  point: THREE.Vector3;
  tangent: THREE.Vector3;
} {
  if (pts.length === 0) return { point: new THREE.Vector3(), tangent: new THREE.Vector3(1, 0, 0) };
  if (pts.length === 1) return { point: pts[0].clone(), tangent: new THREE.Vector3(1, 0, 0) };
  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i + 1 < pts.length; i += 1) {
    const len = pts[i].distanceTo(pts[i + 1]);
    segLens.push(len);
    totalLen += len;
  }
  if (totalLen < 1e-9) {
    return { point: pts[0].clone(), tangent: new THREE.Vector3(1, 0, 0) };
  }
  let at = totalLen * 0.5;
  for (let i = 0; i < segLens.length; i += 1) {
    const seg = segLens[i];
    if (at <= seg || i === segLens.length - 1) {
      const t = seg > 1e-12 ? Math.min(1, at / seg) : 0;
      const point = pts[i].clone().lerp(pts[i + 1], t);
      const tangent = pts[i + 1].clone().sub(pts[i]);
      if (tangent.lengthSq() > 1e-12) tangent.normalize();
      else tangent.set(1, 0, 0);
      return { point, tangent };
    }
    at -= seg;
  }
  const n = pts.length;
  const tangent = pts[n - 1].clone().sub(pts[n - 2]);
  return {
    point: pts[n - 1].clone(),
    tangent: tangent.lengthSq() > 1e-12 ? tangent.normalize() : new THREE.Vector3(1, 0, 0),
  };
}

export function edgeTangentNear(points: Float32Array, target: THREE.Vector3): THREE.Vector3 {
  if (points.length < 6) return new THREE.Vector3(1, 0, 0);
  let bestDistSq = Infinity;
  let bestDir = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i + 5 < points.length; i += 3) {
    const a = new THREE.Vector3(points[i], points[i + 1], points[i + 2]);
    const b = new THREE.Vector3(points[i + 3], points[i + 4], points[i + 5]);
    const ab = b.clone().sub(a);
    const lenSq = ab.lengthSq();
    if (lenSq < 1e-10) continue;
    const t = Math.max(0, Math.min(1, target.clone().sub(a).dot(ab) / lenSq));
    const proj = a.addScaledVector(ab, t);
    const dSq = proj.distanceToSquared(target);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestDir = ab.divideScalar(Math.sqrt(lenSq));
    }
  }
  return bestDir;
}

export function pointToTriDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = apx - v * abx, dy = apy - v * aby, dz = apz - v * abz;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = apx - w * acx, dy = apy - w * acy, dz = apz - w * acz;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = bpx - w * (cx - bx), dy = bpy - w * (cy - by), dz = bpz - w * (cz - bz);
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = apx - abx * v - acx * w;
  const dy = apy - aby * v - acy * w;
  const dz = apz - abz * v - acz * w;
  return dx * dx + dy * dy + dz * dz;
}

function distSq3(pos: Float32Array, offset: number, target: THREE.Vector3): number {
  const dx = pos[offset] - target.x;
  const dy = pos[offset + 1] - target.y;
  const dz = pos[offset + 2] - target.z;
  return dx * dx + dy * dy + dz * dz;
}

export function faceDistSqToPoint(
  face: TessellatedSolid['faces'][number],
  target: THREE.Vector3,
): number {
  const pos = face.positions;
  const idx = face.indices;
  let bestD = Infinity;
  if (idx.length >= 3) {
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const ia = idx[t] * 3;
      const ib = idx[t + 1] * 3;
      const ic = idx[t + 2] * 3;
      const d = pointToTriDistSq(
        target.x, target.y, target.z,
        pos[ia], pos[ia + 1], pos[ia + 2],
        pos[ib], pos[ib + 1], pos[ib + 2],
        pos[ic], pos[ic + 1], pos[ic + 2],
      );
      if (d < bestD) bestD = d;
    }
    return bestD;
  }
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const d = distSq3(pos, i, target);
    if (d < bestD) bestD = d;
  }
  return bestD;
}

export function faceNormalNear(
  face: TessellatedSolid['faces'][number],
  target: THREE.Vector3,
): THREE.Vector3 {
  const pos = face.positions;
  const nrm = face.normals;
  const idx = face.indices;
  if (pos.length < 3 || nrm.length < 3) return new THREE.Vector3(0, 0, 1);
  if (idx.length >= 3) {
    let bestD = Infinity;
    let bestT = 0;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const ia = idx[t] * 3;
      const ib = idx[t + 1] * 3;
      const ic = idx[t + 2] * 3;
      const d = pointToTriDistSq(
        target.x, target.y, target.z,
        pos[ia], pos[ia + 1], pos[ia + 2],
        pos[ib], pos[ib + 1], pos[ib + 2],
        pos[ic], pos[ic + 1], pos[ic + 2],
      );
      if (d < bestD) {
        bestD = d;
        bestT = t;
      }
    }
    const ia = idx[bestT] * 3;
    const ib = idx[bestT + 1] * 3;
    const ic = idx[bestT + 2] * 3;
    const da = distSq3(pos, ia, target);
    const db = distSq3(pos, ib, target);
    const dc = distSq3(pos, ic, target);
    const bestIdx = da <= db && da <= dc ? ia : db <= dc ? ib : ic;
    const nIdx = bestIdx + 2 < nrm.length ? bestIdx : 0;
    const n = new THREE.Vector3(nrm[nIdx], nrm[nIdx + 1], nrm[nIdx + 2]);
    if (n.lengthSq() > 1e-10) return n.normalize();
  }
  let bestD = Infinity;
  let bestIdx = 0;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const d = distSq3(pos, i, target);
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  const nIdx = bestIdx + 2 < nrm.length ? bestIdx : 0;
  const n = new THREE.Vector3(nrm[nIdx], nrm[nIdx + 1], nrm[nIdx + 2]);
  return n.lengthSq() > 1e-10 ? n.normalize() : new THREE.Vector3(0, 0, 1);
}

export function localAwayDir(
  face: TessellatedSolid['faces'][number],
  origin: THREE.Vector3,
): THREE.Vector3 | null {
  const pos = face.positions;
  const idx = face.indices;
  const sum = new THREE.Vector3();
  let weight = 0;
  const v = new THREE.Vector3();

  if (idx.length >= 3) {
    let minTriD = Infinity;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const ia = idx[t] * 3;
      const ib = idx[t + 1] * 3;
      const ic = idx[t + 2] * 3;
      const d = pointToTriDistSq(
        origin.x, origin.y, origin.z,
        pos[ia], pos[ia + 1], pos[ia + 2],
        pos[ib], pos[ib + 1], pos[ib + 2],
        pos[ic], pos[ic + 1], pos[ic + 2],
      );
      if (d < minTriD) minTriD = d;
    }
    const thresh = Math.max(0.05 * 0.05, minTriD + 0.05);
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const ia = idx[t] * 3;
      const ib = idx[t + 1] * 3;
      const ic = idx[t + 2] * 3;
      const d = pointToTriDistSq(
        origin.x, origin.y, origin.z,
        pos[ia], pos[ia + 1], pos[ia + 2],
        pos[ib], pos[ib + 1], pos[ib + 2],
        pos[ic], pos[ic + 1], pos[ic + 2],
      );
      if (d > thresh) continue;
      v.set(
        (pos[ia] + pos[ib] + pos[ic]) / 3 - origin.x,
        (pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3 - origin.y,
        (pos[ia + 2] + pos[ib + 2] + pos[ic + 2]) / 3 - origin.z,
      );
      const len = v.length();
      if (len > 1e-4) {
        sum.addScaledVector(v, 1 / len);
        weight += 1;
      }
    }
  }
  if (weight === 0) {
    for (let i = 0; i + 2 < pos.length; i += 3) {
      v.set(pos[i] - origin.x, pos[i + 1] - origin.y, pos[i + 2] - origin.z);
      const len = v.length();
      if (len > 1e-3) {
        sum.addScaledVector(v, 1 / Math.max(len, 0.25));
        weight += 1;
      }
    }
  }
  return sum.lengthSq() > 1e-8 ? sum.normalize() : null;
}

/**
 * Finds the two adjacent faces meeting along an edge at `sample` (which must be an interior
 * point along the edge rather than a shared corner vertex). Rejects end-cap faces whose normal
 * runs parallel to `edgeTangent` so short boolean-cut edges still resolve accurately.
 */
export function adjacentEdgeFaces(
  edgeName: string,
  solid: TessellatedSolid,
  sample: THREE.Vector3,
  edgeTangent?: THREE.Vector3 | null,
  canonicalSort = false,
): {
  faceA: TessellatedSolid['faces'][number] | null;
  faceB: TessellatedSolid['faces'][number] | null;
} {
  const closestNamed = (name: string): TessellatedSolid['faces'][number] | null => {
    let best: TessellatedSolid['faces'][number] | null = null;
    let bestD = Infinity;
    for (const f of solid.faces) {
      if (f.faceName !== name || f.positions.length < 3 || f.normals.length < 3) continue;
      const d = faceDistSqToPoint(f, sample);
      if (d < bestD) {
        bestD = d;
        best = f;
      }
    }
    return best;
  };

  let faceA: TessellatedSolid['faces'][number] | null = null;
  let faceB: TessellatedSolid['faces'][number] | null = null;
  const match = edgeName.match(/^E\{([^|]+)\s*\|\s*([^}~]+)/);
  if (match) {
    const nameA = match[1].trim();
    const nameB = match[2].trim();
    if (canonicalSort && nameA > nameB) {
      faceA = closestNamed(nameB);
      faceB = closestNamed(nameA);
    } else {
      faceA = closestNamed(nameA);
      faceB = closestNamed(nameB);
    }
  }
  if (faceA && faceB) return { faceA, faceB };

  const gatherCandidates = (maxDistSq: number, rejectCaps: boolean) => {
    const list: {
      face: TessellatedSolid['faces'][number];
      distSq: number;
      normal: THREE.Vector3;
    }[] = [];
    for (const face of solid.faces) {
      if (face.positions.length < 3 || face.normals.length < 3) continue;
      const distSq = faceDistSqToPoint(face, sample);
      if (distSq >= maxDistSq) continue;
      const normal = faceNormalNear(face, sample);
      if (rejectCaps && edgeTangent && Math.abs(normal.dot(edgeTangent)) >= 0.98) continue;
      list.push({ face, distSq, normal });
    }
    list.sort((a, b) => a.distSq - b.distSq);
    return list;
  };

  let candidates = gatherCandidates(0.25, true);
  if (candidates.length < 2) candidates = gatherCandidates(1.0, true);
  if (candidates.length < 2) candidates = gatherCandidates(1.0, false);

  if (!faceA && candidates.length > 0) faceA = candidates[0].face;
  if (!faceB && faceA) {
    const nA = faceNormalNear(faceA, sample);
    const other = candidates.find((c) => c.face !== faceA && c.normal.dot(nA) < 0.95);
    if (other) faceB = other.face;
  }
  if (canonicalSort && faceA && faceB && !match) {
    const n0 = faceA.faceName ?? '';
    const n1 = faceB.faceName ?? '';
    if (n0 > n1) return { faceA: faceB, faceB: faceA };
  }
  return { faceA, faceB };
}

export function edgeConvexity(
  origin: THREE.Vector3,
  nA: THREE.Vector3,
  nB: THREE.Vector3,
  faceA: TessellatedSolid['faces'][number],
  faceB: TessellatedSolid['faces'][number],
  solid: TessellatedSolid,
): boolean {
  const air = nA.clone().add(nB);
  if (air.lengthSq() < 1e-6) return true;
  air.normalize();

  const toA = localAwayDir(faceA, origin);
  const toB = localAwayDir(faceB, origin);
  if (toA && toB) {
    const chord = toA.add(toB);
    if (chord.lengthSq() > 1e-6) {
      return chord.dot(air) < 0;
    }
  }
  const toCenter = solidCentroid(solid).sub(origin);
  return toCenter.lengthSq() > 0 ? air.dot(toCenter) < 0 : true;
}

/**
 * Computes origin, exterior air bisector, convex/concave status, and arrow direction.
 */
export function filletGizmoFrame(
  edgeWire: TessellatedEdgeWire,
  solid: TessellatedSolid,
  anchor?: THREE.Vector3 | null,
): FilletGizmoFrame | null {
  const origin = anchor ? projectPointToEdgeWire(anchor, edgeWire.points) : edgeWireMidpoint(edgeWire.points);
  const tangent = edgeTangentNear(edgeWire.points, origin);

  const { faceA, faceB } = adjacentEdgeFaces(edgeWire.edgeName, solid, origin, tangent);
  let normalA: THREE.Vector3 | null = faceA ? faceNormalNear(faceA, origin) : null;
  let normalB: THREE.Vector3 | null = faceB ? faceNormalNear(faceB, origin) : null;

  if (!normalA) normalA = new THREE.Vector3(0, 0, 1);
  if (!normalB) normalB = new THREE.Vector3(normalA.y, normalA.z, normalA.x);

  let air = normalA.clone().add(normalB);
  if (air.lengthSq() < 1e-4) {
    air = new THREE.Vector3(-normalA.y, normalA.x, normalA.z);
    if (air.lengthSq() < 1e-4) air.set(0, 1, 0);
  }
  air.normalize();

  let convex = true;
  if (faceA && faceB) {
    convex = edgeConvexity(origin, normalA, normalB, faceA, faceB, solid);
  } else {
    const bodyCenter = solidCentroid(solid);
    const toCenter = bodyCenter.sub(origin);
    convex = air.dot(toCenter) < 0;
  }

  // Outer angle: arrow points INWARD at corner (-air)
  // Inner angle: arrow points AWAY into cavity (+air)
  const direction = convex ? air.clone().negate() : air.clone();

  return { origin, direction, air, convex };
}

function solidCentroid(solid: TessellatedSolid): THREE.Vector3 {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let total = 0;
  for (const face of solid.faces) {
    for (let i = 0; i + 2 < face.positions.length; i += 3) {
      sx += face.positions[i];
      sy += face.positions[i + 1];
      sz += face.positions[i + 2];
      total += 1;
    }
  }
  if (total === 0) return new THREE.Vector3();
  return new THREE.Vector3(sx / total, sy / total, sz / total);
}

/**
 * Detects tangent-continuous chain of edges starting from a seed edge.
 * Propagates along adjacent edges meeting at shared endpoints until a hard corner
 * (non-tangent vertex where angle > ~25° or dot < 0.90) is encountered.
 */
export function expandTangentChain(
  seedEdge: TessellatedEdgeWire,
  allEdges: TessellatedEdgeWire[],
  toleranceMm = 0.1,
  minDot = 0.90,
): TessellatedEdgeWire[] {
  if (allEdges.length <= 1) return [seedEdge];

  interface EdgeEndpoints {
    wire: TessellatedEdgeWire;
    p0: THREE.Vector3;
    p1: THREE.Vector3;
    t0: THREE.Vector3; // Unit direction leaving p0 along edge
    t1: THREE.Vector3; // Unit direction entering p1 along edge
  }

  function getEndpoints(wire: TessellatedEdgeWire): EdgeEndpoints | null {
    const pts = wire.points;
    if (pts.length < 6) return null;
    const p0 = new THREE.Vector3(pts[0], pts[1], pts[2]);
    const p1 = new THREE.Vector3(pts[pts.length - 3], pts[pts.length - 2], pts[pts.length - 1]);

    // Find first distinct point from p0
    let t0: THREE.Vector3 | null = null;
    for (let i = 3; i + 2 < pts.length; i += 3) {
      const v = new THREE.Vector3(pts[i] - p0.x, pts[i + 1] - p0.y, pts[i + 2] - p0.z);
      if (v.lengthSq() > 1e-8) {
        t0 = v.normalize();
        break;
      }
    }

    // Find last distinct point from p1
    let t1: THREE.Vector3 | null = null;
    for (let i = pts.length - 6; i >= 0; i -= 3) {
      const v = new THREE.Vector3(p1.x - pts[i], p1.y - pts[i + 1], p1.z - pts[i + 2]);
      if (v.lengthSq() > 1e-8) {
        t1 = v.normalize();
        break;
      }
    }

    if (!t0 || !t1) return null;
    return { wire, p0, p1, t0, t1 };
  }

  const edgeMap = new Map<string, EdgeEndpoints>();
  for (const e of allEdges) {
    const info = getEndpoints(e);
    if (info) edgeMap.set(e.edgeName, info);
  }

  const seedInfo = edgeMap.get(seedEdge.edgeName);
  if (!seedInfo) return [seedEdge];

  const visited = new Set<string>([seedEdge.edgeName]);
  const result: TessellatedEdgeWire[] = [seedEdge];
  const queue: EdgeEndpoints[] = [seedInfo];

  while (queue.length > 0) {
    const current = queue.shift()!;

    for (const other of edgeMap.values()) {
      if (visited.has(other.wire.edgeName)) continue;

      let isTangent = false;

      // Check current.p1 meeting other.p0
      if (current.p1.distanceTo(other.p0) <= toleranceMm) {
        if (current.t1.dot(other.t0) >= minDot) isTangent = true;
      }
      // Check current.p1 meeting other.p1
      else if (current.p1.distanceTo(other.p1) <= toleranceMm) {
        if (current.t1.dot(other.t1) <= -minDot) isTangent = true;
      }
      // Check current.p0 meeting other.p0
      else if (current.p0.distanceTo(other.p0) <= toleranceMm) {
        if (current.t0.dot(other.t0) <= -minDot) isTangent = true;
      }
      // Check current.p0 meeting other.p1
      else if (current.p0.distanceTo(other.p1) <= toleranceMm) {
        if (other.t1.dot(current.t0) >= minDot) isTangent = true;
      }

      if (isTangent) {
        visited.add(other.wire.edgeName);
        result.push(other.wire);
        queue.push(other);
      }
    }
  }

  return result;
}

/**
 * The tangent run a fillet rounds, seed first.
 * Pressing F on a selected edge and picking that edge inside the tool use this same run.
 */
export function filletChainRefs(
  bodyId: string,
  seedName: string,
  solid: Pick<TessellatedSolid, 'edges' | 'nameTable'>,
): FilletEdgeRef[] {
  const wire = solid.edges.find((item) => item.edgeName === seedName);
  const names = wire ? expandTangentChain(wire, solid.edges).map((item) => item.edgeName) : [seedName];
  const refs: FilletEdgeRef[] = [];
  for (const name of names) {
    const signature = solid.nameTable.edges.get(name)?.signature;
    if (!signature) continue;
    refs.push(topoEdgeRef(bodyId, name, signature));
  }
  return refs;
}
