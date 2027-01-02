/**
 * Fast pure-JS Three.js mesh preview builder for Loft (`solid.loft` / built-in `loft` plugin).
 *
 * Runs on the main thread in < 1 ms so dragging the 3D twist ring gizmo, toggling Ruled / Closed /
 * Start / End / Operation, or picking profiles updates at 60 fps without waiting on WASM B-Rep.
 * On commit (OK), the real WASM kernel builds the exact NURBS solid.
 */
import * as THREE from 'three';
import type { DocumentModel } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import { angleDeg, type ExpressionInput } from '../core/expressions/parameters';
import type { PluginProfileValue, PluginVec3 } from '../plugins/types';
import { resolveSweepProfileFrame } from '../solid/sweep';

type Vec3 = [number, number, number];

const RING_SAMPLES = 64;
const SMOOTH_SUBDIVS = 12;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};

function rotateAboutAxis(p: Vec3, center: Vec3, axis: Vec3, rad: number): Vec3 {
  if (Math.abs(rad) < 1e-9) return p;
  const v = sub(p, center);
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const k = cross(axis, v);
  const d = dot(axis, v);
  return [
    center[0] + v[0] * c + k[0] * s + axis[0] * d * (1 - c),
    center[1] + v[1] * c + k[1] * s + axis[1] * d * (1 - c),
    center[2] + v[2] * c + k[2] * s + axis[2] * d * (1 - c),
  ];
}

