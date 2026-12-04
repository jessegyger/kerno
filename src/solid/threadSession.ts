import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import {
  type ExpressionInput,
  asExprString,
  parameterContext,
  toLengthExpression,
  userLengthMm,
} from '../core/expressions/parameters';
import { FeatureNode, type Ref } from '../core/document/types';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import { pickedFaceOf, useSelectionStore, type PickedFace } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { lastSolidBodyId } from './extrude';
import './thread';
import type { ThreadFaceRef } from './thread';
import { threadPreviewDocument } from './threadPreview';
import {
  THREAD_SERIES,
  defaultThreadFit,
  defaultThreadProfile,
  defaultThreadSize,
  threadSizeSpec,
  threadSizesFor,
  type ThreadFit,
  type ThreadHand,
  type ThreadProfile,
  type ThreadSeries,
  type ThreadSide,
} from './threadPresets';

type Vec3 = [number, number, number];

export interface ThreadFacePick {
  bodyId: string;
  faceName: string;
  origin: Vec3;
  normal: Vec3;
  ref: ThreadFaceRef;
  radius?: number;
}

interface ThreadSession {
  active: boolean;
  editingId: string | null;
  series: ThreadSeries;
  size: string;
  side: ThreadSide;
  hand: ThreadHand;
  fit: ThreadFit;
  profile: ThreadProfile;
  modeled: boolean;
  fullLength: boolean;
  length: string;
  offset: string;
  face: ThreadFacePick | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  pickFace: (face: PickedFace) => void;
  clearFace: () => void;
  setSeries: (series: ThreadSeries) => void;
  setSize: (size: string) => void;
  setSide: (side: ThreadSide) => void;
  setHand: (hand: ThreadHand) => void;
  setFit: (fit: ThreadFit) => void;
  setProfile: (profile: ThreadProfile) => void;
  setModeled: (modeled: boolean) => void;
  setFullLength: (fullLength: boolean) => void;
  setLength: (length: string) => void;
  setOffset: (offset: string) => void;
  commit: () => void;
  syncPreview: () => void;
}

function soleBodyId(): string | null {
  const solids = useKernelStore.getState().solids.filter((solid) => solid.bodyId);
  if (solids.length > 1) return null;
  if (solids.length === 1) return solids[0].bodyId;
  return lastSolidBodyId(useDocumentStore.getState().document);
}

function faceGeomType(face: PickedFace): string | undefined {
  const sig = face.ref?.signature?.geomType;
  if (sig) return sig;
  const solid = useKernelStore.getState().solids.find((item) => item.bodyId === face.bodyId);
  const mesh = solid?.faces.find(
    (item) =>
      (face.pickToken && item.pickToken === face.pickToken) ||
      (face.faceName && item.faceName === face.faceName),
  );
  return mesh?.geomType;
}

function faceRadius(face: PickedFace): number | undefined {
  const solid = useKernelStore.getState().solids.find((item) => item.bodyId === face.bodyId);
  const mesh = solid?.faces.find(
    (item) =>
      (face.pickToken && item.pickToken === face.pickToken) ||
      (face.faceName && item.faceName === face.faceName),
  );
  return mesh?.cylinder?.radius;
}

function pickFromFace(face: PickedFace): ThreadFacePick {
  return {
    bodyId: face.bodyId,
    faceName: face.faceName,
    origin: [face.origin[0], face.origin[1], face.origin[2]],
    normal: [face.normal[0], face.normal[1], face.normal[2]],
    ref: face.ref ?? topoFaceRef(face.bodyId, face.faceName, signatureFromOrigin(face.origin)),
    radius: faceRadius(face),
  };
}

function pickFromRef(ref: TopoRef): ThreadFacePick {
  return {
    bodyId: ref.body,
    faceName: ref.name,
    origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
    normal: [0, 0, 1],
    ref,
  };
}

