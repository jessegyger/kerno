import type { Ref } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator } from '../kernel/featureEval';
import {
  THREAD_MAX_TURNS,
  defaultThreadFit,
  defaultThreadProfile,
  threadDepthMm,
  threadSizeSpec,
  type ThreadFit,
  type ThreadHand,
  type ThreadProfile,
  type ThreadSeries,
  type ThreadSide,
} from './threadPresets';
import './thread';

registerFeatureEvaluator('solid.thread', (adapter, _doc, feature, bodies, ctx) => {
  if (!bodies.length) throw new Error('A thread needs a solid before it.');

  const series = feature.params.series as ThreadSeries;
  const sizeId = typeof feature.params.size === 'string' ? feature.params.size : '';
  const catalog = threadSizeSpec(series, sizeId);
  const pitchOverride =
    typeof feature.params.pitch === 'number' && feature.params.pitch > 0
      ? feature.params.pitch
      : null;
  const pitch = pitchOverride ?? catalog?.pitch;
  if (!(pitch && pitch > 0)) throw new Error('Thread needs a known size or a pitch.');

  const side = (feature.params.side as ThreadSide | undefined) ?? 'external';
  const hand = (feature.params.hand as ThreadHand | undefined) ?? 'right';
  const fit = (feature.params.fit as ThreadFit | undefined) ?? defaultThreadFit(series);
  const profile =
    (feature.params.profile as ThreadProfile | undefined) ?? defaultThreadProfile(series);
  const modeled = feature.params.modeled === true;
  const fullLength = feature.params.fullLength !== false;

  if (!modeled) {
    return {
      kind: 'pass',
      status: 'ok',
      statusMessage: 'Deferred thread — helical geometry realized on export / print.',
    };
  }

  const faceRef = faceOf(feature.refs.face);
  if (!faceRef) throw new Error('Thread needs a cylindrical face.');

  const bodyId =
    typeof feature.params.body === 'string' && feature.params.body
      ? feature.params.body
      : faceRef.body;
  const hostIndex = bodies.findIndex((body) => body.bodyId === bodyId);
  const host = hostIndex >= 0 ? bodies[hostIndex] : bodies.length === 1 ? bodies[0] : null;
  if (!host) throw new Error('Thread host body was not found.');

  const resolved = resolveTopoRef(faceRef.name, faceRef.signature, faceRef.policy, host.nameTable);
  if (resolved.status === 'error' || resolved.entities.length === 0) {
    throw new Error(resolved.message || `Thread face '${faceRef.name}' could not be resolved.`);
  }
  const faceName = resolved.entities[0].name || faceRef.name;
  const cyl = adapter.cylinderFaceInfo(host.shape, faceName, faceRef.signature.centroid);
  if (!cyl) {
    throw new Error('Thread needs a cylindrical face. Pick a cylinder or hole wall.');
  }

  const faceHeight = cyl.tMax - cyl.tMin;
  const offsetMm =
    feature.params.offset != null ? lengthMm(feature.params.offset as ExpressionInput, ctx) : 0;
  let lengthMmValue = fullLength
    ? Math.max(0, faceHeight - Math.max(0, offsetMm))
    : lengthMm((feature.params.length as ExpressionInput | undefined) ?? `${faceHeight}mm`, ctx);
  if (!(lengthMmValue > 1e-4)) throw new Error('Thread length must be greater than zero.');
  if (lengthMmValue > faceHeight + 1e-3) lengthMmValue = faceHeight;

  const turns = lengthMmValue / pitch;
  if (turns > THREAD_MAX_TURNS) {
    throw new Error(
      `Modeled thread would need ${turns.toFixed(1)} turns (max ${THREAD_MAX_TURNS}). Shorten the thread, increase pitch, or leave Modeled off and realize on export.`,
    );
  }

  const majorR = catalog ? catalog.majorDiameter / 2 : cyl.radius;
  // Prefer the live face radius so the helix sits on the selected cylinder.
  const faceR = cyl.radius;
  const depth = threadDepthMm(pitch, profile, fit);
  // Helix on the face; profile cuts into material (external −radial, internal +radial).
  const helixRadius = Math.max(faceR, depth * 1.1);

  // Soft check: catalog major should be near the face for external; for internal the face is a hole.
  if (catalog && side === 'external' && Math.abs(faceR - majorR) > majorR * 0.35 + 0.5) {
    // Warning path: still cut, but report mismatch.
  }

  const tStart = cyl.tMin + Math.max(0, offsetMm);
  const tool = adapter.createThreadTool(feature.id, cyl.origin, cyl.dir, {
    helixRadius,
    pitch,
    height: lengthMmValue,
    depth,
    profile,
    hand,
    side,
    tStart,
  });

  const before = adapter.volume(host.shape);
  const cut = adapter.cut(host.shape, tool.shape);
  const after = adapter.volume(cut);
  if (!(before - after > 1e-4)) {
    throw new Error(
      'Thread cut missed the solid. Check side (internal/external), face, and size vs the cylinder diameter.',
    );
  }

  const next = bodies.slice();
  const at = next.findIndex((body) => body.bodyId === host.bodyId);
  next[at] = {
    bodyId: host.bodyId,
    shape: cut,
    nameTable: adapter.index(cut),
  };

  const warning =
    resolved.status === 'warning'
      ? {
          status: 'warning' as const,
          statusMessage: resolved.message || 'Thread face was split; using best match.',
        }
      : catalog && side === 'external' && Math.abs(faceR - majorR) > majorR * 0.35 + 0.5
        ? {
            status: 'warning' as const,
            statusMessage: `Cylinder radius ${faceR.toFixed(2)} mm is far from ${sizeId} major ${majorR.toFixed(2)} mm.`,
          }
        : {};

  return { kind: 'solid', bodies: next, touched: [host.bodyId], ...warning };
});

function faceOf(raw: Ref | Ref[] | undefined): Extract<Ref, { kind: 'topo' }> | null {
  const item = Array.isArray(raw) ? raw[0] : raw;
  if (!item || item.kind !== 'topo') return null;
  return item;
}
