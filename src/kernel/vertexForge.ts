import type * as SmlibNS from '@classcad/smlibwasm';
import type { Edge, Face, Part, Vector, Vertex } from '@classcad/smlibwasm';
import { mergeSmoothSplits, type MergeFocusBox } from './mergeCoplanar';

export type VertexFilletStyle = 'dome' | 'smooth';

export interface VertexFrame {
  vertex: Vertex;
  point: Vector;
  tipAxis: Vector;
  concave: boolean;
  faces: Face[];
  normals: Vector[];
  edges: Edge[];
  edgeDirs: Vector[];
}

export interface VertexForgeOptions {
  cutAxis?: readonly [number, number, number];
  edgeDirs?: ReadonlyArray<readonly [number, number, number]>;
  edgeDistances?: readonly number[];
}

function compareDirCanonical(a: Vector, b: Vector): number {
  const ax = Math.round(a.x * 100);
  const bx = Math.round(b.x * 100);
  if (ax !== bx) return bx - ax;
  const ay = Math.round(a.y * 100);
  const by = Math.round(b.y * 100);
  if (ay !== by) return by - ay;
  const az = Math.round(a.z * 100);
  const bz = Math.round(b.z * 100);
  return bz - az;
}

function edgeStartsAt(e: Edge, pt: Vector): boolean {
  return e.start.sub(pt).length <= e.end.sub(pt).length;
}

/** True outward unit tangent of `e` leaving vertex `pt` (works on straight, circular, and spline edges). */
function edgeTangentOutward(e: Edge, pt: Vector): Vector | null {
  try {
    const atStart = edgeStartsAt(e, pt);
    const t = atStart ? e.tangentAt(0) : e.tangentAt(1).neg();
    if (t.length > 1e-6) return t.normalized();
  } catch {
    // Fall back to chord for degenerate edges.
  }
  const other = edgeStartsAt(e, pt) ? e.end : e.start;
  const dir = other.sub(pt);
  return dir.length > 1e-6 ? dir.normalized() : null;
}

/**
 * Walk arc-length `dist` along B-Rep edge `e` starting from vertex `pt`.
 * When `dist` exceeds `e.length` and `part` is provided, chains across obtuse bends
 * (`turn < ~75°`, `dot > 0.25`) onto the continuing perimeter edge instead of shooting
 * straight off into a face interior. Stops at 90°+ corners (e.g. box edges) and extrapolates.
 */
function pointAlongBrepEdge(
  part: Part | undefined,
  e: Edge | undefined,
  pt: Vector,
  dist: number,
  fallbackDir: Vector,
): Vector {
  if (!e) return pt.add(fallbackDir.mul(dist));
  let currEdge: Edge = e;
  let currPt: Vector = pt;
  let rem = dist;
  const visitedPts: Vector[] = [pt];

  for (let hop = 0; hop < 6; hop += 1) {
    try {
      const total = currEdge.length;
      if (!(total > 1e-5)) break;
      const atStart = edgeStartsAt(currEdge, currPt);
      if (rem <= total + 1e-6) {
        const frac = Math.max(0, Math.min(1, rem / total));
        return currEdge.pointAt(atStart ? frac : 1 - frac);
      }
      const farPt = atStart ? currEdge.end : currEdge.start;
      const farTan = (atStart ? currEdge.tangentAt(1) : currEdge.tangentAt(0).neg()).normalized();
      rem -= total;

      // Try to chain onto a unique continuing edge at `farPt` (obtuse bend or tangent continuation).
      // Reject symmetric Y-forks where two outgoing edges have nearly equal forward alignment.
      let nextEdge: Edge | null = null;
      if (part) {
        let bestDot = 0.25; // Require turn < ~75° so 90° box corners don't chain
        let secondBestDot = -1;
        for (const cand of part.edges()) {
          if (cand.length < 1e-4) continue;
          const dStart = cand.start.sub(farPt).length;
          const dEnd = cand.end.sub(farPt).length;
          if (Math.min(dStart, dEnd) > 0.05) continue;
          const candOther = dStart <= dEnd ? cand.end : cand.start;
          // Skip going back along `currEdge` or revisiting an earlier vertex
          if (visitedPts.some((vp) => candOther.sub(vp).length < 0.05)) continue;
          const candDir = edgeTangentOutward(cand, farPt);
          if (!candDir) continue;
          const dot = candDir.dot(farTan);
          if (dot > bestDot) {
            secondBestDot = bestDot;
            bestDot = dot;
            nextEdge = cand;
          } else if (dot > secondBestDot) {
            secondBestDot = dot;
          }
        }
        if (secondBestDot > 0.25 && bestDot - secondBestDot < 0.1) {
          nextEdge = null;
        }
      }
      if (!nextEdge) {
        return farPt.add(farTan.mul(rem));
      }
      visitedPts.push(farPt);
      currEdge = nextEdge;
      currPt = farPt;
    } catch {
      break;
    }
  }
  return pt.add(fallbackDir.mul(dist));
}

