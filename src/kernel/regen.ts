/**
 * Rebuild the solid from the feature list, top to bottom.
 * A failed feature records its own error and passes its input bodies through.
 * Later features still run. Nothing here reads a status written back onto the document.
 *
 * The kernel stays in the adapter. Each feature type registers an evaluator.
 */
import { DocumentModel, FeatureNode, FeatureStatus } from '../core/document/types';
import { computePrefixKeys } from '../core/document/recipe';
export { computePrefixKeys };
import { applyResolvedSketches } from '../core/document/resolvedSketches';
import { parameterContext } from '../core/expressions/parameters';
import { browserBodyRows } from '../ui/browserBodies';
import { SMLibKernelAdapter, ShapeHandle, TessellatedSolid } from './adapter';
import type { NameTable } from '../core/naming/names';
import {
  encodeBrepCheckpoint,
  type CheckpointSnapshotData,
  type StoredCheckpointStamp,
} from '../core/io/brepCheckpoint';
import { currentGeometryStamp } from './geometryVersion';
import { BuiltBody, FeatureBodySnapshot, FeatureToolDelta, featureEvaluator } from './featureEval';
import { applyMeshFeaturesToSolids, getManifold } from './meshBoolean';
import { applyImportedMeshBodiesToSolids } from './meshImportEval';
import {
  analyzeFeatureDependencies,
  applyCachedStepEntry,
  buildCachedStepEntry,
  canReuseStepEntry,
  computeBodyOutputHash,
  computeSketchValueHash,
  stampStepOutputBodyHashes,
  type CachedStepEntry,
} from './stepCache';
import './features';

export interface FeatureReport {
  id: string;
  status: FeatureStatus;
  statusMessage?: string;
  faceNames: string[];
  edgeNames: string[];
  /** Bodies this feature created or changed. Empty for a sketch. */
  bodyIds?: string[];
}

export interface FeatureTiming {
  name: string;
  type: string;
  ms: number;
  forge?: boolean;
}

export interface RegenResult {
  solids: TessellatedSolid[];
  features: FeatureReport[];
  solveTimeMs: number;
  memoryUsedMb: number;
  error?: string;
  resolvedSketches?: Record<string, Record<string, unknown>>;
  checkpointBytes?: Uint8Array;
  checkpointKeys?: string[];
  /** Lazy checkpoint encoder returned when `options.deferCheckpoint` is true. */
  buildCheckpoint?: () => { checkpointBytes: Uint8Array; checkpointKeys: string[] } | null;
  reusedCachedSolids?: boolean;
  /** Body IDs omitted from `solids` because the main thread already holds their exact mesh. */
  preservedBodyIds?: string[];
  /** Exact ordered B-Rep body IDs across `solids` and `preservedBodyIds`. */
  solidOrder?: string[];
  /** Worker-internal live B-Rep bodies at the tip (never serialized over postMessage). */
  builtBodies?: BuiltBody[];
  /** Lightweight per-body NameTables returned when cached/preserved solids are reused so display-mesh-only hydrations gain full face signatures without re-tessellating. */
  hydratedBodyNameTables?: Array<{ bodyId: string; nameTable: NameTable }>;
  usedForge?: boolean;
  stepTimings?: FeatureTiming[];
  tessTimeMs?: number;
  hitIndex?: number;
  computedSteps?: number;
}

export interface RegenOptions {
  captureCheckpoint?: boolean;
  /** Return a lazy `buildCheckpoint()` closure so the worker can post the mesh before serializing B-Rep checkpoints. */
  deferCheckpoint?: boolean;
  /** Persist a checkpoint even on a RAM cache hit (`computedSteps === 0`) when no disk checkpoint is recorded yet. */
  forceCheckpoint?: boolean;
  preview?: boolean;
  skipTessellateIfCacheHit?: boolean;
  /** Skip solid tessellation completely (used by Sketch Walker Fast Run for intermediate steps). */
  skipTessellate?: boolean;
  /** Body IDs already held on the main thread for this document. */
  knownBodyIds?: ReadonlySet<string>;
  /** Live B-Rep handles whose exact meshes are already held on the main thread. */
  preserveIfSameShape?: ReadonlyMap<string, ShapeHandle>;
  bypassCache?: boolean;
  fastTess?: boolean;
  /**
   * Stamp written into this rebuild's checkpoint. Defaults to the running kernel's. The
   * worker passes an older stamp when the rebuild reused geometry hydrated from a stale
   * checkpoint, so stale geometry is never relabelled as current.
   */
  checkpointStamp?: StoredCheckpointStamp;
}

const SLOW_MILESTONE_THRESHOLD_MS = 600;
const CHECKPOINT_MIN_SOLVE_MS = 120;
const MAX_DISK_MILESTONES = 5;
const SPACED_MILESTONE_MIN_FEATURES = 16;
const TOOL_DELTA_PRODUCERS = new Set(['solid.extrude']);

