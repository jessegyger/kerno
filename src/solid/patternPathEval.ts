import type { FeatureNode, FeatureStatus } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import {
  computePathPatternTransforms,
  type PathPatternDirection,
  type PathPatternOrientation,
  type PathPatternSpacing,
  type PatternFaceRefSpec,
  type PatternObjectType,
  type PatternOperation,
} from '../kernel/pattern';
import type { PatternPathRef } from './patternPath';
import { evalPatternCount, type PatternFaceTarget } from './patternShared';

function readBodyIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function resolveFaceGroups(
  feature: FeatureNode,
  bodies: BuiltBody[],
): { groups: { bodyId: string; faces: PatternFaceRefSpec[] }[]; warning?: string } {
  const byBody = new Map<string, PatternFaceRefSpec[]>();
  const addEntry = (bodyId: string, spec: PatternFaceRefSpec) => {
    const list = byBody.get(bodyId) ?? [];
    list.push(spec);
    byBody.set(bodyId, list);
  };

  let warning: string | undefined;
  const storedRefs = feature.refs.faces;
  if (Array.isArray(storedRefs) && storedRefs.length > 0 && storedRefs.every((r) => r.kind === 'topo')) {
    for (const item of storedRefs as TopoRef[]) {
      const host = bodies.find((b) => b.bodyId === item.body);
      if (!host) throw new Error(`Target body '${item.body}' was not found.`);
      const res = resolveTopoRef(item.name, item.signature, item.policy, host.nameTable);
      if (res.status === 'error' || res.entities.length === 0) {
        throw new Error(
          res.message ||
            `Reference lost: face '${item.name}' could not be resolved after regeneration. Pick again.`,
        );
      }
      if (res.status === 'warning' && !warning) {
        warning = res.message || 'Face was split. Best matching piece selected.';
      }
      const entity = res.entities[0];
      addEntry(item.body, { faceName: entity.name, at: entity.signature.centroid });
    }
  } else {
    const rawFaces = Array.isArray(feature.params.faces)
      ? (feature.params.faces as PatternFaceTarget[])
      : [];
    for (const f of rawFaces) {
      if (!f || typeof f !== 'object' || typeof f.body !== 'string' || !f.body) continue;
      addEntry(f.body, {
        faceName: typeof f.faceName === 'string' ? f.faceName : '',
        at: Array.isArray(f.at) && f.at.length === 3 ? f.at : undefined,
      });
    }
  }

  return {
    groups: [...byBody.entries()].map(([bodyId, faces]) => ({ bodyId, faces })),
    ...(warning ? { warning } : {}),
  };
}

registerFeatureEvaluator('solid.patternPath', (adapter, _doc, feature, bodies, ctx) => {
  const patternType: PatternObjectType = feature.params.type === 'faces' ? 'faces' : 'bodies';
  const operation: PatternOperation = feature.params.operation === 'join' ? 'join' : 'newBody';
  const outputIds = feature.outputs?.bodies ?? [];

  const path = feature.params.path as PatternPathRef | undefined;
  if (!path || !Array.isArray(path.points) || path.points.length < 2) {
    throw new Error('Pattern along path requires a valid path.');
  }

  const count = evalPatternCount(feature.params.count as string | number | undefined, ctx, 4);
  const distance = lengthMm((feature.params.distance as ExpressionInput | undefined) ?? '40 mm', ctx);
  const spacingType: PathPatternSpacing =
    feature.params.spacingType === 'spacing' ? 'spacing' : 'extent';
  const directionType: PathPatternDirection =
    feature.params.directionType === 'symmetric' ? 'symmetric' : 'oneSide';
  const orientation: PathPatternOrientation =
    feature.params.orientation === 'pathDirection'
      ? 'pathDirection'
      : feature.params.orientation === 'keepOrientation'
        ? 'keepOrientation'
        : 'identical';
  const rawStart = typeof feature.params.startPoint === 'number' ? feature.params.startPoint : 0;
  const startPoint = Number.isFinite(rawStart) ? Math.max(0, Math.min(1, rawStart)) : 0;
  const flip = Boolean(feature.params.flip);

  // Compute source object center for 'keepOrientation' so copies keep their offset relative to the path frame without rotating.
  let objectCenter: [number, number, number] | undefined;
  if (orientation === 'keepOrientation') {
    if (patternType === 'bodies') {
      const bodyIdsForCenter = readBodyIds(feature.params.bodies);
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      for (const b of bodies) {
        if (!bodyIdsForCenter.includes(b.bodyId)) continue;
        for (const ent of b.nameTable.faces.values()) {
          const bb = ent.signature.bbox;
          if (bb[0] < minX) minX = bb[0];
          if (bb[1] < minY) minY = bb[1];
          if (bb[2] < minZ) minZ = bb[2];
          if (bb[3] > maxX) maxX = bb[3];
          if (bb[4] > maxY) maxY = bb[4];
          if (bb[5] > maxZ) maxZ = bb[5];
        }
      }
      if (Number.isFinite(minX)) {
        objectCenter = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
      }
    } else {
      const rawFaces = Array.isArray(feature.params.faces)
        ? (feature.params.faces as PatternFaceTarget[])
        : [];
      if (rawFaces.length > 0) {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const f of rawFaces) {
          sx += f.at[0];
          sy += f.at[1];
          sz += f.at[2];
        }
        objectCenter = [sx / rawFaces.length, sy / rawFaces.length, sz / rawFaces.length];
      }
    }
  }

  const transforms = computePathPatternTransforms({
    points: path.points,
    closed: Boolean(path.closed),
    count,
    distance,
    spacingType,
    directionType,
    orientation,
    ...(objectCenter ? { objectCenter } : {}),
    startPoint,
    flip,
  });

  if (patternType === 'faces') {
    const resolvedFaces = resolveFaceGroups(feature, bodies);
    if (resolvedFaces.groups.length === 0) {
      throw new Error('Pattern along path faces needs at least one selected face.');
    }
    const warningStatus: { status?: FeatureStatus; statusMessage?: string } = resolvedFaces.warning
      ? { status: 'warning', statusMessage: resolvedFaces.warning }
      : {};

    const result = adapter.patternPathFaces({
      featureId: feature.id,
      operation,
      faceGroups: resolvedFaces.groups,
      allBodies: bodies.map((b) => ({ id: b.bodyId, shape: b.shape })),
      transforms,
      outputIds,
    });

    const next: BuiltBody[] = result.bodies.map((b) => ({
      bodyId: b.id,
      shape: b.shape,
      nameTable: b.nameTable,
    }));
    return { kind: 'solid', bodies: next, touched: result.touched, ...warningStatus };
  }

  const bodyIds = readBodyIds(feature.params.bodies);
  if (bodyIds.length === 0) {
    throw new Error('Pattern along path needs at least one body.');
  }

  const byId = new Map(bodies.map((b) => [b.bodyId, b]));
  const sources = bodyIds.map((id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`Body '${id}' was not found.`);
    return { id: found.bodyId, shape: found.shape };
  });

  const result = adapter.patternPathBodies({
    featureId: feature.id,
    operation,
    sources,
    allBodies: bodies.map((b) => ({ id: b.bodyId, shape: b.shape })),
    transforms,
    outputIds,
  });

  const next: BuiltBody[] = result.bodies.map((b) => ({
    bodyId: b.id,
    shape: b.shape,
    nameTable: b.nameTable,
  }));
  return { kind: 'solid', bodies: next, touched: result.touched };
});
