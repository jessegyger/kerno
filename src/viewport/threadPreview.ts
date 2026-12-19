/**
 * Instant (<5 ms) exact-geometry helical thread mesh for Kerno CAD.
 *
 * Built in TRUE helical coordinates (sweeping the exact trapezoidal tooth
 * cross-section along the helix with separate flat-creased flank/crest/root
 * strips) rather than a coarse rectangular Z-grid. When the host cylinder face
 * is masked in Viewport.tsx, this mesh replaces it seamlessly with:
 * - Real carved 3D valleys & silhouette (exact 45° / 50° / 60° flanks)
 * - Real radial clearance step down/up from the original cylinder radius
 * - Exact 45° lead-in / lead-out chamfers strictly inside [tMin, tMax]
 * - Smooth ~150° radial taper-out runout at closed/shoulder ends (zero cliff)
 * - Unthreaded remainder cylinder segments + watertight transition rings
 */
import * as THREE from 'three';
import { themeColor } from '../ui/theme';
import {
  threadToothGeometry,
  type ThreadHand,
  type ThreadProfile,
  type ThreadSide,
  type ThreadToothGeometry,
} from '../solid/threadPresets';

export interface ThreadPreviewSpec {
  bodyId?: string;
  origin: [number, number, number];
  axis: [number, number, number];
  /** Target crest radius (already includes radial clearance). */
  radius: number;
  /** Original un-cut cylinder face radius (for unthreaded remainder & step rings). */
  faceRadius?: number;
  /** Full axial span of the host cylinder face (so unthreaded remainder stays solid). */
  faceTMin?: number;
  faceTMax?: number;
  /** Active threaded span (strictly inside [faceTMin, faceTMax]). */
  tMin: number;
  tMax: number;
  pitch: number;
  depth: number;
  tooth?: ThreadToothGeometry;
  side: ThreadSide;
  hand: ThreadHand;
  profile: ThreadProfile;
  phaseRef?: number;
  phaseShift?: number;
  chamferStart?: boolean;
  chamferEnd?: boolean;
  /** True when the start/end touches an attached shoulder (bolt head) or partial stop. */
  runoutStart?: boolean;
  runoutEnd?: boolean;
  /** When true (default), extend radial clearance along the unthreaded shank too. */
  shankClearance?: boolean;
  /** Subtle cool-blue tint to distinguish deferred mesh geometry from modeled B-Rep. */
  meshTint?: boolean;
}

/** Super-subtle cool steel-blue tint applied uniformly to mesh-mode geometry (threads, text, extrudes). */
export const MESH_MODE_TINT_HEX = '#5a88b8';
export const MESH_MODE_TINT_STRENGTH = 0.09;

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

function resolvedTooth(spec: ThreadPreviewSpec): ThreadToothGeometry {
  if (spec.tooth) return spec.tooth;
  return {
    ...threadToothGeometry(spec.pitch, spec.profile, 'exact'),
    depth: spec.depth,
  };
}

/** Smoothstep [0..1]. */
function smoothstep(u: number): number {
  const t = Math.max(0, Math.min(1, u));
  return t * t * (3 - 2 * t);
}

/**
 * Compute radial coordinate for a point on the helical tooth profile at `(z, grooveDepthFactor)`
 * with smooth taper-out runout at closed ends and 45° lead-in/lead-out bevels at open ends.
 */
