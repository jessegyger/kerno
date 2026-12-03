import type { Edge, Face, Part, Shell } from '@classcad/smlibwasm';
import { makeFaceName } from '../core/naming/names';

const MIN_PIECE_VOLUME = 1e-6;
const PLANE_DOT_TOL = 1e-3;

export type KernelSplitTool =
  | {
      kind: 'plane';
      origin: [number, number, number];
      normal: [number, number, number];
      xDir?: [number, number, number];
    }
  | {
      kind: 'face';
      face: Face;
    }
  | {
      kind: 'sketchSheet';
      chains3d: [number, number, number][][];
      normal: [number, number, number];
      extendTool: boolean;
    };

export interface SplitPartResult {
  id: string;
  part: Part;
  sourceBodyId: string;
  wasSplit: boolean;
}

type SlicablePart = Part & { _sliced?: (sheet: Shell) => [Part, Part] | null };

function normalizeVec(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function crossVec(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function planeFromFrame(
  smlib: typeof import('@classcad/smlibwasm'),
  origin: [number, number, number],
  normalInput: [number, number, number],
  xDirInput?: [number, number, number],
) {
  const n = normalizeVec(normalInput);
  let xDir: [number, number, number];
  if (xDirInput) {
    const d = xDirInput[0] * n[0] + xDirInput[1] * n[1] + xDirInput[2] * n[2];
    const proj: [number, number, number] = [
      xDirInput[0] - n[0] * d,
      xDirInput[1] - n[1] * d,
      xDirInput[2] - n[2] * d,
    ];
    xDir = Math.hypot(proj[0], proj[1], proj[2]) > 1e-6 ? normalizeVec(proj) : fallbackX(n);
  } else {
    xDir = fallbackX(n);
  }
  return new smlib.Plane(origin, xDir, n);
}

function fallbackX(n: [number, number, number]): [number, number, number] {
  const hint: [number, number, number] = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const cross = crossVec(hint, n);
  return normalizeVec(cross);
}

function expandValidLumps(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (const part of parts) {
    let lumps: Part[];
    try {
      lumps = [...part.solids()];
    } catch {
      lumps = [part];
    }
    for (const lump of lumps) {
      try {
        if ([...lump.faces()].length === 0) continue;
        if (lump.volume <= MIN_PIECE_VOLUME) continue;
        if (!lump.isValid()) continue;
        out.push(lump);
      } catch {
        // Ignore degenerate sliver fragments
      }
    }
  }
  return out;
}

function samePoint(
  a: { x: number; y: number; z: number },
  b: [number, number, number],
): boolean {
  return Math.abs(a.x - b[0]) < 1e-4 && Math.abs(a.y - b[1]) < 1e-4 && Math.abs(a.z - b[2]) < 1e-4;
}

/**
 * Name newly created cut cap faces on a split piece so every piece is fully
 * selectable, filletable, chamferable, and identifiable by timeline hover.
 */
function nameSplitCapFaces(
  part: Part,
  featureId: string,
  targetIdx: number,
  pieceIdx: number,
  planeMatch?: { origin: [number, number, number]; normal: [number, number, number] },
): Part {
  const unnamed = [...part.faces()].filter((face) => !face.name);
  if (unnamed.length === 0) return part;

  const candidates = unnamed
    .filter((face) => {
      if (!planeMatch) return true;
      if (!face.isPlanar) return false;
      const fn = face.normalAt();
      const align = Math.abs(
        fn.x * planeMatch.normal[0] + fn.y * planeMatch.normal[1] + fn.z * planeMatch.normal[2],
      );
      if (align < 0.995) return false;
      const c = face.center();
      const dist = Math.abs(
        (c.x - planeMatch.origin[0]) * planeMatch.normal[0] +
          (c.y - planeMatch.origin[1]) * planeMatch.normal[1] +
          (c.z - planeMatch.origin[2]) * planeMatch.normal[2],
      );
      return dist <= Math.max(PLANE_DOT_TOL, 0.02);
    })
    .map((face) => {
      const c = face.center();
      return { at: [c.x, c.y, c.z] as [number, number, number] };
    })
    .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.at[2] - b.at[2]);

  const toName =
    candidates.length > 0
      ? candidates
      : unnamed
          .map((face) => {
            const c = face.center();
            return { at: [c.x, c.y, c.z] as [number, number, number] };
          })
          .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.at[2] - b.at[2]);

  let next = part;
  toName.forEach((item, capIdx) => {
    const live = [...next.faces()].find((face) => !face.name && samePoint(face.center(), item.at));
    if (!live) return;
    const role = `split.${targetIdx}.${pieceIdx}.${capIdx}`;
    next = next.named(makeFaceName(featureId, role), { faces: [live] });
  });
  return next;
}

