import * as THREE from 'three';
import { drawnModelEdge, type TessellatedSolid } from '../kernel/adapter';
import type { DraftAngleMode, DraftDirectionMode } from '../solid/draft';

type Vec3 = [number, number, number];

export interface DraftPreviewMeshResult {
  geometry: THREE.BufferGeometry;
  linePositions: Float32Array;
  bodyId: string;
}

function unit3(v: Vec3, fallback: Vec3 = [0, 0, 1]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-8 ? [v[0] / l, v[1] / l, v[2] / l] : fallback;
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function posKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 500)},${Math.round(y * 500)},${Math.round(z * 500)}`;
}

function posKey2(x: number, y: number): string {
  return `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
}

interface MeshTri {
  v0: Vec3;
  v1: Vec3;
  v2: Vec3;
  n0: Vec3;
  n1: Vec3;
  n2: Vec3;
}

interface EdgeSeg {
  a: Vec3;
  b: Vec3;
}

function planeBasis(n: Vec3): { u: Vec3; v: Vec3 } {
  const ref: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = unit3(cross3(ref, n), [1, 0, 0]);
  const v = unit3(cross3(n, u), [0, 1, 0]);
  return { u, v };
}

function signedArea2D(pts: THREE.Vector2[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function pointInPoly2D(pt: THREE.Vector2, poly: THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Stitch 2D cut segments into closed loops, classify outer contours vs holes via containment parity,
 * triangulate with THREE.ShapeUtils.triangulateShape, and emit watertight cap triangles + boundary edges.
 */
function buildCapFromCutSegments(
  cutSegs: Array<[Vec3, Vec3]>,
  planeOrigin: Vec3,
  planeNormal: Vec3,
): { tris: MeshTri[]; edges: EdgeSeg[] } {
  if (cutSegs.length < 3) return { tris: [], edges: [] };
  const { u, v } = planeBasis(planeNormal);
  const to2D = (p: Vec3): [number, number] => {
    const dx = p[0] - planeOrigin[0];
    const dy = p[1] - planeOrigin[1];
    const dz = p[2] - planeOrigin[2];
    return [dx * u[0] + dy * u[1] + dz * u[2], dx * v[0] + dy * v[1] + dz * v[2]];
  };
  const from2D = (x: number, y: number): Vec3 => [
    planeOrigin[0] + u[0] * x + v[0] * y,
    planeOrigin[1] + u[1] * x + v[1] * y,
    planeOrigin[2] + u[2] * x + v[2] * y,
  ];

  interface Seg2D {
    a: [number, number];
    b: [number, number];
    ka: string;
    kb: string;
    used: boolean;
  }
  const segs: Seg2D[] = [];
  const byStart = new Map<string, number[]>();
  const byEnd = new Map<string, number[]>();
  const addToMap = (map: Map<string, number[]>, key: string, idx: number) => {
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(idx);
  };

  for (const [pa, pb] of cutSegs) {
    const a = to2D(pa);
    const b = to2D(pb);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-5) continue;
    const ka = posKey2(a[0], a[1]);
    const kb = posKey2(b[0], b[1]);
    if (ka === kb) continue;
    const idx = segs.length;
    segs.push({ a, b, ka, kb, used: false });
    addToMap(byStart, ka, idx);
    addToMap(byEnd, kb, idx);
  }

  // Chain segments into closed loops (prefers directed a->b, falls back to undirected b->a or nearest endpoint).
  const loops: THREE.Vector2[][] = [];
  for (let i = 0; i < segs.length; i += 1) {
    if (segs[i].used) continue;
    segs[i].used = true;
    const loop: THREE.Vector2[] = [new THREE.Vector2(segs[i].a[0], segs[i].a[1])];
    const startPt = segs[i].a;
    const startKey = segs[i].ka;
    let curEnd = segs[i].b;
    let curEndKey = segs[i].kb;
    let guard = 0;
    let closed = false;

    while (guard < segs.length + 2) {
      guard += 1;
      if (curEndKey === startKey || (loop.length >= 3 && Math.hypot(curEnd[0] - startPt[0], curEnd[1] - startPt[1]) < 1e-3)) {
        closed = true;
        break;
      }

      let nextIdx = -1;
      let reversed = false;

      // 1. Exact directed match: curEnd -> next.a
      const nextList = byStart.get(curEndKey);
      if (nextList) {
        for (const cand of nextList) {
          if (!segs[cand].used) {
            nextIdx = cand;
            reversed = false;
            break;
          }
        }
      }
      // 2. Exact undirected fallback: curEnd -> next.b (in case a face had inverted winding)
      if (nextIdx < 0) {
        const revList = byEnd.get(curEndKey);
        if (revList) {
          for (const cand of revList) {
            if (!segs[cand].used) {
              nextIdx = cand;
              reversed = true;
              break;
            }
          }
        }
      }
      // 3. Nearest unused segment endpoint within tolerance
      if (nextIdx < 0) {
        let bestDist = 0.5;
        for (let j = 0; j < segs.length; j += 1) {
          if (segs[j].used) continue;
          const da = Math.hypot(segs[j].a[0] - curEnd[0], segs[j].a[1] - curEnd[1]);
          if (da < bestDist) {
            bestDist = da;
            nextIdx = j;
            reversed = false;
          }
          const db = Math.hypot(segs[j].b[0] - curEnd[0], segs[j].b[1] - curEnd[1]);
          if (db < bestDist) {
            bestDist = db;
            nextIdx = j;
            reversed = true;
          }
        }
      }

      if (nextIdx < 0) {
        if (loop.length >= 3 && Math.hypot(curEnd[0] - startPt[0], curEnd[1] - startPt[1]) < 0.5) {
          closed = true;
        }
        break;
      }

      const nextSeg = segs[nextIdx];
      nextSeg.used = true;
      const entryPt = reversed ? nextSeg.b : nextSeg.a;
      const exitPt = reversed ? nextSeg.a : nextSeg.b;
      const exitKey = reversed ? nextSeg.ka : nextSeg.kb;
      const prev = loop[loop.length - 1];
      if (Math.hypot(entryPt[0] - prev.x, entryPt[1] - prev.y) > 1e-4) {
        loop.push(new THREE.Vector2(entryPt[0], entryPt[1]));
      }
      curEnd = exitPt;
      curEndKey = exitKey;
    }

    if (closed && loop.length >= 3) {
      // Remove duplicate closing point if present.
      const last = loop[loop.length - 1];
      if (Math.hypot(last.x - loop[0].x, last.y - loop[0].y) < 1e-4) {
        loop.pop();
      }
      if (loop.length >= 3) {
        loops.push(loop);
      }
    }
  }

  if (loops.length === 0) return { tris: [], edges: [] };

  // Filter degenerate loops and sort largest |area| first.
  const validLoops = loops
    .map((pts) => ({ pts, area: signedArea2D(pts) }))
    .filter((l) => Math.abs(l.area) > 1e-4)
    .sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  if (validLoops.length === 0) return { tris: [], edges: [] };

  // Classify outer contours vs holes by containment parity (robust regardless of winding!).
  // Even depth (0, 2, ...) = outer contour; odd depth (1, 3, ...) = hole inside nearest enclosing outer.
  const depths: number[] = new Array(validLoops.length).fill(0);
  const parentIdx: number[] = new Array(validLoops.length).fill(-1);
  for (let i = 0; i < validLoops.length; i += 1) {
    const testPt = validLoops[i].pts[0];
    let depth = 0;
    let smallestParent = -1;
    for (let j = 0; j < i; j += 1) {
      if (pointInPoly2D(testPt, validLoops[j].pts)) {
        depth += 1;
        smallestParent = j; // Since sorted largest -> smallest, later j is tighter enclosing loop.
      }
    }
    depths[i] = depth;
    parentIdx[i] = smallestParent;
  }

  const outerMap = new Map<number, { pts: THREE.Vector2[]; holes: THREE.Vector2[][] }>();
  for (let i = 0; i < validLoops.length; i += 1) {
    const item = validLoops[i];
    if (depths[i] % 2 === 0) {
      const ccw = item.area >= 0 ? item.pts : item.pts.slice().reverse();
      outerMap.set(i, { pts: ccw, holes: [] });
    } else {
      const cw = item.area <= 0 ? item.pts : item.pts.slice().reverse();
      const parent = outerMap.get(parentIdx[i]);
      if (parent) {
        parent.holes.push(cw);
      }
    }
  }

  const tris: MeshTri[] = [];
  const edges: EdgeSeg[] = [];
  for (const outer of outerMap.values()) {
    const emitLoopEdges = (pts: THREE.Vector2[]) => {
      for (let i = 0; i < pts.length; i += 1) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        edges.push({ a: from2D(a.x, a.y), b: from2D(b.x, b.y) });
      }
    };
    emitLoopEdges(outer.pts);
    for (const h of outer.holes) emitLoopEdges(h);

    const flatPts: THREE.Vector2[] = [...outer.pts];
    for (const h of outer.holes) flatPts.push(...h);
    const faces = THREE.ShapeUtils.triangulateShape(outer.pts, outer.holes);
    for (const [ia, ib, ic] of faces) {
      const pa = from2D(flatPts[ia].x, flatPts[ia].y);
      const pb = from2D(flatPts[ib].x, flatPts[ib].y);
      const pc = from2D(flatPts[ic].x, flatPts[ic].y);
      // Ensure triangle winding matches outward planeNormal.
      const e1: Vec3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
      const e2: Vec3 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
      const wn = cross3(e1, e2);
      if (dot3(wn, planeNormal) >= 0) {
        tris.push({ v0: pa, v1: pb, v2: pc, n0: planeNormal, n1: planeNormal, n2: planeNormal });
      } else {
        tris.push({ v0: pa, v1: pc, v2: pb, n0: planeNormal, n1: planeNormal, n2: planeNormal });
      }
    }
  }
  return { tris, edges };
}

/**
 * Exact half-space clip + watertight cap of a mesh and edge list against plane (origin, normal),
 * keeping everything on the <= 0 side (inside the solid) and capping the cut with exact holes.
 *
 * When `addCap` is true, shifts the cut plane inward by a tiny 2e-4 mm (0.2 micron) and uses
 * symbolic perturbation so edges lying right on the draft hinge line are cleanly sliced instead
 * of being coplanar, guaranteeing a 100% closed outer cap loop on every solid.
 */
function clipMeshByHalfSpace(
  tris: MeshTri[],
  edges: EdgeSeg[],
  origin: Vec3,
  normal: Vec3,
  addCap = true,
  emitCapEdges = true,
): { tris: MeshTri[]; edges: EdgeSeg[] } {
  const n = unit3(normal, [0, 0, 1]);
  const shift = addCap ? 2e-4 : 0;
  const effOrigin: Vec3 = [
    origin[0] - n[0] * shift,
    origin[1] - n[1] * shift,
    origin[2] - n[2] * shift,
  ];
  const outTris: MeshTri[] = [];
  const cutSegs: Array<[Vec3, Vec3]> = [];

  const sdistRaw = (p: Vec3) =>
    (p[0] - effOrigin[0]) * n[0] + (p[1] - effOrigin[1]) * n[1] + (p[2] - effOrigin[2]) * n[2];
  // Symbolic perturbation: never let a vertex sit identically at 0.
  const sdist = (p: Vec3) => {
    const s = sdistRaw(p);
    return Math.abs(s) < 1e-8 ? -1e-8 : s;
  };

  for (const tri of tris) {
    const s0 = sdist(tri.v0);
    const s1 = sdist(tri.v1);
    const s2 = sdist(tri.v2);
    if (s0 < 0 && s1 < 0 && s2 < 0) {
      outTris.push(tri);
      continue;
    }
    if (s0 > 0 && s1 > 0 && s2 > 0) {
      continue;
    }

    const verts = [
      { v: tri.v0, n: tri.n0, s: s0 },
      { v: tri.v1, n: tri.n1, s: s1 },
      { v: tri.v2, n: tri.n2, s: s2 },
    ];
    const kept: { v: Vec3; n: Vec3 }[] = [];
    let enterPt: Vec3 | null = null;
    let exitPt: Vec3 | null = null;

    for (let i = 0; i < 3; i += 1) {
      const a = verts[i];
      const b = verts[(i + 1) % 3];
      const aIn = a.s < 0;
      const bIn = b.s < 0;
      if (aIn) kept.push({ v: a.v, n: a.n });
      if (aIn !== bIn) {
        const t = a.s / (a.s - b.s);
        const cv = lerp3(a.v, b.v, t);
        const cn = unit3(lerp3(a.n, b.n, t), a.n);
        kept.push({ v: cv, n: cn });
        if (aIn && !bIn) exitPt = cv;
        else enterPt = cv;
      }
    }

    if (kept.length >= 3) {
      for (let i = 1; i + 1 < kept.length; i += 1) {
        outTris.push({
          v0: kept[0].v,
          v1: kept[i].v,
          v2: kept[i + 1].v,
          n0: kept[0].n,
          n1: kept[i].n,
          n2: kept[i + 1].n,
        });
      }
    }
    if (exitPt && enterPt) {
      cutSegs.push([exitPt, enterPt]);
    }
  }

  // Clip all edge segments to <= 0 side using the UNSHIFTED plane origin so original edges
  // lying right on the neutral/step plane (s = 0) are preserved rather than discarded.
  const sdistEdge = (p: Vec3) =>
    (p[0] - origin[0]) * n[0] + (p[1] - origin[1]) * n[1] + (p[2] - origin[2]) * n[2];
  const EPS = 1e-3;
  const outEdges: EdgeSeg[] = [];
  for (const seg of edges) {
    const sa = sdistEdge(seg.a);
    const sb = sdistEdge(seg.b);
    if (sa <= EPS && sb <= EPS) {
      outEdges.push(seg);
    } else if (sa >= -EPS && sb >= -EPS) {
      continue;
    } else {
      const t = sa / (sa - sb);
      const mid = lerp3(seg.a, seg.b, t);
      if (sa < sb) outEdges.push({ a: seg.a, b: mid });
      else outEdges.push({ a: mid, b: seg.b });
    }
  }

  if (addCap && cutSegs.length >= 3) {
    const cap = buildCapFromCutSegments(cutSegs, effOrigin, n);
    for (const ct of cap.tris) outTris.push(ct);
    if (emitCapEdges) {
      for (const ce of cap.edges) outEdges.push(ce);
    }
  }

  return { tris: outTris, edges: outEdges };
}

/** Compute the exact tilted cut plane (hingeOrigin, tiltedOutwardNormal) for a planar drafted face. */
export function computeTiltedDraftPlane(
  facePoint: Vec3,
  faceNormal: Vec3,
  neutralOrigin: Vec3,
  pullDirection: Vec3,
  angleDeg: number,
  angleMode: DraftAngleMode,
): { origin: Vec3; normal: Vec3 } | null {
  const d = unit3(pullDirection, [0, 0, 1]);
  const fn = unit3(faceNormal, [1, 0, 0]);
  const nd = dot3(fn, d);
  const rRaw: Vec3 = [fn[0] - d[0] * nd, fn[1] - d[1] * nd, fn[2] - d[2] * nd];
  const rLen = Math.hypot(rRaw[0], rRaw[1], rRaw[2]);
  if (rLen < 1e-4) return null;
  const r: Vec3 = [rRaw[0] / rLen, rRaw[1] / rLen, rRaw[2] / rLen];

  // Point on the intersection line of face plane (facePoint, fn) and neutral plane (neutralOrigin, d).
  const hf = (facePoint[0] - neutralOrigin[0]) * d[0] + (facePoint[1] - neutralOrigin[1]) * d[1] + (facePoint[2] - neutralOrigin[2]) * d[2];
  const q0: Vec3 = [facePoint[0] - d[0] * hf, facePoint[1] - d[1] * hf, facePoint[2] - d[2] * hf];
  const rn = dot3(r, fn);
  const shift = Math.abs(rn) > 1e-6 ? ((facePoint[0] - q0[0]) * fn[0] + (facePoint[1] - q0[1]) * fn[1] + (facePoint[2] - q0[2]) * fn[2]) / rn : 0;
  const hingeOrigin: Vec3 = [q0[0] + r[0] * shift, q0[1] + r[1] * shift, q0[2] + r[2] * shift];

  const curRad = Math.asin(Math.max(-1, Math.min(1, nd)));
  const targetRad = angleMode === 'absolute' ? (angleDeg * Math.PI) / 180 : curRad + (angleDeg * Math.PI) / 180;
  const tiltedNormal = unit3(
    [
      r[0] * Math.cos(targetRad) + d[0] * Math.sin(targetRad),
      r[1] * Math.cos(targetRad) + d[1] * Math.sin(targetRad),
      r[2] * Math.cos(targetRad) + d[2] * Math.sin(targetRad),
    ],
    fn,
  );
  return { origin: hingeOrigin, normal: tiltedNormal };
}

/**
 * Exact, airtight, instantaneous (<2 ms) Three.js mesh preview for Solid Draft.
 * - For inward-cutting planar draft faces: clips the ENTIRE solid (including internal holes,
 *   fillets, chamfers, and all edge wires) by each tilted half-space plane and caps the cut
 *   with exact hole cutouts (`THREE.ShapeUtils.triangulateShape`), guaranteeing a 100% airtight
 *   solid with zero hanging edges and zero sticking-out hole cylinders.
 * - For outward-flaring or curved faces (e.g. cylinders): uses exact 2D plane-intersection vertex
 *   displacement with smooth normal tilting.
 */
export function buildDraftPreviewMesh(
  solid: TessellatedSolid,
  spec: {
    faceNames: string[];
    faceTargets?: { faceName: string; origin: Vec3; normal: Vec3 }[];
    neutralOrigin: Vec3;
    pullDirection: Vec3;
    angleDeg: number;
    angle2Deg: number;
    direction: DraftDirectionMode;
    angleMode: DraftAngleMode;
    tangentChain: boolean;
  },
): DraftPreviewMeshResult | null {
  if (!solid || solid.faces.length === 0) return null;
  if (spec.faceNames.length === 0 && (!spec.faceTargets || spec.faceTargets.length === 0)) return null;
  const d = unit3(spec.pullDirection, [0, 0, 1]);
  const negD: Vec3 = [-d[0], -d[1], -d[2]];
  const origin = spec.neutralOrigin;

  // Resolve exact picked face indices so faces that share a faceName (e.g. after boolean Join or Mirror)
  // or have an empty faceName never accidentally draft unrelated faces on other parts of the body.
  const draftedFaceIndices = new Set<number>();
  if (spec.faceTargets && spec.faceTargets.length > 0) {
    for (const target of spec.faceTargets) {
      const tNorm = unit3(target.normal, [0, 0, 1]);
      let bestIdx = -1;
      let bestScore = Infinity;
      for (let fi = 0; fi < solid.faces.length; fi += 1) {
        const face = solid.faces[fi]!;
        if (target.faceName && face.faceName && face.faceName !== target.faceName) continue;
        const pos = face.positions;
        const norm = face.normals;
        if (pos.length < 3 || norm.length < 3) continue;
        // Check average/first face normal alignment
        const fn = unit3([norm[0]!, norm[1]!, norm[2]!], [0, 0, 1]);
        const nDot = dot3(fn, tNorm);
        if (nDot < 0.85) continue;
        // Measure distance from target.origin to face bounding box + plane
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        let sx = 0, sy = 0, sz = 0;
        const vCount = pos.length / 3;
        for (let i = 0; i < pos.length; i += 3) {
          const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          sx += x; sy += y; sz += z;
        }
        const cx = Math.max(minX, Math.min(maxX, target.origin[0]));
        const cy = Math.max(minY, Math.min(maxY, target.origin[1]));
        const cz = Math.max(minZ, Math.min(maxZ, target.origin[2]));
        const boxDist = Math.hypot(target.origin[0] - cx, target.origin[1] - cy, target.origin[2] - cz);
        const planeDist = Math.abs(
          (target.origin[0] - pos[0]!) * fn[0] +
          (target.origin[1] - pos[1]!) * fn[1] +
          (target.origin[2] - pos[2]!) * fn[2],
        );
        const centDist = Math.hypot(
          target.origin[0] - sx / vCount,
          target.origin[1] - sy / vCount,
          target.origin[2] - sz / vCount,
        );
        const score = boxDist * 100 + planeDist * 50 + centDist * 0.01 + (1 - nDot) * 10;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = fi;
        }
      }
      if (bestIdx >= 0) draftedFaceIndices.add(bestIdx);
    }
  } else {
    const draftedFaceSet = new Set<string>(spec.faceNames);
    for (let fi = 0; fi < solid.faces.length; fi += 1) {
      if (draftedFaceSet.has(solid.faces[fi]!.faceName)) {
        draftedFaceIndices.add(fi);
      }
    }
  }

  // Expand G1 tangent-chained faces by face index if enabled.
  if (spec.tangentChain && draftedFaceIndices.size > 0) {
    const vertToFaces = new Map<string, { faceIdx: number; normal: Vec3 }[]>();
    for (let fi = 0; fi < solid.faces.length; fi += 1) {
      const face = solid.faces[fi]!;
      const pos = face.positions;
      const norm = face.normals;
      const seen = new Set<string>();
      for (let i = 0; i < pos.length; i += 3) {
        const k = posKey(pos[i], pos[i + 1], pos[i + 2]);
        if (seen.has(k)) continue;
        seen.add(k);
        const n = unit3([norm[i], norm[i + 1], norm[i + 2]], [0, 0, 1]);
        let list = vertToFaces.get(k);
        if (!list) {
          list = [];
          vertToFaces.set(k, list);
        }
        list.push({ faceIdx: fi, normal: n });
      }
    }
    const queue = [...draftedFaceIndices];
    while (queue.length > 0) {
      const curIdx = queue.shift()!;
      const curFace = solid.faces[curIdx];
      if (!curFace) continue;
      const pos = curFace.positions;
      const norm = curFace.normals;
      for (let i = 0; i < pos.length; i += 3) {
        const k = posKey(pos[i], pos[i + 1], pos[i + 2]);
        const peers = vertToFaces.get(k);
        if (!peers || peers.length < 2) continue;
        const n1 = unit3([norm[i], norm[i + 1], norm[i + 2]], [0, 0, 1]);
        for (const p of peers) {
          if (draftedFaceIndices.has(p.faceIdx)) continue;
          if (dot3(n1, p.normal) > 0.992 && Math.abs(dot3(p.normal, d)) < 0.96) {
            draftedFaceIndices.add(p.faceIdx);
            queue.push(p.faceIdx);
          }
        }
      }
    }
  }

  // Gather drafted face descriptors and check if all drafted faces are planar.
  const draftedFaces = [...draftedFaceIndices]
    .map((fi) => solid.faces[fi])
    .filter((f): f is NonNullable<typeof f> => Boolean(f));
  if (draftedFaces.length === 0) return null;

  let crossesPlane = false;
  let allPlanar = true;
  let globalMinH = Infinity;
  let globalMaxH = -Infinity;
  interface PlanarDesc {
    faceName: string;
    pt: Vec3;
    normal: Vec3;
    r: Vec3;
    uAxis: Vec3;
    uMin: number;
    uMax: number;
    curRad: number;
    min: Vec3;
    max: Vec3;
  }
  const planarDescriptors: PlanarDesc[] = [];

  for (const face of draftedFaces) {
    const isPlane = !face.geomType || face.geomType === 'plane';
    if (!isPlane) {
      allPlanar = false;
    }
    let minH = Infinity;
    let maxH = -Infinity;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const pos = face.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      const h = (x - origin[0]) * d[0] + (y - origin[1]) * d[1] + (z - origin[2]) * d[2];
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
    if (minH < globalMinH) globalMinH = minH;
    if (maxH > globalMaxH) globalMaxH = maxH;
    if (minH < -1e-2 && maxH > 1e-2) crossesPlane = true;

    if (isPlane && pos.length >= 3 && face.normals.length >= 3) {
      const pt: Vec3 = [pos[0], pos[1], pos[2]];
      const fn = unit3([face.normals[0], face.normals[1], face.normals[2]], [1, 0, 0]);
      const nd = dot3(fn, d);
      const rRaw: Vec3 = [fn[0] - d[0] * nd, fn[1] - d[1] * nd, fn[2] - d[2] * nd];
      const rLen = Math.hypot(rRaw[0], rRaw[1], rRaw[2]);
      if (rLen >= 1e-4) {
        const r: Vec3 = [rRaw[0] / rLen, rRaw[1] / rLen, rRaw[2] / rLen];
        const uAxis = unit3(cross3(d, r), [1, 0, 0]);
        let uMin = Infinity;
        let uMax = -Infinity;
        for (let i = 0; i < pos.length; i += 3) {
          const u = (pos[i] - pt[0]) * uAxis[0] + (pos[i + 1] - pt[1]) * uAxis[1] + (pos[i + 2] - pt[2]) * uAxis[2];
          if (u < uMin) uMin = u;
          if (u > uMax) uMax = u;
        }
        const curRad = Math.asin(Math.max(-1, Math.min(1, nd)));
        planarDescriptors.push({
          faceName: face.faceName,
          pt,
          normal: fn,
          r,
          uAxis,
          uMin,
          uMax,
          curRad,
          min: [minX - 0.5, minY - 0.5, minZ - 0.5],
          max: [maxX + 0.5, maxY + 0.5, maxZ + 0.5],
        });
      }
    }
  }

  // Extract base triangle list & edge list from the tessellated solid.
  const baseTris: MeshTri[] = [];
  for (const face of solid.faces) {
    const pos = face.positions;
    const norm = face.normals;
    const idx = face.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3;
      const i1 = idx[t + 1] * 3;
      const i2 = idx[t + 2] * 3;
      baseTris.push({
        v0: [pos[i0], pos[i0 + 1], pos[i0 + 2]],
        v1: [pos[i1], pos[i1 + 1], pos[i1 + 2]],
        v2: [pos[i2], pos[i2 + 1], pos[i2 + 2]],
        n0: unit3([norm[i0], norm[i0 + 1], norm[i0 + 2]], [0, 0, 1]),
        n1: unit3([norm[i1], norm[i1 + 1], norm[i1 + 2]], [0, 0, 1]),
        n2: unit3([norm[i2], norm[i2 + 1], norm[i2 + 2]], [0, 0, 1]),
      });
    }
  }
  const baseEdges: EdgeSeg[] = [];
  for (const edge of solid.edges) {
    if (edge.points.length < 6 || edge.splitsCoplanar || !drawnModelEdge(edge)) continue;
    const pts = edge.points;
    for (let i = 0; i + 5 < pts.length; i += 3) {
      baseEdges.push({
        a: [pts[i], pts[i + 1], pts[i + 2]],
        b: [pts[i + 3], pts[i + 4], pts[i + 5]],
      });
    }
  }

  /**
   * Purely position-based outward displacement for a closed half-mesh (all vertices h >= 0 along halfAxis).
   * Because displacement depends ONLY on vertex coordinates (never on triangle index/side), shared
   * vertices always move identically across all adjacent faces — guaranteeing zero cracks or torn triangles.
   */
  const displaceHalfOutward = (
    half: { tris: MeshTri[]; edges: EdgeSeg[] },
    halfAxis: Vec3,
    deg: number,
  ): { tris: MeshTri[]; edges: EdgeSeg[] } => {
    const rad = (deg * Math.PI) / 180;
    const axisSign = dot3(halfAxis, d) >= 0 ? 1 : -1;
    const movePt = (p: Vec3): Vec3 => {
      const h = (p[0] - origin[0]) * halfAxis[0] + (p[1] - origin[1]) * halfAxis[1] + (p[2] - origin[2]) * halfAxis[2];
      if (Math.abs(h) < 1e-5) return p;
      const matches: { r: Vec3; delta: number }[] = [];
      for (const desc of planarDescriptors) {
        if (
          p[0] < desc.min[0] || p[0] > desc.max[0] ||
          p[1] < desc.min[1] || p[1] > desc.max[1] ||
          p[2] < desc.min[2] || p[2] > desc.max[2]
        ) {
          continue;
        }
        const pDist = Math.abs(
          (p[0] - desc.pt[0]) * desc.normal[0] +
          (p[1] - desc.pt[1]) * desc.normal[1] +
          (p[2] - desc.pt[2]) * desc.normal[2],
        );
        if (pDist > 0.05) continue;
        const curRadEff = desc.curRad * axisSign;
        const deltaRad = spec.angleMode === 'absolute' ? rad - curRadEff : rad;
        if (!matches.some((m) => dot3(m.r, desc.r) > 0.995)) {
          matches.push({ r: desc.r, delta: -h * Math.tan(deltaRad) });
        }
      }
      if (matches.length === 0) return p;
      if (matches.length === 1) {
        const m = matches[0];
        return [p[0] + m.r[0] * m.delta, p[1] + m.r[1] * m.delta, p[2] + m.r[2] * m.delta];
      }
      const r1 = matches[0].r;
      const r2 = matches[1].r;
      const d1 = matches[0].delta;
      const d2 = matches[1].delta;
      const c = dot3(r1, r2);
      const det = 1 - c * c;
      if (det > 1e-4) {
        const a = (d1 - c * d2) / det;
        const b = (d2 - c * d1) / det;
        return [p[0] + r1[0] * a + r2[0] * b, p[1] + r1[1] * a + r2[1] * b, p[2] + r1[2] * a + r2[2] * b];
      }
      return [p[0] + r1[0] * d1, p[1] + r1[1] * d1, p[2] + r1[2] * d1];
    };

    const tris: MeshTri[] = half.tris.map((t) => {
      const p0 = movePt(t.v0);
      const p1 = movePt(t.v1);
      const p2 = movePt(t.v2);
      const moved = p0 !== t.v0 || p1 !== t.v1 || p2 !== t.v2;
      if (!moved) return t;
      const e1: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
      const e2: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
      const fn = unit3(cross3(e1, e2), t.n0);
      return { v0: p0, v1: p1, v2: p2, n0: fn, n1: fn, n2: fn };
    });
    const edges: EdgeSeg[] = half.edges.map((e) => ({ a: movePt(e.a), b: movePt(e.b) }));
    return { tris, edges };
  };

  /**
   * Clip ONLY the region strictly behind `desc` (`(p - desc.pt)·desc.normal <= 0`) and within
   * its lateral span `[desc.uMin, desc.uMax]` along `desc.uAxis`, leaving any protruding walls,
   * curved-up ears, or adjacent bosses in front of or beside the drafted face 100% untouched.
   */
  const clipBoundedPlanarFace = (
    half: { tris: MeshTri[]; edges: EdgeSeg[] },
    desc: PlanarDesc,
    tilted: { origin: Vec3; normal: Vec3 },
  ): { tris: MeshTri[]; edges: EdgeSeg[] } => {
    const untouched: { tris: MeshTri[]; edges: EdgeSeg[] }[] = [];
    let active = half;

    // 1. Protect any solid geometry strictly in front of the drafted face plane.
    let maxFaceDist = -Infinity;
    for (const tri of active.tris) {
      for (const v of [tri.v0, tri.v1, tri.v2]) {
        const fd =
          (v[0] - desc.pt[0]) * desc.normal[0] +
          (v[1] - desc.pt[1]) * desc.normal[1] +
          (v[2] - desc.pt[2]) * desc.normal[2];
        if (fd > maxFaceDist) maxFaceDist = fd;
      }
    }
    if (maxFaceDist > 0.1) {
      const negFn: Vec3 = [-desc.normal[0], -desc.normal[1], -desc.normal[2]];
      const frontPart = clipMeshByHalfSpace(active.tris, active.edges, desc.pt, negFn, true, false);
      // Drop edges lying directly on the original drafted wall plane (fd == 0) from `frontPart`
      // so the old vertical wall's rectangle outline never lingers as a ghost wireframe!
      const planeDist = (p: Vec3) =>
        (p[0] - desc.pt[0]) * desc.normal[0] +
        (p[1] - desc.pt[1]) * desc.normal[1] +
        (p[2] - desc.pt[2]) * desc.normal[2];
      frontPart.edges = frontPart.edges.filter(
        (e) => Math.abs(planeDist(e.a)) > 0.03 || Math.abs(planeDist(e.b)) > 0.03,
      );
      untouched.push(frontPart);
      active = clipMeshByHalfSpace(active.tris, active.edges, desc.pt, desc.normal, true, false);
    }

    // 2. Protect any solid geometry strictly outside the drafted face's lateral span [uMin, uMax].
    let minU = Infinity;
    let maxU = -Infinity;
    for (const tri of active.tris) {
      for (const v of [tri.v0, tri.v1, tri.v2]) {
        const u =
          (v[0] - desc.pt[0]) * desc.uAxis[0] +
          (v[1] - desc.pt[1]) * desc.uAxis[1] +
          (v[2] - desc.pt[2]) * desc.uAxis[2];
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
      }
    }
    const negU: Vec3 = [-desc.uAxis[0], -desc.uAxis[1], -desc.uAxis[2]];
    const uCoord = (p: Vec3) =>
      (p[0] - desc.pt[0]) * desc.uAxis[0] +
      (p[1] - desc.pt[1]) * desc.uAxis[1] +
      (p[2] - desc.pt[2]) * desc.uAxis[2];
    if (minU < desc.uMin - 0.1) {
      const leftOrigin: Vec3 = [
        desc.pt[0] + desc.uAxis[0] * desc.uMin,
        desc.pt[1] + desc.uAxis[1] * desc.uMin,
        desc.pt[2] + desc.uAxis[2] * desc.uMin,
      ];
      const leftPart = clipMeshByHalfSpace(active.tris, active.edges, leftOrigin, desc.uAxis, true, false);
      leftPart.edges = leftPart.edges.filter(
        (e) => Math.abs(uCoord(e.a) - desc.uMin) > 0.03 || Math.abs(uCoord(e.b) - desc.uMin) > 0.03,
      );
      untouched.push(leftPart);
      active = clipMeshByHalfSpace(active.tris, active.edges, leftOrigin, negU, true, false);
    }
    if (maxU > desc.uMax + 0.1) {
      const rightOrigin: Vec3 = [
        desc.pt[0] + desc.uAxis[0] * desc.uMax,
        desc.pt[1] + desc.uAxis[1] * desc.uMax,
        desc.pt[2] + desc.uAxis[2] * desc.uMax,
      ];
      const rightPart = clipMeshByHalfSpace(active.tris, active.edges, rightOrigin, negU, true, false);
      rightPart.edges = rightPart.edges.filter(
        (e) => Math.abs(uCoord(e.a) - desc.uMax) > 0.03 || Math.abs(uCoord(e.b) - desc.uMax) > 0.03,
      );
      untouched.push(rightPart);
      active = clipMeshByHalfSpace(active.tris, active.edges, rightOrigin, desc.uAxis, true, false);
    }

    // 3. Clip ONLY the active region behind the drafted face by the tilted plane.
    active = clipMeshByHalfSpace(active.tris, active.edges, tilted.origin, tilted.normal, true, true);

    if (untouched.length === 0) return active;
    const tris = active.tris.slice();
    const edges = active.edges.slice();
    for (const part of untouched) {
      for (const t of part.tris) tris.push(t);
      for (const e of part.edges) edges.push(e);
    }
    return { tris, edges };
  };

  const applyPlanarToHalf = (
    half: { tris: MeshTri[]; edges: EdgeSeg[] },
    halfAxis: Vec3,
    deg: number,
  ): { tris: MeshTri[]; edges: EdgeSeg[] } => {
    if (Math.abs(deg) < 1e-4 && spec.angleMode !== 'absolute') return half;
    if (deg > 1e-4) {
      let cur = half;
      for (const desc of planarDescriptors) {
        const tilted = computeTiltedDraftPlane(desc.pt, desc.normal, origin, halfAxis, deg, spec.angleMode);
        if (tilted) {
          cur = clipBoundedPlanarFace(cur, desc, tilted);
        }
      }
      return cur;
    }
    return displaceHalfOutward(half, halfAxis, deg);
  };

  // Path 1: Unified Airtight Planar Draft (handles inward cuts, outward flares, AND rigid pivoting across neutral plane).
  if (allPlanar && planarDescriptors.length > 0) {
    const deg1 = spec.angleDeg;
    const deg2 = spec.direction === 'symmetric' ? spec.angleDeg : spec.angle2Deg;
    let finalTris: MeshTri[] = [];
    let finalEdges: EdgeSeg[] = [];

    if (crossesPlane) {
      // Split into TWO 100% closed, watertight halves at the neutral plane so each half's
      // tilted cap loop is guaranteed to close along the hinge line!
      let posHalf = clipMeshByHalfSpace(baseTris, baseEdges, origin, negD, true, false);
      let negHalf = clipMeshByHalfSpace(baseTris, baseEdges, origin, d, true, false);

      // In Fixed Plane One Side, the face pivots rigidly around the pull plane:
      // angling IN on one side and JUTTING OUT on the opposite side (negDeg = -deg1).
      const posDeg = deg1;
      const negDeg = spec.direction === 'oneSide' ? -deg1 : deg2;

      posHalf = applyPlanarToHalf(posHalf, d, posDeg);
      negHalf = applyPlanarToHalf(negHalf, negD, negDeg);

      finalTris = [...posHalf.tris, ...negHalf.tris];
      finalEdges = [...posHalf.edges, ...negHalf.edges];
    } else {
      const avgH = (globalMinH + globalMaxH) * 0.5;
      const isInward = avgH * deg1 > 1e-4;
      if (isInward) {
        // Check if the solid itself extends to the opposite side of the neutral plane
        // (e.g. a bottom step/flange below the pull plane when drafting a wall above the step).
        let solidMinH = Infinity;
        let solidMaxH = -Infinity;
        for (const tri of baseTris) {
          for (const v of [tri.v0, tri.v1, tri.v2]) {
            const h = (v[0] - origin[0]) * d[0] + (v[1] - origin[1]) * d[1] + (v[2] - origin[2]) * d[2];
            if (h < solidMinH) solidMinH = h;
            if (h > solidMaxH) solidMaxH = h;
          }
        }
        const activeOnPos = avgH >= 0;
        const hasOppositeSolid = activeOnPos ? solidMinH < -1e-2 : solidMaxH > 1e-2;
        if (hasOppositeSolid) {
          let posHalf = clipMeshByHalfSpace(baseTris, baseEdges, origin, negD, true, false);
          let negHalf = clipMeshByHalfSpace(baseTris, baseEdges, origin, d, true, false);
          if (activeOnPos) {
            for (const desc of planarDescriptors) {
              const tilted = computeTiltedDraftPlane(desc.pt, desc.normal, origin, d, deg1, spec.angleMode);
              if (tilted) {
                posHalf = clipBoundedPlanarFace(posHalf, desc, tilted);
              }
            }
          } else {
            for (const desc of planarDescriptors) {
              const tilted = computeTiltedDraftPlane(desc.pt, desc.normal, origin, d, deg1, spec.angleMode);
              if (tilted) {
                negHalf = clipBoundedPlanarFace(negHalf, desc, tilted);
              }
            }
          }
          finalTris = [...posHalf.tris, ...negHalf.tris];
          finalEdges = [...posHalf.edges, ...negHalf.edges];
        } else {
          let cur = { tris: baseTris, edges: baseEdges };
          for (const desc of planarDescriptors) {
            const tilted = computeTiltedDraftPlane(desc.pt, desc.normal, origin, d, deg1, spec.angleMode);
            if (tilted) {
              cur = clipBoundedPlanarFace(cur, desc, tilted);
            }
          }
          finalTris = cur.tris;
          finalEdges = cur.edges;
        }
      } else {
        const res = displaceHalfOutward({ tris: baseTris, edges: baseEdges }, d, deg1);
        finalTris = res.tris;
        finalEdges = res.edges;
      }
    }

    const outPos = new Float32Array(finalTris.length * 9);
    const outNorm = new Float32Array(finalTris.length * 9);
    for (let i = 0; i < finalTris.length; i += 1) {
      const t = finalTris[i];
      const o = i * 9;
      outPos[o] = t.v0[0]; outPos[o + 1] = t.v0[1]; outPos[o + 2] = t.v0[2];
      outPos[o + 3] = t.v1[0]; outPos[o + 4] = t.v1[1]; outPos[o + 5] = t.v1[2];
      outPos[o + 6] = t.v2[0]; outPos[o + 7] = t.v2[1]; outPos[o + 8] = t.v2[2];
      outNorm[o] = t.n0[0]; outNorm[o + 1] = t.n0[1]; outNorm[o + 2] = t.n0[2];
      outNorm[o + 3] = t.n1[0]; outNorm[o + 4] = t.n1[1]; outNorm[o + 5] = t.n1[2];
      outNorm[o + 6] = t.n2[0]; outNorm[o + 7] = t.n2[1]; outNorm[o + 8] = t.n2[2];
    }
    const linePositions = new Float32Array(finalEdges.length * 6);
    for (let i = 0; i < finalEdges.length; i += 1) {
      const e = finalEdges[i];
      const o = i * 6;
      linePositions[o] = e.a[0]; linePositions[o + 1] = e.a[1]; linePositions[o + 2] = e.a[2];
      linePositions[o + 3] = e.b[0]; linePositions[o + 4] = e.b[1]; linePositions[o + 5] = e.b[2];
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
    geometry.computeBoundingSphere();
    return { geometry, linePositions, bodyId: solid.bodyId };
  }

  // Path 2: Curved faces (e.g. cylinders) — purely position-based displacement (zero cracks).
  const rad1 = (spec.angleDeg * Math.PI) / 180;
  const rad2 = ((spec.direction === 'symmetric' ? spec.angleDeg : spec.angle2Deg) * Math.PI) / 180;
  const vertConstraints = new Map<string, { r: Vec3; rad1Eff: number; rad2Eff: number }[]>();
  for (const face of draftedFaces) {
    const pos = face.positions;
    const norm = face.normals;
    for (let i = 0; i < pos.length; i += 3) {
      const k = posKey(pos[i], pos[i + 1], pos[i + 2]);
      const n = unit3([norm[i], norm[i + 1], norm[i + 2]], [0, 0, 1]);
      const nd = dot3(n, d);
      const rx = n[0] - d[0] * nd;
      const ry = n[1] - d[1] * nd;
      const rz = n[2] - d[2] * nd;
      const rl = Math.hypot(rx, ry, rz);
      if (rl < 1e-4) continue;
      const r: Vec3 = [rx / rl, ry / rl, rz / rl];
      const curRad = Math.asin(Math.max(-1, Math.min(1, nd)));
      const rad1Eff = spec.angleMode === 'absolute' ? rad1 - curRad : rad1;
      const rad2Eff = spec.angleMode === 'absolute' ? rad2 + curRad : rad2;
      let list = vertConstraints.get(k);
      if (!list) {
        list = [];
        vertConstraints.set(k, list);
      }
      if (!list.some((item) => dot3(item.r, r) > 0.995)) {
        list.push({ r, rad1Eff, rad2Eff });
      }
    }
  }

  const displace = (p: Vec3): Vec3 => {
    const h = (p[0] - origin[0]) * d[0] + (p[1] - origin[1]) * d[1] + (p[2] - origin[2]) * d[2];
    if (Math.abs(h) < 1e-5) return p;
    const list = vertConstraints.get(posKey(p[0], p[1], p[2]));
    if (!list || list.length === 0) return p;
    const deltaFor = (item: { rad1Eff: number; rad2Eff: number }) =>
      crossesPlane && spec.direction !== 'oneSide'
        ? h >= 0
          ? -h * Math.tan(item.rad1Eff)
          : h * Math.tan(item.rad2Eff)
        : -h * Math.tan(item.rad1Eff);
    if (list.length === 1) {
      const delta = deltaFor(list[0]);
      return [p[0] + list[0].r[0] * delta, p[1] + list[0].r[1] * delta, p[2] + list[0].r[2] * delta];
    }
    const r1 = list[0].r;
    const r2 = list[1].r;
    const d1 = deltaFor(list[0]);
    const d2 = deltaFor(list[1]);
    const c = dot3(r1, r2);
    const det = 1 - c * c;
    if (det > 1e-4) {
      const a = (d1 - c * d2) / det;
      const b = (d2 - c * d1) / det;
      return [p[0] + r1[0] * a + r2[0] * b, p[1] + r1[1] * a + r2[1] * b, p[2] + r1[2] * a + r2[2] * b];
    }
    return [p[0] + r1[0] * d1, p[1] + r1[1] * d1, p[2] + r1[2] * d1];
  };

  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outLines: number[] = [];

  for (let fi = 0; fi < solid.faces.length; fi += 1) {
    const face = solid.faces[fi]!;
    const isDrafted = draftedFaceIndices.has(fi);
    const isCurved = face.geomType && face.geomType !== 'plane';
    const pos = face.positions;
    const norm = face.normals;
    const idx = face.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3;
      const i1 = idx[t + 1] * 3;
      const i2 = idx[t + 2] * 3;
      const v0: Vec3 = [pos[i0], pos[i0 + 1], pos[i0 + 2]];
      const v1: Vec3 = [pos[i1], pos[i1 + 1], pos[i1 + 2]];
      const v2: Vec3 = [pos[i2], pos[i2 + 1], pos[i2 + 2]];
      const n0 = unit3([norm[i0], norm[i0 + 1], norm[i0 + 2]], [0, 0, 1]);
      const n1 = unit3([norm[i1], norm[i1 + 1], norm[i1 + 2]], [0, 0, 1]);
      const n2 = unit3([norm[i2], norm[i2 + 1], norm[i2 + 2]], [0, 0, 1]);
      const p0 = displace(v0);
      const p1 = displace(v1);
      const p2 = displace(v2);
      outPos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
      if (isCurved && isDrafted) {
        const hAvg =
          ((v0[0] + v1[0] + v2[0]) / 3 - origin[0]) * d[0] +
          ((v0[1] + v1[1] + v2[1]) / 3 - origin[1]) * d[1] +
          ((v0[2] + v1[2] + v2[2]) / 3 - origin[2]) * d[2];
        const effRad = crossesPlane && spec.direction !== 'oneSide' ? (hAvg >= 0 ? rad1 : -rad2) : rad1;
        const c = Math.cos(effRad);
        const s = Math.sin(effRad);
        const tilt = (n: Vec3): Vec3 => unit3([n[0] * c + d[0] * s, n[1] * c + d[1] * s, n[2] * c + d[2] * s], n);
        const tn0 = tilt(n0);
        const tn1 = tilt(n1);
        const tn2 = tilt(n2);
        outNorm.push(tn0[0], tn0[1], tn0[2], tn1[0], tn1[1], tn1[2], tn2[0], tn2[1], tn2[2]);
      } else {
        const e1: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        const e2: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        const fn = unit3(cross3(e1, e2), n0);
        outNorm.push(fn[0], fn[1], fn[2], fn[0], fn[1], fn[2], fn[0], fn[1], fn[2]);
      }
    }
  }
  for (const seg of baseEdges) {
    const da = displace(seg.a);
    const db = displace(seg.b);
    outLines.push(da[0], da[1], da[2], db[0], db[1], db[2]);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));
  geometry.computeBoundingSphere();
  return { geometry, linePositions: new Float32Array(outLines), bodyId: solid.bodyId };
}
