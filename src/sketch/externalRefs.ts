import * as THREE from 'three';
import type { DocumentModel, GeomSignature } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import { toExpression } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { completeTopoRef, type TopoRef } from '../core/naming/topoRef';
import type { SMLibKernelAdapter, TessellatedSolid } from '../kernel/adapter';
import type { BuiltBody } from '../kernel/featureEval';
import { frameVectors, fromPlaneUv, toPlaneUv } from '../viewport/planes';
import type { ExternalSketchRef, SketchConstraint, SketchEntity } from './constraints';
import {
  lineUv,
  readSketch,
  SketchParams,
  solveSketchParams,
  type SketchRecord,
} from './model';
import { coplanarPlacement, type PlaneId, type SketchPlacement } from './placement';
import { sketchShownAtPlayhead } from './visibility';

const PLANE_TOL_MM = 0.15;
const SNAP_MATCH_TOL_MM = 0.05;

export function unpackEdgePoints(raw: Float32Array): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i + 2 < raw.length; i += 3) {
    out.push([raw[i], raw[i + 1], raw[i + 2]]);
  }
  return out;
}

export function fitCircle2d(
  pts: readonly [number, number][],
): { center: [number, number]; radius: number } | null {
  if (pts.length < 3) return null;
  const p1 = pts[0];
  const p2 = pts[Math.floor(pts.length / 3)];
  const p3 = pts[Math.floor((pts.length * 2) / 3)];
  const ax = p1[0], ay = p1[1];
  const bx = p2[0], by = p2[1];
  const cx = p3[0], cy = p3[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-8) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  if (!(r > 1e-4) || !Number.isFinite(r)) return null;
  for (const p of pts) {
    if (Math.abs(Math.hypot(p[0] - ux, p[1] - uy) - r) > 0.25) return null;
  }
  return { center: [ux, uy], radius: r };
}

function uvFromWorld(
  world: readonly [number, number, number],
  plane: PlaneId,
  placement: SketchPlacement | null | undefined,
): [number, number] {
  return toPlaneUv(new THREE.Vector3(world[0], world[1], world[2]), plane, placement);
}

/** Look up the persistent TopoRef of a solid edge matching optional edgeInfo or 3D polyline points. */
export function topoRefForSolidEdge(
  doc: DocumentModel,
  solids: readonly TessellatedSolid[],
  pts: readonly [number, number, number][],
  edgeInfo?: { bodyId: string; edgeName: string },
): TopoRef | null {
  if (edgeInfo) {
    const solid = solids.find((s) => s.bodyId === edgeInfo.bodyId);
    const named = solid?.nameTable?.edges.get(edgeInfo.edgeName);
    if (solid && named) {
      return {
        kind: 'topo',
        body: solid.bodyId,
        name: named.name,
        signature: named.signature,
        policy: 'best',
      };
    }
  }
  if (pts.length < 2) return null;
  const pFirst = pts[0];
  const pLast = pts[pts.length - 1];
  const pMid = pts[Math.floor(pts.length / 2)];
  let bestScore = Infinity;
  let bestRef: TopoRef | null = null;
  for (const solid of solids) {
    if (doc.bodies[solid.bodyId]?.visible === false) continue;
    for (const edge of solid.edges) {
      const edgePts = unpackEdgePoints(edge.points);
      if (edgePts.length < 2) continue;
      const eFirst = edgePts[0];
      const eLast = edgePts[edgePts.length - 1];
      const eMid = edgePts[Math.floor(edgePts.length / 2)];
      const dMid = Math.hypot(eMid[0] - pMid[0], eMid[1] - pMid[1], eMid[2] - pMid[2]);
      if (dMid > 0.5) continue;
      const dDirect =
        Math.hypot(eFirst[0] - pFirst[0], eFirst[1] - pFirst[1], eFirst[2] - pFirst[2]) +
        Math.hypot(eLast[0] - pLast[0], eLast[1] - pLast[1], eLast[2] - pLast[2]);
      const dFlipped =
        Math.hypot(eFirst[0] - pLast[0], eFirst[1] - pLast[1], eFirst[2] - pLast[2]) +
        Math.hypot(eLast[0] - pFirst[0], eLast[1] - pFirst[1], eLast[2] - pFirst[2]);
      const score = dMid + Math.min(dDirect, dFlipped);
      if (score < 0.75 && score < bestScore) {
        const named = solid.nameTable?.edges.get(edge.edgeName);
        if (!named) continue;
        bestScore = score;
        bestRef = {
          kind: 'topo',
          body: solid.bodyId,
          name: named.name,
          signature: named.signature,
          policy: 'best',
        };
      }
    }
  }
  return bestRef;
}

