/**
 * Browser hover of a body. This is not timeline feature hover.
 * A later feature that creates a body is lit the same way: the row's id matches the solid.
 * Lumps minted as `id#n` belong to that body.
 */
export interface BodySolid {
  bodyId: string;
  faces: { faceName: string }[];
  edges: { edgeName: string }[];
}

export interface BodyHighlight {
  faces: string[];
  edges: string[];
}

export function bodyOwnsSolid(bodyId: string, solidBodyId: string): boolean {
  return solidBodyId === bodyId || solidBodyId.startsWith(`${bodyId}#`);
}

export function highlightBody(bodyId: string, solids: BodySolid[]): BodyHighlight {
  const faces: string[] = [];
  const edges: string[] = [];
  for (const solid of solids) {
    if (!bodyOwnsSolid(bodyId, solid.bodyId)) continue;
    for (const face of solid.faces) faces.push(face.faceName);
    for (const edge of solid.edges) edges.push(edge.edgeName);
  }
  return { faces, edges };
}

export function bodyCenter(
  bodyId: string,
  solids: readonly { bodyId: string; faces: readonly { positions: Float32Array }[] }[],
): [number, number, number] | null {
  const exact = solids.filter((solid) => solid.bodyId === bodyId);
  const matched = exact.length > 0 ? exact : solids.filter((solid) => bodyOwnsSolid(bodyId, solid.bodyId));
  if (matched.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hasPoint = false;

  for (const solid of matched) {
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const x = pos[i];
        const y = pos[i + 1];
        const z = pos[i + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        hasPoint = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
  }

  if (!hasPoint) return null;
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
}

export function allBodiesCenter(
  solids: readonly { bodyId: string; faces: readonly { positions: Float32Array }[] }[],
  bodies?: Record<string, { visible?: boolean }>,
): [number, number, number] | null {
  const targets = bodies ? solids.filter((solid) => bodies[solid.bodyId]?.visible !== false) : solids;
  if (targets.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hasPoint = false;

  for (const solid of targets) {
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const x = pos[i];
        const y = pos[i + 1];
        const z = pos[i + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        hasPoint = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
  }

  if (!hasPoint) return null;
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
}
