import { describe, expect, it } from 'vitest';
import { autoFocusSelect, bindDraggedInput, grabDragArrow, type SelectableField } from './dragInput';

function field(): SelectableField & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    focus() {
      calls.push('focus');
    },
    select() {
      calls.push('select');
    },
  };
}

describe('drag arrow input focus', () => {
  it('focuses and selects the input that arrow changes', () => {
    const radius = field();
    const distance = field();
    const opposite = field();
    const releaseRadius = bindDraggedInput('fillet-radius', () => radius);
    const releaseDistance = bindDraggedInput('extrude-distance', () => distance);
    const releaseOpposite = bindDraggedInput('extrude-distance-2', () => opposite);

    grabDragArrow('fillet');
    expect(radius.calls).toEqual(['focus', 'select']);
    expect(distance.calls).toEqual([]);

    grabDragArrow('extrude');
    expect(distance.calls).toEqual(['focus', 'select']);
    expect(opposite.calls).toEqual([]);

    grabDragArrow('extrude-2');
    expect(opposite.calls).toEqual(['focus', 'select']);

    const moveActive = field();
    const releaseMove = bindDraggedInput('move-active', () => moveActive);
    grabDragArrow('move-active');
    expect(moveActive.calls).toEqual(['focus', 'select']);

    releaseMove();
    releaseRadius();
    releaseDistance();
    releaseOpposite();
  });

  it('skips programmatic auto-focus only on devices without hover', () => {
    const origWindow = globalThis.window;
    try {
      (globalThis as unknown as { window: { matchMedia: (q: string) => { matches: boolean } } }).window = {
        matchMedia: (q: string) => ({ matches: q === '(hover: none)' }),
      };
      const tabletField = field();
      autoFocusSelect(tabletField);
      expect(tabletField.calls).toEqual([]);
    } finally {
      if (origWindow === undefined) delete (globalThis as unknown as { window?: unknown }).window;
      else (globalThis as unknown as { window: unknown }).window = origWindow;
    }
  });

  it('keeps auto-focus on a touchscreen laptop that still has hover', () => {
    const origWindow = globalThis.window;
    try {
      (globalThis as unknown as { window: { matchMedia: (q: string) => { matches: boolean } } }).window = {
        matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' }),
      };
      const laptopField = field();
      autoFocusSelect(laptopField);
      expect(laptopField.calls).toEqual(['focus', 'select']);
    } finally {
      if (origWindow === undefined) delete (globalThis as unknown as { window?: unknown }).window;
      else (globalThis as unknown as { window: unknown }).window = origWindow;
    }
  });
});