function evalRadius(
  spec: ThreadPreviewSpec,
  tooth: ThreadToothGeometry,
  z: number,
  grooveFrac: number, // 0 = crest, 1 = root
): number {
  const height = spec.tMax - spec.tMin;
  const d = Math.max(0.02, tooth.depth);
  const fMin = spec.faceTMin ?? spec.tMin;
  const fMax = spec.faceTMax ?? spec.tMax;
  const faceR = spec.faceRadius ?? spec.radius;
  const shankR =
    spec.shankClearance !== false
      ? spec.side === 'external'
        ? Math.min(faceR, spec.radius)
        : spec.radius < faceR - 1e-3
          ? Math.max(faceR, spec.radius + d)
          : Math.max(faceR, spec.radius)
      : faceR;

  // Smooth radial taper-out runout ONLY at partial-length stops (not at full-length
  // shoulders/bolt heads, where the B-Rep helix runs cleanly flush to the head with zero conflict).
  let depthScale = 1;
  const runoutDz = Math.min(spec.pitch * 0.45, height * 0.22);
  if (runoutDz > 0.05) {
    if (spec.runoutEnd && fMax > spec.tMax + 1e-3) {
      const dist = spec.tMax - z;
      if (dist < runoutDz) depthScale *= smoothstep(dist / runoutDz);
    }
    if (spec.runoutStart && spec.tMin > fMin + 1e-3) {
      const dist = z - spec.tMin;
      if (dist < runoutDz) depthScale *= smoothstep(dist / runoutDz);
    }
  }

  const groove = d * grooveFrac * depthScale;
  // On a mating internal thread (where crests sit inside faceR), smoothly blend the crest
  // radius back out to shankR during partial-length runout so it meets the unthreaded bore cleanly!
  const baseRadius =
    spec.side === 'internal' && spec.radius < shankR - 1e-3 && depthScale < 1
      ? shankR + (spec.radius - shankR) * depthScale
      : spec.radius;
  let r =
    spec.side === 'external'
      ? Math.max(0.05, baseRadius - groove)
      : baseRadius + groove;

  // 45° lead-in / lead-out bevel strictly inside [tMin, tMax] (exact 1:1 with adapter.ts)
  const chamferH = Math.min(d * 0.9, height * 0.2);
  if (chamferH > 0.12) {
    if (spec.chamferStart) {
      const dz = z - spec.tMin;
      if (dz < chamferH) {
        const bevel = chamferH - dz;
        r =
          spec.side === 'external'
            ? Math.min(r, Math.max(0.05, spec.radius - bevel))
            : Math.min(Math.max(faceR, spec.radius + chamferH), Math.max(r, spec.radius + bevel));
      }
    }
    if (spec.chamferEnd) {
      const dz = spec.tMax - z;
      if (dz < chamferH) {
        const bevel = chamferH - dz;
        r =
          spec.side === 'external'
            ? Math.min(r, Math.max(0.05, spec.radius - bevel))
            : Math.min(Math.max(faceR, spec.radius + chamferH), Math.max(r, spec.radius + bevel));
      }
    }
  }
  return r;
}

/**
 * Build a true helical-coordinate BufferGeometry where every quad strip follows
 * the exact helical crest, upper flank, root, and lower flank with crisp creased
 * normals between strips (zero diagonal staircase aliasing!).
 */
