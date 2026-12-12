import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import '../solid/extrude';
import '../solid/fillet';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { globalCommandRegistry } from '../core/commands/registry';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { buildDocumentBodies, regenerateDocument } from '../kernel/regen';
import { outlineProfileRef, outlineSketchFeature } from '../sketch/loops';
import { applyRefinedPatches, evictRefinedLru, selectVisibleRefinementTargets, zoomLodForView } from './zoomRefine';

describe('viewport zoom-in curve & mesh LOD refinement', () => {
  it('returns null when zoomed out and progressively tighter tolerances when zoomed in', () => {
    expect(zoomLodForView(100, 100)).toBeNull();
    expect(zoomLodForView(60, 100)).toBeNull();

    const t1 = zoomLodForView(40, 100);
    const t2 = zoomLodForView(10, 100);
    expect(t1?.tier).toBe(1);
    expect(t2?.tier).toBe(2);
    expect(t2!.tolerance).toBeLessThan(t1!.tolerance);
    expect(t2!.angleDeg).toBeLessThan(t1!.angleDeg);
  });

  it('refines only visible curved faces and edges at higher resolution via SMLib and merges patches cleanly', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    let doc: DocumentModel = createNewDocument();
    doc.features.push(
      outlineSketchFeature('sk_box', [[[0, 0], [40, 0], [40, 20], [0, 20]]], 'xy'),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_box',
        profiles: [outlineProfileRef('sk_box', 0, 4, 'xy')],
        distance: '20 mm',
        span: 'one',
        operation: 'new',
        body: 'body_1',
      },
    });
    const baseRegen = regenerateDocument(doc, adapter);
    const topEdge = baseRegen.solids[0].edges.find(
      (e) =>
        e.points.length >= 6 &&
        Math.abs(e.points[0] - 40) < 0.1 &&
        Math.abs(e.points[3] - 40) < 0.1 &&
        Math.abs(e.points[2] - 20) < 0.1 &&
        Math.abs(e.points[5] - 20) < 0.1,
    )!;
    expect(topEdge).toBeTruthy();

    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'feat_fillet',
        radius: '3 mm',
        edges: [
          {
            kind: 'topo',
            body: 'body_1',
            name: topEdge.edgeName,
            signature: baseRegen.solids[0].nameTable.edges.get(topEdge.edgeName)!.signature,
            policy: 'best',
          },
        ],
      },
    });

    const regen = regenerateDocument(doc, adapter);
    const solid = regen.solids[0];
    const filletFace = solid.faces.find((f) => f.geomType === 'cylinder');
    const curvedEdge = solid.edges.find((e) => e.points.length >= 9);
    expect(filletFace).toBeTruthy();
    expect(filletFace!.kernelFaceIndex).toBeTypeOf('number');
    expect(curvedEdge).toBeTruthy();

    // Point an orthographic camera zoomed closely right at the curved arc edge
    const cam = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 200);
    const ex = curvedEdge!.points[0]!;
    const ey = curvedEdge!.points[1]!;
    const ez = curvedEdge!.points[2]!;
    const target = new THREE.Vector3(ex, ey, ez);
    cam.position.set(ex + 15, ey - 15, ez + 15);
    cam.lookAt(target);
    cam.updateMatrixWorld();

    const spec = zoomLodForView(8, 50)!;
    expect(spec).toBeTruthy();
    const faceTiers = new Map<string, number>();
    const edgeTiers = new Map<string, number>();
    const targets = selectVisibleRefinementTargets(
      regen.solids,
      () => false,
      cam,
      target,
      1.5,
      spec,
      faceTiers,
      edgeTiers,
    );
    expect(targets.length).toBe(1);
    expect(targets[0].kernelFaceIndices).toContain(filletFace!.kernelFaceIndex);
    expect(targets[0].edgeNames).toContain(curvedEdge!.edgeName);

    const { bodies } = buildDocumentBodies(doc, adapter);
    const patches = adapter.refineBodiesRegion(bodies, targets, spec.tolerance, spec.angleDeg);
    expect(patches.length).toBe(1);

    const refinedFillet = patches[0].faces.find((f) => f.kernelFaceIndex === filletFace!.kernelFaceIndex)!;
    expect(refinedFillet.positions.length).toBeGreaterThan(filletFace!.positions.length);

    const refinedEdge = patches[0].edges.find((e) => e.edgeName === curvedEdge!.edgeName)!;
    expect(refinedEdge.points.length).toBeGreaterThan(curvedEdge!.points.length);

    const merged = applyRefinedPatches(regen.solids, new Map([['body_1', patches[0]]]));
    const mergedFillet = merged[0].faces.find((f) => f.kernelFaceIndex === filletFace!.kernelFaceIndex)!;
    expect(mergedFillet.positions.length).toBe(refinedFillet.positions.length);
    expect(mergedFillet.pickToken).toBe(filletFace!.pickToken);
  });

  it('evicts oldest refined entries via LRU when vertex budget is exceeded while sparing protected keys', () => {
    const cache = new Map<string, number>([
      ['body_1|0', 100],
      ['body_1|1', 120],
      ['body_1|2', 90],
      ['body_1|3', 80],
    ]);

    // Total is 390; cap is 200; protect the oldest key ('body_1|0') and newest ('body_1|3').
    const evicted = evictRefinedLru(
      cache,
      (cost) => cost,
      200,
      new Set(['body_1|0', 'body_1|3']),
    );

    expect(evicted).toEqual(['body_1|1', 'body_1|2']);
    expect(Array.from(cache.keys())).toEqual(['body_1|0', 'body_1|3']);
  });
});