function nearestSize(series: ThreadSeries, radiusMm: number | undefined): string {
  const list = threadSizesFor(series);
  if (!radiusMm || !(radiusMm > 0) || list.length === 0) return defaultThreadSize(series);
  let best = list[0];
  let bestDist = Math.abs(best.majorDiameter / 2 - radiusMm);
  for (const item of list) {
    const dist = Math.abs(item.majorDiameter / 2 - radiusMm);
    if (dist < bestDist) {
      best = item;
      bestDist = dist;
    }
  }
  return best.id;
}

function featureParams(state: ThreadSession): Record<string, unknown> {
  const params: Record<string, unknown> = {
    series: state.series,
    size: state.size,
    side: state.side,
    hand: state.hand,
    fit: state.fit,
    profile: state.profile,
    modeled: state.modeled,
    fullLength: state.fullLength,
    body: state.face?.bodyId ?? soleBodyId() ?? '',
  };
  if (!state.fullLength) {
    const doc = useDocumentStore.getState().document;
    params.length = toLengthExpression(state.length || '10', parameterContext(doc)).expr;
  }
  if (state.offset.trim()) {
    const doc = useDocumentStore.getState().document;
    params.offset = toLengthExpression(state.offset, parameterContext(doc)).expr;
  }
  return params;
}

