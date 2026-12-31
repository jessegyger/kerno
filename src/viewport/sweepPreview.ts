import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { SKETCH_HIGHLIGHT_WIDTH, sketchHighlightColor } from '../sketch/style';
import { totalPathLength, trimPolylineByLength } from '../solid/pathPick';
import type { PrimitiveOperation, Vec3 } from '../solid/sphere';
import type { SweepProfileFrame } from '../solid/sweep';
import { alignSweepPolylinePoints } from '../solid/sweepAlign';
import { attachPrimitivePreviewEdges, createPrimitivePreviewMaterial } from './primitivePreviewStyle';

export interface SweepPreviewSpec {
  mode: 'pick-path' | 'preview';
  profileUv?: [number, number][];
  profileFrame?: SweepProfileFrame;
  points: Vec3[];
  closed?: boolean;
  distance?: number;
  twistDeg?: number;
  taperDeg?: number;
  operation?: PrimitiveOperation;
  resolution?: THREE.Vector2;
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

function buildSweepGeometry(
  profileUv: [number, number][],
  rawPoints: Vec3[],
  closed: boolean,
  twistDeg: number,
  taperDeg = 0,
  profileFrame?: SweepProfileFrame,
  anchor?: Vec3,
): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  for (const p of rawPoints) {
    const v = new THREE.Vector3(p[0], p[1], p[2]);
    if (pts.length === 0 || pts[pts.length - 1].distanceToSquared(v) > 1e-8) {
      pts.push(v);
    }
  }
  if (closed && pts.length > 2 && pts[0].distanceToSquared(pts[pts.length - 1]) < 1e-6) {
    pts.pop();
  }
  if (pts.length < 2 || profileUv.length < 3) return new THREE.BufferGeometry();

  const n = pts.length;
  const segCount = closed ? n : n - 1;
  const edgeDirs: THREE.Vector3[] = [];
  const edgeLens: number[] = [];
  let sweptLen = 0;
  for (let e = 0; e < segCount; e += 1) {
    const d = pts[(e + 1) % n].clone().sub(pts[e]);
    const len = d.length();
    edgeLens.push(len);
    sweptLen += len;
    if (len < 1e-8) edgeDirs.push(new THREE.Vector3(0, 0, 1));
    else edgeDirs.push(d.divideScalar(len));
  }
  const t0 = edgeDirs[0];

  // Express profile coordinates in the initial cross-section frame (n0, b0) perpendicular to t0.
  // When profileFrame + anchor are known, preserve the profile's exact 3D position and orientation
  // relative to the path; otherwise fall back to bbox-centered XY.
  let prof: [number, number][];
  let n0: THREE.Vector3;
  let b0: THREE.Vector3;
  let profR = 1;

