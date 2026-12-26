/**
 * Topological Naming Canon & Helpers
 * Normative spec: docs/TOPOLOGICAL_NAMING.md
 */
import { GeomSignature, SplitPolicy } from '../document/types';

export function makeFaceName(origin: string, role: string, source?: string, tag?: string): string {
  let name = `${origin}/${role}`;
  if (source) name += `(${source})`;
  if (tag) name += tag;
  return name;
}

export function makeEdgeName(faceA: string, faceB: string, disambiguator?: string): string {
  const sorted = [faceA, faceB].sort();
  let name = `E{${sorted[0]} | ${sorted[1]}}`;
  if (disambiguator) name += `~${disambiguator}`;
  return name;
}

/** Axis-aligned wall direction. A box side is +X, not an ordinal. */
export function sideDirection(normal: [number, number, number]): '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z' | null {
  const abs = [Math.abs(normal[0]), Math.abs(normal[1]), Math.abs(normal[2])];
  const max = Math.max(abs[0], abs[1], abs[2]);
  if (max < 0.85) return null;
  const winners = abs.filter((value) => Math.abs(value - max) < 0.15).length;
  if (winners !== 1) return null;
  const index = abs.indexOf(max);
  const sign = normal[index] >= 0 ? '+' : '-';
  return `${sign}${'XYZ'[index]}` as '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';
}

/** Kernel role for an axis-aligned side, such as side.posX for +X. */
export function sideRole(normal: [number, number, number]): string | null {
  const direction = sideDirection(normal);
  if (!direction) return null;
  const word = direction[0] === '+' ? 'pos' : 'neg';
  return `side.${word}${direction[1]}`;
}

export function makeVertexName(faces: string[], disambiguator?: string): string {
  const sorted = [...faces].sort();
  let name = `V{${sorted.join(', ')}}`;
  if (disambiguator) name += `~${disambiguator}`;
  return name;
}

export interface NamedEntity {
  name: string;
  signature: GeomSignature;
  isWeak?: boolean;
  /** Other pieces that share this kernel name. A split, not a new name. */
  copies?: GeomSignature[];
}

export interface NameTable {
  faces: Map<string, NamedEntity>;
  edges: Map<string, NamedEntity>;
  vertices: Map<string, NamedEntity>;
  /** Faces the kernel did not name. They are not given an index. */
  unnamedFaces: NamedEntity[];
}

export function createEmptyNameTable(): NameTable {
  return {
    faces: new Map(),
    edges: new Map(),
    vertices: new Map(),
    unnamedFaces: [],
  };
}

export type ResolutionStatus = 'ok' | 'warning' | 'error';

export interface ResolutionResult {
  status: ResolutionStatus;
  entities: NamedEntity[];
  message?: string;
  repairedByFallback?: boolean;
}

const CURVED_EDGE_TYPES = new Set(['circle', 'ellipse', 'bspline']);
const CURVED_FACE_TYPES = new Set(['cylinder', 'cone', 'sphere', 'torus', 'nurbs']);

/**
 * In NURBS B-Rep kernels (SMLib), a circular/elliptical arc edge can change representation
 * between 'circle' and 'bspline' across parameter edits or booleans, and analytic curved faces
 * can convert to 'nurbs'. Straight lines and planes remain strictly distinct from curved geometry.
 */
function compatibleGeomType(a: string, b: string): boolean {
  if (a === b) return true;
  if (CURVED_EDGE_TYPES.has(a) && CURVED_EDGE_TYPES.has(b)) return true;
  if (CURVED_FACE_TYPES.has(a) && CURVED_FACE_TYPES.has(b)) return true;
  return false;
}

/**
 * Score geometric signature match between reference signature and candidate signature.
 * Returns score between 0.0 and 1.0.
 */
