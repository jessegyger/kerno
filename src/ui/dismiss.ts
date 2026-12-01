import { runToolAction } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { useSelectionStore } from '../session/selection';

/** Escape leaves the current tool and drops the selection. */
export function dismissTransient() {
  if (!runToolAction('dismiss')) useSketchStore.getState().cancel();
  useSelectionStore.getState().clear();
}
