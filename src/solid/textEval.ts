import * as THREE from 'three';
import { lengthMm, type ExpressionInput } from '../core/expressions/parameters';
import type { TopoRef } from '../core/naming/topoRef';
import type { ShapeHandle } from '../kernel/adapter';
import { registerFeatureEvaluator } from '../kernel/featureEval';
import { classifyTextContours, type SketchText } from '../sketch/text';
import { simplifyTextContours } from '../sketch/textSimplify';
import type { Uv } from '../sketch/snaps';
import {
  buildUnfoldedFaceCharts,
  clipPolyToTriangle2D,
  polyArea2D,
  ringsStayOnSeedChart,
} from './bodySurfaceWrap';
import {
  usesBodySurfaceWrap,
  uvToSurface,
  type SolidWrapMode,
  type SurfaceTextFrame,
  type Vec3,
  type ViewPlaneFrame,
} from './surfaceText';

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function norm(a: Vec3): Vec3 | null {
  const L = Math.hypot(a[0], a[1], a[2]);
  if (L < 1e-12) return null;
  return [a[0] / L, a[1] / L, a[2] / L];
}

function pointInRing2D(pt: Uv, ring: Uv[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    if ((yi > pt[1]) !== (yj > pt[1])) {
      const xInt = ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
      if (pt[0] < xInt) inside = !inside;
    }
  }
  return inside;
}

/** Find a 2D point guaranteed strictly inside `outer` and outside all `holes`. */
function findInteriorPoint2D(outer: Uv[], holes: Uv[][]): Uv {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let su = 0;
  let sv = 0;
  for (const [u, v] of outer) {
    su += u;
    sv += v;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const centroid: Uv = [su / outer.length, sv / outer.length];
  const insideRegion = (p: Uv) => pointInRing2D(p, outer) && holes.every((h) => !pointInRing2D(p, h));
  if (insideRegion(centroid)) return centroid;

  // Scan horizontal rays across the bounding box and pick the widest interior segment midpoint.
  let bestPt: Uv = centroid;
  let bestSpan = -1;
  const rows = [0.5, 0.35, 0.65, 0.2, 0.8, 0.12, 0.88];
  const allRings = [outer, ...holes];
  for (const frac of rows) {
    const y = minV + (maxV - minV) * frac;
    const xs: number[] = [];
    for (const ring of allRings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const y0 = ring[j]![1];
        const y1 = ring[i]![1];
        if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
          const x = ring[j]![0] + ((y - y0) * (ring[i]![0] - ring[j]![0])) / (y1 - y0);
          xs.push(x);
        }
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1]! - xs[k]!;
      const mid: Uv = [(xs[k]! + xs[k + 1]!) * 0.5, y];
      if (span > bestSpan && insideRegion(mid)) {
        bestSpan = span;
        bestPt = mid;
      }
    }
  }
  if (bestSpan > 0) return bestPt;

  const stepU = Math.max(1e-4, (maxU - minU) / 8);
  const stepV = Math.max(1e-4, (maxV - minV) / 8);
  for (let iu = 1; iu < 8; iu += 1) {
    for (let iv = 1; iv < 8; iv += 1) {
      const p: Uv = [minU + stepU * iu, minV + stepV * iv];
      if (insideRegion(p)) return p;
    }
  }
  return centroid;
}

/** Remove micro-edges (< 0.01 mm) and collinear vertices that can fail SMLib Polygon/Wire checks. */
function cleanRingForKernel(ring: Uv[], minStep = 0.01): Uv[] {
  const deduped: Uv[] = [];
  for (const p of ring) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > minStep) {
      deduped.push(p);
    }
  }
  while (
    deduped.length >= 2 &&
    Math.hypot(deduped[0]![0] - deduped[deduped.length - 1]![0], deduped[0]![1] - deduped[deduped.length - 1]![1]) <=
      minStep
  ) {
    deduped.pop();
  }
  if (deduped.length < 3) return deduped;

  const out: Uv[] = [];
  const n = deduped.length;
  for (let i = 0; i < n; i += 1) {
    const a = deduped[(i - 1 + n) % n]!;
    const b = deduped[i]!;
    const c = deduped[(i + 1) % n]!;
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const bcx = c[0] - b[0];
    const bcy = c[1] - b[1];
    const lab = Math.hypot(abx, aby);
    const lbc = Math.hypot(bcx, bcy);
    if (lab < 1e-9 || lbc < 1e-9) continue;
    const cross = Math.abs(abx * bcy - aby * bcx);
    // Drop strictly collinear middle vertices
    if (cross <= 1e-5 * lab * lbc && abx * bcx + aby * bcy > 0) continue;
    out.push(b);
  }
  return out.length >= 3 ? out : deduped;
}

