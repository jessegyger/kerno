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

const SIG_COORD_RE = /(?:^|@)sig:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/;

export interface FaceMatchGeom {
  bbox: { min: [number, number, number]; max: [number, number, number] };
  positions: Float32Array;
  indices: Uint32Array;
  triStart?: number;
  triCount?: number;
}

/** Squared 3D distance from point P to triangle (A, B, C). */
function pointTriDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx);
    const dy = py - (ay + v * aby);
    const dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx);
    const dy = py - (ay + w * acy);
    const dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = px - (bx + w * (cx - bx));
    const dy = py - (by + w * (cy - by));
    const dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

function pointOnFaceGeom(x: number, y: number, z: number, geom: FaceMatchGeom, tolMm = 0.08): boolean {
  const tolSq = tolMm * tolMm;
  const startI = (geom.triStart ?? 0) * 3;
  const endI =
    geom.triCount !== undefined
      ? Math.min(geom.indices.length, startI + geom.triCount * 3)
      : geom.indices.length;
  const pos = geom.positions;
  const idx = geom.indices;
  for (let i = startI; i + 2 < endI; i += 3) {
    const ia = idx[i]! * 3;
    const ib = idx[i + 1]! * 3;
    const ic = idx[i + 2]! * 3;
    const d2 = pointTriDistSq(
      x, y, z,
      pos[ia]!, pos[ia + 1]!, pos[ia + 2]!,
      pos[ib]!, pos[ib + 1]!, pos[ib + 2]!,
      pos[ic]!, pos[ic + 1]!, pos[ic + 2]!,
    );
    if (d2 <= tolSq) return true;
  }
  return false;
}

/**
 * Look up an individual face's appearance spec in `bodyFaceAppearances` with
 * per-face bidirectional B-Rep <-> Mesh bridging:
 * 1. Exact key match (`bodyFaceAppearances[faceKey]`).
 * 2. Exact 3D point-on-triangle match against stored `@sig:x,y,z` keys (within 0.08 mm)
 *    — handles asymmetric SVG rays and letters regardless of how centroid was computed.
 * 3. Area-weighted centroid proximity match (within 0.35 mm and inside `bbox`) for
 *    hollow faces like `"O"` whose centroid lies in the middle of the hole.
 * 4. Legacy whole-feature fallback (`${featureId}/mesh` exact key).
 */
