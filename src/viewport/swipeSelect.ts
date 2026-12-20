/**
 * Reusable Swipe-to-Select ("paint select") engine for 3D CAD viewports.
 *
 * Currently wired to Fillet and Chamfer edge selection; designed as a general
 * geometric hit-tester so additional tools and face-swipe modes can plug in.
 *
 * Modes:
 * - Default (`throughAll = false`): records all candidate planar faces adjacent to
 *   the first crossed edge without guessing from camera angle; the next edge that
 *   narrows them down locks the exact plane.
 * - Shift (`throughAll = true`): selects EVERY visible/hidden edge whose 2D
 *   projection crosses or falls within `brushRadiusPx` of the swipe segment,
 *   regardless of plane or depth.
 */
import * as THREE from 'three';
import type { TessellatedEdgeWire, TessellatedSolid } from '../kernel/adapter';
import type { SketchLoop } from '../sketch/loops';
import { pointSegmentDistance, type ScreenPoint } from './marquee';
import { frameVectors } from './planes';
import { loopUnderPointer, rayThroughPixel } from './regionPointer';

export interface SwipePlane {
  origin: [number, number, number];
  normal: [number, number, number];
}

export interface SwipeEdgeCandidate {
  bodyId: string;
  edgeName: string;
  edge: TessellatedEdgeWire;
  /** Projected 2D screen polyline in viewport-local pixel coordinates. */
  screenPoints: ScreenPoint[];
  /** Minimum camera-space depth along the projected edge (smaller = closer). */
  minDepth: number;
  /** 3D bounding check points (copied from edge.points) for plane membership tests. */
  points3D: Float32Array;
}

export interface SwipeHitEdge {
  bodyId: string;
  edgeName: string;
  edge: TessellatedEdgeWire;
  anchor3D: [number, number, number];
  minDepth: number;
}

export const SWIPE_START_SLOP_PX = 6;
export const SWIPE_BRUSH_RADIUS_PX = 7;
export const SWIPE_PLANE_TOL_MM = 0.2;

