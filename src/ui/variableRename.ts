/**
 * A rename reaches open numeric inputs, including ones whose text lives in a
 * tool session rather than the document.
 */
import { rewriteIdentifier } from '../core/expressions/variables';
import { useConstructionPlaneStore } from '../construction/constructionPlaneSession';
import { useSketchStore } from '../sketch/store';
import { useChamferStore } from '../solid/chamferSession';
import { useExtrudeStore } from '../solid/session';
import { useFilletStore } from '../solid/filletSession';
import { useHoleStore } from '../solid/holeSession';
import { useShellStore } from '../solid/shellSession';
import { useDraftStore } from '../solid/draftSession';
import { useMoveStore } from '../solid/moveSession';
import { useRevolveStore } from '../solid/revolveSession';
import { useSectionAnalysisStore } from '../solid/sectionAnalysisSession';

type RenameListener = (from: string, to: string) => void;

const listeners = new Set<RenameListener>();

export function subscribeVariableRenames(listener: RenameListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function patch(current: object, keys: string[], from: string, to: string): Record<string, string> | null {
  const record = current as Record<string, unknown>;
  const next: Record<string, string> = {};
  let changed = false;
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== 'string') continue;
    const rewritten = rewriteIdentifier(value, from, to);
    if (rewritten !== value) {
      next[key] = rewritten;
      changed = true;
    }
  }
  return changed ? next : null;
}

export function retargetOpenInputs(from: string, to: string): void {
  const extrude = patch(useExtrudeStore.getState(), ['distance', 'distance2'], from, to);
  if (extrude) useExtrudeStore.setState(extrude);
  const fillet = patch(useFilletStore.getState(), ['radius'], from, to);
  if (fillet) useFilletStore.setState(fillet);
  if (useShellStore.getState().active) {
    const shell = patch(useShellStore.getState(), ['thickness'], from, to);
    if (shell?.thickness) useShellStore.getState().setThickness(shell.thickness, 'type');
  }
  if (useDraftStore.getState().active) {
    const draft = patch(useDraftStore.getState(), ['angle', 'angle2'], from, to);
    if (draft?.angle) useDraftStore.getState().setAngle(draft.angle, 'type');
    if (draft?.angle2) useDraftStore.getState().setAngle2(draft.angle2, 'type');
  }
  if (useHoleStore.getState().active) {
    const hole = patch(useHoleStore.getState(), ['depth', 'diameter'], from, to);
    if (hole?.depth) useHoleStore.getState().setDepth(hole.depth, 'type');
    if (hole?.diameter) useHoleStore.getState().setDiameter(hole.diameter, 'type');
  }
  const chamfer = patch(useChamferStore.getState(), ['distance1', 'distance2'], from, to);
  if (chamfer) useChamferStore.setState(chamfer);
  const revolve = patch(useRevolveStore.getState(), ['angle', 'angle2'], from, to);
  if (revolve) useRevolveStore.setState(revolve);
  const move = patch(useMoveStore.getState(), ['tx', 'ty', 'tz', 'rx', 'ry', 'rz', 'editText'], from, to);
  if (move) useMoveStore.setState(move);
  const section = patch(useSectionAnalysisStore.getState(), ['offset'], from, to);
  if (section) useSectionAnalysisStore.setState(section);
  const construction = patch(useConstructionPlaneStore.getState(), ['offsetDistance', 'angleValue'], from, to);
  if (construction) useConstructionPlaneStore.setState(construction);
  const sketch = patch(
    useSketchStore.getState(),
    [
      'offsetDistance',
      'offsetDistance2',
      'sketchFilletRadius',
      'chamferDist1',
      'chamferDist2',
      'patternDist1',
      'patternDist2',
      'patternCircAngle',
      'sketchMoveEditText',
      'typedLengthExpr',
      'typedAngleExpr',
    ],
    from,
    to,
  );
  if (sketch) useSketchStore.setState(sketch);
  for (const listener of listeners) listener(from, to);
}
