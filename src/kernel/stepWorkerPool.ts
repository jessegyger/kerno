/**
 * Main-thread dynamic Web Worker pool for parallel multi-body STEP imports.
 *
 * Spawns 2–6 temporary `stepShardWorker.ts` workers (from the main thread so Chrome,
 * Safari/iPadOS, Firefox, and Vite builds all work identically without nested-worker
 * issues), feeds shards heaviest-first as workers become idle, streams live per-body
 * progress, and terminates every helper worker immediately on completion or abort.
 */
import type { ResolvedTessQuality } from './tessQuality';
import type { StepShard } from './stepShard';
import type {
  StepShardWorkerBodyResult,
  StepShardWorkerOutbound,
  StepShardWorkerRunRequest,
} from './stepShardWorker';

export interface StepShardPoolRequest {
  filename: string;
  shards: StepShard[];
  totalBodiesHint: number;
  heal: boolean;
  tessQuality: ResolvedTessQuality;
}

export interface StepShardPoolCallbacks {
  signal?: AbortSignal;
  onProgress?: (info: {
    fraction: number;
    completedShards: number;
    totalShards: number;
    completedBodies: number;
    activeWorkers: number;
    workerCount: number;
    activePhase: 'parsing' | 'meshing';
    /** Live status hint for active workers (e.g. "parsing B-Rep" or "meshing 142/500"). */
    activeSummary?: string;
  }) => void;
}

/** Pick a safe worker count based on CPU cores and device RAM (when reported by the browser). */
export function computeStepPoolWorkerCount(shardCount: number): number {
  if (shardCount < 2) return 1;
  const cores =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4;
  const deviceMemGb =
    typeof navigator !== 'undefined' &&
    typeof (navigator as unknown as { deviceMemory?: number }).deviceMemory === 'number'
      ? (navigator as unknown as { deviceMemory: number }).deviceMemory
      : 8;
  const maxByRam = deviceMemGb <= 4 ? 2 : deviceMemGb <= 6 ? 3 : 6;
  const target = Math.max(2, Math.min(maxByRam, cores - 2));
  return Math.min(target, shardCount);
}

/**
 * Execute all STEP shards across a temporary Web Worker pool and return the flattened
 * body results in exact original shard order (`0..shards.length-1`).
 */