export function scoreSignatureMatch(
  ref: GeomSignature,
  candidate: GeomSignature,
  table?: NameTable,
): number {
  if (!compatibleGeomType(ref.geomType, candidate.geomType)) return 0.0;
  if (ref.entity !== candidate.entity) return 0.0;

  let score = 0.40; // Base score for matching entity & geometry type

  // Distance between centroids
  const dx = ref.centroid[0] - candidate.centroid[0];
  const dy = ref.centroid[1] - candidate.centroid[1];
  const dz = ref.centroid[2] - candidate.centroid[2];
  let dist = Math.hypot(dx, dy, dz);

  // SMLib circle edge centroids sit on the circle seam (cx - r, cy, z), so changing radius r
  // shifts the seam centroid by |Δr| even when the circle center has not moved.
  // Only apply when sizes are comparable so a much larger unrelated hole cannot pull its score up.
  if (ref.geomType === 'circle' && candidate.geomType === 'circle' && ref.size > 0 && candidate.size > 0) {
    const sizeRatio = Math.min(ref.size, candidate.size) / Math.max(ref.size, candidate.size);
    if (sizeRatio >= 0.5) {
      const deltaRadius = Math.abs(candidate.size - ref.size) / (2 * Math.PI);
      dist = Math.max(0, dist - deltaRadius);
    }
  }

  const distScore = 1 / (1 + (dist / 6.0) ** 2);
  score += distScore * 0.25;

  // Size ratio (area or length)
  if (ref.size > 0 && candidate.size > 0) {
    const ratio = Math.min(ref.size, candidate.size) / Math.max(ref.size, candidate.size);
    score += ratio * 0.10;
  }

  // Neighbor topological overlap (prioritizing surviving neighbor face names)
  if (ref.neighborNames.length > 0 && candidate.neighborNames.length > 0) {
    const setB = new Set(candidate.neighborNames);
    const surviving = table ? ref.neighborNames.filter((n) => table.faces.has(n)) : [];
    if (surviving.length > 0) {
      let hits = 0;
      for (const n of surviving) {
        if (setB.has(n)) hits++;
      }
      score += (hits / surviving.length) * 0.25;
    } else {
      const setA = new Set(ref.neighborNames);
      let intersection = 0;
      for (const n of setA) {
        if (setB.has(n)) intersection++;
      }
      const overlap = intersection / Math.max(setA.size, setB.size);
      score += overlap * 0.25;
    }
  }

  return Math.min(1.0, score);
}

/** Same geometric entity. Farther than this, the name belongs to something else. */
const SAME_PLACE_MM = 1;