function segmentsCross2D(a: ScreenPoint, b: ScreenPoint, c: ScreenPoint, d: ScreenPoint): boolean {
  const cross = (p: ScreenPoint, q: ScreenPoint, r: ScreenPoint) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Minimum 2D pixel distance between two line segments AB and CD (0 if intersecting). */
export function segmentToSegmentDistance2D(
  a: ScreenPoint,
  b: ScreenPoint,
  c: ScreenPoint,
  d: ScreenPoint,
): number {
  if (segmentsCross2D(a, b, c, d)) return 0;
  return Math.min(
    pointSegmentDistance(a.x, a.y, c, d),
    pointSegmentDistance(b.x, b.y, c, d),
    pointSegmentDistance(c.x, c.y, a, b),
    pointSegmentDistance(d.x, d.y, a, b),
  );
}

/** True if a 2D swipe segment (a -> b) crosses or passes within `radiusPx` of a polyline. */
export function swipeTouchesPolyline(
  a: ScreenPoint,
  b: ScreenPoint,
  polyline: readonly ScreenPoint[],
  radiusPx = SWIPE_BRUSH_RADIUS_PX,
): boolean {
  if (polyline.length < 2) return false;
  // Quick AABB rejection
  const minX = Math.min(a.x, b.x) - radiusPx;
  const maxX = Math.max(a.x, b.x) + radiusPx;
  const minY = Math.min(a.y, b.y) - radiusPx;
  const maxY = Math.max(a.y, b.y) + radiusPx;
  for (let i = 1; i < polyline.length; i += 1) {
    const p = polyline[i - 1]!;
    const q = polyline[i]!;
    if (
      Math.max(p.x, q.x) < minX ||
      Math.min(p.x, q.x) > maxX ||
      Math.max(p.y, q.y) < minY ||
      Math.min(p.y, q.y) > maxY
    ) {
      continue;
    }
    if (segmentToSegmentDistance2D(a, b, p, q) <= radiusPx) return true;
  }
  return false;
}

/** True when every sampled 3D vertex of an edge lies within `tolMm` of `plane`. */
export function edgeLiesOnPlane(
  points3D: Float32Array,
  plane: SwipePlane,
  tolMm = SWIPE_PLANE_TOL_MM,
): boolean {
  if (points3D.length < 6) return false;
  const [ox, oy, oz] = plane.origin;
  const [nx, ny, nz] = plane.normal;
  for (let i = 0; i < points3D.length; i += 3) {
    const d = Math.abs(
      (points3D[i]! - ox) * nx + (points3D[i + 1]! - oy) * ny + (points3D[i + 2]! - oz) * nz,
    );
    if (d > tolMm) return false;
  }
  return true;
}

/** Project all selectable (non-seam, non-coplanar-split) solid edges into screen space once per swipe. */
export function buildSwipeEdgeCandidates(
  solids: readonly TessellatedSolid[],
  camera: THREE.Camera,
  width: number,
  height: number,
  visibleBodyIds?: ReadonlySet<string>,
): SwipeEdgeCandidate[] {
  const out: SwipeEdgeCandidate[] = [];
  const tmp = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  camera.getWorldPosition(camPos);
  const camDir = new THREE.Vector3();
  camera.getWorldDirection(camDir);

  for (const solid of solids) {
    if (visibleBodyIds && !visibleBodyIds.has(solid.bodyId)) continue;
    for (const edge of solid.edges) {
      if (edge.isSeam || edge.splitsCoplanar || edge.isSmooth) continue;
      const pts = edge.points;
      if (pts.length < 6) continue;
      const screenPoints: ScreenPoint[] = [];
      let minDepth = Infinity;
      let anyInFront = false;
      for (let i = 0; i < pts.length; i += 3) {
        tmp.set(pts[i]!, pts[i + 1]!, pts[i + 2]!);
        const depth = tmp.clone().sub(camPos).dot(camDir);
        if (depth < minDepth) minDepth = depth;
        tmp.project(camera);
        if (tmp.z >= -1 && tmp.z <= 1) anyInFront = true;
        screenPoints.push({
          x: (tmp.x * 0.5 + 0.5) * width,
          y: (-tmp.y * 0.5 + 0.5) * height,
        });
      }
      if (!anyInFront || screenPoints.length < 2) continue;
      out.push({
        bodyId: solid.bodyId,
        edgeName: edge.edgeName,
        edge,
        screenPoints,
        minDepth,
        points3D: pts,
      });
    }
  }
  return out;
}

function sameSwipePlane(a: SwipePlane, b: SwipePlane): boolean {
  const dot = Math.abs(
    a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2],
  );
  if (dot < 0.999) return false;
  const dist = Math.abs(
    (b.origin[0] - a.origin[0]) * a.normal[0] +
      (b.origin[1] - a.origin[1]) * a.normal[1] +
      (b.origin[2] - a.origin[2]) * a.normal[2],
  );
  return dist <= SWIPE_PLANE_TOL_MM;
}

/**
 * Collect all unique planar faces of `solid` that contain the given edge (or a fitted
 * plane for curved edges that span 3D).
 */
