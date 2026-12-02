import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import {
  type ExpressionInput,
  angleDeg,
  asExprString,
  parameterContext,
  toExpression,
} from '../core/expressions/parameters';
import { FeatureNode, type Ref } from '../core/document/types';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import { useSelectionStore, type PickedFace } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { lastSolidBodyId } from './extrude';
import './draft';
import type {
  DraftAngleMode,
  DraftDirectionMode,
  DraftPartingLineType,
  DraftPlaneSource,
  DraftTopoRef,
  DraftType,
} from './draft';
import { draftPreviewDocument } from './draftPreview';

type Vec3 = [number, number, number];

export type DraftPickStep = 'pull' | 'partingTool' | 'faces' | 'fixedEdges';

export interface DraftPickedPlane {
  source: DraftPlaneSource;
  label: string;
  origin: Vec3;
  normal: Vec3;
  faceRef?: DraftTopoRef | null;
}

export interface DraftPickedFace {
  bodyId: string;
  faceName: string;
  origin: Vec3;
  normal: Vec3;
  ref: DraftTopoRef;
}

export interface DraftPickedEdge {
  bodyId: string;
  edgeName: string;
  ref: DraftTopoRef;
}

export interface DraftAnchor {
  origin: Vec3;
  direction: Vec3;
  pullDirection: Vec3;
  angleDeg: number;
}

interface DraftSession {
  active: boolean;
  editingId: string | null;
  draftType: DraftType;
  pickStep: DraftPickStep;
  bodyId: string | null;
  pullPlane: DraftPickedPlane | null;
  partingTool: DraftPickedPlane | null;
  faces: DraftPickedFace[];
  fixedEdges: DraftPickedEdge[];
  tangentChain: boolean;
  flipPullDirection: boolean;
  angleMode: DraftAngleMode;
  direction: DraftDirectionMode;
  partingLineType: DraftPartingLineType;
  angle: string;
  angle2: string;
  angleTyped: boolean;
  angle2Typed: boolean;
  anchor: DraftAnchor | null;
  hoveredFace: string | null;
  hoveredEdge: { body: string; name: string } | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setDraftType: (draftType: DraftType) => void;
  setPickStep: (step: DraftPickStep) => void;
  setPullPlane: (plane: DraftPickedPlane | null) => void;
  setPartingTool: (plane: DraftPickedPlane | null) => void;
  toggleFace: (face: PickedFace) => void;
  clearFaces: () => void;
  toggleFixedEdge: (edge: DraftPickedEdge) => void;
  clearFixedEdges: () => void;
  setTangentChain: (enabled: boolean) => void;
  toggleFlipPullDirection: () => void;
  setAngleMode: (mode: DraftAngleMode) => void;
  setDirection: (dir: DraftDirectionMode) => void;
  setPartingLineType: (kind: DraftPartingLineType) => void;
  setAngle: (angle: string, source?: 'drag' | 'type') => void;
  setAngle2: (angle2: string, source?: 'drag' | 'type') => void;
  armAngle: () => void;
  armAngle2: () => void;
  setHoveredFace: (faceKey: string | null) => void;
  setHoveredEdge: (edge: { body: string; name: string } | null) => void;
  commit: () => void;
  syncPreview: () => void;
}

function angleText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '0 deg';
  if (/[a-z]/i.test(trimmed)) return trimmed;
  return `${trimmed} deg`;
}

function unitOr(v: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-8) return fallback;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function soleBodyId(): string | null {
  const solids = useKernelStore.getState().solids.filter((solid) => solid.bodyId);
  if (solids.length > 1) return null;
  if (solids.length === 1) return solids[0].bodyId;
  return lastSolidBodyId(useDocumentStore.getState().document);
}

function faceFromPicked(face: PickedFace): DraftPickedFace {
  return {
    bodyId: face.bodyId,
    faceName: face.faceName,
    origin: [face.origin[0], face.origin[1], face.origin[2]],
    normal: [face.normal[0], face.normal[1], face.normal[2]],
    ref: face.ref ?? topoFaceRef(face.bodyId, face.faceName, signatureFromOrigin(face.origin)),
  };
}

