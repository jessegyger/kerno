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

function pointToSegmentDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const lenSq = dx * dx + dy * dy + dz * dz;
  if (lenSq < 1e-12) return (px - ax) ** 2 + (py - ay) ** 2 + (pz - az) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / lenSq));
  const qx = ax + dx * t;
  const qy = ay + dy * t;
  const qz = az + dz * t;
  return (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
}

/**
 * Fast, zero-WASM estimate of the clean face-edge setback limit for the selected edges:
 * measures the minimum distance from each selected edge across its two adjacent faces to
 * any non-incident opposing boundary edge on those faces (e.g. an inner neck or opposite wall).
 * Returns `null` if no opposing edge limit is found.
 */
export function estimateEdgeFaceSetbackLimitMm(
  edges: readonly { body: string; name: string }[],
  solids: readonly Pick<TessellatedSolid, 'bodyId' | 'edges'>[],
): number | null {
  if (edges.length === 0) return null;
  let minDist = Infinity;

  const wireEndpoints = (w: TessellatedEdgeWire): [number, number, number, number, number, number] | null => {
    if (w.points.length < 6) return null;
    const n = w.points.length;
    return [w.points[0]!, w.points[1]!, w.points[2]!, w.points[n - 3]!, w.points[n - 2]!, w.points[n - 1]!];
  };
  const sharesEnd = (
    a: [number, number, number, number, number, number],
    b: [number, number, number, number, number, number],
  ): boolean => {
    const tol = 0.08;
    const d = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
      Math.hypot(x1 - x0, y1 - y0, z1 - z0) < tol;
    return (
      d(a[0], a[1], a[2], b[0], b[1], b[2]) ||
      d(a[0], a[1], a[2], b[3], b[4], b[5]) ||
      d(a[3], a[4], a[5], b[0], b[1], b[2]) ||
      d(a[3], a[4], a[5], b[3], b[4], b[5])
    );
  };

  const edgeFaceNames = (edgeName: string): [string, string] | null => {
    const m = edgeName.match(/^E\{(.+?) \| (.+?)\}(?:~.*)?$/);
    return m ? [m[1]!, m[2]!] : null;
  };

  for (const ref of edges) {
    const solid = solids.find((s) => s.bodyId === ref.body);
    if (!solid) continue;
    const wire = solid.edges.find((w) => w.edgeName === ref.name);
    if (!wire || wire.points.length < 6) continue;
    const wireFaces = edgeFaceNames(wire.edgeName);
    if (!wireFaces) continue;
    const selEnds = wireEndpoints(wire);
    if (!selEnds) continue;

    // Sample 3 interior points along the selected edge (25%, 50%, 75%)
    const numPts = Math.floor(wire.points.length / 3);
    const sampleIdxs = [
      Math.max(0, Math.min(numPts - 1, Math.floor((numPts - 1) * 0.25))),
      Math.max(0, Math.min(numPts - 1, Math.floor((numPts - 1) * 0.5))),
      Math.max(0, Math.min(numPts - 1, Math.floor((numPts - 1) * 0.75))),
    ];
    const samples: [number, number, number][] = sampleIdxs.map((idx) => [
      wire.points[idx * 3]!,
      wire.points[idx * 3 + 1]!,
      wire.points[idx * 3 + 2]!,
    ]);

    const adjFaceSet = new Set<string>(wireFaces);
    for (const other of solid.edges) {
      if (other.isSeam || other.edgeName === wire.edgeName || other.points.length < 6) continue;
      const otherFaces = edgeFaceNames(other.edgeName);
      if (!otherFaces || (!adjFaceSet.has(otherFaces[0]) && !adjFaceSet.has(otherFaces[1]))) continue;
      const otherEnds = wireEndpoints(other);
      if (!otherEnds) continue;
      // Ignore adjacent side edges that meet `wire` at its start/end vertices unless `other` is a closed loop.
      const isClosedLoop =
        Math.hypot(otherEnds[3] - otherEnds[0], otherEnds[4] - otherEnds[1], otherEnds[5] - otherEnds[2]) < 0.05;
      if (!isClosedLoop && sharesEnd(selEnds, otherEnds)) continue;

      const op = other.points;
      let edgeMinSq = Infinity;
      for (const [sx, sy, sz] of samples) {
        for (let k = 0; k + 5 < op.length; k += 3) {
          const dSq = pointToSegmentDistSq(
            sx, sy, sz,
            op[k]!, op[k + 1]!, op[k + 2]!,
            op[k + 3]!, op[k + 4]!, op[k + 5]!,
          );
          if (dSq < edgeMinSq) edgeMinSq = dSq;
        }
      }
      const d = Math.sqrt(edgeMinSq);
      if (d > 0.05 && d < minDist) {
        minDist = d;
      }
    }
  }

  if (!Number.isFinite(minDist) || minDist <= 0.05) return null;
  // Account for circular/arc chord tessellation sag (~0.02 mm) so the one-click Fit value
  // stays safely inside the true analytic face width instead of overshooting by 0.01 mm.
  const safe = Math.floor((minDist - 0.025) * 100) / 100;
  return safe > 0.01 ? safe : null;
}