export function candidatePlanesForEdge(
  solid: TessellatedSolid | undefined,
  points3D: Float32Array,
  cameraViewDir?: THREE.Vector3,
): SwipePlane[] {
  if (!solid || points3D.length < 6) return [];
  const planes: SwipePlane[] = [];

  for (const face of solid.faces) {
    let origin: [number, number, number] | null = null;
    let normal: [number, number, number] | null = null;
    if (face.positions.length >= 9 && face.normals.length >= 9) {
      const nx = face.normals[0]!;
      const ny = face.normals[1]!;
      const nz = face.normals[2]!;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-6) {
        const ux = nx / len;
        const uy = ny / len;
        const uz = nz / len;
        let planar = face.geomType === 'plane';
        if (!planar) {
          planar = true;
          for (let i = 3; i < face.normals.length; i += 3) {
            const mx = face.normals[i]!;
            const my = face.normals[i + 1]!;
            const mz = face.normals[i + 2]!;
            const mlen = Math.hypot(mx, my, mz);
            if (mlen > 1e-6 && Math.abs((mx / mlen) * ux + (my / mlen) * uy + (mz / mlen) * uz) < 0.995) {
              planar = false;
              break;
            }
          }
        }
        if (planar) {
          origin = [face.positions[0]!, face.positions[1]!, face.positions[2]!];
          normal = [ux, uy, uz];
        }
      }
    }
    if ((!origin || !normal) && face.geomType === 'plane' && face.signature?.centroid && face.signature?.frame) {
      const fr = face.signature.frame;
      const fnx = fr.length >= 6 ? fr[3]! : fr[0]!;
      const fny = fr.length >= 6 ? fr[4]! : fr[1]!;
      const fnz = fr.length >= 6 ? fr[5]! : fr[2]!;
      const len = Math.hypot(fnx, fny, fnz);
      if (len > 1e-6) {
        origin = [face.signature.centroid[0], face.signature.centroid[1], face.signature.centroid[2]];
        normal = [fnx / len, fny / len, fnz / len];
      }
    }
    if (!origin || !normal) continue;
    // Skip faces strictly facing away from the camera so silhouette edges never lock to hidden back faces.
    if (
      cameraViewDir &&
      normal[0] * cameraViewDir.x + normal[1] * cameraViewDir.y + normal[2] * cameraViewDir.z > 0.05
    ) {
      continue;
    }
    const candidatePlane: SwipePlane = { origin, normal };
    if (!edgeLiesOnPlane(points3D, candidatePlane, SWIPE_PLANE_TOL_MM)) continue;
    if (!planes.some((p) => sameSwipePlane(p, candidatePlane))) {
      planes.push(candidatePlane);
    }
  }

  // Fallback for curved/circular edges (e.g. a hole on a non-planar face): fit plane from 3 edge points
  if (planes.length === 0 && points3D.length >= 9) {
    const n = Math.floor(points3D.length / 3);
    const p0 = new THREE.Vector3(points3D[0]!, points3D[1]!, points3D[2]!);
    const p1 = new THREE.Vector3(
      points3D[Math.floor(n / 3) * 3]!,
      points3D[Math.floor(n / 3) * 3 + 1]!,
      points3D[Math.floor(n / 3) * 3 + 2]!,
    );
    const p2 = new THREE.Vector3(
      points3D[Math.floor((2 * n) / 3) * 3]!,
      points3D[Math.floor((2 * n) / 3) * 3 + 1]!,
      points3D[Math.floor((2 * n) / 3) * 3 + 2]!,
    );
    const cross = p1.clone().sub(p0).cross(p2.clone().sub(p0));
    if (cross.lengthSq() > 1e-6) {
      cross.normalize();
      const cand: SwipePlane = {
        origin: [p0.x, p0.y, p0.z],
        normal: [cross.x, cross.y, cross.z],
      };
      if (edgeLiesOnPlane(points3D, cand, SWIPE_PLANE_TOL_MM)) {
        planes.push(cand);
      }
    }
  }

  return planes;
}

/**
 * Infer the best locking plane for an edge by looking at the planar faces of its solid
 * that contain the edge, picking the face most aligned with the camera view direction.
 */
export function inferPlaneForEdge(
  solid: TessellatedSolid | undefined,
  points3D: Float32Array,
  cameraViewDir: THREE.Vector3,
): SwipePlane | null {
  const candidates = candidatePlanesForEdge(solid, points3D);
  let bestPlane: SwipePlane | null = null;
  let bestAlignment = -1;
  for (const candidatePlane of candidates) {
    const n = candidatePlane.normal;
    const alignment = Math.abs(n[0] * cameraViewDir.x + n[1] * cameraViewDir.y + n[2] * cameraViewDir.z);
    if (alignment > bestAlignment) {
      bestAlignment = alignment;
      bestPlane = candidatePlane;
    }
  }
  return bestPlane;
}

/**
 * Evaluate a single 2D swipe step `(from -> to)` against pre-projected edge candidates.
 * Returns newly crossed edges plus the resolved/locked plane and remaining candidate planes.
 */
