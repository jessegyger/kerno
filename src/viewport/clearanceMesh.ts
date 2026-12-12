import type { TessellatedFaceMesh, TessellatedSolid } from '../kernel/adapter';
import type { CombineClearanceFaceRef, CombineClearanceScope } from '../solid/combine';
import { bodyOwnsSolid } from '../ui/bodyHighlight';

interface MeshBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

interface ToolFaceMeshInfo {
  face: TessellatedFaceMesh;
  bbox: MeshBox;
  isPlanar: boolean;
  pt: [number, number, number] | null;
  normal: [number, number, number] | null;
}

function faceBbox(face: TessellatedFaceMesh): MeshBox {
  const pos = face.positions;
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    const z = pos[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

function boxesNear(a: MeshBox, b: MeshBox, pad: number): boolean {
  return (
    a.minX <= b.maxX + pad &&
    a.maxX >= b.minX - pad &&
    a.minY <= b.maxY + pad &&
    a.maxY >= b.minY - pad &&
    a.minZ <= b.maxZ + pad &&
    a.maxZ >= b.minZ - pad
  );
}

function boxContainedIn(inner: MeshBox, outer: MeshBox, pad: number): boolean {
  return (
    inner.minX >= outer.minX - pad &&
    inner.maxX <= outer.maxX + pad &&
    inner.minY >= outer.minY - pad &&
    inner.maxY <= outer.maxY + pad &&
    inner.minZ >= outer.minZ - pad &&
    inner.maxZ <= outer.maxZ + pad
  );
}

function isPlanarGeom(geomType?: string): boolean {
  return geomType === 'plane' || geomType === 'planar';
}

function facePlaneInfo(
  face: TessellatedFaceMesh,
): { pt: [number, number, number]; normal: [number, number, number] } | null {
  const pos = face.positions;
  if (pos.length < 9) return null;
  const norm = face.normals;
  if (norm.length >= 3) {
    const len = Math.hypot(norm[0], norm[1], norm[2]);
    if (len > 1e-6) {
      return {
        pt: [pos[0], pos[1], pos[2]],
        normal: [norm[0] / len, norm[1] / len, norm[2] / len],
      };
    }
  }
  const idx = face.indices;
  const i0 = (idx.length >= 3 ? idx[0] : 0) * 3;
  const i1 = (idx.length >= 3 ? idx[1] : 1) * 3;
  const i2 = (idx.length >= 3 ? idx[2] : 2) * 3;
  const ax = pos[i1] - pos[i0];
  const ay = pos[i1 + 1] - pos[i0 + 1];
  const az = pos[i1 + 2] - pos[i0 + 2];
  const bx = pos[i2] - pos[i0];
  const by = pos[i2 + 1] - pos[i0 + 1];
  const bz = pos[i2 + 2] - pos[i0 + 2];
  const nx = ay * bz - az * by;
  const ny = az * bx - ax * bz;
  const nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return null;
  return {
    pt: [pos[i0], pos[i0 + 1], pos[i0 + 2]],
    normal: [nx / len, ny / len, nz / len],
  };
}

function isFlushContactFace(
  face: TessellatedFaceMesh,
  toolFaceInfos: ToolFaceMeshInfo[],
  toolUnionBox: MeshBox,
): boolean {
  if (toolFaceInfos.length === 0 || face.positions.length < 9) return false;
  const fb = faceBbox(face);
  const PAD = 0.05;
  if (!boxContainedIn(fb, toolUnionBox, PAD)) return false;

  if (isPlanarGeom(face.geomType)) {
    const info = facePlaneInfo(face);
    if (!info) return false;
    const [px, py, pz] = info.pt;
    const [nx, ny, nz] = info.normal;
    for (const tf of toolFaceInfos) {
      if (!tf.isPlanar || !tf.pt || !tf.normal) continue;
      if (!boxesNear(fb, tf.bbox, PAD)) continue;
      const dot = nx * tf.normal[0] + ny * tf.normal[1] + nz * tf.normal[2];
      if (dot > -0.95) continue;
      const dist = Math.abs(
        (px - tf.pt[0]) * tf.normal[0] +
          (py - tf.pt[1]) * tf.normal[1] +
          (pz - tf.pt[2]) * tf.normal[2],
      );
      if (dist < PAD) return true;
    }
    return false;
  }

  // Curved face (e.g. cylindrical pocket wall flush against cylindrical tool wall):
  // sample up to 12 vertices of `face` and check if any lies on an opposing triangle of a curved tool face.
  const pos = face.positions;
  const norm = face.normals;
  const vCount = Math.floor(pos.length / 3);
  const step = Math.max(1, Math.floor(vCount / 12));
  const hasNorm = norm.length === pos.length;

  for (const tf of toolFaceInfos) {
    if (tf.isPlanar) continue;
    if (!boxesNear(fb, tf.bbox, PAD)) continue;
    const tPos = tf.face.positions;
    const tIdx = tf.face.indices;
    const triCount = tIdx.length >= 3 ? Math.floor(tIdx.length / 3) : Math.floor(tPos.length / 9);
    if (triCount === 0) continue;

    for (let vi = 0; vi < vCount; vi += step) {
      const px = pos[vi * 3];
      const py = pos[vi * 3 + 1];
      const pz = pos[vi * 3 + 2];
      let vnx = 0,
        vny = 0,
        vnz = 0;
      if (hasNorm) {
        vnx = norm[vi * 3];
        vny = norm[vi * 3 + 1];
        vnz = norm[vi * 3 + 2];
      }
      for (let t = 0; t < triCount; t += 1) {
        const i0 = (tIdx.length >= 3 ? tIdx[t * 3] : t * 3) * 3;
        const i1 = (tIdx.length >= 3 ? tIdx[t * 3 + 1] : t * 3 + 1) * 3;
        const i2 = (tIdx.length >= 3 ? tIdx[t * 3 + 2] : t * 3 + 2) * 3;
        const x0 = tPos[i0],
          y0 = tPos[i0 + 1],
          z0 = tPos[i0 + 2];
        const x1 = tPos[i1],
          y1 = tPos[i1 + 1],
          z1 = tPos[i1 + 2];
        const x2 = tPos[i2],
          y2 = tPos[i2 + 1],
          z2 = tPos[i2 + 2];
        if (
          px < Math.min(x0, x1, x2) - PAD ||
          px > Math.max(x0, x1, x2) + PAD ||
          py < Math.min(y0, y1, y2) - PAD ||
          py > Math.max(y0, y1, y2) + PAD ||
          pz < Math.min(z0, z1, z2) - PAD ||
          pz > Math.max(z0, z1, z2) + PAD
        ) {
          continue;
        }
        const ax = x1 - x0,
          ay = y1 - y0,
          az = z1 - z0;
        const bx = x2 - x0,
          by = y2 - y0,
          bz = z2 - z0;
        const tnx = ay * bz - az * by;
        const tny = az * bx - ax * bz;
        const tnz = ax * by - ay * bx;
        const tLen = Math.hypot(tnx, tny, tnz);
        if (tLen < 1e-8) continue;
        const ux = tnx / tLen,
          uy = tny / tLen,
          uz = tnz / tLen;
        if (hasNorm && vnx * ux + vny * uy + vnz * uz > -0.7) continue;
        const planeDist = Math.abs((px - x0) * ux + (py - y0) * uy + (pz - z0) * uz);
        if (planeDist < PAD) return true;
      }
    }
  }
  return false;
}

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
  const toolFaceInfos: ToolFaceMeshInfo[] = [];
  const toolUnionBox: MeshBox = {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  };
  const includeToolFace = (face: TessellatedFaceMesh) => {
    const bbox = faceBbox(face);
    if (bbox.minX < toolUnionBox.minX) toolUnionBox.minX = bbox.minX;
    if (bbox.maxX > toolUnionBox.maxX) toolUnionBox.maxX = bbox.maxX;
    if (bbox.minY < toolUnionBox.minY) toolUnionBox.minY = bbox.minY;
    if (bbox.maxY > toolUnionBox.maxY) toolUnionBox.maxY = bbox.maxY;
    if (bbox.minZ < toolUnionBox.minZ) toolUnionBox.minZ = bbox.minZ;
    if (bbox.maxZ > toolUnionBox.maxZ) toolUnionBox.maxZ = bbox.maxZ;
    const isPlanar = isPlanarGeom(face.geomType);
    const plane = isPlanar ? facePlaneInfo(face) : null;
    toolFaceInfos.push({
      face,
      bbox,
      isPlanar,
      pt: plane?.pt ?? null,
      normal: plane?.normal ?? null,
    });
  };

  if (scope === 'faces') {
    for (const ref of clearanceFaces) {
      if (toolBodies.includes(ref.body)) toolFaceNames.add(ref.name);
    }
    if (toolFaceNames.size === 0) {
      return { solids: previewSolids, pocketFaceKeys };
    }
    for (const solid of preCutSolids) {
      if (!toolBodies.some((id) => bodyOwnsSolid(id, solid.bodyId))) continue;
      for (const face of solid.faces) {
        if (toolFaceNames.has(face.faceName)) includeToolFace(face);
      }
    }
  } else {
    for (const solid of preCutSolids) {
      if (!toolBodies.some((id) => bodyOwnsSolid(id, solid.bodyId))) continue;
      for (const face of solid.faces) {
        toolFaceNames.add(face.faceName);
        includeToolFace(face);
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

    const pocketFaces = solid.faces.filter((f) => {
      if (toolFaceInfos.length > 0) {
        const fb = faceBbox(f);
        if (!boxesNear(fb, toolUnionBox, 0.05)) return false;
        if (!toolFaceInfos.some((tf) => boxesNear(fb, tf.bbox, 0.05))) return false;
      }
      return (
        isPocketFace(f.faceName, toolFaceNames, preTargetFaceNames, scope) ||
        isFlushContactFace(f, toolFaceInfos, toolUnionBox)
      );
    });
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