function buildHelicalThreadGeometry(
  spec: ThreadPreviewSpec,
  tooth: ThreadToothGeometry,
): { solidGeo: THREE.BufferGeometry; edgeGeo: THREE.BufferGeometry } {
  const origin = new THREE.Vector3(...spec.origin);
  const axis = new THREE.Vector3(...spec.axis).normalize();
  const { x, y } = frameFromAxis(axis);
  const p = Math.max(0.2, spec.pitch);
  const height = spec.tMax - spec.tMin;
  const hand = spec.hand === 'left' ? -1 : 1;
  const phaseRef = spec.phaseRef ?? spec.tMin;
  const phaseShift = spec.phaseShift ?? 0;

  // 5 axial breakpoints across 1 full pitch (centered on groove root at s = 0):
  //   [-p/2 .. -wMouth] : lower half of crest flat (grooveFrac = 0)
  //   [-wMouth .. -wRoot]: lower flank (0 -> 1)
  //   [-wRoot .. +wRoot] : root flat (grooveFrac = 1)
  //   [+wRoot .. +wMouth]: upper flank (1 -> 0)
  //   [+wMouth .. +p/2]  : upper half of crest flat (grooveFrac = 0)
  const wMouth = tooth.grooveMouthHalf;
  const wRoot = tooth.grooveRootHalf;
  const segs: { s0: number; g0: number; s1: number; g1: number; isCrestEdge?: boolean }[] = [
    { s0: -p * 0.5, g0: 0, s1: -wMouth, g1: 0 },
    { s0: -wMouth, g0: 0, s1: -wRoot, g1: 1, isCrestEdge: true },
    { s0: -wRoot, g0: 1, s1: wRoot, g1: 1, isCrestEdge: true },
    { s0: wRoot, g0: 1, s1: wMouth, g1: 0, isCrestEdge: true },
    { s0: wMouth, g0: 0, s1: p * 0.5, g1: 0, isCrestEdge: true },
  ];

  const turnsTotal = height / p;
  const stepsPerTurn = 44;
  // Start 1 turn before tMin and end 1 turn after tMax, strictly clamping every vertex Z to [tMin, tMax]
  const startTurn = Math.floor((spec.tMin - phaseRef - phaseShift) / p) - 1;
  const endTurn = Math.ceil((spec.tMax - phaseRef - phaseShift) / p) + 1;
  const totalTurns = Math.min(54, Math.max(2, endTurn - startTurn));
  const steps = Math.max(stepsPerTurn, Math.round(totalTurns * stepsPerTurn));
  const theta0 = startTurn * Math.PI * 2;
  const thetaSpan = totalTurns * Math.PI * 2;

  const positions: number[] = [];
  const indices: number[] = [];
  const edgePositions: number[] = [];

  const ptAt = (theta: number, s: number, g: number): [number, number, number] => {
    const rawZ = phaseRef + phaseShift + (theta / (Math.PI * 2)) * p + s;
    const z = Math.max(spec.tMin, Math.min(spec.tMax, rawZ));
    const r = evalRadius(spec, tooth, z, g);
    const ang = hand * theta;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    return [
      origin.x + axis.x * z + (x.x * cos + y.x * sin) * r,
      origin.y + axis.y * z + (x.y * cos + y.y * sin) * r,
      origin.z + axis.z * z + (x.z * cos + y.z * sin) * r,
    ];
  };

  // Emit each of the 5 helical ribbon strips with its own vertices so crest/flank/root
  // corners have crisp CAD-style hard creases while remaining smooth around the cylinder!
  for (const seg of segs) {
    const baseVert = positions.length / 3;
    for (let i = 0; i <= steps; i += 1) {
      const th = theta0 + (thetaSpan * i) / steps;
      const p0 = ptAt(th, seg.s0, seg.g0);
      const p1 = ptAt(th, seg.s1, seg.g1);
      positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]);

      if (i > 0) {
        const prev = baseVert + (i - 1) * 2;
        const cur = baseVert + i * 2;
        const rawZ0Prev = phaseRef + phaseShift + ((theta0 + (thetaSpan * (i - 1)) / steps) / (Math.PI * 2)) * p;
        const rawZ0Cur = phaseRef + phaseShift + (th / (Math.PI * 2)) * p;
        // Skip completely degenerate quads outside [tMin, tMax]
        const zLo = Math.min(rawZ0Prev + seg.s0, rawZ0Cur + seg.s0);
        const zHi = Math.max(rawZ0Prev + seg.s1, rawZ0Cur + seg.s1);
        if (zHi <= spec.tMin + 1e-6 || zLo >= spec.tMax - 1e-6) continue;

        if (spec.side === 'external') {
          indices.push(prev, cur, prev + 1, prev + 1, cur, cur + 1);
        } else {
          indices.push(prev, prev + 1, cur, prev + 1, cur + 1, cur);
        }

        // Crisp helical edge line along the crest/root break (strictly inside [tMin, tMax])
        if (seg.isCrestEdge) {
          const zPrev = rawZ0Prev + seg.s0;
          const zCur = rawZ0Cur + seg.s0;
          if (zPrev >= spec.tMin + 1e-4 && zPrev <= spec.tMax - 1e-4 && zCur >= spec.tMin + 1e-4 && zCur <= spec.tMax - 1e-4) {
            const pPrev = baseVert + (i - 1) * 2;
            edgePositions.push(
              positions[pPrev * 3],
              positions[pPrev * 3 + 1],
              positions[pPrev * 3 + 2],
              p0[0],
              p0[1],
              p0[2],
            );
          }
        }
      }
    }
  }

  // Add unthreaded cylindrical remainder segments + transition step rings when host cylinder
  // extends beyond [tMin, tMax] (so masking the original cylinder face stays 100% watertight!).
  const faceR = spec.faceRadius ?? spec.radius;
  const fMin = spec.faceTMin ?? spec.tMin;
  const fMax = spec.faceTMax ?? spec.tMax;
  const ringSteps = 48;

  const pushCylinderBand = (zA: number, rA: number, zB: number, rB: number) => {
    const base = positions.length / 3;
    for (let i = 0; i <= ringSteps; i += 1) {
      const ang = (Math.PI * 2 * i) / ringSteps;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      const rx = x.x * cos + y.x * sin;
      const ry = x.y * cos + y.y * sin;
      const rz = x.z * cos + y.z * sin;
      positions.push(
        origin.x + axis.x * zA + rx * rA,
        origin.y + axis.y * zA + ry * rA,
        origin.z + axis.z * zA + rz * rA,
        origin.x + axis.x * zB + rx * rB,
        origin.y + axis.y * zB + ry * rB,
        origin.z + axis.z * zB + rz * rB,
      );
      if (i > 0) {
        const prev = base + (i - 1) * 2;
        const cur = base + i * 2;
        if (spec.side === 'external') {
          indices.push(prev, cur, prev + 1, prev + 1, cur, cur + 1);
        } else {
          indices.push(prev, prev + 1, cur, prev + 1, cur + 1, cur);
        }
      }
    }
  };

  const shankR =
    spec.shankClearance !== false
      ? spec.side === 'external'
        ? Math.min(faceR, spec.radius)
        : spec.radius < faceR - 1e-3
          ? Math.max(faceR, spec.radius + tooth.depth)
          : Math.max(faceR, spec.radius)
      : faceR;

  if (spec.tMin > fMin + 1e-3) {
    if (Math.abs(faceR - shankR) > 1e-3) {
      pushCylinderBand(fMin, shankR, fMin, faceR);
    }
    pushCylinderBand(fMin, shankR, spec.tMin, shankR);
    if (Math.abs(shankR - spec.radius) > 1e-3 && !(spec.side === 'internal' && spec.runoutStart)) {
      pushCylinderBand(spec.tMin, shankR, spec.tMin, spec.radius);
    }
  }
  if (fMax > spec.tMax + 1e-3) {
    if (Math.abs(shankR - spec.radius) > 1e-3 && !(spec.side === 'internal' && spec.runoutEnd)) {
      pushCylinderBand(spec.tMax, spec.radius, spec.tMax, shankR);
    }
    pushCylinderBand(spec.tMax, shankR, fMax, shankR);
    if (Math.abs(faceR - shankR) > 1e-3) {
      pushCylinderBand(fMax, faceR, fMax, shankR);
    }
  }

  // Close small step ring at tMin/tMax if clearance shaved the diameter against a cap/shoulder,
  // and emit exact flat end cap discs for open external tips (since Viewport masks the oversized old cap).
  const pushCapDisc = (zCap: number, rCap: number, flipNormal: boolean) => {
    if (!(rCap > 0.05)) return;
    const centerIdx = positions.length / 3;
    positions.push(origin.x + axis.x * zCap, origin.y + axis.y * zCap, origin.z + axis.z * zCap);
    const ringBase = positions.length / 3;
    for (let i = 0; i <= ringSteps; i += 1) {
      const ang = (Math.PI * 2 * i) / ringSteps;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      const px = origin.x + axis.x * zCap + (x.x * cos + y.x * sin) * rCap;
      const py = origin.y + axis.y * zCap + (x.y * cos + y.y * sin) * rCap;
      const pz = origin.z + axis.z * zCap + (x.z * cos + y.z * sin) * rCap;
      positions.push(px, py, pz);
      if (i > 0) {
        if (flipNormal) {
          indices.push(centerIdx, ringBase + i, ringBase + i - 1);
        } else {
          indices.push(centerIdx, ringBase + i - 1, ringBase + i);
        }
        // Rim edge line on the exact chamfered/shaved tip cap
        edgePositions.push(
          positions[(ringBase + i - 1) * 3],
          positions[(ringBase + i - 1) * 3 + 1],
          positions[(ringBase + i - 1) * 3 + 2],
          px,
          py,
          pz,
        );
      }
    }
  };

  if (spec.side === 'external') {
    const chamferH = Math.min(tooth.depth * 0.9, height * 0.2);
    const rRoot = Math.max(0.05, spec.radius - tooth.depth);
    if (spec.tMin <= fMin + 1e-3) {
      if (!spec.runoutStart) {
        const rTip = spec.chamferStart && chamferH > 0.12 ? Math.max(0.05, spec.radius - chamferH) : spec.radius;
        pushCapDisc(spec.tMin, rTip, true);
      } else {
        // Tuck the shoulder seal 0.002 mm inside the bolt head and overlap faceR by +0.04 mm
        // so there is zero polygonal hairline crack and zero z-fighting against the flat head face.
        pushCylinderBand(spec.tMin - 0.002, rRoot, spec.tMin - 0.002, faceR + 0.04);
      }
    }
    if (spec.tMax >= fMax - 1e-3) {
      if (!spec.runoutEnd) {
        const rTip = spec.chamferEnd && chamferH > 0.12 ? Math.max(0.05, spec.radius - chamferH) : spec.radius;
        pushCapDisc(spec.tMax, rTip, false);
      } else {
        // Tuck the shoulder seal 0.002 mm inside the bolt head and overlap faceR by +0.04 mm
        // so there is zero polygonal hairline crack and zero z-fighting against the flat head face.
        pushCylinderBand(spec.tMax + 0.002, faceR + 0.04, spec.tMax + 0.002, rRoot);
      }
    }
  } else if (Math.abs(faceR - spec.radius) > 1e-3) {
    const chamferH = Math.min(tooth.depth * 0.9, height * 0.2);
    if (spec.tMin <= fMin + 1e-3) {
      const rMouth =
        spec.chamferStart && chamferH > 0.12
          ? Math.min(Math.max(faceR, spec.radius + chamferH), spec.radius + chamferH)
          : spec.radius;
      if (Math.abs(faceR - rMouth) > 1e-3) {
        pushCylinderBand(spec.tMin, rMouth, spec.tMin, faceR);
      }
    }
    if (spec.tMax >= fMax - 1e-3) {
      const rMouth =
        spec.chamferEnd && chamferH > 0.12
          ? Math.min(Math.max(faceR, spec.radius + chamferH), spec.radius + chamferH)
          : spec.radius;
      if (Math.abs(faceR - rMouth) > 1e-3) {
        pushCylinderBand(spec.tMax, faceR, spec.tMax, rMouth);
      }
    }
  }

  const solidGeo = new THREE.BufferGeometry();
  solidGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  solidGeo.setIndex(indices);
  solidGeo.computeVertexNormals();

  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3));
  void turnsTotal;
  return { solidGeo, edgeGeo };
}

