import * as THREE from 'three';
import { boxWorldCenter } from '../solid/box';
import type { PrimitiveOperation, PrimitivePlane, Vec3 } from '../solid/sphere';
import { themeColor } from '../ui/theme';

export interface BoxPreviewSpec {
  mode: 'pick-corner1' | 'pick-corner2' | 'size';
  plane: PrimitivePlane;
  corner: Vec3;
  length?: number;
  width?: number;
  height?: number;
  operation?: PrimitiveOperation;
  snappedOrigin?: boolean;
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

function orientBoxMesh(
  mesh: THREE.Mesh,
  center: THREE.Vector3,
  xAxis: THREE.Vector3,
  yAxis: THREE.Vector3,
  zAxis: THREE.Vector3,
): void {
  const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  mesh.position.copy(center);
  mesh.quaternion.setFromRotationMatrix(basis);
}

export function syncBoxPreview(group: THREE.Group, spec: BoxPreviewSpec | null): void {
  clearGroup(group);
  if (!spec) return;

  const accentHex = themeColor('palette-primitives') || '#34d399';
  const corner = new THREE.Vector3(...spec.corner);
  const xAxis = new THREE.Vector3(...spec.plane.x).normalize();
  const yAxis = new THREE.Vector3(...spec.plane.y).normalize();
  const normal = new THREE.Vector3(...spec.plane.normal).normalize();

  if (spec.mode === 'pick-corner1') {
    if (spec.snappedOrigin) return;
    const arm = 4.5;
    const pts = [
      corner.clone().addScaledVector(xAxis, -arm),
      corner.clone().addScaledVector(xAxis, arm),
      corner.clone().addScaledVector(yAxis, -arm),
      corner.clone().addScaledVector(yAxis, arm),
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
        corner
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

  const length = spec.length ?? 40;
  const width = spec.width ?? 40;
  const absL = Math.abs(length);
  const absW = Math.abs(width);
  if (!(absL > 1e-4) || !(absW > 1e-4)) return;

  if (spec.mode === 'pick-corner2') {
    // Step 1: crisp 2D rectangle preview on the placement plane + faint translucent fill
    const p0 = corner.clone();
    const p1 = corner.clone().addScaledVector(xAxis, length);
    const p2 = p1.clone().addScaledVector(yAxis, width);
    const p3 = corner.clone().addScaledVector(yAxis, width);
    const rectGeo = new THREE.BufferGeometry().setFromPoints([p0, p1, p2, p3, p0]);
    const rectMat = new THREE.LineBasicMaterial({
      color: accentHex,
      depthTest: false,
      transparent: true,
      opacity: 0.98,
    });
    const rectLine = new THREE.Line(rectGeo, rectMat);
    rectLine.renderOrder = 222;
    rectLine.raycast = () => null;
    group.add(rectLine);

    const planeGeo = new THREE.PlaneGeometry(absL, absW);
    const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, normal);
    planeGeo.applyMatrix4(basis);
    const fillMat = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const rectMid = corner
      .clone()
      .addScaledVector(xAxis, length * 0.5)
      .addScaledVector(yAxis, width * 0.5)
      .addScaledVector(normal, 0.04);
    const fillMesh = new THREE.Mesh(planeGeo, fillMat);
    fillMesh.position.copy(rectMid);
    fillMesh.renderOrder = 219;
    fillMesh.raycast = () => null;
    group.add(fillMesh);
    return;
  }

  const height = spec.height ?? 40;
  const absH = Math.abs(height);
  if (!(absH > 1e-4)) return;

  const op = spec.operation ?? 'new_body';
  const isCut = op === 'cut';
  const isIntersect = op === 'intersect';
  const solidFaceHex = themeColor('solid-face') || '#968e82';

  const centerVec = new THREE.Vector3(...boxWorldCenter(spec.corner, spec.plane, length, width, height));
  const boxGeo = new THREE.BoxGeometry(absL, absW, absH);

  if (isCut) {
    const solidMeshes = spec.solidMeshes ?? [];

    if (solidMeshes.length > 0) {
      // Exact 120 FPS GPU Parity-Stencil CSG for Solid - Box:
      // Pass 1 (130): Write box BackSide depth where not occluded by a solid face in front.
      const depthMat = new THREE.MeshBasicMaterial({
        side: THREE.BackSide,
        colorWrite: false,
        depthWrite: true,
        depthTest: true,
      });
      const depthMesh = new THREE.Mesh(boxGeo, depthMat);
      orientBoxMesh(depthMesh, centerVec, xAxis, yAxis, normal);
      depthMesh.renderOrder = 130;
      depthMesh.raycast = () => null;
      group.add(depthMesh);

      // Pass 2 (131): Toggle stencil (0 <-> 255) for every solid face strictly behind box BackSide.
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

      // Sample the cut body's material/texture so the carved pocket matches the body being cut.
      let sampleMat: THREE.MeshStandardMaterial | null = null;
      const pad = Math.hypot(absL * 0.5, absW * 0.5, absH * 0.5);
      const boxBounds = new THREE.Box3(
        new THREE.Vector3(centerVec.x - pad, centerVec.y - pad, centerVec.z - pad),
        new THREE.Vector3(centerVec.x + pad, centerVec.y + pad, centerVec.z + pad),
      );
      const tmpBox = new THREE.Box3();
      for (const srcMesh of solidMeshes) {
        if (!srcMesh.visible || !srcMesh.geometry) continue;
        if (!srcMesh.geometry.boundingBox) srcMesh.geometry.computeBoundingBox();
        if (srcMesh.geometry.boundingBox) {
          tmpBox.copy(srcMesh.geometry.boundingBox).applyMatrix4(srcMesh.matrixWorld);
          if (!tmpBox.intersectsBox(boxBounds)) continue;
        }
        const m = srcMesh.material;
        if (m instanceof THREE.MeshStandardMaterial) {
          sampleMat = m;
          break;
        }
      }

      // Pass 3 (132): Draw 100% OPAQUE carved pocket ONLY where stencil != 0 (inside the solid).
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
      const cavityMesh = new THREE.Mesh(boxGeo, cavityMat);
      orientBoxMesh(cavityMesh, centerVec, xAxis, yAxis, normal);
      cavityMesh.renderOrder = 132;
      cavityMesh.raycast = () => null;
      cavityMesh.userData = { sharedGeometry: true };
      group.add(cavityMesh);
    }

    // Pass 4 (140): Clean translucent red cutting box
    const outerMat = new THREE.MeshStandardMaterial({
      color: '#ef4444',
      roughness: 0.9,
      metalness: 0.0,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const outerMesh = new THREE.Mesh(boxGeo, outerMat);
    orientBoxMesh(outerMesh, centerVec, xAxis, yAxis, normal);
    outerMesh.renderOrder = 140;
    outerMesh.raycast = () => null;
    outerMesh.userData = { sharedGeometry: true };
    group.add(outerMesh);
    return;
  }

  const faceColor = isIntersect ? '#38bdf8' : solidFaceHex;
  const opacity = isIntersect ? 0.22 : 0.9;

  const boxMat = new THREE.MeshStandardMaterial({
    color: faceColor,
    roughness: isIntersect ? 0.45 : 0.62,
    metalness: 0.08,
    transparent: true,
    opacity,
    depthWrite: !isIntersect,
    side: THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(boxGeo, boxMat);
  orientBoxMesh(mesh, centerVec, xAxis, yAxis, normal);
  mesh.renderOrder = isIntersect ? 140 : 120;
  mesh.raycast = () => null;
  group.add(mesh);
}