export function runStepShardPool(
  req: StepShardPoolRequest,
  callbacks: StepShardPoolCallbacks = {},
): Promise<StepShardWorkerBodyResult[]> {
  if (typeof Worker === 'undefined') {
    return Promise.reject(new Error('Web Workers are not available in this environment.'));
  }
  if (req.shards.length === 0) {
    return Promise.resolve([]);
  }
  if (callbacks.signal?.aborted) {
    return Promise.reject(new Error('STEP import cancelled.'));
  }

  const workerCount = computeStepPoolWorkerCount(req.shards.length);
  // Longest-processing-time-first (heaviest shard first) avoids tail stragglers.
  const queue = [...req.shards].sort((a, b) => b.geomEntityCount - a.geomEntityCount);
  const results: Array<StepShardWorkerBodyResult[] | null> = new Array(req.shards.length).fill(null);
  const activeShards = new Map<
    number,
    { phase: 'parsing' | 'meshing'; doneBodies: number; totalBodies: number }
  >();
  let nextQueueIdx = 0;
  let completedShards = 0;
  let completedBodies = 0;
  let settled = false;

  const emitProgress = () => {
    let activeBodyDone = 0;
    let partialShardFrac = 0;
    let anyMeshing = false;
    let singleActiveHint: string | undefined;
    for (const s of activeShards.values()) {
      activeBodyDone += s.doneBodies;
      if (s.phase === 'meshing') {
        anyMeshing = true;
        partialShardFrac +=
          s.totalBodies > 0 ? 0.4 + 0.6 * (s.doneBodies / s.totalBodies) : 0.4;
        if (activeShards.size === 1 && s.totalBodies > 0) {
          singleActiveHint = `meshing ${s.doneBodies.toLocaleString()}/${s.totalBodies.toLocaleString()}`;
        }
      } else {
        partialShardFrac += 0.15;
        if (activeShards.size === 1) {
          singleActiveHint = 'parsing B-Rep';
        }
      }
    }
    const fraction = Math.min(
      0.99,
      (completedShards + partialShardFrac) / Math.max(1, req.shards.length),
    );
    callbacks.onProgress?.({
      fraction,
      completedShards,
      totalShards: req.shards.length,
      completedBodies: completedBodies + activeBodyDone,
      activeWorkers: activeShards.size,
      workerCount,
      activePhase: anyMeshing ? 'meshing' : 'parsing',
      ...(singleActiveHint ? { activeSummary: singleActiveHint } : {}),
    });
  };

  return new Promise<StepShardWorkerBodyResult[]>((resolve, reject) => {
    const workers: Worker[] = [];

    const cleanup = () => {
      if (callbacks.signal) {
        callbacks.signal.removeEventListener('abort', onAbort);
      }
      for (const w of workers) {
        try {
          w.terminate();
        } catch {
          // ignore
        }
      }
      workers.length = 0;
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const flat: StepShardWorkerBodyResult[] = [];
      for (let i = 0; i < results.length; i += 1) {
        const chunk = results[i];
        if (!chunk) continue;
        const shardOffset = flat.length;
        for (let j = 0; j < chunk.length; j += 1) {
          const item = chunk[j]!;
          if (item.kind === 'instance') {
            flat.push({ ...item, protoIdx: item.protoIdx + shardOffset });
          } else {
            flat.push(item);
          }
        }
      }
      resolve(flat);
    };

    const onAbort = () => {
      fail(new Error('STEP import cancelled.'));
    };

    if (callbacks.signal) {
      callbacks.signal.addEventListener('abort', onAbort, { once: true });
    }

    const dispatchNext = (worker: Worker) => {
      if (settled || nextQueueIdx >= queue.length) return;
      const shard = queue[nextQueueIdx++]!;
      activeShards.set(shard.shardIndex, { phase: 'parsing', doneBodies: 0, totalBodies: 0 });
      const bytes =
        shard.bytes.byteOffset === 0 && shard.bytes.byteLength === shard.bytes.buffer.byteLength
          ? shard.bytes
          : shard.bytes.slice();
      const msg: StepShardWorkerRunRequest = {
        type: 'RUN_SHARD',
        shardIndex: shard.shardIndex,
        filename: req.filename,
        bytes,
        totalBodiesHint: req.totalBodiesHint,
        heal: req.heal,
        tessQuality: req.tessQuality,
      };
      worker.postMessage(msg, [bytes.buffer]);
    };

    callbacks.onProgress?.({
      fraction: 0,
      completedShards: 0,
      totalShards: req.shards.length,
      completedBodies: 0,
      activeWorkers: 0,
      workerCount,
      activePhase: 'parsing',
    });

    for (let i = 0; i < workerCount; i += 1) {
      let worker: Worker;
      try {
        worker = new Worker(new URL('./stepShardWorker.ts', import.meta.url), {
          type: 'module',
        });
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      workers.push(worker);

      worker.onmessage = (event: MessageEvent<StepShardWorkerOutbound>) => {
        if (settled) return;
        const data = event.data;
        if (!data) return;
        if (data.type === 'SHARD_READY') {
          dispatchNext(worker);
          return;
        }
        if (data.type === 'SHARD_PROGRESS') {
          activeShards.set(data.shardIndex, {
            phase: data.phase,
            doneBodies: data.doneBodies,
            totalBodies: data.totalBodies,
          });
          emitProgress();
          return;
        }
        if (data.type === 'SHARD_ERROR') {
          fail(new Error(data.message || `Shard ${data.shardIndex} failed`));
          return;
        }
        if (data.type === 'SHARD_RESULT') {
          activeShards.delete(data.shardIndex);
          results[data.shardIndex] = data.bodies;
          completedShards += 1;
          completedBodies += data.bodies.length;
          emitProgress();
          if (completedShards === req.shards.length) {
            finish();
          } else {
            dispatchNext(worker);
          }
        }
      };

      worker.onerror = (ev) => {
        fail(new Error(ev.message || 'STEP shard worker crashed.'));
      };
    }
  });
}
