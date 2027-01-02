export type Uv = [number, number];

export type SnapKind =
  | 'endpoint'
  | 'midpoint'
  | 'center'
  | 'onCurve'
  | 'ortho'
  | 'perpendicular'
  | 'parallel'
  | 'tangent'
  | 'infer'
  | 'free';

export type Seg = {
  a: Uv;
  b: Uv;
  /** Solid edge. A nearby sketch line wins. */
  host?: boolean;
  /**
   * Only the line's direction is a snap target, not the line itself. Used for the
   * line whose end is being dragged: its own body is excluded, but staying collinear
   * with where it was is exactly what the drag is for.
   */
  collinearOnly?: boolean;
  /**
   * A piece of a curve (a tessellated circle/arc/spline chord, or the line being drawn).
   * It snaps on its body, but it never grows an extension and never offers a
   * perpendicular to one: only straight sketch lines do that.
   */
  noGuide?: boolean;
  /** Whole curve polyline when this segment is one chord of a spline/ellipse. */
  poly?: Uv[];
};

/** A circular body edge on the sketch plane. `mid` is the middle of the visible arc. */
export type ArcSeg = {
  center: Uv;
  radius: number;
  a: Uv;
  b: Uv;
  mid: Uv;
  /** The edge closes on itself. `a` and `b` are the same seam. */
  closed?: boolean;
  host?: boolean;
};

/** Geometry highlighted when a snap locks onto it. */
export type SnapTargetUv =
  | { kind: 'line'; a: Uv; b: Uv }
  | { kind: 'arc'; center: Uv; a: Uv; b: Uv; mid: Uv; radius: number; closed?: boolean }
  | { kind: 'polyline'; points: Uv[] };

/**
 * A line or endpoint brushed long enough to grow a dashed extension.
 * A closed-circle center is the same kind of reference, armed by a longer hover:
 * `circleRadius` marks it, and the snap on its guide is that circle's quadrant.
 */
export type TrackRef = { at: Uv; line?: Seg; circleRadius?: number };

/** Closed-circle center the line tool can arm by hovering it. */
export type CircleCenterNode = { at: Uv; radius: number };

/** Endpoints and midpoints share one magnet radius so both grab the same way. */
const POINT_PX = 16;
const ENDPOINT_PX = POINT_PX;
const MID_PX = POINT_PX;
const PERP_PX = 11;
const ONCURVE_PX = 6;
/** How close the cursor must be to a line's extension to ride it. */
const EXTEND_PX = 8;
const ORTHO_DEG = 4.5;
const INFER_PX = 7;
/** Where two dotted guides cross, lock onto that corner. */
const CORNER_PX = 18;
const TRACK_DWELL_MS = 280;
const TRACK_STAY_PX = 12;
const MAX_TRACKED = 4;

const dist = (a: Uv, b: Uv) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const px = (worldPerPixel: number, n: number) => Math.max(worldPerPixel * n, 1e-4);

/**
 * Typed length holds the distance while the mouse sets the angle.
 * Typed angle holds the direction while the mouse sets the length.
 * Resolve the draft target point for a line segment.
 */
export function applyLineLock(
  from: Uv,
  toward: Uv,
  lockLength: number | null,
  lockAngle: number | null,
): Uv {
  if (lockLength == null && lockAngle == null) return toward;
  const dx = toward[0] - from[0];
  const dy = toward[1] - from[1];
  if (lockAngle != null) {
    const rad = (lockAngle * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    if (lockLength != null) {
      if (!(lockLength > 1e-6)) return toward;
      return [from[0] + ux * lockLength, from[1] + uy * lockLength];
    }
    // Signed orthogonal projection onto the infinite line at `lockAngle`:
    // dragging past the start point reverses smoothly along `lockAngle + 180°`
    // following the cursor instead of shooting forward in the opposite direction.
    const proj = dx * ux + dy * uy;
    if (!(Math.abs(proj) > 1e-6)) return from;
    return [from[0] + ux * proj, from[1] + uy * proj];
  }
  const reach = Math.hypot(dx, dy);
  const length = lockLength!;
  if (!(length > 1e-6) || !(reach > 1e-6)) return toward;
  return [from[0] + (dx / reach) * length, from[1] + (dy / reach) * length];
}

/** 0.01 mm, trailing zeros dropped. */
export function formatSketchMm(n: number): string {
  const rounded = Math.round(n * 1e4) / 1e4;
  if (!Number.isFinite(rounded)) return '0';
  return String(rounded);
}

function projectToSeg(p: Uv, a: Uv, b: Uv): { uv: Uv; t: number; dist: number } {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-16) return { uv: a, t: 0, dist: dist(p, a) };
  let t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const uv: Uv = [a[0] + abx * t, a[1] + aby * t];
  return { uv, t, dist: dist(p, uv) };
}

/**
 * Projection onto the infinite line through a seg. `t` is unclamped, so t < 0 and
 * t > 1 are the extensions past each end.
 */
function projectToLine(p: Uv, a: Uv, b: Uv): { uv: Uv; t: number; dist: number } {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-16) return { uv: a, t: 0, dist: dist(p, a) };
  const t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / lenSq;
  const uv: Uv = [a[0] + abx * t, a[1] + aby * t];
  return { uv, t, dist: dist(p, uv) };
}

