/**
 * Per-body & per-feature dependency caching for regeneration.
 *
 * Unlike linear `prefixCache` (where editing Feature 1 on Body A invalidates every
 * downstream feature on unrelated Bodies B..Z), this module computes a content-addressed
 * `stepKey` for each feature from ONLY:
 *   1. The feature's own params/refs and the specific parameters it references,
 *   2. The *resolved* geometry/placement hashes of sketches & datums it references,
 *   3. The content hashes of the specific input bodies it depends on.
 *
 * For untargeted spatial cuts (e.g. `solid.extrude` `operation: 'cut'` without `onlyBody`),
 * a pure-JS `spatialProbe` (exact bbox + coarse triangle mesh + interior sample points) is
 * extracted before `withScope` disposes the tool handle; on reuse, any modified or newly-added
 * unrelated body is conservatively tested against the probe, guaranteeing parity with a cold rebuild.
 */
import type { DocumentModel, FeatureNode, Ref } from '../core/document/types';
import { canonicalJsonStringify, recipeFeatureParams } from '../core/document/recipe';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm, type ExpressionInput } from '../core/expressions/parameters';
import type { SMLibKernelAdapter, ShapeHandle } from './adapter';
import type { BuiltBody } from './featureEval';
import type { FeatureReport } from './regen';

export type StepCacheMode = 'skip' | 'isolated' | 'spatial_cut' | 'global';

export interface StepDependencyPlan {
  mode: StepCacheMode;
  stepKey: string;
  inputBodyIds: string[];
}

export interface CachedStepReplacement {
  inputBodyId: string;
  /** Hash of `inputBodyId` when this cached entry was built. */
  inputHash?: string;
  /** Empty means `inputBodyId` was removed; 1+ means replaced/split in place. */
  outputs: BuiltBody[];
}

export interface CachedStepSpatialProbe {
  bbox: [number, number, number, number, number, number];
  triMesh: { triBoxes: Float32Array; triVerts: Float32Array; triPads: Float32Array; triCount: number } | null;
  interiorPoints: [number, number, number][];
}

export interface CachedStepEntry {
  replacements: CachedStepReplacement[];
  appended: BuiltBody[];
  report: FeatureReport;
  spatialProbe?: CachedStepSpatialProbe;
  /** Unrelated bodies already proven non-overlapping with `spatialProbe` at a given bodyHash. */
  checkedNonOverlapping?: Map<string, string>;
  lastUsed: number;
}

const IDENT_RE = /[A-Za-z_][A-Za-z0-9_]*/g;

