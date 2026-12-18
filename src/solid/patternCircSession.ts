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
import './patternCirc';
import {
  patternCircFeatureRefs,
  type CircPatternType,
  type PatternAxisRef,
  type PatternFaceTarget,
  type PatternObjectType,
  type PatternOperation,
} from './patternCirc';
import { patternCircPreviewDocument } from './patternCircPreview';
import type {
  PatternFaceSelection,
  PatternHoveredEdge,
  PatternHoveredFace,
} from './patternRectSession';
import { evalPatternCount, stripAxisSignature } from './patternShared';

export type PatternCircPickStep = 'objects' | 'axis';

export interface PatternHoveredCylinderFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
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

interface PatternCircSession {
  active: boolean;
  editingId: string | null;
  type: PatternObjectType;
  pick: PatternCircPickStep;
  operation: PatternOperation;
  bodyIds: string[];
  faces: PatternFaceSelection[];
  axis: PatternAxisRef | null;
  count: string;
  patternType: CircPatternType;
  angle: string;
  flip: boolean;
  showOriginAxes: boolean;
  hoveredBodyId: string | null;
  hoveredFace: PatternHoveredFace | null;
  hoveredEdge: PatternHoveredEdge | null;
  hoveredCylinderFace: PatternHoveredCylinderFace | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setType: (type: PatternObjectType) => void;
  setPick: (pick: PatternCircPickStep) => void;
  setOperation: (operation: PatternOperation) => void;
  setAxis: (axis: PatternAxisRef | null) => void;
  setCount: (count: string) => void;
  setPatternType: (patternType: CircPatternType) => void;
  setAngle: (angle: string) => void;
  toggleFlip: () => void;
  toggleOriginAxes: () => void;
  setHoveredBody: (bodyId: string | null) => void;
  setHoveredFace: (face: PatternHoveredFace | null) => void;
  setHoveredEdge: (edge: PatternHoveredEdge | null) => void;
  setHoveredCylinderFace: (face: PatternHoveredCylinderFace | null) => void;
  setError: (error: string | null) => void;
  toggleBodyPick: (bodyId: string) => void;
  toggleFacePick: (face: PatternFaceSelection) => void;
  clearObjects: () => void;
  clearAxis: () => void;
  syncPreview: () => void;
  commit: () => void;
}

function defaultState() {
  return {
    active: false,
    editingId: null as string | null,
    type: 'bodies' as PatternObjectType,
    pick: 'objects' as PatternCircPickStep,
    operation: 'newBody' as PatternOperation,
    bodyIds: [] as string[],
    faces: [] as PatternFaceSelection[],
    axis: null as PatternAxisRef | null,
    count: '4',
    patternType: 'full' as CircPatternType,
    angle: '180',
    flip: false,
    showOriginAxes: false,
    hoveredBodyId: null as string | null,
    hoveredFace: null as PatternHoveredFace | null,
    hoveredEdge: null as PatternHoveredEdge | null,
    hoveredCylinderFace: null as PatternHoveredCylinderFace | null,
    error: null as string | null,
  };
}

