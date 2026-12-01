import {
  pickOffsetConstraintPoint,
  type OffsetConstraintMark,
} from '../sketch/offsetRelation';

/** Screen pixels between a curve and the mark beside it, when the gap is wide enough. */
export const OFFSET_MARK_CLEAR_PX = 14;
/** Hit radius of one mark. Wider than the glyph, tighter than a line pick once the mark is seated. */
export const OFFSET_MARK_HIT_PX = 12;
/** Half-width of the link between the two marks. */
export const OFFSET_LINK_HIT_PX = 8;

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface OffsetScreenPair {
  sketchId: string;
  constraintId: string;
  parent: ScreenPoint;
  child: ScreenPoint;
}

/**
 * Seat one mark next to each curve, on the inside of the screen-space gap.
 * The inset is a fixed pixel clearance, clamped so both marks stay in the gap.
 */
export function seatOffsetPair(
  parentAnchor: ScreenPoint,
  childAnchor: ScreenPoint,
  clearPx = OFFSET_MARK_CLEAR_PX,
): { parent: ScreenPoint; child: ScreenPoint } {
  const gx = childAnchor.x - parentAnchor.x;
  const gy = childAnchor.y - parentAnchor.y;
  const gap = Math.hypot(gx, gy);
  if (gap < 1) return { parent: { ...parentAnchor }, child: { ...childAnchor } };
  const inset = Math.min(clearPx, gap * 0.38);
  const nx = gx / gap;
  const ny = gy / gap;
  return {
    parent: { x: parentAnchor.x + nx * inset, y: parentAnchor.y + ny * inset },
    child: { x: childAnchor.x - nx * inset, y: childAnchor.y - ny * inset },
  };
}

let pairs: OffsetScreenPair[] = [];

/** The marks currently on screen. The viewport hit test reads this. */
export function setOffsetConstraintPairs(next: readonly OffsetScreenPair[]): void {
  pairs = next.slice();
}

export function offsetConstraintPairs(): readonly OffsetScreenPair[] {
  return pairs;
}

/**
 * The offset constraint under a screen point, or null.
 * A mark and the link between its pair are one constraint.
 */
export function offsetConstraintAtScreen(
  x: number,
  y: number,
  markRadius = OFFSET_MARK_HIT_PX,
  linkRadius = OFFSET_LINK_HIT_PX,
): { sketchId: string; constraintId: string } | null {
  let best: { sketchId: string; constraintId: string; dist: number } | null = null;
  for (const pair of pairs) {
    const gap = Math.hypot(pair.child.x - pair.parent.x, pair.child.y - pair.parent.y);
    const markTol = Math.min(markRadius, Math.max(gap * 0.45, 1));
    const linkTol = Math.min(linkRadius, markTol);
    const marks: OffsetConstraintMark[] = [
      {
        relationId: pair.constraintId,
        constraintId: pair.constraintId,
        side: 1,
        role: 'parent',
        uv: [pair.parent.x, pair.parent.y],
        anchor: [pair.parent.x, pair.parent.y],
      },
      {
        relationId: pair.constraintId,
        constraintId: pair.constraintId,
        side: 1,
        role: 'child',
        uv: [pair.child.x, pair.child.y],
        anchor: [pair.child.x, pair.child.y],
      },
    ];
    const parentDist = Math.hypot(x - pair.parent.x, y - pair.parent.y);
    const childDist = Math.hypot(x - pair.child.x, y - pair.child.y);
    const onMark = parentDist <= markTol || childDist <= markTol;
    const hit = pickOffsetConstraintPoint({
      point: [x, y],
      marks,
      constraintTolerance: onMark ? markTol : linkTol,
    });
    if (hit?.kind !== 'constraint') continue;
    const dist = Math.min(parentDist, childDist);
    if (!best || dist < best.dist) best = { sketchId: pair.sketchId, constraintId: pair.constraintId, dist };
  }
  return best ? { sketchId: best.sketchId, constraintId: best.constraintId } : null;
}
