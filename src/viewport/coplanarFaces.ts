/**
 * Pieces of one flat outside face, as far as a click is concerned.
 * The kernel can leave the plane as several faces that share an edge.
 * Hover and selection treat that whole plane as one face.
 * Two faces that only meet at a corner, or that do not touch, stay separate.
 * A recessed floor below the top stays separate — even a shallow step is its own face.
 */
/** Same plane for picking: kernel splits of one face, not parallel steps. */
const SAME_PLANE_MM = 0.002;
/** Touching coplanar fragments may meet along an edge within this gap. */
const EDGE_MEET_MM = 0.05;

const coplanarGroupsCache = new WeakMap<object, number[]>();

export function coplanarFaceGroups(
  faces: { geomType?: string; positions: ArrayLike<number>; normals: ArrayLike<number>; indices?: ArrayLike<number> }[],
): number[] {
  const cached = coplanarGroupsCache.get(faces);
  if (cached && cached.length === faces.length) return cached;

  const count = faces.length;
  const parent = Array.from({ length: count }, (_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  const unite = (a: number, b: number) => {
    const left = find(a);
    const right = find(b);
    if (left !== right) parent[left] = right;
  };
  const planes = faces.map((face) => planeOf(face));
  const vertices: (Set<string> | null)[] = new Array(count).fill(null);
  const boundaries: (Seg3[] | null)[] = new Array(count).fill(null);
  const getVerts = (idx: number): Set<string> => {
    let v = vertices[idx];
    if (!v) {
      v = vertexKeys(faces[idx].positions);
      vertices[idx] = v;
    }
    return v;
  };
  const getBounds = (idx: number): Seg3[] => {
    let b = boundaries[idx];
    if (!b) {
      b = boundaryEdges(faces[idx].positions, faces[idx].indices);
      boundaries[idx] = b;
    }
    return b;
  };
  for (let i = 0; i < count; i += 1) {
    if (!planes[i]) continue;
    for (let j = i + 1; j < count; j += 1) {
      if (!planes[j] || !samePlane(planes[i]!, planes[j]!)) continue;
      if (sharedVertices(getVerts(i), getVerts(j)) >= 2 || edgesOverlap(getBounds(i), getBounds(j))) {
        unite(i, j);
      }
    }
  }
  const result = parent.map((_, index) => find(index));
  coplanarGroupsCache.set(faces, result);
  return result;
}

function planeOf(face: {
  geomType?: string;
  positions: ArrayLike<number>;
  normals: ArrayLike<number>;
}): { normal: [number, number, number]; offset: number } | null {
  if (face.geomType && face.geomType !== 'plane' && face.geomType !== 'nurbs') return null;
  if (face.normals.length < 3 || face.positions.length < 3) return null;
  const length = Math.hypot(face.normals[0], face.normals[1], face.normals[2]);
  if (length < 1e-6) return null;
  const normal: [number, number, number] = [face.normals[0] / length, face.normals[1] / length, face.normals[2] / length];
  const offset = face.positions[0] * normal[0] + face.positions[1] * normal[1] + face.positions[2] * normal[2];
  for (let i = 3; i + 2 < face.normals.length; i += 3) {
    const nl = Math.hypot(face.normals[i], face.normals[i + 1], face.normals[i + 2]);
    if (nl < 1e-6) continue;
    const dot = (face.normals[i] * normal[0] + face.normals[i + 1] * normal[1] + face.normals[i + 2] * normal[2]) / nl;
    if (dot < 0.995) return null;
  }
  for (let i = 3; i + 2 < face.positions.length; i += 3) {
    const dist =
      face.positions[i] * normal[0] +
      face.positions[i + 1] * normal[1] +
      face.positions[i + 2] * normal[2] -
      offset;
    if (Math.abs(dist) > SAME_PLANE_MM) return null;
  }
  return { normal, offset };
}

function samePlane(
  a: { normal: [number, number, number]; offset: number },
  b: { normal: [number, number, number]; offset: number },
): boolean {
  const align = a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2];
  if (align < 0.999) return false;
  return Math.abs(a.offset - b.offset) <= SAME_PLANE_MM;
}

function vertexKeys(positions: ArrayLike<number>): Set<string> {
  const keys = new Set<string>();
  for (let i = 0; i + 2 < positions.length; i += 3) {
    keys.add(`${Math.round(positions[i] * 1000)},${Math.round(positions[i + 1] * 1000)},${Math.round(positions[i + 2] * 1000)}`);
  }
  return keys;
}

function sharedVertices(a: Set<string>, b: Set<string>): number {
  let count = 0;
  for (const key of a) {
    if (b.has(key)) count += 1;
    if (count >= 2) return count;
  }
  return count;
}

type Seg3 = [[number, number, number], [number, number, number]];

function boundaryEdges(positions: ArrayLike<number>, indices?: ArrayLike<number>): Seg3[] {
  const weld = new Map<string, number>();
  const pts: [number, number, number][] = [];
  const idOf = (vi: number) => {
    const x = positions[vi * 3];
    const y = positions[vi * 3 + 1];
    const z = positions[vi * 3 + 2];
    const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    const existing = weld.get(key);
    if (existing !== undefined) return existing;
    const id = pts.length;
    weld.set(key, id);
    pts.push([x, y, z]);
    return id;
  };
  const edgeCounts = new Map<string, { count: number; a: number; b: number }>();
  const addEdge = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const entry = edgeCounts.get(key);
    if (entry) entry.count += 1;
    else edgeCounts.set(key, { count: 1, a, b });
  };
  if (indices && indices.length >= 3) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const a = idOf(indices[i]);
      const b = idOf(indices[i + 1]);
      const c = idOf(indices[i + 2]);
      addEdge(a, b);
      addEdge(b, c);
      addEdge(c, a);
    }
  } else {
    const vertCount = Math.floor(positions.length / 3);
    for (let i = 0; i + 2 < vertCount; i += 3) {
      const a = idOf(i);
      const b = idOf(i + 1);
      const c = idOf(i + 2);
      addEdge(a, b);
      addEdge(b, c);
      addEdge(c, a);
    }
  }
  const out: Seg3[] = [];
  for (const entry of edgeCounts.values()) {
    if (entry.count === 1) out.push([pts[entry.a], pts[entry.b]]);
  }
  return out;
}

