import * as THREE from 'three';
import type { RefinedRegionPatch, RegionRefinementTarget, TessellatedSolid } from '../kernel/adapter';

export interface ZoomLodSpec {
  tier: number;
  tolerance: number;
  angleDeg: number;
}

/**
 * Compute desired tessellation tier & chord/angular tolerance from viewport world span (`visibleHeightMm`)
 * relative to the visible model bounding diagonal (`modelSpan`). Returns null when zoomed out enough
 * that no new refinement pass needs to be dispatched (already-refined faces/edges stay cached until
 * the model regenerates or the LRU vertex budget evicts the oldest entries).
 */
export function zoomLodForView(visibleHeightMm: number, modelSpan: number): ZoomLodSpec | null {
  if (!(visibleHeightMm > 0) || !(modelSpan > 0)) return null;
  const threshold = modelSpan * 0.5;
  if (visibleHeightMm >= threshold) return null;

  const tier = visibleHeightMm < modelSpan * 0.18 ? 2 : 1;
  const angleDeg = tier >= 2 ? 2.0 : 3.0;
  const tolerance =
    tier >= 2
      ? Math.max(0.004, Math.min(0.012, visibleHeightMm / 3000))
      : Math.max(0.01, Math.min(0.03, visibleHeightMm / 2000));
  return { tier, tolerance, angleDeg };
}

function arrayBox(positions: ArrayLike<number>): THREE.Box3 | null {
  if (positions.length < 3) return null;
  const box = new THREE.Box3();
  const pt = new THREE.Vector3();
  for (let i = 0; i + 2 < positions.length; i += 3) {
    pt.set(positions[i]!, positions[i + 1]!, positions[i + 2]!);
    box.expandByPoint(pt);
  }
  return box;
}

/**
 * Select only curved faces and curved edges whose bounding boxes intersect the current camera frustum
 * (and haven't yet been refined at `spec.tier`), prioritized nearest the camera target.
 */
export function selectVisibleRefinementTargets(
  solids: TessellatedSolid[],
  isHiddenBody: (bodyId: string) => boolean,
  camera: THREE.Camera,
  targetPoint: THREE.Vector3,
  paddingMm: number,
  spec: ZoomLodSpec,
  refinedFaceTiers: Map<string, number>,
  refinedEdgeTiers: Map<string, number>,
  maxFaces = 48,
  maxEdges = 96,
): RegionRefinementTarget[] {
  camera.updateMatrixWorld();
  const projScreenMatrix = new THREE.Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  );
  const frustum = new THREE.Frustum().setFromProjectionMatrix(projScreenMatrix);

  const faceCandidates: { bodyId: string; kernelFaceIndex: number; key: string; dist: number }[] = [];
  const edgeCandidates: { bodyId: string; edgeName: string; key: string; dist: number }[] = [];
  const center = new THREE.Vector3();

  for (const solid of solids) {
    if (isHiddenBody(solid.bodyId)) continue;
    for (const face of solid.faces) {
      if (face.kernelFaceIndex === undefined) continue;
      // Pure 4-vertex rectangles stay 2 triangles at any zoom; refine curved faces or boundary-curved planar faces.
      if (face.geomType === 'plane' && face.positions.length <= 18) continue;
      const fKey = `${solid.bodyId}|${face.kernelFaceIndex}`;
      if ((refinedFaceTiers.get(fKey) ?? 0) >= spec.tier) continue;
      const box = arrayBox(face.positions);
      if (!box) continue;
      box.expandByScalar(paddingMm);
      if (!frustum.intersectsBox(box)) continue;
      box.getCenter(center);
      faceCandidates.push({
        bodyId: solid.bodyId,
        kernelFaceIndex: face.kernelFaceIndex,
        key: fKey,
        dist: center.distanceToSquared(targetPoint),
      });
    }

    for (const edge of solid.edges) {
      // Straight lines are exact with 2 points; refine only curved edges.
      if (edge.points.length < 9 && !edge.boundsCurve) continue;
      if (edge.points.length <= 6 && !edge.boundsCurve) continue;
      const eKey = `${solid.bodyId}|${edge.edgeName}`;
      if ((refinedEdgeTiers.get(eKey) ?? 0) >= spec.tier) continue;
      const box = arrayBox(edge.points);
      if (!box) continue;
      box.expandByScalar(paddingMm);
      if (!frustum.intersectsBox(box)) continue;
      box.getCenter(center);
      edgeCandidates.push({
        bodyId: solid.bodyId,
        edgeName: edge.edgeName,
        key: eKey,
        dist: center.distanceToSquared(targetPoint),
      });
    }
  }

  faceCandidates.sort((a, b) => a.dist - b.dist);
  edgeCandidates.sort((a, b) => a.dist - b.dist);

  const byBody = new Map<string, RegionRefinementTarget>();
  const ensure = (bodyId: string): RegionRefinementTarget => {
    let entry = byBody.get(bodyId);
    if (!entry) {
      entry = { bodyId, kernelFaceIndices: [], edgeNames: [] };
      byBody.set(bodyId, entry);
    }
    return entry;
  };

  for (const fc of faceCandidates.slice(0, maxFaces)) {
    ensure(fc.bodyId).kernelFaceIndices.push(fc.kernelFaceIndex);
  }
  for (const ec of edgeCandidates.slice(0, maxEdges)) {
    ensure(ec.bodyId).edgeNames.push(ec.edgeName);
  }
  return Array.from(byBody.values());
}

