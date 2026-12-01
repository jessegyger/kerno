/**
 * Main-thread client for the dedicated Geometry Preview Worker.
 * Runs STEP/CAD preview parsing & tessellation completely off the main CAD worker,
 * with zero timeout, streaming per-body progress, and instant worker preemption
 * when switching designs or cancelling.
 */
import { createEmptyNameTable } from '../core/naming/names';
import type { LibraryBodyInfo } from '../fusion/bridge';
import type { RawBbox } from '../fusion/bodyMatch';
import type { TessellatedSolid } from './adapter';
import { WorkerPostQueue } from './workerQueue';
import type {
  PreviewProgressPhase,
  PreviewWorkerRequest,
  PreviewWorkerResponse,
} from './previewWorker';

export interface PreviewProgressInfo {
  phase: PreviewProgressPhase;
  done: number;
  total: number;
  percent: number;
  currentName?: string;
}

export interface PreviewParsedInfo {
  totalSolids: number;
  solidBboxes: (RawBbox | null)[];
  initialIndices: number[];
  hiddenSolidIndices: number[];
  bodyToSolid: (number | null)[];
}

interface PendingPreviewJob {
  requestId: number;
  cacheKey: string;
  onProgress?: (progress: PreviewProgressInfo) => void;
  onParsed?: (parsed: PreviewParsedInfo) => void;
  onSolid?: (solidIndex: number, solid: TessellatedSolid, done: number, total: number) => void;
  resolve: (solids: TessellatedSolid[]) => void;
  reject: (err: Error) => void;
  solidsByIndex: TessellatedSolid[];
}

let previewWorker: Worker | null = null;
const previewQueue = new WorkerPostQueue();
let nextRequestId = 1;
let activeJob: PendingPreviewJob | null = null;

export function createEmptyPlaceholder(solidIndex: number): TessellatedSolid {
  return {
    bodyId: `asset_preview_${solidIndex}`,
    faces: [],
    edges: [],
    volume: 0,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: createEmptyNameTable(),
  };
}

function attachWorkerHandlers(worker: Worker): void {
  worker.onmessage = (e: MessageEvent<PreviewWorkerResponse>) => {
    const data = e.data;
    if (data.type === 'PREVIEW_WORKER_READY') {
      previewQueue.markReady(worker);
      return;
    }
    const job = activeJob;
    if (!job || data.requestId !== job.requestId) return;

    if (data.type === 'PREVIEW_PROGRESS') {
      job.onProgress?.({
        phase: data.phase,
        done: data.done,
        total: data.total,
        percent: data.percent,
        currentName: data.currentName,
      });
      return;
    }

    if (data.type === 'PREVIEW_PARSED') {
      job.solidsByIndex = Array.from({ length: data.totalSolids }, (_, i) =>
        createEmptyPlaceholder(i),
      );
      job.onParsed?.({
        totalSolids: data.totalSolids,
        solidBboxes: data.solidBboxes,
        initialIndices: data.initialIndices,
        hiddenSolidIndices: data.hiddenSolidIndices,
        bodyToSolid: data.bodyToSolid,
      });
      return;
    }

    if (data.type === 'PREVIEW_SOLID') {
      while (job.solidsByIndex.length <= data.solidIndex) {
        job.solidsByIndex.push(createEmptyPlaceholder(job.solidsByIndex.length));
      }
      job.solidsByIndex[data.solidIndex] = data.solid;
      job.onSolid?.(data.solidIndex, data.solid, data.done, data.total);
      return;
    }

    if (data.type === 'PREVIEW_DONE') {
      activeJob = null;
      job.resolve(job.solidsByIndex);
      return;
    }

    if (data.type === 'PREVIEW_ERROR') {
      activeJob = null;
      job.reject(new Error(data.error));
    }
  };

  worker.onerror = (err) => {
    const msg = err.message || 'Preview worker encountered an unexpected error';
    const job = activeJob;
    activeJob = null;
    if (previewWorker === worker) {
      previewQueue.reset();
      worker.terminate();
      previewWorker = null;
    }
    job?.reject(new Error(msg));
  };

  worker.onmessageerror = () => {
    const job = activeJob;
    activeJob = null;
    if (previewWorker === worker) {
      previewQueue.reset();
      worker.terminate();
      previewWorker = null;
    }
    job?.reject(new Error('Preview worker message deserialization failed.'));
  };
}

function ensurePreviewWorker(): Worker {
  if (typeof Worker === 'undefined') {
    throw new Error('Geometry preview worker is unavailable.');
  }
  if (!previewWorker) {
    previewQueue.reset();
    previewWorker = new Worker(new URL('./previewWorker.ts', import.meta.url), {
      type: 'module',
    });
    attachWorkerHandlers(previewWorker);
  }
  return previewWorker;
}

/**
 * Terminates any stuck or active preview job immediately (freeing 100% of WASM heap
 * and unblocking subsequent tiny STEP files instantly).
 */