/**
 * Search earlier coplanar sketches and solid body edges for an external snap target matching `uv`,
 * returning a live ExternalSketchRef so edits to upstream features propagate downstream.
 */
export function findExternalSnapRef(
  doc: DocumentModel,
  solids: readonly TessellatedSolid[],
  currentSketch: SketchRecord | null,
  plane: PlaneId,
  placement: SketchPlacement | null | undefined,
  uv: [number, number],
  snapKind: string | null,
  ctx: EvalContext = { variables: {} },
): ExternalSketchRef | null {
  if (snapKind !== 'center' && snapKind !== 'endpoint' && snapKind !== 'midpoint') {
    return null;
  }

  const currentIdx = currentSketch
    ? doc.features.findIndex((f) => f.id === currentSketch.id)
    : doc.features.length;

  // 1. Earlier coplanar visible sketches
  for (let i = 0; i < (currentIdx >= 0 ? currentIdx : doc.features.length); i += 1) {
    const feat = doc.features[i];
    if (!feat || feat.type !== 'sketch' || feat.suppressed) continue;
    if (!sketchShownAtPlayhead(doc, i)) continue;
    const sk = readSketch(feat);
    if (!sk || sk.plane !== plane || !coplanarPlacement(sk.placement, placement)) continue;

    if (snapKind === 'center' || snapKind === 'endpoint') {
      for (const circle of sk.circles) {
        const cId = `${circle.id}_c`;
        const cUv: [number, number] =
          sk.solved[cId]?.length >= 2 ? [sk.solved[cId][0], sk.solved[cId][1]] : circle.center;
        if (Math.hypot(uv[0] - cUv[0], uv[1] - cUv[1]) <= SNAP_MATCH_TOL_MM) {
          return { kind: 'sketchEntity', sketchId: sk.id, entityId: cId, part: 'center' };
        }
      }
      for (const ent of Object.values(sk.entities)) {
        if (ent.kind !== 'point' || ent.virtual) continue;
        const pUv: [number, number] =
          sk.solved[ent.id]?.length >= 2 ? [sk.solved[ent.id][0], sk.solved[ent.id][1]] : [ent.x, ent.y];
        if (Math.hypot(uv[0] - pUv[0], uv[1] - pUv[1]) <= SNAP_MATCH_TOL_MM) {
          return { kind: 'sketchEntity', sketchId: sk.id, entityId: ent.id };
        }
      }
    }
    if (snapKind === 'midpoint') {
      for (const line of sk.lines) {
        try {
          const ends = lineUv(line, ctx);
          const p1 = sk.solved[`${line.id}_p1`]?.length >= 2 ? [sk.solved[`${line.id}_p1`][0], sk.solved[`${line.id}_p1`][1]] : ends.start;
          const p2 = sk.solved[`${line.id}_p2`]?.length >= 2 ? [sk.solved[`${line.id}_p2`][0], sk.solved[`${line.id}_p2`][1]] : ends.end;
          const mid: [number, number] = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];
          if (Math.hypot(uv[0] - mid[0], uv[1] - mid[1]) <= SNAP_MATCH_TOL_MM) {
            return { kind: 'sketchEntity', sketchId: sk.id, entityId: line.id, part: 'mid' };
          }
        } catch {}
      }
    }
  }

  // 2. Solid body edges (prefer edges coplanar with the sketch plane, then projected ones)
  const frame = frameVectors(plane, placement);
  let bestCandidate: { distPlane: number; distUv: number; ref: ExternalSketchRef } | null = null;

  for (const solid of solids) {
    if (doc.bodies[solid.bodyId]?.visible === false) continue;
    for (const edge of solid.edges) {
      const edgePts = unpackEdgePoints(edge.points);
      if (edgePts.length < 2) continue;
      const named = solid.nameTable?.edges.get(edge.edgeName);
      if (!named) continue;

      let maxPlaneDist = 0;
      for (const pt of edgePts) {
        const d = Math.abs(
          (pt[0] - frame.origin.x) * frame.normal.x +
            (pt[1] - frame.origin.y) * frame.normal.y +
            (pt[2] - frame.origin.z) * frame.normal.z,
        );
        if (d > maxPlaneDist) maxPlaneDist = d;
      }
      const onPlaneBucket = maxPlaneBucket(maxPlaneDist);

      const consider = (
        distUv: number,
        part: 'center' | 'start' | 'end' | 'mid',
      ) => {
        if (distUv > SNAP_MATCH_TOL_MM) return;
        if (
          !bestCandidate ||
          (onPlaneBucket === 0 && bestCandidate.distPlane > 0) ||
          (onPlaneBucket === bestCandidate.distPlane && distUv < bestCandidate.distUv)
        ) {
          bestCandidate = {
            distPlane: onPlaneBucket,
            distUv,
            ref: {
              kind: 'topoEdge',
              topo: {
                kind: 'topo',
                body: solid.bodyId,
                name: named.name,
                signature: named.signature,
                policy: 'best',
              },
              part,
            },
          };
        }
      };

      if (
        (snapKind === 'center' || snapKind === 'endpoint') &&
        named.signature.geomType === 'circle' &&
        edgePts.length >= 3
      ) {
        const uvPts = edgePts.map((p) => uvFromWorld(p, plane, placement));
        const fitted = fitCircle2d(uvPts);
        if (fitted) {
          consider(Math.hypot(uv[0] - fitted.center[0], uv[1] - fitted.center[1]), 'center');
        }
      }

      if (snapKind === 'endpoint') {
        const uvStart = uvFromWorld(edgePts[0], plane, placement);
        const uvEnd = uvFromWorld(edgePts[edgePts.length - 1], plane, placement);
        consider(Math.hypot(uv[0] - uvStart[0], uv[1] - uvStart[1]), 'start');
        consider(Math.hypot(uv[0] - uvEnd[0], uv[1] - uvEnd[1]), 'end');
      }

      if (snapKind === 'midpoint') {
        const midW = edgePts[Math.floor(edgePts.length / 2)];
        const uvMid = uvFromWorld(midW, plane, placement);
        consider(Math.hypot(uv[0] - uvMid[0], uv[1] - uvMid[1]), 'mid');
      }
    }
  }

  return bestCandidate ? (bestCandidate as { ref: ExternalSketchRef }).ref : null;
}

