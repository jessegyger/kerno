/**
 * Switching between the isometric (orthographic) view and the perspective view.
 * Both keep the eye direction and the height the model covers on screen, so a switch
 * changes convergence only and never jumps the part.
 */

/** Height in sketch units that an orthographic camera shows on screen. */
export function orthoViewHeight(frustumHeight: number, zoom: number): number {
  return frustumHeight / Math.max(zoom, 1e-6);
}

/** The eye distance that shows `height` through a lens of `fovDeg`. */
export function perspectiveReach(height: number, fovDeg: number): number {
  return height / (2 * Math.tan((fovDeg * Math.PI) / 360));
}

/** The orthographic zoom that shows what a perspective eye at `distance` sees. */
export function orthoZoomForDistance(frustumHeight: number, distance: number, fovDeg: number): number {
  const height = 2 * Math.max(distance, 1e-6) * Math.tan((fovDeg * Math.PI) / 360);
  return frustumHeight / Math.max(height, 1e-6);
}

/** Cosine of 0.5°: camera directions within half a degree of a face normal count as face-on. */
const ORTHO_FACE_COS = Math.cos((0.5 * Math.PI) / 180);

/**
 * Returns true when the camera view direction `(dx, dy, dz)` (eye - target, any non-zero length)
 * is aligned face-on with any cardinal axis (±X, ±Y, ±Z) or an optional extra normal (e.g. an
 * active tilted sketch plane).
 */
export function isOrthoFaceDirection(
  dx: number,
  dy: number,
  dz: number,
  extraNormal?: readonly [number, number, number] | null,
): boolean {
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-9) return false;
  const nx = dx / len;
  const ny = dy / len;
  const nz = dz / len;
  if (Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz)) >= ORTHO_FACE_COS) {
    return true;
  }
  if (extraNormal) {
    const elen = Math.hypot(extraNormal[0], extraNormal[1], extraNormal[2]);
    if (elen >= 1e-9) {
      const dot = Math.abs(
        (nx * extraNormal[0] + ny * extraNormal[1] + nz * extraNormal[2]) / elen,
      );
      if (dot >= ORTHO_FACE_COS) return true;
    }
  }
  return false;
}
