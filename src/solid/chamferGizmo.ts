/**
 * Chamfer arrow framing and tangent-chain helpers.
 * Equal mode: 1 arrow along the bisector (same orientation convention as Fillet).
 * Two-distance mode: 2 arrows flat on the two adjacent faces pointing along their setback axes.
 */
import * as THREE from 'three';
import { TessellatedEdgeWire, TessellatedSolid } from '../kernel/adapter';
import { chamferEdgeRef, type ChamferEdgeRef } from './chamfer';
import {
  adjacentEdgeFaces,
  bodyEdgeRefs,
  edgeConvexity,
  edgeTangentNear,
  edgeWireMidpoint,
  expandTangentChain,
  faceBoundaryEdgeRefs,
  faceNormalNear,
  localAwayDir,
  projectPointToEdgeWire,
} from './filletGizmo';

export { edgeWireMidpoint, projectPointToEdgeWire };

export interface ChamferGizmoFrame {
  origin: THREE.Vector3;
  tangent: THREE.Vector3;
  direction: THREE.Vector3;
  air: THREE.Vector3;
  convex: boolean;
  /** Inward face direction for Face A (canonical first face) and Face B (canonical second face). */
  uA: THREE.Vector3;
  uB: THREE.Vector3;
  nA: THREE.Vector3;
  nB: THREE.Vector3;
  faceAName: string;
  faceBName: string;
}

/**
 * Computes equal-mode bisector direction and per-face tangent setback directions for an edge.
 */
export function chamferGizmoFrame(
  edgeWire: TessellatedEdgeWire,
  solid: TessellatedSolid,
  anchor?: THREE.Vector3 | null,
): ChamferGizmoFrame | null {
  const origin = anchor ? projectPointToEdgeWire(anchor, edgeWire.points) : edgeWireMidpoint(edgeWire.points);
  const tangent = edgeTangentNear(edgeWire.points, origin);

  const { faceA, faceB } = adjacentEdgeFaces(edgeWire.edgeName, solid, origin, tangent, true);
  const faceAName = faceA?.faceName ?? '';
  const faceBName = faceB?.faceName ?? '';

  let normalA: THREE.Vector3 | null = faceA ? faceNormalNear(faceA, origin) : null;
  let normalB: THREE.Vector3 | null = faceB ? faceNormalNear(faceB, origin) : null;

  if (!normalA) normalA = new THREE.Vector3(0, 0, 1);
  if (!normalB) normalB = new THREE.Vector3(normalA.y, normalA.z, normalA.x);

  // Project normals perpendicular to edge tangent for accurate bevel geometry
  const nA = projectPerp(normalA, tangent) ?? normalA.clone().normalize();
  const nB = projectPerp(normalB, tangent) ?? normalB.clone().normalize();

  let air = nA.clone().add(nB);
  if (air.lengthSq() < 1e-4) {
    air = new THREE.Vector3(-nA.y, nA.x, nA.z);
    if (air.lengthSq() < 1e-4) air.set(0, 1, 0);
  }
  air.normalize();

  let convex = true;
  if (faceA && faceB) {
    convex = edgeConvexity(origin, nA, nB, faceA, faceB, solid);
  } else {
    const bodyCenter = solidCentroid(solid);
    const toCenter = bodyCenter.sub(origin);
    convex = air.dot(toCenter) < 0;
  }

  const awayA = faceA ? localAwayDir(faceA, origin) : null;
  const awayB = faceB ? localAwayDir(faceB, origin) : null;
  const sign = convex ? 1 : -1;
  const dotAB = nA.dot(nB);
  const rawUA = nB.clone().multiplyScalar(-1).addScaledVector(nA, dotAB).multiplyScalar(sign);
  const rawUB = nA.clone().multiplyScalar(-1).addScaledVector(nB, dotAB).multiplyScalar(sign);

  const uA = rawUA.lengthSq() > 1e-8 ? rawUA.normalize() : (awayA ? awayA.clone().normalize() : tangent.clone().cross(nA).normalize());
  const uB = rawUB.lengthSq() > 1e-8 ? rawUB.normalize() : (awayB ? awayB.clone().normalize() : tangent.clone().cross(nB).normalize());
  const direction = convex ? air.clone().negate() : air.clone();

  return {
    origin,
    tangent,
    direction,
    air,
    convex,
    uA,
    uB,
    nA,
    nB,
    faceAName,
    faceBName,
  };
}

function projectPerp(n: THREE.Vector3, tangent: THREE.Vector3): THREE.Vector3 | null {
  const proj = n.clone().addScaledVector(tangent, -n.dot(tangent));
  if (proj.lengthSq() < 1e-8) return null;
  return proj.normalize();
}

function solidCentroid(solid: TessellatedSolid): THREE.Vector3 {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let total = 0;
  for (const face of solid.faces) {
    for (let i = 0; i + 2 < face.positions.length; i += 3) {
      sx += face.positions[i];
      sy += face.positions[i + 1];
      sz += face.positions[i + 2];
      total += 1;
    }
  }
  if (total === 0) return new THREE.Vector3();
  return new THREE.Vector3(sx / total, sy / total, sz / total);
}

/**
 * The tangent run a chamfer bevels, seed first.
 */
export function chamferChainRefs(
  bodyId: string,
  seedName: string,
  solid: Pick<TessellatedSolid, 'edges' | 'nameTable'>,
  tangentChain = true,
): ChamferEdgeRef[] {
  const wire = solid.edges.find((item) => item.edgeName === seedName);
  const names =
    tangentChain && wire ? expandTangentChain(wire, solid.edges).map((item) => item.edgeName) : [seedName];
  const refs: ChamferEdgeRef[] = [];
  for (const name of names) {
    const signature = solid.nameTable.edges.get(name)?.signature;
    if (!signature) continue;
    refs.push(chamferEdgeRef(bodyId, name, signature));
  }
  return refs;
}

export function chamferFaceBoundaryEdgeRefs(
  bodyId: string,
  faceName: string,
  solid: Pick<TessellatedSolid, 'faces' | 'edges' | 'nameTable'>,
): ChamferEdgeRef[] {
  return faceBoundaryEdgeRefs(bodyId, faceName, solid).map((ref) =>
    chamferEdgeRef(ref.body, ref.name, ref.signature),
  );
}

export function chamferBodyEdgeRefs(
  bodyId: string,
  solid: Pick<TessellatedSolid, 'edges' | 'nameTable'>,
): ChamferEdgeRef[] {
  return bodyEdgeRefs(bodyId, solid).map((ref) =>
    chamferEdgeRef(ref.body, ref.name, ref.signature),
  );
}
