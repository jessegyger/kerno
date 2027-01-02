/**
 * Pure-JS lossless ISO 10303-21 (STEP) assembly sharder.
 *
 * Splits a multi-body STEP file into balanced, self-contained valid STEP sub-files
 * (preserving header, units, assembly placement transforms, product names, and per-body
 * / per-face STYLED_ITEM colors) so multiple Web Workers can parse, build B-Reps, and
 * tessellate in parallel without touching the underlying WASM kernel.
 *
 * Each shard covers a contiguous slice of the file's top-level body roots
 * (`MANIFOLD_SOLID_BREP`, `BREP_WITH_VOIDS`, `SHELL_BASED_SURFACE_MODEL`) so flattening
 * shard outputs in shard order reproduces the exact same body ordering as single-threaded
 * `fromStep()`.
 */

export interface StepShard {
  /** Contiguous shard index (0..shards.length-1) preserving original file body order. */
  shardIndex: number;
  /** Number of unique body root entities in this shard. */
  bodyRootCount: number;
  /** Number of geometric entities in this shard (proxy for build+tessellation weight). */
  geomEntityCount: number;
  /** Valid self-contained ISO 10303-21 STEP UTF-8 bytes for this shard. */
  bytes: Uint8Array;
}

export interface StepShardPlan {
  totalBodyRoots: number;
  shards: StepShard[];
}

const BODY_ROOT_TYPES = new Set([
  'MANIFOLD_SOLID_BREP',
  'BREP_WITH_VOIDS',
  'SHELL_BASED_SURFACE_MODEL',
]);

const STYLED_ITEM_TYPES = new Set(['STYLED_ITEM', 'OVER_RIDING_STYLED_ITEM']);

interface ParsedEntity {
  id: number;
  orderIdx: number;
  type: string;
  start: number;
  end: number;
  refs: number[];
}

