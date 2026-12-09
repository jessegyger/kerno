import { toggleSelectedConstruction } from '../session/selection';
import {
  CONSTRAINT_KINDS,
  CONSTRAINT_LABELS,
  DIMENSION_KINDS,
  DIMENSION_LABELS,
  type ConstraintKind,
  type DimensionKind,
} from './constraints';
import { constraintGesture } from './constraintGesture';
import { ConstraintIcon } from './constraintIcons';
import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

for (const kind of CONSTRAINT_KINDS) {
  registerSketchTool({
    id: `constraint.${kind}`,
    label: CONSTRAINT_LABELS[kind],
    section: 'Constraints',
    icon: <ConstraintIcon kind={kind} size={18} />,
    start: () => useSketchStore.getState().startConstraintTool(kind as ConstraintKind),
    gesture: constraintGesture(kind, false),
  });
}

const DIMENSION_SHORTCUTS: Partial<Record<DimensionKind, string>> = {
  distance: 'D',
};

for (const kind of DIMENSION_KINDS) {
  registerSketchTool({
    id: `dimension.${kind}`,
    label: DIMENSION_LABELS[kind],
    shortcut: DIMENSION_SHORTCUTS[kind],
    section: 'Constraints',
    icon: <ConstraintIcon kind={kind} size={18} />,
    start: () => useSketchStore.getState().startConstraintTool(kind as DimensionKind),
    gesture: constraintGesture(kind, true),
  });
}

registerSketchTool({
  id: 'sketch.construction',
  label: 'Construction',
  shortcut: 'X',
  section: 'Constraints',
  icon: <ConstraintIcon kind="construction" size={18} />,
  start: () => {
    const sketch = useSketchStore.getState();
    const isDrawCurveTool =
      sketch.mode === 'draw' &&
      (sketch.tool === 'line' ||
        sketch.tool === 'rectangle' ||
        sketch.tool === 'circle' ||
        sketch.tool === 'arc' ||
        sketch.tool === 'ellipse' ||
        sketch.tool === 'spline' ||
        sketch.tool === 'polygon' ||
        sketch.tool === 'point');
    if (isDrawCurveTool) {
      sketch.toggleDrawConstruction();
      return;
    }
    if (!toggleSelectedConstruction() && sketch.mode === 'sketch') {
      sketch.toggleDrawConstruction();
    }
  },
});
