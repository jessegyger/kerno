import { describe, expect, it } from 'vitest';
import { createNewDocument, type FeatureNode } from '../../core/document/types';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { SMLibKernelAdapter } from '../adapter';
import { buildDocumentBodies } from '../regen';

function boxDocument(w: number, d: number, h: number) {
  const uv: [number, number][] = [
    [0, 0],
    [w, 0],
    [w, d],
    [0, d],
  ];
  const extrude: FeatureNode = {
    id: 'ex1',
    type: 'solid.extrude',
    typeVersion: 1,
    name: 'Extrude1',
    suppressed: false,
    params: {
      profiles: [outlineProfileRef('sk1', 0, uv.length, 'xy')],
      distance: String(h),
      distance2: '0',
      span: 'one',
      operation: 'new',
      body: 'body_1',
    },
    refs: {},
  };
  const doc = createNewDocument('PrintMesh');
  doc.features = [outlineSketchFeature('sk1', [uv], 'xy'), extrude];
  return doc;
}

describe('print mesh from the kernel', () => {
  it('tessellates a body into one merged triangle mesh', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { positions, indices } = adapter.withScope(() => {
      const { bodies } = buildDocumentBodies(boxDocument(20, 10, 5), adapter);
      expect(bodies.length).toBe(1);
      return adapter.printMesh(bodies[0].shape, null, 6);
    });

    expect(indices.length % 3).toBe(0);
    expect(indices.length).toBeGreaterThanOrEqual(12 * 3);
    expect(positions.length % 3).toBe(0);
    for (let i = 0; i < indices.length; i += 1) {
      expect(indices[i]).toBeLessThan(positions.length / 3);
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      minX = Math.min(minX, positions[i]);
      maxX = Math.max(maxX, positions[i]);
      minY = Math.min(minY, positions[i + 1]);
      maxY = Math.max(maxY, positions[i + 1]);
      minZ = Math.min(minZ, positions[i + 2]);
      maxZ = Math.max(maxZ, positions[i + 2]);
    }
    expect(maxX - minX).toBeCloseTo(20, 2);
    expect(maxY - minY).toBeCloseTo(10, 2);
    expect(maxZ - minZ).toBeCloseTo(5, 2);
    expect(Object.values(positions).every((value) => Number.isFinite(value))).toBe(true);
  }, 30000);
});
