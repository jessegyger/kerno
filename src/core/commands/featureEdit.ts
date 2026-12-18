/**
 * Shared rollback for editing a feature in place.
 * The playhead parks on the feature, so the geometry it was built from is on screen.
 * Commit and cancel both return to the tip.
 */
import { useDocumentStore } from './store';
import { useKernelStore } from '../../kernel/client';

/**
 * True when no active solid-modifying feature runs after `id` before the current playhead/tip.
 * In that case the solids currently rendered on screen already equal the post-feature result,
 * so editing can hold them on screen and skip a redundant initial preview re-solve.
 */
export function isFeatureAtSolidTip(id: string): boolean {
  const doc = useDocumentStore.getState().document;
  const index = doc.features.findIndex((feature) => feature.id === id);
  if (index < 0) return false;
  const activeLen =
    doc.rollbackIndex === null ? doc.features.length : Math.min(doc.rollbackIndex, doc.features.length);
  if (index >= activeLen) return false;
  for (let i = index + 1; i < activeLen; i += 1) {
    const f = doc.features[i];
    if (!f || f.suppressed) continue;
    if (!f.type.startsWith('sketch.') && !f.type.startsWith('datum.')) return false;
  }
  return true;
}

/**
 * Hold the currently rendered solids on screen while rolling back to edit `id`,
 * preventing a flash of pre-feature geometry before the edit preview arrives.
 */
export function beginFeatureEditHold(id: string): { atTip: boolean; held: boolean } {
  const atTip = isFeatureAtSolidTip(id);
  const held = useKernelStore.getState().holdSolidsForEdit();
  return { atTip, held };
}

export function rollBeforeFeature(id: string): boolean {
  const features = useDocumentStore.getState().document.features;
  const index = features.findIndex((feature) => feature.id === id);
  if (index < 0) return false;
  const ks = useKernelStore.getState();
  if (!ks.previewEditHeld && !ks.previewCommitHeld && ks.solids.length > 0) {
    // Even for procedural-mesh tools that don't opt into persistent `previewEditHeld`,
    // keep the current solids steady on screen while the rollback rebuild is in flight.
    useKernelStore.setState({ previewSolids: ks.solids, previewError: null, previewCommitHeld: true });
  }
  useDocumentStore.getState().movePlayhead(index);
  return true;
}

export function resumeFeatureTip() {
  if (useDocumentStore.getState().document.rollbackIndex !== null) {
    const ks = useKernelStore.getState();
    // If an unchanged edit is still holding the exact tip solids, keep them on screen
    // across the playhead return so Cancel never flashes pre-feature geometry either.
    if (ks.previewEditHeld && ks.previewSolids && ks.previewSolids.length > 0) {
      ks.holdPreview();
    }
    useDocumentStore.getState().movePlayhead(null);
  }
}
