import type { DocumentModel } from '../core/document/types';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import type { TessellatedSolid } from '../kernel/adapter';
import { arcPolygonFromSolved, fitArc } from '../sketch/arc';
import { ORIGIN_POINT_ID } from '../sketch/constraints';
import { sketchById, type SketchRecord } from '../sketch/model';
import { sampleSplinePoints } from '../sketch/spline';
import { frameVectors, fromPlaneUv } from '../viewport/planes';
import { analyzeSolidEdge, analyzeSolidFace, type MeasureEntity, type Vec3 } from './measureMath';

function ptUv(
  pointId: string,
  sketch: SketchRecord,
): [number, number] | null {
  if (pointId === ORIGIN_POINT_ID) return [0, 0];
  const s = sketch.solved[pointId];
  if (s && s.length >= 2) return [s[0], s[1]];
  const ent = sketch.entities[pointId];
  if (ent?.kind === 'point') return [ent.x, ent.y];
  return null;
}

function toWorld3(uv: [number, number], sketch: SketchRecord): Vec3 {
  const v = fromPlaneUv(uv, sketch.plane, sketch.placement);
  return [v.x, v.y, v.z];
}

export function resolveSketchPointToMeasure(
  doc: DocumentModel,
  sketchId: string,
  pointId: string,
): MeasureEntity | null {
  const sketch = sketchById(doc, sketchId);
  if (!sketch) return null;
  const uv = ptUv(pointId, sketch);
  if (!uv) return null;
  const point = toWorld3(uv, sketch);
  const feat = doc.features.find((f) => f.id === sketchId);
  const prefix = feat?.name ? `${feat.name} · ` : '';
  return {
    kind: 'point',
    id: `skpt:${sketchId}:${pointId}`,
    label: pointId === ORIGIN_POINT_ID ? 'Origin' : `${prefix}Point`,
    source: pointId === ORIGIN_POINT_ID ? 'origin' : 'sketch',
    point,
    sketchId,
    pointId,
  };
}

