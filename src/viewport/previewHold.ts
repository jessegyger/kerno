/**
 * The ghost stays up through the rebuild a commit started.
 * It comes down when that rebuild is the solid on screen, or when extrude
 * closes without changing the part.
 */
export function nextPreviewHold(
  active: boolean,
  committed: boolean,
  hold: number | null,
  generation: number,
  status: string,
): { hold: number | null; clear: boolean } {
  if (active) return { hold: null, clear: false };
  if (hold == null && committed) return { hold: generation, clear: false };
  if (
    hold != null &&
    (status === 'regenerating' || status === 'loading_worker' || status === 'loading_model' || generation <= hold)
  ) {
    return { hold, clear: false };
  }
  return { hold: null, clear: true };
}
