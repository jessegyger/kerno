/**
 * While the chat is open, Shift or Ctrl adds to a marquee.
 * A plain marquee still replaces the selection, matching the rest of the viewport.
 */

export function marqueeAdds(picking: boolean, shift: boolean, ctrl: boolean, meta: boolean): boolean {
  if (ctrl || meta) return true;
  return picking && shift;
}

/** Even samples inside a drag rectangle, in canvas pixels. */
export function marqueeSamples(
  box: { x0: number; y0: number; x1: number; y1: number },
  columns = 4,
  rows = 4,
): { x: number; y: number }[] {
  const left = Math.min(box.x0, box.x1);
  const right = Math.max(box.x0, box.x1);
  const top = Math.min(box.y0, box.y1);
  const bottom = Math.max(box.y0, box.y1);
  if (right - left < 4 || bottom - top < 4) return [];
  const points: { x: number; y: number }[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      points.push({
        x: left + ((right - left) * (column + 0.5)) / columns,
        y: top + ((bottom - top) * (row + 0.5)) / rows,
      });
    }
  }
  return points;
}