export function collectSwipedEdges(params: {
  from: ScreenPoint;
  to: ScreenPoint;
  candidates: readonly SwipeEdgeCandidate[];
  solids: readonly TessellatedSolid[];
  cameraViewDir: THREE.Vector3;
  throughAll: boolean;
  lockedPlane: SwipePlane | null;
  candidatePlanes?: SwipePlane[] | null;
  brushRadiusPx?: number;
}): { hits: SwipeHitEdge[]; lockedPlane: SwipePlane | null; candidatePlanes: SwipePlane[] | null } {
  const { from, to, candidates, solids, cameraViewDir, throughAll } = params;
  const brushRadiusPx = params.brushRadiusPx ?? SWIPE_BRUSH_RADIUS_PX;
  let plane = params.lockedPlane;
  let candidatePlanes = params.candidatePlanes ?? null;

  const touched: SwipeEdgeCandidate[] = [];
  for (const cand of candidates) {
    if (swipeTouchesPolyline(from, to, cand.screenPoints, brushRadiusPx)) {
      touched.push(cand);
    }
  }
  if (touched.length === 0) return { hits: [], lockedPlane: plane, candidatePlanes };

  // Sort front-to-back so plane narrowing always starts with the closest visible edge.
  touched.sort((a, b) => a.minDepth - b.minDepth);

  if (!throughAll && !plane && !candidatePlanes) {
    // Pick the closest edge that belongs to at least one camera-visible planar face
    // (never fall back to accepting arbitrary edges without a plane).
    for (const cand of touched) {
      const solid = solids.find((s) => s.bodyId === cand.bodyId);
      const initialPlanes = candidatePlanesForEdge(solid, cand.points3D, cameraViewDir);
      if (initialPlanes.length > 0) {
        candidatePlanes = initialPlanes;
        if (initialPlanes.length === 1) {
          plane = initialPlanes[0]!;
        }
        break;
      }
    }
    if (!plane && (!candidatePlanes || candidatePlanes.length === 0)) {
      return { hits: [], lockedPlane: null, candidatePlanes: null };
    }
  }

  const hits: SwipeHitEdge[] = [];
  for (const cand of touched) {
    if (!throughAll) {
      if (plane) {
        if (!edgeLiesOnPlane(cand.points3D, plane, SWIPE_PLANE_TOL_MM)) continue;
      } else if (candidatePlanes && candidatePlanes.length > 0) {
        const matching = candidatePlanes.filter((p) =>
          edgeLiesOnPlane(cand.points3D, p, SWIPE_PLANE_TOL_MM),
        );
        if (matching.length === 0) continue;
        candidatePlanes = matching;
        if (matching.length === 1) {
          plane = matching[0]!;
        }
      }
    }
    const midIdx = Math.floor(cand.points3D.length / 6) * 3;
    hits.push({
      bodyId: cand.bodyId,
      edgeName: cand.edgeName,
      edge: cand.edge,
      anchor3D: [
        cand.points3D[midIdx] ?? cand.points3D[0]!,
        cand.points3D[midIdx + 1] ?? cand.points3D[1]!,
        cand.points3D[midIdx + 2] ?? cand.points3D[2]!,
      ],
      minDepth: cand.minDepth,
    });
  }

  return { hits, lockedPlane: plane, candidatePlanes };
}

export interface SwipeLoopPlane {
  plane: SketchLoop['plane'];
  placement?: SketchLoop['placement'];
}

function sameSketchLoopPlane(a: SwipeLoopPlane, b: SwipeLoopPlane): boolean {
  const fa = frameVectors(a.plane, a.placement);
  const fb = frameVectors(b.plane, b.placement);
  if (Math.abs(fa.normal.dot(fb.normal)) < 0.999) return false;
  return Math.abs(fb.origin.clone().sub(fa.origin).dot(fa.normal)) <= 0.5;
}

/**
 * Sample a 2D swipe segment (`from -> to`) against sketch profile loops (for Extrude).
 *
 * - `omittedKey`: the loop where the drag began (e.g. a cube's outer rectangular face
 *   containing a pattern of circles) is omitted for the entire duration of the drag.
 * - `lockedLoopPlane`: keeps all swiped loops coplanar so Extrude gets a valid profile set.
 */
