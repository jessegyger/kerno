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
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useKernelStore } from '../kernel/client';
import type { TessellatedFaceMesh } from '../kernel/adapter';
import { runAcceptedCommand } from '../kernel/commitGate';
import { signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import {
  isConcaveHoleFace,
  pickedFaceOf,
  useSelectionStore,
  type PickedFace,
} from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { formatSketchMm } from '../sketch/snaps';
import { lastSolidBodyId } from './extrude';
import './thread';
import type { ThreadFaceRef } from './thread';
import { threadPreviewDocument } from './threadPreview';
import {
  THREAD_SERIES,
  defaultThreadFit,
  defaultThreadProfile,
  defaultThreadSize,
  threadDepthMm,
  threadSizeSpec,
  threadSizesFor,
  type ThreadFit,
  type ThreadHand,
  type ThreadProfile,
  type ThreadSeries,
  type ThreadSide,
} from './threadPresets';
import type { ThreadPreviewSpec } from '../viewport/threadPreview';

type Vec3 = [number, number, number];

export interface ThreadCylinderFrame {
  origin: Vec3;
  axis: Vec3;
  radius: number;
  tMin: number;
  tMax: number;
}

export interface ThreadFacePick {
  bodyId: string;
  faceName: string;
  origin: Vec3;
  normal: Vec3;
  ref: ThreadFaceRef;
  radius?: number;
  cylinder?: ThreadCylinderFrame;
  /** Human HUD label — never a raw feat_ id. */
  label: string;
  /** Auto-detected from face concavity when the pick was made. */
  suggestedSide: ThreadSide;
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
  /** User overrode auto internal/external after pick. */
  sideLocked: boolean;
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

function matchFaceMesh(face: PickedFace): TessellatedFaceMesh | undefined {
  const solid = useKernelStore.getState().solids.find((item) => item.bodyId === face.bodyId);
  if (!solid) return undefined;
  if (face.pickToken) {
    const byToken = solid.faces.find((item) => item.pickToken === face.pickToken);
    if (byToken) return byToken;
  }
  if (face.faceName) {
    const named = solid.faces.filter((item) => item.faceName === face.faceName);
    if (named.length === 1) return named[0];
    if (named.length > 1) {
      let best = named[0];
      let bestDist = Infinity;
      for (const item of named) {
        const c = item.signature?.centroid ?? item.cylinder?.origin;
        if (!c) continue;
        const dist = Math.hypot(c[0] - face.origin[0], c[1] - face.origin[1], c[2] - face.origin[2]);
        if (dist < bestDist) {
          best = item;
          bestDist = dist;
        }
      }
      return best;
    }
  }
  return undefined;
}

function cylinderFrameFromMesh(mesh: TessellatedFaceMesh): ThreadCylinderFrame | null {
  const cyl = mesh.cylinder;
  if (!cyl || !(cyl.radius > 1e-6)) return null;
  const len = Math.hypot(cyl.axis[0], cyl.axis[1], cyl.axis[2]);
  if (!(len > 1e-9)) return null;
  const axis: Vec3 = [cyl.axis[0] / len, cyl.axis[1] / len, cyl.axis[2] / len];
  const origin: Vec3 = [cyl.origin[0], cyl.origin[1], cyl.origin[2]];
  const pos = mesh.positions;
  let tMin = Infinity;
  let tMax = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const t =
      (pos[i] - origin[0]) * axis[0] +
      (pos[i + 1] - origin[1]) * axis[1] +
      (pos[i + 2] - origin[2]) * axis[2];
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax - tMin < 1e-4) return null;
  return { origin, axis, radius: cyl.radius, tMin, tMax };
}

function humanFaceLabel(side: ThreadSide, radius: number | undefined): string {
  const dia = radius != null && radius > 0 ? `Ø${formatSketchMm(radius * 2)}` : 'Cylinder';
  return side === 'internal' ? `${dia} internal` : `${dia} external`;
}

function pickFromFace(face: PickedFace): ThreadFacePick | null {
  const mesh = matchFaceMesh(face);
  const geom = mesh?.geomType ?? face.ref?.signature?.geomType;
  if (geom !== 'cylinder' && geom !== 'cone') return null;
  const cylinder = mesh ? cylinderFrameFromMesh(mesh) : null;
  const radius = cylinder?.radius ?? mesh?.cylinder?.radius;
  const suggestedSide: ThreadSide = mesh && isConcaveHoleFace(mesh) ? 'internal' : 'external';
  return {
    bodyId: face.bodyId,
    faceName: face.faceName,
    origin: [face.origin[0], face.origin[1], face.origin[2]],
    normal: [face.normal[0], face.normal[1], face.normal[2]],
    ref: face.ref ?? topoFaceRef(face.bodyId, face.faceName, signatureFromOrigin(face.origin)),
    radius,
    ...(cylinder ? { cylinder } : {}),
    label: humanFaceLabel(suggestedSide, radius),
    suggestedSide,
  };
}

function enrichPickFromRef(ref: TopoRef, side: ThreadSide): ThreadFacePick {
  const fake: PickedFace = {
    bodyId: ref.body,
    faceName: ref.name,
    origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
    normal: [0, 0, 1],
    ref,
  };
  const live = pickFromFace(fake);
  if (live) {
    return {
      ...live,
      label: humanFaceLabel(side, live.radius),
      suggestedSide: side,
    };
  }
  return {
    bodyId: ref.body,
    faceName: ref.name,
    origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
    normal: [0, 0, 1],
    ref,
    label: humanFaceLabel(side, undefined),
    suggestedSide: side,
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

/** Live mesh preview inputs for the viewport (works for deferred and modeled). */
export function threadViewportPreviewSpec(state: {
  face: ThreadFacePick | null;
  series: ThreadSeries;
  size: string;
  side: ThreadSide;
  hand: ThreadHand;
  fit: ThreadFit;
  profile: ThreadProfile;
  fullLength: boolean;
  length: string;
  offset: string;
}): ThreadPreviewSpec | null {
  const cyl = state.face?.cylinder;
  if (!cyl) return null;
  const catalog = threadSizeSpec(state.series, state.size);
  const pitch = catalog?.pitch;
  if (!(pitch && pitch > 0)) return null;
  const depth = threadDepthMm(pitch, state.profile, state.fit);
  let tMin = cyl.tMin;
  let tMax = cyl.tMax;
  const doc = useDocumentStore.getState().document;
  const ctx = parameterContext(doc);
  let offsetMm = 0;
  if (state.offset.trim()) {
    try {
      offsetMm = Math.max(0, userLengthMm(state.offset, ctx));
    } catch {
      offsetMm = 0;
    }
  }
  tMin += offsetMm;
  if (!state.fullLength) {
    try {
      const len = userLengthMm(state.length || '0', ctx);
      if (len > 0) tMax = Math.min(cyl.tMax, tMin + len);
    } catch {
      /* keep full */
    }
  }
  if (!(tMax > tMin + 1e-4)) return null;
  return {
    origin: cyl.origin,
    axis: cyl.axis,
    radius: cyl.radius,
    tMin,
    tMax,
    pitch,
    depth,
    side: state.side,
    hand: state.hand,
    profile: state.profile,
  };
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
  sideLocked: false,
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
      face = pickFromFace(picked);
      if (!face) {
        error = 'Select a cylindrical face.';
      } else {
        side = face.suggestedSide;
        size = nearestSize('metric', face.radius);
        face = { ...face, label: humanFaceLabel(side, face.radius) };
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
      sideLocked: false,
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
    const side: ThreadSide = feature.params.side === 'internal' ? 'internal' : 'external';
    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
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
      side,
      hand: feature.params.hand === 'left' ? 'left' : 'right',
      fit:
        feature.params.fit === 'close' || feature.params.fit === 'loose'
          ? feature.params.fit
          : defaultThreadFit(series),
      profile: feature.params.profile === 'print' ? 'print' : defaultThreadProfile(series),
      modeled: feature.params.modeled === true,
      sideLocked: true,
      fullLength: feature.params.fullLength !== false,
      length: asExprString((feature.params.length as ExpressionInput | undefined) ?? '10'),
      offset: asExprString((feature.params.offset as ExpressionInput | undefined) ?? ''),
      face: faceRef ? enrichPickFromRef(faceRef, side) : null,
      error: null,
    });
    if (!(held && atTip)) get().syncPreview();
  },

  close: () => {
    const editing = get().editingId;
    deactivateTool('thread');
    if (editing) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      active: false,
      editingId: null,
      face: null,
      error: null,
      sideLocked: false,
    });
  },

  pickFace: (face) => {
    const pick = pickFromFace(face);
    if (!pick) {
      set({ error: 'Select a cylindrical face.' });
      return;
    }
    const state = get();
    const side = state.sideLocked ? state.side : pick.suggestedSide;
    const labeled = { ...pick, label: humanFaceLabel(side, pick.radius), suggestedSide: pick.suggestedSide };
    const size = nearestSize(state.series, pick.radius);
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      face: labeled,
      size,
      side,
      sideLocked: state.sideLocked,
      error: null,
    });
    get().syncPreview();
  },

  clearFace: () => {
    set({ face: null, error: null, sideLocked: false });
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
    const face = get().face;
    set({
      side,
      sideLocked: true,
      face: face ? { ...face, label: humanFaceLabel(side, face.radius) } : null,
      error: null,
    });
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
    // Modeled: also kick a BREP preview when cheap enough; mesh preview is always viewport-side.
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
      set({ active: false, editingId: null, face: null, error: null, sideLocked: false });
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
          sideLocked: state.sideLocked,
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
