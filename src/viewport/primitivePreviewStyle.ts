import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { themeColor } from '../ui/theme';
import { injectEdgeDepthPull, MODEL_EDGE_DEPTH_BIAS, solidFaceDepthBias } from './faceStyle';

/**
 * Create the preview material for a primitive or swept solid preview.
 * For `new_body` / `join`, this matches the resting solid appearance 1:1
 * (opaque `solid-face`, roughness 0.34, metalness 0.12, envMapIntensity 0.22)
 * instead of a dull translucent gray, and renders in the opaque pass before
 * 3D drag arrows so handles stay bright and crisp even behind the body.
 */
export function createPrimitivePreviewMaterial(options: {
  isCut?: boolean;
  isIntersect?: boolean;
  side?: THREE.Side;
}): { material: THREE.MeshStandardMaterial; renderOrder: number } {
  const { isCut = false, isIntersect = false, side = THREE.FrontSide } = options;
  if (isCut) {
    return {
      material: new THREE.MeshStandardMaterial({
        color: '#ef4444',
        roughness: 0.75,
        metalness: 0.0,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        side,
      }),
      renderOrder: 140,
    };
  }
  if (isIntersect) {
    return {
      material: new THREE.MeshStandardMaterial({
        color: '#38bdf8',
        roughness: 0.45,
        metalness: 0.08,
        envMapIntensity: 0.22,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        side,
      }),
      renderOrder: 140,
    };
  }
  const solidColor = themeColor('solid-face') || '#ded8ce';
  const faceBias = solidFaceDepthBias({ selected: false, pointer: false, lit: false });
  return {
    material: new THREE.MeshStandardMaterial({
      color: solidColor,
      roughness: 0.34,
      metalness: 0.12,
      envMapIntensity: 0.22,
      transparent: false,
      opacity: 1,
      depthTest: true,
      depthWrite: true,
      side,
      polygonOffset: true,
      polygonOffsetFactor: faceBias.polygonOffsetFactor,
      polygonOffsetUnits: faceBias.polygonOffsetUnits,
    }),
    renderOrder: 6,
  };
}

/**
 * Attach crisp solid model edges onto a primitive preview mesh so boxes,
 * cylinders, coils, pipes, and sweeps read like real solids while sizing.
 */
export function attachPrimitivePreviewEdges(
  mesh: THREE.Mesh,
  geom: THREE.BufferGeometry,
  thresholdAngle = 25,
): void {
  let positions: number[];
  const custom = geom.userData?.customEdgePositions;
  if (Array.isArray(custom) && custom.length >= 6) {
    positions = custom;
  } else {
    const edgeGeom = new THREE.EdgesGeometry(geom, thresholdAngle);
    const posAttr = edgeGeom.getAttribute('position');
    if (!posAttr || posAttr.count < 2) {
      edgeGeom.dispose();
      return;
    }
    positions = Array.from(posAttr.array as Float32Array);
    edgeGeom.dispose();
  }
  if (positions.length < 6) return;

  const lineGeo = new LineSegmentsGeometry();
  lineGeo.setPositions(positions);
  const res =
    typeof window !== 'undefined'
      ? new THREE.Vector2(window.innerWidth || 1280, window.innerHeight || 720)
      : new THREE.Vector2(1280, 720);
  const lineMat = new LineMaterial({
    color: themeColor('solid-edge') || '#4a463e',
    linewidth: 2.25,
    depthTest: true,
    depthWrite: false,
    transparent: true,
    toneMapped: false,
    resolution: res,
    polygonOffset: true,
    ...MODEL_EDGE_DEPTH_BIAS,
  });
  lineMat.customProgramCacheKey = () => 'gcad-edge-depth-pull-v1';
  lineMat.onBeforeCompile = (shader) => injectEdgeDepthPull(shader);

  const edges = new LineSegments2(lineGeo, lineMat);
  edges.frustumCulled = false;
  edges.raycast = () => null;
  edges.renderOrder = 7;
  mesh.add(edges);
}

/**
 * Unified vibrant red Cut preview shell + crisp red & x-ray edges matching Extrude Cut
 * (`#e03e36` translucent volume, `#ff5247` crisp edges, `#ff6b61` x-ray edges).
 */
export function buildUnifiedCutPreviewGroup(
  geom: THREE.BufferGeometry,
  thresholdAngle = 25,
): THREE.Group {
  const root = new THREE.Group();

  const frontMat = new THREE.MeshStandardMaterial({
    color: '#e03e36',
    roughness: 0.35,
    metalness: 0.05,
    side: THREE.FrontSide,
    transparent: true,
    opacity: 0.34,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const frontMesh = new THREE.Mesh(geom, frontMat);
  frontMesh.renderOrder = 140;
  frontMesh.raycast = () => null;
  frontMesh.userData = { sharedGeometry: true };
  root.add(frontMesh);

  const xrayMat = new THREE.MeshBasicMaterial({
    color: '#e03e36',
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.14,
    depthTest: false,
    depthWrite: false,
  });
  const xrayMesh = new THREE.Mesh(geom, xrayMat);
  xrayMesh.renderOrder = 141;
  xrayMesh.raycast = () => null;
  xrayMesh.userData = { sharedGeometry: true };
  root.add(xrayMesh);

  const edgeGeom = new THREE.EdgesGeometry(geom, thresholdAngle);
  const edges = new THREE.LineSegments(
    edgeGeom,
    new THREE.LineBasicMaterial({ color: '#ff5247', transparent: false, opacity: 1 }),
  );
  edges.renderOrder = 142;
  edges.raycast = () => null;
  root.add(edges);

  const xrayEdges = new THREE.LineSegments(
    edgeGeom,
    new THREE.LineBasicMaterial({
      color: '#ff6b61',
      transparent: true,
      opacity: 0.45,
      depthTest: false,
      depthWrite: false,
    }),
  );
  xrayEdges.renderOrder = 143;
  xrayEdges.raycast = () => null;
  xrayEdges.userData = { sharedGeometry: true };
  root.add(xrayEdges);

  return root;
}