function addSingleThreadPreview(group: THREE.Group, spec: ThreadPreviewSpec): void {
  if (!(spec.radius > 0) || !(spec.tMax > spec.tMin + 1e-4) || !(spec.pitch > 0)) return;
  const tooth = resolvedTooth(spec);
  const accent = themeColor('solid-edge') || '#e8e2d6';
  const face = themeColor('solid-face') || '#968e82';

  const { solidGeo, edgeGeo } = buildHelicalThreadGeometry(spec, tooth);

  // Exact same PBR material as Viewport.tsx solid meshes, with a super-subtle cool-blue tint
  // when in deferred mesh mode so mesh geometry is quietly distinguishable from modeled B-Rep.
  const solidColor = new THREE.Color(face);
  if (spec.meshTint) {
    solidColor.lerp(new THREE.Color(MESH_MODE_TINT_HEX), MESH_MODE_TINT_STRENGTH);
  }
  const solidMat = new THREE.MeshStandardMaterial({
    color: solidColor,
    roughness: 0.34,
    metalness: 0.12,
    envMapIntensity: 0.22,
    flatShading: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    depthWrite: true,
    transparent: false,
  });
  const solid = new THREE.Mesh(solidGeo, solidMat);
  solid.frustumCulled = false;
  solid.renderOrder = 2;
  solid.raycast = () => null;
  solid.userData = {
    threadPreviewSolid: true,
    bodyId: spec.bodyId ?? '',
  };
  group.add(solid);

  if (edgeGeo.getAttribute('position').count > 0) {
    const edges = new THREE.LineSegments(
      edgeGeo,
      new THREE.LineBasicMaterial({
        color: new THREE.Color(accent),
        transparent: true,
        opacity: 0.72,
        depthTest: true,
        depthWrite: false,
      }),
    );
    edges.frustumCulled = false;
    edges.renderOrder = 3;
    edges.raycast = () => null;
    group.add(edges);
  }
}

export function syncThreadPreview(
  group: THREE.Group,
  spec: ThreadPreviewSpec | ThreadPreviewSpec[] | null,
): void {
  clearGroup(group);
  if (!spec) return;
  const list = Array.isArray(spec) ? spec : [spec];
  for (const item of list) {
    addSingleThreadPreview(group, item);
  }
}
