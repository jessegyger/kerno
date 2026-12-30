/**
 * Shared 3D path-picking and polyline-trimming helpers (`src/solid/pathPick.ts`).
 *
 * Used by Construction Plane Along Path, Pattern on Path, Solid Sweep, and
 * Kerno's unified declarative Plugin System (`type: 'path'` inputs such as Pipe).
 */
import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import type { TopoRef } from '../core/naming/topoRef';
import { fitArc } from '../sketch/arc';
import type { ToolGestureHost } from '../sketch/gesture';
import { lineUv, sketchById } from '../sketch/model';
import { sampleSplinePoints } from '../sketch/spline';
import { sketchShownAtPlayhead } from '../sketch/visibility';
import { fromPlaneUv, worldUnitsPerPixel } from '../viewport/planes';
import type { PipePathSegment, PipePathSpec } from './pipe';
import type { Vec3 } from './sphere';

export function totalPathLength(points: Vec3[], closed = false): number {
  if (points.length < 2) return 0;
  let sum = 0;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return sum;
}

export function trimPolylineByLength(
  points: Vec3[],
  closed: boolean,
  maxLength?: number,
): { points: Vec3[]; closed: boolean } {
  if (points.length < 2) return { points, closed };
  const total = totalPathLength(points, closed);
  if (typeof maxLength !== 'number' || !Number.isFinite(maxLength) || maxLength <= 0) {
    return { points, closed };
  }
  if (maxLength >= total - 0.01) {
    if (!closed && maxLength > total + 0.01) {
      const a = points[points.length - 2]!;
      const b = points[points.length - 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-6) {
        const extra = maxLength - total;
        return {
          points: [
            ...points,
            [b[0] + (dx / len) * extra, b[1] + (dy / len) * extra, b[2] + (dz / len) * extra],
          ],
          closed: false,
        };
      }
    }
    return { points, closed };
  }
  const out: Vec3[] = [points[0]!];
  let acc = 0;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (d < 1e-6) continue;
    if (acc + d >= maxLength) {
      const t = Math.max(0, Math.min(1, (maxLength - acc) / d));
      if (t > 1e-4) {
        out.push([
          a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t,
          a[2] + (b[2] - a[2]) * t,
        ]);
      }
      return { points: out, closed: false };
    }
    acc += d;
    out.push(b);
  }
  return { points: out, closed: false };
}

export function reversePipeSegments(segments: PipePathSegment[]): PipePathSegment[] {
  return segments
    .slice()
    .reverse()
    .map((seg) => {
      if (seg.kind === 'line') return { kind: 'line', a: seg.b, b: seg.a };
      if (seg.kind === 'arc') return { kind: 'arc', a: seg.b, mid: seg.mid, b: seg.a };
      if (seg.kind === 'spline') return { kind: 'spline', points: seg.points.slice().reverse(), closed: seg.closed };
      if (seg.kind === 'polyline') return { kind: 'polyline', points: seg.points.slice().reverse(), closed: seg.closed };
      return seg;
    });
}

export function pipeStartFrame(points: Vec3[]): {
  origin: [number, number, number];
  tangent: [number, number, number];
  normal: [number, number, number];
} | null {
  if (points.length < 2) return null;
  const a = points[0]!;
  const b = points[1]!;
  let tx = a[0] - b[0];
  let ty = a[1] - b[1];
  let tz = a[2] - b[2];
  const tLen = Math.hypot(tx, ty, tz) || 1;
  tx /= tLen;
  ty /= tLen;
  tz /= tLen;
  const refX = Math.abs(tz) < 0.9 ? 0 : 1;
  const refY = 0;
  const refZ = Math.abs(tz) < 0.9 ? 1 : 0;
  let nx = ty * refZ - tz * refY;
  let ny = tz * refX - tx * refZ;
  let nz = tx * refY - ty * refX;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;
  return { origin: [a[0], a[1], a[2]], tangent: [tx, ty, tz], normal: [nx, ny, nz] };
}

