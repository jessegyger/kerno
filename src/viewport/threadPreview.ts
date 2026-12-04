/**
 * Immediate viewport preview for Thread: helical grooves on a cylinder face.
 * Shown for both deferred and modeled — document truth stays in the feature;
 * this is only a live graphic so the user sees threads the moment they pick.
 */
import * as THREE from 'three';
import { themeColor } from '../ui/theme';
import type { ThreadHand, ThreadProfile, ThreadSide } from '../solid/threadPresets';

export interface ThreadPreviewSpec {
  origin: [number, number, number];
  axis: [number, number, number];
  radius: number;
  tMin: number;
  tMax: number;
  pitch: number;
  depth: number;
  side: ThreadSide;
  hand: ThreadHand;
  profile: ThreadProfile;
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

function frameFromAxis(axis: THREE.Vector3): { x: THREE.Vector3; y: THREE.Vector3 } {
  const a = axis.clone().normalize();
  const helper = Math.abs(a.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const x = new THREE.Vector3().crossVectors(helper, a).normalize();
  const y = new THREE.Vector3().crossVectors(a, x).normalize();
  return { x, y };
}

/**
 * Continuous V-groove ribbon along the helix (triangle strip of sections).
 * External: tip inward from the surface. Internal: tip outward into the wall.
 */
function buildHelixGrooveGeometry(spec: ThreadPreviewSpec): THREE.BufferGeometry {
  const origin = new THREE.Vector3(...spec.origin);
  const axis = new THREE.Vector3(...spec.axis).normalize();
  const { x, y } = frameFromAxis(axis);
  const height = Math.max(0.5, spec.tMax - spec.tMin);
  const pitch = Math.max(0.2, spec.pitch);
  const turns = Math.min(64, Math.max(0.5, height / pitch));
  const depth = Math.max(0.05, Math.min(spec.depth, spec.radius * 0.45));
  const hand = spec.hand === 'left' ? -1 : 1;
  const inward = spec.side === 'external' ? -1 : 1;
  const toothHalf =
    spec.profile === 'print'
      ? Math.min(pitch * 0.32, depth * 1.1)
      : Math.min(pitch * 0.26, depth * 0.95);

  const steps = Math.max(48, Math.min(720, Math.round(turns * 48)));
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const along = spec.tMin + height * t;
    const ang = hand * turns * Math.PI * 2 * t;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const radial = x.clone().multiplyScalar(cos).add(y.clone().multiplyScalar(sin));

    const crest = origin
      .clone()
      .addScaledVector(axis, along)
      .addScaledVector(radial, spec.radius);
    const tip = origin
      .clone()
      .addScaledVector(axis, along)
      .addScaledVector(radial, spec.radius + inward * depth);
    const a = crest.clone().addScaledVector(axis, toothHalf);
    const b = crest.clone().addScaledVector(axis, -toothHalf);

    const base = positions.length / 3;
    positions.push(a.x, a.y, a.z, tip.x, tip.y, tip.z, b.x, b.y, b.z);

    if (i > 0) {
      const p = base - 3;
      // Two quads between consecutive V sections → four triangles.
      indices.push(p, p + 1, base, p + 1, base + 1, base);
      indices.push(p + 1, p + 2, base + 1, p + 2, base + 2, base + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildHelixCenterline(spec: ThreadPreviewSpec): THREE.BufferGeometry {
  const origin = new THREE.Vector3(...spec.origin);
  const axis = new THREE.Vector3(...spec.axis).normalize();
  const { x, y } = frameFromAxis(axis);
  const height = Math.max(0.5, spec.tMax - spec.tMin);
  const pitch = Math.max(0.2, spec.pitch);
  const turns = Math.min(64, Math.max(0.5, height / pitch));
  const hand = spec.hand === 'left' ? -1 : 1;
  const steps = Math.max(48, Math.min(720, Math.round(turns * 48)));
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const along = spec.tMin + height * t;
    const ang = hand * turns * Math.PI * 2 * t;
    pts.push(
      origin
        .clone()
        .addScaledVector(axis, along)
        .addScaledVector(x, Math.cos(ang) * spec.radius)
        .addScaledVector(y, Math.sin(ang) * spec.radius),
    );
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
}

export function syncThreadPreview(group: THREE.Group, spec: ThreadPreviewSpec | null): void {
  clearGroup(group);
  if (!spec) return;
  if (!(spec.radius > 0) || !(spec.tMax > spec.tMin + 1e-4) || !(spec.pitch > 0)) return;

  const accent = themeColor('solid-edge') || '#d0cbc2';
  const face = themeColor('solid-face') || '#968e82';

  const grooveGeo = buildHelixGrooveGeometry(spec);
  const grooveMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(face).offsetHSL(0, 0.05, -0.12),
    metalness: 0.2,
    roughness: 0.5,
    transparent: true,
    opacity: 0.95,
    side: THREE.DoubleSide,
    depthWrite: true,
  });
  const groove = new THREE.Mesh(grooveGeo, grooveMat);
  groove.renderOrder = 140;
  groove.raycast = () => null;
  group.add(groove);

  const lineGeo = buildHelixCenterline(spec);
  const lineMat = new THREE.LineBasicMaterial({
    color: accent,
    transparent: true,
    opacity: 0.9,
    depthTest: true,
  });
  const line = new THREE.Line(lineGeo, lineMat);
  line.renderOrder = 141;
  line.raycast = () => null;
  group.add(line);
}
