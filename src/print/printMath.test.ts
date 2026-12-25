import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  arrangeOnPlate,
  autoOrientQuaternion,
  computePlateOrigins,
  findPlateAtWorld,
  footprintHull2D,
  layFlatQuaternion,
  placeOnPlate,
  quaternionFromTuple,
  rotateQuaternion,
  rotationDegrees,
  smartArrangeOnPlate,
  transformPositions,
  triangleNormal,
  type PrintPlate,
} from './printMath';
import type { PrintMesh } from './printMesh';

/** Unit-ish cube from (0,0,0) to (w,d,h), two triangles per face. */
function boxMesh(w = 10, d = 20, h = 30): PrintMesh {
  const p = [
    0, 0, 0, w, 0, 0, w, d, 0, 0, d, 0,
    0, 0, h, w, 0, h, w, d, h, 0, d, h,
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

  it('lay flat on a top face keeps a 45° part along the same +45° diagonal instead of flipping to -45°', () => {
    const start = rotateQuaternion(new THREE.Quaternion(), 'z', 45);
    const beforeDir = new THREE.Vector3(1, 0, 0).applyQuaternion(start);
    const q = layFlatQuaternion(start, new THREE.Vector3(0, 0, 1));
    const topAfter = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    expect(topAfter.z).toBeCloseTo(-1, 6);
    const afterDir = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    // Long axis stays aligned with (+cos45, +sin45, 0), not mirrored to (+cos45, -sin45, 0)
    expect(Math.abs(afterDir.dot(beforeDir))).toBeCloseTo(1, 6);
    expect(afterDir.x * afterDir.y).toBeGreaterThan(0);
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

  it('smartArrangeOnPlate rotates a part 90° before falling back to 45°', () => {
    const rectHull = (w: number, d: number): [number, number][] => [
      [-w / 2, -d / 2],
      [w / 2, -d / 2],
      [w / 2, d / 2],
      [-w / 2, d / 2],
    ];
    const result = smartArrangeOnPlate(
      [{ bodyId: 'bar', hull: rectHull(220, 80) }],
      { width: 150, depth: 250, height: 200 },
    );
    expect(result.overflow).toEqual([]);
    expect(result.anglesDeg.get('bar')).toBe(90);
  });

  it('smartArrangeOnPlate nests multiple long parts at 45° on a 256×256 bed when 0°/90° cannot fit', () => {
    const rectHull = (w: number, d: number): [number, number][] => [
      [-w / 2, -d / 2],
      [w / 2, -d / 2],
      [w / 2, d / 2],
      [-w / 2, d / 2],
    ];
    // Window Vent dimensions: 295×26, 255×25, 231×38 on a 256×256 Bambu bed
    const result = smartArrangeOnPlate(
      [
        { bodyId: 'base', hull: rectHull(295, 26) },
        { bodyId: 'top', hull: rectHull(255, 25) },
        { bodyId: 'slider', hull: rectHull(231, 38) },
      ],
      { width: 256, depth: 256, height: 256 },
    );
    expect(result.overflow).toEqual([]);
    expect(Math.abs(result.anglesDeg.get('base') ?? 0)).toBe(45);
    expect(Math.abs(result.anglesDeg.get('top') ?? 0)).toBe(45);
    expect(Math.abs(result.anglesDeg.get('slider') ?? 0)).toBe(45);
    // All three parts must sit at distinct non-overlapping positions inside the bed
    const pBase = result.positions.get('base')!;
    const pTop = result.positions.get('top')!;
    const pSlider = result.positions.get('slider')!;
    expect(Math.hypot(pBase.x - pTop.x, pBase.y - pTop.y)).toBeGreaterThan(25);
    expect(Math.hypot(pBase.x - pSlider.x, pBase.y - pSlider.y)).toBeGreaterThan(25);
    expect(Math.hypot(pTop.x - pSlider.x, pTop.y - pSlider.y)).toBeGreaterThan(25);
  });

  it('footprintHull2D extracts a 4-vertex hull for a box mesh and autoOrient respects maxHeight', () => {
    const tallBox = boxMesh(40, 40, 280);
    const hull = footprintHull2D(tallBox, [0, 0, 0, 1]);
    expect(hull.length).toBe(4);
    // With maxHeight=250, the 280mm tall box must tip onto its side so height <= 250
    const q = autoOrientQuaternion(tallBox, 250);
    const placed = placeOnPlate(tallBox, quaternionFromTuple(q), 100, 100);
    expect(placed.height).toBeLessThanOrEqual(40.1);
  });

  it('smartArrangeOnPlate stays fast on dense rounded/filleted hulls without hanging', () => {
    const roundedRectHull = (w: number, d: number, r: number, segs = 24): [number, number][] => {
      const pts: [number, number][] = [];
      const corners: [number, number, number][] = [
        [w / 2 - r, d / 2 - r, 0],
        [-w / 2 + r, d / 2 - r, Math.PI / 2],
        [-w / 2 + r, -d / 2 + r, Math.PI],
        [w / 2 - r, -d / 2 + r, (3 * Math.PI) / 2],
      ];
      for (const [cx, cy, start] of corners) {
        for (let i = 0; i <= segs; i += 1) {
          const a = start + (i / segs) * (Math.PI / 2);
          pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
        }
      }
      return pts;
    };

    const t0 = performance.now();
    const res = smartArrangeOnPlate(
      [
        { bodyId: 'p1', hull: roundedRectHull(240, 42, 6) },
        { bodyId: 'p2', hull: roundedRectHull(238, 42, 6) },
        { bodyId: 'p3', hull: roundedRectHull(225, 38, 6) },
        { bodyId: 'p4', hull: roundedRectHull(180, 36, 5) },
      ],
      { width: 256, depth: 256, height: 256 },
    );
    const elapsed = performance.now() - t0;
    expect(res.positions.size).toBe(4);
    expect(elapsed).toBeLessThan(500);
  });
});