export const useThreadStore = create<ThreadSession>((set, get) => ({
  active: false,
  editingId: null,
  series: 'metric',
  size: defaultThreadSize('metric'),
  side: 'external',
  hand: 'right',
  fit: defaultThreadFit('metric'),
  profile: defaultThreadProfile('metric'),
  modeled: false,
  fullLength: true,
  length: '10',
  offset: '',
  face: null,
  error: null,

  open: () => {
    if (get().editingId) get().close();
    else if (get().active) return;
    activateTool('thread', 'Solid');
    const picked = pickedFaceOf(useSelectionStore.getState().items);
    let face: ThreadFacePick | null = null;
    let error: string | null = null;
    let side: ThreadSide = 'external';
    let size = defaultThreadSize('metric');
    if (picked) {
      const geom = faceGeomType(picked);
      if (geom && geom !== 'cylinder' && geom !== 'cone') {
        error = 'Select a cylindrical face.';
      } else {
        face = pickFromFace(picked);
        const r = face.radius;
        // Heuristic: concave hole walls are often internal; leave default external unless radius is small hole-like.
        if (r != null && r < 8) side = 'internal';
        size = nearestSize('metric', r);
      }
    }
    set({
      active: true,
      editingId: null,
      series: 'metric',
      size,
      side,
      hand: 'right',
      fit: defaultThreadFit('metric'),
      profile: defaultThreadProfile('metric'),
      modeled: false,
      fullLength: true,
      length: '10',
      offset: '',
      face,
      error,
    });
    get().syncPreview();
  },

  edit: (feature) => {
    if (feature.type !== 'solid.thread') return;
    activateTool('thread', 'Solid');
    const rawFace = feature.refs.face;
    const faceRef =
      rawFace && !Array.isArray(rawFace) && rawFace.kind === 'topo' ? (rawFace as TopoRef) : null;
    const series = THREAD_SERIES.includes(feature.params.series as ThreadSeries)
      ? (feature.params.series as ThreadSeries)
      : 'metric';
    set({ active: false, editingId: feature.id });
    if (!rollBeforeFeature(feature.id)) {
      deactivateTool('thread');
      set({
        active: false,
        editingId: null,
        face: null,
        error: null,
      });
      resumeFeatureTip();
      return;
    }
    set({
      active: true,
      editingId: feature.id,
      series,
      size: typeof feature.params.size === 'string' ? feature.params.size : defaultThreadSize(series),
      side: feature.params.side === 'internal' ? 'internal' : 'external',
      hand: feature.params.hand === 'left' ? 'left' : 'right',
      fit:
        feature.params.fit === 'close' || feature.params.fit === 'loose'
          ? feature.params.fit
          : defaultThreadFit(series),
      profile: feature.params.profile === 'print' ? 'print' : defaultThreadProfile(series),
      modeled: feature.params.modeled === true,
      fullLength: feature.params.fullLength !== false,
      length: asExprString((feature.params.length as ExpressionInput | undefined) ?? '10'),
      offset: asExprString((feature.params.offset as ExpressionInput | undefined) ?? ''),
      face: faceRef ? pickFromRef(faceRef) : null,
      error: null,
    });
    get().syncPreview();
  },

  close: () => {
    const editing = get().editingId;
    deactivateTool('thread');
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      active: false,
      editingId: null,
      face: null,
      error: null,
    });
    if (editing) resumeFeatureTip();
  },

  pickFace: (face) => {
    const geom = faceGeomType(face);
    if (geom && geom !== 'cylinder' && geom !== 'cone') {
      set({ error: 'Select a cylindrical face.' });
      return;
    }
    const pick = pickFromFace(face);
    const state = get();
    const size =
      state.size && threadSizeSpec(state.series, state.size)
        ? state.size
        : nearestSize(state.series, pick.radius);
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ face: pick, size, error: null });
    get().syncPreview();
  },

  clearFace: () => {
    set({ face: null, error: null });
    get().syncPreview();
  },

  setSeries: (series) => {
    const size = nearestSize(series, get().face?.radius) || defaultThreadSize(series);
    set({
      series,
      size,
      fit: defaultThreadFit(series),
      profile: defaultThreadProfile(series),
      error: null,
    });
    get().syncPreview();
  },

  setSize: (size) => {
    set({ size, error: null });
    get().syncPreview();
  },

  setSide: (side) => {
    set({ side, error: null });
    get().syncPreview();
  },

  setHand: (hand) => {
    set({ hand, error: null });
    get().syncPreview();
  },

  setFit: (fit) => {
    set({ fit, error: null });
    get().syncPreview();
  },

  setProfile: (profile) => {
    set({ profile, error: null });
    get().syncPreview();
  },

  setModeled: (modeled) => {
    set({ modeled, error: null });
    get().syncPreview();
  },

  setFullLength: (fullLength) => {
    set({ fullLength, error: null });
    get().syncPreview();
  },

  setLength: (length) => {
    set({ length, error: null });
    get().syncPreview();
  },

  setOffset: (offset) => {
    set({ offset, error: null });
    get().syncPreview();
  },

  syncPreview: () => {
    const state = get();
    if (!state.active || !state.face) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    // Deferred threads have nothing to preview in BREP; skip worker churn.
    if (!state.modeled) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    const doc = useDocumentStore.getState().document;
    useKernelStore.getState().regeneratePreview(
      threadPreviewDocument(doc, featureParams(state), state.face.ref),
    );
  },

  commit: () => {
    const state = get();
    if (!state.face) {
      set({ error: 'Select a cylindrical face.' });
      return;
    }
    if (!threadSizeSpec(state.series, state.size)) {
      set({ error: 'Pick a thread size from the list.' });
      return;
    }
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    if (!state.fullLength) {
      try {
        const mm = userLengthMm(state.length || '0', ctx);
        if (!(mm > 0)) {
          set({ error: 'Thread length must be greater than zero.' });
          return;
        }
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    if (state.offset.trim()) {
      try {
        userLengthMm(state.offset, ctx);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    const params = featureParams(state);
    const face = state.face.ref;
    const editingId = state.editingId;
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: {
            id: editingId,
            params,
            refs: { face } as Record<string, Ref | Ref[]>,
          },
          meta: { source: 'ui' as const, label: 'Edit Thread' },
        }
      : {
          type: 'solid.thread' as const,
          version: 1,
          params: { ...params, face },
          meta: { source: 'ui' as const, label: 'Thread' },
        };

    runAcceptedCommand(cmd, () => {
      useKernelStore.getState().holdPreview();
      deactivateTool('thread');
      set({ active: false, editingId: null, face: null, error: null });
      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        activateTool('thread', 'Solid');
        set({
          active: true,
          editingId,
          face: state.face,
          series: state.series,
          size: state.size,
          side: state.side,
          hand: state.hand,
          fit: state.fit,
          profile: state.profile,
          modeled: state.modeled,
          fullLength: state.fullLength,
          length: state.length,
          offset: state.offset,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'thread',
  section: 'Solid',
  isActive: () => useThreadStore.getState().active || !!useThreadStore.getState().editingId,
  close: () => useThreadStore.getState().close(),
});
