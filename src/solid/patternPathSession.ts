import { create } from 'zustand';
import '../core/commands/coreCommands';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import { mintId } from '../core/document/edit';
import type { FeatureNode } from '../core/document/types';
import { parameterContext } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { useSelectionStore } from '../session/selection';
import './patternPath';
import {
  patternPathFeatureRefs,
  type PathPatternDirection,
  type PathPatternOrientation,
  type PathPatternSpacing,
  type PatternFaceTarget,
  type PatternObjectType,
  type PatternOperation,
  type PatternPathRef,
} from './patternPath';
import { patternPathPreviewDocument } from './patternPathPreview';
import type { PatternFaceSelection, PatternHoveredFace } from './patternRectSession';
import { evalPatternCount } from './patternShared';

export type PatternPathPickStep = 'objects' | 'path';

function stringIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function sameFacePick(a: PatternFaceSelection, b: PatternFaceSelection): boolean {
  if (a.bodyId !== b.bodyId) return false;
  if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
  if (a.faceName && b.faceName && a.faceName !== b.faceName) return false;
  return Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) < 1e-3;
}

function sameHoveredFace(a: PatternHoveredFace | null, b: PatternHoveredFace | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.bodyId !== b.bodyId) return false;
  if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
  if (a.faceName !== b.faceName) return false;
  return Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) < 1e-3;
}

function matchPickToken(
  bodyId: string,
  faceName: string,
  at: [number, number, number],
): string | undefined {
  const solids = useKernelStore.getState().solids;
  const solid = solids.find((s) => s.bodyId === bodyId);
  if (!solid) return undefined;
  let bestToken: string | undefined;
  let bestDist = Infinity;
  for (const f of solid.faces) {
    if (faceName && f.faceName && f.faceName !== faceName) continue;
    const c = f.signature?.centroid;
    if (!c) continue;
    const d = Math.hypot(c[0] - at[0], c[1] - at[1], c[2] - at[2]);
    if (d < bestDist) {
      bestDist = d;
      bestToken = f.pickToken;
    }
  }
  return bestToken;
}

function toFaceTargets(faces: PatternFaceSelection[]): PatternFaceTarget[] {
  return faces.map((f) => ({
    body: f.bodyId,
    faceName: f.faceName,
    at: f.at,
    ...(f.signature ? { signature: f.signature } : {}),
  }));
}

function exprString(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && raw.trim()) return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return fallback;
}

interface PatternPathSession {
  active: boolean;
  editingId: string | null;
  type: PatternObjectType;
  pick: PatternPathPickStep;
  operation: PatternOperation;
  bodyIds: string[];
  faces: PatternFaceSelection[];
  path: PatternPathRef | null;
  pathChunks: PatternPathRef[];
  hoveredPath: PatternPathRef | null;
  tangentChain: boolean;
  count: string;
  distance: string;
  distanceTouched: boolean;
  spacingType: PathPatternSpacing;
  directionType: PathPatternDirection;
  orientation: PathPatternOrientation;
  startPoint: number;
  flip: boolean;
  hoveredBodyId: string | null;
  hoveredFace: PatternHoveredFace | null;
  error: string | null;

  open: (initialBodyIds?: string[]) => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setType: (type: PatternObjectType) => void;
  setPick: (pick: PatternPathPickStep) => void;
  setOperation: (op: PatternOperation) => void;
  toggleBodyPick: (bodyId: string) => void;
  setBodyIds: (bodyIds: string[], additive?: boolean) => void;
  clearBodies: () => void;
  toggleFacePick: (face: PatternFaceSelection) => void;
  clearFaces: () => void;
  setPath: (path: PatternPathRef) => void;
  clearPath: () => void;
  setTangentChain: (tangentChain: boolean) => void;
  setHoveredPath: (path: PatternPathRef | null) => void;
  setCount: (value: string) => void;
  setDistance: (value: string, source?: 'type' | 'drag') => void;
  setSpacingType: (value: PathPatternSpacing) => void;
  setDirectionType: (value: PathPatternDirection) => void;
  setOrientation: (value: PathPatternOrientation) => void;
  setStartPoint: (value: number) => void;
  toggleFlip: () => void;
  setHoveredBody: (bodyId: string | null) => void;
  setHoveredFace: (face: PatternHoveredFace | null) => void;
  clearHovers: () => void;
  syncPreview: () => void;
  commit: () => void;
}

