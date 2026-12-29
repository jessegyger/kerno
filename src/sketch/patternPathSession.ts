import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, userLengthMm } from '../core/expressions/parameters';
import { curvesOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import type { PickedSketchSolidEdge } from './hostEdgePick';
import { sketchById, type SketchPatternRelation } from './model';
import {
  type SketchPathDirection,
  type SketchPathOrientation,
  type SketchPathSpacing,
  type SketchPathSpec,
  type SketchPatternPathPick,
} from './patternPath';
import { buildProjectSolidEdgeCommand } from './projectEdge';
import { useSketchStore } from './store';

function samePt2(a: [number, number], b: [number, number], tol = 0.15): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;
}

function pathChunkMatches2d(chunk: SketchPathSpec, target: SketchPathSpec): boolean {
  if (
    chunk.sourceKind === 'edge' &&
    target.sourceKind === 'edge' &&
    chunk.bodyId === target.bodyId &&
    target.edgeNames?.length &&
    chunk.edgeNames?.length
  ) {
    return target.edgeNames.every((e) => chunk.edgeNames!.includes(e));
  }
  if (
    chunk.sourceKind === 'sketch' &&
    target.sourceKind === 'sketch' &&
    chunk.sketchId === target.sketchId &&
    target.itemIds?.length &&
    chunk.itemIds?.length
  ) {
    return target.itemIds.every((id) => chunk.itemIds!.includes(id));
  }
  return false;
}

function tryJoinPath2d(existing: SketchPathSpec, next: SketchPathSpec): SketchPathSpec | null {
  if (existing.closed || next.closed || existing.points.length < 2 || next.points.length < 2) {
    return null;
  }
  const pStart = existing.points[0]!;
  const pEnd = existing.points[existing.points.length - 1]!;
  const qStart = next.points[0]!;
  const qEnd = next.points[next.points.length - 1]!;

  let combinedPts: [number, number][] | null = null;
  if (samePt2(pEnd, qStart)) {
    combinedPts = [...existing.points, ...next.points.slice(1)];
  } else if (samePt2(pEnd, qEnd)) {
    combinedPts = [...existing.points, ...next.points.slice(0, -1).reverse()];
  } else if (samePt2(pStart, qEnd)) {
    combinedPts = [...next.points.slice(0, -1), ...existing.points];
  } else if (samePt2(pStart, qStart)) {
    combinedPts = [...next.points.slice(1).reverse(), ...existing.points];
  }
  if (!combinedPts) return null;

  const closed = combinedPts.length > 3 && samePt2(combinedPts[0]!, combinedPts[combinedPts.length - 1]!);
  const sameSketch = existing.sourceKind === 'sketch' && next.sourceKind === 'sketch' && existing.sketchId === next.sketchId;
  const sameEdge = existing.sourceKind === 'edge' && next.sourceKind === 'edge' && existing.bodyId === next.bodyId;

  return {
    points: combinedPts,
    ...(closed ? { closed: true } : {}),
    ...(sameSketch
      ? {
          sourceKind: 'sketch' as const,
          sketchId: existing.sketchId,
          itemIds: [...new Set([...(existing.itemIds ?? []), ...(next.itemIds ?? [])])],
        }
      : sameEdge
        ? {
            sourceKind: 'edge' as const,
            bodyId: existing.bodyId,
            edgeNames: [...new Set([...(existing.edgeNames ?? []), ...(next.edgeNames ?? [])])],
          }
        : {}),
  };
}

