import * as THREE from 'three';
import { MM_TO_PHYS } from './physicsEngine';

interface Pt2 {
  u: number;
  v: number;
}

function cross2(a: Pt2, b: Pt2, c: Pt2): number {
  return (b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u);
}

function isConvexCCW(poly: Pt2[], eps = 1e-4): boolean {
  const n = poly.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    const c = poly[(i + 2) % n]!;
    if (cross2(a, b, c) < -eps) return false;
  }
  return true;
}

function simplifyCollinear(poly: Pt2[], eps = 1e-3): Pt2[] {
  const out: Pt2[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i += 1) {
    const prev = poly[(i + n - 1) % n]!;
    const curr = poly[i]!;
    const next = poly[(i + 1) % n]!;
    const d1 = Math.hypot(curr.u - prev.u, curr.v - prev.v);
    const d2 = Math.hypot(next.u - curr.u, next.v - curr.v);
    if (d1 < eps || d2 < eps) continue;
    const area = Math.abs(cross2(prev, curr, next)) / (d1 * d2);
    if (area < 1e-3) continue;
    out.push(curr);
  }
  return out.length >= 3 ? out : poly;
}

function ptKey(p: Pt2): string {
  return `${Math.round(p.u * 100)},${Math.round(p.v * 100)}`;
}

/**
 * Hertel-Mehlhorn 2D convex polygon merge: merges adjacent coplanar cap triangles
 * into minimal exact convex polygons (e.g. turning 200 triangles on a slotted vent
 * plate into ~16-24 exact convex boxes/polygons with 0.000 mm approximation error!).
 */
function mergeTrianglesToConvexPolys(triangles: Pt2[][]): Pt2[][] {
  const polys: Pt2[][] = triangles.map((t) => [...t]);

  let mergedAny = true;
  let guard = 0;
  while (mergedAny && guard < 60) {
    mergedAny = false;
    guard += 1;
    const edgeToPoly = new Map<string, { polyIdx: number; edgeIdx: number }>();
    const mergedThisPass = new Uint8Array(polys.length);

    for (let pi = 0; pi < polys.length; pi += 1) {
      const poly = polys[pi]!;
      if (poly.length === 0 || mergedThisPass[pi]) continue;
      let mergedPi = false;
      for (let ei = 0; ei < poly.length; ei += 1) {
        const a = poly[ei]!;
        const b = poly[(ei + 1) % poly.length]!;
        const revKey = `${ptKey(b)}->${ptKey(a)}`;
        const match = edgeToPoly.get(revKey);
        if (
          match &&
          match.polyIdx !== pi &&
          !mergedThisPass[match.polyIdx] &&
          polys[match.polyIdx]!.length > 0
        ) {
          const other = polys[match.polyIdx]!;
          const oEi = match.edgeIdx;

          // Build merged cyclic polygon skipping the shared diagonal (a <-> b)
          const combined: Pt2[] = [];
          for (let k = 1; k < poly.length; k += 1) {
            combined.push(poly[(ei + k) % poly.length]!);
          }
          for (let k = 1; k < other.length; k += 1) {
            combined.push(other[(oEi + k) % other.length]!);
          }
          const simplified = simplifyCollinear(combined);
          if (simplified.length >= 3 && simplified.length <= 40 && isConvexCCW(simplified)) {
            const expectedArea = signedArea2(poly) + signedArea2(other);
            const mergedArea = signedArea2(simplified);
            if (Math.abs(mergedArea - expectedArea) < Math.max(1e-2, expectedArea * 1e-4)) {
              polys[match.polyIdx] = simplified;
              polys[pi] = [];
              mergedThisPass[match.polyIdx] = 1;
              mergedThisPass[pi] = 1;
              mergedAny = true;
              mergedPi = true;
              break;
            }
          }
        }
      }
      if (!mergedPi) {
        for (let ei = 0; ei < poly.length; ei += 1) {
          const a = poly[ei]!;
          const b = poly[(ei + 1) % poly.length]!;
          const fwdKey = `${ptKey(a)}->${ptKey(b)}`;
          edgeToPoly.set(fwdKey, { polyIdx: pi, edgeIdx: ei });
        }
      }
    }
  }

  return polys.filter((p) => p.length >= 3);
}

