import type { Face, Part, Plane } from '@classcad/smlibwasm';
import { makeFaceName } from '../core/naming/names';
import { MEET_PLANE_MM } from '../solid/meet';
import { fuseTouchingParts } from './combine';
import { batchNameFacesOnPart, mergeSmoothSplits } from './mergeCoplanar';

export type MirrorType = 'bodies' | 'faces' | 'features';
export type MirrorOperation = 'join' | 'newBody';
export type MirrorDatumPlane = 'xy' | 'yz' | 'xz';

export interface MirrorFeatureDeltaSpec {
  featureId: string;
  before: { id: string; part: Part }[];
  after: { id: string; part: Part }[];
  toolDeltas?: { op: 'add' | 'cut'; bodyId?: string; part: Part }[];
}

export type MirrorPlaneSpec =
  | { kind: 'datum'; datum: MirrorDatumPlane }
  | {
      kind: 'face';
      body: string;
      faceName: string;
      at?: [number, number, number];
      normal?: [number, number, number];
    }
  | {
      kind: 'construction';
      id: string;
      origin?: [number, number, number];
      normal?: [number, number, number];
      xDir?: [number, number, number];
    };

export interface MirrorFaceRefSpec {
  faceName?: string;
  at?: [number, number, number];
}

const MIN_DELTA_VOL = 1e-6;

function boxesNear(
  a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
  b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
  pad: number,
): boolean {
  return (
    a.min.x <= b.max.x + pad &&
    b.min.x <= a.max.x + pad &&
    a.min.y <= b.max.y + pad &&
    b.min.y <= a.max.y + pad &&
    a.min.z <= b.max.z + pad &&
    b.min.z <= a.max.z + pad
  );
}

export function resolveFaceOnPart(
  part: Part,
  ref: { faceName?: string; at?: [number, number, number] },
): Face | null {
  const allFaces = [...part.faces()];
  const name = typeof ref.faceName === 'string' ? ref.faceName : '';
  const namedPool = name ? allFaces.filter((item) => item.name === name) : [];
  const pool = namedPool.length > 0 ? namedPool : allFaces;
  if (pool.length === 0) return null;

  if (ref.at) {
    // Prefer exact point-to-surface distance so clicking anywhere on a large unnamed face
    // resolves to that exact face even when the click is far from its centroid.
    let bestSurf: Face | null = null;
    let bestSurfDist = Infinity;
    let bestSurfCenterDist = Infinity;
    let bestCenter: Face | null = null;
    let bestCenterDist = Infinity;
    for (const candidate of pool) {
      const c = candidate.center();
      const cd = Math.hypot(c.x - ref.at[0], c.y - ref.at[1], c.z - ref.at[2]);
      if (cd < bestCenterDist) {
        bestCenterDist = cd;
        bestCenter = candidate;
      }
      try {
        const sd = candidate.distanceTo(ref.at);
        if (
          Number.isFinite(sd) &&
          (sd < bestSurfDist - 1e-4 || (Math.abs(sd - bestSurfDist) <= 1e-4 && cd < bestSurfCenterDist))
        ) {
          bestSurfDist = sd;
          bestSurfCenterDist = cd;
          bestSurf = candidate;
        }
      } catch {
        // Fallback to center distance below
      }
    }
    if (bestSurf && bestSurfDist < 0.5) return bestSurf;
    if (namedPool.length === 0 && bestCenterDist > 5.0) return null;
    return bestCenter;
  }

  return pool[0] ?? null;
}

function fallbackXDir(n: [number, number, number]): [number, number, number] {
  const hint: [number, number, number] = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const cross: [number, number, number] = [
    hint[1] * n[2] - hint[2] * n[1],
    hint[2] * n[0] - hint[0] * n[2],
    hint[0] * n[1] - hint[1] * n[0],
  ];
  const len = Math.hypot(cross[0], cross[1], cross[2]) || 1;
  return [cross[0] / len, cross[1] / len, cross[2] / len];
}

