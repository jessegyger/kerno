import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../adapter';
import { createNewDocument } from '../../core/document/types';
import { regenerateDocument } from '../regen';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { placementOnFace } from '../../sketch/placement';
import { faceOutlineUv } from '../../viewport/faceOutline';
import { toPlaneUv } from '../../viewport/planes';
import * as THREE from 'three';

describe('exact user reproduction test', () => {
  it('reproduces cube -> cut through -> extrude inner wall with join', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // 1. Sketch1 on XY plane (40x40)
    // 2. Extrude1 (height 30)
    const doc = createNewDocument('Cube');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'l1', start: [-20, -20], length: '40', angle: '0 deg' },
            { id: 'l2', start: [20, -20], length: '40', angle: '90 deg' },
            { id: 'l3', start: [20, 20], length: '40', angle: '180 deg' },
            { id: 'l4', start: [-20, 20], length: '40', angle: '270 deg' },
          ],
        },
        refs: {},
      },
      {
        id: 'ext1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk1', lines: ['l1', 'l2', 'l3', 'l4'] }],
          distance: '30',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'Body1',
        },
        refs: {},
      },
    ];

    let res = regenerateDocument(doc, adapter);
    expect(res.solids[0].faces).toHaveLength(6);

    // Find the top face (z=30, normal [0, 0, 1])
    const topFace = res.solids[0].faces.find(f => f.normals[2] > 0.99)!;
    const topPlacement = placementOnFace([0, 0, 30], [0, 0, 1]).placement;

    // 3. Sketch2 on top face (e.g. 15x15 square centered at 0, 0)
    // 4. Extrude2 cut all the way through (-30)
    doc.features.push(
      {
        id: 'sk2',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch2',
        suppressed: false,
        params: {
          plane: 'xy',
          placement: topPlacement,
          lines: [
            { id: 'h1', start: [-7.5, -7.5], length: '15', angle: '0 deg' },
            { id: 'h2', start: [7.5, -7.5], length: '15', angle: '90 deg' },
            { id: 'h3', start: [7.5, 7.5], length: '15', angle: '180 deg' },
            { id: 'h4', start: [-7.5, 7.5], length: '15', angle: '270 deg' },
          ],
          host: { body: 'Body1', face: topFace.faceName },
        },
        refs: {},
      },
      {
        id: 'ext2',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude2',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk2', lines: ['h1', 'h2', 'h3', 'h4'] }],
          distance: '-30',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'Body1',
        },
        refs: {},
      }
    );

    res = regenerateDocument(doc, adapter);
    console.log('After Extrude2 (cut), faces count:', res.solids[0].faces.length);
    for (const f of res.solids[0].faces) {
      console.log('  face:', f.faceName, 'normal:', f.normals.slice(0, 3));
    }

    // Click one of the inner wall faces of the hole.
    const innerFace = res.solids[0].faces.find((face) => !face.faceName)!;
    console.log('Selected innerFace:', innerFace.faceName, 'normal:', innerFace.normals.slice(0, 3));

    // Calculate its center, normal, and outlineOnFace exactly as Viewport does
    const normal: [number, number, number] = [innerFace.normals[0], innerFace.normals[1], innerFace.normals[2]];
    let cx = 0, cy = 0, cz = 0;
    const n = innerFace.positions.length / 3;
    for (let i = 0; i < n; i++) {
      cx += innerFace.positions[i * 3];
      cy += innerFace.positions[i * 3 + 1];
      cz += innerFace.positions[i * 3 + 2];
    }
    const origin: [number, number, number] = [cx / n, cy / n, cz / n];
    console.log('Inner face origin:', origin, 'normal:', normal);

    const built = placementOnFace(origin, normal);
    const outline = faceOutlineUv(innerFace.positions, innerFace.indices, (x, y, z) => {
      const uv = toPlaneUv(new THREE.Vector3(x, y, z), built.plane, built.placement);
      return [uv[0], uv[1]];
    });

    console.log('Inner face outline loops:', outline);

    // 5. Extrude3 with Join:
    // Distance across hole = 15
    const border = outline[0] ?? [];
    doc.features.push(outlineSketchFeature('sk_face', [border], built.plane, built.placement), {
      id: 'ext3',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Extrude3',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('sk_face', 0, border.length, built.plane, built.placement)],
        distance: '15',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'Body1',
      },
      refs: {},
    });

    res = regenerateDocument(doc, adapter);
    expect(res.solids[0].faces).toHaveLength(6);
  });

  it('tests what happens when normal is negated and distance is positive', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('Cube');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'l1', start: [-20, -20], length: '40', angle: '0 deg' },
            { id: 'l2', start: [20, -20], length: '40', angle: '90 deg' },
            { id: 'l3', start: [20, 20], length: '40', angle: '180 deg' },
            { id: 'l4', start: [-20, 20], length: '40', angle: '270 deg' },
          ],
        },
        refs: {},
      },
      {
        id: 'ext1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk1', lines: ['l1', 'l2', 'l3', 'l4'] }],
          distance: '30',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'Body1',
        },
        refs: {},
      },
      {
        id: 'sk2',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch2',
        suppressed: false,
        params: {
          plane: 'xy',
          placement: placementOnFace([0, 0, 30], [0, 0, 1]).placement,
          lines: [
            { id: 'h1', start: [-7.5, -7.5], length: '15', angle: '0 deg' },
            { id: 'h2', start: [7.5, -7.5], length: '15', angle: '90 deg' },
            { id: 'h3', start: [7.5, 7.5], length: '15', angle: '180 deg' },
            { id: 'h4', start: [-7.5, 7.5], length: '15', angle: '270 deg' },
          ],
          host: { body: 'Body1', face: 'ext1/xy.cap.end' },
        },
        refs: {},
      },
      {
        id: 'ext2',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude2',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk2', lines: ['h1', 'h2', 'h3', 'h4'] }],
          distance: '-30',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'Body1',
        },
        refs: {},
      },
    ];

    const cutRes = regenerateDocument(doc, adapter);
    const innerFace = cutRes.solids[0].faces.find((face) => {
      const ny = face.normals[1] ?? 0;
      return !face.faceName && ny < -0.9;
    })!;

    // Negated normal:
    const normal: [number, number, number] = [0, -1, 0];
    const origin: [number, number, number] = [0, -7.5, 15];
    const built = placementOnFace(origin, normal);
    const outline = faceOutlineUv(innerFace.positions, innerFace.indices, (x, y, z) => {
      const uv = toPlaneUv(new THREE.Vector3(x, y, z), built.plane, built.placement);
      return [uv[0], uv[1]];
    });

    // Extrude with Join and POSITIVE distance 15 (as seen in user HUD!)
    const border = outline[0] ?? [];
    doc.features.push(outlineSketchFeature('sk_face', [border], built.plane, built.placement), {
      id: 'ext3',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Extrude3',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('sk_face', 0, border.length, built.plane, built.placement)],
        distance: '15',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'Body1',
      },
      refs: {},
    });

    const finalRes = regenerateDocument(doc, adapter);
    // Demonstrates that negating normal creates an overlapping feature with seam faces (14 faces instead of 6 or 10)
    expect(finalRes.solids[0].faces).toHaveLength(14);
  });
});
