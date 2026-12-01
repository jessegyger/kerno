import { beforeEach, describe, expect, it } from 'vitest';
import { formatPerfLogText, formatPerfMs, usePerfLogStore } from './perfLogStore';

describe('perfLogStore', () => {
  beforeEach(() => {
    usePerfLogStore.getState().clear();
  });

  it('records entries newest-first and clears them', () => {
    const store = usePerfLogStore.getState();
    store.record('mesh', 'Face Pull', 1.4);
    store.record('kernel', 'Face Pull (preview)', 142.8, 'join');

    const entries = usePerfLogStore.getState().entries;
    expect(entries).toHaveLength(2);
    expect(entries[0].engine).toBe('kernel');
    expect(entries[0].op).toBe('Face Pull (preview)');
    expect(entries[0].detail).toBe('join');
    expect(entries[1].engine).toBe('mesh');
    expect(entries[1].op).toBe('Face Pull');

    usePerfLogStore.getState().clear();
    expect(usePerfLogStore.getState().entries).toHaveLength(0);
  });

  it('formats milliseconds and copyable text with kernel version', () => {
    expect(formatPerfMs(1.26)).toBe('1.3 ms');
    expect(formatPerfMs(142.8)).toBe('143 ms');

    const store = usePerfLogStore.getState();
    store.record('mesh', 'Fillet', 2.4, 'clamped');
    store.record('kernel', 'Full Regen', 210, '8 feat');

    const text = formatPerfLogText(
      usePerfLogStore.getState().entries,
      'Kernos 0.6.2-r3',
      'Extrude Snap Test',
    );
    expect(text).toContain('Kerno Performance Log (Kernos 0.6.2-r3)');
    expect(text).toContain('Design: Extrude Snap Test');
    expect(text).toContain('KERNEL');
    expect(text).toContain('MESH  ');
    expect(text).toContain('Full Regen — 8 feat');
    expect(text).toContain('Fillet — clamped');
  });
});