const INITIAL_STATE = {
  active: false,
  editingId: null as string | null,
  type: 'bodies' as PatternObjectType,
  pick: 'objects' as PatternPathPickStep,
  operation: 'newBody' as PatternOperation,
  bodyIds: [] as string[],
  faces: [] as PatternFaceSelection[],
  path: null as PatternPathRef | null,
  pathChunks: [] as PatternPathRef[],
  hoveredPath: null as PatternPathRef | null,
  tangentChain: true,
  count: '4',
  distance: '0',
  distanceTouched: false,
  spacingType: 'extent' as PathPatternSpacing,
  directionType: 'oneSide' as PathPatternDirection,
  orientation: 'pathDirection' as PathPatternOrientation,
  startPoint: 0,
  flip: false,
  hoveredBodyId: null as string | null,
  hoveredFace: null as PatternHoveredFace | null,
  error: null as string | null,
};

let previewTimer: ReturnType<typeof setTimeout> | null = null;

function cancelPreviewTimer(): void {
  if (previewTimer !== null) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
}

function samePt3(a: [number, number, number], b: [number, number, number], tol = 0.15): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;
}

function pathChunkMatches(chunk: PatternPathRef, target: PatternPathRef): boolean {
  if (
    chunk.kind === 'edge' &&
    target.kind === 'edge' &&
    chunk.bodyId === target.bodyId &&
    target.edgeNames?.length &&
    chunk.edgeNames?.length
  ) {
    return target.edgeNames.every((e) => chunk.edgeNames!.includes(e));
  }
  if (
    chunk.kind === 'sketch' &&
    target.kind === 'sketch' &&
    chunk.sketchId === target.sketchId &&
    target.itemIds?.length &&
    chunk.itemIds?.length
  ) {
    return target.itemIds.every((id) => chunk.itemIds!.includes(id));
  }
  return false;
}

/**
 * Joins two open path segments if their endpoints touch (including across sharp corners).
 * Returns null if they cannot be joined.
 */
function tryJoinPath3(existing: PatternPathRef, next: PatternPathRef): PatternPathRef | null {
  if (existing.closed || next.closed || existing.points.length < 2 || next.points.length < 2) {
    return null;
  }
  const pStart = existing.points[0]!;
  const pEnd = existing.points[existing.points.length - 1]!;
  const qStart = next.points[0]!;
  const qEnd = next.points[next.points.length - 1]!;

  let combinedPts: [number, number, number][] | null = null;
  if (samePt3(pEnd, qStart)) {
    combinedPts = [...existing.points, ...next.points.slice(1)];
  } else if (samePt3(pEnd, qEnd)) {
    combinedPts = [...existing.points, ...next.points.slice(0, -1).reverse()];
  } else if (samePt3(pStart, qEnd)) {
    combinedPts = [...next.points.slice(0, -1), ...existing.points];
  } else if (samePt3(pStart, qStart)) {
    combinedPts = [...next.points.slice(1).reverse(), ...existing.points];
  }
  if (!combinedPts) return null;

  const closed = combinedPts.length > 3 && samePt3(combinedPts[0]!, combinedPts[combinedPts.length - 1]!);
  const sameKindEdge = existing.kind === 'edge' && next.kind === 'edge' && existing.bodyId === next.bodyId;
  const sameKindSketch = existing.kind === 'sketch' && next.kind === 'sketch' && existing.sketchId === next.sketchId;

  return {
    kind: sameKindEdge ? 'edge' : sameKindSketch ? 'sketch' : 'custom',
    ...(sameKindSketch ? { sketchId: existing.sketchId } : {}),
    ...(sameKindSketch
      ? { itemIds: [...new Set([...(existing.itemIds ?? []), ...(next.itemIds ?? [])])] }
      : {}),
    ...(sameKindEdge ? { bodyId: existing.bodyId, edgeName: existing.edgeName } : {}),
    ...(sameKindEdge
      ? { edgeNames: [...new Set([...(existing.edgeNames ?? []), ...(next.edgeNames ?? [])])] }
      : {}),
    ...(existing.edgeRef ? { edgeRef: existing.edgeRef } : {}),
    points: combinedPts,
    ...(closed ? { closed: true } : {}),
  };
}

