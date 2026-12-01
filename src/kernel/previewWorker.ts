/**
 * Dedicated Geometry Preview Web Worker
 * Parses STEP/CAD files and streams preview solids one body at a time without
 * ever blocking the main CAD editing worker.
 */
import type { LibraryBodyInfo } from '../fusion/bridge';
import {
  boundsFromRawBbox,
  partitionInitialSolidIndices,
  type RawBbox,
} from '../fusion/bodyMatch';
import { SMLibKernelAdapter, type TessellatedSolid } from './adapter';

const adapter = new SMLibKernelAdapter();
let isInitialized = false;
let activeRequestId = 0;
let activeCacheKey: string | null = null;

export type PreviewWorkerRequest =
  | {
      type: 'PREVIEW_OPEN_STEP';
      requestId: number;
      cacheKey: string;
      filename: string;
      dataBase64: string;
      metaBodies?: LibraryBodyInfo[];
      allBodiesExported?: boolean;
    }
  | {
      type: 'PREVIEW_TESSELLATE_INDICES';
      requestId: number;
      cacheKey: string;
      filename: string;
      dataBase64: string;
      indices: number[];
      namesBySolidIndex?: Record<number, string>;
    }
  | {
      type: 'PREVIEW_CANCEL';
      requestId?: number;
    };

export type PreviewProgressPhase = 'parsing' | 'tessellating' | 'lazy_body';

export type PreviewWorkerResponse =
  | { type: 'PREVIEW_WORKER_READY' }
  | {
      type: 'PREVIEW_PROGRESS';
      requestId: number;
      phase: PreviewProgressPhase;
      done: number;
      total: number;
      percent: number;
      currentName?: string;
    }
  | {
      type: 'PREVIEW_PARSED';
      requestId: number;
      totalSolids: number;
      solidBboxes: (RawBbox | null)[];
      initialIndices: number[];
      hiddenSolidIndices: number[];
      bodyToSolid: (number | null)[];
    }
  | {
      type: 'PREVIEW_SOLID';
      requestId: number;
      solidIndex: number;
      solid: TessellatedSolid;
      done: number;
      total: number;
    }
  | {
      type: 'PREVIEW_DONE';
      requestId: number;
    }
  | {
      type: 'PREVIEW_ERROR';
      requestId: number;
      error: string;
    };

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function collectSolidTransferables(solid: TessellatedSolid): Transferable[] {
  const transfer: Transferable[] = [];
  for (const f of solid.faces) {
    transfer.push(f.positions.buffer, f.normals.buffer, f.indices.buffer);
  }
  for (const edge of solid.edges) {
    transfer.push(edge.points.buffer);
  }
  return transfer;
}

function ensureParsedStep(
  cacheKey: string,
  filename: string,
  dataBase64: string,
) {
  if (activeCacheKey && activeCacheKey !== cacheKey) {
    adapter.clearImportCache();
    activeCacheKey = null;
  }
  const bodies = adapter.importBodiesFromBase64(dataBase64, filename, 'asset_preview');
  activeCacheKey = cacheKey;
  return bodies;
}