export function resolveMirrorPlane(
  smlib: typeof import('@classcad/smlibwasm'),
  plane: MirrorPlaneSpec,
  bodies: { id: string; part: Part }[],
): Plane {
  if (plane.kind === 'datum') {
    if (plane.datum === 'xy') return smlib.Plane.XY;
    if (plane.datum === 'xz') return smlib.Plane.XZ;
    return smlib.Plane.YZ;
  }
  if (plane.kind === 'construction') {
    if (!plane.origin || !plane.normal) {
      throw new Error(`Construction plane '${plane.id}' was not found.`);
    }
    const len = Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]) || 1;
    const n: [number, number, number] = [
      plane.normal[0] / len,
      plane.normal[1] / len,
      plane.normal[2] / len,
    ];
    let xDir: [number, number, number];
    if (plane.xDir) {
      const d = plane.xDir[0] * n[0] + plane.xDir[1] * n[1] + plane.xDir[2] * n[2];
      const proj: [number, number, number] = [
        plane.xDir[0] - n[0] * d,
        plane.xDir[1] - n[1] * d,
        plane.xDir[2] - n[2] * d,
      ];
      const pLen = Math.hypot(proj[0], proj[1], proj[2]);
      xDir = pLen > 1e-6 ? [proj[0] / pLen, proj[1] / pLen, proj[2] / pLen] : fallbackXDir(n);
    } else {
      xDir = fallbackXDir(n);
    }
    return new smlib.Plane(plane.origin, xDir, n);
  }
  const host = bodies.find((b) => b.id === plane.body);
  if (!host) {
    throw new Error(`Mirror plane body '${plane.body}' was not found.`);
  }
  const face = resolveFaceOnPart(host.part, {
    faceName: plane.faceName,
    at: plane.at,
  });
  if (!face) {
    throw new Error('Mirror plane face was not found on its body anymore. Pick again.');
  }
  if (!face.isPlanar) {
    throw new Error('Mirror plane must be a planar face.');
  }
  return new smlib.Plane(face);
}

export function nameMirroredFaces(part: Part, featureId: string, tag: string): Part {
  const allFaces = [...part.faces()];
  const entries = allFaces
    .map((face, index) => {
      const c = face.center();
      return {
        face,
        index,
        at: [c.x, c.y, c.z] as [number, number, number],
        area: face.area,
        geomType: face.geomType,
      };
    })
    .sort((a, b) => {
      const dx = Math.round((a.at[0] - b.at[0]) * 1e4);
      if (dx !== 0) return dx;
      const dy = Math.round((a.at[1] - b.at[1]) * 1e4);
      if (dy !== 0) return dy;
      const dz = Math.round((a.at[2] - b.at[2]) * 1e4);
      if (dz !== 0) return dz;
      if (Math.abs(a.area - b.area) > 1e-4) return a.area - b.area;
      return a.geomType.localeCompare(b.geomType);
    });

  const faces: Face[] = [];
  const names: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    faces.push(entries[i].face);
    names.push(makeFaceName(featureId, `mirror.${tag}.${i}`));
  }
  return batchNameFacesOnPart(part, faces, names);
}

function removeFeatureFaces(part: Part, selected: Face[]): Part {
  try {
    return part.removeFaces(selected);
  } catch (primaryErr) {
    let allFillets: Face[] = [];
    try {
      allFillets = [...part.faces().fillets()];
    } catch {
      allFillets = [];
    }
    const filletSet = selected.filter((f) => allFillets.some((rf) => rf.equals(f)));
    if (filletSet.length > 0 && filletSet.length < selected.length) {
      try {
        const noFillet = part.removeFillets(filletSet);
        const nonFillets = selected.filter((f) => !filletSet.includes(f));
        const noFilletFaces = [...noFillet.faces()];
        const remaining: Face[] = [];
        for (const orig of nonFillets) {
          const oc = orig.center();
          const match = noFilletFaces
            .filter((f) => f.geomType === orig.geomType)
            .sort((a, b) => a.distanceTo(oc) - b.distanceTo(oc))[0];
          if (match && !remaining.some((r) => r.equals(match))) {
            remaining.push(match);
          }
        }
        if (remaining.length > 0) {
          return noFillet.removeFaces(remaining);
        }
      } catch {
        // Fall through to helpful error below.
      }
    }
    const detail = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    throw new Error(
      `Could not mirror selected faces: select all faces of the feature (e.g., side and cap of a boss, or wall and floor of a pocket). (${detail})`,
    );
  }
}