function unitDir(a: Uv, b: Uv): Uv | null {
  const len = dist(a, b);
  if (len < 1e-6) return null;
  return [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
}

function wrap2pi(angle: number): number {
  let a = angle;
  while (a < 0) a += Math.PI * 2;
  while (a >= Math.PI * 2) a -= Math.PI * 2;
  return a;
}

/** True when `p` lies on the visible part of the circle, not on the rest of the full turn. */
function onArc(arc: ArcSeg, p: Uv): boolean {
  if (arc.closed) return true;
  const a0 = Math.atan2(arc.a[1] - arc.center[1], arc.a[0] - arc.center[0]);
  const sweep = wrap2pi(Math.atan2(arc.b[1] - arc.center[1], arc.b[0] - arc.center[0]) - a0);
  const via = wrap2pi(Math.atan2(arc.mid[1] - arc.center[1], arc.mid[0] - arc.center[0]) - a0);
  const t = wrap2pi(Math.atan2(p[1] - arc.center[1], p[0] - arc.center[0]) - a0);
  const ccw = via <= sweep + 0.05 || sweep < 1e-3;
  if (ccw) return t <= sweep + 1e-3;
  return t >= sweep - 1e-3;
}

function projectToArc(arc: ArcSeg, p: Uv): { uv: Uv; dist: number; on: boolean } {
  const dx = p[0] - arc.center[0];
  const dy = p[1] - arc.center[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9 || arc.radius < 1e-6) return { uv: arc.a, dist: dist(p, arc.a), on: false };
  const uv: Uv = [arc.center[0] + (dx / len) * arc.radius, arc.center[1] + (dy / len) * arc.radius];
  if (!onArc(arc, uv)) {
    const d0 = dist(p, arc.a);
    const d1 = dist(p, arc.b);
    return d0 <= d1 ? { uv: arc.a, dist: d0, on: false } : { uv: arc.b, dist: d1, on: false };
  }
  return { uv, dist: dist(p, uv), on: true };
}

function raySegmentIntersect(origin: Uv, dir: Uv, a: Uv, b: Uv): Uv | null {
  const s0 = b[0] - a[0];
  const s1 = b[1] - a[1];
  const denom = dir[0] * s1 - dir[1] * s0;
  if (Math.abs(denom) < 1e-9) return null;
  const qp0 = a[0] - origin[0];
  const qp1 = a[1] - origin[1];
  const tRay = (qp0 * s1 - qp1 * s0) / denom;
  const tSeg = (qp0 * dir[1] - qp1 * dir[0]) / denom;
  if (tRay < -1e-4 || tSeg < -1e-3 || tSeg > 1 + 1e-3) return null;
  const clamped = Math.max(0, Math.min(1, tSeg));
  return [a[0] + s0 * clamped, a[1] + s1 * clamped];
}

function lineSegmentIntersect(origin: Uv, dir: Uv, a: Uv, b: Uv): Uv | null {
  const s0 = b[0] - a[0];
  const s1 = b[1] - a[1];
  const denom = dir[0] * s1 - dir[1] * s0;
  if (Math.abs(denom) < 1e-9) return null;
  const qp0 = a[0] - origin[0];
  const qp1 = a[1] - origin[1];
  const tSeg = (qp0 * dir[1] - qp1 * dir[0]) / denom;
  if (tSeg < -1e-4 || tSeg > 1 + 1e-4) return null;
  const clamped = Math.max(0, Math.min(1, tSeg));
  return [a[0] + s0 * clamped, a[1] + s1 * clamped];
}

function lineArcIntersections(origin: Uv, dir: Uv, arc: ArcSeg): Uv[] {
  if (arc.radius < 1e-6) return [];
  const dx = arc.center[0] - origin[0];
  const dy = arc.center[1] - origin[1];
  const proj = dx * dir[0] + dy * dir[1];
  const perpSq = dx * dx + dy * dy - proj * proj;
  const rSq = arc.radius * arc.radius;
  if (perpSq > rSq + 1e-6) return [];
  const half = Math.sqrt(Math.max(0, rSq - perpSq));
  const ts = half > 1e-5 ? [proj - half, proj + half] : [proj];
  const out: Uv[] = [];
  for (const t of ts) {
    const pt: Uv = [origin[0] + dir[0] * t, origin[1] + dir[1] * t];
    if (arc.closed || onArc(arc, pt)) out.push(pt);
  }
  return out;
}

type Cand = {
  uv: Uv;
  score: number;
  d: number;
  kind: SnapKind;
  magnet?: 'point' | 'perp' | 'cross' | 'corner' | 'curve' | 'extend';
  host?: boolean;
  isAxis?: boolean;
  target?: SnapTargetUv;
  targets?: SnapTargetUv[];
};

function targetOfSeg(seg: Seg): SnapTargetUv {
  if (seg.poly && seg.poly.length >= 2) return { kind: 'polyline', points: seg.poly };
  return { kind: 'line', a: seg.a, b: seg.b };
}

function targetOfArc(arc: ArcSeg): SnapTargetUv {
  return {
    kind: 'arc',
    center: arc.center,
    a: arc.a,
    b: arc.b,
    mid: arc.mid,
    radius: arc.radius,
    closed: arc.closed,
  };
}

function snapTargetKey(t: SnapTargetUv): string {
  if (t.kind === 'line') {
    const a = `${t.a[0].toFixed(3)},${t.a[1].toFixed(3)}`;
    const b = `${t.b[0].toFixed(3)},${t.b[1].toFixed(3)}`;
    return a < b ? `L:${a}|${b}` : `L:${b}|${a}`;
  }
  if (t.kind === 'arc') {
    return `A:${t.center[0].toFixed(3)},${t.center[1].toFixed(3)}:${t.radius.toFixed(3)}:${t.closed ? 1 : 0}:${t.a[0].toFixed(2)},${t.a[1].toFixed(2)}:${t.b[0].toFixed(2)},${t.b[1].toFixed(2)}`;
  }
  const first = t.points[0];
  const last = t.points[t.points.length - 1];
  return `P:${t.points.length}:${first[0].toFixed(2)},${first[1].toFixed(2)}:${last[0].toFixed(2)},${last[1].toFixed(2)}`;
}

const QUADRANT_DIRS: readonly Uv[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function quadrantPoints(center: Uv, radius: number): Uv[] {
  return QUADRANT_DIRS.map((dir) => [center[0] + dir[0] * radius, center[1] + dir[1] * radius]);
}

function guideLines(ref: TrackRef): { origin: Uv; dir: Uv }[] {
  const lines: { origin: Uv; dir: Uv }[] = [
    { origin: ref.at, dir: [1, 0] },
    { origin: ref.at, dir: [0, 1] },
  ];
  if (ref.line) {
    const len = dist(ref.line.a, ref.line.b);
    if (len > 1e-6) {
      const ux = (ref.line.b[0] - ref.line.a[0]) / len;
      const uy = (ref.line.b[1] - ref.line.a[1]) / len;
      // Only add angled collinear + perpendicular guides when the line is not already axis-aligned.
      if (Math.abs(ux) >= 1e-3 && Math.abs(uy) >= 1e-3) {
        lines.push({ origin: ref.at, dir: [ux, uy] });
        lines.push({ origin: ref.at, dir: [-uy, ux] });
      }
    }
  }
  return lines;
}

function lineIntersect(origin: Uv, dir: Uv, otherOrigin: Uv, otherDir: Uv): Uv | null {
  const denom = dir[0] * otherDir[1] - dir[1] * otherDir[0];
  if (Math.abs(denom) < 1e-8) return null;
  const dx = otherOrigin[0] - origin[0];
  const dy = otherOrigin[1] - origin[1];
  const t = (dx * otherDir[1] - dy * otherDir[0]) / denom;
  return [origin[0] + dir[0] * t, origin[1] + dir[1] * t];
}

/**
 * Finished strokes plus the chain in progress.
 * The live cursor is not part of `draft`, so the last clicked segment stays snappable.
 */
export function snapChains<T>(strokes: T[][], draft: T[]): T[][] {
  const chains = strokes.filter((points) => points.length > 1);
  if (draft.length > 1) chains.push(draft);
  return chains;
}

/**
 * Line snaps: origin, both axes, endpoints, midpoints,
 * on-line, horizontal/vertical, perpendicular, and armed inference.
 * A stroke that already starts on a line can also lock 90° off that line.
 * A real endpoint or the origin wins over sticking to a line.
 */
export function snapSketchUv(
  raw: Uv,
  endpoints: Uv[],
  worldPerPixel: number,
  from: Uv | null,
  midpoints: Uv[] = [],
  segments: Seg[] = [],
  tracked: TrackRef[] = [],
  arcs: ArcSeg[] = [],
  snapAxes = true,
  /** Rectangle create keeps both axes free so width/height track the pointer. */
  allowOrtho = true,
  /**
   * Lines and solid edges that have been hovered long enough to arm their guide.
   * Only these ride out past their ends: a guide is deliberate, not ambient.
   */
  guidedSegments: Seg[] = [],
  /**
   * A locked stroke direction. The endpoint can only slide along this ray, so
   * crossings are found on the ray instead of under the raw pointer.
   */
  lockedDir: Uv | null = null,
  /**
   * Line tool only. When the stroke starts on a line, the free end can lock
   * 90° off that line. Other tools leave this off.
   */
  lockConnectedPerp = false,
  /**
   * Line tool only. Top, bottom, left, and right of every closed circle.
   * A stroke that starts at the center still lands on them, and so does any
   * other line that comes near. An open arc has none.
   */
  centerQuadrants = false,
  /**
   * Center-Circle radius drag: snapping the radius to the perpendicular foot on a
   * line or arc makes the circle tangent to that curve, not perpendicular to it.
   */
  circleRadiusSnap = false,
): {
  uv: Uv;
  kind: SnapKind;
  showCenter?: Uv;
  targets?: SnapTargetUv[];
  inferredAngle?: { kind: 'parallel' | 'perpendicular'; target: SnapTargetUv };
} {
  const pointTol = px(worldPerPixel, ENDPOINT_PX);
  const midTol = px(worldPerPixel, MID_PX);
  const onTol = px(worldPerPixel, ONCURVE_PX);
  const perpTol = px(worldPerPixel, PERP_PX);
  const extendTol = px(worldPerPixel, EXTEND_PX);
  const inferTol = px(worldPerPixel, INFER_PX);
  const candidates: Cand[] = [];

  const origin: Uv = [0, 0];
  const originDist = dist(raw, origin);
  if (originDist <= pointTol && (!from || dist(origin, from) > 1e-5)) {
    candidates.push({ uv: origin, score: 108, d: originDist, kind: 'center', magnet: 'point' });
  }

  for (const point of endpoints) {
    if (from && dist(point, from) < 1e-5) continue;
    const d = dist(raw, point);
    if (d <= pointTol) candidates.push({ uv: point, score: 100, d, kind: 'endpoint', magnet: 'point' });
  }
  for (const point of midpoints) {
    if (from && dist(point, from) < 1e-5) continue;
    const d = dist(raw, point);
    if (d <= midTol) candidates.push({ uv: point, score: 98, d, kind: 'midpoint', magnet: 'point' });
  }

  let orthoUv: Uv | null = null;
  let orthoDir: Uv | null = null;
  if (from && allowOrtho) {
    const ang = (Math.atan2(raw[1] - from[1], raw[0] - from[0]) * 180) / Math.PI;
    const snapped = Math.round(ang / 90) * 90;
    let delta = ang - snapped;
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    if (Math.abs(delta) <= ORTHO_DEG) {
      const reach = dist(from, raw);
      const rad = (snapped * Math.PI) / 180;
      orthoDir = [Math.cos(rad), Math.sin(rad)];
      orthoUv = [from[0] + orthoDir[0] * reach, from[1] + orthoDir[1] * reach];
      candidates.push({ uv: orthoUv, score: 85, d: dist(raw, orthoUv), kind: 'ortho' });
    }
  }

  // The stroke already leaves a line. Within the same angle window as horizontal
  // and vertical, lock it to 90° off that line. A start in empty space only offers
  // perpendicular lock to explicitly armed (`trackedLines`) lines.
  let inferredDir: Uv | null = null;
  let inferredAngle: { kind: 'parallel' | 'perpendicular'; target: SnapTargetUv } | null = null;
  let inferredBestScore = -1;
  let inferredBestDist = Infinity;
  const recordInferredDir = (
    dir: Uv,
    kind: 'parallel' | 'perpendicular',
    target: SnapTargetUv,
    score: number,
    d: number,
  ) => {
    if (score > inferredBestScore || (score === inferredBestScore && d < inferredBestDist)) {
      inferredDir = dir;
      inferredAngle = { kind, target };
      inferredBestScore = score;
      inferredBestDist = d;
    }
  };
  if (from && allowOrtho && lockConnectedPerp) {
    const vx = raw[0] - from[0];
    const vy = raw[1] - from[1];
    const vLen = Math.hypot(vx, vy);
    if (vLen > 1e-3) {
      const cosTol = Math.cos((ORTHO_DEG * Math.PI) / 180);
      const axisSkipSin = Math.sin((1.0 * Math.PI) / 180);
      for (const seg of segments) {
        if (seg.noGuide || seg.collinearOnly) continue;
        const dx = seg.b[0] - seg.a[0];
        const dy = seg.b[1] - seg.a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-5) continue;
        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy;
        const ny = ux;
        const onStart = projectToSeg(from, seg.a, seg.b);
        if (onStart.dist <= onTol) {
          const dot = (vx * nx + vy * ny) / vLen;
          if (Math.abs(dot) >= cosTol) {
            const sign = dot >= 0 ? 1 : -1;
            const dir: Uv = [nx * sign, ny * sign];
            const uv: Uv = [from[0] + dir[0] * vLen, from[1] + dir[1] * vLen];
            const score = seg.host ? 84 : 87;
            const d = dist(raw, uv);
            const target = targetOfSeg(seg);
            recordInferredDir(dir, 'perpendicular', target, score, d);
            candidates.push({
              uv,
              score,
              d,
              kind: 'perpendicular',
              host: seg.host === true,
              target,
            });
          }
          continue;
        }
        // Live parallel angle-inference against existing angled sketch lines (skip horizontal/vertical
        // because plain `ortho` owns 0°/90°, skip collinear extensions, and skip un-armed solid host
        // chords so curved/dense STEP solids don't spam parallel snaps at every angle).
        const isAxisAligned = Math.abs(ux) <= axisSkipSin || Math.abs(uy) <= axisSkipSin;
        if (!seg.host && !isAxisAligned && projectToLine(from, seg.a, seg.b).dist > onTol) {
          const dotPar = (vx * ux + vy * uy) / vLen;
          if (Math.abs(dotPar) >= cosTol) {
            const sign = dotPar >= 0 ? 1 : -1;
            const dir: Uv = [ux * sign, uy * sign];
            const uv: Uv = [from[0] + dir[0] * vLen, from[1] + dir[1] * vLen];
            const d = dist(raw, uv);
            const target = targetOfSeg(seg);
            recordInferredDir(dir, 'parallel', target, 83, d);
            candidates.push({
              uv,
              score: 83,
              d,
              kind: 'parallel',
              host: false,
              target,
            });
          }
        }
      }
      // Armed (`guidedSegments`) angled lines (including hovered solid edges) offer free-space
      // both perpendicular and parallel inference.
      for (const seg of guidedSegments) {
        if (seg.noGuide || seg.collinearOnly) continue;
        const dx = seg.b[0] - seg.a[0];
        const dy = seg.b[1] - seg.a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-5) continue;
        const ux = dx / len;
        const uy = dy / len;
        if (Math.abs(ux) <= axisSkipSin || Math.abs(uy) <= axisSkipSin) continue;
        const nx = -uy;
        const ny = ux;
        const dot = (vx * nx + vy * ny) / vLen;
        if (Math.abs(dot) >= cosTol) {
          const sign = dot >= 0 ? 1 : -1;
          const dir: Uv = [nx * sign, ny * sign];
          const uv: Uv = [from[0] + dir[0] * vLen, from[1] + dir[1] * vLen];
          const score = seg.host ? 78 : 82;
          const d = dist(raw, uv);
          const target = targetOfSeg(seg);
          recordInferredDir(dir, 'perpendicular', target, score, d);
          candidates.push({
            uv,
            score,
            d,
            kind: 'perpendicular',
            host: seg.host === true,
            target,
          });
        }
        if (seg.host && projectToLine(from, seg.a, seg.b).dist > onTol) {
          const dotPar = (vx * ux + vy * uy) / vLen;
          if (Math.abs(dotPar) >= cosTol) {
            const sign = dotPar >= 0 ? 1 : -1;
            const dir: Uv = [ux * sign, uy * sign];
            const uv: Uv = [from[0] + dir[0] * vLen, from[1] + dir[1] * vLen];
            const d = dist(raw, uv);
            const target = targetOfSeg(seg);
            recordInferredDir(dir, 'parallel', target, 79, d);
            candidates.push({
              uv,
              score: 79,
              d,
              kind: 'parallel',
              host: true,
              target,
            });
          }
        }
      }
    }
  }

  if (snapAxes) {
    const onU: Uv = [raw[0], 0];
    const onV: Uv = [0, raw[1]];
    if (Math.abs(raw[1]) <= onTol && Math.abs(raw[0]) > pointTol * 0.5 && (!from || dist(onU, from) > 1e-5)) {
      candidates.push({ uv: onU, score: 72, d: Math.abs(raw[1]), kind: 'onCurve', isAxis: true });
    }
    if (Math.abs(raw[0]) <= onTol && Math.abs(raw[1]) > pointTol * 0.5 && (!from || dist(onV, from) > 1e-5)) {
      candidates.push({ uv: onV, score: 72, d: Math.abs(raw[0]), kind: 'onCurve', isAxis: true });
    }
    const addAxisCross = (pt: Uv, isHost: boolean, target: SnapTargetUv) => {
      if (from && dist(pt, from) <= 1e-5) return;
      const d = dist(raw, pt);
      if (d <= pointTol) {
        candidates.push({ uv: pt, score: isHost ? 91 : 99, d, kind: 'infer', magnet: 'point', target });
      }
    };
    for (const seg of segments) {
      if (seg.collinearOnly) continue;
      const host = seg.host === true;
      const ay = seg.a[1];
      const by = seg.b[1];
      if ((ay <= 1e-6 && by >= -1e-6) || (by <= 1e-6 && ay >= -1e-6)) {
        const dy = by - ay;
        if (Math.abs(dy) > 1e-6) {
          const t = -ay / dy;
          if (t >= -1e-4 && t <= 1 + 1e-4) {
            const ix = seg.a[0] + t * (seg.b[0] - seg.a[0]);
            if (Math.abs(ix) > pointTol * 0.5) addAxisCross([ix, 0], host, targetOfSeg(seg));
          }
        }
      }
      const ax = seg.a[0];
      const bx = seg.b[0];
      if ((ax <= 1e-6 && bx >= -1e-6) || (bx <= 1e-6 && ax >= -1e-6)) {
        const dx = bx - ax;
        if (Math.abs(dx) > 1e-6) {
          const t = -ax / dx;
          if (t >= -1e-4 && t <= 1 + 1e-4) {
            const iy = seg.a[1] + t * (seg.b[1] - seg.a[1]);
            if (Math.abs(iy) > pointTol * 0.5) addAxisCross([0, iy], host, targetOfSeg(seg));
          }
        }
      }
    }
    for (const arc of arcs) {
      if (arc.radius < 1e-6) continue;
      const host = arc.host === true;
      const arcTarget = targetOfArc(arc);
      const cy = arc.center[1];
      if (Math.abs(cy) <= arc.radius + 1e-6) {
        const dx = Math.sqrt(Math.max(0, arc.radius * arc.radius - cy * cy));
        for (const ix of dx > 1e-5 ? [arc.center[0] - dx, arc.center[0] + dx] : [arc.center[0]]) {
          if (Math.abs(ix) <= pointTol * 0.5) continue;
          const pt: Uv = [ix, 0];
          if (projectToArc(arc, pt).on) addAxisCross(pt, host, arcTarget);
        }
      }
      const cx = arc.center[0];
      if (Math.abs(cx) <= arc.radius + 1e-6) {
        const dy = Math.sqrt(Math.max(0, arc.radius * arc.radius - cx * cx));
        for (const iy of dy > 1e-5 ? [arc.center[1] - dy, arc.center[1] + dy] : [arc.center[1]]) {
          if (Math.abs(iy) <= pointTol * 0.5) continue;
          const pt: Uv = [0, iy];
          if (projectToArc(arc, pt).on) addAxisCross(pt, host, arcTarget);
        }
      }
    }
  }

  // Riding a line out past its end is deliberate: only armed guides and the four
  // cardinal rays of a circle/arc node offer it.
  const addGuideCandidates = (seg: Seg, host: boolean) => {
    if (seg.noGuide || seg.collinearOnly) return;
    const segTarget = targetOfSeg(seg);
    if (from) {
      const far = projectToLine(from, seg.a, seg.b);
      if ((far.t < -0.01 || far.t > 1.01) && far.dist > 1e-3) {
        const d = dist(raw, far.uv);
        if (d <= perpTol) {
          candidates.push({
            uv: far.uv,
            score: host ? 86 : 94,
            d,
            kind: circleRadiusSnap ? 'tangent' : 'perpendicular',
            magnet: 'perp',
            host,
            target: segTarget,
          });
        }
      }
    }
    const extension = projectToLine(raw, seg.a, seg.b);
    if ((extension.t < -0.01 || extension.t > 1.01) && extension.dist <= extendTol) {
      candidates.push({ uv: extension.uv, score: 64, d: extension.dist, kind: 'infer', magnet: 'extend', host, target: segTarget });
    }
  };

  for (const seg of segments) {
    const host = seg.host === true;
    const segTarget = targetOfSeg(seg);
    if (seg.collinearOnly) {
      // The dragged line's own body is not a target, but its direction is: the end
      // can be put back anywhere on the line it used to lie on.
      const onLine = projectToLine(raw, seg.a, seg.b);
      if (onLine.dist <= extendTol) {
        candidates.push({ uv: onLine.uv, score: 66, d: onLine.dist, kind: 'infer', magnet: 'extend', host });
      }
      continue;
    }
    const mid: Uv = [(seg.a[0] + seg.b[0]) / 2, (seg.a[1] + seg.b[1]) / 2];
    const midD = dist(raw, mid);
    if (midD <= midTol && (!from || dist(mid, from) > 1e-5)) {
      candidates.push({ uv: mid, score: host ? 88 : 98, d: midD, kind: 'midpoint', magnet: 'point', host, target: segTarget });
    }
    if (host) {
      for (const point of [seg.a, seg.b]) {
        if (from && dist(point, from) < 1e-5) continue;
        const d = dist(raw, point);
        if (d <= pointTol) candidates.push({ uv: point, score: 90, d, kind: 'endpoint', magnet: 'point', host: true, target: segTarget });
      }
    }
    if (from) {
      const foot = projectToSeg(from, seg.a, seg.b);
      if (foot.t > 0.01 && foot.t < 0.99 && foot.dist > 1e-3 && dist(raw, foot.uv) <= perpTol) {
        candidates.push({
          uv: foot.uv,
          score: host ? 84 : 95,
          d: dist(raw, foot.uv),
          kind: circleRadiusSnap ? 'tangent' : 'perpendicular',
          magnet: 'perp',
          host,
          target: segTarget,
        });
      }
    }
    const hit = projectToSeg(raw, seg.a, seg.b);
    if (hit.dist <= onTol && hit.t > 0.01 && hit.t < 0.99) {
      if (circleRadiusSnap && from) {
        const foot = projectToLine(from, seg.a, seg.b);
        if (foot.dist > 1e-3 && Math.abs(dist(raw, from) - foot.dist) <= onTol) {
          candidates.push({
            uv: foot.uv,
            score: host ? 84 : 95,
            d: hit.dist,
            kind: 'tangent',
            magnet: 'perp',
            host,
            target: segTarget,
          });
        }
      }
      candidates.push({ uv: hit.uv, score: host ? 68 : 78, d: hit.dist, kind: 'onCurve', magnet: 'curve', host, target: segTarget });
    }
  }

  for (const seg of guidedSegments) addGuideCandidates(seg, seg.host === true);

  // A locked direction (typed angle), an ortho rubber-band, or an inferred parallel/perp
  // ray cannot leave its line, so a crossing is reachable by its distance along that line.
  // For a typed angle (`lockedDir`), flip the ray when the pointer pulls to the opposite
  // side of `from` so crossings snap smoothly in both forward and reversed directions.
  const rawGuideDir = lockedDir ?? orthoDir ?? inferredDir;
  if (from && rawGuideDir) {
    const signedProj =
      (raw[0] - from[0]) * rawGuideDir[0] + (raw[1] - from[1]) * rawGuideDir[1];
    const reversed = Boolean(lockedDir && signedProj < -1e-6);
    const guideDir: Uv = reversed ? [-rawGuideDir[0], -rawGuideDir[1]] : rawGuideDir;
    const reach = lockedDir ? Math.abs(signedProj) : dist(from, raw);
    const lockedTol = px(worldPerPixel, CORNER_PX);
    const addCrossing = (uv: Uv, target: SnapTargetUv) => {
      const t = (uv[0] - from[0]) * guideDir[0] + (uv[1] - from[1]) * guideDir[1];
      if (t <= 1e-3) return;
      const d = Math.abs(t - reach);
      if (d <= lockedTol) {
        candidates.push({ uv, score: 99, d, kind: 'infer', magnet: 'cross', target });
      }
    };
    for (const seg of segments) {
      if (seg.collinearOnly) continue;
      const hit = raySegmentIntersect(from, guideDir, seg.a, seg.b);
      if (hit) addCrossing(hit, targetOfSeg(seg));
    }
    for (const arc of arcs) {
      if (arc.radius < 1e-6) continue;
      const arcTarget = targetOfArc(arc);
      const ox = arc.center[0] - from[0];
      const oy = arc.center[1] - from[1];
      const along = ox * guideDir[0] + oy * guideDir[1];
      const disc = along * along - (ox * ox + oy * oy - arc.radius * arc.radius);
      if (disc < 0) continue;
      const root = Math.sqrt(disc);
      for (const t of [along - root, along + root]) {
        if (t <= 1e-3) continue;
        const hit: Uv = [from[0] + guideDir[0] * t, from[1] + guideDir[1] * t];
        if (projectToArc(arc, hit).on) addCrossing(hit, arcTarget);
      }
    }
  }

  for (const arc of arcs) {
    const host = arc.host === true;
    const arcTarget = targetOfArc(arc);
    const centerD = dist(raw, arc.center);
    if (centerD <= pointTol && (!from || dist(arc.center, from) > 1e-5)) {
      candidates.push({ uv: arc.center, score: host ? 92 : 104, d: centerD, kind: 'center', magnet: 'point', host, target: arcTarget });
    }
    const ends = arc.closed || dist(arc.a, arc.b) < 1e-3 ? [arc.a] : [arc.a, arc.b];
    for (const point of ends) {
      if (from && dist(point, from) < 1e-5) continue;
      const d = dist(raw, point);
      if (d <= pointTol) candidates.push({ uv: point, score: host ? 90 : 100, d, kind: 'endpoint', magnet: 'point', host, target: arcTarget });
    }
    if (!from || dist(arc.mid, from) > 1e-5) {
      const midD = dist(raw, arc.mid);
      if (midD <= midTol) {
        candidates.push({ uv: arc.mid, score: host ? 88 : 98, d: midD, kind: 'midpoint', magnet: 'point', host, target: arcTarget });
      }
    }
    const hit = projectToArc(arc, raw);
    if (hit.on && hit.dist <= onTol) {
      candidates.push({ uv: hit.uv, score: host ? 68 : 78, d: hit.dist, kind: 'onCurve', magnet: 'curve', host, target: arcTarget });
    }
    if (from) {
      const foot = projectToArc(arc, from);
      const clearOfEnds =
        dist(foot.uv, arc.a) > arc.radius * 0.02 && dist(foot.uv, arc.b) > arc.radius * 0.02;
      if (foot.on && clearOfEnds && dist(raw, foot.uv) <= perpTol) {
        candidates.push({
          uv: foot.uv,
          score: host ? 84 : 95,
          d: dist(raw, foot.uv),
          kind: circleRadiusSnap ? 'tangent' : 'perpendicular',
          magnet: 'perp',
          host,
          target: arcTarget,
        });
      }
      if (arc.radius > 1e-6) {
        const dx = from[0] - arc.center[0];
        const dy = from[1] - arc.center[1];
        const d2 = dx * dx + dy * dy;
        const r = arc.radius;
        if (d2 > r * r + 1e-4) {
          const d = Math.sqrt(d2);
          const alpha = Math.atan2(dy, dx);
          const beta = Math.acos(Math.min(1, r / d));
          for (const ang of [alpha + beta, alpha - beta]) {
            const tp: Uv = [arc.center[0] + r * Math.cos(ang), arc.center[1] + r * Math.sin(ang)];
            if (!arc.closed && !onArc(arc, tp)) continue;
            const td = dist(raw, tp);
            if (td <= perpTol) {
              candidates.push({
                uv: tp,
                score: host ? 88 : 96,
                d: td,
                kind: 'tangent',
                magnet: 'perp',
                host,
                target: arcTarget,
              });
            }
          }
        }
      }
    }
  }

  // Top, bottom, left, and right of every closed circle the line tool can see.
  // Near one of those four points, the line lands on it. An open arc never grows one.
  if (centerQuadrants) {
    for (const arc of arcs) {
      if (!arc.closed || arc.radius < 1e-6) continue;
      const quadHost = arc.host === true;
      const quadTarget = targetOfArc(arc);
      for (const q of quadrantPoints(arc.center, arc.radius)) {
        if (from && dist(q, from) <= 1e-5) continue;
        if (!onArc(arc, q)) continue;
        const d = dist(raw, q);
        if (d > pointTol) continue;
        candidates.push({
          uv: q,
          score: quadHost ? 91 : 101,
          d,
          kind: 'endpoint',
          magnet: 'point',
          host: quadHost,
          target: quadTarget,
        });
      }
    }
  }

  if (from && tracked.length) {
    const base = orthoUv ?? raw;
    const rel: Uv = [base[0] - from[0], base[1] - from[1]];
    const relLen = Math.hypot(rel[0], rel[1]);
    const draftDir: Uv | null =
      lockedDir ?? orthoDir ?? inferredDir ?? (relLen > 1e-6 ? [rel[0] / relLen, rel[1] / relLen] : null);
    for (const ref of tracked) {
      // A circle center is not an alignment axis. Its only snap is the quadrant.
      if (ref.circleRadius != null) continue;
      if (dist(ref.at, from) < 1e-5) continue;
      const refTarget = ref.line ? targetOfSeg(ref.line) : undefined;
      if (orthoUv && orthoDir) {
        const horiz = Math.abs(orthoDir[1]) <= Math.sin((ORTHO_DEG * Math.PI) / 180);
        const vert = Math.abs(orthoDir[0]) <= Math.sin((ORTHO_DEG * Math.PI) / 180);
        if (horiz && Math.abs(orthoUv[0] - ref.at[0]) <= inferTol * 2) {
          const uv: Uv = [ref.at[0], from[1]];
          candidates.push({ uv, score: 99, d: dist(raw, uv), kind: 'infer', target: refTarget });
        }
        if (vert && Math.abs(orthoUv[1] - ref.at[1]) <= inferTol * 2) {
          const uv: Uv = [from[0], ref.at[1]];
          candidates.push({ uv, score: 99, d: dist(raw, uv), kind: 'infer', target: refTarget });
        }
      }
      if (Math.abs(base[0] - ref.at[0]) <= inferTol) {
        const uv: Uv = [ref.at[0], base[1]];
        candidates.push({ uv, score: 78, d: Math.abs(base[0] - ref.at[0]), kind: 'infer', target: refTarget });
      }
      if (Math.abs(base[1] - ref.at[1]) <= inferTol) {
        const uv: Uv = [base[0], ref.at[1]];
        candidates.push({ uv, score: 78, d: Math.abs(base[1] - ref.at[1]), kind: 'infer', target: refTarget });
      }
      // Also allow riding angled collinear & perpendicular guides from `ref.line`.
      for (const line of guideLines(ref).slice(2)) {
        const relx = base[0] - line.origin[0];
        const rely = base[1] - line.origin[1];
        const t = relx * line.dir[0] + rely * line.dir[1];
        if (Math.abs(t) < 1e-4) continue;
        const foot: Uv = [line.origin[0] + line.dir[0] * t, line.origin[1] + line.dir[1] * t];
        const lateral = dist(base, foot);
        if (lateral <= inferTol) {
          candidates.push({ uv: foot, score: 78, d: lateral, kind: 'infer', target: refTarget });
        }
      }
      if (draftDir) {
        for (const line of guideLines(ref)) {
          const hit = lineIntersect(from, draftDir, line.origin, line.dir);
          if (!hit || dist(hit, from) < 1e-3) continue;
          const d = dist(raw, hit);
          if (d <= px(worldPerPixel, CORNER_PX)) {
            candidates.push({ uv: hit, score: 99, d, kind: 'infer', magnet: 'corner', target: refTarget });
          }
        }
      }
      if (!draftDir || !ref.line) continue;
      const len = dist(ref.line.a, ref.line.b);
      if (len < 1e-6) continue;
      const dir: Uv = [(ref.line.b[0] - ref.line.a[0]) / len, (ref.line.b[1] - ref.line.a[1]) / len];
      const far: Uv = [ref.at[0] + dir[0] * (len + 1e4), ref.at[1] + dir[1] * (len + 1e4)];
      const far2: Uv = [ref.at[0] - dir[0] * (len + 1e4), ref.at[1] - dir[1] * (len + 1e4)];
      for (const tip of [far, far2]) {
        const hit = raySegmentIntersect(from, draftDir, ref.at, tip);
        if (hit && dist(raw, hit) <= inferTol * 2.8) {
          candidates.push({ uv: hit, score: 96, d: dist(raw, hit), kind: 'infer', target: refTarget });
        }
      }
      const draftLen = dist(from, base);
      if (Math.abs(draftLen - len) <= inferTol * 1.5) {
        const uv: Uv = [from[0] + draftDir[0] * len, from[1] + draftDir[1] * len];
        candidates.push({ uv, score: 94, d: dist(raw, uv), kind: 'infer', target: refTarget });
      }
    }
  }

  // Armed tracking guides work both before and after the first click:
  // 1. Two armed guides crossing lock onto their implied corner (`cross`).
  // 2. Following an armed guide across to another segment or arc locks onto the
  //    exact crossing (`corner`) instead of dropping the tracked alignment onto `onCurve`.
  if (tracked.length) {
    const cornerTol = px(worldPerPixel, CORNER_PX);
    for (let i = 0; i < tracked.length; i++) {
      for (let j = i + 1; j < tracked.length; j++) {
        if (tracked[i].circleRadius != null || tracked[j].circleRadius != null) continue;
        if (dist(tracked[i].at, tracked[j].at) < 1e-4) continue;
        const cornerTargets: SnapTargetUv[] = [];
        if (tracked[i].line) cornerTargets.push(targetOfSeg(tracked[i].line!));
        if (tracked[j].line) cornerTargets.push(targetOfSeg(tracked[j].line!));
        for (const a of guideLines(tracked[i])) {
          for (const b of guideLines(tracked[j])) {
            const hit = lineIntersect(a.origin, a.dir, b.origin, b.dir);
            if (!hit || (from && dist(hit, from) < 1e-3)) continue;
            const d = dist(raw, hit);
            if (d <= cornerTol) {
              candidates.push({
                uv: hit,
                score: 99,
                d,
                kind: 'infer',
                magnet: 'cross',
                ...(cornerTargets.length ? { targets: cornerTargets } : {}),
              });
            }
          }
        }
      }
    }

    const minGuideSpan = pointTol * 0.5;
    for (const ref of tracked) {
      if (ref.circleRadius != null) continue;
      if (from && dist(ref.at, from) < 1e-5) continue;
      const refTarget = ref.line ? targetOfSeg(ref.line) : undefined;
      for (const line of guideLines(ref)) {
        for (const seg of segments) {
          if (seg.collinearOnly) continue;
          const hit = lineSegmentIntersect(line.origin, line.dir, seg.a, seg.b);
          if (!hit) continue;
          if (dist(hit, ref.at) <= minGuideSpan) continue;
          if (from && dist(hit, from) < 1e-3) continue;
          const d = dist(raw, hit);
          if (d <= perpTol) {
            const targets: SnapTargetUv[] = [targetOfSeg(seg)];
            if (refTarget) targets.push(refTarget);
            candidates.push({
              uv: hit,
              score: seg.host ? 96 : 98,
              d,
              kind: 'infer',
              magnet: 'cross',
              host: seg.host === true,
              targets,
            });
          }
        }
        for (const arc of arcs) {
          for (const hit of lineArcIntersections(line.origin, line.dir, arc)) {
            if (dist(hit, ref.at) <= minGuideSpan) continue;
            if (from && dist(hit, from) < 1e-3) continue;
            const d = dist(raw, hit);
            if (d <= perpTol) {
              const targets: SnapTargetUv[] = [targetOfArc(arc)];
              if (refTarget) targets.push(refTarget);
              candidates.push({
                uv: hit,
                score: arc.host ? 96 : 98,
                d,
                kind: 'infer',
                magnet: 'cross',
                host: arc.host === true,
                targets,
              });
            }
          }
        }
      }
    }
  }

  // Before the first point there is no draft direction, but an armed node still pulls
  // the cursor onto the horizontal, vertical, and angled collinear/perpendicular guides through it.
  if (!from && tracked.length) {
    for (const ref of tracked) {
      if (ref.circleRadius != null) continue;
      const refTarget = ref.line ? targetOfSeg(ref.line) : undefined;
      for (const line of guideLines(ref)) {
        const relx = raw[0] - line.origin[0];
        const rely = raw[1] - line.origin[1];
        const t = relx * line.dir[0] + rely * line.dir[1];
        if (Math.abs(t) < 1e-4) continue;
        const foot: Uv = [line.origin[0] + line.dir[0] * t, line.origin[1] + line.dir[1] * t];
        const lateral = dist(raw, foot);
        if (lateral <= inferTol) {
          candidates.push({ uv: foot, score: 78, d: lateral, kind: 'infer', target: refTarget });
        }
      }
    }
  }

  // A sketch line that is already in range keeps the solid edge from stealing the pick.
  const sketchNear = candidates.some(
    (item) =>
      !item.host &&
      !item.isAxis &&
      item.d <= pointTol &&
      (item.kind === 'endpoint' ||
        item.kind === 'midpoint' ||
        item.kind === 'onCurve' ||
        item.kind === 'perpendicular' ||
        item.kind === 'parallel' ||
        item.kind === 'tangent'),
  );
  const ranked = sketchNear ? candidates.filter((item) => !item.host) : candidates;
  const pick = (pool: Cand[]) => {
    if (!pool.length) return null;
    const tie = Math.max(1e-4, worldPerPixel * 1.5);
    const ranked = [...pool].sort((a, b) => {
      const near = Math.abs(a.d - b.d) <= tie;
      if (!near) return a.d - b.d;
      return b.score - a.score || a.d - b.d;
    });
    return ranked[0];
  };
  // While a direction is locked the endpoint can only sit on that ray, so an
  // off-ray candidate (a point or a foot the pointer happened to be near) is not
  // reachable and must not win: it would be projected away from what the mark showed.
  const lockedPool =
    from && lockedDir
      ? ranked.filter((c) => {
          const lateral = Math.abs(
            (c.uv[0] - from[0]) * -lockedDir[1] + (c.uv[1] - from[1]) * lockedDir[0],
          );
          return lateral <= 1e-3;
        })
      : ranked;
  // A real point beats a dotted guide, even when the guide is closer.
  // A perpendicular hit beats sliding along the line, which would otherwise draw an X.
  // Where two guides cross beats the point where the current line merely hits one of them.
  // While no stroke is in progress, a real curve under the cursor beats an inferred
  // alignment, which can sit a pixel off the line and leave the pick beside it.
  // An extension is the last thing that can win before plain proximity.
  const curve =
    from === null ? pick(lockedPool.filter((c) => c.magnet === 'curve')) : null;
  const winner =
    pick(lockedPool.filter((c) => c.magnet === 'point')) ??
    pick(lockedPool.filter((c) => c.magnet === 'perp')) ??
    pick(lockedPool.filter((c) => c.magnet === 'cross')) ??
    pick(lockedPool.filter((c) => c.magnet === 'corner')) ??
    curve ??
    pick(lockedPool.filter((c) => c.magnet === 'extend')) ??
    pick(lockedPool);
  if (!winner) return { uv: raw, kind: 'free' };
  const rawTargets: SnapTargetUv[] = [];
  if (winner.target) rawTargets.push(winner.target);
  if (winner.targets) rawTargets.push(...winner.targets);
  if (winner.kind === 'endpoint') {
    for (const seg of segments) {
      if (seg.collinearOnly) continue;
      if (dist(seg.a, winner.uv) <= 1e-3 || dist(seg.b, winner.uv) <= 1e-3) {
        rawTargets.push(targetOfSeg(seg));
      }
    }
    for (const arc of arcs) {
      if (dist(arc.a, winner.uv) <= 1e-3 || (!arc.closed && dist(arc.b, winner.uv) <= 1e-3)) {
        rawTargets.push(targetOfArc(arc));
      }
    }
  } else if (winner.kind === 'midpoint') {
    for (const seg of segments) {
      if (seg.collinearOnly || seg.noGuide) continue;
      const mid: Uv = [(seg.a[0] + seg.b[0]) / 2, (seg.a[1] + seg.b[1]) / 2];
      if (dist(mid, winner.uv) <= 1e-3) rawTargets.push(targetOfSeg(seg));
    }
    for (const arc of arcs) {
      if (dist(arc.mid, winner.uv) <= 1e-3) rawTargets.push(targetOfArc(arc));
    }
  } else if (winner.kind === 'center') {
    for (const arc of arcs) {
      if (dist(arc.center, winner.uv) <= 1e-3) rawTargets.push(targetOfArc(arc));
    }
  }
  const seenTargets = new Set<string>();
  const targets: SnapTargetUv[] = [];
  for (const target of rawTargets) {
    const key = snapTargetKey(target);
    if (!seenTargets.has(key)) {
      seenTargets.add(key);
      targets.push(target);
    }
  }
  const showCenter = arcCenterBeside(winner.uv, winner.kind, arcs);
  let activeInferredAngle: { kind: 'parallel' | 'perpendicular'; target: SnapTargetUv } | undefined;
  if (from && inferredDir && inferredAngle && winner.kind !== 'free') {
    const dx = winner.uv[0] - from[0];
    const dy = winner.uv[1] - from[1];
    const along = dx * inferredDir[0] + dy * inferredDir[1];
    const lateral = Math.abs(dx * -inferredDir[1] + dy * inferredDir[0]);
    if (along > 1e-3 && lateral <= 1e-3) {
      activeInferredAngle = inferredAngle;
    }
  }
  return {
    uv: winner.uv,
    kind: winner.kind,
    ...(showCenter ? { showCenter } : {}),
    ...(targets.length ? { targets } : {}),
    ...(activeInferredAngle ? { inferredAngle: activeInferredAngle } : {}),
  };
}