/** Extract all `#123` entity references in `text[from..to)`, ignoring string literals and comments. */
function extractRefs(text: string, from: number, to: number): number[] {
  const refs: number[] = [];
  let i = from;
  while (i < to) {
    const ch = text.charCodeAt(i);
    if (ch === 39 /* ' */) {
      i += 1;
      while (i < to) {
        if (text.charCodeAt(i) === 39) {
          i += 1;
          if (i < to && text.charCodeAt(i) === 39) {
            i += 1; // escaped ''
            continue;
          }
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === 47 /* / */ && i + 1 < to && text.charCodeAt(i + 1) === 42 /* * */) {
      i += 2;
      while (i + 1 < to && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) {
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === 35 /* # */) {
      let j = i + 1;
      let id = 0;
      while (j < to) {
        const d = text.charCodeAt(j) - 48;
        if (d < 0 || d > 9) break;
        id = id * 10 + d;
        j += 1;
      }
      if (j > i + 1) {
        refs.push(id);
        i = j;
        continue;
      }
    }
    i += 1;
  }
  return refs;
}

/** Skip whitespace and STEP block comments starting at `pos`. */
function skipWsAndComments(text: string, pos: number, end: number): number {
  let i = pos;
  while (i < end) {
    const ch = text.charCodeAt(i);
    if (ch <= 32) {
      i += 1;
      continue;
    }
    if (ch === 47 && i + 1 < end && text.charCodeAt(i + 1) === 42) {
      i += 2;
      while (i + 1 < end && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) {
        i += 1;
      }
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

/** Find the terminating `;` of a STEP statement starting at `pos`, skipping strings and comments. */
function findStatementEnd(text: string, pos: number, end: number): number {
  let i = pos;
  while (i < end) {
    const ch = text.charCodeAt(i);
    if (ch === 59 /* ; */) return i + 1;
    if (ch === 39 /* ' */) {
      i += 1;
      while (i < end) {
        if (text.charCodeAt(i) === 39) {
          i += 1;
          if (i < end && text.charCodeAt(i) === 39) {
            i += 1;
            continue;
          }
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === 47 && i + 1 < end && text.charCodeAt(i + 1) === 42) {
      i += 2;
      while (i + 1 < end && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) {
        i += 1;
      }
      i += 2;
      continue;
    }
    i += 1;
  }
  return -1;
}

/**
 * Splits STEP data into `targetShards` balanced self-contained STEP shards.
 * Returns `null` when the file has fewer than 2 body roots or cannot be parsed cleanly as ISO-10303-21.
 */
export function splitStepIntoShards(
  data: Uint8Array | string,
  targetShards = 16,
): StepShardPlan | null {
  const text = typeof data === 'string' ? data : new TextDecoder('latin1').decode(data);
  const dataMatch = /\bDATA\s*;/i.exec(text);
  if (!dataMatch) return null;
  const dataStart = dataMatch.index + dataMatch[0].length;

  // Locate the DATA section's closing ENDSEC;
  const endSecRe = /\bENDSEC\s*;/gi;
  endSecRe.lastIndex = dataStart;
  const endSecMatch = endSecRe.exec(text);
  if (!endSecMatch) return null;
  const dataEnd = endSecMatch.index;

  const headerPart = text.slice(0, dataStart) + '\n';
  const footerPart = '\n' + text.slice(dataEnd);

  const entities = new Map<number, ParsedEntity>();
  const entityOrder: number[] = [];
  const bodyRoots: number[] = [];
  const styledItems: number[] = [];

  let pos = dataStart;
  while (pos < dataEnd) {
    pos = skipWsAndComments(text, pos, dataEnd);
    if (pos >= dataEnd) break;
    const stmtStart = pos;
    const stmtEnd = findStatementEnd(text, pos, dataEnd);
    if (stmtEnd < 0) return null;
    pos = stmtEnd;

    if (text.charCodeAt(stmtStart) !== 35 /* # */) continue;
    let p = stmtStart + 1;
    let id = 0;
    while (p < stmtEnd) {
      const d = text.charCodeAt(p) - 48;
      if (d < 0 || d > 9) break;
      id = id * 10 + d;
      p += 1;
    }
    if (p === stmtStart + 1) continue;
    p = skipWsAndComments(text, p, stmtEnd);
    if (p >= stmtEnd || text.charCodeAt(p) !== 61 /* = */) continue;
    p = skipWsAndComments(text, p + 1, stmtEnd);
    if (p >= stmtEnd) continue;

    let type = '';
    if (text.charCodeAt(p) === 40 /* ( */) {
      type = '(COMPLEX)';
    } else {
      const tStart = p;
      while (p < stmtEnd) {
        const ch = text.charCodeAt(p);
        const isIdent =
          (ch >= 65 && ch <= 90) ||
          (ch >= 97 && ch <= 122) ||
          (ch >= 48 && ch <= 57) ||
          ch === 95;
        if (!isIdent) break;
        p += 1;
      }
      type = text.slice(tStart, p).toUpperCase();
    }

    const refs = extractRefs(text, p, stmtEnd);
    const ent: ParsedEntity = { id, orderIdx: entityOrder.length, type, start: stmtStart, end: stmtEnd, refs };
    entities.set(id, ent);
    entityOrder.push(id);
    if (BODY_ROOT_TYPES.has(type)) {
      bodyRoots.push(id);
    } else if (STYLED_ITEM_TYPES.has(type)) {
      styledItems.push(id);
    }
  }

  if (bodyRoots.length < 2) return null;

  const bodyRootSet = new Set<number>(bodyRoots);
  const styledItemSet = new Set<number>(styledItems);

  // 1. BFS downward from each body root to find its exact geometric entity set.
  const geomByRoot: Set<number>[] = new Array(bodyRoots.length);
  const unionGeom = new Set<number>();
  for (let rIdx = 0; rIdx < bodyRoots.length; rIdx += 1) {
    const rootId = bodyRoots[rIdx]!;
    const visited = new Set<number>();
    const stack: number[] = [rootId];
    visited.add(rootId);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const ent = entities.get(cur);
      if (!ent) continue;
      for (let k = 0; k < ent.refs.length; k += 1) {
        const refId = ent.refs[k]!;
        if (!visited.has(refId) && entities.has(refId)) {
          visited.add(refId);
          stack.push(refId);
        }
      }
    }
    geomByRoot[rIdx] = visited;
    for (const id of visited) unionGeom.add(id);
  }

  // 2. Shared non-geometry entities (units, contexts, products, assembly placements,
  //    representations, and any AXIS2_PLACEMENT_3D/POINT/DIRECTION they reference),
  //    stopping at body roots and styled items so other shards' faces never leak in.
  const sharedIds = new Set<number>();
  const sharedStack: number[] = [];
  for (let i = 0; i < entityOrder.length; i += 1) {
    const id = entityOrder[i]!;
    if (!unionGeom.has(id) && !styledItemSet.has(id)) {
      sharedIds.add(id);
      sharedStack.push(id);
    }
  }
  while (sharedStack.length > 0) {
    const cur = sharedStack.pop()!;
    const ent = entities.get(cur);
    if (!ent) continue;
    for (let k = 0; k < ent.refs.length; k += 1) {
      const refId = ent.refs[k]!;
      if (
        !sharedIds.has(refId) &&
        !bodyRootSet.has(refId) &&
        !styledItemSet.has(refId) &&
        entities.has(refId)
      ) {
        sharedIds.add(refId);
        sharedStack.push(refId);
      }
    }
  }

  // Map each styled item to its target entity ID (last #ref in STYLED_ITEM('...', (#styles), #target)).
  const styledByTarget = new Map<number, number[]>();
  for (let i = 0; i < styledItems.length; i += 1) {
    const sid = styledItems[i]!;
    const ent = entities.get(sid);
    if (!ent || ent.refs.length === 0) continue;
    const targetId = ent.refs[ent.refs.length - 1]!;
    let list = styledByTarget.get(targetId);
    if (!list) {
      list = [];
      styledByTarget.set(targetId, list);
    }
    list.push(sid);
  }

  // 3. Partition bodyRoots into contiguous weight-balanced slices so shard flattening
  //    preserves exact original file body order while equalizing worker load.
  const clampedTarget = Math.max(2, Math.min(targetShards, bodyRoots.length));
  let totalWeight = 0;
  for (let i = 0; i < geomByRoot.length; i += 1) {
    totalWeight += geomByRoot[i]!.size;
  }
  const targetWeightPerShard = Math.max(1, totalWeight / clampedTarget);

  const slices: Array<{ startIdx: number; endIdx: number; weight: number }> = [];
  let curStart = 0;
  let curWeight = 0;
  for (let i = 0; i < bodyRoots.length; i += 1) {
    const w = geomByRoot[i]!.size;
    const remainingRoots = bodyRoots.length - i;
    const remainingShards = clampedTarget - slices.length;
    if (
      curWeight > 0 &&
      remainingShards > 1 &&
      (curWeight + w * 0.5 >= targetWeightPerShard || remainingRoots <= remainingShards - 1)
    ) {
      slices.push({ startIdx: curStart, endIdx: i, weight: curWeight });
      curStart = i;
      curWeight = 0;
    }
    curWeight += w;
  }
  if (curStart < bodyRoots.length) {
    slices.push({ startIdx: curStart, endIdx: bodyRoots.length, weight: curWeight });
  }
  if (slices.length < 2) return null;

  // Pre-build shared text block once
  const sharedChunks: string[] = [];
  for (let i = 0; i < entityOrder.length; i += 1) {
    const id = entityOrder[i]!;
    if (!sharedIds.has(id)) continue;
    const ent = entities.get(id)!;
    sharedChunks.push(text.slice(ent.start, ent.end));
  }
  const sharedBlock = sharedChunks.join('\n') + '\n';

  const encoder = new TextEncoder();
  const shards: StepShard[] = slices.map((slice, shardIndex) => {
    const shardIds = new Set<number>();
    for (let r = slice.startIdx; r < slice.endIdx; r += 1) {
      const geom = geomByRoot[r]!;
      for (const id of geom) {
        if (!sharedIds.has(id)) shardIds.add(id);
        const sids = styledByTarget.get(id);
        if (sids) {
          for (let s = 0; s < sids.length; s += 1) {
            const sid = sids[s]!;
            if (!sharedIds.has(sid)) shardIds.add(sid);
          }
        }
      }
    }
    // Pull in any style-chain entities referenced by shard styled items (not already in sharedIds)
    const styleStack: number[] = [];
    for (const id of shardIds) {
      if (styledItemSet.has(id)) styleStack.push(id);
    }
    while (styleStack.length > 0) {
      const cur = styleStack.pop()!;
      const ent = entities.get(cur);
      if (!ent) continue;
      for (let k = 0; k < ent.refs.length; k += 1) {
        const refId = ent.refs[k]!;
        if (!sharedIds.has(refId) && !shardIds.has(refId) && entities.has(refId)) {
          shardIds.add(refId);
          styleStack.push(refId);
        }
      }
    }

    const orderedShardIds = Array.from(shardIds).sort(
      (a, b) => (entities.get(a)?.orderIdx ?? 0) - (entities.get(b)?.orderIdx ?? 0),
    );
    const bodyChunks: string[] = new Array(orderedShardIds.length);
    for (let i = 0; i < orderedShardIds.length; i += 1) {
      const ent = entities.get(orderedShardIds[i]!)!;
      bodyChunks[i] = text.slice(ent.start, ent.end);
    }
    const shardText = headerPart + sharedBlock + bodyChunks.join('\n') + footerPart;
    return {
      shardIndex,
      bodyRootCount: slice.endIdx - slice.startIdx,
      geomEntityCount: slice.weight,
      bytes: encoder.encode(shardText),
    };
  });

  return {
    totalBodyRoots: bodyRoots.length,
    shards,
  };
}
