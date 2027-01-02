/**
 * Geometry Web Worker
 * Runs SMLib WASM and the CAD regeneration pipeline off the main thread.
 */
import {
  KernelExportOptions,
  RefinedRegionPatch,
  RegionRefinementTarget,
  SMLibKernelAdapter,
  TessellatedSolid,
} from './adapter';
import { DocumentModel } from '../core/document/types';
import type { NameTable } from '../core/naming/names';
import {
  compressSidecarBytes,
  decodeBrepCheckpointWithStamp,
  maybeDecompressSidecarBytes,
  type StoredCheckpointStamp,
} from '../core/io/brepCheckpoint';
import { currentGeometryStamp, documentFeatureTypes, geometryStaleness } from './geometryVersion';
import { readDesignCheckpoint } from '../core/io/designLibrary';
import { isMeshImportFilename } from '../core/io/meshImport';
import { prewarmMeshImports } from './meshImportEval';
import { splitStepIntoShards, type StepShard } from './stepShard';
import type { StepShardWorkerBodyResult } from './stepShardWorker';
import { loadCachedCheckpoint, saveCachedCheckpoint } from '../session/meshCache';
import {
  buildDocumentBodies,
  buildDocumentShapesWithMeta,
  computePrefixKeys,
  FeatureReport,
  regenerateDocument,
} from './regen';
import { ensureSketchSolver } from '../sketch/solver';
import { syncWorkerPlugins } from '../plugins/pluginEval';
import type { WorkerPluginPayload } from '../plugins/types';
import { bodyPrintUpAxis } from '../print/printProfiles';
import {
  applyMeshFeaturesToSolids,
  ensureManifold,
  getManifold,
} from './meshBoolean';
import { applyResolvedSketches } from '../core/document/resolvedSketches';
import { parameterContext } from '../core/expressions/parameters';
import { printMeshesFromSolids, type PrintMesh } from '../print/printMesh';
import type { RawBbox } from '../fusion/bodyMatch';
import type { ResolvedTessQuality } from './tessQuality';
import type { FilletEdgeRef } from '../solid/fillet';
import { resolveFilletEdges } from '../solid/filletEval';
import { documentWithRealizedThreads } from '../solid/thread';

const adapter = new SMLibKernelAdapter();
let isInitialized = false;
let initPromise: Promise<void> | null = null;

async function ensureWorkerInitialized(): Promise<void> {
  if (isInitialized) return;
  if (!initPromise) {
    initPromise = Promise.all([adapter.init(), ensureSketchSolver(), ensureManifold()])
      .then(() => {
        isInitialized = true;
      })
      .catch((err) => {
        initPromise = null;
        throw err;
      });
  }
  await initPromise;
}

export interface WorkerRegenRequest {
  type: 'REGEN_DOCUMENT';
  document: DocumentModel;
  generation: number;
  preview?: boolean;
  skipTessellateIfCacheHit?: boolean;
  /** Skip solid tessellation completely (Sketch Walker Fast Run intermediate steps). */
  skipTessellate?: boolean;
  /** Body IDs currently held on the main thread so unchanged bodies skip tessellation & transfer. */
  knownBodyIds?: string[];
  bypassCache?: boolean;
  fastTess?: boolean;
}

/** Rebuild feature reports only. The result is not a preview and not a committed mesh. */
export interface WorkerProbeRequest {
  type: 'PROBE_DOCUMENT';
  requestId: number;
  document: DocumentModel;
}

export interface WorkerExportRequest {
  type: 'EXPORT_FILE';
  requestId: number;
  document: DocumentModel;
  filename: string;
  options?: KernelExportOptions;
  bodyIds?: string[];
}

export interface WorkerPrintMeshRequest {
  type: 'PRINT_MESHES';
  requestId: number;
  document: DocumentModel;
  bodyIds: string[];
  angle: number;
  tolerance: number | null;
}

export interface WorkerPreviewImportRequest {
  type: 'PREVIEW_IMPORT_FILE';
  requestId: number;
  filename: string;
  dataBase64: string;
}

export interface WorkerTessellateDocRequest {
  type: 'TESSELLATE_DOCUMENT';
  requestId: number;
  document: DocumentModel;
}

export interface WorkerRefineRegionRequest {
  type: 'REFINE_REGION';
  requestId: number;
  generation: number;
  document: DocumentModel;
  targets: RegionRefinementTarget[];
  tolerance: number;
  angleDeg: number;
}

export interface WorkerExportImportedBodyRequest {
  type: 'EXPORT_IMPORTED_BODY';
  requestId: number;
  stepFilename: string;
  dataBase64: string;
  bodyIndex?: number;
  bodyIndices?: number[];
  targetBboxes?: (RawBbox | null)[];
  outFilename: string;
  options?: KernelExportOptions;
}

export interface WorkerFindMaxFilletOptions {
  filletType?: 'constant' | 'twoDistances' | 'chordLength' | 'variable';
  distance2?: number;
  continuity?: 'circular' | 'G2' | 'G3' | 'custom' | 'print';
  printFlip?: boolean;
  printAngle?: number;
  printUpAxis?: readonly [number, number, number];
  fullness?: number;
  skew?: number;
  cornerFlavor?: 'patch' | 'mitre' | 'setback';
  concentricWall?: boolean;
  concentricWallRef?: 'outer' | 'inner';
  propagate?: boolean;
  loHintMm?: number;
  hiHintMm?: number;
}

export interface WorkerFindMaxFilletRequest {
  type: 'FIND_MAX_FILLET';
  requestId: number;
  document: DocumentModel;
  edges: FilletEdgeRef[];
  options?: WorkerFindMaxFilletOptions;
}

export interface WorkerPreviewFacePullRequest {
  type: 'PREVIEW_FACE_PULL';
  generation: number;
  document: DocumentModel;
  bodyId: string;
  faceName: string;
  distance: number;
  at?: [number, number, number];
  operation: 'join' | 'cut' | 'new';
}

export interface WorkerSetTessQualityRequest {
  type: 'SET_TESS_QUALITY';
  quality: ResolvedTessQuality;
}

export interface WorkerSyncPluginsRequest {
  type: 'SYNC_PLUGINS';
  plugins: WorkerPluginPayload[];
}

export interface WorkerSetParallelStepRequest {
  type: 'SET_PARALLEL_STEP_CAPABLE';
  enabled: boolean;
}

export interface WorkerStepPoolResponse {
  type: 'STEP_POOL_RESPONSE';
  requestId: number;
  bodies?: StepShardWorkerBodyResult[];
  error?: string;
}

export type WorkerRequest =
  | WorkerRegenRequest
  | WorkerProbeRequest
  | WorkerExportRequest
  | WorkerPrintMeshRequest
  | WorkerPreviewImportRequest
  | WorkerTessellateDocRequest
  | WorkerExportImportedBodyRequest
  | WorkerRefineRegionRequest
  | WorkerFindMaxFilletRequest
  | WorkerPreviewFacePullRequest
  | WorkerSetTessQualityRequest
  | WorkerSyncPluginsRequest
  | WorkerSetParallelStepRequest
  | WorkerStepPoolResponse;