function polygonArea2D(uv: readonly [number, number][]): number {
  let a = 0;
  for (let i = 0; i < uv.length; i += 1) {
    const p = uv[i]!;
    const q = uv[(i + 1) % uv.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function resampleClosedLoop(pts: readonly Vec3[], count: number): Vec3[] {
  const n = pts.length;
  if (n === 0) return [];
  const cum: number[] = [0];
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    total += len(sub(pts[(i + 1) % n]!, pts[i]!));
    cum.push(total);
  }
  if (total < 1e-9) return Array.from({ length: count }, () => pts[0]!);
  const out: Vec3[] = [];
  let seg = 0;
  for (let k = 0; k < count; k += 1) {
    const target = (k / count) * total;
    while (seg + 1 < n && cum[seg + 1]! < target) seg += 1;
    const segStart = cum[seg]!;
    const segLen = cum[seg + 1]! - segStart;
    const t = segLen > 1e-12 ? Math.max(0, Math.min(1, (target - segStart) / segLen)) : 0;
    const a = pts[seg]!;
    const b = pts[(seg + 1) % n]!;
    out.push([
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ]);
  }
  return out;
}

function bestRingShift(prevRing: readonly Vec3[], currRing: readonly Vec3[]): number {
  const n = currRing.length;
  let bestShift = 0;
  let bestCost = Infinity;
  for (let shift = 0; shift < n; shift += 1) {
    let cost = 0;
    for (let k = 0; k < n; k += 1) {
      const a = prevRing[k]!;
      const b = currRing[(k + shift) % n]!;
      const dx = a[0] - b[0];
      const dy = a[1] - b[1];
      const dz = a[2] - b[2];
      cost += dx * dx + dy * dy + dz * dz;
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestShift = shift;
    }
  }
  return bestShift;
}

function travelDir(centers: readonly Vec3[], index: number, closed: boolean): Vec3 | null {
  const n = centers.length;
  if (n < 2) return null;
  let from: Vec3;
  let to: Vec3;
  if (closed) {
    from = centers[(index - 1 + n) % n]!;
    to = centers[(index + 1) % n]!;
  } else if (index === 0) {
    from = centers[0]!;
    to = centers[1]!;
  } else if (index === n - 1) {
    from = centers[n - 2]!;
    to = centers[n - 1]!;
  } else {
    from = centers[index - 1]!;
    to = centers[index + 1]!;
  }
  const d = sub(to, from);
  return len(d) > 1e-9 ? unit(d) : null;
}

function parseTwistDeg(raw: string | undefined, ctx: EvalContext): number {
  if (!raw || !raw.trim()) return 0;
  try {
    return angleDeg(raw as ExpressionInput, ctx);
  } catch {
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
}

/**
 * Build a smooth or ruled Three.js preview BufferGeometry for Loft.
 * Returns `null` if any section cannot be represented cleanly in fast JS (e.g. holes,
 * tangent-face continuity, or missing UV outline) so the caller can fall back to the kernel.
 */
export function buildLoftPreviewGeometry(
  sections: readonly PluginProfileValue[],
  options:
    | {
        start?: 'free' | 'direction' | 'tangent';
        end?: 'free' | 'direction' | 'tangent';
        closed?: boolean;
        transition?: 'smooth' | 'ruled';
      }
    | undefined,
  doc: DocumentModel,
  ctx: EvalContext,
): THREE.BufferGeometry | null {
  if (sections.length < 2) return null;
  if (options?.start === 'tangent' || options?.end === 'tangent') return null;

  const closed = Boolean(options?.closed) && sections.length >= 3;
  const ruled = options?.transition === 'ruled';

  const rawSections: {
    pts3D: Vec3[];
    center: Vec3;
    normal: Vec3;
    x: Vec3;
    y: Vec3;
    twistDeg: number;
  }[] = [];

  for (const sec of sections) {
    if (Array.isArray(sec.holes) && sec.holes.length > 0) return null;
    if (!Array.isArray(sec.uv) || sec.uv.length < 3) return null;
    // Detect dummy placeholder 3-pt face UV from legacy edit hydration
    if (
      sec.kind === 'face' &&
      sec.uv.length === 3 &&
      sec.uv[0]?.[0] === 0 &&
      sec.uv[0]?.[1] === 0 &&
      sec.uv[1]?.[0] === 1 &&
      sec.uv[1]?.[1] === 0 &&
      sec.uv[2]?.[0] === 1 &&
      sec.uv[2]?.[1] === 1
    ) {
      return null;
    }
    const frame = resolveSweepProfileFrame(doc, sec);
    if (!frame) return null;

    // Ensure CCW in local frame so normal points along frame.normal
    const area = polygonArea2D(sec.uv);
    if (Math.abs(area) < 1e-8) return null;
    const uvOrdered = area < 0 ? [...sec.uv].reverse() : sec.uv;

    const pts3D: Vec3[] = uvOrdered.map(([u, v]) => [
      frame.origin[0] + frame.x[0] * u + frame.y[0] * v,
      frame.origin[1] + frame.x[1] * u + frame.y[1] * v,
      frame.origin[2] + frame.x[2] * u + frame.y[2] * v,
    ]);
    let cx = 0, cy = 0, cz = 0;
    for (const p of pts3D) {
      cx += p[0];
      cy += p[1];
      cz += p[2];
    }
    const center: Vec3 = [cx / pts3D.length, cy / pts3D.length, cz / pts3D.length];
    rawSections.push({
      pts3D,
      center,
      normal: unit(frame.normal as PluginVec3),
      x: unit(frame.x as PluginVec3),
      y: unit(frame.y as PluginVec3),
      twistDeg: parseTwistDeg(sec.twist, ctx),
    });
  }

  // Orient every section along loft travel direction
  const centers = rawSections.map((s) => s.center);
  const oriented = rawSections.map((sec, idx) => {
    const travel = travelDir(centers, idx, closed);
    if (!travel || dot(sec.normal, travel) >= 0) return sec;
    return {
      ...sec,
      pts3D: [...sec.pts3D].reverse(),
      normal: [-sec.normal[0], -sec.normal[1], -sec.normal[2]] as Vec3,
    };
  });

  // If every section is a polygon with the exact same corner count and zero twist
  // (e.g. rectangle -> rectangle, hexagon -> hexagon), match corners 1-to-1 by edge index
  // so corners connect cleanly to corners even when aspect ratios differ.
  // When any section has non-zero twist, resample uniformly by arc length and slide the
  // seam correspondence around each FIXED profile perimeter (matching src/kernel/loft.ts —
  // never rotating the profile geometry itself off its sketch/face!).
  const firstN = oriented[0]!.pts3D.length;
  const anyTwist = oriented.some((s) => Math.abs(s.twistDeg) > 1e-6);
  const sameVertexCount =
    !anyTwist &&
    firstN >= 3 &&
    firstN <= 16 &&
    oriented.every((s) => s.pts3D.length === firstN);

  const bestDirShift = (
    ring: readonly Vec3[],
    center: Vec3,
    targetDirs: readonly Vec3[],
  ): number => {
    const n = ring.length;
    const ringDirs = ring.map((p) => {
      const d = sub(p, center);
      return len(d) > 1e-9 ? unit(d) : ([1, 0, 0] as Vec3);
    });
    let bestShift = 0;
    let bestScore = -Infinity;
    for (let shift = 0; shift < n; shift += 1) {
      let score = 0;
      for (let k = 0; k < n; k += 1) {
        score += dot(ringDirs[(k + shift) % n]!, targetDirs[k]!);
      }
      if (score > bestScore) {
        bestScore = score;
        bestShift = shift;
      }
    }
    return bestShift;
  };

  const alignedRings: Vec3[][] = [];
  const baseRings: Vec3[][] = [];
  if (sameVertexCount) {
    const perEdge = Math.max(1, Math.round(RING_SAMPLES / firstN));
    const sampleByCorners = (verts: readonly Vec3[]): Vec3[] => {
      const out: Vec3[] = [];
      for (let e = 0; e < verts.length; e += 1) {
        const a = verts[e]!;
        const b = verts[(e + 1) % verts.length]!;
        for (let s = 0; s < perEdge; s += 1) {
          const t = s / perEdge;
          out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
        }
      }
      return out;
    };
    let prevVerts = oriented[0]!.pts3D;
    for (let i = 0; i < oriented.length; i += 1) {
      const sec = oriented[i]!;
      let verts = sec.pts3D;
      if (i > 0) {
        const shift = bestRingShift(prevVerts, verts);
        if (shift !== 0) {
          verts = [...verts.slice(shift), ...verts.slice(0, shift)];
        }
      }
      prevVerts = verts;
      const ring = sampleByCorners(verts);
      baseRings.push(ring);
      alignedRings.push(ring);
    }
  } else {
    // Arc-length parameterization with merged exact corner fractions (matching src/kernel/loft.ts):
    // guarantees every polygon corner of every section lands on an exact vertex with 0 clipping.
    const buildArcInfo = (pts: readonly Vec3[]) => {
      const m = pts.length;
      const cum: number[] = [0];
      let total = 0;
      for (let i = 0; i < m; i += 1) {
        total += len(sub(pts[(i + 1) % m]!, pts[i]!));
        cum.push(total);
      }
      const totalSafe = total > 1e-9 ? total : 1;
      const fracs = cum.slice(0, m).map((d) => d / totalSafe);
      const evalAt = (uRaw: number): Vec3 => {
        const u = ((uRaw % 1) + 1) % 1;
        const target = u * totalSafe;
        let lo = 0;
        let hi = m - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (cum[mid]! <= target) lo = mid;
          else hi = mid - 1;
        }
        const segLen = cum[lo + 1]! - cum[lo]!;
        const t = segLen > 1e-12 ? (target - cum[lo]!) / segLen : 0;
        const a = pts[lo]!;
        const b = pts[(lo + 1) % m]!;
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      };
      return { fracs, evalAt };
    };

    const arcInfos = oriented.map((sec) => buildArcInfo(sec.pts3D));
    const refRing0 = resampleClosedLoop(oriented[0]!.pts3D, RING_SAMPLES);
    const refCenter0 = oriented[0]!.center;
    const refDirs0 = refRing0.map((p) => {
      const d = sub(p, refCenter0);
      return len(d) > 1e-9 ? unit(d) : ([1, 0, 0] as Vec3);
    });

    const s0Offsets: number[] = [];
    for (let i = 0; i < oriented.length; i += 1) {
      const sec = oriented[i]!;
      const uniformRing = i === 0 ? refRing0 : resampleClosedLoop(sec.pts3D, RING_SAMPLES);
      const twistRad = (sec.twistDeg * Math.PI) / 180;
      const flatRefDirs = refDirs0.map((d) => {
        const proj = sub(d, scale(sec.normal, dot(d, sec.normal)));
        return len(proj) > 1e-9 ? unit(proj) : d;
      });
      const wantDirs =
        Math.abs(twistRad) > 1e-6
          ? flatRefDirs.map((d) => rotateAboutAxis(d, [0, 0, 0], sec.normal, twistRad))
          : flatRefDirs;
      const shift =
        i === 0 && Math.abs(twistRad) <= 1e-6
          ? 0
          : bestDirShift(uniformRing, sec.center, wantDirs);
      s0Offsets.push(shift / RING_SAMPLES);
    }

    // Merge uniform grid + exact corner fractions from all sections
    const rawU: number[] = [];
    for (let k = 0; k < RING_SAMPLES; k += 1) rawU.push(k / RING_SAMPLES);
    for (let i = 0; i < oriented.length; i += 1) {
      if (oriented[i]!.pts3D.length <= 24) {
        const s0 = s0Offsets[i]!;
        for (const f of arcInfos[i]!.fracs) {
          rawU.push(((f - s0) % 1 + 1) % 1);
        }
      }
    }
    rawU.sort((a, b) => a - b);
    const mergedU: number[] = [];
    for (const u of rawU) {
      if (mergedU.length === 0 || (u - mergedU[mergedU.length - 1]! > 1e-4 && 1 - u > 1e-4)) {
        mergedU.push(u);
      }
    }

    for (let i = 0; i < oriented.length; i += 1) {
      const s0 = s0Offsets[i]!;
      const info = arcInfos[i]!;
      const ring = mergedU.map((u) => info.evalAt(u + s0));
      baseRings.push(ring);
      alignedRings.push(ring);
    }
  }

  const ringLen = alignedRings[0]!.length;
  const numSections = alignedRings.length;
  const spanCount = closed ? numSections : numSections - 1;
  const subdivs = ruled ? 1 : SMOOTH_SUBDIVS;

  // Build interpolated rings along the loft
  const rings: Vec3[][] = [];
  if (ruled) {
    for (let s = 0; s < numSections; s += 1) rings.push(alignedRings[s]!);
    if (closed) rings.push(alignedRings[0]!);
  } else {
    // Compute per-section per-vertex tangents (Catmull-Rom, honoring Direction end condition)
    const tangents: Vec3[][] = [];
    for (let s = 0; s < numSections; s += 1) {
      const secTangents: Vec3[] = [];
      const curRing = alignedRings[s]!;
      const prevIdx = closed ? (s - 1 + numSections) % numSections : Math.max(0, s - 1);
      const nextIdx = closed ? (s + 1) % numSections : Math.min(numSections - 1, s + 1);
      const isStartDir = !closed && s === 0 && options?.start === 'direction';
      const isEndDir = !closed && s === numSections - 1 && options?.end === 'direction';
      const spanDist =
        s === 0
          ? len(sub(centers[1]!, centers[0]!))
          : s === numSections - 1
            ? len(sub(centers[numSections - 1]!, centers[numSections - 2]!))
            : len(sub(centers[nextIdx]!, centers[prevIdx]!)) * 0.5;
      const dirMag = Math.max(1, spanDist * 0.75);
      for (let k = 0; k < ringLen; k += 1) {
        if (isStartDir) {
          secTangents.push(scale(oriented[0]!.normal, dirMag));
        } else if (isEndDir) {
          secTangents.push(scale(oriented[numSections - 1]!.normal, dirMag));
        } else if (!closed && s === 0) {
          secTangents.push(sub(alignedRings[1]![k]!, curRing[k]!));
        } else if (!closed && s === numSections - 1) {
          secTangents.push(sub(curRing[k]!, alignedRings[numSections - 2]![k]!));
        } else {
          secTangents.push(scale(sub(alignedRings[nextIdx]![k]!, alignedRings[prevIdx]![k]!), 0.5));
        }
      }
      tangents.push(secTangents);
    }

    for (let s = 0; s < spanCount; s += 1) {
      const sNext = (s + 1) % numSections;
      const r0 = alignedRings[s]!;
      const r1 = alignedRings[sNext]!;
      const m0 = tangents[s]!;
      const m1 = tangents[sNext]!;
      const steps = s === spanCount - 1 ? subdivs : subdivs;
      for (let j = 0; j < steps; j += 1) {
        const t = j / subdivs;
        const t2 = t * t;
        const t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1;
        const h10 = t3 - 2 * t2 + t;
        const h01 = -2 * t3 + 3 * t2;
        const h11 = t3 - t2;
        const ring: Vec3[] = [];
        for (let k = 0; k < ringLen; k += 1) {
          const p = add(
            add(scale(r0[k]!, h00), scale(m0[k]!, h10)),
            add(scale(r1[k]!, h01), scale(m1[k]!, h11)),
          );
          ring.push(p);
        }
        rings.push(ring);
      }
    }
    rings.push(closed ? alignedRings[0]! : alignedRings[numSections - 1]!);
  }

  // Detect sharp corner columns around the ring (turn > ~30° on either end ring) so
  // polygon corners get crisp split normals while circles/splines stay smoothly shaded.
  const isCrease = new Array<boolean>(ringLen).fill(false);
  const checkRingCreases = (ring: readonly Vec3[]) => {
    for (let k = 0; k < ringLen; k += 1) {
      if (isCrease[k]) continue;
      const prev = ring[(k - 1 + ringLen) % ringLen]!;
      const curr = ring[k]!;
      const next = ring[(k + 1) % ringLen]!;
      const d1 = sub(curr, prev);
      const d2 = sub(next, curr);
      const l1 = len(d1);
      const l2 = len(d2);
      if (l1 > 1e-6 && l2 > 1e-6) {
        const cosAngle = dot(d1, d2) / (l1 * l2);
        if (cosAngle < 0.866) isCrease[k] = true; // > 30° turn
      }
    }
  };
  checkRingCreases(rings[0]!);
  checkRingCreases(rings[rings.length - 1]!);

  // Assemble indexed BufferGeometry: shared vertices across smooth columns, split vertices at sharp creases
  const positions: number[] = [];
  const indices: number[] = [];
  const totalRings = rings.length;
  const inIdx: number[][] = [];
  const outIdx: number[][] = [];

  for (let r = 0; r < totalRings; r += 1) {
    const ring = rings[r]!;
    const rowIn = new Array<number>(ringLen);
    const rowOut = new Array<number>(ringLen);
    for (let k = 0; k < ringLen; k += 1) {
      const p = ring[k]!;
      const idxA = positions.length / 3;
      positions.push(p[0], p[1], p[2]);
      rowIn[k] = idxA;
      if (isCrease[k]) {
        const idxB = positions.length / 3;
        positions.push(p[0], p[1], p[2]);
        rowOut[k] = idxB;
      } else {
        rowOut[k] = idxA;
      }
    }
    inIdx.push(rowIn);
    outIdx.push(rowOut);
  }

  for (let r = 0; r < totalRings - 1; r += 1) {
    const rowAOut = outIdx[r]!;
    const rowAIn = inIdx[r]!;
    const rowBOut = outIdx[r + 1]!;
    const rowBIn = inIdx[r + 1]!;
    for (let k = 0; k < ringLen; k += 1) {
      const kn = (k + 1) % ringLen;
      const a0 = rowAOut[k]!;
      const a1 = rowAIn[kn]!;
      const b0 = rowBOut[k]!;
      const b1 = rowBIn[kn]!;
      indices.push(a0, a1, b1);
      indices.push(a0, b1, b0);
    }
  }

  // Start & End caps (flat-shaded separate vertices so cap edges stay crisp)
  if (!closed) {
    const addCap = (ring: readonly Vec3[], sec: (typeof oriented)[number], flip: boolean) => {
      const baseIdx = positions.length / 3;
      const contour2D: THREE.Vector2[] = [];
      for (const p of ring) {
        positions.push(p[0], p[1], p[2]);
        const d = sub(p, sec.center);
        contour2D.push(new THREE.Vector2(dot(d, sec.x), dot(d, sec.y)));
      }
      const tris = THREE.ShapeUtils.triangulateShape(contour2D, []);
      for (const [i0, i1, i2] of tris) {
        if (flip) {
          indices.push(baseIdx + i0!, baseIdx + i2!, baseIdx + i1!);
        } else {
          indices.push(baseIdx + i0!, baseIdx + i1!, baseIdx + i2!);
        }
      }
    };
    addCap(rings[0]!, oriented[0]!, true);
    addCap(rings[totalRings - 1]!, oriented[numSections - 1]!, false);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Attach exact CAD edge lines (end-cap outlines + corner crease rails) so the preview
  // never shows noisy EdgesGeometry diagonal streaks across curved or twisted loft faces.
  const customEdges: number[] = [];
  const pushRingLoop = (ring: readonly Vec3[]) => {
    for (let k = 0; k < ring.length; k += 1) {
      const a = ring[k]!;
      const b = ring[(k + 1) % ring.length]!;
      customEdges.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
  };
  if (!closed) {
    pushRingLoop(rings[0]!);
    pushRingLoop(rings[totalRings - 1]!);
  }
  for (let k = 0; k < ringLen; k += 1) {
    if (!isCrease[k]) continue;
    for (let r = 0; r < totalRings - 1; r += 1) {
      const a = rings[r]![k]!;
      const b = rings[r + 1]![k]!;
      customEdges.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
  }
  geo.userData.customEdgePositions = customEdges;

  return geo;
}
