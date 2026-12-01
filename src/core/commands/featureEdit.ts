/**
 * Shared rollback for editing a feature in place.
 * The playhead parks on the feature, so the geometry it was built from is on screen.
 * Commit and cancel both return to the tip.
 */
import { useDocumentStore } from './store';

export function rollBeforeFeature(id: string): boolean {
  const features = useDocumentStore.getState().document.features;
  const index = features.findIndex((feature) => feature.id === id);
  if (index < 0) return false;
  useDocumentStore.getState().movePlayhead(index);
  return true;
}

export function resumeFeatureTip() {
  if (useDocumentStore.getState().document.rollbackIndex !== null) {
    useDocumentStore.getState().movePlayhead(null);
  }
}
