import type { Face, Part } from '@classcad/smlibwasm';
import { makeFaceName } from '../core/naming/names';
import { MEET_PLANE_MM } from '../solid/meet';
import { fuseTouchingParts } from './combine';
import { batchNameFacesOnPart, mergeSmoothSplits } from './mergeCoplanar';
import { resolveFaceOnPart } from './mirror';

export type PatternObjectType = 'bodies' | 'faces';
export type PatternOperation = 'join' | 'newBody';
export type RectPatternSpacing = 'extent' | 'spacing';
export type RectPatternDirection = 'oneSide' | 'symmetric';
export type CircPatternType = 'full' | 'partial' | 'symmetric';
export type PatternDatumAxis = 'x' | 'y' | 'z';

export type Vec3 = [number, number, number];

export interface PatternFaceRefSpec {
  faceName?: string;
  at?: Vec3;
}

export interface ResolvedAxis3d {
  origin: Vec3;
  direction: Vec3;
}

const MIN_DELTA_VOL = 1e-6;
const MAX_PATTERN_COUNT = 100;

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

export function normalizeVec3(v: Vec3, fallback: Vec3 = [1, 0, 0]): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len < 1e-9) return fallback;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function datumAxisVector(axis: PatternDatumAxis): ResolvedAxis3d {
  if (axis === 'y') return { origin: [0, 0, 0], direction: [0, 1, 0] };
  if (axis === 'z') return { origin: [0, 0, 0], direction: [0, 0, 1] };
  return { origin: [0, 0, 0], direction: [1, 0, 0] };
}

/** Picks a clean unit vector orthogonal to `dir`, preferring +Y for X, +X for Y/Z. */
export function defaultOrthogonalDir(dir: Vec3): Vec3 {
  const u = normalizeVec3(dir, [1, 0, 0]);
  const hint: Vec3 =
    Math.abs(u[2]) > 0.9
      ? [1, 0, 0]
      : Math.abs(u[0]) > 0.9
        ? [0, 1, 0]
        : [0, 0, 1];
  const cx = u[1] * hint[2] - u[2] * hint[1];
  const cy = u[2] * hint[0] - u[0] * hint[2];
  const cz = u[0] * hint[1] - u[1] * hint[0];
  const len = Math.hypot(cx, cy, cz);
  if (len < 1e-6) return [0, 1, 0];
  // For X=[1,0,0] with hint=[0,1,0], cross is +Z; prefer +Y when u is horizontal along X
  if (Math.abs(u[2]) < 1e-3 && Math.abs(u[0]) > 0.9) return [0, 1, 0];
  if (Math.abs(u[2]) < 1e-3 && Math.abs(u[1]) > 0.9) return [1, 0, 0];
  return [cx / len, cy / len, cz / len];
}

function axisOffsets1D(
  count: number,
  distance: number,
  spacingType: RectPatternSpacing,
  directionType: RectPatternDirection,
): number[] {
  const c = Math.max(1, Math.min(MAX_PATTERN_COUNT, Math.round(count || 1)));
  if (c <= 1 || !Number.isFinite(distance) || Math.abs(distance) < 1e-6) {
    return [0];
  }
  const step = spacingType === 'extent' ? distance / (c - 1) : distance;
  if (directionType === 'symmetric') {
    const out = [0];
    for (let idx = 0; idx < c - 1; idx += 1) {
      const ring = Math.floor(idx / 2) + 1;
      const sign = idx % 2 === 0 ? 1 : -1;
      out.push(sign * ring * step);
    }
    return out;
  }
  const out: number[] = [];
  for (let i = 0; i < c; i += 1) {
    out.push(i * step);
  }
  return out;
}

export interface RectPatternMathInput {
  dir1: Vec3;
  count1: number;
  distance1: number;
  spacingType1: RectPatternSpacing;
  directionType1: RectPatternDirection;
  dir2?: Vec3;
  count2?: number;
  distance2?: number;
  spacingType2?: RectPatternSpacing;
  directionType2?: RectPatternDirection;
}

/**
 * Computes all copy translation vectors [dx, dy, dz] for a 3D rectangular pattern.
 * Skips the original instance at [0, 0, 0].
 */
export function computeRectPatternTranslations(input: RectPatternMathInput): Vec3[] {
  const u1 = normalizeVec3(input.dir1, [1, 0, 0]);
  const u2 = input.dir2 ? normalizeVec3(input.dir2, defaultOrthogonalDir(u1)) : defaultOrthogonalDir(u1);
  const off1 = axisOffsets1D(input.count1, input.distance1, input.spacingType1, input.directionType1);
  const off2 = axisOffsets1D(
    input.count2 ?? 1,
    input.distance2 ?? 0,
    input.spacingType2 ?? 'spacing',
    input.directionType2 ?? 'oneSide',
  );

  const out: Vec3[] = [];
  for (let i = 0; i < off1.length; i += 1) {
    for (let j = 0; j < off2.length; j += 1) {
      if (i === 0 && j === 0) continue;
      const s1 = off1[i];
      const s2 = off2[j];
      const dx = round6(s1 * u1[0] + s2 * u2[0]);
      const dy = round6(s1 * u1[1] + s2 * u2[1]);
      const dz = round6(s1 * u1[2] + s2 * u2[2]);
      if (Math.hypot(dx, dy, dz) < 1e-6) continue;
      out.push([dx, dy, dz]);
    }
  }
  return out;
}

