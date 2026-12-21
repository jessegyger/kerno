import type { Edge, Face, Part as SmlibPart, Vector } from '@classcad/smlibwasm';

/**
 * Exact chamfer distance for a 45° support-free bottom chamfer that transitions
 * **G1 tangentially** into a circular fillet of radius `R` on a 90° edge:
 *
 *   c = R * (2 - sqrt(2)) ≈ 0.58578644 * R
 *
 * Geometry (vertical wall x = 0, horizontal bed z = 0, solid in x <= 0, z >= 0):
 *  - Chamfer runs 45° from (-c, 0) to (0, c).
 *  - Fillet of radius R on the upper 135° edge (0, c) has setback
 *    t = R * tan(22.5°) = R * (sqrt(2) - 1) = (c * sqrt(2)) / 2 — EXACTLY half the chamfer face!
 *  - Upper tangent point hits the vertical wall at (0, c + t) = (0, R).
 *  - Lower tangent point hits the exact midpoint (-c/2, c/2) of the 45° chamfer.
 *  - Every point on the bottom-to-wall blend has overhang ≤ 45° (support-free FDM printing).
 */
export const PRINT_HYBRID_CHAMFER_FACTOR = 2 - Math.SQRT2;

export const PRINT_HYBRID_DEFAULT_ANGLE_DEG = 45;

export function printHybridChamferDistance(radius: number): number {
  return radius * PRINT_HYBRID_CHAMFER_FACTOR;
}

/**
 * Exact two-distance chamfer setbacks `(dBed, dWall)` for a chamfer leaving the bed face
 * at angle `angleDeg` (measured from the bed face) and transitioning **G1 tangentially**
 * into a circular fillet of radius `R` tangent to the wall at height `R`:
 *
 *   dBed  = R * (sin(α) + cos(α) - 1) / sin(α)
 *   dWall = R * (sin(α) + cos(α) - 1) / cos(α)
 *
 * At α = 45°, both equal R * (2 - sqrt(2)) ≈ 0.5858 * R.
 */
export function printHybridChamferDistances(
  radius: number,
  angleDeg = PRINT_HYBRID_DEFAULT_ANGLE_DEG,
): { dBed: number; dWall: number; angleDeg: number } {
  const clamped = Math.max(15, Math.min(75, Number.isFinite(angleDeg) ? angleDeg : PRINT_HYBRID_DEFAULT_ANGLE_DEG));
  const a = (clamped * Math.PI) / 180;
  const s = Math.sin(a);
  const c = Math.cos(a);
  const num = s + c - 1;
  return {
    dBed: radius * (num / s),
    dWall: radius * (num / c),
    angleDeg: clamped,
  };
}

function edgeMidpoint(e: Edge): Vector {
  try {
    return e.pointAt(0.5);
  } catch {
    return e.start.add(e.end).mul(0.5);
  }
}

function faceNormalAt(f: Face, pt: Vector): Vector | null {
  try {
    const n = f.normalAt(pt);
    return n.length > 1e-6 ? n.normalized() : null;
  } catch {
    try {
      const n = f.normalAt();
      return n.length > 1e-6 ? n.normalized() : null;
    } catch {
      return null;
    }
  }
}

function isFlatOrConvexCorner(e: Edge, mid: Vector): number | null {
  const faces = e.faces();
  if (faces.length < 2) return null;
  const n0 = faceNormalAt(faces[0]!, mid);
  const n1 = faceNormalAt(faces[1]!, mid);
  if (!n0 || !n1) return null;
  return n0.dot(n1);
}

/**
 * Determine the expected 3D midpoint of the **upper** chamfer-to-wall edge on a 90° edge.
 * Prefers shifting away from the more downward-facing adjacent face (the print-bed face).
 */
function expectedUpperEdgePoint(
  e: Edge,
  dBed: number,
  dWall: number,
  flip = false,
): {
  mid: Vector;
  bedFace: Face;
  upperTarget: Vector;
  lowerTarget: Vector;
  length: number;
} | null {
  const mid = edgeMidpoint(e);
  const faces = e.faces();
  if (faces.length < 2) return null;
  const n0 = faceNormalAt(faces[0]!, mid);
  const n1 = faceNormalAt(faces[1]!, mid);
  if (!n0 || !n1) return null;

  // Pick whichever adjacent face faces more downward (smaller z component) as the bed face.
  // When `flip` is true, swap bed/wall so the tangent arc rolls onto the opposite face.
  const firstIsBed = n0.z <= n1.z;
  const bedFace = flip ? (firstIsBed ? faces[1]! : faces[0]!) : (firstIsBed ? faces[0]! : faces[1]!);
  const bedNormal = flip ? (firstIsBed ? n1 : n0) : (firstIsBed ? n0 : n1);
  const wallNormal = flip ? (firstIsBed ? n0 : n1) : (firstIsBed ? n1 : n0);

  return {
    mid,
    bedFace,
    // Shifting from the original edge inward along the wall face (away from the bed face)
    // lands directly on the upper chamfer-to-wall edge at distance `dWall`.
    upperTarget: mid.sub(bedNormal.mul(dWall)),
    lowerTarget: mid.sub(wallNormal.mul(dBed)),
    length: e.length,
  };
}