export function hashStepString(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `s#${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

export function computeSketchValueHash(feature: FeatureNode): string {
  return hashStepString(
    canonicalJsonStringify({
      id: feature.id,
      params: recipeFeatureParams(feature),
    }),
  );
}

export function computeBodyOutputHash(stepKey: string, bodyId: string, outputIdx: number): string {
  return hashStepString(`${stepKey}|out:${bodyId}|${outputIdx}`);
}

function collectReferencedVariables(
  value: unknown,
  variables: EvalContext['variables'],
  out: Record<string, unknown>,
): void {
  if (typeof value === 'string') {
    if (value.length === 0 || value.length > 2048) return;
    IDENT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = IDENT_RE.exec(value)) !== null) {
      const name = m[0];
      if (Object.prototype.hasOwnProperty.call(variables, name)) {
        out[name] = variables[name];
      }
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectReferencedVariables(value[i], variables, out);
    }
    return;
  }
  for (const v of Object.values(value as Record<string, unknown>)) {
    collectReferencedVariables(v, variables, out);
  }
}

function addRefBodiesAndDatums(
  ref: Ref | Ref[] | undefined,
  bodyIds: Set<string>,
  datumIds: Set<string>,
  sketchIds: Set<string>,
): void {
  if (!ref) return;
  const list = Array.isArray(ref) ? ref : [ref];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (item.kind === 'topo' && item.body) bodyIds.add(item.body);
    else if (item.kind === 'body' && item.id) bodyIds.add(item.id);
    else if (item.kind === 'datum' && item.id) datumIds.add(item.id);
    else if (item.kind === 'feature' && item.id) sketchIds.add(item.id);
  }
}

function addStringId(raw: unknown, out: Set<string>): void {
  if (typeof raw === 'string' && raw.length > 0) out.add(raw);
}

function addStringArray(raw: unknown, out: Set<string>): void {
  if (!Array.isArray(raw)) return;
  for (const item of raw) {
    if (typeof item === 'string' && item.length > 0) out.add(item);
  }
}

function resolveSketchId(doc: DocumentModel, idOrName: string): string {
  const byId = doc.features.find((f) => f.type === 'sketch' && f.id === idOrName);
  if (byId) return byId.id;
  const byName = doc.features.find((f) => f.type === 'sketch' && f.name === idOrName);
  return byName ? byName.id : idOrName;
}

const PRIMITIVE_TYPES = new Set([
  'solid.box',
  'solid.cylinder',
  'solid.sphere',
  'solid.torus',
  'solid.pipe',
  'solid.coil',
  'plugin.feature',
]);

const MODIFIER_TYPES_WITH_BODY_FALLBACK = new Set([
  'solid.fillet',
  'solid.chamfer',
  'solid.shell',
  'solid.draft',
  'solid.hole',
  'solid.thread',
  'solid.removeFaces',
  'solid.removeBody',
  'solid.move',
  'solid.scale',
  'solid.align',
  'solid.combine',
  'solid.splitBody',
]);

export function analyzeFeatureDependencies(
  feature: FeatureNode,
  doc: DocumentModel,
  bodies: readonly BuiltBody[],
  bodyHashes: ReadonlyMap<string, string>,
  ctx: EvalContext,
  sketchHashes: ReadonlyMap<string, string>,
): StepDependencyPlan {
  if (
    feature.suppressed ||
    feature.id.startsWith('preview_') ||
    feature.type === 'sketch' ||
    feature.type.startsWith('construction.')
  ) {
    return { mode: 'skip', stepKey: '', inputBodyIds: [] };
  }

  const p = feature.params ?? {};
  const bodyIds = new Set<string>();
  const datumIds = new Set<string>();
  const sketchIds = new Set<string>();

  // 1. Always harvest all structured Refs first.
  for (const ref of Object.values(feature.refs ?? {})) {
    addRefBodiesAndDatums(ref, bodyIds, datumIds, sketchIds);
  }

  // 2. Harvest body / sketch / datum references from known param shapes.
  const collectNestedRefObj = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const obj = raw as Record<string, unknown>;
    addStringId(obj.body, bodyIds);
    addStringId(obj.bodyId, bodyIds);
    addStringId(obj.sketch, sketchIds);
    addStringId(obj.sketchId, sketchIds);
    addStringArray(obj.sketches, sketchIds);
    if (obj.kind === 'datum') {
      addStringId(obj.id, datumIds);
      if (obj.datum === 'xy' || obj.datum === 'xz' || obj.datum === 'yz') {
        datumIds.add(`dat_plane_${obj.datum}`);
      }
      if (obj.axis === 'x' || obj.axis === 'y' || obj.axis === 'z') {
        datumIds.add(`dat_axis_${obj.axis}`);
      }
    }
    if (obj.kind === 'construction') {
      addStringId(obj.constructionId, datumIds);
      addStringId(obj.planeId, datumIds);
    }
  };

  addStringArray(p.bodies, bodyIds);
  addStringArray(p.targets, bodyIds);
  addStringArray(p.targetBodies, bodyIds);
  addStringArray(p.toolBodies, bodyIds);
  addStringId(p.sketchId, sketchIds);
  addStringId(p.sketch, sketchIds);

  collectNestedRefObj(p.face);
  collectNestedRefObj(p.plane);
  collectNestedRefObj(p.axis);
  collectNestedRefObj(p.axis1);
  collectNestedRefObj(p.axis2);
  collectNestedRefObj(p.tool);
  collectNestedRefObj(p.path);
  collectNestedRefObj(p.profile);
  collectNestedRefObj(p.pullPlane);
  collectNestedRefObj(p.partingTool);

  for (const arrKey of ['profiles', 'faces', 'sections', 'spots', 'clearanceFaces'] as const) {
    const arr = p[arrKey];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      collectNestedRefObj(item);
      if (item && typeof item === 'object' && 'face' in item) {
        collectNestedRefObj((item as { face?: unknown }).face);
      }
    }
  }

  // 3. Classify isolation mode by feature type.
  let mode: StepCacheMode = 'global';
  const liveBodySet = new Set(bodies.map((b) => b.bodyId));

  if (feature.type === 'solid.import') {
    mode = 'isolated';
  } else if (feature.type === 'solid.extrude') {
    const op = typeof p.operation === 'string' ? p.operation : 'new';
    const hasFacePull = Boolean(
      feature.refs?.face ||
        feature.refs?.faces ||
        (p.face && typeof p.face === 'object') ||
        (Array.isArray(p.faces) && p.faces.length > 0),
    );
    if (op !== 'new') addStringId(p.body, bodyIds);
    const hasExplicitBodies = Array.isArray(p.bodies) && p.bodies.length > 0;
    const isTargetedCut = op === 'cut' && (hasExplicitBodies || (typeof p.body === 'string' && p.body.length > 0 && p.onlyBody === true));

    if (hasFacePull) {
      // Face-pull cut with positive distance sweeps through other bodies (`sweepCutOthers`).
      mode = op === 'cut' ? 'global' : 'isolated';
    } else if (op === 'new') {
      mode = 'isolated';
    } else if (op === 'join') {
      if (p.toFace && typeof p.toFace === 'object') {
        addStringId((p.toFace as { body?: unknown }).body, bodyIds);
      }
      if (typeof p.body === 'string' && p.body.length > 0 && liveBodySet.has(p.body)) {
        const untargetedMultiBody = !hasExplicitBodies && p.onlyBody !== true && liveBodySet.size > 1;
        let negativeJoinCutsOthers = false;
        if (p.onlyBody !== true) {
          try {
            negativeJoinCutsOthers = lengthMm((p.distance as ExpressionInput | undefined) ?? '0', ctx) < 0;
          } catch {
            negativeJoinCutsOthers = true;
          }
        }
        mode = negativeJoinCutsOthers || untargetedMultiBody ? 'spatial_cut' : 'isolated';
      } else {
        mode = 'global';
      }
    } else if (op === 'cut') {
      if (isTargetedCut) {
        mode = 'isolated';
      } else {
        // Untargeted cut: depends on its host body (if present) + spatial overlap guard against any changed unrelated body.
        mode = 'spatial_cut';
      }
    } else {
      mode = 'global';
    }
  } else if (PRIMITIVE_TYPES.has(feature.type)) {
    const op = typeof p.operation === 'string' ? p.operation : 'new_body';
    const hasTargets = Array.isArray(p.targets) && p.targets.length > 0;
    if (op !== 'new_body') addStringId(p.body, bodyIds);
    if (op === 'new_body') {
      mode = 'isolated';
    } else if (hasTargets) {
      mode = 'isolated';
    } else if (op === 'cut' || op === 'intersect') {
      mode = 'spatial_cut';
    } else if (op === 'join' && typeof p.body === 'string' && p.body.length > 0 && liveBodySet.has(p.body)) {
      mode = 'isolated';
    } else {
      mode = 'global';
    }
  } else if (feature.type === 'solid.revolve' || feature.type === 'solid.loft' || feature.type === 'solid.sweep') {
    const op = typeof p.operation === 'string' ? p.operation : 'new';
    if (op !== 'new' && op !== 'new_body') addStringId(p.body, bodyIds);
    if (op === 'new' || op === 'new_body') {
      mode = 'isolated';
    } else if (op === 'join' && typeof p.body === 'string' && p.body.length > 0 && liveBodySet.has(p.body)) {
      mode = 'isolated';
    } else {
      mode = 'global';
    }
  } else if (
    feature.type === 'solid.mirror' ||
    feature.type === 'solid.patternRect' ||
    feature.type === 'solid.patternCirc' ||
    feature.type === 'solid.patternPath'
  ) {
    if (feature.type === 'solid.mirror' && p.type === 'features') {
      mode = 'skip';
    } else {
      const op = typeof p.operation === 'string' ? p.operation : 'newBody';
      addStringId(p.body, bodyIds);
      mode = op === 'newBody' && bodyIds.size > 0 ? 'isolated' : 'global';
    }
  } else if (feature.type === 'solid.text') {
    const op = typeof p.operation === 'string' ? p.operation : 'new';
    if (op !== 'new') addStringId(p.body, bodyIds);
    mode = op === 'new' || bodyIds.size > 0 ? 'isolated' : 'global';
  } else if (MODIFIER_TYPES_WITH_BODY_FALLBACK.has(feature.type)) {
    addStringId(p.body, bodyIds);
    if (bodyIds.size === 0 && bodies.length === 1) {
      bodyIds.add(bodies[0].bodyId);
    }
    mode = bodyIds.size > 0 ? 'isolated' : 'global';
  } else {
    mode = 'global';
  }

  // If `mode === 'global'`, depend on all live bodies so we are conservatively exact.
  const inputBodyIds =
    mode === 'global'
      ? bodies.map((b) => b.bodyId)
      : [...bodyIds].filter((id) => liveBodySet.has(id)).sort();

  // Build referenced parameter values (only parameters mentioned by this feature).
  const refVars: Record<string, unknown> = {};
  collectReferencedVariables(p, ctx.variables, refVars);
  collectReferencedVariables(feature.refs, ctx.variables, refVars);

  // Build resolved sketch hashes for every referenced sketch.
  const refSketches: Record<string, string> = {};
  for (const rawSk of [...sketchIds].sort()) {
    const resolvedId = resolveSketchId(doc, rawSk);
    const known = sketchHashes.get(resolvedId);
    if (known) {
      refSketches[resolvedId] = known;
    } else {
      const skFeat = doc.features.find((f) => f.id === resolvedId);
      refSketches[resolvedId] = skFeat ? computeSketchValueHash(skFeat) : `missing:${resolvedId}`;
    }
  }

  // Build resolved datum values for every referenced datum.
  const refDatums: Record<string, unknown> = {};
  for (const datId of [...datumIds].sort()) {
    const d = doc.datums[datId];
    if (d) {
      refDatums[datId] = {
        kind: d.kind,
        origin: d.origin,
        direction: d.direction,
      };
    }
  }

  // Build input body hashes.
  const refBodyHashes: Record<string, string> = {};
  for (const bid of inputBodyIds) {
    refBodyHashes[bid] = bodyHashes.get(bid) ?? `untracked:${bid}`;
  }
  // If a modifier explicitly asked for a bodyId that doesn't currently exist, include that fact
  // so the key differs from when that body DOES exist.
  const missingExplicit =
    mode !== 'global'
      ? [...bodyIds].filter((id) => !liveBodySet.has(id)).sort()
      : [];

  const stepKey = hashStepString(
    canonicalJsonStringify({
      v: 1,
      id: feature.id,
      type: feature.type,
      typeVersion: feature.typeVersion,
      params: recipeFeatureParams(feature),
      refs: feature.refs,
      outputs: feature.outputs ?? null,
      mode,
      vars: refVars,
      sketches: refSketches,
      datums: refDatums,
      bodies: refBodyHashes,
      ...(missingExplicit.length > 0 ? { missingBodies: missingExplicit } : {}),
    }),
  );

  return { mode, stepKey, inputBodyIds };
}

/**
 * Computes the exact body-list delta between `prevBodies` and `nextBodies` so a cached step
 * can be replayed cleanly even when unrelated bodies in the document have changed.
 */
export function buildCachedStepEntry(
  prevBodies: readonly BuiltBody[],
  nextBodies: readonly BuiltBody[],
  prevBodyHashes: ReadonlyMap<string, string>,
  report: FeatureReport,
  spatialProbeShape: ShapeHandle | undefined,
  adapter: SMLibKernelAdapter,
  lastUsed: number,
): CachedStepEntry | null {
  const prevById = new Map(prevBodies.map((b) => [b.bodyId, b]));
  const nextById = new Map(nextBodies.map((b) => [b.bodyId, b]));

  const replacements: CachedStepReplacement[] = [];
  const replacedOrKeptNextIds = new Set<string>();

  for (let i = 0; i < prevBodies.length; i += 1) {
    const prev = prevBodies[i]!;
    const sameNext = nextById.get(prev.bodyId);
    if (sameNext && sameNext.shape === prev.shape) {
      // Untouched body — do not include in replacements.
      replacedOrKeptNextIds.add(prev.bodyId);
      continue;
    }
    if (!sameNext) {
      // Removed body (e.g. combine tool with keepTools=false or removeBody).
      replacements.push({ inputBodyId: prev.bodyId, inputHash: prevBodyHashes.get(prev.bodyId), outputs: [] });
      continue;
    }
    // Modified body — collect this body plus any split-lump children (`bodyId#N`) immediately following it.
    const outputs: BuiltBody[] = [sameNext];
    replacedOrKeptNextIds.add(sameNext.bodyId);
    const nextIdx = nextBodies.indexOf(sameNext);
    for (let j = nextIdx + 1; j < nextBodies.length; j += 1) {
      const cand = nextBodies[j]!;
      if (prevById.has(cand.bodyId)) break;
      if (cand.bodyId.startsWith(`${prev.bodyId}#`)) {
        outputs.push(cand);
        replacedOrKeptNextIds.add(cand.bodyId);
      } else {
        break;
      }
    }
    replacements.push({ inputBodyId: prev.bodyId, inputHash: prevBodyHashes.get(prev.bodyId), outputs });
  }

  // Remaining bodies in `nextBodies` are newly appended bodies.
  const appended: BuiltBody[] = [];
  for (const nb of nextBodies) {
    if (!replacedOrKeptNextIds.has(nb.bodyId)) {
      appended.push(nb);
    }
  }

  let spatialProbe: CachedStepSpatialProbe | undefined;
  let checkedNonOverlapping: Map<string, string> | undefined;
  if (spatialProbeShape && adapter.isAlive(spatialProbeShape)) {
    const extracted = adapter.extractSpatialProbe(spatialProbeShape, prevBodies.length > 1);
    if (extracted) {
      spatialProbe = extracted;
      const replacedSet = new Set(replacements.map((r) => r.inputBodyId));
      checkedNonOverlapping = new Map<string, string>();
      for (const prev of prevBodies) {
        if (replacedSet.has(prev.bodyId)) continue;
        const h = prevBodyHashes.get(prev.bodyId);
        if (h) checkedNonOverlapping.set(prev.bodyId, h);
      }
    }
  }

  return {
    replacements,
    appended,
    report: {
      ...report,
      faceNames: report.faceNames.slice(),
      edgeNames: report.edgeNames.slice(),
      ...(report.bodyIds ? { bodyIds: report.bodyIds.slice() } : {}),
    },
    ...(spatialProbe ? { spatialProbe } : {}),
    ...(checkedNonOverlapping ? { checkedNonOverlapping } : {}),
    lastUsed,
  };
}

