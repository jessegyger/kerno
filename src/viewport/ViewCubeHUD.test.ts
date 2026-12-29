import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { HOME_VIEW_DIRECTION, HOME_VIEW_UP } from './camera';
import {
  DEFAULT_VIEWCUBE_DESKTOP_SIZE,
  pickViewCubeCornerOrEdge,
  VIEWCUBE_CORNER_SIGNS,
  VIEWCUBE_EDGE_CHAMFERS,
  VIEWCUBE_FACE_SPECS,
} from './ViewCubeHUD';

/**
 * PlaneGeometry puts +u on local +X and +v on local +Y, and CanvasTexture
 * flips Y so canvas-up is local +Y. ctx.rotate is clockwise.
 * Text up / right below are those directions in the face plane's local space.
 */
function labelAxes(theta: number): { up: THREE.Vector3; right: THREE.Vector3 } {
  return {
    up: new THREE.Vector3(Math.sin(theta), Math.cos(theta), 0),
    right: new THREE.Vector3(Math.cos(theta), -Math.sin(theta), 0),
  };
}

/** Same turn the HUD applies: cube follows the inverse of the main camera. */
function cubeQuaternion(viewDir: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
  const cam = new THREE.PerspectiveCamera();
  cam.up.copy(up);
  cam.position.copy(viewDir).normalize().multiplyScalar(10);
  cam.lookAt(0, 0, 0);
  cam.updateMatrix();
  return new THREE.Quaternion().setFromRotationMatrix(cam.matrix.clone().invert());
}

function screenAxes(
  spec: (typeof VIEWCUBE_FACE_SPECS)[number],
  cubeQ: THREE.Quaternion,
): { up: THREE.Vector3; right: THREE.Vector3 } {
  const meshQ = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(spec.rot[0], spec.rot[1], spec.rot[2], 'XYZ'),
  );
  const { up, right } = labelAxes(spec.labelRotation);
  return {
    up: up.applyQuaternion(meshQ).applyQuaternion(cubeQ),
    right: right.applyQuaternion(meshQ).applyQuaternion(cubeQ),
  };
}

function canonicalUp(normal: THREE.Vector3): THREE.Vector3 {
  return Math.abs(normal.z) > 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
}

describe('origin view cube face labels', () => {
  it('keeps plane UVs and the default texture flip the mapping assumes', () => {
    const geo = new THREE.PlaneGeometry(1, 1);
    const pos = geo.getAttribute('position');
    const uv = geo.getAttribute('uv');
    let vAtMaxY = 0;
    let uAtMaxX = 0;
    let maxY = -Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      if (pos.getY(i) > maxY) {
        maxY = pos.getY(i);
        vAtMaxY = uv.getY(i);
      }
      if (pos.getX(i) > maxX) {
        maxX = pos.getX(i);
        uAtMaxX = uv.getX(i);
      }
    }
    expect(vAtMaxY).toBe(1);
    expect(uAtMaxX).toBe(1);
    expect(new THREE.Texture().flipY).toBe(true);
  });

  it('draws every face label upright and left to right in that face’s canonical view', () => {
    for (const spec of VIEWCUBE_FACE_SPECS) {
      const normal = new THREE.Vector3(...spec.normal);
      const { up, right } = screenAxes(spec, cubeQuaternion(normal, canonicalUp(normal)));
      expect(up.y, spec.id).toBeGreaterThan(0.99);
      expect(right.x, spec.id).toBeGreaterThan(0.99);
    }
  });

  it('draws the faces you see from home upright', () => {
    const cubeQ = cubeQuaternion(HOME_VIEW_DIRECTION, HOME_VIEW_UP);
    for (const spec of VIEWCUBE_FACE_SPECS) {
      const normal = new THREE.Vector3(...spec.normal);
      if (normal.dot(HOME_VIEW_DIRECTION) <= 0.2) continue;
      const { up, right } = screenAxes(spec, cubeQ);
      expect(up.y, spec.id).toBeGreaterThan(0.2);
      expect(right.x, spec.id).toBeGreaterThan(0.2);
    }
  });
});

