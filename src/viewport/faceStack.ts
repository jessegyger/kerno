/**
 * The faces under one pointer ray, nearest first.
 * A solid face is hit twice when the solid is closed (front wall and back wall), and a
 * curved face can be hit more than twice. One row per face keeps the list short.
 */

export interface StackHit {
  distance: number;
  userData?: { faceName?: unknown; pickToken?: unknown; bodyId?: unknown } | null;
  /** World-space normal of the hit triangle, when the raycast reported one. */
  normal?: readonly number[] | null;
}

export interface StackFace {
  /** Body plus kernel name. Matches the key the x-ray overlay uses. */
  key: string;
  bodyId: string;
  faceName: string;
  /**
   * Raycast distance from the ray origin. Not a distance from the eye: the orthographic
   * camera's near plane sits at -10000, so the origin is far behind it. Only differences
   * between entries are meaningful, which is why the list shows depth behind the first face.
   */
  distance: number;
  normal: readonly number[] | null;
}

/** Which way a face looks, for the row label. Z is up in this app. */
export function faceSideLabel(normal: readonly number[] | null | undefined): string {
  if (!normal || normal.length < 3) return 'Face';
  const [x, y, z] = normal;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (az >= ax && az >= ay) return z >= 0 ? 'Top' : 'Bottom';
  if (ay >= ax) return y >= 0 ? 'Back' : 'Front';
  return x >= 0 ? 'Right' : 'Left';
}

export function stackFaces(hits: readonly StackHit[]): StackFace[] {
  const out: StackFace[] = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    const userData = hit.userData;
    const bodyId = typeof userData?.bodyId === 'string' ? userData.bodyId : '';
    const faceName = typeof userData?.faceName === 'string' ? userData.faceName : '';
    const token = typeof userData?.pickToken === 'string' ? userData.pickToken : '';
    if (!bodyId || (!faceName && !token)) continue;
    const key = `${bodyId}|${faceName || token}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, bodyId, faceName, distance: hit.distance, normal: hit.normal ?? null });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

/** The row a pointer at `y` is over, for a list that starts at `top` with `rowHeight` rows. */
export function stackRowAt(y: number, top: number, rowHeight: number, count: number): number {
  if (count <= 0 || rowHeight <= 0) return 0;
  const index = Math.floor((y - top) / rowHeight);
  return Math.max(0, Math.min(count - 1, index));
}