export function resolveSketchCurveToMeasure(
  doc: DocumentModel,
  sketchId: string,
  lineId: string,
): MeasureEntity | null {
  const sketch = sketchById(doc, sketchId);
  if (!sketch) return null;
  const ctx = parameterContext(doc);
  const feat = doc.features.find((f) => f.id === sketchId);
  const prefix = feat?.name ? `${feat.name} · ` : '';
  const frame = frameVectors(sketch.plane, sketch.placement);
  const normal: Vec3 = [frame.normal.x, frame.normal.y, frame.normal.z];

  const ent = sketch.entities[lineId];
  if (ent?.kind === 'line') {
    const u1 = ptUv(ent.p1, sketch);
    const u2 = ptUv(ent.p2, sketch);
    if (!u1 || !u2) return null;
    const a = toWorld3(u1, sketch);
    const b = toWorld3(u2, sketch);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    return {
      kind: 'line',
      id: `sk:${sketchId}:${lineId}`,
      label: `${prefix}Line`,
      source: 'sketch',
      a,
      b,
      length,
      construction: ent.construction,
      sketchId,
      lineId,
    };
  }

  if (ent?.kind === 'circle') {
    const cu = ptUv(ent.center, sketch);
    const legacy = sketch.circles.find((c) => c.id === lineId);
    const r =
      sketch.solved[lineId]?.[2] ??
      (legacy
        ? (() => {
            try {
              return lengthMm(legacy.radius, ctx);
            } catch {
              return ent.radius;
            }
          })()
        : ent.radius);
    if (!cu || !(r > 0)) return null;
    const center = toWorld3(cu, sketch);
    return {
      kind: 'circle',
      id: `sk:${sketchId}:${lineId}`,
      label: `${prefix}Circle`,
      source: 'sketch',
      center,
      radius: r,
      normal,
      isArc: false,
      arcLength: 2 * Math.PI * r,
      construction: ent.construction,
      sketchId,
      lineId,
    };
  }

  if (ent?.kind === 'arc') {
    const cu = ptUv(ent.center, sketch);
    const p1u = ptUv(ent.p1, sketch);
    const p2u = ptUv(ent.p2, sketch);
    const arcSolved = sketch.solved[lineId];
    const r = arcSolved?.[2] ?? ent.radius;
    if (!cu || !p1u || !p2u || !(r > 0)) return null;
    const center = toWorld3(cu, sketch);
    const start = toWorld3(p1u, sketch);
    const end = toWorld3(p2u, sketch);
    let midUv: [number, number] | null = null;
    if (arcSolved && arcSolved.length >= 6) {
      const poly = arcPolygonFromSolved(arcSolved, 16);
      if (poly && poly.length > 0) midUv = poly[Math.floor(poly.length / 2)];
    } else {
      const legacy = sketch.arcs.find((a) => a.id === lineId);
      if (legacy) {
        const fitted = fitArc(legacy.start, legacy.end, legacy.mid);
        if (fitted) midUv = legacy.mid;
      }
    }
    const a1 = Math.atan2(p1u[1] - cu[1], p1u[0] - cu[0]);
    const a2 = Math.atan2(p2u[1] - cu[1], p2u[0] - cu[0]);
    let sweep = ent.ccw ? a2 - a1 : a1 - a2;
    while (sweep < 0) sweep += Math.PI * 2;
    while (sweep > Math.PI * 2) sweep -= Math.PI * 2;
    if (!midUv) {
      const midAng = ent.ccw ? a1 + sweep * 0.5 : a1 - sweep * 0.5;
      midUv = [cu[0] + Math.cos(midAng) * r, cu[1] + Math.sin(midAng) * r];
    }
    const mid = toWorld3(midUv, sketch);
    const sweepDeg = (sweep * 180) / Math.PI;
    return {
      kind: 'circle',
      id: `sk:${sketchId}:${lineId}`,
      label: `${prefix}Arc`,
      source: 'sketch',
      center,
      radius: r,
      normal,
      isArc: true,
      start,
      end,
      mid,
      sweepDeg,
      arcLength: r * sweep,
      construction: ent.construction,
      sketchId,
      lineId,
    };
  }

  if (ent?.kind === 'spline') {
    const ctrlPts: [number, number][] = [];
    for (const pid of ent.ptIds) {
      const u = ptUv(pid, sketch);
      if (u) ctrlPts.push(u);
    }
    if (ctrlPts.length >= 2) {
      const sampledUv = sampleSplinePoints(ctrlPts, Boolean(ent.closed), 24);
      const pts = sampledUv.map((uv) => toWorld3(uv, sketch));
      let length = 0;
      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i];
        const b = pts[i + 1];
        length += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      }
      return {
        kind: 'curve',
        id: `sk:${sketchId}:${lineId}`,
        label: `${prefix}Spline`,
        source: 'sketch',
        points: pts,
        length,
        sketchId,
        lineId,
      };
    }
  }

  // Fallback to legacy collections if entity entry isn't in `entities`
  const line = sketch.lines.find((l) => l.id === lineId);
  if (line) {
    const a = toWorld3(line.start, sketch);
    let len = 0;
    let ang = 0;
    try {
      len = lengthMm(line.length, ctx);
    } catch {}
    try {
      ang = Number(line.angle);
    } catch {}
    const rad = (ang * Math.PI) / 180;
    const b = toWorld3([line.start[0] + Math.cos(rad) * len, line.start[1] + Math.sin(rad) * len], sketch);
    return {
      kind: 'line',
      id: `sk:${sketchId}:${lineId}`,
      label: `${prefix}Line`,
      source: 'sketch',
      a,
      b,
      length: Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
      construction: line.construction,
      sketchId,
      lineId,
    };
  }

  return null;
}

export function resolveSolidEdgeToMeasure(
  doc: DocumentModel,
  solids: TessellatedSolid[],
  bodyId: string,
  edgeName: string,
): MeasureEntity | null {
  const solid = solids.find((s) => s.bodyId === bodyId);
  if (!solid) return null;
  const edge = solid.edges.find((e) => e.edgeName === edgeName);
  if (!edge) return null;
  const sig = solid.nameTable.edges.get(edgeName)?.signature;
  const bodyLabel = doc.bodies[bodyId]?.name;
  return analyzeSolidEdge(bodyId, edge, sig, bodyLabel);
}

export function resolveSolidFaceToMeasure(
  doc: DocumentModel,
  solids: TessellatedSolid[],
  bodyId: string,
  faceName: string,
  pickToken: string | undefined,
  hitOrigin: Vec3,
  hitNormal: Vec3,
): MeasureEntity | null {
  const solid = solids.find((s) => s.bodyId === bodyId);
  if (!solid) return null;
  const faceIndex = solid.faces.findIndex((f) =>
    pickToken && f.pickToken ? f.pickToken === pickToken : f.faceName === faceName,
  );
  if (faceIndex < 0) return null;
  const bodyLabel = doc.bodies[bodyId]?.name;
  return analyzeSolidFace(bodyId, faceIndex, solid.faces, hitOrigin, hitNormal, bodyLabel);
}
