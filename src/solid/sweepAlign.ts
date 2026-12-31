import type { PipePathSegment } from './pipe';
import type { Vec3 } from './sphere';
import type { SweepProfileFrame } from './sweep';

const dist3 = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const norm3 = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
};

export function profileWorldCentroid(uv: [number, number][], frame: SweepProfileFrame): Vec3 {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (const [u, v] of uv) {
    const px = frame.origin[0] + frame.x[0] * u + frame.y[0] * v;
    const py = frame.origin[1] + frame.x[1] * u + frame.y[1] * v;
    const pz = frame.origin[2] + frame.x[2] * u + frame.y[2] * v;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }
  if (!Number.isFinite(minX)) return [...frame.origin] as Vec3;
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
}

export function projectPointOntoFramePlane(p: Vec3, frame: SweepProfileFrame): Vec3 {
  const n = norm3(frame.normal);
  const d = dot3(sub3(p, frame.origin), n);
  return [p[0] - n[0] * d, p[1] - n[1] * d, p[2] - n[2] * d];
}

function segmentEndpoints(seg: PipePathSegment): {
  start: Vec3;
  end: Vec3;
  tStart: Vec3;
  tEnd: Vec3;
} | null {
  if (seg.kind === 'line') {
    const t = norm3(sub3(seg.b, seg.a));
    return { start: seg.a, end: seg.b, tStart: t, tEnd: t };
  }
  if (seg.kind === 'arc') {
    return {
      start: seg.a,
      end: seg.b,
      tStart: norm3(sub3(seg.mid, seg.a)),
      tEnd: norm3(sub3(seg.b, seg.mid)),
    };
  }
  if (seg.kind === 'spline' || seg.kind === 'polyline') {
    if (seg.points.length < 2) return null;
    const pts = seg.points;
    const start = pts[0];
    const end = seg.closed ? pts[0] : pts[pts.length - 1];
    const tStart = norm3(sub3(pts[1], pts[0]));
    const tEnd = seg.closed
      ? norm3(sub3(pts[0], pts[pts.length - 1]))
      : norm3(sub3(pts[pts.length - 1], pts[pts.length - 2]));
    return { start, end, tStart, tEnd };
  }
  return null;
}

function reverseSegment(seg: PipePathSegment): PipePathSegment {
  if (seg.kind === 'line') return { kind: 'line', a: seg.b, b: seg.a };
  if (seg.kind === 'arc') return { kind: 'arc', a: seg.b, mid: seg.mid, b: seg.a };
  if (seg.kind === 'spline') return { kind: 'spline', points: [...seg.points].reverse(), closed: seg.closed };
  if (seg.kind === 'polyline') return { kind: 'polyline', points: [...seg.points].reverse(), closed: seg.closed };
  return seg;
}

function expandPolylineSegments(segments: PipePathSegment[]): PipePathSegment[] {
  const out: PipePathSegment[] = [];
  for (const seg of segments) {
    if (seg.kind === 'polyline' && seg.points.length >= 2) {
      const pts = seg.points;
      const count = seg.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i += 1) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (dist3(a, b) > 1e-6) {
          out.push({ kind: 'line', a, b });
        }
      }
    } else {
      out.push(seg);
    }
  }
  return out.length > 0 ? out : segments;
}

interface PathCandidate {
  segIdx: number;
  atEnd: boolean;
  interiorT: number | null;
  point: Vec3;
  nonCoplanar: boolean;
  planeDist: number;
  profDist: number;
}

function isBetterCandidate(a: PathCandidate, b: PathCandidate | null): boolean {
  if (!b) return true;
  if (a.nonCoplanar !== b.nonCoplanar) return a.nonCoplanar;
  const aOn = a.planeDist < 1e-2;
  const bOn = b.planeDist < 1e-2;
  if (aOn !== bOn) return aOn;
  if (aOn && bOn) return a.profDist < b.profDist - 1e-4;
  if (Math.abs(a.planeDist - b.planeDist) > 1.0) return a.planeDist < b.planeDist;
  return a.profDist < b.profDist;
}

export interface AlignedSweepPath {
  segments: PipePathSegment[];
  closed: boolean;
  anchor: Vec3;
  startPoint: Vec3;
}

/**
 * Aligns a sweep path to the profile's actual 3D plane and position:
 * - For closed multi-segment paths, rotates (or reverses) the path to start where the profile
 *   meets the path (preferring an edge perpendicular to the profile plane, closest to the profile).
 * - For open paths, reverses the path if the profile sits at the far end.
 * - Returns the exact 3D anchor point projected onto the profile's plane so the profile is never
 *   shifted to its bounding-box center.
 */