export function buildDocumentBodies(
  doc: DocumentModel,
  adapter: SMLibKernelAdapter,
  onFeatureProgress?: (done: number, total: number, detail?: string) => void,
  onStepTiming?: (index: number, prefixKey: string, elapsedMs: number) => void,
  bypassCache = false,
): {
  bodies: BuiltBody[];
  features: FeatureReport[];
  resolvedSketches: Record<string, Record<string, unknown>>;
  hitIndex: number;
} {
  const workingDoc: DocumentModel = {
    ...doc,
    datums: { ...doc.datums },
    features: doc.features.map((f) => ({ ...f })),
  };
  const limit = workingDoc.rollbackIndex !== null ? workingDoc.rollbackIndex : workingDoc.features.length;
  const ctx = parameterContext(workingDoc);
  const prefixKeys = computePrefixKeys(workingDoc, limit);

  const neededFeatureIds = new Set<string>();
  const featureIndexById = new Map<string, number>();
  for (let i = 0; i < limit && i < workingDoc.features.length; i += 1) {
    const f = workingDoc.features[i];
    if (!f) continue;
    featureIndexById.set(f.id, i);
    if (!f.suppressed && f.type === 'solid.mirror' && f.params.type === 'features') {
      const rawIds = Array.isArray(f.params.features) ? f.params.features : [];
      for (const id of rawIds) {
        if (typeof id === 'string' && id) neededFeatureIds.add(id);
      }
    }
  }

  let hitIdx = -1;
  let startBodies: BuiltBody[] = [];
  let startReports: FeatureReport[] = [];
  let startBodyHashes: Record<string, string> | undefined;
  const featureHistory = new Map<string, FeatureBodySnapshot>();
  if (!bypassCache) {
    let searchFrom = prefixKeys.length - 1;
    while (searchFrom >= 0) {
      hitIdx = -1;
      startBodies = [];
      startReports = [];
      startBodyHashes = undefined;
      for (let i = searchFrom; i >= 0; i -= 1) {
        const cached = adapter.getPrefixCache(prefixKeys[i]);
        if (cached) {
          hitIdx = i;
          startBodies = cached.bodies.map((b) => ({ ...b }));
          startReports = cached.reports.map((r) => ({ ...r }));
          startBodyHashes = cached.bodyHashes;
          break;
        }
      }
      if (hitIdx < 0 || neededFeatureIds.size === 0) break;

      featureHistory.clear();
      let clampTo: number | null = null;
      for (const neededId of neededFeatureIds) {
        const nIdx = featureIndexById.get(neededId);
        if (nIdx === undefined || nIdx > hitIdx) continue;
        const neededFeat = workingDoc.features[nIdx];
        const expectsTools = Boolean(
          neededFeat &&
            (TOOL_DELTA_PRODUCERS.has(neededFeat.type) ||
              (neededFeat.type === 'solid.mirror' && neededFeat.params.type === 'features')),
        );
        const cachedBefore = nIdx === 0 ? { bodies: [] as BuiltBody[] } : adapter.getPrefixCache(prefixKeys[nIdx - 1]);
        const cachedAfter = adapter.getPrefixCache(prefixKeys[nIdx]);
        if (!cachedBefore || !cachedAfter || (expectsTools && !cachedAfter.toolDeltas?.length)) {
          clampTo = clampTo === null ? nIdx - 1 : Math.min(clampTo, nIdx - 1);
          continue;
        }
        featureHistory.set(neededId, {
          before: cachedBefore.bodies.map((b) => ({ ...b })),
          after: cachedAfter.bodies.map((b) => ({ ...b })),
          ...(cachedAfter.toolDeltas?.length ? { toolDeltas: cachedAfter.toolDeltas } : {}),
        });
      }
      if (clampTo === null) break;
      featureHistory.clear();
      searchFrom = clampTo;
    }
  }

  if (hitIdx === workingDoc.features.length - 1) {
    return { bodies: startBodies, features: startReports, resolvedSketches: {}, hitIndex: hitIdx };
  }

  // Only warm imports that lie downstream of any prefix cache hit.
  const pendingImport = workingDoc.features
    .slice(hitIdx + 1, limit)
    .find((f) => !f.suppressed && f.type === 'solid.import' && typeof f.params.filename === 'string' && f.params.filename);
  if (pendingImport) {
    const remaining = Math.max(1, limit - (hitIdx + 1));
    onFeatureProgress?.(0, remaining, `Parsing ${String(pendingImport.params.filename)}…`);
  }
  adapter.warmImportCache(workingDoc, hitIdx + 1);

  const canCache = adapter.isOutsideScope();
  const runResult = adapter.withScope(() => {
    const reports: FeatureReport[] = startReports.slice();
    let bodies: BuiltBody[] = startBodies.slice();
    const bodyHashes = new Map<string, string>();
    for (let bi = 0; bi < startBodies.length; bi += 1) {
      const b = startBodies[bi]!;
      const saved = startBodyHashes?.[b.bodyId];
      bodyHashes.set(
        b.bodyId,
        saved ?? computeBodyOutputHash(hitIdx >= 0 ? prefixKeys[hitIdx]! : 'init', b.bodyId, bi),
      );
    }
    const sketchHashes = new Map<string, string>();
    for (let k = 0; k <= hitIdx && k < workingDoc.features.length; k += 1) {
      const prevFeat = workingDoc.features[k];
      if (prevFeat && prevFeat.type === 'sketch') {
        sketchHashes.set(prevFeat.id, computeSketchValueHash(prevFeat));
      }
    }
    const snapshots: {
      key: string;
      index: number;
      bodies: BuiltBody[];
      reports: FeatureReport[];
      bodyHashes: Record<string, string>;
      toolDeltas?: FeatureToolDelta[];
    }[] = [];
    const newStepEntries: { key: string; entry: CachedStepEntry }[] = [];
    const resolvedSketches: Record<string, Record<string, unknown>> = {};

    const snapshotHashes = (): Record<string, string> => Object.fromEntries(bodyHashes.entries());

    const totalRemaining = Math.max(1, workingDoc.features.length - (hitIdx + 1));
    for (let i = hitIdx + 1; i < workingDoc.features.length; i++) {
      const feature = workingDoc.features[i];
      if (!feature) continue;
      if (i >= limit || feature.suppressed) {
        reports.push({
          id: feature.id,
          status: 'suppressed',
          faceNames: [],
          edgeNames: [],
          bodyIds: [],
        });
        if (canCache) {
          snapshots.push({
            key: prefixKeys[i],
            index: i,
            bodies: bodies.slice(),
            reports: reports.slice(),
            bodyHashes: snapshotHashes(),
          });
        }
        onFeatureProgress?.(i - hitIdx, totalRemaining);
        continue;
      }

      const evaluate = featureEvaluator(feature.type);
      if (!evaluate) {
        reports.push(failedReport(feature, `Unknown feature type '${feature.type}'.`, bodies));
        if (canCache) {
          snapshots.push({
            key: prefixKeys[i],
            index: i,
            bodies: bodies.slice(),
            reports: reports.slice(),
            bodyHashes: snapshotHashes(),
          });
        }
        onFeatureProgress?.(i - hitIdx, totalRemaining);
        continue;
      }

      const stepNum = i - hitIdx;
      const plan =
        !feature.id.startsWith('preview_')
          ? analyzeFeatureDependencies(feature, workingDoc, bodies, bodyHashes, ctx, sketchHashes)
          : { mode: 'skip' as const, stepKey: '', inputBodyIds: [] };

      const captureTools = neededFeatureIds.has(feature.id);
      const stepBefore = captureTools ? bodies.slice() : null;
      let stepToolDeltas: FeatureToolDelta[] | undefined;

      // Per-body step cache lookup: reuse exact body outputs when this feature's inputs
      // (its params, referenced variables, resolved sketches/datums, and input body hashes)
      // are unchanged — even when unrelated bodies earlier in the timeline changed.
      if (!bypassCache && !captureTools && plan.mode !== 'skip' && plan.stepKey) {
        const cachedStep = adapter.getStepCache(plan.stepKey);
        if (cachedStep && canReuseStepEntry(cachedStep, bodies, bodyHashes, adapter, plan.mode)) {
          const applied = applyCachedStepEntry(cachedStep, bodies, bodyHashes, plan.stepKey);
          bodies = applied.bodies;
          if (stepBefore) {
            featureHistory.set(feature.id, { before: stepBefore, after: bodies.slice() });
          }
          reports.push(applied.report);
          if (canCache) {
            snapshots.push({
              key: prefixKeys[i],
              index: i,
              bodies: bodies.slice(),
              reports: reports.slice(),
              bodyHashes: snapshotHashes(),
            });
          }
          onFeatureProgress?.(stepNum, totalRemaining);
          continue;
        }
      }

      const prevParams = feature.type === 'sketch' ? feature.params : undefined;
      const prevBodies = bodies;
      const prevBodyHashes = plan.mode !== 'skip' ? new Map(bodyHashes) : null;
      const featureDetail =
        feature.type === 'solid.import' && typeof feature.params.filename === 'string' && feature.params.filename
          ? `Parsing ${feature.params.filename}…`
          : totalRemaining > 1
            ? `Feature ${stepNum}/${totalRemaining}${feature.name ? ` · ${feature.name}` : ''}`
            : feature.name || undefined;
      onFeatureProgress?.(Math.max(0, stepNum - 1), totalRemaining, featureDetail);
      const stepStartedAt = performance.now();
      try {
        const built = evaluate(adapter, workingDoc, feature, bodies, ctx, featureHistory, captureTools);
        if (feature.type === 'sketch' && prevParams) {
          sketchHashes.set(feature.id, computeSketchValueHash(feature));
          const prevSolved = (prevParams as { solved?: unknown }).solved;
          const nextSolved = (feature.params as { solved?: unknown }).solved;
          const prevOutline = (prevParams as { outline?: unknown }).outline;
          const nextOutline = (feature.params as { outline?: unknown }).outline;
          const prevOutlineCurves = (prevParams as { outlineCurves?: unknown }).outlineCurves;
          const nextOutlineCurves = (feature.params as { outlineCurves?: unknown }).outlineCurves;
          const prevPlace = (prevParams as { placement?: unknown }).placement;
          const nextPlace = (feature.params as { placement?: unknown }).placement;
          if (
            JSON.stringify(prevSolved) !== JSON.stringify(nextSolved) ||
            JSON.stringify(prevOutline) !== JSON.stringify(nextOutline) ||
            JSON.stringify(prevOutlineCurves) !== JSON.stringify(nextOutlineCurves) ||
            JSON.stringify(prevPlace) !== JSON.stringify(nextPlace)
          ) {
            resolvedSketches[feature.id] = feature.params;
          }
        }
        if (built.kind === 'pass') {
          const passReport: FeatureReport = {
            id: feature.id,
            status: built.status ?? 'ok',
            ...(built.statusMessage ? { statusMessage: built.statusMessage } : {}),
            faceNames: [],
            edgeNames: [],
            bodyIds: [],
          };
          reports.push(passReport);
          if (canCache && plan.mode !== 'skip' && plan.stepKey && passReport.status !== 'error') {
            const entry = buildCachedStepEntry(
              prevBodies,
              bodies,
              prevBodyHashes ?? bodyHashes,
              passReport,
              undefined,
              adapter,
              0,
            );
            if (entry) newStepEntries.push({ key: plan.stepKey, entry });
          }
          if (canCache) {
            snapshots.push({
              key: prefixKeys[i],
              index: i,
              bodies: bodies.slice(),
              reports: reports.slice(),
              bodyHashes: snapshotHashes(),
            });
          }
          onFeatureProgress?.(i - hitIdx, totalRemaining);
          continue;
        }
        const touched: string[] = [];
        const prevById = new Map(bodies.map((b) => [b.bodyId, b]));
        const taken = new Set(built.bodies.map((body) => body.bodyId));
        bodies = built.bodies.flatMap((body) => {
          const prevBody = prevById.get(body.bodyId);
          // Untouched bodies keep their exact handle — skip expensive WASM lump splitting on all N-1 assembly bodies.
          if (prevBody && prevBody.shape === body.shape) return [body];
          const pieces = separateLumps(adapter, body, taken, prevBody?.shape);
          if (!built.touched.includes(body.bodyId)) return pieces;
          for (const piece of pieces) touched.push(piece.bodyId);
          return pieces;
        });
        if (stepBefore) {
          stepToolDeltas = built.toolDeltas?.length ? built.toolDeltas : undefined;
          featureHistory.set(feature.id, {
            before: stepBefore,
            after: bodies.slice(),
            ...(stepToolDeltas ? { toolDeltas: stepToolDeltas } : {}),
          });
        }
        const faceNameSet = new Set<string>();
        const edgeNameSet = new Set<string>();
        for (const tid of touched) {
          const nt = bodies.find((body) => body.bodyId === tid)?.nameTable;
          if (!nt) continue;
          for (const f of nt.faces.keys()) faceNameSet.add(f);
          for (const e of nt.edges.keys()) edgeNameSet.add(e);
        }
        const stepReport: FeatureReport = {
          id: feature.id,
          status: built.status ?? 'ok',
          ...(built.statusMessage ? { statusMessage: built.statusMessage } : {}),
          faceNames: [...faceNameSet],
          edgeNames: [...edgeNameSet],
          bodyIds: touched,
        };
        reports.push(stepReport);
        const stepKeyForHash = plan.stepKey || prefixKeys[i] || feature.id;
        const deltaEntry = buildCachedStepEntry(
          prevBodies,
          bodies,
          prevBodyHashes ?? bodyHashes,
          stepReport,
          plan.mode === 'spatial_cut' ? built.spatialProbe : undefined,
          adapter,
          0,
        );
        if (deltaEntry) {
          stampStepOutputBodyHashes(deltaEntry, bodyHashes, stepKeyForHash);
          if (canCache && plan.mode !== 'skip' && plan.stepKey && stepReport.status !== 'error') {
            newStepEntries.push({ key: plan.stepKey, entry: deltaEntry });
          }
        } else {
          for (let ti = 0; ti < touched.length; ti += 1) {
            bodyHashes.set(touched[ti]!, computeBodyOutputHash(stepKeyForHash, touched[ti]!, ti));
          }
        }
      } catch (err) {
        reports.push(failedReport(feature, err instanceof Error ? err.message : String(err), bodies));
      }
      if (canCache && !feature.id.startsWith('preview_')) {
        snapshots.push({
          key: prefixKeys[i],
          index: i,
          bodies: bodies.slice(),
          reports: reports.slice(),
          bodyHashes: snapshotHashes(),
          ...(stepToolDeltas?.length ? { toolDeltas: stepToolDeltas } : {}),
        });
      }
      onStepTiming?.(i, prefixKeys[i], performance.now() - stepStartedAt);
      onFeatureProgress?.(stepNum, totalRemaining, featureDetail);
    }

    return { bodies, features: reports, snapshots, newStepEntries, resolvedSketches };
  });

  const canonicalDoc =
    Object.keys(runResult.resolvedSketches).length > 0
      ? applyResolvedSketches(doc, runResult.resolvedSketches)
      : null;
  const canonicalKeys = canonicalDoc ? computePrefixKeys(canonicalDoc, limit) : null;

  if (canCache) {
    for (const item of runResult.newStepEntries) {
      adapter.setStepCache(item.key, item.entry);
    }
    const tipIdx = limit - 1;
    for (const snap of runResult.snapshots) {
      const isTip = snap.index === tipIdx;
      adapter.setPrefixCache(snap.key, snap.bodies, snap.reports, {
        ...(isTip ? { pinned: true } : {}),
        bodyHashes: snap.bodyHashes,
        ...(snap.toolDeltas?.length ? { toolDeltas: snap.toolDeltas } : {}),
      });
      const canonicalKey = canonicalKeys?.[snap.index];
      if (canonicalKey && canonicalKey !== snap.key) {
        adapter.setPrefixCache(canonicalKey, snap.bodies, snap.reports, {
          ...(isTip ? { pinned: true } : {}),
          bodyHashes: snap.bodyHashes,
        });
      }
    }
  }

  return {
    bodies: runResult.bodies,
    features: runResult.features,
    resolvedSketches: runResult.resolvedSketches,
    hitIndex: hitIdx,
  };
}

