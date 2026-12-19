import type { DocumentModel } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/client';
import { autoPrintPitchMm, threadSizeSpec, type ThreadHand, type ThreadSeries } from '../solid/threadPresets';

/**
 * Analytic helical screw coupling between two coaxial threaded bodies.
 * Prevents Rapier's zero-thickness TriMesh-TriMesh narrowphase from snagging
 * inside tight 0.075-0.15 mm 3D-printed thread clearances while preserving exact
 * pitch travel, lower seating stop, friction damping, and full release once
 * unscrewed past the engagement length.
 */
export interface PhysicsThreadPair {
  bodyA: string;
  bodyB: string;
  /** Point on the screw axis in initial CAD mm. */
  axisOriginMm: [number, number, number];
  /** Unit screw axis direction in initial CAD frame (pointing from A toward B's release side). */
  axisDir: [number, number, number];
  /** Helical pitch in mm/turn. */
  pitchMm: number;
  /** Right-hand or left-hand thread. */
  hand: ThreadHand;
  /** Axial travel (mm) along +axisDir before bodyB completely unthreads off bodyA. */
  releaseMm: number;
}

function norm3(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-8) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function dot3(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function averageTriangleNormal(positions: Float32Array, indices: Uint32Array): [number, number, number] | null {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]! * 3;
    const b = indices[i + 1]! * 3;
    const c = indices[i + 2]! * 3;
    const e1x = positions[b]! - positions[a]!;
    const e1y = positions[b + 1]! - positions[a + 1]!;
    const e1z = positions[b + 2]! - positions[a + 2]!;
    const e2x = positions[c]! - positions[a]!;
    const e2y = positions[c + 1]! - positions[a + 1]!;
    const e2z = positions[c + 2]! - positions[a + 2]!;
    nx += e1y * e2z - e1z * e2y;
    ny += e1z * e2x - e1x * e2z;
    nz += e1x * e2y - e1y * e2x;
  }
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return null;
  return [nx / len, ny / len, nz / len];
}

function centroidOfFaces(faces: TessellatedSolid['faces']): [number, number, number] | null {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let n = 0;
  for (const f of faces) {
    const p = f.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      sx += p[i]!;
      sy += p[i + 1]!;
      sz += p[i + 2]!;
      n += 1;
    }
  }
  if (n === 0) return null;
  return [sx / n, sy / n, sz / n];
}

function bboxCenter(solid: TessellatedSolid): [number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const f of solid.faces) {
    const p = f.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const x = p[i]!;
      const y = p[i + 1]!;
      const z = p[i + 2]!;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) return [0, 0, 0];
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
}

function projRange(
  faces: TessellatedSolid['faces'],
  origin: [number, number, number],
  axis: [number, number, number],
): [number, number] | null {
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const f of faces) {
    const p = f.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const t =
        (p[i]! - origin[0]) * axis[0] +
        (p[i + 1]! - origin[1]) * axis[1] +
        (p[i + 2]! - origin[2]) * axis[2];
      if (t < tMin) tMin = t;
      if (t > tMax) tMax = t;
    }
  }
  if (!Number.isFinite(tMin)) return null;
  return [tMin, tMax];
}

function maxRadiusAroundAxis(
  faces: TessellatedSolid['faces'],
  origin: [number, number, number],
  axis: [number, number, number],
): number {
  let rMax = 0;
  for (const f of faces) {
    const p = f.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const vx = p[i]! - origin[0];
      const vy = p[i + 1]! - origin[1];
      const vz = p[i + 2]! - origin[2];
      const along = vx * axis[0] + vy * axis[1] + vz * axis[2];
      const r = Math.hypot(vx - along * axis[0], vy - along * axis[1], vz - along * axis[2]);
      if (r > rMax) rMax = r;
    }
  }
  return rMax;
}

function findAxisFromSolids(
  solidA: TessellatedSolid,
  solidB: TessellatedSolid,
  threadFacesA: TessellatedSolid['faces'],
  threadFacesB: TessellatedSolid['faces'],
): { origin: [number, number, number]; dir: [number, number, number] } {
  // 1. Prefer exact B-Rep cylinder metadata on either body (coaxial wall/bore)
  for (const s of [solidA, solidB]) {
    for (const f of s.faces) {
      if (f.cylinder) {
        return {
          origin: [...f.cylinder.origin] as [number, number, number],
          dir: norm3(f.cylinder.axis),
        };
      }
    }
  }

  // 2. Next prefer flat end-cap / thread.5 face normal (strictly perpendicular to the helix)
  let dir: [number, number, number] | null = null;
  for (const f of [...threadFacesA, ...threadFacesB]) {
    if (f.faceName.endsWith('/thread.5') || f.geomType === 'plane') {
      const n = averageTriangleNormal(f.positions, f.indices);
      if (n) {
        dir = n;
        break;
      }
    }
  }
  const origin = centroidOfFaces(threadFacesA) ?? centroidOfFaces(threadFacesB) ?? bboxCenter(solidA);
  return { origin, dir: dir ?? [0, 0, 1] };
}

/**
 * Extracts active coaxial mated thread pairs directly from the CAD document's
 * `solid.thread` features and their tessellated bodies.
 */
