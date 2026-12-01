/**
 * A closed sketch's plane, as a hit in the first plane pick.
 * Open sketches have no region, so they never come back from this.
 * A coplanar solid face stays the hit. The sketch plane wins only when it is in front.
 */
import type * as THREE from 'three';
import type { DocumentModel, FeatureNode } from '../core/document/types';
import type { TopoRef } from '../core/naming/topoRef';
import { loopUnderPointer } from '../viewport/regionPointer';
import type { SketchLoop } from './loops';
import { readSketch } from './model';
import type { SketchPlacement } from './placement';
import type { PlaneId } from './store';

/** A sketch this close to another surface is the same plane, not a nearer one. */
export const SKETCH_PLANE_SLACK = 0.05;

const ORIGIN_PLANE: Record<string, PlaneId> = {
  dat_plane_xy: 'xy',
  dat_plane_xz: 'xz',
  dat_plane_yz: 'yz',
};

export type SketchPlaneChoice =
  | { kind: 'origin'; plane: PlaneId }
  | { kind: 'datum'; id: string }
  | {
      kind: 'face';
      origin: [number, number, number];
      normal: [number, number, number];
      body?: string;
      faceName?: string;
      faceRef?: TopoRef;
    };

export interface SketchPlaneTarget {
  loopKey: string;
  sketchId: string;
  dist: number;
  plane: PlaneId;
  placement: SketchPlacement | null;
  choice: SketchPlaneChoice;
}

function datumIdOf(feature: FeatureNode | undefined): string | null {
  const ref = feature?.refs.plane;
  if (!ref || Array.isArray(ref) || ref.kind !== 'datum') return null;
  return ref.id;
}

function choiceFor(doc: DocumentModel, feature: FeatureNode | undefined, loop: SketchLoop): SketchPlaneChoice {
  const sketch = feature ? readSketch(feature) : null;
  const plane = sketch?.plane ?? loop.plane;
  const placement = sketch?.placement ?? loop.placement ?? null;
  const datumId = datumIdOf(feature);
  if (datumId) {
    const origin = ORIGIN_PLANE[datumId];
    const datum = doc.datums[datumId];
    if (origin && (!datum || datum.builtIn)) return { kind: 'origin', plane: origin };
    if (datum && datum.kind === 'plane' && !datum.builtIn) return { kind: 'datum', id: datumId };
    if (origin) return { kind: 'origin', plane: origin };
  }
  if (placement) {
    return {
      kind: 'face',
      origin: [...placement.origin],
      normal: [...placement.normal],
      ...(sketch?.host
        ? { body: sketch.host.body, faceName: sketch.host.name, faceRef: sketch.host }
        : {}),
    };
  }
  return { kind: 'origin', plane };
}

/** The closed region under the ray, and the plane that sketch sits on. */
export function sketchPlaneUnderRay(
  raycaster: THREE.Raycaster,
  loops: readonly SketchLoop[],
  doc: DocumentModel,
): SketchPlaneTarget | null {
  if (loops.length === 0) return null;
  const hit = loopUnderPointer(raycaster, loops as SketchLoop[]);
  if (!hit) return null;
  const feature = doc.features.find((item) => item.id === hit.loop.sketchId && item.type === 'sketch');
  const sketch = feature ? readSketch(feature) : null;
  return {
    loopKey: hit.loop.key,
    sketchId: hit.loop.sketchId,
    dist: hit.dist,
    plane: sketch?.plane ?? hit.loop.plane,
    placement: sketch?.placement ?? hit.loop.placement ?? null,
    choice: choiceFor(doc, feature, hit.loop),
  };
}

/**
 * True when the sketch plane is the surface to take.
 * No other surface: yes. A surface within `slack`: no, that pick keeps the face.
 */
export function sketchPlaneBeatsFace(
  sketchDist: number | null,
  faceDist: number | null,
  slack = SKETCH_PLANE_SLACK,
): boolean {
  if (sketchDist == null) return false;
  if (faceDist == null) return true;
  return sketchDist + slack < faceDist;
}
