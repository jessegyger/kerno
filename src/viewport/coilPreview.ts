import * as THREE from 'three';
import type { CoilSection } from '../solid/coil';
import type { PrimitiveOperation, PrimitivePlane, Vec3 } from '../solid/sphere';
import { themeColor } from '../ui/theme';

export interface CoilPreviewSpec {
  mode: 'pick-center' | 'pick-diameter' | 'size';
  plane: PrimitivePlane;
  center: Vec3;
  radius?: number;
  height?: number;
  revolutions?: number;
  sectionSize?: number;
  section?: CoilSection;
  angleDeg?: number;
  operation?: PrimitiveOperation;
  snappedOrigin?: boolean;
  solidMeshes?: THREE.Mesh[];
}

export function coilEndRadius(
  radius: number,
  height: number,
  sectionSize: number,
  angleDeg = 0,
): number {
  const absH = Math.abs(height);
  const clamped = Math.max(-60, Math.min(60, Number.isFinite(angleDeg) ? angleDeg : 0));
  return Math.max(
    sectionSize * 0.55 + 0.1,
    radius + absH * Math.tan((clamped * Math.PI) / 180),
  );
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

/**
 * Builds a closed, watertight helical tube BufferGeometry in world space
 * for circular, square, or triangular coil cross-sections.
 */
function buildCoilGeometry(
  origin: THREE.Vector3,
  xAxis: THREE.Vector3,
  yAxis: THREE.Vector3,
  normal: THREE.Vector3,
  radius: number,
  height: number,
  revolutions: number,
  sectionSize: number,
  section: CoilSection,
  angleDeg = 0,
): THREE.BufferGeometry {
  const absH = Math.abs(height);
  const sign = height >= 0 ? 1 : -1;
  const axis = normal.clone().multiplyScalar(sign);
  const endR = coilEndRadius(radius, height, sectionSize, angleDeg);
  const drDt = endR - radius;
  const omega = revolutions * Math.PI * 2;
  const steps = Math.max(24, Math.min(360, Math.round(revolutions * 36)));
  const radialSegs = section === 'square' ? 4 : section === 'triangular' ? 3 : 18;
  const phaseOffset = section === 'square' ? Math.PI / 4 : 0;
  const profileR =
    section === 'square'
      ? sectionSize * 0.70710678
      : section === 'triangular'
        ? sectionSize * 0.57735
        : sectionSize * 0.5;

  const positions: number[] = [];
  const indices: number[] = [];

  const ringCount = steps + 1;
  const ringPts: THREE.Vector3[] = [];
  const p = new THREE.Vector3();
  const radial = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const tangent = new THREE.Vector3();

  for (let i = 0; i < ringCount; i += 1) {
    const t = i / steps;
    const angle = t * omega;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const r = radius + drDt * t;

    // Point on conical/cylindrical helix centerline
    p.copy(origin)
      .addScaledVector(xAxis, cosA * r)
      .addScaledVector(yAxis, sinA * r)
      .addScaledVector(axis, t * absH);

    // Outward radial vector in plane
    radial.copy(xAxis).multiplyScalar(cosA).addScaledVector(yAxis, sinA).normalize();

    // Exact conical helix tangent dp/dt
    tangent
      .copy(xAxis)
      .multiplyScalar(drDt * cosA - r * omega * sinA)
      .addScaledVector(yAxis, drDt * sinA + r * omega * cosA)
      .addScaledVector(axis, absH)
      .normalize();

    // Binormal orthogonal to both tangent and radial (keeps section upright to axis)
    binormal.crossVectors(tangent, radial).normalize();

    ringPts.push(p.clone());
    for (let j = 0; j < radialSegs; j += 1) {
      const phi = (j / radialSegs) * Math.PI * 2 + phaseOffset;
      const cp = Math.cos(phi) * profileR;
      const sp = Math.sin(phi) * profileR;
      positions.push(
        p.x + radial.x * cp + binormal.x * sp,
        p.y + radial.y * cp + binormal.y * sp,
        p.z + radial.z * cp + binormal.z * sp,
      );
    }
  }

  // Side quads
  for (let i = 0; i < steps; i += 1) {
    const r0 = i * radialSegs;
    const r1 = (i + 1) * radialSegs;
    for (let j = 0; j < radialSegs; j += 1) {
      const jNext = (j + 1) % radialSegs;
      const a = r0 + j;
      const b = r0 + jNext;
      const c = r1 + jNext;
      const d = r1 + j;
      indices.push(a, b, c, a, c, d);
    }
  }

  // Start cap (closed watertight)
  const startCenterIdx = positions.length / 3;
  positions.push(ringPts[0].x, ringPts[0].y, ringPts[0].z);
  for (let j = 0; j < radialSegs; j += 1) {
    const jNext = (j + 1) % radialSegs;
    indices.push(startCenterIdx, jNext, j);
  }

  // End cap (closed watertight)
  const endCenterIdx = positions.length / 3;
  const lastRing = steps * radialSegs;
  const lastPt = ringPts[ringPts.length - 1];
  positions.push(lastPt.x, lastPt.y, lastPt.z);
  for (let j = 0; j < radialSegs; j += 1) {
    const jNext = (j + 1) % radialSegs;
    indices.push(endCenterIdx, lastRing + j, lastRing + jNext);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function syncCoilPreview(group: THREE.Group, spec: CoilPreviewSpec | null): void {
  clearGroup(group);
  if (!spec) return;

  const accentHex = themeColor('palette-primitives') || '#34d399';
  const origin = new THREE.Vector3(...spec.center);
  const xAxis = new THREE.Vector3(...spec.plane.x).normalize();
  const yAxis = new THREE.Vector3(...spec.plane.y).normalize();
  const normal = new THREE.Vector3(...spec.plane.normal).normalize();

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

  if (spec.mode === 'pick-diameter') {
    const segs = 64;
    const circlePts: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      circlePts.push(
        origin
          .clone()
          .addScaledVector(xAxis, Math.cos(a) * radius)
          .addScaledVector(yAxis, Math.sin(a) * radius),
      );
    }
    const lineGeo = new THREE.BufferGeometry().setFromPoints(circlePts);
    const lineMat = new THREE.LineBasicMaterial({
      color: accentHex,
      depthTest: false,
      transparent: true,
      opacity: 0.98,
    });
    const circleLine = new THREE.Line(lineGeo, lineMat);
    circleLine.renderOrder = 222;
    circleLine.raycast = () => null;
    group.add(circleLine);
    return;
  }

  const height = spec.height ?? 40;
  const revolutions = spec.revolutions ?? 3;
  const sectionSize = spec.sectionSize ?? 5;
  const section = spec.section ?? 'circular';
  const angleDeg = spec.angleDeg ?? 0;
  const absH = Math.abs(height);
  if (!(absH > 1e-4) || !(revolutions > 0) || !(sectionSize > 0)) return;

  const op = spec.operation ?? 'new_body';
  const isCut = op === 'cut';
  const isIntersect = op === 'intersect';
  const solidFaceHex = themeColor('solid-face') || '#968e82';

  const coilGeo = buildCoilGeometry(
    origin,
    xAxis,
    yAxis,
    normal,
    radius,
    height,
    revolutions,
    sectionSize,
    section,
    angleDeg,
  );

  if (isCut) {
    const solidMeshes = spec.solidMeshes ?? [];

    if (solidMeshes.length > 0) {
      const depthMat = new THREE.MeshBasicMaterial({
        side: THREE.BackSide,
        colorWrite: false,
        depthWrite: true,
        depthTest: true,
      });
      const depthMesh = new THREE.Mesh(coilGeo, depthMat);
      depthMesh.renderOrder = 130;
      depthMesh.raycast = () => null;
      group.add(depthMesh);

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

      let sampleMat: THREE.MeshStandardMaterial | null = null;
      coilGeo.computeBoundingBox();
      const coilBounds = coilGeo.boundingBox ?? new THREE.Box3();
      const tmpBox = new THREE.Box3();
      for (const srcMesh of solidMeshes) {
        if (!srcMesh.visible || !srcMesh.geometry) continue;
        if (!srcMesh.geometry.boundingBox) srcMesh.geometry.computeBoundingBox();
        if (srcMesh.geometry.boundingBox) {
          tmpBox.copy(srcMesh.geometry.boundingBox).applyMatrix4(srcMesh.matrixWorld);
          if (!tmpBox.intersectsBox(coilBounds)) continue;
        }
        const m = srcMesh.material;
        if (m instanceof THREE.MeshStandardMaterial) {
          sampleMat = m;
          break;
        }
      }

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
      const cavityMesh = new THREE.Mesh(coilGeo, cavityMat);
      cavityMesh.renderOrder = 132;
      cavityMesh.raycast = () => null;
      cavityMesh.userData = { sharedGeometry: true };
      group.add(cavityMesh);
    }

    const outerMat = new THREE.MeshStandardMaterial({
      color: '#ef4444',
      roughness: 0.9,
      metalness: 0.0,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const outerMesh = new THREE.Mesh(coilGeo, outerMat);
    outerMesh.renderOrder = 140;
    outerMesh.raycast = () => null;
    outerMesh.userData = { sharedGeometry: true };
    group.add(outerMesh);
    return;
  }

  const faceColor = isIntersect ? '#38bdf8' : solidFaceHex;
  const opacity = isIntersect ? 0.22 : 0.9;

  const coilMat = new THREE.MeshStandardMaterial({
    color: faceColor,
    roughness: isIntersect ? 0.45 : 0.62,
    metalness: 0.08,
    transparent: true,
    opacity,
    depthWrite: !isIntersect,
    side: THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(coilGeo, coilMat);
  mesh.renderOrder = isIntersect ? 140 : 120;
  mesh.raycast = () => null;
  group.add(mesh);
}
