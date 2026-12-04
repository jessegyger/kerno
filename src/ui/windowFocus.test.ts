import { afterEach, describe, expect, it } from 'vitest';
import { releaseSurface, raiseSurface, surfaceZIndex } from './windowFocus';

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
});