function splitPartByMirrorPlane(
  smlib: typeof import('@classcad/smlibwasm'),
  part: Part,
  mirrorPlane: Plane,
  keepSide: 1 | -1,
): Part | null {
  const wholeVol = part.volume;
  if (wholeVol <= MIN_DELTA_VOL) return null;

  const pn = mirrorPlane.normal;
  const nLen = Math.hypot(pn.x, pn.y, pn.z) || 1;
  const nx = pn.x / nLen;
  const ny = pn.y / nLen;
  const nz = pn.z / nLen;
  const po = mirrorPlane.origin;
  const ox = po.x;
  const oy = po.y;
  const oz = po.z;

  const bb = part.bbox();
  const corners: [number, number, number][] = [
    [bb.min.x, bb.min.y, bb.min.z],
    [bb.max.x, bb.min.y, bb.min.z],
    [bb.min.x, bb.max.y, bb.min.z],
    [bb.max.x, bb.max.y, bb.min.z],
    [bb.min.x, bb.min.y, bb.max.z],
    [bb.max.x, bb.min.y, bb.max.z],
    [bb.min.x, bb.max.y, bb.max.z],
    [bb.max.x, bb.max.y, bb.max.z],
  ];
  let minProj = Infinity;
  let maxProj = -Infinity;
  for (const [cx, cy, cz] of corners) {
    const d = (cx - ox) * nx + (cy - oy) * ny + (cz - oz) * nz;
    if (d < minProj) minProj = d;
    if (d > maxProj) maxProj = d;
  }
  // Plane does not meaningfully cut through this body.
  if (minProj >= -1e-2 || maxProj <= 1e-2) return null;

  const hint: [number, number, number] = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const xRaw: [number, number, number] = [
    hint[1] * nz - hint[2] * ny,
    hint[2] * nx - hint[0] * nz,
    hint[0] * ny - hint[1] * nx,
  ];
  const xLen = Math.hypot(xRaw[0], xRaw[1], xRaw[2]) || 1;
  const xDir: [number, number, number] = [xRaw[0] / xLen, xRaw[1] / xLen, xRaw[2] / xLen];

  const expandValid = (raw: Part[]): Part[] => {
    const out: Part[] = [];
    for (const p of raw) {
      let solids: Part[] = [];
      try {
        solids = [...p.solids()].map((s) => s as unknown as Part);
      } catch {
        solids = [];
      }
      const candidates = solids.length > 1 ? solids : [p];
      for (const c of candidates) {
        try {
          if (c.volume > MIN_DELTA_VOL) out.push(c);
        } catch {
          // ignore degenerate sliver
        }
      }
    }
    return out;
  };

  const trySplit = (plane: Plane): Part[] | null => {
    try {
      const raw = part.split(plane, 'both');
      const valid = expandValid(raw);
      if (valid.length < 2) return null;
      const total = valid.reduce((sum, p) => sum + p.volume, 0);
      if (Math.abs(total - wholeVol) > Math.max(1e-2, wholeVol * 1e-3)) return null;
      return valid;
    } catch {
      return null;
    }
  };

  let pieces = trySplit(mirrorPlane);
  if (!pieces) {
    // Coplanar shoulder-face fallback when the mirror plane lands flush on an interior face.
    for (const eps of [1e-3, -1e-3]) {
      const nudged = new smlib.Plane(
        [ox + nx * eps, oy + ny * eps, oz + nz * eps],
        xDir,
        [nx, ny, nz],
      );
      pieces = trySplit(nudged);
      if (pieces) break;
    }
  }
  if (!pieces) return null;

  const kept: Part[] = [];
  for (const piece of pieces) {
    const pb = piece.bbox();
    const mx = (pb.min.x + pb.max.x) * 0.5;
    const my = (pb.min.y + pb.max.y) * 0.5;
    const mz = (pb.min.z + pb.max.z) * 0.5;
    const signedDist = (mx - ox) * nx + (my - oy) * ny + (mz - oz) * nz;
    if (keepSide > 0 ? signedDist >= 0 : signedDist < 0) {
      kept.push(piece);
    }
  }
  if (kept.length === 0) return null;
  if (kept.length === 1) return kept[0];

  let combined = kept[0];
  for (let i = 1; i < kept.length; i += 1) {
    try {
      combined = combined.fuse(kept[i]);
    } catch {
      // Keep largest valid piece if disjoint multi-lump union throws.
      if (kept[i].volume > combined.volume) combined = kept[i];
    }
  }
  return combined;
}