function chainAndOrientSegments(segs: PipePathSegment[]): PipePathSegment[] {
  if (segs.length < 2) return segs;
  const tol = 1e-2;

  // Fast path: already chained head-to-tail
  let alreadyChained = true;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const a = segmentEndpoints(segs[i]);
    const b = segmentEndpoints(segs[i + 1]);
    if (!a || !b || dist3(a.end, b.start) > tol) {
      alreadyChained = false;
      break;
    }
  }
  if (alreadyChained) return segs;

  const infos = segs.map((s) => segmentEndpoints(s));
  if (infos.some((info) => info === null)) return segs;

  const used = new Array<boolean>(segs.length).fill(false);
  used[0] = true;
  let first = segs[0];
  let firstInfo = infos[0]!;

  // If segs[0]'s end doesn't touch any other segment's endpoint, or if segs[1] specifically
  // touches segs[0]'s start (common for Fusion BRepEdge loops where edge 0 is flipped), flip segs[0].
  const info1 = infos[1]!;
  const endTouches1 = dist3(firstInfo.end, info1.start) <= tol || dist3(firstInfo.end, info1.end) <= tol;
  const startTouches1 = dist3(firstInfo.start, info1.start) <= tol || dist3(firstInfo.start, info1.end) <= tol;
  if (!endTouches1 && startTouches1) {
    first = reverseSegment(first);
    firstInfo = segmentEndpoints(first)!;
  } else if (!endTouches1) {
    let anyEnd = false;
    let anyStart = false;
    for (let j = 1; j < segs.length; j += 1) {
      const ij = infos[j]!;
      if (dist3(firstInfo.end, ij.start) <= tol || dist3(firstInfo.end, ij.end) <= tol) anyEnd = true;
      if (dist3(firstInfo.start, ij.start) <= tol || dist3(firstInfo.start, ij.end) <= tol) anyStart = true;
    }
    if (!anyEnd && anyStart) {
      first = reverseSegment(first);
      firstInfo = segmentEndpoints(first)!;
    }
  }

  const out: PipePathSegment[] = [first];
  let curEnd = firstInfo.end;

  for (let step = 1; step < segs.length; step += 1) {
    let bestIdx = -1;
    let bestRev = false;
    let bestDist = Infinity;
    for (let j = 0; j < segs.length; j += 1) {
      if (used[j]) continue;
      const ij = infos[j]!;
      const ds = dist3(curEnd, ij.start);
      if (ds < bestDist) {
        bestDist = ds;
        bestIdx = j;
        bestRev = false;
      }
      const de = dist3(curEnd, ij.end);
      if (de < bestDist) {
        bestDist = de;
        bestIdx = j;
        bestRev = true;
      }
    }
    if (bestIdx < 0 || bestDist > 0.5) break;
    used[bestIdx] = true;
    const chosen = bestRev ? reverseSegment(segs[bestIdx]) : segs[bestIdx];
    out.push(chosen);
    curEnd = segmentEndpoints(chosen)!.end;
  }

  for (let j = 0; j < segs.length; j += 1) {
    if (!used[j]) out.push(segs[j]);
  }
  return out;
}