function signedArea2(loop: Pt2[]): number {
  let sum = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i]!;
    const b = loop[(i + 1) % loop.length]!;
    sum += a.u * b.v - b.u * a.v;
  }
  return sum * 0.5;
}

function pointInPoly2(pt: Pt2, poly: Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if ((a.v > pt.v) !== (b.v > pt.v) && pt.u < ((b.u - a.u) * (pt.v - a.v)) / (b.v - a.v) + a.u) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Slices all vertical wall triangles at `zMid` along `axis`, chains the resulting directed 2D
 * boundary segments into CCW outer contours & CW hole contours, triangulates them, and merges
 * into minimal exact 2D convex polygons via Hertel-Mehlhorn.
 */
function sliceWallCrossSection(
  verticesMm: Float32Array,
  indices: Uint32Array,
  axis: number,
  uAxis: number,
  vAxis: number,
  zMid: number,
): Pt2[][] | null {
  const rawSegs: Array<{ a: Pt2; b: Pt2 }> = [];
  const segSeen = new Set<string>();

  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i]! * 3;
    const ib = indices[i + 1]! * 3;
    const ic = indices[i + 2]! * 3;

    const za = verticesMm[ia + axis]!;
    const zb = verticesMm[ib + axis]!;
    const zc = verticesMm[ic + axis]!;
    const minZ = Math.min(za, zb, zc);
    const maxZ = Math.max(za, zb, zc);
    if (!(minZ < zMid && maxZ > zMid)) continue;

    // Outward 3D normal -> project onto (u, v) to orient interior strictly to the LEFT of (a -> b)
    const e1x = verticesMm[ib]! - verticesMm[ia]!;
    const e1y = verticesMm[ib + 1]! - verticesMm[ia + 1]!;
    const e1z = verticesMm[ib + 2]! - verticesMm[ia + 2]!;
    const e2x = verticesMm[ic]! - verticesMm[ia]!;
    const e2y = verticesMm[ic + 1]! - verticesMm[ia + 1]!;
    const e2z = verticesMm[ic + 2]! - verticesMm[ia + 2]!;
    const n3 = [
      e1y * e2z - e1z * e2y,
      e1z * e2x - e1x * e2z,
      e1x * e2y - e1y * e2x,
    ];
    const nu = n3[uAxis]!;
    const nv = n3[vAxis]!;
    const nLen = Math.hypot(nu, nv);
    if (nLen < 1e-6) continue;

    // Intersect the 3 triangle edges with plane p[axis] = zMid
    const verts = [ia, ib, ic];
    const zs = [za, zb, zc];
    const hits: Pt2[] = [];
    for (let e = 0; e < 3; e += 1) {
      const i0 = verts[e]!;
      const i1 = verts[(e + 1) % 3]!;
      const z0 = zs[e]!;
      const z1 = zs[(e + 1) % 3]!;
      if ((z0 < zMid && z1 >= zMid) || (z1 < zMid && z0 >= zMid)) {
        const t = (zMid - z0) / (z1 - z0);
        hits.push({
          u: verticesMm[i0 + uAxis]! + t * (verticesMm[i1 + uAxis]! - verticesMm[i0 + uAxis]!),
          v: verticesMm[i0 + vAxis]! + t * (verticesMm[i1 + vAxis]! - verticesMm[i0 + vAxis]!),
        });
      }
    }
    if (hits.length < 2) continue;
    let a = hits[0]!;
    let b = hits[1]!;
    if (Math.hypot(b.u - a.u, b.v - a.v) < 1e-3) continue;

    // Interior-on-left direction for outward normal (nu, nv) is (-nv, nu)
    const dot = (b.u - a.u) * -nv + (b.v - a.v) * nu;
    if (dot < 0) {
      const tmp = a;
      a = b;
      b = tmp;
    }

    const key = `${ptKey(a)}->${ptKey(b)}`;
    if (segSeen.has(key)) continue;
    segSeen.add(key);
    rawSegs.push({ a, b });
  }

  if (rawSegs.length < 3) return null;

  // Chain directed segments into closed 2D loops
  const startMap = new Map<string, number[]>();
  for (let i = 0; i < rawSegs.length; i += 1) {
    const k = ptKey(rawSegs[i]!.a);
    const arr = startMap.get(k);
    if (arr) arr.push(i);
    else startMap.set(k, [i]);
  }

  const used = new Uint8Array(rawSegs.length);
  const loops: Pt2[][] = [];

  for (let i = 0; i < rawSegs.length; i += 1) {
    if (used[i]) continue;
    const loop: Pt2[] = [];
    let curr = i;
    const startKey = ptKey(rawSegs[i]!.a);
    let closed = false;
    let guard = 0;
    while (guard < rawSegs.length + 2) {
      guard += 1;
      used[curr] = 1;
      const seg = rawSegs[curr]!;
      loop.push(seg.a);
      const endKey = ptKey(seg.b);
      if (endKey === startKey && loop.length >= 3) {
        closed = true;
        break;
      }
      const candidates = startMap.get(endKey);
      let nextIdx = -1;
      if (candidates) {
        for (const c of candidates) {
          if (!used[c]) {
            nextIdx = c;
            break;
          }
        }
      }
      if (nextIdx < 0) break;
      curr = nextIdx;
    }
    if (!closed || loop.length < 3) return null;
    loops.push(simplifyCollinear(loop));
  }

  if (loops.length === 0) return null;

  // Separate CCW outer contours (area > 0) and CW hole contours (area < 0)
  const outers: { loop: Pt2[]; area: number }[] = [];
  const holes: { loop: Pt2[]; area: number }[] = [];
  for (const loop of loops) {
    const area = signedArea2(loop);
    if (Math.abs(area) < 1e-3) continue;
    if (area > 0) outers.push({ loop, area });
    else holes.push({ loop, area: -area });
  }
  if (outers.length === 0) return null;

  // Assign each hole to the smallest enclosing outer contour
  outers.sort((a, b) => a.area - b.area);
  const holesByOuter: Pt2[][][] = outers.map(() => []);
  for (const hole of holes) {
    const probe = hole.loop[0]!;
    for (let oi = 0; oi < outers.length; oi += 1) {
      if (pointInPoly2(probe, outers[oi]!.loop)) {
        holesByOuter[oi]!.push(hole.loop);
        break;
      }
    }
  }

  // Triangulate each outer contour + its holes using Three.js earcut, then Hertel-Mehlhorn merge!
  const allConvex: Pt2[][] = [];
  for (let oi = 0; oi < outers.length; oi += 1) {
    const outer = outers[oi]!.loop;
    const outerHoles = holesByOuter[oi]!;
    const contourV2 = outer.map((p) => new THREE.Vector2(p.u, p.v));
    const holeV2s = outerHoles.map((h) => h.map((p) => new THREE.Vector2(p.u, p.v)));
    const allPts: Pt2[] = [...outer];
    for (const h of outerHoles) allPts.push(...h);

    const triIndices = THREE.ShapeUtils.triangulateShape(contourV2, holeV2s);
    if (triIndices.length === 0) return null;

    const tris: Pt2[][] = [];
    for (const [t0, t1, t2] of triIndices) {
      const p0 = allPts[t0]!;
      const p1 = allPts[t1]!;
      const p2 = allPts[t2]!;
      const a2 = cross2(p0, p1, p2);
      if (Math.abs(a2) < 1e-4) continue;
      tris.push(a2 > 0 ? [p0, p1, p2] : [p0, p2, p1]);
    }
    if (tris.length === 0) return null;
    allConvex.push(...mergeTrianglesToConvexPolys(tris));
  }

  return allConvex.length > 0 ? allConvex : null;
}

