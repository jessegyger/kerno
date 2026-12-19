import * as THREE from 'three';
import { drawnModelEdge, type TessellatedEdgeWire, type TessellatedFaceMesh, type TessellatedSolid } from '../kernel/adapter';
import { type ChamferEdgeRef, type ChamferMode } from '../solid/chamfer';
import {
  adjacentEdgeFaces,
  detectConcentricWallPairs,
  edgeConvexity,
  faceDistSqToPoint,
  faceNormalNear,
  polylineMidpointAndTangent,
} from '../solid/filletGizmo';
import { clipSegmentAgainstConvex, type FilletConvexSegment } from './filletMesh';

export interface ChamferSwapBadgeAnchor {
  index: number;
  worldPos: [number, number, number];
  swapped: boolean;
}

export interface ChamferPreviewBuild {
  geometry: THREE.BufferGeometry;
  convexSegments: FilletConvexSegment[];
  linePositions: Float32Array;
  hiddenEdges: Map<string, Set<string>>;
  swapBadges: ChamferSwapBadgeAnchor[];
}

interface ChamferLineSeg {
  bodyId: string;
  edgeKey: string;
  a: THREE.Vector3;
  b: THREE.Vector3;
}

interface ChamferStation {
  point: THREE.Vector3;
  nA: THREE.Vector3;
  nB: THREE.Vector3;
  uA: THREE.Vector3;
  uB: THREE.Vector3;
  tA: THREE.Vector3;
  tB: THREE.Vector3;
}

interface ChamferSegFrame {
  p0: THREE.Vector3;
  p1: THREE.Vector3;
  t: THREE.Vector3;
  nA: THREE.Vector3;
  nB: THREE.Vector3;
  m0: THREE.Vector3;
  m1: THREE.Vector3;
  convex: boolean;
}

interface ChamferWedgeRef {
  p: THREE.Vector3;
  t: THREE.Vector3;
  nA: THREE.Vector3;
  nB: THREE.Vector3;
  uA: THREE.Vector3;
  uB: THREE.Vector3;
  tA: THREE.Vector3;
  tB: THREE.Vector3;
  nBevel: THREE.Vector3;
}

interface ChamferMiterPlane {
  dirAway: THREE.Vector3;
  maxShift: number;
  origin?: THREE.Vector3;
  normal?: THREE.Vector3;
  endOrigin?: THREE.Vector3;
  endNormal?: THREE.Vector3;
  otherWedge?: ChamferWedgeRef;
  emitLine: boolean;
  primaryMiterLine: boolean;
}

interface PreparedEdgeChamfer {
  edgeIndex: number;
  ref: ChamferEdgeRef;
  solid: TessellatedSolid;
  wire: TessellatedEdgeWire;
  faceA: TessellatedFaceMesh;
  faceB: TessellatedFaceMesh;
  dA: number;
  dB: number;
  swapped: boolean;
  pts: THREE.Vector3[];
  closed: boolean;
  convex: boolean;
  segFrames: ChamferSegFrame[];
  stations: ChamferStation[];
  capStart: boolean;
  capEnd: boolean;
  startMiter: ChamferMiterPlane | null;
  endMiter: ChamferMiterPlane | null;
  pinStartA?: THREE.Vector3;
  pinStartB?: THREE.Vector3;
  pinEndA?: THREE.Vector3;
  pinEndB?: THREE.Vector3;
}

interface CornerPatch {
  v0: THREE.Vector3;
  v1: THREE.Vector3;
  v2: THREE.Vector3;
  outDir: THREE.Vector3;
}

/**
 * Builds a flat-bevel chamfer preview mesh swept along every selected edge wire,
 * convex corner segments for the fragment discard mask, moving tangent/cap/miter
 * dividing lines, 3-edge corner triangles, and trimmed host corner edges.
 */
