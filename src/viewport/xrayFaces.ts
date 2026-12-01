/**
 * Which faces get drawn through the solid.
 * A face is named twice in a session: by its topo ref in the selection list, and by the
 * face the renderer holds. Body plus kernel name is the key both agree on.
 */
export interface XraySelectionItem {
  kind: string;
  ref?: { body?: string; name?: string };
  face?: { pickToken?: string };
}

export function xrayFaceKey(bodyId: string, faceName: string): string {
  return `${bodyId}|${faceName}`;
}

export function xrayFaceKeys(
  items: readonly XraySelectionItem[],
  primary?: { bodyId: string | null; faceName: string | null },
): Set<string> {
  const keys = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'topo') continue;
    const body = item.ref?.body;
    const name = item.ref?.name;
    // Prefer the specific mesh pickToken so duplicate kernel faceNames on one feature never light siblings.
    if (body && item.face?.pickToken) keys.add(xrayFaceKey(body, item.face.pickToken));
    else if (body && name) keys.add(xrayFaceKey(body, name));
  }
  if (primary?.bodyId && primary.faceName) {
    keys.add(xrayFaceKey(primary.bodyId, primary.faceName));
  }
  return keys;
}
