import { describe, expect, it } from 'vitest';
import { kernelGateBusy, waitUntilKernelIdle, type KernelGate } from './regenGate';

function gate(patch: Partial<KernelGate> = {}): KernelGate {
  return {
    status: 'ready',
    hydratedFromCache: false,
    errorMessage: null,
    commitError: null,
    ...patch,
  };
}

describe('regeneration gate', () => {
  it('treats a rebuild and a cached picture as busy', () => {
    expect(kernelGateBusy(gate())).toBe(false);
    expect(kernelGateBusy(gate({ status: 'regenerating' }))).toBe(true);
    expect(kernelGateBusy(gate({ hydratedFromCache: true }))).toBe(true);
  });

  it('waits until a regeneration finishes', async () => {
    let time = 0;
    const states: KernelGate[] = [
      gate({ status: 'regenerating' }),
      gate({ status: 'regenerating' }),
      gate({ status: 'ready' }),
    ];
    const result = await waitUntilKernelIdle(() => states[Math.min(states.length - 1, Math.floor(time / 40))] ?? gate(), {
      now: () => time,
      sleep: async (ms) => {
        time += ms;
      },
      settleMs: 0,
      timeoutMs: 1000,
    });
    expect(result).toEqual({ ok: true });
    expect(time).toBeGreaterThanOrEqual(80);
  });

  it('reports a failed rebuild instead of starting the next change', async () => {
    let time = 0;
    const states = [gate({ status: 'regenerating' }), gate({ status: 'error', errorMessage: 'Fillet failed.', commitError: 'Fillet failed.' })];
    const result = await waitUntilKernelIdle(() => (time < 40 ? states[0] : states[1]), {
      now: () => time,
      sleep: async (ms) => {
        time += ms;
      },
      settleMs: 0,
      timeoutMs: 1000,
    });
    expect(result).toEqual({ ok: false, error: 'Fillet failed.' });
  });

  it('gives a quiet document a moment to start rebuilding', async () => {
    let time = 0;
    let sawRegen = false;
    const result = await waitUntilKernelIdle(
      () => {
        if (time >= 80 && time < 160) {
          sawRegen = true;
          return gate({ status: 'regenerating' });
        }
        return gate();
      },
      {
        now: () => time,
        sleep: async (ms) => {
          time += ms;
        },
        settleMs: 200,
        timeoutMs: 1000,
      },
    );
    expect(sawRegen).toBe(true);
    expect(result).toEqual({ ok: true });
    expect(time).toBeGreaterThanOrEqual(160);
  });

  it('waits out a long regeneration instead of giving up', async () => {
    let time = 0;
    const result = await waitUntilKernelIdle(
      () => (time < 200_000 ? gate({ status: 'regenerating' }) : gate()),
      {
        now: () => time,
        sleep: async (ms) => {
          time += ms;
        },
        settleMs: 0,
      },
    );
    expect(result).toEqual({ ok: true });
    expect(time).toBeGreaterThan(90_000);
  });

  it('stops waiting when the run is cancelled', async () => {
    const signal = { aborted: false } as AbortSignal;
    let time = 0;
    const result = await waitUntilKernelIdle(() => gate({ status: 'regenerating' }), {
      now: () => time,
      sleep: async (ms) => {
        time += ms;
        if (time > 80) (signal as { aborted: boolean }).aborted = true;
      },
      signal,
    });
    expect(result).toEqual({ ok: false, error: 'Stopped.', stopped: true });
  });
});
