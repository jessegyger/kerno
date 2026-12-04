/**
 * Immediate viewport preview for Thread: a readable helical V-thread mesh.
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

type ProfilePt = { s: number; dr: number };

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
 * Axial/radial tooth profile for one pitch.
 * `s` is axial offset from the helix phase; `dr` is radial offset from the
 * picked cylinder (negative = into the solid for external, positive for internal).
 */
function toothProfile(pitch: number, depth: number, profile: ThreadProfile): ProfilePt[] {
  const p = Math.max(0.2, pitch);
  const d = Math.max(p * 0.28, depth);
  if (profile === 'print') {
    // Truncated trapezoid — reads as a 3D-print friendly thread.
    const crest = p * 0.22;
    const root = p * 0.28;
    return [
      { s: -p * 0.5, dr: 0 },
      { s: -crest * 0.5, dr: 0 },
      { s: -root * 0.5, dr: -d },
      { s: root * 0.5, dr: -d },
      { s: crest * 0.5, dr: 0 },
      { s: p * 0.5, dr: 0 },
    ];
  }
  // Sharp ~60° V with tiny flats so the mesh doesn't knife-edge.
  const crest = p * 0.125;
  const root = p * 0.125;
  return [
    { s: -p * 0.5, dr: 0 },
    { s: -p * 0.5 + crest * 0.5, dr: 0 },
    { s: -root * 0.5, dr: -d },
    { s: root * 0.5, dr: -d },
    { s: p * 0.5 - crest * 0.5, dr: 0 },
    { s: p * 0.5, dr: 0 },
  ];
}

