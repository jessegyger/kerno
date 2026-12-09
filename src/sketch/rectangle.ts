/** Corner-to-corner, center-to-corner (axis-aligned), or 3-point (arbitrary angle). */
export type RectMode = 'corner' | 'center' | 'threePoint';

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

/**
 * Four corners of a 3-point rotated rectangle:
 * `p1` -> `p2` defines the first edge (width & angle);
 * `p3` projected onto the perpendicular of `p1 -> p2` defines the height and side.
 */
export function threePointRectangleCorners(
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
): [number, number][] | null {
  const du = p2[0] - p1[0];
  const dv = p2[1] - p1[1];
  const width = Math.hypot(du, dv);
  if (width < 1e-4) return null;
  const nx = -dv / width;
  const ny = du / width;
  const h = (p3[0] - p2[0]) * nx + (p3[1] - p2[1]) * ny;
  return [
    [p1[0], p1[1]],
    [p2[0], p2[1]],
    [p2[0] + nx * h, p2[1] + ny * h],
    [p1[0] + nx * h, p1[1] + ny * h],
  ];
}

/** Width (|p2 - p1|) and perpendicular height of a 3-point rectangle. */
export function threePointRectangleSize(
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
): { width: number; height: number } {
  const du = p2[0] - p1[0];
  const dv = p2[1] - p1[1];
  const width = Math.hypot(du, dv);
  if (width < 1e-4) return { width: 0, height: 0 };
  const nx = -dv / width;
  const ny = du / width;
  const height = Math.abs((p3[0] - p2[0]) * nx + (p3[1] - p2[1]) * ny);
  return { width, height };
}

/** True when both sides of a 3-point rectangle have real length. */
export function threePointRectangleHasArea(
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
): boolean {
  const { width, height } = threePointRectangleSize(p1, p2, p3);
  return width >= 1e-4 && height >= 1e-4;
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