export function buildChamferPreview(
  edges: ChamferEdgeRef[],
  solids: TessellatedSolid[],
  distance1Mm: number,
  distance2Mm: number,
  mode: ChamferMode,
  swapped: boolean[] = [],
): ChamferPreviewBuild {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const convexSegments: FilletConvexSegment[] = [];
  const hiddenEdges = new Map<string, Set<string>>();
  const swapBadges: ChamferSwapBadgeAnchor[] = [];

  const effD2 = mode === 'twoDistance' ? distance2Mm : distance1Mm;
  if (!(distance1Mm > 0) || !(effD2 > 0) || !Number.isFinite(distance1Mm) || !Number.isFinite(effD2) || edges.length === 0) {
    return {
      geometry: new THREE.BufferGeometry(),
      convexSegments,
      linePositions: new Float32Array(0),
      hiddenEdges,
      swapBadges,
    };
  }

  const resolved: {
    edgeIndex: number;
    ref: ChamferEdgeRef;
    solid: TessellatedSolid;
    wire: TessellatedEdgeWire;
    pts: THREE.Vector3[];
    closed: boolean;
    dA: number;
    dB: number;
    swapped: boolean;
  }[] = [];

  for (let i = 0; i < edges.length; i += 1) {
    const ref = edges[i];
    const solid = solids.find((item) => item.bodyId === ref.body);
    if (!solid) continue;
    const wire = solid.edges.find((item) => item.edgeName === ref.name);
    if (!wire || wire.points.length < 6) continue;
    const pts = polylinePoints(wire.points);
    if (pts.length < 2) continue;
    const closed = pts.length >= 4 && pts[0].distanceTo(pts[pts.length - 1]) < 0.02;
    if (closed) pts[pts.length - 1] = pts[0].clone();

    const isSwapped = mode === 'twoDistance' && Boolean(swapped[i]);
    const dA = isSwapped ? effD2 : distance1Mm;
    const dB = isSwapped ? distance1Mm : effD2;
    resolved.push({ edgeIndex: i, ref, solid, wire, pts, closed, dA, dB, swapped: isSwapped });

    let hiddenSet = hiddenEdges.get(ref.body);
    if (!hiddenSet) {
      hiddenSet = new Set<string>();
      hiddenEdges.set(ref.body, hiddenSet);
    }
    hiddenSet.add(ref.name);
  }

  const pairedInnerIndices =
    mode === 'twoDistance'
      ? new Set((detectConcentricWallPairs(edges, solids).pairs ?? []).map((p) => p.inIndex))
      : null;

  const prepared: PreparedEdgeChamfer[] = [];
  for (const item of resolved) {
    const prep = prepareEdgeChamfer(
      item.edgeIndex,
      item.ref,
      item.wire,
      item.solid,
      item.pts,
      item.closed,
      item.dA,
      item.dB,
      item.swapped,
    );
    if (prep) {
      prepared.push(prep);
      if (mode === 'twoDistance' && !pairedInnerIndices?.has(item.edgeIndex)) {
        const midIdx = Math.floor(prep.stations.length / 2);
        const st = prep.stations[midIdx];
        const midPt = st.tA.clone().add(st.tB).multiplyScalar(0.5);
        swapBadges.push({
          index: item.edgeIndex,
          worldPos: [midPt.x, midPt.y, midPt.z],
          swapped: item.swapped,
        });
      }
    }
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

  const cornerPatches: CornerPatch[] = [];
  const trimOpenEnd = (m: CornerMember) => {
    const prep = prepared[m.prepIdx];
    const st = m.end === 'start' ? prep.stations[0] : prep.stations[prep.stations.length - 1];
    const nEnd = findEndFaceNormal(prep.solid, prep.faceA, prep.faceB, st.nA, st.nB, m.pos, m.dirAway);
    if (!nEnd) return;
    const endNormal = nEnd.clone().negate();
    const plane: ChamferMiterPlane = {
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
      if (dot < -0.9995 || dot > 0.999) continue;
      const miterN = mA.dirAway.clone().sub(mB.dirAway);
      if (miterN.lengthSq() < 1e-6) continue;
      miterN.normalize();
      if (mA.dirAway.dot(miterN) <= 0.02 || mB.dirAway.dot(miterN) >= -0.02) continue;

      const stA = mA.end === 'start' ? pA.stations[0] : pA.stations[pA.stations.length - 1];
      const stB = mB.end === 'start' ? pB.stations[0] : pB.stations[pB.stations.length - 1];

      let miterOrigin = cluster.pos.clone();
      let nOtherA: THREE.Vector3 | null = null;
      let nOtherB: THREE.Vector3 | null = null;

      const pair = sharedAndOtherInfo(stA, pA.dA, pA.dB, stB, pB.dA, pB.dB);
      if (pair) {
        nOtherA = pair.otherNormalA;
        nOtherB = pair.otherNormalB;
        const inter = intersectFaceRails(
          cluster.pos,
          pair.uSharedA,
          pair.dSharedA,
          mA.dirAway,
          pair.uSharedB,
          pair.dSharedB,
          mB.dirAway,
          pair.sharedNormal,
        );
        if (inter) {
          miterOrigin = inter;
        }
      }

      const makeWedge = (m: CornerMember, st: ChamferStation): ChamferWedgeRef => {
        const bev = st.tB.clone().sub(st.tA).cross(m.dirAway);
        if (bev.lengthSq() > 1e-10) bev.normalize();
        else bev.copy(st.nA).add(st.nB).normalize();
        if (bev.dot(st.nA.clone().add(st.nB)) < 0) bev.negate();
        return {
          p: cluster.pos.clone(),
          t: m.dirAway.clone(),
          nA: st.nA.clone(),
          nB: st.nB.clone(),
          uA: st.uA.clone(),
          uB: st.uB.clone(),
          tA: st.tA.clone(),
          tB: st.tB.clone(),
          nBevel: bev,
        };
      };

      const assignMiter = (
        m: CornerMember,
        other: CornerMember,
        otherSt: ChamferStation,
        otherEndFace: THREE.Vector3 | null,
        normal: THREE.Vector3,
        primaryMiterLine: boolean,
      ) => {
        const prep = prepared[m.prepIdx];
        const useEndFace = prep.convex && otherEndFace !== null && m.dirAway.dot(otherEndFace) < -0.05;
        const plane: ChamferMiterPlane = {
          origin: miterOrigin.clone(),
          normal,
          dirAway: m.dirAway.clone(),
          maxShift: m.firstSegLen * 0.9,
          endOrigin: useEndFace ? cluster.pos.clone() : undefined,
          endNormal: useEndFace ? otherEndFace!.clone().negate() : undefined,
          otherWedge: useEndFace ? makeWedge(other, otherSt) : undefined,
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

      assignMiter(mA, mB, stB, nOtherB, miterN, true);
      assignMiter(mB, mA, stA, nOtherA, miterN.clone().negate(), false);
    } else if (cluster.members.length === 3) {
      const preps = cluster.members.map((m) => prepared[m.prepIdx]);
      if (!preps.every((p) => p.convex)) continue;
      // For each pair of edges (i, j) meeting at this 3-edge corner, intersect their rails on the shared face
      const faceVerts: THREE.Vector3[] = [];
      let validCorner = true;
      for (let i = 0; i < 3; i += 1) {
        const j = (i + 1) % 3;
        const m1 = cluster.members[i];
        const m2 = cluster.members[j];
        const p1 = prepared[m1.prepIdx];
        const p2 = prepared[m2.prepIdx];
        const st1 = m1.end === 'start' ? p1.stations[0] : p1.stations[p1.stations.length - 1];
        const st2 = m2.end === 'start' ? p2.stations[0] : p2.stations[p2.stations.length - 1];
        const pair = sharedAndOtherInfo(st1, p1.dA, p1.dB, st2, p2.dA, p2.dB);
        if (!pair) {
          validCorner = false;
          break;
        }
        const vShared = intersectFaceRails(
          cluster.pos,
          pair.uSharedA,
          pair.dSharedA,
          m1.dirAway,
          pair.uSharedB,
          pair.dSharedB,
          m2.dirAway,
          pair.sharedNormal,
        );
        if (!vShared) {
          validCorner = false;
          break;
        }
        const s1 = vShared.clone().sub(cluster.pos).dot(m1.dirAway);
        const s2 = vShared.clone().sub(cluster.pos).dot(m2.dirAway);
        if (!(s1 > -1e-3 && s1 < m1.firstSegLen * 0.95 && s2 > -1e-3 && s2 < m2.firstSegLen * 0.95)) {
          validCorner = false;
          break;
        }
        faceVerts.push(vShared);

        // Pin both members' corresponding rail endpoints to vShared
        if (pair.sharedOnA === 'A') {
          if (m1.end === 'start') p1.pinStartA = vShared;
          else p1.pinEndA = vShared;
        } else {
          if (m1.end === 'start') p1.pinStartB = vShared;
          else p1.pinEndB = vShared;
        }
        if (pair.sharedOnB === 'A') {
          if (m2.end === 'start') p2.pinStartA = vShared;
          else p2.pinEndA = vShared;
        } else {
          if (m2.end === 'start') p2.pinStartB = vShared;
          else p2.pinEndB = vShared;
        }
      }

      if (validCorner && faceVerts.length === 3) {
        const outDir = new THREE.Vector3();
        for (const m of cluster.members) {
          const p = prepared[m.prepIdx];
          const st = m.end === 'start' ? p.stations[0] : p.stations[p.stations.length - 1];
          outDir.add(st.nA).add(st.nB);
          if (m.end === 'start') p.capStart = false;
          else p.capEnd = false;
        }
        if (outDir.lengthSq() > 1e-8) outDir.normalize();
        else outDir.set(0, 0, 1);
        cornerPatches.push({
          v0: faceVerts[0],
          v1: faceVerts[1],
          v2: faceVerts[2],
          outDir,
        });
      }
    }
  }

  const tangentRails: ChamferLineSeg[] = [];
  const linePositions: number[] = [];

  for (const prep of prepared) {
    emitEdgeChamfer(
      prep,
      positions,
      normals,
      indices,
      convexSegments,
      tangentRails,
      linePositions,
    );
  }

  for (const patch of cornerPatches) {
    const a = positions.length / 3;
    const triN = patch.v1.clone().sub(patch.v0).cross(patch.v2.clone().sub(patch.v0));
    if (triN.lengthSq() > 1e-10) triN.normalize();
    else triN.copy(patch.outDir);
    if (triN.dot(patch.outDir) < 0) triN.negate();

    positions.push(
      patch.v0.x, patch.v0.y, patch.v0.z,
      patch.v1.x, patch.v1.y, patch.v1.z,
      patch.v2.x, patch.v2.y, patch.v2.z,
    );
    normals.push(
      triN.x, triN.y, triN.z,
      triN.x, triN.y, triN.z,
      triN.x, triN.y, triN.z,
    );
    pushOrientedTri(positions, normals, indices, a, a + 1, a + 2);
    linePositions.push(
      patch.v0.x, patch.v0.y, patch.v0.z, patch.v1.x, patch.v1.y, patch.v1.z,
      patch.v1.x, patch.v1.y, patch.v1.z, patch.v2.x, patch.v2.y, patch.v2.z,
      patch.v2.x, patch.v2.y, patch.v2.z, patch.v0.x, patch.v0.y, patch.v0.z,
    );
  }

  const segsByBody = new Map<string, FilletConvexSegment[]>();
  for (const seg of convexSegments) {
    let list = segsByBody.get(seg.bodyId);
    if (!list) {
      list = [];
      segsByBody.set(seg.bodyId, list);
    }
    list.push(seg);
  }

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
    swapBadges,
  };
}

function prepareEdgeChamfer(
  edgeIndex: number,
  ref: ChamferEdgeRef,
  wire: TessellatedEdgeWire,
  solid: TessellatedSolid,
  pts: THREE.Vector3[],
  closed: boolean,
  dA: number,
  dB: number,
  swapped: boolean,
): PreparedEdgeChamfer | null {
  if (pts.length < 2) return null;

  const { point: midSample, tangent: midTangent } = polylineMidpointAndTangent(pts);
  const { faceA, faceB } = adjacentEdgeFaces(wire.edgeName, solid, midSample, midTangent, true);
  if (!faceA || !faceB) return null;

  const segCount = pts.length - 1;
  const segFrames: ChamferSegFrame[] = [];

  const nAMid = faceNormalNear(faceA, midSample);
  const nBMid = faceNormalNear(faceB, midSample);
  const convex = edgeConvexity(midSample, nAMid, nBMid, faceA, faceB, solid);

  for (let i = 0; i < segCount; i += 1) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const t = p1.clone().sub(p0);
    if (t.lengthSq() < 1e-10) continue;
    t.normalize();

    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    const nA = projectPerp(faceNormalNear(faceA, mid), t);
    const nB = projectPerp(faceNormalNear(faceB, mid), t);
    if (!nA || !nB) continue;

    const dot = Math.max(-0.999, Math.min(0.999, nA.dot(nB)));
    if (dot > 0.9995) continue;

    segFrames.push({
      p0,
      p1,
      t,
      nA,
      nB,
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
  const makeStation = (point: THREE.Vector3, nA: THREE.Vector3, nB: THREE.Vector3): ChamferStation | null => {
    const dotAB = nA.dot(nB);
    const rawUA = nB.clone().multiplyScalar(-1).addScaledVector(nA, dotAB).multiplyScalar(sign);
    const rawUB = nA.clone().multiplyScalar(-1).addScaledVector(nB, dotAB).multiplyScalar(sign);
    if (rawUA.lengthSq() < 1e-8 || rawUB.lengthSq() < 1e-8) return null;
    const uA = rawUA.normalize();
    const uB = rawUB.normalize();
    return {
      point: point.clone(),
      nA: nA.clone(),
      nB: nB.clone(),
      uA,
      uB,
      tA: point.clone().addScaledVector(uA, dA),
      tB: point.clone().addScaledVector(uB, dB),
    };
  };

  const stations: ChamferStation[] = [];
  for (let i = 0; i <= segFrames.length; i += 1) {
    const prev = i > 0 ? segFrames[i - 1] : closed ? segFrames[segFrames.length - 1] : null;
    const next = i < segFrames.length ? segFrames[i] : closed ? segFrames[0] : null;
    if (prev && next && prev.t.dot(next.t) > 0.5) {
      const nA = prev.nA.clone().add(next.nA).normalize();
      const nB = prev.nB.clone().add(next.nB).normalize();
      const tAvg = prev.t.clone().add(next.t).normalize();
      const pA = projectPerp(nA, tAvg) ?? next.nA;
      const pB = projectPerp(nB, tAvg) ?? next.nB;
      const st = makeStation(next.p0, pA, pB);
      if (st) {
        stations.push(st);
        continue;
      }
    }
    if (next) {
      const st = makeStation(next.p0, next.nA, next.nB);
      if (st) stations.push(st);
    } else if (prev) {
      const st = makeStation(prev.p1, prev.nA, prev.nB);
      if (st) stations.push(st);
    }
  }

  if (stations.length < 2) return null;

  return {
    edgeIndex,
    ref,
    solid,
    wire,
    faceA,
    faceB,
    dA,
    dB,
    swapped,
    pts,
    closed,
    convex,
    segFrames,
    stations,
    capStart: false,
    capEnd: false,
    startMiter: null,
    endMiter: null,
  };
}

function emitEdgeChamfer(
  prep: PreparedEdgeChamfer,
  outPos: number[],
  outNorm: number[],
  outIdx: number[],
  convexSegments: FilletConvexSegment[],
  tangentRails: ChamferLineSeg[],
  linePositions: number[],
) {
  const { solid, wire, closed, convex, segFrames, stations, dA, dB, capStart, capEnd, startMiter, endMiter } = prep;
  const maxD = Math.max(dA, dB);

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
    const minShift = -Math.max(maxShift * 1.5, maxD * 6);
    const s = Math.max(minShift, Math.min(maxShift, rawS));
    return {
      pt: [px + dirAway.x * s, py + dirAway.y * s, pz + dirAway.z * s],
      s,
    };
  };

  const railPtsA: THREE.Vector3[] = [];
  const railPtsB: THREE.Vector3[] = [];

  for (let i = 0; i < stations.length; i += 1) {
    const st = stations[i];
    let pA = st.tA.clone();
    let pB = st.tB.clone();

    const miter = i === 0 ? startMiter : i === stations.length - 1 ? endMiter : null;
    if (miter) {
      const adjust = (pt: THREE.Vector3): THREE.Vector3 => {
        let best = [pt.x, pt.y, pt.z] as [number, number, number];
        let bestS = 0;
        let has = false;
        if (miter.origin && miter.normal) {
          const hit = projectPlane(pt.x, pt.y, pt.z, miter.dirAway, miter.origin, miter.normal, miter.maxShift);
          if (hit) {
            best = hit.pt;
            bestS = hit.s;
            has = true;
          }
        }
        if (miter.endOrigin && miter.endNormal) {
          const hitEnd = projectPlane(pt.x, pt.y, pt.z, miter.dirAway, miter.endOrigin, miter.endNormal, miter.maxShift);
          if (hitEnd) {
            const outsideOther = !miter.otherWedge || !isPointInChamferWedge(hitEnd.pt[0], hitEnd.pt[1], hitEnd.pt[2], miter.otherWedge);
            if (outsideOther && (!has || hitEnd.s > bestS)) {
              best = hitEnd.pt;
            }
          }
        }
        return new THREE.Vector3(best[0], best[1], best[2]);
      };
      pA = adjust(pA);
      pB = adjust(pB);
    }

    if (i === 0) {
      if (prep.pinStartA) pA = prep.pinStartA.clone();
      if (prep.pinStartB) pB = prep.pinStartB.clone();
    } else if (i === stations.length - 1) {
      if (prep.pinEndA) pA = prep.pinEndA.clone();
      if (prep.pinEndB) pB = prep.pinEndB.clone();
    }

    railPtsA.push(pA);
    railPtsB.push(pB);
  }

  const segCount = stations.length - 1;
  const segNormals: THREE.Vector3[] = new Array(segCount);
  for (let i = 0; i < segCount; i += 1) {
    const a0 = railPtsA[i];
    const b0 = railPtsB[i];
    const a1 = railPtsA[i + 1];
    const outHint = stations[i].nA.clone().add(stations[i].nB).normalize();
    const e1 = b0.clone().sub(a0);
    const e2 = a1.clone().sub(a0);
    let n = e1.cross(e2);
    if (n.lengthSq() < 1e-10) {
      n = outHint.clone();
    } else {
      n.normalize();
      if (n.dot(outHint) < 0) n.negate();
    }
    segNormals[i] = n;
  }

  // Smoothly interpolate vertex normals across curved segments (e.g. cylindrical/circular chamfers)
  // while keeping sharp corners (>= ~45 deg) crisp, with zero extra triangles.
  const SMOOTH_DOT = 0.7;
  const stationNormalFor = (segIdx: number, stationIdx: number): THREE.Vector3 => {
    const cur = segNormals[segIdx];
    let neighborIdx = -1;
    if (stationIdx === segIdx) {
      if (segIdx > 0) neighborIdx = segIdx - 1;
      else if (closed && segCount > 1) neighborIdx = segCount - 1;
    } else {
      if (segIdx + 1 < segCount) neighborIdx = segIdx + 1;
      else if (closed && segCount > 1) neighborIdx = 0;
    }
    if (neighborIdx >= 0) {
      const other = segNormals[neighborIdx];
      if (cur.dot(other) > SMOOTH_DOT) {
        const avg = cur.clone().add(other);
        if (avg.lengthSq() > 1e-10) return avg.normalize();
      }
    }
    return cur;
  };

  for (let i = 0; i < segCount; i += 1) {
    const a0 = railPtsA[i];
    const b0 = railPtsB[i];
    const a1 = railPtsA[i + 1];
    const b1 = railPtsB[i + 1];

    const n0 = stationNormalFor(i, i);
    const n1 = stationNormalFor(i, i + 1);

    const base = outPos.length / 3;
    outPos.push(
      a0.x, a0.y, a0.z,
      b0.x, b0.y, b0.z,
      b1.x, b1.y, b1.z,
      a1.x, a1.y, a1.z,
    );
    outNorm.push(
      n0.x, n0.y, n0.z,
      n0.x, n0.y, n0.z,
      n1.x, n1.y, n1.z,
      n1.x, n1.y, n1.z,
    );
    pushOrientedTri(outPos, outNorm, outIdx, base, base + 1, base + 2);
    pushOrientedTri(outPos, outNorm, outIdx, base, base + 2, base + 3);
  }

  for (let i = 0; i < segFrames.length; i += 1) {
    if (!convex) continue;
    const sf = segFrames[i];
    convexSegments.push({
      kind: 'chamfer',
      bodyId: solid.bodyId,
      edgeKey: wire.edgeName,
      p0: sf.p0.clone(),
      p1: sf.p1.clone(),
      c0: new THREE.Vector3(),
      c1: new THREE.Vector3(),
      nA: sf.nA.clone(),
      nB: sf.nB.clone(),
      m0: sf.m0.clone(),
      m1: sf.m1.clone(),
      radius: maxD,
      dA,
      dB,
    });
  }

  for (let i = 0; i < railPtsA.length - 1; i += 1) {
    tangentRails.push(
      { bodyId: solid.bodyId, edgeKey: wire.edgeName, a: railPtsA[i].clone(), b: railPtsA[i + 1].clone() },
      { bodyId: solid.bodyId, edgeKey: wire.edgeName, a: railPtsB[i].clone(), b: railPtsB[i + 1].clone() },
    );
  }

  const emitBoundaryLine = (idx: number, miter: ChamferMiterPlane | null) => {
    const a = railPtsA[idx];
    const b = railPtsB[idx];
    if (miter && !miter.primaryMiterLine) return;
    linePositions.push(a.x, a.y, a.z, b.x, b.y, b.z);
  };

  if (startMiter?.emitLine) emitBoundaryLine(0, startMiter);
  if (endMiter?.emitLine) emitBoundaryLine(stations.length - 1, endMiter);

  if (!closed) {
    const ends: { idx: number; active: boolean; dir: number }[] = [
      { idx: 0, active: capStart, dir: -1 },
      { idx: stations.length - 1, active: capEnd, dir: 1 },
    ];
    for (const { idx, active, dir } of ends) {
      if (!active) continue;
      const st = stations[idx];
      const seg = idx === 0 ? segFrames[0] : segFrames[segFrames.length - 1];
      const capN = seg.t.clone().multiplyScalar(dir);
      const a = railPtsA[idx];
      const b = railPtsB[idx];
      const p = st.point;
      linePositions.push(a.x, a.y, a.z, b.x, b.y, b.z);

      const base = outPos.length / 3;
      outPos.push(p.x, p.y, p.z, a.x, a.y, a.z, b.x, b.y, b.z);
      outNorm.push(capN.x, capN.y, capN.z, capN.x, capN.y, capN.z, capN.x, capN.y, capN.z);
      pushOrientedTri(outPos, outNorm, outIdx, base, base + 1, base + 2);
    }
  }
}

function isPointInChamferWedge(qx: number, qy: number, qz: number, w: ChamferWedgeRef): boolean {
  if ((qx - w.tA.x) * (-w.uA.x) + (qy - w.tA.y) * (-w.uA.y) + (qz - w.tA.z) * (-w.uA.z) < -1e-3) return false;
  if ((qx - w.tB.x) * (-w.uB.x) + (qy - w.tB.y) * (-w.uB.y) + (qz - w.tB.z) * (-w.uB.z) < -1e-3) return false;
  return (qx - w.tA.x) * w.nBevel.x + (qy - w.tA.y) * w.nBevel.y + (qz - w.tA.z) * w.nBevel.z >= -1e-3;
}

function sharedAndOtherInfo(
  stA: ChamferStation,
  dAA: number,
  dAB: number,
  stB: ChamferStation,
  dBA: number,
  dBB: number,
): {
  sharedNormal: THREE.Vector3;
  otherNormalA: THREE.Vector3;
  otherNormalB: THREE.Vector3;
  uSharedA: THREE.Vector3;
  dSharedA: number;
  uSharedB: THREE.Vector3;
  dSharedB: number;
  sharedOnA: 'A' | 'B';
  sharedOnB: 'A' | 'B';
} | null {
  const candidates: [
    'A' | 'B', THREE.Vector3, THREE.Vector3, number, THREE.Vector3,
    'A' | 'B', THREE.Vector3, THREE.Vector3, number, THREE.Vector3,
  ][] = [
    ['A', stA.nA, stA.uA, dAA, stA.nB, 'A', stB.nA, stB.uA, dBA, stB.nB],
    ['A', stA.nA, stA.uA, dAA, stA.nB, 'B', stB.nB, stB.uB, dBB, stB.nA],
    ['B', stA.nB, stA.uB, dAB, stA.nA, 'A', stB.nA, stB.uA, dBA, stB.nB],
    ['B', stA.nB, stA.uB, dAB, stA.nA, 'B', stB.nB, stB.uB, dBB, stB.nA],
  ];
  for (const [sOnA, sNA, uSA, dSA, oNA, sOnB, sNB, uSB, dSB, oNB] of candidates) {
    if (sNA.dot(sNB) > 0.985) {
      return {
        sharedNormal: sNA.clone().add(sNB).normalize(),
        otherNormalA: oNA.clone(),
        otherNormalB: oNB.clone(),
        uSharedA: uSA.clone(),
        dSharedA: dSA,
        uSharedB: uSB.clone(),
        dSharedB: dSB,
        sharedOnA: sOnA,
        sharedOnB: sOnB,
      };
    }
  }
  return null;
}

function intersectFaceRails(
  cornerPos: THREE.Vector3,
  uA: THREE.Vector3,
  dA: number,
  tA: THREE.Vector3,
  uB: THREE.Vector3,
  dB: number,
  tB: THREE.Vector3,
  planeNormal: THREE.Vector3,
): THREE.Vector3 | null {
  // Solve pA + sA * tA = pB + sB * tB projected onto planeNormal
  const pA = cornerPos.clone().addScaledVector(uA, dA);
  const pB = cornerPos.clone().addScaledVector(uB, dB);
  const rhs = pB.clone().sub(pA);
  const tACrossN = tA.clone().cross(planeNormal);
  const tBCrossN = tB.clone().cross(planeNormal);
  const denom = tA.dot(tBCrossN);
  if (Math.abs(denom) < 1e-4) {
    // Nearly parallel rails: midpoint of shifted points
    void tACrossN;
    return pA.clone().add(pB).multiplyScalar(0.5);
  }
  const sA = rhs.dot(tBCrossN) / denom;
  return pA.addScaledVector(tA, sA);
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