self.onmessage = async (e: MessageEvent<PreviewWorkerRequest>) => {
  const data = e.data;

  if (data.type === 'PREVIEW_CANCEL') {
    if (!data.requestId || data.requestId === activeRequestId) {
      activeRequestId = 0;
    }
    return;
  }

  if (data.type === 'PREVIEW_OPEN_STEP') {
    const requestId = data.requestId;
    activeRequestId = requestId;
    try {
      if (!isInitialized) {
        self.postMessage({
          type: 'PREVIEW_PROGRESS',
          requestId,
          phase: 'parsing',
          done: 0,
          total: 1,
          percent: 3,
          currentName: 'Initializing geometry kernel…',
        } satisfies PreviewWorkerResponse);
        await yieldTick();
        if (activeRequestId !== requestId) return;
        await adapter.init();
        isInitialized = true;
      }

      self.postMessage({
        type: 'PREVIEW_PROGRESS',
        requestId,
        phase: 'parsing',
        done: 0,
        total: 1,
        percent: 8,
        currentName: `Parsing ${data.filename}…`,
      } satisfies PreviewWorkerResponse);
      await yieldTick();
      if (activeRequestId !== requestId) return;

      const imported = ensureParsedStep(data.cacheKey, data.filename, data.dataBase64);
      if (activeRequestId !== requestId) return;

      const solidBboxes: (RawBbox | null)[] = imported.map((item) => {
        try {
          const box = adapter.bbox(item.shape);
          return {
            min: [box.min.x, box.min.y, box.min.z],
            max: [box.max.x, box.max.y, box.max.z],
          };
        } catch {
          return null;
        }
      });
      const solidBounds = solidBboxes.map((b) => boundsFromRawBbox(b));
      const { bodyToSolid, initialVisibleIndices, hiddenSolidIndices } =
        partitionInitialSolidIndices(
          data.metaBodies,
          solidBounds,
          Boolean(data.allBodiesExported),
        );

      const namesBySolid = new Map<number, string>();
      data.metaBodies?.forEach((b, bIdx) => {
        const sIdx = bodyToSolid[bIdx];
        if (sIdx !== null && sIdx !== undefined && !namesBySolid.has(sIdx)) {
          namesBySolid.set(sIdx, b.name);
        }
      });

      self.postMessage({
        type: 'PREVIEW_PARSED',
        requestId,
        totalSolids: imported.length,
        solidBboxes,
        initialIndices: initialVisibleIndices,
        hiddenSolidIndices: Array.from(hiddenSolidIndices),
        bodyToSolid,
      } satisfies PreviewWorkerResponse);

      const total = initialVisibleIndices.length;
      for (let i = 0; i < total; i += 1) {
        await yieldTick();
        if (activeRequestId !== requestId) return;
        const solidIdx = initialVisibleIndices[i]!;
        const item = imported[solidIdx];
        if (!item) continue;

        const bodyName = namesBySolid.get(solidIdx) ?? `Body ${solidIdx + 1}`;
        self.postMessage({
          type: 'PREVIEW_PROGRESS',
          requestId,
          phase: 'tessellating',
          done: i,
          total,
          percent: Math.min(99, 12 + Math.round((i / Math.max(1, total)) * 86)),
          currentName: bodyName,
        } satisfies PreviewWorkerResponse);
        await yieldTick();
        if (activeRequestId !== requestId) return;

        const solid = adapter.tessellatePreviewSolid(
          `asset_preview_${solidIdx}`,
          item.shape,
          item.nameTable,
        );
        if (activeRequestId !== requestId) return;

        const transfer = collectSolidTransferables(solid);
        self.postMessage(
          {
            type: 'PREVIEW_SOLID',
            requestId,
            solidIndex: solidIdx,
            solid,
            done: i + 1,
            total,
          } satisfies PreviewWorkerResponse,
          { transfer },
        );
      }

      if (activeRequestId === requestId) {
        self.postMessage({
          type: 'PREVIEW_DONE',
          requestId,
        } satisfies PreviewWorkerResponse);
      }
    } catch (err: unknown) {
      if (activeRequestId === requestId) {
        self.postMessage({
          type: 'PREVIEW_ERROR',
          requestId,
          error: err instanceof Error ? err.message : String(err),
        } satisfies PreviewWorkerResponse);
      }
    }
    return;
  }

  if (data.type === 'PREVIEW_TESSELLATE_INDICES') {
    const requestId = data.requestId;
    activeRequestId = requestId;
    try {
      if (!isInitialized) {
        await adapter.init();
        isInitialized = true;
      }
      if (activeCacheKey !== data.cacheKey) {
        self.postMessage({
          type: 'PREVIEW_PROGRESS',
          requestId,
          phase: 'lazy_body',
          done: 0,
          total: data.indices.length,
          percent: 8,
          currentName: `Parsing ${data.filename}…`,
        } satisfies PreviewWorkerResponse);
        await yieldTick();
        if (activeRequestId !== requestId) return;
      }

      const imported = ensureParsedStep(data.cacheKey, data.filename, data.dataBase64);
      const total = data.indices.length;

      for (let i = 0; i < total; i += 1) {
        await yieldTick();
        if (activeRequestId !== requestId) return;
        const solidIdx = data.indices[i]!;
        const item = imported[solidIdx];
        if (!item) continue;

        const bodyName = data.namesBySolidIndex?.[solidIdx] ?? `Body ${solidIdx + 1}`;
        self.postMessage({
          type: 'PREVIEW_PROGRESS',
          requestId,
          phase: 'lazy_body',
          done: i,
          total,
          percent: Math.min(99, 10 + Math.round((i / Math.max(1, total)) * 88)),
          currentName: bodyName,
        } satisfies PreviewWorkerResponse);
        await yieldTick();
        if (activeRequestId !== requestId) return;

        const solid = adapter.tessellatePreviewSolid(
          `asset_preview_${solidIdx}`,
          item.shape,
          item.nameTable,
        );
        if (activeRequestId !== requestId) return;

        const transfer = collectSolidTransferables(solid);
        self.postMessage(
          {
            type: 'PREVIEW_SOLID',
            requestId,
            solidIndex: solidIdx,
            solid,
            done: i + 1,
            total,
          } satisfies PreviewWorkerResponse,
          { transfer },
        );
      }

      if (activeRequestId === requestId) {
        self.postMessage({
          type: 'PREVIEW_DONE',
          requestId,
        } satisfies PreviewWorkerResponse);
      }
    } catch (err: unknown) {
      if (activeRequestId === requestId) {
        self.postMessage({
          type: 'PREVIEW_ERROR',
          requestId,
          error: err instanceof Error ? err.message : String(err),
        } satisfies PreviewWorkerResponse);
      }
    }
  }
};

self.postMessage({ type: 'PREVIEW_WORKER_READY' } satisfies PreviewWorkerResponse);
