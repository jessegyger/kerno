import type { BodyMeta } from '../core/document/types';

export interface BrowserBodyRow {
  id: string;
  name: string;
  visible: boolean;
  deletable: boolean;
}

function isPlaceholderBodyName(id: string, name: string | undefined): boolean {
  return !name || name === id;
}

/**
 * Builds the Browser body list by combining document body metadata with the
 * actual solid bodies/lumps produced by the kernel (`body_1`, `body_1#2`, etc.).
 * That way disjoint extrudes, split cuts, Move Copies, and multi-body imports
 * all show up as separate rows even before a lump has document metadata.
 */
export function browserBodyRows(
  bodies: Record<string, BodyMeta>,
  solids: { bodyId: string }[],
  kernelGeneration: number,
  bodyOrder?: readonly string[],
): BrowserBodyRow[] {
  const applyOrder = (rows: BrowserBodyRow[]): BrowserBodyRow[] => {
    if (!bodyOrder || bodyOrder.length === 0 || rows.length <= 1) return rows;
    const rank = new Map<string, number>();
    bodyOrder.forEach((id, idx) => rank.set(id, idx));
    return rows
      .map((row, naturalIdx) => ({ row, r: rank.get(row.id) ?? Number.MAX_SAFE_INTEGER, naturalIdx }))
      .sort((a, b) => (a.r !== b.r ? a.r - b.r : a.naturalIdx - b.naturalIdx))
      .map((entry) => entry.row);
  };

  if (solids.length === 0 && kernelGeneration === 0) {
    const used = new Set<string>();
    for (const body of Object.values(bodies)) {
      if (!isPlaceholderBodyName(body.id, body.name)) used.add(body.name);
    }
    const nextFallbackName = () => {
      let n = 1;
      while (used.has(`Body${n}`)) n += 1;
      const name = `Body${n}`;
      used.add(name);
      return name;
    };
    return applyOrder(
      Object.values(bodies).map((body) => ({
        id: body.id,
        name: isPlaceholderBodyName(body.id, body.name) ? nextFallbackName() : body.name,
        visible: body.visible,
        deletable: true,
      })),
    );
  }

  const usedNames = new Set<string>();
  for (const solid of solids) {
    const meta = bodies[solid.bodyId];
    if (meta && !isPlaceholderBodyName(solid.bodyId, meta.name)) {
      usedNames.add(meta.name);
    }
  }
  const nextBodyName = () => {
    let n = 1;
    while (usedNames.has(`Body${n}`)) n += 1;
    const name = `Body${n}`;
    usedNames.add(name);
    return name;
  };

  return applyOrder(
    solids.map((solid) => {
      const meta = bodies[solid.bodyId];
      const name = meta && !isPlaceholderBodyName(solid.bodyId, meta.name) ? meta.name : nextBodyName();
      return {
        id: solid.bodyId,
        name,
        visible: meta ? meta.visible : true,
        deletable: true,
      };
    }),
  );
}
