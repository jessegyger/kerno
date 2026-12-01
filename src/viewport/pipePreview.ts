import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { SKETCH_HIGHLIGHT_WIDTH, sketchHighlightColor } from '../sketch/style';
import type { PipeSection } from '../solid/pipe';
import { totalPathLength, trimPolylineByLength } from '../solid/pipeSession';
import type { PrimitiveOperation, Vec3 } from '../solid/sphere';
import { themeColor } from '../ui/theme';

export interface PipePreviewSpec {
  mode: 'pick-path' | 'size';
  points: Vec3[];
  closed?: boolean;
  sectionSize?: number;
  distance?: number;
  flip?: boolean;
  section?: PipeSection;
  hollow?: boolean;
  wallThickness?: number;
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

function profileRadius(sectionSize: number, section: PipeSection): number {
  if (section === 'square') return sectionSize * 0.70710678;
  if (section === 'triangular') return sectionSize * 0.57735;
  return sectionSize * 0.5;
}

/**
 * Builds a rotation-minimizing parallel-transport swept tube BufferGeometry
 * (solid or hollow) along an arbitrary 3D polyline path.
 */
function buildPipeGeometry(
  rawPoints: Vec3[],
  closed: boolean,
  sectionSize: number,
  section: PipeSection,
  hollow: boolean,
  wallThickness: number,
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
  if (pts.length < 2) return new THREE.BufferGeometry();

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

  // Parallel transport frames along the 3D path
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

  const radialSegs = section === 'square' ? 4 : section === 'triangular' ? 3 : 20;
  const phase = section === 'square' ? Math.PI / 4 : 0;
  const outerR = profileRadius(sectionSize, section);
  const isHollow = hollow && wallThickness > 0 && wallThickness * 2 < sectionSize * 0.96;
  const innerR = isHollow ? profileRadius(sectionSize - wallThickness * 2, section) : 0;

  const positions: number[] = [];
  const indices: number[] = [];

  const pushRings = (r: number) => {
    const baseOffset = positions.length / 3;
    for (let i = 0; i < n; i += 1) {
      const p = pts[i];
      const ni = normals[i];
      const bi = binormals[i];
      for (let j = 0; j < radialSegs; j += 1) {
        const phi = (j / radialSegs) * Math.PI * 2 + phase;
        const c = Math.cos(phi) * r;
        const s = Math.sin(phi) * r;
        positions.push(
          p.x + ni.x * c + bi.x * s,
          p.y + ni.y * c + bi.y * s,
          p.z + ni.z * c + bi.z * s,
        );
      }
    }
    return baseOffset;
  };

  const outerBase = pushRings(outerR);
  const ringCount = closed ? n : n - 1;
  for (let i = 0; i < ringCount; i += 1) {
    const r0 = outerBase + i * radialSegs;
    const r1 = outerBase + ((i + 1) % n) * radialSegs;
    for (let j = 0; j < radialSegs; j += 1) {
      const jNext = (j + 1) % radialSegs;
      indices.push(r0 + j, r0 + jNext, r1 + jNext, r0 + j, r1 + jNext, r1 + j);
    }
  }

  if (isHollow) {
    const innerBase = pushRings(innerR);
    // Inner bore (flipped winding so normals face inward)
    for (let i = 0; i < ringCount; i += 1) {
      const r0 = innerBase + i * radialSegs;
      const r1 = innerBase + ((i + 1) % n) * radialSegs;
      for (let j = 0; j < radialSegs; j += 1) {
        const jNext = (j + 1) % radialSegs;
        indices.push(r0 + j, r1 + jNext, r0 + jNext, r0 + j, r1 + j, r1 + jNext);
      }
    }
    if (!closed) {
      // Annular start cap
      for (let j = 0; j < radialSegs; j += 1) {
        const jNext = (j + 1) % radialSegs;
        indices.push(
          outerBase + j,
          innerBase + jNext,
          outerBase + jNext,
          outerBase + j,
          innerBase + j,
          innerBase + jNext,
        );
      }
      // Annular end cap
      const oEnd = outerBase + (n - 1) * radialSegs;
      const iEnd = innerBase + (n - 1) * radialSegs;
      for (let j = 0; j < radialSegs; j += 1) {
        const jNext = (j + 1) % radialSegs;
        indices.push(
          oEnd + j,
          oEnd + jNext,
          iEnd + jNext,
          oEnd + j,
          iEnd + jNext,
          iEnd + j,
        );
      }
    }
  } else if (!closed) {
    // Solid end caps
    const startCenter = positions.length / 3;
    positions.push(pts[0].x, pts[0].y, pts[0].z);
    for (let j = 0; j < radialSegs; j += 1) {
      const jNext = (j + 1) % radialSegs;
      indices.push(startCenter, outerBase + jNext, outerBase + j);
    }
    const endCenter = positions.length / 3;
    const last = pts[n - 1];
    positions.push(last.x, last.y, last.z);
    const oEnd = outerBase + (n - 1) * radialSegs;
    for (let j = 0; j < radialSegs; j += 1) {
      const jNext = (j + 1) % radialSegs;
      indices.push(endCenter, oEnd + j, oEnd + jNext);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function syncPipePreview(group: THREE.Group, spec: PipePreviewSpec | null): void {
  clearGroup(group);
  if (!spec || spec.points.length < 2) return;

  const blueHighlight = sketchHighlightColor();
  const res = spec.resolution ?? new THREE.Vector2(1280, 720);

  const addHighlightLine = (pts: Vec3[], closed: boolean, width = SKETCH_HIGHLIGHT_WIDTH, opacity = 1) => {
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

  const sectionSize = spec.sectionSize ?? 10;
  if (!(sectionSize > 0)) return;
  const section = spec.section ?? 'circular';
  const hollow = Boolean(spec.hollow);
  const wall = spec.wallThickness ?? 2;
  const op = spec.operation ?? 'new_body';
  const isCut = op === 'cut';
  const isIntersect = op === 'intersect';
  const solidFaceHex = themeColor('solid-face') || '#968e82';

  // Keep the selected path softly highlighted in Kerno's standard blue
  addHighlightLine(spec.points, Boolean(spec.closed), 3.0, 0.75);

  const oriented = spec.flip ? spec.points.slice().reverse() : spec.points;
  const distRatio = Math.max(0.01, Math.min(1, spec.distance ?? 1));
  const totalLen = totalPathLength(oriented, Boolean(spec.closed));
  const trimmed =
    distRatio < 0.999 && totalLen > 1e-4
      ? trimPolylineByLength(oriented, Boolean(spec.closed), distRatio * totalLen)
      : { points: oriented, closed: Boolean(spec.closed) };
  if (trimmed.points.length < 2) return;

  const geo = buildPipeGeometry(
    trimmed.points,
    trimmed.closed,
    sectionSize,
    section,
    hollow,
    wall,
  );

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