/**
 * Computes copy rotation angles in degrees around the pattern axis.
 * Skips the original instance at 0 deg.
 */
export function computeCircPatternAnglesDeg(
  count: number,
  type: CircPatternType,
  angleDeg: number,
  flip = false,
): number[] {
  const c = Math.max(1, Math.min(MAX_PATTERN_COUNT, Math.round(count || 1)));
  if (c < 2) return [];
  const dir = flip ? -1 : 1;

  if (type === 'full') {
    const step = (dir * 360) / c;
    const out: number[] = [];
    for (let k = 1; k < c; k += 1) {
      out.push(round6(k * step));
    }
    return out;
  }

  const sweep = Number.isFinite(angleDeg) ? angleDeg : 0;
  if (Math.abs(sweep) < 1e-6) return [];
  const total = dir * sweep;
  const step = total / (c - 1);

  if (type === 'partial') {
    const out: number[] = [];
    for (let k = 1; k < c; k += 1) {
      out.push(round6(k * step));
    }
    return out;
  }

  // Symmetric: distribute copies symmetrically on both sides of the original.
  const out: number[] = [];
  for (let idx = 0; idx < c - 1; idx += 1) {
    const ring = Math.floor(idx / 2) + 1;
    const sign = idx % 2 === 0 ? 1 : -1;
    out.push(round6(sign * ring * step));
  }
  return out;
}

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

function namePatternFaces(part: Part, featureId: string, prefix: string, tag: string): Part {
  const allFaces = [...part.faces()];
  const entries = allFaces
    .map((face, index) => {
      const c = face.center();
      return {
        face,
        index,
        at: [c.x, c.y, c.z] as Vec3,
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
    names.push(makeFaceName(featureId, `${prefix}.${tag}.${i}`));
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
      `Could not pattern selected faces: select all faces of the feature (e.g., side and cap of a boss, or wall and floor of a pocket). (${detail})`,
    );
  }
}

function applyPatternedBodies(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    prefix: string;
    operation: PatternOperation;
    sources: { id: string; part: Part }[];
    allBodies: { id: string; part: Part }[];
    outputIds?: string[];
    transforms: ((part: Part) => Part)[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  if (options.sources.length === 0) {
    throw new Error('Pattern needs at least one body.');
  }
  const working = options.allBodies.map((b) => ({ id: b.id, part: b.part }));
  const touched: string[] = [];
  if (options.transforms.length === 0) {
    return { bodies: working, touched };
  }

  let flatIdx = 0;

  if (options.operation === 'newBody') {
    options.sources.forEach((src, srcIdx) => {
      options.transforms.forEach((xform, copyIdx) => {
        const copy = namePatternFaces(
          xform(src.part),
          options.featureId,
          options.prefix,
          `${srcIdx}.${copyIdx}`,
        );
        const outId = options.outputIds?.[flatIdx] || `body_${options.featureId}_${flatIdx}`;
        flatIdx += 1;
        const existingIdx = working.findIndex((b) => b.id === outId);
        if (existingIdx >= 0) working[existingIdx] = { id: outId, part: copy };
        else working.push({ id: outId, part: copy });
        if (!touched.includes(outId)) touched.push(outId);
      });
    });
    return { bodies: working, touched };
  }

  // Join mode: fuse each copy into its touching/overlapping target (prioritizing source body),
  // or keep as a separate body if disjoint from all existing bodies.
  options.sources.forEach((src, srcIdx) => {
    options.transforms.forEach((xform, copyIdx) => {
      const copy = namePatternFaces(
        xform(src.part),
        options.featureId,
        options.prefix,
        `${srcIdx}.${copyIdx}`,
      );
      const copyBox = copy.bbox();
      const candidateIndices: number[] = [];
      const srcIdxInWorking = working.findIndex((b) => b.id === src.id);
      if (srcIdxInWorking >= 0) candidateIndices.push(srcIdxInWorking);
      for (let i = 0; i < working.length; i += 1) {
        if (i !== srcIdxInWorking) candidateIndices.push(i);
      }

      let connected = false;
      for (const cIdx of candidateIndices) {
        const candidate = working[cIdx];
        if (!boxesNear(candidate.part.bbox(), copyBox, MEET_PLANE_MM + 0.05)) continue;
        try {
          const res = fuseTouchingParts(smlib, candidate.part, copy);
          if (res.connected) {
            working[cIdx] = { id: candidate.id, part: res.part };
            if (!touched.includes(candidate.id)) touched.push(candidate.id);
            connected = true;
            break;
          }
        } catch {
          // Continue checking other candidates if this pair failed to fuse.
        }
      }

      if (!connected) {
        const outId = options.outputIds?.[flatIdx] || `body_${options.featureId}_${flatIdx}`;
        const existingIdx = working.findIndex((b) => b.id === outId);
        if (existingIdx >= 0) working[existingIdx] = { id: outId, part: copy };
        else working.push({ id: outId, part: copy });
        if (!touched.includes(outId)) touched.push(outId);
      }
      flatIdx += 1;
    });
  });

  return { bodies: working, touched };
}

function applyPatternedFaces(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    prefix: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; part: Part }[];
    outputIds?: string[];
    transforms: ((part: Part) => Part)[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  if (options.faceGroups.length === 0) {
    throw new Error('Pattern faces needs at least one selected face.');
  }
  const working = options.allBodies.map((b) => ({ id: b.id, part: b.part }));
  const touched: string[] = [];
  if (options.transforms.length === 0) {
    return { bodies: working, touched };
  }

  let flatIdx = 0;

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
      throw new Error('Selected faces produced no patternable geometry.');
    }

    let current = hostPart;
    let hostModified = false;

    options.transforms.forEach((xform, copyIdx) => {
      const copyAdded = hasAdded
        ? namePatternFaces(xform(added), options.featureId, options.prefix, `fa.${gIdx}.${copyIdx}`)
        : null;
      const copyRemoved = hasRemoved
        ? namePatternFaces(xform(removed), options.featureId, options.prefix, `fr.${gIdx}.${copyIdx}`)
        : null;

      if (options.operation === 'newBody') {
        const outPart = copyAdded ?? copyRemoved;
        if (outPart) {
          const outId = options.outputIds?.[flatIdx] || `body_${options.featureId}_${flatIdx}`;
          const existingIdx = working.findIndex((b) => b.id === outId);
          if (existingIdx >= 0) working[existingIdx] = { id: outId, part: outPart };
          else working.push({ id: outId, part: outPart });
          if (!touched.includes(outId)) touched.push(outId);
        }
        flatIdx += 1;
        return;
      }

      if (copyAdded) {
        const res = fuseTouchingParts(smlib, current, copyAdded);
        if (res.connected) {
          current = res.part;
          hostModified = true;
        } else {
          let bridgedOther = false;
          const addedBox = copyAdded.bbox();
          for (let i = 0; i < working.length; i += 1) {
            if (i === hostIdx) continue;
            if (!boxesNear(working[i].part.bbox(), addedBox, MEET_PLANE_MM + 0.05)) continue;
            try {
              const otherRes = fuseTouchingParts(smlib, working[i].part, copyAdded);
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
            const outId = options.outputIds?.[flatIdx] || `body_${options.featureId}_${flatIdx}`;
            working.push({ id: outId, part: copyAdded });
            if (!touched.includes(outId)) touched.push(outId);
          }
        }
      }

      if (copyRemoved) {
        current = mergeSmoothSplits(current.cut(copyRemoved));
        hostModified = true;
      }
      flatIdx += 1;
    });

    if (hostModified) {
      working[hostIdx] = { id: working[hostIdx].id, part: current };
      if (!touched.includes(working[hostIdx].id)) touched.push(working[hostIdx].id);
    }
  });

  return { bodies: working, touched };
}

