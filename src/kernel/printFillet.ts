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

/**
 * Maximum `faceNormal · printUpAxis` for an adjacent face to count as downward-facing
 * (an overhang that needs a support-free chamfer-to-fillet, whether on the bed z = 0 or elevated).
 * `-0.2` ≈ 11.5° below horizontal: excludes vertical walls (`dot ≈ 0`) and top/upward faces (`dot > 0`).
 */
export const PRINT_OVERHANG_FACE_DOT_LIMIT = -0.2;

export function printHybridChamferDistance(radius: number): number {
  return radius * PRINT_HYBRID_CHAMFER_FACTOR;
}

/**
 * Exact two-distance chamfer setbacks `(dBed, dWall)` for a chamfer leaving the bed face
 * at angle `angleDeg` (measured UP from the bed face) and transitioning **G1 tangentially**
 * into a circular fillet of radius `R` on a corner with exterior dihedral turn angle `betaRad`
 * (`acos(bedNormal · wallNormal)` — `π/2` for a 90° vertical wall, `< π/2` for an outward-flared
 * wall, `> π/2` for an inward-sloped overhang wall).
 *
 * Law of Sines on the chamfer triangle (interior angle `π - β`, bed angle `α`, wall angle `γ = β - α`):
 *   t     = R · tan((β - α) / 2)                   (fillet setback along chamfer & wall)
 *   dWall = R · (tan(β / 2) - tan((β - α) / 2))    (total setback dWall + t = R·tan(β/2))
 *   dBed  = dWall · sin(β - α) / sin(α)
 *
 * When `β ≤ α + 0.03` (the wall itself is already shallower than `α`), `skipChamfer` is true
 * because a pure circular fillet already satisfies the overhang angle.
 */
export function printHybridChamferDistancesForCorner(
  radius: number,
  angleDeg = PRINT_HYBRID_DEFAULT_ANGLE_DEG,
  betaRad = Math.PI / 2,
): { dBed: number; dWall: number; angleDeg: number; skipChamfer: boolean } {
  const clamped = Math.max(15, Math.min(75, Number.isFinite(angleDeg) ? angleDeg : PRINT_HYBRID_DEFAULT_ANGLE_DEG));
  const alpha = (clamped * Math.PI) / 180;
  const beta = Math.max(0.05, Math.min(Math.PI - 0.05, Number.isFinite(betaRad) ? betaRad : Math.PI / 2));
  if (beta <= alpha + 0.03) {
    return { dBed: 0, dWall: 0, angleDeg: clamped, skipChamfer: true };
  }
  const gamma = beta - alpha;
  const dWall = radius * (Math.tan(beta / 2) - Math.tan(gamma / 2));
  const dBed = dWall * (Math.sin(gamma) / Math.sin(alpha));
  return {
    dBed,
    dWall,
    angleDeg: clamped,
    skipChamfer: !(dBed > 1e-6 && dWall > 1e-6),
  };
}

/**
 * Exact two-distance chamfer setbacks `(dBed, dWall)` for a 90° vertical wall.
 * Preserved as a convenience wrapper over `printHybridChamferDistancesForCorner`.
 */
