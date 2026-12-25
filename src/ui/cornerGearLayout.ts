/**
 * Foolproof radial menu layout for N items on a single arc.
 *
 * Angles are math degrees: 0 = east, CCW, +y up.
 * For a top-right hub, chips sit on the visible SW wedge.
 *
 *   angle(i) = arcStart + i * (arcEnd - arcStart) / (N - 1)   when N > 1
 *   angle(0) = (arcStart + arcEnd) / 2                         when N === 1
 *
 * Current arc (desktop): 175° → 250° at R=186px
 *   N=4 angles: 175°, 200°, 225°, 250°  (Δθ = 25° equal)
 * Chosen so equal Δθ also yields clear, non-overlapping chip gaps on-screen
 * for desktop and narrow screens (pills stay fully visible).
 */

/** Just below horizontal-left through the SSW wedge (stays on-screen). */
export const ARC_START_DEG = 175;
export const ARC_END_DEG = 250;

/** Radius from hub center to chip center (px). */
export const ARC_RADIUS_PX = 186;
export const ARC_RADIUS_NARROW_PX = 156;

export function menuItemAngleDeg(
  index: number,
  count: number,
  arcStartDeg: number = ARC_START_DEG,
  arcEndDeg: number = ARC_END_DEG,
): number {
  if (count <= 1) return (arcStartDeg + arcEndDeg) / 2;
  return arcStartDeg + (index * (arcEndDeg - arcStartDeg)) / (count - 1);
}

/** Adjacent delta-angles — all equal when layout is correct. */
export function menuItemAngleDeltas(
  count: number,
  arcStartDeg: number = ARC_START_DEG,
  arcEndDeg: number = ARC_END_DEG,
): number[] {
  if (count <= 1) return [];
  const deltas: number[] = [];
  for (let i = 0; i < count - 1; i++) {
    deltas.push(
      menuItemAngleDeg(i + 1, count, arcStartDeg, arcEndDeg) -
        menuItemAngleDeg(i, count, arcStartDeg, arcEndDeg),
    );
  }
  return deltas;
}

/**
 * Offset from hub center: +dx = left (CSS `right`), +dy = down (CSS `top`).
 */
export function menuItemOffset(
  index: number,
  count: number,
  radiusPx: number,
  arcStartDeg: number = ARC_START_DEG,
  arcEndDeg: number = ARC_END_DEG,
): { dx: number; dy: number; deg: number } {
  const deg = menuItemAngleDeg(index, count, arcStartDeg, arcEndDeg);
  const a = (deg * Math.PI) / 180;
  return {
    deg,
    dx: -Math.cos(a) * radiusPx,
    dy: -Math.sin(a) * radiusPx,
  };
}
