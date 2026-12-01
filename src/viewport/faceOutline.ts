/**
 * The boundary of a tessellated face, in sketch coordinates.
 * A sketch on that face treats the outline as a loop.
 */
export function faceOutlineUv(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  toUv: (x: number, y: number, z: number) => [number, number],
): [number, number][][] {
  const weld = new Map<string, number>();
  const points: [number, number, number][] = [];
  const idOf = (index: number) => {
    const x = positions[index * 3];
    const y = positions[index * 3 + 1];
    const z = positions[index * 3 + 2];
    const key = `${Math.round(x * 1e4)}:${Math.round(y * 1e4)}:${Math.round(z * 1e4)}`;
    const found = weld.get(key);
    if (found != null) return found;
    weld.set(key, points.length);
    points.push([x, y, z]);
    return points.length - 1;
  };
  const count = new Map<string, number>();
  const edgeOf = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [idOf(indices[i]), idOf(indices[i + 1]), idOf(indices[i + 2])];
    for (let k = 0; k < 3; k += 1) {
      const a = tri[k];
      const b = tri[(k + 1) % 3];
      if (a === b) continue;
      const key = edgeOf(a, b);
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  const next = new Map<number, number[]>();
  for (const [key, n] of count) {
    if (n !== 1) continue;
    const [a, b] = key.split(':').map(Number);
    next.set(a, [...(next.get(a) ?? []), b]);
    next.set(b, [...(next.get(b) ?? []), a]);
  }
  const used = new Set<string>();
  const loops: [number, number][][] = [];
  for (const start of next.keys()) {
    for (const first of next.get(start) ?? []) {
      const startKey = edgeOf(start, first);
      if (used.has(startKey)) continue;
      const loop: number[] = [start];
      let prev = start;
      let cur = first;
      for (let guard = 0; guard < points.length + 2; guard += 1) {
        used.add(edgeOf(prev, cur));
        if (cur === start) break;
        loop.push(cur);
        const step = (next.get(cur) ?? []).find((item) => item !== prev && !used.has(edgeOf(cur, item)));
        if (step == null) break;
        prev = cur;
        cur = step;
      }
      if (cur !== start || loop.length < 3) continue;
      loops.push(loop.map((index) => toUv(...points[index])));
    }
  }
  return loops;
}

type Uv = [number, number];
type Seg2 = [Uv, Uv];

/**
 * Outer boundary of one or more coplanar face meshes in 2D sketch coordinates.
 * Shared internal seams between pieces are removed so the outline reflects the whole joined face.
 */
export function unifiedFaceOutlineUv(
  faces: { positions: ArrayLike<number>; indices: ArrayLike<number> }[],
  toUv: (x: number, y: number, z: number) => Uv,
): Uv[][] {
  if (faces.length === 0) return [];
  if (faces.length === 1) return faceOutlineUv(faces[0].positions, faces[0].indices, toUv);
  const perFace: Seg2[][] = faces.map((face) => {
    const segs: Seg2[] = [];
    for (const loop of faceOutlineUv(face.positions, face.indices, toUv)) {
      for (let i = 0; i < loop.length; i += 1) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-4) segs.push([a, b]);
      }
    }
    return segs;
  });
  const kept: Seg2[] = [];
  for (let i = 0; i < perFace.length; i += 1) {
    const others = perFace.flatMap((segs, j) => (j === i ? [] : segs));
    for (const seg of perFace[i]) {
      kept.push(...subtractCollinearOverlaps(seg, others));
    }
  }
  return chainUvSegments(kept);
}

function subtractCollinearOverlaps(seg: Seg2, others: Seg2[]): Seg2[] {
  const [a, b] = seg;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return [];
  const ux = dx / len;
  const uy = dy / len;
  const cuts: [number, number][] = [];
  for (const [c, d] of others) {
    const cdx = d[0] - c[0];
    const cdy = d[1] - c[1];
    const clen = Math.hypot(cdx, cdy);
    if (clen < 1e-4) continue;
    if (Math.abs((ux * cdx + uy * cdy) / clen) < 0.999) continue;
    const wx = c[0] - a[0];
    const wy = c[1] - a[1];
    const s0 = wx * ux + wy * uy;
    const perp = Math.hypot(wx - s0 * ux, wy - s0 * uy);
    if (perp > 1e-3) continue;
    const s1 = (d[0] - a[0]) * ux + (d[1] - a[1]) * uy;
    const lo = Math.max(0, Math.min(s0, s1));
    const hi = Math.min(len, Math.max(s0, s1));
    if (hi - lo > 1e-4) cuts.push([lo, hi]);
  }
  if (cuts.length === 0) return [seg];
  cuts.sort((p, q) => p[0] - q[0]);
  const out: Seg2[] = [];
  let cur = 0;
  for (const [lo, hi] of cuts) {
    if (lo - cur > 1e-4) {
      out.push([[a[0] + ux * cur, a[1] + uy * cur], [a[0] + ux * lo, a[1] + uy * lo]]);
    }
    cur = Math.max(cur, hi);
  }
  if (len - cur > 1e-4) {
    out.push([[a[0] + ux * cur, a[1] + uy * cur], b]);
  }
  return out;
}

function chainUvSegments(segments: Seg2[]): Uv[][] {
  const verts: Uv[] = [];
  const idOf = (p: Uv): number => {
    for (let i = 0; i < verts.length; i += 1) {
      if (Math.hypot(verts[i][0] - p[0], verts[i][1] - p[1]) <= 1e-3) return i;
    }
    verts.push([p[0], p[1]]);
    return verts.length - 1;
  };
  const edges: [number, number][] = [];
  for (const [a, b] of segments) {
    const ia = idOf(a);
    const ib = idOf(b);
    if (ia !== ib) edges.push([ia, ib]);
  }
  const adj = new Map<number, number[]>();
  edges.forEach(([a, b], idx) => {
    adj.set(a, [...(adj.get(a) ?? []), idx]);
    adj.set(b, [...(adj.get(b) ?? []), idx]);
  });
  const used = new Set<number>();
  const loops: Uv[][] = [];
  for (let i = 0; i < edges.length; i += 1) {
    if (used.has(i)) continue;
    used.add(i);
    const start = edges[i][0];
    let cur = edges[i][1];
    const pts: Uv[] = [verts[start]];
    for (let guard = 0; guard < edges.length + 2 && cur !== start; guard += 1) {
      pts.push(verts[cur]);
      const next = (adj.get(cur) ?? []).find((idx) => !used.has(idx));
      if (next == null) break;
      used.add(next);
      cur = edges[next][0] === cur ? edges[next][1] : edges[next][0];
    }
    if (cur === start && pts.length >= 3) loops.push(pts);
  }
  return loops;
}
