import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { useDocumentStore } from '../core/commands/store';
import type { CurveRef } from '../session/selection';
import { STROKE_PICK_PX } from '../viewport/regionPointer';
import type { ConstraintKind, DimensionKind } from './constraints';
import type { ToolGesture, ToolGestureHost, ToolPointer } from './gesture';
import { sketchById } from './model';
import { useSketchStore } from './store';

const CURVE_ONLY = new Set<string>([
  'parallel',
  'perpendicular',
  'tangent',
  'collinear',
  'equal',
  'radius',
  'diameter',
  'angle',
]);

type ConstraintToolKind = ConstraintKind | DimensionKind;

function uvFor(host: ToolGestureHost, sketchId: string): [number, number] | undefined {
  return host.sketchUvAt?.(sketchId);
}

function pickStrokeTarget(
  hit: { item: CurveRef; worldPoints: [number, number, number][] } | null,
  fallbackSketchId: string | null,
  host: ToolGestureHost,
): boolean {
  if (!hit) return false;
  const sketchNow = useSketchStore.getState();
  if (hit.item.kind === 'line') {
    return sketchNow.pickConstraintTarget(hit.item.sketchId, hit.item.lineId, uvFor(host, hit.item.sketchId));
  }
  if (hit.item.kind === 'edge' && fallbackSketchId) {
    return sketchNow.pickHostEdgeTarget(
      fallbackSketchId,
      hit.worldPoints,
      uvFor(host, fallbackSketchId),
      { bodyId: hit.item.bodyId, edgeName: hit.item.edgeName },
    );
  }
  return false;
}

/**
 * The constraint and dimension click that used to run in the viewport before any tool.
 * One registered tool matches the active kind, so the others step aside.
 */
