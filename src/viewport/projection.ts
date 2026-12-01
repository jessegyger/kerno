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
