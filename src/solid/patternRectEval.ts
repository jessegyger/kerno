import type { FeatureNode, FeatureStatus } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import {
  computeRectPatternTranslations,
  defaultOrthogonalDir,
  type PatternFaceRefSpec,
  type PatternObjectType,
  type PatternOperation,
  type RectPatternDirection,
  type RectPatternSpacing,
} from '../kernel/pattern';
import {
  evalPatternCount,
  resolvePatternAxis3d,
  type PatternAxisRef,
  type PatternFaceTarget,
} from './patternShared';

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

registerFeatureEvaluator('solid.patternRect', (adapter, doc, feature, bodies, ctx) => {
  const patternType: PatternObjectType = feature.params.type === 'faces' ? 'faces' : 'bodies';
  const operation: PatternOperation = feature.params.operation === 'join' ? 'join' : 'newBody';
  const outputIds = feature.outputs?.bodies ?? [];

  const axis1 = resolvePatternAxis3d(doc, feature.params.axis1 as PatternAxisRef | undefined, ctx, 'x');
  const rawAxis2 = feature.params.axis2 as PatternAxisRef | undefined;
  const dir2 = rawAxis2
    ? resolvePatternAxis3d(doc, rawAxis2, ctx, 'y').direction
    : defaultOrthogonalDir(axis1.direction);

  const count1 = evalPatternCount(feature.params.count1 as string | number | undefined, ctx, 3);
  const count2 = evalPatternCount(feature.params.count2 as string | number | undefined, ctx, 1);
  const distance1 = lengthMm((feature.params.distance1 as ExpressionInput | undefined) ?? '30 mm', ctx);
  const distance2 = lengthMm((feature.params.distance2 as ExpressionInput | undefined) ?? '30 mm', ctx);
  const spacingType1: RectPatternSpacing =
    feature.params.spacingType1 === 'extent' ? 'extent' : 'spacing';
  const spacingType2: RectPatternSpacing =
    feature.params.spacingType2 === 'extent' ? 'extent' : 'spacing';
  const directionType1: RectPatternDirection =
    feature.params.directionType1 === 'symmetric' ? 'symmetric' : 'oneSide';
  const directionType2: RectPatternDirection =
    feature.params.directionType2 === 'symmetric' ? 'symmetric' : 'oneSide';

  const translations = computeRectPatternTranslations({
    dir1: axis1.direction,
    count1,
    distance1,
    spacingType1,
    directionType1,
    dir2,
    count2,
    distance2,
    spacingType2,
    directionType2,
  });

  if (patternType === 'faces') {
    const resolvedFaces = resolveFaceGroups(feature, bodies);
    if (resolvedFaces.groups.length === 0) {
      throw new Error('Rectangular pattern faces needs at least one selected face.');
    }
    const warningStatus: { status?: FeatureStatus; statusMessage?: string } = resolvedFaces.warning
      ? { status: 'warning', statusMessage: resolvedFaces.warning }
      : {};

    const result = adapter.patternRectFaces({
      featureId: feature.id,
      operation,
      faceGroups: resolvedFaces.groups,
      allBodies: bodies.map((b) => ({ id: b.bodyId, shape: b.shape })),
      translations,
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
    throw new Error('Rectangular pattern needs at least one body.');
  }

  const byId = new Map(bodies.map((b) => [b.bodyId, b]));
  const sources = bodyIds.map((id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`Body '${id}' was not found.`);
    return { id: found.bodyId, shape: found.shape };
  });

  const result = adapter.patternRectBodies({
    featureId: feature.id,
    operation,
    sources,
    allBodies: bodies.map((b) => ({ id: b.bodyId, shape: b.shape })),
    translations,
    outputIds,
  });

  const next: BuiltBody[] = result.bodies.map((b) => ({
    bodyId: b.id,
    shape: b.shape,
    nameTable: b.nameTable,
  }));
  return { kind: 'solid', bodies: next, touched: result.touched };
});
