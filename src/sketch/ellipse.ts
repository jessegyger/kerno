/**
 * Ellipse on the sketch: a major axis drawn as a line, then a minor radius picked
 * off that line. The axis ends are ordinary points, so a corner snap still holds them.
 */

export type Uv = [number, number];

export interface EllipseFrame {
  center: Uv;
  /** Half the major axis, along `u`. */
  a: number;
  /** Half the minor axis, along `v`. */
  b: number;
  u: Uv;
  v: Uv;
}

/** Unit axis of the major line, or null when the two ends sit on top of each other. */
export function ellipseAxis(start: Uv, end: Uv): { center: Uv; a: number; u: Uv } | null {
  const du = end[0] - start[0];
  const dv = end[1] - start[1];
  const length = Math.hypot(du, dv);
  if (length < 1e-6) return null;
  return {
    center: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2],
    a: length / 2,
    u: [du / length, dv / length],
  };
}

export function ellipseFrame(start: Uv, end: Uv, minor: number): EllipseFrame | null {
  const axis = ellipseAxis(start, end);
  if (!axis || !(Math.abs(minor) > 1e-6)) return null;
  return {
    center: axis.center,
    a: axis.a,
    b: Math.abs(minor),
    u: axis.u,
    v: [-axis.u[1], axis.u[0]],
  };
}

/** The point at parameter `t` in turns, 0 at the major end and a quarter turn at the minor. */
export function ellipsePointAt(frame: EllipseFrame, t: number): Uv {
  const ang = t * Math.PI * 2;
  const ca = Math.cos(ang) * frame.a;
  const sb = Math.sin(ang) * frame.b;
  return [
    frame.center[0] + frame.u[0] * ca + frame.v[0] * sb,
    frame.center[1] + frame.u[1] * ca + frame.v[1] * sb,
  ];
}

/** The closed curve, first point not repeated at the end. This is the profile an extrude reads. */
export function ellipsePolygonPoints(start: Uv, end: Uv, minor: number, segments = 64): Uv[] {
  const frame = ellipseFrame(start, end, minor);
  if (!frame) return [];
  const count = Math.max(12, Math.round(segments));
  const points: Uv[] = [];
  for (let i = 0; i < count; i += 1) points.push(ellipsePointAt(frame, i / count));
  return points;
}

/** How far `cursor` sits off the major line. That distance is the minor radius. */
export function ellipseMinorAt(start: Uv, end: Uv, cursor: Uv): number {
  const axis = ellipseAxis(start, end);
  if (!axis) return 0;
  const v: Uv = [-axis.u[1], axis.u[0]];
  return Math.abs((cursor[0] - axis.center[0]) * v[0] + (cursor[1] - axis.center[1]) * v[1]);
}

/** Minor handle: the point a quarter turn from the major end, on the side the pointer is. */
export function ellipseMinorHandle(start: Uv, end: Uv, minor: number, side = 1): Uv | null {
  const frame = ellipseFrame(start, end, minor);
  if (!frame) return null;
  return [
    frame.center[0] + frame.v[0] * frame.b * (side >= 0 ? 1 : -1),
    frame.center[1] + frame.v[1] * frame.b * (side >= 0 ? 1 : -1),
  ];
}
