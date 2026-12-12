import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { intersectUnclipped } from '../viewport/sectionMesh';
import type { CombineClearanceFaceRef } from './combine';
import { useCombineStore } from './combineSession';

function hitFace(host: ToolGestureHost): { bodyId: string; faceName: string } | null {
  const group = host.combinePickGroup ?? host.solidGroup;
  if (!group) return null;
  const hits = intersectUnclipped(host.raycaster, group.children, host.clipPlanes, true);
  for (const hit of hits) {
    const bodyId = hit.object.userData?.bodyId;
    const faceName = hit.object.userData?.faceName;
    if (typeof bodyId === 'string' && bodyId.length > 0) {
      return { bodyId, faceName: typeof faceName === 'string' ? faceName : '' };
    }
  }
  return null;
}

function buildFaceRef(
  host: ToolGestureHost,
  bodyId: string,
  faceName: string,
): CombineClearanceFaceRef | null {
  if (!faceName) return null;
  const entry = host.solids.find((s) => s.bodyId === bodyId)?.nameTable?.faces.get(faceName);
  if (!entry) return null;
  return {
    kind: 'topo',
    body: bodyId,
    name: entry.name,
    signature: entry.signature,
    policy: 'best',
  };
}

function claimPointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useCombineStore.getState();
  if (!state.active) return false;
  const hit = hitFace(host);
  if (!hit) return false;
  if (state.pick === 'clearanceFaces') {
    const ref = buildFaceRef(host, hit.bodyId, hit.faceName);
    if (!ref) return false;
    state.toggleClearanceFace(ref);
    return true;
  }
  state.toggleBodyPick(hit.bodyId);
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useCombineStore.getState();
  if (!state.active) return false;
  if (((event.buttons ?? 0) & 1) !== 0) return false;
  const hit = hitFace(host);
  if (state.pick === 'clearanceFaces') {
    const valid = hit && state.toolBodies.includes(hit.bodyId) && hit.faceName;
    state.setHoveredBody(null);
    state.setHoveredFace(valid ? { bodyId: hit.bodyId, faceName: hit.faceName } : null);
    host.setCursor(valid ? 'pointer' : '');
    return true;
  }
  state.setHoveredFace(null);
  state.setHoveredBody(hit?.bodyId ?? null);
  host.setCursor(hit ? 'pointer' : '');
  return true;
}

function fallbackPointerDown(): boolean {
  return useCombineStore.getState().active;
}

export const combineGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
};