/**
 * The circle center stays on screen while the pointer holds an arc endpoint or its midpoint.
 * The held point can win as that snap, or as the sketch axis when the end lies on an axis.
 */
function arcCenterBeside(uv: Uv, kind: SnapKind, arcs: ArcSeg[]): Uv | undefined {
  if (kind === 'center' || kind === 'free' || kind === 'ortho') return;
  for (const arc of arcs) {
    if ([arc.a, arc.b, arc.mid].some((point) => dist(point, uv) <= 1e-3)) return arc.center;
  }
}

/** Dashed extensions from armed references, only while the snapped cursor actually lies on one. */
export function buildInferenceGuides(
  tracked: TrackRef[],
  from: Uv | null,
  cursor: Uv | null,
  worldPerPixel: number,
): [Uv, Uv][] {
  if (!cursor || tracked.length === 0) return [];
  // Strict on-guide tolerance (~2 px): only draw a green dashed guide when the snapped
  // point genuinely lies on it (never a wide 15 px proximity halo that looks snapped when it isn't).
  const snapTol = Math.max(worldPerPixel * 2.05, 1e-2);
  const guides: [Uv, Uv][] = [];
  for (const ref of tracked) {
    // The stroke can start on an armed circle center. The guide still leaves that center.
    if (from && dist(ref.at, from) < 1e-5 && ref.circleRadius == null) continue;
    let best: { foot: Uv; lateral: number } | null = null;
    for (const { dir } of guideLines(ref)) {
      const relx = cursor[0] - ref.at[0];
      const rely = cursor[1] - ref.at[1];
      const t = relx * dir[0] + rely * dir[1];
      if (Math.abs(t) < 1e-4) continue;
      const foot: Uv = [ref.at[0] + dir[0] * t, ref.at[1] + dir[1] * t];
      const lateral = dist(cursor, foot);
      if (!best || lateral < best.lateral) best = { foot, lateral };
    }
    if (!best || best.lateral > snapTol) continue;
    if (dist(ref.at, best.foot) < 1e-3) continue;
    guides.push([ref.at, best.foot]);
  }
  return guides;
}

