import type { DocumentModel, Ref } from '../core/document/types';
import { type ExpressionInput, angleDeg } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import type { SMLibKernelAdapter } from '../kernel/adapter';
import './draft';
import type {
  DraftAngleMode,
  DraftDirectionMode,
  DraftPartingLineType,
  DraftPlaneSource,
  DraftType,
} from './draft';

type Vec3 = [number, number, number];

function resolvePlaneFrame(
  adapter: SMLibKernelAdapter,
  doc: DocumentModel,
  bodies: BuiltBody[],
  source: DraftPlaneSource | undefined,
  faceRef: Ref | Ref[] | undefined,
): { origin: Vec3; normal: Vec3 } | null {
  if (!source) return null;
  if (source.kind === 'datum') {
    const datum = doc.datums[source.id];
    if (!datum || datum.kind !== 'plane') return null;
    return {
      origin: [datum.origin[0], datum.origin[1], datum.origin[2]],
      normal: [datum.direction[0], datum.direction[1], datum.direction[2]],
    };
  }
  if (source.kind === 'plane') {
    return {
      origin: [source.origin[0], source.origin[1], source.origin[2]],
      normal: [source.normal[0], source.normal[1], source.normal[2]],
    };
  }
  if (source.kind === 'face') {
    const body = bodies.find((b) => b.bodyId === source.body);
    if (!body) return null;
    let faceName = source.name;
    const singleRef = Array.isArray(faceRef) ? faceRef[0] : faceRef;
    if (singleRef && singleRef.kind === 'topo') {
      const resolved = resolveTopoRef(singleRef.name, singleRef.signature, singleRef.policy, body.nameTable);
      if (resolved.status !== 'error' && resolved.entities[0]?.name) {
        faceName = resolved.entities[0].name;
      }
    }
    const frame = adapter.faceFrame(body.shape, faceName);
    if (frame) {
      return { origin: frame.center, normal: frame.normal };
    }
    if (singleRef && singleRef.kind === 'topo' && singleRef.signature.frame.length >= 6) {
      const f = singleRef.signature.frame;
      return {
        origin: [singleRef.signature.centroid[0], singleRef.signature.centroid[1], singleRef.signature.centroid[2]],
        normal: [f[3], f[4], f[5]],
      };
    }
  }
  return null;
}

function resolveRefNames(host: BuiltBody, raw: Ref | Ref[] | undefined, kindLabel: string): string[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const names: string[] = [];
  for (const ref of list) {
    if (ref.kind !== 'topo') continue;
    const result = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
    if (result.status === 'error' || result.entities.length === 0) {
      throw new Error(result.message || `Reference lost: ${kindLabel} '${ref.name}' could not be resolved. Pick again.`);
    }
    for (const entity of result.entities) {
      if (entity.name && !names.includes(entity.name)) names.push(entity.name);
    }
  }
  return names;
}

registerFeatureEvaluator('solid.draft', (adapter, doc, feature, bodies, ctx) => {
  if (!bodies.length) throw new Error('A draft needs a solid before it.');
  const bodyId = typeof feature.params.body === 'string' ? feature.params.body : '';
  const host = bodies.find((body) => body.bodyId === bodyId) ?? (bodies.length === 1 ? bodies[0] : undefined);
  if (!host) throw new Error('Select a solid body to draft.');

  const draftType: DraftType = feature.params.draftType === 'partingLine' ? 'partingLine' : 'fixedPlane';
  const angleMode: DraftAngleMode = feature.params.angleMode === 'absolute' ? 'absolute' : 'relative';
  const direction: DraftDirectionMode =
    feature.params.direction === 'twoSides'
      ? 'twoSides'
      : feature.params.direction === 'symmetric'
        ? 'symmetric'
        : 'oneSide';
  const partingLineType: DraftPartingLineType = feature.params.partingLineType === 'fixed' ? 'fixed' : 'move';
  const tangentChain = feature.params.tangentChain !== false;
  const flipPullDirection = feature.params.flipPullDirection === true;

  const pullFrame = resolvePlaneFrame(
    adapter,
    doc,
    bodies,
    feature.params.pullPlane as DraftPlaneSource | undefined,
    feature.refs.pullFace,
  );
  if (!pullFrame) throw new Error('Select a pull direction plane or face.');

  let neutralOrigin: Vec3 = pullFrame.origin;
  if (draftType === 'partingLine') {
    const partingFrame = resolvePlaneFrame(
      adapter,
      doc,
      bodies,
      feature.params.partingTool as DraftPlaneSource | undefined,
      feature.refs.partingFace,
    );
    if (partingFrame) {
      neutralOrigin = partingFrame.origin;
    }
  }

  const pullDir: Vec3 = flipPullDirection
    ? [-pullFrame.normal[0], -pullFrame.normal[1], -pullFrame.normal[2]]
    : [pullFrame.normal[0], pullFrame.normal[1], pullFrame.normal[2]];

  const angle1 = angleDeg((feature.params.angle as ExpressionInput | undefined) ?? '0 deg', ctx);
  const angle2 =
    direction === 'twoSides'
      ? angleDeg((feature.params.angle2 as ExpressionInput | undefined) ?? (feature.params.angle as ExpressionInput | undefined) ?? '0 deg', ctx)
      : angle1;

  const faceNames = resolveRefNames(host, feature.refs.faces, 'face');
  if (faceNames.length === 0) throw new Error('Select at least one face to draft.');

  const fixedEdgeNames =
    draftType === 'partingLine' && feature.refs.fixedEdges
      ? resolveRefNames(host, feature.refs.fixedEdges, 'edge')
      : [];

  const built = adapter.draftSolid(host.shape, {
    draftType,
    faceNames,
    neutralOrigin,
    pullDirection: pullDir,
    angleDeg: angle1,
    angle2Deg: angle2,
    direction,
    angleMode,
    tangentChain,
    partingLineType,
    fixedEdgeNames,
    featureId: feature.id,
  });

  const next = bodies.slice();
  const index = bodies.indexOf(host);
  next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
  return { kind: 'solid', bodies: next, touched: [host.bodyId] };
});