export function buildDocumentShapesWithMeta(
  doc: DocumentModel,
  adapter: SMLibKernelAdapter,
  bodyIds?: readonly string[],
): { shapes: ShapeHandle[]; bodyIds: string[]; bodyNames: string[] } {
  return adapter.withScope(() => {
    const { bodies } = buildDocumentBodies(doc, adapter);
    const rows = browserBodyRows(doc.bodies, bodies, 1);
    const filter = bodyIds && bodyIds.length > 0 ? new Set(bodyIds) : null;
    const shapes: ShapeHandle[] = [];
    const outBodyIds: string[] = [];
    const outBodyNames: string[] = [];
    for (let idx = 0; idx < bodies.length; idx += 1) {
      const b = bodies[idx];
      if (filter && !filter.has(b.bodyId)) continue;
      const name = rows[idx]?.name ?? doc.bodies[b.bodyId]?.name ?? '';
      shapes.push(name ? adapter.namedShape(b.shape, name) : b.shape);
      outBodyIds.push(b.bodyId);
      outBodyNames.push(name);
    }
    return { shapes, bodyIds: outBodyIds, bodyNames: outBodyNames };
  });
}

export function buildDocumentShapes(
  doc: DocumentModel,
  adapter: SMLibKernelAdapter,
  bodyIds?: readonly string[],
): ShapeHandle[] {
  return buildDocumentShapesWithMeta(doc, adapter, bodyIds).shapes;
}