export function resolveFaceAppearance<T>(
  bodyFaceAppearances: Record<string, T> | undefined,
  faceKey: string,
  faceGeom?: FaceMatchGeom | null,
  bodyFaceAnchors?: Record<string, [number, number, number]> | undefined,
): { key: string; spec: T } | null {
  if (!bodyFaceAppearances || !faceKey) return null;
  const direct = bodyFaceAppearances[faceKey];
  if (direct !== undefined) return { key: faceKey, spec: direct };

  const faceBbox = faceGeom?.bbox ?? null;
  let cx: number | null = null;
  let cy: number | null = null;
  let cz: number | null = null;
  const selfSig = SIG_COORD_RE.exec(faceKey);
  if (selfSig) {
    cx = Number(selfSig[1]);
    cy = Number(selfSig[2]);
    cz = Number(selfSig[3]);
  } else if (faceBbox) {
    cx = (faceBbox.min[0] + faceBbox.max[0]) * 0.5;
    cy = (faceBbox.min[1] + faceBbox.max[1]) * 0.5;
    cz = (faceBbox.min[2] + faceBbox.max[2]) * 0.5;
  }

  if (cx !== null && cy !== null && cz !== null) {
    let bestKey: string | null = null;
    let bestSpec: T | undefined;
    let bestDist = 0.35;
    // Use tight Z/bbox pad (0.006 mm) for point-on-triangle so a -0.01 mm or -0.02 mm
    // cut floor NEVER accidentally matches the host top face 0.01–0.02 mm above it!
    const triTol = 0.004;
    const pad = 0.008;
    for (const [k, spec] of Object.entries(bodyFaceAppearances)) {
      let x: number;
      let y: number;
      let z: number;
      const anchor = bodyFaceAnchors?.[k];
      if (anchor) {
        x = anchor[0];
        y = anchor[1];
        z = anchor[2];
      } else {
        const m = SIG_COORD_RE.exec(k);
        if (!m) continue;
        x = Number(m[1]);
        y = Number(m[2]);
        z = Number(m[3]);
      }
      if (faceBbox) {
        if (
          x < faceBbox.min[0] - pad ||
          x > faceBbox.max[0] + pad ||
          y < faceBbox.min[1] - pad ||
          y > faceBbox.max[1] + pad ||
          z < faceBbox.min[2] - pad ||
          z > faceBbox.max[2] + pad
        ) {
          continue;
        }
      }
      // 1. Exact point-on-triangle hit (<= 4 microns) guarantees this exact individual face
      if (faceGeom && pointOnFaceGeom(x, y, z, faceGeom, triTol)) {
        return { key: k, spec };
      }
      // 2. Otherwise track closest centroid match (for hollow faces like "O")
      const dist = Math.hypot(x - cx, y - cy, z - cz);
      if (dist < bestDist) {
        bestDist = dist;
        bestKey = k;
        bestSpec = spec;
      }
    }
    if (bestKey !== null && bestSpec !== undefined) {
      return { key: bestKey, spec: bestSpec };
    }
  }

  const slash = faceKey.indexOf('/');
  if (slash > 0) {
    const prefix = faceKey.slice(0, slash + 1);
    const wholeMeshKey = `${prefix}mesh`;
    const wholeMeshSpec = bodyFaceAppearances[wholeMeshKey];
    if (wholeMeshSpec !== undefined) {
      return { key: wholeMeshKey, spec: wholeMeshSpec };
    }
    // Single-island B-Rep cap face (unique name without `@sig:`) -> planar Mesh cap/floor of same feature
    if (faceKey.startsWith(wholeMeshKey) && faceBbox) {
      const dx = faceBbox.max[0] - faceBbox.min[0];
      const dy = faceBbox.max[1] - faceBbox.min[1];
      const dz = faceBbox.max[2] - faceBbox.min[2];
      const minSpan = Math.min(dx, dy, dz);
      const maxSpan = Math.max(dx, dy, dz);
      const isFlatCap = maxSpan > 1e-4 && minSpan <= 0.01;
      if (isFlatCap) {
        for (const [k, spec] of Object.entries(bodyFaceAppearances)) {
          if (k.startsWith(prefix) && !SIG_COORD_RE.test(k) && !bodyFaceAnchors?.[k] && k.includes('cap')) {
            return { key: k, spec };
          }
        }
      }
    }
  }
  return null;
}

/** Compute an axis-aligned 3D bounding box for a flat XYZ Float32Array. */
export function positionsBbox(
  positions: Float32Array | undefined,
): { min: [number, number, number]; max: [number, number, number] } | null {
  if (!positions || positions.length < 3) return null;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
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
  angleThresholdDeg = 90,
  planeToleranceMm = 0.005,
  maxHops = 1,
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

  // Add a small 0.5 deg tolerance so exact 90-degree pocket walls are reliably included at 90 deg.
  const effectiveDeg = Math.max(1, Math.min(180, angleThresholdDeg + 0.5));
  const cosLimit = Math.cos((effectiveDeg * Math.PI) / 180);
  const hopLimit = Math.max(1, Math.round(maxHops));
  const visited = new Set<string>([startFaceKey]);
  const queue: Array<{ key: string; depth: number }> = [{ key: startFaceKey, depth: 0 }];

  while (queue.length > 0) {
    const { key: cur, depth } = queue.shift()!;
    if (depth >= hopLimit) continue;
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
        queue.push({ key: nb, depth: depth + 1 });
      }
    }
  }

  return Array.from(visited);
}
