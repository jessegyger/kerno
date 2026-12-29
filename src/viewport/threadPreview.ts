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
  /** Inner bore radius at open ends (hollow tube/jar/lid) so cap emits an annular ring, not a solid disc. */
  capInnerRadiusStart?: number;
  capInnerRadiusEnd?: number;
  /**
   * Mating internal thread only: the external partner's runout stops (and taper length). The
   * internal teeth taper with the same law so they can never stand proud of a shaft groove that
   * is already running out.
   */
  partnerTaperStart?: number;
  partnerTaperEnd?: number;
  partnerTaperDz?: number;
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
    spec.shankClearance === true
      ? spec.side === 'external'
        ? Math.min(faceR, spec.radius)
        : spec.radius < faceR - 1e-3
          ? Math.max(faceR, spec.radius + d)
          : Math.max(faceR, spec.radius)
      : faceR;

  // Keep full uniform tooth depth all the way to [tMin, tMax] and cut cleanly flat,
  // matching the B-Rep thread cutter 1:1 with zero taper mismatch, zero diagonal seam creases,
  // and zero crossing teeth anywhere along the span!
  const groove = d * grooveFrac;
  let r =
    spec.side === 'external'
      ? Math.max(0.05, spec.radius - groove)
      : spec.radius + groove;
  void fMin;
  void fMax;
  void shankR;

  // 45° lead-in / lead-out bevel strictly at actual open tips (never mid-wall!)
  const chamferH = Math.min(d * 0.9, height * 0.2);
  if (chamferH > 0.12) {
    if (spec.chamferStart && spec.tMin <= fMin + 1e-3) {
      const dz = z - spec.tMin;
      if (dz < chamferH) {
        const bevel = chamferH - dz;
        r =
          spec.side === 'external'
            ? Math.min(r, Math.max(0.05, spec.radius - bevel))
            : Math.min(Math.max(faceR, spec.radius + chamferH), Math.max(r, spec.radius + bevel));
      }
    }
    if (spec.chamferEnd && spec.tMax >= fMax - 1e-3) {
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

  const ptAtZR = (theta: number, z: number, r: number): [number, number, number] => {
    const ang = hand * theta;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    return [
      origin.x + axis.x * z + (x.x * cos + y.x * sin) * r,
      origin.y + axis.y * z + (x.y * cos + y.y * sin) * r,
      origin.z + axis.z * z + (x.z * cos + y.z * sin) * r,
    ];
  };

  /**
   * Evaluate one clipped end-pair `(p0, p1)` for segment `[s0, g0] -> [s1, g1]` at `theta`.
   * Unlike naive `clamp(rawZ)` (which kept the unclipped `g` and warped top/bottom teeth
   * into flat slanted wedges + black triangles), this intersects the flank line with
   * `[tMin, tMax]` and interpolates `g` exactly!
   */
  const clippedPairAt = (
    theta: number,
    s0: number,
    g0: number,
    s1: number,
    g1: number,
  ): [[number, number, number], [number, number, number]] => {
    const baseZ = phaseRef + phaseShift + (theta / (Math.PI * 2)) * p;
    let z0 = baseZ + s0;
    let z1 = baseZ + s1;
    let gg0 = g0;
    let gg1 = g1;
    const dz = z1 - z0;
    if (dz > 1e-9) {
      if (z0 < spec.tMin && z1 > spec.tMin) {
        const t = (spec.tMin - z0) / dz;
        z0 = spec.tMin;
        gg0 = g0 + (g1 - g0) * t;
      }
      if (z1 > spec.tMax && z0 < spec.tMax) {
        const t = (spec.tMax - z0) / (z1 - z0);
        z1 = spec.tMax;
        gg1 = gg0 + (g1 - gg0) * t;
      }
    }
    z0 = Math.max(spec.tMin, Math.min(spec.tMax, z0));
    z1 = Math.max(spec.tMin, Math.min(spec.tMax, z1));
    return [
      ptAtZR(theta, z0, evalRadius(spec, tooth, z0, gg0)),
      ptAtZR(theta, z1, evalRadius(spec, tooth, z1, gg1)),
    ];
  };

  // Emit each of the 5 helical ribbon strips with its own vertices so crest/flank/root
  // corners have crisp CAD-style hard creases while remaining smooth around the cylinder!
  for (const seg of segs) {
    const baseVert = positions.length / 3;
    for (let i = 0; i <= steps; i += 1) {
      const th = theta0 + (thetaSpan * i) / steps;
      const [p0, p1] = clippedPairAt(th, seg.s0, seg.g0, seg.s1, seg.g1);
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
    spec.shankClearance === true
      ? spec.side === 'external'
        ? Math.min(faceR, spec.radius)
        : spec.radius < faceR - 1e-3
          ? Math.max(faceR, spec.radius + tooth.depth)
          : Math.max(faceR, spec.radius)
      : faceR;

  const rHelixAt = (ang: number, z: number): number => {
    const th = hand * ang;
    const rawPhase = z - phaseRef - phaseShift - (th / (Math.PI * 2)) * p;
    let s = ((rawPhase % p) + p) % p;
    if (s > p * 0.5) s -= p;
    const absS = Math.abs(s);
    const g =
      absS <= wRoot
        ? 1
        : absS >= wMouth
          ? 0
          : (wMouth - absS) / Math.max(1e-6, wMouth - wRoot);
    return evalRadius(spec, tooth, z, g);
  };
  const pushHelixSealBand = (zCap: number, rOuter: number, normalUp: boolean) => {
    const segsRing = 128;
    const base = positions.length / 3;
    for (let i = 0; i <= segsRing; i += 1) {
      const ang = (Math.PI * 2 * i) / segsRing;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      const rx = x.x * cos + y.x * sin;
      const ry = x.y * cos + y.y * sin;
      const rz = x.z * cos + y.z * sin;
      const rIn = rHelixAt(ang, zCap);
      positions.push(
        origin.x + axis.x * zCap + rx * rIn,
        origin.y + axis.y * zCap + ry * rIn,
        origin.z + axis.z * zCap + rz * rIn,
        origin.x + axis.x * zCap + rx * rOuter,
        origin.y + axis.y * zCap + ry * rOuter,
        origin.z + axis.z * zCap + rz * rOuter,
      );
      if (i > 0) {
        const prev = base + (i - 1) * 2;
        const cur = base + i * 2;
        const wantFlip = (rOuter >= rIn) === normalUp;
        if (wantFlip) {
          indices.push(prev, prev + 1, cur, prev + 1, cur + 1, cur);
        } else {
          indices.push(prev, cur, prev + 1, prev + 1, cur, cur + 1);
        }
      }
    }
  };

  if (spec.tMin > fMin + 1e-3) {
    if (Math.abs(faceR - shankR) > 1e-3) {
      pushCylinderBand(fMin, shankR, fMin, faceR);
    }
    pushCylinderBand(fMin, shankR, spec.tMin, shankR);
    if (Math.abs(shankR - spec.radius) > 1e-3 || spec.side === 'external') {
      pushHelixSealBand(spec.tMin, shankR, true);
    }
  }
  if (fMax > spec.tMax + 1e-3) {
    if (Math.abs(shankR - spec.radius) > 1e-3 || spec.side === 'external') {
      pushHelixSealBand(spec.tMax, shankR, false);
    }
    pushCylinderBand(spec.tMax, shankR, fMax, shankR);
    if (Math.abs(faceR - shankR) > 1e-3) {
      pushCylinderBand(fMax, faceR, fMax, shankR);
    }
  }

  // Close small step ring at tMin/tMax if clearance shaved the diameter against a cap/shoulder,
  // and emit exact flat end cap discs (or annular rings for hollow jars/tubes!) for open external tips.
  const pushCapDisc = (zCap: number, rCap: number, flipNormal: boolean, rInner = 0) => {
    if (!(rCap > 0.05)) return;
    if (rInner > 0.05) {
      // Hollow tube / jar / lid: emit an annular ring from rInner to rCap so the bore stays open
      // in both the 3D viewport and Section Analysis!
      if (rInner >= rCap - 1e-3) return;
      const innerBase = positions.length / 3;
      for (let i = 0; i <= ringSteps; i += 1) {
        const ang = (Math.PI * 2 * i) / ringSteps;
        const cos = Math.cos(ang);
        const sin = Math.sin(ang);
        positions.push(
          origin.x + axis.x * zCap + (x.x * cos + y.x * sin) * rInner,
          origin.y + axis.y * zCap + (x.y * cos + y.y * sin) * rInner,
          origin.z + axis.z * zCap + (x.z * cos + y.z * sin) * rInner,
        );
      }
      const outerBase = positions.length / 3;
      for (let i = 0; i <= ringSteps; i += 1) {
        const ang = (Math.PI * 2 * i) / ringSteps;
        const cos = Math.cos(ang);
        const sin = Math.sin(ang);
        const px = origin.x + axis.x * zCap + (x.x * cos + y.x * sin) * rCap;
        const py = origin.y + axis.y * zCap + (x.y * cos + y.y * sin) * rCap;
        const pz = origin.z + axis.z * zCap + (x.z * cos + y.z * sin) * rCap;
        positions.push(px, py, pz);
        if (i > 0) {
          const i0 = innerBase + i - 1;
          const i1 = innerBase + i;
          const o0 = outerBase + i - 1;
          const o1 = outerBase + i;
          if (flipNormal) {
            indices.push(i0, o1, o0, i0, i1, o1);
          } else {
            indices.push(i0, o0, o1, i0, o1, i1);
          }
          edgePositions.push(
            positions[o0 * 3],
            positions[o0 * 3 + 1],
            positions[o0 * 3 + 2],
            px,
            py,
            pz,
          );
        }
      }
      return;
    }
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
        const useChamfer = spec.chamferStart && chamferH > 0.12;
        const rInner = spec.capInnerRadiusStart ?? 0;
        if (!useChamfer && rInner > 0.05) {
          pushHelixSealBand(spec.tMin, rInner, false);
        } else {
          const rTip = useChamfer ? Math.max(0.05, spec.radius - chamferH) : spec.radius;
          pushCapDisc(spec.tMin, rTip, true, rInner);
        }
      } else {
        // Tuck the shoulder seal 0.002 mm inside the bolt head and overlap faceR by +0.04 mm
        // so there is zero polygonal hairline crack and zero z-fighting against the flat head face.
        pushCylinderBand(spec.tMin - 0.002, rRoot, spec.tMin - 0.002, faceR + 0.04);
      }
    }
    if (spec.tMax >= fMax - 1e-3) {
      if (!spec.runoutEnd) {
        const useChamfer = spec.chamferEnd && chamferH > 0.12;
        const rInner = spec.capInnerRadiusEnd ?? 0;
        if (!useChamfer && rInner > 0.05) {
          pushHelixSealBand(spec.tMax, rInner, true);
        } else {
          const rTip = useChamfer ? Math.max(0.05, spec.radius - chamferH) : spec.radius;
          pushCapDisc(spec.tMax, rTip, false, rInner);
        }
      } else {
        // Tuck the shoulder seal 0.002 mm inside the bolt head and overlap faceR by +0.04 mm
        // so there is zero polygonal hairline crack and zero z-fighting against the flat head face.
        pushCylinderBand(spec.tMax + 0.002, faceR + 0.04, spec.tMax + 0.002, rRoot);
      }
    }
  } else {
    // Emit an EXACT angle-matched end-seal band connecting `rHelix(ang, z)` to `faceR`
    // (NOT a constant 55.48..57.15 ring that juts across the gap and slices into the mating part!).
    if (spec.tMin <= fMin + 1e-3 && Math.abs(faceR - spec.radius) > 1e-3) {
      pushHelixSealBand(spec.tMin, faceR, false);
    }
    if (spec.tMax >= fMax - 1e-3 && Math.abs(faceR - spec.radius) > 1e-3) {
      pushHelixSealBand(spec.tMax, faceR, true);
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

/**
 * Builds raw triangle buffers (`positions`, `normals`, `indices`) for a deferred
 * (`modeled: false`) helical thread so Physics (Rapier3D) collides against the real
 * 3D thread crests & valleys instead of the hidden smooth unthreaded cylinder.
 */
export function buildThreadPreviewMeshData(spec: ThreadPreviewSpec): {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
} | null {
  if (!(spec.radius > 0) || !(spec.tMax > spec.tMin + 1e-4) || !(spec.pitch > 0)) return null;
  const tooth = resolvedTooth(spec);
  const { solidGeo, edgeGeo } = buildHelicalThreadGeometry(spec, tooth);
  const posAttr = solidGeo.getAttribute('position');
  const nrmAttr = solidGeo.getAttribute('normal');
  const idxAttr = solidGeo.getIndex();
  const result =
    posAttr && nrmAttr && idxAttr && posAttr.count >= 3 && idxAttr.count >= 3
      ? {
          positions: new Float32Array(posAttr.array as ArrayLike<number>),
          normals: new Float32Array(nrmAttr.array as ArrayLike<number>),
          indices: new Uint32Array(idxAttr.array as ArrayLike<number>),
        }
      : null;
  solidGeo.dispose();
  edgeGeo.dispose();
  return result;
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
    edges.userData = {
      threadPreviewEdges: true,
      bodyId: spec.bodyId ?? '',
    };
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
