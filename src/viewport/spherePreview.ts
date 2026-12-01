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
  hasKernelPreview?: boolean;
  solidMeshes?: THREE.Mesh[];
}

function clearGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((node) => {
      const obj = node as THREE.Mesh | THREE.Line;
      if (!obj.userData?.sharedGeometry) {
        obj.geometry?.dispose();
      }
      if (!obj.userData?.sharedMaterial) {
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      }
    });
  }
}

/**
 * Winding-independent parity stencil material:
 * Toggles stencil 0 <-> 255 for every solid face strictly behind the sphere's BackSide.
 * Odd crossings (255) = strictly inside the solid; even crossings (0) = outside in air.
 * Works regardless of per-face triangle winding on SMLib solids.
 */
const stencilSolidParityMat = new THREE.MeshBasicMaterial({
  side: THREE.DoubleSide,
  colorWrite: false,
  depthWrite: false,
  depthTest: true,
  depthFunc: THREE.GreaterDepth,
  stencilWrite: true,
  stencilFunc: THREE.AlwaysStencilFunc,
  stencilFail: THREE.KeepStencilOp,
  stencilZFail: THREE.KeepStencilOp,
  stencilZPass: THREE.InvertStencilOp,
});

export function syncSpherePreview(group: THREE.Group, spec: SpherePreviewSpec | null): void {
  clearGroup(group);
  if (!spec) return;

  const accentHex = themeColor('palette-primitives') || '#34d399';
  const origin = new THREE.Vector3(...spec.center);
  const xAxis = new THREE.Vector3(...spec.plane.x).normalize();
  const yAxis = new THREE.Vector3(...spec.plane.y).normalize();

  if (spec.mode === 'pick-center') {
    if (spec.snappedOrigin) return;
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
  const solidFaceHex = themeColor('solid-face') || '#968e82';

  if (isCut) {
    const sphereGeo = new THREE.SphereGeometry(radius, 56, 36);
    const solidMeshes = spec.solidMeshes ?? [];

    if (solidMeshes.length > 0) {
      // Exact 120 FPS GPU Parity-Stencil CSG for Solid - Sphere:
      // Pass 1 (130): Write sphere BackSide depth where not occluded by a solid face in front.
      const depthMat = new THREE.MeshBasicMaterial({
        side: THREE.BackSide,
        colorWrite: false,
        depthWrite: true,
        depthTest: true,
      });
      const depthMesh = new THREE.Mesh(sphereGeo, depthMat);
      depthMesh.position.copy(origin);
      depthMesh.renderOrder = 130;
      depthMesh.raycast = () => null;
      group.add(depthMesh);

      // Pass 2 (131): Toggle stencil (0 <-> 255) for every solid face strictly behind sphere BackSide.
      for (const srcMesh of solidMeshes) {
        if (!srcMesh.visible || !srcMesh.geometry) continue;
        const parityProxy = new THREE.Mesh(srcMesh.geometry, stencilSolidParityMat);
        parityProxy.matrixAutoUpdate = false;
        srcMesh.updateWorldMatrix(true, false);
        parityProxy.matrix.copy(srcMesh.matrixWorld);
        parityProxy.renderOrder = 131;
        parityProxy.raycast = () => null;
        parityProxy.userData = { sharedGeometry: true, sharedMaterial: true };
        group.add(parityProxy);
      }

      // Match the cut body's actual material (color, texture map, roughness, metalness)
      // so the freshly carved cavity inside the solid matches the body being cut and never
      // shows the hollow interior.
      let sampleMat: THREE.MeshStandardMaterial | null = null;
      const sphereBox = new THREE.Box3(
        new THREE.Vector3(origin.x - radius, origin.y - radius, origin.z - radius),
        new THREE.Vector3(origin.x + radius, origin.y + radius, origin.z + radius),
      );
      const tmpBox = new THREE.Box3();
      for (const srcMesh of solidMeshes) {
        if (!srcMesh.visible || !srcMesh.geometry) continue;
        if (!srcMesh.geometry.boundingBox) srcMesh.geometry.computeBoundingBox();
        if (srcMesh.geometry.boundingBox) {
          tmpBox.copy(srcMesh.geometry.boundingBox).applyMatrix4(srcMesh.matrixWorld);
          if (!tmpBox.intersectsBox(sphereBox)) continue;
        }
        const m = srcMesh.material;
        if (m instanceof THREE.MeshStandardMaterial) {
          sampleMat = m;
          break;
        }
      }

      // Pass 3 (132): Draw 100% OPAQUE concave cavity ONLY where stencil != 0 (inside the solid),
      // using the cut body's own color/material/texture so the solid stays completely closed.
      const cavityMat = new THREE.MeshStandardMaterial({
        color: sampleMat ? sampleMat.color.clone() : new THREE.Color(solidFaceHex),
        map: sampleMat?.map ?? null,
        roughness: sampleMat ? sampleMat.roughness : 0.62,
        metalness: sampleMat ? sampleMat.metalness : 0.08,
        envMapIntensity: sampleMat ? sampleMat.envMapIntensity : 0.22,
        transparent: false,
        side: THREE.BackSide,
        depthTest: true,
        depthFunc: THREE.LessEqualDepth,
        depthWrite: true,
        stencilWrite: true,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilRef: 0,
        stencilFail: THREE.KeepStencilOp,
        stencilZFail: THREE.KeepStencilOp,
        stencilZPass: THREE.ZeroStencilOp,
      });
      const cavityMesh = new THREE.Mesh(sphereGeo, cavityMat);
      cavityMesh.position.copy(origin);
      cavityMesh.renderOrder = 132;
      cavityMesh.raycast = () => null;
      cavityMesh.userData = { sharedGeometry: true };
      group.add(cavityMesh);
    }

    // Pass 4 (140): Clean translucent red cutting sphere so you can see straight through
    // the red ball to the closed, body-matched cutout underneath.
    const outerMat = new THREE.MeshStandardMaterial({
      color: '#ef4444',
      roughness: 0.9,
      metalness: 0.0,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const outerMesh = new THREE.Mesh(sphereGeo, outerMat);
    outerMesh.position.copy(origin);
    outerMesh.renderOrder = 140;
    outerMesh.raycast = () => null;
    outerMesh.userData = { sharedGeometry: true };
    group.add(outerMesh);
    return;
  }

  const faceColor = isIntersect ? '#38bdf8' : solidFaceHex;
  const opacity = isIntersect ? 0.22 : 0.9;

  const sphereGeo = new THREE.SphereGeometry(radius, 48, 32);
  const sphereMat = new THREE.MeshStandardMaterial({
    color: faceColor,
    roughness: isIntersect ? 0.45 : 0.62,
    metalness: 0.08,
    transparent: true,
    opacity,
    depthWrite: !isIntersect,
    side: THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(sphereGeo, sphereMat);
  mesh.position.copy(origin);
  mesh.renderOrder = isIntersect ? 140 : 120;
  mesh.raycast = () => null;
  group.add(mesh);
}