function buildThreadSolidGeometry(spec: ThreadPreviewSpec): THREE.BufferGeometry {
  const origin = new THREE.Vector3(...spec.origin);
  const axis = new THREE.Vector3(...spec.axis).normalize();
  const { x, y } = frameFromAxis(axis);
  const height = Math.max(spec.pitch * 0.5, spec.tMax - spec.tMin);
  const pitch = Math.max(0.2, spec.pitch);
  // Keep enough turns to read, but cap so the preview stays snappy.
  const turns = Math.min(40, Math.max(1, height / pitch));
  const usedHeight = turns * pitch;
  // Exaggerate depth a touch so flanks read on small cylinders / fine pitches.
  const depth = Math.max(
    pitch * 0.32,
    Math.min(Math.max(spec.depth, pitch * 0.4), spec.radius * 0.42),
  );
  const hand = spec.hand === 'left' ? -1 : 1;
  // External: cut inward from the surface. Internal: cut outward into the wall.
  const radialSign = spec.side === 'external' ? 1 : -1;
  const profile = toothProfile(pitch, depth, spec.profile).map((pt) => ({
    s: pt.s,
    dr: pt.dr * radialSign,
  }));
  const ring = profile.length;

  // ~48 samples/turn — smooth helix without drowning the GPU.
  const stepsPerTurn = 48;
  const steps = Math.max(stepsPerTurn, Math.round(turns * stepsPerTurn));
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const along = spec.tMin + usedHeight * t;
    const ang = hand * turns * Math.PI * 2 * t;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const radial = x.clone().multiplyScalar(cos).add(y.clone().multiplyScalar(sin));

    // Lead advances with the helix so the tooth stays square to the cut.
    for (const pt of profile) {
      const p = origin
        .clone()
        .addScaledVector(axis, along + pt.s)
        .addScaledVector(radial, spec.radius + pt.dr);
      positions.push(p.x, p.y, p.z);
    }

    if (i > 0) {
      const prev = (i - 1) * ring;
      const cur = i * ring;
      for (let k = 0; k < ring - 1; k += 1) {
        const a = prev + k;
        const b = prev + k + 1;
        const c = cur + k;
        const d = cur + k + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Crest helix at the major diameter — sells pitch and hand at a glance. */
function buildCrestHelix(spec: ThreadPreviewSpec): THREE.BufferGeometry {
  const origin = new THREE.Vector3(...spec.origin);
  const axis = new THREE.Vector3(...spec.axis).normalize();
  const { x, y } = frameFromAxis(axis);
  const height = Math.max(spec.pitch * 0.5, spec.tMax - spec.tMin);
  const pitch = Math.max(0.2, spec.pitch);
  const turns = Math.min(40, Math.max(1, height / pitch));
  const usedHeight = turns * pitch;
  const hand = spec.hand === 'left' ? -1 : 1;
  const steps = Math.max(48, Math.round(turns * 48));
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const along = spec.tMin + usedHeight * t;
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

/** Root helix at the minor diameter — second cue for depth. */
function buildRootHelix(spec: ThreadPreviewSpec): THREE.BufferGeometry {
  const origin = new THREE.Vector3(...spec.origin);
  const axis = new THREE.Vector3(...spec.axis).normalize();
  const { x, y } = frameFromAxis(axis);
  const height = Math.max(spec.pitch * 0.5, spec.tMax - spec.tMin);
  const pitch = Math.max(0.2, spec.pitch);
  const turns = Math.min(40, Math.max(1, height / pitch));
  const usedHeight = turns * pitch;
  const depth = Math.max(
    pitch * 0.32,
    Math.min(Math.max(spec.depth, pitch * 0.4), spec.radius * 0.42),
  );
  const hand = spec.hand === 'left' ? -1 : 1;
  const rootR =
    spec.side === 'external' ? Math.max(0.05, spec.radius - depth) : spec.radius + depth;
  const steps = Math.max(48, Math.round(turns * 48));
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const along = spec.tMin + usedHeight * t + pitch * 0.5;
    const ang = hand * turns * Math.PI * 2 * t;
    pts.push(
      origin
        .clone()
        .addScaledVector(axis, along)
        .addScaledVector(x, Math.cos(ang) * rootR)
        .addScaledVector(y, Math.sin(ang) * rootR),
    );
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
}

export function syncThreadPreview(group: THREE.Group, spec: ThreadPreviewSpec | null): void {
  clearGroup(group);
  if (!spec) return;
  if (!(spec.radius > 0) || !(spec.tMax > spec.tMin + 1e-4) || !(spec.pitch > 0)) return;

  const accent = themeColor('solid-edge') || '#e8e2d6';
  const face = themeColor('solid-face') || '#968e82';
  const grooveColor = new THREE.Color(face).offsetHSL(0.02, 0.12, -0.22);

  const solidGeo = buildThreadSolidGeometry(spec);
  const solidMat = new THREE.MeshStandardMaterial({
    color: grooveColor,
    metalness: 0.35,
    roughness: 0.42,
    flatShading: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    depthWrite: true,
    transparent: false,
  });
  const solid = new THREE.Mesh(solidGeo, solidMat);
  solid.renderOrder = 145;
  solid.raycast = () => null;
  group.add(solid);

  // Flank edges punch the V profile so pitch is obvious even on dark solids.
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(solidGeo, 28),
    new THREE.LineBasicMaterial({
      color: new THREE.Color(accent).offsetHSL(0, 0, 0.08),
      transparent: true,
      opacity: 0.85,
      depthTest: true,
    }),
  );
  edges.renderOrder = 146;
  edges.raycast = () => null;
  group.add(edges);

  const crest = new THREE.Line(
    buildCrestHelix(spec),
    new THREE.LineBasicMaterial({
      color: accent,
      transparent: true,
      opacity: 0.95,
      depthTest: true,
    }),
  );
  crest.renderOrder = 147;
  crest.raycast = () => null;
  group.add(crest);

  const root = new THREE.Line(
    buildRootHelix(spec),
    new THREE.LineBasicMaterial({
      color: new THREE.Color(accent).offsetHSL(0, -0.05, -0.25),
      transparent: true,
      opacity: 0.75,
      depthTest: true,
    }),
  );
  root.renderOrder = 147;
  root.raycast = () => null;
  group.add(root);
}
