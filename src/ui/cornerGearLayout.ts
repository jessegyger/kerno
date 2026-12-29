/**
 * Radial menu layout for N horizontal pill chips revolving around a circle of radius R.
 *
 * Because chips are wide horizontal pills (132×36 px), equal angular Δθ produces
 * uneven visual/vertical gaps (cramped at the bottom near 250°, huge gap near 225°).
 * Instead, we space chip centers at equal vertical steps `dy` from `sin(arcStart)*R`
 * to `sin(arcEnd)*R` and project each onto the exact circle `dx = sqrt(R² - dy²)`:
 * every chip sits strictly on the circle of radius R AND every adjacent pair has
 * the exact same vertical breathing room.
 *
 * Angles are math degrees: 0 = east, CCW, +y up.
 * For a top-right hub, chips sit on the visible SW wedge.
 */

/** Start just above horizontal-left and sweep smoothly down the SW arc. */
export const ARC_START_DEG = 177.5;
export const ARC_END_DEG = 238;

/** Radius from hub center to chip center (px). */
export const ARC_RADIUS_PX = 186;
export const ARC_RADIUS_NARROW_PX = 156;

export function menuItemAngleDeg(
  index: number,
  count: number,
  arcStartDeg: number = ARC_START_DEG,
  arcEndDeg: number = ARC_END_DEG,
): number {
  const sinStart = -Math.sin((arcStartDeg * Math.PI) / 180);
  const sinEnd = -Math.sin((arcEndDeg * Math.PI) / 180);
  const t = count <= 1 ? 0.5 : index / (count - 1);
  const sinVal = Math.max(-1, Math.min(1, sinStart + t * (sinEnd - sinStart)));
  return 180 + (Math.asin(sinVal) * 180) / Math.PI;
}

/** Adjacent delta-angles along the arc. */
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
 * Every chip center lies strictly on the circle of radius `radiusPx`, with
 * identical vertical spacing between all adjacent chips.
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
