/** Corner-to-corner, or center then a corner. Both are axis-aligned on the sketch. */
export type RectMode = 'corner' | 'center';

/**
 * Four corners of an axis-aligned rectangle, in sketch millimeters.
 * Corner mode uses the two clicks as opposite corners.
 * Center mode uses the first click as the center and the second as a corner,
 * so the full width and height are twice the pointer offset.
 *
 * A thin or flipped drag still returns corners so the preview rides through
 * zero instead of blanking. Only the same point (no extent) is refused.
 * Commit still needs both width and height — see `rectangleHasArea`.
 */
export function rectangleCorners(
  mode: RectMode,
  a: [number, number],
  b: [number, number],
): [number, number][] | null {
  const du = b[0] - a[0];
  const dv = b[1] - a[1];
  if (Math.abs(du) < 1e-4 && Math.abs(dv) < 1e-4) return null;
  const halfU = mode === 'center' ? Math.abs(du) : Math.abs(du) / 2;
  const halfV = mode === 'center' ? Math.abs(dv) : Math.abs(dv) / 2;
  const cu = mode === 'center' ? a[0] : (a[0] + b[0]) / 2;
  const cv = mode === 'center' ? a[1] : (a[1] + b[1]) / 2;
  return [
    [cu - halfU, cv - halfV],
    [cu + halfU, cv - halfV],
    [cu + halfU, cv + halfV],
    [cu - halfU, cv + halfV],
  ];
}

/** Full width and height. Center mode counts both sides of the first click. */
export function rectangleSize(
  mode: RectMode,
  a: [number, number],
  b: [number, number],
): { width: number; height: number } {
  const scale = mode === 'center' ? 2 : 1;
  return { width: Math.abs(b[0] - a[0]) * scale, height: Math.abs(b[1] - a[1]) * scale };
}

/** True when both sides have real length so the rectangle can be committed. */
export function rectangleHasArea(
  mode: RectMode,
  a: [number, number],
  b: [number, number],
): boolean {
  const size = rectangleSize(mode, a, b);
  return size.width >= 1e-4 && size.height >= 1e-4;
}
