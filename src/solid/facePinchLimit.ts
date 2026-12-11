import type { TessellatedFaceMesh, TessellatedSolid } from '../kernel/adapter';

type Vec3 = [number, number, number];
type Vec2 = [number, number];

interface HalfPlane2D {
  /** Unit normal in the target face's 2D tangent frame (u, v). */
  a: number;
  b: number;
  /** Rate of half-plane shift per mm of signed offset along the face's outward normal. */
  s: number;
  /** Initial signed distance from face origin at d = 0 (positive = inside). */
  r: number;
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3(v: Vec3): Vec3 | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len < 1e-9) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function facePlane(face: TessellatedFaceMesh): { origin: Vec3; normal: Vec3 } | null {
  const frame = face.signature?.frame;
  if (frame && frame.length >= 6) {
    const n = norm3([frame[3], frame[4], frame[5]]);
    if (n) return { origin: [frame[0], frame[1], frame[2]], normal: n };
  }
  const pos = face.positions;
  const nrm = face.normals;
  if (pos.length < 9) return null;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  const count = Math.floor(pos.length / 3);
  for (let i = 0; i < count; i += 1) {
    cx += pos[i * 3];
    cy += pos[i * 3 + 1];
    cz += pos[i * 3 + 2];
  }
  const origin: Vec3 = [cx / count, cy / count, cz / count];
  if (nrm.length >= 3) {
    const n = norm3([nrm[0], nrm[1], nrm[2]]);
    if (n) return { origin, normal: n };
  }
  const a: Vec3 = [pos[0], pos[1], pos[2]];
  const b: Vec3 = [pos[3], pos[4], pos[5]];
  const c: Vec3 = [pos[6], pos[7], pos[8]];
  const n = norm3(cross3(sub3(b, a), sub3(c, a)));
  return n ? { origin, normal: n } : null;
}

function uniqueVertices(positions: Float32Array): Vec3[] {
  const out: Vec3[] = [];
  const seen = new Set<string>();
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    const key = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([x, y, z]);
  }
  return out;
}

function sharesVertex(vertsA: readonly Vec3[], positionsB: Float32Array, tolSq = 0.02 * 0.02): boolean {
  for (let i = 0; i + 2 < positionsB.length; i += 3) {
    const bx = positionsB[i];
    const by = positionsB[i + 1];
    const bz = positionsB[i + 2];
    for (let j = 0; j < vertsA.length; j += 1) {
      const dx = vertsA[j][0] - bx;
      const dy = vertsA[j][1] - by;
      const dz = vertsA[j][2] - bz;
      if (dx * dx + dy * dy + dz * dz <= tolSq) return true;
    }
  }
  return false;
}

function clipPolygonHalfPlane(poly: Vec2[], a: number, b: number, c: number): Vec2[] {
  if (poly.length < 3) return [];
  const out: Vec2[] = [];
  const evalPt = (p: Vec2) => a * p[0] + b * p[1] + c;
  let prev = poly[poly.length - 1];
  let prevVal = evalPt(prev);
  for (let i = 0; i < poly.length; i += 1) {
    const curr = poly[i];
    const currVal = evalPt(curr);
    const prevIn = prevVal >= 0;
    const currIn = currVal >= 0;
    if (prevIn && currIn) {
      out.push(curr);
    } else if (prevIn && !currIn) {
      const denom = prevVal - currVal;
      if (Math.abs(denom) > 1e-15) {
        const t = prevVal / denom;
        out.push([prev[0] + (curr[0] - prev[0]) * t, prev[1] + (curr[1] - prev[1]) * t]);
      }
    } else if (!prevIn && currIn) {
      const denom = prevVal - currVal;
      if (Math.abs(denom) > 1e-15) {
        const t = prevVal / denom;
        out.push([prev[0] + (curr[0] - prev[0]) * t, prev[1] + (curr[1] - prev[1]) * t]);
      }
      out.push(curr);
    }
    prev = curr;
    prevVal = currVal;
  }
  return out;
}

function polygonArea2D(poly: readonly Vec2[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) * 0.5;
}

function findTargetFace(
  solid: TessellatedSolid,
  face: { faceName: string; pickToken?: string; origin?: Vec3 },
): TessellatedFaceMesh | null {
  if (face.pickToken) {
    const byToken = solid.faces.find((f) => f.pickToken === face.pickToken);
    if (byToken) return byToken;
  }
  const byName = solid.faces.filter((f) => f.faceName && f.faceName === face.faceName);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1 && face.origin) {
    let best = byName[0];
    let bestD2 = Infinity;
    for (const candidate of byName) {
      const c = candidate.signature?.centroid;
      if (!c) continue;
      const dx = c[0] - face.origin[0];
      const dy = c[1] - face.origin[1];
      const dz = c[2] - face.origin[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = candidate;
      }
    }
    return best;
  }
  return byName[0] ?? null;
}

