import type { TessellatedSolid } from '../../kernel/adapter';

export type AppearanceFaceSelectMode = 'single' | 'angle' | 'plane';

function faceCentroidKey(face: {
  signature?: { centroid?: [number, number, number]; area?: number };
  positions?: Float32Array;
  pickToken?: string;
}): string {
  if (face.signature?.centroid) {
    const [x, y, z] = face.signature.centroid;
    const areaSuffix =
      typeof face.signature.area === 'number' && Number.isFinite(face.signature.area)
        ? `:${face.signature.area.toFixed(1)}`
        : '';
    return `sig:${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}${areaSuffix}`;
  }
  if (face.positions && face.positions.length >= 3) {
    const count = Math.floor(face.positions.length / 3);
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let i = 0; i < count; i += 1) {
      sx += face.positions[i * 3];
      sy += face.positions[i * 3 + 1];
      sz += face.positions[i * 3 + 2];
    }
    return `sig:${(sx / count).toFixed(2)},${(sy / count).toFixed(2)},${(sz / count).toFixed(2)}`;
  }
  return face.pickToken ?? '';
}

/**
 * Returns a stable key for a single face when no solid context is available.
 * Prefer `buildFaceKeyMap(solid)` whenever you have the full `TessellatedSolid`
 * so distinct faces that share a kernel `faceName` (e.g. boolean-cut logos/insets)
 * are always disambiguated!
 */
export function appearanceFaceKey(face: {
  faceName?: string;
  pickToken?: string;
  signature?: { centroid?: [number, number, number]; area?: number };
  positions?: Float32Array;
}): string {
  if (face.faceName && face.faceName.length > 0) return face.faceName;
  return faceCentroidKey(face);
}

const faceKeyMapCache = new WeakMap<TessellatedSolid, string[]>();

/**
 * Computes a unique, deterministic, refresh-proof appearance key for EVERY face
 * in `solid.faces` (indexed by `faceIndex`):
 * - If `face.faceName` is non-empty AND unique within `solid.faces`, uses `face.faceName`.
 * - If `face.faceName` is empty OR shared by multiple faces (like boolean-cut `-0.02 mm`
 *   inset stars/letters or split cap faces), disambiguates with its geometric centroid
 *   (`${faceName}@sig:x.xx,y.yy,z.zz`) so every single face is independently hoverable,
 *   selectable, saved in `.gcad`, and carried into 3D Print!
 */
export function buildFaceKeyMap(solid: TessellatedSolid): string[] {
  const cached = faceKeyMapCache.get(solid);
  if (cached && cached.length === solid.faces.length) return cached;

  const nameCounts = new Map<string, number>();
  for (const face of solid.faces) {
    if (face.faceName && face.faceName.length > 0) {
      nameCounts.set(face.faceName, (nameCounts.get(face.faceName) ?? 0) + 1);
    }
  }

  const usedKeys = new Set<string>();
  const keys = solid.faces.map((face, index) => {
    const rawName = face.faceName && face.faceName.length > 0 ? face.faceName : '';
    let key: string;
    if (rawName && nameCounts.get(rawName) === 1) {
      key = rawName;
    } else {
      const sig = faceCentroidKey(face) || `idx:${index}`;
      key = rawName ? `${rawName}@${sig}` : sig;
    }
    if (usedKeys.has(key)) {
      key = `${key}#${index}`;
    }
    usedKeys.add(key);
    return key;
  });

  faceKeyMapCache.set(solid, keys);
  return keys;
}

interface FacePlaneInfo {
  key: string;
  normal: [number, number, number];
  /** Signed distance dot(normal, centroid). */
  offset: number;
  isPlanar: boolean;
}

function computeFacePlaneInfo(
  face: TessellatedSolid['faces'][number],
  key: string,
): FacePlaneInfo {
  const pos = face.positions;
  const idx = face.indices;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let triAreaSum = 0;

  for (let t = 0; t + 2 < idx.length; t += 3) {
    const i0 = idx[t] * 3;
    const i1 = idx[t + 1] * 3;
    const i2 = idx[t + 2] * 3;
    const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
    const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2];
    const cx0 = pos[i2], cy0 = pos[i2 + 1], cz0 = pos[i2 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx0 - ax, vy = cy0 - ay, vz = cz0 - az;
    const crx = uy * vz - uz * vy;
    const cry = uz * vx - ux * vz;
    const crz = ux * vy - uy * vx;
    const dblArea = Math.hypot(crx, cry, crz);
    if (dblArea < 1e-10) continue;
    nx += crx;
    ny += cry;
    nz += crz;
    cx += ((ax + bx + cx0) / 3) * dblArea;
    cy += ((ay + by + cy0) / 3) * dblArea;
    cz += ((az + bz + cz0) / 3) * dblArea;
    triAreaSum += dblArea;
  }

  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > 1e-10 && triAreaSum > 1e-10) {
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
    cx /= triAreaSum;
    cy /= triAreaSum;
    cz /= triAreaSum;
  } else {
    nz = 1;
  }

  const offset = nx * cx + ny * cy + nz * cz;

  let maxDev = 0;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const d = Math.abs(nx * pos[i] + ny * pos[i + 1] + nz * pos[i + 2] - offset);
    if (d > maxDev) maxDev = d;
  }

  return {
    key,
    normal: [nx, ny, nz],
    offset,
    isPlanar: face.geomType === 'plane' || maxDev <= 0.004,
  };
}

