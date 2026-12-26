import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import type { DocumentModel } from '../core/document/types';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { arcPolygonPoints, fitArc, snapArcPeakTangent } from '../sketch/arc';
import { circlePolygonPoints } from '../sketch/circle';
import { curvesOnPlane, faceEdgesOnPlane, HostArc, projectedWireEdges, UvSeg, wireEdgesOnPlane } from '../sketch/hostEdges';
import { lineUv, sketchById, sketchInk } from '../sketch/model';
import { sketchShownAtPlayhead } from '../sketch/visibility';
import { coplanarPlacement, type PlaneId, type SketchPlacement } from '../sketch/placement';
import { buildExtensionGuides, buildInferenceGuides, Seg, snapChains, type TrackRef, Uv } from '../sketch/snaps';
import { sampleSplinePoints } from '../sketch/spline';
import { Pt, useSketchStore } from '../sketch/store';
import { perpMarkerRotation, perpOpenCorner } from './marker';
import { frameVectors, fromPlaneUv, setRaycasterFromCamera, SketchArc, snapSketchPoint, toPlaneUv, worldUnitsPerPixel } from './planes';
import { solidFaceUserData } from './pointerMath';
import { intersectUnclipped, isPointClipped } from './sectionMesh';

export function loopEdgeKey(a: THREE.Vector3, b: THREE.Vector3): string {
  const pack = (v: THREE.Vector3) => `${Math.round(v.x * 100)}:${Math.round(v.y * 100)}:${Math.round(v.z * 100)}`;
  const ka = pack(a);
  const kb = pack(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

/**
 * Sketch circles and arcs as snap curves (center, ends, mid, on-curve).
 * Includes construction circles so polygon centers stay snappable while drawing.
 */
export function collectSketchCurveSnaps(
  doc: DocumentModel,
  plane: PlaneId,
  placement?: SketchPlacement | null,
  excludedPts?: ReadonlySet<string>,
  excludeSketchId?: string,
): { ends: Pt[]; arcs: SketchArc[] } {
  const ends: Pt[] = [];
  const arcs: SketchArc[] = [];
  const ctx = parameterContext(doc);
  const ptWorld = (uv: [number, number]): Pt => {
    const v = fromPlaneUv(uv, plane, placement);
    return [v.x, v.y, v.z];
  };

  for (let index = 0; index < doc.features.length; index += 1) {
    const feature = doc.features[index];
    if (!feature || feature.type !== 'sketch' || feature.suppressed) continue;
    if (!sketchShownAtPlayhead(doc, index)) continue;
    const sk = sketchById(doc, feature.id);
    if (!sk || sk.plane !== plane || !coplanarPlacement(sk.placement, placement)) continue;
    const applyExclude = Boolean(excludeSketchId && sk.id === excludeSketchId && excludedPts);

    for (const circle of sk.circles) {
      const cId = `${circle.id}_c`;
      if (applyExclude && excludedPts!.has(cId)) continue;
      const cUv: [number, number] =
        sk.solved[cId]?.length >= 2 ? [sk.solved[cId][0], sk.solved[cId][1]] : circle.center;
      const r =
        sk.solved[circle.id]?.[2] ??
        (() => {
          try {
            return lengthMm(circle.radius, ctx);
          } catch {
            return 1;
          }
        })();
      if (!(r > 1e-6)) continue;
      const cW = ptWorld(cUv);
      ends.push(cW);
      const rimW = ptWorld([cUv[0] + r, cUv[1]]);
      const midW = ptWorld([cUv[0] - r, cUv[1]]);
      arcs.push({
        center: cW,
        a: rimW,
        b: rimW,
        mid: midW,
        radius: r,
        closed: true,
      });
    }

    for (const arc of sk.arcs) {
      const p1Id = `${arc.id}_p1`;
      const p2Id = `${arc.id}_p2`;
      const cId = `${arc.id}_c`;
      if (applyExclude && (excludedPts!.has(p1Id) || excludedPts!.has(p2Id) || excludedPts!.has(cId))) {
        continue;
      }
      const aUv: [number, number] =
        sk.solved[p1Id]?.length >= 2 ? [sk.solved[p1Id][0], sk.solved[p1Id][1]] : arc.start;
      const bUv: [number, number] =
        sk.solved[p2Id]?.length >= 2 ? [sk.solved[p2Id][0], sk.solved[p2Id][1]] : arc.end;
      const fitted = fitArc(aUv, bUv, arc.mid);
      if (!fitted) continue;
      const aW = ptWorld(aUv);
      const bW = ptWorld(bUv);
      const midW = ptWorld(arc.mid);
      const cW = ptWorld(fitted.center);
      ends.push(aW, bW, cW);
      arcs.push({
        center: cW,
        a: aW,
        b: bW,
        mid: midW,
        radius: fitted.radius,
      });
    }

    for (const ent of Object.values(sk.entities)) {
      if (ent.kind !== 'point' || ent.ownerId || ent.virtual) continue;
      if (applyExclude && excludedPts!.has(ent.id)) continue;
      const uv: [number, number] =
        sk.solved[ent.id]?.length >= 2 ? [sk.solved[ent.id][0], sk.solved[ent.id][1]] : [ent.x, ent.y];
      ends.push(ptWorld(uv));
    }
  }

  return { ends, arcs };
}

/**
 * Snaps to geometry from OTHER visible sketches that touches or pierces the active
 * sketch plane (e.g., hinge lines on a Plane at Angle, or pierce points on a Plane Along Path).
 */
function collectCrossPlaneSketchSnaps(
  doc: DocumentModel,
  plane: PlaneId,
  placement: SketchPlacement | null | undefined,
  ends: Pt[],
  mids: Pt[],
  segments: { a: Pt; b: Pt; host?: boolean; alwaysGuide?: boolean; poly?: Pt[] }[],
): void {
  const frame = frameVectors(plane, placement);
  const o = frame.origin;
  const n = frame.normal;
  const ctx = parameterContext(doc);
  const TOL = 0.15;

  const signedDist = (p: THREE.Vector3) =>
    (p.x - o.x) * n.x + (p.y - o.y) * n.y + (p.z - o.z) * n.z;
  const asPt = (p: THREE.Vector3): Pt => [p.x, p.y, p.z];

  const checkSegment = (a: THREE.Vector3, b: THREE.Vector3, addLineIfCoplanar: boolean) => {
    const da = signedDist(a);
    const db = signedDist(b);
    const onA = Math.abs(da) <= TOL;
    const onB = Math.abs(db) <= TOL;
    if (onA) ends.push(asPt(a));
    if (onB) ends.push(asPt(b));
    if (onA && onB && addLineIfCoplanar) {
      const aP = asPt(a);
      const bP = asPt(b);
      segments.push({ a: aP, b: bP, host: true });
      mids.push([(aP[0] + bP[0]) * 0.5, (aP[1] + bP[1]) * 0.5, (aP[2] + bP[2]) * 0.5]);
    } else if ((da < -TOL && db > TOL) || (da > TOL && db < -TOL)) {
      const t = -da / (db - da);
      ends.push([
        a.x + (b.x - a.x) * t,
        a.y + (b.y - a.y) * t,
        a.z + (b.z - a.z) * t,
      ]);
    }
  };

  for (let index = 0; index < doc.features.length; index += 1) {
    const feature = doc.features[index];
    if (!feature || feature.type !== 'sketch' || feature.suppressed) continue;
    if (!sketchShownAtPlayhead(doc, index)) continue;
    const sk = sketchById(doc, feature.id);
    if (!sk) continue;
    if (sk.plane === plane && coplanarPlacement(sk.placement, placement)) continue;

    const toW = (uv: [number, number]) => fromPlaneUv(uv, sk.plane, sk.placement);

    for (const line of sk.lines) {
      const p1Id = `${line.id}_p1`;
      const p2Id = `${line.id}_p2`;
      let aUv: [number, number] | null = null;
      let bUv: [number, number] | null = null;
      if (sk.solved[p1Id]?.length >= 2 && sk.solved[p2Id]?.length >= 2) {
        aUv = [sk.solved[p1Id][0], sk.solved[p1Id][1]];
        bUv = [sk.solved[p2Id][0], sk.solved[p2Id][1]];
      } else {
        try {
          const uv = lineUv(line, ctx);
          aUv = uv.start;
          bUv = uv.end;
        } catch {
          continue;
        }
      }
      checkSegment(toW(aUv), toW(bUv), true);
    }

    for (const sp of sk.splines) {
      if (sp.points.length < 2) continue;
      for (const pt of sp.points) {
        const w = toW(pt);
        if (Math.abs(signedDist(w)) <= TOL) ends.push(asPt(w));
      }
      const sampled = sampleSplinePoints(sp.points, Boolean(sp.closed), 16, sp.handles).map(toW);
      const count = sp.closed ? sampled.length : sampled.length - 1;
      for (let i = 0; i < count; i += 1) {
        checkSegment(sampled[i], sampled[(i + 1) % sampled.length], false);
      }
    }

    for (const arc of sk.arcs) {
      const p1Id = `${arc.id}_p1`;
      const p2Id = `${arc.id}_p2`;
      const aUv: [number, number] =
        sk.solved[p1Id]?.length >= 2 ? [sk.solved[p1Id][0], sk.solved[p1Id][1]] : arc.start;
      const bUv: [number, number] =
        sk.solved[p2Id]?.length >= 2 ? [sk.solved[p2Id][0], sk.solved[p2Id][1]] : arc.end;
      const fitted = fitArc(aUv, bUv, arc.mid);
      for (const uv of [aUv, bUv, arc.mid, ...(fitted ? [fitted.center] : [])]) {
        const w = toW(uv);
        if (Math.abs(signedDist(w)) <= TOL) ends.push(asPt(w));
      }
    }

    for (const circle of sk.circles) {
      const cId = `${circle.id}_c`;
      const cUv: [number, number] =
        sk.solved[cId]?.length >= 2 ? [sk.solved[cId][0], sk.solved[cId][1]] : circle.center;
      const cW = toW(cUv);
      if (Math.abs(signedDist(cW)) <= TOL) ends.push(asPt(cW));
    }

    for (const ent of Object.values(sk.entities)) {
      if (ent.kind !== 'point' || ent.ownerId || ent.virtual) continue;
      const uv: [number, number] =
        sk.solved[ent.id]?.length >= 2 ? [sk.solved[ent.id][0], sk.solved[ent.id][1]] : [ent.x, ent.y];
      const w = toW(uv);
      if (Math.abs(signedDist(w)) <= TOL) ends.push(asPt(w));
    }
  }
}

export function placeOnPlane(hit: THREE.Vector3, plane: PlaneId, camera: THREE.Camera, viewHeight: number) {
  const sketch = useSketchStore.getState();
  const ends: Pt[] = [];
  const mids: Pt[] = [];
  const segments: { a: Pt; b: Pt; host?: boolean; alwaysGuide?: boolean; poly?: Pt[] }[] = [];
  const collect = (pts: Pt[]) => {
    if (pts.length > 8) {
      ends.push(pts[0], pts[pts.length - 1]);
      for (let i = 1; i < pts.length; i++) {
        segments.push({ a: pts[i - 1], b: pts[i], poly: pts });
      }
      return;
    }
    for (let i = 0; i < pts.length; i++) {
      ends.push(pts[i]);
      if (i === 0) continue;
      const a = pts[i - 1];
      const b = pts[i];
      segments.push({ a, b });
      mids.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
    }
  };
  // Circles/arcs are snap curves below — skip their tessellated ink chords.
  const strokes = strokesOnPlane(plane, { skipCurves: true });
  for (const pts of snapChains(strokes, sketch.draft)) collect(pts);
  const doc = useDocumentStore.getState().document;
  for (let index = 0; index < doc.features.length; index += 1) {
    const feature = doc.features[index];
    if (!feature || feature.type !== 'sketch' || feature.suppressed) continue;
    if (!sketchShownAtPlayhead(doc, index)) continue;
    const sk = sketchById(doc, feature.id);
    if (!sk || sk.plane !== plane || !coplanarPlacement(sk.placement, sketch.placement)) continue;
    for (const sp of sk.splines) {
      for (const pt of sp.points) {
        const w = fromPlaneUv(pt, plane, sketch.placement);
        ends.push([w.x, w.y, w.z]);
      }
    }
  }
  if (sketch.tool === 'spline' && sketch.draft.length > 0) {
    for (const pt of sketch.draft) ends.push(pt);
  }
  const sketchCurves = collectSketchCurveSnaps(doc, plane, sketch.placement);
  ends.push(...sketchCurves.ends);
  collectCrossPlaneSketchSnaps(doc, plane, sketch.placement, ends, mids, segments);
  const wpp = worldUnitsPerPixel(camera, viewHeight, camera.position.distanceTo(hit));
  const host = hostGeometry(plane, camera, hit, Math.max(wpp * 16, 2));
  for (const edge of host.lines) segments.push({ ...edge, host: true });
  const from = sketch.draft.length ? sketch.draft[sketch.draft.length - 1] : null;
  // Ortho would collapse one side of a live rectangle or pull an arc's 3rd peak point off-center; keep both axes free.
  const allowOrtho =
    !(sketch.tool === 'rectangle' && sketch.draft.length > 0) &&
    !(sketch.tool === 'arc' && sketch.draft.length === 2);
  // A locked line angle pins the direction. Snapping then happens along that ray,
  // so the endpoint can catch a line it crosses without the pointer leaving it.
  const lockedDir: [number, number] | null =
    from && sketch.tool === 'line' && sketch.lockAngle != null && sketch.lockLength == null
      ? [
          Math.cos((sketch.lockAngle * Math.PI) / 180),
          Math.sin((sketch.lockAngle * Math.PI) / 180),
        ]
      : null;
  // Only a line in progress. A rectangle, a circle, and a dragged point stay as they are.
  const lockConnectedPerp = sketch.tool === 'line' && sketch.draft.length > 0;
  // Armed guides: only a line that has been hovered long enough rides out past its end.
  const guided = sketch.tracked
    .map((ref) => ref.line)
    .filter((line): line is Seg => Boolean(line));
  const allArcs = [...sketchCurves.arcs, ...host.arcs];
  const circleRadiusSnap =
    sketch.tool === 'circle' && sketch.circleMode === 'center' && sketch.draft.length === 1;
  const snapped = snapSketchPoint(
    hit,
    plane,
    camera,
    viewHeight,
    ends,
    from,
    mids,
    segments,
    sketch.tracked,
    sketch.placement,
    allArcs,
    true,
    allowOrtho,
    guided,
    lockedDir,
    lockConnectedPerp,
    // Line tool: a point near a circle's top, bottom, left, or right snaps there.
    sketch.tool === 'line',
    circleRadiusSnap,
  );

  // 3-point Arc bulge/peak tangent snap: snaps smoothly when the arc becomes tangent to
  // an adjacent sketch line, solid body edge, or arc meeting either endpoint (e.g. arch on a cube).
  if (
    sketch.tool === 'arc' &&
    sketch.draft.length === 2 &&
    (snapped.kind === 'free' ||
      snapped.kind === 'ortho' ||
      snapped.kind === 'infer' ||
      snapped.kind === 'onCurve')
  ) {
    const toUvPt = (p: Pt): Uv => toPlaneUv(new THREE.Vector3(...p), plane, sketch.placement);
    const aUv = toUvPt(sketch.draft[0]!);
    const bUv = toUvPt(sketch.draft[1]!);
    const segUvs = segments.map((s) => ({ a: toUvPt(s.a), b: toUvPt(s.b) }));
    const arcUvs = allArcs.map((a) => ({
      center: toUvPt(a.center),
      a: toUvPt(a.a),
      b: toUvPt(a.b),
      mid: toUvPt(a.mid),
      radius: a.radius,
      closed: a.closed,
    }));
    const tan = snapArcPeakTangent(aUv, bUv, snapped.raw, segUvs, arcUvs, snapped.wpp * 12);
    if (tan) {
      const toW = (u: Uv): Pt => {
        const v = fromPlaneUv(u, plane, sketch.placement);
        return [v.x, v.y, v.z];
      };
      const worldTargets: typeof snapped.targets = [];
      for (const target of tan.targets) {
        if (target.kind === 'line') {
          worldTargets.push({ kind: 'line', a: toW(target.a), b: toW(target.b) });
        } else if (target.closed) {
          const poly = circlePolygonPoints(target.center, target.radius, 64);
          if (poly.length >= 3) {
            const pts = poly.map(toW);
            pts.push(pts[0]!);
            worldTargets.push({ kind: 'polyline', points: pts });
          }
        } else {
          const poly = arcPolygonPoints(target.a, target.b, target.mid, 48);
          if (poly.length >= 2) worldTargets.push({ kind: 'polyline', points: poly.map(toW) });
        }
      }
      return {
        ...snapped,
        point: fromPlaneUv(tan.uv, plane, sketch.placement),
        uv: tan.uv,
        kind: 'tangent' as const,
        targets: worldTargets,
      };
    }
  }
  return snapped;
}

/**
 * Snap a dragged sketch point against all static geometry (other sketch endpoints,
 * midpoints, centers, curves, origin/axes, solid edges, and ortho/perpendicular from
 * an attached line's opposite endpoint), excluding the dragged point itself.
 */
export function placeOnPlaneForDrag(
  hit: THREE.Vector3,
  plane: PlaneId,
  camera: THREE.Camera,
  viewHeight: number,
  baseDocument: DocumentModel,
  sketchId: string,
  draggedPointId: string,
  placement?: SketchPlacement | null,
  draggedPointIds?: Iterable<string>,
  tracked: TrackRef[] = [],
) {
  const ends: Pt[] = [];
  const mids: Pt[] = [];
  const segments: { a: Pt; b: Pt; host?: boolean; collinearOnly?: boolean; noGuide?: boolean; alwaysGuide?: boolean; poly?: Pt[] }[] = [];
  const arcs: SketchArc[] = [];
  const ptWorld = (uv: [number, number]): Pt => {
    const v = fromPlaneUv(uv, plane, placement);
    return [v.x, v.y, v.z];
  };

  let from: Pt | null = null;
  const ctx = parameterContext(baseDocument);
  const dragExcludedPts = new Set<string>();
  {
    const self = sketchById(baseDocument, sketchId);
    if (self) {
      dragExcludedPts.add(draggedPointId);
      if (draggedPointIds) {
        for (const id of draggedPointIds) dragExcludedPts.add(id);
      }
      // Also exclude points coincident with the dragged point(s) so connected lines
      // at the old corner position don't act as phantom snap targets.
      let changed = true;
      while (changed) {
        changed = false;
        for (const con of Object.values(self.constraints)) {
          if (con.kind !== 'coincident') continue;
          if (con.refs.some((r) => dragExcludedPts.has(r))) {
            for (const r of con.refs) {
              if (!dragExcludedPts.has(r)) {
                dragExcludedPts.add(r);
                changed = true;
              }
            }
          }
        }
      }
    }
  }

  for (let index = 0; index < baseDocument.features.length; index += 1) {
    const feature = baseDocument.features[index];
    if (feature.type !== 'sketch') continue;
    if (!sketchShownAtPlayhead(baseDocument, index)) continue;
    const sk = sketchById(baseDocument, feature.id);
    if (!sk || sk.plane !== plane || !coplanarPlacement(sk.placement, placement)) continue;
    const isSelf = sk.id === sketchId;
    const excludedPts = isSelf ? dragExcludedPts : new Set<string>();

    // Collect other sketch lines
    for (const line of sk.lines) {
      const p1Id = `${line.id}_p1`;
      const p2Id = `${line.id}_p2`;
      let aUv: [number, number] | null = null;
      let bUv: [number, number] | null = null;
      if (sk.solved[p1Id]?.length >= 2 && sk.solved[p2Id]?.length >= 2) {
        aUv = [sk.solved[p1Id][0], sk.solved[p1Id][1]];
        bUv = [sk.solved[p2Id][0], sk.solved[p2Id][1]];
      } else {
        try {
          const uv = lineUv(line, ctx);
          aUv = uv.start;
          bUv = uv.end;
        } catch {
          continue;
        }
      }
      const aW = ptWorld(aUv);
      const bW = ptWorld(bUv);

      if (isSelf && (excludedPts.has(p1Id) || excludedPts.has(p2Id))) {
        if (!excludedPts.has(p2Id)) {
          ends.push(bW);
          if (!from && p1Id === draggedPointId) from = bW;
        } else if (!excludedPts.has(p1Id)) {
          ends.push(aW);
          if (!from && p2Id === draggedPointId) from = aW;
        }
        // The line body is not a target, but the line it lies on is: dragging the
        // end along it keeps the segment collinear.
        segments.push({ a: aW, b: bW, collinearOnly: true });
        continue;
      }

      ends.push(aW, bW);
      mids.push([(aW[0] + bW[0]) / 2, (aW[1] + bW[1]) / 2, (aW[2] + bW[2]) / 2]);
      segments.push({ a: aW, b: bW });
    }

    // Collect splines
    for (const spline of sk.splines) {
      const spEnt = sk.entities[spline.id];
      const ptIds =
        spEnt?.kind === 'spline'
          ? spEnt.ptIds
          : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
      let anyExcluded = false;
      const uvs: [number, number][] = [];
      for (let i = 0; i < ptIds.length; i++) {
        const pid = ptIds[i];
        const pUv: [number, number] =
          sk.solved[pid]?.length >= 2
            ? [sk.solved[pid][0], sk.solved[pid][1]]
            : spline.points[i] ?? [0, 0];
        uvs.push(pUv);
        if (isSelf && excludedPts.has(pid)) {
          anyExcluded = true;
        } else {
          ends.push(ptWorld(pUv));
        }
      }
      if (!anyExcluded && uvs.length >= 2) {
        const poly = sampleSplinePoints(uvs, Boolean(spline.closed), 16, spline.handles);
        const worldPoly = poly.map(ptWorld);
        for (let i = 1; i < worldPoly.length; i++) {
          segments.push({ a: worldPoly[i - 1], b: worldPoly[i], noGuide: true, poly: worldPoly });
        }
      }
    }
  }

  const sketchCurves = collectSketchCurveSnaps(baseDocument, plane, placement, dragExcludedPts, sketchId);
  ends.push(...sketchCurves.ends);
  for (const arc of sketchCurves.arcs) {
    arcs.push(arc);
    if (!arc.closed) mids.push(arc.mid);
  }

  const wpp = worldUnitsPerPixel(camera, viewHeight, camera.position.distanceTo(hit));
  const host = hostGeometry(plane, camera, hit, Math.max(wpp * 16, 2));
  for (const edge of host.lines) segments.push({ ...edge, host: true });
  for (const arc of host.arcs) arcs.push(arc);

  const toUvPt = (point: Pt): Uv => toPlaneUv(new THREE.Vector3(...point), plane, placement);
  const uvSegments: Seg[] = segments.map((seg) => ({
    a: toUvPt(seg.a),
    b: toUvPt(seg.b),
    host: seg.host,
    collinearOnly: seg.collinearOnly,
    noGuide: seg.noGuide,
    alwaysGuide: seg.alwaysGuide,
  }));
  const guided = tracked
    .map((ref) => ref.line)
    .filter((line): line is Seg => Boolean(line));
  const snapped = snapSketchPoint(
    hit,
    plane,
    camera,
    viewHeight,
    ends,
    from,
    mids,
    segments,
    tracked,
    placement,
    arcs,
    true,
    true,
    guided,
  );
  // Guides come only from endpoints hovered long enough to arm (`tracked`), plus an
  // unambiguous single collinear direction of the dragged segment itself — never ambiently
  // from every unrelated line or solid edge on the plane.
  const armedGuides = buildInferenceGuides(tracked, null, snapped.uv, snapped.wpp);
  const collinearUv = uvSegments.filter((seg) => seg.collinearOnly);
  const collinearGuides =
    collinearUv.length === 1 ? buildExtensionGuides(collinearUv, snapped.uv, snapped.wpp) : [];
  const uvGuides: [Uv, Uv][] = [...armedGuides, ...collinearGuides];
  const guides = uvGuides.map(([a, b]) => [ptWorld(a), ptWorld(b)] as [Pt, Pt]);
  const trackableSegments = uvSegments.filter((seg) => !seg.collinearOnly && !seg.noGuide);
  const trackableNodes: Uv[] = [];
  const addNode = (pt: Pt) => {
    const uv = toUvPt(pt);
    if (!trackableNodes.some((n) => Math.hypot(n[0] - uv[0], n[1] - uv[1]) < 1e-3)) trackableNodes.push(uv);
  };
  for (const arc of arcs) {
    addNode(arc.mid);
    if (!arc.closed) {
      addNode(arc.a);
      addNode(arc.b);
    }
  }
  return { ...snapped, guides, trackableSegments, trackableNodes };
}

/**
 * Arc ends and arc/circle midpoints: hovering one arms its four cardinal directions.
 * Centres are deliberately not here — a circle center is `circleCentersOnPlane`,
 * and only the line tool asks for it.
 */
export function arcNodesOnPlane(plane: PlaneId): Uv[] {
  const sketch = useSketchStore.getState();
  const curves = collectSketchCurveSnaps(useDocumentStore.getState().document, plane, sketch.placement);
  const nodes: Uv[] = [];
  const add = (point: Pt) => {
    const uv = toPlaneUv(new THREE.Vector3(...point), plane, sketch.placement);
    if (!nodes.some((node) => Math.hypot(node[0] - uv[0], node[1] - uv[1]) < 1e-3)) nodes.push(uv);
  };
  for (const arc of curves.arcs) {
    add(arc.mid);
    if (!arc.closed) {
      add(arc.a);
      add(arc.b);
    }
  }
  return nodes;
}

/**
 * Closed circles only. The line tool hovers a center for the same beat as any
 * other guide, then a cardinal drag draws the guide and snaps where it meets the circle.
 */
export function circleCentersOnPlane(
  plane: PlaneId,
  camera?: THREE.Camera | null,
): { at: Uv; radius: number }[] {
  const sketch = useSketchStore.getState();
  const nodes: { at: Uv; radius: number }[] = [];
  const add = (center: Pt, radius: number) => {
    if (!(radius > 1e-6)) return;
    const uv = toPlaneUv(new THREE.Vector3(...center), plane, sketch.placement);
    if (
      nodes.some(
        (node) => Math.hypot(node.at[0] - uv[0], node.at[1] - uv[1]) < 1e-3 && Math.abs(node.radius - radius) < 1e-3,
      )
    ) {
      return;
    }
    nodes.push({ at: uv, radius });
  };
  const curves = collectSketchCurveSnaps(useDocumentStore.getState().document, plane, sketch.placement);
  for (const arc of curves.arcs) {
    if (arc.closed) add(arc.center, arc.radius);
  }
  for (const arc of hostGeometry(plane, camera).arcs) {
    if (arc.closed) add(arc.center, arc.radius);
  }
  return nodes;
}

export function segmentsOnPlane(plane: PlaneId, camera?: THREE.Camera | null): Seg[] {
  const sketch = useSketchStore.getState();
  const out: Seg[] = [];
  const addCurve = (points: Pt[], noGuide: boolean) => {
    for (let i = 1; i < points.length; i++) {
      out.push({
        a: toPlaneUv(new THREE.Vector3(...points[i - 1]), plane, sketch.placement),
        b: toPlaneUv(new THREE.Vector3(...points[i]), plane, sketch.placement),
        ...(noGuide ? { noGuide: true } : {}),
      });
    }
  };
  // Tessellated circles, arcs and splines snap on their body but never grow guides.
  for (const ink of sketchInk(useDocumentStore.getState().document)) {
    if (ink.plane !== plane || !coplanarPlacement(ink.placement, sketch.placement)) continue;
    addCurve(ink.points, Boolean(ink.isCircle || ink.isArc || ink.isSpline));
  }
  // The line being drawn never guides itself.
  if (sketch.draft.length >= 2) addCurve(sketch.draft as Pt[], true);
  for (const edge of hostGeometry(plane, camera).lines) {
    out.push({
      a: toPlaneUv(new THREE.Vector3(...edge.a), plane, sketch.placement),
      b: toPlaneUv(new THREE.Vector3(...edge.b), plane, sketch.placement),
      host: true,
    });
  }
  return out;
}

function toWorld(uv: [number, number], plane: PlaneId, placement?: SketchPlacement | null): Pt {
  const point = fromPlaneUv(uv, plane, placement);
  return [point.x, point.y, point.z];
}

function worldArc(arc: HostArc, plane: PlaneId, placement?: SketchPlacement | null): SketchArc {
  return {
    center: toWorld(arc.center, plane, placement),
    a: toWorld(arc.a, plane, placement),
    b: toWorld(arc.b, plane, placement),
    mid: toWorld(arc.mid, plane, placement),
    radius: arc.radius,
    closed: arc.closed,
    host: true,
  };
}

function placementCacheKey(placement: SketchPlacement | null | undefined): string {
  if (!placement) return 'origin';
  const o = placement.origin;
  const n = placement.normal;
  const x = placement.x;
  return `${o[0].toFixed(5)},${o[1].toFixed(5)},${o[2].toFixed(5)}|${n[0].toFixed(5)},${n[1].toFixed(5)},${n[2].toFixed(5)}|${x ? `${x[0].toFixed(5)},${x[1].toFixed(5)},${x[2].toFixed(5)}` : ''}`;
}

export interface HostSnapGeometry {
  lines: { a: Pt; b: Pt }[];
  arcs: SketchArc[];
}

const STRAIGHT_ON_COS_MIN = Math.cos((3.5 * Math.PI) / 180);
const tmpCamDir = new THREE.Vector3();

function straightOnCamSide(camera: THREE.Camera | null | undefined, planeNormal: THREE.Vector3): 1 | -1 | null {
  if (!camera) return null;
  camera.getWorldDirection(tmpCamDir);
  const dot = tmpCamDir.dot(planeNormal);
  if (Math.abs(dot) < STRAIGHT_ON_COS_MIN) return null;
  return dot < 0 ? 1 : -1;
}

let hostGeometryCache: {
  solids: unknown;
  generation: number;
  bodyVisKey: string;
  plane: PlaneId;
  placementKey: string;
  outline: unknown;
  outlineCurves: unknown;
  result: HostSnapGeometry;
} | null = null;

let projectedHostCache: {
  solids: unknown;
  generation: number;
  bodyVisKey: string;
  plane: PlaneId;
  placementKey: string;
  camSide: 1 | -1;
  result: HostSnapGeometry;
} | null = null;

const DENSE_HOST_EDGE_THRESHOLD = 600;
const SPATIAL_GRID_DIM = 64;

interface SpatialHostGrid {
  segs: UvSeg[];
  minU: number;
  minV: number;
  invCellU: number;
  invCellV: number;
  cells: number[][];
}

function buildSpatialHostGrid(segs: UvSeg[]): SpatialHostGrid {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i]!;
    if (s.a[0] < minU) minU = s.a[0];
    if (s.a[0] > maxU) maxU = s.a[0];
    if (s.b[0] < minU) minU = s.b[0];
    if (s.b[0] > maxU) maxU = s.b[0];
    if (s.a[1] < minV) minV = s.a[1];
    if (s.a[1] > maxV) maxV = s.a[1];
    if (s.b[1] < minV) minV = s.b[1];
    if (s.b[1] > maxV) maxV = s.b[1];
  }
  const spanU = Math.max(1e-3, maxU - minU);
  const spanV = Math.max(1e-3, maxV - minV);
  const invCellU = SPATIAL_GRID_DIM / spanU;
  const invCellV = SPATIAL_GRID_DIM / spanV;
  const cells: number[][] = Array.from({ length: SPATIAL_GRID_DIM * SPATIAL_GRID_DIM }, () => []);
  const clampCell = (c: number) => Math.max(0, Math.min(SPATIAL_GRID_DIM - 1, c));
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i]!;
    const c0 = clampCell(Math.floor((Math.min(s.a[0], s.b[0]) - minU) * invCellU));
    const c1 = clampCell(Math.floor((Math.max(s.a[0], s.b[0]) - minU) * invCellU));
    const r0 = clampCell(Math.floor((Math.min(s.a[1], s.b[1]) - minV) * invCellV));
    const r1 = clampCell(Math.floor((Math.max(s.a[1], s.b[1]) - minV) * invCellV));
    for (let r = r0; r <= r1; r += 1) {
      const rowBase = r * SPATIAL_GRID_DIM;
      for (let c = c0; c <= c1; c += 1) {
        cells[rowBase + c]!.push(i);
      }
    }
  }
  return { segs, minU, minV, invCellU, invCellV, cells };
}

