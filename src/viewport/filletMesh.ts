import * as THREE from 'three';
import { drawnModelEdge, type TessellatedEdgeWire, type TessellatedFaceMesh, type TessellatedSolid } from '../kernel/adapter';
import type { FilletEdgeRef } from '../solid/fillet';
import {
  adjacentEdgeFaces,
  edgeConvexity,
  faceDistSqToPoint,
  faceNormalNear,
  polylineMidpointAndTangent,
} from '../solid/filletGizmo';

const FILLET_ARC_SEGMENTS = 20;
const MAX_SHADER_FILLET_SEGS = 512;

export interface FilletConvexSegment {
  kind?: 'fillet' | 'chamfer';
  bodyId: string;
  edgeKey: string;
  p0: THREE.Vector3;
  p1: THREE.Vector3;
  c0: THREE.Vector3;
  c1: THREE.Vector3;
  nA: THREE.Vector3;
  nB: THREE.Vector3;
  m0: THREE.Vector3;
  m1: THREE.Vector3;
  radius: number;
  dA?: number;
  dB?: number;
}

export interface FilletPreviewBuild {
  geometry: THREE.BufferGeometry;
  convexSegments: FilletConvexSegment[];
  linePositions: Float32Array;
  hiddenEdges: Map<string, Set<string>>;
}

interface FilletMaskUniforms {
  uFilletSegCount: { value: number };
  uFilletTexHeight: { value: number };
  uFilletMin: { value: THREE.Vector3 };
  uFilletMax: { value: THREE.Vector3 };
  uFilletTex: { value: THREE.DataTexture };
}

