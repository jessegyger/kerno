import { create } from 'zustand';
import '../core/commands/coreCommands';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import type { FeatureNode } from '../core/document/types';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import './splitBody';
import { splitToolRefs, type SplitBodyToolRef } from './splitBody';
import { splitBodyPreviewDocument } from './splitBodyPreview';

export type SplitBodyPickStep = 'bodies' | 'tool';

export interface SplitHoveredFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  origin: [number, number, number];
  normal: [number, number, number];
}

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

function cloneTool(tool: unknown): SplitBodyToolRef | null {
  if (!tool || typeof tool !== 'object') return null;
  const t = tool as Partial<SplitBodyToolRef>;
  if (t.kind === 'datum' && typeof t.id === 'string' && t.id) {
    return { kind: 'datum', id: t.id };
  }
  if (
    t.kind === 'face' &&
    typeof t.body === 'string' &&
    Array.isArray(t.origin) &&
    t.origin.length === 3 &&
    Array.isArray(t.normal) &&
    t.normal.length === 3
  ) {
    return {
      kind: 'face',
      body: t.body,
      faceName: typeof t.faceName === 'string' ? t.faceName : '',
      origin: [Number(t.origin[0]), Number(t.origin[1]), Number(t.origin[2])],
      normal: [Number(t.normal[0]), Number(t.normal[1]), Number(t.normal[2])],
      ...(t.faceRef ? { faceRef: structuredClone(t.faceRef) } : {}),
    };
  }
  if (
    t.kind === 'sketchCurve' &&
    typeof t.sketchId === 'string' &&
    Array.isArray(t.lineIds) &&
    t.lineIds.length > 0 &&
    (t.plane === 'xy' || t.plane === 'xz' || t.plane === 'yz')
  ) {
    return {
      kind: 'sketchCurve',
      sketchId: t.sketchId,
      lineIds: stringIds(t.lineIds),
      plane: t.plane,
      ...(t.placement ? { placement: structuredClone(t.placement) } : {}),
    };
  }
  if (t.kind === 'constructionPlane' && typeof t.id === 'string' && t.id) {
    return {
      kind: 'constructionPlane',
      id: t.id,
      ...(Array.isArray(t.origin) && t.origin.length === 3
        ? { origin: [Number(t.origin[0]), Number(t.origin[1]), Number(t.origin[2])] as [number, number, number] }
        : {}),
      ...(Array.isArray(t.normal) && t.normal.length === 3
        ? { normal: [Number(t.normal[0]), Number(t.normal[1]), Number(t.normal[2])] as [number, number, number] }
        : {}),
    };
  }
  return null;
}

interface SplitBodySession {
  active: boolean;
  editingId: string | null;
  pick: SplitBodyPickStep;
  targetBodies: string[];
  tool: SplitBodyToolRef | null;
  extendTool: boolean;
  hoveredBodyId: string | null;
  hoveredDatum: PlaneId | null;
  hoveredFace: SplitHoveredFace | null;
  hoveredSketchCurve: { sketchId: string; lineId: string } | null;
  hoveredConstructionId: string | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setPick: (pick: SplitBodyPickStep) => void;
  toggleBodyPick: (bodyId: string) => void;
  clearTargets: () => void;
  setTool: (tool: SplitBodyToolRef) => void;
  toggleSketchCurvePick: (
    sketchId: string,
    lineId: string,
    plane: PlaneId,
    placement: SketchPlacement | null | undefined,
    additive: boolean,
  ) => void;
  clearTool: () => void;
  setExtendTool: (extendTool: boolean) => void;
  setHoveredBody: (bodyId: string | null) => void;
  setHoveredDatum: (plane: PlaneId | null) => void;
  setHoveredFace: (face: SplitHoveredFace | null) => void;
  setHoveredSketchCurve: (curve: { sketchId: string; lineId: string } | null) => void;
  setHoveredConstructionId: (id: string | null) => void;
  setError: (error: string | null) => void;
  syncPreview: () => void;
  commit: () => void;
}

function resetFields() {
  return {
    active: false,
    editingId: null,
    pick: 'bodies' as SplitBodyPickStep,
    targetBodies: [] as string[],
    tool: null as SplitBodyToolRef | null,
    extendTool: true,
    hoveredBodyId: null,
    hoveredDatum: null,
    hoveredFace: null,
    hoveredSketchCurve: null,
    hoveredConstructionId: null,
    error: null,
  };
}

