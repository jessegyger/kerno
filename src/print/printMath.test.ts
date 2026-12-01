import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  arrangeOnPlate,
  computePlateOrigins,
  findPlateAtWorld,
  layFlatQuaternion,
  placeOnPlate,
  rotateQuaternion,
  rotationDegrees,
  transformPositions,
  triangleNormal,
  type PrintPlate,
} from './printMath';
import type { PrintMesh } from './printMesh';

/** Unit-ish cube from (0,0,0) to (10,20,30), two triangles per face. */
function boxMesh(): PrintMesh {
  const p = [
    0, 0, 0, 10, 0, 0, 10, 20, 0, 0, 20, 0,
    0, 0, 30, 10, 0, 30, 10, 20, 30, 0, 20, 30,
  ];
  const i = [
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1,
    3, 2, 6, 3, 6, 7,
    0, 3, 7, 0, 7, 4,
    1, 5, 6, 1, 6, 2,
  ];
  return { bodyId: 'b1', positions: new Float32Array(p), indices: new Uint32Array(i) };
}

describe('print plate math', () => {
  it('sends a clicked face normal straight down', () => {
    const q = layFlatQuaternion(new THREE.Quaternion(), new THREE.Vector3(1, 0, 0));
    const turned = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    expect(turned.x).toBeCloseTo(0, 6);
    expect(turned.y).toBeCloseTo(0, 6);
    expect(turned.z).toBeCloseTo(-1, 6);
  });

  it('lay flat composes with the body turn already applied', () => {
    const start = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    const localNormal = new THREE.Vector3(1, 0, 0);
    const worldNormal = localNormal.clone().applyQuaternion(start);
    const q = layFlatQuaternion(start, worldNormal);
    // The local face ends up facing the bed after the extra turn is applied.
    expect(localNormal.clone().applyQuaternion(q).z).toBeCloseTo(-1, 6);
  });

  it('rotates in world axes and keeps a right angle', () => {
    const q = rotateQuaternion(new THREE.Quaternion(), 'x', 90);
    const y = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    expect(y.x).toBeCloseTo(0, 6);
    expect(y.y).toBeCloseTo(0, 6);
    expect(y.z).toBeCloseTo(1, 6);
  });

  it('drops the body so its lowest point sits on the plate', () => {
    const mesh = boxMesh();
    const identity = placeOnPlate(mesh, new THREE.Quaternion(), 100, 50);
    expect(identity.z).toBeCloseTo(0, 6);
    expect(identity.width).toBeCloseTo(10, 6);
    expect(identity.depth).toBeCloseTo(20, 6);
    // Centre the footprint on the requested point.
    expect(identity.x).toBeCloseTo(95, 6);
    expect(identity.y).toBeCloseTo(40, 6);

    // Turn it on its side: depth and width swap, and it still sits on the plate.
    const side = placeOnPlate(mesh, rotateQuaternion(new THREE.Quaternion(), 'x', 90), 0, 0);
    expect(side.z).toBeCloseTo(0, 6);
    expect(side.width).toBeCloseTo(10, 6);
    expect(side.depth).toBeCloseTo(30, 6);
  });

  it('centres a single part on the plate', () => {
    const result = arrangeOnPlate([{ bodyId: 'only', width: 40, depth: 20 }], {
      width: 200,
      depth: 100,
      height: 200,
    });
    expect(result.positions.get('only')).toEqual({ x: 100, y: 50 });
    expect(result.overflow).toEqual([]);
  });

  it('packs footprints inside the plate and reports what cannot fit', () => {
    const result = arrangeOnPlate(
      [
        { bodyId: 'a', width: 80, depth: 80 },
        { bodyId: 'b', width: 80, depth: 80 },
        { bodyId: 'huge', width: 300, depth: 300 },
      ],
      { width: 150, depth: 200, height: 200 },
    );
    const a = result.positions.get('a')!;
    const b = result.positions.get('b')!;
    expect(a.x - 40).toBeGreaterThanOrEqual(7.9);
    expect(a.x + 40).toBeLessThanOrEqual(142.1);
    // The second part is too wide for the rest of the first row, so it starts a row.
    expect(b.y).toBeGreaterThan(a.y + 40);
    expect(result.positions.get('huge')).toEqual({ x: 75, y: 100 });
    expect(result.overflow).toEqual(['huge']);
  });

  it('bakes the placement into the exported vertices', () => {
    const mesh = boxMesh();
    const q = rotateQuaternion(new THREE.Quaternion(), 'z', 90);
    const moved = transformPositions(mesh.positions, q, 5, 7, 9);
    // (10,0,0) spins to (0,10,0) then translates.
    expect(moved[3]).toBeCloseTo(5, 6);
    expect(moved[4]).toBeCloseTo(17, 6);
    expect(moved[5]).toBeCloseTo(9, 6);
  });

  it('reports the part rotation in degrees for the panel', () => {
    const q = rotateQuaternion(new THREE.Quaternion(), 'z', 90);
    const [rx, ry, rz] = rotationDegrees(q);
    expect(rx).toBeCloseTo(0, 3);
    expect(ry).toBeCloseTo(0, 3);
    expect(rz).toBeCloseTo(90, 3);
  });

  it('computes a triangle normal from merged buffers', () => {
    const mesh = boxMesh();
    const normal = triangleNormal(mesh.positions, mesh.indices, 0);
    expect(Math.hypot(normal.x, normal.y, normal.z)).toBeCloseTo(1, 6);
    // Winding 0,1,2 on the bottom face turns +Z.
    expect(normal.z).toBeCloseTo(1, 6);
  });

  it('lays out multi-plate origins and resolves world coordinates to the hit plate', () => {
    const plates: PrintPlate[] = [
      { id: 'plate-1', name: 'Plate 1', size: { width: 200, depth: 200, height: 200 } },
      { id: 'plate-2', name: 'Plate 2', size: { width: 200, depth: 200, height: 200 } },
      { id: 'plate-3', name: 'Plate 3', size: { width: 200, depth: 200, height: 200 } },
      { id: 'plate-4', name: 'Plate 4', size: { width: 200, depth: 200, height: 200 } },
    ];
    const origins = computePlateOrigins(plates, 40, 3);
    expect(origins.get('plate-1')).toEqual({ x: 0, y: 0 });
    expect(origins.get('plate-2')).toEqual({ x: 240, y: 0 });
    expect(origins.get('plate-3')).toEqual({ x: 480, y: 0 });
    expect(origins.get('plate-4')).toEqual({ x: 0, y: -240 });

    const hit2 = findPlateAtWorld(plates, origins, 240 + 25, -10);
    expect(hit2?.plate.id).toBe('plate-2');
    expect(hit2?.inside).toBe(true);
    expect(hit2?.localX).toBeCloseTo(125, 6);
    expect(hit2?.localY).toBeCloseTo(90, 6);

    const hit4 = findPlateAtWorld(plates, origins, 0, -240);
    expect(hit4?.plate.id).toBe('plate-4');
    expect(hit4?.localX).toBeCloseTo(100, 6);
    expect(hit4?.localY).toBeCloseTo(100, 6);
  });
});