/**
 * Fast, zero-WASM estimate of the per-face setback limits `(limitA, limitB)` for Two-Distance
 * fillets/chamfers. Face A and Face B are ordered alphabetically by topological face name to
 * match `chamferGizmoFrame` and `adapter.ts` (`Dist 1` = Face A, `Dist 2` = Face B when not swapped).
 */
export function estimateTwoDistanceFaceLimitsMm(
  edges: readonly { body: string; name: string }[],
  solids: readonly Pick<TessellatedSolid, 'bodyId' | 'edges'>[],
): { limitA: number | null; limitB: number | null } {
  if (edges.length === 0) return { limitA: null, limitB: null };
  let minDistA = Infinity;
  let minDistB = Infinity;

  const wireEndpoints = (w: TessellatedEdgeWire): [number, number, number, number, number, number] | null => {
    if (w.points.length < 6) return null;
    const n = w.points.length;
    return [w.points[0]!, w.points[1]!, w.points[2]!, w.points[n - 3]!, w.points[n - 2]!, w.points[n - 1]!];
  };
  const sharesEnd = (
    a: [number, number, number, number, number, number],
    b: [number, number, number, number, number, number],
  ): boolean => {
    const tol = 0.08;
    const d = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
      Math.hypot(x1 - x0, y1 - y0, z1 - z0) < tol;
    return (
      d(a[0], a[1], a[2], b[0], b[1], b[2]) ||
      d(a[0], a[1], a[2], b[3], b[4], b[5]) ||
      d(a[3], a[4], a[5], b[0], b[1], b[2]) ||
      d(a[3], a[4], a[5], b[3], b[4], b[5])
    );
  };
  const edgeFaceNames = (edgeName: string): [string, string] | null => {
    const m = edgeName.match(/^E\{(.+?) \| (.+?)\}(?:~.*)?$/);
    return m ? [m[1]!, m[2]!] : null;
  };

  for (const ref of edges) {
    const solid = solids.find((s) => s.bodyId === ref.body);
    if (!solid) continue;
    const wire = solid.edges.find((w) => w.edgeName === ref.name);
    if (!wire || wire.points.length < 6) continue;
    const wireFaces = edgeFaceNames(wire.edgeName);
    if (!wireFaces) continue;
    const selEnds = wireEndpoints(wire);
    if (!selEnds) continue;

    // Alphabetical face order matches chamferGizmoFrame and adapter.ts
    const [faceA, faceB] = wireFaces[0] <= wireFaces[1] ? [wireFaces[0], wireFaces[1]] : [wireFaces[1], wireFaces[0]];

    const numPts = Math.floor(wire.points.length / 3);
    const sampleIdxs = [
      Math.max(0, Math.min(numPts - 1, Math.floor((numPts - 1) * 0.25))),
      Math.max(0, Math.min(numPts - 1, Math.floor((numPts - 1) * 0.5))),
      Math.max(0, Math.min(numPts - 1, Math.floor((numPts - 1) * 0.75))),
    ];
    const samples: [number, number, number][] = sampleIdxs.map((idx) => [
      wire.points[idx * 3]!,
      wire.points[idx * 3 + 1]!,
      wire.points[idx * 3 + 2]!,
    ]);

    for (const other of solid.edges) {
      if (other.isSeam || other.edgeName === wire.edgeName || other.points.length < 6) continue;
      const otherFaces = edgeFaceNames(other.edgeName);
      if (!otherFaces) continue;
      const onA = otherFaces[0] === faceA || otherFaces[1] === faceA;
      const onB = otherFaces[0] === faceB || otherFaces[1] === faceB;
      if (!onA && !onB) continue;

      const otherEnds = wireEndpoints(other);
      if (!otherEnds) continue;
      const isClosedLoop =
        Math.hypot(otherEnds[3] - otherEnds[0], otherEnds[4] - otherEnds[1], otherEnds[5] - otherEnds[2]) < 0.05;
      if (!isClosedLoop && sharesEnd(selEnds, otherEnds)) continue;

      const op = other.points;
      let edgeMinSq = Infinity;
      for (const [sx, sy, sz] of samples) {
        for (let k = 0; k + 5 < op.length; k += 3) {
          const dSq = pointToSegmentDistSq(
            sx, sy, sz,
            op[k]!, op[k + 1]!, op[k + 2]!,
            op[k + 3]!, op[k + 4]!, op[k + 5]!,
          );
          if (dSq < edgeMinSq) edgeMinSq = dSq;
        }
      }
      const d = Math.sqrt(edgeMinSq);
      if (d > 0.05) {
        if (onA && d < minDistA) minDistA = d;
        if (onB && d < minDistB) minDistB = d;
      }
    }
  }

  const finalize = (raw: number): number | null => {
    if (!Number.isFinite(raw) || raw <= 0.05) return null;
    const safe = Math.floor((raw - 0.025) * 100) / 100;
    return safe > 0.01 ? safe : null;
  };
  return { limitA: finalize(minDistA), limitB: finalize(minDistB) };
}

