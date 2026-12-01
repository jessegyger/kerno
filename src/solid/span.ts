export type ExtrudeSpan = 'one' | 'symmetric' | 'two';
export type ExtrudeOperation = 'join' | 'cut' | 'new';

/**
 * Where the solid sits along the plane normal, in millimeters from the sketch.
 * Symmetric reaches the same distance both ways. 2 Sides uses `distance2`
 * opposite the direction of `distance`. A negative distance flips side 1.
 */
export function extrudeSpanRange(
  span: ExtrudeSpan,
  distance: number,
  distance2: number,
): { start: number; end: number } {
  if (span === 'symmetric') {
    const reach = Math.abs(distance);
    return { start: -reach, end: reach };
  }
  if (span === 'two') {
    const sign = distance < 0 ? -1 : 1;
    const side1 = sign * Math.abs(distance);
    const side2 = -sign * Math.abs(distance2);
    return { start: Math.min(side1, side2), end: Math.max(side1, side2) };
  }
  return { start: Math.min(0, distance), end: Math.max(0, distance) };
}