export interface WorkerRegenResponse {
  type: 'REGEN_RESULT';
  generation: number;
  solids: TessellatedSolid[];
  features: FeatureReport[];
  solveTimeMs: number;
  memoryUsedMb: number;
  error?: string;
  preview?: boolean;
  resolvedSketches?: Record<string, Record<string, unknown>>;
  checkpointBytes?: Uint8Array;
  reusedCachedSolids?: boolean;
  preservedBodyIds?: string[];
  solidOrder?: string[];
  hydratedBodyNameTables?: Array<{ bodyId: string; nameTable: NameTable }>;
  usedForge?: boolean;
  coldBenchmark?: boolean;
  stepTimings?: Array<{ name: string; type: string; ms: number; forge?: boolean }>;
  tessTimeMs?: number;
  checkpointStatus?: string;
  /**
   * Set when this rebuild reused geometry from a checkpoint made by another kernel or
   * geometry epoch. Cleared by a full rebuild (`bypassCache`) of the whole timeline.
   */
  checkpointStale?: CheckpointStaleInfo;
}

export interface CheckpointStaleInfo {
  docId: string;
  storedVersion: string | null;
  storedEpoch: number | null;
  currentVersion: string;
  currentEpoch: number;
  /** Geometry changes since the checkpoint that touch this design's features. */
  reasons: string[];
}

export interface WorkerProbeResponse {
  type: 'PROBE_RESULT';
  requestId: number;
  features: FeatureReport[];
  error?: string;
}

export interface WorkerExportResponse {
  type: 'EXPORT_RESULT';
  requestId: number;
  data?: Uint8Array | string;
  exportedBodyIds?: string[];
  exportedBodyNames?: string[];
  error?: string;
}

export interface WorkerPrintMeshResponse {
  type: 'PRINT_MESHES_RESULT';
  requestId: number;
  meshes?: PrintMesh[];
  error?: string;
}

export interface WorkerPrintMeshProgressResponse {
  type: 'PRINT_MESHES_PROGRESS';
  requestId: number;
  progress: number;
  detail: string;
}

export interface WorkerPreviewImportResponse {
  type: 'PREVIEW_IMPORT_RESULT';
  requestId: number;
  solids?: TessellatedSolid[];
  error?: string;
}

export interface WorkerTessellateDocResponse {
  type: 'TESSELLATE_DOC_RESULT';
  requestId: number;
  solids?: TessellatedSolid[];
  error?: string;
}

export interface WorkerRefineRegionResponse {
  type: 'REFINE_REGION_RESULT';
  requestId: number;
  generation: number;
  patches?: RefinedRegionPatch[];
  error?: string;
}

export interface WorkerMaxFilletResponse {
  type: 'MAX_FILLET_RESULT';
  requestId: number;
  maxRadiusMm: number;
  error?: string;
}

export interface WorkerRegenProgress {
  type: 'REGEN_PROGRESS';
  generation: number;
  progress: number;
  detail?: string;
  preview?: boolean;
}

export interface WorkerPreviewFacePullResponse {
  type: 'PREVIEW_FACE_PULL_RESULT';
  generation: number;
  bodyId: string;
  operation: 'join' | 'cut' | 'new';
  solid?: TessellatedSolid;
  solveTimeMs: number;
  error?: string;
}

export interface WorkerReadyResponse {
  type: 'WORKER_READY';
}

export interface WorkerCheckpointReadyResponse {
  type: 'CHECKPOINT_READY';
  generation: number;
  docId: string;
  checkpointBytes: Uint8Array;
}

export interface WorkerStepPoolRequest {
  type: 'STEP_POOL_REQUEST';
  requestId: number;
  generation: number;
  filename: string;
  shards: StepShard[];
  totalBodiesHint: number;
  heal: boolean;
  tessQuality: ResolvedTessQuality;
}

export type WorkerResponse =
  | WorkerReadyResponse
  | WorkerCheckpointReadyResponse
  | WorkerStepPoolRequest
  | WorkerRegenResponse
  | WorkerRegenProgress
  | WorkerProbeResponse
  | WorkerExportResponse
  | WorkerPrintMeshResponse
  | WorkerPrintMeshProgressResponse
  | WorkerPreviewImportResponse
  | WorkerTessellateDocResponse
  | WorkerRefineRegionResponse
  | WorkerMaxFilletResponse
  | WorkerPreviewFacePullResponse;

interface NodeCheckpointStore {
  loadByDocId: (docId: string) => Uint8Array | null;
  loadByPrefixKeys: (prefixKeys: readonly string[]) => Uint8Array | null;
  save: (docId: string, prefixKeys: readonly string[], bytes: Uint8Array) => void;
}

function getNodeCheckpointStore(): NodeCheckpointStore | null {
  const g = globalThis as unknown as { __KERNO_NODE_CHECKPOINT_STORE__?: NodeCheckpointStore };
  return g.__KERNO_NODE_CHECKPOINT_STORE__ ?? null;
}

type HydrationOutcome =
  | { kind: 'ram-hit' }
  | { kind: 'restored'; source: string; matchedTip: boolean; hydrated: number; total: number }
  | { kind: 'miss'; reason: 'no-file' | 'key-mismatch' | 'corrupt' | 'deserialize-failed' };

/** Tip prefix keys already persisted to durable storage (OPFS / host disk) in this worker session. */
const persistedTipKeys = new Set<string>();
const pendingCheckpointTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Designs whose RAM cache holds geometry hydrated from a checkpoint that a later geometry
 * change affects, keyed by document id. Checkpoints saved for them keep the old stamp until
 * a full rebuild.
 */
const staleCheckpointDocs = new Map<string, { stamp: StoredCheckpointStamp; reasons: string[] }>();