/**
 * Build a 3D-print support-free hybrid chamfer-to-fillet on `selected` edges:
 * 1. Apply an `angleDeg` chamfer (`45°` default) with exact tangent setbacks `(dBed, dWall)`.
 * 2. Locate the newly created upper (chamfer-to-wall) obtuse edges.
 * 3. Apply a constant-radius circular fillet of radius `R` along those upper edges.
 */
export function buildPrintHybridFillet(
  work: SmlibPart,
  selected: Edge[],
  radius: number,
  options?: {
    propagate?: boolean;
    flip?: boolean;
    angleDeg?: number;
  },
): SmlibPart {
  if (!(radius > 0)) throw new Error('Fillet radius must be greater than zero.');
  if (selected.length === 0) throw new Error('Print fillet needs at least one edge.');

  const { dBed, dWall, angleDeg } = printHybridChamferDistances(radius, options?.angleDeg);
  const isSymmetric45 = Math.abs(angleDeg - 45) < 0.05;
  const propagate = options?.propagate !== false;
  const flip = options?.flip === true;

  // Record expected target locations for the upper chamfer-to-wall edges BEFORE chamfering.
  const targets = selected
    .map((e) => expectedUpperEdgePoint(e, dBed, dWall, flip))
    .filter((t): t is NonNullable<typeof t> => t !== null);

  if (targets.length === 0) {
    throw new Error('Could not resolve adjacent faces for 3D-print hybrid fillet.');
  }

  // Step 1: Chamfer on the selected edges (symmetric fast path at 45°, exact two-distance otherwise).
  let chamfered: SmlibPart;
  if (isSymmetric45) {
    chamfered = propagate
      ? work.chamfer(selected, dBed)
      : work.chamfer(selected, dBed, { propagate: false } as never);
  } else {
    const refFaces = targets.map((t) => t.bedFace);
    chamfered = work.chamfer(selected, dBed, {
      length2: dWall,
      reference: refFaces,
      propagate,
    } as never);
  }
  if (!chamfered.isValid()) {
    throw new Error('3D-print fillet chamfer step failed — try a smaller radius or different angle.');
  }

  // Step 2: Find the newly created upper chamfer-to-wall edges on `chamfered`.
  const allEdges = [...chamfered.edges()];
  const upperEdges: Edge[] = [];
  const used = new Set<number>();
  const maxRefDist = Math.max(dBed, dWall);

  for (const tgt of targets) {
    let bestIdx = -1;
    let bestDist = Math.max(0.75, maxRefDist * 0.65);
    for (let i = 0; i < allEdges.length; i += 1) {
      if (used.has(i)) continue;
      const cand = allEdges[i]!;
      if (cand.length < 1e-4) continue;
      const candMid = edgeMidpoint(cand);
      const dUpper = candMid.sub(tgt.upperTarget).length;
      const dLower = candMid.sub(tgt.lowerTarget).length;
      // Must be strictly closer to the upper chamfer-to-wall edge than the bed edge.
      if (dUpper >= dLower) continue;
      // Must be an obtuse edge (45° chamfer meeting a vertical wall => dot ≈ cos(45°) ≈ 0.707).
      const dot = isFlatOrConvexCorner(cand, candMid);
      if (dot === null || dot < 0.25) continue;
      if (dUpper < bestDist) {
        bestDist = dUpper;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      used.add(bestIdx);
      upperEdges.push(allEdges[bestIdx]!);
    }
  }

  if (upperEdges.length === 0) {
    throw new Error('Could not locate upper chamfer edge for 3D-print hybrid fillet — try a smaller radius.');
  }

  // Step 3: Tangent circular fillet of radius `R` along the upper 135° chamfer-to-wall edges.
  const result = propagate
    ? chamfered.fillet(upperEdges, radius)
    : chamfered.fillet(upperEdges, radius, { propagate: false } as never);
  if (!result.isValid()) {
    throw new Error('3D-print hybrid fillet failed at this radius — try a smaller radius.');
  }
  return result;
}