function rebuildPathFromChunks(chunks: PatternPathRef[]): { path: PatternPathRef | null; chunks: PatternPathRef[] } {
  if (chunks.length === 0) return { path: null, chunks: [] };
  let acc = chunks[0]!;
  const kept: PatternPathRef[] = [acc];
  const remaining = chunks.slice(1);
  let progressed = true;
  while (progressed && remaining.length > 0) {
    progressed = false;
    for (let i = 0; i < remaining.length; i += 1) {
      const joined = tryJoinPath3(acc, remaining[i]!);
      if (joined) {
        acc = joined;
        kept.push(remaining[i]!);
        remaining.splice(i, 1);
        progressed = true;
        break;
      }
    }
  }
  return { path: acc, chunks: kept };
}

/**
 * Toggles an already-selected segment/chain off, appends a touching segment onto the
 * existing open path, or starts a fresh path if disconnected.
 */
function toggleOrMergePath(
  existing: PatternPathRef | null,
  chunks: PatternPathRef[],
  next: PatternPathRef,
): { path: PatternPathRef | null; chunks: PatternPathRef[] } {
  const matchIdx = chunks.findIndex((c) => pathChunkMatches(c, next));
  if (matchIdx >= 0) {
    const nextChunks = chunks.filter((_, i) => i !== matchIdx);
    return rebuildPathFromChunks(nextChunks);
  }
  if (existing && pathChunkMatches(existing, next)) {
    return { path: null, chunks: [] };
  }
  if (existing) {
    const joined = tryJoinPath3(existing, next);
    if (joined) {
      return { path: joined, chunks: [...(chunks.length > 0 ? chunks : [existing]), next] };
    }
  }
  return { path: next, chunks: [next] };
}