describe('ViewCube corner and edge hit picking', () => {
  it('picks all 4 top corners in isometric view including grazing and opposite top-back silhouette corners', () => {
    // View looking from (-1, 1, 1) showing TOP, BACK, LEFT (same angle as user report)
    const viewDir = new THREE.Vector3(-1, 1, 1).normalize();
    const cubeQ = cubeQuaternion(viewDir, new THREE.Vector3(0, 0, 1));
    const scale = DEFAULT_VIEWCUBE_DESKTOP_SIZE;
    const anchor = 0.5 - 0.14 * 0.45;

    const topCorners: Array<[number, number, number]> = [
      [-1, 1, 1],  // corner 1 (front)
      [-1, -1, 1], // corner 2 (right silhouette)
      [1, 1, 1],   // corner 3 (left silhouette)
      [1, -1, 1],  // corner 4 (top-back silhouette)
    ];

    for (const [sx, sy, sz] of topCorners) {
      const projected = new THREE.Vector3(sx * anchor, sy * anchor, sz * anchor)
        .applyQuaternion(cubeQ)
        .multiplyScalar(scale);
      const hit = pickViewCubeCornerOrEdge({
        hudX: projected.x,
        hudY: projected.y,
        cubeCenterX: 0,
        cubeCenterY: 0,
        cubeScale: scale,
        cubeQuaternion: cubeQ,
      });
      expect(hit, `corner (${sx},${sy},${sz})`).not.toBeNull();
      expect(hit?.kind).toBe('corner');
      const expectedNormal = new THREE.Vector3(sx, sy, sz).normalize();
      expect(hit!.normal.dot(expectedNormal)).toBeGreaterThan(0.999);
    }
  });

  it('gives corners priority over adjacent edges near corner-edge junctions', () => {
    const cubeQ = cubeQuaternion(HOME_VIEW_DIRECTION, HOME_VIEW_UP);
    const scale = DEFAULT_VIEWCUBE_DESKTOP_SIZE;
    const anchor = 0.5 - 0.14 * 0.45;
    // Front-most home corner
    const frontIdx = VIEWCUBE_CORNER_SIGNS.findIndex(
      ([sx, sy, sz]) => new THREE.Vector3(sx, sy, sz).normalize().dot(HOME_VIEW_DIRECTION) > 0.9,
    );
    expect(frontIdx).toBeGreaterThanOrEqual(0);
    const [sx, sy, sz] = VIEWCUBE_CORNER_SIGNS[frontIdx];
    const cornerPt = new THREE.Vector3(sx * anchor, sy * anchor, sz * anchor)
      .applyQuaternion(cubeQ)
      .multiplyScalar(scale);
    // Offset 5px from corner center — still well inside corner priority radius
    const hit = pickViewCubeCornerOrEdge({
      hudX: cornerPt.x + 5,
      hudY: cornerPt.y,
      cubeCenterX: 0,
      cubeCenterY: 0,
      cubeScale: scale,
      cubeQuaternion: cubeQ,
    });
    expect(hit?.kind).toBe('corner');
    expect(hit?.index).toBe(frontIdx);
  });

  it('picks visible edge midpoints when outside corner radius and enlarges touch radius', () => {
    const cubeQ = cubeQuaternion(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0));
    const scale = DEFAULT_VIEWCUBE_DESKTOP_SIZE;
    // Top-Front edge: normal [0, -1, 1]
    const edgeIdx = VIEWCUBE_EDGE_CHAMFERS.findIndex(
      (e) => e.normal[0] === 0 && e.normal[1] === -1 && e.normal[2] === 1,
    );
    expect(edgeIdx).toBeGreaterThanOrEqual(0);
    const edgeMid = new THREE.Vector3(0, -0.43, 0.43).applyQuaternion(cubeQ).multiplyScalar(scale);
    const mouseHit = pickViewCubeCornerOrEdge({
      hudX: edgeMid.x,
      hudY: edgeMid.y,
      cubeCenterX: 0,
      cubeCenterY: 0,
      cubeScale: scale,
      cubeQuaternion: cubeQ,
      isTouch: false,
    });
    expect(mouseHit?.kind).toBe('edge');
    expect(mouseHit?.index).toBe(edgeIdx);

    // 12.5% of cubeScale off the edge: outside desktop edge radius (10%) but inside touch edge radius (15%)
    const touchOnlyOffset = scale * 0.125;
    const farMouse = pickViewCubeCornerOrEdge({
      hudX: edgeMid.x,
      hudY: edgeMid.y - touchOnlyOffset,
      cubeCenterX: 0,
      cubeCenterY: 0,
      cubeScale: scale,
      cubeQuaternion: cubeQ,
      isTouch: false,
    });
    const farTouch = pickViewCubeCornerOrEdge({
      hudX: edgeMid.x,
      hudY: edgeMid.y - touchOnlyOffset,
      cubeCenterX: 0,
      cubeCenterY: 0,
      cubeScale: scale,
      cubeQuaternion: cubeQ,
      isTouch: true,
    });
    expect(farMouse).toBeNull();
    expect(farTouch?.kind).toBe('edge');
    expect(farTouch?.index).toBe(edgeIdx);
  });
});
