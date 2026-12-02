import * as THREE from 'three';
import type { TessellatedSolid } from '../kernel/adapter';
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

function posKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 500)},${Math.round(y * 500)},${Math.round(z * 500)}`;
}

interface Tri {
  v0: Vec3;
  v1: Vec3;
  v2: Vec3;
  n0: Vec3;
  n1: Vec3;
  n2: Vec3;
  side: 1 | -1;
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Clip a triangle against signed plane h(p) = (p - origin) · d, returning sub-triangles with side (+1 or -1). */
function splitTriByPlane(
  v0: Vec3,
  v1: Vec3,
  v2: Vec3,
  n0: Vec3,
  n1: Vec3,
  n2: Vec3,
  origin: Vec3,
  d: Vec3,
  outPartingEdges: number[],
): Tri[] {
  const h0 = (v0[0] - origin[0]) * d[0] + (v0[1] - origin[1]) * d[1] + (v0[2] - origin[2]) * d[2];
  const h1 = (v1[0] - origin[0]) * d[0] + (v1[1] - origin[1]) * d[1] + (v1[2] - origin[2]) * d[2];
  const h2 = (v2[0] - origin[0]) * d[0] + (v2[1] - origin[1]) * d[1] + (v2[2] - origin[2]) * d[2];
  const EPS = 1e-4;
  if (h0 >= -EPS && h1 >= -EPS && h2 >= -EPS) {
    return [{ v0, v1, v2, n0, n1, n2, side: 1 }];
  }
  if (h0 <= EPS && h1 <= EPS && h2 <= EPS) {
    return [{ v0, v1, v2, n0, n1, n2, side: -1 }];
  }

  const pts = [
    { v: v0, n: n0, h: h0 },
    { v: v1, n: n1, h: h1 },
    { v: v2, n: n2, h: h2 },
  ];
  const pos: typeof pts = [];
  const neg: typeof pts = [];
  const cuts: Vec3[] = [];

  for (let i = 0; i < 3; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % 3];
    if (a.h >= 0) pos.push(a);
    else neg.push(a);
    if ((a.h > 0 && b.h < 0) || (a.h < 0 && b.h > 0)) {
      const t = a.h / (a.h - b.h);
      const cv = lerp3(a.v, b.v, t);
      const cn = unit3(lerp3(a.n, b.n, t), a.n);
      const cut = { v: cv, n: cn, h: 0 };
      pos.push(cut);
      neg.push(cut);
      cuts.push(cv);
    }
  }
  if (cuts.length === 2) {
    outPartingEdges.push(cuts[0][0], cuts[0][1], cuts[0][2], cuts[1][0], cuts[1][1], cuts[1][2]);
  }

  const out: Tri[] = [];
  const fan = (poly: typeof pts, side: 1 | -1) => {
    for (let i = 1; i + 1 < poly.length; i += 1) {
      out.push({
        v0: poly[0].v,
        v1: poly[i].v,
        v2: poly[i + 1].v,
        n0: poly[0].n,
        n1: poly[i].n,
        n2: poly[i + 1].n,
        side,
      });
    }
  };
  fan(pos, 1);
  fan(neg, -1);
  return out;
}

/**
 * Exact, instantaneous (<1 ms) Three.js mesh preview for Solid Draft (Fixed Plane & Parting Line).
 * Displaces shared vertices of drafted faces by solving the exact 2D plane-intersection equations
 * perpendicular to the pull direction, keeping the entire body watertight and smooth-shaded.
 */
export function buildDraftPreviewMesh(
  solid: TessellatedSolid,
  spec: {
    faceNames: string[];
    neutralOrigin: Vec3;
    pullDirection: Vec3;
    angleDeg: number;
    angle2Deg: number;
    direction: DraftDirectionMode;
    angleMode: DraftAngleMode;
    tangentChain: boolean;
  },
): DraftPreviewMeshResult | null {
  if (!solid || solid.faces.length === 0 || spec.faceNames.length === 0) return null;
  const d = unit3(spec.pullDirection, [0, 0, 1]);
  const origin = spec.neutralOrigin;

  // Build selected face set (with optional G1 tangent chain expansion on the tessellated solid).
  const draftedFaceSet = new Set<string>(spec.faceNames);
  if (spec.tangentChain) {
    const vertToFaces = new Map<string, { faceName: string; normal: Vec3 }[]>();
    for (const face of solid.faces) {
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
        list.push({ faceName: face.faceName, normal: n });
      }
    }
    const queue = [...draftedFaceSet];
    while (queue.length > 0) {
      const curName = queue.shift()!;
      const curFace = solid.faces.find((f) => f.faceName === curName);
      if (!curFace) continue;
      const pos = curFace.positions;
      const norm = curFace.normals;
      for (let i = 0; i < pos.length; i += 3) {
        const k = posKey(pos[i], pos[i + 1], pos[i + 2]);
        const peers = vertToFaces.get(k);
        if (!peers || peers.length < 2) continue;
        const n1 = unit3([norm[i], norm[i + 1], norm[i + 2]], [0, 0, 1]);
        for (const p of peers) {
          if (draftedFaceSet.has(p.faceName)) continue;
          if (dot3(n1, p.normal) > 0.992 && Math.abs(dot3(p.normal, d)) < 0.96) {
            draftedFaceSet.add(p.faceName);
            queue.push(p.faceName);
          }
        }
      }
    }
  }

  // Check if any drafted face crosses the neutral plane.
  let crossesPlane = false;
  for (const face of solid.faces) {
    if (!draftedFaceSet.has(face.faceName)) continue;
    let minH = Infinity;
    let maxH = -Infinity;
    const pos = face.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const h = (pos[i] - origin[0]) * d[0] + (pos[i + 1] - origin[1]) * d[1] + (pos[i + 2] - origin[2]) * d[2];
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
    if (minH < -1e-2 && maxH > 1e-2) {
      crossesPlane = true;
      break;
    }
  }

  const rad1 = (spec.angleDeg * Math.PI) / 180;
  const rad2 = ((spec.direction === 'symmetric' ? spec.angleDeg : spec.angle2Deg) * Math.PI) / 180;

  // Build vertex -> drafted face horizontal normals constraint map.
  // Each entry stores { r: horizontal unit normal, rad1Eff, rad2Eff }.
  const vertConstraints = new Map<string, { r: Vec3; rad1Eff: number; rad2Eff: number }[]>();
  const addConstraint = (k: string, n: Vec3) => {
    const nd = dot3(n, d);
    const rx = n[0] - d[0] * nd;
    const ry = n[1] - d[1] * nd;
    const rz = n[2] - d[2] * nd;
    const rl = Math.hypot(rx, ry, rz);
    if (rl < 1e-4) return;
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
  };

  for (const face of solid.faces) {
    if (!draftedFaceSet.has(face.faceName)) continue;
    const pos = face.positions;
    const norm = face.normals;
    for (let i = 0; i < pos.length; i += 3) {
      const k = posKey(pos[i], pos[i + 1], pos[i + 2]);
      const n = unit3([norm[i], norm[i + 1], norm[i + 2]], [0, 0, 1]);
      addConstraint(k, n);
    }
  }

  const displace = (p: Vec3, side: 1 | -1): Vec3 => {
    const h = (p[0] - origin[0]) * d[0] + (p[1] - origin[1]) * d[1] + (p[2] - origin[2]) * d[2];
    if (Math.abs(h) < 1e-5) return p;
    if (crossesPlane && spec.direction === 'oneSide' && side < 0) return p;
    const k = posKey(p[0], p[1], p[2]);
    const list = vertConstraints.get(k);
    if (!list || list.length === 0) return p;

    const deltaFor = (item: { rad1Eff: number; rad2Eff: number }): number => {
      if (crossesPlane && spec.direction !== 'oneSide') {
        return side >= 0 ? -h * Math.tan(item.rad1Eff) : h * Math.tan(item.rad2Eff);
      }
      return -h * Math.tan(item.rad1Eff);
    };

    if (list.length === 1) {
      const delta = deltaFor(list[0]);
      const r = list[0].r;
      return [p[0] + r[0] * delta, p[1] + r[1] * delta, p[2] + r[2] * delta];
    }

    // 2+ non-parallel drafted faces meeting at a corner edge: exact 2x2 plane intersection perpendicular to d.
    const r1 = list[0].r;
    const r2 = list[1].r;
    const d1 = deltaFor(list[0]);
    const d2 = deltaFor(list[1]);
    const c = dot3(r1, r2);
    const det = 1 - c * c;
    if (det > 1e-4) {
      const a = (d1 - c * d2) / det;
      const b = (d2 - c * d1) / det;
      return [
        p[0] + r1[0] * a + r2[0] * b,
        p[1] + r1[1] * a + r2[1] * b,
        p[2] + r1[2] * a + r2[2] * b,
      ];
    }
    return [p[0] + r1[0] * d1, p[1] + r1[1] * d1, p[2] + r1[2] * d1];
  };

  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outLines: number[] = [];
  const shouldSplit = crossesPlane;

  for (const face of solid.faces) {
    const isDrafted = draftedFaceSet.has(face.faceName);
    const pos = face.positions;
    const norm = face.normals;
    const idx = face.indices;
    const isCurved = face.geomType && face.geomType !== 'plane';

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

      const tris = shouldSplit
        ? splitTriByPlane(v0, v1, v2, n0, n1, n2, origin, d, isDrafted ? outLines : [])
        : [{ v0, v1, v2, n0, n1, n2, side: 1 as const }];

      for (const tri of tris) {
        const p0 = displace(tri.v0, tri.side);
        const p1 = displace(tri.v1, tri.side);
        const p2 = displace(tri.v2, tri.side);
        outPos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);

        if (isCurved && isDrafted) {
          const effRad =
            crossesPlane && spec.direction !== 'oneSide'
              ? tri.side >= 0
                ? rad1
                : -rad2
              : crossesPlane && spec.direction === 'oneSide' && tri.side < 0
                ? 0
                : rad1;
          const tiltNorm = (n: Vec3): Vec3 => {
            const c = Math.cos(effRad);
            const s = Math.sin(effRad);
            return unit3([n[0] * c + d[0] * s, n[1] * c + d[1] * s, n[2] * c + d[2] * s], n);
          };
          const tn0 = tiltNorm(tri.n0);
          const tn1 = tiltNorm(tri.n1);
          const tn2 = tiltNorm(tri.n2);
          outNorm.push(tn0[0], tn0[1], tn0[2], tn1[0], tn1[1], tn1[2], tn2[0], tn2[1], tn2[2]);
        } else {
          // Exact geometric triangle normal for planar faces.
          const ex = p1[0] - p0[0];
          const ey = p1[1] - p0[1];
          const ez = p1[2] - p0[2];
          const fx = p2[0] - p0[0];
          const fy = p2[1] - p0[1];
          const fz = p2[2] - p0[2];
          const nx = ey * fz - ez * fy;
          const ny = ez * fx - ex * fz;
          const nz = ex * fy - ey * fx;
          const fn = unit3([nx, ny, nz], tri.n0);
          outNorm.push(fn[0], fn[1], fn[2], fn[0], fn[1], fn[2], fn[0], fn[1], fn[2]);
        }
      }
    }
  }

  // Transform all model edges with the exact same displacement (and split across neutral plane if needed).
  for (const edge of solid.edges) {
    const pts = edge.points;
    for (let i = 0; i + 5 < pts.length; i += 3) {
      const a: Vec3 = [pts[i], pts[i + 1], pts[i + 2]];
      const b: Vec3 = [pts[i + 3], pts[i + 4], pts[i + 5]];
      const ha = (a[0] - origin[0]) * d[0] + (a[1] - origin[1]) * d[1] + (a[2] - origin[2]) * d[2];
      const hb = (b[0] - origin[0]) * d[0] + (b[1] - origin[1]) * d[1] + (b[2] - origin[2]) * d[2];
      if (shouldSplit && ((ha > 1e-4 && hb < -1e-4) || (ha < -1e-4 && hb > 1e-4))) {
        const t = ha / (ha - hb);
        const mid = lerp3(a, b, t);
        const da = displace(a, ha >= 0 ? 1 : -1);
        const db = displace(b, hb >= 0 ? 1 : -1);
        outLines.push(da[0], da[1], da[2], mid[0], mid[1], mid[2], mid[0], mid[1], mid[2], db[0], db[1], db[2]);
      } else {
        const side: 1 | -1 = ha + hb >= 0 ? 1 : -1;
        const da = displace(a, side);
        const db = displace(b, side);
        outLines.push(da[0], da[1], da[2], db[0], db[1], db[2]);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));
  geometry.computeBoundingSphere();

  return {
    geometry,
    linePositions: new Float32Array(outLines),
    bodyId: solid.bodyId,
  };
}