export function alignSweepPathSegments(
  rawSegments: PipePathSegment[],
  profileUv: [number, number][],
  frame: SweepProfileFrame,
): AlignedSweepPath {
  const segs = chainAndOrientSegments(expandPolylineSegments(rawSegments));
  const n = norm3(frame.normal);
  const profCenter = profileWorldCentroid(profileUv, frame);

  const firstInfo = segs.length > 0 ? segmentEndpoints(segs[0]) : null;
  const lastInfo = segs.length > 0 ? segmentEndpoints(segs[segs.length - 1]) : null;
  const isClosed =
    segs.length === 1
      ? segs[0].kind === 'circle' || Boolean((segs[0].kind === 'spline' || segs[0].kind === 'polyline') && segs[0].closed)
      : Boolean(firstInfo && lastInfo && dist3(firstInfo.start, lastInfo.end) < 1e-3);

  let best: PathCandidate | null = null;
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    const info = segmentEndpoints(seg);
    if (!info) continue;

    // Check interior plane crossing on straight lines
    if (seg.kind === 'line') {
      const dA = dot3(sub3(seg.a, frame.origin), n);
      const dB = dot3(sub3(seg.b, frame.origin), n);
      const nonCoplanar = Math.abs(dot3(info.tStart, n)) > 0.1;
      if (nonCoplanar && dA * dB < 0) {
        const t = Math.abs(dA) / (Math.abs(dA) + Math.abs(dB));
        if (t > 0.01 && t < 0.99) {
          const pt = lerp3(seg.a, seg.b, t);
          const cand: PathCandidate = {
            segIdx: i,
            atEnd: false,
            interiorT: t,
            point: pt,
            nonCoplanar: true,
            planeDist: 0,
            profDist: dist3(pt, profCenter),
          };
          if (isBetterCandidate(cand, best)) best = cand;
        }
      }
    }

    const candStart: PathCandidate = {
      segIdx: i,
      atEnd: false,
      interiorT: null,
      point: info.start,
      nonCoplanar: Math.abs(dot3(info.tStart, n)) > 0.1,
      planeDist: Math.abs(dot3(sub3(info.start, frame.origin), n)),
      profDist: dist3(info.start, profCenter),
    };
    if (isBetterCandidate(candStart, best)) best = candStart;

    const candEnd: PathCandidate = {
      segIdx: i,
      atEnd: true,
      interiorT: null,
      point: info.end,
      nonCoplanar: Math.abs(dot3(info.tEnd, n)) > 0.1,
      planeDist: Math.abs(dot3(sub3(info.end, frame.origin), n)),
      profDist: dist3(info.end, profCenter),
    };
    if (isBetterCandidate(candEnd, best)) best = candEnd;
  }

  let ordered = segs.slice();
  if (isClosed && ordered.length === 1 && ordered[0]!.kind === 'spline' && ordered[0]!.points.length >= 3) {
    // Rotate a single closed spline so points[0] sits right where the spline crosses the
    // profile's plane closest to the profile (matching alignSweepPolylinePoints). Without this,
    // points[0] can sit on the far side of the loop, placing `anchor` 100+ mm away from the
    // profile and causing SMLib to self-intersect with "profile may be too large for the path's corners"!
    const rawPts = ordered[0]!.points.slice();
    if (rawPts.length > 3 && dist3(rawPts[0]!, rawPts[rawPts.length - 1]!) < 1e-2) {
      rawPts.pop();
    }
    const m = rawPts.length;
    let bestPtIdx = 0;
    let bestCrossPt: Vec3 | null = null;
    let bestCand: PathCandidate | null = null;
    for (let i = 0; i < m; i += 1) {
      const a = rawPts[i]!;
      const b = rawPts[(i + 1) % m]!;
      const dA = dot3(sub3(a, frame.origin), n);
      const dB = dot3(sub3(b, frame.origin), n);
      const tDir = norm3(sub3(b, a));
      const nonCoplanar = Math.abs(dot3(tDir, n)) > 0.1;
      if (nonCoplanar && dA * dB < 0) {
        const t = Math.abs(dA) / (Math.abs(dA) + Math.abs(dB));
        const pt = lerp3(a, b, t);
        const cand: PathCandidate = {
          segIdx: i,
          atEnd: false,
          interiorT: t,
          point: pt,
          nonCoplanar: true,
          planeDist: 0,
          profDist: dist3(pt, profCenter),
        };
        if (isBetterCandidate(cand, bestCand)) {
          bestCand = cand;
          bestPtIdx = i;
          bestCrossPt = pt;
        }
      }
      const candV: PathCandidate = {
        segIdx: i,
        atEnd: false,
        interiorT: null,
        point: a,
        nonCoplanar,
        planeDist: Math.abs(dA),
        profDist: dist3(a, profCenter),
      };
      if (isBetterCandidate(candV, bestCand)) {
        bestCand = candV;
        bestPtIdx = i;
        bestCrossPt = null;
      }
    }
    const rotated = bestCrossPt
      ? [bestCrossPt, ...rawPts.slice(bestPtIdx + 1), ...rawPts.slice(0, bestPtIdx + 1)]
      : [...rawPts.slice(bestPtIdx), ...rawPts.slice(0, bestPtIdx)];
    ordered = [{ kind: 'spline', points: rotated, closed: true }];
  } else if (best && isClosed && ordered.length >= 2) {
    const idx = best.segIdx;
    const seg = ordered[idx];
    if (best.interiorT !== null && seg.kind === 'line') {
      const splitPt = best.point;
      ordered = [
        { kind: 'line', a: splitPt, b: seg.b },
        ...ordered.slice(idx + 1),
        ...ordered.slice(0, idx),
        { kind: 'line', a: seg.a, b: splitPt },
      ];
    } else if (!best.atEnd) {
      ordered = [...ordered.slice(idx), ...ordered.slice(0, idx)];
    } else {
      // Reverse path so the matched segment (reversed) starts at `best.point`
      const reversed: PipePathSegment[] = [];
      for (let k = idx; k >= 0; k -= 1) reversed.push(reverseSegment(ordered[k]));
      for (let k = ordered.length - 1; k > idx; k -= 1) reversed.push(reverseSegment(ordered[k]));
      ordered = reversed;
    }
  } else if (!isClosed && firstInfo && lastInfo) {
    const dStartPlane = Math.abs(dot3(sub3(firstInfo.start, frame.origin), n));
    const dEndPlane = Math.abs(dot3(sub3(lastInfo.end, frame.origin), n));
    const dStartProf = dist3(firstInfo.start, profCenter);
    const dEndProf = dist3(lastInfo.end, profCenter);
    const endMuchCloserToPlane = dEndPlane + 0.5 < dStartPlane;
    const bothNearPlane = dStartPlane < 1e-2 && dEndPlane < 1e-2 && dEndProf + 1e-2 < dStartProf;
    if (endMuchCloserToPlane || bothNearPlane) {
      ordered = ordered.slice().reverse().map(reverseSegment);
    }
  }

  const startInfo = ordered.length > 0 ? segmentEndpoints(ordered[0]) : null;
  const startPoint: Vec3 = startInfo
    ? startInfo.start
    : ordered[0]?.kind === 'circle'
      ? [ordered[0].center[0] + ordered[0].radius, ordered[0].center[1], ordered[0].center[2]]
      : frame.origin;
  const anchor = projectPointOntoFramePlane(startPoint, frame);

  return { segments: ordered, closed: isClosed, anchor, startPoint };
}