export function trimPipePointsRange(
  rawPoints: Vec3[],
  closed: boolean,
  startDistance: number,
  endDistance: number,
): { points: Vec3[]; closed: boolean } {
  const totalLen = totalPathLength(rawPoints, closed);
  if (totalLen <= 1e-4) return { points: rawPoints, closed };
  let pts = rawPoints;
  let isClosed = closed;
  if (startDistance > 0.001) {
    let skip = startDistance * totalLen;
    const count = isClosed ? pts.length : pts.length - 1;
    let sliced: Vec3[] | null = null;
    for (let i = 0; i < count; i += 1) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (d < 1e-6) continue;
      if (skip < d - 1e-4) {
        const t = skip / d;
        const startPt: Vec3 = [
          a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t,
          a[2] + (b[2] - a[2]) * t,
        ];
        sliced = [startPt, ...pts.slice(i + 1), ...(isClosed ? [pts[0]!] : [])];
        break;
      }
      skip -= d;
    }
    if (sliced && sliced.length >= 2) {
      pts = sliced;
      isClosed = false;
    }
  }
  const spanRatio = Math.max(0.01, endDistance - startDistance);
  if (spanRatio < 0.999) {
    return trimPolylineByLength(pts, isClosed, spanRatio * totalLen);
  }
  return { points: pts, closed: isClosed };
}

export function closestRatioOnPipePath(ray: THREE.Ray, points: Vec3[], closed: boolean): number | null {
  if (points.length < 2) return null;
  const count = closed ? points.length : points.length - 1;
  let total = 0;
  const segLens: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    segLens.push(l);
    total += l;
  }
  if (total < 1e-6) return 1;
  let bestSq = Infinity;
  let bestDist = total;
  let acc = 0;
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const cRay = new THREE.Vector3();
  const cSeg = new THREE.Vector3();
  for (let i = 0; i < count; i += 1) {
    const l = segLens[i]!;
    if (l < 1e-6) continue;
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    va.set(a[0], a[1], a[2]);
    vb.set(b[0], b[1], b[2]);
    const sq = ray.distanceSqToSegment(va, vb, cRay, cSeg);
    if (sq < bestSq) {
      bestSq = sq;
      bestDist = acc + Math.max(0, Math.min(l, cSeg.distanceTo(va)));
    }
    acc += l;
  }
  return Math.max(0, Math.min(1, bestDist / total));
}

export function pipeEndFrame(points: Vec3[]): {
  origin: [number, number, number];
  tangent: [number, number, number];
  normal: [number, number, number];
} | null {
  if (points.length < 2) return null;
  const a = points[points.length - 2]!;
  const b = points[points.length - 1]!;
  let tx = b[0] - a[0];
  let ty = b[1] - a[1];
  let tz = b[2] - a[2];
  const tLen = Math.hypot(tx, ty, tz) || 1;
  tx /= tLen;
  ty /= tLen;
  tz /= tLen;

  const refX = Math.abs(tz) < 0.9 ? 0 : 1;
  const refY = 0;
  const refZ = Math.abs(tz) < 0.9 ? 1 : 0;
  let nx = ty * refZ - tz * refY;
  let ny = tz * refX - tx * refZ;
  let nz = tx * refY - ty * refX;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  return {
    origin: [b[0], b[1], b[2]],
    tangent: [tx, ty, tz],
    normal: [nx, ny, nz],
  };
}

export function pipeMidpointFrame(points: Vec3[]): {
  origin: [number, number, number];
  normal: [number, number, number];
  tangent: [number, number, number];
} | null {
  if (points.length < 2) return null;
  const midIdx = Math.floor((points.length - 1) / 2);
  const a = points[midIdx]!;
  const b = points[Math.min(points.length - 1, midIdx + 1)]!;
  const origin: [number, number, number] = [
    (a[0] + b[0]) * 0.5,
    (a[1] + b[1]) * 0.5,
    (a[2] + b[2]) * 0.5,
  ];
  let tx = b[0] - a[0];
  let ty = b[1] - a[1];
  let tz = b[2] - a[2];
  const tLen = Math.hypot(tx, ty, tz) || 1;
  tx /= tLen;
  ty /= tLen;
  tz /= tLen;

  const refX = Math.abs(tz) < 0.9 ? 0 : 1;
  const refY = 0;
  const refZ = Math.abs(tz) < 0.9 ? 1 : 0;
  let nx = ty * refZ - tz * refY;
  let ny = tz * refX - tx * refZ;
  let nz = tx * refY - ty * refX;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  return { origin, normal: [nx, ny, nz], tangent: [tx, ty, tz] };
}

