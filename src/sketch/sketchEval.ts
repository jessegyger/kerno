import * as THREE from 'three';
import type { FeatureNode } from '../core/document/types';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import type { SMLibKernelAdapter } from '../kernel/adapter';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import { coplanarFaceGroups } from '../viewport/coplanarFaces';
import { unifiedFaceOutlineUv } from '../viewport/faceOutline';
import { toPlaneUv } from '../viewport/planes';
import { resolveSketchExternalRefsInDoc } from './externalRefs';
import type { SketchParams, SketchPatternAnchor, SketchPatternRelation } from './model';
import { regenerateOffsets } from './offsetRelation';
import { regenerateCornerRelations } from './cornerRelation';
import { withRegeneratedMirrors } from './mirrorRelation';
import {
  prepareSketchForSolve,
  regeneratePatterns,
  solvePreparedSketch,
  stampPatternCopiesOfOffsets,
} from './patternRelation';
import { syncPlacementToPlane, type PlaneId, type SketchPlacement } from './placement';

/**
 * A sketch stores curves and constraints. During regen it deterministically
 * re-solves from its persisted warm-start coordinates (and live external links)
 * so downstream solid features see up-to-date solved geometry.
 */
registerFeatureEvaluator('sketch', (adapter, doc, feature, bodies, ctx) => {
  const planeRef = feature.refs.plane;
  if (planeRef && !Array.isArray(planeRef) && planeRef.kind === 'datum') {
    const datum = doc.datums[planeRef.id];
    if (datum && !datum.builtIn && datum.kind === 'plane') {
      const sp = feature.params as unknown as SketchParams | undefined;
      const synced = syncPlacementToPlane(sp?.placement, sp?.plane ?? 'xy', datum.origin, datum.direction);
      if (synced.changed) {
        feature.params = {
          ...feature.params,
          plane: synced.plane,
          placement: synced.placement,
        };
      }
    }
  }
  const params = feature.params as unknown as (SketchParams & { preSolved?: boolean }) | undefined;
  if (params && Array.isArray(params.lines)) {
    const refreshed = refreshHostedOutline(adapter, feature, params, bodies);
    const resolvedExt = resolveSketchExternalRefsInDoc(refreshed, doc, bodies, adapter, ctx);
    if (params.preSolved && !resolvedExt.changed && refreshed === params) {
      return { kind: 'pass' };
    }
    const prepared = prepareSketchForSolve(resolvedExt.params);
    const { params: solvedParams, result } = solvePreparedSketch(prepared, ctx);
    const offsetDimIds = new Set<string>();
    for (const rel of solvedParams.offsets ?? []) {
      if (rel.dimensionId) offsetDimIds.add(rel.dimensionId);
      if (rel.dimension2Id) offsetDimIds.add(rel.dimension2Id);
    }
    const patterns = solvedParams.patterns ?? prepared.patterns;
    const patterned = patterns?.length
      ? regeneratePatterns(feature, { ...solvedParams, patterns }, ctx)
      : solvedParams;
    const cornerRelations = patterned.cornerRelations ?? prepared.cornerRelations;
    const withCorners = cornerRelations?.length
      ? regenerateCornerRelations(feature, { ...patterned, cornerRelations }, ctx)
      : patterned;
    const mirrors = withCorners.mirrors ?? prepared.mirrors;
    const mirrored = withRegeneratedMirrors(withCorners, mirrors, ctx);
    const forOffsets: SketchParams =
      offsetDimIds.size > 0 && resolvedExt.params.dimensions
        ? {
            ...mirrored,
            dimensions: {
              ...Object.fromEntries(
                Object.entries(resolvedExt.params.dimensions).filter(([id]) => offsetDimIds.has(id)),
              ),
              ...(mirrored.dimensions ?? {}),
            },
          }
        : mirrored;
    const regenerated = regenerateOffsets(feature, forOffsets, ctx);
    const finalParams = stampPatternCopiesOfOffsets(regenerated, ctx);
    feature.params = {
      ...finalParams,
      ...(refreshed.outlineCurves && refreshed.outlineCurves.length > 0
        ? { outlineCurves: refreshed.outlineCurves }
        : {}),
    } as unknown as Record<string, unknown>;
    if (result.status === 'conflict') {
      return {
        kind: 'pass',
        status: 'warning',
        statusMessage: `Conflicting sketch constraints (${result.conflicting.join(', ')})`,
      };
    }
  }
  return { kind: 'pass' };
});

