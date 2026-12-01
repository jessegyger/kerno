import * as THREE from 'three';
import type { TessellatedSolid } from '../kernel/adapter';
import type { ResolvedAxis3d, Vec3 } from '../kernel/pattern';

function clearGroup(group: THREE.Group): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((obj) => {
      const m = obj as THREE.Mesh | THREE.Line;
      if (m.geometry) geometries.add(m.geometry);
      const mat = m.material;
      if (Array.isArray(mat)) mat.forEach((x) => materials.add(x));
      else if (mat) materials.add(mat);
    });
  }
  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => m.dispose());
}

/**
 * Computes the world-space center of the selected bodies (or fallback origin).
 */
export function bodiesSelectionCenter(
  solids: TessellatedSolid[],
  bodyIds: string[],
): THREE.Vector3 {
  const box = new THREE.Box3();
  const pt = new THREE.Vector3();
  let hasAny = false;
  for (const solid of solids) {
    if (!bodyIds.includes(solid.bodyId)) continue;
    for (const face of solid.faces) {
      const p = face.positions;
      for (let i = 0; i < p.length; i += 3) {
        pt.set(p[i], p[i + 1], p[i + 2]);
        box.expandByPoint(pt);
        hasAny = true;
      }
    }
  }
  if (!hasAny) return new THREE.Vector3(0, 0, 0);
  return box.getCenter(new THREE.Vector3());
}

/**
 * Builds a single Three.js Group containing faces + edges of one TessellatedSolid,
 * ready to be cloned/transformed for instant 60fps pattern previews.
 */
function buildSolidPrototype(
  solid: TessellatedSolid,
  faceMat: THREE.Material,
  edgeMat: THREE.LineBasicMaterial,
): THREE.Group {
  const proto = new THREE.Group();
  for (const face of solid.faces) {
    if (!face.positions.length || !face.indices.length) continue;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
    if (face.normals.length === face.positions.length) {
      geom.setAttribute('normal', new THREE.BufferAttribute(face.normals, 3));
    } else {
      geom.computeVertexNormals();
    }
    geom.setIndex(new THREE.BufferAttribute(face.indices, 1));
    const mesh = new THREE.Mesh(geom, faceMat);
    mesh.renderOrder = 2;
    proto.add(mesh);
  }
  for (const edge of solid.edges ?? []) {
    if (!edge.points || edge.points.length < 6) continue;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(edge.points, 3));
    const line = new THREE.Line(geom, edgeMat);
    line.renderOrder = 3;
    proto.add(line);
  }
  return proto;
}

/**
 * Instant 0ms 3D preview for Solid Rectangular Pattern (bodies mode).
 */
export function syncSolidRectPatternPreview(
  group: THREE.Group,
  solids: TessellatedSolid[],
  bodyIds: string[],
  translations: Vec3[],
  accentHex: number,
): void {
  clearGroup(group);
  if (bodyIds.length === 0 || translations.length === 0) return;

  const sources = solids.filter((s) => bodyIds.includes(s.bodyId));
  if (sources.length === 0) return;

  const faceMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    roughness: 0.45,
    metalness: 0.1,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const edgeMat = new THREE.LineBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.85,
  });

  // Cap preview instances to avoid browser slowdown on extreme counts
  const maxCopies = Math.min(translations.length, 200);
  for (const solid of sources) {
    const proto = buildSolidPrototype(solid, faceMat, edgeMat);
    for (let i = 0; i < maxCopies; i += 1) {
      const [dx, dy, dz] = translations[i];
      const inst = i === 0 ? proto : proto.clone(true);
      inst.position.set(dx, dy, dz);
      group.add(inst);
    }
  }
}

/**
 * Instant 0ms 3D preview for Solid Circular Pattern (bodies mode).
 */
export function syncSolidCircPatternPreview(
  group: THREE.Group,
  solids: TessellatedSolid[],
  bodyIds: string[],
  axis: ResolvedAxis3d,
  anglesDeg: number[],
  accentHex: number,
): void {
  clearGroup(group);
  if (bodyIds.length === 0 || anglesDeg.length === 0) return;

  const sources = solids.filter((s) => bodyIds.includes(s.bodyId));
  if (sources.length === 0) return;

  const faceMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    roughness: 0.45,
    metalness: 0.1,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const edgeMat = new THREE.LineBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.85,
  });

  const origin = new THREE.Vector3(...axis.origin);
  const dir = new THREE.Vector3(...axis.direction).normalize();
  const maxCopies = Math.min(anglesDeg.length, 200);

  for (const solid of sources) {
    const proto = buildSolidPrototype(solid, faceMat, edgeMat);
    for (let i = 0; i < maxCopies; i += 1) {
      const rad = (anglesDeg[i] * Math.PI) / 180;
      const inst = i === 0 ? proto : proto.clone(true);
      const q = new THREE.Quaternion().setFromAxisAngle(dir, rad);
      // Rotate around `origin`: p' = origin + q * (p - origin) = (origin - q * origin) + q * p
      const shifted = origin.clone().applyQuaternion(q);
      inst.quaternion.copy(q);
      inst.position.copy(origin).sub(shifted);
      group.add(inst);
    }
  }
}

/**
 * Draws a bright 3D axis line for Circular Pattern and/or picked points + guide lines for Rectangular Pattern.
 */
export function syncSolidPatternOverlay(
  group: THREE.Group,
  options: {
    axis?: ResolvedAxis3d | null;
    axisCenter?: THREE.Vector3;
    points?: {
      start?: Vec3 | null;
      end?: Vec3 | null;
    }[];
    accentHex: number;
  },
): void {
  clearGroup(group);
  const { axis, axisCenter, points, accentHex } = options;

  if (axis) {
    const origin = new THREE.Vector3(...axis.origin);
    const dir = new THREE.Vector3(...axis.direction).normalize();
    // Center the rendered axis line near the selected body projection on the axis
    let anchor = origin.clone();
    if (axisCenter) {
      const t = axisCenter.clone().sub(origin).dot(dir);
      anchor = origin.clone().addScaledVector(dir, t);
    }
    const halfLen = 120;
    const a = anchor.clone().addScaledVector(dir, -halfLen);
    const b = anchor.clone().addScaledVector(dir, halfLen);
    const geom = new THREE.BufferGeometry().setFromPoints([a, b]);
    const mat = new THREE.LineBasicMaterial({
      color: accentHex,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 25;
    group.add(line);
  }

  const addDot = (pt: Vec3, radius: number, color: number) => {
    const geom = new THREE.SphereGeometry(radius, 12, 12);
    const mat = new THREE.MeshBasicMaterial({
      color,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(pt[0], pt[1], pt[2]);
    mesh.renderOrder = 26;
    group.add(mesh);
  };

  for (const pair of points ?? []) {
    if (pair.start) addDot(pair.start, 0.9, accentHex);
    if (pair.end) addDot(pair.end, 0.9, accentHex);
    if (pair.start && pair.end) {
      const geom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(...pair.start),
        new THREE.Vector3(...pair.end),
      ]);
      const mat = new THREE.LineDashedMaterial({
        color: accentHex,
        dashSize: 2.5,
        gapSize: 1.8,
        depthTest: false,
      });
      const line = new THREE.Line(geom, mat);
      line.computeLineDistances();
      line.renderOrder = 24;
      group.add(line);
    }
  }
}

export function clearSolidPatternGroup(group: THREE.Group): void {
  clearGroup(group);
}
