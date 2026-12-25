import { create } from 'zustand';
import '../core/commands/coreCommands';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import { mintId } from '../core/document/edit';
import { FeatureNode, GeomSignature } from '../core/document/types';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import './mirror';
import type {
  MirrorDatumPlane,
  MirrorFaceTarget,
  MirrorOperation,
  MirrorPlaneRef,
  MirrorType,
} from './mirror';
import { mirrorFeatureRefs } from './mirror';
import { mirrorPreviewDocument } from './mirrorPreview';

export type MirrorPickStep = 'objects' | 'plane';

export interface MirrorFaceSelection {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  at: [number, number, number];
  normal: [number, number, number];
  signature?: GeomSignature;
}

export interface MirrorHoveredFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  at: [number, number, number];
}

export type MirrorPlaneSelection =
  | { kind: 'datum'; datum: MirrorDatumPlane }
  | {
      kind: 'face';
      body: string;
      faceName: string;
      pickToken?: string;
      at: [number, number, number];
      normal: [number, number, number];
      signature?: GeomSignature;
    }
  | { kind: 'construction'; planeId: string };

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

function sameFacePick(a: MirrorFaceSelection, b: MirrorFaceSelection): boolean {
  if (a.bodyId !== b.bodyId) return false;
  if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
  if (a.faceName && b.faceName && a.faceName !== b.faceName) return false;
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

function toPlaneRef(plane: MirrorPlaneSelection): MirrorPlaneRef {
  if (plane.kind === 'datum') return { kind: 'datum', datum: plane.datum };
  if (plane.kind === 'construction') return { kind: 'construction', planeId: plane.planeId };
  return {
    kind: 'face',
    body: plane.body,
    faceName: plane.faceName,
    at: plane.at,
    normal: plane.normal,
    ...(plane.signature ? { signature: plane.signature } : {}),
  };
}

function toFaceTargets(faces: MirrorFaceSelection[]): MirrorFaceTarget[] {
  return faces.map((f) => ({
    body: f.bodyId,
    faceName: f.faceName,
    at: f.at,
    ...(f.signature ? { signature: f.signature } : {}),
  }));
}

interface MirrorSession {
  active: boolean;
  editingId: string | null;
  type: MirrorType;
  pick: MirrorPickStep;
  operation: MirrorOperation;
  halfMode: boolean;
  halfSide: 1 | -1;
  bodyIds: string[];
  faces: MirrorFaceSelection[];
  featureIds: string[];
  plane: MirrorPlaneSelection | null;
  hoveredBodyId: string | null;
  hoveredFace: MirrorHoveredFace | null;
  hoveredFeatureId: string | null;
  hoveredConstructionId: string | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setType: (type: MirrorType) => void;
  setPick: (pick: MirrorPickStep) => void;
  setOperation: (operation: MirrorOperation) => void;
  setHalfMode: (halfMode: boolean) => void;
  flipHalfSide: () => void;
  setHoveredBody: (bodyId: string | null) => void;
  setHoveredFace: (face: MirrorHoveredFace | null) => void;
  setHoveredFeature: (featureId: string | null) => void;
  setHoveredConstructionId: (id: string | null) => void;
  setError: (error: string | null) => void;
  toggleBodyPick: (bodyId: string) => void;
  toggleFacePick: (face: MirrorFaceSelection) => void;
  toggleFeaturePick: (featureId: string) => void;
  setPlane: (plane: MirrorPlaneSelection | null) => void;
  clearObjects: () => void;
  clearPlane: () => void;
  syncPreview: () => void;
  commit: () => void;
}

export function isEligibleMirrorFeature(
  feature: FeatureNode,
  index: number,
  rollbackIndex: number | null,
  editingId: string | null,
): boolean {
  if (rollbackIndex !== null && index >= rollbackIndex) return false;
  if (feature.suppressed) return false;
  if (editingId && feature.id === editingId) return false;
  if (feature.type === 'sketch' || feature.type.startsWith('sketch.')) return false;
  if (feature.type.startsWith('construction.')) return false;
  return true;
}

export function mirrorFeatureIdForFace(
  faceName: string | undefined,
  features: FeatureNode[],
  rollbackIndex: number | null,
  editingId: string | null,
): string | null {
  if (!faceName || !faceName.includes('/')) return null;
  const ownerId = faceName.split('/')[0];
  if (!ownerId) return null;
  const idx = features.findIndex((f) => f.id === ownerId);
  if (idx < 0) return null;
  return isEligibleMirrorFeature(features[idx], idx, rollbackIndex, editingId) ? ownerId : null;
}

function defaultState() {
  return {
    active: false,
    editingId: null as string | null,
    type: 'bodies' as MirrorType,
    pick: 'objects' as MirrorPickStep,
    operation: 'join' as MirrorOperation,
    halfMode: false,
    halfSide: 1 as 1 | -1,
    bodyIds: [] as string[],
    faces: [] as MirrorFaceSelection[],
    featureIds: [] as string[],
    plane: null as MirrorPlaneSelection | null,
    hoveredBodyId: null as string | null,
    hoveredFace: null as MirrorHoveredFace | null,
    hoveredFeatureId: null as string | null,
    hoveredConstructionId: null as string | null,
    error: null as string | null,
  };
}

function sameHoveredFace(a: MirrorHoveredFace | null, b: MirrorHoveredFace | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.bodyId !== b.bodyId) return false;
  if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
  if (a.faceName !== b.faceName) return false;
  return Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) < 1e-3;
}

