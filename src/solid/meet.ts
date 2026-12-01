/** A drag this close to a face locks onto that face. */
export const MEET_SNAP_MM = 1;
/** A committed join this close to a face is that face. It does not go past it. */
export const MEET_PLANE_MM = 0.05;

/**
 * The distance to use so a join that is about to meet a face lands on it.
 * `gaps` are the distances to faces pointing back at the pull.
 */
export function landOnMeetingPlane(distance: number, gaps: number[], tolerance: number): number {
  let best = distance;
  let miss = tolerance;
  for (const gap of gaps) {
    if (!(gap > 0)) continue;
    const delta = Math.abs(gap - distance);
    if (delta <= miss) {
      miss = delta;
      best = gap;
    }
  }
  return best;
}
