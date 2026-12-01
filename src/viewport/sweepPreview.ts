import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { SKETCH_HIGHLIGHT_WIDTH, sketchHighlightColor } from '../sketch/style';
import { totalPathLength, trimPolylineByLength } from '../solid/pipeSession';
import type { PrimitiveOperation, Vec3 } from '../solid/sphere';
import { themeColor } from '../ui/theme';

export interface SweepPreviewSpec {
  mode: 'pick-path' | 'preview';
  profileUv?: [number, number][];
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

  // Center profile on its bounding box center to match SMLib sweep alignment
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const [u, v] of profileUv) {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const cu = (minU + maxU) * 0.5;
  const cv = (minV + maxV) * 0.5;
  const prof: [number, number][] = profileUv.map(([u, v]) => [u - cu, v - cv]);

  // Ensure CCW winding for consistent outward normals
  let area2 = 0;
  for (let i = 0; i < prof.length; i += 1) {
    const a = prof[i];
    const b = prof[(i + 1) % prof.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (area2 < 0) prof.reverse();

  const n = pts.length;
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = i > 0 ? pts[i - 1] : closed ? pts[n - 1] : pts[i];
    const next = i < n - 1 ? pts[i + 1] : closed ? pts[0] : pts[i];
    const t = next.clone().sub(prev);
    if (t.lengthSq() < 1e-10) t.set(0, 0, 1);
    else t.normalize();
    tangents.push(t);
  }

  const normals: THREE.Vector3[] = [];
  const binormals: THREE.Vector3[] = [];
  const t0 = tangents[0];
  const ref = Math.abs(t0.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const n0 = new THREE.Vector3().crossVectors(ref, t0).normalize();
  const b0 = new THREE.Vector3().crossVectors(t0, n0).normalize();
  normals.push(n0);
  binormals.push(b0);

  const rotQ = new THREE.Quaternion();
  for (let i = 1; i < n; i += 1) {
    rotQ.setFromUnitVectors(tangents[i - 1], tangents[i]);
    const ni = normals[i - 1].clone().applyQuaternion(rotQ).normalize();
    const bi = new THREE.Vector3().crossVectors(tangents[i], ni).normalize();
    ni.crossVectors(bi, tangents[i]).normalize();
    normals.push(ni);
    binormals.push(bi);
  }

  const m = prof.length;
  const twistRad = (twistDeg * Math.PI) / 180;
  const profR = Math.max(0.5, Math.max(maxU - minU, maxV - minV) * 0.5);
  let sweptLen = 0;
  for (let i = 1; i < n; i += 1) sweptLen += pts[i].distanceTo(pts[i - 1]);
  const taper = Math.max(-60, Math.min(60, taperDeg));
  const endScale =
    Math.abs(taper) > 1e-4
      ? Math.max(0.05, 1 + (sweptLen * Math.tan((taper * Math.PI) / 180)) / profR)
      : 1;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < n; i += 1) {
    const frac = n > 1 ? i / (n - 1) : 0;
    const sc = 1 + (endScale - 1) * frac;
    const tw = frac * twistRad;
    const cosT = Math.cos(tw) * sc;
    const sinT = Math.sin(tw) * sc;
    const p = pts[i];
    const ni = normals[i];
    const bi = binormals[i];
    for (let j = 0; j < m; j += 1) {
      const pu = prof[j][0] * cosT - prof[j][1] * sinT;
      const pv = prof[j][0] * sinT + prof[j][1] * cosT;
      positions.push(
        p.x + ni.x * pu + bi.x * pv,
        p.y + ni.y * pu + bi.y * pv,
        p.z + ni.z * pu + bi.z * pv,
      );
    }
  }

  const ringCount = closed ? n : n - 1;
  for (let i = 0; i < ringCount; i += 1) {
    const r0 = i * m;
    const r1 = ((i + 1) % n) * m;
    for (let j = 0; j < m; j += 1) {
      const jNext = (j + 1) % m;
      indices.push(r0 + j, r0 + jNext, r1 + jNext, r0 + j, r1 + jNext, r1 + j);
    }
  }

  if (!closed) {
    const shapePts = prof.map(([u, v]) => new THREE.Vector2(u, v));
    const tris = THREE.ShapeUtils.triangulateShape(shapePts, []);
    for (const [a, b, c] of tris) {
      indices.push(a, c, b);
    }
    const lastBase = (n - 1) * m;
    for (const [a, b, c] of tris) {
      indices.push(lastBase + a, lastBase + b, lastBase + c);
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

  const ratio = Math.max(0.01, Math.min(1, spec.distance ?? 1));
  const totalLen = totalPathLength(spec.points, Boolean(spec.closed));
  const trimmed =
    ratio < 0.999 && totalLen > 1e-4
      ? trimPolylineByLength(spec.points, Boolean(spec.closed), ratio * totalLen)
      : { points: spec.points, closed: Boolean(spec.closed) };
  if (trimmed.points.length < 2) return;

  const geo = buildSweepGeometry(
    spec.profileUv,
    trimmed.points,
    trimmed.closed,
    spec.twistDeg ?? 0,
    spec.taperDeg ?? 0,
  );
  const op = spec.operation ?? 'new_body';
  const isCut = op === 'cut';
  const isIntersect = op === 'intersect';
  const solidFaceHex = themeColor('solid-face') || '#968e82';

  const mat = new THREE.MeshStandardMaterial({
    color: isCut ? '#ef4444' : isIntersect ? '#38bdf8' : solidFaceHex,
    roughness: isCut ? 0.75 : 0.58,
    metalness: 0.08,
    transparent: true,
    opacity: isCut ? 0.35 : isIntersect ? 0.28 : 0.9,
    depthWrite: !isCut && !isIntersect,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = isCut || isIntersect ? 140 : 120;
  mesh.raycast = () => null;
  group.add(mesh);
}
