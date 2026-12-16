import { evaluateExpression } from '../core/expressions/evaluator';
import { asExprString, type ExpressionInput } from '../core/expressions/parameters';
import { registerFeatureEvaluator } from '../kernel/featureEval';
import { isImportedMeshBodyId } from '../kernel/meshImportEval';
import './scale';

function evalScalar(expr: ExpressionInput | undefined, ctx: Parameters<typeof evaluateExpression>[1]): number {
  const raw = asExprString(expr ?? '1').trim() || '1';
  const qty = evaluateExpression(raw, ctx);
  if (!Number.isFinite(qty.value)) throw new Error(`Invalid scale factor '${raw}'.`);
  return qty.value;
}

registerFeatureEvaluator('solid.scale', (adapter, doc, feature, bodies, ctx) => {
  const rawBodies = Array.isArray(feature.params.bodies)
    ? (feature.params.bodies as unknown[]).filter((b): b is string => typeof b === 'string' && b.length > 0)
    : [];
  if (rawBodies.length > 0 && rawBodies.every((id) => isImportedMeshBodyId(doc, id))) {
    return { kind: 'pass' };
  }
  if (!bodies.length) throw new Error('Scale needs at least one solid body.');
  const allTargetIds = rawBodies.length > 0 ? rawBodies : bodies.length === 1 ? [bodies[0].bodyId] : [];
  const targetIds = allTargetIds.filter((id) => !isImportedMeshBodyId(doc, id));
  if (targetIds.length === 0) return { kind: 'pass' };

  const mode = feature.params.mode === 'nonUniform' ? 'nonUniform' : 'uniform';
  const anchorRaw = feature.params.anchor;
  const customPoint =
    anchorRaw === 'point' &&
    Array.isArray(feature.params.point) &&
    feature.params.point.length === 3 &&
    feature.params.point.every((n) => typeof n === 'number' && Number.isFinite(n))
      ? (feature.params.point as [number, number, number])
      : null;
  const anchor: 'center' | 'origin' | [number, number, number] =
    customPoint ?? (anchorRaw === 'origin' ? 'origin' : 'center');

  let factor: number | [number, number, number];
  if (mode === 'nonUniform') {
    const sx = evalScalar(feature.params.sx as ExpressionInput | undefined, ctx);
    const sy = evalScalar(feature.params.sy as ExpressionInput | undefined, ctx);
    const sz = evalScalar(feature.params.sz as ExpressionInput | undefined, ctx);
    if (!(sx > 1e-4 && sy > 1e-4 && sz > 1e-4)) {
      throw new Error('Scale X, Y, and Z factors must be greater than zero.');
    }
    factor = [sx, sy, sz];
  } else {
    const f = evalScalar(feature.params.factor as ExpressionInput | undefined, ctx);
    if (!(f > 1e-4)) {
      throw new Error('Scale factor must be greater than zero.');
    }
    factor = f;
  }

  const next = bodies.slice();
  const touched: string[] = [];
  for (const bodyId of targetIds) {
    const idx = next.findIndex((b) => b.bodyId === bodyId);
    if (idx < 0) continue;
    const host = next[idx];
    const built = adapter.scaleSolid(host.shape, factor, anchor);
    next[idx] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
    touched.push(host.bodyId);
  }
  if (touched.length === 0) throw new Error('Selected body was not found.');
  return { kind: 'solid', bodies: next, touched };
});
