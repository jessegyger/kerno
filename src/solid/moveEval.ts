import { type ExpressionInput, angleDeg, lengthMm } from '../core/expressions/parameters';
import { registerFeatureEvaluator } from '../kernel/featureEval';
import { isImportedMeshBodyId } from '../kernel/meshImportEval';

interface MoveFaceRefParam {
  body: string;
  faceName?: string;
  at?: [number, number, number];
}

registerFeatureEvaluator('solid.move', (adapter, doc, feature, bodies, ctx) => {
  const rawBodiesCheck = Array.isArray(feature.params.bodies)
    ? feature.params.bodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
    : [];
  const primaryBodyCheck = typeof feature.params.body === 'string' && feature.params.body ? feature.params.body : '';
  const requestedIds = rawBodiesCheck.length > 0 ? rawBodiesCheck : primaryBodyCheck ? [primaryBodyCheck] : [];
  if (
    feature.params.target !== 'faces' &&
    requestedIds.length > 0 &&
    requestedIds.every((id) => isImportedMeshBodyId(doc, id))
  ) {
    return { kind: 'pass' };
  }
  if (!bodies.length) throw new Error('Move needs a solid body before it.');

  const tx = lengthMm((feature.params.tx as ExpressionInput | undefined) ?? '0 mm', ctx);
  const ty = lengthMm((feature.params.ty as ExpressionInput | undefined) ?? '0 mm', ctx);
  const tz = lengthMm((feature.params.tz as ExpressionInput | undefined) ?? '0 mm', ctx);
  const rxDeg = angleDeg((feature.params.rx as ExpressionInput | undefined) ?? '0 deg', ctx);
  const ryDeg = angleDeg((feature.params.ry as ExpressionInput | undefined) ?? '0 deg', ctx);
  const rzDeg = angleDeg((feature.params.rz as ExpressionInput | undefined) ?? '0 deg', ctx);

  const rawPivot = feature.params.pivot;
  const pivot: [number, number, number] =
    Array.isArray(rawPivot) && rawPivot.length === 3 && rawPivot.every((v) => typeof v === 'number' && Number.isFinite(v))
      ? [rawPivot[0], rawPivot[1], rawPivot[2]]
      : [0, 0, 0];

  if (feature.params.target === 'faces') {
    const rawFaces = Array.isArray(feature.params.faces) ? (feature.params.faces as MoveFaceRefParam[]) : [];
    if (rawFaces.length === 0) throw new Error('Move faces needs at least one selected face.');
    const byBody = new Map<string, { faceName?: string; at?: [number, number, number] }[]>();
    for (const item of rawFaces) {
      if (!item || typeof item !== 'object') continue;
      const bId = typeof item.body === 'string' && item.body ? item.body : (typeof feature.params.body === 'string' ? feature.params.body : bodies[0].bodyId);
      const list = byBody.get(bId) ?? [];
      list.push({
        faceName: typeof item.faceName === 'string' ? item.faceName : '',
        at: Array.isArray(item.at) && item.at.length === 3 ? item.at : undefined,
      });
      byBody.set(bId, list);
    }

    const next = bodies.slice();
    const touched: string[] = [];
    for (const [bId, faceRefs] of byBody) {
      const idx = next.findIndex((b) => b.bodyId === bId);
      const hostIdx = idx >= 0 ? idx : bodies.length === 1 ? 0 : -1;
      if (hostIdx < 0) throw new Error(`Target body '${bId}' was not found.`);
      const host = next[hostIdx];
      const built = adapter.moveNamedFaces(host.shape, faceRefs, { tx, ty, tz, rxDeg, ryDeg, rzDeg, pivot });
      next[hostIdx] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
      touched.push(host.bodyId);
    }
    return { kind: 'solid', bodies: next, touched };
  }

  const rawBodies = Array.isArray(feature.params.bodies)
    ? feature.params.bodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
    : [];
  const primaryBody = typeof feature.params.body === 'string' && feature.params.body ? feature.params.body : '';
  const allTargetIds = rawBodies.length > 0 ? rawBodies : primaryBody ? [primaryBody] : [bodies[0].bodyId];
  const targetIds = allTargetIds.filter((id) => !isImportedMeshBodyId(doc, id));
  if (targetIds.length === 0) return { kind: 'pass' };

  const hosts = targetIds.map((id) => {
    const found = bodies.find((b) => b.bodyId === id) ?? (bodies.length === 1 && targetIds.length === 1 ? bodies[0] : undefined);
    if (!found) throw new Error(`Target body '${id}' was not found.`);
    return found;
  });

  const isCopy = feature.params.copy === true;
  const fastIndex = hosts.length >= 16;
  const next = bodies.slice();
  const touched: string[] = [];

  if (isCopy) {
    const rawCopyBodies = Array.isArray(feature.params.copyBodies)
      ? feature.params.copyBodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
      : [];
    const fallbackOut = feature.outputs?.bodies ?? [];
    const singleCopy =
      typeof feature.params.copyBody === 'string' && feature.params.copyBody
        ? feature.params.copyBody
        : fallbackOut[0] || `body_${feature.id}`;

    hosts.forEach((host, i) => {
      const outId = rawCopyBodies[i] ?? fallbackOut[i] ?? (i === 0 ? singleCopy : `body_${feature.id}_${i}`);
      const built = adapter.transformBody(host.shape, {
        tx,
        ty,
        tz,
        rxDeg,
        ryDeg,
        rzDeg,
        pivot,
        copy: true,
        fastIndex,
        sourceNameTable: host.nameTable,
      });
      const entry = { bodyId: outId, shape: built.shape, nameTable: built.nameTable };
      const existingIdx = next.findIndex((b) => b.bodyId === outId);
      if (existingIdx >= 0) next[existingIdx] = entry;
      else next.push(entry);
      touched.push(outId);
    });
    return { kind: 'solid', bodies: next, touched };
  }

  for (const host of hosts) {
    const built = adapter.transformBody(host.shape, {
      tx,
      ty,
      tz,
      rxDeg,
      ryDeg,
      rzDeg,
      pivot,
      copy: false,
      fastIndex,
      sourceNameTable: host.nameTable,
    });
    const index = next.findIndex((b) => b.bodyId === host.bodyId);
    if (index >= 0) {
      next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
      touched.push(host.bodyId);
    }
  }
  return { kind: 'solid', bodies: next, touched };
});
