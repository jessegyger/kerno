import * as THREE from 'three';
import type { PrimitiveOperation, PrimitivePlane, Vec3 } from '../solid/sphere';
import { themeColor } from '../ui/theme';

export interface SpherePreviewSpec {
  mode: 'pick-center' | 'size';
  plane: PrimitivePlane;
  center: Vec3;
  radius?: number;
  operation?: PrimitiveOperation;
  snappedOrigin?: boolean;
}

function clearGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((node) => {
      const obj = node as THREE.Mesh | THREE.Line;
      obj.geometry?.dispose();
      const mat = obj.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
  }
}

export function syncSpherePreview(group: THREE.Group, spec: SpherePreviewSpec | null): void {
  clearGroup(group);
  if (!spec) return;

  const accentHex = themeColor('palette-primitives') || '#34d399';
  const origin = new THREE.Vector3(...spec.center);
  const xAxis = new THREE.Vector3(...spec.plane.x).normalize();
  const yAxis = new THREE.Vector3(...spec.plane.y).normalize();
  const normal = new THREE.Vector3(...spec.plane.normal).normalize();

  if (spec.mode === 'pick-center') {
    const arm = 4.5;
    const pts = [
      origin.clone().addScaledVector(xAxis, -arm),
      origin.clone().addScaledVector(xAxis, arm),
      origin.clone().addScaledVector(yAxis, -arm),
      origin.clone().addScaledVector(yAxis, arm),
    ];
    const crossGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const crossMat = new THREE.LineBasicMaterial({
      color: spec.snappedOrigin ? accentHex : '#ffffff',
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const cross = new THREE.LineSegments(crossGeo, crossMat);
    cross.renderOrder = 220;
    cross.raycast = () => null;
    group.add(cross);

    // Small ring at cursor/origin snap point on the plane
    const ringSegs = 28;
    const ringRadius = spec.snappedOrigin ? 2.4 : 1.5;
    const ringPts: THREE.Vector3[] = [];
    for (let i = 0; i <= ringSegs; i += 1) {
      const a = (i / ringSegs) * Math.PI * 2;
      ringPts.push(
        origin
          .clone()
          .addScaledVector(xAxis, Math.cos(a) * ringRadius)
          .addScaledVector(yAxis, Math.sin(a) * ringRadius),
      );
    }
    const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
    const ringMat = new THREE.LineBasicMaterial({
      color: accentHex,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const ring = new THREE.Line(ringGeo, ringMat);
    ring.renderOrder = 221;
    ring.raycast = () => null;
    group.add(ring);
    return;
  }

  const radius = spec.radius ?? 20;
  if (!(radius > 0)) return;

  const op = spec.operation ?? 'new_body';
  const isCut = op === 'cut';
  const isIntersect = op === 'intersect';
  const faceColor = isCut
    ? '#ef4444'
    : isIntersect
      ? '#38bdf8'
      : themeColor('solid-face') || '#968e82';

  const sphereGeo = new THREE.SphereGeometry(radius, 48, 32);
  const sphereMat = new THREE.MeshStandardMaterial({
    color: faceColor,
    roughness: isCut || isIntersect ? 0.45 : 0.62,
    metalness: 0.08,
    transparent: true,
    opacity: isCut || isIntersect ? 0.45 : 0.86,
    depthWrite: !(isCut || isIntersect),
    side: isCut || isIntersect ? THREE.DoubleSide : THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(sphereGeo, sphereMat);
  mesh.position.copy(origin);
  mesh.renderOrder = isCut || isIntersect ? 140 : 120;
  mesh.raycast = () => null;
  group.add(mesh);

  // Subtle equator ring in the placement plane for crisp spatial read
  const ringSegs = 64;
  const eqPts: THREE.Vector3[] = [];
  for (let i = 0; i <= ringSegs; i += 1) {
    const a = (i / ringSegs) * Math.PI * 2;
    eqPts.push(
      origin
        .clone()
        .addScaledVector(xAxis, Math.cos(a) * radius)
        .addScaledVector(yAxis, Math.sin(a) * radius),
    );
  }
  const eqGeo = new THREE.BufferGeometry().setFromPoints(eqPts);
  const eqMat = new THREE.LineBasicMaterial({
    color: isCut ? '#fca5a5' : isIntersect ? '#7dd3fc' : accentHex,
    transparent: true,
    opacity: 0.72,
  });
  const eq = new THREE.Line(eqGeo, eqMat);
  eq.renderOrder = 145;
  eq.raycast = () => null;
  group.add(eq);

  // Subtle center marker dot
  const dotGeo = new THREE.SphereGeometry(Math.max(0.35, Math.min(1.4, radius * 0.04)), 14, 10);
  const dotMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    depthTest: false,
    toneMapped: false,
  });
  const dot = new THREE.Mesh(dotGeo, dotMat);
  dot.position.copy(origin).addScaledVector(normal, 0.001);
  dot.renderOrder = 210;
  dot.raycast = () => null;
  group.add(dot);
}