function perpBasis(smlib: typeof SmlibNS, normal: Vector): Vector {
  const ref = Math.abs(normal.z) < 0.9 ? new smlib.Vector(0, 0, 1) : new smlib.Vector(1, 0, 0);
  return ref.cross(normal).normalized();
}

/**
 * Resolve the solid vertex closest to `targetPt` and extract its converging faces,
 * outward face normals, outgoing edge directions, and convex tip axis.
 */
export function resolveVertexFrame(
  smlib: typeof SmlibNS,
  part: Part,
  targetPt: readonly [number, number, number],
  maxDist = 1.0,
): VertexFrame | null {
  const target = new smlib.Vector(targetPt[0], targetPt[1], targetPt[2]);
  let bestV: Vertex | null = null;
  let bestDist = maxDist;
  for (const v of part.vertices()) {
    const d = v.point.sub(target).length;
    if (d < bestDist) {
      bestDist = d;
      bestV = v;
    }
  }
  if (!bestV) return null;

  const pt = bestV.point;
  const faces = [...bestV.faces()];
  const edges = [...bestV.edges()];
  if (faces.length < 3 || edges.length < 3) return null;

  const normals: Vector[] = [];
  let sumN = new smlib.Vector(0, 0, 0);
  for (const f of faces) {
    const n = f.normalAt(pt).normalized();
    normals.push(n);
    sumN = sumN.add(n);
  }
  if (sumN.length < 1e-5) return null;
  const tipAxis = sumN.normalized();

  // Verify all converging faces point toward the same side of tipAxis.
  for (const n of normals) {
    if (n.dot(tipAxis) <= 1e-3) return null;
  }

  const edgePairs: Array<{ edge: Edge; dir: Vector }> = [];
  for (const e of edges) {
    const dir = edgeTangentOutward(e, pt);
    if (dir) edgePairs.push({ edge: e, dir });
  }
  if (edgePairs.length < 3) return null;

  const allNeg = edgePairs.every((p) => p.dir.dot(tipAxis) < -1e-3);
  const allPos = edgePairs.every((p) => p.dir.dot(tipAxis) > 1e-3);
  if (!allNeg && !allPos) return null;
  const concave = allPos;

  edgePairs.sort((a, b) => compareDirCanonical(a.dir, b.dir));
  const sortedEdges = edgePairs.map((p) => p.edge);
  const edgeDirs = edgePairs.map((p) => p.dir);

  return { vertex: bestV, point: pt, tipAxis, concave, faces, normals, edges: sortedEdges, edgeDirs };
}