function fuseMirrorHalfWithFallback(
  smlib: typeof import('@classcad/smlibwasm'),
  base: Part,
  mirrored: Part,
  mirrorPlane: Plane,
): Part | null {
  try {
    const res = fuseTouchingParts(smlib, base, mirrored);
    if (res.connected) return res.part;
  } catch {
    // Fall through to mirror-plane micro-overlap fuse below.
  }
  const pn = mirrorPlane.normal;
  const nLen = Math.hypot(pn.x, pn.y, pn.z) || 1;
  const nx = pn.x / nLen;
  const ny = pn.y / nLen;
  const nz = pn.z / nLen;
  for (const eps of [0.005, -0.005, 0.02, -0.02]) {
    try {
      const shifted = mirrored.moved(new smlib.Location([nx * eps, ny * eps, nz * eps]));
      const fused = base.fuse(shifted);
      if ([...fused.solids()].length === 1 && fused.isValid() && fused.volume > 1e-6) {
        return fused;
      }
    } catch {
      // Try next direction/distance.
    }
  }
  return null;
}

export function mirrorBodiesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: MirrorOperation;
    sources: { id: string; part: Part }[];
    allBodies: { id: string; part: Part }[];
    plane: MirrorPlaneSpec;
    outputIds?: string[];
    halfMode?: boolean;
    halfSide?: 1 | -1;
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  if (options.sources.length === 0) {
    throw new Error('Mirror needs at least one body.');
  }
  const mirrorPlane = resolveMirrorPlane(smlib, options.plane, options.allBodies);
  const working = options.allBodies.map((b) => ({ id: b.id, part: b.part }));
  const touched: string[] = [];
  const halfSide: 1 | -1 = options.halfSide === -1 ? -1 : 1;

  if (options.operation === 'newBody') {
    options.sources.forEach((src, idx) => {
      const kept = options.halfMode
        ? splitPartByMirrorPlane(smlib, src.part, mirrorPlane, halfSide)
        : null;
      const toMirror = kept ?? src.part;
      const mirrored = nameMirroredFaces(toMirror.mirror(mirrorPlane), options.featureId, String(idx));
      const outId = options.outputIds?.[idx] || `body_${options.featureId}_${idx}`;
      const existingIdx = working.findIndex((b) => b.id === outId);
      if (existingIdx >= 0) working[existingIdx] = { id: outId, part: mirrored };
      else working.push({ id: outId, part: mirrored });
      touched.push(outId);
    });
    return { bodies: working, touched };
  }

  // Join mode: when halfMode is enabled and the mirror plane cuts through a source body,
  // keep only the selected half, mirror it across the plane, and fuse it into a symmetric solid.
  // Otherwise, mirror the full body and fuse it into its touching target (or keep valid if disjoint).
  options.sources.forEach((src, idx) => {
    const srcIdx = working.findIndex((b) => b.id === src.id);
    if (options.halfMode) {
      const kept = splitPartByMirrorPlane(smlib, src.part, mirrorPlane, halfSide);
      if (kept) {
        const mirroredHalf = nameMirroredFaces(kept.mirror(mirrorPlane), options.featureId, String(idx));
        const fused = fuseMirrorHalfWithFallback(smlib, kept, mirroredHalf, mirrorPlane);
        if (fused) {
          if (srcIdx >= 0) {
            working[srcIdx] = { id: src.id, part: fused };
            if (!touched.includes(src.id)) touched.push(src.id);
          } else {
            const outId = options.outputIds?.[idx] || `body_${options.featureId}_${idx}`;
            working.push({ id: outId, part: fused });
            if (!touched.includes(outId)) touched.push(outId);
          }
          return;
        }
        throw new Error('Could not symmetrize this body across the selected mirror plane.');
      }
    }

    const mirrored = nameMirroredFaces(src.part.mirror(mirrorPlane), options.featureId, String(idx));
    const mirroredBox = mirrored.bbox();
    const candidateIndices: number[] = [];
    if (srcIdx >= 0) candidateIndices.push(srcIdx);
    for (let i = 0; i < working.length; i += 1) {
      if (i !== srcIdx) candidateIndices.push(i);
    }

    let connected = false;
    for (const cIdx of candidateIndices) {
      const candidate = working[cIdx];
      if (!boxesNear(candidate.part.bbox(), mirroredBox, MEET_PLANE_MM + 0.05)) continue;
      const fused = fuseMirrorHalfWithFallback(smlib, candidate.part, mirrored, mirrorPlane);
      if (fused) {
        working[cIdx] = { id: candidate.id, part: fused };
        if (!touched.includes(candidate.id)) touched.push(candidate.id);
        connected = true;
        break;
      }
    }

    if (!connected) {
      const outId = options.outputIds?.[idx] || `body_${options.featureId}_${idx}`;
      const existingIdx = working.findIndex((b) => b.id === outId);
      if (existingIdx >= 0) working[existingIdx] = { id: outId, part: mirrored };
      else working.push({ id: outId, part: mirrored });
      if (!touched.includes(outId)) touched.push(outId);
    }
  });

  return { bodies: working, touched };
}

