/**
 * Kernel Worker Client (Main Thread)
 * Manages geometry worker lifecycle and triggers regenerations.
 */
import { create } from 'zustand';
import { DocumentModel } from '../core/document/types';
import { documentRecipeKey } from '../core/document/recipe';
import { useDocumentStore } from '../core/commands/store';
import { KernelExportOptions, RefinedRegionPatch, RegionRefinementTarget, TessellatedSolid } from './adapter';
import { DEFAULT_RESOLVED_TESS_QUALITY, type ResolvedTessQuality } from './tessQuality';
import type { WorkerPluginPayload } from '../plugins/types';
import type { RawBbox } from '../fusion/bodyMatch';
import type { PrintMesh } from '../print/printMesh';
import type {
  CheckpointStaleInfo,
  WorkerExportImportedBodyRequest,
  WorkerExportRequest,
  WorkerPreviewFacePullRequest,
  WorkerRegenResponse,
  WorkerResponse,
  WorkerStepPoolResponse,
  WorkerTessellateDocRequest,
} from './worker';
import { computeStepPoolWorkerCount, runStepShardPool } from './stepWorkerPool';
import type { StepShardWorkerBodyResult } from './stepShardWorker';
import { previewImportFileViaPreviewWorker } from './previewClient';
export type { TessellatedSolid };
import { reresolveSelection } from '../session/selection';
import { computeDocumentRecipeHash, saveCachedRegen } from '../session/meshCache';
import { writeDocumentDisplayMesh } from '../core/io/displayMesh';
import { compressSidecarBytes } from '../core/io/brepCheckpoint';
import { writeDesignCheckpoint } from '../core/io/designLibrary';
import { applyFilletPreviewResult, commitRegenState } from '../solid/filletPreview';
import type { FilletEdgeRef } from '../solid/fillet';
import { setAfterUserEdit, takeFailedCommit } from './failedEdit';
import { WorkerPostQueue } from './workerQueue';
import { usePerfLogStore } from '../session/perfLogStore';
import {
  type ComputeMode,
  type KernelWorkerLike,
  RemoteKernelWorker,
  readStoredComputeMode,
  writeStoredComputeMode,
} from './remoteWorker';

function describePreviewRegen(features: FeatureReport[]): string {
  for (let i = features.length - 1; i >= 0; i--) {
    const id = features[i]?.id ?? '';
    if (id.includes('fillet')) return 'Fillet (preview)';
    if (id.includes('chamfer')) return 'Chamfer (preview)';
    if (id.includes('shell')) return 'Shell (preview)';
    if (id.includes('hole')) return 'Hole (preview)';
    if (id.includes('face_pull') || id.includes('pull')) return 'Face Pull (preview)';
  }
  return 'B-Rep (preview)';
}

type FeatureReport = WorkerRegenResponse['features'][number];

let onSidecarsPersisted: ((designId: string) => void) | null = null;
/** Registers a listener invoked after display mesh / B-Rep checkpoint sidecars persist to OPFS. */
export function registerSidecarsPersistedHandler(handler: ((designId: string) => void) | null): void {
  onSidecarsPersisted = handler;
}

export interface KernelClientState {
  status: 'idle' | 'loading_worker' | 'loading_model' | 'ready' | 'regenerating' | 'error';
  solids: TessellatedSolid[];
  /** Last committed rebuild. Not written onto the document. */
  features: FeatureReport[];
  hydratedFromCache: boolean;
  /** Recipe the solids belong to. Set for a display picture and for a finished rebuild. */
  displayRecipeHash: string | null;
  /** True when the hydrated display picture includes hidden bodies (loaded from IndexedDB regen cache). */
  displayPictureIncludesHidden: boolean;
  previewSolids: TessellatedSolid[] | null;
  previewError: string | null;
  /** True while Sketch Walker Fast Run is executing intermediate steps (suppresses Viewport WebGL rebuilds). */
  headlessWalkActive: boolean;
  previewBusy: boolean;
  /** Enter has committed. The preview mesh stays until that rebuild's solids arrive. */
  previewCommitHeld: boolean;
  /** Feature edit rolled back the timeline; keep the currently rendered solid on screen until a real edit preview replaces it or edit closes. */
  previewEditHeld: boolean;
  /** True while commitGate is probing an edit before applying it. */
  commitProbing: boolean;
  /** Shown after a failed edit is cancelled. Cleared by the next user edit, not by the rebuild that follows the undo. */
  commitError: string | null;
  lastSolveTimeMs: number;
  memoryUsedMb: number;
  errorMessage: string | null;
  generation: number;
  progress: number | null;
  progressDetail: string | null;
  /** User's per-device preference: run locally in this browser or offload to the Host PC. */
  computeModePref: ComputeMode;
  /** Which compute backend is actively running right now. */
  computeBackend: ComputeMode;
  /** Optional Host PC name reported by `/__kerno_network`. */
  computeHostName: string | null;
  /** Set when remote compute disconnected and fell back to onboard WASM. */
  computeFallbackReason: string | null;
  /**
   * The last committed rebuild reused a checkpoint made by another Kernos version or
   * geometry epoch. The timeline's rebuild button pulses while this matches the open design.
   */
  geometryStale: CheckpointStaleInfo | null;

  initWorker: (forceLocal?: boolean, silentRecycle?: boolean) => void;
  setComputeMode: (mode: ComputeMode, hostName?: string | null) => void;
  setComputeHostName: (hostName: string | null) => void;
  hydrateCachedRegen: (solids: TessellatedSolid[], features: FeatureReport[]) => void;
  /** Show a saved picture. Picking and editing stay off until a rebuild replaces it. */
  showDisplayPicture: (solids: TessellatedSolid[], recipeHash: string, includesHidden?: boolean) => void;
  /** Clear stale solids immediately when switching to another design with no display picture. */
  clearForDocumentSwitch: () => void;
  regenerate: (doc: DocumentModel) => void;
  /** Terminates any slow in-flight rebuild for `doc` and starts a fresh rebuild (e.g. after cloud checkpoint arrives). */
  restartRegen: (doc: DocumentModel) => void;
  /** Rebuilds the entire document from feature #1 bypassing all prefix/checkpoint caches (cold benchmark). */
  benchmarkRegen: (doc: DocumentModel) => void;
  /** Toggle fast drag tessellation while actively sliding a variable slider; releasing upgrades mesh quality from cache. */
  setVariableDragActive: (active: boolean) => void;
  cancelRegen: () => void;
  cancelPreview: () => void;
  regeneratePreview: (doc: DocumentModel) => void;
  previewFacePull: (
    doc: DocumentModel,
    bodyId: string,
    faceName: string,
    distance: number,
    at?: [number, number, number],
    operation?: 'join' | 'cut' | 'new',
  ) => void;
  setTessQuality: (quality: ResolvedTessQuality) => void;
  syncPlugins: (plugins: WorkerPluginPayload[]) => void;
  clearPreview: () => void;
  holdPreview: () => void;
  /** Freeze the currently rendered solids in `previewSolids` across a feature-edit rollback so editing never flashes pre-feature geometry. */
  holdSolidsForEdit: (solids?: TessellatedSolid[]) => boolean;
  /** Drop the preview and remember why the edit was cancelled. The document is left unchanged. */
  failCommit: (message: string) => void;
}

export const PROBE_CANCELLED_MESSAGE = 'KERNO_PROBE_CANCELLED';
export function isProbeCancelledMessage(msg: string | null | undefined): boolean {
  return msg === PROBE_CANCELLED_MESSAGE;
}

let workerInstance: KernelWorkerLike | null = null;
const workerQueue = new WorkerPostQueue();
let currentGeneration = 0;
let activeTessQuality: ResolvedTessQuality = DEFAULT_RESOLVED_TESS_QUALITY;
let activeWorkerPlugins: WorkerPluginPayload[] = [];
let currentPreviewGeneration = 0;
let previewWorkerBusy = false;
let inFlightPreviewStartedAt = 0;
let inFlightMaxFilletStartedAt = 0;
/** True once the active worker has completed at least one WASM-backed call (prevents cold-boot kill loops). */
let workerWasmWarm = false;
let pendingPreviewDoc: DocumentModel | null = null;
let pendingPreviewGen = 0;
let pendingFacePullReq: Omit<WorkerPreviewFacePullRequest, 'type'> | null = null;
let minAcceptedFacePullGen = 0;
let lastDisplayedFacePullGen = 0;
let hasLoadedOnce = false;
let inFlightRegenActive = false;
let inFlightRegenDocId: string | null = null;
let inFlightRegenFeatureCount = 0;
let inFlightRegenStartedAt = 0;
/** True between `holdSolidsForEdit()` and the ensuing React-effect rollback `regenerate()` dispatch. */
let keepPreviewForEditRollback = false;
/** Regen generations belonging to an edit rollback whose completion must preserve `previewSolids`. */
const regenKeepsPreview = new Set<number>();
let pendingRegenDoc: DocumentModel | null;
pendingRegenDoc = null;
let pendingRegenGen = 0;
let pendingRegenSkipTess = false;
let pendingRegenFastTess = false;
let pendingRegenKnownBodyIds: string[] | undefined;