export function regenerateDocument(
  doc: DocumentModel,
  adapter: SMLibKernelAdapter,
  onProgress?: (progress: number, detail?: string) => void,
  options?: RegenOptions,
): RegenResult {
  const started = performance.now();
  adapter.resetForgeUsed();
  let computedSteps = 0;
  const slowMilestones: { index: number; key: string; elapsedMs: number }[] = [];
  const collectTimings = Boolean(options?.bypassCache);
  const stepTimings: FeatureTiming[] = [];
  let anyForgeUsed = false;
  const limit = doc.rollbackIndex !== null ? doc.rollbackIndex : doc.features.length;
  const runBuild = () =>
    buildDocumentBodies(
      doc,
      adapter,
      (done, total, detail) => {
        onProgress?.(0.8 * (done / Math.max(1, total)), detail ?? `${done}/${total}`);
      },
      (index, prefixKey, elapsedMs) => {
        computedSteps += 1;
        if (collectTimings) {
          const stepForge = adapter.consumeForgeUsed();
          if (stepForge) anyForgeUsed = true;
          const feat = doc.features[index];
          if (feat && (elapsedMs >= 1 || feat.type !== 'sketch')) {
            stepTimings.push({
              name: feat.name || feat.type,
              type: feat.type,
              ms: elapsedMs,
              ...(stepForge ? { forge: true } : {}),
            });
          }
        }
        if (index < limit - 1 && elapsedMs >= SLOW_MILESTONE_THRESHOLD_MS) {
          slowMilestones.push({ index, key: prefixKey, elapsedMs });
        }
      },
      Boolean(options?.bypassCache),
    );
  const { bodies, features: reports, resolvedSketches, hitIndex } = options?.preview
    ? adapter.withPreviewIndexMode(runBuild)
    : runBuild();
  const usedForge = anyForgeUsed || adapter.consumeForgeUsed();
  const previewFailed =
    Boolean(options?.preview) &&
    reports.some((r) => r.id.startsWith('preview_') && r.status === 'error');
  const fullCacheHit =
    computedSteps === 0 && limit > 0 && hitIndex === limit - 1;
  // When the viewport already displays the exact tessellated mesh for this document's
  // recipe hash (`skipTessellateIfCacheHit`), reuse every body already present on screen
  // without re-tessellating — even if a milestone checkpoint replayed a downstream Move
  // or if a hidden body was omitted from the OPFS display mesh.
  const canReuseMatchingTip =
    Boolean(options?.skipTessellateIfCacheHit) &&
    !previewFailed &&
    (fullCacheHit || (limit > 0 && bodies.length > 0));
  const useFastDragTess =
    Boolean(options?.fastTess) ||
    (Boolean(options?.preview) &&
      reports.some(
        (r) =>
          r.id === 'preview_face_pull' ||
          r.id === 'preview_fillet' ||
          r.id === 'preview_chamfer',
      ));

  const preservedBodyIds: string[] = [];
  const preservedBodies: BuiltBody[] = [];
  const bodiesToTessellate: BuiltBody[] = [];
  if (!previewFailed && !options?.skipTessellate) {
    const known = options?.knownBodyIds;
    const preserveShapes = options?.preserveIfSameShape;
    for (const body of bodies) {
      const preservedByTipHash = Boolean(
        canReuseMatchingTip && (!known || known.size === 0 || known.has(body.bodyId)),
      );
      const preservedBySameShape = Boolean(
        preserveShapes && preserveShapes.get(body.bodyId) === body.shape,
      );
      if (preservedByTipHash || preservedBySameShape) {
        preservedBodyIds.push(body.bodyId);
        preservedBodies.push(body);
      } else {
        bodiesToTessellate.push(body);
      }
    }
  }
  const reusedCachedSolids =
    Boolean(options?.skipTessellate) ||
    (!previewFailed &&
      bodies.length > 0 &&
      bodiesToTessellate.length === 0 &&
      preservedBodyIds.length === bodies.length);

  const tessStarted = performance.now();
  const allTessCached =
    !useFastDragTess &&
    bodiesToTessellate.length > 0 &&
    bodiesToTessellate.every((b) => adapter.hasCachedTessellation(b.shape));
  if (allTessCached && !previewFailed && !reusedCachedSolids) {
    onProgress?.(0.92, 'Updating display…');
  }
  const totalAssemblyBodies = Math.max(1, bodies.length);
  const solids: TessellatedSolid[] =
    previewFailed || reusedCachedSolids
      ? []
      : bodiesToTessellate.map((body, idx) => {
          const totalToTess = Math.max(1, bodiesToTessellate.length);
          const bodyLabel = totalToTess > 1 ? `Body ${idx + 1}/${totalToTess}` : '';
          if (!allTessCached) {
            onProgress?.(
              0.8 + 0.18 * (idx / totalToTess),
              bodyLabel ? `Tessellating ${bodyLabel}` : 'Tessellating faces…',
            );
          }
          const tess = useFastDragTess
            ? adapter.tessellateDragPreview(body.bodyId, body.shape)
            : adapter.tessellateSolid(
                body.bodyId,
                body.shape,
                body.nameTable,
                (doneFaces, totalFaces) => {
                  const frac = (idx + doneFaces / Math.max(1, totalFaces)) / totalToTess;
                  onProgress?.(
                    0.8 + 0.18 * frac,
                    bodyLabel
                      ? `${bodyLabel} · Face ${doneFaces}/${totalFaces}`
                      : `Tessellating face ${doneFaces}/${totalFaces}`,
                  );
                },
                { assemblyBodyCount: totalAssemblyBodies },
              );
          if (!allTessCached) {
            onProgress?.(
              0.8 + 0.18 * ((idx + 1) / totalToTess),
              bodyLabel ? `Tessellating ${bodyLabel}` : 'Finalizing mesh…',
            );
          }
          return tess;
        });
  const tessTimeMs = performance.now() - tessStarted;

  if (!previewFailed && !reusedCachedSolids) {
    const resolvedDoc =
      Object.keys(resolvedSketches).length > 0
        ? (applyResolvedSketches(doc, resolvedSketches) ?? doc)
        : doc;
    const resolvedCtx = parameterContext(resolvedDoc);
    const M = getManifold();
    applyImportedMeshBodiesToSolids(resolvedDoc, limit, resolvedCtx, solids, reports, M);
    if (M) {
      applyMeshFeaturesToSolids(M, resolvedDoc, limit, resolvedCtx, solids, reports);
    }
  }
  const solveTimeMs = performance.now() - started;
  let checkpointBytes: Uint8Array | undefined;
  let checkpointKeys: string[] | undefined;
  let buildCheckpoint: (() => { checkpointBytes: Uint8Array; checkpointKeys: string[] } | null) | undefined;
  const hasImport = doc.features.some((f) => f && !f.suppressed && f.type === 'solid.import');
  if (
    (options?.captureCheckpoint || options?.deferCheckpoint) &&
    (computedSteps > 0 || options?.forceCheckpoint) &&
    doc.rollbackIndex === null &&
    bodies.length > 0 &&
    limit > 0 &&
    (options?.forceCheckpoint || solveTimeMs >= CHECKPOINT_MIN_SOLVE_MS || hitIndex >= 0 || doc.features.length >= 4 || hasImport)
  ) {
    const runCheckpoint = (): { checkpointBytes: Uint8Array; checkpointKeys: string[] } | null => {
      const rawKeys = computePrefixKeys(doc, limit);
      const canonicalDoc =
        Object.keys(resolvedSketches).length > 0
          ? (applyResolvedSketches(doc, resolvedSketches) ?? doc)
          : doc;
      const keys = canonicalDoc === doc ? rawKeys : computePrefixKeys(canonicalDoc, limit);
      const tipIndex = limit - 1;
      const tipKey = keys[tipIndex];
      const snaps: CheckpointSnapshotData[] = [];
      const withAliasKey = (snap: CheckpointSnapshotData, idx: number): CheckpointSnapshotData => {
        const rawKey = rawKeys[idx];
        if (rawKey && rawKey !== snap.prefixKey) {
          return { ...snap, prefixKey: `${snap.prefixKey}\n${rawKey}` };
        }
        return snap;
      };
      // Pick up to MAX_DISK_MILESTONES intermediate checkpoints:
      // 1) slowest computed features (>= 600ms), 2) previous hitIndex if mid-timeline,
      // 3) evenly spaced milestones for long timelines (>= 16 features) so mid-timeline edits
      //    never replay from step 0 after a refresh.
      const milestoneIndices = new Set<number>();
      if (slowMilestones.length > 0) {
        const topSlow = slowMilestones
          .slice()
          .sort((a, b) => b.elapsedMs - a.elapsedMs)
          .slice(0, MAX_DISK_MILESTONES);
        for (const m of topSlow) {
          if (m.index >= 0 && m.index < tipIndex) milestoneIndices.add(m.index);
        }
      }
      if (hitIndex >= 0 && hitIndex < tipIndex && milestoneIndices.size < MAX_DISK_MILESTONES) {
        milestoneIndices.add(hitIndex);
      }
      if (limit >= SPACED_MILESTONE_MIN_FEATURES && milestoneIndices.size < MAX_DISK_MILESTONES) {
        const slots = MAX_DISK_MILESTONES;
        const stride = Math.max(4, Math.floor(limit / (slots + 1)));
        for (let idx = stride - 1; idx < tipIndex && milestoneIndices.size < MAX_DISK_MILESTONES; idx += stride) {
          milestoneIndices.add(idx);
        }
      }
      // Always export the tip snapshot first so it is guaranteed to be included even if
      // exporting extra milestones hits the time budget on huge designs.
      const tipSnap =
        (tipKey ? adapter.exportPrefixCheckpoint(tipKey, tipIndex) : null) ??
        (rawKeys[tipIndex] && rawKeys[tipIndex] !== tipKey
          ? adapter.exportPrefixCheckpoint(rawKeys[tipIndex], tipIndex)
          : null);
      const milestoneSnaps: CheckpointSnapshotData[] = [];
      const sortedMilestones = [...milestoneIndices].sort((a, b) => b - a);
      const milestoneDeadline = performance.now() + 1500;
      for (const mIdx of sortedMilestones) {
        if (performance.now() > milestoneDeadline) break;
        const mKey = keys[mIdx];
        if (!mKey || mKey === tipKey) continue;
        const snap = adapter.exportPrefixCheckpoint(mKey, mIdx);
        if (snap) milestoneSnaps.push(withAliasKey(snap, mIdx));
      }
      milestoneSnaps.reverse();
      for (const s of milestoneSnaps) snaps.push(s);
      if (tipSnap) snaps.push(withAliasKey(tipSnap, tipIndex));
      if (snaps.length > 0) {
        const encoded = encodeBrepCheckpoint(snaps, options?.checkpointStamp ?? currentGeometryStamp());
        if (encoded.byteLength > 0) {
          return {
            checkpointBytes: encoded,
            checkpointKeys: [...new Set(snaps.flatMap((s) => s.prefixKey.split('\n').filter(Boolean)))],
          };
        }
      }
      return null;
    };
    if (options?.deferCheckpoint && !options?.captureCheckpoint) {
      buildCheckpoint = runCheckpoint;
    } else {
      const built = runCheckpoint();
      if (built) {
        checkpointBytes = built.checkpointBytes;
        checkpointKeys = built.checkpointKeys;
      }
    }
  }
  const memory = adapter.getMemoryUsage();
  return {
    solids,
    features: reports,
    solveTimeMs,
    memoryUsedMb: memory ? memory.used / (1024 * 1024) : 0,
    ...(Object.keys(resolvedSketches).length > 0 ? { resolvedSketches } : {}),
    ...(checkpointBytes ? { checkpointBytes } : {}),
    ...(checkpointKeys ? { checkpointKeys } : {}),
    ...(buildCheckpoint ? { buildCheckpoint } : {}),
    ...(reusedCachedSolids ? { reusedCachedSolids: true } : {}),
    ...(preservedBodyIds.length > 0 ? { preservedBodyIds } : {}),
    ...(bodies.length > 0 ? { solidOrder: bodies.map((b) => b.bodyId), builtBodies: bodies } : {}),
    ...(preservedBodies.length > 0
      ? { hydratedBodyNameTables: preservedBodies.map((b) => ({ bodyId: b.bodyId, nameTable: b.nameTable })) }
      : reusedCachedSolids && bodies.length > 0
        ? { hydratedBodyNameTables: bodies.map((b) => ({ bodyId: b.bodyId, nameTable: b.nameTable })) }
        : {}),
    ...(usedForge ? { usedForge: true } : {}),
    ...(collectTimings ? { stepTimings, tessTimeMs } : {}),
    hitIndex,
    computedSteps,
  };
}

