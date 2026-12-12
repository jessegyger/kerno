import type { Face, Part, Plane } from '@classcad/smlibwasm';
import { makeFaceName } from '../core/naming/names';
import { MEET_PLANE_MM } from '../solid/meet';
import { fuseTouchingParts } from './combine';
import { batchNameFacesOnPart, mergeSmoothSplits } from './mergeCoplanar';

export type MirrorType = 'bodies' | 'faces';
export type MirrorOperation = 'join' | 'newBody';
export type MirrorDatumPlane = 'xy' | 'yz' | 'xz';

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
    let best: Face | null = null;
    let bestDist = Infinity;
    for (const candidate of pool) {
      const c = candidate.center();
      const d = Math.hypot(c.x - ref.at[0], c.y - ref.at[1], c.z - ref.at[2]);
      if (d < bestDist) {
        bestDist = d;
        best = candidate;
      }
    }
    if (namedPool.length === 0 && bestDist > 5.0) return null;
    return best;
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

export function mirrorBodiesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: MirrorOperation;
    sources: { id: string; part: Part }[];
    allBodies: { id: string; part: Part }[];
    plane: MirrorPlaneSpec;
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  if (options.sources.length === 0) {
    throw new Error('Mirror needs at least one body.');
  }
  const mirrorPlane = resolveMirrorPlane(smlib, options.plane, options.allBodies);
  const working = options.allBodies.map((b) => ({ id: b.id, part: b.part }));
  const touched: string[] = [];

  if (options.operation === 'newBody') {
    options.sources.forEach((src, idx) => {
      const mirrored = nameMirroredFaces(src.part.mirror(mirrorPlane), options.featureId, String(idx));
      const outId = options.outputIds?.[idx] || `body_${options.featureId}_${idx}`;
      const existingIdx = working.findIndex((b) => b.id === outId);
      if (existingIdx >= 0) working[existingIdx] = { id: outId, part: mirrored };
      else working.push({ id: outId, part: mirrored });
      touched.push(outId);
    });
    return { bodies: working, touched };
  }

  // Join mode: fuse each mirrored body into its touching/overlapping target (prioritizing source body),
  // or keep valid as a separate body if disjoint from all existing bodies.
  options.sources.forEach((src, idx) => {
    const mirrored = nameMirroredFaces(src.part.mirror(mirrorPlane), options.featureId, String(idx));
    const mirroredBox = mirrored.bbox();
    const candidateIndices: number[] = [];
    const srcIdx = working.findIndex((b) => b.id === src.id);
    if (srcIdx >= 0) candidateIndices.push(srcIdx);
    for (let i = 0; i < working.length; i += 1) {
      if (i !== srcIdx) candidateIndices.push(i);
    }

    let connected = false;
    for (const cIdx of candidateIndices) {
      const candidate = working[cIdx];
      if (!boxesNear(candidate.part.bbox(), mirroredBox, MEET_PLANE_MM + 0.05)) continue;
      try {
        const res = fuseTouchingParts(smlib, candidate.part, mirrored);
        if (res.connected) {
          working[cIdx] = { id: candidate.id, part: res.part };
          if (!touched.includes(candidate.id)) touched.push(candidate.id);
          connected = true;
          break;
        }
      } catch {
        // Fall through to mirror-plane micro-overlap fuse below.
      }
      // Coplanar tangent features (e.g. fillets meeting the mirror plane) can make an exact-touch
      // fuse fail; a 5-micron overlap normal to the mirror plane lets SMLib merge the two halves cleanly.
      const pn = mirrorPlane.normal;
      const nLen = Math.hypot(pn.x, pn.y, pn.z) || 1;
      const nx = pn.x / nLen;
      const ny = pn.y / nLen;
      const nz = pn.z / nLen;
      for (const eps of [0.005, -0.005, 0.02, -0.02]) {
        try {
          const shifted = mirrored.moved(new smlib.Location([nx * eps, ny * eps, nz * eps]));
          const fused = candidate.part.fuse(shifted);
          if ([...fused.solids()].length === 1 && fused.isValid() && fused.volume > 1e-6) {
            working[cIdx] = { id: candidate.id, part: fused };
            if (!touched.includes(candidate.id)) touched.push(candidate.id);
            connected = true;
            break;
          }
        } catch {
          // Try next direction/distance.
        }
      }
      if (connected) break;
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