export const useSplitBodyStore = create<SplitBodySession>((set, get) => ({
  ...resetFields(),

  open: () => {
    if (get().editingId) {
      get().close();
    } else if (get().active) {
      return;
    }
    activateTool('splitBody', 'Solid');
    set({
      ...resetFields(),
      active: true,
    });
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
  },

  edit: (feature) => {
    activateTool('splitBody', 'Solid');
    const targetBodies = stringIds(feature.params.targetBodies);
    const tool = cloneTool(feature.params.tool);
    const extendTool = feature.params.extendTool !== false;

    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      deactivateTool('splitBody');
      set(resetFields());
      resumeFeatureTip();
      return;
    }

    set({
      ...resetFields(),
      active: true,
      editingId: feature.id,
      pick: targetBodies.length > 0 ? 'tool' : 'bodies',
      targetBodies,
      tool,
      extendTool,
    });
    if (!(held && atTip)) get().syncPreview();
  },

  close: () => {
    const editingId = get().editingId;
    deactivateTool('splitBody');
    if (editingId) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    set(resetFields());
  },

  setPick: (pick) =>
    set({
      pick,
      hoveredBodyId: null,
      hoveredDatum: null,
      hoveredFace: null,
      hoveredSketchCurve: null,
      hoveredConstructionId: null,
      error: null,
    }),

  toggleBodyPick: (bodyId) => {
    const { targetBodies } = get();
    if (targetBodies.includes(bodyId)) {
      set({ targetBodies: targetBodies.filter((id) => id !== bodyId), error: null });
    } else {
      set({ targetBodies: [...targetBodies, bodyId], error: null });
    }
    get().syncPreview();
  },

  clearTargets: () => {
    set({ targetBodies: [], error: null });
    get().syncPreview();
  },

  setTool: (tool) => {
    set({ tool, error: null });
    get().syncPreview();
  },

  toggleSketchCurvePick: (sketchId, lineId, plane, placement, additive) => {
    const current = get().tool;
    if (additive && current?.kind === 'sketchCurve' && current.sketchId === sketchId) {
      const exists = current.lineIds.includes(lineId);
      const nextIds = exists
        ? current.lineIds.filter((id) => id !== lineId)
        : [...current.lineIds, lineId];
      if (nextIds.length === 0) {
        set({ tool: null, error: null });
      } else {
        set({
          tool: {
            kind: 'sketchCurve',
            sketchId,
            lineIds: nextIds,
            plane,
            ...(placement ? { placement } : {}),
          },
          error: null,
        });
      }
    } else {
      set({
        tool: {
          kind: 'sketchCurve',
          sketchId,
          lineIds: [lineId],
          plane,
          ...(placement ? { placement } : {}),
        },
        error: null,
      });
    }
    get().syncPreview();
  },

  clearTool: () => {
    set({ tool: null, error: null });
    get().syncPreview();
  },

  setExtendTool: (extendTool) => {
    if (get().extendTool === extendTool) return;
    set({ extendTool, error: null });
    get().syncPreview();
  },

  setHoveredBody: (hoveredBodyId) => {
    if (get().hoveredBodyId === hoveredBodyId) return;
    set({ hoveredBodyId });
  },

  setHoveredDatum: (hoveredDatum) => {
    if (get().hoveredDatum === hoveredDatum) return;
    set({ hoveredDatum });
  },

  setHoveredFace: (hoveredFace) => {
    const prev = get().hoveredFace;
    if (
      prev?.bodyId === hoveredFace?.bodyId &&
      prev?.faceName === hoveredFace?.faceName &&
      prev?.pickToken === hoveredFace?.pickToken
    ) {
      return;
    }
    set({ hoveredFace });
  },

  setHoveredSketchCurve: (hoveredSketchCurve) => {
    const prev = get().hoveredSketchCurve;
    if (
      prev?.sketchId === hoveredSketchCurve?.sketchId &&
      prev?.lineId === hoveredSketchCurve?.lineId
    ) {
      return;
    }
    set({ hoveredSketchCurve });
  },

  setHoveredConstructionId: (hoveredConstructionId) => {
    if (get().hoveredConstructionId === hoveredConstructionId) return;
    set({ hoveredConstructionId });
  },

  setError: (error) => set({ error }),

  syncPreview: () => {
    const { active, targetBodies, tool, extendTool } = get();
    if (!active || targetBodies.length === 0 || !tool) {
      if (!useKernelStore.getState().previewCommitHeld) {
        useKernelStore.getState().clearPreview();
      }
      return;
    }
    const doc = useDocumentStore.getState().document;
    useKernelStore.getState().regeneratePreview(
      splitBodyPreviewDocument(doc, { targetBodies, tool, extendTool }),
    );
  },

  commit: () => {
    const state = get();
    if (state.targetBodies.length === 0) {
      set({ error: 'Select at least one body to split.' });
      return;
    }
    if (!state.tool) {
      set({ error: 'Select a planar face on a body as the splitting plane.' });
      return;
    }
    const previewError = useKernelStore.getState().previewError;
    if (previewError) {
      set({ error: previewError });
      return;
    }

    const { targetBodies, tool, extendTool, editingId } = state;
    const params = {
      targetBodies,
      tool,
      extendTool,
    };
    const refs = {
      targetBodies: targetBodies.map((id) => ({ kind: 'body' as const, id })),
      tool: splitToolRefs(tool),
    };
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: { id: editingId, params, refs },
          meta: { source: 'ui' as const, label: 'Edit Split Body' },
        }
      : {
          type: 'solid.splitBody' as const,
          version: 1,
          params,
          meta: { source: 'ui' as const, label: 'Split Body' },
        };

    runAcceptedCommand(cmd, () => {
      if (useKernelStore.getState().previewSolids?.length) {
        useKernelStore.getState().holdPreview();
      } else {
        useKernelStore.getState().clearPreview();
      }

      deactivateTool('splitBody');
      set(resetFields());

      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        activateTool('splitBody', 'Solid');
        set({
          ...resetFields(),
          active: true,
          editingId,
          pick: state.pick,
          targetBodies,
          tool,
          extendTool,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'splitBody',
  section: 'Solid',
  isActive: () =>
    useSplitBodyStore.getState().active || !!useSplitBodyStore.getState().editingId,
  close: () => useSplitBodyStore.getState().close(),
});