async function hydrateCheckpointsForDoc(
  doc: DocumentModel,
  onRestoring?: (done?: number, total?: number) => void,
): Promise<HydrationOutcome> {
  const limit = doc.rollbackIndex !== null ? doc.rollbackIndex : doc.features.length;
  const prefixKeys = computePrefixKeys(doc, limit);
  const tipKey = limit > 0 ? prefixKeys[limit - 1] : undefined;
  if (tipKey && adapter.getPrefixCache(tipKey)) return { kind: 'ram-hit' };
  // When the immediate parent prefix is already hot in memory (e.g. adding/editing/probing
  // the tip feature), OPFS/IDB cannot have a newer snapshot than RAM — skip disk I/O and decompression.
  const parentKey = limit >= 2 ? prefixKeys[limit - 2] : undefined;
  if (parentKey && adapter.getPrefixCache(parentKey)) return { kind: 'ram-hit' };

  const prefixKeySet = new Set(prefixKeys);
  let lastMissReason: 'no-file' | 'key-mismatch' | 'corrupt' | 'deserialize-failed' = 'no-file';
  let notifiedRestoring = false;

  const tryHydrateBytes = async (
    rawCkpt: Uint8Array | null,
    source: string,
    durableForDoc: boolean,
  ): Promise<HydrationOutcome | null> => {
    if (!rawCkpt || rawCkpt.byteLength === 0) return null;
    const plain = await maybeDecompressSidecarBytes(rawCkpt);
    const decoded = decodeBrepCheckpointWithStamp(plain);
    const snaps = decoded?.snapshots;
    if (!decoded || !snaps || snaps.length === 0) {
      console.warn(`[gcad:checkpoint] corrupt/unreadable checkpoint from ${source} for ${doc.id}`);
      if (lastMissReason === 'no-file') lastMissReason = 'corrupt';
      return null;
    }
    const matchingSnaps = snaps.filter(
      (snap) =>
        !snap.reports.some((r) => r.status === 'error') &&
        snap.prefixKey.split('\n').some((k) => k.length > 0 && prefixKeySet.has(k)),
    );
    if (matchingSnaps.length === 0) {
      console.info(
        `[gcad:checkpoint] stale/mismatched checkpoint from ${source} for ${doc.id} (${snaps.length} snap(s), 0 key matches)`,
      );
      lastMissReason = 'key-mismatch';
      return null;
    }
    if (!notifiedRestoring) {
      notifiedRestoring = true;
      onRestoring?.();
    }
    const hydrated = adapter.hydratePrefixCheckpoints(matchingSnaps, (done, total) => {
      onRestoring?.(done, total);
    });
    if (hydrated > 0) {
      const staleness = doc.id ? geometryStaleness(decoded.stamp, documentFeatureTypes(doc)) : null;
      if (doc.id && staleness?.stale) {
        staleCheckpointDocs.set(doc.id, { stamp: decoded.stamp, reasons: staleness.reasons });
        console.info(
          `[gcad:checkpoint] ${source} checkpoint for ${doc.id} was built with Kernos ${decoded.stamp.kernosVersion ?? 'unknown'} / epoch ${decoded.stamp.geometryEpoch ?? 'unknown'} — rebuild offered (${staleness.reasons.join('; ')})`,
        );
      }
      const matchedTip = Boolean(tipKey && adapter.getPrefixCache(tipKey));
      if (matchedTip && tipKey && durableForDoc) {
        persistedTipKeys.add(tipKey);
      }
      console.info(
        `[gcad:checkpoint] hydrated ${hydrated}/${matchingSnaps.length} matching snapshot(s) from ${source} for ${doc.id}${matchedTip ? ' (tip hit)' : ' (milestone)'}`,
      );
      return { kind: 'restored', source, matchedTip, hydrated, total: matchingSnaps.length };
    }
    console.warn(
      `[gcad:checkpoint] failed to deserialize ${matchingSnaps.length} matching snapshot(s) from ${source} for ${doc.id}`,
    );
    lastMissReason = 'deserialize-failed';
    return null;
  };

  let bestPartial: HydrationOutcome | null = null;
  try {
    const nodeStore = getNodeCheckpointStore();
    const sources: Array<{ load: () => Promise<Uint8Array | null>; name: string; durable: boolean }> = [];
    if (nodeStore && doc.id) {
      sources.push({ load: async () => nodeStore.loadByDocId(doc.id), name: 'node-doc', durable: true });
    }
    if (nodeStore && prefixKeys.length > 0) {
      sources.push({ load: async () => nodeStore.loadByPrefixKeys(prefixKeys), name: 'node-pk', durable: true });
    }
    if (doc.id) {
      sources.push({ load: () => readDesignCheckpoint(doc.id), name: 'opfs', durable: true });
    }
    if (prefixKeys.length > 0) {
      sources.push({ load: () => loadCachedCheckpoint(prefixKeys), name: 'idb', durable: false });
    }

    for (const src of sources) {
      if (tipKey && adapter.getPrefixCache(tipKey)) break;
      const raw = await src.load();
      const outcome = await tryHydrateBytes(raw, src.name, src.durable);
      if (outcome && outcome.kind === 'restored') {
        if (outcome.matchedTip) return outcome;
        if (!bestPartial) bestPartial = outcome;
      }
    }
  } catch (err) {
    console.warn(`[gcad:checkpoint] hydration error for ${doc.id}:`, err);
  }
  return bestPartial ?? { kind: 'miss', reason: lastMissReason };
}

let latestFullRegenGen = 0;
let latestFullRegenDocId: string | null = null;
let parallelStepCapable = false;
/**
 * Tracks the exact live B-Rep `ShapeHandle` for each body currently displayed on the main thread
 * (committed at full quality) so previews and single-body edits skip re-tessellating untouched bodies.
 */
const mainThreadBodyShapes = new Map<string, { docId: string; shape: import('./adapter').ShapeHandle }>();
let nextStepPoolRequestId = 1;
const pendingStepPoolRequests = new Map<
  number,
  {
    resolve: (bodies: StepShardWorkerBodyResult[]) => void;
    reject: (err: Error) => void;
  }
>();

const PARALLEL_STEP_MIN_BYTES = 2 * 1024 * 1024;

