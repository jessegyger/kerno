import { afterEach, describe, expect, it } from 'vitest';
import { releaseSurface, raiseSurface, raiseSurfaceAbove, surfaceZIndex } from './windowFocus';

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
});