export function mirrorFacesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: MirrorOperation;
    faceGroups: { bodyId: string; faces: MirrorFaceRefSpec[] }[];
    allBodies: { id: string; part: Part }[];
    plane: MirrorPlaneSpec;
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  if (options.faceGroups.length === 0) {
    throw new Error('Mirror faces needs at least one selected face.');
  }
  const mirrorPlane = resolveMirrorPlane(smlib, options.plane, options.allBodies);
  const working = options.allBodies.map((b) => ({ id: b.id, part: b.part }));
  const touched: string[] = [];

  options.faceGroups.forEach((group, gIdx) => {
    const hostIdx = working.findIndex((b) => b.id === group.bodyId);
    if (hostIdx < 0) {
      throw new Error(`Target body '${group.bodyId}' was not found.`);
    }
    const hostPart = working[hostIdx].part;
    const selected: Face[] = [];
    for (const ref of group.faces) {
      const face = resolveFaceOnPart(hostPart, ref);
      if (face && !selected.some((existing) => existing.equals(face))) {
        selected.push(face);
      }
    }
    if (selected.length === 0) {
      throw new Error('Could not find the selected faces on that body anymore. Pick again.');
    }

    const clean = removeFeatureFaces(hostPart, selected);
    const added = hostPart.cut(clean);
    const removed = clean.cut(hostPart);
    const hasAdded = [...added.faces()].length > 0 && added.volume > MIN_DELTA_VOL;
    const hasRemoved = [...removed.faces()].length > 0 && removed.volume > MIN_DELTA_VOL;

    if (!hasAdded && !hasRemoved) {
      throw new Error('Selected faces produced no mirrorable geometry.');
    }

    const mirroredAdded = hasAdded
      ? nameMirroredFaces(added.mirror(mirrorPlane), options.featureId, `fa.${gIdx}`)
      : null;
    const mirroredRemoved = hasRemoved
      ? nameMirroredFaces(removed.mirror(mirrorPlane), options.featureId, `fr.${gIdx}`)
      : null;

    if (options.operation === 'newBody') {
      const outPart = mirroredAdded ?? mirroredRemoved;
      if (outPart) {
        const outId = options.outputIds?.[gIdx] || `body_${options.featureId}_${gIdx}`;
        const existingIdx = working.findIndex((b) => b.id === outId);
        if (existingIdx >= 0) working[existingIdx] = { id: outId, part: outPart };
        else working.push({ id: outId, part: outPart });
        if (!touched.includes(outId)) touched.push(outId);
      }
      return;
    }

    let current = hostPart;
    let hostModified = false;

    if (mirroredAdded) {
      const res = fuseTouchingParts(smlib, current, mirroredAdded);
      if (res.connected) {
        current = res.part;
        hostModified = true;
      } else {
        let bridgedOther = false;
        const addedBox = mirroredAdded.bbox();
        for (let i = 0; i < working.length; i += 1) {
          if (i === hostIdx) continue;
          if (!boxesNear(working[i].part.bbox(), addedBox, MEET_PLANE_MM + 0.05)) continue;
          try {
            const otherRes = fuseTouchingParts(smlib, working[i].part, mirroredAdded);
            if (otherRes.connected) {
              working[i] = { id: working[i].id, part: otherRes.part };
              if (!touched.includes(working[i].id)) touched.push(working[i].id);
              bridgedOther = true;
              break;
            }
          } catch {
            // Try next candidate
          }
        }
        if (!bridgedOther) {
          const outId = options.outputIds?.[gIdx] || `body_${options.featureId}_${gIdx}`;
          working.push({ id: outId, part: mirroredAdded });
          if (!touched.includes(outId)) touched.push(outId);
        }
      }
    }

    if (mirroredRemoved) {
      current = mergeSmoothSplits(current.cut(mirroredRemoved));
      hostModified = true;
    }

    if (hostModified) {
      working[hostIdx] = { id: working[hostIdx].id, part: current };
      if (!touched.includes(working[hostIdx].id)) touched.push(working[hostIdx].id);
    }
  });

  return { bodies: working, touched };
}

