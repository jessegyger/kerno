import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import '../solid/import';
import { CadCameraController, HOME_VIEW_DIRECTION, HOME_VIEW_DISTANCE, HOME_VIEW_UP } from './camera';
import { boundsOfImportFrame, boundsOfSolids, isBoundsWellFramed, nextImportFrame, solidsForImportFrame, type ImportFitDocument } from './frameView';

function fakeElement(): HTMLElement {
  return {
    clientHeight: 800,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as HTMLElement;
}

function homeCamera() {
  const frustumHeight = 220;
  const aspect = 1.6;
  const camera = new THREE.OrthographicCamera(
    (-frustumHeight * aspect) / 2,
    (frustumHeight * aspect) / 2,
    frustumHeight / 2,
    -frustumHeight / 2,
    -10000,
    10000,
  );
  camera.up.copy(HOME_VIEW_UP);
  camera.position.copy(HOME_VIEW_DIRECTION).multiplyScalar(HOME_VIEW_DISTANCE);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  const controller = new CadCameraController(camera, fakeElement());
  controller.target.set(0, 0, 0);
  return { camera, controller };
}

function expectPartInView(
  camera: THREE.Camera,
  bounds: { min: [number, number, number]; max: [number, number, number] },
) {
  const center = new THREE.Vector3(
    (bounds.min[0] + bounds.max[0]) * 0.5,
    (bounds.min[1] + bounds.max[1]) * 0.5,
    (bounds.min[2] + bounds.max[2]) * 0.5,
  );
  const mid = center.clone().project(camera);
  expect(Math.abs(mid.x)).toBeLessThan(0.02);
  expect(Math.abs(mid.y)).toBeLessThan(0.02);
  const [x0, y0, z0] = bounds.min;
  const [x1, y1, z1] = bounds.max;
  for (const x of [x0, x1]) {
    for (const y of [y0, y1]) {
      for (const z of [z0, z1]) {
        const ndc = new THREE.Vector3(x, y, z).project(camera);
        expect(Math.abs(ndc.x)).toBeLessThan(1);
        expect(Math.abs(ndc.y)).toBeLessThan(1);
        expect(Math.abs(ndc.z)).toBeLessThan(1);
      }
    }
  }
  return center;
}

describe('import framing moment', () => {
  const imported = (id = 'feat_imp', body = 'body_far'): ImportFitDocument['features'][number] => ({
    id,
    type: 'solid.import',
    params: { body },
    outputs: { bodies: [body] },
  });

  it('does not refit the document already on screen', () => {
    const doc: ImportFitDocument = { id: 'doc_open', features: [imported()] };
    expect(nextImportFrame(null, doc)).toBeNull();
  });

  it('fits when an import is added, and when a document with an import replaces the open one', () => {
    const open: ImportFitDocument = { id: 'doc_open', features: [{ id: 'feat_sk', type: 'sketch.sketch' }] };
    const withImport: ImportFitDocument = { id: 'doc_open', features: [...open.features, imported()] };
    expect(nextImportFrame({ docId: open.id, featureIds: ['feat_sk'] }, withImport)).toEqual(['body_far']);

    const replaced: ImportFitDocument = { id: 'doc_step', features: [imported('feat_step', 'body_step')] };
    expect(nextImportFrame({ docId: open.id, featureIds: ['feat_sk'] }, replaced)).toEqual(['body_step']);

    const plain: ImportFitDocument = { id: 'doc_plain', features: [{ id: 'feat_ex', type: 'solid.extrude' }] };
    expect(nextImportFrame({ docId: open.id, featureIds: ['feat_sk'] }, plain)).toBeNull();

    expect(nextImportFrame({ docId: withImport.id, featureIds: withImport.features.map((feature) => feature.id) }, {
      ...withImport,
      features: withImport.features.map((feature) => ({ ...feature, params: { ...feature.params, filename: 'again.stp' } })),
    })).toBeNull();
  });

  it('frames every body the import produced, including extra lumps', () => {
    const solids = [
      { bodyId: 'body_far', faces: [{ positions: new Float32Array([200_000, -80_000, 30_000]) }] },
      { bodyId: 'body_far#2', faces: [{ positions: new Float32Array([200_040, -79_980, 30_010]) }] },
      { bodyId: 'body_other', faces: [{ positions: new Float32Array([0, 0, 0]) }] },
    ];
    const picked = solidsForImportFrame(['body_far'], solids);
    expect(picked.map((solid) => solid.bodyId)).toEqual(['body_far', 'body_far#2']);
    const bounds = boundsOfSolids(picked);
    expect(bounds!.min[0]).toBeGreaterThan(150_000);
    expect(bounds!.max[0]).toBeGreaterThan(200_030);
  });
});

describe('imported solid far from the origin', () => {
  it('frames the part on its bounding-box center without moving the B-rep', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const far = adapter.extrudeProfiles(
      { origin: [200_000, -80_000, 30_000], x: [1, 0, 0], normal: [0, 0, 1] },
      [{
        uv: [[0, 0], [40, 0], [40, 24], [0, 24]],
        holes: [[[12, 6], [28, 6], [28, 16], [12, 16]]],
      }],
      { start: 0, end: 10, both: false },
    );
    const sourceBox = adapter.bbox(far);
    expect(sourceBox.min.x).toBeGreaterThan(150_000);

    const step = adapter.exportShapesToFile([far], 'offset-part.stp');
    expect(typeof step).toBe('string');
    const dataBase64 = Buffer.from(step as string, 'utf8').toString('base64');
    const empty = createNewDocument('Empty');
    const doc = globalCommandRegistry.execute(empty, {
      type: 'solid.import',
      version: 1,
      params: { filename: 'offset-part.stp', dataBase64 },
    });

    const added = nextImportFrame(
      { docId: empty.id, featureIds: empty.features.map((feature) => feature.id) },
      doc,
    );
    expect(added).toEqual([doc.features[0].outputs?.bodies[0]]);
    const opened = nextImportFrame(
      { docId: 'doc_other', featureIds: ['feat_old'] },
      { ...doc, id: 'doc_opened' },
    );
    expect(opened).toEqual(added);

    const regen = regenerateDocument(doc, adapter);
    expect(regen.features[0].status).toBe('ok');
    expect(regen.solids).toHaveLength(1);
    const bounds = boundsOfImportFrame(added!, regen.solids, doc.bodies);
    expect(bounds).not.toBeNull();
    expect(boundsOfImportFrame(opened!, regen.solids, doc.bodies)).toEqual(bounds);

    const center = new THREE.Vector3(
      (bounds!.min[0] + bounds!.max[0]) * 0.5,
      (bounds!.min[1] + bounds!.max[1]) * 0.5,
      (bounds!.min[2] + bounds!.max[2]) * 0.5,
    );
    expect(center.x).toBeGreaterThan(150_000);
    expect(center.distanceTo(new THREE.Vector3(
      (sourceBox.min.x + sourceBox.max.x) * 0.5,
      (sourceBox.min.y + sourceBox.max.y) * 0.5,
      (sourceBox.min.z + sourceBox.max.z) * 0.5,
    ))).toBeLessThan(1);
    const sample = regen.solids[0].faces[0].positions;
    expect(Math.hypot(sample[0], sample[1], sample[2])).toBeGreaterThan(150_000);

    const { camera, controller } = homeCamera();
    expect(controller.target.length()).toBeLessThan(1e-6);
    expect(controller.frameToBounds(bounds!)).toBe(true);
    expect(controller.target.distanceTo(center)).toBeLessThan(1e-3);
    expect(camera.up.z).toBeGreaterThan(0.9);
    expectPartInView(camera, bounds!);

    controller.orbit(30, -18);
    expect(controller.target.distanceTo(center)).toBeLessThan(1e-3);
    controller.dispose();
  });
});

describe('isBoundsWellFramed', () => {
  const partBounds = { min: [-20, -15, 0] as [number, number, number], max: [20, 15, 30] as [number, number, number] };

  it('returns true right after frameToBounds and false when zoomed way out, zoomed way in, or off to the side', () => {
    const { camera, controller } = homeCamera();
    expect(controller.frameToBounds(partBounds, 1.18)).toBe(true);
    expect(isBoundsWellFramed(camera, partBounds)).toBe(true);

    // Way zoomed out (tiny dot in viewport)
    camera.zoom = 0.05;
    camera.updateProjectionMatrix();
    expect(isBoundsWellFramed(camera, partBounds)).toBe(false);

    // Way zoomed in (overflows viewport)
    camera.zoom = 12;
    camera.updateProjectionMatrix();
    expect(isBoundsWellFramed(camera, partBounds)).toBe(false);

    // Off to the side
    expect(controller.frameToBounds(partBounds, 1.18)).toBe(true);
    const farSide = { min: [250, -15, 0] as [number, number, number], max: [290, 15, 30] as [number, number, number] };
    expect(isBoundsWellFramed(camera, farSide)).toBe(false);
    controller.dispose();
  });
});
