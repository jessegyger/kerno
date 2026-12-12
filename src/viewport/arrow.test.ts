import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { poseExtrudeArrows, pulseBusyArrows, setExtrudePreviewBusy, syncExtrudePreview } from './loopFill';
import type { SketchLoop } from '../sketch/loops';

const square: SketchLoop = {
  key: 'a',
  sketchId: 's',
  plane: 'xy',
  placement: null,
  sketchIds: ['s'],
  lineIds: ['a', 'b', 'c', 'd'],
  holes: [],
  uv: [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ],
};

describe('extrude arrow', () => {
  it('points along the extrude axis and keeps a black rim outside the fill', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
    camera.up.set(0, 1, 0);
    camera.position.set(0, 0, 200);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const group = new THREE.Group();
    const arrows = syncExtrudePreview(group, [square], 'one', 0, 0, 'new', 1, null);
    poseExtrudeArrows(arrows, camera, 800);
    const tip = new THREE.Vector3(0, 1, 0).applyQuaternion(arrows[0].root.quaternion);
    expect(tip.z).toBeGreaterThan(0.9);
    expect(Math.abs(tip.y)).toBeLessThan(0.2);
    const twist = arrows[0].root.children[0] as THREE.Group;
    const stroke = twist.children[0] as THREE.Mesh;
    const fill = twist.children[1] as THREE.Mesh;
    stroke.geometry.computeBoundingBox();
    fill.geometry.computeBoundingBox();
    const strokeBox = stroke.geometry.boundingBox!;
    const fillBox = fill.geometry.boundingBox!;
    expect(strokeBox.max.x).toBeGreaterThan(fillBox.max.x + 0.01);
    expect(strokeBox.max.y).toBeGreaterThan(fillBox.max.y + 0.01);
    expect((stroke.material as THREE.MeshBasicMaterial).color.getHexString()).toBe('121418');
    const preview = group.children.find((child) => child !== arrows[0].root) as THREE.Mesh | undefined;
    expect(preview).toBeUndefined();
  });

  it('keeps a short pull on the open side of the face', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
    camera.up.set(0, 0, 1);
    camera.position.set(40, -60, 50);
    camera.lookAt(0, 0, 20);
    camera.updateMatrixWorld(true);
    const group = new THREE.Group();
    const face = {
      origin: new THREE.Vector3(-12, 0, 20),
      normal: new THREE.Vector3(1, 0, 0),
    };
    const arrows = syncExtrudePreview(group, [], 'one', 2, 0, 'join', 1, face);
    poseExtrudeArrows(arrows, camera, 800);
    const twist = arrows[0].root.children[0] as THREE.Group;
    const stroke = twist.children[0] as THREE.Mesh;
    stroke.updateWorldMatrix(true, false);
    const pos = stroke.geometry.getAttribute('position');
    const point = new THREE.Vector3();
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      point.fromBufferAttribute(pos, i).applyMatrix4(stroke.matrixWorld);
      if (point.x < minX) minX = point.x;
      if (point.x > maxX) maxX = point.x;
    }
    expect(minX).toBeGreaterThan(-12.05);
    expect(minX).toBeCloseTo(-10, 1);
    expect(maxX - minX).toBeGreaterThan(5);
  });

  it('keeps one size and rides the pull', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
    camera.up.set(0, 1, 0);
    camera.position.set(0, 0, 200);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const extent = (distance: number) => {
      const group = new THREE.Group();
      const arrows = syncExtrudePreview(group, [square], 'one', distance, 0, 'new', 1, null);
      poseExtrudeArrows(arrows, camera, 800);
      const twist = arrows[0].root.children[0] as THREE.Group;
      const stroke = twist.children[0] as THREE.Mesh;
      stroke.updateWorldMatrix(true, false);
      const pos = stroke.geometry.getAttribute('position');
      const point = new THREE.Vector3();
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < pos.count; i += 1) {
        point.fromBufferAttribute(pos, i).applyMatrix4(stroke.matrixWorld);
        if (point.z < minZ) minZ = point.z;
        if (point.z > maxZ) maxZ = point.z;
      }
      return { minZ, maxZ, length: maxZ - minZ };
    };
    const idle = extent(0);
    const dragged = extent(8);
    expect(dragged.length).toBeCloseTo(idle.length, 1);
    expect(dragged.minZ).toBeCloseTo(idle.minZ + 8, 1);
    expect(idle.length).toBeGreaterThan(6);
  });

  it('rides with a push into the solid and keeps pointing out', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
    camera.up.set(0, 0, 1);
    camera.position.set(40, -60, 50);
    camera.lookAt(0, 0, 20);
    camera.updateMatrixWorld(true);
    const group = new THREE.Group();
    const face = {
      origin: new THREE.Vector3(-12, 0, 20),
      normal: new THREE.Vector3(1, 0, 0),
    };
    const arrows = syncExtrudePreview(group, [], 'one', -5, 0, 'cut', 1, face);
    poseExtrudeArrows(arrows, camera, 800);
    const tip = new THREE.Vector3(0, 1, 0).applyQuaternion(arrows[0].root.quaternion);
    expect(tip.x).toBeGreaterThan(0.9);
    const twist = arrows[0].root.children[0] as THREE.Group;
    const stroke = twist.children[0] as THREE.Mesh;
    stroke.updateWorldMatrix(true, false);
    const pos = stroke.geometry.getAttribute('position');
    const point = new THREE.Vector3();
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      point.fromBufferAttribute(pos, i).applyMatrix4(stroke.matrixWorld);
      if (point.x < minX) minX = point.x;
      if (point.x > maxX) maxX = point.x;
    }
    // Push of -5 along +X moves the arrow tail to the pushed face at x ≈ -17.
    expect(minX).toBeCloseTo(-17, 1);
    expect(maxX).toBeGreaterThan(minX + 5);
  });

  it('puts the arrow tip on the end of the extrude', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
    camera.up.set(0, 1, 0);
    camera.position.set(0, 0, 200);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const group = new THREE.Group();
    const arrows = syncExtrudePreview(group, [square], 'one', 40, 0, 'new', 1, null);
    poseExtrudeArrows(arrows, camera, 800);
    const twist = arrows[0].root.children[0] as THREE.Group;
    const stroke = twist.children[0] as THREE.Mesh;
    stroke.updateWorldMatrix(true, false);
    const pos = stroke.geometry.getAttribute('position');
    const point = new THREE.Vector3();
    let maxZ = -Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      point.fromBufferAttribute(pos, i).applyMatrix4(stroke.matrixWorld);
      if (point.z > maxZ) maxZ = point.z;
    }
    let minZ = Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      point.fromBufferAttribute(pos, i).applyMatrix4(stroke.matrixWorld);
      if (point.z < minZ) minZ = point.z;
    }
    expect(minZ).toBeCloseTo(40, 1);
    expect(maxZ).toBeGreaterThan(45);
  });

  it('draws the preview with the same opaque material as a finished solid', () => {
    const group = new THREE.Group();
    syncExtrudePreview(group, [square], 'one', 8, 0, 'new', 1, null);
    const mesh = group.children.find((child) => child instanceof THREE.Mesh && (child as THREE.Mesh).geometry.type === 'ExtrudeGeometry') as THREE.Mesh;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.transparent).toBe(false);
    expect(mat.opacity).toBe(1);
    expect(mat.color.getHexString()).toBe('2e2f31');
    expect(mat.emissiveIntensity).toBe(0);
    expect(
      mesh.children.some((child) => child instanceof THREE.LineSegments || child instanceof LineSegments2),
    ).toBe(true);
    const normal = mesh.geometry.getAttribute('normal');
    expect(normal.count).toBeGreaterThan(0);
    for (let i = 0; i < normal.count; i += 1) {
      const strong = [normal.getX(i), normal.getY(i), normal.getZ(i)].filter((value) => Math.abs(value) > 0.2).length;
      expect(strong).toBe(1);
    }
  });

  it('draws a cut as an opaque red shell open on the sketch', () => {
    const group = new THREE.Group();
    syncExtrudePreview(group, [square], 'one', 8, 0, 'cut', 1, null);
    const mesh = group.children.find((child) => child instanceof THREE.Mesh && (child as THREE.Mesh).geometry.type === 'ExtrudeGeometry') as THREE.Mesh;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    // BackSide (interior pocket walls/floor) stays opaque + depthWrite; FrontSide (exterior walls) is translucent.
    expect(mat.side).toBe(THREE.BackSide);
    expect(mat.transparent).toBe(false);
    expect(mat.depthWrite).toBe(true);
    expect(mat.opacity).toBe(1);
    expect(mat.polygonOffset).toBe(true);
    expect(mat.polygonOffsetFactor).toBeLessThan(0);
    expect(mat.polygonOffsetUnits).toBeLessThan(0);
    expect(mat.color.getHexString()).toBe('e03e36');
    const frontMesh = mesh.children.find(
      (child) => child instanceof THREE.Mesh && (child.material as THREE.MeshStandardMaterial).side === THREE.FrontSide,
    ) as THREE.Mesh | undefined;
    expect(frontMesh).toBeDefined();
    const frontMat = frontMesh!.material as THREE.MeshStandardMaterial;
    expect(frontMat.transparent).toBe(true);
    expect(frontMat.depthWrite).toBe(false);
    expect(frontMat.opacity).toBeLessThan(0.5);
    const pos = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex();
    const triangles = index ? index.count / 3 : pos.count / 3;
    let baseTriangles = 0;
    let farCapTriangles = 0;
    for (let tri = 0; tri < triangles; tri += 1) {
      const zs = [0, 1, 2].map((k) => {
        const vertex = index ? index.getX(tri * 3 + k) : tri * 3 + k;
        return pos.getZ(vertex);
      });
      const flat = Math.abs(zs[0] - zs[1]) < 1e-3 && Math.abs(zs[1] - zs[2]) < 1e-3;
      if (flat && Math.abs(zs[0]) <= 1e-3) baseTriangles += 1;
      if (flat && Math.abs(zs[0] - 8) <= 1e-3) farCapTriangles += 1;
    }
    expect(triangles).toBeGreaterThan(0);
    expect(baseTriangles).toBe(0);
    // Pocket keeps the far floor so looking in cannot see through to body behind.
    expect(farCapTriangles).toBeGreaterThan(0);
  });

  it('opens the mouth on an inward pocket and keeps an opaque floor', () => {
    // Regression case: cut into the body (negative distance). The sketch end must open;
    // the deep end stays as the floor. Old dropCap removed z=0 (the floor) and left a mouth cap.
    const group = new THREE.Group();
    syncExtrudePreview(group, [square], 'one', -8, 0, 'cut', -1, null);
    const mesh = group.children.find((child) => child instanceof THREE.Mesh && (child as THREE.Mesh).geometry.type === 'ExtrudeGeometry') as THREE.Mesh;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.transparent).toBe(false);
    expect(mat.depthWrite).toBe(true);
    const pos = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex();
    const triangles = index ? index.count / 3 : pos.count / 3;
    let mouthCaps = 0;
    let floorCaps = 0;
    let walls = 0;
    for (let tri = 0; tri < triangles; tri += 1) {
      const zs = [0, 1, 2].map((k) => {
        const vertex = index ? index.getX(tri * 3 + k) : tri * 3 + k;
        return pos.getZ(vertex);
      });
      const flat = Math.abs(zs[0] - zs[1]) < 1e-3 && Math.abs(zs[1] - zs[2]) < 1e-3;
      if (flat && Math.abs(zs[0]) <= 1e-3) mouthCaps += 1;
      else if (flat && Math.abs(zs[0] + 8) <= 1e-3) floorCaps += 1;
      else walls += 1;
    }
    expect(mouthCaps).toBe(0);
    expect(floorCaps).toBeGreaterThan(0);
    expect(walls).toBeGreaterThan(0);
  });

  it('draws both rims when the cut goes through', () => {
    const group = new THREE.Group();
    const onFace: SketchLoop = { ...square, lineIds: ['face:top', 'b', 'c', 'd'] };
    syncExtrudePreview(group, [onFace], 'one', -10, 0, 'cut', -1, null, [-10]);
    const mesh = group.children.find((child) => child instanceof THREE.Mesh && (child as THREE.Mesh).geometry.type === 'ExtrudeGeometry') as THREE.Mesh;
    const edges = mesh.children.find((child) => child instanceof THREE.LineSegments) as THREE.LineSegments;
    const pos = edges.geometry.getAttribute('position');
    const point = new THREE.Vector3();
    let onTop = 0;
    let onExit = 0;
    for (let i = 0; i < pos.count; i += 2) {
      point.fromBufferAttribute(pos, i);
      const z0 = point.z;
      point.fromBufferAttribute(pos, i + 1);
      if (Math.abs(z0) < 0.2 && Math.abs(point.z) < 0.2) onTop += 1;
      if (z0 < -9 && point.z < -9) onExit += 1;
    }
    expect(onTop).toBeGreaterThan(0);
    expect(onExit).toBeGreaterThan(0);
    const solid = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex();
    const triangles = index ? index.count / 3 : solid.count / 3;
    let caps = 0;
    let walls = 0;
    for (let tri = 0; tri < triangles; tri += 1) {
      const zs = [0, 1, 2].map((k) => {
        const vertex = index ? index.getX(tri * 3 + k) : tri * 3 + k;
        return solid.getZ(vertex);
      });
      const flat = Math.abs(zs[0] - zs[1]) < 1e-3 && Math.abs(zs[1] - zs[2]) < 1e-3;
      if (flat && (Math.abs(zs[0]) < 1e-3 || zs[0] < -9.5)) caps += 1;
      else walls += 1;
    }
    expect(caps).toBe(0);
    expect(walls).toBeGreaterThan(0);
  });

  it('keeps an inward cut on the solid face instead of lifting it', () => {
    const group = new THREE.Group();
    syncExtrudePreview(group, [square], 'one', -8, 0, 'cut', -1, null);
    const mesh = group.children.find((child) => child instanceof THREE.Mesh) as THREE.Mesh;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.polygonOffset).toBe(true);
    expect(mat.polygonOffsetFactor).toBeLessThan(0);
    const pos = mesh.geometry.getAttribute('position');
    let onFace = 0;
    let lifted = 0;
    for (let i = 0; i < pos.count; i += 1) {
      const z = pos.getZ(i);
      if (Math.abs(z) <= 1e-4) onFace += 1;
      if (Math.abs(z - 0.02) <= 1e-4) lifted += 1;
    }
    expect(onFace).toBeGreaterThan(0);
    expect(lifted).toBe(0);
  });

  it('lifts a face-hosted solid off the host face and keeps a standalone solid flush with edge-safe depth bias', () => {
    const standalone = new THREE.Group();
    syncExtrudePreview(standalone, [square], 'one', 8, 0, 'new', 1, null);
    const sMesh = standalone.children.find((child) => child instanceof THREE.Mesh) as THREE.Mesh;
    const sMat = sMesh.material as THREE.MeshStandardMaterial;
    expect(sMat.transparent).toBe(false);
    expect(sMat.polygonOffsetFactor).toBe(1);

    const hostedLoop: SketchLoop = { ...square, lineIds: ['face:top'] };
    const hosted = new THREE.Group();
    syncExtrudePreview(hosted, [hostedLoop], 'one', 8, 0, 'new', 1, null);
    const mesh = hosted.children.find((child) => child instanceof THREE.Mesh) as THREE.Mesh;
    const pos = mesh.geometry.getAttribute('position');
    let lifted = 0;
    for (let i = 0; i < pos.count; i += 1) {
      if (Math.abs(pos.getZ(i) - 0.02) <= 1e-3) lifted += 1;
    }
    expect(lifted).toBeGreaterThan(0);
  });

  it('emits exact prism boundary edges on concave collinear polygons (no earcut T-junction seam lines)', () => {
    const kLoop: SketchLoop = {
      key: 'k-collinear',
      sketchId: 'sk',
      sketchIds: ['sk'],
      plane: 'xy',
      placement: null,
      lineIds: ['l0', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10'],
      uv: [
        [-70.680803, 68.540383],
        [-20.25228, 68.540383],
        [-20.25228, 18.385991],
        [24.110543, 68.540383],
        [78.846565, 68.540383],
        [23.764173, 6.266981],
        [94.062156, -55.913355],
        [23.245876, -55.913355],
        [-20.25228, -17.438141],
        [-20.25228, -55.913355],
        [-70.680803, -55.913355],
      ],
      holes: [],
    };
    const group = new THREE.Group();
    syncExtrudePreview(group, [], 'one', 0, 0, 'join', 1, {
      origin: new THREE.Vector3(0, 0, 0),
      normal: new THREE.Vector3(0, 1, 0),
      sketchLoops: { loops: [kLoop], span: 'one', distance: -89.927, distance2: 0, operation: 'join' },
    });
    let segCount = 0;
    group.traverse((obj) => {
      if (obj instanceof LineSegments2) {
        segCount += obj.geometry.getAttribute('instanceStart').count;
      }
    });
    // 11 front + 11 back + 11 vertical corner creases = 33 exact edges (was 37 with 4 bogus T-junction cap lines)
    expect(segCount).toBe(33);
  });

  it('dims and pulses the held arrow while keeping solid preview mesh opaque when busy', () => {
    const group = new THREE.Group();
    const arrows = syncExtrudePreview(group, [square], 'one', 8, 0, 'new', 1, null);
    setExtrudePreviewBusy(group, arrows, true);
    const twist = arrows[0].root.children[0];
    const fill = twist.children[1] as THREE.Mesh;
    const fillMat = fill.material as THREE.MeshBasicMaterial;
    expect(fillMat.transparent).toBe(true);
    expect(fillMat.opacity).toBeLessThan(1);
    expect(arrows[0].root.userData.busy).toBe(true);

    const mesh = group.children.find((child) => child instanceof THREE.Mesh) as THREE.Mesh;
    const meshMat = mesh.material as THREE.MeshStandardMaterial;
    expect(meshMat.transparent).toBe(false);
    expect(meshMat.opacity).toBe(1);

    pulseBusyArrows(arrows, 500);
    expect(fillMat.opacity).toBeGreaterThan(0.2);
    expect(fillMat.opacity).toBeLessThan(0.8);
  });
});