export function canReuseStepEntry(
  entry: CachedStepEntry,
  bodies: readonly BuiltBody[],
  bodyHashes: ReadonlyMap<string, string>,
  adapter: SMLibKernelAdapter,
  mode: StepCacheMode,
): boolean {
  // 1. Verify all cached shapes are alive.
  for (const rep of entry.replacements) {
    for (const out of rep.outputs) {
      if (!adapter.isAlive(out.shape)) return false;
    }
  }
  for (const app of entry.appended) {
    if (!adapter.isAlive(app.shape)) return false;
  }

  const liveById = new Map(bodies.map((b) => [b.bodyId, b]));
  const replacedSet = new Set<string>();
  for (const rep of entry.replacements) {
    if (!liveById.has(rep.inputBodyId)) return false;
    if (rep.inputHash && bodyHashes.get(rep.inputBodyId) !== rep.inputHash) return false;
    replacedSet.add(rep.inputBodyId);
  }

  // 2. Verify no newly created bodyId collides with an unrelated surviving body.
  for (const rep of entry.replacements) {
    for (const out of rep.outputs) {
      if (out.bodyId !== rep.inputBodyId && liveById.has(out.bodyId) && !replacedSet.has(out.bodyId)) {
        return false;
      }
    }
  }
  for (const app of entry.appended) {
    if (liveById.has(app.bodyId) && !replacedSet.has(app.bodyId)) {
      return false;
    }
  }

  // 3. For untargeted spatial cuts, verify no changed/new unrelated body overlaps the cached pure-JS tool probe.
  if (mode === 'spatial_cut') {
    const probe = entry.spatialProbe;
    const checked = entry.checkedNonOverlapping ?? (entry.checkedNonOverlapping = new Map());
    for (const body of bodies) {
      if (replacedSet.has(body.bodyId)) continue;
      const hash = bodyHashes.get(body.bodyId);
      if (hash && checked.get(body.bodyId) === hash) continue;
      if (!probe) return false;
      if (adapter.bodyMayOverlapProbe(body.shape, probe)) {
        return false;
      }
      if (hash) checked.set(body.bodyId, hash);
    }
  }

  return true;
}