/**
 * Dashed extensions for the lines whose direction the cursor is riding.
 *
 * While drawing, the guide runs from the end the cursor is past to the cursor, so the
 * picture says "this is that line, continued". While dragging an end, a
 * `collinearOnly` line draws a stretch of itself through the cursor instead, because
 * the end may be put back anywhere along it.
 */
export function buildExtensionGuides(
  segments: Seg[],
  cursor: Uv | null,
  worldPerPixel: number,
): [Uv, Uv][] {
  if (!cursor) return [];
  const tol = px(worldPerPixel, EXTEND_PX);
  const stretch = px(worldPerPixel, 90);
  const guides: [Uv, Uv][] = [];
  for (const seg of segments) {
    if (seg.noGuide) continue;
    const onLine = projectToLine(cursor, seg.a, seg.b);
    if (onLine.dist > tol) continue;
    const dir = unitDir(seg.a, seg.b);
    if (!dir) continue;
    if (seg.collinearOnly) {
      guides.push([
        [onLine.uv[0] - dir[0] * stretch, onLine.uv[1] - dir[1] * stretch],
        [onLine.uv[0] + dir[0] * stretch, onLine.uv[1] + dir[1] * stretch],
      ]);
      continue;
    }
    if (onLine.t >= 0 && onLine.t <= 1) continue; // on the line itself, not past an end
    const end = onLine.t < 0 ? seg.a : seg.b;
    if (dist(end, onLine.uv) < 1e-3) continue;
    guides.push([end, onLine.uv]);
  }
  return guides;
}