function querySpatialHostGrid(
  grid: SpatialHostGrid,
  u: number,
  v: number,
  radius: number,
  maxOut = 64,
): UvSeg[] {
  const clampCell = (c: number) => Math.max(0, Math.min(SPATIAL_GRID_DIM - 1, c));
  const c0 = clampCell(Math.floor((u - radius - grid.minU) * grid.invCellU));
  const c1 = clampCell(Math.floor((u + radius - grid.minU) * grid.invCellU));
  const r0 = clampCell(Math.floor((v - radius - grid.minV) * grid.invCellV));
  const r1 = clampCell(Math.floor((v + radius - grid.minV) * grid.invCellV));
  const seen = new Set<number>();
  const hits: { seg: UvSeg; dSq: number }[] = [];
  const rSq = radius * radius;
  for (let r = r0; r <= r1; r += 1) {
    const rowBase = r * SPATIAL_GRID_DIM;
    for (let c = c0; c <= c1; c += 1) {
      const bucket = grid.cells[rowBase + c]!;
      for (let k = 0; k < bucket.length; k += 1) {
        const idx = bucket[k]!;
        if (seen.has(idx)) continue;
        seen.add(idx);
        const s = grid.segs[idx]!;
        const dx = s.b[0] - s.a[0];
        const dy = s.b[1] - s.a[1];
        const len2 = dx * dx + dy * dy;
        const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((u - s.a[0]) * dx + (v - s.a[1]) * dy) / len2)) : 0;
        const px = s.a[0] + dx * t - u;
        const py = s.a[1] + dy * t - v;
        const dSq = px * px + py * py;
        if (dSq <= rSq) {
          hits.push({ seg: s, dSq });
        }
      }
    }
  }
  if (hits.length > maxOut) {
    hits.sort((a, b) => a.dSq - b.dSq);
    hits.length = maxOut;
  }
  return hits.map((h) => h.seg);
}

