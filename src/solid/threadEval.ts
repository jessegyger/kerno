import type { Ref } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator } from '../kernel/featureEval';
import {
  THREAD_MAX_TURNS,
  autoPrintPitchMm,
  defaultThreadFit,
  defaultThreadProfile,
  effectiveRadialClearanceMm,
  threadSizeSpec,
  threadToothGeometry,
  type ThreadFit,
  type ThreadHand,
  type ThreadProfile,
  type ThreadSeries,
  type ThreadSide,
} from './threadPresets';
import './thread';

function resolveSpan(
  tMin: number,
  tMax: number,
  fullLength: boolean,
  flipEnd: boolean,
  offsetMm: number,
  requestedLengthMm: number | null,
): { tStart: number; tEnd: number } {
  const height = tMax - tMin;
  const off = Math.max(0, Math.min(height, offsetMm));
  const avail = Math.max(0, height - off);
  const len = fullLength
    ? avail
    : Math.max(0, Math.min(avail, requestedLengthMm ?? avail));
  if (flipEnd) {
    const tEnd = tMax - off;
    const tStart = Math.max(tMin, tEnd - len);
    return { tStart, tEnd };
  }
  const tStart = tMin + off;
  const tEnd = Math.min(tMax, tStart + len);
  return { tStart, tEnd };
}

type CylInfo = {
  origin: [number, number, number];
  dir: [number, number, number];
  radius: number;
  tMin: number;
  tMax: number;
  isInternal: boolean;
};

function areCoaxialOverlapping(a: CylInfo, b: CylInfo): boolean {
  const dot = a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] + a.dir[2] * b.dir[2];
  if (Math.abs(dot) < 0.995) return false;
  const dx = b.origin[0] - a.origin[0];
  const dy = b.origin[1] - a.origin[1];
  const dz = b.origin[2] - a.origin[2];
  const along = dx * a.dir[0] + dy * a.dir[1] + dz * a.dir[2];
  const px = dx - along * a.dir[0];
  const py = dy - along * a.dir[1];
  const pz = dz - along * a.dir[2];
  if (Math.hypot(px, py, pz) > 0.5) return false;
  const proj = (t: number) => {
    const vx = b.origin[0] + b.dir[0] * t - a.origin[0];
    const vy = b.origin[1] + b.dir[1] * t - a.origin[1];
    const vz = b.origin[2] + b.dir[2] * t - a.origin[2];
    return vx * a.dir[0] + vy * a.dir[1] + vz * a.dir[2];
  };
  const p1 = proj(b.tMin);
  const p2 = proj(b.tMax);
  const overlap = Math.min(a.tMax, Math.max(p1, p2)) - Math.max(a.tMin, Math.min(p1, p2));
  return overlap > 0.25;
}