function maxPlaneBucket(maxPlaneDist: number): number {
  return maxPlaneDist <= PLANE_TOL_MM ? 0 : maxPlaneDist;
}

function getSketchEntityUv(
  doc: DocumentModel,
  sketchId: string,
  entityId: string,
  part: 'center' | 'p1' | 'p2' | 'mid' | undefined,
  targetPlane: PlaneId,
  targetPlacement: SketchPlacement | null | undefined,
  ctx: EvalContext,
): [number, number] | null {
  const feat = doc.features.find((f) => f.id === sketchId);
  if (!feat || feat.type !== 'sketch') return null;
  const src = readSketch(feat);
  if (!src) return null;

  let srcUv: [number, number] | null = null;
  if (part === 'mid') {
    const line = src.lines.find((l) => l.id === entityId);
    if (line) {
      try {
        const ends = lineUv(line, ctx);
        const p1 = src.solved[`${line.id}_p1`]?.length >= 2 ? [src.solved[`${line.id}_p1`][0], src.solved[`${line.id}_p1`][1]] : ends.start;
        const p2 = src.solved[`${line.id}_p2`]?.length >= 2 ? [src.solved[`${line.id}_p2`][0], src.solved[`${line.id}_p2`][1]] : ends.end;
        srcUv = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];
      } catch {}
    }
  }
  if (!srcUv) {
    const s = src.solved[entityId];
    if (s && s.length >= 2) {
      srcUv = [s[0], s[1]];
    } else {
      const ent = src.entities[entityId];
      if (ent?.kind === 'point') srcUv = [ent.x, ent.y];
    }
  }
  if (!srcUv) return null;
  if (src.plane === targetPlane && coplanarPlacement(src.placement, targetPlacement)) {
    return srcUv;
  }
  const world = fromPlaneUv(srcUv, src.plane, src.placement);
  return toPlaneUv(world, targetPlane, targetPlacement);
}

