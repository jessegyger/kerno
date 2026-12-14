import * as THREE from 'three';
import type { TessellatedSolid } from '../kernel/adapter';

export interface SectionPlaneSpec {
  origin: [number, number, number];
  normal: [number, number, number];
  offset: number;
  flipped: boolean;
}

/**
 * Converts a section analysis spec into a Three.js clipping plane.
 * Points with `plane.distanceToPoint(p) >= 0` are KEPT; `< 0` are CLIPPED away.
 * A tiny 1e-3 mm bias toward the clipped side avoids z-fighting when `offset === 0` lies on a face.
 */
export function sectionPlaneFromSpec(spec: SectionPlaneSpec, target?: THREE.Plane): THREE.Plane {
  const n = new THREE.Vector3(...spec.normal);
  if (n.lengthSq() < 1e-12) n.set(0, 0, 1);
  else n.normalize();
  const keepNormal = spec.flipped ? n.clone() : n.clone().negate();
  const cutPoint = new THREE.Vector3(...spec.origin).addScaledVector(n, spec.offset);
  const biasedPoint = cutPoint.clone().addScaledVector(keepNormal, -1e-3);
  const plane = target ?? new THREE.Plane();
  plane.setFromNormalAndCoplanarPoint(keepNormal, biasedPoint);
  return plane;
}

/**
 * Where the section drag arrow is rooted, before offset travel.
 * A face click keeps the arrow on that point. A datum plane has no click, so the
 * arrow sits on the model center projected onto the plane.
 */
export function sectionArrowBase(
  planeOrigin: THREE.Vector3,
  planeNormal: THREE.Vector3,
  modelCenter: THREE.Vector3 | null,
  atClick: boolean,
): THREE.Vector3 {
  if (atClick || !modelCenter) return planeOrigin.clone();
  const n = planeNormal.clone();
  if (n.lengthSq() < 1e-12) return planeOrigin.clone();
  n.normalize();
  return modelCenter.clone().addScaledVector(n, -modelCenter.clone().sub(planeOrigin).dot(n));
}

export function isPointClipped(point: THREE.Vector3, planes: readonly THREE.Plane[]): boolean {
  for (let i = 0; i < planes.length; i += 1) {
    if (planes[i].distanceToPoint(point) < -1e-4) return true;
  }
  return false;
}

export function intersectUnclipped(
  raycaster: THREE.Raycaster,
  objects: THREE.Object3D[],
  planes: readonly THREE.Plane[] | undefined,
  recursive = true,
): THREE.Intersection[] {
  const hits = raycaster.intersectObjects(objects, recursive);
  if (!planes || planes.length === 0) return hits;
  return hits.filter((hit) => !isPointClipped(hit.point, planes));
}

interface Seg2D {
  u1: number;
  v1: number;
  u2: number;
  v2: number;
}