function rebuildPath2dFromChunks(chunks: SketchPathSpec[]): { path: SketchPathSpec | null; chunks: SketchPathSpec[] } {
  if (chunks.length === 0) return { path: null, chunks: [] };
  let acc = chunks[0]!;
  const kept: SketchPathSpec[] = [acc];
  const remaining = chunks.slice(1);
  let progressed = true;
  while (progressed && remaining.length > 0) {
    progressed = false;
    for (let i = 0; i < remaining.length; i += 1) {
      const joined = tryJoinPath2d(acc, remaining[i]!);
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

function toggleOrMergePath2d(
  existing: SketchPathSpec | null,
  chunks: SketchPathSpec[],
  next: SketchPathSpec,
): { path: SketchPathSpec | null; chunks: SketchPathSpec[] } {
  const matchIdx = chunks.findIndex((c) => pathChunkMatches2d(c, next));
  if (matchIdx >= 0) {
    const nextChunks = chunks.filter((_, i) => i !== matchIdx);
    return rebuildPath2dFromChunks(nextChunks);
  }
  if (existing && pathChunkMatches2d(existing, next)) {
    return { path: null, chunks: [] };
  }
  if (existing) {
    const joined = tryJoinPath2d(existing, next);
    if (joined) {
      return { path: joined, chunks: [...(chunks.length > 0 ? chunks : [existing]), next] };
    }
  }
  return { path: next, chunks: [next] };
}

interface SketchPatternPathSession {
  active: boolean;
  sketchId: string | null;
  editingPatternId: string | null;
  pick: SketchPatternPathPick;
  objectIds: string[];
  solidEdges: PickedSketchSolidEdge[];
  hoveredObjectId: string | null;
  path: SketchPathSpec | null;
  pathChunks: SketchPathSpec[];
  hoveredPath: SketchPathSpec | null;
  tangentChain: boolean;
  count: string;
  distance: string;
  spacingType: SketchPathSpacing;
  directionType: SketchPathDirection;
  orientation: SketchPathOrientation;
  startPoint: number;
  flip: boolean;
  error: string | null;

  open: () => void;
  edit: (sketchId: string, relation: SketchPatternRelation) => void;
  close: () => void;
  setPick: (pick: SketchPatternPathPick) => void;
  toggleObject: (entityId: string) => void;
  toggleSolidEdge: (edge: PickedSketchSolidEdge) => void;
  setObjectIds: (entityIds: string[], additive?: boolean) => void;
  clearObjects: () => void;
  setHoveredObject: (entityId: string | null) => void;
  setPath: (path: SketchPathSpec) => void;
  clearPath: () => void;
  setTangentChain: (tangentChain: boolean) => void;
  setHoveredPath: (path: SketchPathSpec | null) => void;
  setCount: (count: string) => void;
  setDistance: (distance: string) => void;
  setSpacingType: (spacingType: SketchPathSpacing) => void;
  setDirectionType: (directionType: SketchPathDirection) => void;
  setOrientation: (orientation: SketchPathOrientation) => void;
  setStartPoint: (startPoint: number) => void;
  toggleFlip: () => void;
  clearHovers: () => void;
  commit: () => void;
}

const INITIAL_STATE = {
  active: false,
  sketchId: null as string | null,
  editingPatternId: null as string | null,
  pick: 'objects' as SketchPatternPathPick,
  objectIds: [] as string[],
  solidEdges: [] as PickedSketchSolidEdge[],
  hoveredObjectId: null as string | null,
  path: null as SketchPathSpec | null,
  pathChunks: [] as SketchPathSpec[],
  hoveredPath: null as SketchPathSpec | null,
  tangentChain: true,
  count: '4',
  distance: '0',
  spacingType: 'extent' as SketchPathSpacing,
  directionType: 'oneSide' as SketchPathDirection,
  orientation: 'pathDirection' as SketchPathOrientation,
  startPoint: 0,
  flip: false,
  error: null as string | null,
};

export const useSketchPatternPathStore = create<SketchPatternPathSession>((set, get) => ({
  ...INITIAL_STATE,

  open: () => {
    const sketchStore = useSketchStore.getState();
    const sketchId = sketchStore.sketchId;
    if (!sketchId) {
      return;
    }
    if (get().active) return;
    // Exit any active sketch draw sub-tool cleanly while staying inside the active sketch.
    if (sketchStore.mode === 'draw') {
      sketchStore.cancel();
    }
    activateTool('patternPath', 'Draw');

    // Pre-populate objects from currently selected curves in this sketch
    const selectedCurves = curvesOf(useSelectionStore.getState().items);
    const preselected: string[] = [];
    const seen = new Set<string>();
    for (const c of selectedCurves) {
      if (c.kind === 'line' && c.sketchId === sketchId && c.lineId && !seen.has(c.lineId)) {
        seen.add(c.lineId);
        preselected.push(c.lineId);
      }
    }

    useSelectionStore.getState().clear();

    set({
      ...INITIAL_STATE,
      active: true,
      sketchId,
      objectIds: preselected,
      pick: preselected.length > 0 ? 'path' : 'objects',
    });
  },

  edit: (sketchId, relation) => {
    if (relation.kind !== 'path' || !relation.pathPoints || relation.pathPoints.length < 2) return;
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId);
    if (!sk) return;
    if (useSketchStore.getState().sketchId !== sketchId) {
      useSketchStore.getState().openSketch(sketchId);
    } else if (useSketchStore.getState().mode === 'draw') {
      useSketchStore.getState().cancel();
    }
    activateTool('patternPath', 'Draw');
    set({
      ...INITIAL_STATE,
      active: true,
      sketchId,
      editingPatternId: relation.id,
      pick: 'path',
      objectIds: [...relation.sourceIds],
      path: {
        points: relation.pathPoints.map((p) => [p[0], p[1]] as [number, number]),
        ...(relation.pathClosed ? { closed: true } : {}),
      },
      count: String(relation.count ?? 4),
      distance: String(relation.pathDistance ?? 0),
      spacingType: relation.pathSpacing ?? 'extent',
      directionType: relation.pathDirection ?? 'oneSide',
      orientation: relation.pathOrientation ?? 'pathDirection',
      startPoint: relation.pathStartPoint ?? 0,
      flip: Boolean(relation.flip),
    });
  },

  close: () => {
    if (!get().active) return;
    deactivateTool('patternPath');
    set({ ...INITIAL_STATE });
  },

  setPick: (pick) => {
    if (get().pick === pick) return;
    set({ pick, hoveredObjectId: null, hoveredPath: null });
  },

  toggleObject: (entityId) => {
    if (!entityId) return;
    const state = get();
    const exists = state.objectIds.includes(entityId);
    const objectIds = exists
      ? state.objectIds.filter((id) => id !== entityId)
      : [...state.objectIds, entityId];
    set({
      objectIds,
      ...(exists && state.hoveredObjectId === entityId ? { hoveredObjectId: null } : {}),
      error: null,
    });
  },

  toggleSolidEdge: (edge) => {
    const state = get();
    const exists = state.solidEdges.some(
      (item) => item.bodyId === edge.bodyId && item.edgeName === edge.edgeName,
    );
    set({
      solidEdges: exists
        ? state.solidEdges.filter(
            (item) => !(item.bodyId === edge.bodyId && item.edgeName === edge.edgeName),
          )
        : [...state.solidEdges, edge],
      error: null,
    });
  },

  setObjectIds: (entityIds, additive = false) => {
    const state = get();
    const seen = new Set<string>(additive ? state.objectIds : []);
    const next = additive ? [...state.objectIds] : [];
    for (const id of entityIds) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      next.push(id);
    }
    set({ objectIds: next, error: null });
  },

  clearObjects: () => set({ objectIds: [], solidEdges: [], pick: 'objects', error: null }),

  setHoveredObject: (hoveredObjectId) => {
    if (get().hoveredObjectId === hoveredObjectId) return;
    set({ hoveredObjectId });
  },

  setPath: (path) => {
    const state = get();
    const res = toggleOrMergePath2d(state.path, state.pathChunks, path);
    set({
      path: res.path,
      pathChunks: res.chunks,
      hoveredPath: null,
      distance: !res.path ? '0' : state.distance,
      error: null,
    });
  },

  clearPath: () => set({ path: null, pathChunks: [], hoveredPath: null, pick: 'path', distance: '0', error: null }),

  setTangentChain: (tangentChain) => {
    if (get().tangentChain === tangentChain) return;
    set({ tangentChain, hoveredPath: null });
  },

  setHoveredPath: (hoveredPath) => {
    if (get().hoveredPath === hoveredPath) return;
    set({ hoveredPath });
  },

  setCount: (count) => set({ count, error: null }),
  setDistance: (distance) => set({ distance, error: null }),
  setSpacingType: (spacingType) => set({ spacingType, error: null }),
  setDirectionType: (directionType) => set({ directionType, error: null }),
  setOrientation: (orientation) => set({ orientation, error: null }),
  setStartPoint: (value) => {
    const clamped = Number.isFinite(value) ? Math.max(0, Math.min(1, Math.round(value * 1000) / 1000)) : 0;
    if (Math.abs(get().startPoint - clamped) < 1e-6) return;
    set({ startPoint: clamped, error: null });
  },
  toggleFlip: () => set((s) => ({ flip: !s.flip, error: null })),
  clearHovers: () => {
    const s = get();
    if (s.hoveredObjectId || s.hoveredPath) set({ hoveredObjectId: null, hoveredPath: null });
  },

  commit: () => {
    const state = get();
    if (!state.active || !state.sketchId) return;
    if (state.objectIds.length === 0 && state.solidEdges.length === 0) {
      set({ error: 'Select at least one sketch curve to pattern.' });
      return;
    }
    if (!state.path || state.path.points.length < 2) {
      set({ error: 'Select a path (sketch curve or 3D edge).' });
      return;
    }
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, state.sketchId);
    if (!sk) return;
    const ctx = parameterContext(doc);
    const countNum = Math.max(1, Math.min(100, Math.round(Number(state.count) || 0)));
    if (countNum < 2) {
      set({ error: 'Pattern needs at least 2 instances.' });
      return;
    }
    let distMm = 0;
    try {
      distMm = userLengthMm(state.distance || '0', ctx);
    } catch {
      distMm = Number(state.distance) || 0;
    }
    if (!Number.isFinite(distMm) || Math.abs(distMm) < 1e-6) {
      set({ error: 'Drag the arrow or enter a distance greater than zero.' });
      return;
    }

    try {
      const entityIds = [...state.objectIds];
      const prepCommands: Array<{
        type: string;
        version: 1;
        params: Record<string, unknown>;
        meta?: { source: 'ui'; label: string };
      }> = [];
      for (const edge of state.solidEdges) {
        const res = buildProjectSolidEdgeCommand(
          doc,
          state.sketchId,
          edge.pts,
          { bodyId: edge.bodyId, edgeName: edge.edgeName },
          { construction: false, fixed: true, implicitHost: true },
        );
        if (!res) continue;
        if (res.command) prepCommands.push(res.command);
        if (!entityIds.includes(res.id)) entityIds.push(res.id);
      }
      if (entityIds.length === 0) {
        set({ error: 'Select at least one sketch curve to pattern.' });
        return;
      }
      const label = state.editingPatternId ? 'Edit Sketch Path Pattern' : 'Sketch Pattern Along Path';
      const patternCmd = {
        type: 'sketch.patternPath',
        version: 1 as const,
        params: {
          sketch: state.sketchId,
          entityIds,
          pathPoints: state.path.points,
          ...(state.path.closed ? { pathClosed: true } : {}),
          count: countNum,
          distance: distMm,
          spacingType: state.spacingType,
          directionType: state.directionType,
          orientation: state.orientation,
          startPoint: state.startPoint,
          flip: state.flip,
          ...(state.editingPatternId ? { patternId: state.editingPatternId } : {}),
        },
        meta: {
          source: 'ui' as const,
          label,
        },
      };
      if (prepCommands.length > 0) {
        useDocumentStore.getState().dispatchTransaction({
          label,
          commands: [...prepCommands, patternCmd],
        });
      } else {
        useDocumentStore.getState().dispatch(patternCmd);
      }
      deactivateTool('patternPath');
      set({ ...INITIAL_STATE });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },
}));

registerToolSession({
  id: 'patternPath',
  section: 'Draw',
  isActive: () => useSketchPatternPathStore.getState().active,
  close: () => useSketchPatternPathStore.getState().close(),
});