function buildSketchShell(
  smlib: typeof import('@classcad/smlibwasm'),
  part: Part,
  chains3d: [number, number, number][][],
  normalInput: [number, number, number],
  extendTool: boolean,
): Shell | null {
  const n = normalizeVec(normalInput);
  const bb = part.bbox();
  const reach = Math.max(bb.diagonal * 3 + 20, 50);

  const validChains = chains3d.filter((pts) => pts.length >= 2);
  if (validChains.length === 0) return null;

  // Build edges from chains; extend start/end tangents when extendTool is true.
  const allPts = validChains[0].map((p) => [...p] as [number, number, number]);
  for (let c = 1; c < validChains.length; c++) {
    const chain = validChains[c];
    for (let i = 1; i < chain.length; i++) {
      allPts.push([...chain[i]] as [number, number, number]);
    }
  }
  if (allPts.length < 2) return null;

  if (extendTool) {
    const first = allPts[0];
    const second = allPts[1];
    const d0 = normalizeVec([second[0] - first[0], second[1] - first[1], second[2] - first[2]]);
    allPts[0] = [first[0] - d0[0] * reach, first[1] - d0[1] * reach, first[2] - d0[2] * reach];

    const last = allPts[allPts.length - 1];
    const prev = allPts[allPts.length - 2];
    const d1 = normalizeVec([last[0] - prev[0], last[1] - prev[1], last[2] - prev[2]]);
    allPts[allPts.length - 1] = [last[0] + d1[0] * reach, last[1] + d1[1] * reach, last[2] + d1[2] * reach];
  }

  const edges: Edge[] = [];
  for (let i = 0; i + 1 < allPts.length; i++) {
    const a = allPts[i];
    const b = allPts[i + 1];
    if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) <= 1e-6) continue;
    edges.push(smlib.Line(a, b));
  }
  if (edges.length === 0) return null;

  const profile = edges.length === 1 ? edges[0] : new smlib.Wire(edges);
  const extruded = smlib.extrude(profile, reach, { both: true, direction: n });
  return extruded as Shell;
}