/**
 * Resolve any constraints carrying `sense.externalRef` against upstream `doc` sketches and
 * `bodies` from kernel evaluation, returning updated SketchParams ready for `solveSketchParams`.
 */
export function resolveSketchExternalRefsInDoc(
  params: SketchParams,
  doc: DocumentModel,
  bodies: readonly BuiltBody[],
  adapter: SMLibKernelAdapter | null,
  ctx: EvalContext,
): { params: SketchParams; changed: boolean } {
  const constraints = params.constraints;
  if (!constraints) return { params, changed: false };
  const hasExternal = Object.values(constraints).some((c) => Boolean(c.sense?.externalRef));
  if (!hasExternal) return { params, changed: false };

  let changed = false;
  const plane = params.plane;
  const placement = params.placement ?? null;

  const nextConstraints: Record<string, SketchConstraint> = { ...constraints };
  const nextEntities: Record<string, SketchEntity> = params.entities ? { ...params.entities } : {};
  const nextSolved: Record<string, number[]> = params.solved ? { ...params.solved } : {};
  const nextLines = params.lines.slice();
  let nextCircles = (params.circles ?? []).slice();
  const nextArcs = (params.arcs ?? []).slice();

  const updatePoint = (
    ptId: string,
    nextUv: [number, number],
    fixedCoords: Record<string, [number, number] | number>,
  ) => {
    const prevFixed = fixedCoords[ptId];
    const prevArr = Array.isArray(prevFixed)
      ? prevFixed
      : nextSolved[ptId]?.length >= 2
        ? [nextSolved[ptId][0], nextSolved[ptId][1]]
        : null;
    if (!prevArr || Math.hypot(nextUv[0] - prevArr[0], nextUv[1] - prevArr[1]) > 1e-6) {
      changed = true;
    }
    fixedCoords[ptId] = [nextUv[0], nextUv[1]];
    nextSolved[ptId] = [nextUv[0], nextUv[1]];
    const ent = nextEntities[ptId];
    if (ent?.kind === 'point') {
      nextEntities[ptId] = { ...ent, x: nextUv[0], y: nextUv[1] };
    }
  };

  for (const [cid, con] of Object.entries(constraints)) {
    const ext = con.sense?.externalRef;
    if (!ext) continue;
    const fixedCoords: Record<string, [number, number] | number> = {
      ...(con.sense?.fixedCoords ?? {}),
    };

    if (ext.kind === 'sketchEntity') {
      const targetPtId = con.refs[0];
      if (!targetPtId) continue;
      const nextUv = getSketchEntityUv(
        doc,
        ext.sketchId,
        ext.entityId,
        ext.part,
        plane,
        placement,
        ctx,
      );
      if (!nextUv) continue;
      updatePoint(targetPtId, nextUv, fixedCoords);
      nextCircles = nextCircles.map((cir) =>
        `${cir.id}_c` === targetPtId ? { ...cir, center: [nextUv[0], nextUv[1]] } : cir,
      );
      nextConstraints[cid] = {
        ...con,
        sense: { ...con.sense, fixedCoords },
      };
      continue;
    }

    if (ext.kind === 'topoEdge' && adapter && bodies.length > 0) {
      const topo = completeTopoRef({
        kind: 'topo',
        body: ext.topo.body,
        name: ext.topo.name,
        signature: ext.topo.signature as GeomSignature | undefined,
        policy: ext.topo.policy,
      });
      const orderedBodies = [
        ...bodies.filter((b) => b.bodyId === topo.body),
        ...bodies.filter((b) => b.bodyId !== topo.body),
      ];
      let resolvedGeom: ReturnType<SMLibKernelAdapter['resolveEdgeGeometry']> = null;
      for (const body of orderedBodies) {
        const res = resolveTopoRef(
          topo.name,
          topo.signature,
          topo.policy,
          body.nameTable,
        );
        if (res.status === 'error' || res.entities.length === 0) continue;
        const geom = adapter.resolveEdgeGeometry(
          body.shape,
          res.entities[0].name,
          res.entities[0].signature.centroid,
        );
        if (geom) {
          resolvedGeom = geom;
          break;
        }
      }
      if (!resolvedGeom) continue;

      if (ext.part === 'center' || ext.part === 'start' || ext.part === 'end' || ext.part === 'mid') {
        const targetPtId = con.refs[0];
        if (!targetPtId) continue;
        let nextUv: [number, number] | null = null;
        if (ext.part === 'center') {
          if (resolvedGeom.center) {
            nextUv = uvFromWorld(resolvedGeom.center, plane, placement);
          } else if (resolvedGeom.points.length >= 3) {
            const fitted = fitCircle2d(
              resolvedGeom.points.map((p) => uvFromWorld(p, plane, placement)),
            );
            if (fitted) nextUv = fitted.center;
          }
        } else if (ext.part === 'mid') {
          nextUv = uvFromWorld(resolvedGeom.mid, plane, placement);
        } else {
          const uvS = uvFromWorld(resolvedGeom.start, plane, placement);
          const uvE = uvFromWorld(resolvedGeom.end, plane, placement);
          const prev = Array.isArray(fixedCoords[targetPtId])
            ? (fixedCoords[targetPtId] as [number, number])
            : null;
          if (prev) {
            const dS = Math.hypot(uvS[0] - prev[0], uvS[1] - prev[1]);
            const dE = Math.hypot(uvE[0] - prev[0], uvE[1] - prev[1]);
            nextUv = dS <= dE ? uvS : uvE;
          } else {
            nextUv = ext.part === 'start' ? uvS : uvE;
          }
        }
        if (!nextUv) continue;
        updatePoint(targetPtId, nextUv, fixedCoords);
        nextCircles = nextCircles.map((cir) =>
          `${cir.id}_c` === targetPtId ? { ...cir, center: [nextUv[0], nextUv[1]] } : cir,
        );
        nextConstraints[cid] = {
          ...con,
          sense: { ...con.sense, fixedCoords },
        };
        continue;
      }

      if (ext.part === 'whole') {
        const refId = con.refs[0];
        if (!refId) continue;
        const lineIdx = nextLines.findIndex((l) => l.id === refId);
        if (lineIdx >= 0) {
          const uvA = uvFromWorld(resolvedGeom.start, plane, placement);
          const uvB = uvFromWorld(resolvedGeom.end, plane, placement);
          const prev1 = fixedCoords[`${refId}_p1`];
          const prev2 = fixedCoords[`${refId}_p2`];
          let a = uvA;
          let b = uvB;
          if (Array.isArray(prev1) && Array.isArray(prev2)) {
            const same =
              Math.hypot(uvA[0] - prev1[0], uvA[1] - prev1[1]) +
              Math.hypot(uvB[0] - prev2[0], uvB[1] - prev2[1]);
            const swap =
              Math.hypot(uvB[0] - prev1[0], uvB[1] - prev1[1]) +
              Math.hypot(uvA[0] - prev2[0], uvA[1] - prev2[1]);
            if (swap < same) {
              a = uvB;
              b = uvA;
            }
          }
          updatePoint(`${refId}_p1`, a, fixedCoords);
          updatePoint(`${refId}_p2`, b, fixedCoords);
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
          nextLines[lineIdx] = {
            ...nextLines[lineIdx],
            start: a,
            length: toExpression(len, 'length'),
            angle: toExpression(deg, 'angle'),
          };
          nextConstraints[cid] = { ...con, sense: { ...con.sense, fixedCoords } };
          continue;
        }

        const cirIdx = nextCircles.findIndex((c) => c.id === refId);
        if (cirIdx >= 0) {
          let cUv: [number, number] | null = resolvedGeom.center
            ? uvFromWorld(resolvedGeom.center, plane, placement)
            : null;
          let r = resolvedGeom.radius;
          if ((!cUv || r === undefined) && resolvedGeom.points.length >= 3) {
            const fitted = fitCircle2d(
              resolvedGeom.points.map((p) => uvFromWorld(p, plane, placement)),
            );
            if (fitted) {
              cUv = fitted.center;
              r = fitted.radius;
            }
          }
          if (cUv && r !== undefined && r > 1e-4) {
            updatePoint(`${refId}_c`, cUv, fixedCoords);
            const prevR = typeof fixedCoords[refId] === 'number' ? fixedCoords[refId] : undefined;
            if (prevR === undefined || Math.abs(r - prevR) > 1e-6) changed = true;
            fixedCoords[refId] = r;
            nextSolved[refId] = [cUv[0], cUv[1], r];
            nextCircles[cirIdx] = {
              ...nextCircles[cirIdx],
              center: [cUv[0], cUv[1]],
              radius: toExpression(r, 'length'),
            };
            nextConstraints[cid] = { ...con, sense: { ...con.sense, fixedCoords } };
          }
          continue;
        }

        const arcIdx = nextArcs.findIndex((a) => a.id === refId);
        if (arcIdx >= 0) {
          const uvS = uvFromWorld(resolvedGeom.start, plane, placement);
          const uvE = uvFromWorld(resolvedGeom.end, plane, placement);
          const uvM = uvFromWorld(resolvedGeom.mid, plane, placement);
          let cUv: [number, number] | null = resolvedGeom.center
            ? uvFromWorld(resolvedGeom.center, plane, placement)
            : null;
          if (!cUv && resolvedGeom.points.length >= 3) {
            const fitted = fitCircle2d(
              resolvedGeom.points.map((p) => uvFromWorld(p, plane, placement)),
            );
            if (fitted) cUv = fitted.center;
          }
          if (cUv) {
            const prev1 = fixedCoords[`${refId}_p1`];
            let sUv = uvS;
            let eUv = uvE;
            if (Array.isArray(prev1)) {
              const dDirect = Math.hypot(uvS[0] - prev1[0], uvS[1] - prev1[1]);
              const dSwap = Math.hypot(uvE[0] - prev1[0], uvE[1] - prev1[1]);
              if (dSwap < dDirect) {
                sUv = uvE;
                eUv = uvS;
              }
            }
            updatePoint(`${refId}_p1`, sUv, fixedCoords);
            updatePoint(`${refId}_p2`, eUv, fixedCoords);
            updatePoint(`${refId}_c`, cUv, fixedCoords);
            nextArcs[arcIdx] = { ...nextArcs[arcIdx], start: sUv, end: eUv, mid: uvM };
            nextConstraints[cid] = { ...con, sense: { ...con.sense, fixedCoords } };
          }
        }
      }
    }
  }

  if (!changed) return { params, changed: false };
  return {
    params: {
      ...params,
      lines: nextLines,
      circles: nextCircles,
      arcs: nextArcs,
      entities: nextEntities,
      constraints: nextConstraints,
      solved: nextSolved,
    },
    changed: true,
  };
}

