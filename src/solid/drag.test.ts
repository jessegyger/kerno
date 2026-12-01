import { describe, expect, it } from 'vitest';
import { dragSigned, extrudeFaceSnap, faceSnapDistance, secondSideDistance } from './drag';

describe('extrude arrow drag', () => {
  it('keeps the current distance when the pointer has not moved', () => {
    expect(dragSigned(13, 13, 0)).toBe(0);
    expect(dragSigned(13, 13, 8)).toBe(8);
  });

  it('adds only the movement after the grab', () => {
    expect(dragSigned(13, 23, 0)).toBe(10);
    expect(dragSigned(13, 3, 5)).toBe(-5);
  });

  it('does not snap the length to the face the sketch is on', () => {
    expect(faceSnapDistance(0)).toBeNull();
    expect(faceSnapDistance(0.2)).toBeNull();
    expect(faceSnapDistance(-0.4)).toBeNull();
    expect(faceSnapDistance(12)).toBe(12);
  });

  it('cuts through when the click lands on a side wall', () => {
    expect(extrudeFaceSnap(-10, 1, -10, 0)).toBe(-10);
    expect(extrudeFaceSnap(-4, 0, -10, 0)).toBe(-10);
    expect(extrudeFaceSnap(6, 0.1, -10, 20)).toBe(20);
    expect(extrudeFaceSnap(0.1, 1, -10, 0)).toBeNull();
  });

  it('cuts through the next solid when the click lands on the face toward the sketch', () => {
    expect(extrudeFaceSnap(10, 1, 10, 40)).toBe(40);
    expect(extrudeFaceSnap(40, 1, 10, 40)).toBe(40);
    expect(extrudeFaceSnap(-10, 1, -40, -10)).toBe(-40);
  });

  it('stops on the inner face of a pocket instead of the outside of the body', () => {
    expect(extrudeFaceSnap(10, 1, -15, 25)).toBe(10);
    expect(extrudeFaceSnap(-10, 1, -25, 15)).toBe(-10);
    expect(extrudeFaceSnap(25, 1, -15, 25)).toBe(25);
  });

  it('grows the second side opposite the first', () => {
    expect(secondSideDistance(0, 1, 10, 4)).toBeCloseTo(6);
    expect(secondSideDistance(4, -1, 0, 3)).toBeCloseTo(7);
    expect(secondSideDistance(0, 1, 10, 12)).toBe(0);
  });
});
