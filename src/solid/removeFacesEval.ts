import { registerFeatureEvaluator } from '../kernel/featureEval';

interface RemoveFaceRefParam {
  body?: string;
  faceName?: string;
  at?: [number, number, number];
}

registerFeatureEvaluator('solid.removeFaces', (adapter, _doc, feature, bodies) => {
  if (!bodies.length) throw new Error('Delete hole needs a solid body before it.');
  const rawFaces = Array.isArray(feature.params.faces) ? (feature.params.faces as RemoveFaceRefParam[]) : [];
  if (rawFaces.length === 0) throw new Error('Delete hole needs at least one face.');

  const fallbackBody =
    typeof feature.params.body === 'string' && feature.params.body
      ? feature.params.body
      : rawFaces[0]?.body || bodies[0].bodyId;

  const byBody = new Map<string, { faceName: string; at?: [number, number, number] }[]>();
  for (const item of rawFaces) {
    if (!item || typeof item !== 'object') continue;
    const bId = typeof item.body === 'string' && item.body ? item.body : fallbackBody;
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
    const host = next[hostIdx]!;
    const built = adapter.removeNamedFaces(host.shape, faceRefs);
    next[hostIdx] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
    touched.push(host.bodyId);
  }
  return {
    kind: 'solid',
    bodies: next,
    touched,
  };
});

registerFeatureEvaluator('solid.healFaces', (adapter, _doc, feature, bodies) => {
  if (!bodies.length) throw new Error('Heal faces needs a solid body before it.');
  const rawFaces = Array.isArray(feature.params.faces) ? (feature.params.faces as RemoveFaceRefParam[]) : [];
  const bodyId =
    typeof feature.params.body === 'string' && feature.params.body
      ? feature.params.body
      : rawFaces[0]?.body || bodies[0].bodyId;

  const next = bodies.slice();
  const idx = next.findIndex((b) => b.bodyId === bodyId);
  const hostIdx = idx >= 0 ? idx : bodies.length === 1 ? 0 : -1;
  if (hostIdx < 0) throw new Error(`Target body '${bodyId}' was not found.`);

  const faceRefs = rawFaces
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      faceName: typeof item.faceName === 'string' ? item.faceName : '',
      at: Array.isArray(item.at) && item.at.length === 3 ? item.at : undefined,
    }));

  const host = next[hostIdx]!;
  const built = adapter.healCoplanarFaces(host.shape, faceRefs);
  next[hostIdx] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
  return {
    kind: 'solid',
    bodies: next,
    touched: [host.bodyId],
  };
});
