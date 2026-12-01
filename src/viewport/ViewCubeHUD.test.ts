import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { HOME_VIEW_DIRECTION, HOME_VIEW_UP } from './camera';
import { VIEWCUBE_FACE_SPECS } from './ViewCubeHUD';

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
