import type { FeatureNode, FeatureStatus } from '../core/document/types';
import { type ExpressionInput, angleDeg } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import {
  computeCircPatternAnglesDeg,
  type CircPatternType,
  type PatternFaceRefSpec,
  type PatternObjectType,
  type PatternOperation,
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

registerFeatureEvaluator('solid.patternCirc', (adapter, doc, feature, bodies, ctx) => {
  const objectType: PatternObjectType = feature.params.type === 'faces' ? 'faces' : 'bodies';
  const operation: PatternOperation = feature.params.operation === 'join' ? 'join' : 'newBody';
  const outputIds = feature.outputs?.bodies ?? [];

  const rawAxis = feature.params.axis as PatternAxisRef | undefined;
  if (!rawAxis) {
    throw new Error('Circular pattern needs an axis.');
  }
  const axis = resolvePatternAxis3d(doc, rawAxis, ctx, 'z');
  const count = evalPatternCount(feature.params.count as string | number | undefined, ctx, 4);
  const patternType: CircPatternType =
    feature.params.patternType === 'partial'
      ? 'partial'
      : feature.params.patternType === 'symmetric'
        ? 'symmetric'
        : 'full';
  const sweepDeg = angleDeg((feature.params.angle as ExpressionInput | undefined) ?? '360 deg', ctx);
  const flip = feature.params.flip === true;

  const anglesDeg = computeCircPatternAnglesDeg(count, patternType, sweepDeg, flip);

  if (objectType === 'faces') {
    const resolvedFaces = resolveFaceGroups(feature, bodies);
    if (resolvedFaces.groups.length === 0) {
      throw new Error('Circular pattern faces needs at least one selected face.');
    }
    const warningStatus: { status?: FeatureStatus; statusMessage?: string } = resolvedFaces.warning
      ? { status: 'warning', statusMessage: resolvedFaces.warning }
      : {};

    const result = adapter.patternCircFaces({
      featureId: feature.id,
      operation,
      faceGroups: resolvedFaces.groups,
      allBodies: bodies.map((b) => ({ id: b.bodyId, shape: b.shape })),
      axis,
      anglesDeg,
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
    throw new Error('Circular pattern needs at least one body.');
  }

  const byId = new Map(bodies.map((b) => [b.bodyId, b]));
  const sources = bodyIds.map((id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`Body '${id}' was not found.`);
    return { id: found.bodyId, shape: found.shape };
  });

  const result = adapter.patternCircBodies({
    featureId: feature.id,
    operation,
    sources,
    allBodies: bodies.map((b) => ({ id: b.bodyId, shape: b.shape })),
    axis,
    anglesDeg,
    outputIds,
  });

  const next: BuiltBody[] = result.bodies.map((b) => ({
    bodyId: b.id,
    shape: b.shape,
    nameTable: b.nameTable,
  }));
  return { kind: 'solid', bodies: next, touched: result.touched };
});