let denseHostGridCache: {
  solids: unknown;
  generation: number;
  bodyVisKey: string;
  plane: PlaneId;
  placementKey: string;
  includeProjected: boolean;
  grid: SpatialHostGrid;
} | null = null;

export function clearHostGeometryCache(): void {
  hostGeometryCache = null;
  projectedHostCache = null;
  denseHostGridCache = null;
}

/**
 * Body edges on the sketch plane. An arc is one curve, not a chord per millimeter.
 * When `camera` is provided and aligned straight-on to the sketch plane, visible off-plane
 * solid edges (such as counterbore ledges or lower holes) also project into snap targets.
 * For dense STEP solids (> 600 edges), uses a 64x64 2D UV spatial grid so every edge on
 * the model stays snappable at 60 FPS without O(E*T) occlusion or O(N^2) merging freezes.
 */
export function hostGeometry(
  plane: PlaneId,
  camera?: THREE.Camera | null,
  nearHit?: THREE.Vector3 | null,
  searchRadius?: number,
): HostSnapGeometry {
  const sketch = useSketchStore.getState();
  const doc = useDocumentStore.getState().document;
  const kernel = useKernelStore.getState();
  const solids = kernel.solids;
  const bodyVisKey = solids
    .map((solid) => `${solid.bodyId}:${doc.bodies[solid.bodyId]?.visible === false ? 0 : 1}`)
    .join('|');
  const pKey = placementCacheKey(sketch.placement);
  const record = sketch.sketchId ? sketchById(doc, sketch.sketchId) : null;
  const activeOutline =
    record && record.plane === plane && coplanarPlacement(record.placement, sketch.placement)
      ? record.outline
      : null;
  const activeOutlineCurves =
    record && record.plane === plane && coplanarPlacement(record.placement, sketch.placement)
      ? (record.outlineCurves ?? null)
      : null;

  const frame = frameVectors(plane, sketch.placement);
  const camSide = straightOnCamSide(camera, frame.normal);

  // Fast spatial-grid path for dense imported STEP models (thousands of edges)
  let totalVisibleEdges = 0;
  for (const solid of solids) {
    const body = doc.bodies[solid.bodyId];
    if (body && body.visible === false) continue;
    totalVisibleEdges += solid.edges.length;
  }
  if (totalVisibleEdges > DENSE_HOST_EDGE_THRESHOLD) {
    if (!nearHit) return { lines: [], arcs: [] };
    const includeProjected = camSide !== null;
    let grid: SpatialHostGrid;
    if (
      denseHostGridCache &&
      denseHostGridCache.solids === solids &&
      denseHostGridCache.generation === kernel.generation &&
      denseHostGridCache.bodyVisKey === bodyVisKey &&
      denseHostGridCache.plane === plane &&
      denseHostGridCache.placementKey === pKey &&
      denseHostGridCache.includeProjected === includeProjected
    ) {
      grid = denseHostGridCache.grid;
    } else {
      const ox = frame.origin.x;
      const oy = frame.origin.y;
      const oz = frame.origin.z;
      const nx = frame.normal.x;
      const ny = frame.normal.y;
      const nz = frame.normal.z;
      const xx = frame.x.x;
      const xy = frame.x.y;
      const xz = frame.x.z;
      const yx = frame.y.x;
      const yy = frame.y.y;
      const yz = frame.y.z;
      const allSegs: UvSeg[] = [];
      if (activeOutline) {
        for (const loop of activeOutline) {
          for (let i = 0; i < loop.length; i += 1) {
            allSegs.push({ a: loop[i]!, b: loop[(i + 1) % loop.length]! });
          }
        }
      }
      for (const solid of solids) {
        const body = doc.bodies[solid.bodyId];
        if (body && body.visible === false) continue;
        for (const edge of solid.edges) {
          if (edge.isSeam || edge.splitsCoplanar || edge.points.length < 6) continue;
          const pts = edge.points;
          if (!includeProjected) {
            const dx0 = pts[0]! - ox;
            const dy0 = pts[1]! - oy;
            const dz0 = pts[2]! - oz;
            if (Math.abs(dx0 * nx + dy0 * ny + dz0 * nz) > 0.4) continue;
          }
          const count = Math.floor(pts.length / 3);
          let prevU = (pts[0]! - ox) * xx + (pts[1]! - oy) * xy + (pts[2]! - oz) * xz;
          let prevV = (pts[0]! - ox) * yx + (pts[1]! - oy) * yy + (pts[2]! - oz) * yz;
          for (let i = 1; i < count; i += 1) {
            const x = pts[i * 3]! - ox;
            const y = pts[i * 3 + 1]! - oy;
            const z = pts[i * 3 + 2]! - oz;
            if (!includeProjected && Math.abs(x * nx + y * ny + z * nz) > 0.4) break;
            const u = x * xx + y * xy + z * xz;
            const v = x * yx + y * yy + z * yz;
            if ((u - prevU) * (u - prevU) + (v - prevV) * (v - prevV) > 1e-6) {
              allSegs.push({ a: [prevU, prevV], b: [u, v] });
            }
            prevU = u;
            prevV = v;
          }
        }
      }
      grid = buildSpatialHostGrid(allSegs);
      denseHostGridCache = {
        solids,
        generation: kernel.generation,
        bodyVisKey,
        plane,
        placementKey: pKey,
        includeProjected,
        grid,
      };
    }
    const hitUv = toPlaneUv(nearHit, plane, sketch.placement);
    const nearby = querySpatialHostGrid(grid, hitUv[0], hitUv[1], searchRadius ?? 12);
    return {
      lines: nearby.map((seg) => ({
        a: toWorld(seg.a, plane, sketch.placement),
        b: toWorld(seg.b, plane, sketch.placement),
      })),
      arcs: [],
    };
  }

  let base: HostSnapGeometry;

  if (
    hostGeometryCache &&
    hostGeometryCache.solids === solids &&
    hostGeometryCache.generation === kernel.generation &&
    hostGeometryCache.bodyVisKey === bodyVisKey &&
    hostGeometryCache.plane === plane &&
    hostGeometryCache.placementKey === pKey &&
    hostGeometryCache.outline === activeOutline &&
    hostGeometryCache.outlineCurves === activeOutlineCurves
  ) {
    base = hostGeometryCache.result;
  } else {
    const uv: UvSeg[] = [];
    const exactLines: UvSeg[] = [];
    const exactArcs: HostArc[] = [];
    if (activeOutlineCurves && activeOutlineCurves.length > 0) {
      for (const loop of activeOutlineCurves) {
        for (const c of loop) {
          if (c.kind === 'line') {
            exactLines.push({ a: c.a, b: c.b });
          } else if (c.kind === 'circle') {
            const rim: Uv = [c.center[0] + c.radius, c.center[1]];
            const opp: Uv = [c.center[0] - c.radius, c.center[1]];
            exactArcs.push({
              center: c.center,
              radius: c.radius,
              a: rim,
              b: rim,
              mid: opp,
              closed: true,
            });
          } else if (c.kind === 'arc') {
            exactArcs.push({
              center: c.center,
              radius: c.radius,
              a: c.start,
              b: c.end,
              mid: c.mid,
              closed: false,
            });
          } else if (c.kind === 'polyline' && c.points.length >= 2) {
            const count = c.closed ? c.points.length : c.points.length - 1;
            for (let i = 0; i < count; i += 1) {
              uv.push({ a: c.points[i]!, b: c.points[(i + 1) % c.points.length]! });
            }
          }
        }
      }
    } else if (activeOutline) {
      for (const loop of activeOutline) {
        for (let i = 0; i < loop.length; i += 1) {
          uv.push({ a: loop[i], b: loop[(i + 1) % loop.length] });
        }
      }
    }
    const planeFrame = {
      origin: [frame.origin.x, frame.origin.y, frame.origin.z] as [number, number, number],
      x: [frame.x.x, frame.x.y, frame.x.z] as [number, number, number],
      y: [frame.y.x, frame.y.y, frame.y.z] as [number, number, number],
      normal: [frame.normal.x, frame.normal.y, frame.normal.z] as [number, number, number],
    };
    for (const solid of solids) {
      const body = doc.bodies[solid.bodyId];
      if (body && body.visible === false) continue;
      if (solid.edges.length > 0) {
        uv.push(...wireEdgesOnPlane(solid.edges, planeFrame));
      } else if (solid.faces.length <= 400) {
        for (const face of solid.faces) {
          uv.push(...faceEdgesOnPlane(face.positions, face.indices, planeFrame));
        }
      }
      if (uv.length > 1500) break;
    }
    const curves = uv.length > 1500 ? { lines: uv.slice(0, 600), arcs: [] } : curvesOnPlane(uv);
    // Prefer exact Float64 B-Rep arcs/circles from outlineCurves over fitted display-mesh arcs.
    const mergedArcs: HostArc[] = [...exactArcs];
    for (const fitted of curves.arcs) {
      const dup = exactArcs.some(
        (ex) =>
          Math.hypot(ex.center[0] - fitted.center[0], ex.center[1] - fitted.center[1]) <= 0.05 &&
          Math.abs(ex.radius - fitted.radius) <= 0.05,
      );
      if (!dup) mergedArcs.push(fitted);
    }
    const mergedLines: UvSeg[] = [...exactLines];
    for (const seg of curves.lines) {
      const onExactArc = exactArcs.some((ex) => {
        const ra = Math.abs(Math.hypot(seg.a[0] - ex.center[0], seg.a[1] - ex.center[1]) - ex.radius);
        const rb = Math.abs(Math.hypot(seg.b[0] - ex.center[0], seg.b[1] - ex.center[1]) - ex.radius);
        const mx = (seg.a[0] + seg.b[0]) * 0.5;
        const my = (seg.a[1] + seg.b[1]) * 0.5;
        const rm = Math.abs(Math.hypot(mx - ex.center[0], my - ex.center[1]) - ex.radius);
        const len = Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]);
        const sag = (len * len) / (8 * Math.max(ex.radius, 1e-3));
        return ra <= 0.05 && rb <= 0.05 && rm <= sag + 0.05;
      });
      if (!onExactArc) mergedLines.push(seg);
    }
    base = {
      lines: mergedLines.map((seg) => ({ a: toWorld(seg.a, plane, sketch.placement), b: toWorld(seg.b, plane, sketch.placement) })),
      arcs: mergedArcs.map((arc) => worldArc(arc, plane, sketch.placement)),
    };
    hostGeometryCache = {
      solids,
      generation: kernel.generation,
      bodyVisKey,
      plane,
      placementKey: pKey,
      outline: activeOutline,
      outlineCurves: activeOutlineCurves,
      result: base,
    };
  }

  if (camSide === null) return base;

  let proj: HostSnapGeometry;
  if (
    projectedHostCache &&
    projectedHostCache.solids === solids &&
    projectedHostCache.generation === kernel.generation &&
    projectedHostCache.bodyVisKey === bodyVisKey &&
    projectedHostCache.plane === plane &&
    projectedHostCache.placementKey === pKey &&
    projectedHostCache.camSide === camSide
  ) {
    proj = projectedHostCache.result;
  } else {
    const planeFrame = {
      origin: [frame.origin.x, frame.origin.y, frame.origin.z] as [number, number, number],
      x: [frame.x.x, frame.x.y, frame.x.z] as [number, number, number],
      y: [frame.y.x, frame.y.y, frame.y.z] as [number, number, number],
      normal: [frame.normal.x, frame.normal.y, frame.normal.z] as [number, number, number],
    };
    const projUv: UvSeg[] = [];
    for (const solid of solids) {
      const body = doc.bodies[solid.bodyId];
      if (body && body.visible === false) continue;
      if (solid.edges.length > 0) {
        projUv.push(...projectedWireEdges(solid.edges, solid.faces, planeFrame, camSide));
      }
    }
    const projCurves = curvesOnPlane(projUv);
    proj = {
      lines: projCurves.lines.map((seg) => ({ a: toWorld(seg.a, plane, sketch.placement), b: toWorld(seg.b, plane, sketch.placement) })),
      arcs: projCurves.arcs.map((arc) => worldArc(arc, plane, sketch.placement)),
    };
    projectedHostCache = {
      solids,
      generation: kernel.generation,
      bodyVisKey,
      plane,
      placementKey: pKey,
      camSide,
      result: proj,
    };
  }

  if (proj.lines.length === 0 && proj.arcs.length === 0) return base;
  return {
    lines: [...base.lines, ...proj.lines],
    arcs: [...base.arcs, ...proj.arcs],
  };
}

