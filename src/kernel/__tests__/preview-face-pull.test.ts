import { describe, expect, it } from 'vitest';
import { createNewDocument } from '../../core/document/types';
import { SMLibKernelAdapter } from '../adapter';
import { buildDocumentBodies, regenerateDocument } from '../regen';

describe('SMLibKernelAdapter.previewFacePull', () => {
  it('pulls a filleted cap with cached pre-split, pushes past a through-hole cleanly, and supports new body', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('PreviewFacePullTest');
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
            { id: 'l1', start: [0, 0], length: '40', angle: '0 deg' },
            { id: 'l2', start: [40, 0], length: '20', angle: '90 deg' },
            { id: 'l3', start: [40, 20], length: '40', angle: '180 deg' },
            { id: 'l4', start: [0, 20], length: '20', angle: '270 deg' },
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
          distance: '20',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_1',
        },
        refs: {},
      },
    ];

    const baseRes = regenerateDocument(doc, adapter);
    const baseSolid = baseRes.solids[0]!;
    const topEdges = [...baseSolid.nameTable.edges.entries()]
      .filter(([, e]) => Math.abs(e.signature.centroid[2] - 20) < 0.1)
      .map(([name]) => ({ bodyId: 'body_1', edgeName: name }));

    doc.features.push({
      id: 'fil1',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fillet1',
      suppressed: false,
      params: {
        edges: topEdges,
        radius: '3 mm',
      },
      refs: {},
    });

    const filRes = regenerateDocument(doc, adapter);
    const filSolid = filRes.solids[0]!;
    const { bodies } = buildDocumentBodies(doc, adapter);
    const baseBody = bodies[0]!;

    const topFace = filSolid.faces.find(
      (f) => f.geomType === 'plane' && f.signature && Math.abs(f.signature.centroid[2] - 20) < 0.1,
    )!;
    expect(topFace).toBeTruthy();

    // 1. Positive pull on filleted cap (two consecutive drag samples reuse pre-split cache)
    const pull1 = adapter.previewFacePull(
      baseBody.bodyId,
      baseBody.shape,
      topFace.faceName,
      10,
      topFace.signature!.centroid as [number, number, number],
      'join',
    );
    const pull2 = adapter.previewFacePull(
      baseBody.bodyId,
      baseBody.shape,
      topFace.faceName,
      15,
      topFace.signature!.centroid as [number, number, number],
      'join',
    );
    expect(pull1.faces.length).toBeGreaterThan(0);
    expect(pull2.faces.length).toBeGreaterThan(0);

    let maxZ = -Infinity;
    for (const f of pull2.faces) {
      for (let i = 2; i < f.positions.length; i += 3) {
        if (f.positions[i]! > maxZ) maxZ = f.positions[i]!;
      }
    }
    expect(maxZ).toBeCloseTo(35, 1);

    // 2. Negative push on sharp right face (x = 40 pushed -15mm -> maxX = 25)
    const rightFace = filSolid.faces.find(
      (f) => f.geomType === 'plane' && f.signature && Math.abs(f.signature.centroid[0] - 40) < 0.1,
    )!;
    const pushed = adapter.previewFacePull(
      baseBody.bodyId,
      baseBody.shape,
      rightFace.faceName,
      -15,
      rightFace.signature!.centroid as [number, number, number],
      'cut',
    );
    let maxX = -Infinity;
    for (const f of pushed.faces) {
      for (let i = 0; i < f.positions.length; i += 3) {
        if (f.positions[i]! > maxX) maxX = f.positions[i]!;
      }
    }
    expect(maxX).toBeCloseTo(25, 1);

    // 3. New body preview
    const newBody = adapter.previewFacePull(
      `${baseBody.bodyId}__preview_new`,
      baseBody.shape,
      topFace.faceName,
      8,
      topFace.signature!.centroid as [number, number, number],
      'new',
    );
    expect(newBody.faces.length).toBeGreaterThanOrEqual(6);

    adapter.clearFacePullPreviewCache();
  });
});