/**
 * Computes the exact signed offset distance (in mm along the face's outward normal)
 * at which a planar face pinches down to zero area (an edge or point) due to
 * converging adjacent slanted/chamfered walls.
 *
 * Returns `null` when the face does not converge to zero in `direction` (e.g. orthogonal
 * walls, diverging walls, or parallel-bounded walls that keep constant width).
 */
export function computeFacePinchLimit(
  solid: TessellatedSolid | undefined | null,
  face: { faceName: string; pickToken?: string; origin?: Vec3 } | null | undefined,
  direction: 1 | -1,
): number | null {
  if (!solid || !face) return null;
  const target = findTargetFace(solid, face);
  if (!target || target.geomType !== 'plane') return null;

  const plane = facePlane(target);
  if (!plane) return null;
  const verts = uniqueVertices(target.positions);
  if (verts.length < 3) return null;

  const n = plane.normal;
  const o = plane.origin;
  const ref: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  const u = norm3(cross3(ref, n));
  if (!u) return null;
  const v = cross3(n, u);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const pt of verts) {
    const d = sub3(pt, o);
    const pu = dot3(d, u);
    const pv = dot3(d, v);
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
  }
  const faceExtent = Math.max(maxU - minU, maxV - minV, 1e-3);

  const neighborNameSet = new Set(target.signature?.neighborNames ?? []);
  const planes: HalfPlane2D[] = [];

  for (const nb of solid.faces) {
    if (nb === target || nb.geomType !== 'plane') continue;
    const isNamedNeighbor = Boolean(nb.faceName && neighborNameSet.has(nb.faceName));
    if (!isNamedNeighbor && !sharesVertex(verts, nb.positions)) continue;

    const nbPlane = facePlane(nb);
    if (!nbPlane) continue;
    const align = Math.abs(dot3(nbPlane.normal, n));
    if (align > 0.9995) continue;

    let minSigned = Infinity;
    let maxSigned = -Infinity;
    for (const pt of verts) {
      const sd = dot3(sub3(pt, nbPlane.origin), nbPlane.normal);
      if (sd < minSigned) minSigned = sd;
      if (sd > maxSigned) maxSigned = sd;
    }

    let k: Vec3;
    const sideTol = 1e-2;
    if (minSigned >= -sideTol && maxSigned > 1e-3) {
      k = nbPlane.normal;
    } else if (maxSigned <= sideTol && minSigned < -1e-3) {
      k = [-nbPlane.normal[0], -nbPlane.normal[1], -nbPlane.normal[2]];
    } else {
      // Plane cuts across the face (e.g. inner hole or concave reflex corner) — not an outer bound.
      continue;
    }

    const aRaw = dot3(u, k);
    const bRaw = dot3(v, k);
    const abLen = Math.hypot(aRaw, bRaw);
    if (abLen < 1e-6) continue;

    const hp: HalfPlane2D = {
      a: aRaw / abLen,
      b: bRaw / abLen,
      s: dot3(n, k) / abLen,
      r: dot3(sub3(o, nbPlane.origin), k) / abLen,
    };

    const dup = planes.some(
      (p) =>
        Math.abs(p.a - hp.a) < 1e-4 &&
        Math.abs(p.b - hp.b) < 1e-4 &&
        Math.abs(p.s - hp.s) < 1e-4 &&
        Math.abs(p.r - hp.r) < 1e-2,
    );
    if (!dup) planes.push(hp);
  }

  if (planes.length < 2) return null;

  // At least one bounding wall must move inward in the requested offset direction.
  const hasConvergingWall = planes.some((p) => p.s * direction < -1e-4);
  if (!hasConvergingWall) return null;

  const boxHalf = Math.max(faceExtent * 1000, 1e6);
  const areaAt = (d: number): number => {
    let poly: Vec2[] = [
      [-boxHalf, -boxHalf],
      [boxHalf, -boxHalf],
      [boxHalf, boxHalf],
      [-boxHalf, boxHalf],
    ];
    for (let i = 0; i < planes.length; i += 1) {
      const p = planes[i];
      poly = clipPolygonHalfPlane(poly, p.a, p.b, p.r + p.s * d);
      if (poly.length < 3) return 0;
    }
    return polygonArea2D(poly);
  };

  const baseArea = areaAt(0);
  if (baseArea <= 1e-5) return null;
  const zeroAreaEps = Math.min(1e-7, baseArea * 1e-8);

  const maxProbe = Math.max(faceExtent * 100, 5000);
  let lo = 0;
  let hi = Math.max(faceExtent * 0.05, 0.25);
  while (hi < maxProbe && areaAt(direction * hi) > zeroAreaEps) {
    lo = hi;
    hi = Math.min(maxProbe, hi * 2);
  }
  if (areaAt(direction * hi) > zeroAreaEps) return null;

  for (let iter = 0; iter < 44; iter += 1) {
    const mid = (lo + hi) * 0.5;
    if (areaAt(direction * mid) > zeroAreaEps) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const limit = direction * ((lo + hi) * 0.5);
  return Number.isFinite(limit) && Math.abs(limit) > 1e-4 ? limit : null;
}
