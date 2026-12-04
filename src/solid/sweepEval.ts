import type { DocumentModel, FeatureNode } from '../core/document/types';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import type { PipePathSpec } from './pipe';
import type { PrimitiveOperation } from './sphere';
import { resolveSweepProfileFrame, type SweepProfileSpec } from './sweep';
import './sweep';

registerFeatureEvaluator('solid.sweep', (adapter, doc: DocumentModel, feature: FeatureNode, bodies: BuiltBody[]) => {
  const profile = feature.params.profile as SweepProfileSpec | undefined;
  const path = feature.params.path as PipePathSpec | undefined;
  if (!profile || !Array.isArray(profile.uv) || profile.uv.length < 3) {
    throw new Error('Sweep requires a closed profile.');
  }
  if (!path || !Array.isArray(path.segments) || path.segments.length === 0) {
    throw new Error('Sweep requires a path.');
  }

  const rawDist = Number(feature.params.distance ?? 1);
  const distance = Number.isFinite(rawDist) ? Math.max(0.01, Math.min(1, rawDist)) : 1;
  const rawTwist = Number(feature.params.twist ?? 0);
  const twistDeg = Number.isFinite(rawTwist) ? rawTwist : 0;
  const rawTaper = Number(feature.params.taperAngle ?? 0);
  const taperDeg = Number.isFinite(rawTaper) ? Math.max(-60, Math.min(60, rawTaper)) : 0;
  const operation = (feature.params.operation as PrimitiveOperation | undefined) ?? 'new_body';
  const profileFrame = resolveSweepProfileFrame(doc, profile);

  const built = adapter.createSweep(
    feature.id,
    profile.uv,
    profile.holes ?? [],
    path.segments,
    distance,
    twistDeg,
    taperDeg,
    profileFrame,
  );
  const sweepTool = built.shape;

  const requested =
    typeof feature.params.body === 'string' && feature.params.body
      ? feature.params.body
      : profile.bodyId ?? path.bodyId ?? '';
  const hostIndex = bodies.findIndex((b) => b.bodyId === requested);
  const next = bodies.slice();
  const touched: string[] = [];

  const cutWithFallback = (target: BuiltBody['shape'], tool: BuiltBody['shape']): BuiltBody['shape'] => {
    try {
      return adapter.cut(target, tool);
    } catch {
      try {
        return adapter.cutFlush(target, tool);
      } catch {
        for (const dz of [0.02, -0.02]) {
          try {
            const shifted = adapter.transformBody(tool, {
              tx: 0,
              ty: 0,
              tz: dz,
              rxDeg: 0,
              ryDeg: 0,
              rzDeg: 0,
              pivot: [0, 0, 0],
            }).shape;
            return adapter.cut(target, shifted);
          } catch {
            // try next offset
          }
        }
        return adapter.cut(target, tool);
      }
    }
  };

  if (operation === 'cut') {
    if (hostIndex >= 0) {
      const cut = cutWithFallback(next[hostIndex].shape, sweepTool);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: cut,
        nameTable: adapter.index(cut),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId] };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, sweepTool)) continue;
      const cut = cutWithFallback(next[i].shape, sweepTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: cut,
        nameTable: adapter.index(cut),
      };
      touched.push(next[i].bodyId);
    }
    if (touched.length === 0) {
      throw new Error('Sweep cut did not intersect any body.');
    }
    return { kind: 'solid', bodies: next, touched };
  }

  if (operation === 'intersect') {
    if (hostIndex >= 0) {
      const common = adapter.intersect(next[hostIndex].shape, sweepTool);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: common,
        nameTable: adapter.index(common),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId] };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, sweepTool)) continue;
      const common = adapter.intersect(next[i].shape, sweepTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: common,
        nameTable: adapter.index(common),
      };
      touched.push(next[i].bodyId);
    }
    if (touched.length === 0) {
      throw new Error('Sweep intersect did not overlap any body.');
    }
    return { kind: 'solid', bodies: next, touched };
  }

  if (operation === 'join') {
    if (hostIndex >= 0) {
      const joined = adapter.joinTouching(next[hostIndex].shape, sweepTool);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: joined,
        nameTable: adapter.index(joined),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId] };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, sweepTool)) continue;
      const joined = adapter.joinTouching(next[i].shape, sweepTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: joined,
        nameTable: adapter.index(joined),
      };
      return { kind: 'solid', bodies: next, touched: [next[i].bodyId] };
    }
  }

  const bodyId = requested && operation !== 'new_body' ? requested : `body_${feature.id}`;
  const added = next.filter((body) => body.bodyId !== bodyId);
  added.push({
    bodyId,
    shape: sweepTool,
    nameTable: built.nameTable,
  });
  return { kind: 'solid', bodies: added, touched: [bodyId] };
});