function samePartHandle(a: Part, b: Part): boolean {
  if (a === b) return true;
  const ha = (a as unknown as { _h?: unknown })._h;
  const hb = (b as unknown as { _h?: unknown })._h;
  return ha !== undefined && hb !== undefined && ha === hb;
}

function safeBooleanCut(a: Part, b: Part): Part | null {
  if (!boxesNear(a.bbox(), b.bbox(), 0.05)) return null;
  try {
    const res = a.cut(b);
    if ([...res.faces()].length === 0 || res.volume <= MIN_DELTA_VOL) return null;
    return res;
  } catch {
    return null;
  }
}

function padToolOpenAirFaces(tool: Part, host: Part, pad = 0.5): Part | null {
  const openFaces: Face[] = [];
  for (const face of tool.faces()) {
    if (!face.isPlanar) continue;
    try {
      const c = face.center();
      const n = face.normalAt();
      const outCls = host.classify([c.x + n.x * 0.1, c.y + n.y * 0.1, c.z + n.z * 0.1])[0];
      const onCls = host.classify([c.x, c.y, c.z])[0];
      if (outCls === 'outside' && onCls !== 'inside') {
        openFaces.push(face);
      }
    } catch {
      // Skip face if classification fails.
    }
  }
  if (openFaces.length === 0) return null;
  try {
    const padded = tool.offsetFaces(openFaces, pad);
    if (padded.isValid() && padded.volume > tool.volume + MIN_DELTA_VOL) return padded;
  } catch {
    // Try offsetting open-air faces one at a time.
  }
  let current = tool;
  let changed = false;
  for (const face of openFaces) {
    try {
      const next = current.offsetFaces([face], pad);
      if (next.isValid() && next.volume > current.volume + MIN_DELTA_VOL) {
        current = next;
        changed = true;
      }
    } catch {
      // Skip face that cannot offset cleanly.
    }
  }
  return changed ? current : null;
}

