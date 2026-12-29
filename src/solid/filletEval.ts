import type { FeatureNode, Ref } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import { bodyPrintUpAxis } from '../print/printProfiles';
import type {
  ConcentricWallRef,
  FilletContinuity,
  FilletCornerFlavor,
  FilletType,
  VertexFilletStyle,
  VertexTargetRef,
} from './fillet';

function vertexTargetsOf(feature: FeatureNode): VertexTargetRef[] {
  const raw = feature.params.vertices;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (v): v is VertexTargetRef =>
      !!v &&
      typeof v === 'object' &&
      typeof (v as VertexTargetRef).body === 'string' &&
      Array.isArray((v as VertexTargetRef).point) &&
      (v as VertexTargetRef).point.length === 3,
  );
}

registerFeatureEvaluator('solid.fillet', (adapter, doc, feature, bodies, ctx) => {
  if (!bodies.length) throw new Error('A fillet needs a solid before it.');
  const radius = lengthMm((feature.params.radius as ExpressionInput | undefined) ?? '0', ctx);
  if (radius <= 0) throw new Error('Fillet radius must be greater than zero.');

  const vertices = vertexTargetsOf(feature);
  if (vertices.length > 0) {
    const style: VertexFilletStyle = feature.params.vertexStyle === 'smooth' ? 'smooth' : 'dome';
    const byBody = new Map<string, VertexTargetRef[]>();
    for (const v of vertices) {
      const host = bodies.find((body) => body.bodyId === v.body) ?? (bodies.length === 1 ? bodies[0] : undefined);
      if (!host) throw new Error('Fillet needs the solid that owns the vertex.');
      const list = byBody.get(host.bodyId) ?? [];
      list.push(v);
      byBody.set(host.bodyId, list);
    }
    const next = bodies.slice();
    const touched: string[] = [];
    for (const [bodyId, group] of byBody) {
      const index = next.findIndex((body) => body.bodyId === bodyId);
      if (index < 0) throw new Error('Fillet needs the solid that owns the vertex.');
      const host = next[index]!;
      const built = adapter.filletVertices(
        host.shape,
        radius,
        group.map((v) => ({
          point: v.point,
          cutAxis: v.cutAxis,
          edgeDirs: v.edgeDirs,
          edgeDistances: v.edgeDistances,
        })),
        style,
        feature.id,
      );
      next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
      touched.push(host.bodyId);
    }
    return { kind: 'solid', bodies: next, touched };
  }

  const refs = topoEdgeRefs(feature);
  if (refs.length === 0) throw new Error('Fillet needs an edge.');
  const filletType: FilletType =
    feature.params.filletType === 'twoDistances' ||
    feature.params.filletType === 'chordLength' ||
    feature.params.filletType === 'variable'
      ? feature.params.filletType
      : 'constant';
  const rawDistance2 =
    filletType === 'twoDistances' && feature.params.distance2 !== undefined
      ? lengthMm(feature.params.distance2 as ExpressionInput, ctx)
      : undefined;
  const rawSwappedParam = filletType === 'twoDistances' ? feature.params.swapped : undefined;
  const edgeSwappedFlags: boolean[] = Array.isArray(rawSwappedParam)
    ? refs.map((_, i) => rawSwappedParam[i] === true)
    : rawSwappedParam === true
      ? refs.map(() => true)
      : refs.map(() => false);
  const radiusEnd =
    filletType === 'variable' && feature.params.radiusEnd !== undefined
      ? lengthMm(feature.params.radiusEnd as ExpressionInput, ctx)
      : undefined;
  const continuity: FilletContinuity =
    feature.params.continuity === 'G2' ||
    feature.params.continuity === 'G3' ||
    feature.params.continuity === 'custom' ||
    feature.params.continuity === 'print'
      ? feature.params.continuity
      : 'circular';
  const fullness =
    continuity === 'custom' &&
    typeof feature.params.fullness === 'number' &&
    Number.isFinite(feature.params.fullness)
      ? feature.params.fullness
      : undefined;
  const skew =
    continuity === 'custom' &&
    typeof feature.params.skew === 'number' &&
    Number.isFinite(feature.params.skew) &&
    Math.abs(feature.params.skew) > 1e-3
      ? feature.params.skew
      : undefined;
  const cornerFlavor: FilletCornerFlavor =
    feature.params.cornerFlavor === 'mitre' || feature.params.cornerFlavor === 'setback'
      ? feature.params.cornerFlavor
      : 'patch';
  const concentricWall = feature.params.concentricWall === true;
  const concentricWallRef: ConcentricWallRef =
    feature.params.concentricWallRef === 'inner' ? 'inner' : 'outer';

  const refsByBody = new Map<string, { refs: Extract<Ref, { kind: 'topo' }>[]; swapped: boolean[] }>();
  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i]!;
    const host = bodies.find((body) => body.bodyId === ref.body) ?? (bodies.length === 1 ? bodies[0] : undefined);
    if (!host) throw new Error('Fillet needs the solid that owns the edge.');
    const entry = refsByBody.get(host.bodyId) ?? { refs: [], swapped: [] };
    entry.refs.push(ref);
    entry.swapped.push(edgeSwappedFlags[i] ?? false);
    refsByBody.set(host.bodyId, entry);
  }

  const next = bodies.slice();
  const touched: string[] = [];
  let warning: string | undefined;
  for (const [bodyId, entry] of refsByBody) {
    const index = next.findIndex((body) => body.bodyId === bodyId);
    if (index < 0) throw new Error('Fillet needs the solid that owns the edge.');
    const host = next[index]!;
    const baseOpts = {
      filletType,
      radiusEnd,
      continuity,
      printFlip: feature.params.printFlip === true,
      printUpAxis: bodyPrintUpAxis(doc.bodies[bodyId]),
      printAngle:
        typeof feature.params.printAngle === 'number' && Number.isFinite(feature.params.printAngle)
          ? feature.params.printAngle
          : 45,
      fullness,
      skew,
      cornerFlavor,
      concentricWall,
      concentricWallRef,
      propagate: feature.params.tangentChain !== false,
      exactPreview: feature.params.exactPreview === true,
    };

    const isTwoDist = filletType === 'twoDistances' && rawDistance2 !== undefined && rawDistance2 > 0;
    const resolved = resolveFilletEdges(host, entry.refs, entry.swapped);
    if (resolved.warning) warning = resolved.warning;
    const built = adapter.filletNamedEdges(host.shape, radius, resolved.names, feature.id, {
      ...baseOpts,
      distance2: isTwoDist ? rawDistance2 : undefined,
      swapped: isTwoDist ? resolved.swapped : undefined,
    });
    next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
    touched.push(host.bodyId);
  }
  return {
    kind: 'solid',
    bodies: next,
    touched,
    ...(warning ? { status: 'warning' as const, statusMessage: warning } : {}),
  };
});

