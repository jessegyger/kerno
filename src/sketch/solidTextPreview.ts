/**
 * While solid text is selecting a face or placing letters, the kernel B-rep
 * stays the body from before that placement. A checkbox opts into the exact solid.
 */

export interface SolidTextBrepState {
  active: boolean;
  mode: 'sketch' | 'solid';
  brepPreview: boolean;
  /** A box drag, a live letter, or an existing solid-text feature being edited. */
  placing: boolean;
  /** The tool was opened on a solid-text feature that already has a B-rep. */
  existing?: boolean;
}

/** Accept already started the rebuild for this recipe. App must not start a second one. */
let acceptedRecipe: string | null = null;

export function noteAcceptedSolidRecipe(recipe: string): void {
  acceptedRecipe = recipe;
}

export function takeAcceptedSolidRecipe(recipe: string): boolean {
  if (acceptedRecipe !== recipe) return false;
  acceptedRecipe = null;
  return true;
}

/** Skip the kernel rebuild of in-progress solid text until the user asks for the B-rep. */
export function deferSolidTextBrep(state: {
  active: boolean;
  mode: 'sketch' | 'solid';
  brepPreview: boolean;
}): boolean {
  return state.active && state.mode === 'solid' && !state.brepPreview;
}

/**
 * Solids to draw for the current text session.
 * `hold` is the body before this placement. It stays put when the checkbox is off,
 * and it keeps following the kernel while the user is only choosing a face.
 */
export function kernelSolidsWhileSolidText<T>(
  kernelSolids: T[],
  state: SolidTextBrepState,
  hold: T[] | null,
  dropped: T[] | null = null,
): { solids: T[]; hold: T[] | null } {
  if (!state.active || state.mode !== 'solid') return { solids: kernelSolids, hold: null };
  const nextHold = state.placing ? (hold ?? kernelSolids) : kernelSolids;
  if (state.brepPreview || !state.placing) return { solids: kernelSolids, hold: nextHold };
  if (state.existing) {
    if (dropped && dropped.length > 0) return { solids: dropped, hold: nextHold };
    return { solids: kernelSolids, hold: nextHold };
  }
  return { solids: nextHold, hold: nextHold };
}

/** Hide letter faces of a solid-text feature until the without-text body arrives. */
export function withoutSolidTextFaces<
  T extends { faces: { faceName: string }[]; edges: { edgeName: string }[] },
>(solids: T[], featureId: string | null): T[] {
  if (!featureId) return solids;
  const prefix = `${featureId}/`;
  return solids.map((solid) => {
    const faces = solid.faces.filter((face) => !face.faceName.startsWith(prefix));
    if (faces.length === solid.faces.length) return solid;
    return {
      ...solid,
      faces,
      edges: solid.edges.filter((edge) => !edge.edgeName.includes(prefix)),
    };
  });
}

/** The fast letter mesh stays up when the exact B-rep is hidden. */
export function showSolidTextMeshPreview(args: {
  brepPreview: boolean;
  featureCommitted: boolean;
  live: boolean;
  kernelBusy: boolean;
}): boolean {
  if (!args.brepPreview) return true;
  return !args.featureCommitted || args.live || args.kernelBusy;
}