export const usePatternPathStore = create<PatternPathSession>((set, get) => ({
  ...INITIAL_STATE,

  open: (initialBodyIds) => {
    if (get().editingId) get().close();
    else if (get().active) return;
    activateTool('patternPath3d', 'Solid');
    const bodies = initialBodyIds ? stringIds(initialBodyIds) : [];
    useSelectionStore.getState().clear();
    set({
      ...INITIAL_STATE,
      active: true,
      bodyIds: bodies,
      pick: bodies.length > 0 ? 'path' : 'objects',
    });
  },

  edit: (feature) => {
    if (feature.type !== 'solid.patternPath') return;
    activateTool('patternPath3d', 'Solid');
    const patternType: PatternObjectType = feature.params.type === 'faces' ? 'faces' : 'bodies';
    const operation: PatternOperation = feature.params.operation === 'join' ? 'join' : 'newBody';
    const bodyIds = patternType === 'bodies' ? stringIds(feature.params.bodies) : [];
    const path = (feature.params.path as PatternPathRef | undefined) ?? null;
    const count = exprString(feature.params.count, '4');
    const distance = exprString(feature.params.distance, '40');
    const spacingType: PathPatternSpacing =
      feature.params.spacingType === 'spacing' ? 'spacing' : 'extent';
    const directionType: PathPatternDirection =
      feature.params.directionType === 'symmetric' ? 'symmetric' : 'oneSide';
    const orientation: PathPatternOrientation =
      feature.params.orientation === 'pathDirection'
        ? 'pathDirection'
        : feature.params.orientation === 'keepOrientation'
          ? 'keepOrientation'
          : 'identical';
    const rawStart = typeof feature.params.startPoint === 'number' ? feature.params.startPoint : 0;
    const startPoint = Number.isFinite(rawStart) ? Math.max(0, Math.min(1, rawStart)) : 0;
    const flip = Boolean(feature.params.flip);

    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      deactivateTool('patternPath3d');
      set({ ...INITIAL_STATE });
      resumeFeatureTip();
      return;
    }

    const rawFaces = Array.isArray(feature.params.faces)
      ? (feature.params.faces as PatternFaceTarget[])
      : [];
    const faces: PatternFaceSelection[] =
      patternType === 'faces'
        ? rawFaces
            .filter((f) => f && typeof f.body === 'string' && Array.isArray(f.at) && f.at.length === 3)
            .map((f) => ({
              bodyId: f.body,
              faceName: f.faceName ?? '',
              at: f.at,
              normal: [0, 0, 1] as [number, number, number],
              pickToken: matchPickToken(f.body, f.faceName ?? '', f.at),
              signature: f.signature,
            }))
        : [];

    set({
      ...INITIAL_STATE,
      active: true,
      editingId: feature.id,
      type: patternType,
      pick: path ? 'objects' : 'path',
      operation,
      bodyIds,
      faces,
      path,
      count,
      distance,
      distanceTouched: true,
      spacingType,
      directionType,
      orientation,
      startPoint,
      flip,
    });
    if (!(held && atTip)) get().syncPreview();
  },

  close: () => {
    const editing = get().editingId;
    cancelPreviewTimer();
    deactivateTool('patternPath3d');
    if (editing) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ ...INITIAL_STATE });
  },

  setType: (type) => {
    if (get().type === type) return;
    cancelPreviewTimer();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    set({
      type,
      pick: 'objects',
      operation: type === 'faces' ? 'join' : get().operation,
      hoveredBodyId: null,
      hoveredFace: null,
      error: null,
    });
    get().syncPreview();
  },

  setPick: (pick) => {
    if (get().pick === pick) return;
    set({ pick, hoveredBodyId: null, hoveredFace: null, hoveredPath: null });
  },

  setOperation: (operation) => {
    if (get().operation === operation) return;
    set({ operation, error: null });
    get().syncPreview();
  },

  toggleBodyPick: (bodyId) => {
    if (!bodyId) return;
    const state = get();
    if (state.type !== 'bodies') return;
    const exists = state.bodyIds.includes(bodyId);
    const bodyIds = exists ? state.bodyIds.filter((id) => id !== bodyId) : [...state.bodyIds, bodyId];
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      bodyIds,
      ...(exists && state.hoveredBodyId === bodyId ? { hoveredBodyId: null } : {}),
      error: null,
    });
    get().syncPreview();
  },

  setBodyIds: (ids, additive = false) => {
    const state = get();
    if (state.type !== 'bodies') return;
    const clean = stringIds(ids);
    const bodyIds = additive ? stringIds([...state.bodyIds, ...clean]) : clean;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ bodyIds, error: null });
    get().syncPreview();
  },

  clearBodies: () => {
    set({ bodyIds: [], pick: 'objects', error: null });
    get().syncPreview();
  },

  toggleFacePick: (face) => {
    const state = get();
    if (state.type !== 'faces') return;
    const idx = state.faces.findIndex((f) => sameFacePick(f, face));
    const faces = idx >= 0 ? state.faces.filter((_, i) => i !== idx) : [...state.faces, face];
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ faces, error: null });
    get().syncPreview();
  },

  clearFaces: () => {
    set({ faces: [], pick: 'objects', error: null });
    get().syncPreview();
  },

  setPath: (path) => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const state = get();
    const res = toggleOrMergePath(state.path, state.pathChunks, path);
    const hasObjects = state.type === 'bodies' ? state.bodyIds.length > 0 : state.faces.length > 0;
    set({
      path: res.path,
      pathChunks: res.chunks,
      hoveredPath: null,
      distance: !res.path ? '0' : state.distanceTouched ? state.distance : '0',
      distanceTouched: !res.path ? false : state.distanceTouched,
      pick: hasObjects ? 'path' : 'objects',
      error: null,
    });
    get().syncPreview();
  },

  clearPath: () => {
    set({ path: null, pathChunks: [], hoveredPath: null, pick: 'path', distance: '0', distanceTouched: false, error: null });
    get().syncPreview();
  },

  setTangentChain: (tangentChain) => {
    if (get().tangentChain === tangentChain) return;
    set({ tangentChain, hoveredPath: null });
  },

  setHoveredPath: (hoveredPath) => {
    if (get().hoveredPath === hoveredPath) return;
    set({ hoveredPath });
  },

  setCount: (count) => {
    set({ count, error: null });
    get().syncPreview();
  },

  setDistance: (distance) => {
    set({ distance, distanceTouched: true, error: null });
    get().syncPreview();
  },

  setSpacingType: (spacingType) => {
    if (get().spacingType === spacingType) return;
    set({ spacingType, error: null });
    get().syncPreview();
  },

  setDirectionType: (directionType) => {
    if (get().directionType === directionType) return;
    set({ directionType, error: null });
    get().syncPreview();
  },

  setOrientation: (orientation) => {
    if (get().orientation === orientation) return;
    set({ orientation, error: null });
    get().syncPreview();
  },

  setStartPoint: (value) => {
    const clamped = Number.isFinite(value) ? Math.max(0, Math.min(1, Math.round(value * 1000) / 1000)) : 0;
    if (Math.abs(get().startPoint - clamped) < 1e-6) return;
    set({ startPoint: clamped, error: null });
    get().syncPreview();
  },

  toggleFlip: () => {
    set((s) => ({ flip: !s.flip, error: null }));
    get().syncPreview();
  },

  setHoveredBody: (hoveredBodyId) => {
    if (get().hoveredBodyId === hoveredBodyId) return;
    set({ hoveredBodyId });
  },

  setHoveredFace: (hoveredFace) => {
    if (sameHoveredFace(get().hoveredFace, hoveredFace)) return;
    set({ hoveredFace });
  },

  clearHovers: () => {
    const s = get();
    if (s.hoveredBodyId || s.hoveredFace || s.hoveredPath) {
      set({ hoveredBodyId: null, hoveredFace: null, hoveredPath: null });
    }
  },

  syncPreview: () => {
    cancelPreviewTimer();
    const state = get();
    // Bodies mode uses instant 0ms Three.js ghost clones in Viewport.tsx;
    // only faces mode runs a debounced B-Rep kernel preview.
    if (!state.active || state.type !== 'faces') {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    if (state.faces.length === 0 || !state.path) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    const count = evalPatternCount(state.count, ctx, 4);
    if (count < 2) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }

    previewTimer = setTimeout(() => {
      previewTimer = null;
      const live = get();
      if (!live.active || live.type !== 'faces' || live.faces.length === 0 || !live.path) return;
      const liveDoc = useDocumentStore.getState().document;
      useKernelStore.getState().regeneratePreview(
        patternPathPreviewDocument(liveDoc, {
          type: 'faces',
          bodies: [],
          faces: toFaceTargets(live.faces),
          path: live.path,
          count: live.count,
          distance: live.distance,
          spacingType: live.spacingType,
          directionType: live.directionType,
          orientation: live.orientation,
          startPoint: live.startPoint,
          flip: live.flip,
          operation: live.operation,
        }),
      );
    }, 180);
  },

  commit: () => {
    const state = get();
    if (state.type === 'bodies' && state.bodyIds.length === 0) {
      set({ error: 'Select at least one body to pattern.' });
      return;
    }
    if (state.type === 'faces' && state.faces.length === 0) {
      set({ error: 'Select at least one face to pattern.' });
      return;
    }
    if (!state.path || state.path.points.length < 2) {
      set({ error: 'Select a path (sketch curve or 3D edge).' });
      return;
    }

    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    const count = evalPatternCount(state.count, ctx, 4);
    if (count < 2) {
      set({ error: 'Pattern needs at least 2 instances.' });
      return;
    }

    const faces = toFaceTargets(state.faces);
    const editingId = state.editingId;
    const existingFeat = editingId ? doc.features.find((f) => f.id === editingId) : undefined;
    const existingOutputs = existingFeat?.outputs?.bodies ?? [];

    const copiesPerSource = Math.max(0, count - 1);
    const sourceCount =
      state.type === 'bodies' ? state.bodyIds.length : new Set(faces.map((f) => f.body)).size;
    const neededOutputs = state.operation === 'newBody' ? sourceCount * copiesPerSource : 0;
    const outputBodies =
      neededOutputs > 0
        ? Array.from({ length: neededOutputs }, (_, idx) => existingOutputs[idx] || mintId('body_'))
        : [];

    const storedPath: PatternPathRef = {
      kind: state.path.kind,
      ...(state.path.sketchId ? { sketchId: state.path.sketchId } : {}),
      ...(state.path.itemIds ? { itemIds: state.path.itemIds } : {}),
      ...(state.path.bodyId ? { bodyId: state.path.bodyId } : {}),
      ...(state.path.edgeName ? { edgeName: state.path.edgeName } : {}),
      ...(state.path.edgeNames ? { edgeNames: state.path.edgeNames } : {}),
      points: state.path.points,
      ...(state.path.closed ? { closed: true } : {}),
    };

    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: {
            id: editingId,
            params: {
              type: state.type,
              bodies: state.type === 'bodies' ? state.bodyIds : [],
              faces:
                state.type === 'faces'
                  ? faces.map((f) => ({ body: f.body, faceName: f.faceName, at: f.at }))
                  : [],
              path: storedPath,
              count: state.count,
              distance: state.distance,
              spacingType: state.spacingType,
              directionType: state.directionType,
              orientation: state.orientation,
              startPoint: state.startPoint,
              flip: state.flip,
              operation: state.operation,
            },
            refs: patternPathFeatureRefs(state.type, state.bodyIds, faces, state.path),
            ...(outputBodies.length > 0 ? { outputs: { bodies: outputBodies } } : {}),
          },
          meta: { source: 'ui' as const, label: 'Edit Pattern Along Path' },
        }
      : {
          type: 'solid.patternPath' as const,
          version: 1,
          params: {
            type: state.type,
            bodies: state.type === 'bodies' ? state.bodyIds : [],
            faces: state.type === 'faces' ? faces : [],
            path: state.path,
            count: state.count,
            distance: state.distance,
            spacingType: state.spacingType,
            directionType: state.directionType,
            orientation: state.orientation,
            startPoint: state.startPoint,
            flip: state.flip,
            operation: state.operation,
          },
          meta: { source: 'ui' as const, label: 'Pattern Along Path' },
        };

    cancelPreviewTimer();
    runAcceptedCommand(
      cmd,
      () => {
        useKernelStore.getState().holdPreview();
        deactivateTool('patternPath3d');
        set({ ...INITIAL_STATE });
        try {
          useDocumentStore.getState().dispatch(cmd);
          if (editingId) resumeFeatureTip();
        } catch (err) {
          useKernelStore.setState({ previewCommitHeld: false });
          activateTool('patternPath3d', 'Solid');
          set({
            ...state,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
      (message) => set({ error: message }),
    );
  },
}));

registerToolSession({
  id: 'patternPath3d',
  section: 'Solid',
  isActive: () => usePatternPathStore.getState().active || !!usePatternPathStore.getState().editingId,
  close: () => usePatternPathStore.getState().close(),
});
