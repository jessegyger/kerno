import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter, TessellatedSolid } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { outlineProfileRef, outlineSketchFeature } from '../sketch/loops';
import { placementOnFace } from '../sketch/placement';
import { normalIntoOpenAir } from './openAir';

function solidMeshes(solid: TessellatedSolid): THREE.Mesh[] {
  return solid.faces.map((face) => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(face.positions.slice(), 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(face.normals.slice(), 3));
    geom.setIndex(new THREE.BufferAttribute(face.indices.slice(), 1));
    geom.computeVertexNormals();
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.userData = { bodyId: solid.bodyId, faceName: face.faceName };
    return mesh;
  });
}

function airNormal(meshes: THREE.Mesh[], from: THREE.Vector3, direction: THREE.Vector3): THREE.Vector3 {
  const ray = new THREE.Raycaster(from, direction.clone().normalize());
  const hit = ray.intersectObjects(meshes, false)[0];
  expect(hit?.face).toBeTruthy();
  const geometric = hit.face!.normal.clone().transformDirection(hit.object.matrixWorld);
  return normalIntoOpenAir(hit.point, geometric, meshes);
}

describe('open air normal', () => {
  it('points a box face out of the solid whichever way the triangle faces', () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(40, 40, 40), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const point = new THREE.Vector3(20, 0, 0);
    expect(normalIntoOpenAir(point, new THREE.Vector3(1, 0, 0), [mesh]).x).toBeCloseTo(1);
    expect(normalIntoOpenAir(point, new THREE.Vector3(-1, 0, 0), [mesh]).x).toBeCloseTo(1);
  });

  it('points an inner hole wall into the hole', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Hole');
    doc.features = [
      {
        id: 'sk',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'a', start: [0, 0], length: '40', angle: '0 deg' },
            { id: 'b', start: [40, 0], length: '40', angle: '90 deg' },
            { id: 'c', start: [40, 40], length: '40', angle: '180 deg' },
            { id: 'd', start: [0, 40], length: '40', angle: '270 deg' },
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
          profiles: [{ sketch: 'sk', lines: ['a', 'b', 'c', 'd'] }],
          distance: '40',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_box',
        },
        refs: {},
      },
      outlineSketchFeature(
        'hole_sk',
        [[[-5, -5], [5, -5], [5, 5], [-5, 5]]],
        'xy',
        placementOnFace([20, 20, 40], [0, 0, 1]).placement,
      ),
      {
        id: 'hole',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Hole',
        suppressed: false,
        params: {
          profiles: [
            outlineProfileRef('hole_sk', 0, 4, 'xy', placementOnFace([20, 20, 40], [0, 0, 1]).placement),
          ],
          distance: '-40',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_box',
        },
        refs: {},
      },
    ];
    const holed = regenerateDocument(doc, adapter);
    expect(holed.features.at(-1)?.status).toBe('ok');
    const meshes = solidMeshes(holed.solids[0]);
    const inner = airNormal(meshes, new THREE.Vector3(20, 20, 20), new THREE.Vector3(-1, 0, 0));
    expect(inner.x).toBeGreaterThan(0.9);
    const outer = airNormal(meshes, new THREE.Vector3(-10, 20, 20), new THREE.Vector3(1, 0, 0));
    expect(outer.x).toBeLessThan(-0.9);
  });
});