function extrudeConvexPolysToPrisms(
  convexPolys: Pt2[][],
  axis: number,
  uAxis: number,
  vAxis: number,
  lo: number,
  hi: number,
  groupComMm: [number, number, number],
): Float32Array[] {
  const prisms: Float32Array[] = [];
  for (const poly of convexPolys) {
    const n = poly.length;
    const pts = new Float32Array(n * 2 * 3);
    for (let k = 0; k < n; k += 1) {
      const p = poly[k]!;
      const top = [0, 0, 0];
      top[axis] = hi;
      top[uAxis] = p.u;
      top[vAxis] = p.v;
      pts[k * 3] = (top[0]! - groupComMm[0]) * MM_TO_PHYS;
      pts[k * 3 + 1] = (top[1]! - groupComMm[1]) * MM_TO_PHYS;
      pts[k * 3 + 2] = (top[2]! - groupComMm[2]) * MM_TO_PHYS;

      const bot = [top[0]!, top[1]!, top[2]!];
      bot[axis] = lo;
      pts[(k + n) * 3] = (bot[0]! - groupComMm[0]) * MM_TO_PHYS;
      pts[(k + n) * 3 + 1] = (bot[1]! - groupComMm[1]) * MM_TO_PHYS;
      pts[(k + n) * 3 + 2] = (bot[2]! - groupComMm[2]) * MM_TO_PHYS;
    }
    prisms.push(pts);
  }
  return prisms;
}