function topoEdgeRefs(feature: FeatureNode): Extract<Ref, { kind: 'topo' }>[] {
  const refs = feature.refs.edges;
  const list = Array.isArray(refs) ? refs : refs ? [refs] : [];
  return list.filter((ref): ref is Extract<Ref, { kind: 'topo' }> => ref.kind === 'topo');
}

/**
 * Each stored edge resolves on the input solid. A miss fails this fillet only.
 * The names returned are the edges on this solid, not the names from an earlier rebuild.
 */
export function resolveFilletEdges(
  host: BuiltBody,
  refs: Extract<Ref, { kind: 'topo' }>[],
  rawSwapped?: readonly boolean[],
): { names: string[]; swapped: boolean[]; warning?: string } {
  const names: string[] = [];
  const swapped: boolean[] = [];
  const missing: string[] = [];
  let firstError: string | undefined;
  let warning: string | undefined;
  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i]!;
    const isSwapped = Boolean(rawSwapped?.[i]);
    const result = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
    if (result.status === 'error' || result.entities.length === 0) {
      missing.push(ref.name);
      if (!firstError) {
        firstError =
          result.message || `Reference lost: entity '${ref.name}' could not be resolved after regeneration. Pick again.`;
      }
      continue;
    }
    if (result.status === 'warning' && result.message) warning = result.message;
    for (const entity of result.entities) {
      if (!names.includes(entity.name)) {
        names.push(entity.name);
        swapped.push(isSwapped);
      }
    }
  }
  if (names.length === 0) {
    throw new Error(firstError || 'Fillet needs an edge.');
  }
  if (missing.length > 0) {
    const skipMsg =
      missing.length === 1
        ? '1 edge no longer exists and was skipped.'
        : `${missing.length} edges no longer exist and were skipped.`;
    warning = warning ? `${warning} ${skipMsg}` : skipMsg;
  }
  return { names, swapped, warning };
}