function resolvePerEdgeDistances(
  smlib: typeof SmlibNS,
  frameEdgeDirs: readonly Vector[],
  fallbackDistance: number,
  options?: VertexForgeOptions,
): number[] | null {
  const dists = options?.edgeDistances;
  if (!dists || dists.length !== frameEdgeDirs.length) return null;
  if (!dists.every((d) => Number.isFinite(d) && d > 1e-4)) return null;
  const refDirs = options?.edgeDirs;
  if (!refDirs || refDirs.length !== frameEdgeDirs.length) {
    return [...dists];
  }
  const used = new Set<number>();
  const matched: number[] = [];
  for (const fd of frameEdgeDirs) {
    let bestIdx = -1;
    let bestDot = -Infinity;
    for (let j = 0; j < refDirs.length; j += 1) {
      if (used.has(j)) continue;
      const rd = new smlib.Vector(refDirs[j]![0], refDirs[j]![1], refDirs[j]![2]).normalized();
      const dot = fd.dot(rd);
      if (dot > bestDot) {
        bestDot = dot;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0 && bestDot > 0.8) {
      used.add(bestIdx);
      matched.push(dists[bestIdx]!);
    } else {
      matched.push(fallbackDistance);
    }
  }
  return matched;
}

/**
 * Compute the anchor points Q_i, cut plane Π (cutOrigin, cutNormal),
 * circumcenter Pc, circumradius rc, and tip height above/below Π.
 * Works identically for both convex (outer) and concave (inner) corners.
 */
function computeCornerCutGeometry(
  smlib: typeof SmlibNS,
  part: Part | undefined,
  frame: VertexFrame,
  distance: number,
  options?: VertexForgeOptions,
): {
  cutOrigin: Vector;
  cutNormal: Vector;
  pts: Vector[];
  Pc: Vector;
  rc: number;
  tipHeight: number;
} {
  const { point: V, tipAxis, concave, edgeDirs } = frame;
  const perEdge = resolvePerEdgeDistances(smlib, edgeDirs, distance, options);
  let cutOrigin: Vector;
  let cutNormal: Vector;
  let pts: Vector[];

  if (edgeDirs.length === 3) {
    const d0 = perEdge ? perEdge[0]! : distance;
    const d1 = perEdge ? perEdge[1]! : distance;
    const d2 = perEdge ? perEdge[2]! : distance;
    const p0 = pointAlongBrepEdge(part, frame.edges[0], V, d0, edgeDirs[0]!);
    const p1 = pointAlongBrepEdge(part, frame.edges[1], V, d1, edgeDirs[1]!);
    const p2 = pointAlongBrepEdge(part, frame.edges[2], V, d2, edgeDirs[2]!);
    const rawN = p1.sub(p0).cross(p2.sub(p0));
    if (rawN.length > 1e-6) {
      cutNormal = rawN.normalized();
      if (cutNormal.dot(tipAxis) < 0) cutNormal = cutNormal.neg();
      cutOrigin = p0;
      pts = [p0, p1, p2];
    } else {
      cutNormal = tipAxis;
      cutOrigin = concave ? V.add(tipAxis.mul(distance)) : V.sub(tipAxis.mul(distance));
      pts = edgeDirs.map((d) => {
        const denom = d.dot(cutNormal);
        const t = Math.abs(denom) > 1e-6 ? cutOrigin.sub(V).dot(cutNormal) / denom : distance;
        return V.add(d.mul(t));
      });
    }
  } else {
    cutNormal = tipAxis;
    cutOrigin = concave ? V.add(tipAxis.mul(distance)) : V.sub(tipAxis.mul(distance));
    pts = edgeDirs.map((d) => {
      const denom = d.dot(cutNormal);
      const t = Math.abs(denom) > 1e-6 ? cutOrigin.sub(V).dot(cutNormal) / denom : distance;
      return V.add(d.mul(t));
    });
  }

  // If explicit per-edge distances were NOT supplied, apply custom steered cutAxis if present.
  const customAxis = !perEdge ? options?.cutAxis : undefined;
  if (customAxis) {
    const raw = new smlib.Vector(customAxis[0], customAxis[1], customAxis[2]);
    if (raw.length > 1e-5) {
      let desired = raw.normalized();
      if (desired.dot(tipAxis) < 0) desired = desired.neg();
      const baseNormal = cutNormal;
      const baseDepth = Math.max(
        concave ? cutOrigin.sub(V).dot(baseNormal) : V.sub(cutOrigin).dot(baseNormal),
        distance * 0.2,
      );

      let candidate = desired;
      for (let step = 0; step <= 8; step += 1) {
        const valid =
          candidate.dot(tipAxis) > 0.15 &&
          edgeDirs.every((d) => (concave ? d.dot(candidate) > 0.12 : d.dot(candidate) < -0.12));
        if (valid) break;
        const mix = 1 - (step + 1) / 9;
        candidate = baseNormal.mul(1 - mix).add(desired.mul(mix)).normalized();
      }
      if (edgeDirs.every((d) => (concave ? d.dot(candidate) > 0.1 : d.dot(candidate) < -0.1))) {
        cutNormal = candidate;
        cutOrigin = concave ? V.add(cutNormal.mul(baseDepth)) : V.sub(cutNormal.mul(baseDepth));
        pts = edgeDirs.map((d) => {
          const denom = d.dot(cutNormal);
          const t = cutOrigin.sub(V).dot(cutNormal) / denom;
          return V.add(d.mul(t));
        });
      }
    }
  }

  let Pc: Vector;
  let rc: number;
  if (pts.length === 3) {
    const [A, B, C] = pts as [Vector, Vector, Vector];
    const ab = B.sub(A);
    const ac = C.sub(A);
    const cross = ab.cross(ac);
    const denom = 2 * cross.dot(cross);
    if (denom > 1e-10) {
      const term1 = cross.cross(ab).mul(ac.dot(ac));
      const term2 = ac.cross(cross).mul(ab.dot(ab));
      Pc = A.add(term1.add(term2).mul(1 / denom));
      rc = Pc.sub(A).length;
    } else {
      Pc = A.add(B).add(C).mul(1 / 3);
      rc = Math.max(A.sub(Pc).length, B.sub(Pc).length, C.sub(Pc).length);
    }
  } else {
    Pc = pts.reduce((acc, p) => acc.add(p), new smlib.Vector(0, 0, 0)).mul(1 / pts.length);
    rc = Math.max(...pts.map((p) => p.sub(Pc).length));
  }

  const tipHeight = concave ? cutOrigin.sub(V).dot(cutNormal) : V.sub(cutOrigin).dot(cutNormal);
  return { cutOrigin, cutNormal, pts, Pc, rc, tipHeight };
}

interface BoundaryClipPlane {
  origin: Vector;
  normal: Vector;
  isOuterRim: boolean;
}

/**
 * Trace each converging edge of a concave inner corner to its far capping vertex and collect
 * the planar boundary faces (outer rim faces clipped exact-flush, or opposite pocket walls
 * clipped with a tiny overlap for clean fuse) so a large concave vertex fillet/chamfer never
 * protrudes out of the cutout into empty space.
 */
function collectConcaveBoundaryClipPlanes(
  part: Part,
  frame: VertexFrame,
): BoundaryClipPlane[] {
  const { point: V, faces: cornerFaces, normals: cornerNormals, edges: cornerEdges } = frame;
  const planes: BoundaryClipPlane[] = [];

  const isCornerWall = (f: Face, atPt: Vector, n: Vector): boolean => {
    for (let i = 0; i < cornerFaces.length; i += 1) {
      if (cornerFaces[i]!.equals(f)) return true;
      const wn = cornerNormals[i]!;
      if (Math.abs(n.dot(wn)) > 0.999 && Math.abs(atPt.sub(V).dot(wn)) < 1e-3) {
        return true;
      }
    }
    return false;
  };

  const addPlane = (origin: Vector, normal: Vector, isOuterRim: boolean) => {
    // Corner apex V must strictly lie on the kept side: (V - origin) · normal < 0
    if (V.sub(origin).dot(normal) >= -1e-3) return;
    for (const existing of planes) {
      if (
        existing.normal.dot(normal) > 0.9995 &&
        Math.abs(existing.origin.sub(origin).dot(normal)) < 1e-2
      ) {
        return;
      }
    }
    planes.push({ origin, normal, isOuterRim });
  };

  const partVertices = [...part.vertices()];
  const findVertexAt = (pt: Vector): Vertex | null => {
    let best: Vertex | null = null;
    let bestD = 1e-2;
    for (const v of partVertices) {
      const d = v.point.sub(pt).length;
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best;
  };

  for (const startEdge of cornerEdges) {
    let curEdge: Edge = startEdge;
    let curStart: Vector = V;
    const initialOther =
      curEdge.start.sub(V).length < curEdge.end.sub(V).length ? curEdge.end : curEdge.start;
    const rawDir = initialOther.sub(V);
    if (rawDir.length < 1e-5) continue;
    const dir = rawDir.normalized();

    for (let hop = 0; hop < 8; hop += 1) {
      const verts = [...curEdge.vertices()];
      let farV: Vertex | null = null;
      if (verts.length >= 2) {
        farV =
          verts[0]!.point.sub(curStart).length >= verts[1]!.point.sub(curStart).length
            ? verts[0]!
            : verts[1]!;
      } else {
        const otherPt =
          curEdge.start.sub(curStart).length < curEdge.end.sub(curStart).length
            ? curEdge.end
            : curEdge.start;
        farV = findVertexAt(otherPt);
      }
      if (!farV) break;
      const farPt = farV.point;
      if (farPt.sub(curStart).length < 1e-5) break;

      let foundCap = false;
      for (const f of farV.faces()) {
        let nf: Vector;
        try {
          nf = f.normalAt(farPt).normalized();
        } catch {
          continue;
        }
        if (isCornerWall(f, farPt, nf)) continue;
        const dot = nf.dot(dir);
        if (Math.abs(dot) <= 1e-3) continue;

        if (dot > 0) {
          // Outer rim face: solid is on -nf side, empty air is on +nf side -> clip exact flush (0 mm).
          addPlane(farPt, nf, true);
        } else {
          // Opposite inner pocket wall: cavity is on +nf side, solid wall is on -nf side ->
          // orient clip normal along -nf (+dir side) with 0.05 mm overlap into the wall for clean fuse.
          const clipN = nf.neg();
          addPlane(farPt.add(clipN.mul(0.05)), clipN, false);
        }
        foundCap = true;
      }

      if (foundCap) break;

      // Coplanar split along the wall: continue along the collinear continuation edge if any.
      let nextEdge: Edge | null = null;
      for (const cand of farV.edges()) {
        if (cand.equals(curEdge)) continue;
        const candOther =
          cand.start.sub(farPt).length < cand.end.sub(farPt).length ? cand.end : cand.start;
        const candVec = candOther.sub(farPt);
        if (candVec.length < 1e-5) continue;
        if (candVec.normalized().dot(dir) > 0.999) {
          nextEdge = cand;
          break;
        }
      }
      if (!nextEdge) break;
      curStart = farPt;
      curEdge = nextEdge;
    }
  }

  return planes;
}

/**
 * Build the solid gusset filling a concave inner corner up to plane Π, clipped flush against
 * the cavity's outer rim faces (and opposite pocket walls) so dragging past a short cutout edge
 * never protrudes outside the solid.
 */
function buildConcaveCornerGusset(
  smlib: typeof SmlibNS,
  part: Part,
  frame: VertexFrame,
  cutOrigin: Vector,
  cutNormal: Vector,
  maxExtent: number,
): { gusset: Part; clippedRim: boolean } {
  const { point: V, normals } = frame;
  const clipPlanes = collectConcaveBoundaryClipPlanes(part, frame);
  let maxBound = maxExtent;
  for (const cp of clipPlanes) {
    const d = Math.abs(cp.origin.sub(V).dot(cp.normal));
    if (d > maxBound) maxBound = d;
  }
  const sz = Math.max(maxBound * 4, 20);
  let gusset = smlib.Box(sz, sz, sz).moved(smlib.Pos(V.x, V.y, V.z));
  for (const n of normals) {
    const x = perpBasis(smlib, n);
    // Keep cavity side n · (X - V) >= -0.05 (tiny overlap into solid wall for clean fuse)
    const wallPlane = new smlib.Plane(V.sub(n.mul(0.05)), x, n.neg());
    gusset = gusset.cut(smlib.Box(sz * 2, sz * 2, sz * 2, { align: ['center', 'center', 'min'] }).on(wallPlane));
  }
  const xC = perpBasis(smlib, cutNormal);
  const cutPlane = new smlib.Plane(cutOrigin, xC, cutNormal);
  gusset = gusset.cut(smlib.Box(sz * 2, sz * 2, sz * 2, { align: ['center', 'center', 'min'] }).on(cutPlane));

  let clippedRim = false;
  for (const cp of clipPlanes) {
    const bb = gusset.bbox();
    const maxProj =
      (cp.normal.x >= 0 ? bb.max.x : bb.min.x) * cp.normal.x +
      (cp.normal.y >= 0 ? bb.max.y : bb.min.y) * cp.normal.y +
      (cp.normal.z >= 0 ? bb.max.z : bb.min.z) * cp.normal.z -
      cp.origin.dot(cp.normal);
    if (maxProj <= 1e-4) continue;
    const xB = perpBasis(smlib, cp.normal);
    const boundPlane = new smlib.Plane(cp.origin, xB, cp.normal);
    const cutter = smlib.Box(sz * 2, sz * 2, sz * 2, { align: ['center', 'center', 'min'] }).on(boundPlane);
    try {
      const trimmed = gusset.cut(cutter);
      if (trimmed.faces().length > 0 && trimmed.volume > 1e-6) {
        gusset = trimmed;
        if (cp.isOuterRim) clippedRim = true;
      }
    } catch {
      // Cutter disjoint from gusset — keep current gusset.
    }
  }
  return { gusset, clippedRim };
}

function fuseConcaveGusset(part: Part, gusset: Part, clippedRim: boolean): Part {
  const fused = part.fuse(gusset);
  if (!clippedRim) return fused;
  const bb = gusset.bbox();
  const focus: MergeFocusBox = {
    min: [bb.min.x - 0.5, bb.min.y - 0.5, bb.min.z - 0.5],
    max: [bb.max.x + 0.5, bb.max.y + 0.5, bb.max.z + 0.5],
  };
  return mergeSmoothSplits(fused, focus);
}

/**
 * Build a skin-tight corner clipper wrapping ONLY the selected corner tip above plane Π:
 * - When all converging faces are planar (99% of corners), trims a local box by plane Π and
 *   by every converging face plane (with a tiny 0.05 mm outward skin margin). This creates the
 *   exact tetrahedron/pyramid of ONLY the corner tip — zero overhang into V-notches or nearby
 *   arms, and guaranteed to enclose the apex V with zero floating shards at any tilt angle.
 * - Falls back to a tight local cylinder when a converging face is curved (e.g. cylinder/cone).
 */
/**
 * Build an exact 4-face planar B-Rep tetrahedron directly via `Mesh.toPart()` (zero SMLib booleans!)
 * for a 3-face planar convex corner. Returns `null` if degenerate so callers fall back cleanly.
 */
function buildPlanarCornerTetrahedron(
  smlib: typeof SmlibNS,
  frame: VertexFrame,
  cutOrigin: Vector,
  cutNormal: Vector,
  skinMargin = 0.05,
): Part | null {
  if (frame.faces.length !== 3 || frame.normals.length !== 3 || frame.edgeDirs.length !== 3) {
    return null;
  }
  const [n0, n1, n2] = frame.normals as [Vector, Vector, Vector];
  const c12 = n1.cross(n2);
  const det = n0.dot(c12);
  if (Math.abs(det) < 1e-6) return null;
  const c20 = n2.cross(n0);
  const c01 = n0.cross(n1);
  const shift = c12.add(c20).add(c01).mul(skinMargin / det);
  const vSkin = frame.point.add(shift);

  const qPts: Vector[] = [];
  for (let i = 0; i < 3; i += 1) {
    const dir = frame.edgeDirs[i]!;
    const denom = dir.dot(cutNormal);
    if (Math.abs(denom) < 1e-6) return null;
    const t = cutOrigin.sub(vSkin).dot(cutNormal) / denom;
    if (!(t > 1e-4)) return null;
    qPts.push(vSkin.add(dir.mul(t)));
  }

  let [q0, q1, q2] = qPts as [Vector, Vector, Vector];
  const baseNorm = q1.sub(q0).cross(q2.sub(q0));
  if (baseNorm.length < 1e-6) return null;
  // Orient base triangle (q0, q1, q2) so its outward normal points along -cutNormal (away from vSkin).
  if (baseNorm.dot(cutNormal) > 0) {
    const tmp = q1;
    q1 = q2;
    q2 = tmp;
  }

  const verts = [
    vSkin.x, vSkin.y, vSkin.z,
    q0.x, q0.y, q0.z,
    q1.x, q1.y, q1.z,
    q2.x, q2.y, q2.z,
  ];
  // 0 = vSkin, 1 = q0, 2 = q1, 3 = q2
  const tris = [
    1, 2, 3, // base on plane Π (outward normal = -cutNormal)
    0, 2, 1, // side face (vSkin, q1, q0)
    0, 3, 2, // side face (vSkin, q2, q1)
    0, 1, 3, // side face (vSkin, q0, q2)
  ];
  try {
    const mesh = new smlib.Mesh(verts, tris);
    // `toPart()` already validates closedness and `part.isValid()` (positive volume).
    return mesh.toPart(16);
  } catch {
    // Fall back to box-trimmed clipper.
  }
  return null;
}

function buildLocalCornerClipper(
  smlib: typeof SmlibNS,
  frame: VertexFrame,
  pts: readonly Vector[],
  cutOrigin: Vector,
  Pc: Vector,
  rc: number,
  cutNormal: Vector,
  tipHeight: number,
  minRadialClearance: number,
): Part {
  const { point: V, normals } = frame;
  const xDir = perpBasis(smlib, cutNormal);

  const supportingNormals = normals.filter((n) => pts.every((p) => p.sub(V).dot(n) <= 0.15));
  const allFacesSupportedAtV = normals.length >= 3 && supportingNormals.length === normals.length;

  if (allFacesSupportedAtV) {
    const fastTetra = buildPlanarCornerTetrahedron(smlib, frame, cutOrigin, cutNormal, 0.05);
    if (fastTetra) return fastTetra;
    try {
      const maxEdgeDist = Math.max(0, ...pts.map((p) => p.sub(V).length));
      const sz = Math.max(maxEdgeDist * 2.6 + 2, rc * 4, tipHeight * 4, minRadialClearance * 4, 24);
      let pyr = smlib.Box(sz, sz, sz).moved(smlib.Pos(V.x, V.y, V.z));
      // Trim bottom to plane Π (keep side (X - cutOrigin) · cutNormal >= 0)
      const bottomPlane = new smlib.Plane(cutOrigin, xDir, cutNormal.neg());
      pyr = pyr.cut(
        smlib.Box(sz * 2, sz * 2, sz * 2, { align: ['center', 'center', 'min'] }).on(bottomPlane),
      );
      // Trim each side to the corner's own face plane (+0.05 mm skin outside the solid face)
      for (const n of normals) {
        const fx = perpBasis(smlib, n);
        const facePlane = new smlib.Plane(V.add(n.mul(0.05)), fx, n);
        pyr = pyr.cut(
          smlib.Box(sz * 2, sz * 2, sz * 2, { align: ['center', 'center', 'min'] }).on(facePlane),
        );
      }
      if (pyr.isValid() && pyr.volume > 1e-4) {
        return pyr;
      }
    } catch {
      // Fall back to curved/general corner clipper below.
    }
  }

  const plane = new smlib.Plane(Pc, xDir, cutNormal);
  const cylH = tipHeight * 1.25 + 0.35;
  const vProj = V.sub(cutNormal.mul(tipHeight));
  const vProjDist = vProj.sub(Pc).length;
  const cylR = Math.max(rc, vProjDist, minRadialClearance) * 1.08 + 0.25;
  let cyl: Part = smlib.Cylinder(cylR, cylH, { align: ['center', 'center', 'min'] }).on(plane);
  if (supportingNormals.length > 0) {
    try {
      const trimSz = Math.max(cylR * 4, cylH * 2, 40);
      for (const n of supportingNormals) {
        const fx = perpBasis(smlib, n);
        const facePlane = new smlib.Plane(V.add(n.mul(0.05)), fx, n);
        const trimmed = cyl.cut(
          smlib.Box(trimSz, trimSz, trimSz, { align: ['center', 'center', 'min'] }).on(facePlane),
        );
        if (trimmed.isValid() && trimmed.volume > 1e-4) cyl = trimmed;
      }
    } catch {
      // Keep untrimmed cylinder.
    }
  }
  return cyl;
}

function insetVertexOptions(
  distance: number,
  opts: VertexForgeOptions | undefined,
  eps: number,
): { distance: number; opts: VertexForgeOptions | undefined } {
  if (eps <= 0) return { distance, opts };
  const nextDist = Math.max(1e-3, distance - eps);
  if (!opts?.edgeDistances || opts.edgeDistances.length === 0) {
    return { distance: nextDist, opts };
  }
  return {
    distance: nextDist,
    opts: {
      ...opts,
      edgeDistances: opts.edgeDistances.map((d) => Math.max(1e-3, d - eps)),
    },
  };
}

/**
 * Chamfer a single 3D pointy vertex (3, 4, or N planar faces meeting at a corner)
 * by cutting a localized flat bevel plane off the tip.
 * - For 3 faces: exact equal-setback plane at distance `distance` along all 3 edges.
 * - For 4+ faces: flat bevel perpendicular to the tip axis at inward depth `distance`.
 */
export function applyVertexChamfer(
  smlib: typeof SmlibNS,
  part: Part,
  targetPt: readonly [number, number, number],
  distance: number,
  options?: VertexForgeOptions | readonly [number, number, number],
): Part {
  if (!(distance > 1e-4)) return part;
  const baseOpts: VertexForgeOptions | undefined = Array.isArray(options)
    ? { cutAxis: options as readonly [number, number, number] }
    : (options as VertexForgeOptions | undefined);
  const frame = resolveVertexFrame(smlib, part, targetPt);
  if (!frame) {
    throw new Error('Selected vertex is not a convex or concave corner with 3 or more faces.');
  }

  let lastErr: unknown = null;
  for (const eps of [0, 0.002, 0.01, 0.05]) {
    try {
      const { distance: dTry, opts } = insetVertexOptions(distance, baseOpts, eps);
      const { cutOrigin, cutNormal, pts, Pc, rc, tipHeight } = computeCornerCutGeometry(smlib, part, frame, dTry, opts);
      if (!(tipHeight > 1e-4) || !(rc > 1e-4)) {
        throw new Error('Vertex chamfer distance is invalid for this corner.');
      }
      if (frame.concave) {
        const { gusset, clippedRim } = buildConcaveCornerGusset(
          smlib,
          part,
          frame,
          cutOrigin,
          cutNormal,
          Math.max(dTry, rc, tipHeight),
        );
        const result = fuseConcaveGusset(part, gusset, clippedRim);
        if (!result.isValid() || !(result.volume > 1e-4)) {
          throw new Error('Vertex chamfer distance is too large for this inner corner.');
        }
        return result;
      }
      const clipper = buildLocalCornerClipper(smlib, frame, pts, cutOrigin, Pc, rc, cutNormal, tipHeight, rc);
      const result = part.cut(clipper);
      if (!result.isValid() || !(result.volume > 1e-4)) {
        throw new Error('Vertex chamfer distance is too large for this solid.');
      }
      return result;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Vertex chamfer failed for this corner.');
}

/**
 * Round off a single 3D pointy vertex (outer convex corner) OR fill an inner concave corner
 * (3, 4, or N faces meeting at a point) with radius `radius`.
 */
export function applyVertexFillet(
  smlib: typeof SmlibNS,
  part: Part,
  targetPt: readonly [number, number, number],
  radius: number,
  _style: VertexFilletStyle = 'dome',
  options?: VertexForgeOptions | readonly [number, number, number],
): Part {
  if (!(radius > 1e-4)) return part;
  const baseOpts: VertexForgeOptions | undefined = Array.isArray(options)
    ? { cutAxis: options as readonly [number, number, number] }
    : (options as VertexForgeOptions | undefined);
  const frame = resolveVertexFrame(smlib, part, targetPt);
  if (!frame) {
    throw new Error('Selected vertex is not a convex or concave corner with 3 or more faces.');
  }

  let lastErr: unknown = null;
  for (const eps of [0, 0.002, 0.01, 0.05]) {
    try {
      const { distance: rTry, opts } = insetVertexOptions(radius, baseOpts, eps);
      const { cutOrigin, cutNormal, pts, Pc, rc, tipHeight } = computeCornerCutGeometry(smlib, part, frame, rTry, opts);
      if (!(tipHeight > 1e-4) || !(rc > 1e-4)) {
        throw new Error('Vertex fillet radius is invalid for this corner.');
      }

      // Exact closed-form crown height bound so no edge ray enters the sphere before Q_i:
      // For each edge i, require e_i · (Q_i - center) <= 0 (convex) / >= 0 (concave),
      // which gives h <= sqrt(k_i^2 + rc^2) - k_i where k_i = (e_i · (Q_i - Pc)) / |e_i · cutNormal|.
      let hCrown = Math.min(tipHeight * 0.42, rc * 0.58);
      for (let i = 0; i < frame.edgeDirs.length && i < pts.length; i += 1) {
        const dir = frame.edgeDirs[i]!;
        const q = pts[i]!;
        const ai = dir.dot(q.sub(Pc));
        const bi = frame.concave ? dir.dot(cutNormal) : -dir.dot(cutNormal);
        if (ai > 0 && bi > 1e-4) {
          const k = ai / bi;
          const hLim = (Math.sqrt(k * k + rc * rc) - k) * 0.92;
          if (hLim < hCrown) hCrown = hLim;
        }
      }
      hCrown = Math.max(1e-3, hCrown);
      const rcSphere = rc;
      const Rs = (rcSphere * rcSphere + hCrown * hCrown) / (2 * hCrown);
      const xDir = perpBasis(smlib, cutNormal);

      if (frame.concave) {
        const { gusset, clippedRim } = buildConcaveCornerGusset(
          smlib,
          part,
          frame,
          cutOrigin,
          cutNormal,
          Math.max(rTry, rc, tipHeight),
        );
        // Sphere sits on the cavity side of plane Π, bulging inward toward V by hCrown to scoop a smooth concave fillet.
        const center = Pc.add(cutNormal.mul(Rs - hCrown));
        const spherePlane = new smlib.Plane(center, cutNormal, xDir);
        const ball = smlib.Sphere(Rs).on(spherePlane);
        let filGusset = gusset;
        try {
          const scooped = gusset.cut(ball);
          if (scooped.faces().length > 0 && scooped.volume > 1e-6) {
            filGusset = scooped;
          }
        } catch {
          // Sphere lies completely beyond the clipped pocket bounds — cavity fills flush.
        }
        const result = fuseConcaveGusset(part, filGusset, clippedRim);
        if (!result.isValid() || !(result.volume > 1e-4)) {
          throw new Error('Vertex fillet radius is too large for this inner corner.');
        }
        return result;
      }

      const center = Pc.add(cutNormal.mul(hCrown - Rs));
      const localClip = buildLocalCornerClipper(
        smlib,
        frame,
        pts,
        cutOrigin,
        Pc,
        rc,
        cutNormal,
        tipHeight,
        rcSphere,
      );

      // Orient sphere so its poles (+Z/-Z) and seam meridian (+X) lie on the hidden back hemisphere
      // (plane X = -cutNormal, plane Z = xDir), leaving the cap completely seamless (1 spherical face).
      const spherePlane = new smlib.Plane(center, cutNormal.neg(), xDir);
      const ball = smlib.Sphere(Rs).on(spherePlane);

      const socket = localClip.cut(ball);
      const result = part.cut(socket);
      if (!result.isValid() || !(result.volume > 1e-4)) {
        throw new Error('Vertex fillet radius is too large for this solid.');
      }
      return result;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Vertex fillet failed for this corner.');
}

/**
 * Build a convex vertex fillet socket cutter for one corner without modifying `part`.
 * Returns `null` for concave corners (which fuse a gusset instead of cutting a socket).
 */
function buildConvexVertexFilletSocket(
  smlib: typeof SmlibNS,
  part: Part,
  frame: VertexFrame,
  radius: number,
  baseOpts: VertexForgeOptions | undefined,
): Part | null {
  if (frame.concave) return null;
  for (const eps of [0, 0.002, 0.01, 0.05]) {
    try {
      const { distance: rTry, opts } = insetVertexOptions(radius, baseOpts, eps);
      const { cutOrigin, cutNormal, pts, Pc, rc, tipHeight } = computeCornerCutGeometry(smlib, part, frame, rTry, opts);
      if (!(tipHeight > 1e-4) || !(rc > 1e-4)) continue;

      let hCrown = Math.min(tipHeight * 0.42, rc * 0.58);
      for (let i = 0; i < frame.edgeDirs.length && i < pts.length; i += 1) {
        const dir = frame.edgeDirs[i]!;
        const q = pts[i]!;
        const ai = dir.dot(q.sub(Pc));
        const bi = -dir.dot(cutNormal);
        if (ai > 0 && bi > 1e-4) {
          const k = ai / bi;
          const hLim = (Math.sqrt(k * k + rc * rc) - k) * 0.92;
          if (hLim < hCrown) hCrown = hLim;
        }
      }
      hCrown = Math.max(1e-3, hCrown);
      const rcSphere = rc;
      const Rs = (rcSphere * rcSphere + hCrown * hCrown) / (2 * hCrown);
      const xDir = perpBasis(smlib, cutNormal);
      const center = Pc.add(cutNormal.mul(hCrown - Rs));
      const localClip = buildLocalCornerClipper(
        smlib,
        frame,
        pts,
        cutOrigin,
        Pc,
        rc,
        cutNormal,
        tipHeight,
        rcSphere,
      );
      const spherePlane = new smlib.Plane(center, cutNormal.neg(), xDir);
      const ball = smlib.Sphere(Rs).on(spherePlane);
      const socket = localClip.cut(ball);
      if (socket.faces().length > 0) return socket;
    } catch {
      // Try next eps inset.
    }
  }
  return null;
}

/**
 * Batch-apply convex vertex fillets in a single `part.cut(sockets)` boolean when all vertices
 * are convex corners (e.g. 8 corners of a die). Returns `null` if any corner is concave or
 * the batched boolean fails, so callers can fall back to sequential per-vertex application.
 */
export function tryApplyVertexFilletsBatch(
  smlib: typeof SmlibNS,
  part: Part,
  items: ReadonlyArray<{ point: readonly [number, number, number]; opts?: VertexForgeOptions }>,
  radius: number,
): Part | null {
  if (items.length < 2 || !(radius > 1e-4)) return null;
  const sockets: Part[] = [];
  for (const item of items) {
    const frame = resolveVertexFrame(smlib, part, item.point);
    if (!frame || frame.concave) return null;
    const socket = buildConvexVertexFilletSocket(smlib, part, frame, radius, item.opts);
    if (!socket) return null;
    sockets.push(socket);
  }
  try {
    const result = part.cut(sockets);
    // `isValid()` already verifies watertightness and positive volume; no second `.volume` pass needed.
    if (result.isValid()) {
      return result;
    }
  } catch {
    // Fall back to sequential per-vertex application.
  }
  return null;
}
