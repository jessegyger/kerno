/**
 * Lightweight dedicated Web Worker for parallel STEP shard building & tessellation.
 *
 * Spawned on-demand from the main thread by `stepWorkerPool.ts` during large multi-body
 * STEP imports and terminated immediately once all shards finish so helper WASM memory
 * is released right back to the OS.
 */
import { SMLibKernelAdapter, type ShapeHandle, type TessellatedSolid } from './adapter';
import type { ResolvedTessQuality } from './tessQuality';

export type StepShardWorkerBodyResult =
  | {
      kind: 'smb';
      smbBytes: Uint8Array;
      faceNames: string[];
      tess: TessellatedSolid;
    }
  | {
      kind: 'instance';
      /** Index of the prototype body (shard-local in SHARD_RESULT, global after pool flatten). */
      protoIdx: number;
      /** Row-major 4x4 rigid transform matrix mapping prototype -> instance. */
      matrix: number[];
      tess: TessellatedSolid;
    };

export interface StepShardWorkerRunRequest {
  type: 'RUN_SHARD';
  shardIndex: number;
  filename: string;
  bytes: Uint8Array;
  totalBodiesHint: number;
  heal: boolean;
  tessQuality: ResolvedTessQuality;
}

export interface StepShardWorkerReadyMessage {
  type: 'SHARD_READY';
}

export interface StepShardWorkerProgressMessage {
  type: 'SHARD_PROGRESS';
  shardIndex: number;
  phase: 'parsing' | 'meshing';
  doneBodies: number;
  totalBodies: number;
}

export interface StepShardWorkerResultMessage {
  type: 'SHARD_RESULT';
  shardIndex: number;
  bodies: StepShardWorkerBodyResult[];
}

export interface StepShardWorkerErrorMessage {
  type: 'SHARD_ERROR';
  shardIndex: number;
  message: string;
}

export type StepShardWorkerOutbound =
  | StepShardWorkerReadyMessage
  | StepShardWorkerProgressMessage
  | StepShardWorkerResultMessage
  | StepShardWorkerErrorMessage;

const adapter = new SMLibKernelAdapter();
let initPromise: Promise<void> | null = null;

function ensureInit(): Promise<void> {
  if (!initPromise) {
    initPromise = adapter.init();
  }
  return initPromise;
}

function collectTransferables(bodies: StepShardWorkerBodyResult[]): Transferable[] {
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

self.onmessage = async (event: MessageEvent<StepShardWorkerRunRequest>) => {
  const req = event.data;
  if (!req || req.type !== 'RUN_SHARD') return;
  try {
    await ensureInit();
    adapter.setTessQuality(req.tessQuality);
    self.postMessage({
      type: 'SHARD_PROGRESS',
      shardIndex: req.shardIndex,
      phase: 'parsing',
      doneBodies: 0,
      totalBodies: 0,
    } satisfies StepShardWorkerProgressMessage);
    const imported = adapter.importBodiesFromData(req.bytes, req.filename, `shard_${req.shardIndex}`, {
      heal: req.heal,
    });
    const effectiveAssemblyCount = Math.max(req.totalBodiesHint, imported.length);
    self.postMessage({
      type: 'SHARD_PROGRESS',
      shardIndex: req.shardIndex,
      phase: 'meshing',
      doneBodies: 0,
      totalBodies: imported.length,
    } satisfies StepShardWorkerProgressMessage);
    const out: StepShardWorkerBodyResult[] = [];
    let lastProgressAt = performance.now();
    // Deduplicate consecutive rigid instances of the same assembly part (e.g., 1 screw
    // instanced 1,000x): tessellate & serialize the prototype ONCE and rigidly transform
    // its mesh + B-Rep handle for all remaining copies.
    let protoShape: ShapeHandle | null = null;
    let protoTess: TessellatedSolid | null = null;
    let protoLocalIdx = -1;
    try {
      for (let i = 0; i < imported.length; i += 1) {
        const item = imported[i]!;
        let handledAsInstance = false;
        if (protoShape && protoTess) {
          const m16 = adapter.detectRigidInstanceTransform(protoShape, item.shape);
          if (m16) {
            const instTess = adapter.rigidTransformTessellated(protoTess, m16, item.nameTable);
            instTess.bodyId = `__shard_${req.shardIndex}_${i}`;
            out.push({
              kind: 'instance',
              protoIdx: protoLocalIdx,
              matrix: m16,
              tess: instTess,
            });
            adapter.disposeShapeHandle(item.shape);
            handledAsInstance = true;
          }
        }
        if (!handledAsInstance) {
          if (protoShape) {
            adapter.disposeShapeHandle(protoShape);
            protoShape = null;
            protoTess = null;
            protoLocalIdx = -1;
          }
          const serialized = adapter.serializeShapeBrep(item.shape);
          if (!serialized) {
            adapter.disposeShapeHandle(item.shape);
            throw new Error(`Failed to serialize shard body ${i} from '${req.filename}'.`);
          }
          const tess = adapter.tessellateSolid(
            `__shard_${req.shardIndex}_${i}`,
            item.shape,
            item.nameTable,
            undefined,
            { assemblyBodyCount: effectiveAssemblyCount },
          );
          protoLocalIdx = out.length;
          protoShape = item.shape;
          protoTess = tess;
          out.push({
            kind: 'smb',
            smbBytes: serialized.smbBytes,
            faceNames: serialized.faceNames,
            tess,
          });
        }
        const now = performance.now();
        if (now - lastProgressAt >= 220) {
          lastProgressAt = now;
          self.postMessage({
            type: 'SHARD_PROGRESS',
            shardIndex: req.shardIndex,
            phase: 'meshing',
            doneBodies: i + 1,
            totalBodies: imported.length,
          } satisfies StepShardWorkerProgressMessage);
        }
      }
    } finally {
      if (protoShape) {
        adapter.disposeShapeHandle(protoShape);
      }
    }
    const transfer = collectTransferables(out);
    const msg: StepShardWorkerResultMessage = {
      type: 'SHARD_RESULT',
      shardIndex: req.shardIndex,
      bodies: out,
    };
    self.postMessage(msg, { transfer });
  } catch (err) {
    const msg: StepShardWorkerErrorMessage = {
      type: 'SHARD_ERROR',
      shardIndex: req.shardIndex,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(msg);
  }
};

void ensureInit()
  .then(() => {
    const ready: StepShardWorkerReadyMessage = { type: 'SHARD_READY' };
    self.postMessage(ready);
  })
  .catch((err) => {
    const msg: StepShardWorkerErrorMessage = {
      type: 'SHARD_ERROR',
      shardIndex: -1,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(msg);
  });