export function constraintPointerDown(
  kind: ConstraintToolKind,
  event: ToolPointer,
  host: ToolGestureHost,
): boolean {
  const sketchNow = useSketchStore.getState();
  if (sketchNow.constraintTool !== kind) return false;
  if (!host.localPoint?.(event)) return false;

  const doc = useDocumentStore.getState().document;
  const targetSketchId =
    sketchNow.dimensionPreview?.sketchId ?? sketchNow.constraintSketchId ?? sketchNow.sketchId;
  const targetSk = targetSketchId ? sketchById(doc, targetSketchId) : null;

  if (sketchNow.dimensionPreview) {
    const prev = sketchNow.dimensionPreview;
    const firstKind = targetSk?.entities[prev.refs[0]]?.kind;
    const canUpgrade = prev.refs.length === 1 && (firstKind === 'line' || firstKind === 'circle');
    if (canUpgrade) {
      const hit = host.constraintCurveAt?.(event, STROKE_PICK_PX) ?? null;
      if (hit) {
        if (hit.item.kind === 'line' && hit.item.sketchId === prev.sketchId && hit.item.lineId !== prev.refs[0]) {
          sketchNow.pickConstraintTarget(hit.item.sketchId, hit.item.lineId, uvFor(host, hit.item.sketchId));
          return true;
        }
        if (
          hit.item.kind === 'edge' &&
          sketchNow.pickHostEdgeTarget(prev.sketchId, hit.worldPoints, uvFor(host, prev.sketchId), {
            bodyId: hit.item.bodyId,
            edgeName: hit.item.edgeName,
          })
        ) {
          return true;
        }
      }
      const ptHit = host.sketchPointAt?.(event, [prev.refs[0]]) ?? null;
      if (ptHit && ptHit.sketchId === prev.sketchId) {
        sketchNow.pickConstraintTarget(ptHit.sketchId, ptHit.pointId, uvFor(host, ptHit.sketchId));
        return true;
      }
      if (targetSk && targetSk.id === prev.sketchId) {
        const solidPt = host.solidVertexAt?.(event, targetSk.id) ?? null;
        if (solidPt) {
          sketchNow.pickConstraintTarget(solidPt.sketchId, solidPt.pointId, uvFor(host, solidPt.sketchId));
          return true;
        }
        const clickUv = uvFor(host, prev.sketchId);
        if (clickUv) {
          const ctx = parameterContext(doc);
          let bestId: string | null = null;
          let bestDist = 2.5;
          for (const cir of targetSk.circles) {
            if (cir.id === prev.refs[0]) continue;
            const solved = targetSk.solved[cir.id];
            const r = solved?.[2] ?? lengthMm(cir.radius, ctx);
            const cx = solved?.[0] ?? cir.center[0];
            const cy = solved?.[1] ?? cir.center[1];
            const d = Math.abs(Math.hypot(clickUv[0] - cx, clickUv[1] - cy) - r);
            if (d < bestDist) {
              bestDist = d;
              bestId = cir.id;
            }
          }
          for (const line of targetSk.lines) {
            if (line.id === prev.refs[0]) continue;
            const ent = targetSk.entities[line.id];
            const a =
              (ent?.kind === 'line' ? targetSk.solved[ent.p1] : null) ?? targetSk.solved[`${line.id}_p1`];
            const b =
              (ent?.kind === 'line' ? targetSk.solved[ent.p2] : null) ?? targetSk.solved[`${line.id}_p2`];
            if (!a || !b || a.length < 2 || b.length < 2) continue;
            const dx = b[0] - a[0];
            const dy = b[1] - a[1];
            const len2 = dx * dx + dy * dy;
            if (len2 < 1e-8) continue;
            const t = Math.max(0, Math.min(1, ((clickUv[0] - a[0]) * dx + (clickUv[1] - a[1]) * dy) / len2));
            const d = Math.hypot(clickUv[0] - (a[0] + dx * t), clickUv[1] - (a[1] + dy * t));
            if (d < bestDist) {
              bestDist = d;
              bestId = line.id;
            }
          }
          if (bestId) {
            sketchNow.pickConstraintTarget(prev.sketchId, bestId, clickUv);
            return true;
          }
        }
      }
    }
    const uv = uvFor(host, prev.sketchId) ?? prev.cursorUv;
    sketchNow.placeDimensionAt(uv);
    return true;
  }

  if (CURVE_ONLY.has(kind)) {
    const hit = host.constraintCurveAt?.(event, STROKE_PICK_PX) ?? null;
    if (pickStrokeTarget(hit, targetSketchId, host)) return true;
  } else {
    const ptHit = host.sketchPointAt?.(event, sketchNow.constraintPicks) ?? null;
    if (ptHit) {
      sketchNow.pickConstraintTarget(ptHit.sketchId, ptHit.pointId, uvFor(host, ptHit.sketchId));
      return true;
    }
    if (targetSk) {
      const solidPt = host.solidVertexAt?.(event, targetSk.id) ?? null;
      if (solidPt) {
        sketchNow.pickConstraintTarget(solidPt.sketchId, solidPt.pointId, uvFor(host, solidPt.sketchId));
        return true;
      }
    }
    const hit = host.constraintCurveAt?.(event, STROKE_PICK_PX) ?? null;
    if (pickStrokeTarget(hit, targetSketchId, host)) return true;
  }
  if (targetSk) return true;
  return false;
}

/** The dimension label follows the cursor. It does not take the move away from other tools. */
export function dimensionPreviewMove(kind: ConstraintToolKind, _event: ToolPointer, host: ToolGestureHost): boolean {
  const sketchNow = useSketchStore.getState();
  if (sketchNow.constraintTool !== kind) return false;
  const prev = sketchNow.dimensionPreview;
  if (!prev) return false;
  const uv = uvFor(host, prev.sketchId);
  if (uv) sketchNow.updateDimensionPreview(uv);
  return false;
}

export function constraintGesture(kind: ConstraintToolKind, dimension: boolean): ToolGesture {
  return {
    preemptPointerDown: (event, host) => constraintPointerDown(kind, event, host),
    ...(dimension
      ? { previewPointerMove: (event: ToolPointer, host: ToolGestureHost) => dimensionPreviewMove(kind, event, host) }
      : {}),
  };
}