function refKey(ref: TrackRef): string {
  const line = ref.line
    ? `${ref.line.a[0].toFixed(3)},${ref.line.a[1].toFixed(3)}-${ref.line.b[0].toFixed(3)},${ref.line.b[1].toFixed(3)}`
    : '';
  const circle = ref.circleRadius != null ? `@${ref.circleRadius.toFixed(3)}` : '';
  return `${ref.at[0].toFixed(3)},${ref.at[1].toFixed(3)}|${line}${circle}`;
}

function nearestBrush(
  uv: Uv,
  from: Uv | null,
  segments: Seg[],
  worldPerPixel: number,
  nodes: Uv[] = [],
  centers: CircleCenterNode[] = [],
): TrackRef | null {
  const endTol = px(worldPerPixel, ENDPOINT_PX);
  type Hit = { ref: TrackRef; score: number; d: number };
  const hits: Hit[] = [];
  for (const seg of segments) {
    if (seg.noGuide) continue;
    // Only a node arms a guide. Brushing the middle of a line does nothing.
    for (const point of [seg.a, seg.b]) {
      if (from && dist(point, from) < 1e-5) continue;
      const d = dist(uv, point);
      if (d <= endTol) hits.push({ ref: { at: point, line: seg }, score: 100, d });
    }
  }
  // Arc ends and arc/circle midpoints are nodes too, but they only offer the four
  // cardinal directions, so no line is attached to the ref.
  for (const point of nodes) {
    if (from && dist(point, from) < 1e-5) continue;
    const d = dist(uv, point);
    if (d <= endTol) hits.push({ ref: { at: point }, score: 98, d });
  }
  for (const center of centers) {
    if (!(center.radius > 1e-6)) continue;
    if (from && dist(center.at, from) < 1e-5) continue;
    const d = dist(uv, center.at);
    if (d <= endTol) hits.push({ ref: { at: center.at, circleRadius: center.radius }, score: 98, d });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => b.score - a.score || a.d - b.d);
  return hits[0].ref;
}