/**
 * Expands a clicked B-Rep face (named, unnamed, or shared-name!) according to the active face selector:
 * - 'single': exact single B-Rep face (respects 0.01–0.02mm inset features!)
 * - 'plane': all coplanar planar faces at the exact same plane depth (<= 0.005mm),
 *   even across disconnected gaps (e.g., all 0.02mm inset star/logo faces in 1 click!)
 * - 'angle': connected adjacent B-Rep faces whose dihedral angle is <= angleThresholdDeg
 */
export function expandFaceSelection(
  solid: TessellatedSolid,
  startFaceKey: string,
  mode: AppearanceFaceSelectMode,
  angleThresholdDeg = 30,
  planeToleranceMm = 0.005,
): string[] {
  if (!startFaceKey) return [];
  if (mode === 'single') return [startFaceKey];

  const faceKeys = buildFaceKeyMap(solid);
  const infos = new Map<string, FacePlaneInfo>();
  const faceEntries: Array<{ key: string; face: TessellatedSolid['faces'][number] }> = [];
  for (let i = 0; i < solid.faces.length; i += 1) {
    const face = solid.faces[i];
    const key = faceKeys[i];
    if (!key) continue;
    faceEntries.push({ key, face });
    infos.set(key, computeFacePlaneInfo(face, key));
  }

  const startInfo = infos.get(startFaceKey);
  if (!startInfo) return [startFaceKey];

  if (mode === 'plane') {
    if (!startInfo.isPlanar) return [startFaceKey];
    const cosTol = Math.cos((2 * Math.PI) / 180);
    const out: string[] = [];
    for (const [key, info] of infos) {
      if (!info.isPlanar) continue;
      const dot =
        startInfo.normal[0] * info.normal[0] +
        startInfo.normal[1] * info.normal[1] +
        startInfo.normal[2] * info.normal[2];
      if (dot < cosTol) continue;
      if (Math.abs(info.offset - startInfo.offset) <= planeToleranceMm) {
        out.push(key);
      }
    }
    return out.length > 0 ? out : [startFaceKey];
  }

  // 'angle': build adjacency from named E{faceA | faceB} edges AND shared vertex positions
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!a || !b || a === b) return;
    let setA = adj.get(a);
    if (!setA) {
      setA = new Set();
      adj.set(a, setA);
    }
    setA.add(b);
    let setB = adj.get(b);
    if (!setB) {
      setB = new Set();
      adj.set(b, setB);
    }
    setB.add(a);
  };

  for (const edge of solid.edges) {
    const m = edge.edgeName.match(/^E\{([^|}]+)\|([^}]+)\}/);
    if (!m) continue;
    const a = m[1].trim();
    const b = m[2].trim();
    if (infos.has(a) && infos.has(b)) link(a, b);
  }

  // Link faces that share quantized boundary vertices (0.002mm grid) so unnamed & shared-name faces connect too
  const vertOwners = new Map<string, string[]>();
  for (const { key, face } of faceEntries) {
    const pos = face.positions;
    const seen = new Set<string>();
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const vk = `${Math.round(pos[i] * 500)},${Math.round(pos[i + 1] * 500)},${Math.round(pos[i + 2] * 500)}`;
      if (seen.has(vk)) continue;
      seen.add(vk);
      const owners = vertOwners.get(vk);
      if (owners) {
        for (const other of owners) link(key, other);
        owners.push(key);
      } else {
        vertOwners.set(vk, [key]);
      }
    }
  }

  const cosLimit = Math.cos((Math.max(1, Math.min(180, angleThresholdDeg)) * Math.PI) / 180);
  const visited = new Set<string>([startFaceKey]);
  const queue: string[] = [startFaceKey];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curInfo = infos.get(cur);
    const neighbors = adj.get(cur);
    if (!curInfo || !neighbors) continue;
    for (const nb of neighbors) {
      if (visited.has(nb)) continue;
      const nbInfo = infos.get(nb);
      if (!nbInfo) continue;
      const dot =
        curInfo.normal[0] * nbInfo.normal[0] +
        curInfo.normal[1] * nbInfo.normal[1] +
        curInfo.normal[2] * nbInfo.normal[2];
      if (dot >= cosLimit) {
        visited.add(nb);
        queue.push(nb);
      }
    }
  }

  return Array.from(visited);
}