function faceFromRef(ref: TopoRef): DraftPickedFace {
  const frame = ref.signature.frame;
  let normal: Vec3 = [0, 0, 1];
  if (frame.length >= 6) {
    normal = unitOr([frame[3], frame[4], frame[5]], [0, 0, 1]);
  }
  return {
    bodyId: ref.body,
    faceName: ref.name,
    origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
    normal,
    ref,
  };
}

function planeFromStored(
  source: DraftPlaneSource | undefined,
  faceRef: Ref | Ref[] | undefined,
): DraftPickedPlane | null {
  if (!source) return null;
  const doc = useDocumentStore.getState().document;
  if (source.kind === 'datum') {
    const datum = doc.datums[source.id];
    if (!datum || datum.kind !== 'plane') return null;
    return {
      source,
      label: datum.name || source.id,
      origin: [datum.origin[0], datum.origin[1], datum.origin[2]],
      normal: unitOr([datum.direction[0], datum.direction[1], datum.direction[2]], [0, 0, 1]),
    };
  }
  if (source.kind === 'plane') {
    return {
      source,
      label: 'Plane',
      origin: [source.origin[0], source.origin[1], source.origin[2]],
      normal: unitOr([source.normal[0], source.normal[1], source.normal[2]], [0, 0, 1]),
    };
  }
  const single = Array.isArray(faceRef) ? faceRef[0] : faceRef;
  if (single && single.kind === 'topo') {
    const frame = single.signature.frame;
    const normal: Vec3 = frame.length >= 6 ? unitOr([frame[3], frame[4], frame[5]], [0, 0, 1]) : [0, 0, 1];
    return {
      source,
      label: 'Face',
      origin: [single.signature.centroid[0], single.signature.centroid[1], single.signature.centroid[2]],
      normal,
      faceRef: single,
    };
  }
  return {
    source,
    label: 'Face',
    origin: [0, 0, 0],
    normal: [0, 0, 1],
  };
}

function computeAnchor(state: {
  active: boolean;
  pullPlane: DraftPickedPlane | null;
  faces: DraftPickedFace[];
  flipPullDirection: boolean;
  angle: string;
}): DraftAnchor | null {
  if (!state.active || !state.pullPlane || state.faces.length === 0) return null;
  const basePull = unitOr(state.pullPlane.normal, [0, 0, 1]);
  const pullDirection: Vec3 = state.flipPullDirection
    ? [-basePull[0], -basePull[1], -basePull[2]]
    : basePull;
  const lead = state.faces[0];
  // Drag direction lies perpendicular to the pull axis along the face's outward normal (inward/outward taper).
  const fn = unitOr(lead.normal, [1, 0, 0]);
  const dot = fn[0] * pullDirection[0] + fn[1] * pullDirection[1] + fn[2] * pullDirection[2];
  const radial: Vec3 = unitOr(
    [fn[0] - pullDirection[0] * dot, fn[1] - pullDirection[1] * dot, fn[2] - pullDirection[2] * dot],
    [1, 0, 0],
  );
  // Positive draft angle moves the face inward (opposite outward normal).
  const dragDir: Vec3 = [-radial[0], -radial[1], -radial[2]];
  let deg = 0;
  try {
    deg = angleDeg(angleText(state.angle), parameterContext(useDocumentStore.getState().document));
  } catch {
    deg = 0;
  }
  return {
    origin: [lead.origin[0], lead.origin[1], lead.origin[2]],
    direction: dragDir,
    pullDirection,
    angleDeg: deg,
  };
}

let previewTimer: ReturnType<typeof setTimeout> | null = null;