export function extractPhysicsThreadPairs(
  document: DocumentModel,
  solids: TessellatedSolid[],
): PhysicsThreadPair[] {
  const byId = new Map<string, TessellatedSolid>();
  for (const s of solids) byId.set(s.bodyId, s);

  const pairs: PhysicsThreadPair[] = [];
  const seen = new Set<string>();

  for (const feat of document.features ?? []) {
    if (feat.type !== 'solid.thread' || feat.suppressed) continue;
    const params = feat.params ?? {};
    if (params.modeled === false) continue;

    // Collect distinct body IDs participating in this thread feature
    const bodyIds = new Set<string>();
    if (typeof params.body === 'string' && byId.has(params.body)) bodyIds.add(params.body);
    if (typeof params.mateBody === 'string' && byId.has(params.mateBody)) bodyIds.add(params.mateBody);
    const rawFaces = feat.refs?.faces;
    if (Array.isArray(rawFaces)) {
      for (const r of rawFaces) {
        if (r && r.kind === 'topo' && byId.has(r.body)) bodyIds.add(r.body);
      }
    }
    if (bodyIds.size < 2) continue;

    const series = (typeof params.series === 'string' ? params.series : 'print') as ThreadSeries;
    const sizeId = typeof params.size === 'string' ? params.size : 'AUTO';
    const hand: ThreadHand = params.hand === 'left' ? 'left' : 'right';
    const sizeSpec = threadSizeSpec(series, sizeId);
    const pitchOverride = typeof params.pitch === 'number' && params.pitch > 0 ? params.pitch : null;

    // Match bodies that actually share thread faces emitted by this feature
    const threadFacesByBody = new Map<string, TessellatedSolid['faces']>();
    for (const bId of bodyIds) {
      const solid = byId.get(bId)!;
      const tFaces = solid.faces.filter(
        (f) => f.faceName.includes(feat.id) && f.faceName.includes('thread'),
      );
      if (tFaces.length > 0) threadFacesByBody.set(bId, tFaces);
    }

    const candidates = Array.from(threadFacesByBody.keys());
    for (let i = 0; i < candidates.length; i += 1) {
      for (let j = i + 1; j < candidates.length; j += 1) {
        const idA = candidates[i]!;
        const idB = candidates[j]!;
        const pairKey = idA < idB ? `${idA}::${idB}` : `${idB}::${idA}`;
        if (seen.has(pairKey)) continue;

        const tfA = threadFacesByBody.get(idA)!;
        const tfB = threadFacesByBody.get(idB)!;

        // Verify opposing roles when encoded in face names (_ext vs _int)
        const aIsExt = tfA.some((f) => f.faceName.includes('_ext/'));
        const aIsInt = tfA.some((f) => f.faceName.includes('_int/'));
        const bIsExt = tfB.some((f) => f.faceName.includes('_ext/'));
        const bIsInt = tfB.some((f) => f.faceName.includes('_int/'));
        if (!((aIsExt && bIsInt) || (aIsInt && bIsExt))) continue;

        const extId = aIsExt ? idA : idB;
        const intId = aIsExt ? idB : idA;
        const extSolid = byId.get(extId)!;
        const intSolid = byId.get(intId)!;
        const extTF = threadFacesByBody.get(extId)!;
        const intTF = threadFacesByBody.get(intId)!;

        const { origin, dir: rawDir } = findAxisFromSolids(extSolid, intSolid, extTF, intTF);

        // Verify coaxial alignment and overlapping axial span
        const rExt = maxRadiusAroundAxis(extTF, origin, rawDir);
        const rInt = maxRadiusAroundAxis(intTF, origin, rawDir);
        const diameterMm = 2 * Math.max(rExt, rInt);
        if (!(diameterMm > 0.5)) continue;

        const spanExt = projRange(extTF, origin, rawDir);
        const spanInt = projRange(intTF, origin, rawDir);
        if (!spanExt || !spanInt) continue;
        const overlapMin = Math.max(spanExt[0], spanInt[0]);
        const overlapMax = Math.min(spanExt[1], spanInt[1]);
        const overlapLen = overlapMax - overlapMin;
        if (overlapLen < 0.25) continue;

        // Orient axisDir so moving intSolid (nut/lid) along +axisDir pulls it OFF extSolid (bolt/jar)
        const cExt = bboxCenter(extSolid);
        const cInt = bboxCenter(intSolid);
        const rel = dot3(
          [cInt[0] - cExt[0], cInt[1] - cExt[1], cInt[2] - cExt[2]],
          rawDir,
        );
        const axisDir: [number, number, number] =
          rel >= 0 ? rawDir : [-rawDir[0], -rawDir[1], -rawDir[2]];

        const pitchMm =
          pitchOverride ??
          (sizeSpec && sizeSpec.id !== 'AUTO' ? sizeSpec.pitch : autoPrintPitchMm(diameterMm));

        seen.add(pairKey);
        pairs.push({
          bodyA: extId,
          bodyB: intId,
          axisOriginMm: origin,
          axisDir,
          pitchMm: Math.max(0.2, pitchMm),
          hand,
          releaseMm: Math.max(pitchMm, overlapLen),
        });
      }
    }
  }

  return pairs;
}
