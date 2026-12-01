import { describe, expect, it } from 'vitest';
import { faceSideLabel, stackFaces, stackRowAt } from './faceStack';

const hit = (distance: number, bodyId: string, faceName: string, pickToken?: string) => ({
  distance,
  userData: { bodyId, faceName, ...(pickToken ? { pickToken } : {}) },
});

describe('face stack', () => {
  it('lists the faces under one ray, nearest first', () => {
    const faces = stackFaces([
      hit(40, 'body_a', 'f_back'),
      hit(10, 'body_a', 'f_front'),
      hit(25, 'body_b', 'f_mid'),
    ]);
    expect(faces.map((f) => f.faceName)).toEqual(['f_front', 'f_mid', 'f_back']);
  });

  it('keeps one row per face when the shape is hit through twice', () => {
    const faces = stackFaces([hit(10, 'body_a', 'f1'), hit(30, 'body_a', 'f1')]);
    expect(faces).toHaveLength(1);
    expect(faces[0].distance).toBe(10);
  });

  it('drops hits that are not solid faces', () => {
    const faces = stackFaces([
      { distance: 5, userData: null },
      { distance: 6, userData: { faceName: 'f1' } },
      { distance: 7, userData: { bodyId: 'body_a' } },
    ]);
    expect(faces).toHaveLength(0);
  });

  it('names the side a face looks at', () => {
    expect(faceSideLabel([0, 0, 1])).toBe('Top');
    expect(faceSideLabel([0, 0, -1])).toBe('Bottom');
    expect(faceSideLabel([0, 1, 0])).toBe('Back');
    expect(faceSideLabel([0, -1, 0])).toBe('Front');
    expect(faceSideLabel([1, 0, 0])).toBe('Right');
    expect(faceSideLabel([-1, 0, 0])).toBe('Left');
    expect(faceSideLabel(null)).toBe('Face');
  });

  it('maps the pointer down the list and clamps past both ends', () => {
    expect(stackRowAt(110, 100, 24, 4)).toBe(0);
    expect(stackRowAt(125, 100, 24, 4)).toBe(1);
    expect(stackRowAt(60, 100, 24, 4)).toBe(0);
    expect(stackRowAt(400, 100, 24, 4)).toBe(3);
  });
});