export const usePatternCircStore = create<PatternCircSession>((set, get) => ({
  ...defaultState(),

  open: () => {
    if (get().editingId) {
      get().close();
    } else if (get().active) {
      return;
    }
    activateTool('patternCirc3d', 'Solid');
    set({
      ...defaultState(),
      active: true,
    });
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
  },

  edit: (feature) => {
    activateTool('patternCirc3d', 'Solid');
    const objectType: PatternObjectType = feature.params.type === 'faces' ? 'faces' : 'bodies';
    const operation: PatternOperation = feature.params.operation === 'join' ? 'join' : 'newBody';
    const bodyIds = objectType === 'bodies' ? stringIds(feature.params.bodies) : [];

    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      deactivateTool('patternCirc3d');
      set(defaultState());
      resumeFeatureTip();
      return;
    }

    const rawFaces =
      objectType === 'faces' && Array.isArray(feature.params.faces)
        ? (feature.params.faces as { body?: string; faceName?: string; at?: [number, number, number] }[])
        : [];
    const faceRefs = Array.isArray(feature.refs.faces) ? feature.refs.faces : [];
    const faces: PatternFaceSelection[] = [];
    rawFaces.forEach((item, idx) => {
      if (!item?.body || !Array.isArray(item.at) || item.at.length !== 3) return;
      const refEntry = faceRefs[idx];
      const signature = refEntry && refEntry.kind === 'topo' ? refEntry.signature : undefined;
      faces.push({
        bodyId: item.body,
        faceName: item.faceName ?? '',
        pickToken: matchPickToken(item.body, item.faceName ?? '', item.at),
        at: [item.at[0], item.at[1], item.at[2]],
        normal: [0, 0, 1],
        ...(signature ? { signature } : {}),
      });
    });

    const axis = (feature.params.axis as PatternAxisRef | undefined) ?? null;
    const pType: CircPatternType =
      feature.params.patternType === 'partial'
        ? 'partial'
        : feature.params.patternType === 'symmetric'
          ? 'symmetric'
          : 'full';

    const hasObjects = objectType === 'bodies' ? bodyIds.length > 0 : faces.length > 0;
    set({
      ...defaultState(),
      active: true,
      editingId: feature.id,
      type: objectType,
      pick: hasObjects && !axis ? 'axis' : 'objects',
      operation,
      bodyIds,
      faces,
      axis,
      count: exprString(feature.params.count, '4'),
      patternType: pType,
      angle: exprString(feature.params.angle, '180'),
      flip: feature.params.flip === true,
    });
    if (!(held && atTip)) get().syncPreview();
  },

  close: () => {
    const editingId = get().editingId;
    deactivateTool('patternCirc3d');
    if (editingId) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    set(defaultState());
  },

  setType: (type) => {
    if (get().type === type) return;
    set({
      type,
      pick: 'objects',
      operation: type === 'faces' ? 'join' : 'newBody',
      bodyIds: [],
      faces: [],
      hoveredBodyId: null,
      hoveredFace: null,
      hoveredEdge: null,
      hoveredCylinderFace: null,
      error: null,
    });
    get().syncPreview();
  },

  setPick: (pick) =>
    set({
      pick,
      hoveredBodyId: null,
      hoveredFace: null,
      hoveredEdge: null,
      hoveredCylinderFace: null,
      error: null,
    }),

  setOperation: (operation) => {
    if (get().operation === operation) return;
    set({ operation, error: null });
    get().syncPreview();
  },

  setAxis: (axis) => {
    set({
      axis,
      hoveredEdge: null,
      hoveredCylinderFace: null,
      hoveredFace: null,
      error: null,
    });
    get().syncPreview();
  },

  setCount: (count) => {
    set({ count, error: null });
    get().syncPreview();
  },

  setPatternType: (patternType) => {
    if (get().patternType === patternType) return;
    set({ patternType, error: null });
    get().syncPreview();
  },

  setAngle: (angle) => {
    set({ angle, error: null });
    get().syncPreview();
  },

  toggleFlip: () => {
    set((s) => ({ flip: !s.flip, error: null }));
    get().syncPreview();
  },

  toggleOriginAxes: () => set((s) => ({ showOriginAxes: !s.showOriginAxes })),

  setHoveredBody: (hoveredBodyId) => {
    if (get().hoveredBodyId === hoveredBodyId) return;
    set({ hoveredBodyId });
  },

  setHoveredFace: (hoveredFace) => {
    if (sameHoveredFace(get().hoveredFace, hoveredFace)) return;
    set({ hoveredFace });
  },

  setHoveredEdge: (hoveredEdge) => {
    const cur = get().hoveredEdge;
    if (cur?.bodyId === hoveredEdge?.bodyId && cur?.edgeName === hoveredEdge?.edgeName) return;
    set({ hoveredEdge });
  },

  setHoveredCylinderFace: (hoveredCylinderFace) => {
    const cur = get().hoveredCylinderFace;
    if (
      cur?.bodyId === hoveredCylinderFace?.bodyId &&
      cur?.faceName === hoveredCylinderFace?.faceName &&
      cur?.pickToken === hoveredCylinderFace?.pickToken
    ) {
      return;
    }
    set({ hoveredCylinderFace });
  },

  setError: (error) => set({ error }),

  toggleBodyPick: (bodyId) => {
    const { type, bodyIds } = get();
    if (type !== 'bodies') return;
    const next = bodyIds.includes(bodyId)
      ? bodyIds.filter((id) => id !== bodyId)
      : [...bodyIds, bodyId];
    set({ bodyIds: next, error: null });
    get().syncPreview();
  },

  toggleFacePick: (face) => {
    const { type, faces } = get();
    if (type !== 'faces') return;
    const exists = faces.some((f) => sameFacePick(f, face));
    const next = exists ? faces.filter((f) => !sameFacePick(f, face)) : [...faces, face];
    set({ faces: next, error: null });
    get().syncPreview();
  },

  clearObjects: () => {
    set({ bodyIds: [], faces: [], error: null });
    get().syncPreview();
  },

  clearAxis: () => {
    set({ axis: null, pick: 'axis', error: null });
    get().syncPreview();
  },

  syncPreview: () => {
    const s = get();
    // Bodies mode uses instant 60fps Three.js cloned preview in Viewport.tsx (0ms lag).
    // Faces mode runs B-Rep preview in the worker so bosses/holes appear live.
    if (!s.active || s.type !== 'faces' || s.faces.length === 0 || !s.axis) {
      if (!useKernelStore.getState().previewCommitHeld) {
        useKernelStore.getState().clearPreview();
      }
      return;
    }
    const doc = useDocumentStore.getState().document;
    useKernelStore.getState().regeneratePreview(
      patternCircPreviewDocument(doc, {
        type: 'faces',
        bodies: [],
        faces: toFaceTargets(s.faces),
        axis: s.axis,
        count: s.count.trim() || '2',
        patternType: s.patternType,
        angle: s.angle.trim() || '180',
        flip: s.flip,
        operation: s.operation,
      }),
    );
  },

  commit: () => {
    const state = get();
    const hasObjects = state.type === 'bodies' ? state.bodyIds.length > 0 : state.faces.length > 0;
    if (!hasObjects) {
      set({
        error:
          state.type === 'bodies'
            ? 'Select at least one body to pattern.'
            : 'Select at least one face to pattern.',
      });
      return;
    }
    if (!state.axis) {
      set({ error: 'Select an axis (circular edge, linear edge, cylinder, or X/Y/Z) to pattern around.' });
      return;
    }

    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    const count = evalPatternCount(state.count, ctx, 1);
    if (count < 2) {
      set({ error: 'Quantity must be at least 2.' });
      return;
    }

    const faceTargets = state.type === 'faces' ? toFaceTargets(state.faces) : [];
    const params = {
      type: state.type,
      bodies: state.type === 'bodies' ? state.bodyIds : [],
      faces: faceTargets.map((f) => ({ body: f.body, faceName: f.faceName, at: f.at })),
      axis: stripAxisSignature(state.axis),
      count: state.count.trim() || '4',
      patternType: state.patternType,
      angle: state.angle.trim() || '180',
      flip: state.flip,
      operation: state.operation,
    };
    const refs = patternCircFeatureRefs(
      state.type,
      state.type === 'bodies' ? state.bodyIds : [],
      faceTargets,
      state.axis,
    );

    const editingId = state.editingId;
    const existingOutputs = editingId
      ? doc.features.find((f) => f.id === editingId)?.outputs?.bodies ?? []
      : [];
    const sourceCount =
      state.type === 'bodies' ? state.bodyIds.length : new Set(faceTargets.map((f) => f.body)).size;
    const outputCount = state.operation === 'newBody' ? sourceCount * (count - 1) : 0;
    const outputBodies =
      outputCount > 0
        ? Array.from({ length: outputCount }, (_, idx) => existingOutputs[idx] || mintId('body_'))
        : [];

    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: {
            id: editingId,
            params,
            refs,
            outputs: { bodies: outputBodies },
          },
          meta: { source: 'ui' as const, label: 'Edit Circular Pattern' },
        }
      : {
          type: 'solid.patternCirc' as const,
          version: 1,
          params: {
            ...params,
            ...(outputBodies.length > 0 ? { outputBodies } : {}),
          },
          meta: { source: 'ui' as const, label: 'Circular Pattern' },
        };

    const snapshot = { ...state };
    runAcceptedCommand(
      cmd,
      () => {
        if (useKernelStore.getState().previewSolids?.length) {
          useKernelStore.getState().holdPreview();
        } else {
          useKernelStore.getState().clearPreview();
        }
        deactivateTool('patternCirc3d');
        set(defaultState());
        try {
          useDocumentStore.getState().dispatch(cmd);
          if (editingId) resumeFeatureTip();
        } catch (err) {
          useKernelStore.setState({ previewCommitHeld: false });
          activateTool('patternCirc3d', 'Solid');
          set({
            ...snapshot,
            active: true,
            hoveredBodyId: null,
            hoveredFace: null,
            hoveredEdge: null,
            hoveredCylinderFace: null,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
      (message) => set({ error: message }),
    );
  },
}));

registerToolSession({
  id: 'patternCirc3d',
  section: 'Solid',
  isActive: () => usePatternCircStore.getState().active || !!usePatternCircStore.getState().editingId,
  close: () => usePatternCircStore.getState().close(),
});
