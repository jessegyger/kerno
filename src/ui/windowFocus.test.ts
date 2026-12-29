import { afterEach, describe, expect, it } from 'vitest';
import {
  releaseSurface,
  raiseSurface,
  raiseSurfaceAbove,
  setSurfaceRect,
  surfaceOverlapRects,
  surfaceOverlapsLower,
  surfaceZIndex,
} from './windowFocus';

const TEST_IDS = ['test:a', 'test:b', 'test:c'];

afterEach(() => {
  for (const id of TEST_IDS) releaseSurface(id);
});

describe('window focus stack', () => {
  it('puts the last raised surface in front of the others', () => {
    raiseSurface('test:a');
    raiseSurface('test:b');
    expect(surfaceZIndex('test:b')).toBeGreaterThan(surfaceZIndex('test:a'));

    raiseSurface('test:a');
    expect(surfaceZIndex('test:a')).toBeGreaterThan(surfaceZIndex('test:b'));
  });

  it('drops a surface that unmounts or is minimized', () => {
    raiseSurface('test:a');
    raiseSurface('test:b');
    const before = surfaceZIndex('test:b');
    releaseSurface('test:a');
    expect(surfaceZIndex('test:b')).toBeLessThan(before);
  });

  it('raises a toolbar above browser without overtaking an active tool HUD above both', () => {
    // test:a = toolbar, test:b = browser, test:c = active tool HUD
    raiseSurface('test:a');
    raiseSurface('test:b');
    raiseSurface('test:c');
    expect(surfaceZIndex('test:b')).toBeGreaterThan(surfaceZIndex('test:a'));
    expect(surfaceZIndex('test:c')).toBeGreaterThan(surfaceZIndex('test:b'));

    raiseSurfaceAbove('test:a', 'test:b');
    expect(surfaceZIndex('test:a')).toBeGreaterThan(surfaceZIndex('test:b'));
    expect(surfaceZIndex('test:c')).toBeGreaterThan(surfaceZIndex('test:a'));

    // Focusing browser again lifts it back in front of the toolbar
    raiseSurface('test:b');
    expect(surfaceZIndex('test:b')).toBeGreaterThan(surfaceZIndex('test:a'));
  });

  it('detects when a front surface overlaps a lower surface (and clears when separated)', () => {
    raiseSurface('test:a');
    raiseSurface('test:b');
    setSurfaceRect('test:a', { left: 10, top: 10, right: 210, bottom: 210 });
    setSurfaceRect('test:b', { left: 100, top: 100, right: 300, bottom: 300 });

    // test:b is in front of test:a and overlaps it -> exact local overlap rect (0,0,110,110)
    expect(surfaceOverlapsLower('test:b')).toBe(true);
    expect(surfaceOverlapRects('test:b')).toEqual([{ left: 0, top: 0, width: 110, height: 110 }]);
    expect(surfaceOverlapsLower('test:a')).toBe(false);
    expect(surfaceOverlapRects('test:a')).toEqual([]);

    // Bringing test:a to the front flips which surface gets the local overlap rect (90,90,110,110)
    raiseSurface('test:a');
    expect(surfaceOverlapsLower('test:a')).toBe(true);
    expect(surfaceOverlapRects('test:a')).toEqual([{ left: 90, top: 90, width: 110, height: 110 }]);
    expect(surfaceOverlapsLower('test:b')).toBe(false);

    // Moving test:a clear of test:b restores transparency on both
    setSurfaceRect('test:a', { left: 320, top: 10, right: 520, bottom: 210 });
    expect(surfaceOverlapsLower('test:a')).toBe(false);
    expect(surfaceOverlapsLower('test:b')).toBe(false);
  });
});