type Dwell = { key: string; at: Uv; since: number; ref: TrackRef };
let dwell: Dwell | null = null;
let dwellTimer: ReturnType<typeof setTimeout> | null = null;
let dwellPending: {
  ref: TrackRef;
  tracked: TrackRef[];
  segments: Seg[];
  from: Uv | null;
  worldPerPixel: number;
  nodes: Uv[];
  centers: CircleCenterNode[];
} | null = null;
let armListener: ((tracked: TrackRef[]) => void) | null = null;

export function setInferenceArmListener(listener: ((tracked: TrackRef[]) => void) | null) {
  armListener = listener;
}

export function clearSketchInference() {
  if (dwellTimer != null) clearTimeout(dwellTimer);
  dwellTimer = null;
  dwellPending = null;
  dwell = null;
}

function sameRef(a: TrackRef, b: TrackRef) {
  return dist(a.at, b.at) < 1e-3;
}

/**
 * Brush a node for ~280ms and it arms a dashed extension.
 * A circle center uses that same wait.
 */
export function maybeTrackSketch(
  uv: Uv,
  from: Uv | null,
  segments: Seg[],
  tracked: TrackRef[],
  worldPerPixel: number,
  now = typeof performance !== 'undefined' ? performance.now() : Date.now(),
  /** Arc ends and arc/circle midpoints: hover one to arm its four cardinal directions. */
  nodes: Uv[] = [],
  /** Closed-circle centers. The line tool is the only caller that passes these. */
  centers: CircleCenterNode[] = [],
): TrackRef[] {
  // Arming does not need a draft point: hovering a node before the first click
  // is how a guide is picked up to start from.
  if (segments.length === 0 && nodes.length === 0 && centers.length === 0) {
    clearSketchInference();
    return tracked;
  }
  const hit = nearestBrush(uv, from, segments, worldPerPixel, nodes, centers);
  if (!hit) {
    clearSketchInference();
    return tracked;
  }
  const key = refKey(hit);
  const stay = px(worldPerPixel, TRACK_STAY_PX);
  const need = TRACK_DWELL_MS;
  if (dwell && dwell.key === key && dist(dwell.at, hit.at) <= stay) {
    if (now - dwell.since < need) {
      if (dwellTimer == null) scheduleArm(hit, tracked, segments, from, worldPerPixel, need - (now - dwell.since), nodes, centers);
      else if (dwellPending) dwellPending = { ...dwellPending, tracked, segments, from, worldPerPixel, nodes, centers };
      return tracked;
    }
    if (dwellTimer != null) clearTimeout(dwellTimer);
    dwellTimer = null;
    dwellPending = null;
    return arm(hit, tracked, now);
  }
  dwell = { key, at: hit.at, since: now, ref: hit };
  scheduleArm(hit, tracked, segments, from, worldPerPixel, need, nodes, centers);
  return tracked;
}

