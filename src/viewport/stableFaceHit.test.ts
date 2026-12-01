import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { stableFaceHit } from './stableFaceHit';

function quadMesh(
  z: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  userData: Record<string, unknown>,
): THREE.Mesh {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z]), 3),
  );
  geom.setIndex([0, 1, 2, 0, 2, 3]);
  geom.computeVertexNormals();
  const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.userData = userData;
  return mesh;
}

function projectClient(
  camera: THREE.Camera,
  point: [number, number, number],
  rect: { width: number; height: number },
): { clientX: number; clientY: number } {
  const ndc = new THREE.Vector3(...point).project(camera);
  return {
    clientX: ((ndc.x + 1) / 2) * rect.width,
    clientY: ((-ndc.y + 1) / 2) * rect.height,
  };
}

describe('stableFaceHit', () => {
  it('picks the recessed floor when the cursor sits over it', () => {
    const floor = quadMesh(6, 10, 10, 30, 30, { pickToken: 'floor', faceName: '', bodyId: 'b' });
    // Top without center: only a left strip so center rays miss it.
    const topStrip = quadMesh(10, 0, 0, 8, 40, { pickToken: 'top', faceName: '', bodyId: 'b' });
    const group = new THREE.Group();
    group.add(topStrip);
    group.add(floor);
    group.updateMatrixWorld(true);

    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
    camera.position.set(20, 20, 60);
    camera.lookAt(20, 20, 6);
    camera.updateMatrixWorld(true);

    const rect = { left: 0, top: 0, width: 200, height: 200 } as DOMRect;
    const { clientX, clientY } = projectClient(camera, [20, 20, 6], rect);
    const hit = stableFaceHit(camera, clientX, clientY, rect, group.children, []);
    expect(hit?.object.userData.pickToken).toBe('floor');
  });

  it('picks a small raised boss even when most nearby samples hit the plate', () => {
    const plate = quadMesh(0, 0, 0, 100, 100, { pickToken: 'plate', faceName: '', bodyId: 'b' });
    // Tiny boss: only the exact center sample (and maybe one neighbor) hits it.
    const boss = quadMesh(5, 49.7, 49.7, 50.3, 50.3, { pickToken: 'boss', faceName: '', bodyId: 'b' });
    const group = new THREE.Group();
    group.add(plate);
    group.add(boss);
    group.updateMatrixWorld(true);

    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
    camera.position.set(50, 50, 80);
    camera.lookAt(50, 50, 5);
    camera.updateMatrixWorld(true);

    const rect = { left: 0, top: 0, width: 400, height: 400 } as DOMRect;
    const { clientX, clientY } = projectClient(camera, [50, 50, 5], rect);
    const hit = stableFaceHit(camera, clientX, clientY, rect, group.children, []);
    expect(hit?.object.userData.pickToken).toBe('boss');
  });

  it('picks a thin 0.02mm recessed logo/star face even when ±2px neighbor rays hit the surrounding top face', () => {
    // Surrounding top face at z = 10.00 with a narrow 0.4mm slot in the middle
    const topLeft = quadMesh(10.0, 0, 0, 49.8, 100, { pickToken: 'top', faceName: 'Face_Top', bodyId: 'b' });
    const topRight = quadMesh(10.0, 50.2, 0, 100, 100, { pickToken: 'top', faceName: 'Face_Top', bodyId: 'b' });
    // Thin 0.02mm recessed star/letter floor at z = 9.98 inside the slot
    const recessed = quadMesh(9.98, 49.8, 0, 50.2, 100, { pickToken: 'recessed', faceName: '', bodyId: 'b' });
    const group = new THREE.Group();
    group.add(topLeft, topRight, recessed);
    group.updateMatrixWorld(true);

    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
    camera.position.set(50, 50, 120);
    camera.lookAt(50, 50, 10);
    camera.updateMatrixWorld(true);

    const rect = { left: 0, top: 0, width: 400, height: 400 } as DOMRect;
    const { clientX, clientY } = projectClient(camera, [50, 50, 9.98], rect);
    const hit = stableFaceHit(camera, clientX, clientY, rect, group.children, []);
    expect(hit?.object.userData.pickToken).toBe('recessed');
  });
});