function centroidDistance(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function normalizeFaceRoleName(faceName: string, collapseCurveIdSide = false): string {
  // Strip trailing numeric sub-face indices like `/face.rev.3` -> `/face.rev` or `.2` on side/blend roles
  let normalized = faceName.trim().replace(/\.\d+(?=$|\()/, '');
  if (collapseCurveIdSide) {
    // Legacy files stored numeric side roles (`/xy.side.3` or `/xy.side.negX.3`) before
    // sketch curve-ID side naming (`/xy.side.arc_...`, `/xy.side.cir_...`).
    normalized = normalized
      .replace(/\.side\.(?:arc_|cir_|spl_|ell_|ln_)[^/()]+(?=$|\()/, '.side')
      .replace(/\.side\.(?:pos|neg)[XYZ](?=$|\()/, '.side');
  }
  return normalized;
}

function hasLegacyIndexedSideRole(edgeName: string): boolean {
  return /\.side\.(?:\d+|(?:pos|neg)[XYZ]\.\d+)(?=[}|~(]|$)/.test(edgeName);
}

function normalizedEdgeFacePair(edgeName: string, collapseCurveIdSide = false): string | null {
  const m = edgeName.match(/^E\{([^|}]+)\|([^}]+)\}/);
  if (!m) return null;
  const a = normalizeFaceRoleName(m[1], collapseCurveIdSide);
  const b = normalizeFaceRoleName(m[2].split('~')[0], collapseCurveIdSide);
  if (!a || !b) return null;
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

/** A zero centroid and zero size means the caller stored a name and no place. */
function signatureIsPlaced(signature: GeomSignature): boolean {
  if (signature.size > 1e-6) return true;
  return signature.centroid.some((value) => Math.abs(value) > 1e-6);
}

function samePlace(reference: GeomSignature, candidate: GeomSignature): boolean {
  if (!signatureIsPlaced(reference)) return true;
  if (reference.entity !== candidate.entity || !compatibleGeomType(reference.geomType, candidate.geomType)) return false;
  return centroidDistance(reference.centroid, candidate.centroid) <= SAME_PLACE_MM;
}

function* iterateEntityPieces(collection: Map<string, NamedEntity>): Iterable<NamedEntity> {
  for (const entity of collection.values()) {
    yield entity;
    if (entity.copies && entity.copies.length > 0) {
      for (const copySig of entity.copies) {
        yield { name: entity.name, signature: copySig };
      }
    }
  }
}

/**
 * The entity whose center is the stored center, when that is unambiguous.
 * A name that moved onto another corner does not win this.
 * Checks both primary entries and split-face `copies` so heap iteration order
 * never hides a piece behind another face sharing the same kernel name.
 */
function entityAtSignature(
  collection: Map<string, NamedEntity>,
  targetSignature: GeomSignature,
): NamedEntity | null {
  if (!signatureIsPlaced(targetSignature)) return null;
  let nearest: NamedEntity | null = null;
  let nearestDistance = Infinity;
  let secondDistance = Infinity;
  for (const entity of iterateEntityPieces(collection)) {
    if (entity.signature.entity !== targetSignature.entity) continue;
    if (!compatibleGeomType(entity.signature.geomType, targetSignature.geomType)) continue;
    const distance = centroidDistance(targetSignature.centroid, entity.signature.centroid);
    if (distance < nearestDistance) {
      secondDistance = nearestDistance;
      nearest = entity;
      nearestDistance = distance;
    } else if (distance < secondDistance) {
      secondDistance = distance;
    }
  }
  if (!nearest || nearestDistance > SAME_PLACE_MM) return null;
  if (secondDistance - nearestDistance < SAME_PLACE_MM) return null;
  return nearest;
}

function isCoplanarOverlappingPlane(reference: GeomSignature, candidate: GeomSignature): boolean {
  if (reference.entity !== 'face' || candidate.entity !== 'face') return false;
  if (reference.geomType !== 'plane' || candidate.geomType !== 'plane') return false;
  if (!signatureIsPlaced(reference)) return false;
  if (reference.frame.length < 6 || candidate.frame.length < 6) return false;
  if (reference.bbox.length < 6 || candidate.bbox.length < 6) return false;
  const rnx = reference.frame[3]!, rny = reference.frame[4]!, rnz = reference.frame[5]!;
  const rLen = Math.hypot(rnx, rny, rnz);
  const cnx = candidate.frame[3]!, cny = candidate.frame[4]!, cnz = candidate.frame[5]!;
  const cLen = Math.hypot(cnx, cny, cnz);
  if (rLen < 0.5 || cLen < 0.5) return false;
  const nx = rnx / rLen, ny = rny / rLen, nz = rnz / rLen;
  const dot = (nx * cnx + ny * cny + nz * cnz) / cLen;
  if (dot < 0.999) return false;
  const planeDist = Math.abs(
    (candidate.centroid[0] - reference.centroid[0]) * nx +
      (candidate.centroid[1] - reference.centroid[1]) * ny +
      (candidate.centroid[2] - reference.centroid[2]) * nz,
  );
  if (planeDist > 0.1) return false;
  // Require genuine 2D interior overlap in the plane (never match an adjacent face
  // that only touches along a shared boundary edge).
  const rb = reference.bbox;
  const cb = candidate.bbox;
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  const dropAxis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
  const axes = dropAxis === 0 ? [1, 2] : dropAxis === 1 ? [0, 2] : [0, 1];
  const a = axes[0]!, b = axes[1]!;
  const ovA = Math.min(rb[a + 3]!, cb[a + 3]!) - Math.max(rb[a]!, cb[a]!);
  const ovB = Math.min(rb[b + 3]!, cb[b + 3]!) - Math.max(rb[b]!, cb[b]!);
  if (ovA <= 0.05 || ovB <= 0.05) return false;
  const refArea = Math.max(1e-6, (rb[a + 3]! - rb[a]!) * (rb[b + 3]! - rb[b]!));
  const candArea = Math.max(1e-6, (cb[a + 3]! - cb[a]!) * (cb[b + 3]! - cb[b]!));
  return ovA * ovB >= 0.25 * Math.min(refArea, candArea);
}

/**
 * When a planar face was merged with a coplanar neighbor during a boolean and took
 * the neighbor's name (and grew along the same plane so its centroid shifted > 1 mm),
 * find the surviving coplanar overlapping face on that exact plane before falling back
 * to a distant off-plane copy of the old name.
 */
function coplanarFaceAtSignature(
  collection: Map<string, NamedEntity>,
  targetSignature: GeomSignature,
): NamedEntity | null {
  if (targetSignature.entity !== 'face' || targetSignature.geomType !== 'plane') return null;
  let best: NamedEntity | null = null;
  let bestDistance = Infinity;
  for (const entity of iterateEntityPieces(collection)) {
    if (!isCoplanarOverlappingPlane(targetSignature, entity.signature)) continue;
    const dist = centroidDistance(targetSignature.centroid, entity.signature.centroid);
    if (dist < bestDistance) {
      bestDistance = dist;
      best = entity;
    }
  }
  return best;
}

/**
 * Resolve a topological reference against an evaluated NameTable.
 * An exact name that still sits on the stored geometry is that edge.
 * A name that moved onto another corner falls through to the stored place.
 * If that place is empty, the name is the same edge after an upstream edit.
 */
export function resolveTopoRef(
  targetName: string,
  targetSignature: GeomSignature,
  policy: SplitPolicy,
  table: NameTable
): ResolutionResult {
  const collection =
    targetSignature.entity === 'face'
      ? table.faces
      : targetSignature.entity === 'edge'
      ? table.edges
      : table.vertices;

  // An unnamed face is not given an index. The stored place picks it.
  // Two unnamed pieces at that place are a split.
  if (targetSignature.entity === 'face' && targetName.length === 0) {
    const unnamed = table.unnamedFaces ?? [];
    const near = unnamed.filter((entity) => samePlace(targetSignature, entity.signature));
    if (near.length === 1) return { status: 'ok', entities: near };
    if (near.length > 1) {
      if (policy === 'ask') {
        return {
          status: 'error',
          entities: near,
          message: `Face was split into ${near.length} pieces. Explicit selection required.`,
        };
      }
      if (policy === 'all') {
        return {
          status: 'warning',
          entities: near,
          message: `Face was split into ${near.length} pieces. Selected all descendants.`,
        };
      }
      let best = near[0];
      let bestDistance = centroidDistance(targetSignature.centroid, best.signature.centroid);
      for (const piece of near.slice(1)) {
        const distance = centroidDistance(targetSignature.centroid, piece.signature.centroid);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = piece;
        }
      }
      return {
        status: 'warning',
        entities: [best],
        message: 'Face was split. Best matching piece selected.',
      };
    }
  }

  // 1. Exact name. A centroid that moved with an upstream edit is still this edge.
  // A name that now sits on a different corner is not accepted here; the stored
  // place is tried below, and this name is used only if that place is empty.
  // Two pieces that share the name are a split: warn and keep the closest piece.
  const named = collection.get(targetName);
  let deferredSplitBest: NamedEntity | null = null;
  if (named?.copies && named.copies.length > 0) {
    const pieces: NamedEntity[] = [
      { name: named.name, signature: named.signature },
      ...named.copies.map((signature) => ({ name: named.name, signature })),
    ];
    if (policy === 'ask') {
      return {
        status: 'error',
        entities: pieces,
        message: `Face was split into ${pieces.length} pieces. Explicit selection required.`,
      };
    }
    if (policy === 'all') {
      return {
        status: 'warning',
        entities: pieces,
        message: `Face was split into ${pieces.length} pieces. Selected all descendants.`,
      };
    }
    let best = pieces[0];
    let bestDistance = centroidDistance(targetSignature.centroid, best.signature.centroid);
    for (const piece of pieces.slice(1)) {
      const distance = centroidDistance(targetSignature.centroid, piece.signature.centroid);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = piece;
      }
    }
    if (
      samePlace(targetSignature, best.signature) ||
      isCoplanarOverlappingPlane(targetSignature, best.signature)
    ) {
      return {
        status: 'warning',
        entities: [best],
        message: 'Face was split. Best matching piece selected.',
      };
    }
    // None of the pieces bearing `targetName` lie on the stored face anymore (e.g. a
    // coplanar boolean merge renamed the face at the stored plane while another copy
    // of `targetName` sits elsewhere). Try geometric placement checks before falling back.
    deferredSplitBest = best;
  }
  if (named && !deferredSplitBest && samePlace(targetSignature, named.signature)) {
    return {
      status: 'ok',
      entities: [named],
    };
  }

  // 2. Lineage / Split Descendants (e.g. name#split(...))
  const splitDescendants: NamedEntity[] = [];
  for (const [name, entity] of collection.entries()) {
    if (name.startsWith(`${targetName}#split`) || name.startsWith(`${targetName}+merge`)) {
      splitDescendants.push(entity);
    }
  }

  if (splitDescendants.length > 0) {
    if (policy === 'all') {
      return {
        status: 'warning',
        entities: splitDescendants,
        message: `Entity was split into ${splitDescendants.length} pieces. Selected all descendants.`,
      };
    }
    if (policy === 'best') {
      let bestScore = -1;
      let bestEntity: NamedEntity = splitDescendants[0];
      for (const ent of splitDescendants) {
        const sc = scoreSignatureMatch(targetSignature, ent.signature);
        if (sc > bestScore) {
          bestScore = sc;
          bestEntity = ent;
        }
      }
      return {
        status: 'warning',
        entities: [bestEntity],
        message: `Entity was split. Best matching piece selected (score: ${bestScore.toFixed(2)}).`,
      };
    }
    return {
      status: 'error',
      entities: splitDescendants,
      message: `Entity was split into ${splitDescendants.length} pieces. Explicit selection required.`,
    };
  }

  // 3. The stored center, when one entity is still there and the name is not.
  const placed = entityAtSignature(collection, targetSignature);
  if (placed) {
    return {
      status: 'warning',
      entities: [placed],
      repairedByFallback: true,
      message: 'Edge matched by geometry after its name changed.',
    };
  }

  // 3b. A coplanar overlapping planar face on the exact stored plane when the old name
  // is gone or all of its split copies sit off-plane (e.g. a coplanar boolean merge
  // renamed the face on this plane while another copy of the old name lives elsewhere).
  // Never preempt a unique non-split `named` face that legitimately moved during an edit.
  if (!named || deferredSplitBest) {
    const coplanar = coplanarFaceAtSignature(collection, targetSignature);
    if (coplanar) {
      return {
        status: 'warning',
        entities: [coplanar],
        repairedByFallback: true,
        message: 'Face matched on same plane after its name changed.',
      };
    }
  }

  // 4. The same face pair, moved. Nothing is left at the old center, so the
  // name was not stolen by another corner. An extrude resize does this.
  if (deferredSplitBest) {
    return {
      status: 'warning',
      entities: [deferredSplitBest],
      message: 'Face was split. Best matching piece selected.',
    };
  }
  if (named) {
    return {
      status: 'ok',
      entities: [named],
    };
  }

  // 4b. For edges E{faceA | faceB}, when an upstream feature edit (e.g. changing Revolve angle)
  // re-indexes one of the adjacent faces (face.rev.3 -> face.rev.1) or a legacy file saved numeric
  // side indices (xy.side.3 -> xy.side.arc_...) and moves the edge beyond the strict 1mm centroid
  // check, match the edge sharing the same normalized feature-role pair.
  if (targetSignature.entity === 'edge') {
    const legacySide = hasLegacyIndexedSideRole(targetName);
    const targetPair = normalizedEdgeFacePair(targetName, legacySide);
    if (targetPair) {
      const roleMatches: NamedEntity[] = [];
      for (const entity of collection.values()) {
        if (!compatibleGeomType(entity.signature.geomType, targetSignature.geomType)) continue;
        const candPair = normalizedEdgeFacePair(entity.name, legacySide);
        if (candPair && candPair === targetPair) {
          roleMatches.push(entity);
        }
      }
      if (roleMatches.length === 1) {
        return {
          status: 'warning',
          entities: [roleMatches[0]],
          repairedByFallback: true,
          message: 'Edge matched by feature topology after upstream edit.',
        };
      }
      if (roleMatches.length > 1) {
        let best = roleMatches[0];
        let bestSc = scoreSignatureMatch(targetSignature, best.signature, table);
        for (const cand of roleMatches.slice(1)) {
          const sc = scoreSignatureMatch(targetSignature, cand.signature, table);
          if (sc > bestSc) {
            bestSc = sc;
            best = cand;
          }
        }
        return {
          status: 'warning',
          entities: [best],
          repairedByFallback: true,
          message: 'Edge matched by feature topology after upstream edit.',
        };
      }
    }
  }

  // 5. Fallback: Geometric Signature match
  let highestScore = 0;
  let highestCandidate: NamedEntity | null = null;
  let runnerUpScore = 0;

  for (const entity of iterateEntityPieces(collection)) {
    const sc = scoreSignatureMatch(targetSignature, entity.signature, table);
    if (sc > highestScore) {
      runnerUpScore = highestScore;
      highestScore = sc;
      highestCandidate = entity;
    } else if (sc > runnerUpScore) {
      runnerUpScore = sc;
    }
  }

  if (highestCandidate && highestScore >= 0.85 && highestScore - runnerUpScore >= 0.15) {
    return {
      status: 'warning',
      entities: [highestCandidate],
      repairedByFallback: true,
      message: `Reference repaired via geometric signature match (confidence: ${(highestScore * 100).toFixed(0)}%). Please confirm.`,
    };
  }

  // 6. Lost reference
  return {
    status: 'error',
    entities: [],
    message: `Reference lost: entity '${targetName}' could not be resolved after regeneration. Pick again.`,
  };
}