function arm(ref: TrackRef, tracked: TrackRef[], now: number): TrackRef[] {
  dwell = { key: refKey(ref), at: ref.at, since: now, ref };
  if (tracked.some((item) => sameRef(item, ref))) return tracked;
  const next = [...tracked.slice(-(MAX_TRACKED - 1)), ref];
  armListener?.(next);
  return next;
}

function scheduleArm(
  ref: TrackRef,
  tracked: TrackRef[],
  segments: Seg[],
  from: Uv | null,
  worldPerPixel: number,
  remaining: number,
  nodes: Uv[] = [],
  centers: CircleCenterNode[] = [],
) {
  if (dwellTimer != null) clearTimeout(dwellTimer);
  dwellPending = { ref, tracked, segments, from, worldPerPixel, nodes, centers };
  dwellTimer = setTimeout(() => {
    dwellTimer = null;
    const pending = dwellPending;
    dwellPending = null;
    if (!pending || !dwell || dwell.key !== refKey(pending.ref)) return;
    const still = nearestBrush(
      pending.ref.at,
      pending.from,
      pending.segments,
      pending.worldPerPixel,
      pending.nodes,
      pending.centers,
    );
    if (!still || dist(still.at, pending.ref.at) > 1e-3) {
      dwell = null;
      return;
    }
    arm(still, pending.tracked, typeof performance !== 'undefined' ? performance.now() : Date.now());
  }, Math.max(16, remaining));
}