registerFeatureEvaluator('solid.thread', (adapter, _doc, feature, bodies, ctx) => {
  if (!bodies.length) throw new Error('A thread needs a solid before it.');

  const series = feature.params.series as ThreadSeries;
  const sizeId = typeof feature.params.size === 'string' ? feature.params.size : '';
  const catalog = threadSizeSpec(series, sizeId);
  const pitchOverride =
    typeof feature.params.pitch === 'number' && feature.params.pitch > 0
      ? feature.params.pitch
      : null;

  const primarySide = (feature.params.side as ThreadSide | undefined) ?? 'external';
  const hand = (feature.params.hand as ThreadHand | undefined) ?? 'right';
  const fit = (feature.params.fit as ThreadFit | undefined) ?? defaultThreadFit(series);
  const profile =
    (feature.params.profile as ThreadProfile | undefined) ?? defaultThreadProfile(series);
  const modeled = feature.params.modeled === true;
  const fullLength = feature.params.fullLength !== false;
  const flipEnd = feature.params.flipEnd === true;
  const leadIn = feature.params.leadIn === true;
  const leadOut = feature.params.leadOut === true;
  const shankClearance = feature.params.shankClearance === true;
  const onlyBodies = Array.isArray(feature.params._onlyBodies)
    ? new Set(feature.params._onlyBodies.filter((b): b is string => typeof b === 'string'))
    : null;

  if (!modeled) {
    return {
      kind: 'pass',
      status: 'ok',
      statusMessage: 'Deferred thread — helical geometry realized on export / print.',
    };
  }

  // Collect all target face refs: supports multi-face (`refs.faces`), mating pair (`face` + `mateFace`), or single `face`.
  const allRefs: Extract<Ref, { kind: 'topo' }>[] = [];
  const rawFaces = feature.refs.faces;
  if (Array.isArray(rawFaces) && rawFaces.length > 0) {
    for (const item of rawFaces) {
      if (item && item.kind === 'topo') allRefs.push(item);
    }
  } else {
    const f1 = faceOf(feature.refs.face);
    if (f1) allRefs.push(f1);
    const f2 = faceOf(feature.refs.mateFace);
    if (f2) allRefs.push(f2);
  }
  if (allRefs.length === 0) throw new Error('Thread needs a cylindrical face.');

  const clearanceOverride =
    feature.params.clearance != null
      ? Math.max(0, lengthMm(feature.params.clearance as ExpressionInput, ctx))
      : null;
  const depthOverride =
    feature.params.depth != null
      ? Math.max(0.05, lengthMm(feature.params.depth as ExpressionInput, ctx))
      : null;
  const offsetMm =
    feature.params.offset != null ? lengthMm(feature.params.offset as ExpressionInput, ctx) : 0;
  const requestedLen =
    !fullLength && feature.params.length != null
      ? lengthMm(feature.params.length as ExpressionInput, ctx)
      : null;

  const chamferStart = flipEnd ? leadOut : leadIn;
  const chamferEnd = flipEnd ? leadIn : leadOut;

  // Resolve cylinder info for every target face up-front before modifying any bodies
  // (so multiple holes on the same plate resolve cleanly against the pre-thread nameTable!).
  type ResolvedTarget = {
    idx: number;
    bodyId: string;
    ref: Extract<Ref, { kind: 'topo' }>;
    cyl: CylInfo;
    resolvedStatus: 'ok' | 'warning';
    resolvedMessage?: string;
    side: ThreadSide;
  };
  const targets: ResolvedTarget[] = [];
  for (let i = 0; i < allRefs.length; i += 1) {
    const ref = allRefs[i];
    const bodyId =
      ref.body ||
      (i === 0 && typeof feature.params.body === 'string' && feature.params.body
        ? feature.params.body
        : i === 1 && typeof feature.params.mateBody === 'string' && feature.params.mateBody
          ? feature.params.mateBody
          : bodies.length === 1
            ? bodies[0].bodyId
            : '');
    const host = bodies.find((b) => b.bodyId === bodyId);
    if (!host) throw new Error(`Thread host body '${bodyId}' was not found.`);
    const resolved = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
    if (resolved.status === 'error' || resolved.entities.length === 0) {
      throw new Error(resolved.message || `Thread face '${ref.name}' could not be resolved.`);
    }
    const faceName = resolved.entities[0].name || ref.name;
    const cyl = adapter.cylinderFaceInfo(host.shape, faceName, ref.signature.centroid);
    if (!cyl) {
      throw new Error('Thread needs a cylindrical face. Pick a cylinder or hole wall.');
    }
    targets.push({
      idx: i,
      bodyId: host.bodyId,
      ref,
      cyl,
      resolvedStatus: resolved.status === 'warning' ? 'warning' : 'ok',
      resolvedMessage: resolved.message,
      side: allRefs.length > 1 ? (cyl.isInternal ? 'internal' : 'external') : primarySide,
    });
  }

  // Pair coaxial opposite-side faces on different bodies into phase-locked mating pairs (shaft + hole).
  const paired = new Set<number>();
  const pairs: [ResolvedTarget, ResolvedTarget][] = [];
  for (let i = 0; i < targets.length; i += 1) {
    if (paired.has(i)) continue;
    for (let j = i + 1; j < targets.length; j += 1) {
      if (paired.has(j)) continue;
      if (targets[i].bodyId === targets[j].bodyId) continue;
      if (targets[i].side === targets[j].side) continue;
      if (areCoaxialOverlapping(targets[i].cyl, targets[j].cyl)) {
        pairs.push([targets[i], targets[j]]);
        paired.add(i);
        paired.add(j);
        break;
      }
    }
  }
  const singles = targets.filter((t) => !paired.has(t.idx));

  // Mutable working copy of bodies so multiple threads on the same body (e.g. 4 holes on 1 plate) compose cleanly!
  const next = bodies.slice();
  const touchedSet = new Set<string>();

  const getBodyIndex = (bodyId: string) => next.findIndex((b) => b.bodyId === bodyId);

  // Execute all phase-locked mating pairs
  for (let pi = 0; pi < pairs.length; pi += 1) {
    const [a, b] = pairs[pi];
    const ext = a.side === 'external' ? a : b;
    const int = a.side === 'external' ? b : a;
    const cyl = ext.cyl;
    const mateCyl = int.cyl;

    const pitch =
      pitchOverride ??
      (sizeId === 'AUTO' ? autoPrintPitchMm(cyl.radius * 2) : catalog?.pitch);
    if (!(pitch && pitch > 0)) throw new Error('Thread needs a known size or a pitch.');

    const tooth = threadToothGeometry(pitch, profile, fit, clearanceOverride, depthOverride);
    const { tStart, tEnd } = resolveSpan(
      cyl.tMin,
      cyl.tMax,
      fullLength,
      flipEnd,
      offsetMm,
      requestedLen,
    );
    const lengthMmValue = tEnd - tStart;
    if (!(lengthMmValue > 1e-4)) throw new Error('Thread length must be greater than zero.');
    if (lengthMmValue / pitch > THREAD_MAX_TURNS) {
      throw new Error(
        `Modeled thread would need ${(lengthMmValue / pitch).toFixed(1)} turns (max ${THREAD_MAX_TURNS}).`,
      );
    }

    const proj = (t: number) => {
      const px = mateCyl.origin[0] + mateCyl.dir[0] * t - cyl.origin[0];
      const py = mateCyl.origin[1] + mateCyl.dir[1] * t - cyl.origin[1];
      const pz = mateCyl.origin[2] + mateCyl.dir[2] * t - cyl.origin[2];
      return px * cyl.dir[0] + py * cyl.dir[1] + pz * cyl.dir[2];
    };
    const p1 = proj(mateCyl.tMin);
    const p2 = proj(mateCyl.tMax);
    const mateTMin = Math.min(p1, p2);
    const mateTMax = Math.max(p1, p2);
    const mateStart = Math.max(mateTMin, tStart);
    const mateEnd = Math.min(mateTMax, tEnd);
    if (!(mateEnd - mateStart > 1e-4)) {
      throw new Error('Mating thread faces do not overlap along their axis.');
    }

    const effClear = effectiveRadialClearanceMm(
      tooth.clearance,
      cyl.radius,
      'external',
      clearanceOverride !== null,
    );
    const halfClear = effClear / 2;
    const extTargetCrest = Math.max(0.2, cyl.radius - halfClear);
    const effDepth = Math.min(tooth.depth, Math.max(0.1, extTargetCrest * 0.65));
    const intTargetCrest = Math.max(0.2, cyl.radius - effDepth + halfClear);

    const extIdx = getBodyIndex(ext.bodyId);
    if (!onlyBodies || onlyBodies.has(ext.bodyId)) {
      const extOut = adapter.applyThreadToSolid(`${feature.id}_p${pi}_ext`, next[extIdx].shape, {
        axisOrigin: cyl.origin,
        axisDir: cyl.dir,
        faceRadius: cyl.radius,
        faceTMin: cyl.tMin,
        faceTMax: cyl.tMax,
        tStart,
        tEnd,
        targetCrestRadius: extTargetCrest,
        pitch,
        depth: effDepth,
        grooveMouthHalf: tooth.grooveMouthHalf,
        grooveRootHalf: tooth.grooveRootHalf,
        profile,
        hand,
        side: 'external',
        phaseRef: tStart,
        phaseShift: 0,
        chamferStart,
        chamferEnd,
        shankClearance,
      });
      next[extIdx] = { bodyId: ext.bodyId, shape: extOut, nameTable: adapter.index(extOut) };
      touchedSet.add(ext.bodyId);
    }

    const intIdx = getBodyIndex(int.bodyId);
    if (!onlyBodies || onlyBodies.has(int.bodyId)) {
      const intOut = adapter.applyThreadToSolid(`${feature.id}_p${pi}_int`, next[intIdx].shape, {
        axisOrigin: cyl.origin,
        axisDir: cyl.dir,
        faceRadius: mateCyl.radius,
        faceTMin: mateTMin,
        faceTMax: mateTMax,
        tStart: mateStart,
        tEnd: mateEnd,
        targetCrestRadius: intTargetCrest,
        pitch,
        depth: effDepth,
        grooveMouthHalf: tooth.grooveMouthHalf,
        grooveRootHalf: tooth.grooveRootHalf,
        profile,
        hand,
        side: 'internal',
        phaseRef: tStart,
        phaseShift: pitch / 2,
        chamferStart,
        chamferEnd,
        shankClearance,
      });
      next[intIdx] = { bodyId: int.bodyId, shape: intOut, nameTable: adapter.index(intOut) };
      touchedSet.add(int.bodyId);
    }
  }

  // Execute all remaining unpaired faces individually
  let warning: { status?: 'warning'; statusMessage?: string } = {};
  for (let si = 0; si < singles.length; si += 1) {
    const t = singles[si];
    if (onlyBodies && !onlyBodies.has(t.bodyId)) continue;
    const cyl = t.cyl;
    const pitch =
      pitchOverride ??
      (sizeId === 'AUTO' ? autoPrintPitchMm(cyl.radius * 2) : catalog?.pitch);
    if (!(pitch && pitch > 0)) throw new Error('Thread needs a known size or a pitch.');
    const tooth = threadToothGeometry(pitch, profile, fit, clearanceOverride, depthOverride);
    const { tStart, tEnd } = resolveSpan(
      cyl.tMin,
      cyl.tMax,
      fullLength,
      flipEnd,
      offsetMm,
      requestedLen,
    );
    const lengthMmValue = tEnd - tStart;
    if (!(lengthMmValue > 1e-4)) throw new Error('Thread length must be greater than zero.');
    if (lengthMmValue / pitch > THREAD_MAX_TURNS) {
      throw new Error(
        `Modeled thread would need ${(lengthMmValue / pitch).toFixed(1)} turns (max ${THREAD_MAX_TURNS}).`,
      );
    }

    const faceR = cyl.radius;
    const effClear = effectiveRadialClearanceMm(
      tooth.clearance,
      faceR,
      t.side,
      clearanceOverride !== null,
    );
    const targetCrestRadius =
      t.side === 'external'
        ? Math.max(0.2, faceR - effClear)
        : faceR + effClear;
    const effectiveDepth =
      t.side === 'external'
        ? Math.min(tooth.depth, Math.max(0.1, targetCrestRadius * 0.65))
        : tooth.depth;

    const bodyIdx = getBodyIndex(t.bodyId);
    const before = adapter.volume(next[bodyIdx].shape);
    const outShape = adapter.applyThreadToSolid(
      singles.length === 1 && pairs.length === 0 ? feature.id : `${feature.id}_s${si}`,
      next[bodyIdx].shape,
      {
        axisOrigin: cyl.origin,
        axisDir: cyl.dir,
        faceRadius: faceR,
        faceTMin: cyl.tMin,
        faceTMax: cyl.tMax,
        tStart,
        tEnd,
        targetCrestRadius,
        pitch,
        depth: effectiveDepth,
        grooveMouthHalf: tooth.grooveMouthHalf,
        grooveRootHalf: tooth.grooveRootHalf,
        profile,
        hand,
        side: t.side,
        phaseRef: tStart,
        phaseShift: t.side === 'external' ? 0 : pitch / 2,
        chamferStart,
        chamferEnd,
        shankClearance,
      },
    );
    const after = adapter.volume(outShape);
    if (!(Math.abs(before - after) > 1e-4)) {
      throw new Error(
        'Thread cut missed the solid. Check side (internal/external), face, and size vs the cylinder diameter.',
      );
    }
    next[bodyIdx] = { bodyId: t.bodyId, shape: outShape, nameTable: adapter.index(outShape) };
    touchedSet.add(t.bodyId);

    const majorR = catalog && catalog.majorDiameter > 0 ? catalog.majorDiameter / 2 : faceR;
    if (t.resolvedStatus === 'warning') {
      warning = {
        status: 'warning',
        statusMessage: t.resolvedMessage || 'Thread face was split; using best match.',
      };
    } else if (
      catalog &&
      catalog.majorDiameter > 0 &&
      t.side === 'external' &&
      Math.abs(faceR - majorR) > majorR * 0.35 + 0.5
    ) {
      warning = {
        status: 'warning',
        statusMessage: `Cylinder radius ${faceR.toFixed(2)} mm is far from ${sizeId} major ${majorR.toFixed(2)} mm.`,
      };
    }
  }

  return { kind: 'solid', bodies: next, touched: [...touchedSet], ...warning };
});

function faceOf(raw: Ref | Ref[] | undefined): Extract<Ref, { kind: 'topo' }> | null {
  const item = Array.isArray(raw) ? raw[0] : raw;
  if (!item || item.kind !== 'topo') return null;
  return item;
}