function mergeIncomingSolids(
  existingSolids: readonly TessellatedSolid[],
  data: Pick<
    WorkerRegenResponse,
    'solids' | 'reusedCachedSolids' | 'preservedBodyIds' | 'solidOrder' | 'hydratedBodyNameTables'
  >,
): TessellatedSolid[] {
  let merged: TessellatedSolid[];
  if (data.reusedCachedSolids && existingSolids.length > 0) {
    if (data.solidOrder && data.solidOrder.length > 0) {
      const existingById = new Map(existingSolids.map((s) => [s.bodyId, s]));
      const ordered: TessellatedSolid[] = [];
      const used = new Set<string>();
      for (const id of data.solidOrder) {
        const hit = existingById.get(id);
        if (hit) {
          ordered.push(hit);
          used.add(id);
        }
      }
      for (const s of existingSolids) {
        if (!used.has(s.bodyId)) ordered.push(s);
      }
      merged = ordered;
    } else {
      merged = existingSolids.slice();
    }
  } else if (data.preservedBodyIds && data.preservedBodyIds.length > 0 && existingSolids.length > 0) {
    const existingById = new Map(existingSolids.map((s) => [s.bodyId, s]));
    const freshById = new Map(data.solids.map((s) => [s.bodyId, s]));
    const order =
      data.solidOrder && data.solidOrder.length > 0
        ? data.solidOrder
        : [...data.preservedBodyIds, ...data.solids.map((s) => s.bodyId)];
    const out: TessellatedSolid[] = [];
    const seen = new Set<string>();
    for (const id of order) {
      if (seen.has(id)) continue;
      seen.add(id);
      const hit = freshById.get(id) ?? existingById.get(id);
      if (hit) out.push(hit);
    }
    for (const s of data.solids) {
      if (!seen.has(s.bodyId)) {
        seen.add(s.bodyId);
        out.push(s);
      }
    }
    merged = out;
  } else {
    merged = data.solids;
  }

  // Enrich any OPFS-hydrated solid lacking NameTables / pickTokens / face signatures from the
  // worker's hydrated checkpoint NameTables in ~2 ms instead of ever re-tessellating.
  if (
    data.hydratedBodyNameTables &&
    data.hydratedBodyNameTables.length > 0 &&
    merged.some(
      (s) =>
        !s.nameTable ||
        (s.nameTable.faces.size === 0 && s.nameTable.unnamedFaces.length === 0) ||
        s.faces.some((f) => !f.signature || !f.pickToken),
    )
  ) {
    const ntByBody = new Map(
      data.hydratedBodyNameTables.map((entry) => [entry.bodyId, entry.nameTable]),
    );
    merged = merged.map((s) => {
      const nt = ntByBody.get(s.bodyId);
      if (!nt) return s;
      let unnamedCursor = 0;
      const namedCursor = new Map<string, number>();
      const faces = s.faces.map((f, idx) => {
        const pickToken = f.pickToken || `session:${s.bodyId}:${idx}`;
        if (f.signature && f.pickToken) return f;
        let sig = f.signature;
        if (!sig) {
          const baseName = f.faceName.replace(/#\d+$/, '');
          if (!baseName) {
            sig = nt.unnamedFaces[unnamedCursor++]?.signature;
          } else {
            const entry = nt.faces.get(baseName) ?? nt.faces.get(f.faceName);
            if (entry) {
              const c = namedCursor.get(baseName) ?? 0;
              namedCursor.set(baseName, c + 1);
              sig = c === 0 ? entry.signature : (entry.copies?.[c - 1] ?? entry.signature);
            }
          }
        }
        return { ...f, pickToken, ...(sig ? { signature: sig } : {}) };
      });
      return { ...s, nameTable: nt, faces };
    });
  }

  return merged;
}
/** When enabled, Viewport skips intermediate Three.js/WebGL rebuilds during Sketch Walker Fast Run. */
export function setHeadlessWalkSkipTess(active: boolean): void {
  useKernelStore.setState({ headlessWalkActive: active });
}
let variableDragActive = false;
let lastCompletedWasFastTess = false;
let docSwitchWatchdog: ReturnType<typeof setTimeout> | null = null;
let pendingResolvedSyncRecipeKey: string | null = null;

function clearDocSwitchWatchdog(): void {
  if (docSwitchWatchdog !== null) {
    clearTimeout(docSwitchWatchdog);
    docSwitchWatchdog = null;
  }
}

export function consumeResolvedSyncRecipe(recipeKey: string): boolean {
  if (pendingResolvedSyncRecipeKey !== null && pendingResolvedSyncRecipeKey === recipeKey) {
    pendingResolvedSyncRecipeKey = null;
    return true;
  }
  return false;
}
const regenDocsByGen = new Map<number, DocumentModel>();
const regenPreviewGenAtDispatch = new Map<number, number>();

export interface DocumentExportResult {
  data: Uint8Array | string;
  exportedBodyIds: string[];
  exportedBodyNames: string[];
}

let nextExportRequestId = 1;
const pendingExports = new Map<
  number,
  { resolve: (res: DocumentExportResult) => void; reject: (err: Error) => void }
>();
let nextProbeRequestId = 1;
const pendingProbes = new Map<
  number,
  { resolve: (result: { features: FeatureReport[]; error?: string }) => void; reject: (err: Error) => void }
>();
let nextPrintRequestId = 1;
const pendingPrintMeshes = new Map<
  number,
  {
    resolve: (meshes: PrintMesh[]) => void;
    reject: (err: Error) => void;
    onProgress?: (progress: number, detail: string) => void;
  }
>();
const pendingImportPreviews = new Map<
  number,
  { resolve: (solids: TessellatedSolid[]) => void; reject: (err: Error) => void }
>();
let nextTessellateDocRequestId = 1;
const pendingTessellateDocs = new Map<
  number,
  { resolve: (solids: TessellatedSolid[]) => void; reject: (err: Error) => void }
>();
let nextRefineRegionRequestId = 1;
const pendingRefineRegions = new Map<
  number,
  { resolve: (patches: RefinedRegionPatch[]) => void; reject: (err: Error) => void }
>();
let nextMaxFilletRequestId = 1;
const pendingMaxFillets = new Map<
  number,
  { resolve: (result: { maxRadiusMm: number; error?: string }) => void; reject: (err: Error) => void }
>();

function rejectAllPending(reason: string): void {
  const err = new Error(reason);
  for (const [, p] of pendingExports) p.reject(err);
  pendingExports.clear();
  for (const [, p] of pendingProbes) p.reject(err);
  pendingProbes.clear();
  for (const [, p] of pendingPrintMeshes) p.reject(err);
  pendingPrintMeshes.clear();
  for (const [, p] of pendingImportPreviews) p.reject(err);
  pendingImportPreviews.clear();
  for (const [, p] of pendingTessellateDocs) p.reject(err);
  pendingTessellateDocs.clear();
  for (const [, p] of pendingRefineRegions) p.resolve([]);
  pendingRefineRegions.clear();
  for (const [, p] of pendingMaxFillets) p.resolve({ maxRadiusMm: 0, error: reason });
  pendingMaxFillets.clear();
  inFlightMaxFilletStartedAt = 0;
}

let activeStepPoolAbort: AbortController | null = null;

function collectStepPoolTransferables(bodies: StepShardWorkerBodyResult[]): Transferable[] {
  const seen = new Set<ArrayBuffer>();
  const add = (view: ArrayBufferView): void => {
    const buf = view.buffer;
    if (buf instanceof ArrayBuffer && view.byteOffset === 0 && view.byteLength === buf.byteLength) {
      seen.add(buf);
    }
  };
  for (const b of bodies) {
    if (b.kind === 'smb') {
      if (b.smbBytes.byteOffset !== 0 || b.smbBytes.byteLength !== b.smbBytes.buffer.byteLength) {
        b.smbBytes = b.smbBytes.slice();
      }
      add(b.smbBytes);
    }
    for (const f of b.tess.faces) {
      add(f.positions);
      add(f.normals);
      add(f.indices);
    }
    for (const e of b.tess.edges) {
      add(e.points);
    }
  }
  return Array.from(seen);
}

function terminateActiveWorker(reason = 'Worker terminated'): void {
  if (activeStepPoolAbort) {
    activeStepPoolAbort.abort();
    activeStepPoolAbort = null;
  }
  clearDocSwitchWatchdog();
  currentGeneration++;
  inFlightRegenActive = false;
  pendingRegenDoc = null;
  pendingRegenGen = 0;
  pendingRegenSkipTess = false;
  pendingRegenFastTess = false;
  pendingRegenKnownBodyIds = undefined;
  regenDocsByGen.clear();
  regenPreviewGenAtDispatch.clear();
  previewWorkerBusy = false;
  inFlightPreviewStartedAt = 0;
  workerWasmWarm = false;
  pendingPreviewDoc = null;
  pendingPreviewGen = 0;
  pendingFacePullReq = null;
  minAcceptedFacePullGen = currentPreviewGeneration;
  lastDisplayedFacePullGen = currentPreviewGeneration;
  workerQueue.reset();
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  rejectAllPending(reason);
}

/**
 * Returns true when the local worker is blocked inside an obsolete preview or max-fillet search
 * for at least `previewThresholdMs` / `maxFilletThresholdMs` with no committed regen, probe, or
 * export in flight — safe to preempt so a new user action never queues behind an abandoned
 * multi-second preview.
 *
 * Guards against worker kill-thrashing: never preempts while the worker script is still booting
 * (`!workerQueue.isReady()`), and applies a cold-boot grace floor while WASM is still loading
 * (`!workerWasmWarm`) so continuous mouse drags never repeatedly kill a restarting worker.
 */
function canPreemptPreviewWorker(previewThresholdMs = 1800, maxFilletThresholdMs = 450): boolean {
  if (!workerInstance || typeof Worker === 'undefined') return false;
  if (!workerQueue.isReady()) return false;
  if (useKernelStore.getState().computeBackend !== 'local') return false;
  if (inFlightRegenActive) return false;
  if (
    pendingExports.size > 0 ||
    pendingPrintMeshes.size > 0 ||
    pendingProbes.size > 0 ||
    pendingTessellateDocs.size > 0
  ) {
    return false;
  }
  const now = performance.now();
  const coldFloorMs = workerWasmWarm ? 0 : 3500;
  // Never kill a warm large-assembly worker (16+ bodies) on brief previews — terminating it
  // wipes all hydrated B-Rep bodies and forces a multi-second restore + full re-tessellation.
  const largeAssembly = useKernelStore.getState().solids.length >= 16;
  const effectivePreviewMs = Math.max(previewThresholdMs, coldFloorMs, largeAssembly ? 15_000 : 0);
  const effectiveMaxFilletMs = Math.max(maxFilletThresholdMs, coldFloorMs, largeAssembly ? 10_000 : 0);
  const previewStuck =
    previewWorkerBusy && inFlightPreviewStartedAt > 0 && now - inFlightPreviewStartedAt >= effectivePreviewMs;
  const maxFilletStuck =
    pendingMaxFillets.size > 0 &&
    inFlightMaxFilletStartedAt > 0 &&
    now - inFlightMaxFilletStartedAt >= effectiveMaxFilletMs;
  return previewStuck || maxFilletStuck;
}

function preemptPreviewWorker(reason = 'Preview superseded'): void {
  const keepReady = hasLoadedOnce || useKernelStore.getState().status === 'ready';
  terminateActiveWorker(reason);
  useKernelStore.getState().initWorker(false, keepReady);
}

function postToWorker(message: unknown, replaceNonPreviewRegen = false): void {
  if (!workerInstance) {
    useKernelStore.getState().initWorker();
  }
  workerQueue.post(workerInstance, message, replaceNonPreviewRegen ? 'regen' : undefined);
}

/**
 * Compile and tessellate a standalone DocumentModel in the worker without altering
 * the active document or viewport state (used by the Comparator window).
 */
export async function tessellateDocumentSolids(doc: DocumentModel): Promise<TessellatedSolid[]> {
  if (!workerInstance) {
    useKernelStore.getState().initWorker();
  }
  if (!workerInstance) {
    throw new Error('Geometry worker is unavailable.');
  }
  const requestId = nextTessellateDocRequestId++;
  return new Promise<TessellatedSolid[]>((resolve, reject) => {
    pendingTessellateDocs.set(requestId, { resolve, reject });
    const req: WorkerTessellateDocRequest = {
      type: 'TESSELLATE_DOCUMENT',
      requestId,
      document: doc,
    };
    postToWorker(req);
  });
}

/**
 * Parse & tessellate a standalone CAD file (STEP/IGES/BREP/SMB/USD) in the dedicated
 * preview worker without blocking the main CAD workspace worker or timing out on large assemblies.
 */
export async function previewImportFile(
  filename: string,
  dataBase64: string,
): Promise<TessellatedSolid[]> {
  return previewImportFileViaPreviewWorker(filename, dataBase64);
}

/**
 * Export one or more bodies from an already-parsed STEP/CAD file (reusing cached B-rep handles).
 */
export async function exportImportedBodyFile(
  stepFilename: string,
  dataBase64: string,
  bodyIndices: number | number[],
  outFilename: string,
  options?: KernelExportOptions,
  targetBboxes?: (RawBbox | null)[],
): Promise<Uint8Array | string> {
  if (!workerInstance) {
    useKernelStore.getState().initWorker();
  }
  if (!workerInstance) {
    throw new Error('Geometry worker is unavailable.');
  }
  const normalized = Array.isArray(bodyIndices) ? bodyIndices : [bodyIndices];
  const requestId = nextExportRequestId++;
  return new Promise<Uint8Array | string>((resolve, reject) => {
    pendingExports.set(requestId, { resolve: (res) => resolve(res.data), reject });
    const req: WorkerExportImportedBodyRequest = {
      type: 'EXPORT_IMPORTED_BODY',
      requestId,
      stepFilename,
      dataBase64,
      bodyIndices: normalized,
      ...(targetBboxes ? { targetBboxes } : {}),
      outFilename,
      options,
    };
    postToWorker(req);
  });
}

/**
 * Tessellate chosen bodies at print quality in the worker. The design is only
 * read: the meshes feed the print plate preview and its STL/3MF export.
 */
export function requestPrintMeshes(
  doc: DocumentModel,
  bodyIds: string[],
  quality: { angle: number; tolerance: number | null },
  onProgress?: (progress: number, detail: string) => void,
): Promise<PrintMesh[]> {
  if (!workerInstance) {
    useKernelStore.getState().initWorker();
  }
  if (!workerInstance) {
    return Promise.reject(new Error('Geometry worker is unavailable.'));
  }
  const requestId = nextPrintRequestId++;
  return new Promise<PrintMesh[]>((resolve, reject) => {
    pendingPrintMeshes.set(requestId, { resolve, reject, onProgress });
    postToWorker({
      type: 'PRINT_MESHES',
      requestId,
      document: doc,
      bodyIds,
      angle: quality.angle,
      tolerance: quality.tolerance,
    });
  });
}

export async function exportDocumentFileWithMeta(
  doc: DocumentModel,
  filename: string,
  options?: KernelExportOptions,
  bodyIds?: string[],
): Promise<DocumentExportResult> {
  if (!workerInstance) {
    useKernelStore.getState().initWorker();
  }
  if (!workerInstance) {
    throw new Error('Geometry worker is unavailable.');
  }
  const requestId = nextExportRequestId++;
  return new Promise<DocumentExportResult>((resolve, reject) => {
    pendingExports.set(requestId, { resolve, reject });
    const req: WorkerExportRequest = {
      type: 'EXPORT_FILE',
      requestId,
      document: doc,
      filename,
      options,
      ...(bodyIds && bodyIds.length > 0 ? { bodyIds } : {}),
    };
    postToWorker(req);
  });
}

export async function exportDocumentFile(
  doc: DocumentModel,
  filename: string,
  options?: KernelExportOptions,
  bodyIds?: string[],
): Promise<Uint8Array | string> {
  const res = await exportDocumentFileWithMeta(doc, filename, options, bodyIds);
  return res.data;
}

export const useKernelStore = create<KernelClientState>((set, get) => ({
  status: 'idle',
  solids: [],
  features: [],
  hydratedFromCache: false,
  displayRecipeHash: null,
  displayPictureIncludesHidden: false,
  previewSolids: null,
  previewError: null,
  headlessWalkActive: false,
  previewBusy: false,
  previewCommitHeld: false,
  previewEditHeld: false,
  commitProbing: false,
  commitError: null,
  lastSolveTimeMs: 0,
  memoryUsedMb: 0,
  errorMessage: null,
  generation: 0,
  progress: null,
  progressDetail: null,
  computeModePref: readStoredComputeMode(),
  computeBackend: 'local',
  computeHostName: null,
  computeFallbackReason: null,
  geometryStale: null,

  setComputeHostName: (hostName: string | null) => {
    set({ computeHostName: hostName });
  },

  setComputeMode: (mode: ComputeMode, hostName?: string | null) => {
    writeStoredComputeMode(mode);
    set({
      computeModePref: mode,
      computeFallbackReason: null,
      ...(hostName !== undefined ? { computeHostName: hostName } : {}),
    });
    terminateActiveWorker();
    get().initWorker(mode === 'local');
    const doc = useDocumentStore.getState().document;
    if (doc) {
      get().regenerate(doc);
    }
  },

  hydrateCachedRegen: (solids: TessellatedSolid[], features: FeatureReport[]) => {
    reresolveSelection(solids);
    set({
      solids,
      features,
      hydratedFromCache: true,
      displayRecipeHash: null,
    });
  },

  showDisplayPicture: (solids: TessellatedSolid[], recipeHash: string, includesHidden = false) => {
    const current = get();
    if (current.status === 'ready' && !current.hydratedFromCache && current.displayRecipeHash === recipeHash) {
      return;
    }
    keepPreviewForEditRollback = false;
    regenKeepsPreview.clear();
    set({
      solids,
      features: [],
      hydratedFromCache: true,
      displayRecipeHash: recipeHash,
      displayPictureIncludesHidden: includesHidden,
      previewSolids: null,
      previewError: null,
  headlessWalkActive: false,
      commitError: null,
      previewCommitHeld: false,
      previewEditHeld: false,
      status: 'loading_model',
      errorMessage: null,
      progress: 0.05,
      progressDetail: null,
    });
  },

  clearForDocumentSwitch: () => {
    keepPreviewForEditRollback = false;
    regenKeepsPreview.clear();
    set({
      solids: [],
      features: [],
      hydratedFromCache: false,
      displayRecipeHash: null,
      displayPictureIncludesHidden: false,
      previewSolids: null,
      previewError: null,
  headlessWalkActive: false,
      commitError: null,
      previewCommitHeld: false,
      previewEditHeld: false,
      status: 'loading_model',
      errorMessage: null,
      progress: 0.08,
      progressDetail: null,
    });
  },

  initWorker: (forceLocal = false, silentRecycle = false) => {
    if (typeof Worker === 'undefined') return;
    if (workerInstance) return;

    const wantRemote =
      !forceLocal &&
      get().computeModePref === 'remote' &&
      typeof WebSocket !== 'undefined' &&
      typeof window !== 'undefined';

    if (silentRecycle && !wantRemote) {
      set({ computeBackend: 'local' });
    } else {
      set({
        status: 'loading_worker',
        progress: 0.05,
        progressDetail: wantRemote ? 'Host PC' : null,
        computeBackend: wantRemote ? 'remote' : 'local',
        ...(wantRemote ? { computeFallbackReason: null } : {}),
      });
    }

    workerQueue.reset();
    workerWasmWarm = false;

    let activeWorker: KernelWorkerLike;
    if (wantRemote) {
      let createdRemote: RemoteKernelWorker | null = null;
      createdRemote = new RemoteKernelWorker({
        onDisconnect: (reason: string) => {
          if (workerInstance !== createdRemote) return;
          const hadInFlight = inFlightRegenActive;
          terminateActiveWorker(reason);
          set({
            computeBackend: 'local',
            computeFallbackReason: reason,
          });
          get().initWorker(true);
          if (hadInFlight || !hasLoadedOnce) {
            const doc = useDocumentStore.getState().document;
            if (doc) get().regenerate(doc);
          }
        },
      });
      activeWorker = createdRemote;
    } else {
      activeWorker = new Worker(new URL('./worker.ts', import.meta.url), {
        type: 'module',
      });
    }
    workerInstance = activeWorker;

    activeWorker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const data = e.data;
      if (data.type === 'WORKER_READY') {
        const now = performance.now();
        if (inFlightPreviewStartedAt > 0) inFlightPreviewStartedAt = now;
        if (inFlightMaxFilletStartedAt > 0) inFlightMaxFilletStartedAt = now;
        // Send configuration BEFORE flushing queued REGEN_DOCUMENT requests so cold startup
        // immediately honors saved Graphics Quality (e.g. Potato), parallel STEP workers, and plugins.
        workerInstance?.postMessage({ type: 'SET_TESS_QUALITY', quality: activeTessQuality });
        const canParallelStep =
          !wantRemote && typeof Worker !== 'undefined' && computeStepPoolWorkerCount(2) >= 2;
        workerInstance?.postMessage({ type: 'SET_PARALLEL_STEP_CAPABLE', enabled: canParallelStep });
        if (activeWorkerPlugins.length > 0) {
          workerInstance?.postMessage({ type: 'SYNC_PLUGINS', plugins: activeWorkerPlugins });
        }
        workerQueue.markReady(workerInstance);
        return;
      }
      if (data.type === 'STEP_POOL_REQUEST') {
        const poolAbort = new AbortController();
        if (activeStepPoolAbort) activeStepPoolAbort.abort();
        activeStepPoolAbort = poolAbort;
        const targetWorker = activeWorker;
        const reqId = data.requestId;
        const reqGen = data.generation;
        void runStepShardPool(
          {
            filename: data.filename,
            shards: data.shards,
            totalBodiesHint: data.totalBodiesHint,
            heal: data.heal,
            tessQuality: data.tessQuality,
          },
          {
            signal: poolAbort.signal,
            onProgress: ({
              fraction,
              completedShards,
              totalShards,
              completedBodies,
              activeWorkers,
              workerCount,
              activePhase,
              activeSummary,
            }) => {
              if (workerInstance !== targetWorker || reqGen !== currentGeneration) return;
              const pct = 0.18 + 0.66 * Math.max(0, Math.min(1, fraction));
              const activeCount = activeWorkers > 0 ? activeWorkers : workerCount;
              const threadsLabel = activeSummary
                ? `${activeCount} ${activeCount === 1 ? 'thread' : 'threads'}: ${activeSummary}`
                : `${activeCount} ${activeCount === 1 ? 'thread' : 'threads'}`;
              let detail: string;
              if (completedBodies > 0) {
                detail = `Building & meshing ${completedBodies.toLocaleString()} bodies · ${completedShards}/${totalShards} batches (${threadsLabel})…`;
              } else if (activeWorkers > 0) {
                detail =
                  activePhase === 'meshing'
                    ? `Meshing STEP batches (${completedShards}/${totalShards} · ${threadsLabel})…`
                    : `Parsing STEP batches (${completedShards}/${totalShards} · ${threadsLabel})…`;
              } else {
                detail = `Starting ${workerCount} STEP workers (${totalShards} batches)…`;
              }
              set({ progress: pct, progressDetail: detail });
            },
          },
        )
          .then((bodies) => {
            if (activeStepPoolAbort === poolAbort) activeStepPoolAbort = null;
            if (workerInstance !== targetWorker) return;
            const transfer = collectStepPoolTransferables(bodies);
            const resp: WorkerStepPoolResponse = {
              type: 'STEP_POOL_RESPONSE',
              requestId: reqId,
              bodies,
            };
            if (typeof Worker !== 'undefined' && targetWorker instanceof Worker) {
              targetWorker.postMessage(resp, transfer);
            } else {
              targetWorker.postMessage(resp);
            }
          })
          .catch((err) => {
            if (activeStepPoolAbort === poolAbort) activeStepPoolAbort = null;
            if (workerInstance !== targetWorker) return;
            const resp: WorkerStepPoolResponse = {
              type: 'STEP_POOL_RESPONSE',
              requestId: reqId,
              error: err instanceof Error ? err.message : String(err),
            };
            targetWorker.postMessage(resp);
          });
        return;
      }
      if (data.type === 'EXPORT_RESULT') {
        const pending = pendingExports.get(data.requestId);
        if (!pending) return;
        pendingExports.delete(data.requestId);
        if (data.error) pending.reject(new Error(data.error));
        else {
          pending.resolve({
            data: data.data ?? new Uint8Array(),
            exportedBodyIds: data.exportedBodyIds ?? [],
            exportedBodyNames: data.exportedBodyNames ?? [],
          });
        }
        return;
      }
      if (data.type === 'PRINT_MESHES_PROGRESS') {
        const pending = pendingPrintMeshes.get(data.requestId);
        if (pending?.onProgress) {
          pending.onProgress(data.progress, data.detail);
        }
        return;
      }
      if (data.type === 'PRINT_MESHES_RESULT') {
        const pending = pendingPrintMeshes.get(data.requestId);
        if (!pending) return;
        pendingPrintMeshes.delete(data.requestId);
        if (data.error) pending.reject(new Error(data.error));
        else pending.resolve(data.meshes ?? []);
        return;
      }
      if (data.type === 'PREVIEW_IMPORT_RESULT') {
        const pending = pendingImportPreviews.get(data.requestId);
        if (!pending) return;
        pendingImportPreviews.delete(data.requestId);
        if (data.error) pending.reject(new Error(data.error));
        else pending.resolve(data.solids ?? []);
        return;
      }
      if (data.type === 'TESSELLATE_DOC_RESULT') {
        const pending = pendingTessellateDocs.get(data.requestId);
        if (!pending) return;
        pendingTessellateDocs.delete(data.requestId);
        if (data.error) pending.reject(new Error(data.error));
        else pending.resolve(data.solids ?? []);
        return;
      }
      if (data.type === 'REFINE_REGION_RESULT') {
        const pending = pendingRefineRegions.get(data.requestId);
        if (!pending) return;
        pendingRefineRegions.delete(data.requestId);
        if (data.error || data.generation !== currentGeneration) pending.resolve([]);
        else pending.resolve(data.patches ?? []);
        return;
      }
      if (data.type === 'PROBE_RESULT') {
        workerWasmWarm = true;
        const pending = pendingProbes.get(data.requestId);
        if (!pending) return;
        pendingProbes.delete(data.requestId);
        pending.resolve({ features: data.features ?? [], error: data.error });
        return;
      }
      if (data.type === 'MAX_FILLET_RESULT') {
        workerWasmWarm = true;
        const pending = pendingMaxFillets.get(data.requestId);
        if (!pending) return;
        pendingMaxFillets.delete(data.requestId);
        if (pendingMaxFillets.size === 0) inFlightMaxFilletStartedAt = 0;
        pending.resolve({ maxRadiusMm: data.maxRadiusMm, ...(data.error ? { error: data.error } : {}) });
        return;
      }
      if (data.type === 'REGEN_PROGRESS') {
        if (!data.preview && data.generation === currentGeneration) {
          clearDocSwitchWatchdog();
          set({ progress: data.progress, progressDetail: data.detail ?? null });
        }
        return;
      }
      if (data.type === 'PREVIEW_FACE_PULL_RESULT') {
        workerWasmWarm = true;
        previewWorkerBusy = false;
        inFlightPreviewStartedAt = 0;

        // Dispatch the newest queued face-pull sample (latest-wins) or a queued doc preview.
        if (pendingFacePullReq && workerInstance) {
          const nextReq = pendingFacePullReq;
          pendingFacePullReq = null;
          previewWorkerBusy = true;
          inFlightPreviewStartedAt = performance.now();
          postToWorker({
            type: 'PREVIEW_FACE_PULL',
            ...nextReq,
          } satisfies WorkerPreviewFacePullRequest);
        } else if (pendingPreviewDoc && workerInstance && pendingPreviewGen === currentPreviewGeneration) {
          const nextDoc = pendingPreviewDoc;
          const nextGen = pendingPreviewGen;
          pendingPreviewDoc = null;
          pendingPreviewGen = 0;
          previewWorkerBusy = true;
          inFlightPreviewStartedAt = performance.now();
          const knownIds = get().solids.map((s) => s.bodyId);
          postToWorker({
            type: 'REGEN_DOCUMENT',
            document: nextDoc,
            generation: nextGen,
            preview: true,
            ...(knownIds.length > 0 ? { knownBodyIds: knownIds } : {}),
          });
        }

        // Drop results from a cancelled/committed session or older than what's already on screen.
        if (data.generation <= minAcceptedFacePullGen || data.generation <= lastDisplayedFacePullGen) {
          if (!previewWorkerBusy && get().previewBusy) set({ previewBusy: false });
          return;
        }
        lastDisplayedFacePullGen = data.generation;

        if (data.error || !data.solid) {
          usePerfLogStore.getState().record('kernel', 'Face Pull (preview)', data.solveTimeMs, 'failed');
          set({
            previewError: data.error ?? 'Face pull preview failed.',
            previewBusy: previewWorkerBusy,
          });
          return;
        }
        usePerfLogStore.getState().record('kernel', 'Face Pull (preview)', data.solveTimeMs, data.operation);
        const baseSolids = get().solids;
        const merged =
          data.operation === 'new'
            ? [...baseSolids, data.solid]
            : baseSolids.some((s) => s.bodyId === data.bodyId)
              ? baseSolids.map((s) => (s.bodyId === data.bodyId ? data.solid! : s))
              : [data.solid];
        set({
          previewSolids: merged,
          previewError: null,
  headlessWalkActive: false,
          previewBusy: previewWorkerBusy,
          previewEditHeld: false,
        });
        return;
      }
      if (data.type === 'CHECKPOINT_READY') {
        if (data.docId && data.checkpointBytes && data.checkpointBytes.byteLength > 0) {
          const docId = data.docId;
          const bytes = data.checkpointBytes;
          const alreadyGzip = bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
          const ready = alreadyGzip ? Promise.resolve(bytes) : compressSidecarBytes(bytes);
          void ready
            .then((gz) => writeDesignCheckpoint(docId, gz))
            .then(() => {
              onSidecarsPersisted?.(docId);
            })
            .catch(() => undefined);
        }
        return;
      }

      if (data.type === 'REGEN_RESULT') {
        workerWasmWarm = true;
        if (data.preview) {
          previewWorkerBusy = false;
          inFlightPreviewStartedAt = 0;

          // Only the latest drag sample is worth computing. A stale solid is not drawn.
          if (pendingPreviewDoc && workerInstance && pendingPreviewGen === currentPreviewGeneration) {
            const nextDoc = pendingPreviewDoc;
            const nextGen = pendingPreviewGen;
            pendingPreviewDoc = null;
            pendingPreviewGen = 0;
            previewWorkerBusy = true;
            inFlightPreviewStartedAt = performance.now();
            const knownIds = get().solids.map((s) => s.bodyId);
            postToWorker({
              type: 'REGEN_DOCUMENT',
              document: nextDoc,
              generation: nextGen,
              preview: true,
              ...(knownIds.length > 0 ? { knownBodyIds: knownIds } : {}),
            });
          } else {
            pendingPreviewDoc = null;
            pendingPreviewGen = 0;
          }

          if (data.generation <= minAcceptedFacePullGen || data.generation <= lastDisplayedFacePullGen) {
            if (!previewWorkerBusy && get().previewBusy) set({ previewBusy: false });
            return;
          }
          lastDisplayedFacePullGen = data.generation;
          const mergedPreviewSolids = mergeIncomingSolids(get().solids, data);
          const next = applyFilletPreviewResult(data.features ?? [], mergedPreviewSolids, data.error);
          usePerfLogStore
            .getState()
            .record(
              'kernel',
              describePreviewRegen(data.features ?? []),
              data.solveTimeMs,
              next.error ? 'failed' : data.usedForge ? 'Forge' : undefined,
            );
          if (next.error && previewWorkerBusy && get().previewSolids?.length) {
            set({ previewBusy: true });
            return;
          }
          const keptSolids =
            next.error && (!next.solids || next.solids.length === 0) && get().previewSolids?.length
              ? get().previewSolids
              : next.solids;
          set({ previewSolids: keptSolids, previewError: next.error, previewBusy: previewWorkerBusy, previewEditHeld: false });
          return;
        }

        const docForGen = regenDocsByGen.get(data.generation);
        const previewGenAtDispatch = regenPreviewGenAtDispatch.get(data.generation) ?? currentPreviewGeneration;
        regenDocsByGen.delete(data.generation);
        regenPreviewGenAtDispatch.delete(data.generation);
        clearDocSwitchWatchdog();
        inFlightRegenActive = false;

        if (data.generation !== currentGeneration) {
          // A newer edit arrived while this rebuild ran (e.g. dragging a variable slider).
          // Show the intermediate solid for the same document so live drags animate smoothly,
          // then immediately dispatch ONLY the latest coalesced document.
          const sameDoc = Boolean(docForGen && pendingRegenDoc && docForGen.id === pendingRegenDoc.id);
          if (sameDoc && !data.error && !data.reusedCachedSolids && (data.solids.length > 0 || (data.preservedBodyIds?.length ?? 0) > 0)) {
            set({ solids: mergeIncomingSolids(get().solids, data), lastSolveTimeMs: data.solveTimeMs });
          }
          if (pendingRegenDoc && workerInstance && pendingRegenGen === currentGeneration) {
            const nextDoc = pendingRegenDoc;
            const nextGen = pendingRegenGen;
            const nextSkipTess = pendingRegenSkipTess;
            const nextFastTess = pendingRegenFastTess;
            const nextKnownIds = pendingRegenKnownBodyIds;
            pendingRegenDoc = null;
            pendingRegenGen = 0;
            pendingRegenSkipTess = false;
            pendingRegenFastTess = false;
            pendingRegenKnownBodyIds = undefined;
            inFlightRegenActive = true;
            inFlightRegenDocId = nextDoc.id;
            inFlightRegenFeatureCount = nextDoc.features.length;
            inFlightRegenStartedAt = Date.now();
            postToWorker(
              {
                type: 'REGEN_DOCUMENT',
                document: nextDoc,
                generation: nextGen,
                ...(nextSkipTess ? { skipTessellateIfCacheHit: true } : {}),
                ...(nextFastTess ? { fastTess: true } : {}),
                ...(nextKnownIds && nextKnownIds.length > 0 ? { knownBodyIds: nextKnownIds } : {}),
              },
              true,
            );
          } else {
            pendingRegenDoc = null;
            pendingRegenGen = 0;
            pendingRegenSkipTess = false;
            pendingRegenFastTess = false;
            pendingRegenKnownBodyIds = undefined;
          }
          return;
        }
        pendingRegenDoc = null;
        pendingRegenGen = 0;
        pendingRegenSkipTess = false;
        pendingRegenFastTess = false;
        pendingRegenKnownBodyIds = undefined;
        lastCompletedWasFastTess = variableDragActive;

        hasLoadedOnce = true;
        const reports = data.features ?? [];
        const revert = takeFailedCommit(useDocumentStore.getState().undoStack.length, reports, data.error);
        if (revert) {
          currentPreviewGeneration++;
          pendingPreviewDoc = null;
          pendingPreviewGen = 0;
          set({
            status: 'error',
            previewSolids: null,
            previewError: null,
  headlessWalkActive: false,
            previewCommitHeld: false,
            previewEditHeld: false,
            commitError: revert,
            errorMessage: data.error ?? revert,
            lastSolveTimeMs: data.solveTimeMs,
            hydratedFromCache: get().hydratedFromCache,
            progress: null,
            progressDetail: null,
          });
          useDocumentStore.getState().undo();
          return;
        }
        if (data.error) {
          usePerfLogStore.getState().record('kernel', 'Full Regen', data.solveTimeMs, 'failed');
          set({
            status: 'error',
            features: reports,
            hydratedFromCache: get().hydratedFromCache,
            errorMessage: data.error,
            lastSolveTimeMs: data.solveTimeMs,
            progress: null,
            progressDetail: null,
          });
        } else {
          const backendTag = get().computeBackend === 'remote' ? 'Host PC · ' : '';
          const forgeTag = data.usedForge ? 'Forge · ' : '';
          const ckptTag = data.checkpointStatus ? ` · ${data.checkpointStatus}` : '';
          const breakdown = data.coldBenchmark
            ? [
                ...(data.stepTimings ?? []).map((s) => ({
                  label: s.name,
                  ms: s.ms,
                  ...(s.forge ? { tag: 'Forge' } : {}),
                })),
                ...(data.tessTimeMs !== undefined && data.tessTimeMs >= 1
                  ? [{ label: 'Tessellate', ms: data.tessTimeMs }]
                  : []),
              ]
            : undefined;
          const preservedCount = data.preservedBodyIds?.length ?? 0;
          const incTag =
            !data.reusedCachedSolids && preservedCount > 0
              ? ` · ${data.solids.length} updated, ${preservedCount} reused`
              : '';
          usePerfLogStore
            .getState()
            .record(
              'kernel',
              data.coldBenchmark
                ? 'Benchmark (cold)'
                : data.reusedCachedSolids
                  ? 'Regen (cache hit)'
                  : preservedCount > 0
                    ? 'Incremental Regen'
                    : 'Full Regen',
              data.solveTimeMs,
              `${backendTag}${forgeTag}${reports.length} feat${incTag}${ckptTag}`,
              breakdown,
            );
          const wasLoadedWithHidden = get().displayPictureIncludesHidden;
          const incomingSolids = mergeIncomingSolids(get().solids, data);
          // Keep previewSolids if an edit rollback is holding the current solid on screen,
          // if this regen itself was the edit rollback (whose initial preview may have already
          // finished before rollback completed), or if a NEW preview started after dispatch.
          // Never let an old preview block Undo/Redo or any committed rebuild from refreshing the viewport.
          const wasEditRollbackRegen = regenKeepsPreview.delete(data.generation);
          const keepNewerPreview =
            get().previewEditHeld ||
            wasEditRollbackRegen ||
            (!get().previewCommitHeld && currentPreviewGeneration > previewGenAtDispatch);
          const handed = commitRegenState(incomingSolids, get().previewSolids, keepNewerPreview);
          reresolveSelection(handed.solids);
          let activeDoc = docForGen;
          if (data.resolvedSketches && Object.keys(data.resolvedSketches).length > 0) {
            const synced = useDocumentStore.getState().syncResolvedSketches(data.resolvedSketches);
            if (synced) {
              activeDoc = synced;
              // Record the post-sync recipe so App's effect does not re-trigger another full rebuild loop.
              pendingResolvedSyncRecipeKey = documentRecipeKey(synced);
            }
          }
          const recipeHash = activeDoc ? computeDocumentRecipeHash(activeDoc) : null;
          set({
            status: 'ready',
            solids: handed.solids,
            features: reports,
            hydratedFromCache: false,
            displayRecipeHash: recipeHash,
            displayPictureIncludesHidden: true,
            previewSolids: handed.previewSolids,
            previewError: handed.previewSolids ? get().previewError : null,
            previewCommitHeld: false,
            lastSolveTimeMs: data.solveTimeMs,
            memoryUsedMb: data.memoryUsedMb,
            errorMessage: null,
            progress: null,
            progressDetail: null,
            geometryStale: data.checkpointStale ?? null,
          });
          if (activeDoc && recipeHash && !data.reusedCachedSolids) {
            void saveCachedRegen(recipeHash, handed.solids, reports);
            const docId = activeDoc.id;
            const persistTasks: Promise<unknown>[] = [
              writeDocumentDisplayMesh(activeDoc, handed.solids).catch(() => undefined),
            ];
            if (docId && data.checkpointBytes && data.checkpointBytes.byteLength > 0) {
              const rawCkpt = data.checkpointBytes;
              persistTasks.push(
                compressSidecarBytes(rawCkpt)
                  .then((gz) => writeDesignCheckpoint(docId, gz))
                  .catch(() => undefined),
              );
            }
            if (docId) {
              void Promise.allSettled(persistTasks).then(() => {
                onSidecarsPersisted?.(docId);
              });
            }
          } else if (activeDoc && recipeHash && data.reusedCachedSolids && !wasLoadedWithHidden) {
            // Hydrated from OPFS display mesh only — warm IndexedDB with enriched NameTables/pickTokens.
            void saveCachedRegen(recipeHash, handed.solids, reports);
          }
          if (typeof window !== 'undefined' && handed.solids.length > 0) {
            window.dispatchEvent(new CustomEvent('gcad:model-ready'));
          }
        }
      }
    };

    activeWorker.onerror = (err) => {
      const msg = err.message || 'Worker encountered an unexpected error';
      inFlightRegenActive = false;
      workerQueue.reset();
    workerWasmWarm = false;
      rejectAllPending(msg);
      workerInstance?.terminate();
      workerInstance = null;
      set({
        status: 'error',
        errorMessage: msg,
        progress: null,
        progressDetail: null,
      });
    };

    activeWorker.onmessageerror = () => {
      const msg = 'Worker message deserialization failed.';
      inFlightRegenActive = false;
      rejectAllPending(msg);
    };
  },

  cancelRegen: () => {
    if (get().commitProbing) {
      terminateActiveWorker(PROBE_CANCELLED_MESSAGE);
      set({
        status: 'ready',
        commitProbing: false,
        previewBusy: false,
        previewCommitHeld: false,
        progress: null,
        progressDetail: null,
        errorMessage: null,
      });
      get().initWorker(false, true);
      return;
    }
    if (!inFlightRegenActive && (previewWorkerBusy || get().previewBusy || pendingMaxFillets.size > 0)) {
      get().cancelPreview();
      return;
    }
    const docState = useDocumentStore.getState();
    const lastUndo = docState.undoStack[docState.undoStack.length - 1];
    const hasPendingImportStep = Boolean(
      docState.canUndo &&
        (lastUndo?.journalEntry?.commands?.some((c) => c.type === 'solid.import') ||
          lastUndo?.label?.startsWith('Import ')),
    );
    terminateActiveWorker('Rebuild stopped');
    if (docState.canUndo) {
      // Revert the command that triggered a slow/hung rebuild cleanly back to the prior document state.
      set({
        status: 'ready',
        previewBusy: false,
        progress: null,
        progressDetail: null,
        errorMessage: hasPendingImportStep
          ? 'Import stopped and reverted to your previous model.'
          : 'Rebuild stopped and reverted to before your last change.',
      });
      docState.undo();
      return;
    }
    set({
      status: 'ready',
      previewBusy: false,
      progress: null,
      progressDetail: null,
      errorMessage: 'Rebuild stopped — you can delete or suppress slow features in the timeline.',
    });
  },

  cancelPreview: () => {
    if (!previewWorkerBusy && pendingMaxFillets.size === 0 && !get().previewBusy) return;
    preemptPreviewWorker('Preview stopped');
    currentPreviewGeneration++;
    minAcceptedFacePullGen = currentPreviewGeneration;
    lastDisplayedFacePullGen = currentPreviewGeneration;
    set({
      previewBusy: false,
      previewError: 'Preview stopped.',
    });
  },

  regenerate: (doc: DocumentModel) => {
    const hash = computeDocumentRecipeHash(doc);
    if (get().hydratedFromCache && get().displayRecipeHash !== hash) {
      set({
        solids: [],
        features: [],
        hydratedFromCache: false,
        displayRecipeHash: null,
        displayPictureIncludesHidden: false,
      });
    }
    // If the single WASM worker is busy on another document OR the user just deleted/undid
    // features to rescue a slow/bricked import, terminate the wedged worker so the new rebuild runs immediately.
    clearDocSwitchWatchdog();
    if (!inFlightRegenActive && canPreemptPreviewWorker(400, 250)) {
      terminateActiveWorker('Preview superseded by rebuild');
    }
    const switchingBehindInFlight = Boolean(
      workerInstance && inFlightRegenActive && inFlightRegenDocId !== doc.id,
    );
    const inFlightElapsed = Date.now() - inFlightRegenStartedAt;
    if (
      workerInstance &&
      inFlightRegenActive &&
      ((switchingBehindInFlight && inFlightElapsed > 350) ||
        (inFlightElapsed > 1200 &&
          (doc.features.length < inFlightRegenFeatureCount || doc.rollbackIndex !== null)))
    ) {
      terminateActiveWorker();
    }
    const deferredDocSwitch = Boolean(
      workerInstance && inFlightRegenActive && inFlightRegenDocId !== doc.id,
    );
    if (!workerInstance) {
      get().initWorker();
    }
    if (!workerInstance) return;

    currentGeneration++;
    const gen = currentGeneration;
    regenDocsByGen.set(gen, doc);
    const fromEditRollback = keepPreviewForEditRollback;
    if (fromEditRollback) {
      keepPreviewForEditRollback = false;
      regenKeepsPreview.add(gen);
    }
    const keepHeldPreview = get().previewCommitHeld || get().previewEditHeld || fromEditRollback;
    if (!keepHeldPreview) {
      currentPreviewGeneration++;
      pendingPreviewDoc = null;
      pendingPreviewGen = 0;
      pendingFacePullReq = null;
      minAcceptedFacePullGen = currentPreviewGeneration;
      lastDisplayedFacePullGen = currentPreviewGeneration;
    }
    regenPreviewGenAtDispatch.set(gen, currentPreviewGeneration);
    const alreadyBusy = inFlightRegenActive;

    const stateBefore = get();
    const hasMeshFaces = stateBefore.solids.some((s) => s.faces.length > 0);
    const canReuseHydratedSolids =
      stateBefore.hydratedFromCache &&
      stateBefore.displayRecipeHash === hash &&
      stateBefore.solids.length > 0 &&
      hasMeshFaces;
    const knownBodyIds =
      stateBefore.solids.length > 0 && (canReuseHydratedSolids || !switchingBehindInFlight)
        ? stateBefore.solids.map((s) => s.bodyId)
        : undefined;
    if (stateBefore.hydratedFromCache && !canReuseHydratedSolids && doc.features.length > 0) {
      const reason =
        stateBefore.displayRecipeHash !== hash
          ? 'hash-mismatch'
          : stateBefore.solids.length === 0
            ? 'no-solids'
            : 'no-mesh-faces';
      console.info(`[gcad:cache] cannot reuse hydrated display solids for ${doc.id}: ${reason}`);
    }

    if (deferredDocSwitch) {
      // If the previous document's rebuild is still occupying the worker after 800ms
      // with zero progress on the new document, terminate and restart cleanly.
      docSwitchWatchdog = setTimeout(() => {
        docSwitchWatchdog = null;
        if (inFlightRegenActive && currentGeneration === gen) {
          terminateActiveWorker();
          get().regenerate(doc);
        }
      }, 800);
    }

    const pendingImport = [...doc.features]
      .reverse()
      .find(
        (f) =>
          f &&
          !f.suppressed &&
          f.type === 'solid.import' &&
          typeof f.params.filename === 'string' &&
          typeof f.params.dataBase64 === 'string' &&
          f.params.dataBase64.length > 512 * 1024,
      );
    const initialImportDetail = pendingImport
      ? (() => {
          const fn = String(pendingImport.params.filename);
          const mb = (String(pendingImport.params.dataBase64).length * 0.75) / (1024 * 1024);
          return `Preparing ${fn}${mb >= 1 ? ` (${mb.toFixed(1)} MB)` : ''}…`;
        })()
      : null;

    set({
      status: hasLoadedOnce ? 'regenerating' : 'loading_model',
      generation: gen,
      progress: hasLoadedOnce ? 0.1 : 0.12,
      progressDetail: initialImportDetail,
      ...(!keepHeldPreview
        ? { previewSolids: null, previewError: null, previewBusy: false }
        : {}),
    });

    const useFastTess = variableDragActive;
    if (alreadyBusy) {
      // Coalesce rapid edits (e.g. variable slider drags) so only the latest document
      // runs once the current in-flight rebuild finishes instead of queuing dozens of rebuilds.
      pendingRegenDoc = doc;
      pendingRegenGen = gen;
      pendingRegenSkipTess = canReuseHydratedSolids;
      pendingRegenFastTess = useFastTess;
      pendingRegenKnownBodyIds = knownBodyIds;
      return;
    }

    inFlightRegenActive = true;
    inFlightRegenDocId = doc.id;
    inFlightRegenFeatureCount = doc.features.length;
    inFlightRegenStartedAt = Date.now();
    pendingRegenDoc = null;
    pendingRegenGen = 0;
    pendingRegenSkipTess = false;
    pendingRegenFastTess = false;
    pendingRegenKnownBodyIds = undefined;

    postToWorker(
      {
        type: 'REGEN_DOCUMENT',
        document: doc,
        generation: gen,
        ...(canReuseHydratedSolids ? { skipTessellateIfCacheHit: true } : {}),
        ...(useFastTess ? { fastTess: true } : {}),
        ...(knownBodyIds && knownBodyIds.length > 0 ? { knownBodyIds } : {}),
      },
      true,
    );
  },

  restartRegen: (doc: DocumentModel) => {
    if (inFlightRegenActive && inFlightRegenDocId === doc.id && workerInstance) {
      terminateActiveWorker();
    }
    get().regenerate(doc);
  },

  benchmarkRegen: (doc: DocumentModel) => {
    clearDocSwitchWatchdog();
    if (inFlightRegenActive && workerInstance) {
      terminateActiveWorker();
    }
    if (!workerInstance) {
      get().initWorker();
    }
    if (!workerInstance) return;

    currentGeneration++;
    const gen = currentGeneration;
    regenDocsByGen.set(gen, doc);
    const fromEditRollback = keepPreviewForEditRollback;
    if (fromEditRollback) {
      keepPreviewForEditRollback = false;
      regenKeepsPreview.add(gen);
    }
    const keepHeldPreview = get().previewCommitHeld || get().previewEditHeld || fromEditRollback;
    if (!keepHeldPreview) {
      currentPreviewGeneration++;
      pendingPreviewDoc = null;
      pendingPreviewGen = 0;
      pendingFacePullReq = null;
      minAcceptedFacePullGen = currentPreviewGeneration;
      lastDisplayedFacePullGen = currentPreviewGeneration;
    }
    regenPreviewGenAtDispatch.set(gen, currentPreviewGeneration);
    inFlightRegenActive = true;
    inFlightRegenDocId = doc.id;
    inFlightRegenFeatureCount = doc.features.length;
    inFlightRegenStartedAt = Date.now();
    pendingRegenDoc = null;
    pendingRegenGen = 0;
    pendingRegenSkipTess = false;

    set({
      status: 'regenerating',
      generation: gen,
      progress: 0.08,
      progressDetail: 'benchmark',
      ...(!get().previewCommitHeld
        ? { previewSolids: null, previewError: null, previewBusy: false }
        : {}),
    });

    postToWorker(
      {
        type: 'REGEN_DOCUMENT',
        document: doc,
        generation: gen,
        bypassCache: true,
      },
      true,
    );
  },

  setVariableDragActive: (active: boolean) => {
    const wasActive = variableDragActive;
    variableDragActive = active;
    if (wasActive && !active && (lastCompletedWasFastTess || pendingRegenFastTess)) {
      lastCompletedWasFastTess = false;
      pendingRegenFastTess = false;
      const doc = useDocumentStore.getState().document;
      if (doc) get().regenerate(doc);
    }
  },

  regeneratePreview: (doc: DocumentModel) => {
    if (typeof Worker === 'undefined') return;
    if (canPreemptPreviewWorker()) {
      preemptPreviewWorker('Preview superseded');
    }
    if (!workerInstance) {
      get().initWorker(false, get().status === 'ready');
    }
    if (!workerInstance) return;

    currentPreviewGeneration++;
    const gen = currentPreviewGeneration;
    pendingFacePullReq = null;
    if (get().previewCommitHeld) set({ previewCommitHeld: false });

    if (previewWorkerBusy) {
      pendingPreviewDoc = doc;
      pendingPreviewGen = gen;
      if (!get().previewBusy) set({ previewBusy: true });
      return;
    }

    previewWorkerBusy = true;
    inFlightPreviewStartedAt = performance.now();
    set({ previewBusy: true });
    const knownPreviewBodyIds = get().solids.map((s) => s.bodyId);
    postToWorker({
      type: 'REGEN_DOCUMENT',
      document: doc,
      generation: gen,
      preview: true,
      ...(knownPreviewBodyIds.length > 0 ? { knownBodyIds: knownPreviewBodyIds } : {}),
    });
  },

  previewFacePull: (
    doc: DocumentModel,
    bodyId: string,
    faceName: string,
    distance: number,
    at?: [number, number, number],
    operation: 'join' | 'cut' | 'new' = 'join',
  ) => {
    if (typeof Worker === 'undefined') return;
    if (canPreemptPreviewWorker()) {
      preemptPreviewWorker('Preview superseded');
    }
    if (!workerInstance) {
      get().initWorker(false, get().status === 'ready');
    }
    if (!workerInstance) return;

    currentPreviewGeneration++;
    const gen = currentPreviewGeneration;
    pendingPreviewDoc = null;
    pendingPreviewGen = 0;
    if (get().previewCommitHeld) set({ previewCommitHeld: false });

    const req: Omit<WorkerPreviewFacePullRequest, 'type'> = {
      generation: gen,
      document: doc,
      bodyId,
      faceName,
      distance,
      ...(at ? { at } : {}),
      operation,
    };

    if (previewWorkerBusy) {
      pendingFacePullReq = req;
      if (!get().previewBusy) set({ previewBusy: true });
      return;
    }

    previewWorkerBusy = true;
    inFlightPreviewStartedAt = performance.now();
    set({ previewBusy: true });
    postToWorker({
      type: 'PREVIEW_FACE_PULL',
      ...req,
    } satisfies WorkerPreviewFacePullRequest);
  },

  setTessQuality: (quality: ResolvedTessQuality) => {
    activeTessQuality = quality;
    set({ hydratedFromCache: false });
    if (workerInstance) {
      postToWorker({ type: 'SET_TESS_QUALITY', quality });
    }
  },

  syncPlugins: (plugins: WorkerPluginPayload[]) => {
    activeWorkerPlugins = plugins.slice();
    if (workerInstance) {
      postToWorker({ type: 'SYNC_PLUGINS', plugins: activeWorkerPlugins });
    }
  },

  clearPreview: () => {
    if (canPreemptPreviewWorker(600, 300)) {
      preemptPreviewWorker('Preview cleared');
    }
    keepPreviewForEditRollback = false;
    regenKeepsPreview.clear();
    currentPreviewGeneration++;
    pendingPreviewDoc = null;
    pendingPreviewGen = 0;
    pendingFacePullReq = null;
    minAcceptedFacePullGen = currentPreviewGeneration;
    lastDisplayedFacePullGen = currentPreviewGeneration;
    set({ previewSolids: null, previewError: null, previewBusy: false, previewCommitHeld: false, previewEditHeld: false });
  },

  holdPreview: () => {
    keepPreviewForEditRollback = false;
    regenKeepsPreview.clear();
    currentPreviewGeneration++;
    pendingPreviewDoc = null;
    pendingPreviewGen = 0;
    pendingFacePullReq = null;
    minAcceptedFacePullGen = currentPreviewGeneration;
    lastDisplayedFacePullGen = currentPreviewGeneration;
    set({ previewBusy: false, previewCommitHeld: true, previewEditHeld: false });
  },

  holdSolidsForEdit: (solids?: TessellatedSolid[]) => {
    const held = solids ?? get().previewSolids ?? get().solids;
    if (!held || held.length === 0) return false;
    keepPreviewForEditRollback = true;
    regenKeepsPreview.clear();
    currentPreviewGeneration++;
    pendingPreviewDoc = null;
    pendingPreviewGen = 0;
    pendingFacePullReq = null;
    minAcceptedFacePullGen = currentPreviewGeneration;
    lastDisplayedFacePullGen = currentPreviewGeneration;
    set({
      previewSolids: held,
      previewError: null,
  headlessWalkActive: false,
      previewBusy: false,
      previewEditHeld: true,
      previewCommitHeld: false,
    });
    return true;
  },

  failCommit: (message: string) => {
    keepPreviewForEditRollback = false;
    regenKeepsPreview.clear();
    currentPreviewGeneration++;
    pendingPreviewDoc = null;
    pendingPreviewGen = 0;
    pendingFacePullReq = null;
    minAcceptedFacePullGen = currentPreviewGeneration;
    lastDisplayedFacePullGen = currentPreviewGeneration;
    set({
      previewSolids: null,
      previewError: null,
  headlessWalkActive: false,
      previewBusy: false,
      previewCommitHeld: false,
      previewEditHeld: false,
      commitError: message,
    });
  },
}));