/**
 * Determine whether the selected fillet edges form at least one full 3-edge corner
 * (eligible for Mitre) or 3+-edge corner (eligible for Setback) with no unrounded edge
 * incident to that vertex on the body.
 */
export function filletCornerAvailability(
  edges: readonly FilletEdgeRef[],
  solids: readonly Pick<TessellatedSolid, 'bodyId' | 'edges'>[],
): { canMitre: boolean; canSetback: boolean } {
  if (edges.length < 3) return { canMitre: false, canSetback: false };
  const byBody = new Map<string, Set<string>>();
  for (const e of edges) {
    let set = byBody.get(e.body);
    if (!set) {
      set = new Set<string>();
      byBody.set(e.body, set);
    }
    set.add(e.name);
  }
  let canMitre = false;
  let canSetback = false;
  for (const [bodyId, selectedNames] of byBody) {
    if (selectedNames.size < 3) continue;
    const solid = solids.find((s) => s.bodyId === bodyId);
    if (!solid) continue;
    const clusters: { x: number; y: number; z: number; total: number; selected: number }[] = [];
    const addEnd = (x: number, y: number, z: number, isSelected: boolean) => {
      for (const c of clusters) {
        if (Math.hypot(c.x - x, c.y - y, c.z - z) < 0.05) {
          c.total += 1;
          if (isSelected) c.selected += 1;
          return;
        }
      }
      clusters.push({ x, y, z, total: 1, selected: isSelected ? 1 : 0 });
    };
    for (const wire of solid.edges) {
      if (wire.isSeam || wire.points.length < 6) continue;
      const isSel = selectedNames.has(wire.edgeName);
      const n = wire.points.length;
      const x0 = wire.points[0]!;
      const y0 = wire.points[1]!;
      const z0 = wire.points[2]!;
      const x1 = wire.points[n - 3]!;
      const y1 = wire.points[n - 2]!;
      const z1 = wire.points[n - 1]!;
      if (Math.hypot(x1 - x0, y1 - y0, z1 - z0) < 0.05) continue;
      addEnd(x0, y0, z0, isSel);
      addEnd(x1, y1, z1, isSel);
    }
    for (const c of clusters) {
      if (c.total >= 3 && c.selected === c.total) {
        canSetback = true;
        if (c.total === 3) canMitre = true;
      }
    }
  }
  return { canMitre, canSetback };
}