function edgesOverlap(aEdges: Seg3[], bEdges: Seg3[]): boolean {
  for (const [a1, a2] of aEdges) {
    const dx = a2[0] - a1[0];
    const dy = a2[1] - a1[1];
    const dz = a2[2] - a1[2];
    const lenA = Math.hypot(dx, dy, dz);
    if (lenA < 1e-4) continue;
    const ux = dx / lenA;
    const uy = dy / lenA;
    const uz = dz / lenA;
    for (const [b1, b2] of bEdges) {
      const bx = b2[0] - b1[0];
      const by = b2[1] - b1[1];
      const bz = b2[2] - b1[2];
      const lenB = Math.hypot(bx, by, bz);
      if (lenB < 1e-4) continue;
      const dot = (ux * bx + uy * by + uz * bz) / lenB;
      if (Math.abs(dot) < 0.999) continue;
      const wx = b1[0] - a1[0];
      const wy = b1[1] - a1[1];
      const wz = b1[2] - a1[2];
      const s0 = wx * ux + wy * uy + wz * uz;
      const px = wx - s0 * ux;
      const py = wy - s0 * uy;
      const pz = wz - s0 * uz;
      if (Math.hypot(px, py, pz) > EDGE_MEET_MM) continue;
      const s1 = (b2[0] - a1[0]) * ux + (b2[1] - a1[1]) * uy + (b2[2] - a1[2]) * uz;
      const overlap = Math.min(lenA, Math.max(s0, s1)) - Math.max(0, Math.min(s0, s1));
      if (overlap > 0.01) return true;
    }
  }
  return false;
}
