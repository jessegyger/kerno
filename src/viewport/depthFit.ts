/**
 * Fits an orthographic camera's near/far planes to the content in view.
 *
 * Edges are drawn a fixed number of depth-buffer steps in front of faces so they win over
 * the face they lie on. One step is (far - near) / 2^24, so with the old fixed ±10 m range
 * a step was about 0.0012 mm and the bias about 0.03 mm. On a 100 mm part that is far below
 * a pixel; on a 3 mm part zoomed in, it let hidden edges show for 10+ px past every corner.
 * Fitting the range to the model and the view keeps the bias a fraction of a pixel at any
 * scale, and tightens depth precision (less z-fighting) on small parts too.
 */
import * as THREE from 'three';

export interface DepthFitInput {
  /** Bounds of the content to keep inside the range, or null when the scene is empty. */
  bounds: THREE.Box3 | null;
  /** Point the camera orbits (always kept in range). */
  target: THREE.Vector3;
  cameraPosition: THREE.Vector3;
  /** Unit vector the camera looks along. */
  viewDirection: THREE.Vector3;
  /** Largest of the visible width and height in world units. */
  visibleExtent: number;
}

/** Near/far (distances from the camera along the view direction) that hold the content. */
export function fitOrthoDepthRange(input: DepthFitInput): { near: number; far: number } {
  const { target, cameraPosition, viewDirection } = input;
  const extent = Number.isFinite(input.visibleExtent) && input.visibleExtent > 0 ? input.visibleExtent : 1;
  // Helpers sized to the view (grids, gizmos, arrows) and content added since the last
  // measurement sit within a few view sizes of the target.
  const margin = Math.max(extent * 3, 1);
  const depthOf = (p: THREE.Vector3) =>
    (p.x - cameraPosition.x) * viewDirection.x +
    (p.y - cameraPosition.y) * viewDirection.y +
    (p.z - cameraPosition.z) * viewDirection.z;

  const targetDepth = depthOf(target);
  let lo = targetDepth;
  let hi = targetDepth;
  const box = input.bounds;
  if (box && !box.isEmpty()) {
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2;
    const c = depthOf(center);
    lo = Math.min(lo, c - radius);
    hi = Math.max(hi, c + radius);
  }
  // A little slack on the content itself so a face exactly at the bound is never clipped.
  const slack = Math.max((hi - lo) * 0.05, 1e-3);
  return { near: lo - margin - slack, far: hi + margin + slack };
}

/**
 * True when the planes moved enough to be worth a projection update. Small drifts are
 * ignored so an orbit does not rebuild the projection matrix every frame for nothing.
 */
export function depthRangeChanged(
  current: { near: number; far: number },
  next: { near: number; far: number },
): boolean {
  const span = Math.max(next.far - next.near, 1e-6);
  return Math.abs(current.near - next.near) > span * 0.05 || Math.abs(current.far - next.far) > span * 0.05;
}

/**
 * World bounds of the visible objects under `root`, skipping invisible subtrees and the
 * objects in `exclude` (view-sized helpers such as grids, whose 10 m axis lines would
 * otherwise defeat the fit). Uses each geometry's cached bounding box.
 */
export function visibleContentBounds(root: THREE.Object3D, exclude: ReadonlySet<THREE.Object3D>): THREE.Box3 {
  const out = new THREE.Box3();
  const tmp = new THREE.Box3();
  const visit = (obj: THREE.Object3D) => {
    if (!obj.visible || exclude.has(obj)) return;
    const material = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    // Hit-test helpers draw nothing (invisible material) and can be much larger than the model.
    const drawsNothing = Array.isArray(material)
      ? material.length > 0 && material.every((m) => m.visible === false)
      : material?.visible === false;
    const geometry = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!drawsNothing && geometry && (geometry as { isBufferGeometry?: boolean }).isBufferGeometry) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const bb = geometry.boundingBox;
      if (bb && !bb.isEmpty() && Number.isFinite(bb.min.x) && Number.isFinite(bb.max.x)) {
        tmp.copy(bb).applyMatrix4(obj.matrixWorld);
        out.union(tmp);
      }
    }
    for (const child of obj.children) visit(child);
  };
  visit(root);
  return out;
}