export function abortActivePreview(reason = 'Preview cancelled.'): void {
  const prev = activeJob;
  activeJob = null;
  previewQueue.reset();
  if (previewWorker) {
    previewWorker.terminate();
    previewWorker = null;
  }
  if (prev) {
    const err = new Error(reason);
    (err as Error & { aborted?: boolean }).aborted = true;
    prev.reject(err);
  }
}

export function isPreviewAbortError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { aborted?: boolean }).aborted === true,
  );
}

/**
 * Parse a STEP/CAD file once in the dedicated preview worker and stream ONLY initial visible
 * bodies one-by-one. Never times out; preempts any prior slow design via worker termination.
 */
export function openStepPreviewStreaming(params: {
  cacheKey: string;
  filename: string;
  dataBase64: string;
  metaBodies?: LibraryBodyInfo[];
  allBodiesExported?: boolean;
  onProgress?: (progress: PreviewProgressInfo) => void;
  onParsed?: (parsed: PreviewParsedInfo) => void;
  onSolid?: (solidIndex: number, solid: TessellatedSolid, done: number, total: number) => void;
}): Promise<TessellatedSolid[]> {
  if (activeJob) {
    abortActivePreview('Switched to another design.');
  }
  const worker = ensurePreviewWorker();
  const requestId = nextRequestId++;

  return new Promise<TessellatedSolid[]>((resolve, reject) => {
    activeJob = {
      requestId,
      cacheKey: params.cacheKey,
      onProgress: params.onProgress,
      onParsed: params.onParsed,
      onSolid: params.onSolid,
      resolve,
      reject,
      solidsByIndex: [],
    };
    const req: PreviewWorkerRequest = {
      type: 'PREVIEW_OPEN_STEP',
      requestId,
      cacheKey: params.cacheKey,
      filename: params.filename,
      dataBase64: params.dataBase64,
      metaBodies: params.metaBodies,
      allBodiesExported: params.allBodiesExported,
    };
    previewQueue.post(worker, req);
  });
}

/**
 * Tessellate deferred/hidden solid indices on demand, reusing the already-parsed
 * STEP geometry in `previewWorker` whenever the same `cacheKey` is still active.
 */
export function tessellateStepIndicesStreaming(params: {
  cacheKey: string;
  filename: string;
  dataBase64: string;
  indices: number[];
  namesBySolidIndex?: Record<number, string>;
  onProgress?: (progress: PreviewProgressInfo) => void;
  onSolid?: (solidIndex: number, solid: TessellatedSolid, done: number, total: number) => void;
}): Promise<Map<number, TessellatedSolid>> {
  if (params.indices.length === 0) return Promise.resolve(new Map());
  if (activeJob) {
    if (activeJob.cacheKey !== params.cacheKey) {
      abortActivePreview('Switched to another design.');
    } else {
      // Wait cooperatively by aborting only if switching design; for same design keep worker alive
      // cleanly by signalling cancel between bodies.
      previewQueue.post(previewWorker, {
        type: 'PREVIEW_CANCEL',
        requestId: activeJob.requestId,
      } satisfies PreviewWorkerRequest);
      const old = activeJob;
      activeJob = null;
      const err = new Error('Updated visible body selection.');
      (err as Error & { aborted?: boolean }).aborted = true;
      old.reject(err);
    }
  }

  const worker = ensurePreviewWorker();
  const requestId = nextRequestId++;
  const results = new Map<number, TessellatedSolid>();

  return new Promise<Map<number, TessellatedSolid>>((resolve, reject) => {
    activeJob = {
      requestId,
      cacheKey: params.cacheKey,
      onProgress: params.onProgress,
      onSolid: (sIdx, solid, done, total) => {
        results.set(sIdx, solid);
        params.onSolid?.(sIdx, solid, done, total);
      },
      resolve: () => resolve(results),
      reject,
      solidsByIndex: [],
    };
    const req: PreviewWorkerRequest = {
      type: 'PREVIEW_TESSELLATE_INDICES',
      requestId,
      cacheKey: params.cacheKey,
      filename: params.filename,
      dataBase64: params.dataBase64,
      indices: params.indices,
      namesBySolidIndex: params.namesBySolidIndex,
    };
    previewQueue.post(worker, req);
  });
}

/**
 * Drop-in replacement for full-file STEP preview (Asset Library, Comparator, Thumbnails)
 * using the dedicated preview worker with zero 60s timeout.
 */
export function previewImportFileViaPreviewWorker(
  filename: string,
  dataBase64: string,
  options?: {
    metaBodies?: LibraryBodyInfo[];
    allBodiesExported?: boolean;
    onProgress?: (progress: PreviewProgressInfo) => void;
  },
): Promise<TessellatedSolid[]> {
  return openStepPreviewStreaming({
    cacheKey: `${filename}:${dataBase64.length}:${dataBase64.slice(0, 48)}`,
    filename,
    dataBase64,
    metaBodies: options?.metaBodies,
    allBodiesExported: options?.allBodiesExported,
    onProgress: options?.onProgress,
  });
}
