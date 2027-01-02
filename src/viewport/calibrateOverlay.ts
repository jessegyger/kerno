import * as THREE from 'three';
import { useCalibrateStore } from '../solid/calibrateSession';

function disposeChildren(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children.pop()!;
    if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
      child.geometry.dispose();
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) m.dispose();
    }
  }
}

function makeMarker(
  pos: [number, number, number],
  radius: number,
  color: number,
  opacity = 1,
): THREE.Mesh {
  const geo = new THREE.SphereGeometry(radius, 14, 10);
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.renderOrder = 60;
  return mesh;
}

/**
 * Render the 3D Calibrate caliper overlay (Point 1, Point 2, live hover marker, and dashed line).
 */
export function syncCalibrateOverlay(
  group: THREE.Group,
  camera: THREE.Camera,
  viewHeightPx: number,
): void {
  disposeChildren(group);
  const state = useCalibrateStore.getState();
  if (!state.active) return;

  const worldRadiusFor = (pt: [number, number, number], px = 5): number => {
    const v = new THREE.Vector3(pt[0], pt[1], pt[2]);
    if (camera instanceof THREE.PerspectiveCamera) {
      const dist = Math.max(0.1, camera.position.distanceTo(v));
      const worldH = 2 * dist * Math.tan((camera.fov * Math.PI) / 360);
      return (worldH / Math.max(viewHeightPx, 1)) * px;
    }
    if (camera instanceof THREE.OrthographicCamera) {
      const worldH = (camera.top - camera.bottom) / Math.max(camera.zoom, 1e-4);
      return (worldH / Math.max(viewHeightPx, 1)) * px;
    }
    return 1;
  };

  if (state.point1) {
    group.add(makeMarker(state.point1.world, worldRadiusFor(state.point1.world, 3.5), 0xf3dca2, 1));
  }
  if (state.point2) {
    group.add(makeMarker(state.point2.world, worldRadiusFor(state.point2.world, 3.5), 0xf3dca2, 1));
  }
  if (state.hoverPoint && (!state.point1 || !state.point2)) {
    const snapped =
      Boolean(state.hoverPoint.snapped) &&
      state.hoverPoint.snapped !== 'plane' &&
      state.hoverPoint.snapped !== 'surface';
    // Only show a crisp open snap ring when magnetically snapped to a real vertex/endpoint/midpoint/center;
    // never draw a floating blob under the cursor on free plane/image/surface picks.
    if (snapped) {
      const outerR = worldRadiusFor(state.hoverPoint.world, 6);
      const innerR = worldRadiusFor(state.hoverPoint.world, 4.2);
      const ringGeo = new THREE.RingGeometry(innerR, outerR, 20);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x6ee7b7,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.set(...state.hoverPoint.world);
      ring.quaternion.copy(camera.quaternion);
      ring.renderOrder = 60;
      group.add(ring);
    }
  }

  const endPt = state.point2?.world ?? state.hoverPoint?.world ?? null;
  if (state.point1 && endPt) {
    const a = new THREE.Vector3(...state.point1.world);
    const b = new THREE.Vector3(...endPt);
    const len = a.distanceTo(b);
    if (len > 1e-4) {
      const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
      const mat = new THREE.LineDashedMaterial({
        color: state.point2 ? 0xf3dca2 : 0xffe6a8,
        dashSize: Math.max(len * 0.04, worldRadiusFor(state.point1.world, 6)),
        gapSize: Math.max(len * 0.025, worldRadiusFor(state.point1.world, 4)),
        transparent: true,
        opacity: state.point2 ? 0.95 : 0.75,
        depthTest: false,
      });
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      line.renderOrder = 59;
      group.add(line);
    }
  }
}
