import type { TessellatedSolid } from '../kernel/adapter';
import type { CombineClearanceFaceRef, CombineClearanceScope } from '../solid/combine';
import { bodyOwnsSolid } from '../ui/bodyHighlight';

function quantKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
}

function addUniqueNormal(list: [number, number, number][], nx: number, ny: number, nz: number) {
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return;
  const ux = nx / len;
  const uy = ny / len;
  const uz = nz / len;
  for (const [ex, ey, ez] of list) {
    if (ex * ux + ey * uy + ez * uz > 0.999) return;
  }
  list.push([ux, uy, uz]);
}

function baseFaceName(name: string): string {
  return name.split('#split')[0].split('@')[0];
}

function isPocketFace(
  faceName: string,
  toolFaceNames: Set<string>,
  preTargetFaceNames: Set<string>,
  scope: CombineClearanceScope,
): boolean {
  const root = baseFaceName(faceName);
  if (toolFaceNames.has(faceName) || toolFaceNames.has(root)) return true;
  if (scope === 'all') {
    return !preTargetFaceNames.has(faceName) && !preTargetFaceNames.has(root);
  }
  return false;
}

/**
 * Expand cut pocket walls in `previewSolids` outward into the target solid by `clearanceMm`
 * on the GPU/CPU mesh without calling the B-Rep kernel.
 * Returns updated solids plus the set of pocket face keys (`${bodyId}:${faceName}`) that moved.
 */
export function expandCutPocketInSolids(
  previewSolids: TessellatedSolid[],
  preCutSolids: TessellatedSolid[],
  targetBodies: string[],
  toolBodies: string[],
  clearanceMm: number,
  scope: CombineClearanceScope,
  clearanceFaces: CombineClearanceFaceRef[],
): { solids: TessellatedSolid[]; pocketFaceKeys: Set<string> } {
  const pocketFaceKeys = new Set<string>();
  if (!(clearanceMm > 1e-6) || previewSolids.length === 0) {
    return { solids: previewSolids, pocketFaceKeys };
  }

  const toolFaceNames = new Set<string>();
  if (scope === 'faces') {
    for (const ref of clearanceFaces) {
      if (toolBodies.includes(ref.body)) toolFaceNames.add(ref.name);
    }
    if (toolFaceNames.size === 0) {
      return { solids: previewSolids, pocketFaceKeys };
    }
  } else {
    for (const solid of preCutSolids) {
      if (!toolBodies.some((id) => bodyOwnsSolid(id, solid.bodyId))) continue;
      for (const face of solid.faces) {
        toolFaceNames.add(face.faceName);
      }
    }
  }

  const preTargetFaceNames = new Set<string>();
  for (const solid of preCutSolids) {
    if (!targetBodies.some((id) => bodyOwnsSolid(id, solid.bodyId))) continue;
    for (const face of solid.faces) {
      preTargetFaceNames.add(face.faceName);
      preTargetFaceNames.add(baseFaceName(face.faceName));
    }
  }

  const nextSolids = previewSolids.map((solid) => {
    if (!targetBodies.some((id) => bodyOwnsSolid(id, solid.bodyId))) return solid;

    const pocketFaces = solid.faces.filter((f) =>
      isPocketFace(f.faceName, toolFaceNames, preTargetFaceNames, scope),
    );
    if (pocketFaces.length === 0) return solid;

    const vertexNormals = new Map<string, [number, number, number][]>();
    for (const face of pocketFaces) {
      pocketFaceKeys.add(`${solid.bodyId}:${face.faceName}`);
      const pos = face.positions;
      const norm = face.normals;
      const idx = face.indices;
      const hasNorm = norm.length === pos.length;

      if (hasNorm) {
        for (let i = 0; i < pos.length; i += 3) {
          const key = quantKey(pos[i], pos[i + 1], pos[i + 2]);
          let list = vertexNormals.get(key);
          if (!list) {
            list = [];
            vertexNormals.set(key, list);
          }
          addUniqueNormal(list, norm[i], norm[i + 1], norm[i + 2]);
        }
      } else {
        for (let t = 0; t + 2 < idx.length; t += 3) {
          const i0 = idx[t] * 3;
          const i1 = idx[t + 1] * 3;
          const i2 = idx[t + 2] * 3;
          const ax = pos[i1] - pos[i0];
          const ay = pos[i1 + 1] - pos[i0 + 1];
          const az = pos[i1 + 2] - pos[i0 + 2];
          const bx = pos[i2] - pos[i0];
          const by = pos[i2 + 1] - pos[i0 + 1];
          const bz = pos[i2 + 2] - pos[i0 + 2];
          const nx = ay * bz - az * by;
          const ny = az * bx - ax * bz;
          const nz = ax * by - ay * bx;
          for (const vi of [i0, i1, i2]) {
            const key = quantKey(pos[vi], pos[vi + 1], pos[vi + 2]);
            let list = vertexNormals.get(key);
            if (!list) {
              list = [];
              vertexNormals.set(key, list);
            }
            addUniqueNormal(list, nx, ny, nz);
          }
        }
      }
    }

    const dispMap = new Map<string, [number, number, number]>();
    for (const [key, list] of vertexNormals) {
      let dx = 0;
      let dy = 0;
      let dz = 0;
      for (const [nx, ny, nz] of list) {
        // Pocket faces point into the cut air; moving opposite pushes the wall into the target.
        dx -= nx;
        dy -= ny;
        dz -= nz;
      }
      const mag = Math.hypot(dx, dy, dz);
      if (mag > 2.2) {
        const scale = 2.2 / mag;
        dx *= scale;
        dy *= scale;
        dz *= scale;
      }
      dispMap.set(key, [dx * clearanceMm, dy * clearanceMm, dz * clearanceMm]);
    }

    const nextFaces = solid.faces.map((face) => {
      const pos = face.positions;
      let moved = false;
      for (let i = 0; i < pos.length; i += 3) {
        if (dispMap.has(quantKey(pos[i], pos[i + 1], pos[i + 2]))) {
          moved = true;
          break;
        }
      }
      if (!moved) return face;
      const out = new Float32Array(pos);
      for (let i = 0; i < out.length; i += 3) {
        const d = dispMap.get(quantKey(out[i], out[i + 1], out[i + 2]));
        if (d) {
          out[i] += d[0];
          out[i + 1] += d[1];
          out[i + 2] += d[2];
        }
      }
      return { ...face, positions: out };
    });

    const nextEdges = solid.edges.map((edge) => {
      const pts = edge.points;
      let moved = false;
      for (let i = 0; i < pts.length; i += 3) {
        if (dispMap.has(quantKey(pts[i], pts[i + 1], pts[i + 2]))) {
          moved = true;
          break;
        }
      }
      if (!moved) return edge;
      const out = new Float32Array(pts);
      for (let i = 0; i < out.length; i += 3) {
        const d = dispMap.get(quantKey(out[i], out[i + 1], out[i + 2]));
        if (d) {
          out[i] += d[0];
          out[i + 1] += d[1];
          out[i + 2] += d[2];
        }
      }
      return { ...edge, points: out };
    });

    return {
      ...solid,
      faces: nextFaces,
      edges: nextEdges,
    };
  });

  return { solids: nextSolids, pocketFaceKeys };
}
