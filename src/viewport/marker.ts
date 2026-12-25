import * as THREE from 'three';
import { drawEndpointColor, sketchSnapColor } from '../sketch/style';
import { SnapKind, Uv } from '../sketch/snaps';

type Pt = [number, number, number];

export type SnapMark = {
  kind: SnapKind;
  point: THREE.Vector3;
  /** True only when this X is a point riding a line. A free endpoint is false. */
  alongLine: boolean;
};

function ridingLine(kind: SnapKind | null): boolean {
  return kind === 'onCurve' || kind === 'infer';
}

function mark(kind: SnapKind, point: THREE.Vector3, alongLine = false): SnapMark {
  return { kind, point, alongLine };
}

/**
 * The snap mark sits on the point that will be placed.
 * A typed length keeps that point on the line end, so the X does not chase the mouse.
 * That X is green only when the point is snapping along a line.
 * A free endpoint keeps the normal cursor color.
 * A plain horizontal or vertical line draws no mark.
 */
export function snapMarker(sketch: {
  mode: string;
  draft: Pt[];
  cursor: Pt | null;
  rawCursor: Pt | null;
  snapKind: SnapKind | null;
  lockLength: number | null;
  lockAngle: number | null;
  dragSession?: { isPointDrag: boolean } | null;
}): SnapMark | null {
  const active = sketch.mode === 'draw' || Boolean(sketch.dragSession?.isPointDrag);
  if (!active || !sketch.cursor) return null;
  const end = new THREE.Vector3(...sketch.cursor);
  const kind = sketch.snapKind;
  if (sketch.draft.length === 0) {
    if (kind && kind !== 'free' && kind !== 'ortho') return mark(kind, end, ridingLine(kind));
    return null;
  }
  const raw = sketch.rawCursor ? new THREE.Vector3(...sketch.rawCursor) : null;
  const separated = !!raw && raw.distanceTo(end) > 0.2;
  const locked = sketch.lockLength != null || sketch.lockAngle != null;
  if (kind && kind !== 'free' && kind !== 'ortho' && !separated) return mark(kind, end, ridingLine(kind));
  if (locked || !kind || kind === 'free') return mark('onCurve', end, ridingLine(kind));
  return null;
}

/**
 * Snap squares, triangles, and a line-riding X stay green.
 * The X on a free endpoint uses the cursor color.
 */
export function snapMarkColor(marker: SnapMark): string {
  const x = marker.kind === 'onCurve' || marker.kind === 'infer';
  if (x) return drawEndpointColor(marker.alongLine);
  return sketchSnapColor();
}

function unit(v: Uv): Uv {
  const len = Math.hypot(v[0], v[1]);
  if (len < 1e-9) return [1, 0];
  return [v[0] / len, v[1] / len];
}

/**
 * The corner the two lines actually make: on the same side as the stroke,
 * beside it, and back off the line it meets. Never the empty side.
 * Of those two corners, the one nearer screen up-and-right.
 */
export function perpOpenCorner(incoming: Uv, target: Uv, screenRight: Uv, screenUp: Uv): Uv {
  const v = unit(incoming);
  let u = unit(target);
  if (Math.abs(u[0] * v[0] + u[1] * v[1]) > 0.98) {
    u = [-v[1], v[0]];
  }
  const want = unit([screenRight[0] + screenUp[0], screenRight[1] + screenUp[1]]);
  const right = unit(screenRight);
  const up = unit(screenUp);
  const bisectors = [unit([v[0] + u[0], v[1] + u[1]]), unit([v[0] - u[0], v[1] - u[1]])];
  let best = bisectors[0];
  let bestDot = -Infinity;
  let bestUp = -Infinity;
  for (const corner of bisectors) {
    const toward = corner[0] * want[0] + corner[1] * want[1];
    const upward = corner[0] * up[0] + corner[1] * up[1];
    const rightward = corner[0] * right[0] + corner[1] * right[1];
    const better =
      toward > bestDot + 1e-6 ||
      (Math.abs(toward - bestDot) <= 1e-6 && (upward > bestUp + 1e-6 || (Math.abs(upward - bestUp) <= 1e-6 && rightward > 0)));
    if (better) {
      best = corner;
      bestDot = toward;
      bestUp = upward;
    }
  }
  return best;
}

/** Billboard rotation that aims the L's up-right corner along `corner` (plane UV). */
export function perpMarkerRotation(corner: Uv, screenRight: Uv, screenUp: Uv): number {
  const sx = corner[0] * screenRight[0] + corner[1] * screenRight[1];
  const sy = corner[0] * screenUp[0] + corner[1] * screenUp[1];
  return Math.atan2(sy, sx) - Math.PI / 4;
}