export const useDraftStore = create<DraftSession>((set, get) => ({
  active: false,
  editingId: null,
  draftType: 'fixedPlane',
  pickStep: 'pull',
  bodyId: null,
  pullPlane: null,
  partingTool: null,
  faces: [],
  fixedEdges: [],
  tangentChain: true,
  flipPullDirection: false,
  angleMode: 'relative',
  direction: 'oneSide',
  partingLineType: 'move',
  angle: '5',
  angle2: '5',
  angleTyped: false,
  angle2Typed: false,
  anchor: null,
  hoveredFace: null,
  hoveredEdge: null,
  error: null,

  open: () => {
    if (get().editingId) get().close();
    else if (get().active) return;
    activateTool('draft', 'Solid');
    const bodyId = soleBodyId();
    const next = {
      active: true,
      editingId: null as string | null,
      draftType: 'fixedPlane' as DraftType,
      pickStep: 'pull' as DraftPickStep,
      bodyId,
      pullPlane: null as DraftPickedPlane | null,
      partingTool: null as DraftPickedPlane | null,
      faces: [] as DraftPickedFace[],
      fixedEdges: [] as DraftPickedEdge[],
      tangentChain: true,
      flipPullDirection: false,
      angleMode: 'relative' as DraftAngleMode,
      direction: 'oneSide' as DraftDirectionMode,
      partingLineType: 'move' as DraftPartingLineType,
      angle: '5',
      angle2: '5',
      angleTyped: false,
      angle2Typed: false,
      hoveredFace: null as string | null,
      hoveredEdge: null as { body: string; name: string } | null,
      error: null as string | null,
    };
    set({ ...next, anchor: computeAnchor(next) });
    useKernelStore.getState().clearPreview();
  },

  edit: (feature) => {
    if (feature.type !== 'solid.draft') return;
    if (get().active) get().close();
    activateTool('draft', 'Solid');
    rollBeforeFeature(feature.id);

    const draftType: DraftType = feature.params.draftType === 'partingLine' ? 'partingLine' : 'fixedPlane';
    const angleMode: DraftAngleMode = feature.params.angleMode === 'absolute' ? 'absolute' : 'relative';
    const direction: DraftDirectionMode =
      feature.params.direction === 'twoSides'
        ? 'twoSides'
        : feature.params.direction === 'symmetric'
          ? 'symmetric'
          : 'oneSide';
    const partingLineType: DraftPartingLineType = feature.params.partingLineType === 'fixed' ? 'fixed' : 'move';
    const bodyId = typeof feature.params.body === 'string' ? feature.params.body : soleBodyId();
    const pullPlane = planeFromStored(feature.params.pullPlane as DraftPlaneSource | undefined, feature.refs.pullFace);
    const partingTool = planeFromStored(
      feature.params.partingTool as DraftPlaneSource | undefined,
      feature.refs.partingFace,
    );
    const rawFaces = feature.refs.faces;
    const faceList = Array.isArray(rawFaces) ? rawFaces : rawFaces ? [rawFaces] : [];
    const faces = faceList.filter((r): r is TopoRef => !!r && r.kind === 'topo').map(faceFromRef);

    const rawEdges = feature.refs.fixedEdges;
    const edgeList = Array.isArray(rawEdges) ? rawEdges : rawEdges ? [rawEdges] : [];
    const fixedEdges: DraftPickedEdge[] = edgeList
      .filter((r): r is TopoRef => !!r && r.kind === 'topo')
      .map((ref) => ({ bodyId: ref.body, edgeName: ref.name, ref }));

    const angle = asExprString((feature.params.angle as ExpressionInput | undefined) ?? '5 deg').replace(/\s*deg$/i, '');
    const angle2 = asExprString(
      (feature.params.angle2 as ExpressionInput | undefined) ?? (feature.params.angle as ExpressionInput | undefined) ?? '5 deg',
    ).replace(/\s*deg$/i, '');

    const next = {
      active: true,
      editingId: feature.id,
      draftType,
      pickStep: 'faces' as DraftPickStep,
      bodyId,
      pullPlane,
      partingTool,
      faces,
      fixedEdges,
      tangentChain: feature.params.tangentChain !== false,
      flipPullDirection: feature.params.flipPullDirection === true,
      angleMode,
      direction,
      partingLineType,
      angle,
      angle2,
      angleTyped: true,
      angle2Typed: true,
      hoveredFace: null as string | null,
      hoveredEdge: null as { body: string; name: string } | null,
      error: null as string | null,
    };
    set({ ...next, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  close: () => {
    if (previewTimer) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }
    const wasEditing = get().editingId;
    useKernelStore.getState().clearPreview();
    set({
      active: false,
      editingId: null,
      anchor: null,
      hoveredFace: null,
      hoveredEdge: null,
      error: null,
    });
    if (wasEditing) resumeFeatureTip();
    deactivateTool('draft');
  },

  setDraftType: (draftType) => {
    const s = get();
    let pickStep = s.pickStep;
    if (draftType === 'fixedPlane' && (pickStep === 'partingTool' || pickStep === 'fixedEdges')) {
      pickStep = s.pullPlane ? 'faces' : 'pull';
    } else if (draftType === 'partingLine' && s.pullPlane && !s.partingTool && pickStep === 'faces') {
      pickStep = 'partingTool';
    }
    set({ draftType, pickStep, error: null });
    get().syncPreview();
  },

  setPickStep: (pickStep) => set({ pickStep, hoveredFace: null, hoveredEdge: null }),

  setPullPlane: (pullPlane) => {
    const s = get();
    let pickStep = s.pickStep;
    if (pullPlane && s.pickStep === 'pull') {
      pickStep = s.draftType === 'partingLine' && !s.partingTool ? 'partingTool' : 'faces';
    }
    const next = { ...s, pullPlane, pickStep, error: null };
    set({ pullPlane, pickStep, anchor: computeAnchor(next), error: null });
    get().syncPreview();
  },

  setPartingTool: (partingTool) => {
    const s = get();
    let pickStep = s.pickStep;
    if (partingTool && s.pickStep === 'partingTool') {
      pickStep = 'faces';
    }
    set({ partingTool, pickStep, error: null });
    get().syncPreview();
  },

  toggleFace: (picked) => {
    const s = get();
    const item = faceFromPicked(picked);
    const sameBody = s.bodyId && s.faces.length > 0 ? s.bodyId : item.bodyId;
    if (item.bodyId !== sameBody) {
      // Switching to a face on another body replaces selection to keep one target body.
      const next = { ...s, bodyId: item.bodyId, faces: [item], fixedEdges: [], error: null };
      set({ bodyId: item.bodyId, faces: [item], fixedEdges: [], anchor: computeAnchor(next), error: null });
      get().syncPreview();
      return;
    }
    const exists = s.faces.some((f) => f.bodyId === item.bodyId && f.faceName === item.faceName);
    const faces = exists
      ? s.faces.filter((f) => !(f.bodyId === item.bodyId && f.faceName === item.faceName))
      : [...s.faces, item];
    const next = { ...s, bodyId: sameBody, faces, error: null };
    set({ bodyId: sameBody, faces, anchor: computeAnchor(next), error: null });
    get().syncPreview();
  },

  clearFaces: () => {
    const s = get();
    const next = { ...s, faces: [] as DraftPickedFace[] };
    set({ faces: [], anchor: computeAnchor(next), error: null });
    useKernelStore.getState().clearPreview();
  },

  toggleFixedEdge: (edge) => {
    const s = get();
    const exists = s.fixedEdges.some((e) => e.bodyId === edge.bodyId && e.edgeName === edge.edgeName);
    const fixedEdges = exists
      ? s.fixedEdges.filter((e) => !(e.bodyId === edge.bodyId && e.edgeName === edge.edgeName))
      : [...s.fixedEdges, edge];
    set({ fixedEdges, error: null });
    get().syncPreview();
  },

  clearFixedEdges: () => {
    set({ fixedEdges: [], error: null });
    get().syncPreview();
  },

  setTangentChain: (tangentChain) => {
    set({ tangentChain, error: null });
    get().syncPreview();
  },

  toggleFlipPullDirection: () => {
    const s = get();
    const flipPullDirection = !s.flipPullDirection;
    const next = { ...s, flipPullDirection };
    set({ flipPullDirection, anchor: computeAnchor(next), error: null });
    get().syncPreview();
  },

  setAngleMode: (angleMode) => {
    set({ angleMode, error: null });
    get().syncPreview();
  },

  setDirection: (direction) => {
    set({ direction, error: null });
    get().syncPreview();
  },

  setPartingLineType: (partingLineType) => {
    set({ partingLineType, error: null });
    get().syncPreview();
  },

  setAngle: (angle, source = 'type') => {
    const s = get();
    const next = {
      ...s,
      angle,
      angleTyped: source === 'type' ? true : s.angleTyped,
      error: null,
    };
    set({ angle, angleTyped: next.angleTyped, anchor: computeAnchor(next), error: null });
    get().syncPreview();
  },

  setAngle2: (angle2, source = 'type') => {
    const s = get();
    set({
      angle2,
      angle2Typed: source === 'type' ? true : s.angle2Typed,
      error: null,
    });
    get().syncPreview();
  },

  armAngle: () => set({ angleTyped: false }),
  armAngle2: () => set({ angle2Typed: false }),

  setHoveredFace: (hoveredFace) => set({ hoveredFace }),
  setHoveredEdge: (hoveredEdge) => set({ hoveredEdge }),

  syncPreview: () => {
    if (previewTimer) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }
    const s = get();
    if (!s.active || !s.bodyId || !s.pullPlane || s.faces.length === 0) {
      useKernelStore.getState().clearPreview();
      return;
    }
    if (s.draftType === 'partingLine' && !s.partingTool && s.fixedEdges.length === 0) {
      useKernelStore.getState().clearPreview();
      return;
    }
    const ctx = parameterContext(useDocumentStore.getState().document);
    let deg1 = 0;
    let deg2 = 0;
    try {
      deg1 = angleDeg(angleText(s.angle), ctx);
      deg2 = s.direction === 'twoSides' ? angleDeg(angleText(s.angle2), ctx) : deg1;
    } catch {
      return;
    }
    if (!Number.isFinite(deg1) || !Number.isFinite(deg2)) return;
    if (Math.abs(deg1) < 1e-4 && Math.abs(deg2) < 1e-4 && s.angleMode !== 'absolute') {
      useKernelStore.getState().clearPreview();
      return;
    }

    previewTimer = setTimeout(() => {
      previewTimer = null;
      const live = get();
      if (!live.active || !live.bodyId || !live.pullPlane || live.faces.length === 0) return;
      const previewDoc = draftPreviewDocument(useDocumentStore.getState().document, {
        draftType: live.draftType,
        body: live.bodyId,
        pullPlane: live.pullPlane.source,
        pullFace: live.pullPlane.faceRef ?? null,
        partingTool: live.partingTool?.source ?? null,
        partingFace: live.partingTool?.faceRef ?? null,
        faces: live.faces.map((f) => f.ref),
        fixedEdges: live.fixedEdges.map((e) => e.ref),
        flipPullDirection: live.flipPullDirection,
        angleMode: live.angleMode,
        direction: live.direction,
        angle: angleText(live.angle),
        angle2: angleText(live.angle2),
        tangentChain: live.tangentChain,
        partingLineType: live.partingLineType,
      });
      useKernelStore.getState().regeneratePreview(previewDoc);
    }, 60);
  },

  commit: () => {
    const s = get();
    if (!s.active) return;
    if (!s.pullPlane) {
      set({ error: 'Select a Pull Direction plane or face.' });
      return;
    }
    if (s.draftType === 'partingLine' && !s.partingTool && s.fixedEdges.length === 0) {
      set({ error: 'Select a Parting Tool or Fixed Edges.' });
      return;
    }
    if (!s.bodyId || s.faces.length === 0) {
      set({ error: 'Select at least one face to draft.' });
      return;
    }
    const ctx = parameterContext(useDocumentStore.getState().document);
    let deg1 = 0;
    let deg2 = 0;
    try {
      deg1 = angleDeg(angleText(s.angle), ctx);
      deg2 = s.direction === 'twoSides' ? angleDeg(angleText(s.angle2), ctx) : deg1;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Invalid angle expression.' });
      return;
    }
    if (!Number.isFinite(deg1) || Math.abs(deg1) >= 89) {
      set({ error: 'Draft angle must be between -89° and 89°.' });
      return;
    }
    if (s.direction === 'twoSides' && (!Number.isFinite(deg2) || Math.abs(deg2) >= 89)) {
      set({ error: 'Side 2 draft angle must be between -89° and 89°.' });
      return;
    }

    const editingId = s.editingId;
    const refs: Record<string, Ref | Ref[]> = {
      faces: s.faces.map((f) => f.ref),
    };
    if (s.pullPlane.faceRef) refs.pullFace = s.pullPlane.faceRef;
    if (s.partingTool?.faceRef) refs.partingFace = s.partingTool.faceRef;
    if (s.draftType === 'partingLine' && s.fixedEdges.length > 0) {
      refs.fixedEdges = s.fixedEdges.map((e) => e.ref);
    }

    const updatedParams = {
      draftType: s.draftType,
      body: s.bodyId,
      pullPlane: s.pullPlane.source,
      ...(s.partingTool ? { partingTool: s.partingTool.source } : {}),
      flipPullDirection: s.flipPullDirection,
      angleMode: s.angleMode,
      direction: s.direction,
      angle: toExpression(angleText(s.angle), 'angle'),
      ...(s.direction === 'twoSides' ? { angle2: toExpression(angleText(s.angle2), 'angle') } : {}),
      tangentChain: s.tangentChain,
      partingLineType: s.partingLineType,
    };

    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: { id: editingId, params: updatedParams, refs },
          meta: { source: 'ui' as const, label: 'Edit Draft' },
        }
      : {
          type: 'solid.draft' as const,
          version: 1,
          params: {
            draftType: s.draftType,
            body: s.bodyId,
            pullPlane: s.pullPlane.source,
            ...(s.pullPlane.faceRef ? { pullFace: s.pullPlane.faceRef } : {}),
            ...(s.partingTool ? { partingTool: s.partingTool.source } : {}),
            ...(s.partingTool?.faceRef ? { partingFace: s.partingTool.faceRef } : {}),
            faces: s.faces.map((f) => f.ref),
            ...(s.draftType === 'partingLine' && s.fixedEdges.length > 0
              ? { fixedEdges: s.fixedEdges.map((e) => e.ref) }
              : {}),
            flipPullDirection: s.flipPullDirection,
            angleMode: s.angleMode,
            direction: s.direction,
            angle: angleText(s.angle),
            ...(s.direction === 'twoSides' ? { angle2: angleText(s.angle2) } : {}),
            tangentChain: s.tangentChain,
            partingLineType: s.partingLineType,
          },
          meta: { source: 'ui' as const, label: 'Draft' },
        };

    runAcceptedCommand(
      cmd,
      () => {
        useKernelStore.getState().holdPreview();
        deactivateTool('draft');
        set({ active: false, editingId: null, anchor: null, hoveredFace: null, hoveredEdge: null, error: null });
        try {
          useDocumentStore.getState().dispatch(cmd);
          if (editingId) resumeFeatureTip();
          else useSelectionStore.getState().clear();
        } catch (err) {
          useKernelStore.setState({ previewCommitHeld: false });
          activateTool('draft', 'Solid');
          set({
            active: true,
            editingId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
      (msg) => {
        set({ error: msg });
      },
    );
  },
}));

registerToolSession({
  id: 'draft',
  section: 'Solid',
  isActive: () => useDraftStore.getState().active || !!useDraftStore.getState().editingId,
  close: () => useDraftStore.getState().close(),
});
