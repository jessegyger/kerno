import { describe, expect, it } from 'vitest';
import { rebuildButtonState } from './RebuildButton';
import type { CheckpointStaleInfo } from '../kernel/worker';

const stale: CheckpointStaleInfo = {
  docId: 'doc_a',
  storedVersion: '0.6.75',
  storedEpoch: 1,
  currentVersion: '0.6.79',
  currentEpoch: 1,
  reasons: ['Chamfer corners and walls'],
};

const base = { stale: null, docId: 'doc_a', status: 'ready', waiting: false, rebuilding: false };

describe('rebuildButtonState', () => {
  it('is quiet and clickable on a fresh model', () => {
    expect(rebuildButtonState(base)).toEqual({ mode: 'idle', disabled: false, title: 'Rebuild design' });
  });

  it('pulses for stale geometry of the open design and says what changed', () => {
    const state = rebuildButtonState({ ...base, stale });
    expect(state.mode).toBe('stale');
    expect(state.disabled).toBe(false);
    expect(state.title).toContain('Update geometry');
    expect(state.title).toContain('Kernos 0.6.75 (now 0.6.79)');
    expect(state.title).toContain('Chamfer corners and walls');
    expect(state.title).not.toContain('scratch');
  });

  it('ignores a stale report that belongs to another design', () => {
    expect(rebuildButtonState({ ...base, stale, docId: 'doc_b' }).mode).toBe('idle');
  });

  it('explains geometry cached before versions were tracked', () => {
    const title = rebuildButtonState({
      ...base,
      stale: { ...stale, storedVersion: null, storedEpoch: null, reasons: ['Built before geometry versions were tracked'] },
    }).title;
    expect(title).toContain('before geometry versions were tracked');
    expect(title).not.toContain('last built with');
  });

  it('spins while its own rebuild runs and is disabled during any rebuild', () => {
    expect(rebuildButtonState({ ...base, stale, status: 'regenerating', rebuilding: true })).toMatchObject({
      mode: 'busy',
      disabled: true,
    });
    expect(rebuildButtonState({ ...base, status: 'regenerating' })).toMatchObject({ mode: 'idle', disabled: true });
    expect(rebuildButtonState({ ...base, waiting: true }).disabled).toBe(true);
  });
});