export function stampStepOutputBodyHashes(
  entry: Pick<CachedStepEntry, 'replacements' | 'appended'>,
  bodyHashes: Map<string, string>,
  stepKey: string,
): void {
  let outCounter = 0;
  for (const rep of entry.replacements) {
    if (rep.outputs.length === 0) {
      bodyHashes.delete(rep.inputBodyId);
      continue;
    }
    for (const out of rep.outputs) {
      bodyHashes.set(out.bodyId, computeBodyOutputHash(stepKey, out.bodyId, outCounter));
      outCounter += 1;
    }
  }
  for (const app of entry.appended) {
    bodyHashes.set(app.bodyId, computeBodyOutputHash(stepKey, app.bodyId, outCounter));
    outCounter += 1;
  }
}

export function applyCachedStepEntry(
  entry: CachedStepEntry,
  bodies: readonly BuiltBody[],
  bodyHashes: Map<string, string>,
  stepKey: string,
): { bodies: BuiltBody[]; report: FeatureReport } {
  const repById = new Map(entry.replacements.map((r) => [r.inputBodyId, r.outputs]));
  const nextBodies: BuiltBody[] = [];

  for (const body of bodies) {
    const replacement = repById.get(body.bodyId);
    if (replacement === undefined) {
      nextBodies.push(body);
      continue;
    }
    for (const out of replacement) {
      nextBodies.push({ ...out });
    }
  }

  for (const app of entry.appended) {
    nextBodies.push({ ...app });
  }

  stampStepOutputBodyHashes(entry, bodyHashes, stepKey);

  return {
    bodies: nextBodies,
    report: {
      ...entry.report,
      faceNames: entry.report.faceNames.slice(),
      edgeNames: entry.report.edgeNames.slice(),
      ...(entry.report.bodyIds ? { bodyIds: entry.report.bodyIds.slice() } : {}),
    },
  };
}