function decodeBase64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function requestParallelStepPool(
  generation: number,
  filename: string,
  shards: StepShard[],
  totalBodiesHint: number,
  heal: boolean,
): Promise<StepShardWorkerBodyResult[]> {
  const requestId = nextStepPoolRequestId++;
  const transfer: Transferable[] = [];
  for (const s of shards) {
    if (s.bytes.byteOffset === 0 && s.bytes.byteLength === s.bytes.buffer.byteLength) {
      transfer.push(s.bytes.buffer);
    }
  }
  return new Promise<StepShardWorkerBodyResult[]>((resolve, reject) => {
    pendingStepPoolRequests.set(requestId, { resolve, reject });
    const req: WorkerStepPoolRequest = {
      type: 'STEP_POOL_REQUEST',
      requestId,
      generation,
      filename,
      shards,
      totalBodiesHint,
      heal,
      tessQuality: adapter.getTessQuality(),
    };
    self.postMessage(req, { transfer });
  });
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const data = event.data;

  if (data.type === 'SET_PARALLEL_STEP_CAPABLE') {
    parallelStepCapable = Boolean(data.enabled);
    return;
  }

  if (data.type === 'STEP_POOL_RESPONSE') {
    const pending = pendingStepPoolRequests.get(data.requestId);
    if (!pending) return;
    pendingStepPoolRequests.delete(data.requestId);
    if (data.error || !data.bodies) {
      pending.reject(new Error(data.error || 'Parallel STEP pool returned no bodies.'));
    } else {
      pending.resolve(data.bodies);
    }
    return;
  }

  if (data.type === 'REGEN_DOCUMENT') {
    if (!data.preview && data.generation > latestFullRegenGen) {
      latestFullRegenGen = data.generation;
      latestFullRegenDocId = data.document.id;
    }
    const startTime = performance.now();

    try {
      const wasInit = isInitialized;
      if (!isInitialized) {
        if (!data.preview) {
          self.postMessage({
            type: 'REGEN_PROGRESS',
            generation: data.generation,
            progress: 0.08,
            detail: 'kernel',
          } satisfies WorkerRegenProgress);
        }
        await ensureWorkerInitialized();
      }

      // Hydrate persisted binary B-Rep checkpoints before running the scope so restored
      // handles stay alive in prefixCache across downstream timeline edits.
      let hydration: HydrationOutcome = { kind: 'ram-hit' };
      if (!data.bypassCache) {
        hydration = await hydrateCheckpointsForDoc(data.document, (done, total) => {
          if (!data.preview) {
            const frac =
              done != null && total && total > 0 ? 0.25 + 0.35 * Math.min(1, done / total) : 0.25;
            self.postMessage({
              type: 'REGEN_PROGRESS',
              generation: data.generation,
              progress: frac,
              detail: done != null && total && total >= 16 ? `Restoring ${done}/${total}…` : 'Restoring',
            } satisfies WorkerRegenProgress);
          }
        });
      }
      if (!data.preview && !wasInit) {
        self.postMessage({
          type: 'REGEN_PROGRESS',
          generation: data.generation,
          progress: 0.65,
          detail: 'Rebuilding',
        } satisfies WorkerRegenProgress);
      }

      const docLimit =
        data.document.rollbackIndex !== null ? data.document.rollbackIndex : data.document.features.length;
      const docPrefixKeys = docLimit > 0 ? computePrefixKeys(data.document, docLimit) : [];
      const docTipKey = docLimit > 0 ? docPrefixKeys[docLimit - 1] : undefined;
      const needsDurableCheckpoint = Boolean(
        !data.preview &&
          !data.fastTess &&
          data.document.rollbackIndex === null &&
          docTipKey &&
          !persistedTipKeys.has(docTipKey),
      );
      // A full cold rebuild of the whole timeline replaces every hydrated entry, so its
      // checkpoint carries the current stamp and overwrites the stale file.
      const freshFullRebuild = Boolean(
        data.bypassCache && !data.preview && !data.fastTess && data.document.rollbackIndex === null,
      );
      const staleEntry = freshFullRebuild ? undefined : staleCheckpointDocs.get(data.document.id);
      const staleStamp = staleEntry?.stamp;

      const base = wasInit ? 0.1 : 0.65;
      let lastProgressPost = 0;
      let lastDetail: string | undefined;
      await prewarmMeshImports(data.document);

      // Pre-warm B-Rep STEP/IGES/BREP imports asynchronously with an explicit event-loop
      // yield before synchronous WASM parsing so the lower-right progress bar always paints
      // the active filename + size instead of appearing stuck at 10% with no step detail.
      if (!data.preview && docLimit > 0) {
        let hitIdx = -1;
        if (!data.bypassCache) {
          for (let i = docPrefixKeys.length - 1; i >= 0; i -= 1) {
            if (adapter.getPrefixCache(docPrefixKeys[i]!)) {
              hitIdx = i;
              break;
            }
          }
        }
        const pendingBrepImports = data.document.features
          .slice(hitIdx + 1, docLimit)
          .filter((f) => {
            if (!f || f.suppressed || f.type !== 'solid.import') return false;
            const fn = typeof f.params.filename === 'string' ? f.params.filename : '';
            const b64 = typeof f.params.dataBase64 === 'string' ? f.params.dataBase64 : '';
            return Boolean(fn && b64 && !isMeshImportFilename(fn) && !adapter.hasCachedImport(b64, fn));
          });
        for (let idx = 0; idx < pendingBrepImports.length; idx += 1) {
          const imp = pendingBrepImports[idx]!;
          const fn = String(imp.params.filename);
          const b64 = String(imp.params.dataBase64);
          const approxBytes = b64.length * 0.75;
          const approxMb = approxBytes / (1024 * 1024);
          const sizeTag = approxMb >= 1 ? ` (${approxMb.toFixed(1)} MB)` : '';
          const parsePct = Math.min(0.45, base + 0.08 + 0.25 * (idx / Math.max(1, pendingBrepImports.length)));
          const lowerFn = fn.toLowerCase();
          const isStepFile = lowerFn.endsWith('.step') || lowerFn.endsWith('.stp') || lowerFn.endsWith('.p21');

          // For large (>= 2 MB) multi-body STEP assemblies in multi-core browsers, shard
          // the STEP file and build + tessellate across a temporary Web Worker pool.
          let hydratedParallel = false;
          if (parallelStepCapable && isStepFile && approxBytes >= PARALLEL_STEP_MIN_BYTES) {
            self.postMessage({
              type: 'REGEN_PROGRESS',
              generation: data.generation,
              progress: Math.max(0.12, parsePct * 0.5),
              detail: `Analyzing STEP assembly: ${fn}${sizeTag}…`,
            } satisfies WorkerRegenProgress);
            await new Promise((r) => setTimeout(r, 0));
            try {
              const rawBytes = decodeBase64ToBytes(b64);
              const targetShards = rawBytes.byteLength >= 15 * 1024 * 1024 ? 32 : 16;
              const plan = splitStepIntoShards(rawBytes, targetShards);
              if (plan && plan.shards.length >= 2) {
                const heal = rawBytes.byteLength <= 12 * 1024 * 1024;
                const prebuilt = await requestParallelStepPool(
                  data.generation,
                  fn,
                  plan.shards,
                  plan.totalBodyRoots,
                  heal,
                );
                self.postMessage({
                  type: 'REGEN_PROGRESS',
                  generation: data.generation,
                  progress: 0.85,
                  detail: `Hydrating 0/${prebuilt.length.toLocaleString()} bodies…`,
                } satisfies WorkerRegenProgress);
                await new Promise((r) => setTimeout(r, 0));
                const count = adapter.hydratePrebuiltImport(b64, fn, prebuilt, (done, total) => {
                  self.postMessage({
                    type: 'REGEN_PROGRESS',
                    generation: data.generation,
                    progress: 0.85 + 0.11 * (done / Math.max(1, total)),
                    detail: `Hydrating ${done.toLocaleString()}/${total.toLocaleString()} bodies…`,
                  } satisfies WorkerRegenProgress);
                });
                if (count > 0) {
                  hydratedParallel = true;
                }
              }
            } catch (err) {
              console.warn('[gcad:step-pool] falling back to single-worker import:', err);
            }
          }

          if (hydratedParallel) continue;

          self.postMessage({
            type: 'REGEN_PROGRESS',
            generation: data.generation,
            progress: parsePct,
            detail: `Parsing B-Rep: ${fn}${sizeTag}…`,
          } satisfies WorkerRegenProgress);
          await new Promise((r) => setTimeout(r, 0));
          try {
            const parsed = adapter.importBodiesFromBase64(b64, fn, imp.id);
            self.postMessage({
              type: 'REGEN_PROGRESS',
              generation: data.generation,
              progress: Math.min(0.62, parsePct + 0.22),
              detail: `Parsed ${parsed.length} ${parsed.length === 1 ? 'body' : 'bodies'} — tessellating…`,
            } satisfies WorkerRegenProgress);
            await new Promise((r) => setTimeout(r, 0));
          } catch {
            // Recorded in failedImportCache or surfaced cleanly by feature evaluator.
          }
        }
      }

      const knownBodyIdSet =
        !data.bypassCache && data.knownBodyIds && data.knownBodyIds.length > 0
          ? new Set(data.knownBodyIds)
          : undefined;
      const preserveIfSameShape =
        !data.bypassCache && knownBodyIdSet
          ? (() => {
              const map = new Map<string, import('./adapter').ShapeHandle>();
              for (const bodyId of knownBodyIdSet) {
                const entry = mainThreadBodyShapes.get(bodyId);
                if (entry && entry.docId === data.document.id) {
                  map.set(bodyId, entry.shape);
                }
              }
              return map.size > 0 ? map : undefined;
            })()
          : undefined;

      const rebuilt = regenerateDocument(
        data.document,
        adapter,
        (p, detail) => {
          if (data.preview) return;
          const now = performance.now();
          const isImportantPhase = detail !== lastDetail && Boolean(detail?.startsWith('Parsing '));
          if (!isImportantPhase && now - lastProgressPost < 30 && p < 0.8) return;
          lastProgressPost = now;
          lastDetail = detail;
          self.postMessage({
            type: 'REGEN_PROGRESS',
            generation: data.generation,
            progress: base + (0.98 - base) * Math.max(0, Math.min(1, p)),
            ...(detail ? { detail } : {}),
          } satisfies WorkerRegenProgress);
        },
        {
          deferCheckpoint: !data.preview && !data.fastTess,
          forceCheckpoint: needsDurableCheckpoint || freshFullRebuild,
          ...(staleStamp ? { checkpointStamp: staleStamp } : {}),
          preview: Boolean(data.preview),
          skipTessellateIfCacheHit: Boolean(data.skipTessellateIfCacheHit && !data.preview && !data.bypassCache),
          skipTessellate: Boolean(data.skipTessellate && !data.preview && !data.bypassCache),
          ...(knownBodyIdSet ? { knownBodyIds: knownBodyIdSet } : {}),
          ...(preserveIfSameShape ? { preserveIfSameShape } : {}),
          bypassCache: Boolean(data.bypassCache),
          fastTess: Boolean(data.fastTess),
        },
      );

      // Record full-quality live handles now held by the main thread so future previews
      // and single-body edits skip re-tessellating every untouched body.
      if (!data.preview && !rebuilt.error && rebuilt.builtBodies) {
        if (!data.fastTess) {
          mainThreadBodyShapes.clear();
          for (const b of rebuilt.builtBodies) {
            mainThreadBodyShapes.set(b.bodyId, { docId: data.document.id, shape: b.shape });
          }
        } else {
          // During fast variable drags, keep only untouched high-res handles; let drag-tessellated
          // bodies upgrade to full quality once the drag ends.
          const preservedSet = new Set(rebuilt.preservedBodyIds ?? []);
          for (const b of rebuilt.builtBodies) {
            if (!preservedSet.has(b.bodyId)) {
              mainThreadBodyShapes.delete(b.bodyId);
            }
          }
        }
      }

      if (data.skipTessellateIfCacheHit && !data.preview && !data.bypassCache && !rebuilt.reusedCachedSolids) {
        console.info(
          `[gcad:cache] worker partially/fully tessellated ${data.document.id} (hitIndex=${rebuilt.hitIndex}, computedSteps=${rebuilt.computedSteps}, preserved=${rebuilt.preservedBodyIds?.length ?? 0}, tessellated=${rebuilt.solids.length})`,
        );
      }

      let checkpointStatus: string | undefined;
      if (!data.preview && !data.bypassCache && docLimit > 0) {
        if (hydration.kind === 'restored') {
          checkpointStatus =
            rebuilt.hitIndex === docLimit - 1
              ? `Checkpoint hit (${hydration.source})`
              : `Checkpoint ${(rebuilt.hitIndex ?? 0) + 1}/${docLimit} (${hydration.source})`;
        } else if (hydration.kind === 'miss' && (rebuilt.computedSteps ?? 0) > 0) {
          checkpointStatus = `Checkpoint miss (${hydration.reason})`;
        }
      }

      if (freshFullRebuild) staleCheckpointDocs.delete(data.document.id);
      const currentStamp = currentGeometryStamp();
      const checkpointStale: CheckpointStaleInfo | undefined =
        staleEntry && !data.preview
          ? {
              docId: data.document.id,
              storedVersion: staleEntry.stamp.kernosVersion,
              storedEpoch: staleEntry.stamp.geometryEpoch,
              currentVersion: currentStamp.kernosVersion,
              currentEpoch: currentStamp.geometryEpoch,
              reasons: staleEntry.reasons,
            }
          : undefined;

      const response: WorkerRegenResponse = {
        type: 'REGEN_RESULT',
        generation: data.generation,
        solids: rebuilt.solids,
        features: rebuilt.features,
        solveTimeMs: rebuilt.solveTimeMs,
        memoryUsedMb: rebuilt.memoryUsedMb,
        preview: data.preview,
        ...(rebuilt.resolvedSketches ? { resolvedSketches: rebuilt.resolvedSketches } : {}),
        ...(rebuilt.reusedCachedSolids ? { reusedCachedSolids: true } : {}),
        ...(rebuilt.preservedBodyIds ? { preservedBodyIds: rebuilt.preservedBodyIds } : {}),
        ...(rebuilt.solidOrder ? { solidOrder: rebuilt.solidOrder } : {}),
        ...(rebuilt.hydratedBodyNameTables
          ? { hydratedBodyNameTables: rebuilt.hydratedBodyNameTables }
          : {}),
        ...(rebuilt.usedForge ? { usedForge: true } : {}),
        ...(data.bypassCache ? { coldBenchmark: true } : {}),
        ...(rebuilt.stepTimings ? { stepTimings: rebuilt.stepTimings } : {}),
        ...(rebuilt.tessTimeMs !== undefined ? { tessTimeMs: rebuilt.tessTimeMs } : {}),
        ...(checkpointStatus ? { checkpointStatus } : {}),
        ...(checkpointStale ? { checkpointStale } : {}),
      };

      // Collect transferable Float32Arrays / Uint32Arrays
      const transferables: Transferable[] = [];
      for (const s of rebuilt.solids) {
        for (const f of s.faces) {
          transferables.push(f.positions.buffer, f.normals.buffer, f.indices.buffer);
        }
        for (const edge of s.edges) {
          transferables.push(edge.points.buffer);
        }
      }

      self.postMessage(response, { transfer: transferables });

      // Serialize & persist B-Rep checkpoint after posting the mesh so the viewport renders first.
      // Debounce per document so rapid multi-step walks (e.g. 91-step Fusion walks) only serialize
      // and gzip ONE checkpoint when the walk settles instead of 91 full B-Rep snapshots in a row.
      const prevCkptTimer = pendingCheckpointTimers.get(data.document.id);
      if (prevCkptTimer !== undefined) {
        clearTimeout(prevCkptTimer);
        pendingCheckpointTimers.delete(data.document.id);
      }
      if (!data.preview && rebuilt.buildCheckpoint) {
        const buildCkpt = rebuilt.buildCheckpoint;
        const ckptGen = data.generation;
        const ckptDocId = data.document.id;
        // Give the user a short window to orient/Move a freshly imported large assembly
        // before locking the worker thread to serialize + gzip a large B-Rep checkpoint.
        const ckptDelayMs = rebuilt.solids.length >= 16 ? 2500 : 1200;
        const timer = setTimeout(() => {
          pendingCheckpointTimers.delete(ckptDocId);
          // Only skip if a newer regen for the SAME document superseded this one; never drop
          // a finished checkpoint just because the user switched to a different design tab.
          if (ckptGen < latestFullRegenGen && latestFullRegenDocId === ckptDocId) return;
          try {
            const built = buildCkpt();
            if (!built || built.checkpointBytes.byteLength === 0 || built.checkpointKeys.length === 0) {
              console.warn(`[gcad:checkpoint] skipped saving checkpoint for ${ckptDocId} (no serializable snapshot)`);
              return;
            }
            const ckptKeys = built.checkpointKeys;
            if (docTipKey) persistedTipKeys.add(docTipKey);
            for (const k of ckptKeys) {
              if (k === docTipKey) persistedTipKeys.add(k);
            }
            const rawLen = built.checkpointBytes.byteLength;
            void compressSidecarBytes(built.checkpointBytes)
              .then((gz) => {
                const nodeStore = getNodeCheckpointStore();
                if (nodeStore) {
                  nodeStore.save(ckptDocId, ckptKeys, gz);
                  console.info(
                    `[gcad:checkpoint] saved host disk checkpoint (${rawLen} B raw -> ${gz.byteLength} B gz, ${ckptKeys.length} key(s)) for ${ckptDocId}`,
                  );
                }
                const idbCopy = new Uint8Array(gz.byteLength);
                idbCopy.set(gz);
                void saveCachedCheckpoint(ckptKeys, idbCopy)
                  .then(() => {
                    if (!nodeStore) {
                      console.info(
                        `[gcad:checkpoint] saved local idb checkpoint (${rawLen} B raw -> ${gz.byteLength} B gz, ${ckptKeys.length} key(s)) for ${ckptDocId}`,
                      );
                    }
                  })
                  .catch((err) => {
                    console.warn(`[gcad:checkpoint] failed to save local idb checkpoint:`, err);
                  });
                const ckptMsg: WorkerCheckpointReadyResponse = {
                  type: 'CHECKPOINT_READY',
                  generation: ckptGen,
                  docId: ckptDocId,
                  checkpointBytes: gz,
                };
                self.postMessage(ckptMsg, { transfer: [gz.buffer] });
              })
              .catch((err) => {
                console.warn(`[gcad:checkpoint] failed to compress/save checkpoint:`, err);
              });
          } catch (err) {
            console.warn(`[gcad:checkpoint] deferred checkpoint build failed:`, err);
          }
        }, ckptDelayMs);
        pendingCheckpointTimers.set(ckptDocId, timer);
      }
    } catch (err: any) {
      self.postMessage({
        type: 'REGEN_RESULT',
        generation: data.generation,
        solids: [],
        features: [],
        solveTimeMs: performance.now() - startTime,
        memoryUsedMb: 0,
        error: err?.message || String(err),
        preview: data.preview,
      });
    }
    return;
  }

  if (data.type === 'PROBE_DOCUMENT') {
    const probeStart = performance.now();
    const pendingCkpt = pendingCheckpointTimers.get(data.document.id);
    if (pendingCkpt !== undefined) {
      clearTimeout(pendingCkpt);
      pendingCheckpointTimers.delete(data.document.id);
    }
    try {
      if (!isInitialized) {
        await ensureWorkerInitialized();
      }
      await hydrateCheckpointsForDoc(data.document);
      // If the worker was freshly restarted before this probe, seed `mainThreadBodyShapes`
      // from the hydrated parent prefix so the follow-up committed REGEN still skips
      // tessellating untouched assembly bodies.
      if (mainThreadBodyShapes.size === 0 && data.document.features.length >= 2) {
        const parentLimit =
          data.document.rollbackIndex !== null
            ? Math.max(0, data.document.rollbackIndex - 1)
            : data.document.features.length - 1;
        if (parentLimit > 0) {
          const parentKeys = computePrefixKeys(data.document, parentLimit);
          const parentCached = adapter.getPrefixCache(parentKeys[parentLimit - 1]!);
          if (parentCached && parentCached.bodies.length > 0) {
            for (const b of parentCached.bodies) {
              mainThreadBodyShapes.set(b.bodyId, { docId: data.document.id, shape: b.shape });
            }
          }
        }
      }
      const { features } = buildDocumentBodies(data.document, adapter);
      const probeMs = performance.now() - probeStart;
      if (probeMs >= 500) {
        console.info(`[gcad:probe] PROBE_DOCUMENT took ${probeMs.toFixed(0)} ms (${data.document.features.length} feat)`);
      }
      const response: WorkerProbeResponse = {
        type: 'PROBE_RESULT',
        requestId: data.requestId,
        features,
      };
      self.postMessage(response);
    } catch (err: any) {
      self.postMessage({
        type: 'PROBE_RESULT',
        requestId: data.requestId,
        features: [],
        error: err?.message || String(err),
      } satisfies WorkerProbeResponse);
    }
    return;
  }

  if (data.type === 'FIND_MAX_FILLET') {
    try {
      if (!isInitialized) {
        await ensureWorkerInitialized();
      }
      await hydrateCheckpointsForDoc(data.document);
      const { bodies } = buildDocumentBodies(data.document, adapter);
      if (!bodies.length || data.edges.length === 0) {
        self.postMessage({
          type: 'MAX_FILLET_RESULT',
          requestId: data.requestId,
          maxRadiusMm: 0,
        } satisfies WorkerMaxFilletResponse);
        return;
      }
      const edgesByBody = new Map<string, typeof data.edges>();
      for (const ref of data.edges) {
        const host =
          bodies.find((b) => b.bodyId === ref.body) ??
          (bodies.length === 1 ? bodies[0] : undefined);
        if (!host) {
          self.postMessage({
            type: 'MAX_FILLET_RESULT',
            requestId: data.requestId,
            maxRadiusMm: 0,
            error: 'Fillet needs the solid that owns the edge.',
          } satisfies WorkerMaxFilletResponse);
          return;
        }
        const list = edgesByBody.get(host.bodyId) ?? [];
        list.push(ref);
        edgesByBody.set(host.bodyId, list);
      }
      let minMaxRadius = Infinity;
      let firstError: string | undefined;
      for (const [bodyId, group] of edgesByBody) {
        const host = bodies.find((b) => b.bodyId === bodyId)!;
        const resolved = resolveFilletEdges(host, group);
        const budgetMs =
          data.options?.loHintMm && data.options?.hiHintMm && data.options.hiHintMm > data.options.loHintMm
            ? 900
            : 450;
        const printUpAxis = bodyPrintUpAxis(data.document.bodies[bodyId]);
        const found = adapter.findMaxFilletRadius(host.shape, resolved.names, budgetMs, {
          ...data.options,
          ...(data.options?.continuity === 'print' ? { printUpAxis: data.options.printUpAxis ?? printUpAxis } : {}),
        });
        if (found.error && !firstError) firstError = found.error;
        if (found.maxRadiusMm < minMaxRadius) minMaxRadius = found.maxRadiusMm;
      }
      const maxRadiusMm = Number.isFinite(minMaxRadius) ? minMaxRadius : 0;
      self.postMessage({
        type: 'MAX_FILLET_RESULT',
        requestId: data.requestId,
        maxRadiusMm,
        ...(firstError ? { error: firstError } : {}),
      } satisfies WorkerMaxFilletResponse);
    } catch (err: any) {
      self.postMessage({
        type: 'MAX_FILLET_RESULT',
        requestId: data.requestId,
        maxRadiusMm: 0,
        error: err?.message || String(err),
      } satisfies WorkerMaxFilletResponse);
    }
    return;
  }

  if (data.type === 'SET_TESS_QUALITY') {
    const prevQ = adapter.getTessQuality();
    adapter.setTessQuality(data.quality);
    if (prevQ.overallTol !== data.quality.overallTol || prevQ.overallAngle !== data.quality.overallAngle) {
      mainThreadBodyShapes.clear();
    }
    return;
  }

  if (data.type === 'SYNC_PLUGINS') {
    syncWorkerPlugins(data.plugins);
    return;
  }

  if (data.type === 'EXPORT_FILE') {
    try {
      if (!isInitialized) {
        await ensureWorkerInitialized();
      }
      const exportDoc = documentWithRealizedThreads(data.document, data.bodyIds);
      await hydrateCheckpointsForDoc(exportDoc);
      const { exported, exportedBodyIds, exportedBodyNames } = adapter.withScope(() => {
        const built = buildDocumentShapesWithMeta(exportDoc, adapter, data.bodyIds);
        return {
          exported: adapter.exportShapesToFile(built.shapes, data.filename, data.options),
          exportedBodyIds: built.bodyIds,
          exportedBodyNames: built.bodyNames,
        };
      });
      const response: WorkerExportResponse = {
        type: 'EXPORT_RESULT',
        requestId: data.requestId,
        data: exported,
        exportedBodyIds,
        exportedBodyNames,
      };
      const transferables: Transferable[] =
        exported instanceof Uint8Array ? [exported.buffer] : [];
      self.postMessage(response, { transfer: transferables });
    } catch (err: any) {
      self.postMessage({
        type: 'EXPORT_RESULT',
        requestId: data.requestId,
        error: err?.message || String(err),
      } satisfies WorkerExportResponse);
    }
  }

  if (data.type === 'PRINT_MESHES') {
    const postPrintProgress = (progress: number, detail: string) => {
      self.postMessage({
        type: 'PRINT_MESHES_PROGRESS',
        requestId: data.requestId,
        progress,
        detail,
      } satisfies WorkerPrintMeshProgressResponse);
    };
    try {
      const totalRequested = data.bodyIds.length;
      const bodyScope = totalRequested === 1 ? '1 body' : `${totalRequested} bodies`;
      postPrintProgress(0.05, `Preparing ${bodyScope} · Initializing kernel…`);
      if (!isInitialized) {
        await ensureWorkerInitialized();
      }
      postPrintProgress(0.1, `Preparing ${bodyScope} · Checking document…`);
      // Realize deferred threads via exact B-Rep ONLY for the requested/selected bodies
      // (skipping hidden bodies) so 3D Print matches Modeled B-Rep 100% identically!
      const printDoc = documentWithRealizedThreads(data.document, data.bodyIds);
      await hydrateCheckpointsForDoc(printDoc);
      const meshes = adapter.withScope(() => {
        const { bodies, features: printReports, resolvedSketches } = buildDocumentBodies(
          printDoc,
          adapter,
          (done, total, detail) => {
            const frac = total > 0 ? done / total : 1;
            postPrintProgress(
              0.12 + frac * 0.58,
              detail
                ? `${bodyScope} · ${detail} (${done}/${total})`
                : `${bodyScope} · Building geometry (${done}/${total})…`,
            );
          },
        );
        const wanted = new Set(data.bodyIds);
        const printLimit =
          printDoc.rollbackIndex !== null ? printDoc.rollbackIndex : printDoc.features.length;
        const resolvedPrintDoc =
          Object.keys(resolvedSketches).length > 0
            ? (applyResolvedSketches(printDoc, resolvedSketches) ?? printDoc)
            : printDoc;
        const solids: TessellatedSolid[] = [];
        const wantedBodies = bodies.filter((b) => wanted.has(b.bodyId));
        for (let bi = 0; bi < wantedBodies.length; bi += 1) {
          const body = wantedBodies[bi]!;
          const bodyLabel = printDoc.bodies[body.bodyId]?.name || body.bodyId;
          postPrintProgress(
            0.72 + (bi / Math.max(1, wantedBodies.length)) * 0.22,
            `Body ${bi + 1} of ${wantedBodies.length} · Tessellating ${bodyLabel}…`,
          );
          solids.push(
            adapter.tessellatePrintSolid(
              body.bodyId,
              body.shape,
              body.nameTable,
              data.tolerance,
              data.angle,
            ),
          );
        }
        const M = getManifold();
        if (M) {
          postPrintProgress(0.95, `${bodyScope} · Applying mesh features…`);
          applyMeshFeaturesToSolids(
            M,
            resolvedPrintDoc,
            printLimit,
            parameterContext(resolvedPrintDoc),
            solids,
            printReports,
          );
        }
        postPrintProgress(0.98, `${bodyScope} · Finalizing print meshes…`);
        return printMeshesFromSolids(solids, data.bodyIds) ?? [];
      });
      const response: WorkerPrintMeshResponse = {
        type: 'PRINT_MESHES_RESULT',
        requestId: data.requestId,
        meshes,
      };
      const transferables: Transferable[] = [];
      for (const mesh of meshes) transferables.push(mesh.positions.buffer, mesh.indices.buffer);
      self.postMessage(response, { transfer: transferables });
    } catch (err: any) {
      self.postMessage({
        type: 'PRINT_MESHES_RESULT',
        requestId: data.requestId,
        error: err?.message || String(err),
      } satisfies WorkerPrintMeshResponse);
    }
    return;
  }

  if (data.type === 'PREVIEW_IMPORT_FILE') {
    try {
      if (!isInitialized) {
        await ensureWorkerInitialized();
      }
      // Run outside withScope so importCache retains the parsed B-rep handles for workspace insertion.
      const imported = adapter.importBodiesFromBase64(data.dataBase64, data.filename, 'asset_preview');
      const solids = imported.map((item, idx) =>
        adapter.tessellatePreviewSolid(`asset_preview_${idx}`, item.shape, item.nameTable),
      );
      const response: WorkerPreviewImportResponse = {
        type: 'PREVIEW_IMPORT_RESULT',
        requestId: data.requestId,
        solids,
      };
      const transferables: Transferable[] = [];
      for (const s of solids) {
        for (const f of s.faces) transferables.push(f.positions.buffer, f.normals.buffer, f.indices.buffer);
        for (const edge of s.edges) transferables.push(edge.points.buffer);
      }
      self.postMessage(response, { transfer: transferables });
    } catch (err: any) {
      self.postMessage({
        type: 'PREVIEW_IMPORT_RESULT',
        requestId: data.requestId,
        error: err?.message || String(err),
      } satisfies WorkerPreviewImportResponse);
    }
    return;
  }

  if (data.type === 'EXPORT_IMPORTED_BODY') {
    try {
      if (!isInitialized) {
        await ensureWorkerInitialized();
      }
      const imported = adapter.importBodiesFromBase64(
        data.dataBase64,
        data.stepFilename,
        'asset_preview',
      );
      let shapes: NonNullable<(typeof imported)[number]>['shape'][] = [];
      if (Array.isArray(data.targetBboxes) && data.targetBboxes.some(Boolean)) {
        const importedBoxes = imported.map((item) => {
          try {
            const box = adapter.bbox(item.shape);
            return {
              center: [
                (box.min.x + box.max.x) * 0.5,
                (box.min.y + box.max.y) * 0.5,
                (box.min.z + box.max.z) * 0.5,
              ] as const,
              size: [
                box.max.x - box.min.x,
                box.max.y - box.min.y,
                box.max.z - box.min.z,
              ] as const,
            };
          } catch {
            return null;
          }
        });
        const usedImported = new Set<number>();
        const fallbackList = Array.isArray(data.bodyIndices) ? data.bodyIndices : [];
        for (let k = 0; k < data.targetBboxes.length; k += 1) {
          const tb = data.targetBboxes[k];
          if (tb) {
            const tc = [
              (tb.min[0] + tb.max[0]) * 0.5,
              (tb.min[1] + tb.max[1]) * 0.5,
              (tb.min[2] + tb.max[2]) * 0.5,
            ];
            const ts = [
              tb.max[0] - tb.min[0],
              tb.max[1] - tb.min[1],
              tb.max[2] - tb.min[2],
            ];
            let bestIdx = -1;
            let bestScore = Infinity;
            for (let i = 0; i < importedBoxes.length; i += 1) {
              if (usedImported.has(i)) continue;
              const ib = importedBoxes[i];
              if (!ib) continue;
              const dc = Math.hypot(ib.center[0] - tc[0], ib.center[1] - tc[1], ib.center[2] - tc[2]);
              const ds = Math.hypot(ib.size[0] - ts[0], ib.size[1] - ts[1], ib.size[2] - ts[2]);
              const score = dc + ds * 2;
              if (score < bestScore) {
                bestScore = score;
                bestIdx = i;
              }
            }
            if (bestIdx >= 0) {
              usedImported.add(bestIdx);
              shapes.push(imported[bestIdx]!.shape);
              continue;
            }
          }
          const fb = fallbackList[k];
          if (fb !== undefined && imported[fb] && !usedImported.has(fb)) {
            usedImported.add(fb);
            shapes.push(imported[fb]!.shape);
          }
        }
      } else {
        const wantedIndices =
          Array.isArray(data.bodyIndices) && data.bodyIndices.length > 0
            ? data.bodyIndices
            : data.bodyIndex !== undefined
              ? [data.bodyIndex]
              : [];
        shapes = wantedIndices
          .map((idx) => imported[idx]?.shape)
          .filter((s): s is NonNullable<typeof s> => Boolean(s));
      }
      if (shapes.length === 0) {
        throw new Error(`No matching visible bodies were found in ${data.stepFilename}.`);
      }
      const exported = adapter.withScope(() =>
        adapter.exportShapesToFile(shapes, data.outFilename, data.options),
      );
      const response: WorkerExportResponse = {
        type: 'EXPORT_RESULT',
        requestId: data.requestId,
        data: exported,
      };
      const transferables: Transferable[] =
        exported instanceof Uint8Array ? [exported.buffer] : [];
      self.postMessage(response, { transfer: transferables });
    } catch (err: any) {
      self.postMessage({
        type: 'EXPORT_RESULT',
        requestId: data.requestId,
        error: err?.message || String(err),
      } satisfies WorkerExportResponse);
    }
    return;
  }

  if (data.type === 'TESSELLATE_DOCUMENT') {
    try {
      if (!isInitialized) {
        await ensureWorkerInitialized();
      }
      await hydrateCheckpointsForDoc(data.document);
      const { solids, reports, resolvedSketches } = adapter.withScope(() => {
        const built = buildDocumentBodies(data.document, adapter);
        return {
          solids: built.bodies.map((body) =>
            adapter.tessellateSolid(body.bodyId, body.shape, body.nameTable),
          ),
          reports: built.features,
          resolvedSketches: built.resolvedSketches,
        };
      });
      const M = getManifold();
      if (M) {
        const limit =
          data.document.rollbackIndex !== null ? data.document.rollbackIndex : data.document.features.length;
        const resolvedDoc =
          Object.keys(resolvedSketches).length > 0
            ? (applyResolvedSketches(data.document, resolvedSketches) ?? data.document)
            : data.document;
        applyMeshFeaturesToSolids(M, resolvedDoc, limit, parameterContext(resolvedDoc), solids, reports);
      }
      const response: WorkerTessellateDocResponse = {
        type: 'TESSELLATE_DOC_RESULT',
        requestId: data.requestId,
        solids,
      };
      const transferables: Transferable[] = [];
      for (const s of solids) {
        for (const f of s.faces) transferables.push(f.positions.buffer, f.normals.buffer, f.indices.buffer);
        for (const edge of s.edges) transferables.push(edge.points.buffer);
      }
      self.postMessage(response, { transfer: transferables });
    } catch (err: any) {
      self.postMessage({
        type: 'TESSELLATE_DOC_RESULT',
        requestId: data.requestId,
        error: err?.message || String(err),
      } satisfies WorkerTessellateDocResponse);
    }
    return;
  }

  if (data.type === 'REFINE_REGION') {
    try {
      if (!isInitialized) {
        await ensureWorkerInitialized();
      }
      await hydrateCheckpointsForDoc(data.document);
      const patches = adapter.withScope(() => {
        const { bodies } = buildDocumentBodies(data.document, adapter);
        return adapter.refineBodiesRegion(bodies, data.targets, data.tolerance, data.angleDeg);
      });
      const transferables: Transferable[] = [];
      for (const patch of patches) {
        for (const f of patch.faces) {
          transferables.push(f.positions.buffer, f.normals.buffer, f.indices.buffer);
        }
        for (const edge of patch.edges) {
          transferables.push(edge.points.buffer);
        }
      }
      self.postMessage(
        {
          type: 'REFINE_REGION_RESULT',
          requestId: data.requestId,
          generation: data.generation,
          patches,
        } satisfies WorkerRefineRegionResponse,
        { transfer: transferables },
      );
    } catch (err: any) {
      self.postMessage({
        type: 'REFINE_REGION_RESULT',
        requestId: data.requestId,
        generation: data.generation,
        error: err?.message || String(err),
      } satisfies WorkerRefineRegionResponse);
    }
    return;
  }

  if (data.type === 'PREVIEW_FACE_PULL') {
    const started = performance.now();
    const pendingCkpt = pendingCheckpointTimers.get(data.document.id);
    if (pendingCkpt !== undefined) {
      clearTimeout(pendingCkpt);
      pendingCheckpointTimers.delete(data.document.id);
    }
    try {
      if (!isInitialized) {
        await ensureWorkerInitialized();
      }
      await hydrateCheckpointsForDoc(data.document);
      const { bodies } = buildDocumentBodies(data.document, adapter);
      const targetBody = bodies.find((b) => b.bodyId === data.bodyId) ?? bodies[0];
      if (!targetBody) {
        throw new Error(`Body not found: ${data.bodyId}`);
      }
      const outBodyId = data.operation === 'new' ? `${data.bodyId}__preview_new` : targetBody.bodyId;
      const solid = adapter.previewFacePull(
        outBodyId,
        targetBody.shape,
        data.faceName,
        data.distance,
        data.at,
        data.operation,
      );
      const transferables: Transferable[] = [];
      for (const f of solid.faces) {
        transferables.push(f.positions.buffer, f.normals.buffer, f.indices.buffer);
      }
      for (const edge of solid.edges) {
        transferables.push(edge.points.buffer);
      }
      self.postMessage(
        {
          type: 'PREVIEW_FACE_PULL_RESULT',
          generation: data.generation,
          bodyId: data.bodyId,
          operation: data.operation,
          solid,
          solveTimeMs: performance.now() - started,
        } satisfies WorkerPreviewFacePullResponse,
        { transfer: transferables },
      );
    } catch (err: any) {
      self.postMessage({
        type: 'PREVIEW_FACE_PULL_RESULT',
        generation: data.generation,
        bodyId: data.bodyId,
        operation: data.operation,
        solveTimeMs: performance.now() - started,
        error: err?.message || String(err),
      } satisfies WorkerPreviewFacePullResponse);
    }
  }
};

self.postMessage({ type: 'WORKER_READY' } satisfies WorkerReadyResponse);