export function strokesOnPlane(
  plane: PlaneId,
  opts?: { /** Skip tessellated circles/arcs — those are collected as ArcSeg snaps. */ skipCurves?: boolean },
): Pt[][] {
  const sketch = useSketchStore.getState();
  return sketchInk(useDocumentStore.getState().document)
    .filter((line) => line.plane === plane && coplanarPlacement(line.placement, sketch.placement))
    .filter((line) => !(opts?.skipCurves && (line.isCircle || line.isArc)))
    .map((line) => line.points);
}

const camRight = new THREE.Vector3();
const camUp = new THREE.Vector3();

/** Turn the L into the corner the stroke makes with the line it meets. */
export function perpRotationNow(
  sketch: { snapKind: string | null; plane: PlaneId | null; placement?: SketchPlacement | null; cursor: Pt | null; draft: Pt[] },
  camera: THREE.Camera,
): number {
  if (sketch.snapKind !== 'perpendicular' || !sketch.plane || !sketch.cursor || sketch.draft.length === 0) return 0;
  const plane = sketch.plane;
  const foot = toPlaneUv(new THREE.Vector3(...sketch.cursor), plane, sketch.placement);
  const from = toPlaneUv(new THREE.Vector3(...sketch.draft[sketch.draft.length - 1]), plane, sketch.placement);
  const incoming: Uv = [from[0] - foot[0], from[1] - foot[1]];
  const inLen = Math.hypot(incoming[0], incoming[1]);
  if (inLen < 1e-6) return 0;
  let target: Uv | null = null;
  const segs = segmentsOnPlane(plane, camera);
  let bestFootDist = Infinity;
  let bestFootOnSeg = false;
  for (const seg of segs) {
    const abx = seg.b[0] - seg.a[0];
    const aby = seg.b[1] - seg.a[1];
    const len = Math.hypot(abx, aby);
    if (len < 1e-4) continue;
    // Only match lines that are actually perpendicular to the incoming stroke;
    // otherwise a collinear edge whose extension passes through `foot` hijacks
    // the corner and rotates the right-angle glyph by 45°.
    const dot = Math.abs(incoming[0] * abx + incoming[1] * aby) / (inLen * len);
    if (dot > 0.15) continue;
    const t = ((foot[0] - seg.a[0]) * abx + (foot[1] - seg.a[1]) * aby) / (len * len);
    // Extensions count too: a right angle to a line's guide is still a right angle.
    const px = seg.a[0] + abx * t;
    const py = seg.a[1] + aby * t;
    const dist = Math.hypot(px - foot[0], py - foot[1]);
    if (dist > 0.4) continue;
    const onSeg = t >= -0.05 && t <= 1.05;
    if (
      !target ||
      (onSeg && !bestFootOnSeg) ||
      (onSeg === bestFootOnSeg && dist < bestFootDist)
    ) {
      target = [abx, aby];
      bestFootDist = dist;
      bestFootOnSeg = onSeg;
    }
  }
  // Direction lock: the free end is not on a line. The corner is the line the stroke starts on.
  if (!target) {
    for (const seg of segs) {
      if (seg.noGuide || seg.collinearOnly) continue;
      const abx = seg.b[0] - seg.a[0];
      const aby = seg.b[1] - seg.a[1];
      const len = Math.hypot(abx, aby);
      if (len < 1e-5) continue;
      const t = Math.max(0, Math.min(1, ((from[0] - seg.a[0]) * abx + (from[1] - seg.a[1]) * aby) / (len * len)));
      const qx = seg.a[0] + abx * t;
      const qy = seg.a[1] + aby * t;
      if (Math.hypot(qx - from[0], qy - from[1]) > 0.4) continue;
      const dot = Math.abs(incoming[0] * abx + incoming[1] * aby) / (inLen * len);
      if (dot > 0.15) continue;
      target = [abx, aby];
      break;
    }
  }
  if (!target) {
    for (const arc of hostGeometry(plane, camera).arcs) {
      const center = toPlaneUv(new THREE.Vector3(...arc.center), plane, sketch.placement);
      const radial = Math.hypot(foot[0] - center[0], foot[1] - center[1]);
      if (Math.abs(radial - arc.radius) > 0.45 || radial < 1e-5) continue;
      const tx = -(foot[1] - center[1]);
      const ty = foot[0] - center[0];
      const dot = Math.abs(incoming[0] * tx + incoming[1] * ty) / (inLen * radial);
      if (dot > 0.15) continue;
      target = [tx, ty];
      break;
    }
  }
  if (!target) return 0;
  const frame = frameVectors(plane, sketch.placement);
  camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
  camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
  const screenRight: Uv = [camRight.dot(frame.x), camRight.dot(frame.y)];
  const screenUp: Uv = [camUp.dot(frame.x), camUp.dot(frame.y)];
  return perpMarkerRotation(perpOpenCorner(incoming, target, screenRight, screenUp), screenRight, screenUp);
}

