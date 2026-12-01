/**
 * Double-click a sketch curve.
 * A curve in a closed loop selects that whole loop, including its arcs, fillets, and chamfers.
 * An open line stays a single selection.
 */
import { useDocumentStore } from '../core/commands/store';
import { curvesOf, useSelectionStore } from '../session/selection';
import { closedLoopMemberIds } from './loops';
import { sketchById } from './model';

export function applySketchDoubleClick(sketchId: string, curveId: string): 'loop' | 'curve' | 'ignore' {
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  if (!sketch) return 'ignore';
  const entity = sketch.entities[curveId];
  if (!entity || entity.kind === 'point' || entity.kind === 'spline') return 'ignore';
  const members = closedLoopMemberIds(doc, sketchId, curveId);
  const ids = members ?? [curveId];
  useSelectionStore.getState().setCurves(
    ids.map((lineId) => ({ kind: 'line' as const, sketchId, lineId })),
  );
  useSelectionStore.getState().clearRegions();
  useSelectionStore.getState().selectFeature(null);
  return members ? 'loop' : 'curve';
}

/** Curve ids currently selected in one sketch, for tests and tools. */
export function selectedSketchCurveIds(sketchId: string): string[] {
  return curvesOf(useSelectionStore.getState().items).flatMap((curve) =>
    curve.kind === 'line' && curve.sketchId === sketchId ? [curve.lineId] : [],
  );
}
