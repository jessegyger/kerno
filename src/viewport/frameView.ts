/**
 * When a solid import opens or replaces the document, fit the camera to it.
 * The B-rep stays where the file put it. The orbit target moves to the part.
 */
import * as THREE from 'three';
import type { TessellatedSolid } from '../kernel/adapter';
import { bodyOwnsSolid } from '../ui/bodyHighlight';

export interface ViewBounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface ImportFitFeature {
  id: string;
  type: string;
  suppressed?: boolean;
  params?: { body?: unknown };
  outputs?: { bodies?: string[] };
}

export interface ImportFitDocument {
  id: string;
  features: readonly ImportFitFeature[];
}

export interface ImportFitWatch {
  docId: string;
  featureIds: string[];
}

export function importBodyIds(features: readonly ImportFitFeature[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const feature of features) {
    if (feature.type !== 'solid.import' || feature.suppressed) continue;
    const listed = feature.outputs?.bodies ?? [];
    if (listed.length > 0) {
      for (const id of listed) add(id);
      continue;
    }
    const body = feature.params?.body;
    if (typeof body === 'string') add(body);
  }
  return ids;
}

/**
 * Body ids to frame when an import is added, or when a document that contains
 * an import replaces the current one. The first watch is the document already
 * on screen (startup recovery) and does not refit.
 */
export function nextImportFrame(prev: ImportFitWatch | null, doc: ImportFitDocument): string[] | null {
  if (!prev) return null;
  const features = prev.docId === doc.id
    ? doc.features.filter((feature) => feature.type === 'solid.import' && !prev.featureIds.includes(feature.id))
    : doc.features;
  const bodyIds = importBodyIds(features);
  return bodyIds.length > 0 ? bodyIds : null;
}

export function boundsOfSolids(
  solids: readonly { faces: readonly { positions: ArrayLike<number> }[] }[],
): ViewBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hasPoint = false;
  for (const solid of solids) {
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const x = pos[i];
        const y = pos[i + 1];
        const z = pos[i + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        hasPoint = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
  }
  if (!hasPoint) return null;
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function solidShown(bodyId: string, bodies?: Record<string, { visible?: boolean } | undefined>): boolean {
  if (!bodies) return true;
  if (bodies[bodyId]?.visible === false) return false;
  const hash = bodyId.indexOf('#');
  if (hash > 0 && bodies[bodyId.slice(0, hash)]?.visible === false) return false;
  return true;
}

export function solidsForImportFrame<T extends { bodyId: string }>(
  bodyIds: readonly string[],
  solids: readonly T[],
  bodies?: Record<string, { visible?: boolean } | undefined>,
): T[] {
  const owned = solids.filter((solid) => bodyIds.some((id) => bodyOwnsSolid(id, solid.bodyId)));
  const shown = owned.filter((solid) => solidShown(solid.bodyId, bodies));
  return shown.length > 0 ? shown : owned;
}

export function boundsOfImportFrame(
  bodyIds: readonly string[],
  solids: readonly Pick<TessellatedSolid, 'bodyId' | 'faces'>[],
  bodies?: Record<string, { visible?: boolean } | undefined>,
): ViewBounds | null {
  return boundsOfSolids(solidsForImportFrame(bodyIds, solids, bodies));
}

/**
 * Returns true only when `bounds` is comfortably framed in the current camera view:
 * all 8 corners lie inside the viewport, the part is neither tiny (way zoomed out)
 * nor overflowing (way zoomed in), and its projected center is not pushed off to the side.
 */
export function isBoundsWellFramed(camera: THREE.Camera, bounds: ViewBounds): boolean {
  camera.updateMatrixWorld(true);
  const [x0, y0, z0] = bounds.min;
  const [x1, y1, z1] = bounds.max;
  if (![x0, y0, z0, x1, y1, z1].every((v) => Number.isFinite(v))) return false;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const pt = new THREE.Vector3();

  for (const x of [x0, x1]) {
    for (const y of [y0, y1]) {
      for (const z of [z0, z1]) {
        pt.set(x, y, z).project(camera);
        if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !Number.isFinite(pt.z)) {
          return false;
        }
        if (pt.z < -1 || pt.z > 1) return false;
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
  }

  // Must not be clipped off any edge of the screen.
  if (minX < -1.02 || maxX > 1.02 || minY < -1.02 || maxY > 1.02) return false;

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  // Must not be way zoomed out (tiny dot) or way zoomed in (filling/overflowing everything).
  if (Math.max(spanX, spanY) < 0.28) return false;
  if (spanX > 1.95 || spanY > 1.95) return false;

  // Must not be pushed way off to the side.
  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  if (Math.abs(centerX) > 0.55 || Math.abs(centerY) > 0.55) return false;

  return true;
}