function signedArea2D(ring: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

function pointInRing2D(pt: [number, number], ring: [number, number][]): boolean {
  let inside = false;
  const x = pt[0];
  const y = pt[1];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function chainSegments2D(segments: Seg2D[]): [number, number][][] {
  if (segments.length === 0) return [];
  const scale = 1000; // 1 micron quantization
  const nodeIds = new Map<string, number>();
  const coords: [number, number][] = [];

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  const getNode = (u: number, v: number): number => {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    const key = `${Math.round(u * scale)}:${Math.round(v * scale)}`;
    const existing = nodeIds.get(key);
    if (existing !== undefined) return existing;
    const id = coords.length;
    nodeIds.set(key, id);
    coords.push([u, v]);
    return id;
  };

  interface UndirectedEdge {
    a: number;
    b: number;
    used: boolean;
  }

  const edges: UndirectedEdge[] = [];
  const incident = new Map<number, number[]>();

  const addIncident = (node: number, ei: number) => {
    const list = incident.get(node);
    if (list) list.push(ei);
    else incident.set(node, [ei]);
  };

  for (const seg of segments) {
    const a = getNode(seg.u1, seg.v1);
    const b = getNode(seg.u2, seg.v2);
    if (a === b) continue;
    const ei = edges.length;
    edges.push({ a, b, used: false });
    addIncident(a, ei);
    addIncident(b, ei);
  }

  const diag = Math.hypot(maxU - minU, maxV - minV);
  const wideTol = Math.max(0.6, Math.min(4.0, diag * 0.025));

  const loops: [number, number][][] = [];

  for (let startEdgeIdx = 0; startEdgeIdx < edges.length; startEdgeIdx += 1) {
    const startEdge = edges[startEdgeIdx];
    if (startEdge.used) continue;
    startEdge.used = true;
    const startNode = startEdge.a;
    const ring: [number, number][] = [coords[startNode]];
    let curr = startEdge.b;
    let guard = 0;

    while (curr !== startNode && guard < edges.length + 2) {
      guard += 1;
      ring.push(coords[curr]);

      // 1. Exact node match (undirected: accepts either endpoint of an unused edge so a
      //    grazing/inverted triangle can never break a loop).
      let nextEdgeIdx = -1;
      let nextNode = -1;
      const candidates = incident.get(curr);
      if (candidates) {
        for (const cand of candidates) {
          if (edges[cand].used) continue;
          nextEdgeIdx = cand;
          nextNode = edges[cand].a === curr ? edges[cand].b : edges[cand].a;
          break;
        }
      }

      // 2. Progressive gap-bridging for independent-face tessellation chord mismatches
      //    (e.g. a conical chamfer meeting a cylindrical wall under Performance/Balanced presets).
      if (nextEdgeIdx < 0) {
        const currPt = coords[curr];
        const startPt = coords[startNode];
        const distToStartSq =
          (startPt[0] - currPt[0]) ** 2 + (startPt[1] - currPt[1]) ** 2;

        const findBestEndpoint = (
          maxDist: number,
        ): { idx: number; next: number; distSq: number } => {
          let bestIdx = -1;
          let bestNext = -1;
          let bestDistSq = maxDist * maxDist;
          for (let k = 0; k < edges.length; k += 1) {
            if (edges[k].used) continue;
            const e = edges[k];
            const pa = coords[e.a];
            const dASq = (pa[0] - currPt[0]) ** 2 + (pa[1] - currPt[1]) ** 2;
            if (dASq < bestDistSq) {
              bestDistSq = dASq;
              bestIdx = k;
              bestNext = e.b;
            }
            const pb = coords[e.b];
            const dBSq = (pb[0] - currPt[0]) ** 2 + (pb[1] - currPt[1]) ** 2;
            if (dBSq < bestDistSq) {
              bestDistSq = dBSq;
              bestIdx = k;
              bestNext = e.a;
            }
          }
          return { idx: bestIdx, next: bestNext, distSq: bestDistSq };
        };

        const tight = findBestEndpoint(0.05);
        if (tight.idx >= 0) {
          nextEdgeIdx = tight.idx;
          nextNode = tight.next;
        } else if (ring.length >= 3 && distToStartSq < 0.05 * 0.05) {
          break;
        } else {
          const wide = findBestEndpoint(wideTol);
          if (wide.idx >= 0 && (ring.length < 3 || wide.distSq < distToStartSq)) {
            nextEdgeIdx = wide.idx;
            nextNode = wide.next;
          } else if (ring.length >= 3 && distToStartSq < wideTol * wideTol) {
            break;
          }
        }
      }

      if (nextEdgeIdx < 0) break;
      edges[nextEdgeIdx].used = true;
      curr = nextNode;
    }

    const endPt = coords[curr];
    const startPt = coords[startNode];
    const closed =
      curr === startNode || Math.hypot(endPt[0] - startPt[0], endPt[1] - startPt[1]) < wideTol;
    if (closed && ring.length >= 3 && Math.abs(signedArea2D(ring)) > 1e-4) {
      loops.push(ring);
    }
  }

  return loops;
}

export interface SectionCapBuild {
  capGeometry: THREE.BufferGeometry | null;
  contourPositions: Float32Array;
}

export function buildSectionCapAndContour(
  solids: readonly TessellatedSolid[],
  hiddenBodies: Record<string, { visible?: boolean }>,
  spec: SectionPlaneSpec,
  bodyTransforms?: ReadonlyMap<string, THREE.Matrix4>,
): SectionCapBuild {
  const n = new THREE.Vector3(...spec.normal);
  if (n.lengthSq() < 1e-12) {
    return { capGeometry: null, contourPositions: new Float32Array(0) };
  }
  n.normalize();
  const keepNormal = spec.flipped ? n.clone() : n.clone().negate();
  const cutPoint = new THREE.Vector3(...spec.origin).addScaledVector(n, spec.offset);

  const up = Math.abs(keepNormal.z) > 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  const uAxis = new THREE.Vector3().crossVectors(up, keepNormal).normalize();
  const vAxis = new THREE.Vector3().crossVectors(keepNormal, uAxis).normalize();

  const contour: number[] = [];
  const capPositions: number[] = [];
  const capNormals: number[] = [];
  const capIndices: number[] = [];

  const knx = keepNormal.x;
  const kny = keepNormal.y;
  const knz = keepNormal.z;
  const cpx = cutPoint.x;
  const cpy = cutPoint.y;
  const cpz = cutPoint.z;

  const EPS = 1e-6;

  for (const solid of solids) {
    if (hiddenBodies[solid.bodyId]?.visible === false) continue;

    const mat = bodyTransforms?.get(solid.bodyId);
    const me = mat ? mat.elements : null;
    // Transform the plane into the solid's local space for zero-overhead per-vertex distance tests:
    // (A*v + t - cutPoint) . keepNormal = v . (A^T * keepNormal) + (t - cutPoint) . keepNormal
    const lnx = me ? me[0] * knx + me[1] * kny + me[2] * knz : knx;
    const lny = me ? me[4] * knx + me[5] * kny + me[6] * knz : kny;
    const lnz = me ? me[8] * knx + me[9] * kny + me[10] * knz : knz;
    const dOff = me
      ? (me[12] - cpx) * knx + (me[13] - cpy) * kny + (me[14] - cpz) * knz
      : -(cpx * knx + cpy * kny + cpz * knz);

    // Fast check: only slice if the solid actually spans both sides of the plane.
    let minD = Infinity;
    let maxD = -Infinity;
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const d = pos[i] * lnx + pos[i + 1] * lny + pos[i + 2] * lnz + dOff;
        if (d < minD) minD = d;
        if (d > maxD) maxD = d;
      }
    }
    if (!(minD < -2e-3 && maxD > 2e-3)) continue;

    const solidSegs2D: Seg2D[] = [];

    for (const face of solid.faces) {
      const pos = face.positions;
      const idx = face.indices;
      const triCount = idx.length > 0 ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);

      for (let t = 0; t < triCount; t += 1) {
        const i0 = idx.length > 0 ? idx[t * 3] : t * 3;
        const i1 = idx.length > 0 ? idx[t * 3 + 1] : t * 3 + 1;
        const i2 = idx.length > 0 ? idx[t * 3 + 2] : t * 3 + 2;

        const lax = pos[i0 * 3];
        const lay = pos[i0 * 3 + 1];
        const laz = pos[i0 * 3 + 2];
        const lbx = pos[i1 * 3];
        const lby = pos[i1 * 3 + 1];
        const lbz = pos[i1 * 3 + 2];
        const lcx = pos[i2 * 3];
        const lcy = pos[i2 * 3 + 1];
        const lcz = pos[i2 * 3 + 2];

        let da = lax * lnx + lay * lny + laz * lnz + dOff;
        let db = lbx * lnx + lby * lny + lbz * lnz + dOff;
        let dc = lcx * lnx + lcy * lny + lcz * lnz + dOff;

        if (Math.abs(da) < EPS) da = EPS;
        if (Math.abs(db) < EPS) db = EPS;
        if (Math.abs(dc) < EPS) dc = EPS;

        const sa = da > 0;
        const sb = db > 0;
        const sc = dc > 0;
        if (sa === sb && sb === sc) continue;

        // Only transform the ~2% of triangles that actually cross the section plane.
        const ax = me ? me[0] * lax + me[4] * lay + me[8] * laz + me[12] : lax;
        const ay = me ? me[1] * lax + me[5] * lay + me[9] * laz + me[13] : lay;
        const az = me ? me[2] * lax + me[6] * lay + me[10] * laz + me[14] : laz;
        const bx = me ? me[0] * lbx + me[4] * lby + me[8] * lbz + me[12] : lbx;
        const by = me ? me[1] * lbx + me[5] * lby + me[9] * lbz + me[13] : lby;
        const bz = me ? me[2] * lbx + me[6] * lby + me[10] * lbz + me[14] : lbz;
        const cx = me ? me[0] * lcx + me[4] * lcy + me[8] * lcz + me[12] : lcx;
        const cy = me ? me[1] * lcx + me[5] * lcy + me[9] * lcz + me[13] : lcy;
        const cz = me ? me[2] * lcx + me[6] * lcy + me[10] * lcz + me[14] : lcz;

        // Pick lone vertex on one side of the plane
        let lx: number, ly: number, lz: number, dl: number;
        let o1x: number, o1y: number, o1z: number, d1: number;
        let o2x: number, o2y: number, o2z: number, d2: number;

        if (sa !== sb && sa !== sc) {
          lx = ax; ly = ay; lz = az; dl = da;
          o1x = bx; o1y = by; o1z = bz; d1 = db;
          o2x = cx; o2y = cy; o2z = cz; d2 = dc;
        } else if (sb !== sa && sb !== sc) {
          lx = bx; ly = by; lz = bz; dl = db;
          o1x = cx; o1y = cy; o1z = cz; d1 = dc;
          o2x = ax; o2y = ay; o2z = az; d2 = da;
        } else {
          lx = cx; ly = cy; lz = cz; dl = dc;
          o1x = ax; o1y = ay; o1z = az; d1 = da;
          o2x = bx; o2y = by; o2z = bz; d2 = db;
        }

        const t1 = dl / (dl - d1);
        const t2 = dl / (dl - d2);
        let p1x = lx + (o1x - lx) * t1;
        let p1y = ly + (o1y - ly) * t1;
        let p1z = lz + (o1z - lz) * t1;
        let p2x = lx + (o2x - lx) * t2;
        let p2y = ly + (o2y - ly) * t2;
        let p2z = lz + (o2z - lz) * t2;

        let u1 = (p1x - cpx) * uAxis.x + (p1y - cpy) * uAxis.y + (p1z - cpz) * uAxis.z;
        let v1 = (p1x - cpx) * vAxis.x + (p1y - cpy) * vAxis.y + (p1z - cpz) * vAxis.z;
        let u2 = (p2x - cpx) * uAxis.x + (p2y - cpy) * uAxis.y + (p2z - cpz) * uAxis.z;
        let v2 = (p2x - cpx) * vAxis.x + (p2y - cpy) * vAxis.y + (p2z - cpz) * vAxis.z;

        if (Math.hypot(u2 - u1, v2 - v1) < 1e-5) continue;

        // Triangle outward normal projected onto (uAxis, vAxis)
        const e1x = bx - ax;
        const e1y = by - ay;
        const e1z = bz - az;
        const e2x = cx - ax;
        const e2y = cy - ay;
        const e2z = cz - az;
        const tnx = e1y * e2z - e1z * e2y;
        const tny = e1z * e2x - e1x * e2z;
        const tnz = e1x * e2y - e1y * e2x;
        const tnu = tnx * uAxis.x + tny * uAxis.y + tnz * uAxis.z;
        const tnv = tnx * vAxis.x + tny * vAxis.y + tnz * vAxis.z;

        // Keep CCW winding (right-hand normal of segment u1->u2 aligns with outward face normal)
        if ((v2 - v1) * tnu - (u2 - u1) * tnv < 0) {
          [p1x, p2x] = [p2x, p1x];
          [p1y, p2y] = [p2y, p1y];
          [p1z, p2z] = [p2z, p1z];
          [u1, u2] = [u2, u1];
          [v1, v2] = [v2, v1];
        }

        contour.push(p1x, p1y, p1z, p2x, p2y, p2z);
        solidSegs2D.push({ u1, v1, u2, v2 });
      }
    }

    const loops = chainSegments2D(solidSegs2D);
    if (loops.length === 0) continue;

    // Classify outer boundaries vs cavity holes by even-odd containment nesting
    // instead of raw triangle winding, so closed shells whose inner cavity faces
    // have inverted winding still render hollow.
    const sorted = loops
      .map((ring) => {
        const area = signedArea2D(ring);
        return { ring, area, absArea: Math.abs(area) };
      })
      .sort((a, b) => b.absArea - a.absArea);

    const parent = new Int32Array(sorted.length).fill(-1);
    const depth = new Int32Array(sorted.length);
    for (let i = 1; i < sorted.length; i += 1) {
      const r = sorted[i].ring;
      const testPt: [number, number] = [(r[0][0] + r[1][0]) * 0.5, (r[0][1] + r[1][1]) * 0.5];
      for (let j = i - 1; j >= 0; j -= 1) {
        if (sorted[j].absArea <= sorted[i].absArea + 1e-6) continue;
        if (pointInRing2D(testPt, sorted[j].ring)) {
          parent[i] = j;
          depth[i] = depth[j] + 1;
          break;
        }
      }
    }

    const holesByOuter = new Map<number, [number, number][][]>();
    for (let i = 0; i < sorted.length; i += 1) {
      if (depth[i] % 2 === 0) {
        holesByOuter.set(i, []);
      } else if (parent[i] >= 0) {
        holesByOuter.get(parent[i])?.push(sorted[i].area > 0 ? [...sorted[i].ring].reverse() : sorted[i].ring);
      }
    }

    for (const [oi, holeList] of holesByOuter) {
      const outer = sorted[oi].area < 0 ? [...sorted[oi].ring].reverse() : sorted[oi].ring;
      const outerVec = outer.map(([u, v]) => new THREE.Vector2(u, v));
      const holeVecs = holeList.map((ring) => ring.map(([u, v]) => new THREE.Vector2(u, v)));
      const tris = THREE.ShapeUtils.triangulateShape(outerVec, holeVecs);
      if (tris.length === 0) continue;

      const allPts = [...outer, ...holeList.flat()];
      const baseVertex = capPositions.length / 3;
      for (const [u, v] of allPts) {
        capPositions.push(
          cpx + uAxis.x * u + vAxis.x * v,
          cpy + uAxis.y * u + vAxis.y * v,
          cpz + uAxis.z * u + vAxis.z * v,
        );
        capNormals.push(-knx, -kny, -knz);
      }
      for (const tri of tris) {
        capIndices.push(baseVertex + tri[0], baseVertex + tri[1], baseVertex + tri[2]);
      }
    }
  }

  let capGeometry: THREE.BufferGeometry | null = null;
  if (capPositions.length > 0 && capIndices.length > 0) {
    capGeometry = new THREE.BufferGeometry();
    capGeometry.setAttribute('position', new THREE.Float32BufferAttribute(capPositions, 3));
    capGeometry.setAttribute('normal', new THREE.Float32BufferAttribute(capNormals, 3));
    capGeometry.setIndex(capIndices);
  }

  return {
    capGeometry,
    contourPositions: new Float32Array(contour),
  };
}
