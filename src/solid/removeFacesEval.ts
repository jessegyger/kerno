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

  const primaryBody =
    typeof feature.params.body === 'string' && feature.params.body
      ? feature.params.body
      : rawFaces[0]?.body || bodies[0].bodyId;

  const idx = bodies.findIndex((b) => b.bodyId === primaryBody);
  const hostIdx = idx >= 0 ? idx : bodies.length === 1 ? 0 : -1;
  if (hostIdx < 0) throw new Error(`Target body '${primaryBody}' was not found.`);

  const host = bodies[hostIdx];
  const faceRefs = rawFaces.map((item) => ({
    faceName: typeof item.faceName === 'string' ? item.faceName : '',
    at: Array.isArray(item.at) && item.at.length === 3 ? item.at : undefined,
  }));

  const built = adapter.removeNamedFaces(host.shape, faceRefs);
  const next = bodies.slice();
  next[hostIdx] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
  return {
    kind: 'solid',
    bodies: next,
    touched: [host.bodyId],
  };
});