export interface ConcentricWallPair {
  outIndex: number;
  inIndex: number;
  thickness: number;
  /** True when the inner edge's canonical faceA is opposite the outer edge's faceB (so D1/D2 should be swapped to stay aligned). */
  oppositeCanonicalOrder: boolean;
}

export interface ConcentricWallInfo {
  pairCount: number;
  wallThicknessMm: number | null;
  minWallThicknessMm: number | null;
  maxWallThicknessMm: number | null;
  pairs?: ConcentricWallPair[];
}

/**
 * Detect parallel convex (outer) + concave (inner) straight wall-corner pairs among
 * the selected fillet edges on the same body. Mirrors `computeConcentricEdgeRadii`
 * in `src/kernel/adapter.ts` so the HUD's Uniform Wall toggle appears only when the
 * kernel can pair at least one outer/inner wall corner.
 */
export function detectConcentricWallPairs(
  edges: readonly FilletEdgeRef[],
  solids: readonly TessellatedSolid[],
): ConcentricWallInfo {
  if (edges.length < 2) {
    return { pairCount: 0, wallThicknessMm: null, minWallThicknessMm: null, maxWallThicknessMm: null };
  }
  const byBody = new Map<string, Array<{ ref: FilletEdgeRef; index: number }>>();
  for (let idx = 0; idx < edges.length; idx += 1) {
    const e = edges[idx]!;
    const list = byBody.get(e.body) ?? [];
    list.push({ ref: e, index: idx });
    byBody.set(e.body, list);
  }

  interface WallEdgeInfo {
    index: number;
    name: string;
    convex: boolean;
    p0: THREE.Vector3;
    p1: THREE.Vector3;
    mid: THREE.Vector3;
    dir: THREE.Vector3;
    len: number;
    minProj: number;
    maxProj: number;
    nA: THREE.Vector3;
    nB: THREE.Vector3;
    air: THREE.Vector3;
  }

  const thicknesses: number[] = [];
  const matchedPairs: ConcentricWallPair[] = [];
  for (const [bodyId, group] of byBody) {
    if (group.length < 2) continue;
    const solid = solids.find((s) => s.bodyId === bodyId);
    if (!solid) continue;

    const infos: WallEdgeInfo[] = [];
    for (const { ref, index } of group) {
      const wire = solid.edges.find((w) => w.edgeName === ref.name);
      if (!wire || wire.isSeam || wire.points.length < 6) continue;
      const pts = wire.points;
      const n = pts.length;
      const p0 = new THREE.Vector3(pts[0], pts[1], pts[2]);
      const p1 = new THREE.Vector3(pts[n - 3], pts[n - 2], pts[n - 1]);
      let polyLen = 0;
      for (let i = 0; i + 5 < n; i += 3) {
        polyLen += Math.hypot(pts[i + 3] - pts[i], pts[i + 4] - pts[i + 1], pts[i + 5] - pts[i + 2]);
      }
      const chord = p1.clone().sub(p0);
      const chordLen = chord.length();
      if (chordLen < 0.05 || chordLen < polyLen * 0.995) continue;
      const dir = chord.divideScalar(chordLen);
      const mid = edgeWireMidpoint(pts);
      const { faceA, faceB } = adjacentEdgeFaces(wire.edgeName, solid, mid, dir, true);
      if (!faceA || !faceB) continue;
      const nA = faceNormalNear(faceA, mid);
      const nB = faceNormalNear(faceB, mid);
      if (nA.dot(nB) > 0.95) continue;
      const air = nA.clone().add(nB);
      if (air.lengthSq() < 1e-4) continue;
      air.normalize();
      const convex = edgeConvexity(mid, nA, nB, faceA, faceB, solid);
      const proj0 = p0.dot(dir);
      const proj1 = p1.dot(dir);
      infos.push({
        index,
        name: wire.edgeName,
        convex,
        p0,
        p1,
        mid,
        dir,
        len: chordLen,
        minProj: Math.min(proj0, proj1),
        maxProj: Math.max(proj0, proj1),
        nA,
        nB,
        air,
      });
    }

    const outers = infos.filter((x) => x.convex);
    const inners = infos.filter((x) => !x.convex);
    if (outers.length === 0 || inners.length === 0) continue;

    const candidates: Array<{
      outIndex: number;
      inIndex: number;
      outName: string;
      inName: string;
      perpLen: number;
      thickness: number;
      oppositeCanonicalOrder: boolean;
    }> = [];
    for (const out of outers) {
      for (const inn of inners) {
        if (Math.abs(out.dir.dot(inn.dir)) < 0.99) continue;
        if (out.air.dot(inn.air) > -0.85) continue;
        const inP0 = inn.p0.dot(out.dir);
        const inP1 = inn.p1.dot(out.dir);
        const overlap = Math.min(out.maxProj, Math.max(inP0, inP1)) - Math.max(out.minProj, Math.min(inP0, inP1));
        if (overlap <= 0.25 * Math.min(out.len, inn.len)) continue;
        const d = out.mid.clone().sub(inn.mid);
        const perp = d.clone().addScaledVector(out.dir, -d.dot(out.dir));
        const perpLen = perp.length();
        if (perpLen < 0.05) continue;
        if (perp.dot(out.air) / perpLen < 0.85) continue;
        const tA = perp.dot(out.nA);
        const tB = perp.dot(out.nB);
        if (tA <= 0.05 || tB <= 0.05) continue;
        if (Math.abs(tA - tB) / Math.max(tA, tB) > 0.2) continue;
        // On a matching shell corner, parallel walls have anti-parallel outward normals.
        // If out.nA is anti-parallel to inn.nB (rather than inn.nA), canonical face order is flipped.
        const oppositeCanonicalOrder = out.nA.dot(inn.nB) < out.nA.dot(inn.nA);
        candidates.push({
          outIndex: out.index,
          inIndex: inn.index,
          outName: out.name,
          inName: inn.name,
          perpLen,
          thickness: (tA + tB) * 0.5,
          oppositeCanonicalOrder,
        });
      }
    }
    candidates.sort((a, b) => a.perpLen - b.perpLen);
    const usedOut = new Set<string>();
    const usedIn = new Set<string>();
    for (const c of candidates) {
      if (usedOut.has(c.outName) || usedIn.has(c.inName)) continue;
      usedOut.add(c.outName);
      usedIn.add(c.inName);
      thicknesses.push(c.thickness);
      matchedPairs.push({
        outIndex: c.outIndex,
        inIndex: c.inIndex,
        thickness: c.thickness,
        oppositeCanonicalOrder: c.oppositeCanonicalOrder,
      });
    }
  }

  if (thicknesses.length === 0) {
    return { pairCount: 0, wallThicknessMm: null, minWallThicknessMm: null, maxWallThicknessMm: null, pairs: [] };
  }
  const minT = Math.min(...thicknesses);
  const maxT = Math.max(...thicknesses);
  const avgT = thicknesses.reduce((a, b) => a + b, 0) / thicknesses.length;
  return {
    pairCount: thicknesses.length,
    wallThicknessMm: maxT - minT <= 0.05 ? avgT : null,
    minWallThicknessMm: minT,
    maxWallThicknessMm: maxT,
    pairs: matchedPairs,
  };
}