function refreshHostedOutline(
  adapter: SMLibKernelAdapter,
  feature: FeatureNode,
  params: SketchParams,
  bodies: readonly BuiltBody[],
): SketchParams {
  const rawHost = feature.refs.host;
  const hostRef = rawHost && !Array.isArray(rawHost) && rawHost.kind === 'topo' ? (rawHost as TopoRef) : null;
  if (!hostRef || bodies.length === 0) return params;

  const hostBody = bodies.find((b) => b.bodyId === hostRef.body) ?? bodies[0];
  if (!hostBody) return params;

  const res = resolveTopoRef(hostRef.name, hostRef.signature, hostRef.policy, hostBody.nameTable);
  if (res.status === 'error' || res.entities.length === 0) return params;

  const entity = res.entities[0];
  const plane: PlaneId = params.plane;
  let placement: SketchPlacement | null = params.placement ?? null;
  if (placement) {
    const n = placement.normal;
    const o = placement.origin;
    const c = entity.signature.centroid;
    const delta = (c[0] - o[0]) * n[0] + (c[1] - o[1]) * n[1] + (c[2] - o[2]) * n[2];
    if (Math.abs(delta) > 1e-12) {
      placement = {
        ...placement,
        origin: [o[0] + n[0] * delta, o[1] + n[1] * delta, o[2] + n[2] * delta],
      };
    }
  }

  const toUv = (x: number, y: number, z: number): [number, number] => {
    const uv = toPlaneUv(new THREE.Vector3(x, y, z), plane, placement);
    return [uv[0], uv[1]];
  };

  let freshLoops: [number, number][][] | null = null;
  let freshCurves: import('./outlineCurves').SketchOutlineCurve[][] | null = null;
  const exactBRep = adapter.extractPlanarFaceOutlineBRep(
    hostBody.shape,
    entity.name,
    entity.signature.centroid,
    toUv,
  );
  if (exactBRep) {
    freshLoops = exactBRep.loops;
    freshCurves = exactBRep.curves;
  } else {
    freshLoops = adapter.extractSinglePlanarFaceOutlineUv(
      hostBody.shape,
      entity.name,
      entity.signature.centroid,
      toUv,
    );
  }
  if (!freshLoops) {
    let candidateFaces: { faceName: string; geomType?: string; positions: Float32Array; normals: Float32Array; indices: Uint32Array }[];
    let targetFaceIdx: number;
    const coplanarFast = adapter.tessellateCoplanarPlanarFaces(hostBody.shape, entity.name, entity.signature.centroid);
    if (coplanarFast) {
      candidateFaces = coplanarFast.faces;
      targetFaceIdx = coplanarFast.targetIdx;
    } else {
      let tess: ReturnType<SMLibKernelAdapter['tessellateSolid']>;
      try {
        tess = adapter.tessellateSolid(hostBody.bodyId, hostBody.shape, hostBody.nameTable);
      } catch {
        return placement && placement !== params.placement ? { ...params, placement } : params;
      }
      candidateFaces = tess.faces;
      targetFaceIdx = findMatchingFaceIndex(tess.faces, entity.name, entity.signature.centroid);
    }
    if (targetFaceIdx < 0) return placement && placement !== params.placement ? { ...params, placement } : params;

    const groups = coplanarFaceGroups(candidateFaces);
    const targetGroup = groups[targetFaceIdx];
    const groupMeshes = candidateFaces.filter((_, idx) => groups[idx] === targetGroup);
    if (groupMeshes.length === 0) return placement && placement !== params.placement ? { ...params, placement } : params;

    freshLoops = unifiedFaceOutlineUv(groupMeshes, toUv);
  }
  if (freshLoops.length === 0) return placement && placement !== params.placement ? { ...params, placement } : params;

  const oldOutline = Array.isArray(params.outline) ? params.outline : [];
  const aligned = alignOutlineLoopsWithCurves(oldOutline, freshLoops, freshCurves);
  const nextOutline = aligned.loops;
  const nextOutlineCurves = aligned.curves;
  const nextPatterns =
    params.patterns && params.patterns.length > 0
      ? remapPatternOutlineAnchors(params.patterns, oldOutline, nextOutline)
      : params.patterns;
  return {
    ...params,
    ...(placement ? { placement } : {}),
    outline: nextOutline,
    ...(nextOutlineCurves && nextOutlineCurves.length > 0 ? { outlineCurves: nextOutlineCurves } : {}),
    ...(nextPatterns !== params.patterns ? { patterns: nextPatterns } : {}),
  };
}

