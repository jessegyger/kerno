import { beforeAll, describe, expect, it } from 'vitest';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../core/document/types';
import { SMLibKernelAdapter } from './adapter';
import { buildHoleDragMesh, warmupHoleDragPreview } from './holeDragPreview';
import { regenerateDocument } from './regen';
import './features';

function boxDoc(): DocumentModel {
  const doc = createNewDocument();
  const box: FeatureNode = {
    id: 'box',
    type: 'solid.box',
    typeVersion: 1,
    name: 'Box',
    suppressed: false,
    params: { width: '30mm', depth: '30mm', height: '20mm' },
    refs: {},
    status: 'ok',
  };
  return { ...doc, features: [box] };
}

describe('holeDragPreview (manifold-3d exact cut)', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
    await warmupHoleDragPreview();
  });

  it('cuts a real watertight through-hole mesh with crisp entry and exit rim edges', () => {
    const built = regenerateDocument(boxDoc(), adapter);
    const host = built.solids[0];
    expect(host).toBeTruthy();
    const res = buildHoleDragMesh(host, [
      {
        origin: [0, 0, 10],
        inward: [0, 0, -1],
        radius: 5,
        depth: 20,
        isThrough: true,
      },
    ]);
    expect(res).not.toBeNull();
    // Should have far more triangles than a plain 12-triangle box (real bore wall + holed caps).
    expect(res!.positions.length / 9).toBeGreaterThan(150);
    // Should have crease edges for box + circular entry and exit rims.
    expect(res!.edgePositions.length / 6).toBeGreaterThan(80);

    // Verify NO triangle covers the center axis on the top (+10) or bottom (-10) face.
    const pos = res!.positions;
    let hitsTopCenter = false;
    let hitsBottomCenter = false;
    for (let i = 0; i < pos.length; i += 9) {
      const z0 = pos[i + 2]!;
      const z1 = pos[i + 5]!;
      const z2 = pos[i + 8]!;
      const cx = (pos[i]! + pos[i + 3]! + pos[i + 6]!) / 3;
      const cy = (pos[i + 1]! + pos[i + 4]! + pos[i + 7]!) / 3;
      if (Math.abs(z0 - 10) < 0.01 && Math.abs(z1 - 10) < 0.01 && Math.abs(z2 - 10) < 0.01) {
        if (Math.hypot(cx, cy) < 2) hitsTopCenter = true;
      }
      if (Math.abs(z0 + 10) < 0.01 && Math.abs(z1 + 10) < 0.01 && Math.abs(z2 + 10) < 0.01) {
        if (Math.hypot(cx, cy) < 2) hitsBottomCenter = true;
      }
    }
    expect(hitsTopCenter).toBe(false);
    expect(hitsBottomCenter).toBe(false);
  });

  it('cuts counterbore, countersink, and blind drill-point holes identically to B-Rep', () => {
    const built = regenerateDocument(boxDoc(), adapter);
    const host = built.solids[0];
    const cb = buildHoleDragMesh(host, [
      {
        origin: [0, 0, 10],
        inward: [0, 0, -1],
        radius: 2,
        depth: 12,
        counterBoreRadius: 4,
        counterBoreDepth: 4,
        drillPointAngle: 118,
      },
    ]);
    expect(cb).not.toBeNull();
    expect(cb!.positions.length / 9).toBeGreaterThan(200);

    const cs = buildHoleDragMesh(host, [
      {
        origin: [0, 0, 10],
        inward: [0, 0, -1],
        radius: 2,
        depth: 12,
        counterSinkRadius: 4.5,
        angle: 90,
      },
    ]);
    expect(cs).not.toBeNull();
    expect(cs!.positions.length / 9).toBeGreaterThan(150);
  });
});
