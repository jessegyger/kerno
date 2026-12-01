/**
 * The assistant waits until a regeneration has finished before the next change.
 */

export interface KernelGate {
  status: string;
  hydratedFromCache: boolean;
  errorMessage: string | null;
  commitError: string | null;
}

export function kernelGateBusy(gate: KernelGate): boolean {
  return (
    gate.hydratedFromCache ||
    gate.status === 'regenerating' ||
    gate.status === 'loading_model' ||
    gate.status === 'loading_worker'
  );
}

export async function waitUntilKernelIdle(
  read: () => KernelGate,
  opts: {
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    settleMs?: number;
    /** Tests can still bound a wait. A real run has no time limit. */
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<{ ok: true } | { ok: false; error: string; stopped?: boolean }> {
  const sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = opts.now ?? (() => Date.now());
  const settleMs = opts.settleMs ?? 0;
  const started = now();
  let sawBusy = false;
  while (opts.timeoutMs === undefined || now() - started < opts.timeoutMs) {
    if (opts.signal?.aborted) return { ok: false, error: 'Stopped.', stopped: true };
    const gate = read();
    if (kernelGateBusy(gate)) {
      sawBusy = true;
      await sleep(40);
      continue;
    }
    if (sawBusy && (gate.commitError || (gate.status === 'error' && gate.errorMessage))) {
      return { ok: false, error: gate.commitError || gate.errorMessage || 'The edit failed.' };
    }
    if (sawBusy || now() - started >= settleMs) return { ok: true };
    await sleep(40);
  }
  return { ok: false, error: 'The model is still regenerating.' };
}
