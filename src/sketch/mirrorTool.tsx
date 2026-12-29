import { useDocumentStore } from '../core/commands/store';
import { useSelectionStore } from '../session/selection';
import type { ToolGestureHost, ToolPointer } from './gesture';
import { solidEdgeOnSketchPlane } from './hostEdgePick';
import { sketchById } from './model';
import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function MirrorIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <line x1="8" y1="2" x2="8" y2="14" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 2" />
      <polygon points="2.5,4.5 6,8 2.5,11.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <polygon points="13.5,4.5 10,8 13.5,11.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function isStraightLineInSketch(sketchId: string, lineId: string): boolean {
  const sketch = sketchById(useDocumentStore.getState().document, sketchId);
  return Boolean(sketch?.lines.some((line) => line.id === lineId));
}

function mirrorPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketch = useSketchStore.getState();
  if (sketch.mode !== 'draw' || sketch.tool !== 'mirror') return false;
  if (sketch.mirrorPick === 'objects' && ((event.buttons ?? 0) & 1) !== 0) return false;
  useSelectionStore.getState().hoverRegion(null);
  const hit = host.sketchCurveAt?.(event) ?? null;
  if (hit && hit.sketchId === sketch.sketchId) {
    const valid = sketch.mirrorPick !== 'line' || isStraightLineInSketch(hit.sketchId, hit.lineId);
    if (valid) {
      useSelectionStore.getState().hoverCurve({ kind: 'line', sketchId: hit.sketchId, lineId: hit.lineId });
      host.setCursor('pointer');
      return true;
    }
  }
  if (sketch.sketchId) {
    const solidEdge = solidEdgeOnSketchPlane(event, host, sketch.sketchId, {
      straightOnly: sketch.mirrorPick === 'line',
    });
    if (solidEdge) {
      useSelectionStore.getState().hoverCurve({
        kind: 'edge',
        bodyId: solidEdge.bodyId,
        edgeName: solidEdge.edgeName,
      });
      host.setCursor('pointer');
      return true;
    }
  }
  useSelectionStore.getState().hoverCurve(null);
  host.setCursor('default');
  return true;
}

function mirrorPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketch = useSketchStore.getState();
  if (sketch.mode !== 'draw' || sketch.tool !== 'mirror') return false;
  const hit = host.sketchCurveAt?.(event) ?? null;
  if (hit && hit.sketchId === sketch.sketchId) {
    if (sketch.mirrorPick === 'line') {
      if (isStraightLineInSketch(hit.sketchId, hit.lineId)) {
        sketch.setMirrorAxisLine(hit.lineId);
      }
      return true;
    }
    const deselectOnly = event.shiftKey || event.ctrlKey || event.metaKey;
    sketch.toggleMirrorObject(hit.lineId, deselectOnly);
    return true;
  }

  if (sketch.sketchId) {
    const solidEdge = solidEdgeOnSketchPlane(event, host, sketch.sketchId, {
      straightOnly: sketch.mirrorPick === 'line',
    });
    if (solidEdge) {
      if (sketch.mirrorPick === 'line') {
        sketch.setMirrorSolidAxis(solidEdge);
      } else {
        const deselectOnly = event.shiftKey || event.ctrlKey || event.metaKey;
        sketch.toggleMirrorSolidEdge(solidEdge, deselectOnly);
      }
      useSelectionStore.getState().hoverCurve(null);
      return true;
    }
  }

  return sketch.mirrorPick !== 'objects';
}

registerSketchTool({
  id: 'mirror',
  label: 'Mirror',
  section: 'Draw',
  family: 'sketch',
  icon: <MirrorIcon />,
  start: () => useSketchStore.getState().startMirror(),
  enterOrder: 20,
  tabOrder: 50,
  enter: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'mirror')) return false;
    sketch.confirmMirror();
    return true;
  },
  tab: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'mirror')) return false;
    sketch.setMirrorPick(sketch.mirrorPick === 'line' ? 'objects' : 'line');
    return true;
  },
  gesture: {
    claimPointerDown: mirrorPointerDown,
    claimPointerMove: mirrorPointerMove,
  },
});