setAfterUserEdit(() => {
  useKernelStore.setState({ commitError: null });
});

/** False while the viewport is showing a saved picture instead of a rebuilt solid. */
export function kernelAcceptsModelEdits(): boolean {
  return !useKernelStore.getState().hydratedFromCache;
}

/**
 * Wraps a Three.js object's `raycast` method so picking is suppressed while
 * the viewport is showing a cached display picture, and resumes automatically
 * the moment the kernel finishes rebuilding — even when `solids` reuses the
 * cached mesh array without triggering a React geometry rebuild.
 */
export function guardModelRaycast<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  T extends { raycast: (...args: any[]) => any },
>(obj: T): T {
  const originalRaycast = obj.raycast;
  obj.raycast = function (this: T, ...args: Parameters<T['raycast']>): ReturnType<T['raycast']> {
    if (!kernelAcceptsModelEdits()) return undefined as ReturnType<T['raycast']>;
    return originalRaycast.apply(this, args);
  };
  return obj;
}

export function kernelCanProbe(): boolean {
  if (!workerInstance && typeof Worker !== 'undefined') {
    const ks = useKernelStore.getState();
    ks.initWorker(false, ks.status === 'ready');
  }
  return workerInstance !== null;
}

/** Feature reports for a document that has not been committed. Does not change the model on screen. */
export function probeFeatureReports(
  doc: DocumentModel,
): Promise<{ features: FeatureReport[]; error?: string }> {
  if (canPreemptPreviewWorker(400, 250)) {
    preemptPreviewWorker('Preempted for commit');
  }
  if (!workerInstance) {
    return Promise.reject(new Error('Geometry worker is unavailable.'));
  }
  const requestId = nextProbeRequestId++;
  const startedAt = performance.now();
  return new Promise((resolve, reject) => {
    pendingProbes.set(requestId, {
      resolve: (res) => {
        const elapsed = performance.now() - startedAt;
        if (elapsed >= 30) {
          usePerfLogStore.getState().record('kernel', 'Commit Probe', elapsed, `${doc.features.length} feat`);
        }
        resolve(res);
      },
      reject,
    });
    postToWorker({
      type: 'PROBE_DOCUMENT',
      requestId,
      document: doc,
    });
  });
}