function failedReport(feature: FeatureNode, message: string, bodies: BuiltBody[]): FeatureReport {
  const names = bodies[0]?.nameTable;
  return {
    id: feature.id,
    status: 'error',
    statusMessage: message,
    faceNames: names ? [...names.faces.keys()] : [],
    edgeNames: names ? [...names.edges.keys()] : [],
    bodyIds: [],
  };
}

type ShapeBBox = {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
};

function bboxOverlapVolume(a: ShapeBBox, b: ShapeBBox): number {
  const dx = Math.max(0, Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x));
  const dy = Math.max(0, Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y));
  const dz = Math.max(0, Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z));
  return dx * dy * dz;
}

function bboxVolume(b: ShapeBBox): number {
  return (
    Math.max(0, b.max.x - b.min.x) *
    Math.max(0, b.max.y - b.min.y) *
    Math.max(0, b.max.z - b.min.z)
  );
}

/** A cut or disjoint join can leave two solids that share no face. Each one is a body of its own. */
function separateLumps(
  adapter: SMLibKernelAdapter,
  body: BuiltBody,
  taken: Set<string>,
  prevShape?: ShapeHandle,
): BuiltBody[] {
  const lumps = adapter.lumps(body.shape);
  if (!lumps || lumps.length <= 1) return [body];
  const withVol = lumps
    .map((item) => {
      let vol = 0;
      try {
        vol = adapter.volume(item.shape);
      } catch {
        vol = 0;
      }
      return { shape: item.shape, vol };
    })
    .sort((a, b) => b.vol - a.vol);
  const largest = withVol[0]?.vol ?? 0;
  const kept = withVol.filter(
    (item, idx) => idx === 0 || item.vol >= 1e-3 || largest <= 1.0 || item.vol >= largest * 1e-6,
  );
  if (kept.length === 1) {
    return [{ bodyId: body.bodyId, shape: kept[0].shape, nameTable: adapter.index(kept[0].shape) }];
  }

  // If the body already existed before this feature ran (e.g. disjoint Join extrude adding a
  // second separate solid), keep `body.bodyId` on the lump that best matches the previous body's
  // bounding box so a larger newly created body never steals Body1's ID, color, or print profile.
  if (prevShape) {
    try {
      const prevBox = adapter.bbox(prevShape);
      const prevBoxVol = bboxVolume(prevBox);
      if (prevBoxVol > 1e-6) {
        let bestIdx = 0;
        let bestScore = -1;
        for (let i = 0; i < kept.length; i += 1) {
          const lb = adapter.bbox(kept[i]!.shape);
          const inter = bboxOverlapVolume(prevBox, lb);
          const union = prevBoxVol + bboxVolume(lb) - inter;
          const iou = union > 1e-9 ? inter / union : 0;
          if (iou > bestScore + 1e-6) {
            bestScore = iou;
            bestIdx = i;
          }
        }
        if (bestScore > 0.05 && bestIdx > 0) {
          const [matched] = kept.splice(bestIdx, 1);
          kept.unshift(matched!);
        }
      }
    } catch {
      // Fall back to volume ordering if bbox lookup fails.
    }
  }

  return kept.map((item, index) => ({
    bodyId: index === 0 ? body.bodyId : nextLumpId(body.bodyId, taken),
    shape: item.shape,
    nameTable: adapter.index(item.shape),
  }));
}

function nextLumpId(root: string, taken: Set<string>): string {
  let n = 2;
  let id = `${root}#${n}`;
  while (taken.has(id)) {
    n += 1;
    id = `${root}#${n}`;
  }
  taken.add(id);
  return id;
}