export function toScreen(point: THREE.Vector3, camera: THREE.Camera, width: number, height: number) {
  const n = point.clone().project(camera);
  return {
    x: (n.x * 0.5 + 0.5) * width,
    y: (-n.y * 0.5 + 0.5) * height,
    behind: n.z > 1,
  };
}

/** True when this world point is not buried behind a solid face (ortho + perspective). */
export function pointVisible(
  point: THREE.Vector3,
  camera: THREE.Camera,
  group: THREE.Object3D,
  clipPlanes?: readonly THREE.Plane[],
  slack = 0.15,
): boolean {
  if (clipPlanes && clipPlanes.length > 0 && isPointClipped(point, clipPlanes)) return false;
  const ndc = point.clone().project(camera);
  if (ndc.z > 1) return false;
  const raycaster = new THREE.Raycaster();
  setRaycasterFromCamera(raycaster, new THREE.Vector2(ndc.x, ndc.y), camera);
  const along = point.clone().sub(raycaster.ray.origin).dot(raycaster.ray.direction);
  if (along < 1e-4) return true;
  const hit = intersectUnclipped(raycaster, group.children, clipPlanes, true).find(
    (item) => item.object.visible && solidFaceUserData(item.object.userData),
  );
  if (!hit) return true;
  return hit.distance >= along - slack;
}

/**
 * A curve on the near side of a solid. One buried behind a face is not a target.
 * Full circles sample around the turn: the polyline midpoint is often on the back face,
 * which used to make shoulder/base circles on a revolve unselectable.
 */
export function curveVisible(
  points: THREE.Vector3[],
  camera: THREE.Camera,
  group: THREE.Object3D,
  clipPlanes?: readonly THREE.Plane[],
): boolean {
  if (points.length === 0) return false;
  if (points.length <= 2) {
    const sample =
      points.length === 2 ? points[0].clone().add(points[1]).multiplyScalar(0.5) : points[0];
    return pointVisible(sample, camera, group, clipPlanes);
  }
  const samples = Math.min(8, points.length);
  for (let s = 0; s < samples; s += 1) {
    const idx = Math.floor((s * (points.length - 1)) / Math.max(1, samples - 1));
    if (pointVisible(points[idx], camera, group, clipPlanes)) return true;
  }
  return false;
}