/**
 * Memory/GPU budget caps for cached zoom-refined geometry. Once a face or edge has been refined
 * on zoom-in, it stays smooth even after zooming out; only if total cached geometry exceeds these
 * caps are the least-recently-used entries evicted back to their base tessellation.
 */
export const MAX_REFINED_FACE_VERTICES = 250_000;
export const MAX_REFINED_EDGE_POINTS = 150_000;

/**
 * Evict oldest entries from an insertion-ordered LRU map until the summed cost is within `maxCost`.
 * Keys in `protectedKeys` (e.g. just-refined visible entries) are skipped during eviction.
 * Returns the evicted keys so callers can restore their base geometry and clear tier tracking.
 */
export function evictRefinedLru<T>(
  cache: Map<string, T>,
  getCost: (entry: T) => number,
  maxCost: number,
  protectedKeys?: ReadonlySet<string>,
): string[] {
  let total = 0;
  for (const entry of cache.values()) {
    total += Math.max(0, getCost(entry));
  }
  if (total <= maxCost) return [];

  const evicted: string[] = [];
  for (const [key, entry] of cache.entries()) {
    if (total <= maxCost) break;
    if (protectedKeys?.has(key)) continue;
    cache.delete(key);
    total -= Math.max(0, getCost(entry));
    evicted.push(key);
  }
  return evicted;
}

/** Merge zoom-refined face & edge buffers cleanly into `solids` without disturbing identity or pick tokens. */
export function applyRefinedPatches(
  solids: TessellatedSolid[],
  patches: Map<string, RefinedRegionPatch>,
): TessellatedSolid[] {
  if (patches.size === 0) return solids;
  let changed = false;
  const next = solids.map((solid) => {
    const patch = patches.get(solid.bodyId);
    if (!patch || (patch.faces.length === 0 && patch.edges.length === 0)) return solid;
    changed = true;
    const faceByIdx = new Map(patch.faces.map((f) => [f.kernelFaceIndex, f] as const));
    const edgeByName = new Map(patch.edges.map((e) => [e.edgeName, e.points] as const));
    return {
      ...solid,
      faces: solid.faces.map((f) => {
        if (f.kernelFaceIndex === undefined) return f;
        const pf = faceByIdx.get(f.kernelFaceIndex);
        if (!pf) return f;
        return {
          ...f,
          positions: pf.positions,
          normals: pf.normals,
          indices: pf.indices,
        };
      }),
      edges: solid.edges.map((e) => {
        const pe = edgeByName.get(e.edgeName);
        if (!pe) return e;
        return { ...e, points: pe };
      }),
    };
  });
  return changed ? next : solids;
}