export function printHybridChamferDistances(
  radius: number,
  angleDeg = PRINT_HYBRID_DEFAULT_ANGLE_DEG,
): { dBed: number; dWall: number; angleDeg: number } {
  const { dBed, dWall, angleDeg: clamped } = printHybridChamferDistancesForCorner(radius, angleDeg, Math.PI / 2);
  return { dBed, dWall, angleDeg: clamped };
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

interface PrintEdgePlan {
  edge: Edge;
  mid: Vector;
  dir: Vector | null;
  bedFace: Face;
  dBed: number;
  dWall: number;
  skipChamfer: boolean;
  upperTarget: Vector;
  lowerTarget: Vector;
  length: number;
}

function edgeDirectionAtMid(e: Edge): Vector | null {
  try {
    const t = e.tangentAt(0.5);
    return t.length > 1e-6 ? t.normalized() : null;
  } catch {
    try {
      const d = e.end.sub(e.start);
      return d.length > 1e-6 ? d.normalized() : null;
    } catch {
      return null;
    }
  }
}

/**
 * Measure the true dihedral angle on edge `e`, identify which adjacent face is the print bottom
 * (using `upAxis`), and compute the exact asymmetric chamfer distances `(dBed, dWall)` and
 * upper chamfer-to-wall target midpoint for ANY convex downward-facing edge.
 *
 * Non-overhang edges (vertical, top, upward-facing) and non-convex (concave/smooth) edges are
 * marked `skipChamfer: true` so they receive a normal circular fillet instead of erroring.
 */
function planPrintEdge(
  e: Edge,
  radius: number,
  angleDeg: number,
  flip = false,
  upAxis: readonly [number, number, number] = [0, 0, 1],
): PrintEdgePlan | null {
  const mid = edgeMidpoint(e);
  const dir = edgeDirectionAtMid(e);
  const faces = e.faces();
  if (faces.length < 2) return null;
  const n0 = faceNormalAt(faces[0]!, mid);
  const n1 = faceNormalAt(faces[1]!, mid);
  if (!n0 || !n1) return null;

  let convexity: string | undefined;
  try {
    convexity = (e as { convexity?: string }).convexity;
  } catch {
    convexity = undefined;
  }
  const isConvex = convexity === undefined || convexity === 'convex';

  const uLen = Math.hypot(upAxis[0], upAxis[1], upAxis[2]) || 1;
  const ux = upAxis[0] / uLen;
  const uy = upAxis[1] / uLen;
  const uz = upAxis[2] / uLen;

  // Pick whichever adjacent face faces more downward along `upAxis` (more negative dot) as the bed face.
  const dot0 = n0.x * ux + n0.y * uy + n0.z * uz;
  const dot1 = n1.x * ux + n1.y * uy + n1.z * uz;
  const minDot = Math.min(dot0, dot1);
  const hasDownwardFace = minDot < PRINT_OVERHANG_FACE_DOT_LIMIT;

  const firstIsBed = dot0 <= dot1;
  const bedFace = flip ? (firstIsBed ? faces[1]! : faces[0]!) : (firstIsBed ? faces[0]! : faces[1]!);
  const bedNormal = flip ? (firstIsBed ? n1 : n0) : (firstIsBed ? n0 : n1);
  const wallNormal = flip ? (firstIsBed ? n0 : n1) : (firstIsBed ? n1 : n0);

  if (!isConvex || !hasDownwardFace) {
    return {
      edge: e,
      mid,
      dir,
      bedFace,
      dBed: 0,
      dWall: 0,
      skipChamfer: true,
      upperTarget: mid,
      lowerTarget: mid,
      length: e.length,
    };
  }

  const cosBeta = Math.max(-1, Math.min(1, bedNormal.dot(wallNormal)));
  const beta = Math.acos(cosBeta);
  const { dBed, dWall, skipChamfer } = printHybridChamferDistancesForCorner(radius, angleDeg, beta);

  // Unit vector lying in the wall plane pointing away from the original edge:
  // projection of (-bedNormal) onto the wall plane = normalize(wallNormal * (bedNormal·wallNormal) - bedNormal).
  const wallInwardRaw = wallNormal.mul(cosBeta).sub(bedNormal);
  const wallDir = wallInwardRaw.length > 1e-6 ? wallInwardRaw.normalized() : bedNormal.mul(-1);
  const bedInwardRaw = bedNormal.mul(cosBeta).sub(wallNormal);
  const bedDir = bedInwardRaw.length > 1e-6 ? bedInwardRaw.normalized() : wallNormal.mul(-1);

  return {
    edge: e,
    mid,
    dir,
    bedFace,
    dBed,
    dWall,
    skipChamfer,
    upperTarget: mid.add(wallDir.mul(dWall)),
    lowerTarget: mid.add(bedDir.mul(dBed)),
    length: e.length,
  };
}

/**
 * Build a 3D-print support-free hybrid chamfer-to-fillet on `selected` edges:
 * 1. Measure each edge's true dihedral angle and bed face (respecting `upAxis`).
 * 2. Apply an exact two-distance chamfer `(dBed, dWall)` so the chamfer leaves the bed at `angleDeg`
 *    regardless of whether the wall is 90° vertical or drafted/slanted.
 * 3. Locate the newly created upper (chamfer-to-wall) edges and apply a tangent circular fillet `R`.
 */
export function buildPrintHybridFillet(
  work: SmlibPart,
  selected: Edge[],
  radius: number,
  options?: {
    propagate?: boolean;
    flip?: boolean;
    angleDeg?: number;
    upAxis?: readonly [number, number, number];
  },
): SmlibPart {
  if (!(radius > 0)) throw new Error('Fillet radius must be greater than zero.');
  if (selected.length === 0) throw new Error('Print fillet needs at least one edge.');

  const angleDeg = Math.max(
    15,
    Math.min(75, Number.isFinite(options?.angleDeg) ? options!.angleDeg! : PRINT_HYBRID_DEFAULT_ANGLE_DEG),
  );
  const propagate = options?.propagate !== false;
  const flip = options?.flip === true;
  const upAxis = options?.upAxis ?? ([0, 0, 1] as const);

  // Plan every selected edge BEFORE chamfering.
  const plans = selected
    .map((e) => planPrintEdge(e, radius, angleDeg, flip, upAxis))
    .filter((p): p is PrintEdgePlan => p !== null);

  if (plans.length === 0) {
    throw new Error('Could not resolve adjacent faces for 3D-print hybrid fillet.');
  }

  // If every selected edge's wall is already shallower than `angleDeg`, a plain circular fillet is already printable.
  const chamferPlans = plans.filter((p) => !p.skipChamfer);
  if (chamferPlans.length === 0) {
    const plain = propagate
      ? work.fillet(selected, radius)
      : work.fillet(selected, radius, { propagate: false } as never);
    if (!plain.isValid()) {
      throw new Error('3D-print hybrid fillet failed at this radius — try a smaller radius.');
    }
    return plain;
  }

  // Step 1: Chamfer. Only use the symmetric fast path when ALL edges have dBed ≈ dWall (90° corner at 45°).
  // For any slanted wall or non-45° angle, apply exact two-distance chamfer `(dBed, dWall)` with `reference: bedFace`.
  let chamfered: SmlibPart = work;
  const first = chamferPlans[0]!;
  const uniformDistances = chamferPlans.every(
    (p) => Math.abs(p.dBed - first.dBed) < 1e-3 && Math.abs(p.dWall - first.dWall) < 1e-3,
  );
  const isSymmetric = uniformDistances && Math.abs(first.dBed - first.dWall) < 1e-4;

  if (isSymmetric) {
    const edgesToChamfer = chamferPlans.map((p) => p.edge);
    chamfered = propagate
      ? work.chamfer(edgesToChamfer, first.dBed)
      : work.chamfer(edgesToChamfer, first.dBed, { propagate: false } as never);
  } else if (uniformDistances) {
    const edgesToChamfer = chamferPlans.map((p) => p.edge);
    const refFaces = chamferPlans.map((p) => p.bedFace);
    chamfered = work.chamfer(edgesToChamfer, first.dBed, {
      length2: first.dWall,
      reference: refFaces,
      propagate,
    } as never);
  } else {
    // Mixed wall angles: chamfer each edge with its own exact `(dBed, dWall)` by re-locating on `chamfered`.
    for (const p of chamferPlans) {
      const liveEdges = [...chamfered.edges()];
      let match: Edge | null = null;
      let bestDist = 0.25;
      for (const le of liveEdges) {
        const d = edgeMidpoint(le).sub(p.mid).length;
        if (d < bestDist) {
          bestDist = d;
          match = le;
        }
      }
      if (!match) continue;
      const livePlan = planPrintEdge(match, radius, angleDeg, flip, upAxis);
      if (!livePlan || livePlan.skipChamfer) continue;
      chamfered = Math.abs(livePlan.dBed - livePlan.dWall) < 1e-4
        ? chamfered.chamfer([match], livePlan.dBed, { propagate: false } as never)
        : chamfered.chamfer([match], livePlan.dBed, {
            length2: livePlan.dWall,
            reference: [livePlan.bedFace],
            propagate: false,
          } as never);
    }
  }
  if (!chamfered.isValid()) {
    throw new Error('3D-print fillet chamfer step failed — try a smaller radius or different angle.');
  }

  // Step 2: Find the newly created upper chamfer-to-wall edges on `chamfered`,
  // and relocate any non-overhang / non-convex edges so they receive a normal circular fillet.
  const plainPlans = plans.filter((p) => p.skipChamfer);
  const allEdges = [...chamfered.edges()];
  const upperEdges: Edge[] = [];
  const used = new Set<number>();

  for (const tgt of chamferPlans) {
    const maxRefDist = Math.max(tgt.dBed, tgt.dWall);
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
      const dot = isFlatOrConvexCorner(cand, candMid);
      if (dot === null || dot < -0.1) continue;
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

  const maxChamferShift = chamferPlans.reduce((acc, p) => Math.max(acc, p.dBed, p.dWall), 0);
  const plainEdges: Edge[] = [];
  if (plainPlans.length > 0) {
    for (const tgt of plainPlans) {
      let bestIdx = -1;
      let bestScore = Infinity;
      const maxMidShift = Math.max(0.75, maxChamferShift * 0.85);
      for (let i = 0; i < allEdges.length; i += 1) {
        if (used.has(i)) continue;
        const cand = allEdges[i]!;
        if (cand.length < 1e-4) continue;
        const candMid = edgeMidpoint(cand);
        const delta = candMid.sub(tgt.mid);
        const dist = delta.length;
        if (dist > maxMidShift) continue;
        // Require roughly matching direction when available so shortened edges still match cleanly
        // without grabbing a nearby chamfer transition edge.
        if (tgt.dir) {
          const candDir = edgeDirectionAtMid(cand);
          if (candDir && Math.abs(candDir.dot(tgt.dir)) < 0.92) continue;
          const proj = tgt.dir.mul(delta.dot(tgt.dir));
          const perp = delta.sub(proj).length;
          if (perp > 0.25) continue;
          const score = perp * 10 + dist;
          if (score < bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        } else if (dist < bestScore) {
          bestScore = dist;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        used.add(bestIdx);
        plainEdges.push(allEdges[bestIdx]!);
      }
    }
  }

  // Step 3: Tangent circular fillet of radius `R` along the upper chamfer-to-wall edges
  // (plus any non-overhang / non-convex edges mixed into the selection).
  const allFilletEdges = [...upperEdges, ...plainEdges];
  let result: SmlibPart;
  try {
    result = propagate
      ? chamfered.fillet(allFilletEdges, radius)
      : chamfered.fillet(allFilletEdges, radius, { propagate: false } as never);
    if (!result.isValid()) throw new Error('Invalid combined fillet result.');
  } catch (combinedErr) {
    if (plainEdges.length === 0) {
      throw combinedErr instanceof Error
        ? combinedErr
        : new Error('3D-print hybrid fillet failed at this radius — try a smaller radius.');
    }
    // Fallback: apply hybrid upper-edge fillet first, then relocate and fillet the plain edges.
    const hybridOnly = propagate
      ? chamfered.fillet(upperEdges, radius)
      : chamfered.fillet(upperEdges, radius, { propagate: false } as never);
    if (!hybridOnly.isValid()) {
      throw new Error('3D-print hybrid fillet failed at this radius — try a smaller radius.');
    }
    const postEdges = [...hybridOnly.edges()];
    const postPlain: Edge[] = [];
    const postUsed = new Set<number>();
    for (const tgt of plainPlans) {
      let bestIdx = -1;
      let bestScore = Infinity;
      const maxMidShift = Math.max(0.75, Math.max(maxChamferShift, radius) * 1.1);
      for (let i = 0; i < postEdges.length; i += 1) {
        if (postUsed.has(i)) continue;
        const cand = postEdges[i]!;
        if (cand.length < 1e-4) continue;
        const candMid = edgeMidpoint(cand);
        const delta = candMid.sub(tgt.mid);
        const dist = delta.length;
        if (dist > maxMidShift) continue;
        if (tgt.dir) {
          const candDir = edgeDirectionAtMid(cand);
          if (candDir && Math.abs(candDir.dot(tgt.dir)) < 0.92) continue;
          const perp = delta.sub(tgt.dir.mul(delta.dot(tgt.dir))).length;
          if (perp > 0.25) continue;
          const score = perp * 10 + dist;
          if (score < bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        } else if (dist < bestScore) {
          bestScore = dist;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        postUsed.add(bestIdx);
        postPlain.push(postEdges[bestIdx]!);
      }
    }
    result = postPlain.length > 0
      ? (propagate
          ? hybridOnly.fillet(postPlain, radius)
          : hybridOnly.fillet(postPlain, radius, { propagate: false } as never))
      : hybridOnly;
  }
  if (!result.isValid()) {
    throw new Error('3D-print hybrid fillet failed at this radius — try a smaller radius.');
  }
  return result;
}