/**
 * When a closed multi-segment path starts at a sharp corner on a straight line segment,
 * SMLib's `planar_path_sweep` can fail to close the miter at the start/end seam if the
 * profile is asymmetric relative to its anchor. Splitting the first straight edge at its
 * midpoint moves the seam to a G1-smooth interior point without changing the cross-section
 * placement, allowing all corners to miter cleanly.
 */
export function splitClosedCornerStart(segments: PipePathSegment[], closed: boolean): PipePathSegment[] {
  if (!closed || segments.length < 2) return segments;
  const first = segments[0];
  const last = segments[segments.length - 1];
  if (first.kind !== 'line') return segments;
  const firstInfo = segmentEndpoints(first);
  const lastInfo = segmentEndpoints(last);
  if (!firstInfo || !lastInfo) return segments;
  // Already G1-smooth at the seam (e.g., already split at an interior point)
  if (dot3(lastInfo.tEnd, firstInfo.tStart) > 0.999) return segments;
  const mid = lerp3(first.a, first.b, 0.5);
  return [
    { kind: 'line', a: mid, b: first.b },
    ...segments.slice(1),
    { kind: 'line', a: first.a, b: mid },
  ];
}

/**
 * Aligns a preview polyline (`points`, `closed`) using the same profile-plane rules
 * as `alignSweepPathSegments`, returning the reordered points and 3D anchor on the profile plane.
 */
export function alignSweepPolylinePoints(
  rawPoints: Vec3[],
  closed: boolean,
  profileUv: [number, number][],
  frame: SweepProfileFrame,
): { points: Vec3[]; closed: boolean; anchor: Vec3 } {
  const pts: Vec3[] = [];
  for (const p of rawPoints) {
    if (pts.length === 0 || dist3(pts[pts.length - 1], p) > 1e-5) pts.push(p);
  }
  if (closed && pts.length > 2 && dist3(pts[0], pts[pts.length - 1]) < 1e-4) {
    pts.pop();
  }
  if (pts.length < 2) {
    return { points: pts, closed, anchor: frame.origin };
  }
  const segs: PipePathSegment[] = [];
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i += 1) {
    segs.push({ kind: 'line', a: pts[i], b: pts[(i + 1) % pts.length] });
  }
  const aligned = alignSweepPathSegments(segs, profileUv, frame);
  const outPts: Vec3[] = [];
  for (const seg of aligned.segments) {
    if (seg.kind === 'line') {
      if (outPts.length === 0) outPts.push(seg.a);
      outPts.push(seg.b);
    }
  }
  if (aligned.closed && outPts.length > 2 && dist3(outPts[0], outPts[outPts.length - 1]) < 1e-4) {
    outPts.pop();
  }
  return { points: outPts, closed: aligned.closed, anchor: aligned.anchor };
}