export function collectSwipedLoops(args: {
  from: ScreenPoint;
  to: ScreenPoint;
  width: number;
  height: number;
  camera: THREE.Camera;
  loops: readonly SketchLoop[];
  omittedKey: string | null;
  lockedLoopPlane: SwipeLoopPlane | null;
  stepPx?: number;
}): { hitKeys: string[]; lockedLoopPlane: SwipeLoopPlane | null } {
  const { from, to, width, height, camera, loops, omittedKey, stepPx = 4 } = args;
  let plane = args.lockedLoopPlane;
  if (loops.length === 0 || width <= 0 || height <= 0) {
    return { hitKeys: [], lockedLoopPlane: plane };
  }

  let activeLoops: SketchLoop[] = plane
    ? loops.filter((l) => sameSketchLoopPlane({ plane: l.plane, placement: l.placement }, plane!))
    : [...loops];
  if (activeLoops.length === 0) {
    return { hitKeys: [], lockedLoopPlane: plane };
  }

  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(1, Math.ceil(dist / Math.max(1, stepPx)));
  const hitKeys: string[] = [];
  const seen = new Set<string>();

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const sx = from.x + (to.x - from.x) * t;
    const sy = from.y + (to.y - from.y) * t;
    const raycaster = rayThroughPixel(camera, sx, sy, width, height);
    const hit = loopUnderPointer(raycaster, activeLoops);
    if (!hit) continue;
    const key = hit.loop.key;
    if (key === omittedKey) continue;
    if (!plane) {
      plane = { plane: hit.loop.plane, placement: hit.loop.placement };
      activeLoops = activeLoops.filter((l) =>
        sameSketchLoopPlane({ plane: l.plane, placement: l.placement }, plane!),
      );
    }
    if (!seen.has(key)) {
      seen.add(key);
      hitKeys.push(key);
    }
  }

  return { hitKeys, lockedLoopPlane: plane };
}

/**
 * Sample a 2D swipe segment (`from -> to`) against Three.js solid face meshes.
 *
 * - Default (`throughAll = false`): selects only the closest visible face under each sample.
 * - Shift (`throughAll = true`): selects EVERY unique face crossed along each ray (front & back).
 *
 * Keeps `omittedKey` skipped for the entire drag when provided (e.g. starting inside a large front wall).
 */
export function collectSwipedFaces(args: {
  from: ScreenPoint;
  to: ScreenPoint;
  width: number;
  height: number;
  camera: THREE.Camera;
  objects: readonly THREE.Object3D[];
  throughAll: boolean;
  keyOfHit: (hit: THREE.Intersection) => string | null;
  acceptHit?: (hit: THREE.Intersection) => boolean;
  omittedKey?: string | null;
  stepPx?: number;
}): { hits: { key: string; hit: THREE.Intersection }[] } {
  const { from, to, width, height, camera, objects, throughAll, keyOfHit, acceptHit, omittedKey, stepPx = 4 } = args;
  if (objects.length === 0 || width <= 0 || height <= 0) {
    return { hits: [] };
  }
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(1, Math.ceil(dist / Math.max(1, stepPx)));
  const out: { key: string; hit: THREE.Intersection }[] = [];
  const seen = new Set<string>();

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const sx = from.x + (to.x - from.x) * t;
    const sy = from.y + (to.y - from.y) * t;
    const raycaster = rayThroughPixel(camera, sx, sy, width, height);
    const rawHits = raycaster.intersectObjects(objects as THREE.Object3D[], true);
    if (rawHits.length === 0) continue;
    for (const hit of rawHits) {
      if (acceptHit && !acceptHit(hit)) continue;
      const key = keyOfHit(hit);
      if (!key) continue;
      if (omittedKey && key === omittedKey) {
        if (!throughAll) break;
        continue;
      }
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ key, hit });
      }
      if (!throughAll) break;
    }
  }

  return { hits: out };
}
