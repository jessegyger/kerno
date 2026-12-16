import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { computeAlignTransform, type AlignPick } from './alignMath';

describe('alignMath', () => {
  it('aligns two planar faces flush (same normal) by default and flips 180 deg when flipped', () => {
    const from: AlignPick = {
      kind: 'face',
      bodyId: 'b1',
      label: 'Face · Body 1',
      origin: [0, 0, 10],
      axis: [0, 0, 1],
    };
    const to: AlignPick = {
      kind: 'face',
      bodyId: 'b2',
      label: 'Face · Body 2',
      origin: [30, 20, 50],
      axis: [1, 0, 0],
    };

    const aligned = computeAlignTransform(from, to);
    const pMoved = new THREE.Vector3(...from.origin).applyMatrix4(aligned.matrix);
    expect(pMoved.x).toBeCloseTo(30, 4);
    expect(pMoved.y).toBeCloseTo(20, 4);
    expect(pMoved.z).toBeCloseTo(50, 4);

    const nMoved = new THREE.Vector3(...from.axis!).transformDirection(aligned.matrix);
    expect(nMoved.x).toBeCloseTo(1, 4);
    expect(nMoved.y).toBeCloseTo(0, 4);
    expect(nMoved.z).toBeCloseTo(0, 4);

    const flipped = computeAlignTransform(from, to, { flip: true });
    const nFlipped = new THREE.Vector3(...from.axis!).transformDirection(flipped.matrix);
    expect(nFlipped.x).toBeCloseTo(-1, 4);
    expect(nFlipped.y).toBeCloseTo(0, 4);
    expect(nFlipped.z).toBeCloseTo(0, 4);
  });

  it('handles 180-degree flipped faces and 90-degree angle rotation', () => {
    const from: AlignPick = {
      kind: 'face',
      bodyId: 'b1',
      label: 'Top',
      origin: [0, 0, 0],
      axis: [0, 0, 1],
      refX: [1, 0, 0],
    };
    const to: AlignPick = {
      kind: 'face',
      bodyId: 'b2',
      label: 'Top 2',
      origin: [0, 0, 20],
      axis: [0, 0, 1],
    };

    // Flipped face-to-face mates [0,0,1] -> [0,0,-1] (180 deg flip)
    const t = computeAlignTransform(from, to, { flip: true, angleDeg: 90 });
    const nMoved = new THREE.Vector3(0, 0, 1).transformDirection(t.matrix);
    expect(nMoved.z).toBeCloseTo(-1, 4);

    // Check 90 deg spin rotated a local X vector by 90 deg relative to 0 deg spin
    const t0 = computeAlignTransform(from, to, { flip: true, angleDeg: 0 });
    const x0 = new THREE.Vector3(1, 0, 0).transformDirection(t0.matrix);
    const x90 = new THREE.Vector3(1, 0, 0).transformDirection(t.matrix);
    expect(x0.dot(x90)).toBeCloseTo(0, 4);
  });

  it('translates vertex-to-vertex without rotating', () => {
    const from: AlignPick = {
      kind: 'vertex',
      bodyId: 'b1',
      label: 'Vertex · Body 1',
      origin: [10, 5, 0],
    };
    const to: AlignPick = {
      kind: 'vertex',
      bodyId: 'b2',
      label: 'Vertex · Body 2',
      origin: [25, -5, 12],
    };
    const t = computeAlignTransform(from, to);
    expect(t.tx).toBeCloseTo(15, 4);
    expect(t.ty).toBeCloseTo(-10, 4);
    expect(t.tz).toBeCloseTo(12, 4);
    expect(t.rxDeg).toBe(0);
    expect(t.ryDeg).toBe(0);
    expect(t.rzDeg).toBe(0);
  });
});