export const useMirrorStore = create<MirrorSession>((set, get) => ({
  ...defaultState(),

  open: () => {
    if (get().editingId) {
      get().close();
    } else if (get().active) {
      return;
    }
    activateTool('mirror3d', 'Solid');
    set({
      ...defaultState(),
      active: true,
    });
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
  },

  edit: (feature) => {
    activateTool('mirror3d', 'Solid');
    const mirrorType: MirrorType =
      feature.params.type === 'features'
        ? 'features'
        : feature.params.type === 'faces'
          ? 'faces'
          : 'bodies';
    const operation: MirrorOperation = feature.params.operation === 'newBody' ? 'newBody' : 'join';
    const halfMode = mirrorType === 'bodies' && feature.params.halfMode === true;
    const halfSide: 1 | -1 = feature.params.halfSide === -1 ? -1 : 1;
    const bodyIds = mirrorType === 'bodies' ? stringIds(feature.params.bodies) : [];
    const featureIds = mirrorType === 'features' ? stringIds(feature.params.features) : [];

    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      deactivateTool('mirror3d');
      set(defaultState());
      resumeFeatureTip();
      return;
    }

    const rawFaces =
      mirrorType === 'faces' && Array.isArray(feature.params.faces)
        ? (feature.params.faces as { body?: string; faceName?: string; at?: [number, number, number] }[])
        : [];
    const faceRefs = Array.isArray(feature.refs.faces) ? feature.refs.faces : [];
    const faces: MirrorFaceSelection[] = [];
    rawFaces.forEach((item, idx) => {
      if (!item?.body || !Array.isArray(item.at) || item.at.length !== 3) return;
      const refEntry = faceRefs[idx];
      const signature =
        refEntry && refEntry.kind === 'topo' ? refEntry.signature : undefined;
      faces.push({
        bodyId: item.body,
        faceName: item.faceName ?? '',
        pickToken: matchPickToken(item.body, item.faceName ?? '', item.at),
        at: [item.at[0], item.at[1], item.at[2]],
        normal: [0, 0, 1],
        ...(signature ? { signature } : {}),
      });
    });

    let plane: MirrorPlaneSelection | null = null;
    const rawPlane = feature.params.plane as MirrorPlaneRef | undefined;
    const planeRef =
      feature.refs.plane && !Array.isArray(feature.refs.plane) && feature.refs.plane.kind === 'topo'
        ? feature.refs.plane
        : undefined;
    if (rawPlane && typeof rawPlane === 'object') {
      if (rawPlane.kind === 'datum') {
        plane = { kind: 'datum', datum: rawPlane.datum };
      } else if (rawPlane.kind === 'construction') {
        plane = { kind: 'construction', planeId: rawPlane.planeId };
      } else if (rawPlane.kind === 'face') {
        plane = {
          kind: 'face',
          body: rawPlane.body,
          faceName: rawPlane.faceName ?? '',
          pickToken: matchPickToken(rawPlane.body, rawPlane.faceName ?? '', rawPlane.at),
          at: [rawPlane.at[0], rawPlane.at[1], rawPlane.at[2]],
          normal: rawPlane.normal ?? [0, 0, 1],
          ...(planeRef ? { signature: planeRef.signature } : {}),
        };
      }
    }

    const hasObjects =
      mirrorType === 'bodies'
        ? bodyIds.length > 0
        : mirrorType === 'features'
          ? featureIds.length > 0
          : faces.length > 0;
    set({
      active: true,
      editingId: feature.id,
      type: mirrorType,
      pick: hasObjects && !plane ? 'plane' : 'objects',
      operation,
      halfMode,
      halfSide,
      bodyIds,
      faces,
      featureIds,
      plane,
      hoveredBodyId: null,
      hoveredFace: null,
      error: null,
    });
    if (!(held && atTip)) get().syncPreview();
  },

  close: () => {
    const editingId = get().editingId;
    deactivateTool('mirror3d');
    if (editingId) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    set(defaultState());
  },

  setType: (type) => {
    if (get().type === type) return;
    set({
      type,
      pick: 'objects',
      bodyIds: [],
      faces: [],
      featureIds: [],
      hoveredBodyId: null,
      hoveredFace: null,
      hoveredFeatureId: null,
      hoveredConstructionId: null,
      error: null,
    });
    get().syncPreview();
  },

  setPick: (pick) =>
    set({
      pick,
      hoveredBodyId: null,
      hoveredFace: null,
      hoveredFeatureId: null,
      hoveredConstructionId: null,
      error: null,
    }),

  setOperation: (operation) => {
    if (get().operation === operation) return;
    set({ operation, error: null });
    get().syncPreview();
  },

  setHalfMode: (halfMode) => {
    if (get().halfMode === halfMode) return;
    set({ halfMode, error: null });
    get().syncPreview();
  },

  flipHalfSide: () => {
    set((state) => ({ halfSide: state.halfSide === 1 ? -1 : 1, error: null }));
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

  setHoveredFeature: (hoveredFeatureId) => {
    if (get().hoveredFeatureId === hoveredFeatureId) return;
    set({ hoveredFeatureId });
  },

  setHoveredConstructionId: (hoveredConstructionId) => {
    if (get().hoveredConstructionId === hoveredConstructionId) return;
    set({ hoveredConstructionId });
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

  toggleFeaturePick: (featureId) => {
    const { type, featureIds } = get();
    if (type !== 'features') return;
    const next = featureIds.includes(featureId)
      ? featureIds.filter((id) => id !== featureId)
      : [...featureIds, featureId];
    set({ featureIds: next, error: null });
    get().syncPreview();
  },

  setPlane: (plane) => {
    set({ plane, error: null });
    get().syncPreview();
  },

  clearObjects: () => {
    set({ bodyIds: [], faces: [], featureIds: [], error: null });
    get().syncPreview();
  },

  clearPlane: () => {
    set({ plane: null, error: null });
    get().syncPreview();
  },

  syncPreview: () => {
    const { active, type, bodyIds, faces, featureIds, plane, operation, halfMode, halfSide } = get();
    const hasObjects =
      type === 'bodies'
        ? bodyIds.length > 0
        : type === 'features'
          ? featureIds.length > 0
          : faces.length > 0;
    if (!active || !hasObjects || !plane) {
      if (!useKernelStore.getState().previewCommitHeld) {
        useKernelStore.getState().clearPreview();
      }
      return;
    }
    const doc = useDocumentStore.getState().document;
    useKernelStore.getState().regeneratePreview(
      mirrorPreviewDocument(doc, {
        type,
        bodies: type === 'bodies' ? bodyIds : [],
        faces: type === 'faces' ? toFaceTargets(faces) : [],
        features: type === 'features' ? featureIds : [],
        plane: toPlaneRef(plane),
        operation,
        halfMode: type === 'bodies' && halfMode,
        halfSide,
      }),
    );
  },

  commit: () => {
    const state = get();
    const hasObjects =
      state.type === 'bodies'
        ? state.bodyIds.length > 0
        : state.type === 'features'
          ? state.featureIds.length > 0
          : state.faces.length > 0;
    if (!hasObjects) {
      set({
        error:
          state.type === 'bodies'
            ? 'Select at least one body to mirror.'
            : state.type === 'features'
              ? 'Select at least one feature to mirror.'
              : 'Select at least one face to mirror.',
      });
      return;
    }
    if (!state.plane) {
      set({ error: 'Select a planar face as the mirror plane.' });
      return;
    }

    const { type, bodyIds, faces, featureIds, plane, operation, halfMode, halfSide, editingId } = state;

    const faceTargets = type === 'faces' ? toFaceTargets(faces) : [];
    const planeRef = toPlaneRef(plane);
    const storedPlane: MirrorPlaneRef =
      planeRef.kind === 'face'
        ? {
            kind: 'face',
            body: planeRef.body,
            faceName: planeRef.faceName,
            at: planeRef.at,
            ...(planeRef.normal ? { normal: planeRef.normal } : {}),
          }
        : planeRef;

    const params = {
      type,
      bodies: type === 'bodies' ? bodyIds : [],
      faces: faceTargets.map((f) => ({ body: f.body, faceName: f.faceName, at: f.at })),
      ...(type === 'features' ? { features: featureIds } : {}),
      plane: storedPlane,
      operation,
      ...(type === 'bodies' && halfMode ? { halfMode: true, halfSide } : {}),
    };
    const refs = mirrorFeatureRefs(
      type,
      type === 'bodies' ? bodyIds : [],
      faceTargets,
      planeRef,
      type === 'features' ? featureIds : [],
    );

    const existingOutputs = editingId
      ? useDocumentStore.getState().document.features.find((f) => f.id === editingId)?.outputs?.bodies ?? []
      : [];
    const outputCount =
      operation === 'newBody'
        ? type === 'bodies'
          ? bodyIds.length
          : type === 'features'
            ? Math.max(1, featureIds.length)
            : new Set(faceTargets.map((f) => f.body)).size
        : 0;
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
          meta: { source: 'ui' as const, label: 'Edit Mirror' },
        }
      : {
          type: 'solid.mirror' as const,
          version: 1,
          params: {
            ...params,
            ...(outputBodies.length > 0 ? { outputBodies } : {}),
          },
          meta: { source: 'ui' as const, label: 'Mirror' },
        };

    runAcceptedCommand(cmd, () => {
      if (useKernelStore.getState().previewSolids?.length) {
        useKernelStore.getState().holdPreview();
      } else {
        useKernelStore.getState().clearPreview();
      }
      deactivateTool('mirror3d');
      set(defaultState());
      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        activateTool('mirror3d', 'Solid');
        set({
          active: true,
          editingId,
          type,
          pick: state.pick,
          operation,
          halfMode,
          halfSide,
          bodyIds,
          faces,
          featureIds,
          plane,
          hoveredBodyId: null,
          hoveredFace: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'mirror3d',
  section: 'Solid',
  isActive: () => useMirrorStore.getState().active || !!useMirrorStore.getState().editingId,
  close: () => useMirrorStore.getState().close(),
});