function emptyMaskTexture(): THREE.DataTexture {
  const data = new Float32Array(8 * 4);
  const tex = new THREE.DataTexture(data, 8, 1, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

const maskUniforms: FilletMaskUniforms = {
  uFilletSegCount: { value: 0 },
  uFilletTexHeight: { value: 1 },
  uFilletMin: { value: new THREE.Vector3() },
  uFilletMax: { value: new THREE.Vector3() },
  uFilletTex: { value: emptyMaskTexture() },
};

let activeMaskTexture: THREE.DataTexture | null = null;

export function clearFilletMask() {
  maskUniforms.uFilletSegCount.value = 0;
}

export function showFilletMask(segments: FilletConvexSegment[]) {
  if (segments.length === 0) {
    clearFilletMask();
    return;
  }
  const count = Math.min(segments.length, MAX_SHADER_FILLET_SEGS);
  const data = new Float32Array(count * 8 * 4);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const expand = (p: THREE.Vector3, pad: number) => {
    if (p.x - pad < minX) minX = p.x - pad;
    if (p.y - pad < minY) minY = p.y - pad;
    if (p.z - pad < minZ) minZ = p.z - pad;
    if (p.x + pad > maxX) maxX = p.x + pad;
    if (p.y + pad > maxY) maxY = p.y + pad;
    if (p.z + pad > maxZ) maxZ = p.z + pad;
  };

  for (let i = 0; i < count; i += 1) {
    const seg = segments[i];
    const isChamfer = seg.kind === 'chamfer';
    const dA = seg.dA ?? seg.radius;
    const dB = seg.dB ?? seg.radius;
    const maxExtent = isChamfer ? Math.max(dA, dB) : seg.radius;
    const row = i * 8 * 4;
    // texel 0: p0.xyz, radius / maxExtent
    data[row + 0] = seg.p0.x;
    data[row + 1] = seg.p0.y;
    data[row + 2] = seg.p0.z;
    data[row + 3] = maxExtent;
    // texel 1: p1.xyz, mode (0 = fillet, 1 = chamfer)
    data[row + 4] = seg.p1.x;
    data[row + 5] = seg.p1.y;
    data[row + 6] = seg.p1.z;
    data[row + 7] = isChamfer ? 1.0 : 0.0;
    // texel 2: c0.xyz (fillet) OR (dA, dB, 0) (chamfer)
    data[row + 8] = isChamfer ? dA : seg.c0.x;
    data[row + 9] = isChamfer ? dB : seg.c0.y;
    data[row + 10] = isChamfer ? 0 : seg.c0.z;
    data[row + 11] = 0;
    // texel 3: c1.xyz
    data[row + 12] = seg.c1.x;
    data[row + 13] = seg.c1.y;
    data[row + 14] = seg.c1.z;
    data[row + 15] = 0;
    // texel 4: nA.xyz
    data[row + 16] = seg.nA.x;
    data[row + 17] = seg.nA.y;
    data[row + 18] = seg.nA.z;
    data[row + 19] = 0;
    // texel 5: nB.xyz
    data[row + 20] = seg.nB.x;
    data[row + 21] = seg.nB.y;
    data[row + 22] = seg.nB.z;
    data[row + 23] = 0;
    // texel 6: m0.xyz
    data[row + 24] = seg.m0.x;
    data[row + 25] = seg.m0.y;
    data[row + 26] = seg.m0.z;
    data[row + 27] = 0;
    // texel 7: m1.xyz
    data[row + 28] = seg.m1.x;
    data[row + 29] = seg.m1.y;
    data[row + 30] = seg.m1.z;
    data[row + 31] = 0;

    const pad = maxExtent * 5 + 0.5;
    expand(seg.p0, pad);
    expand(seg.p1, pad);
    if (!isChamfer) {
      expand(seg.c0, pad);
      expand(seg.c1, pad);
    }
  }

  const tex = new THREE.DataTexture(data, 8, count, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;

  if (activeMaskTexture) activeMaskTexture.dispose();
  activeMaskTexture = tex;
  maskUniforms.uFilletTex.value = tex;
  maskUniforms.uFilletTexHeight.value = count;
  maskUniforms.uFilletMin.value.set(minX, minY, minZ);
  maskUniforms.uFilletMax.value.set(maxX, maxY, maxZ);
  maskUniforms.uFilletSegCount.value = count;
}

export function injectFilletMask(shader: {
  uniforms: Record<string, { value: unknown }>;
  vertexShader: string;
  fragmentShader: string;
}) {
  if (!shader.vertexShader.includes('#include <worldpos_vertex>')) return;
  if (!shader.fragmentShader.includes('#include <clipping_planes_fragment>')) return;
  Object.assign(shader.uniforms, maskUniforms);
  const filletVaryingDecl =
    `#if __VERSION__ >= 300\ncentroid varying vec3 vFilletWorldPos;\n#else\nvarying vec3 vFilletWorldPos;\n#endif\n`;
  shader.vertexShader =
    filletVaryingDecl +
    shader.vertexShader.replace(
      '#include <worldpos_vertex>',
      '#include <worldpos_vertex>\nvFilletWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
    );
  shader.fragmentShader =
    `uniform float uFilletSegCount;\n` +
    `uniform float uFilletTexHeight;\n` +
    `uniform vec3 uFilletMin;\n` +
    `uniform vec3 uFilletMax;\n` +
    `uniform sampler2D uFilletTex;\n` +
    filletVaryingDecl +
    shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
      if (uFilletSegCount > 0.5 &&
          vFilletWorldPos.x >= uFilletMin.x && vFilletWorldPos.x <= uFilletMax.x &&
          vFilletWorldPos.y >= uFilletMin.y && vFilletWorldPos.y <= uFilletMax.y &&
          vFilletWorldPos.z >= uFilletMin.z && vFilletWorldPos.z <= uFilletMax.z) {
        for (int i = 0; i < ${MAX_SHADER_FILLET_SEGS}; i++) {
          if (float(i) >= uFilletSegCount) break;
          float vRow = (float(i) + 0.5) / uFilletTexHeight;
          vec4 fP0r = texture2D(uFilletTex, vec2(0.5 / 8.0, vRow));
          vec3 fP0 = fP0r.xyz;
          float fR = fP0r.w;
          vec4 fP1m = texture2D(uFilletTex, vec2(1.5 / 8.0, vRow));
          vec3 fP1 = fP1m.xyz;
          float fMode = fP1m.w;
          vec4 fC0d = texture2D(uFilletTex, vec2(2.5 / 8.0, vRow));
          vec3 fC0 = fC0d.xyz;
          vec3 fC1 = texture2D(uFilletTex, vec2(3.5 / 8.0, vRow)).xyz;
          vec3 fnA = texture2D(uFilletTex, vec2(4.5 / 8.0, vRow)).xyz;
          vec3 fnB = texture2D(uFilletTex, vec2(5.5 / 8.0, vRow)).xyz;
          vec3 fm0 = texture2D(uFilletTex, vec2(6.5 / 8.0, vRow)).xyz;
          vec3 fm1 = texture2D(uFilletTex, vec2(7.5 / 8.0, vRow)).xyz;
          if (dot(vFilletWorldPos - fP0, fm0) >= -0.05 && dot(vFilletWorldPos - fP1, fm1) <= 0.05) {
            vec3 fe = fP1 - fP0;
            float fe2 = max(dot(fe, fe), 1e-8);
            float fs = clamp(dot(vFilletWorldPos - fP0, fe) / fe2, 0.0, 1.0);
            vec3 fP = mix(fP0, fP1, fs);
            if (fMode > 0.5) {
              float dA = fC0d.x;
              float dB = fC0d.y;
              vec3 ft = normalize(fe);
              vec3 fuA = -fnB + dot(fnB, fnA) * fnA;
              float luA = length(fuA);
              fuA = luA > 1e-5 ? fuA / luA : vec3(0.0);
              vec3 fuB = -fnA + dot(fnA, fnB) * fnB;
              float luB = length(fuB);
              fuB = luB > 1e-5 ? fuB / luB : vec3(0.0);
              vec3 fTA = fP + fuA * dA;
              vec3 fTB = fP + fuB * dB;
              vec3 fBevel = cross(fTB - fTA, ft);
              float lBev = length(fBevel);
              if (lBev > 1e-5) {
                fBevel /= lBev;
                if (dot(fBevel, fnA + fnB) < 0.0) fBevel = -fBevel;
                bool fInA = dot(vFilletWorldPos - fTA, -fuA) >= 0.0;
                bool fInB = dot(vFilletWorldPos - fTB, -fuB) >= 0.0;
                float fOutTol = max(0.5, max(dA, dB) * 0.25);
                if (fInA && fInB &&
                    dot(vFilletWorldPos - fP, fnA) <= fOutTol &&
                    dot(vFilletWorldPos - fP, fnB) <= fOutTol) {
                  if (dot(vFilletWorldPos - fTA, fBevel) > 0.0) discard;
                }
              }
            } else {
              vec3 fC = mix(fC0, fC1, fs);
              vec3 fTA = fC + fnA * fR;
              vec3 fTB = fC + fnB * fR;
              vec3 fDirA = fP - fTA;
              vec3 fDirB = fP - fTB;
              float fLenA = length(fDirA);
              float fLenB = length(fDirB);
              bool fInA = fLenA <= 1e-5 || dot(vFilletWorldPos - fTA, fDirA / fLenA) >= 0.0;
              bool fInB = fLenB <= 1e-5 || dot(vFilletWorldPos - fTB, fDirB / fLenB) >= 0.0;
              float fOutTol = max(0.5, fR * 0.25);
              if (fInA && fInB &&
                  dot(vFilletWorldPos - fP, fnA) <= fOutTol &&
                  dot(vFilletWorldPos - fP, fnB) <= fOutTol) {
                vec3 fAxis = normalize(fe);
                vec3 fDiff = vFilletWorldPos - fC;
                vec3 fRad = fDiff - fAxis * dot(fDiff, fAxis);
                float fKeepR = max(0.0, fR - min(0.001, fR * 0.01));
                if (dot(fRad, fRad) > fKeepR * fKeepR) discard;
              }
            }
          }
        }
      }`,
    );
}

interface FilletLineSeg {
  bodyId: string;
  edgeKey: string;
  a: THREE.Vector3;
  b: THREE.Vector3;
}

interface SegFrame {
  p0: THREE.Vector3;
  p1: THREE.Vector3;
  t: THREE.Vector3;
  nA: THREE.Vector3;
  nB: THREE.Vector3;
  c0: THREE.Vector3;
  c1: THREE.Vector3;
  m0: THREE.Vector3;
  m1: THREE.Vector3;
  convex: boolean;
}

interface FilletRing {
  point: THREE.Vector3;
  center: THREE.Vector3;
  nA: THREE.Vector3;
  nB: THREE.Vector3;
}

interface WedgeRef {
  p: THREE.Vector3;
  c: THREE.Vector3;
  t: THREE.Vector3;
  nA: THREE.Vector3;
  nB: THREE.Vector3;
  radius: number;
}

interface MiterPlane {
  dirAway: THREE.Vector3;
  maxShift: number;
  origin?: THREE.Vector3;
  normal?: THREE.Vector3;
  endOrigin?: THREE.Vector3;
  endNormal?: THREE.Vector3;
  otherWedge?: WedgeRef;
  emitLine: boolean;
  primaryMiterLine: boolean;
}

interface PreparedEdgeFillet {
  ref: FilletEdgeRef;
  solid: TessellatedSolid;
  wire: TessellatedEdgeWire;
  faceA: TessellatedFaceMesh;
  faceB: TessellatedFaceMesh;
  pts: THREE.Vector3[];
  closed: boolean;
  convex: boolean;
  radius: number;
  segFrames: SegFrame[];
  rings: FilletRing[];
  capStart: boolean;
  capEnd: boolean;
  startMiter: MiterPlane | null;
  endMiter: MiterPlane | null;
}

interface SphereCornerPatch {
  center: THREE.Vector3;
  radius: number;
  n0: THREE.Vector3;
  n1: THREE.Vector3;
  n2: THREE.Vector3;
}

/**
 * Builds a quarter-cylinder preview mesh swept along every selected edge wire,
 * convex corner segments for the fragment discard mask, moving tangent/cap/miter
 * dividing lines, 3-edge spherical corner blends, and trimmed host corner edges.
 */
export function buildFilletPreview(
  edges: FilletEdgeRef[],
  solids: TessellatedSolid[],
  radiusMm: number,
): FilletPreviewBuild {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const convexSegments: FilletConvexSegment[] = [];
  const hiddenEdges = new Map<string, Set<string>>();

  if (!(radiusMm > 0) || !Number.isFinite(radiusMm) || edges.length === 0) {
    return {
      geometry: new THREE.BufferGeometry(),
      convexSegments,
      linePositions: new Float32Array(0),
      hiddenEdges,
    };
  }

  const resolved: {
    ref: FilletEdgeRef;
    solid: TessellatedSolid;
    wire: TessellatedEdgeWire;
    pts: THREE.Vector3[];
    closed: boolean;
  }[] = [];

  for (const ref of edges) {
    const solid = solids.find((item) => item.bodyId === ref.body);
    if (!solid) continue;
    const wire = solid.edges.find((item) => item.edgeName === ref.name);
    if (!wire || wire.points.length < 6) continue;
    const pts = polylinePoints(wire.points);
    if (pts.length < 2) continue;
    const closed = pts.length >= 4 && pts[0].distanceTo(pts[pts.length - 1]) < 0.02;
    if (closed) pts[pts.length - 1] = pts[0].clone();
    resolved.push({ ref, solid, wire, pts, closed });

    let hiddenSet = hiddenEdges.get(ref.body);
    if (!hiddenSet) {
      hiddenSet = new Set<string>();
      hiddenEdges.set(ref.body, hiddenSet);
    }
    hiddenSet.add(ref.name);
  }

  const prepared: PreparedEdgeFillet[] = [];
  for (const item of resolved) {
    const prep = prepareEdgeFillet(item.ref, item.wire, item.solid, item.pts, item.closed, radiusMm);
    if (prep) prepared.push(prep);
  }

  const sharesCorner = (bodyId: string, selfIdx: number, p: THREE.Vector3): boolean => {
    for (let k = 0; k < prepared.length; k += 1) {
      if (k === selfIdx || prepared[k].ref.body !== bodyId) continue;
      for (const op of prepared[k].pts) {
        if (op.distanceToSquared(p) < 0.02 * 0.02) return true;
      }
    }
    return false;
  };

  for (let i = 0; i < prepared.length; i += 1) {
    const p = prepared[i];
    p.capStart = !p.closed && !sharesCorner(p.ref.body, i, p.pts[0]);
    p.capEnd = !p.closed && !sharesCorner(p.ref.body, i, p.pts[p.pts.length - 1]);
  }

  // Cluster non-closed endpoints per body to resolve 2-edge miters and 3-edge spherical corners
  interface CornerMember {
    prepIdx: number;
    end: 'start' | 'end';
    pos: THREE.Vector3;
    dirAway: THREE.Vector3;
    firstSegLen: number;
  }
  const clusters: { bodyId: string; pos: THREE.Vector3; members: CornerMember[] }[] = [];
  const addEndpoint = (prepIdx: number, end: 'start' | 'end') => {
    const p = prepared[prepIdx];
    const pts = p.pts;
    if (p.closed || pts.length < 2) return;
    const pos = end === 'start' ? pts[0] : pts[pts.length - 1];
    const adj = end === 'start' ? pts[1] : pts[pts.length - 2];
    const dirAway = adj.clone().sub(pos);
    const firstSegLen = dirAway.length();
    if (firstSegLen < 1e-6) return;
    dirAway.divideScalar(firstSegLen);
    const member: CornerMember = { prepIdx, end, pos: pos.clone(), dirAway, firstSegLen };
    const found = clusters.find((c) => c.bodyId === p.ref.body && c.pos.distanceToSquared(pos) < 0.02 * 0.02);
    if (found) found.members.push(member);
    else clusters.push({ bodyId: p.ref.body, pos: pos.clone(), members: [member] });
  };
  for (let i = 0; i < prepared.length; i += 1) {
    addEndpoint(i, 'start');
    addEndpoint(i, 'end');
  }

  const sphereCorners: SphereCornerPatch[] = [];
  const trimOpenEnd = (m: CornerMember) => {
    const prep = prepared[m.prepIdx];
    const ring = m.end === 'start' ? prep.rings[0] : prep.rings[prep.rings.length - 1];
    const nEnd = findEndFaceNormal(prep.solid, prep.faceA, prep.faceB, ring.nA, ring.nB, m.pos, m.dirAway);
    if (!nEnd) return;
    const endNormal = nEnd.clone().negate();
    const plane: MiterPlane = {
      dirAway: m.dirAway.clone(),
      maxShift: m.firstSegLen * 0.9,
      endOrigin: m.pos.clone(),
      endNormal,
      emitLine: true,
      primaryMiterLine: true,
    };
    if (m.end === 'start') {
      prep.startMiter = plane;
      prep.capStart = false;
      prep.segFrames[0].m0 = endNormal.clone();
    } else {
      prep.endMiter = plane;
      prep.capEnd = false;
      prep.segFrames[prep.segFrames.length - 1].m1 = endNormal.clone().negate();
    }
  };

  for (const cluster of clusters) {
    if (cluster.members.length === 1) {
      trimOpenEnd(cluster.members[0]);
    } else if (cluster.members.length === 2) {
      const [mA, mB] = cluster.members;
      const pA = prepared[mA.prepIdx];
      const pB = prepared[mB.prepIdx];
      if (pA.convex !== pB.convex) {
        trimOpenEnd(mA);
        trimOpenEnd(mB);
        continue;
      }
      const dot = mA.dirAway.dot(mB.dirAway);
      if (dot < -0.9995 || dot > 0.999) continue; // collinear continuation or degenerate overlap
      const miterN = mA.dirAway.clone().sub(mB.dirAway);
      if (miterN.lengthSq() < 1e-6) continue;
      miterN.normalize();
      if (mA.dirAway.dot(miterN) <= 0.02 || mB.dirAway.dot(miterN) >= -0.02) continue;

      const ringA = mA.end === 'start' ? pA.rings[0] : pA.rings[pA.rings.length - 1];
      const ringB = mB.end === 'start' ? pB.rings[0] : pB.rings[pB.rings.length - 1];
      let miterOrigin = cluster.pos.clone();
      let nOtherA: THREE.Vector3 | null = null;
      let nOtherB: THREE.Vector3 | null = null;

      // If both edges share a face at the corner, intersect their offset cylinder axes in 3D
      const pair = sharedAndOtherNormals(ringA.nA, ringA.nB, ringB.nA, ringB.nB);
      if (pair) {
        const c12 = pair.otherA.clone().cross(pair.otherB);
        const det = pair.shared.dot(c12);
        if (Math.abs(det) > 0.05) {
          const c20 = pair.otherB.clone().cross(pair.shared);
          const c01 = pair.shared.clone().cross(pair.otherA);
          const sign = pA.convex ? 1 : -1;
          const miterR = Math.min(pA.radius, pB.radius);
          const offset = c12.clone().add(c20).add(c01).multiplyScalar((-sign * miterR) / det);
          miterOrigin = cluster.pos.clone().add(offset);
          nOtherA = pair.otherA;
          nOtherB = pair.otherB;
        }
      }

      const assignMiter = (
        m: CornerMember,
        other: CornerMember,
        otherRing: FilletRing,
        otherEndFace: THREE.Vector3 | null,
        normal: THREE.Vector3,
        primaryMiterLine: boolean,
      ) => {
        const prep = prepared[m.prepIdx];
        const otherPrep = prepared[other.prepIdx];
        const useEndFace =
          prep.convex && otherEndFace !== null && m.dirAway.dot(otherEndFace) < -0.05;
        const plane: MiterPlane = {
          origin: miterOrigin.clone(),
          normal,
          dirAway: m.dirAway.clone(),
          maxShift: m.firstSegLen * 0.9,
          endOrigin: useEndFace ? cluster.pos.clone() : undefined,
          endNormal: useEndFace ? otherEndFace!.clone().negate() : undefined,
          otherWedge: useEndFace
            ? {
                p: cluster.pos.clone(),
                c: otherRing.center.clone(),
                t: other.dirAway.clone(),
                nA: otherRing.nA.clone(),
                nB: otherRing.nB.clone(),
                radius: otherPrep.radius,
              }
            : undefined,
          emitLine: true,
          primaryMiterLine,
        };
        if (m.end === 'start') {
          prep.startMiter = plane;
          prep.capStart = false;
          prep.segFrames[0].m0 = normal.clone();
        } else {
          prep.endMiter = plane;
          prep.capEnd = false;
          prep.segFrames[prep.segFrames.length - 1].m1 = normal.clone().negate();
        }
      };
      assignMiter(mA, mB, ringB, nOtherB, miterN, true);
      assignMiter(mB, mA, ringA, nOtherA, miterN.clone().negate(), false);
    } else if (cluster.members.length === 3) {
      const preps = cluster.members.map((m) => prepared[m.prepIdx]);
      if (!preps.every((p) => p.convex)) continue;
      const uniqueNormals: THREE.Vector3[] = [];
      for (const m of cluster.members) {
        const p = prepared[m.prepIdx];
        const ring = m.end === 'start' ? p.rings[0] : p.rings[p.rings.length - 1];
        for (const cand of [ring.nA, ring.nB]) {
          if (!uniqueNormals.some((u) => u.dot(cand) > 0.985)) {
            uniqueNormals.push(cand.clone());
          }
        }
      }
      if (uniqueNormals.length !== 3) continue;
      const [nf0, nf1, nf2] = uniqueNormals;
      const c12 = nf1.clone().cross(nf2);
      const det = nf0.dot(c12);
      if (Math.abs(det) < 0.05) continue;
      const c20 = nf2.clone().cross(nf0);
      const c01 = nf0.clone().cross(nf1);
      const cornerR = Math.min(...preps.map((p) => p.radius));
      const offset = c12.clone().add(c20).add(c01).multiplyScalar(-cornerR / det);
      const center = cluster.pos.clone().add(offset);
      const shifts = cluster.members.map((m) => offset.dot(m.dirAway));
      if (!shifts.every((s, idx) => s > 1e-4 && s < cluster.members[idx].firstSegLen * 0.95)) continue;

      cluster.members.forEach((m, idx) => {
        const p = prepared[m.prepIdx];
        const s = shifts[idx];
        const ring = m.end === 'start' ? p.rings[0] : p.rings[p.rings.length - 1];
        ring.point.addScaledVector(m.dirAway, s);
        ring.center.addScaledVector(m.dirAway, s);
        if (m.end === 'start') p.capStart = true;
        else p.capEnd = true;
      });
      sphereCorners.push({ center, radius: cornerR, n0: nf0, n1: nf1, n2: nf2 });
    }
  }

  const tangentRails: FilletLineSeg[] = [];
  const linePositions: number[] = [];

  for (const prep of prepared) {
    emitEdgeFillet(
      prep,
      prep.radius,
      positions,
      normals,
      indices,
      convexSegments,
      tangentRails,
      linePositions,
    );
  }

  for (const corner of sphereCorners) {
    emitSphereCornerPatch(corner, positions, normals, indices);
  }

  // Group convex segments per body for line clipping
  const segsByBody = new Map<string, FilletConvexSegment[]>();
  for (const seg of convexSegments) {
    let list = segsByBody.get(seg.bodyId);
    if (!list) {
      list = [];
      segsByBody.set(seg.bodyId, list);
    }
    list.push(seg);
  }

  // Emit moving tangent rails (cross-clipped against OTHER selected edges' convex wedges on same body)
  for (const rail of tangentRails) {
    const bodySegs = segsByBody.get(rail.bodyId);
    if (!bodySegs || bodySegs.length === 0) {
      linePositions.push(rail.a.x, rail.a.y, rail.a.z, rail.b.x, rail.b.y, rail.b.z);
      continue;
    }
    const otherSegs = bodySegs.filter((s) => s.edgeKey !== rail.edgeKey);
    if (otherSegs.length === 0) {
      linePositions.push(rail.a.x, rail.a.y, rail.a.z, rail.b.x, rail.b.y, rail.b.z);
      continue;
    }
    const clipped = clipSegmentAgainstConvex(rail.a, rail.b, otherSegs, 0.02);
    for (const [a, b] of clipped.segments) {
      linePositions.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }

  // Clip adjacent host corner edges against convex segments so no dark lines stick past rounded corners
  for (const [bodyId, bodySegs] of segsByBody.entries()) {
    const solid = solids.find((item) => item.bodyId === bodyId);
    if (!solid) continue;
    let hiddenSet = hiddenEdges.get(bodyId);
    if (!hiddenSet) {
      hiddenSet = new Set<string>();
      hiddenEdges.set(bodyId, hiddenSet);
    }
    for (const edge of solid.edges) {
      if (edge.points.length < 6 || edge.splitsCoplanar || !drawnModelEdge(edge)) continue;
      if (hiddenSet.has(edge.edgeName)) continue;
      const pts = edge.points;
      let anyClipped = false;
      const edgeKeep: number[] = [];
      for (let i = 0; i + 5 < pts.length; i += 3) {
        const a = new THREE.Vector3(pts[i], pts[i + 1], pts[i + 2]);
        const b = new THREE.Vector3(pts[i + 3], pts[i + 4], pts[i + 5]);
        const clipped = clipSegmentAgainstConvex(a, b, bodySegs, -1e-3);
        if (clipped.didClip) anyClipped = true;
        for (const [ca, cb] of clipped.segments) {
          edgeKeep.push(ca.x, ca.y, ca.z, cb.x, cb.y, cb.z);
        }
      }
      if (anyClipped) {
        hiddenSet.add(edge.edgeName);
        for (let k = 0; k < edgeKeep.length; k += 1) {
          linePositions.push(edgeKeep[k]);
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  if (positions.length > 0 && indices.length > 0) {
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setIndex(indices);
  }
  return {
    geometry,
    convexSegments,
    linePositions: new Float32Array(linePositions),
    hiddenEdges,
  };
}

function segmentOverlapsConvexBBox(a: THREE.Vector3, b: THREE.Vector3, seg: FilletConvexSegment): boolean {
  const pad = seg.radius * 5 + 0.5;
  const sMinX = Math.min(seg.p0.x, seg.p1.x, seg.c0.x, seg.c1.x) - pad;
  const sMaxX = Math.max(seg.p0.x, seg.p1.x, seg.c0.x, seg.c1.x) + pad;
  if (Math.max(a.x, b.x) < sMinX || Math.min(a.x, b.x) > sMaxX) return false;
  const sMinY = Math.min(seg.p0.y, seg.p1.y, seg.c0.y, seg.c1.y) - pad;
  const sMaxY = Math.max(seg.p0.y, seg.p1.y, seg.c0.y, seg.c1.y) + pad;
  if (Math.max(a.y, b.y) < sMinY || Math.min(a.y, b.y) > sMaxY) return false;
  const sMinZ = Math.min(seg.p0.z, seg.p1.z, seg.c0.z, seg.c1.z) - pad;
  const sMaxZ = Math.max(seg.p0.z, seg.p1.z, seg.c0.z, seg.c1.z) + pad;
  if (Math.max(a.z, b.z) < sMinZ || Math.min(a.z, b.z) > sMaxZ) return false;
  return true;
}

function isPointClippedBySegment(q: THREE.Vector3, seg: FilletConvexSegment, radBias: number): boolean {
  const m0 = (q.x - seg.p0.x) * seg.m0.x + (q.y - seg.p0.y) * seg.m0.y + (q.z - seg.p0.z) * seg.m0.z;
  const m1 = (q.x - seg.p1.x) * seg.m1.x + (q.y - seg.p1.y) * seg.m1.y + (q.z - seg.p1.z) * seg.m1.z;
  if (m0 < -0.02 || m1 > 0.02) return false;

  const feX = seg.p1.x - seg.p0.x;
  const feY = seg.p1.y - seg.p0.y;
  const feZ = seg.p1.z - seg.p0.z;
  const fe2 = feX * feX + feY * feY + feZ * feZ;
  if (fe2 < 1e-10) return false;
  const s = Math.max(
    0,
    Math.min(1, ((q.x - seg.p0.x) * feX + (q.y - seg.p0.y) * feY + (q.z - seg.p0.z) * feZ) / fe2),
  );

  const px = seg.p0.x + feX * s;
  const py = seg.p0.y + feY * s;
  const pz = seg.p0.z + feZ * s;

  if (seg.kind === 'chamfer') {
    const dA = seg.dA ?? seg.radius;
    const dB = seg.dB ?? seg.radius;
    const feLen = Math.sqrt(fe2);
    const tx = feX / feLen;
    const ty = feY / feLen;
    const tz = feZ / feLen;
    const dotAB = seg.nA.x * seg.nB.x + seg.nA.y * seg.nB.y + seg.nA.z * seg.nB.z;
    let uAx = -seg.nB.x + dotAB * seg.nA.x;
    let uAy = -seg.nB.y + dotAB * seg.nA.y;
    let uAz = -seg.nB.z + dotAB * seg.nA.z;
    const luA = Math.hypot(uAx, uAy, uAz);
    if (luA < 1e-6) return false;
    uAx /= luA; uAy /= luA; uAz /= luA;

    let uBx = -seg.nA.x + dotAB * seg.nB.x;
    let uBy = -seg.nA.y + dotAB * seg.nB.y;
    let uBz = -seg.nA.z + dotAB * seg.nB.z;
    const luB = Math.hypot(uBx, uBy, uBz);
    if (luB < 1e-6) return false;
    uBx /= luB; uBy /= luB; uBz /= luB;

    const tAx = px + uAx * dA;
    const tAy = py + uAy * dA;
    const tAz = pz + uAz * dA;
    const tBx = px + uBx * dB;
    const tBy = py + uBy * dB;
    const tBz = pz + uBz * dB;

    if ((q.x - tAx) * (-uAx) + (q.y - tAy) * (-uAy) + (q.z - tAz) * (-uAz) < -1e-3) return false;
    if ((q.x - tBx) * (-uBx) + (q.y - tBy) * (-uBy) + (q.z - tBz) * (-uBz) < -1e-3) return false;

    const dotPA = (q.x - px) * seg.nA.x + (q.y - py) * seg.nA.y + (q.z - pz) * seg.nA.z;
    const dotPB = (q.x - px) * seg.nB.x + (q.y - py) * seg.nB.y + (q.z - pz) * seg.nB.z;
    const outTol = Math.max(0.5, Math.max(dA, dB) * 0.25);
    if (dotPA > outTol || dotPB > outTol) return false;

    const vx = tBx - tAx;
    const vy = tBy - tAy;
    const vz = tBz - tAz;
    let bx = vy * tz - vz * ty;
    let by = vz * tx - vx * tz;
    let bz = vx * ty - vy * tx;
    const bLen = Math.hypot(bx, by, bz);
    if (bLen < 1e-6) return false;
    bx /= bLen; by /= bLen; bz /= bLen;
    if (bx * (seg.nA.x + seg.nB.x) + by * (seg.nA.y + seg.nB.y) + bz * (seg.nA.z + seg.nB.z) < 0) {
      bx = -bx; by = -by; bz = -bz;
    }
    return (q.x - tAx) * bx + (q.y - tAy) * by + (q.z - tAz) * bz > radBias;
  }

  const cx = seg.c0.x + (seg.c1.x - seg.c0.x) * s;
  const cy = seg.c0.y + (seg.c1.y - seg.c0.y) * s;
  const cz = seg.c0.z + (seg.c1.z - seg.c0.z) * s;

  const tAx = cx + seg.nA.x * seg.radius;
  const tAy = cy + seg.nA.y * seg.radius;
  const tAz = cz + seg.nA.z * seg.radius;
  const tBx = cx + seg.nB.x * seg.radius;
  const tBy = cy + seg.nB.y * seg.radius;
  const tBz = cz + seg.nB.z * seg.radius;

  let uAx = px - tAx;
  let uAy = py - tAy;
  let uAz = pz - tAz;
  const uALen = Math.hypot(uAx, uAy, uAz);
  if (uALen > 1e-6) {
    uAx /= uALen;
    uAy /= uALen;
    uAz /= uALen;
    if ((q.x - tAx) * uAx + (q.y - tAy) * uAy + (q.z - tAz) * uAz < -1e-3) return false;
  }

  let uBx = px - tBx;
  let uBy = py - tBy;
  let uBz = pz - tBz;
  const uBLen = Math.hypot(uBx, uBy, uBz);
  if (uBLen > 1e-6) {
    uBx /= uBLen;
    uBy /= uBLen;
    uBz /= uBLen;
    if ((q.x - tBx) * uBx + (q.y - tBy) * uBy + (q.z - tBz) * uBz < -1e-3) return false;
  }

  const dotPA = (q.x - px) * seg.nA.x + (q.y - py) * seg.nA.y + (q.z - pz) * seg.nA.z;
  const dotPB = (q.x - px) * seg.nB.x + (q.y - py) * seg.nB.y + (q.z - pz) * seg.nB.z;
  const outTol = Math.max(0.5, seg.radius * 0.25);
  if (dotPA > outTol || dotPB > outTol) return false;

  const feLen = Math.sqrt(fe2);
  const ax = feX / feLen;
  const ay = feY / feLen;
  const az = feZ / feLen;
  const dx = q.x - cx;
  const dy = q.y - cy;
  const dz = q.z - cz;
  const proj = dx * ax + dy * ay + dz * az;
  const rx = dx - ax * proj;
  const ry = dy - ay * proj;
  const rz = dz - az * proj;
  const limitR = Math.max(0, seg.radius + radBias);
  return rx * rx + ry * ry + rz * rz > limitR * limitR;
}

export function clipPolylineAgainstConvex(
  points: ArrayLike<number>,
  segments: FilletConvexSegment[],
  radBias = -0.02,
): number[][] {
  if (points.length < 6) return [];
  if (segments.length === 0) return [Array.from(points)];
  const chains: number[][] = [];
  let current: number[] = [];
  const pushSeg = (a: THREE.Vector3, b: THREE.Vector3) => {
    if (
      current.length >= 3 &&
      Math.hypot(
        current[current.length - 3] - a.x,
        current[current.length - 2] - a.y,
        current[current.length - 1] - a.z,
      ) < 1e-4
    ) {
      current.push(b.x, b.y, b.z);
    } else {
      if (current.length >= 6) chains.push(current);
      current = [a.x, a.y, a.z, b.x, b.y, b.z];
    }
  };
  for (let i = 0; i + 5 < points.length; i += 3) {
    const a = new THREE.Vector3(points[i], points[i + 1], points[i + 2]);
    const b = new THREE.Vector3(points[i + 3], points[i + 4], points[i + 5]);
    const clipped = clipSegmentAgainstConvex(a, b, segments, radBias);
    for (const [ca, cb] of clipped.segments) {
      pushSeg(ca, cb);
    }
  }
  if (current.length >= 6) chains.push(current);
  return chains;
}

export function clipSegmentAgainstConvex(
  a: THREE.Vector3,
  b: THREE.Vector3,
  segments: FilletConvexSegment[],
  radBias: number,
): { segments: [THREE.Vector3, THREE.Vector3][]; didClip: boolean } {
  const segLen = a.distanceTo(b);
  if (segLen < 1e-6) return { segments: [], didClip: false };

  let intervals: [number, number][] = [[0, 1]];
  let didClip = false;
  const samplePt = new THREE.Vector3();
  const evalAt = (t: number, seg: FilletConvexSegment): boolean => {
    samplePt.copy(a).lerp(b, t);
    return isPointClippedBySegment(samplePt, seg, radBias);
  };
  const bisect = (tLo: number, cLo: boolean, tHi: number, seg: FilletConvexSegment): number => {
    let lo = tLo;
    let hi = tHi;
    for (let iter = 0; iter < 14; iter += 1) {
      const mid = (lo + hi) * 0.5;
      if (evalAt(mid, seg) === cLo) lo = mid;
      else hi = mid;
    }
    return (lo + hi) * 0.5;
  };

  for (const seg of segments) {
    if (intervals.length === 0) break;
    if (!segmentOverlapsConvexBBox(a, b, seg)) continue;
    const nextIntervals: [number, number][] = [];
    for (const [u0, u1] of intervals) {
      const steps = Math.max(12, Math.min(64, Math.ceil(((u1 - u0) * segLen) / Math.max(0.2, seg.radius * 0.2))));
      let prevT = u0;
      let prevClip = evalAt(prevT, seg);
      let keepStart: number | null = prevClip ? null : prevT;
      if (prevClip) didClip = true;
      for (let k = 1; k <= steps; k += 1) {
        const curT = u0 + ((u1 - u0) * k) / steps;
        const curClip = evalAt(curT, seg);
        if (curClip) didClip = true;
        if (curClip !== prevClip) {
          const splitT = bisect(prevT, prevClip, curT, seg);
          if (prevClip && !curClip) {
            keepStart = splitT;
          } else if (!prevClip && curClip && keepStart !== null) {
            if ((splitT - keepStart) * segLen > 1e-4) {
              nextIntervals.push([keepStart, splitT]);
            }
            keepStart = null;
          }
        }
        prevT = curT;
        prevClip = curClip;
      }
      if (!prevClip && keepStart !== null && (u1 - keepStart) * segLen > 1e-4) {
        nextIntervals.push([keepStart, u1]);
      }
    }
    intervals = nextIntervals;
  }

  return {
    segments: intervals.map(([u0, u1]) => [a.clone().lerp(b, u0), a.clone().lerp(b, u1)]),
    didClip,
  };
}

function samplePolylineAt(pts: THREE.Vector3[], fraction: number): { point: THREE.Vector3; tangent: THREE.Vector3 } {
  const segLens: number[] = [];
  let total = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const l = pts[i].distanceTo(pts[i + 1]);
    segLens.push(l);
    total += l;
  }
  const target = Math.max(0, Math.min(1, fraction)) * total;
  let accum = 0;
  for (let i = 0; i < segLens.length; i += 1) {
    const l = segLens[i];
    if (accum + l >= target || i === segLens.length - 1) {
      const t = l > 1e-9 ? Math.max(0, Math.min(1, (target - accum) / l)) : 0.5;
      const point = pts[i].clone().lerp(pts[i + 1], t);
      const tangent = pts[i + 1].clone().sub(pts[i]);
      if (tangent.lengthSq() > 1e-12) tangent.normalize();
      else tangent.set(1, 0, 0);
      return { point, tangent };
    }
    accum += l;
  }
  return polylineMidpointAndTangent(pts);
}

function pathFitsOnFace(
  face: TessellatedFaceMesh,
  startPt: THREE.Vector3,
  endPt: THREE.Vector3,
  cyl: CylinderSurfaceInfo | null,
  tolSq: number,
): boolean {
  if (!cyl) {
    for (const alpha of [0.35, 0.7, 1.0]) {
      const probe = startPt.clone().lerp(endPt, alpha);
      if (faceDistSqToPoint(face, probe) > tolSq) return false;
    }
    return true;
  }
  const a0 = startPt.clone().sub(cyl.origin);
  a0.addScaledVector(cyl.axis, -a0.dot(cyl.axis));
  const a1 = endPt.clone().sub(cyl.origin);
  a1.addScaledVector(cyl.axis, -a1.dot(cyl.axis));
  if (a0.lengthSq() < 1e-8 || a1.lengthSq() < 1e-8) {
    return faceDistSqToPoint(face, endPt) <= tolSq;
  }
  a0.normalize();
  a1.normalize();
  for (const alpha of [0.5, 1.0]) {
    const dir = slerpUnit(a0, a1, alpha);
    const along = startPt.clone().lerp(endPt, alpha).sub(cyl.origin).dot(cyl.axis);
    const probe = cyl.origin.clone().addScaledVector(cyl.axis, along).addScaledVector(dir, cyl.radius);
    if (faceDistSqToPoint(face, probe) > tolSq) return false;
  }
  return true;
}

function prepareEdgeFillet(
  ref: FilletEdgeRef,
  wire: TessellatedEdgeWire,
  solid: TessellatedSolid,
  pts: THREE.Vector3[],
  closed: boolean,
  radius: number,
): PreparedEdgeFillet | null {
  if (pts.length < 2) return null;

  const { point: midSample, tangent: midTangent } = polylineMidpointAndTangent(pts);
  const { faceA, faceB } = adjacentEdgeFaces(wire.edgeName, solid, midSample, midTangent);
  if (!faceA || !faceB) return null;

  const segCount = pts.length - 1;
  const segFrames: SegFrame[] = [];

  const nAMid = faceNormalNear(faceA, midSample);
  const nBMid = faceNormalNear(faceB, midSample);
  const convex = edgeConvexity(midSample, nAMid, nBMid, faceA, faceB, solid);
  const cylA = extractCylinderSurface(faceA, midSample, nAMid);
  const cylB = extractCylinderSurface(faceB, midSample, nBMid);
  const hasCurvedFace = Boolean(cylA || cylB);

  // Clamp preview radius so tangent contact rails do not jump across holes or overshoot narrow rim ends.
  // For concave cylinder-plane fillets whose plane contact hits the outer shelf edge, keep growing
  // as a larger circular arc pinned at that shelf edge and tangent to the cylinder (Fusion behavior).
  let effectiveRadius = radius;
  let pinnedShelfOffset: THREE.Vector3 | null = null;
  const fractions = pts.length > 2 ? [0.12, 0.35, 0.5, 0.65, 0.88] : [0.15, 0.5, 0.85];
  const stations: { point: THREE.Vector3; tangent: THREE.Vector3; tanA: THREE.Vector3; tanB: THREE.Vector3 }[] = [];
  for (const frac of fractions) {
    const s = Math.abs(frac - 0.5) < 1e-6 ? { point: midSample, tangent: midTangent } : samplePolylineAt(pts, frac);
    const tanA = projectPerp(faceNormalNear(faceA, s.point), s.tangent);
    const tanB = projectPerp(faceNormalNear(faceB, s.point), s.tangent);
    if (tanA && tanB) stations.push({ point: s.point, tangent: s.tangent, tanA, tanB });
  }
  if (stations.length > 0) {
    const kSign = convex ? -1 : 1;
    const tolASq = (cylA ? Math.max(0.35, cylA.radius * 0.015) : 0.02) ** 2;
    const tolBSq = (cylB ? Math.max(0.35, cylB.radius * 0.015) : 0.02) ** 2;
    const fitsAt = (r: number, shelfOff: THREE.Vector3 | null): boolean => {
      if (!(r > 1e-4)) return true;
      for (const s of stations) {
        const frame = solveFilletFrame(s.point, s.tangent, s.tanA, s.tanB, convex, r, cylA, cylB, shelfOff);
        if (!frame) return false;
        const tA = frame.c.clone().addScaledVector(frame.nA, -kSign * r);
        const tB = frame.c.clone().addScaledVector(frame.nB, -kSign * r);
        if (!pathFitsOnFace(faceA, s.point, tA, cylA, tolASq) || !pathFitsOnFace(faceB, s.point, tB, cylB, tolBSq)) {
          return false;
        }
      }
      return true;
    };

    const isConcaveCylPlane = !convex && Boolean(cylA) !== Boolean(cylB);
    const tanA0 = projectPerp(nAMid, midTangent);
    const tanB0 = projectPerp(nBMid, midTangent);
    const baseFrame = fitsAt(radius, null);
    if (!baseFrame && isConcaveCylPlane && tanA0 && tanB0) {
      const unc = solveFilletFrame(midSample, midTangent, tanA0, tanB0, convex, radius, cylA, cylB);
      const isACyl = Boolean(cylA);
      const cyl = (cylA ?? cylB)!;
      const planeFace = isACyl ? faceB : faceA;
      const planeTolSq = isACyl ? tolBSq : tolASq;
      if (unc && cyl.radialSign === 1) {
        const tPlaneUnc = unc.c.clone().addScaledVector(isACyl ? unc.nB : unc.nA, -kSign * radius);
        if (!pathFitsOnFace(planeFace, midSample, tPlaneUnc, null, planeTolSq)) {
          const uShelf = projectPerp(tPlaneUnc.clone().sub(midSample), midTangent);
          if (uShelf) {
            const fullSetback = tPlaneUnc.clone().sub(midSample).dot(uShelf);
            if (fullSetback > 0.1) {
              let lo = 0;
              let hi = fullSetback;
              for (let iter = 0; iter < 18; iter += 1) {
                const m = 0.5 * (lo + hi);
                const probe = midSample.clone().addScaledVector(uShelf, m);
                if (pathFitsOnFace(planeFace, midSample, probe, null, 0.02 * 0.02)) lo = m;
                else hi = m;
              }
              if (lo > 0.1) {
                const shelfCand = uShelf.clone().multiplyScalar(lo);
                const pinnedFrame = solveFilletFrame(midSample, midTangent, tanA0, tanB0, convex, radius, cylA, cylB, shelfCand);
                if (pinnedFrame) {
                  pinnedShelfOffset = shelfCand;
                }
              }
            }
          }
        }
      }
    }

    if (!fitsAt(radius, pinnedShelfOffset)) {
      let lo = 0;
      let hi = radius;
      for (let iter = 0; iter < 18; iter += 1) {
        const midR = 0.5 * (lo + hi);
        if (fitsAt(midR, pinnedShelfOffset)) lo = midR;
        else hi = midR;
      }
      effectiveRadius = lo;
    }
  }
  if (!(effectiveRadius > 1e-3)) return null;

  for (let i = 0; i < segCount; i += 1) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const t = p1.clone().sub(p0);
    if (t.lengthSq() < 1e-10) continue;
    t.normalize();

    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    const nARaw = faceNormalNear(faceA, mid);
    const nBRaw = faceNormalNear(faceB, mid);
    const nA = projectPerp(nARaw, t);
    const nB = projectPerp(nBRaw, t);
    if (!nA || !nB) continue;

    const dot = Math.max(-0.999, Math.min(0.999, nA.dot(nB)));
    if (dot > 0.9995) continue;

    const frame0 = solveFilletFrame(hasCurvedFace ? p0 : mid, t, nA, nB, convex, effectiveRadius, cylA, cylB, pinnedShelfOffset);
    if (!frame0) continue;
    const c0 = hasCurvedFace ? frame0.c : p0.clone().add(frame0.c).sub(mid);
    const c1 = hasCurvedFace
      ? (solveFilletFrame(p1, t, nA, nB, convex, effectiveRadius, cylA, cylB, pinnedShelfOffset)?.c ?? p1.clone().add(frame0.c).sub(p0))
      : p1.clone().add(frame0.c).sub(mid);

    segFrames.push({
      p0,
      p1,
      t,
      nA: frame0.nA,
      nB: frame0.nB,
      c0,
      c1,
      m0: t.clone(),
      m1: t.clone(),
      convex,
    });
  }

  if (segFrames.length === 0) return null;

  for (let i = 0; i < segFrames.length; i += 1) {
    const cur = segFrames[i];
    const prev = i > 0 ? segFrames[i - 1] : closed ? segFrames[segFrames.length - 1] : null;
    const next = i + 1 < segFrames.length ? segFrames[i + 1] : closed ? segFrames[0] : null;

    cur.m0 =
      prev && prev.t.dot(cur.t) > 0.5 && cur.p0.distanceTo(prev.p1) < 0.02
        ? prev.t.clone().add(cur.t).normalize()
        : cur.t.clone();
    cur.m1 =
      next && cur.t.dot(next.t) > 0.5 && cur.p1.distanceTo(next.p0) < 0.02
        ? cur.t.clone().add(next.t).normalize()
        : cur.t.clone();
  }

  const sign = convex ? 1 : -1;
  const rings: FilletRing[] = [];
  for (let i = 0; i <= segFrames.length; i += 1) {
    const prev = i > 0 ? segFrames[i - 1] : closed ? segFrames[segFrames.length - 1] : null;
    const next = i < segFrames.length ? segFrames[i] : closed ? segFrames[0] : null;
    if (prev && next && prev.t.dot(next.t) > 0.5) {
      const pt = next.p0;
      if (hasCurvedFace) {
        const tAvg = prev.t.clone().add(next.t).normalize();
        const rA = projectPerp(faceNormalNear(faceA, pt), tAvg) ?? next.nA;
        const rB = projectPerp(faceNormalNear(faceB, pt), tAvg) ?? next.nB;
        const solved = solveFilletFrame(pt, tAvg, rA, rB, convex, effectiveRadius, cylA, cylB, pinnedShelfOffset);
        if (solved) {
          rings.push({ point: pt.clone(), center: solved.c, nA: solved.nA, nB: solved.nB });
          continue;
        }
      }
      const nA = prev.nA.clone().add(next.nA).normalize();
      const nB = prev.nB.clone().add(next.nB).normalize();
      const tAvg = prev.t.clone().add(next.t).normalize();
      const pA = projectPerp(nA, tAvg) ?? next.nA;
      const pB = projectPerp(nB, tAvg) ?? next.nB;
      const dot = Math.max(-0.999, Math.min(0.999, pA.dot(pB)));
      const air = pA.clone().add(pB);
      if (air.lengthSq() > 1e-6) {
        air.normalize();
        const h = effectiveRadius / Math.max(0.02, Math.cos(Math.acos(dot) * 0.5));
        rings.push({
          point: pt.clone(),
          center: pt.clone().addScaledVector(air, -sign * h),
          nA: pA,
          nB: pB,
        });
        continue;
      }
    }
    if (next) {
      rings.push({ point: next.p0.clone(), center: next.c0.clone(), nA: next.nA, nB: next.nB });
    } else if (prev) {
      rings.push({ point: prev.p1.clone(), center: prev.c1.clone(), nA: prev.nA, nB: prev.nB });
    }
  }

  if (rings.length < 2) return null;

  for (let i = 0; i < segFrames.length && i + 1 < rings.length; i += 1) {
    segFrames[i].c0 = rings[i].center.clone();
    segFrames[i].c1 = rings[i + 1].center.clone();
  }

  return {
    ref,
    solid,
    wire,
    faceA,
    faceB,
    pts,
    closed,
    convex,
    radius: effectiveRadius,
    segFrames,
    rings,
    capStart: false,
    capEnd: false,
    startMiter: null,
    endMiter: null,
  };
}

function emitEdgeFillet(
  prep: PreparedEdgeFillet,
  radius: number,
  outPos: number[],
  outNorm: number[],
  outIdx: number[],
  convexSegments: FilletConvexSegment[],
  tangentRails: FilletLineSeg[],
  linePositions: number[],
) {
  const { solid, wire, closed, convex, segFrames, rings, capStart, capEnd, startMiter, endMiter } = prep;
  const sign = convex ? 1 : -1;
  const arcSteps = FILLET_ARC_SEGMENTS;
  const baseVert = outPos.length / 3;

  const projectPlane = (
    px: number,
    py: number,
    pz: number,
    dirAway: THREE.Vector3,
    origin: THREE.Vector3,
    normal: THREE.Vector3,
    maxShift: number,
  ): { pt: [number, number, number]; s: number } | null => {
    const denom = dirAway.dot(normal);
    if (Math.abs(denom) < 0.05) return null;
    const dist =
      (px - origin.x) * normal.x +
      (py - origin.y) * normal.y +
      (pz - origin.z) * normal.z;
    const rawS = -dist / denom;
    const minShift = -Math.max(maxShift * 1.5, radius * 6);
    const s = Math.max(minShift, Math.min(maxShift, rawS));
    return {
      pt: [px + dirAway.x * s, py + dirAway.y * s, pz + dirAway.z * s],
      s,
    };
  };

  const resolveTrim = (
    px: number,
    py: number,
    pz: number,
    miter: MiterPlane,
  ): { pt: [number, number, number]; usedMiter: boolean; usedEnd: boolean } => {
    const miterHit =
      miter.origin && miter.normal
        ? projectPlane(px, py, pz, miter.dirAway, miter.origin, miter.normal, miter.maxShift)
        : null;
    const endHit =
      miter.endOrigin && miter.endNormal
        ? projectPlane(px, py, pz, miter.dirAway, miter.endOrigin, miter.endNormal, miter.maxShift)
        : null;

    if (miterHit && endHit && miter.endOrigin && miter.endNormal) {
      const [mx, my, mz] = miterHit.pt;
      const insideEnd =
        (mx - miter.endOrigin.x) * miter.endNormal.x +
        (my - miter.endOrigin.y) * miter.endNormal.y +
        (mz - miter.endOrigin.z) * miter.endNormal.z;
      const endOutsideOther =
        miter.otherWedge !== undefined &&
        !isPointInWedge(endHit.pt[0], endHit.pt[1], endHit.pt[2], miter.otherWedge) &&
        endHit.s < miterHit.s - 1e-4;
      if (insideEnd < -1e-4 || endOutsideOther) {
        return { pt: endHit.pt, usedMiter: false, usedEnd: true };
      }
      return { pt: miterHit.pt, usedMiter: true, usedEnd: false };
    }
    if (miterHit) return { pt: miterHit.pt, usedMiter: true, usedEnd: false };
    if (endHit) return { pt: endHit.pt, usedMiter: false, usedEnd: true };
    return { pt: [px, py, pz], usedMiter: false, usedEnd: false };
  };

  const startUsedMiter: boolean[] = [];
  const endUsedMiter: boolean[] = [];

  const stride = arcSteps + 1;
  for (let r = 0; r < rings.length; r += 1) {
    const ring = rings[r];
    const from = ring.nA.clone().multiplyScalar(sign);
    const to = ring.nB.clone().multiplyScalar(sign);
    const miter = r === 0 ? startMiter : r === rings.length - 1 ? endMiter : null;
    const usedMiterArr = r === 0 ? startUsedMiter : r === rings.length - 1 ? endUsedMiter : null;
    let anyUsedEnd = false;
    for (let j = 0; j <= arcSteps; j += 1) {
      const dir = slerpUnit(from, to, j / arcSteps);
      let px = ring.center.x + dir.x * radius;
      let py = ring.center.y + dir.y * radius;
      let pz = ring.center.z + dir.z * radius;
      if (miter) {
        const res = resolveTrim(px, py, pz, miter);
        [px, py, pz] = res.pt;
        if (usedMiterArr) usedMiterArr.push(res.usedMiter);
        if (res.usedEnd) anyUsedEnd = true;
      }
      outPos.push(px, py, pz);
      if (convex) outNorm.push(dir.x, dir.y, dir.z);
      else outNorm.push(-dir.x, -dir.y, -dir.z);
    }
    if (anyUsedEnd && miter?.endNormal) {
      if (r === 0) segFrames[0].m0 = miter.endNormal.clone();
      else if (r === rings.length - 1) segFrames[segFrames.length - 1].m1 = miter.endNormal.clone().negate();
    }
  }

  for (const cur of segFrames) {
    if (cur.convex) {
      convexSegments.push({
        bodyId: solid.bodyId,
        edgeKey: wire.edgeName,
        p0: cur.p0,
        p1: cur.p1,
        c0: cur.c0,
        c1: cur.c1,
        nA: cur.nA,
        nB: cur.nB,
        m0: cur.m0,
        m1: cur.m1,
        radius,
      });
    }
  }

  for (let r = 0; r < rings.length - 1; r += 1) {
    const row0 = baseVert + r * stride;
    const row1 = baseVert + (r + 1) * stride;
    for (let j = 0; j < arcSteps; j += 1) {
      const a = row0 + j;
      const b = row1 + j;
      const c = row1 + j + 1;
      const d = row0 + j + 1;
      pushOrientedTri(outPos, outNorm, outIdx, a, b, c);
      pushOrientedTri(outPos, outNorm, outIdx, a, c, d);
    }

    // Moving tangent rails along both adjacent faces (j=0 and j=arcSteps)
    const a0 = row0 * 3;
    const a1 = row1 * 3;
    tangentRails.push({
      bodyId: solid.bodyId,
      edgeKey: wire.edgeName,
      a: new THREE.Vector3(outPos[a0], outPos[a0 + 1], outPos[a0 + 2]),
      b: new THREE.Vector3(outPos[a1], outPos[a1 + 1], outPos[a1 + 2]),
    });
    const b0 = (row0 + arcSteps) * 3;
    const b1 = (row1 + arcSteps) * 3;
    tangentRails.push({
      bodyId: solid.bodyId,
      edgeKey: wire.edgeName,
      a: new THREE.Vector3(outPos[b0], outPos[b0 + 1], outPos[b0 + 2]),
      b: new THREE.Vector3(outPos[b1], outPos[b1 + 1], outPos[b1 + 2]),
    });
  }

  // Open end-cap arcs & 2-edge miter dividing curves
  const emitRingPolyline = (ringIdx: number, miter: MiterPlane | null, usedMiterArr: boolean[]) => {
    const ringStartVert = baseVert + ringIdx * stride;
    const skipShared = Boolean(miter && !miter.primaryMiterLine && usedMiterArr.length === stride);
    for (let j = 0; j < arcSteps; j += 1) {
      if (skipShared && usedMiterArr[j] && usedMiterArr[j + 1]) continue;
      const va = (ringStartVert + j) * 3;
      const vb = (ringStartVert + j + 1) * 3;
      linePositions.push(outPos[va], outPos[va + 1], outPos[va + 2], outPos[vb], outPos[vb + 1], outPos[vb + 2]);
    }
  };
  if (capStart || startMiter?.emitLine) emitRingPolyline(0, startMiter, startUsedMiter);
  if (capEnd || endMiter?.emitLine) emitRingPolyline(rings.length - 1, endMiter, endUsedMiter);

  // Concave fillets sit in open air, so cap open ends against the corner vertex
  if (!convex && !closed) {
    for (const endIdx of [0, rings.length - 1]) {
      const miter = endIdx === 0 ? startMiter : endMiter;
      if (miter?.origin) continue;
      const cornerIdx = outPos.length / 3;
      const p = rings[endIdx].point;
      outPos.push(p.x, p.y, p.z);
      const dir = miter?.endNormal
        ? miter.endNormal.clone().negate()
        : endIdx === 0
          ? segFrames[0].t.clone().negate()
          : segFrames[segFrames.length - 1].t.clone();
      outNorm.push(dir.x, dir.y, dir.z);

      const ringBase = outPos.length / 3;
      const ringStartVert = baseVert + endIdx * stride;
      for (let j = 0; j <= arcSteps; j += 1) {
        const vi = (ringStartVert + j) * 3;
        outPos.push(outPos[vi], outPos[vi + 1], outPos[vi + 2]);
        outNorm.push(dir.x, dir.y, dir.z);
      }
      for (let j = 0; j < arcSteps; j += 1) {
        pushOrientedTri(outPos, outNorm, outIdx, cornerIdx, ringBase + j, ringBase + j + 1);
      }
    }
  }
}

function emitSphereCornerPatch(
  corner: SphereCornerPatch,
  outPos: number[],
  outNorm: number[],
  outIdx: number[],
) {
  const N = FILLET_ARC_SEGMENTS;
  const base = outPos.length / 3;
  const rowStarts: number[] = [];

  for (let r = 0; r <= N; r += 1) {
    rowStarts.push(base + (r * (r + 1)) / 2);
    const u = r / N;
    const left = slerpUnit(corner.n0, corner.n1, u);
    const right = slerpUnit(corner.n0, corner.n2, u);
    for (let c = 0; c <= r; c += 1) {
      const dir = r === 0 ? corner.n0.clone() : slerpUnit(left, right, c / r);
      outPos.push(
        corner.center.x + dir.x * corner.radius,
        corner.center.y + dir.y * corner.radius,
        corner.center.z + dir.z * corner.radius,
      );
      outNorm.push(dir.x, dir.y, dir.z);
    }
  }

  for (let r = 0; r < N; r += 1) {
    const r0 = rowStarts[r];
    const r1 = rowStarts[r + 1];
    for (let c = 0; c <= r; c += 1) {
      pushOrientedTri(outPos, outNorm, outIdx, r0 + c, r1 + c, r1 + c + 1);
      if (c < r) {
        pushOrientedTri(outPos, outNorm, outIdx, r0 + c, r1 + c + 1, r0 + c + 1);
      }
    }
  }
}

function pushOrientedTri(
  pos: number[],
  norm: number[],
  idx: number[],
  a: number,
  b: number,
  c: number,
) {
  const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
  const abx = pos[b * 3] - ax, aby = pos[b * 3 + 1] - ay, abz = pos[b * 3 + 2] - az;
  const acx = pos[c * 3] - ax, acy = pos[c * 3 + 1] - ay, acz = pos[c * 3 + 2] - az;
  const cx = aby * acz - abz * acy;
  const cy = abz * acx - abx * acz;
  const cz = abx * acy - aby * acx;
  const dot = cx * norm[a * 3] + cy * norm[a * 3 + 1] + cz * norm[a * 3 + 2];
  if (dot < 0) idx.push(a, c, b);
  else idx.push(a, b, c);
}

function polylinePoints(points: Float32Array): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const p = new THREE.Vector3(points[i], points[i + 1], points[i + 2]);
    if (out.length === 0 || out[out.length - 1].distanceToSquared(p) > 1e-10) {
      out.push(p);
    }
  }
  return out;
}

function sharedAndOtherNormals(
  nA1: THREE.Vector3,
  nA2: THREE.Vector3,
  nB1: THREE.Vector3,
  nB2: THREE.Vector3,
): { shared: THREE.Vector3; otherA: THREE.Vector3; otherB: THREE.Vector3 } | null {
  const pairs: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3][] = [
    [nA1, nA2, nB1, nB2],
    [nA1, nA2, nB2, nB1],
    [nA2, nA1, nB1, nB2],
    [nA2, nA1, nB2, nB1],
  ];
  for (const [sA, oA, sB, oB] of pairs) {
    if (sA.dot(sB) > 0.985) {
      return {
        shared: sA.clone().add(sB).normalize(),
        otherA: oA.clone(),
        otherB: oB.clone(),
      };
    }
  }
  return null;
}

function isPointInWedge(qx: number, qy: number, qz: number, w: WedgeRef): boolean {
  const tAx = w.c.x + w.nA.x * w.radius;
  const tAy = w.c.y + w.nA.y * w.radius;
  const tAz = w.c.z + w.nA.z * w.radius;
  let uAx = w.p.x - tAx;
  let uAy = w.p.y - tAy;
  let uAz = w.p.z - tAz;
  const uALen = Math.hypot(uAx, uAy, uAz);
  if (uALen > 1e-6) {
    uAx /= uALen;
    uAy /= uALen;
    uAz /= uALen;
    if ((qx - tAx) * uAx + (qy - tAy) * uAy + (qz - tAz) * uAz < -1e-3) return false;
  }

  const tBx = w.c.x + w.nB.x * w.radius;
  const tBy = w.c.y + w.nB.y * w.radius;
  const tBz = w.c.z + w.nB.z * w.radius;
  let uBx = w.p.x - tBx;
  let uBy = w.p.y - tBy;
  let uBz = w.p.z - tBz;
  const uBLen = Math.hypot(uBx, uBy, uBz);
  if (uBLen > 1e-6) {
    uBx /= uBLen;
    uBy /= uBLen;
    uBz /= uBLen;
    if ((qx - tBx) * uBx + (qy - tBy) * uBy + (qz - tBz) * uBz < -1e-3) return false;
  }

  const dx = qx - w.c.x;
  const dy = qy - w.c.y;
  const dz = qz - w.c.z;
  const proj = dx * w.t.x + dy * w.t.y + dz * w.t.z;
  const rx = dx - w.t.x * proj;
  const ry = dy - w.t.y * proj;
  const rz = dz - w.t.z * proj;
  const limitR = Math.max(0, w.radius - 1e-3);
  return rx * rx + ry * ry + rz * rz >= limitR * limitR;
}

function findEndFaceNormal(
  solid: TessellatedSolid,
  faceA: TessellatedFaceMesh,
  faceB: TessellatedFaceMesh,
  nA: THREE.Vector3,
  nB: THREE.Vector3,
  point: THREE.Vector3,
  dirAway: THREE.Vector3,
): THREE.Vector3 | null {
  const unique: THREE.Vector3[] = [];
  for (const face of solid.faces) {
    if (face === faceA || face === faceB) continue;
    if (faceDistSqToPoint(face, point) > 0.05 * 0.05) continue;
    const nEnd = faceNormalNear(face, point);
    if (nEnd.dot(nA) > 0.99 || nEnd.dot(nB) > 0.99) continue;
    if (dirAway.dot(nEnd) >= -0.05) continue;
    if (!unique.some((u) => u.dot(nEnd) > 0.995)) {
      unique.push(nEnd);
    }
  }
  return unique.length === 1 ? unique[0] : null;
}

function projectPerp(n: THREE.Vector3, tangent: THREE.Vector3): THREE.Vector3 | null {
  const projected = n.clone().addScaledVector(tangent, -n.dot(tangent));
  if (projected.lengthSq() < 1e-6) return null;
  return projected.normalize();
}

function slerpUnit(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const dot = Math.max(-1, Math.min(1, a.dot(b)));
  const omega = Math.acos(dot);
  if (omega < 1e-4) {
    return a.clone().lerp(b, t).normalize();
  }
  const sinOmega = Math.sin(omega);
  const s0 = Math.sin((1 - t) * omega) / sinOmega;
  const s1 = Math.sin(t * omega) / sinOmega;
  return a.clone().multiplyScalar(s0).addScaledVector(b, s1).normalize();
}

interface CylinderSurfaceInfo {
  origin: THREE.Vector3;
  axis: THREE.Vector3;
  radius: number;
  radialSign: 1 | -1;
}

function extractCylinderSurface(
  face: TessellatedFaceMesh,
  samplePt: THREE.Vector3,
  sampleNormal: THREE.Vector3,
): CylinderSurfaceInfo | null {
  if (face.geomType !== 'cylinder') return null;
  if (face.cylinder) {
    const origin = new THREE.Vector3(...face.cylinder.origin);
    const axis = new THREE.Vector3(...face.cylinder.axis).normalize();
    const dp = samplePt.clone().sub(origin);
    const perp = dp.addScaledVector(axis, -dp.dot(axis));
    const radialSign: 1 | -1 = perp.dot(sampleNormal) >= 0 ? 1 : -1;
    return { origin, axis, radius: face.cylinder.radius, radialSign };
  }
  // Fallback estimation from tessellated vertices & normals (e.g. cached GCM1 meshes)
  const pos = face.positions;
  const norm = face.normals;
  const vCount = Math.floor(Math.min(pos.length, norm.length) / 3);
  if (vCount < 3) return null;
  const n0 = new THREE.Vector3(norm[0], norm[1], norm[2]);
  if (n0.lengthSq() < 1e-8) return null;
  n0.normalize();
  let bestCrossSq = 0;
  let bestIdx = -1;
  const nk = new THREE.Vector3();
  const cr = new THREE.Vector3();
  for (let i = 1; i < vCount; i += 1) {
    nk.set(norm[i * 3], norm[i * 3 + 1], norm[i * 3 + 2]);
    const nl = nk.length();
    if (nl < 1e-4) continue;
    nk.divideScalar(nl);
    cr.crossVectors(n0, nk);
    const cs = cr.lengthSq();
    if (cs > bestCrossSq) {
      bestCrossSq = cs;
      bestIdx = i;
    }
  }
  if (bestIdx < 0 || bestCrossSq < 1e-4) return null;
  nk.set(norm[bestIdx * 3], norm[bestIdx * 3 + 1], norm[bestIdx * 3 + 2]).normalize();
  const axis = new THREE.Vector3().crossVectors(n0, nk).normalize();
  const p0 = new THREE.Vector3(pos[0], pos[1], pos[2]);
  const pk = new THREE.Vector3(pos[bestIdx * 3], pos[bestIdx * 3 + 1], pos[bestIdx * 3 + 2]);
  const p0p = p0.addScaledVector(axis, -p0.dot(axis));
  const pkp = pk.addScaledVector(axis, -pk.dot(axis));
  const n0p = projectPerp(n0, axis);
  const nkp = projectPerp(nk, axis);
  if (!n0p || !nkp) return null;
  const d = pkp.clone().sub(p0p);
  const dot01 = n0p.dot(nkp);
  const det = 1 - dot01 * dot01;
  if (det < 1e-4) return null;
  const s = (d.dot(n0p) - d.dot(nkp) * dot01) / det;
  const origin = p0p.clone().addScaledVector(n0p, s);
  const radius = origin.distanceTo(p0p);
  if (!(radius > 1e-5)) return null;
  const dp = samplePt.clone().sub(origin);
  const perp = dp.addScaledVector(axis, -dp.dot(axis));
  const radialSign: 1 | -1 = perp.dot(sampleNormal) >= 0 ? 1 : -1;
  return { origin, axis, radius, radialSign };
}

function cylNormalPerp(
  c: THREE.Vector3,
  cyl: CylinderSurfaceInfo,
  tangent: THREE.Vector3,
): THREE.Vector3 | null {
  const dp = c.clone().sub(cyl.origin);
  dp.addScaledVector(cyl.axis, -dp.dot(cyl.axis));
  if (dp.lengthSq() < 1e-10) return null;
  dp.normalize().multiplyScalar(cyl.radialSign);
  return projectPerp(dp, tangent);
}

function solveFilletFrame(
  p: THREE.Vector3,
  t: THREE.Vector3,
  nA: THREE.Vector3,
  nB: THREE.Vector3,
  convex: boolean,
  radius: number,
  cylA: CylinderSurfaceInfo | null,
  cylB: CylinderSurfaceInfo | null,
  pinnedShelfOffset: THREE.Vector3 | null = null,
): { c: THREE.Vector3; nA: THREE.Vector3; nB: THREE.Vector3 } | null {
  const dot = Math.max(-0.999, Math.min(0.999, nA.dot(nB)));
  const air = nA.clone().add(nB);
  if (air.lengthSq() < 1e-6) return null;
  air.normalize();
  const halfCos = Math.max(0.02, Math.cos(Math.acos(dot) * 0.5));
  const centerDist = radius / halfCos;
  const k = convex ? -1 : 1;
  const cFlat = p.clone().addScaledVector(air, k * centerDist);

  if (!cylA && !cylB) {
    return { c: cFlat, nA, nB };
  }

  // One cylindrical face + one planar face: exact line-cylinder intersection in the cross-section plane.
  if (Boolean(cylA) !== Boolean(cylB)) {
    const cyl = (cylA ?? cylB)!;
    const isACyl = Boolean(cylA);
    const nPlane = isACyl ? nB : nA;
    const nCylEdge = isACyl ? nA : nB;
    const targetR = cyl.radius + cyl.radialSign * k * radius;
    if (!(targetR > 1e-4)) {
      return null;
    }
    const L = new THREE.Vector3().crossVectors(t, nPlane);
    if (L.lengthSq() < 1e-8) return { c: cFlat, nA, nB };
    L.normalize();
    const Q = p.clone().addScaledVector(nPlane, k * radius);
    const q0 = Q.clone().sub(cyl.origin);
    q0.addScaledVector(cyl.axis, -q0.dot(cyl.axis));
    const l0 = L.clone().addScaledVector(cyl.axis, -L.dot(cyl.axis));
    const a = l0.lengthSq();
    const b = q0.dot(l0);
    const cCoef = q0.lengthSq() - targetR * targetR;
    const disc = b * b - a * cCoef;
    if (a > 1e-8 && disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      let bestC: THREE.Vector3 | null = null;
      let bestNCyl: THREE.Vector3 | null = null;
      let bestScore = Infinity;
      for (const u of [(-b - sqrtD) / a, (-b + sqrtD) / a]) {
        const cand = Q.clone().addScaledVector(L, u);
        const nc = cylNormalPerp(cand, cyl, t);
        if (!nc) continue;
        const alignPenalty = nc.dot(nCylEdge) < 0 ? 1e6 : 0;
        const score = cand.distanceToSquared(cFlat) + alignPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestC = cand;
          bestNCyl = nc;
        }
      }
      if (bestC && bestNCyl && bestNCyl.dot(nPlane) > -0.999) {
        if (!convex && cyl.radialSign === 1 && pinnedShelfOffset) {
          const shelfLen = pinnedShelfOffset.length();
          if (shelfLen > 1e-3) {
            const uShelf = pinnedShelfOffset.clone().divideScalar(shelfLen);
            const tPlaneUnc = bestC.clone().addScaledVector(nPlane, -radius);
            if (tPlaneUnc.clone().sub(p).dot(uShelf) > shelfLen) {
              const pPin = p.clone().add(pinnedShelfOffset);
              const axAtP = cyl.origin.clone().addScaledVector(cyl.axis, pPin.clone().sub(cyl.origin).dot(cyl.axis));
              const D = pPin.clone().sub(axAtP);
              D.addScaledVector(cyl.axis, -D.dot(cyl.axis));
              const dLen = D.length();
              if (dLen > cyl.radius + 1e-3) {
                const uAx = D.divideScalar(dLen);
                const pAx = new THREE.Vector3().crossVectors(t, uAx);
                if (pAx.lengthSq() > 1e-8) {
                  pAx.normalize();
                  if (pAx.dot(nPlane) < 0) pAx.negate();
                  const dAlong = (targetR * targetR - radius * radius + dLen * dLen) / (2 * dLen);
                  const hSq = targetR * targetR - dAlong * dAlong;
                  if (hSq > 1e-8) {
                    const cPin = axAtP.clone().addScaledVector(uAx, dAlong).addScaledVector(pAx, Math.sqrt(hSq));
                    const ncPin = cylNormalPerp(cPin, cyl, t);
                    const nPin = cPin.clone().sub(pPin).divideScalar(radius);
                    if (ncPin && nPin.lengthSq() > 1e-6 && ncPin.dot(nPin) > -0.999) {
                      nPin.normalize();
                      return {
                        c: cPin,
                        nA: isACyl ? ncPin : nPin,
                        nB: isACyl ? nPin : ncPin,
                      };
                    }
                  }
                }
              }
            }
          }
        }
        return {
          c: bestC,
          nA: isACyl ? bestNCyl : nPlane,
          nB: isACyl ? nPlane : bestNCyl,
        };
      }
    }
    return { c: cFlat, nA, nB };
  }

  // Two cylindrical faces: 2D Newton refinement in the cross-section plane perpendicular to `t`.
  const cA = cylA!;
  const cB = cylB!;
  const rA = cA.radius + cA.radialSign * k * radius;
  const rB = cB.radius + cB.radialSign * k * radius;
  if (!(rA > 1e-4) || !(rB > 1e-4)) return null;

  const e1 = nA.clone();
  const e2 = new THREE.Vector3().crossVectors(t, e1).normalize();
  const cCur = cFlat.clone();
  for (let iter = 0; iter < 8; iter += 1) {
    const dpA = cCur.clone().sub(cA.origin);
    dpA.addScaledVector(cA.axis, -dpA.dot(cA.axis));
    const dA = dpA.length();
    const dpB = cCur.clone().sub(cB.origin);
    dpB.addScaledVector(cB.axis, -dpB.dot(cB.axis));
    const dB = dpB.length();
    if (dA < 1e-8 || dB < 1e-8) break;
    const f1 = dA - rA;
    const f2 = dB - rB;
    if (Math.abs(f1) < 1e-5 && Math.abs(f2) < 1e-5) break;
    const gA = dpA.divideScalar(dA);
    const gB = dpB.divideScalar(dB);
    const j11 = gA.dot(e1), j12 = gA.dot(e2);
    const j21 = gB.dot(e1), j22 = gB.dot(e2);
    const det = j11 * j22 - j12 * j21;
    if (Math.abs(det) < 1e-6) break;
    const du1 = (-f1 * j22 + f2 * j12) / det;
    const du2 = (-j11 * f2 + j21 * f1) / det;
    cCur.addScaledVector(e1, du1).addScaledVector(e2, du2);
  }
  const nACon = cylNormalPerp(cCur, cA, t);
  const nBCon = cylNormalPerp(cCur, cB, t);
  if (nACon && nBCon && nACon.dot(nA) > 0 && nBCon.dot(nB) > 0) {
    return { c: cCur, nA: nACon, nB: nBCon };
  }
  return { c: cFlat, nA, nB };
}

function faceObstacleDistance(
  edge: TessellatedEdgeWire,
  solid: TessellatedSolid,
  mid: THREE.Vector3,
  tan: THREE.Vector3,
  face: TessellatedFaceMesh,
  normal: THREE.Vector3,
  inDir: THREE.Vector3,
  edgeLen: number,
  pStart: THREE.Vector3,
  pEnd: THREE.Vector3,
): number {
  let minObs = Infinity;
  const maxTanAbs = edgeLen * 0.55 + 0.5;
  const cornerEpsSq = 0.08 * 0.08;
  const q = new THREE.Vector3();
  const rel = new THREE.Vector3();

  for (const other of solid.edges) {
    if (other.edgeName === edge.edgeName || other.points.length < 6) continue;
    const oPts = other.points;
    const oCount = Math.floor(oPts.length / 3);
    const sDistSq =
      (oPts[0]! - pStart.x) ** 2 + (oPts[1]! - pStart.y) ** 2 + (oPts[2]! - pStart.z) ** 2;
    const sEndSq =
      (oPts[0]! - pEnd.x) ** 2 + (oPts[1]! - pEnd.y) ** 2 + (oPts[2]! - pEnd.z) ** 2;
    const lastIdx = (oCount - 1) * 3;
    const eStartSq =
      (oPts[lastIdx]! - pStart.x) ** 2 + (oPts[lastIdx + 1]! - pStart.y) ** 2 + (oPts[lastIdx + 2]! - pStart.z) ** 2;
    const eEndSq =
      (oPts[lastIdx]! - pEnd.x) ** 2 + (oPts[lastIdx + 1]! - pEnd.y) ** 2 + (oPts[lastIdx + 2]! - pEnd.z) ** 2;
    if (sDistSq < cornerEpsSq || sEndSq < cornerEpsSq || eStartSq < cornerEpsSq || eEndSq < cornerEpsSq) {
      continue;
    }

    const namedOnFace = face.faceName.length > 0 && other.edgeName.includes(face.faceName);
    if (!namedOnFace) {
      const mIdx = Math.floor(oCount / 2) * 3;
      const onPlane = [0, mIdx, lastIdx].every((idx) => {
        const dx = oPts[idx]! - mid.x;
        const dy = oPts[idx + 1]! - mid.y;
        const dz = oPts[idx + 2]! - mid.z;
        return Math.abs(dx * normal.x + dy * normal.y + dz * normal.z) < 0.08;
      });
      if (!onPlane) continue;
    }

    for (let i = 0; i + 2 < oPts.length; i += 3) {
      q.set(oPts[i]!, oPts[i + 1]!, oPts[i + 2]!);
      rel.subVectors(q, mid);
      if (Math.abs(rel.dot(tan)) > maxTanAbs) continue;
      const proj = rel.dot(inDir);
      if (proj > 0.05 && proj < minObs) {
        minObs = proj;
      }
    }
  }
  return minObs;
}

function pointToSegmentDistSq(
  p: THREE.Vector3,
  a: THREE.Vector3,
  b: THREE.Vector3,
): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq < 1e-12) return p.distanceToSquared(a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / lenSq));
  const dx = p.x - (a.x + abx * t);
  const dy = p.y - (a.y + aby * t);
  const dz = p.z - (a.z + abz * t);
  return dx * dx + dy * dy + dz * dz;
}

function closedLoopFaceBoundaryDistance(
  edge: TessellatedEdgeWire,
  vecPts: readonly THREE.Vector3[],
  solid: TessellatedSolid,
  mid: THREE.Vector3,
  face: TessellatedFaceMesh,
  normal: THREE.Vector3,
): number {
  // Check that the closed loop actually lies in this face's plane (e.g., top face around a hole
  // or boss cap, not the perpendicular cylindrical side wall).
  let maxPlaneDev = 0;
  const step = Math.max(1, Math.floor(vecPts.length / 16));
  for (let i = 0; i < vecPts.length; i += step) {
    const p = vecPts[i]!;
    const dev = Math.abs((p.x - mid.x) * normal.x + (p.y - mid.y) * normal.y + (p.z - mid.z) * normal.z);
    if (dev > maxPlaneDev) maxPlaneDev = dev;
  }
  if (maxPlaneDev > 0.08) return Infinity;

  let minDistSq = Infinity;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (const other of solid.edges) {
    if (other.edgeName === edge.edgeName || other.points.length < 6) continue;
    const oPts = other.points;
    const oCount = Math.floor(oPts.length / 3);
    const namedOnFace = face.faceName.length > 0 && other.edgeName.includes(face.faceName);
    if (!namedOnFace) {
      const mIdx = Math.floor(oCount / 2) * 3;
      const lastIdx = (oCount - 1) * 3;
      const onPlane = [0, mIdx, lastIdx].every((idx) => {
        const dx = oPts[idx]! - mid.x;
        const dy = oPts[idx + 1]! - mid.y;
        const dz = oPts[idx + 2]! - mid.z;
        return Math.abs(dx * normal.x + dy * normal.y + dz * normal.z) < 0.08;
      });
      if (!onPlane) continue;
    }

    for (let j = 0; j + 5 < oPts.length; j += 3) {
      a.set(oPts[j]!, oPts[j + 1]!, oPts[j + 2]!);
      b.set(oPts[j + 3]!, oPts[j + 4]!, oPts[j + 5]!);
      for (let i = 0; i < vecPts.length; i += step) {
        const dSq = pointToSegmentDistSq(vecPts[i]!, a, b);
        if (dSq > 1e-4 && dSq < minDistSq) {
          minDistSq = dSq;
        }
      }
    }
  }
  return Number.isFinite(minDistSq) ? Math.sqrt(minDistSq) : Infinity;
}

function edgeMeshBounds(
  edges: readonly { body: string; name: string }[],
  solids: readonly TessellatedSolid[],
  faceSpanFactor: number,
  useTanHalf: boolean,
): number {
  if (edges.length === 0 || solids.length === 0) return Infinity;
  let safe = Infinity;

  for (const ref of edges) {
    const solid = solids.find((s) => s.bodyId === ref.body);
    if (!solid) continue;
    const edge = solid.edges.find((e) => e.edgeName === ref.name);
    if (!edge || edge.points.length < 6) continue;

    const pts = edge.points;
    const vecPts: THREE.Vector3[] = [];
    let edgeLen = 0;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const p = new THREE.Vector3(pts[i]!, pts[i + 1]!, pts[i + 2]!);
      if (vecPts.length > 0) edgeLen += p.distanceTo(vecPts[vecPts.length - 1]!);
      vecPts.push(p);
    }
    if (edgeLen < 1e-4 || vecPts.length < 2) continue;

    const midTan = polylineMidpointAndTangent(vecPts);
    if (!midTan) continue;
    const { point: mid, tangent: tan } = midTan;

    const { faceA, faceB } = adjacentEdgeFaces(edge.edgeName, solid, mid, tan);
    if (!faceA || !faceB) continue;

    const nA = faceNormalNear(faceA, mid);
    const nB = faceNormalNear(faceB, mid);
    if (!nA || !nB) continue;

    const dot = Math.max(-0.999, Math.min(0.999, nA.dot(nB)));
    const halfAngle = (Math.PI - Math.acos(dot)) * 0.5;
    const tanHalf = Math.tan(halfAngle);
    if (!(tanHalf > 1e-3)) continue;
    const factor = useTanHalf ? tanHalf : 1;

    // 1. Short-edge / miter self-intersection bound
    safe = Math.min(safe, edgeLen * 0.45 * factor);

    const pStart = new THREE.Vector3(pts[0]!, pts[1]!, pts[2]!);
    const pEnd = new THREE.Vector3(pts[pts.length - 3]!, pts[pts.length - 2]!, pts[pts.length - 1]!);
    const isClosedLoop = vecPts.length >= 6 && pStart.distanceTo(pEnd) < 1e-2;

    // 1b. Acute shared-vertex miter amplification: when two selected edges meet at a
    // sharp angle alpha (< 90°), the miter extends R / tan(alpha / 2) past the vertex.
    // Tighten the safe mesh bound by tan(alpha / 2) so B-Rep preview takes over before
    // the fake swept-pipe miter pops out into holes or past adjacent faces.
    let miterScale = 1;
    if (!isClosedLoop && edges.length > 1) {
      const tStart = vecPts[1]!.clone().sub(pStart).normalize();
      const tEnd = vecPts[vecPts.length - 2]!.clone().sub(pEnd).normalize();
      for (const otherRef of edges) {
        if (otherRef === ref || otherRef.body !== ref.body) continue;
        const otherEdge = solid.edges.find((e) => e.edgeName === otherRef.name);
        if (!otherEdge || otherEdge.points.length < 6) continue;
        const oPts = otherEdge.points;
        const oStart = new THREE.Vector3(oPts[0]!, oPts[1]!, oPts[2]!);
        const oEnd = new THREE.Vector3(oPts[oPts.length - 3]!, oPts[oPts.length - 2]!, oPts[oPts.length - 1]!);
        const oTStart = new THREE.Vector3(oPts[3]! - oStart.x, oPts[4]! - oStart.y, oPts[5]! - oStart.z).normalize();
        const oTEnd = new THREE.Vector3(
          oPts[oPts.length - 6]! - oEnd.x,
          oPts[oPts.length - 5]! - oEnd.y,
          oPts[oPts.length - 4]! - oEnd.z,
        ).normalize();
        for (const [ptA, dirA] of [
          [pStart, tStart],
          [pEnd, tEnd],
        ] as const) {
          for (const [ptB, dirB] of [
            [oStart, oTStart],
            [oEnd, oTEnd],
          ] as const) {
            if (ptA.distanceToSquared(ptB) < 0.04) {
              const alpha = Math.acos(Math.max(-1, Math.min(1, dirA.dot(dirB))));
              if (alpha > 1e-3 && alpha < Math.PI * 0.5) {
                miterScale = Math.min(miterScale, Math.tan(alpha * 0.5));
              }
            }
          }
        }
      }
    }

    // 2. Adjacent face width overshoot & interior obstacle (holes, slots, bosses) bounds
    const faceGeometry = (face: TessellatedFaceMesh, normal: THREE.Vector3) => {
      if (isClosedLoop) {
        const boundary = closedLoopFaceBoundaryDistance(edge, vecPts, solid, mid, face, normal);
        if (Number.isFinite(boundary)) {
          return { span: boundary, obstacle: boundary };
        }
      }
      const inDir = new THREE.Vector3().crossVectors(tan, normal);
      if (inDir.lengthSq() < 1e-8) return { span: Infinity, obstacle: Infinity };
      inDir.normalize();
      const fPos = face.positions;
      let sumProj = 0;
      let vCount = 0;
      for (let i = 0; i + 2 < fPos.length; i += 3) {
        sumProj += (fPos[i]! - mid.x) * inDir.x + (fPos[i + 1]! - mid.y) * inDir.y + (fPos[i + 2]! - mid.z) * inDir.z;
        vCount += 1;
      }
      if (vCount === 0) return { span: Infinity, obstacle: Infinity };
      if (sumProj < 0) inDir.negate();
      let maxSpan = 0;
      for (let i = 0; i + 2 < fPos.length; i += 3) {
        const proj = (fPos[i]! - mid.x) * inDir.x + (fPos[i + 1]! - mid.y) * inDir.y + (fPos[i + 2]! - mid.z) * inDir.z;
        if (proj > maxSpan) maxSpan = proj;
      }
      const span = maxSpan > 1e-3 ? maxSpan : Infinity;
      const obstacle = faceObstacleDistance(edge, solid, mid, tan, face, normal, inDir, edgeLen, pStart, pEnd);
      return { span, obstacle };
    };

    const gA = faceGeometry(faceA, nA);
    const gB = faceGeometry(faceB, nB);
    const minSpan = Math.min(gA.span, gB.span);
    if (Number.isFinite(minSpan)) {
      safe = Math.min(safe, minSpan * faceSpanFactor * factor * miterScale);
    }
    const minObstacle = Math.min(gA.obstacle, gB.obstacle);
    if (Number.isFinite(minObstacle)) {
      safe = Math.min(safe, minObstacle * 0.96 * factor * miterScale);
    }

    // 3. Existing adjacent fillet / curved corner rolling-ball bound
    if (faceA.filletRadius != null && faceA.filletRadius > 0) {
      safe = Math.min(safe, faceA.filletRadius * 0.85);
    }
    if (faceB.filletRadius != null && faceB.filletRadius > 0) {
      safe = Math.min(safe, faceB.filletRadius * 0.85);
    }

    for (const face of solid.faces) {
      if (face === faceA || face === faceB) continue;
      if (face.filletRadius == null || !(face.filletRadius > 0)) continue;
      if (faceDistSqToPoint(face, pStart) < 0.04 || faceDistSqToPoint(face, pEnd) < 0.04) {
        safe = Math.min(safe, face.filletRadius * 0.9);
      }
    }
  }

  return safe;
}

/**
 * Computes the largest fillet radius (in mm) where the fast 60 fps swept-pipe mesh preview
 * stays cleanly inside the adjacent faces without poking out, covering holes/features, or
 * rolling over an existing adjacent fillet corner. Above this radius, switch to B-Rep preview.
 */
export function filletMeshSafeRadius(
  edges: readonly FilletEdgeRef[],
  solids: readonly TessellatedSolid[],
): number {
  return edgeMeshBounds(edges, solids, 0.88, true);
}

/**
 * Computes the largest chamfer setback distance (in mm) where the fast 60 fps chamfer mesh
 * strip stays cleanly inside the adjacent faces without covering holes/features or rolling
 * past outer face bounds. Above this distance, switch to B-Rep preview.
 */
export function chamferMeshSafeDistance(
  edges: readonly { body: string; name: string }[],
  solids: readonly TessellatedSolid[],
): number {
  return edgeMeshBounds(edges, solids, 0.92, false);
}