  if (profileFrame && anchor) {
    const pOrigin = new THREE.Vector3(...profileFrame.origin);
    const pX = new THREE.Vector3(...profileFrame.x).normalize();
    const pY = new THREE.Vector3(...profileFrame.y).normalize();
    const pN = new THREE.Vector3(...profileFrame.normal).normalize();
    const anchorV = new THREE.Vector3(...anchor);
    const flip = pN.dot(t0) < 0 ? -1 : 1;
    const pNAligned = pN.clone().multiplyScalar(flip);
    const pYAligned = pY.clone().multiplyScalar(flip);
    const qAlign = new THREE.Quaternion().setFromUnitVectors(pNAligned, t0);
    n0 = pX.clone().applyQuaternion(qAlign).normalize();
    b0 = pYAligned.clone().applyQuaternion(qAlign).normalize();

    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    prof = profileUv.map(([u, v]) => {
      const worldPt = pOrigin.clone().addScaledVector(pX, u).addScaledVector(pY, v);
      const rel = worldPt.sub(anchorV);
      const lu = rel.dot(pX);
      const lv = rel.dot(pYAligned);
      if (lu < minU) minU = lu;
      if (lu > maxU) maxU = lu;
      if (lv < minV) minV = lv;
      if (lv > maxV) maxV = lv;
      return [lu, lv] as [number, number];
    });
    profR = Math.max(0.5, Math.max(maxU - minU, maxV - minV) * 0.5);
  } else {
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const [u, v] of profileUv) {
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const cu = (minU + maxU) * 0.5;
    const cv = (minV + maxV) * 0.5;
    prof = profileUv.map(([u, v]) => [u - cu, v - cv]);
    profR = Math.max(0.5, Math.max(maxU - minU, maxV - minV) * 0.5);
    const ref = Math.abs(t0.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    n0 = new THREE.Vector3().crossVectors(ref, t0).normalize();
    b0 = new THREE.Vector3().crossVectors(t0, n0).normalize();
  }

  // Ensure CCW winding in (n0, b0) so outward normals point away from the solid
  let area2 = 0;
  for (let i = 0; i < prof.length; i += 1) {
    const a = prof[i];
    const b = prof[(i + 1) % prof.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (area2 < 0) prof.reverse();

  // Carry a parallel-transported (RMF) frame per path segment
  const edgeN: THREE.Vector3[] = [n0];
  const edgeB: THREE.Vector3[] = [b0];
  const rotQ = new THREE.Quaternion();
  for (let e = 1; e < segCount; e += 1) {
    rotQ.setFromUnitVectors(edgeDirs[e - 1], edgeDirs[e]);
    const ne = edgeN[e - 1].clone().applyQuaternion(rotQ).normalize();
    const be = new THREE.Vector3().crossVectors(edgeDirs[e], ne).normalize();
    ne.crossVectors(be, edgeDirs[e]).normalize();
    edgeN.push(ne);
    edgeB.push(be);
  }

  // Cumulative arc-length fraction at each vertex for twist & taper
  const cumFrac: number[] = [0];
  let accLen = 0;
  for (let e = 0; e < segCount; e += 1) {
    accLen += edgeLens[e];
    cumFrac.push(sweptLen > 1e-6 ? accLen / sweptLen : (e + 1) / segCount);
  }

  const m = prof.length;
  const twistRad = (twistDeg * Math.PI) / 180;
  const taper = Math.max(-60, Math.min(60, taperDeg));
  const endScale =
    Math.abs(taper) > 1e-4
      ? Math.max(0.05, 1 + (sweptLen * Math.tan((taper * Math.PI) / 180)) / profR)
      : 1;

  // Evaluate a mitered cross-section ring at vertex `vIdx` using edge `edgeIdx`'s frame.
  // At any corner where incoming edge `eIn` meets outgoing edge `eOut`, each profile point is
  // projected along `edgeDirs[edgeIdx]` onto the bisector miter plane so 90° corners connect
  // cleanly at exact miter points without pinching.
  const evalRing = (vIdx: number, edgeIdx: number, frac: number): THREE.Vector3[] => {
    const sc = 1 + (endScale - 1) * frac;
    const tw = frac * twistRad;
    const cosT = Math.cos(tw) * sc;
    const sinT = Math.sin(tw) * sc;
    const p = pts[vIdx];
    const tEdge = edgeDirs[edgeIdx];
    const ni = edgeN[edgeIdx];
    const bi = edgeB[edgeIdx];

    let miterN: THREE.Vector3 | null = null;
    const hasCorner = closed || (vIdx > 0 && vIdx < n - 1);
    if (hasCorner) {
      const eIn = (vIdx - 1 + segCount) % segCount;
      const eOut = vIdx % segCount;
      const tIn = edgeDirs[eIn];
      const tOut = edgeDirs[eOut];
      if (tIn.dot(tOut) < 0.9999) {
        const sum = tIn.clone().add(tOut);
        if (sum.lengthSq() > 1e-8) {
          miterN = sum.normalize();
        }
      }
    }

    const denom = miterN ? Math.max(0.25, Math.abs(tEdge.dot(miterN))) : 1;
    const denomSign = miterN && tEdge.dot(miterN) < 0 ? -1 : 1;
    const ring: THREE.Vector3[] = [];
    for (let j = 0; j < m; j += 1) {
      const pu = prof[j][0] * cosT - prof[j][1] * sinT;
      const pv = prof[j][0] * sinT + prof[j][1] * cosT;
      const ox = ni.x * pu + bi.x * pv;
      const oy = ni.y * pu + bi.y * pv;
      const oz = ni.z * pu + bi.z * pv;
      let s = 0;
      if (miterN) {
        const num = ox * miterN.x + oy * miterN.y + oz * miterN.z;
        s = -num / (denom * denomSign);
      }
      ring.push(new THREE.Vector3(p.x + ox + tEdge.x * s, p.y + oy + tEdge.y * s, p.z + oz + tEdge.z * s));
    }
    return ring;
  };

  // Emit quads sharing vertices across smooth path joints (for silky-smooth shading with zero
  // diagonal facet seams), while splitting rings only at true sharp corners (> ~18 deg).
  const SMOOTH_COS = 0.95; // ~18 deg
  const isSharpVertex = (vIdx: number): boolean => {
    if (!closed && (vIdx === 0 || vIdx === n - 1)) return true;
    const eIn = (vIdx - 1 + segCount) % segCount;
    const eOut = vIdx % segCount;
    return edgeDirs[eIn].dot(edgeDirs[eOut]) < SMOOTH_COS;
  };

  // Precompute smooth vertex frames for non-sharp joints by averaging incoming/outgoing RMF frames
  const evalSmoothRing = (vIdx: number, frac: number): THREE.Vector3[] => {
    const eIn = (vIdx - 1 + segCount) % segCount;
    const eOut = vIdx % segCount;
    const sc = 1 + (endScale - 1) * frac;
    const tw = frac * twistRad;
    const cosT = Math.cos(tw) * sc;
    const sinT = Math.sin(tw) * sc;
    const p = pts[vIdx];
    const tAvg = edgeDirs[eIn].clone().add(edgeDirs[eOut]);
    if (tAvg.lengthSq() < 1e-8) return evalRing(vIdx, eOut, frac);
    tAvg.normalize();
    const nAvg = edgeN[eIn].clone().add(edgeN[eOut]);
    nAvg.addScaledVector(tAvg, -nAvg.dot(tAvg));
    if (nAvg.lengthSq() < 1e-8) return evalRing(vIdx, eOut, frac);
    nAvg.normalize();
    const bAvg = new THREE.Vector3().crossVectors(tAvg, nAvg).normalize();
    const ring: THREE.Vector3[] = [];
    for (let j = 0; j < m; j += 1) {
      const pu = prof[j][0] * cosT - prof[j][1] * sinT;
      const pv = prof[j][0] * sinT + prof[j][1] * cosT;
      ring.push(
        new THREE.Vector3(
          p.x + nAvg.x * pu + bAvg.x * pv,
          p.y + nAvg.y * pu + bAvg.y * pv,
          p.z + nAvg.z * pu + bAvg.z * pv,
        ),
      );
    }
    return ring;
  };

  const positions: number[] = [];
  const indices: number[] = [];
  const sharedRingBase = new Map<number, number>();
  const pushRing = (ring: THREE.Vector3[]): number => {
    const base = positions.length / 3;
    for (const v of ring) positions.push(v.x, v.y, v.z);
    return base;
  };

  for (let e = 0; e < segCount; e += 1) {
    const vStart = e;
    const vEnd = (e + 1) % n;
    let baseA: number;
    if (!isSharpVertex(vStart) && sharedRingBase.has(vStart)) {
      baseA = sharedRingBase.get(vStart)!;
    } else if (!isSharpVertex(vStart)) {
      baseA = pushRing(evalSmoothRing(vStart, cumFrac[e]));
      sharedRingBase.set(vStart, baseA);
    } else {
      baseA = pushRing(evalRing(vStart, e, cumFrac[e]));
    }

    let baseB: number;
    if (!isSharpVertex(vEnd) && sharedRingBase.has(vEnd)) {
      baseB = sharedRingBase.get(vEnd)!;
    } else if (!isSharpVertex(vEnd)) {
      baseB = pushRing(evalSmoothRing(vEnd, cumFrac[e + 1]));
      sharedRingBase.set(vEnd, baseB);
    } else {
      baseB = pushRing(evalRing(vEnd, e, cumFrac[e + 1]));
    }

    for (let j = 0; j < m; j += 1) {
      const jNext = (j + 1) % m;
      indices.push(baseA + j, baseA + jNext, baseB + jNext, baseA + j, baseB + jNext, baseB + j);
    }
  }

  if (!closed) {
    const shapePts = prof.map(([u, v]) => new THREE.Vector2(u, v));
    const tris = THREE.ShapeUtils.triangulateShape(shapePts, []);
    const startRing = evalRing(0, 0, 0);
    const startBase = positions.length / 3;
    for (const v of startRing) positions.push(v.x, v.y, v.z);
    for (const [a, b, c] of tris) {
      indices.push(startBase + a, startBase + c, startBase + b);
    }
    const endRing = evalRing(n - 1, segCount - 1, 1);
    const endBase = positions.length / 3;
    for (const v of endRing) positions.push(v.x, v.y, v.z);
    for (const [a, b, c] of tris) {
      indices.push(endBase + a, endBase + b, endBase + c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function syncSweepPreview(group: THREE.Group, spec: SweepPreviewSpec | null): void {
  clearGroup(group);
  if (!spec || spec.points.length < 2) return;

  const blueHighlight = sketchHighlightColor();
  const res = spec.resolution ?? new THREE.Vector2(1280, 720);

  const addHighlightLine = (pts: Vec3[], closed: boolean, width: number, opacity: number) => {
    const flat: number[] = [];
    for (const p of pts) flat.push(p[0], p[1], p[2]);
    if (closed && pts.length > 2) flat.push(pts[0][0], pts[0][1], pts[0][2]);
    if (flat.length < 6) return;
    const lineGeo = new LineGeometry();
    lineGeo.setPositions(flat);
    const lineMat = new LineMaterial({
      color: blueHighlight,
      linewidth: width,
      depthTest: false,
      depthWrite: false,
      transparent: opacity < 1,
      opacity,
      toneMapped: false,
      resolution: res,
    });
    const line = new Line2(lineGeo, lineMat);
    line.renderOrder = 230;
    line.raycast = () => null;
    group.add(line);
  };

  if (spec.mode === 'pick-path') {
    addHighlightLine(spec.points, Boolean(spec.closed), SKETCH_HIGHLIGHT_WIDTH, 1);
    return;
  }

  if (!spec.profileUv || spec.profileUv.length < 3) return;
  addHighlightLine(spec.points, Boolean(spec.closed), 3.0, 0.75);

  const aligned = spec.profileFrame
    ? alignSweepPolylinePoints(spec.points, Boolean(spec.closed), spec.profileUv, spec.profileFrame)
    : { points: spec.points, closed: Boolean(spec.closed), anchor: undefined };

  const ratio = Math.max(0.01, Math.min(1, spec.distance ?? 1));
  const totalLen = totalPathLength(aligned.points, aligned.closed);
  const trimmed =
    ratio < 0.999 && totalLen > 1e-4
      ? trimPolylineByLength(aligned.points, aligned.closed, ratio * totalLen)
      : { points: aligned.points, closed: aligned.closed };
  if (trimmed.points.length < 2) return;

  const geo = buildSweepGeometry(
    spec.profileUv,
    trimmed.points,
    trimmed.closed,
    spec.twistDeg ?? 0,
    spec.taperDeg ?? 0,
    spec.profileFrame,
    aligned.anchor,
  );
  const op = spec.operation ?? 'new_body';
  const isCut = op === 'cut';
  const isIntersect = op === 'intersect';
  const { material: mat, renderOrder } = createPrimitivePreviewMaterial({
    isCut,
    isIntersect,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = renderOrder;
  mesh.raycast = () => null;
  if (!isCut && !isIntersect) attachPrimitivePreviewEdges(mesh, geo, 30);
  group.add(mesh);
}
