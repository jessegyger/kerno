import { useFilletStore } from './filletSession';
import { useChamferStore } from './chamferSession';

/**
 * Switch directly from an active Fillet session into Chamfer while preserving
 * the exact selected edges/vertices, drag anchor, current numeric size, and edit target.
 */
export function switchFilletToChamfer(): void {
  const fillet = useFilletStore.getState();
  if (!fillet.active) return;
  const handoff = {
    edges: [...fillet.edges],
    vertices: [...fillet.vertices],
    anchor: fillet.anchor ? ([...fillet.anchor] as [number, number, number]) : null,
    anchorEdge: fillet.anchorEdge,
    distance: fillet.radius,
    cornerFlavor: fillet.cornerFlavor,
    concentricWall: fillet.concentricWall,
    concentricWallRef: fillet.concentricWallRef,
    editingId: fillet.editingId,
  };
  fillet.close({ keepRollback: Boolean(fillet.editingId) });
  useChamferStore.getState().openWithHandoff(handoff);
}

/**
 * Switch directly from an active Chamfer session into Fillet while preserving
 * the exact selected edges/vertices, drag anchor, current numeric size, and edit target.
 */
export function switchChamferToFillet(): void {
  const chamfer = useChamferStore.getState();
  if (!chamfer.active) return;
  const handoff = {
    edges: [...chamfer.edges],
    vertices: [...chamfer.vertices],
    anchor: chamfer.anchor ? ([...chamfer.anchor] as [number, number, number]) : null,
    anchorEdge: chamfer.anchorEdge,
    radius: chamfer.distance1,
    cornerFlavor: chamfer.cornerFlavor,
    concentricWall: chamfer.concentricWall,
    concentricWallRef: chamfer.concentricWallRef,
    editingId: chamfer.editingId,
  };
  chamfer.close({ keepRollback: Boolean(chamfer.editingId) });
  useFilletStore.getState().openWithHandoff(handoff);
}
