/**
 * A cut that ends on the far side of a solid has to pass that side.
 * Stopping on the face leaves a sheet, and cutting the sheet leaves a thinner one.
 */

export interface AxisExtent {
  min: number;
  max: number;
}

/** Support of a box along a unit axis, measured from `origin`. */
export function extentAlong(
  box: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
  origin: [number, number, number],
  normal: [number, number, number],
): AxisExtent {
  let min = Infinity;
  let max = -Infinity;
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        const along = (x - origin[0]) * normal[0] + (y - origin[1]) * normal[1] + (z - origin[2]) * normal[2];
        if (along < min) min = along;
        if (along > max) max = along;
      }
    }
  }
  return { min, max };
}

/**
 * Keep a pocket that stops short of the far side.
 * A cut that lands on that side runs 0.5 mm past it, so the face does not leave a sheet.
 * A cut that meets the near side of a solid ahead of the sketch goes out the far side.
 * Stopping on that skin removes nothing. A cut that already continues past the solid
 * keeps its length, so it can still reach another body.
 */
export function extendThroughCut(distance: number, extent: AxisExtent): number {
  const sign = Math.sign(distance);
  if (sign === 0 || !Number.isFinite(extent.min) || !Number.isFinite(extent.max)) return distance;
  const near = sign > 0 ? extent.min : extent.max;
  const far = sign > 0 ? extent.max : extent.min;
  const ahead = sign * near;
  const intoNear = sign * (distance - near);
  if (ahead > 0.5 && intoNear >= -0.5 && intoNear <= 0.02 && sign * (far - near) > 0.5) {
    return far + sign * 0.5;
  }
  const beforeFar = sign * (far - distance);
  if (Math.abs(beforeFar) > 0.02) return distance;
  return far + sign * 0.5;
}