function cutMirroredTool(current: Part, tool: Part): Part {
  const inputStrict = current.isValid({ strict: true });
  const tryCut = (cutter: Part): Part | null => {
    try {
      const raw = current.cut(cutter);
      if (
        [...raw.faces()].length > 0 &&
        raw.volume < current.volume - MIN_DELTA_VOL * 0.5 &&
        (!inputStrict || raw.isValid({ strict: true }))
      ) {
        const merged = mergeSmoothSplits(raw, undefined, 1e-4);
        return !inputStrict || merged.isValid({ strict: true }) ? merged : raw;
      }
    } catch {
      // Caller will fall back.
    }
    return null;
  };
  const direct = tryCut(tool);
  if (direct) return direct;
  const padded = padToolOpenAirFaces(tool, current, 0.5);
  if (padded) {
    const paddedCut = tryCut(padded);
    if (paddedCut) return paddedCut;
  }
  throw new Error('Could not apply mirrored feature cut cleanly to the target body.');
}

export function mirrorFeaturesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: MirrorOperation;
    featureDeltas: MirrorFeatureDeltaSpec[];
    targetBodyId?: string;
    allBodies: { id: string; part: Part }[];
    plane: MirrorPlaneSpec;
    outputIds?: string[];
    cutTool?: (target: Part, tool: Part) => Part;
  },
): {
  bodies: { id: string; part: Part }[];
  touched: string[];
  toolDeltas: { op: 'add' | 'cut'; bodyId?: string; part: Part }[];
} {
  if (options.featureDeltas.length === 0) {
    throw new Error('Mirror features needs at least one selected feature.');
  }
  const mirrorPlane = resolveMirrorPlane(smlib, options.plane, options.allBodies);
  const working = options.allBodies.map((b) => ({ id: b.id, part: b.part }));
  const touched: string[] = [];
  const appliedToolDeltas: { op: 'add' | 'cut'; bodyId?: string; part: Part }[] = [];

  const addedDeltas: { bodyId: string; part: Part; key: string }[] = [];
  const removedDeltas: { bodyId: string; part: Part; key: string }[] = [];

  options.featureDeltas.forEach((delta, dIdx) => {
    if (delta.toolDeltas && delta.toolDeltas.length > 0) {
      delta.toolDeltas.forEach((td, tIdx) => {
        try {
          if ([...td.part.faces()].length === 0 || td.part.volume <= MIN_DELTA_VOL) return;
        } catch {
          return;
        }
        const entry = {
          bodyId: td.bodyId ?? options.targetBodyId ?? '',
          part: td.part,
          key: `ft.${dIdx}.${tIdx}`,
        };
        if (td.op === 'add') addedDeltas.push(entry);
        else removedDeltas.push(entry);
      });
      return;
    }
    const beforeById = new Map(delta.before.map((b) => [b.id, b.part]));
    for (const afterBody of delta.after) {
      const beforePart = beforeById.get(afterBody.id);
      if (!beforePart) {
        if ([...afterBody.part.faces()].length > 0 && afterBody.part.volume > MIN_DELTA_VOL) {
          addedDeltas.push({ bodyId: afterBody.id, part: afterBody.part, key: `fa.${dIdx}.${afterBody.id}` });
        }
        continue;
      }
      if (samePartHandle(afterBody.part, beforePart)) continue;
      const addPart = safeBooleanCut(afterBody.part, beforePart);
      if (addPart) {
        addedDeltas.push({ bodyId: afterBody.id, part: addPart, key: `fa.${dIdx}.${afterBody.id}` });
      }
      const remPart = safeBooleanCut(beforePart, afterBody.part);
      if (remPart) {
        removedDeltas.push({ bodyId: afterBody.id, part: remPart, key: `fr.${dIdx}.${afterBody.id}` });
      }
    }
  });

  if (addedDeltas.length === 0 && removedDeltas.length === 0) {
    throw new Error('Selected features produced no mirrorable geometry.');
  }

  let outIdx = 0;
  for (const add of addedDeltas) {
    const mirroredAdded = nameMirroredFaces(add.part.mirror(mirrorPlane), options.featureId, add.key);
    if (options.operation === 'newBody') {
      const outId = options.outputIds?.[outIdx] || `body_${options.featureId}_${outIdx}`;
      outIdx += 1;
      const existingIdx = working.findIndex((b) => b.id === outId);
      if (existingIdx >= 0) working[existingIdx] = { id: outId, part: mirroredAdded };
      else working.push({ id: outId, part: mirroredAdded });
      if (!touched.includes(outId)) touched.push(outId);
      appliedToolDeltas.push({ op: 'add', bodyId: outId, part: mirroredAdded });
      continue;
    }

    const hostId = options.targetBodyId ?? add.bodyId;
    const hostIdx = working.findIndex((b) => b.id === hostId);
    let connected = false;
    if (hostIdx >= 0) {
      const res = fuseTouchingParts(smlib, working[hostIdx].part, mirroredAdded);
      if (res.connected) {
        working[hostIdx] = { id: working[hostIdx].id, part: res.part };
        if (!touched.includes(working[hostIdx].id)) touched.push(working[hostIdx].id);
        appliedToolDeltas.push({ op: 'add', bodyId: working[hostIdx].id, part: mirroredAdded });
        connected = true;
      }
    }
    if (!connected) {
      const addedBox = mirroredAdded.bbox();
      for (let i = 0; i < working.length; i += 1) {
        if (i === hostIdx) continue;
        if (!boxesNear(working[i].part.bbox(), addedBox, MEET_PLANE_MM + 0.05)) continue;
        try {
          const otherRes = fuseTouchingParts(smlib, working[i].part, mirroredAdded);
          if (otherRes.connected) {
            working[i] = { id: working[i].id, part: otherRes.part };
            if (!touched.includes(working[i].id)) touched.push(working[i].id);
            appliedToolDeltas.push({ op: 'add', bodyId: working[i].id, part: mirroredAdded });
            connected = true;
            break;
          }
        } catch {
          // Try next candidate.
        }
      }
    }
    if (!connected) {
      const outId = options.outputIds?.[outIdx] || `body_${options.featureId}_${outIdx}`;
      outIdx += 1;
      working.push({ id: outId, part: mirroredAdded });
      if (!touched.includes(outId)) touched.push(outId);
      appliedToolDeltas.push({ op: 'add', bodyId: outId, part: mirroredAdded });
    }
  }

  for (const rem of removedDeltas) {
    const mirroredRemoved = nameMirroredFaces(rem.part.mirror(mirrorPlane), options.featureId, rem.key);
    if (options.operation === 'newBody') {
      const outId = options.outputIds?.[outIdx] || `body_${options.featureId}_${outIdx}`;
      outIdx += 1;
      const existingIdx = working.findIndex((b) => b.id === outId);
      if (existingIdx >= 0) working[existingIdx] = { id: outId, part: mirroredRemoved };
      else working.push({ id: outId, part: mirroredRemoved });
      if (!touched.includes(outId)) touched.push(outId);
      appliedToolDeltas.push({ op: 'add', bodyId: outId, part: mirroredRemoved });
      continue;
    }

    const hostId = options.targetBodyId ?? rem.bodyId;
    const hostIdx = working.findIndex((b) => b.id === hostId);
    if (hostIdx < 0) {
      throw new Error(`Target body '${hostId}' was not found.`);
    }
    let nextPart: Part | null = null;
    if (options.cutTool) {
      try {
        const res = options.cutTool(working[hostIdx].part, mirroredRemoved);
        if (
          [...res.faces()].length > 0 &&
          res.volume < working[hostIdx].part.volume - MIN_DELTA_VOL * 0.5
        ) {
          nextPart = res;
        }
      } catch {
        // Fall through to cutMirroredTool fallback.
      }
    }
    if (!nextPart) {
      nextPart = cutMirroredTool(working[hostIdx].part, mirroredRemoved);
    }
    working[hostIdx] = { id: working[hostIdx].id, part: nextPart };
    if (!touched.includes(working[hostIdx].id)) touched.push(working[hostIdx].id);
    appliedToolDeltas.push({ op: 'cut', bodyId: working[hostIdx].id, part: mirroredRemoved });
  }

  return { bodies: working, touched, toolDeltas: appliedToolDeltas };
}
