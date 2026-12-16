import { CONSTRAINT_LABELS, type ConstraintKind } from './constraints';
import type { SketchRecord } from './model';

export interface ContextConstraintActionSpec {
  kind: ConstraintKind;
  label: string;
  /** One or more `sketch.addConstraint` ref lists to dispatch in a single transaction. */
  refPairs: string[][];
}

type EntityKind = 'line' | 'circle' | 'arc' | 'point' | 'ellipse' | 'spline';

function entityKindOf(sketch: SketchRecord, id: string): EntityKind | null {
  const ent = sketch.entities[id];
  if (ent) return ent.kind;
  if (sketch.lines.some((l) => l.id === id)) return 'line';
  if (sketch.circles.some((c) => c.id === id)) return 'circle';
  if (sketch.arcs.some((a) => a.id === id)) return 'arc';
  if (sketch.ellipses.some((e) => e.id === id)) return 'ellipse';
  if (sketch.splines.some((s) => s.id === id)) return 'spline';
  return null;
}

function hasConstraint(sketch: SketchRecord, kind: ConstraintKind, refs: string[]): boolean {
  const sorted = [...refs].sort();
  return Object.values(sketch.constraints).some((c) => {
    if (c.kind !== kind || c.refs.length !== sorted.length) return false;
    const cSorted = [...c.refs].sort();
    return cSorted.every((r, i) => r === sorted[i]);
  });
}

function makeOption(
  sketch: SketchRecord,
  kind: ConstraintKind,
  refPairs: string[][],
): ContextConstraintActionSpec | null {
  const missing = refPairs.filter((refs) => !hasConstraint(sketch, kind, refs));
  if (missing.length === 0) return null;
  return {
    kind,
    label: CONSTRAINT_LABELS[kind],
    refPairs: missing,
  };
}

/**
 * Returns the exact set of valid, non-duplicate geometric constraints for the
 * selected sketch entities in `sketch`.
 */
export function contextConstraintsForSelection(
  sketch: SketchRecord,
  rawEntityIds: readonly string[],
): ContextConstraintActionSpec[] {
  const uniqueIds: string[] = [];
  const kinds: EntityKind[] = [];
  for (const id of rawEntityIds) {
    if (uniqueIds.includes(id)) continue;
    const k = entityKindOf(sketch, id);
    if (!k) continue;
    uniqueIds.push(id);
    kinds.push(k);
  }
  if (uniqueIds.length === 0) return [];

  const out: ContextConstraintActionSpec[] = [];
  const push = (kind: ConstraintKind, refPairs: string[][]) => {
    const opt = makeOption(sketch, kind, refPairs);
    if (opt) out.push(opt);
  };

  if (uniqueIds.length === 1) {
    const [id] = uniqueIds;
    const [k] = kinds;
    if (k === 'line') {
      push('horizontal', [[id]]);
      push('vertical', [[id]]);
      push('fix', [[id]]);
    } else if (k === 'circle' || k === 'arc' || k === 'point') {
      push('fix', [[id]]);
    }
    return out;
  }

  if (uniqueIds.length === 2) {
    const [a, b] = uniqueIds;
    const [ka, kb] = kinds;
    const isRound = (k: EntityKind) => k === 'circle' || k === 'arc';

    if (ka === 'line' && kb === 'line') {
      push('parallel', [[a, b]]);
      push('perpendicular', [[a, b]]);
      push('equal', [[a, b]]);
      push('collinear', [[a, b]]);
    } else if ((ka === 'line' && isRound(kb)) || (isRound(ka) && kb === 'line')) {
      push('tangent', [[a, b]]);
    } else if (isRound(ka) && isRound(kb)) {
      push('concentric', [[a, b]]);
      push('tangent', [[a, b]]);
      push('equal', [[a, b]]);
    } else if (ka === 'point' && kb === 'point') {
      push('coincident', [[a, b]]);
      push('horizontal', [[a, b]]);
      push('vertical', [[a, b]]);
    } else if ((ka === 'point' && kb === 'line') || (ka === 'line' && kb === 'point')) {
      const pt = ka === 'point' ? a : b;
      const ln = ka === 'line' ? a : b;
      push('pointOnCurve', [[pt, ln]]);
      push('midpoint', [[pt, ln]]);
    } else if ((ka === 'point' && isRound(kb)) || (isRound(ka) && kb === 'point')) {
      const pt = ka === 'point' ? a : b;
      const cr = isRound(ka) ? a : b;
      push('pointOnCurve', [[pt, cr]]);
    }
    return out;
  }

  // 3+ entities
  if (kinds.every((k) => k === 'line')) {
    const first = uniqueIds[0];
    const pairs = uniqueIds.slice(1).map((id) => [first, id]);
    push('parallel', pairs);
    push('equal', pairs);
    push('horizontal', uniqueIds.map((id) => [id]));
    push('vertical', uniqueIds.map((id) => [id]));
    push('fix', uniqueIds.map((id) => [id]));
  } else if (kinds.every((k) => k === 'circle' || k === 'arc')) {
    const first = uniqueIds[0];
    const pairs = uniqueIds.slice(1).map((id) => [first, id]);
    push('equal', pairs);
    push('concentric', pairs);
  }
  return out;
}
