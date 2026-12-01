import { useDocumentStore } from '../core/commands/store';
import type { ToolGesture, ToolGestureHost, ToolPointer } from './gesture';
import { sketchById } from './model';
import { registerSketchTool } from './registry';
import { distanceToSpline } from './spline';
import { useSketchStore } from './store';

function splineDoubleClick(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketchNow = useSketchStore.getState();
  if (!sketchNow.sketchId || sketchNow.mode === 'draw' || sketchNow.mode === 'pick-plane' || sketchNow.constraintTool) {
    return false;
  }
  const sk = sketchById(useDocumentStore.getState().document, sketchNow.sketchId);
  if (!sk || sk.splines.length === 0) return false;
  const uv = host.sketchUvAt?.(sk.id);
  if (!uv) return false;
  const curve = host.pickedStrokeAt?.(event) ?? null;
  let targetSplineId: string | null = null;
  if (curve?.kind === 'line' && curve.sketchId === sk.id && sk.splines.some((spline) => spline.id === curve.lineId)) {
    targetSplineId = curve.lineId;
  } else {
    let bestDist = 2.5;
    for (const spline of sk.splines) {
      const ent = sk.entities[spline.id];
      const livePts: [number, number][] =
        ent?.kind === 'spline'
          ? ent.ptIds.map((pid, idx) => {
              const solved = sk.solved[pid];
              return solved && solved.length >= 2 ? [solved[0], solved[1]] : (spline.points[idx] ?? [0, 0]);
            })
          : spline.points;
      const dist = distanceToSpline(livePts, uv, Boolean(spline.closed));
      if (dist <= bestDist) {
        bestDist = dist;
        targetSplineId = spline.id;
      }
    }
  }
  if (!targetSplineId) return false;
  sketchNow.insertSplinePoint(sk.id, targetSplineId, uv);
  return true;
}

const splineGesture: ToolGesture = {
  doubleClickOrder: 30,
  doubleClick: splineDoubleClick,
};

function SplineIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M 2.5 12 C 3.5 3.5, 6.5 3.5, 8 8 C 9.5 12.5, 12.5 12.5, 13.5 4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="2.5" cy="12" r="1.3" fill="currentColor" />
      <circle cx="8" cy="8" r="1.3" fill="currentColor" />
      <circle cx="13.5" cy="4" r="1.3" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'spline',
  label: 'Spline',
  section: 'Draw',
  family: 'sketch',
  icon: <SplineIcon />,
  start: () => useSketchStore.getState().startSpline(),
  gesture: splineGesture,
  enterOrder: 10,
  enter: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'spline' && sketch.draft.length >= 2)) return false;
    sketch.finishSpline();
    return true;
  },
});