function distRayToPolylinePx(
  ray: THREE.Ray,
  pts: Vec3[],
  camera: THREE.Camera,
  viewHeight: number,
  closed = false,
): { px: number; depth: number } {
  let bestPx = Infinity;
  let bestDepth = Infinity;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const cRay = new THREE.Vector3();
  const cSeg = new THREE.Vector3();
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[(i + 1) % pts.length]!;
    a.set(p0[0], p0[1], p0[2]);
    b.set(p1[0], p1[1], p1[2]);
    const sq = ray.distanceSqToSegment(a, b, cRay, cSeg);
    const depth = Math.max(camera.position.distanceTo(cSeg), 0.1);
    const wpp = worldUnitsPerPixel(camera, viewHeight, depth);
    const px = Math.sqrt(sq) / Math.max(wpp, 1e-6);
    if (px < bestPx) {
      bestPx = px;
      bestDepth = depth;
    }
  }
  return { px: bestPx, depth: bestDepth };
}

function samePt3(a: Vec3, b: Vec3, tol = 0.05): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;
}

function unitDir3(a: Vec3, b: Vec3): Vec3 {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const l = Math.hypot(dx, dy, dz) || 1;
  return [dx / l, dy / l, dz / l];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

interface SketchCurveCandidate {
  sketchId: string;
  itemId: string;
  segment: PipePathSegment;
  points: Vec3[];
  closed: boolean;
}

function collectSketchCurveCandidates(): SketchCurveCandidate[] {
  const doc = useDocumentStore.getState().document;
  const ctx = parameterContext(doc);
  const out: SketchCurveCandidate[] = [];

  for (let index = 0; index < doc.features.length; index += 1) {
    const feature = doc.features[index];
    if (!feature || feature.type !== 'sketch' || feature.suppressed) continue;
    if (!sketchShownAtPlayhead(doc, index)) continue;
    const sk = sketchById(doc, feature.id);
    if (!sk) continue;

    const toWorld = (uv: [number, number]): Vec3 => {
      const v = fromPlaneUv(uv, sk.plane, sk.placement);
      return [v.x, v.y, v.z];
    };

    const skO = fromPlaneUv([0, 0], sk.plane, sk.placement);
    const skX = fromPlaneUv([1, 0], sk.plane, sk.placement).sub(skO).normalize();
    const skY = fromPlaneUv([0, 1], sk.plane, sk.placement).sub(skO).normalize();
    const skN = new THREE.Vector3().crossVectors(skX, skY).normalize();
    const normalVec: Vec3 = [skN.x, skN.y, skN.z];

    for (const line of sk.lines) {
      const p1Id = `${line.id}_p1`;
      const p2Id = `${line.id}_p2`;
      let aUv: [number, number] | null = null;
      let bUv: [number, number] | null = null;
      if (sk.solved[p1Id]?.length >= 2 && sk.solved[p2Id]?.length >= 2) {
        aUv = [sk.solved[p1Id]![0]!, sk.solved[p1Id]![1]!];
        bUv = [sk.solved[p2Id]![0]!, sk.solved[p2Id]![1]!];
      } else {
        try {
          const uv = lineUv(line, ctx);
          aUv = uv.start;
          bUv = uv.end;
        } catch {
          continue;
        }
      }
      const a = toWorld(aUv);
      const b = toWorld(bUv);
      if (samePt3(a, b, 1e-4)) continue;
      out.push({
        sketchId: sk.id,
        itemId: line.id,
        segment: { kind: 'line', a, b },
        points: [a, b],
        closed: false,
      });
    }

    for (const arc of sk.arcs) {
      const p1Id = `${arc.id}_p1`;
      const p2Id = `${arc.id}_p2`;
      const aUv: [number, number] =
        sk.solved[p1Id]?.length >= 2 ? [sk.solved[p1Id]![0]!, sk.solved[p1Id]![1]!] : arc.start;
      const bUv: [number, number] =
        sk.solved[p2Id]?.length >= 2 ? [sk.solved[p2Id]![0]!, sk.solved[p2Id]![1]!] : arc.end;
      const fitted = fitArc(aUv, bUv, arc.mid);
      if (!fitted) continue;
      const a = toWorld(aUv);
      const mid = toWorld(arc.mid);
      const b = toWorld(bUv);
      const pts: Vec3[] = [];
      const steps = 20;
      const startA = Math.atan2(aUv[1] - fitted.center[1], aUv[0] - fitted.center[0]);
      const midA = Math.atan2(arc.mid[1] - fitted.center[1], arc.mid[0] - fitted.center[0]);
      const endA = Math.atan2(bUv[1] - fitted.center[1], bUv[0] - fitted.center[0]);
      const norm = (ang: number) => {
        let r = ang % (Math.PI * 2);
        if (r < 0) r += Math.PI * 2;
        return r;
      };
      const ccwEnd = norm(endA - startA);
      const ccwMid = norm(midA - startA);
      const sweep = ccwMid <= ccwEnd ? ccwEnd : ccwEnd - Math.PI * 2;
      for (let i = 0; i <= steps; i += 1) {
        const ang = startA + (sweep * i) / steps;
        pts.push(
          toWorld([
            fitted.center[0] + Math.cos(ang) * fitted.radius,
            fitted.center[1] + Math.sin(ang) * fitted.radius,
          ]),
        );
      }
      out.push({
        sketchId: sk.id,
        itemId: arc.id,
        segment: { kind: 'arc', a, mid, b },
        points: pts,
        closed: false,
      });
    }

    for (const circle of sk.circles) {
      const cId = `${circle.id}_c`;
      const cUv: [number, number] =
        sk.solved[cId]?.length >= 2 ? [sk.solved[cId]![0]!, sk.solved[cId]![1]!] : circle.center;
      const r =
        sk.solved[circle.id]?.[2] ??
        (() => {
          try {
            return lengthMm(circle.radius, ctx);
          } catch {
            return 0;
          }
        })();
      if (!(r > 1e-4)) continue;
      const center = toWorld(cUv);
      const pts: Vec3[] = [];
      const segs = 48;
      for (let i = 0; i < segs; i += 1) {
        const ang = (i / segs) * Math.PI * 2;
        pts.push(toWorld([cUv[0] + Math.cos(ang) * r, cUv[1] + Math.sin(ang) * r]));
      }
      out.push({
        sketchId: sk.id,
        itemId: circle.id,
        segment: { kind: 'circle', center, normal: normalVec, radius: r },
        points: pts,
        closed: true,
      });
    }

    for (const sp of sk.splines) {
      if (sp.points.length < 2) continue;
      const sampledUv = sampleSplinePoints(sp.points, Boolean(sp.closed), 16);
      const pts = sampledUv.map(toWorld);
      const ctrlPts = sp.points.map(toWorld);
      out.push({
        sketchId: sk.id,
        itemId: sp.id,
        segment: { kind: 'spline', points: ctrlPts, closed: Boolean(sp.closed) },
        points: pts,
        closed: Boolean(sp.closed),
      });
    }
  }

  return out;
}

function traceConnectedSketchChain(
  seed: SketchCurveCandidate,
  all: SketchCurveCandidate[],
  tangentOnly = false,
): PipePathSpec {
  if (seed.closed) {
    return {
      kind: 'sketch',
      sketchId: seed.sketchId,
      itemIds: [seed.itemId],
      segments: [seed.segment],
      points: seed.points,
      closed: true,
    };
  }
  const TANGENT_COS = 0.96;
  const sameSketch = all.filter((c) => c.sketchId === seed.sketchId && !c.closed && c.points.length >= 2);
  const used = new Set<string>([seed.itemId]);
  const chain: { seg: PipePathSegment; pts: Vec3[]; id: string }[] = [
    { seg: seed.segment, pts: seed.points.slice(), id: seed.itemId },
  ];

  const reverseSeg = (seg: PipePathSegment): PipePathSegment => {
    if (seg.kind === 'line') return { kind: 'line', a: seg.b, b: seg.a };
    if (seg.kind === 'arc') return { kind: 'arc', a: seg.b, mid: seg.mid, b: seg.a };
    if (seg.kind === 'spline') return { kind: 'spline', points: seg.points.slice().reverse(), closed: seg.closed };
    if (seg.kind === 'polyline') return { kind: 'polyline', points: seg.points.slice().reverse(), closed: seg.closed };
    return seg;
  };

  let extended = true;
  while (extended) {
    extended = false;
    const head = chain[0]!.pts;
    const headPt = head[0]!;
    const headInDir = unitDir3(head[1]!, head[0]!);

    const tail = chain[chain.length - 1]!.pts;
    const tailPt = tail[tail.length - 1]!;
    const tailOutDir = unitDir3(tail[tail.length - 2]!, tail[tail.length - 1]!);

    for (const cand of sameSketch) {
      if (used.has(cand.itemId)) continue;
      const cStart = cand.points[0]!;
      const cEnd = cand.points[cand.points.length - 1]!;
      const cStartDir = unitDir3(cand.points[0]!, cand.points[1]!);
      const cEndDir = unitDir3(cand.points[cand.points.length - 2]!, cand.points[cand.points.length - 1]!);

      if (samePt3(tailPt, cStart) && (!tangentOnly || dot3(tailOutDir, cStartDir) >= TANGENT_COS)) {
        chain.push({ seg: cand.segment, pts: cand.points.slice(), id: cand.itemId });
        used.add(cand.itemId);
        extended = true;
        break;
      }
      if (samePt3(tailPt, cEnd) && (!tangentOnly || dot3(tailOutDir, [-cEndDir[0], -cEndDir[1], -cEndDir[2]]) >= TANGENT_COS)) {
        chain.push({ seg: reverseSeg(cand.segment), pts: cand.points.slice().reverse(), id: cand.itemId });
        used.add(cand.itemId);
        extended = true;
        break;
      }
      if (samePt3(headPt, cEnd) && (!tangentOnly || dot3(headInDir, [-cEndDir[0], -cEndDir[1], -cEndDir[2]]) >= TANGENT_COS)) {
        chain.unshift({ seg: cand.segment, pts: cand.points.slice(), id: cand.itemId });
        used.add(cand.itemId);
        extended = true;
        break;
      }
      if (samePt3(headPt, cStart) && (!tangentOnly || dot3(headInDir, cStartDir) >= TANGENT_COS)) {
        chain.unshift({ seg: reverseSeg(cand.segment), pts: cand.points.slice().reverse(), id: cand.itemId });
        used.add(cand.itemId);
        extended = true;
        break;
      }
    }
  }

  const points: Vec3[] = [];
  for (const item of chain) {
    for (const p of item.pts) {
      if (points.length === 0 || !samePt3(points[points.length - 1]!, p, 1e-4)) {
        points.push(p);
      }
    }
  }
  const closed = points.length > 2 && samePt3(points[0]!, points[points.length - 1]!);
  return {
    kind: 'sketch',
    sketchId: seed.sketchId,
    itemIds: chain.map((c) => c.id),
    segments: chain.map((c) => c.seg),
    points,
    closed,
  };
}

function traceTangentSolidEdgeChain(
  seedIdx: number,
  bodyId: string,
  allEdges: { edgeName: string; pts: Vec3[]; closed: boolean; edgeRef?: TopoRef }[],
): PipePathSpec {
  const seed = allEdges[seedIdx]!;
  const makeSeg = (pts: Vec3[], closed: boolean): PipePathSegment =>
    pts.length === 2 ? { kind: 'line', a: pts[0]!, b: pts[1]! } : { kind: 'spline', points: pts, closed };

  if (seed.closed) {
    return {
      kind: 'edge',
      bodyId,
      edgeName: seed.edgeName,
      edgeNames: [seed.edgeName],
      ...(seed.edgeRef ? { edgeRef: seed.edgeRef } : {}),
      segments: [makeSeg(seed.pts, true)],
      points: seed.pts,
      closed: true,
    };
  }

  const TANGENT_COS = 0.96;
  const used = new Set<number>([seedIdx]);
  const chain: { edgeName: string; pts: Vec3[] }[] = [{ edgeName: seed.edgeName, pts: seed.pts.slice() }];

  let extended = true;
  while (extended) {
    extended = false;
    const head = chain[0]!.pts;
    const headPt = head[0]!;
    const headInDir = unitDir3(head[1]!, head[0]!);

    const tail = chain[chain.length - 1]!.pts;
    const tailPt = tail[tail.length - 1]!;
    const tailOutDir = unitDir3(tail[tail.length - 2]!, tail[tail.length - 1]!);

    for (let i = 0; i < allEdges.length; i += 1) {
      if (used.has(i)) continue;
      const cand = allEdges[i]!;
      if (cand.closed || cand.pts.length < 2) continue;
      const cStart = cand.pts[0]!;
      const cEnd = cand.pts[cand.pts.length - 1]!;
      const cStartDir = unitDir3(cand.pts[0]!, cand.pts[1]!);
      const cEndDir = unitDir3(cand.pts[cand.pts.length - 2]!, cand.pts[cand.pts.length - 1]!);

      if (samePt3(tailPt, cStart, 0.08) && dot3(tailOutDir, cStartDir) >= TANGENT_COS) {
        chain.push({ edgeName: cand.edgeName, pts: cand.pts.slice() });
        used.add(i);
        extended = true;
        break;
      }
      if (samePt3(tailPt, cEnd, 0.08) && dot3(tailOutDir, [-cEndDir[0], -cEndDir[1], -cEndDir[2]]) >= TANGENT_COS) {
        chain.push({ edgeName: cand.edgeName, pts: cand.pts.slice().reverse() });
        used.add(i);
        extended = true;
        break;
      }
      if (samePt3(headPt, cEnd, 0.08) && dot3(headInDir, [-cEndDir[0], -cEndDir[1], -cEndDir[2]]) >= TANGENT_COS) {
        chain.unshift({ edgeName: cand.edgeName, pts: cand.pts.slice() });
        used.add(i);
        extended = true;
        break;
      }
      if (samePt3(headPt, cStart, 0.08) && dot3(headInDir, cStartDir) >= TANGENT_COS) {
        chain.unshift({ edgeName: cand.edgeName, pts: cand.pts.slice().reverse() });
        used.add(i);
        extended = true;
        break;
      }
    }
  }

  const points: Vec3[] = [];
  for (const item of chain) {
    for (const p of item.pts) {
      if (points.length === 0 || !samePt3(points[points.length - 1]!, p, 1e-4)) {
        points.push(p);
      }
    }
  }
  const closed = points.length > 3 && samePt3(points[0]!, points[points.length - 1]!, 0.08);
  return {
    kind: 'edge',
    bodyId,
    edgeName: seed.edgeName,
    edgeNames: chain.map((c) => c.edgeName),
    ...(seed.edgeRef ? { edgeRef: seed.edgeRef } : {}),
    segments: chain.map((c) => makeSeg(c.pts, false)),
    points,
    closed,
  };
}

export function pickPipePathUnderPointer(
  host: ToolGestureHost,
  options?: { chainMode?: 'all' | 'tangent' | 'single' },
): PipePathSpec | null {
  const chainMode = options?.chainMode ?? 'all';
  const MAX_PX = 14;
  let bestScore = Infinity;
  let bestPath: PipePathSpec | null = null;

  const sketchCands = collectSketchCurveCandidates();
  for (const cand of sketchCands) {
    const hit = distRayToPolylinePx(
      host.raycaster.ray,
      cand.points,
      host.camera,
      host.viewHeight,
      cand.closed,
    );
    if (hit.px <= MAX_PX && hit.px < bestScore) {
      bestScore = hit.px;
      bestPath =
        chainMode === 'single'
          ? {
              kind: 'sketch',
              sketchId: cand.sketchId,
              itemIds: [cand.itemId],
              segments: [cand.segment],
              points: cand.points,
              closed: cand.closed,
            }
          : traceConnectedSketchChain(cand, sketchCands, chainMode === 'tangent');
    }
  }

  const doc = useDocumentStore.getState().document;
  for (const solid of host.solids) {
    const bodyId = solid.bodyId;
    if (!bodyId || doc.bodies[bodyId]?.visible === false) continue;
    const bodyEdges: { edgeName: string; pts: Vec3[]; closed: boolean; edgeRef?: TopoRef }[] = [];
    for (const edge of solid.edges ?? []) {
      const isSeam = (edge as { isSeam?: boolean }).isSeam;
      if (isSeam || edge.points.length < 6) continue;
      const pts: Vec3[] = [];
      for (let i = 0; i < edge.points.length; i += 3) {
        pts.push([edge.points[i]!, edge.points[i + 1]!, edge.points[i + 2]!]);
      }
      const closed = pts.length > 3 && samePt3(pts[0]!, pts[pts.length - 1]!);
      const entry = solid.nameTable?.edges.get(edge.edgeName);
      const edgeRef: TopoRef | undefined = entry
        ? {
            kind: 'topo',
            body: bodyId,
            name: entry.name,
            signature: entry.signature,
            policy: 'best',
          }
        : undefined;
      bodyEdges.push({ edgeName: edge.edgeName, pts, closed, edgeRef });
    }
    for (let i = 0; i < bodyEdges.length; i += 1) {
      const e = bodyEdges[i]!;
      const hit = distRayToPolylinePx(host.raycaster.ray, e.pts, host.camera, host.viewHeight, e.closed);
      if (hit.px <= MAX_PX && hit.px < bestScore) {
        bestScore = hit.px;
        bestPath =
          chainMode === 'single'
            ? {
                kind: 'edge',
                bodyId,
                edgeName: e.edgeName,
                edgeNames: [e.edgeName],
                ...(e.edgeRef ? { edgeRef: e.edgeRef } : {}),
                segments: [
                  e.pts.length === 2
                    ? { kind: 'line', a: e.pts[0]!, b: e.pts[1]! }
                    : { kind: 'spline', points: e.pts, closed: e.closed },
                ],
                points: e.pts,
                closed: e.closed,
              }
            : traceTangentSolidEdgeChain(i, bodyId, bodyEdges);
      }
    }
  }

  return bestPath;
}