registerFeatureEvaluator('solid.text', (adapter, _doc, feature, bodies, ctx) => {
  const bodyId = String(feature.params.bodyId ?? '');
  const frame = feature.params.frame as SurfaceTextFrame | undefined;
  const text = feature.params.text as SketchText | undefined;
  const rawMode = feature.params.wrapMode;
  const wrapMode: SolidWrapMode =
    rawMode === 'view' || rawMode === 'flat' || rawMode === 'curved' || rawMode === 'plane' ? rawMode : 'flat';
  const viewFrame = feature.params.viewFrame as ViewPlaneFrame | undefined;
  const faceRef = feature.params.face as TopoRef | undefined;
  const faceName = faceRef?.kind === 'topo' ? faceRef.name : undefined;
  const depth = lengthMm((feature.params.depth as ExpressionInput | undefined) ?? '2', ctx);

  if (!frame || !text || !Array.isArray(text.contours) || text.contours.length === 0) {
    throw new Error('Solid text needs a face frame and text contours.');
  }
  if (Math.abs(depth) < 1e-5) {
    throw new Error('Extrude depth must not be zero.');
  }

  const targetIndex = bodies.findIndex((b) => b.bodyId === bodyId);
  if (targetIndex < 0) {
    throw new Error(`Target body '${bodyId}' not found.`);
  }
  if (feature.params.representation === 'mesh') {
    // Mesh-mode solid text bypasses SMLib B-Rep evaluation and is booleaned onto
    // the tessellated solid (and 3D print mesh) via manifold-3d after regen.
    return { kind: 'pass' };
  }
  const target = bodies[targetIndex]!;
  const regions = classifyTextContours(simplifyTextContours(text.contours))
    .map((r) => ({
      uv: cleanRingForKernel(r.uv),
      holes: r.holes.map((h) => cleanRingForKernel(h)).filter((h) => h.length >= 3),
    }))
    .filter((r) => r.uv.length >= 3);
  if (regions.length === 0) {
    throw new Error('Text produced no closed contours to extrude.');
  }

  const isCut = depth < 0;
  let shape = adapter.reorientSphereSeamAway(
    target.shape,
    wrapMode === 'view' && viewFrame ? viewFrame.origin : frame.origin,
  );
  const glyphErrors: string[] = [];

  if (wrapMode === 'view' && viewFrame) {
    // Anamorphic Front View projection: extrude along camera view rays & trim against concentric offset shell
    const box = adapter.bbox(shape);
    const sx = box.max.x - box.min.x;
    const sy = box.max.y - box.min.y;
    const sz = box.max.z - box.min.z;
    const span = Math.max(
      4,
      Math.abs(sx * viewFrame.normal[0]) + Math.abs(sy * viewFrame.normal[1]) + Math.abs(sz * viewFrame.normal[2]),
    );
    const insetSpan = Math.min(span * 0.42, Math.max(4, Math.abs(depth) + span * 0.32));

    let cachedShell: ShapeHandle | undefined;
    let fusedAny = false;
    for (let idx = 0; idx < regions.length; idx += 1) {
      const region = regions[idx]!;
      try {
        const res = adapter.projectViewTextRegionOnBody(
          shape,
          viewFrame,
          region,
          depth,
          insetSpan,
          { featureId: feature.id, planeTag: 'text' },
          cachedShell,
        );
        shape = res.shape;
        cachedShell = res.shellBound;
        fusedAny = true;
      } catch (err) {
        try {
          const range = isCut
            ? { start: depth, end: insetSpan, both: false }
            : { start: -insetSpan, end: depth, both: false };
          const tool = adapter.extrudeProfiles(
            { origin: viewFrame.origin, x: viewFrame.uDir, normal: viewFrame.normal },
            [region],
            range,
            { featureId: feature.id, planeTag: 'text' },
          );
          shape = isCut ? adapter.cut(shape, tool) : adapter.fuse(shape, tool);
          fusedAny = true;
        } catch (err2) {
          glyphErrors.push(err2 instanceof Error ? err2.message : err instanceof Error ? err.message : String(err2));
        }
      }
    }
    if (!fusedAny && glyphErrors.length > 0) {
      throw new Error(glyphErrors[0]!);
    }
  } else if (wrapMode === 'plane' || frame.kind === 'plane') {
    const range = isCut
      ? { start: depth, end: 0.25, both: false }
      : { start: -0.25, end: depth, both: false };

    const textAnchorUv: Uv = [
      (text.bbox.min[0] + text.bbox.max[0]) * 0.5,
      (text.bbox.min[1] + text.bbox.max[1]) * 0.5,
    ];
    const charts =
      usesBodySurfaceWrap(frame, wrapMode) && frame.kind === 'plane' && frame.bodyMesh
        ? buildUnfoldedFaceCharts(frame.bodyMesh, frame.origin, frame.uDir, frame.vDir, frame.normal, textAnchorUv)
        : null;
    const allRings = regions.flatMap((r) => [r.uv, ...r.holes]);
    const seedWasRerooted = Boolean(
      charts &&
        charts[0] &&
        frame.kind === 'plane' &&
        charts[0].normal[0] * frame.normal[0] +
          charts[0].normal[1] * frame.normal[1] +
          charts[0].normal[2] * frame.normal[2] <
          0.999,
    );
    const multiFaceWrap = Boolean(
      charts && charts.length > 1 && (seedWasRerooted || !ringsStayOnSeedChart(charts, allRings)),
    );

    if (multiFaceWrap && charts) {
      const glyphTris: [Uv, Uv, Uv][] = [];
      for (const region of regions) {
        const outerV2 = region.uv.map(([u, v]) => new THREE.Vector2(u, v));
        const holesV2 = region.holes.map((hole) => hole.map(([u, v]) => new THREE.Vector2(u, v)));
        const faces = THREE.ShapeUtils.triangulateShape(outerV2, holesV2);
        const allPts: Uv[] = [...region.uv, ...region.holes.flat()];
        for (const [a, b, c] of faces) {
          glyphTris.push([allPts[a]!, allPts[b]!, allPts[c]!]);
        }
      }
      let fusedAny = false;
      for (const chart of charts) {
        const clippedPolys: { uv: Uv[]; holes: Uv[][] }[] = [];
        for (const gTri of glyphTris) {
          for (const fTri of chart.triangles2D) {
            const clipped = clipPolyToTriangle2D(gTri, fTri);
            if (clipped.length >= 3 && Math.abs(polyArea2D(clipped)) > 1e-4) {
              const cleaned = cleanRingForKernel(clipped);
              if (cleaned.length >= 3) clippedPolys.push({ uv: cleaned, holes: [] });
            }
          }
        }
        for (const poly of clippedPolys) {
          try {
            const tool = adapter.extrudeProfiles(
              { origin: chart.worldOriginAtUv0, x: chart.uDir, normal: chart.normal },
              [poly],
              range,
              { featureId: feature.id, planeTag: 'text' },
            );
            shape = isCut ? adapter.cut(shape, tool) : adapter.fuse(shape, tool);
            fusedAny = true;
          } catch (err) {
            glyphErrors.push(err instanceof Error ? err.message : String(err));
          }
        }
      }
      if (!fusedAny && glyphErrors.length > 0) {
        throw new Error(glyphErrors[0]!);
      }
    } else {
      const planeNormal: Vec3 =
        frame.kind === 'plane' || frame.kind === 'mesh' ? frame.normal : uvToSurface(frame, 0, 0).normal;
      try {
        const tool = adapter.extrudeProfiles(
          { origin: frame.origin, x: frame.uDir, normal: planeNormal },
          regions,
          range,
          { featureId: feature.id, planeTag: 'text' },
        );
        shape = isCut ? adapter.cut(shape, tool) : adapter.fuse(shape, tool);
      } catch {
        let fusedAny = false;
        for (let idx = 0; idx < regions.length; idx += 1) {
          const region = regions[idx]!;
          try {
            const tool = adapter.extrudeProfiles(
              { origin: frame.origin, x: frame.uDir, normal: planeNormal },
              [region],
              range,
              { featureId: feature.id, planeTag: 'text' },
            );
            shape = isCut ? adapter.cut(shape, tool) : adapter.fuse(shape, tool);
            fusedAny = true;
          } catch (err) {
            glyphErrors.push(err instanceof Error ? err.message : String(err));
          }
        }
        if (!fusedAny && glyphErrors.length > 0) {
          throw new Error(glyphErrors[0]!);
        }
      }
    }
  } else {
    // Curved surface (cylinder, sphere, mesh):
    // In 'curved' mode, wrap contours onto the B-Rep face, split it, and thicken along surface normals
    // so every stroke curves with the surface and has a concentric curved top.
    // Falls back cleanly to per-glyph tangent extrusion (and always uses tangent extrusion in 'flat' mode).
    let fusedAny = false;
    let fallbackIndices = regions.map((_, idx) => idx);

    if (wrapMode === 'curved') {
      const items = regions.map((region) => {
        const sampleUv = findInteriorPoint2D(region.uv, region.holes);
        const sampleWorld = uvToSurface(frame, sampleUv[0], sampleUv[1]).point;
        return { region, sampleWorld };
      });
      const wrapped = adapter.wrapTextRegionsOnFace(
        shape,
        { faceName, at: frame.origin, preferCurved: true },
        frame,
        items,
        depth,
      );
      shape = wrapped.shape;
      if (wrapped.failedIndices.length < regions.length) fusedAny = true;
      fallbackIndices = wrapped.failedIndices;
    }

    for (const idx of fallbackIndices) {
      const region = regions[idx]!;

      let minU = Infinity;
      let maxU = -Infinity;
      let minV = Infinity;
      let maxV = -Infinity;
      for (const [u, v] of region.uv) {
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      const cu = (minU + maxU) * 0.5;
      const cv = (minV + maxV) * 0.5;
      const halfSpan = Math.max(maxU - minU, maxV - minV) * 0.5;
      const sagitta =
        frame.kind === 'cylinder' || frame.kind === 'sphere'
          ? Math.min(
              frame.radius * 0.85,
              Math.max(
                0.4,
                frame.radius - Math.sqrt(Math.max(0, frame.radius * frame.radius - halfSpan * halfSpan)) + 0.35,
              ),
            )
          : Math.max(0.45, Math.min(3, halfSpan * 0.3));

      const at = uvToSurface(frame, cu, cv);
      const ahead = uvToSurface(frame, cu + 0.1, cv);
      const xRaw = sub(ahead.point, at.point);
      const xOrtho = sub(xRaw, scale(at.normal, dot(xRaw, at.normal)));
      const xAxis = norm(xOrtho) ?? frame.uDir;
      const localRegion = {
        uv: region.uv.map(([u, v]) => [u - cu, v - cv] as Uv),
        holes: region.holes.map((h) => h.map(([u, v]) => [u - cu, v - cv] as Uv)),
      };

      const attempt = (nudge: number) => {
        const range = isCut
          ? { start: depth, end: sagitta + nudge, both: false }
          : { start: -(sagitta + nudge), end: depth, both: false };
        const tool = adapter.extrudeProfiles(
          { origin: at.point, x: xAxis, normal: at.normal },
          [localRegion],
          range,
          { featureId: feature.id, planeTag: 'text' },
        );
        return isCut ? adapter.cut(shape, tool) : adapter.fuse(shape, tool);
      };

      try {
        shape = attempt(0);
        fusedAny = true;
      } catch (err) {
        try {
          shape = attempt(0.05 + (idx % 5) * 0.002);
          fusedAny = true;
        } catch (err2) {
          glyphErrors.push(err2 instanceof Error ? err2.message : err instanceof Error ? err.message : String(err2));
        }
      }
    }

    if (!fusedAny && glyphErrors.length > 0) {
      throw new Error(glyphErrors[0]!);
    }
  }

  const next = bodies.slice();
  next[targetIndex] = {
    bodyId: target.bodyId,
    shape,
    nameTable: adapter.index(shape),
  };
  return {
    kind: 'solid',
    bodies: next,
    touched: [target.bodyId],
    ...(glyphErrors.length > 0
      ? {
          status: 'warning' as const,
          statusMessage: `${glyphErrors.length} glyph(s) could not be extruded: ${glyphErrors[0]}`,
        }
      : {}),
  };
});