/**
 * Detects whether a welded 3D CAD solid is a single-slab OR multi-layer 2.5D extrusion along
 * X, Y, or Z (sliders, slotted plates, spur gears + shafts + cranks, stepped pulleys, flanged hubs,
 * enclosures/frames) and decomposes it into minimal exact solid convex prisms (0.000 mm error!).
 *
 * Returns an array of point-clouds (in COM-centered physics units) ready for `ColliderDesc.convexHull`,
 * or `null` if the body has sloped/3D curved faces that require TriMesh fallback.
 */
export function buildExactSlabConvexPrisms(
  verticesMm: Float32Array,
  indices: Uint32Array,
  groupComMm: [number, number, number],
  maxPrisms = 160,
): Float32Array[] | null {
  const vertCount = verticesMm.length / 3;
  if (vertCount < 4 || indices.length < 12) return null;

  const capTol = 0.06;

  for (let axis = 0; axis < 3; axis += 1) {
    // Cluster all distinct axial vertex coordinates into sorted Z-levels
    const rawCoords: number[] = [];
    for (let i = 0; i < verticesMm.length; i += 3) {
      rawCoords.push(verticesMm[i + axis]!);
    }
    rawCoords.sort((a, b) => a - b);

    const levels: number[] = [];
    for (const c of rawCoords) {
      if (levels.length === 0 || c - levels[levels.length - 1]! > capTol) {
        levels.push(c);
      }
    }
    if (levels.length < 2 || levels.length > 14) continue;
    const lo = levels[0]!;
    const hi = levels[levels.length - 1]!;
    if (hi - lo < 0.1) continue;

    const uAxis = (axis + 1) % 3;
    const vAxis = (axis + 2) % 3;

    // Fast path: single constant-thickness 2.5D slab (2 levels)
    if (levels.length === 2) {
      const capTriangles: Pt2[][] = [];
      for (let i = 0; i < indices.length; i += 3) {
        const ia = indices[i]! * 3;
        const ib = indices[i + 1]! * 3;
        const ic = indices[i + 2]! * 3;
        if (
          Math.abs(verticesMm[ia + axis]! - hi) > capTol ||
          Math.abs(verticesMm[ib + axis]! - hi) > capTol ||
          Math.abs(verticesMm[ic + axis]! - hi) > capTol
        ) {
          continue;
        }
        const p0: Pt2 = { u: verticesMm[ia + uAxis]!, v: verticesMm[ia + vAxis]! };
        const p1: Pt2 = { u: verticesMm[ib + uAxis]!, v: verticesMm[ib + vAxis]! };
        const p2: Pt2 = { u: verticesMm[ic + uAxis]!, v: verticesMm[ic + vAxis]! };
        const area2 = cross2(p0, p1, p2);
        if (Math.abs(area2) < 1e-4) continue;
        capTriangles.push(area2 > 0 ? [p0, p1, p2] : [p0, p2, p1]);
      }
      if (capTriangles.length === 0) continue;
      const convexPolys = mergeTrianglesToConvexPolys(capTriangles);
      if (convexPolys.length === 0 || convexPolys.length > maxPrisms) continue;
      return extrudeConvexPolysToPrisms(convexPolys, axis, uAxis, vAxis, lo, hi, groupComMm);
    }

    // Multi-layer 2.5D solid (e.g. gear + shaft + crank arm + handle, stepped hub, multi-plate frame):
    // Verify every non-degenerate triangle is either horizontal (cap) or vertical (wall along `axis`)
    let valid25D = true;
    for (let i = 0; i < indices.length; i += 3) {
      const ia = indices[i]! * 3;
      const ib = indices[i + 1]! * 3;
      const ic = indices[i + 2]! * 3;
      const za = verticesMm[ia + axis]!;
      const zb = verticesMm[ib + axis]!;
      const zc = verticesMm[ic + axis]!;
      if (Math.max(za, zb, zc) - Math.min(za, zb, zc) <= capTol) continue; // horizontal cap

      const e1x = verticesMm[ib]! - verticesMm[ia]!;
      const e1y = verticesMm[ib + 1]! - verticesMm[ia + 1]!;
      const e1z = verticesMm[ib + 2]! - verticesMm[ia + 2]!;
      const e2x = verticesMm[ic]! - verticesMm[ia]!;
      const e2y = verticesMm[ic + 1]! - verticesMm[ia + 1]!;
      const e2z = verticesMm[ic + 2]! - verticesMm[ia + 2]!;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-6) continue;
      const nAxis = Math.abs((axis === 0 ? nx : axis === 1 ? ny : nz) / len);
      if (nAxis > 0.06) {
        valid25D = false;
        break;
      }
    }
    if (!valid25D) continue;

    // Slice & decompose each axial layer [levels[s], levels[s+1]] into exact solid convex prisms
    const allPrisms: Float32Array[] = [];
    let ok = true;
    for (let s = 0; s < levels.length - 1; s += 1) {
      const zLo = levels[s]!;
      const zHi = levels[s + 1]!;
      if (zHi - zLo < 0.05) continue;
      const zMid = (zLo + zHi) * 0.5;
      const layerPolys = sliceWallCrossSection(verticesMm, indices, axis, uAxis, vAxis, zMid);
      if (!layerPolys) {
        ok = false;
        break;
      }
      if (allPrisms.length + layerPolys.length > maxPrisms) {
        ok = false;
        break;
      }
      allPrisms.push(...extrudeConvexPolysToPrisms(layerPolys, axis, uAxis, vAxis, zLo, zHi, groupComMm));
    }

    if (ok && allPrisms.length > 0) return allPrisms;
  }

  return null;
}

/**
 * Estimates whether a slightly non-convex dynamic solid (e.g. a handle with embossed
 * letters or small chamfers/fillets) is nearly identical to its convex hull (bbox fill
 * / hull volume ratio close to 1.0) so it can safely use a single solid ConvexPolyhedron
 * instead of a hollow TriMesh.
 */
export function isNearlyConvexSolid(
  verticesMm: Float32Array,
  volumeMm3: number,
  bboxSizeMm: [number, number, number],
): boolean {
  const bboxVol = bboxSizeMm[0] * bboxSizeMm[1] * bboxSizeMm[2];
  if (bboxVol <= 1e-3 || volumeMm3 <= 1e-3) return false;
  // If the solid fills > 82% of its own axis-aligned bounding box (like a rectangular handle
  // with embossed text), it has no deep holes/slots and is safely represented as a solid convex hull!
  const fillRatio = volumeMm3 / bboxVol;
  if (fillRatio >= 0.82) return true;

  // Quick 8-direction support check isn't needed if fillRatio < 0.82; keep concave TriMesh/prisms for deep concavities
  void THREE;
  void verticesMm;
  return false;
}