function remapOutlineAnchor(
  anchor: SketchPatternAnchor | undefined,
  fallbackUv: [number, number] | null | undefined,
  oldOutline: [number, number][][],
  nextOutline: [number, number][][],
): SketchPatternAnchor | undefined {
  if (!anchor) return anchor;
  if (
    anchor.kind !== 'outlineVertex' &&
    anchor.kind !== 'outlineMidpoint' &&
    anchor.kind !== 'outlineEdge'
  ) {
    return anchor;
  }
  const oldLoop = oldOutline[anchor.loopIndex];
  const nextLoop = nextOutline[anchor.loopIndex];
  if (!nextLoop || nextLoop.length < 2) return anchor;
  // If vertex count didn't change, the aligned index already tracks parametric resizes.
  if (oldLoop && oldLoop.length === nextLoop.length) return anchor;

  if (anchor.kind === 'outlineVertex') {
    const refPt = oldLoop?.[anchor.vertexIndex] ?? fallbackUv;
    if (!refPt) return anchor;
    let bestIdx = anchor.vertexIndex;
    let bestDist = Infinity;
    for (let i = 0; i < nextLoop.length; i += 1) {
      const d = Math.hypot(nextLoop[i][0] - refPt[0], nextLoop[i][1] - refPt[1]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx === anchor.vertexIndex ? anchor : { ...anchor, vertexIndex: bestIdx };
  }

  const oldA = oldLoop?.[anchor.segmentIndex];
  const oldB = oldLoop ? oldLoop[(anchor.segmentIndex + 1) % oldLoop.length] : undefined;
  const t = anchor.kind === 'outlineEdge' && typeof anchor.t === 'number' ? anchor.t : 0.5;
  const refPt: [number, number] | null =
    oldA && oldB
      ? [oldA[0] + (oldB[0] - oldA[0]) * t, oldA[1] + (oldB[1] - oldA[1]) * t]
      : (fallbackUv ?? null);
  if (!refPt) return anchor;

  let bestSeg = anchor.segmentIndex;
  let bestT = t;
  let bestDist = Infinity;
  for (let i = 0; i < nextLoop.length; i += 1) {
    const a = nextLoop[i];
    const b = nextLoop[(i + 1) % nextLoop.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    const projT =
      lenSq > 1e-12
        ? Math.max(0, Math.min(1, ((refPt[0] - a[0]) * dx + (refPt[1] - a[1]) * dy) / lenSq))
        : 0.5;
    const px = a[0] + dx * projT;
    const py = a[1] + dy * projT;
    const d = Math.hypot(refPt[0] - px, refPt[1] - py);
    if (d < bestDist) {
      bestDist = d;
      bestSeg = i;
      bestT = projT;
    }
  }
  if (anchor.kind === 'outlineMidpoint') {
    return bestSeg === anchor.segmentIndex ? anchor : { ...anchor, segmentIndex: bestSeg };
  }
  return bestSeg === anchor.segmentIndex && Math.abs(bestT - t) < 1e-6
    ? anchor
    : { ...anchor, segmentIndex: bestSeg, t: bestT };
}

function remapPatternOutlineAnchors(
  patterns: SketchPatternRelation[],
  oldOutline: [number, number][][],
  nextOutline: [number, number][][],
): SketchPatternRelation[] {
  let changed = false;
  const out = patterns.map((pat) => {
    const a1s = remapOutlineAnchor(pat.axis1StartRef, pat.axis1Start, oldOutline, nextOutline);
    const a1e = remapOutlineAnchor(pat.axis1EndRef, pat.axis1End, oldOutline, nextOutline);
    const a2s = remapOutlineAnchor(pat.axis2StartRef, pat.axis2Start, oldOutline, nextOutline);
    const a2e = remapOutlineAnchor(pat.axis2EndRef, pat.axis2End, oldOutline, nextOutline);
    if (
      a1s === pat.axis1StartRef &&
      a1e === pat.axis1EndRef &&
      a2s === pat.axis2StartRef &&
      a2e === pat.axis2EndRef
    ) {
      return pat;
    }
    changed = true;
    return {
      ...pat,
      ...(a1s !== undefined ? { axis1StartRef: a1s } : {}),
      ...(a1e !== undefined ? { axis1EndRef: a1e } : {}),
      ...(a2s !== undefined ? { axis2StartRef: a2s } : {}),
      ...(a2e !== undefined ? { axis2EndRef: a2e } : {}),
    };
  });
  return changed ? out : patterns;
}

function findMatchingFaceIndex(
  faces: { faceName: string; positions: Float32Array }[],
  targetName: string,
  centroid: [number, number, number],
): number {
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < faces.length; i += 1) {
    const f = faces[i];
    if (targetName ? f.faceName !== targetName : f.faceName !== '') continue;
    const pos = f.positions;
    if (pos.length < 3) {
      if (bestIdx < 0) bestIdx = i;
      continue;
    }
    let sx = 0;
    let sy = 0;
    let sz = 0;
    const count = pos.length / 3;
    for (let k = 0; k < pos.length; k += 3) {
      sx += pos[k];
      sy += pos[k + 1];
      sz += pos[k + 2];
    }
    const d = Math.hypot(sx / count - centroid[0], sy / count - centroid[1], sz / count - centroid[2]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function loopMetrics(loop: [number, number][]): { center: [number, number]; area: number } {
  let twice = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    const cross = p[0] * q[1] - q[0] * p[1];
    twice += cross;
    cx += (p[0] + q[0]) * cross;
    cy += (p[1] + q[1]) * cross;
  }
  if (Math.abs(twice) < 1e-9 || loop.length === 0) {
    let sx = 0;
    let sy = 0;
    for (const p of loop) {
      sx += p[0];
      sy += p[1];
    }
    const n = Math.max(loop.length, 1);
    return { center: [sx / n, sy / n], area: 0 };
  }
  return { center: [cx / (3 * twice), cy / (3 * twice)], area: Math.abs(twice) * 0.5 };
}

function signedLoopArea2(loop: [number, number][]): number {
  let twice = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    twice += p[0] * q[1] - q[0] * p[1];
  }
  return twice;
}

/**
 * Aligns a refreshed outline polygon's winding direction and starting vertex to the
 * previously stored outline loop so `face:<sketch>:<loop>:<edge>` edge indices stay
 * stable across tessellator or upstream B-Rep changes.
 */
function alignLoopOrder(
  oldLoop: [number, number][],
  freshLoop: [number, number][],
): [number, number][] {
  if (oldLoop.length < 3 || freshLoop.length < 3) return freshLoop;

  // 1. Match winding direction (signed area sign).
  const oldSign = signedLoopArea2(oldLoop);
  const freshSign = signedLoopArea2(freshLoop);
  let oriented = freshLoop;
  if (oldSign * freshSign < 0) {
    oriented = freshLoop.slice().reverse();
  }

  // 2. Choose cyclic shift so edge 0 (vertex 0 -> vertex 1) aligns with oldLoop's edge 0.
  const n = oriented.length;
  let bestShift = 0;
  let bestScore = Infinity;
  const o0 = oldLoop[0];
  const o1 = oldLoop[1 % oldLoop.length];
  const oldLen = oldLoop.length;

  if (n === oldLen && n <= 64) {
    // Exact vertex-count match: minimize total squared distance across all vertices.
    for (let shift = 0; shift < n; shift += 1) {
      let score = 0;
      for (let i = 0; i < n; i += 1) {
        const p = oriented[(i + shift) % n];
        const q = oldLoop[i];
        const dx = p[0] - q[0];
        const dy = p[1] - q[1];
        score += dx * dx + dy * dy;
      }
      if (score < bestScore) {
        bestScore = score;
        bestShift = shift;
      }
    }
  } else {
    // Different vertex count: match vertex 0 + next-vertex direction to oldLoop[0] -> oldLoop[1].
    for (let shift = 0; shift < n; shift += 1) {
      const p0 = oriented[shift];
      const p1 = oriented[(shift + 1) % n];
      const d0 = Math.hypot(p0[0] - o0[0], p0[1] - o0[1]);
      const d1 = Math.hypot(p1[0] - o1[0], p1[1] - o1[1]);
      const score = d0 * 2 + d1;
      if (score < bestScore) {
        bestScore = score;
        bestShift = shift;
      }
    }
  }

  if (bestShift === 0) return oriented;
  return [...oriented.slice(bestShift), ...oriented.slice(0, bestShift)];
}

export function alignOutlineLoopsWithCurves(
  oldLoops: [number, number][][],
  freshLoops: [number, number][][],
  freshCurves: import('./outlineCurves').SketchOutlineCurve[][] | null,
): { loops: [number, number][][]; curves: import('./outlineCurves').SketchOutlineCurve[][] | null } {
  if (oldLoops.length === 0) return { loops: freshLoops, curves: freshCurves };
  const oldStats = oldLoops.map((loop) => (loop.length >= 3 ? loopMetrics(loop) : null));
  const freshStats = freshLoops.map((loop) => loopMetrics(loop));

  const pairs: { oi: number; fi: number; cost: number }[] = [];
  for (let oi = 0; oi < oldLoops.length; oi += 1) {
    const o = oldStats[oi];
    if (!o) continue;
    for (let fi = 0; fi < freshLoops.length; fi += 1) {
      const f = freshStats[fi];
      const dist = Math.hypot(f.center[0] - o.center[0], f.center[1] - o.center[1]);
      const scaleDiff = Math.abs(Math.sqrt(f.area) - Math.sqrt(o.area));
      pairs.push({ oi, fi, cost: dist + scaleDiff * 2 });
    }
  }
  pairs.sort((a, b) => a.cost - b.cost);

  const matched = new Array<[number, number][] | undefined>(oldLoops.length).fill(undefined);
  const matchedCurves = freshCurves
    ? new Array<import('./outlineCurves').SketchOutlineCurve[] | undefined>(oldLoops.length).fill(undefined)
    : null;
  const usedFresh = new Set<number>();
  for (const pair of pairs) {
    if (matched[pair.oi] !== undefined || usedFresh.has(pair.fi)) continue;
    matched[pair.oi] = alignLoopOrder(oldLoops[pair.oi], freshLoops[pair.fi]);
    if (matchedCurves && freshCurves && pair.fi < freshCurves.length) {
      matchedCurves[pair.oi] = freshCurves[pair.fi];
    }
    usedFresh.add(pair.fi);
  }

  const out: [number, number][][] = matched.map((loop) => loop ?? []);
  const outCurves: import('./outlineCurves').SketchOutlineCurve[][] | null = matchedCurves
    ? matchedCurves.map((c) => c ?? [])
    : null;
  for (let fi = 0; fi < freshLoops.length; fi += 1) {
    if (!usedFresh.has(fi)) {
      out.push(freshLoops[fi]);
      if (outCurves && freshCurves && fi < freshCurves.length) {
        outCurves.push(freshCurves[fi]!);
      }
    }
  }
  return { loops: out, curves: outCurves };
}

export function alignOutlineLoops(
  oldLoops: [number, number][][],
  freshLoops: [number, number][][],
): [number, number][][] {
  return alignOutlineLoopsWithCurves(oldLoops, freshLoops, null).loops;
}