/** Re-tessellate visible zoomed-in faces & edges off the main thread when the user zooms in close. */
export function refineViewportRegion(
  doc: DocumentModel,
  generation: number,
  targets: RegionRefinementTarget[],
  tolerance: number,
  angleDeg: number,
): Promise<RefinedRegionPatch[]> {
  if (!workerInstance || targets.length === 0 || generation !== currentGeneration) {
    return Promise.resolve([]);
  }
  const requestId = nextRefineRegionRequestId++;
  return new Promise((resolve, reject) => {
    pendingRefineRegions.set(requestId, { resolve, reject });
    postToWorker({
      type: 'REFINE_REGION',
      requestId,
      generation,
      document: doc,
      targets,
      tolerance,
      angleDeg,
    });
  });
}

/** Find the largest solvable fillet radius for the given edges in the worker without tessellating. */
export function findMaxFilletRadius(
  doc: DocumentModel,
  edges: FilletEdgeRef[],
  options?: {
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
  },
): Promise<{ maxRadiusMm: number; error?: string }> {
  if (!workerInstance && typeof Worker !== 'undefined') {
    useKernelStore.getState().initWorker();
  }
  if (!workerInstance || edges.length === 0) {
    return Promise.resolve({ maxRadiusMm: 0 });
  }
  const requestId = nextMaxFilletRequestId++;
  return new Promise((resolve, reject) => {
    if (pendingMaxFillets.size === 0) {
      inFlightMaxFilletStartedAt = performance.now();
    }
    pendingMaxFillets.set(requestId, { resolve, reject });
    postToWorker({
      type: 'FIND_MAX_FILLET',
      requestId,
      document: doc,
      edges,
      ...(options ? { options } : {}),
    });
  });
}