/**
 * Synchronously propagate sketch-to-sketch `externalRef` links forward through `doc`
 * when an earlier sketch changes (pure document edits that do not need kernel solids).
 */
export function propagateSketchEntityLinks(
  doc: DocumentModel,
  changedSketchId: string,
  ctx: EvalContext,
): DocumentModel {
  const startIdx = doc.features.findIndex((f) => f.id === changedSketchId);
  if (startIdx < 0) return doc;
  const dirtyIds = new Set<string>([changedSketchId]);
  let nextDoc = doc;
  let updatedAny = false;

  for (let i = startIdx + 1; i < nextDoc.features.length; i += 1) {
    const feat = nextDoc.features[i];
    if (!feat || feat.type !== 'sketch') continue;
    const rawParams = feat.params as unknown as SketchParams | undefined;
    if (!rawParams?.constraints) continue;
    const refsDirty = Object.values(rawParams.constraints).some(
      (c) =>
        c.sense?.externalRef?.kind === 'sketchEntity' &&
        dirtyIds.has(c.sense.externalRef.sketchId),
    );
    if (!refsDirty) continue;

    const resolved = resolveSketchExternalRefsInDoc(rawParams, nextDoc, [], null, ctx);
    if (!resolved.changed) continue;
    const { params: solvedParams, result } = solveSketchParams(resolved.params, ctx);
    if (!updatedAny) {
      nextDoc = { ...nextDoc, features: nextDoc.features.slice() };
      updatedAny = true;
    }
    nextDoc.features[i] = {
      ...feat,
      params: { ...feat.params, ...solvedParams },
      status: result.status === 'conflict' ? 'warning' : 'ok',
      statusMessage:
        result.status === 'conflict'
          ? `Conflicting constraints: ${result.conflicting.join(', ')}`
          : undefined,
    };
    dirtyIds.add(feat.id);
  }

  return nextDoc;
}