export function patternRectBodiesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    sources: { id: string; part: Part }[];
    allBodies: { id: string; part: Part }[];
    translations: Vec3[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const transforms = options.translations.map(
    ([dx, dy, dz]) =>
      (part: Part) =>
        part.translate(dx, dy, dz),
  );
  return applyPatternedBodies(smlib, {
    featureId: options.featureId,
    prefix: 'patRect',
    operation: options.operation,
    sources: options.sources,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}

export function patternRectFacesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; part: Part }[];
    translations: Vec3[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const transforms = options.translations.map(
    ([dx, dy, dz]) =>
      (part: Part) =>
        part.translate(dx, dy, dz),
  );
  return applyPatternedFaces(smlib, {
    featureId: options.featureId,
    prefix: 'patRect',
    operation: options.operation,
    faceGroups: options.faceGroups,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}

export function patternCircBodiesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    sources: { id: string; part: Part }[];
    allBodies: { id: string; part: Part }[];
    axis: ResolvedAxis3d;
    anglesDeg: number[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const dir = normalizeVec3(options.axis.direction, [0, 0, 1]);
  const ax = new smlib.Axis(options.axis.origin, dir);
  const transforms = options.anglesDeg.map(
    (deg) =>
      (part: Part) =>
        part.rotate(ax, deg),
  );
  return applyPatternedBodies(smlib, {
    featureId: options.featureId,
    prefix: 'patCirc',
    operation: options.operation,
    sources: options.sources,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}

export function patternCircFacesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; part: Part }[];
    axis: ResolvedAxis3d;
    anglesDeg: number[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const dir = normalizeVec3(options.axis.direction, [0, 0, 1]);
  const ax = new smlib.Axis(options.axis.origin, dir);
  const transforms = options.anglesDeg.map(
    (deg) =>
      (part: Part) =>
        part.rotate(ax, deg),
  );
  return applyPatternedFaces(smlib, {
    featureId: options.featureId,
    prefix: 'patCirc',
    operation: options.operation,
    faceGroups: options.faceGroups,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}
