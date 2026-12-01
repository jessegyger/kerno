import { drawnModelEdge } from '../kernel/adapter';

export interface EdgeWireLike {
  edgeName: string;
  points: ArrayLike<number>;
  isSeam?: boolean;
  isSmooth?: boolean;
  isFilletTangent?: boolean;
  boundsCurve?: boolean;
  splitsCoplanar?: boolean;
}

/**
 * Pieces of one straight solid edge, split at a vertex where no other visible edge meets.
 * Hover and highlight treat that whole straight run as one edge.
 */
export function collinearEdgeGroups(edges: EdgeWireLike[]): number[] {
  const count = edges.length;
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const unite = (a: number, b: number) => {
    const la = find(a);
    const lb = find(b);
    if (la !== lb) parent[la] = lb;
  };

  const keyOf = (x: number, y: number, z: number) =>
    `${Math.round(x * 200)},${Math.round(y * 200)},${Math.round(z * 200)}`;

  const endpoints: ([number, number, number][] | null)[] = new Array(count).fill(null);
  const vertexEdges = new Map<string, number[]>();

  for (let i = 0; i < count; i += 1) {
    const edge = edges[i];
    if (!drawnModelEdge(edge) || edge.points.length < 6) continue;
    const n = edge.points.length;
    const a: [number, number, number] = [edge.points[0], edge.points[1], edge.points[2]];
    const b: [number, number, number] = [edge.points[n - 3], edge.points[n - 2], edge.points[n - 1]];
    endpoints[i] = [a, b];
    const ka = keyOf(a[0], a[1], a[2]);
    const kb = keyOf(b[0], b[1], b[2]);
    vertexEdges.set(ka, [...(vertexEdges.get(ka) ?? []), i]);
    if (kb !== ka) vertexEdges.set(kb, [...(vertexEdges.get(kb) ?? []), i]);
  }

  for (const list of vertexEdges.values()) {
    if (list.length !== 2) continue;
    const [i, j] = list;
    const ei = edges[i];
    const ej = edges[j];
    if (ei.points.length !== 6 || ej.points.length !== 6) continue;
    const [a0, a1] = endpoints[i]!;
    const [b0, b1] = endpoints[j]!;
    const dax = a1[0] - a0[0];
    const day = a1[1] - a0[1];
    const daz = a1[2] - a0[2];
    const dbx = b1[0] - b0[0];
    const dby = b1[1] - b0[1];
    const dbz = b1[2] - b0[2];
    const la = Math.hypot(dax, day, daz);
    const lb = Math.hypot(dbx, dby, dbz);
    if (la < 1e-4 || lb < 1e-4) continue;
    const dot = Math.abs((dax * dbx + day * dby + daz * dbz) / (la * lb));
    if (dot >= 0.999) unite(i, j);
  }

  return parent.map((_, i) => find(i));
}