/** World distance of the on-curve magnet. */
export function curveSnapTol(worldPerPixel: number): number {
  return px(worldPerPixel, ONCURVE_PX);
}

/** The closed circle whose rim `uv` is on, within `tol`. */
export function circleOnRim(uv: Uv, circles: CircleCenterNode[], tol: number): CircleCenterNode | null {
  let best: CircleCenterNode | null = null;
  let bestD = Infinity;
  for (const circle of circles) {
    if (!(circle.radius > 1e-6)) continue;
    const gap = Math.abs(dist(uv, circle.at) - circle.radius);
    if (gap <= tol && gap < bestD) {
      best = circle;
      bestD = gap;
    }
  }
  return best;
}

function sameCircle(a: CircleCenterNode, b: CircleCenterNode): boolean {
  return dist(a.at, b.at) < 1e-3 && Math.abs(a.radius - b.radius) < 1e-3;
}

/** Point on the rim nearest `uv`. */
function rimPoint(circle: CircleCenterNode, uv: Uv): Uv {
  const dx = uv[0] - circle.at[0];
  const dy = uv[1] - circle.at[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-9) return [circle.at[0] + circle.radius, circle.at[1]];
  return [circle.at[0] + (dx / d) * circle.radius, circle.at[1] + (dy / d) * circle.radius];
}

/**
 * The two points where a line through `point` touches the circle.
 * Empty when `point` is inside.
 */
function tangentTouches(circle: CircleCenterNode, point: Uv): [Uv, Uv] | null {
  const dx = point[0] - circle.at[0];
  const dy = point[1] - circle.at[1];
  const reach = Math.hypot(dx, dy);
  if (reach <= circle.radius + 1e-6) return null;
  const ux = dx / reach;
  const uy = dy / reach;
  const cosA = circle.radius / reach;
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const touch = (sin: number): Uv => [
    circle.at[0] + circle.radius * (ux * cosA - uy * sin),
    circle.at[1] + circle.radius * (ux * sin + uy * cosA),
  ];
  return [touch(sinA), touch(-sinA)];
}

function closerTouch(touches: [Uv, Uv], prefer: Uv): Uv {
  return dist(touches[0], prefer) <= dist(touches[1], prefer) ? touches[0] : touches[1];
}

function pointLineDist(p: Uv, a: Uv, b: Uv): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return dist(p, a);
  return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len;
}

/** External and crossing tangents between two circles. */
function tangentsBetween(a: CircleCenterNode, b: CircleCenterNode): { start: Uv; end: Uv }[] {
  const dx = b.at[0] - a.at[0];
  const dy = b.at[1] - a.at[1];
  const reach = Math.hypot(dx, dy);
  if (reach < 1e-6) return [];
  const theta = Math.atan2(dy, dx);
  const out: { start: Uv; end: Uv }[] = [];
  const push = (ang1: number, ang2: number) => {
    const start: Uv = [a.at[0] + a.radius * Math.cos(ang1), a.at[1] + a.radius * Math.sin(ang1)];
    const end: Uv = [b.at[0] + b.radius * Math.cos(ang2), b.at[1] + b.radius * Math.sin(ang2)];
    if (dist(start, end) > 1e-4) out.push({ start, end });
  };
  const external = (a.radius - b.radius) / reach;
  if (external >= -1 && external <= 1) {
    const phi = Math.acos(external);
    push(theta + phi, theta + phi);
    push(theta - phi, theta - phi);
  }
  const crossing = (a.radius + b.radius) / reach;
  if (crossing >= -1 && crossing <= 1) {
    const phi = Math.acos(crossing);
    push(theta + phi, theta + phi + Math.PI);
    push(theta - phi, theta - phi + Math.PI);
  }
  return out;
}

/**
 * Line that starts on `circle` and stays tangent to it.
 * The end is the cursor, or the touch on `other` when the cursor is on a second circle.
 * `previous` keeps the same side as the touch slides.
 */
export function tangentHoldSegment(
  circle: CircleCenterNode,
  cursor: Uv,
  press: Uv,
  previous: Uv | null,
  other: CircleCenterNode | null,
): { start: Uv; end: Uv } | null {
  if (other && !sameCircle(other, circle)) {
    const prefer = previous ?? press;
    let best: { start: Uv; end: Uv } | null = null;
    let bestScore = Infinity;
    for (const seg of tangentsBetween(circle, other)) {
      const score = dist(seg.start, prefer) + dist(seg.end, cursor);
      if (score < bestScore) {
        best = seg;
        bestScore = score;
      }
    }
    if (best) return best;
  }
  const touches = tangentTouches(circle, cursor);
  if (touches) {
    const start = closerTouch(touches, previous ?? press);
    if (dist(start, cursor) < 1e-4) return null;
    return { start, end: cursor };
  }
  const rim = rimPoint(circle, press);
  const rx = (rim[0] - circle.at[0]) / circle.radius;
  const ry = (rim[1] - circle.at[1]) / circle.radius;
  const tx = -ry;
  const ty = rx;
  const along = (cursor[0] - rim[0]) * tx + (cursor[1] - rim[1]) * ty;
  if (Math.abs(along) < 1e-4) return null;
  return { start: rim, end: [rim[0] + tx * along, rim[1] + ty * along] };
}

/**
 * Where a line that already starts at `from` meets `circle` and stays tangent.
 * The cursor picks which of the two tangents.
 */
export function tangentEndOnCircle(from: Uv, circle: CircleCenterNode, cursor: Uv): Uv | null {
  const touches = tangentTouches(circle, from);
  if (!touches) return null;
  const score = (touch: Uv) => pointLineDist(cursor, from, touch);
  return score(touches[0]) <= score(touches[1]) ? touches[0] : touches[1];
}