function splitSinglePart(
  smlib: typeof import('@classcad/smlibwasm'),
  part: Part,
  tool: KernelSplitTool,
  featureId: string,
  targetIdx: number,
): { pieces: Part[]; wasSplit: boolean } {
  const wholeVol = part.volume;
  if (wholeVol <= MIN_PIECE_VOLUME) return { pieces: [part], wasSplit: false };

  let rawPieces: Part[] | null = null;
  let planeMatch: { origin: [number, number, number]; normal: [number, number, number] } | undefined;

  if (tool.kind === 'plane') {
    const n = normalizeVec(tool.normal);
    const tryPlane = (origin: [number, number, number]): Part[] | null => {
      const pl = planeFromFrame(smlib, origin, n, tool.xDir);
      try {
        const res = part.split(pl, 'both');
        const valid = expandValidLumps(res);
        if (valid.length < 2) return null;
        const total = valid.reduce((sum, p) => sum + p.volume, 0);
        if (Math.abs(total - wholeVol) > Math.max(1e-2, wholeVol * 1e-3)) return null;
        return res;
      } catch {
        return null;
      }
    };
    planeMatch = { origin: tool.origin, normal: n };
    rawPieces = tryPlane(tool.origin);
    // Coplanar shoulder-face fallback: when splitting a stepped body right along one of
    // its own planar faces, SMLib can refuse the exact coplanar plane. If the plane lies
    // strictly inside the body's span along `normal`, retry with a 1-micron offset.
    if (!rawPieces) {
      try {
        const bb = part.bbox();
        const corners: [number, number, number][] = [
          [bb.min.x, bb.min.y, bb.min.z], [bb.max.x, bb.min.y, bb.min.z],
          [bb.min.x, bb.max.y, bb.min.z], [bb.max.x, bb.max.y, bb.min.z],
          [bb.min.x, bb.min.y, bb.max.z], [bb.max.x, bb.min.y, bb.max.z],
          [bb.min.x, bb.max.y, bb.max.z], [bb.max.x, bb.max.y, bb.max.z],
        ];
        const projs = corners.map((c) => c[0] * n[0] + c[1] * n[1] + c[2] * n[2]);
        const minP = Math.min(...projs);
        const maxP = Math.max(...projs);
        const planeP = tool.origin[0] * n[0] + tool.origin[1] * n[1] + tool.origin[2] * n[2];
        if (planeP > minP + 1e-2 && planeP < maxP - 1e-2) {
          for (const eps of [1e-3, -1e-3]) {
            const nudgedOrigin: [number, number, number] = [
              tool.origin[0] + n[0] * eps,
              tool.origin[1] + n[1] * eps,
              tool.origin[2] + n[2] * eps,
            ];
            const attempt = tryPlane(nudgedOrigin);
            if (attempt) {
              rawPieces = attempt;
              planeMatch = { origin: nudgedOrigin, normal: n };
              break;
            }
          }
        }
      } catch {
        // Ignore bbox probe error
      }
    }
    if (!rawPieces) return { pieces: [part], wasSplit: false };
  } else if (tool.kind === 'face') {
    const fn = tool.face.normalAt();
    const fc = tool.face.center();
    planeMatch = { origin: [fc.x, fc.y, fc.z], normal: [fn.x, fn.y, fn.z] };
    try {
      const sheet = tool.face.toShell();
      const slicable = part as SlicablePart;
      rawPieces = typeof slicable._sliced === 'function' ? slicable._sliced(sheet) : null;
      if (!rawPieces) return { pieces: [part], wasSplit: false };
    } catch {
      return { pieces: [part], wasSplit: false };
    }
  } else {
    const n = normalizeVec(tool.normal);
    if (tool.extendTool && tool.chains3d.length === 1 && tool.chains3d[0].length === 2) {
      const [a, b] = tool.chains3d[0];
      const seg = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as [number, number, number];
      if (Math.hypot(seg[0], seg[1], seg[2]) <= 1e-6) {
        return { pieces: [part], wasSplit: false };
      }
      const xDir = normalizeVec(seg);
      const cutNormal = normalizeVec(crossVec(xDir, n));
      const pl = planeFromFrame(smlib, a, cutNormal, xDir);
      planeMatch = { origin: a, normal: cutNormal };
      try {
        rawPieces = part.split(pl, 'both');
      } catch {
        return { pieces: [part], wasSplit: false };
      }
    } else {
      const shell = buildSketchShell(smlib, part, tool.chains3d, n, tool.extendTool);
      if (!shell) return { pieces: [part], wasSplit: false };
      try {
        if (tool.extendTool) {
          rawPieces = part.split(shell, 'both');
        } else {
          const slicable = part as SlicablePart;
          rawPieces = typeof slicable._sliced === 'function' ? slicable._sliced(shell) : null;
        }
      } catch {
        return { pieces: [part], wasSplit: false };
      }
      if (!rawPieces) return { pieces: [part], wasSplit: false };
    }
  }

  const lumps = expandValidLumps(rawPieces);
  if (lumps.length < 2) {
    return { pieces: [part], wasSplit: false };
  }

  const totalAfter = lumps.reduce((sum, p) => sum + p.volume, 0);
  if (Math.abs(totalAfter - wholeVol) > Math.max(1e-2, wholeVol * 1e-3)) {
    return { pieces: [part], wasSplit: false };
  }

  const named = lumps.map((piece, idx) => nameSplitCapFaces(piece, featureId, targetIdx, idx, planeMatch));
  return { pieces: named, wasSplit: true };
}

function nextSplitBodyId(sourceId: string, taken: Set<string>): string {
  const root = sourceId.split('#')[0];
  let n = 2;
  let candidate = `${root}#${n}`;
  while (taken.has(candidate)) {
    n += 1;
    candidate = `${root}#${n}`;
  }
  taken.add(candidate);
  return candidate;
}

export function splitParts(
  smlib: typeof import('@classcad/smlibwasm'),
  targets: { id: string; part: Part }[],
  tool: KernelSplitTool,
  featureId: string,
  options: { extendTool: boolean; existingIds?: Set<string> },
): SplitPartResult[] {
  if (targets.length === 0) {
    throw new Error('Split Body needs at least one target body.');
  }

  const taken = new Set<string>(options.existingIds ?? targets.map((t) => t.id));
  for (const t of targets) taken.add(t.id);

  const results: SplitPartResult[] = [];
  let anySplit = false;

  targets.forEach((target, targetIdx) => {
    const { pieces, wasSplit } = splitSinglePart(smlib, target.part, tool, featureId, targetIdx);
    if (!wasSplit) {
      results.push({
        id: target.id,
        part: target.part,
        sourceBodyId: target.id,
        wasSplit: false,
      });
      return;
    }
    anySplit = true;
    pieces.forEach((piece, pieceIdx) => {
      const id = pieceIdx === 0 ? target.id : nextSplitBodyId(target.id, taken);
      results.push({
        id,
        part: piece,
        sourceBodyId: target.id,
        wasSplit: true,
      });
    });
  });

  if (!anySplit) {
    throw new Error(
      options.extendTool
        ? 'Splitting tool does not intersect any selected body.'
        : 'Splitting tool does not cut cleanly through any selected body. Enable Extend Splitting Tool to extend it.',
    );
  }

  return results;
}
