import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../adapter';
import { createNewDocument } from '../../core/document/types';
import { regenerateDocument } from '../regen';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { placementOnFace } from '../../sketch/placement';

describe('hollow cube fill test', () => {
  it('fills a through hole by extruding an inner face across the hole', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // 1. Box 30x30x30
    const doc = createNewDocument('HollowCube');
    doc.features = [
      {
        id: 'sk_box',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'a', start: [0, 0], length: '30', angle: '0 deg' },
            { id: 'b', start: [30, 0], length: '30', angle: '90 deg' },
            { id: 'c', start: [30, 30], length: '30', angle: '180 deg' },
            { id: 'd', start: [0, 30], length: '30', angle: '270 deg' },
          ],
        },
        refs: {},
      },
      {
        id: 'box',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk_box', lines: ['a', 'b', 'c', 'd'] }],
          distance: '30',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_box',
        },
        refs: {},
      },
      // 2. Cut a square hole 10x10 through the center (from z=30 to z=0)
      {
        id: 'sk_hole',
        type: 'sketch',
        typeVersion: 1,
        name: 'SketchHole',
        suppressed: false,
        params: {
          plane: 'xy',
          placement: placementOnFace([15, 15, 30], [0, 0, 1]).placement,
          lines: [],
          outline: [[[-5, -5], [5, -5], [5, 5], [-5, 5]]],
        },
        refs: {},
      },
      {
        id: 'cut_hole',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'CutHole',
        suppressed: false,
        params: {
          profiles: [
            outlineProfileRef('sk_hole', 0, 4, 'xy', placementOnFace([15, 15, 30], [0, 0, 1]).placement),
          ],
          distance: '-30',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_box',
        },
        refs: {},
      },
    ];

    const cutResult = regenerateDocument(doc, adapter);
    expect(cutResult.features.at(-1)?.status).toBe('ok');
    console.log('After cut: volume =', cutResult.solids[0].volume, 'faces =', cutResult.solids[0].faces.length);
    console.log('Face names:', cutResult.solids[0].faces.map(f => f.faceName));

    // An inner wall of the hole. The kernel left it unnamed, so it has no index name.
    const innerFace6 = cutResult.solids[0].faces.find((face) => !face.faceName)!;
    console.log('face_6 normals sample:', innerFace6.normals.slice(0, 3));
    console.log('face_6 positions sample:', innerFace6.positions);

    // Now let's extrude face_6 by distance 10 with join
    // In session.ts faceAsProfile:
    // face has outline, origin, normal.
    // It creates an ExtrudeProfile with uv of outline, plane, placement, etc.
    const norm = [innerFace6.normals[0], innerFace6.normals[1], innerFace6.normals[2]] as [number, number, number];
    // Center of face_6:
    let cx = 0, cy = 0, cz = 0;
    const nPts = innerFace6.positions.length / 3;
    for (let i = 0; i < nPts; i++) {
      cx += innerFace6.positions[i * 3];
      cy += innerFace6.positions[i * 3 + 1];
      cz += innerFace6.positions[i * 3 + 2];
    }
    const origin = [cx / nPts, cy / nPts, cz / nPts] as [number, number, number];
    const place = placementOnFace(origin, norm).placement;
    const fillUv = [[-5, -15], [5, -15], [5, 15], [-5, 15]] as [number, number][];

    // The face outline lives on a sketch. Regen rebuilds the polygon from it.
    doc.features.push(outlineSketchFeature('sk_fill', [fillUv], 'xy', place), {
      id: 'extrude_fill',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'ExtrudeFill',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('sk_fill', 0, fillUv.length, 'xy', place)],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });

    const fillResult = regenerateDocument(doc, adapter);
    expect(fillResult.features.at(-1)?.status).toBe('ok');
    console.log('After fill: volume =', fillResult.solids[0].volume, 'faces =', fillResult.solids[0].faces.length);
    console.log('Fill face names:', fillResult.solids[0].faces.map(f => f.faceName));
    for (const f of fillResult.solids[0].faces) {
      console.log('Face:', f.faceName, 'normal:', f.normals.slice(0, 3), 'positions count:', f.positions.length / 3);
    }
  });
});