/**
 * Align Two-Distance chamfer `swapped` flags across paired outer/inner shell wall corners
 * so D1 and D2 point along the same wall sides on both outer and inner edges by default.
 * Non-paired edges are left untouched.
 */
export function alignedWallCornerSwaps(
  edges: readonly FilletEdgeRef[],
  swapped: readonly boolean[],
  solids: readonly TessellatedSolid[],
): boolean[] {
  const next = edges.map((_, i) => Boolean(swapped[i]));
  const info = detectConcentricWallPairs(edges, solids);
  for (const p of info.pairs ?? []) {
    const outSwapped = next[p.outIndex] ?? false;
    next[p.inIndex] = p.oppositeCanonicalOrder ? !outSwapped : outSwapped;
  }
  return next;
}

export function edgeWirePointAtFraction(points: Float32Array, fraction: number): THREE.Vector3 {
  if (points.length < 6) {
    if (points.length >= 3) return new THREE.Vector3(points[0], points[1], points[2]);
    return new THREE.Vector3();
  }
  const clamped = Math.max(0, Math.min(1, fraction));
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
  let at = totalLen * clamped;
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

export function edgeWireMidpoint(points: Float32Array): THREE.Vector3 {
  return edgeWirePointAtFraction(points, 0.5);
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
 * Detects tangent-continuous chain of sharp edges starting from a seed edge.
 * Propagates along adjacent sharp edges whose endpoint tangents align within `minDot`
 * (~14° by default), and stops at hard corners, non-filletable edges, or 3+-sharp-edge
 * T/X-junctions so clicking a straight lip never jumps onto a crossing ring or side wall.
 */
export function expandTangentChain(
  seedEdge: TessellatedEdgeWire,
  allEdges: TessellatedEdgeWire[],
  toleranceMm = 0.1,
  minDot = 0.96,
): TessellatedEdgeWire[] {
  if (allEdges.length <= 1) return [seedEdge];

  const isSharpChainEdge = (w: TessellatedEdgeWire): boolean =>
    w.edgeName === seedEdge.edgeName || (!w.isSeam && !w.isSmooth && !w.isFilletTangent && !w.splitsCoplanar);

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
    if (!isSharpChainEdge(e)) continue;
    const info = getEndpoints(e);
    if (info) edgeMap.set(e.edgeName, info);
  }

  const seedInfo = edgeMap.get(seedEdge.edgeName);
  if (!seedInfo) return [seedEdge];

  const allInfos = [...edgeMap.values()];
  const visited = new Set<string>([seedEdge.edgeName]);
  const result: TessellatedEdgeWire[] = [seedEdge];
  const queue: EdgeEndpoints[] = [seedInfo];

  const tryStepFromEnd = (current: EdgeEndpoints, endPt: THREE.Vector3, outDir: THREE.Vector3): void => {
    // Count sharp edges meeting `endPt` (excluding `current`). If 2+ other sharp edges meet
    // here (a 3+-edge T/X-junction, e.g. a straight lip crossing a cylinder rim), stop the
    // chain rather than branching onto a crossing edge.
    let incidentCount = 0;
    let tangentMatch: EdgeEndpoints | null = null;
    for (const other of allInfos) {
      if (other.wire.edgeName === current.wire.edgeName) continue;
      const hitsP0 = endPt.distanceTo(other.p0) <= toleranceMm;
      const hitsP1 = endPt.distanceTo(other.p1) <= toleranceMm;
      if (!hitsP0 && !hitsP1) continue;
      incidentCount += 1;
      if (incidentCount > 1) return;
      const otherOut = hitsP0 ? other.t0 : other.t1.clone().negate();
      if (outDir.dot(otherOut) >= minDot) {
        tangentMatch = other;
      }
    }
    if (tangentMatch && !visited.has(tangentMatch.wire.edgeName)) {
      visited.add(tangentMatch.wire.edgeName);
      result.push(tangentMatch.wire);
      queue.push(tangentMatch);
    }
  };

  while (queue.length > 0) {
    const current = queue.shift()!;
    tryStepFromEnd(current, current.p1, current.t1);
    tryStepFromEnd(current, current.p0, current.t0.clone().negate());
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
  tangentChain = true,
): FilletEdgeRef[] {
  const wire = solid.edges.find((item) => item.edgeName === seedName);
  const names =
    tangentChain && wire ? expandTangentChain(wire, solid.edges).map((item) => item.edgeName) : [seedName];
  const refs: FilletEdgeRef[] = [];
  for (const name of names) {
    const signature = solid.nameTable.edges.get(name)?.signature;
    if (!signature) continue;
    refs.push(topoEdgeRef(bodyId, name, signature));
  }
  return refs;
}

/** Parse `E{faceA | faceB}` (optional `~disambiguator`) into its two adjacent face names. */
function edgeAdjacentFaceNames(edgeName: string): [string, string] | null {
  if (!edgeName.startsWith('E{')) return null;
  const end = edgeName.indexOf('}');
  if (end < 0) return null;
  const inner = edgeName.slice(2, end);
  const sep = inner.indexOf(' | ');
  if (sep < 0) return null;
  return [inner.slice(0, sep), inner.slice(sep + 3)];
}

function isFilletableWire(w: TessellatedEdgeWire): boolean {
  return !w.isSeam && !w.isSmooth && !w.isFilletTangent && !w.splitsCoplanar;
}

/**
 * Collect all sharp, filletable boundary edges belonging to a picked face.
 * Matches canonical `E{faceA | faceB}` edge names first, with a geometric fallback
 * for imported/unnamed STEP faces whose edges don't encode face names.
 */
export function faceBoundaryEdgeRefs(
  bodyId: string,
  faceName: string,
  solid: Pick<TessellatedSolid, 'faces' | 'edges' | 'nameTable'>,
): FilletEdgeRef[] {
  const matchedNames: string[] = [];
  for (const wire of solid.edges) {
    if (!isFilletableWire(wire)) continue;
    const pair = edgeAdjacentFaceNames(wire.edgeName);
    if (pair && (pair[0] === faceName || pair[1] === faceName)) {
      matchedNames.push(wire.edgeName);
    }
  }

  // Fallback for imported/unnamed STEP faces where edge names don't list adjacent face names
  if (matchedNames.length === 0) {
    const faceMeshes = solid.faces.filter((f) => f.faceName === faceName);
    if (faceMeshes.length > 0) {
      const verts: number[] = [];
      for (const fm of faceMeshes) {
        for (let i = 0; i < fm.positions.length; i += 1) verts.push(fm.positions[i]);
      }
      const nearFace = (x: number, y: number, z: number): boolean => {
        for (let i = 0; i + 2 < verts.length; i += 3) {
          const dx = verts[i] - x;
          const dy = verts[i + 1] - y;
          const dz = verts[i + 2] - z;
          if (dx * dx + dy * dy + dz * dz <= 0.01) return true;
        }
        return false;
      };
      for (const wire of solid.edges) {
        if (!isFilletableWire(wire) || wire.points.length < 6) continue;
        const n = wire.points.length;
        const midIdx = Math.floor(n / 6) * 3;
        if (
          nearFace(wire.points[0], wire.points[1], wire.points[2]) &&
          nearFace(wire.points[n - 3], wire.points[n - 2], wire.points[n - 1]) &&
          nearFace(wire.points[midIdx], wire.points[midIdx + 1], wire.points[midIdx + 2])
        ) {
          matchedNames.push(wire.edgeName);
        }
      }
    }
  }

  const refs: FilletEdgeRef[] = [];
  const seen = new Set<string>();
  for (const name of matchedNames) {
    if (seen.has(name)) continue;
    seen.add(name);
    const signature = solid.nameTable.edges.get(name)?.signature;
    if (!signature) continue;
    refs.push(topoEdgeRef(bodyId, name, signature));
  }
  return refs;
}

/** All sharp, filletable edges of a solid body (e.g. when pressing F with a whole body selected). */
export function bodyEdgeRefs(
  bodyId: string,
  solid: Pick<TessellatedSolid, 'edges' | 'nameTable'>,
): FilletEdgeRef[] {
  const refs: FilletEdgeRef[] = [];
  const seen = new Set<string>();
  for (const wire of solid.edges) {
    if (!isFilletableWire(wire)) continue;
    if (seen.has(wire.edgeName)) continue;
    seen.add(wire.edgeName);
    const signature = solid.nameTable.edges.get(wire.edgeName)?.signature;
    if (!signature) continue;
    refs.push(topoEdgeRef(bodyId, wire.edgeName, signature));
  }
  return refs;
}
